import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyCard, fsrs, Rating, State } from 'ts-fsrs';
import type { ProgressData } from '../src/engine.ts';
import type { CalendarEntry } from '../src/review-calendar-data.ts';
import { parseSavedProgress } from './saved-progress.ts';
import {
  addFive, getDue, getHeatmapData, grade, knownCodes, loadProgress, nextDue, saveProgress,
} from '../src/engine.ts';

const readProgress = () => loadProgress({ strict: true });

const now = new Date('2026-01-01T12:00:00Z');

test('starts with no enrolled flags when browser storage is empty', () => {
  withStorage(() => {
    const state = loadProgress();
    assert.deepEqual(knownCodes(state), []);
    assert.deepEqual(getDue(state, now), []);
    assert.equal(nextDue(state), null);
  });
});

test('adds up to five unseen flags in the given order and makes them due immediately', () => {
  withStorage(() => {
    const start = readProgress();
    const codes = ['JP', 'JP', 'BR', 'FR', 'ZA', 'NZ', 'CA', 'DE'];
    const first = addFive(start, codes, now);
    assert.deepEqual(knownCodes(start), []);
    assert.deepEqual(knownCodes(first), ['JP', 'BR', 'FR', 'ZA', 'NZ']);
    assert.deepEqual(getDue(first, now), ['JP', 'BR', 'FR', 'ZA', 'NZ']);
    assert.deepEqual(getDue(first, new Date(now.getTime() - 1)), []);
    assert.deepEqual(nextDue(first), now);

    const later = new Date('2026-01-02T12:00:00Z');
    const second = addFive(first, codes, later);
    assert.deepEqual(knownCodes(second), ['JP', 'BR', 'FR', 'ZA', 'NZ', 'CA', 'DE']);
    assert.deepEqual(getDue(second, now), knownCodes(first));
    assert.deepEqual(getDue(second, later), knownCodes(second));
    assert.deepEqual(addFive(second, codes, later), second);
  });
});

test('new Good is due in two days; Again waits ten minutes before the next grade', () => {
  withStorage(() => {
    const start = addFive(readProgress(), ['JP', 'BR'], now);
    const good = grade(start, 'JP', true, now);
    const reviewed = grade(good, 'BR', false, now);
    assert.equal(card(reviewed, 'JP').due.toISOString(), '2026-01-03T12:00:00.000Z');
    assert.equal(card(reviewed, 'JP').state, State.Review);
    assert.equal(card(reviewed, 'BR').due.toISOString(), '2026-01-01T12:10:00.000Z');
    assert.equal(card(reviewed, 'BR').state, State.Learning);
    const goodDue = card(reviewed, 'JP').due;
    const againDue = card(reviewed, 'BR').due;
    assert.deepEqual(getDue(start, now), ['JP', 'BR']);
    assert.deepEqual(getDue(good, now), ['BR']);
    assert.deepEqual(getDue(reviewed, now), []);
    assert.deepEqual(nextDue(reviewed), againDue);
    assert.deepEqual(getDue(reviewed, new Date('2026-01-01T12:09:59.999Z')), []);
    assert.deepEqual(getDue(reviewed, againDue), ['BR']);
    assert.deepEqual(getDue(reviewed, new Date('2026-01-03T11:59:59.999Z')), ['BR']);
    assert.deepEqual(getDue(reviewed, goodDue), ['BR', 'JP']);

    const graduated = grade(reviewed, 'BR', true, againDue);
    assert.equal(card(graduated, 'BR').state, State.Review);
    assert.equal(card(graduated, 'BR').due.toISOString(), '2026-01-02T12:10:00.000Z');
    const repeated = grade(reviewed, 'BR', false, againDue);
    assert.equal(card(repeated, 'BR').due.toISOString(), '2026-01-01T12:20:00.000Z');
    assert.equal(card(repeated, 'BR').state, State.Learning);
    assert.deepEqual(repeated.reviewCountries, { 0: 'JP', 1: 'BR', 2: 'BR' });
    assert.equal(card(repeated, 'BR').reps, 2);

    const mature = grade(reviewed, 'JP', true, goodDue);
    const defaults = fsrs({ enable_fuzz: false });
    assert.deepEqual(mature.cards.JP, defaults.next(card(reviewed, 'JP'), goodDue, Rating.Good).card);
    assert.equal(card(mature, 'JP').due.toISOString(), '2026-01-14T12:00:00.000Z');
    const lapse = grade(reviewed, 'JP', false, goodDue);
    assert.equal(card(lapse, 'JP').state, State.Relearning);
    assert.equal(card(lapse, 'JP').due.toISOString(), '2026-01-03T12:10:00.000Z');
    assert.strictEqual(grade(graduated, 'CA', false, now), graduated);
  });
});

test('reloads versioned browser progress and hydrates both FSRS dates', () => {
  withStorage((entries) => {
    const enrolled = addFive(readProgress(), ['JP', 'BR'], now);
    const reviewed = grade(enrolled, 'JP', true, now);
    assert.deepEqual(knownCodes(loadProgress()), []); // Updates are not writes.
    assert.equal(saveProgress(reviewed), true);
    assert.equal(entries.size, 1);
    const [raw] = entries.values();
    const saved = parseSavedProgress(raw);
    assert.equal(saved.version, 1);
    assert.equal(saved.cards.JP.last_review, now.toISOString());
    assert.equal(saved.cards.JP.due, card(reviewed, 'JP').due.toISOString());

    const reloaded = readProgress();
    assert.deepEqual(reloaded, reviewed);
    assert.notStrictEqual(card(reloaded, 'JP').due, card(reviewed, 'JP').due);
    assert.deepEqual(getDue(reloaded, now), ['BR']);
    const reviewTime = card(reloaded, 'JP').due;
    assert.deepEqual(grade(reloaded, 'JP', true, reviewTime), grade(reviewed, 'JP', true, reviewTime));
  });
});

test('round-trips v1 progress, retry order and extra fields without changing stored bytes', () => {
  withStorage(entries => {
    const key = 'flag-trainer:progress:v1';
    const fresh = createEmptyCard(now);
    const learned = fsrs({ enable_fuzz: false }).next(fresh, now, Rating.Good).card;
    const raw = JSON.stringify({ version: 1, cards: {
      JP: { ...learned, extension: { label: 'retained' } },
      BR: learned,
      DE: fresh,
    }, reviewLog: [now.toISOString(), now.toISOString()], reviewCountries: { 1: 'JP' },
    retryQueue: ['BR', 'JP'], extension: ['retained'] });
    entries.set(key, raw);
    const loaded = readProgress();
    assert.deepEqual(loaded.retryQueue, ['BR', 'JP']);
    assert.deepEqual(loaded.reviewCountries, { 1: 'JP' });
    assert.equal(entries.get(key), raw);
    assert.equal(saveProgress(loaded), true);
    assert.equal(entries.get(key), raw);
  });
});

test('preserves a saved step-1 learning card until scheduled grading and keeps its history', () => {
  withStorage(entries => {
    const key = 'flag-trainer:progress:v1';
    const legacy = fsrs({ enable_fuzz: false }).next(createEmptyCard(now), now, Rating.Good).card;
    assert.equal(legacy.state, State.Learning);
    assert.equal(legacy.learning_steps, 1);
    assert.equal(legacy.due.toISOString(), '2026-01-01T12:10:00.000Z');
    const raw = JSON.stringify({ version: 1, cards: { JP: legacy, BR: legacy },
      reviewLog: [now.toISOString(), now.toISOString()], reviewCountries: { 0: 'JP', 1: 'BR' }, retryQueue: ['JP'] });
    entries.set(key, raw);

    const loaded = readProgress();
    assert.deepEqual(nextDue(loaded), legacy.due);
    assert.deepEqual(getDue(loaded, new Date(+legacy.due - 1)), []);
    assert.equal(entries.get(key), raw);
    assert.deepEqual(loaded.cards.JP, legacy);
    assert.deepEqual(getDue(loaded, legacy.due), ['JP', 'BR']);

    const missed = grade(loaded, 'JP', false, legacy.due);
    assert.equal(card(missed, 'JP').due.toISOString(), '2026-01-01T12:20:00.000Z');
    assert.equal(card(missed, 'JP').state, State.Learning);
    assert.equal(card(missed, 'JP').learning_steps, 0);
    assert.equal(card(missed, 'JP').reps, legacy.reps + 1);
    assert.equal(card(missed, 'JP').lapses, legacy.lapses);
    assert.deepEqual(missed.retryQueue, ['JP']);
    assert.deepEqual(missed.cards.BR, legacy);
    assert.deepEqual(loaded.cards.JP, legacy); // The prior card was not mutated.

    const corrected = grade(missed, 'BR', true, legacy.due);
    assert.equal(card(corrected, 'BR').due.toISOString(), '2026-01-03T12:10:00.000Z');
    assert.equal(card(corrected, 'BR').state, State.Review);
    assert.equal(card(corrected, 'BR').reps, legacy.reps + 1);
    assert.equal(saveProgress(corrected), true);
    assert.deepEqual(readProgress(), corrected);
    assert.deepEqual(corrected.reviewLog, [now, now, legacy.due, legacy.due].map(at => at.toISOString()));
    assert.deepEqual(corrected.reviewCountries, { 0: 'JP', 1: 'BR', 2: 'JP', 3: 'BR' });
  });
});

test('ignores unsupported or malformed progress without rewriting storage', () => {
  withStorage((entries) => {
    saveProgress(addFive(readProgress(), ['JP', 'BR'], now));
    const [[key, raw]] = entries;
    const data = parseSavedProgress(raw);
    for (const invalid of ['{', JSON.stringify({ ...data, version: 99 })]) {
      entries.set(key, invalid);
      assert.deepEqual(knownCodes(loadProgress()), []);
      assert.equal(entries.get(key), invalid);
    }

    data.cards.JP.due = 'not a date';
    entries.set(key, JSON.stringify(data));
    assert.deepEqual(knownCodes(loadProgress()), ['BR']);
    assert.deepEqual(getDue(loadProgress(), now), ['BR']);
  });
});

test('can initialize progress when browser storage is denied', () => {
  withStorage(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('Storage denied'); },
    });
    const state = loadProgress();
    assert.deepEqual(knownCodes(state), []);
    assert.equal(saveProgress(state), false);
  });
});

test('heatmap counts wrong and repeated same-day grades but not enrollment', () => {
  withStorage(() => {
    const enrolled = addFive(readProgress(), ['JP', 'BR'], now);
    assert.equal(saveProgress(enrolled), true);
    assert.deepEqual(getHeatmapData(readProgress()), { reviews: [], due: [] });

    const later = new Date('2026-01-01T12:01:00Z');
    const wrong = grade(enrolled, 'JP', false, now);
    const right = grade(wrong, 'JP', true, later);
    const repeated = grade(right, 'JP', false, later);
    const unchanged = grade(repeated, 'CA', false, later);
    assert.equal(saveProgress(unchanged), true);
    assert.deepEqual(getHeatmapData(wrong).reviews.map(isoTimestamp), [now.toISOString()]);
    assert.deepEqual(getHeatmapData(unchanged).reviews.map(isoTimestamp), [
      now.toISOString(), later.toISOString(), later.toISOString(),
    ]);
  });
});

test('heatmap history survives reload without duplicating same-time attempts', () => {
  withStorage(() => {
    const enrolled = addFive(readProgress(), ['JP', 'BR'], now);
    const reviewed = grade(grade(enrolled, 'JP', false, now), 'JP', true, now);
    assert.equal(saveProgress(reviewed), true);
    const reloaded = readProgress();
    assert.deepEqual(getHeatmapData(reloaded), getHeatmapData(reviewed));
    assert.equal(saveProgress(reloaded), true);
    assert.deepEqual(getHeatmapData(readProgress()).reviews.map(isoTimestamp), [
      now.toISOString(), now.toISOString(),
    ]);

    const later = card(reloaded, 'JP').due;
    assert.equal(saveProgress(grade(reloaded, 'JP', true, later)), true);
    assert.deepEqual(getHeatmapData(readProgress()).reviews.map(isoTimestamp), [
      now.toISOString(), now.toISOString(), later.toISOString(),
    ]);
  });
});

test('heatmap reports one current FSRS due per graded flag after a future reschedule', () => {
  withStorage(() => {
    const enrolled = addFive(readProgress(), ['JP', 'BR', 'FR'], now);
    const scheduled = grade(grade(enrolled, 'JP', true, now), 'BR', true, now);
    const originalDue = card(scheduled, 'JP').due;
    assert.ok(originalDue > now);
    assert.deepEqual(getHeatmapData(scheduled).due.map(isoTimestamp), [
      originalDue.toISOString(), originalDue.toISOString(),
    ]);

    const rescheduled = grade(scheduled, 'JP', true, originalDue);
    const newDue = card(rescheduled, 'JP').due;
    assert.ok(newDue > originalDue);
    assert.deepEqual(getHeatmapData(rescheduled).due.map(isoTimestamp).sort(), [
      originalDue.toISOString(), newDue.toISOString(),
    ]);
  });
});

test('legacy saves keep their due dates without inventing review history', () => {
  withStorage(() => {
    const scheduler = fsrs({ enable_fuzz: false });
    const first = scheduler.next(createEmptyCard(now), now, Rating.Good).card;
    const second = scheduler.next(first, first.due, Rating.Good).card;
    assert.equal(saveProgress({ version: 1, cards: { JP: second, BR: createEmptyCard(now) } }), true);

    const legacy = readProgress();
    assert.deepEqual(getHeatmapData(legacy).reviews, []);
    assert.deepEqual(getHeatmapData(legacy).due.map(isoTimestamp), [second.due.toISOString()]);
    assert.equal(saveProgress(grade(legacy, 'JP', true, second.due)), true);
    assert.deepEqual(getHeatmapData(readProgress()).reviews.map(isoTimestamp), [second.due.toISOString()]);
  });
});

function card(state: ProgressData, code: string) {
  const result = state.cards[code];
  assert.ok(result, `Missing FSRS card for ${code}`);
  return result;
}

function isoTimestamp({ at }: CalendarEntry) {
  return new Date(at).toISOString();
}

function withStorage(run: (entries: Map<string, string>) => void) {
  const entries = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, String(value)),
    },
  });
  try {
    return run(entries);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}
