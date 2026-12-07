import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmptyCard, fsrs } from 'ts-fsrs';
import { addFive, getHeatmapData, grade, loadProgress } from '../src/engine.ts';
import { getStats, statuses } from '../src/stats-data.ts';

const now = new Date('2026-05-03T12:00Z');
const regional = new Set(['JP', 'KR']);

test('country history excludes anonymous legacy attempts without deleting or assigning them', () => {
  const prior = '2026-05-02T12:00:00.000Z';
  const enrolled = addFive({ version: 1, cards: {}, reviewLog: [prior] }, ['JP', 'BR', 'KR'], now);
  const state = grade(grade(grade(enrolled, 'JP', false, now), 'BR', true, now), 'JP', true, now);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => JSON.stringify(state) } });
    const loaded = loadProgress({ strict: true });
    assert.deepEqual(loaded.reviewLog, [prior, ...Array(3).fill(now.toISOString())]);
    assert.deepEqual(getHeatmapData(loaded).reviews.map(r => r.at), [prior, ...Array(3).fill(now.toISOString())]);
    const data = getHeatmapData(loaded, regional);
    assert.equal(data.reviews.length, 2);
    const jp = loaded.cards.JP;
    assert.ok(jp);
    assert.deepEqual(data.due.map(r => +r.at), [+jp.due]);
    assert.equal(getHeatmapData({ cards: { JP: jp } }, regional).reviews.length, 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('country rows expose raw difficulty and FSRS recall at the supplied instant only for reviewed cards', () => {
  const yesterday = new Date('2026-05-01T12:00Z');
  const enrolled = addFive({ version: 1, cards: {} }, ['JP', 'KR', 'CN'], yesterday);
  const state = grade(grade(enrolled, 'JP', true, yesterday), 'KR', false, yesterday);
  const before = JSON.stringify(state);
  const rows = new Map(getStats(state, 'asia', now).rows.map(row => [row.country.code, row]));
  const earlier = getStats(state, 'asia', yesterday).rows.find(row => row.country.code === 'JP');
  const reference = fsrs({ enable_fuzz: false });
  for (const code of ['JP', 'KR']) {
    const card = state.cards[code];
    const row = rows.get(code);
    assert.ok(card && row);
    assert.equal(row.difficulty, card.difficulty);
    assert.equal(row.recall, reference.get_retrievability(card, now, false));
    assert.ok(row.recall !== null && row.recall > 0 && row.recall < 1);
  }
  assert.equal(earlier?.recall, 1);
  for (const code of ['CN', 'TW']) {
    const row = rows.get(code);
    assert.ok(row);
    assert.equal(row.difficulty, null);
    assert.equal(row.recall, null);
  }
  assert.equal(JSON.stringify(state), before);
});

test('out-of-range saved metrics are unavailable without changing the review status or due date', () => {
  const state = grade(addFive({ version: 1, cards: {} }, ['JP'], now), 'JP', true, now);
  const card = state.cards.JP;
  assert.ok(card);
  const rows = getStats({ cards: { JP: { ...card, difficulty: 11, stability: 0 } } }, 'asia', now).rows;
  const japan = rows.find(row => row.country.code === 'JP');
  assert.ok(japan);
  assert.equal(japan.status, 'Learning');
  assert.equal(japan.due, card.due);
  assert.equal(japan.difficulty, null);
  assert.equal(japan.recall, null);
});

test('same-day recall is unavailable for a saved reviewed card with tiny positive stability', () => {
  const state = grade(addFive({ version: 1, cards: {} }, ['JP'], now), 'JP', true, now);
  const card = state.cards.JP;
  assert.ok(card);
  const bytes = JSON.stringify({ ...state, cards: { JP: { ...card, stability: 1e-10 } } });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => bytes } });
    const loaded = loadProgress({ strict: true });
    assert.equal(loaded.cards.JP?.stability, 1e-10);
    const japan = getStats(loaded, 'asia', now).rows.find(row => row.country.code === 'JP');
    assert.ok(japan);
    assert.equal(japan.recall, null);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('status uses the scheduled interval, including for overdue cards', () => {
  const newCard = createEmptyCard(now);
  const state = { cards: {
    JP: { ...newCard, last_review: now, scheduled_days: 14, due: new Date(+now - 1000) },
    KR: { ...newCard, last_review: now, scheduled_days: 13, due: new Date(+now + 30 * 86400000) },
    CN: newCard,
  } };
  const world = getStats(state, 'world', now);
  const asia = getStats(state, 'asia', now);
  assert.deepEqual(world.counts, { 'Not started': 195, Learning: 1, Learnt: 1 });
  assert.equal(world.rows.length, 197);
  assert.equal(asia.rows.length, 49);
  assert.deepEqual(asia.counts, { 'Not started': 47, Learning: 1, Learnt: 1 });
  assert.equal(asia.dueNow, 1);
  assert.deepEqual(asia.rows.filter(row => ['CN', 'JP', 'KR'].includes(row.country.code)).map(row => [row.country.code, row.status, row.due]), [
    ['CN', 'Not started', null], ['JP', 'Learnt', state.cards.JP.due], ['KR', 'Learning', state.cards.KR.due],
  ]);
  for (const status of statuses) {
    assert.equal(world.breakdown.reduce((sum, row) => sum + row.counts[status], 0), world.counts[status]);
  }
  assert.equal(world.breakdown.reduce((sum, row) => sum + row.total, 0), world.rows.length);
});

test('invalid attribution indexes or code shapes fail strict loading', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    for (const reviewCountries of [[], { 1: 'JP' }, { '00': 'JP' }, { 0: 'Japan' }]) {
      const bytes = JSON.stringify({ version: 1, cards: {}, reviewLog: [now.toISOString()], reviewCountries });
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => bytes } });
      assert.throws(() => loadProgress({ strict: true }), /Invalid review attribution/);
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
