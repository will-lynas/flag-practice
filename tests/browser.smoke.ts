import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { Server } from 'node:http';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { parseSavedProgress } from './saved-progress.ts';
import { chromium } from 'playwright-core';
import { createEmptyCard, fsrs, Rating, State } from 'ts-fsrs';
import { addFive, grade } from '../src/engine.ts';
import { regionTests } from './regions.browser.ts';
import { statsTests } from './stats.browser.ts';
import { progressBarsTests } from './progress-bars.browser.ts';
import { feedbackTests } from './feedback.browser.ts';

declare global {
  interface Window {
    progressWrites: number;
    statsWrites: [method: 'setItem' | 'removeItem' | 'clear', key?: string][];
  }
}

const progressKey = 'flag-trainer:progress:v1';
const pendingKey = 'flag-trainer.ui.pending.v1';
const firstFive = ['US', 'GB', 'CA', 'JP', 'FR'];
const firstFiveNames = ['United States', 'United Kingdom', 'Canada', 'Japan', 'France'];
const base = process.env.FLAG_TEST_URL;
const types: Readonly<Partial<Record<string, string>>> = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };
let browser: Browser;
let server: Server | undefined;
let url: string;

test.before(async () => {
  if (base) url = new URL(base).href;
  else {
    const listener = createServer(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      const asset = /^\/assets\/(?:(?:flags|recall-flags)\/[a-z]{2}\.svg|[\w-]+\.(?:js|css))$/u.test(path);
      const file = ['/', '/stats', '/stats/'].includes(path) ? 'index.html' : asset ? path.slice(1) : '';
      const extension = file.split('.').at(-1);
      const type = extension && types[extension];
      try {
        if (!type) throw new Error('Not a site asset');
        const body = await readFile(new URL(`../dist/${file}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': type }).end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    server = listener;
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    assert.ok(address && typeof address !== 'string');
    url = `http://127.0.0.1:${address.port}/`;
  }
  browser = await chromium.launch({ channel: process.env.CHROMIUM_PATH ? undefined : 'chrome',
    executablePath: process.env.CHROMIUM_PATH, headless: true });
});

test.after(async () => {
  await browser?.close();
  const listener = server;
  if (listener) await new Promise<void>(resolve => listener.close(() => resolve()));
});

async function open(t: TestContext, contextOptions?: BrowserContextOptions) {
  const context = await browser.newContext(contextOptions);
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  const response = await page.goto(url);
  assert.ok(response?.ok(), `Page returned ${response?.status()}: ${url}`);
  assert.equal(new URL(page.url()).origin, new URL(url).origin);
  return page;
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true }).waitFor();
const stored = (page: Page) => page.evaluate(key => localStorage.getItem(key), progressKey);

test('the compact phone layout holds the flag and primary action in place across a guess', async t => {
  const page = await open(t, { viewport: { width: 390, height: 382 }, isMobile: true, hasTouch: true });
  const title = page.getByRole('heading', { name: 'Flag Practice', exact: true });
  assert.equal(await page.title(), 'Flag Practice');
  assert.equal(await title.evaluate(el => getComputedStyle(el).clipPath), 'inset(50%)');
  assert.equal(await page.locator('.site-header').evaluate(el => getComputedStyle(el).borderBottomWidth), '0px');
  await button(page, 'Learn 5 flags').tap();
  const input = await recall(page, 'us');
  const stage = page.locator('.flag-tray');
  const originalStage = await stage.boundingBox();
  const submit = await button(page, 'Submit').boundingBox();
  const { naturalWidth, naturalHeight } = await page.locator('.flag').evaluate(img => {
    if (!(img instanceof HTMLImageElement)) throw new Error('Expected a flag image');
    return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
  });
  assert.ok(Math.abs(naturalWidth / naturalHeight - 1.9) < .03);
  assert.equal(await input.evaluate(el => getComputedStyle(el).fontSize), '16px');
  await input.fill('un');
  const menu = await page.getByRole('listbox', { name: 'Country suggestions' }).boundingBox();
  const field = await input.boundingBox();
  assert.ok(menu && field);
  assert.ok(menu.y >= 0 && menu.y + menu.height < field.y);
  assert.ok(menu.height <= 112 && field.y + field.height <= 382);
  const option = page.getByRole('option', { name: 'United States', exact: true });
  await option.tap();
  const nextButton = button(page, 'Next');
  assert.deepEqual(await stage.boundingBox(), originalStage);
  const next = await nextButton.boundingBox();
  assert.ok(submit && next);
  // The action stays in place, but the different labels have different intrinsic widths.
  assert.deepEqual([next.x, next.y, next.height], [submit.x, submit.y, submit.height]);
  assert.equal(await nextButton.evaluate(el => el === document.activeElement), true);
});

async function flag(page: Page, code: string, alt: string, directory = 'flags') {
  const img = page.getByRole('img', { name: alt, exact: true });
  await img.waitFor();
  await img.evaluate((el: HTMLImageElement) => el.decode());
  assert.equal(await img.evaluate((el: HTMLImageElement) => new URL(el.currentSrc).pathname),
    `/assets/${directory}/${code}.svg`);
}

async function recall(page: Page, code: string) {
  await heading(page, 'Which country uses this flag?');
  await flag(page, code, 'Flag to identify');
  const answer = firstFiveNames[firstFive.indexOf(code.toUpperCase())];
  if (answer) assert.equal(await page.locator('main').getByText(answer, { exact: true }).count(), 0);
  assert.equal(await page.locator('#country-options [role=option]').count(), 0);
  assert.equal(await button(page, 'Continue').count(), 0);
  const input = page.getByRole('combobox', { name: 'Country' });
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  return input;
}

test('guesses the first five without revealing answers, resumes on reload, and keeps FSRS history', async t => {
  const page = await open(t);
  const now = new Date('2026-05-03T12:00:00Z');
  await page.clock.setFixedTime(now);
  await button(page, 'Learn 5 flags').click();
  let input = await recall(page, 'us');
  const beforeFirstGuess = await stored(page);
  await page.reload();
  input = await recall(page, 'us');
  assert.equal(await stored(page), beforeFirstGuess);
  await input.fill('United');
  const options = page.getByRole('listbox', { name: 'Country suggestions' }).getByRole('option');
  assert.deepEqual((await options.allTextContents()).slice(0, 2), ['United States', 'United Kingdom']);
  await page.keyboard.down('Enter');
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), 'feedback', 'Enter should choose the top visible suggestion');
  await heading(page, 'Correct: United States');
  await page.keyboard.down('Enter'); // An auto-repeat cannot activate the focused Next button.
  await page.keyboard.up('Enter');
  await flag(page, 'us', 'Flag of United States');
  const afterOne = await stored(page);
  await page.reload();
  input = await recall(page, 'gb');
  assert.equal(await stored(page), afterOne);
  await input.fill('Canada');
  await input.press('Enter');
  await heading(page, 'Not quite: United Kingdom');
  await page.keyboard.press('Enter');
  input = await recall(page, 'ca');
  await input.fill('Canada');
  await input.press('Enter');
  await heading(page, 'Correct: Canada');
  await page.keyboard.press('Enter');
  input = await recall(page, 'jp');
  await button(page, 'Don’t know').focus();
  await page.keyboard.press('Enter');
  await heading(page, 'Skipped: Japan');
  await flag(page, 'jp', 'Flag of Japan');
  const afterSkip = parseSavedProgress(await stored(page));
  assert.equal(afterSkip.reviewLog?.length, 4);
  // Both fresh cards were graded at the same instant: Skip must match a wrong guess.
  assert.deepEqual(afterSkip.cards.JP, afterSkip.cards.GB);
  await page.keyboard.press('Enter');
  input = await recall(page, 'fr');
  await input.fill('France');
  await input.press('Enter');
  await heading(page, 'Correct: France');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), 'idle',
    'neither misses nor skips should be presented early');
  await button(page, 'Learn 5 more').waitFor();
  const finished = await stored(page);
  const { cards, reviewLog, reviewCountries, retryQueue } = parseSavedProgress(finished);
  assert.deepEqual(Object.keys(cards), firstFive);
  assert.deepEqual(reviewLog, Array(5).fill(now.toISOString()));
  assert.deepEqual(reviewCountries, { 0: 'US', 1: 'GB', 2: 'CA', 3: 'JP', 4: 'FR' });
  assert.equal(retryQueue, undefined);
  assert.deepEqual(cards.GB, afterSkip.cards.GB);
  assert.deepEqual(cards.JP, afterSkip.cards.JP);
  for (const code of ['US', 'CA', 'FR']) assert.equal(cards[code].due, '2026-05-05T12:00:00.000Z');
  assert.equal(cards.GB.due, '2026-05-03T12:10:00.000Z');
  assert.equal(cards.JP.due, cards.GB.due);
  assert.equal(await page.locator('time').getAttribute('datetime'), cards.GB.due);

  await page.clock.setFixedTime(new Date('2026-05-03T12:09:59.999Z'));
  await page.reload();
  await heading(page, 'No reviews due');
  assert.equal(await stored(page), finished);

  const due = new Date(cards.GB.due);
  await page.clock.setFixedTime(due);
  await page.addInitScript(() => { Math.random = () => 0; });
  await page.reload();
  await recall(page, 'gb');
  assert.equal(await page.locator('.stage').textContent(), 'Review · 2 due');
  assert.equal(await button(page, 'Learn 5 more').count(), 0);
  await button(page, 'Don’t know').click();
  await heading(page, 'Skipped: United Kingdom');
  await button(page, 'Next').click();
  input = await recall(page, 'jp');
  await input.fill('Japan');
  await input.press('Enter');
  await heading(page, 'Correct: Japan');
  await button(page, 'Next').click();
  await heading(page, 'No reviews due');
  const afterReviews = parseSavedProgress(await stored(page));
  assert.equal(afterReviews.cards.GB.due, '2026-05-03T12:20:00.000Z');
  assert.equal(afterReviews.cards.JP.due, '2026-05-04T12:10:00.000Z');
  assert.equal(afterReviews.cards.GB.reps, 2);
  assert.equal(afterReviews.cards.JP.reps, 2);
  assert.deepEqual(afterReviews.reviewLog, [...Array(5).fill(now.toISOString()), ...Array(2).fill(due.toISOString())]);
  assert.deepEqual(afterReviews.reviewCountries, { ...reviewCountries, 5: 'GB', 6: 'JP' });
  assert.equal(afterReviews.retryQueue, undefined);
});

test('giving up from new feedback keeps grades and returns untouched flags to Learn more after reload', async t => {
  const page = await open(t);
  await page.clock.setFixedTime(new Date('2026-05-03T12:00:00Z'));
  const giveUp = button(page, 'Give up for now');
  assert.equal(await giveUp.count(), 0);
  await button(page, 'Learn 5 flags').click();
  let input = await recall(page, 'us');
  await giveUp.waitFor();
  await input.fill('United States');
  await input.press('Enter');
  await heading(page, 'Correct: United States');
  await button(page, 'Next').click();
  input = await recall(page, 'gb');
  await input.fill('Canada');
  await input.press('Enter');
  await heading(page, 'Not quite: United Kingdom');
  const before = parseSavedProgress(await stored(page));
  assert.deepEqual(Object.keys(before.cards), firstFive);
  assert.equal(before.reviewLog?.length, 2);

  await giveUp.click();
  await heading(page, 'No reviews due');
  await button(page, 'Learn 5 more').waitFor();
  assert.equal(await giveUp.count(), 0);
  const after = await stored(page);
  assert.deepEqual(parseSavedProgress(after), { ...before, cards: { US: before.cards.US, GB: before.cards.GB } });

  await page.reload();
  await button(page, 'Learn 5 more').click();
  await recall(page, 'ca');
  const learnedMore = parseSavedProgress(await stored(page));
  assert.deepEqual(Object.keys(learnedMore.cards).slice(0, firstFive.length), firstFive);
  assert.deepEqual(learnedMore.reviewLog, before.reviewLog);
  assert.deepEqual(learnedMore.cards.US, before.cards.US);
  assert.deepEqual(learnedMore.cards.GB, before.cards.GB);
});

test('giving up preserves a grade already saved by another open tab', async t => {
  const page = await open(t);
  const now = new Date('2026-05-03T12:00:00Z');
  await page.clock.setFixedTime(now);
  await button(page, 'Learn 5 flags').click();
  await recall(page, 'us');

  const other = await page.context().newPage();
  await other.clock.setFixedTime(now);
  await other.goto(page.url());
  const input = await recall(other, 'us');
  await input.fill('United States');
  await input.press('Enter');
  await heading(other, 'Correct: United States');
  const reviewed = parseSavedProgress(await stored(other));
  assert.equal(reviewed.cards.US.reps, 1);

  await button(page, 'Give up for now').click();
  await button(page, 'Learn 5 more').waitFor();
  assert.deepEqual(parseSavedProgress(await stored(page)), { ...reviewed, cards: { US: reviewed.cards.US } });
});

test('finishing a batch focuses Learn 5 more and Enter starts the next batch', async t => {
  const page = await open(t);
  await page.clock.setFixedTime(new Date('2026-05-03T12:00:00Z'));
  await button(page, 'Learn 5 flags').click();
  for (const [index, code] of firstFive.entries()) {
    const input = await recall(page, code.toLowerCase());
    const name = firstFiveNames[index];
    await input.fill(name);
    await page.keyboard.press('Enter');
    await heading(page, `Correct: ${name}`);
    await page.keyboard.press('Enter');
  }
  await heading(page, 'No reviews due');
  const learnMore = button(page, 'Learn 5 more');
  assert.equal(await learnMore.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(Object.keys(parseSavedProgress(await stored(page)).cards), firstFive);

  await page.keyboard.press('Enter');
  const nextAnswer = await recall(page, 'de');
  assert.equal(await nextAnswer.evaluate(el => el === document.activeElement), true);
  assert.equal(await page.locator('.stage').textContent(), 'New · 5 remaining');
  assert.equal(Object.keys(parseSavedProgress(await stored(page)).cards).length, 10);
});

const reviewClock = new Date('2026-05-03T12:00:00Z');
const scheduler = fsrs({ enable_fuzz: false });

async function dueFixture(page: Page, cards: Record<string, Date>, region = 'europe') {
  await page.clock.setFixedTime(reviewClock);
  const learned = new Date('2026-04-01T12:00:00Z');
  const initial = scheduler.next(createEmptyCard(learned), learned, Rating.Good).card;
  const review = scheduler.next(initial, initial.due, Rating.Good).card;
  assert.equal(review.state, State.Review);
  const bytes = JSON.stringify({ version: 1, cards: Object.fromEntries(
    Object.entries(cards).map(([code, due]) => [code, { ...review, due }])) });
  await page.evaluate(([key, value, region]) => {
    localStorage.setItem(key, value);
    localStorage.setItem('flag-trainer.ui.region', region);
  }, [progressKey, bytes, region]);
  await page.reload();
  return review;
}

for (const [code, name, outcome] of [
  ['SV', 'El Salvador', 'Correct'], ['NI', 'Nicaragua', 'Not quite'],
  ['PY', 'Paraguay', 'Skipped'], ['AF', 'Afghanistan', 'Correct'], ['BN', 'Brunei', 'Correct'],
  ['BO', 'Bolivia', 'Correct'], ['CR', 'Costa Rica', 'Correct'],
  ['DO', 'Dominican Republic', 'Correct'], ['EG', 'Egypt', 'Correct'],
]) {
  test(`${name} shows the obscured flag on recall and the original on reveal`, async t => {
    const page = await open(t);
    await dueFixture(page, { [code]: reviewClock }, 'world');
    await heading(page, 'Which country uses this flag?');
    await flag(page, code.toLowerCase(), 'Flag to identify', 'recall-flags');
    const image = page.locator('.flag');
    const geometry = () => image.evaluate((img: HTMLImageElement) => {
      const { x, y, width, height } = img.getBoundingClientRect();
      return { x, y, width, height, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight };
    });
    const before = await geometry();
    if (outcome === 'Skipped') await button(page, 'Don’t know').click();
    else {
      const input = page.getByRole('combobox', { name: 'Country' });
      await input.fill(outcome === 'Correct' ? name : 'Canada');
      await input.press('Enter');
    }
    await heading(page, `${outcome}: ${name}`);
    await flag(page, code.toLowerCase(), `Flag of ${name}`);
    assert.deepEqual(await geometry(), before);
  });
}

test('recall image failure and retry never request the original flag, even without CSS', async t => {
  const page = await open(t);
  let blocked = true;
  const requests: string[] = [];
  await page.route(/\/assets\/.*\.(?:css|svg)$/u, route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('.css')) return route.abort();
    requests.push(path);
    return blocked ? route.abort() : route.continue();
  });
  await dueFixture(page, { SV: reviewClock }, 'world');
  await page.getByText('Flag image unavailable.').waitFor({ state: 'attached' });
  await page.waitForFunction(() => !document.querySelector<HTMLElement>('.image-error')?.hidden);
  assert.equal(await button(page, 'Submit').isDisabled(), true);
  assert.equal(await button(page, 'Don’t know').isDisabled(), true);
  blocked = false;
  await button(page, 'Retry image').click();
  await flag(page, 'sv', 'Flag to identify', 'recall-flags');
  assert.deepEqual(requests, ['/assets/recall-flags/sv.svg', '/assets/recall-flags/sv.svg']);
  assert.equal(await button(page, 'Submit').isEnabled(), true);
});

async function expectReviewDraws(page: Page, cases: ReadonlyArray<readonly [number, string]>, count: number) {
  const before = await stored(page);
  await page.addInitScript(() => { Math.random = () => Number(location.hash.slice(1)); });
  for (const [draw, code] of cases) {
    await page.evaluate(draw => { location.hash = String(draw); }, draw);
    await page.reload();
    await recall(page, code);
    assert.equal(await page.locator('.stage').textContent(), `Review · ${count} due`);
    assert.equal(await stored(page), before);
  }
}

test('samples across the eligible due reviews and keeps the selected flag until answered', async t => {
  const page = await open(t);
  const older = new Date('2026-05-01T12:00:00Z');
  const oldest = new Date('2026-04-30T12:00:00Z');
  const future = new Date('2026-05-10T12:00:00Z');
  const review = await dueFixture(page, { GB: oldest });
  const fixture = {
    version: 1,
    cards: {
      GB: { ...review, due: oldest },
      FR: { ...review, due: older },
      IT: { ...review, due: reviewClock },
      ES: createEmptyCard(oldest),
      DE: { ...review, due: oldest },
      NL: { ...review, due: future },
      JP: { ...review, due: oldest },
    },
    retryQueue: ['DE', 'NL'],
  };
  const bytes = JSON.stringify(fixture);
  await page.evaluate(([key, bytes]) => localStorage.setItem(key, bytes), [progressKey, bytes]);
  await expectReviewDraws(page, [[0, 'gb'], [0.26, 'de'], [0.51, 'fr'], [0.999, 'it']], 4);

  const input = page.getByRole('combobox', { name: 'Country' });
  await page.evaluate(() => { Math.random = () => 0; window.dispatchEvent(new Event('focus')); });
  await input.fill('Ita');
  await flag(page, 'it', 'Flag to identify');
  await page.getByRole('link', { name: 'Stats', exact: true }).click();
  await heading(page, 'Stats');
  await page.getByRole('link', { name: 'Practice', exact: true }).click();
  await recall(page, 'it');
  assert.equal(await stored(page), bytes);
  await input.fill('Italy');
  await input.press('Enter');
  await heading(page, 'Correct: Italy');
  await button(page, 'Next').click();
  await recall(page, 'gb');
  const saved = parseSavedProgress(await stored(page));
  assert.deepEqual(saved.reviewCountries, { 0: 'IT' });
  assert.deepEqual(saved.retryQueue, ['DE', 'NL']);
});

test('equally due legacy learning flags from a first batch can each be drawn for review', async t => {
  const page = await open(t);
  const learning = scheduler.next(createEmptyCard(reviewClock), reviewClock, Rating.Good).card;
  assert.equal(learning.state, State.Learning);
  await page.clock.setFixedTime(learning.due);
  const cards = { JP: learning, CA: learning, FR: learning };
  await page.evaluate(({ key, cards }) => localStorage.setItem(key, JSON.stringify({ version: 1, cards })), { key: progressKey, cards });
  await expectReviewDraws(page, [[0.01, 'jp'], [0.51, 'ca'], [0.99, 'fr']], 3);
});

test('mixed-state review draws include due steps but exclude future steps', async t => {
  const page = await open(t);
  const oldest = new Date('2026-04-30T12:00:00Z');
  const review = await dueFixture(page, { GB: oldest });
  const learned = new Date('2026-05-01T11:00:00Z');
  const learning = scheduler.next(createEmptyCard(learned), learned, Rating.Good).card;
  const missed = new Date('2026-05-02T11:00:00Z');
  const relearning = scheduler.next(review, missed, Rating.Again).card;
  assert.equal(learning.state, State.Learning);
  assert.equal(relearning.state, State.Relearning);
  const future = new Date('2026-05-10T12:00:00Z');
  const cards = { GB: { ...review, due: oldest }, IT: learning, ES: relearning,
    FR: { ...learning, due: future }, NL: { ...relearning, due: future } };
  await page.evaluate(({ key, cards }) => localStorage.setItem(key, JSON.stringify({ version: 1, cards })), { key: progressKey, cards });
  const before = parseSavedProgress(await stored(page));
  await expectReviewDraws(page, [[0.01, 'gb'], [0.51, 'it'], [0.99, 'es']], 3);

  // Returning from Stats must not resample the current relearning card.
  await page.evaluate(() => { Math.random = () => 0; });
  await page.getByRole('link', { name: 'Stats', exact: true }).click();
  await page.getByRole('link', { name: 'Practice', exact: true }).click();
  for (const [code, name] of [['es', 'Spain'], ['gb', 'United Kingdom'], ['it', 'Italy']]) {
    const input = await recall(page, code);
    await input.fill(name);
    await input.press('Enter');
    await heading(page, `Correct: ${name}`);
    await button(page, 'Next').click();
  }
  await heading(page, 'No reviews due');
  const saved = parseSavedProgress(await stored(page));
  assert.deepEqual(saved.reviewCountries, { 0: 'ES', 1: 'GB', 2: 'IT' });
  assert.deepEqual(saved.cards.FR, before.cards.FR);
  assert.deepEqual(saved.cards.NL, before.cards.NL);
});

test('a lapsed review waits ten minutes without leaking across regions or pulling future flags', async t => {
  const page = await open(t);
  await page.addInitScript(() => { Math.random = () => 0; });
  const futureDue = new Date('2026-05-10T12:00:00Z');
  const review = await dueFixture(page, { GB: reviewClock, FR: reviewClock, JP: reviewClock, DE: futureDue });
  const picker = page.getByLabel('Region');
  await recall(page, 'gb');
  await button(page, 'Don’t know').click();
  await heading(page, 'Skipped: United Kingdom');
  const missed = parseSavedProgress(await stored(page));
  const lapse = scheduler.next({ ...review, due: reviewClock }, reviewClock, Rating.Again).card;
  assert.equal(lapse.state, State.Relearning);
  assert.equal(lapse.lapses, review.lapses + 1);
  assert.equal(lapse.due.toISOString(), '2026-05-03T12:10:00.000Z');
  assert.deepEqual(missed.cards.GB, JSON.parse(JSON.stringify(lapse)));
  assert.deepEqual(missed.reviewLog, [reviewClock.toISOString()]);

  await picker.selectOption('asia');
  await flag(page, 'jp', 'Flag to identify');
  await picker.selectOption('europe');
  await flag(page, 'fr', 'Flag to identify');
  await page.reload();
  let input = await recall(page, 'fr');
  await input.fill('France');
  await input.press('Enter');
  await heading(page, 'Correct: France');
  await button(page, 'Next').click();
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), 'idle');
  assert.equal(await page.locator('time').getAttribute('datetime'), lapse.due.toISOString());

  await page.clock.setFixedTime(lapse.due);
  await page.reload();
  input = await recall(page, 'gb');
  assert.equal(await page.locator('.stage').textContent(), 'Review · 1 due');
  await input.fill('United Kingdom');
  await input.press('Enter');
  await heading(page, 'Correct: United Kingdom');
  await button(page, 'Next').click();
  await heading(page, 'No reviews due');
  const finished = parseSavedProgress(await stored(page));
  const expected = scheduler.next(lapse, lapse.due, Rating.Good).card;
  assert.deepEqual(finished.cards.GB, JSON.parse(JSON.stringify(expected)));
  assert.deepEqual(finished.cards.DE, missed.cards.DE);
  assert.deepEqual(finished.cards.JP, missed.cards.JP);
  assert.deepEqual(finished.reviewLog, [reviewClock, reviewClock, lapse.due].map(at => at.toISOString()));
  assert.equal(finished.retryQueue, undefined);
  assert.ok(finished.reviewCountries);
  assert.deepEqual(Object.values(finished.reviewCountries), ['GB', 'FR', 'GB']);
});

test('a legacy queued learning card keeps its due time and is graded once when due', async t => {
  const page = await open(t);
  const learning = scheduler.next(createEmptyCard(reviewClock), reviewClock, Rating.Good).card;
  assert.equal(learning.learning_steps, 1);
  const bytes = JSON.stringify({ version: 1, cards: { GB: learning }, retryQueue: ['GB'],
    reviewLog: [reviewClock.toISOString()], reviewCountries: { 0: 'GB' } });
  await page.evaluate(([key, bytes]) => localStorage.setItem(key, bytes), [progressKey, bytes]);
  await page.clock.setFixedTime(new Date(+learning.due - 1));
  await page.reload();
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), 'idle');
  assert.equal(await page.locator('time').getAttribute('datetime'), learning.due.toISOString());
  assert.equal(await stored(page), bytes);

  const due = learning.due;
  await page.clock.setFixedTime(due);
  await page.reload();
  await recall(page, 'gb');
  assert.equal(await page.locator('.stage').textContent(), 'Review · 1 due');
  assert.equal(await stored(page), bytes);
  await button(page, 'Don’t know').click();
  await heading(page, 'Skipped: United Kingdom');
  const finishedBytes = await stored(page);
  await page.reload(); // The grade is durable even before pressing Next.
  await heading(page, 'No reviews due');
  assert.equal(await stored(page), finishedBytes);
  const finished = parseSavedProgress(finishedBytes);
  assert.equal(finished.cards.GB.due, '2026-05-03T12:20:00.000Z');
  assert.equal(finished.cards.GB.state, State.Learning);
  assert.equal(finished.cards.GB.learning_steps, 0);
  assert.equal(finished.cards.GB.reps, learning.reps + 1);
  assert.equal(finished.cards.GB.lapses, learning.lapses);
  assert.deepEqual(finished.reviewLog, [reviewClock, due].map(at => at.toISOString()));
  assert.deepEqual(finished.reviewCountries, { 0: 'GB', 1: 'GB' });
  assert.deepEqual(finished.retryQueue, ['GB']);
});

test('highlights the default Enter target and moves it with arrow navigation', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  const list = page.getByRole('listbox', { name: 'Country suggestions' });
  await input.fill('un');
  const first = list.getByRole('option', { name: 'United States', exact: true });
  const second = list.getByRole('option', { name: 'United Kingdom', exact: true });
  const active = list.getByRole('option', { selected: true });

  assert.equal(await input.getAttribute('aria-activedescendant'), await first.getAttribute('id'));
  assert.deepEqual(await active.allTextContents(), ['United States']);
  assert.notEqual(await first.evaluate(el => getComputedStyle(el).boxShadow), 'none');
  assert.equal(await second.evaluate(el => getComputedStyle(el).boxShadow), 'none');

  await input.press('ArrowDown');
  assert.equal(await input.getAttribute('aria-activedescendant'), await second.getAttribute('id'));
  assert.deepEqual(await active.allTextContents(), ['United Kingdom']);

  await input.fill('United');
  assert.deepEqual(await active.allTextContents(), ['United States']);
  await input.press('Escape');
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  await input.press('Enter');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog, undefined);

  await input.press('Escape');
  await input.press('ArrowDown');
  assert.deepEqual(await active.allTextContents(), ['United States']);
  await input.press('ArrowDown');
  assert.deepEqual(await active.allTextContents(), ['United Kingdom']);
  await input.press('Enter');
  await heading(page, 'Not quite: United States');
});

test('Enter submits the only visible partial match without highlighting it', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  const options = page.locator('#country-options').getByRole('option');
  for (const value of ['', 'zzzzzz']) {
    await input.fill(value);
    await input.press('Enter');
    assert.equal(await options.count(), 0);
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
  }
  await input.fill('United St');
  assert.deepEqual(await options.allTextContents(), ['United States']);
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  await input.press('Escape');
  assert.equal(await options.count(), 0);
  await input.press('Enter');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(await options.allTextContents(), ['United States']);

  await input.dispatchEvent('compositionstart');
  await input.press('Enter');
  await input.dispatchEvent('compositionend');
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    await input.dispatchEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
  }
  assert.equal(parseSavedProgress(await stored(page)).reviewLog, undefined);

  await page.keyboard.down('Enter');
  await heading(page, 'Correct: United States');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await heading(page, 'Correct: United States');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog?.length, 1);
  await page.keyboard.press('Enter');
  await recall(page, 'gb');
});

test('a lone typo suggestion is not graded by bare Enter, even after reopening', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  const option = page.getByRole('option', { name: 'United States', exact: true });
  const before = await stored(page);

  await input.fill('Untied States');
  await option.waitFor();
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  await input.press('Escape');
  assert.equal(await option.count(), 0);
  await input.press('Enter');
  await option.waitFor();
  assert.equal(await stored(page), before);
  await button(page, 'Submit').click();
  await option.waitFor();
  assert.equal(await stored(page), before);
  await input.press('Enter');
  assert.equal(await stored(page), before);

  await input.press('ArrowDown');
  assert.equal(await option.getAttribute('aria-selected'), 'true');
  await input.fill('United Sattes');
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  await input.press('ArrowDown');
  assert.equal(await input.getAttribute('aria-activedescendant'), await option.getAttribute('id'));
  assert.equal(await option.getAttribute('aria-selected'), 'true');
  await input.press('Enter');
  await heading(page, 'Correct: United States');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog?.length, 1);
});

test('Enter selects the highlighted first of multiple typo suggestions', async t => {
  const page = await open(t);
  await dueFixture(page, { AT: reviewClock });
  const input = await recall(page, 'at');
  const list = page.getByRole('listbox', { name: 'Country suggestions' });
  const options = list.getByRole('option');

  await input.fill('Austrila');
  assert.deepEqual(await options.allTextContents(), ['Austria', 'Australia']);
  assert.equal(await input.getAttribute('aria-activedescendant'), await options.first().getAttribute('id'));
  assert.deepEqual(await list.getByRole('option', { selected: true }).allTextContents(), ['Austria']);
  assert.notEqual(await options.first().evaluate(el => getComputedStyle(el).boxShadow), 'none');
  await page.keyboard.press('Enter');
  await heading(page, 'Correct: Austria');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog?.length, 1);
});

test('dismissing multiple typo suggestions prevents grading and arrows can override the default', async t => {
  const page = await open(t);
  await dueFixture(page, { AT: reviewClock });
  const input = await recall(page, 'at');
  const list = page.getByRole('listbox', { name: 'Country suggestions' });
  const active = list.getByRole('option', { selected: true });
  const before = await stored(page);

  await input.fill('Austrlia');
  assert.deepEqual(await list.getByRole('option').allTextContents(), ['Australia', 'Austria']);
  await page.keyboard.press('Escape');
  assert.equal(await list.count(), 0);
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  await page.keyboard.press('Enter');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.equal(await stored(page), before);
  assert.deepEqual(await active.allTextContents(), ['Australia']);

  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await active.allTextContents(), ['Australia']);
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await active.allTextContents(), ['Austria']);
  assert.equal(await input.getAttribute('aria-activedescendant'), await active.getAttribute('id'));
  await page.keyboard.press('Enter');
  await heading(page, 'Correct: Austria');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog?.length, 1);
});

test('tapping a visible typo suggestion submits it without a network lookup', async t => {
  const page = await open(t, { viewport: { width: 390, height: 382 }, isMobile: true, hasTouch: true });
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  await page.context().setOffline(true);
  await input.fill('Untied States');
  await page.getByRole('option', { name: 'United States', exact: true }).tap();
  await heading(page, 'Correct: United States');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog?.length, 1);
});

test('opts only the answer input out of 1Password while keeping app suggestions', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  assert.equal(await input.evaluate(el => el instanceof HTMLInputElement && el.hasAttribute('data-1p-ignore')), true);
  assert.equal(await page.locator('[data-1p-ignore]').count(), 1);
  assert.equal(await input.getAttribute('autocomplete'), 'off');
  assert.equal(await input.getAttribute('aria-autocomplete'), 'list');
  await input.fill('United St');
  const list = page.getByRole('listbox', { name: 'Country suggestions' });
  assert.equal(await input.getAttribute('aria-expanded'), 'true');
  assert.equal(await input.getAttribute('aria-controls'), await list.getAttribute('id'));
  const option = list.getByRole('option', { name: 'United States', exact: true });
  await input.press('ArrowDown');
  assert.equal(await input.getAttribute('aria-activedescendant'), await option.getAttribute('id'));
  await input.press('Enter');
  await heading(page, 'Correct: United States');
});

test('does not submit a unique match when the answer controls are disabled', { skip: !!base }, async t => {
  const page = await open(t);
  await page.route('**/assets/flags/us.svg', route => route.abort());
  await button(page, 'Learn 5 flags').click();
  await page.getByText('Flag image unavailable.').waitFor();
  assert.equal(await button(page, 'Submit').isDisabled(), true);
  const input = page.getByRole('combobox', { name: 'Country' });
  await input.fill('United St');
  await page.getByRole('option', { name: 'United States', exact: true }).waitFor();
  await input.press('Enter');
  await heading(page, 'Which country uses this flag?');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog, undefined);
});

test('submits an exact normalized country code without needing a suggestion', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  await input.fill('U.S.');
  await input.press('Escape');
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  await input.press('Enter');
  await heading(page, 'Correct: United States');
});

test('a failed miss write saves the grade and history together exactly once', { skip: !!base }, async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  const before = await stored(page);
  const recent = page.getByRole('list', { name: 'Recent answers, oldest to newest', exact: true });
  await page.evaluate(key => {
    const setItem = Storage.prototype.setItem;
    let failOnce = true;
    window.progressWrites = 0;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) {
        if (failOnce) {
          failOnce = false;
          throw new DOMException('Test write refusal', 'QuotaExceededError');
        }
        window.progressWrites++;
      }
      return setItem.call(this, name, value);
    };
  }, progressKey);
  await input.fill('Canada');
  await input.press('Enter');
  await heading(page, 'Couldn’t save progress');
  assert.equal(await stored(page), before);
  assert.equal(await recent.count(), 0);
  await button(page, 'Try again').evaluate(control => {
    if (!(control instanceof HTMLButtonElement)) throw new Error('Expected a retry button');
    control.click();
    control.click();
  });
  await heading(page, 'Not quite: United States');
  assert.equal(await recent.getByRole('listitem').count(), 1, 'Only the successful retry adds a marker');
  assert.match(await recent.ariaSnapshot(), /Newest: Incorrect/);
  assert.equal(await page.evaluate(() => window.progressWrites), 1);
  const saved = parseSavedProgress(await stored(page));
  assert.equal(saved.cards.US.reps, 1);
  assert.equal(saved.retryQueue, undefined);
  assert.equal(saved.reviewLog?.length, 1);
  await page.reload();
  await recall(page, 'gb');
  assert.deepEqual(parseSavedProgress(await stored(page)), saved);
});

test('reload resumes from saved grades without writing a separate batch cursor', { skip: !!base }, async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  const input = await recall(page, 'us');
  await page.evaluate(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Test write refusal', 'QuotaExceededError');
      return setItem.call(this, name, value);
    };
  }, pendingKey);
  await input.fill('United States');
  await input.press('Enter');
  await heading(page, 'Correct: United States');
  assert.equal(parseSavedProgress(await stored(page)).reviewLog?.length, 1);
  await page.reload();
  await recall(page, 'gb');
});

test('an in-flight teaching batch resumes as guesses after due reviews, preserving saved progress', async t => {
  const page = await open(t);
  const now = new Date('2026-05-03T12:00:00Z');
  const earlier = new Date('2026-05-02T12:00:00Z');
  await page.clock.setFixedTime(now);
  const batch = { codes: firstFive, revealed: 1 };
  const enrolled = addFive({ version: 1, cards: {} }, batch.codes, now);
  const withReview = addFive(enrolled, ['DE'], earlier);
  const bytes = JSON.stringify(grade(withReview, 'DE', false, earlier));
  await page.evaluate(entries => {
    for (const [key, value] of entries) localStorage.setItem(key, value);
  }, [[progressKey, bytes], [pendingKey, JSON.stringify(batch)]]);
  await page.reload();
  const input = await recall(page, 'de');
  assert.equal(await stored(page), bytes);
  await input.fill('Germany');
  await input.press('Enter');
  await heading(page, 'Correct: Germany');
  await button(page, 'Next').click();
  await recall(page, 'us');
  assert.equal(await page.locator('.stage').textContent(), 'New · 5 remaining');
  assert.deepEqual(parseSavedProgress(await stored(page)).reviewLog, [earlier.toISOString(), now.toISOString()]);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), pendingKey), JSON.stringify(batch));
});

test('giving up retries a refused save without grading or losing the active batch', { skip: !!base }, async t => {
  const page = await open(t);
  await button(page, 'Learn 5 flags').click();
  await recall(page, 'us');
  const before = await stored(page);
  await page.evaluate(key => {
    const setItem = Storage.prototype.setItem;
    let failOnce = true;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && failOnce) {
        failOnce = false;
        throw new DOMException('Test write refusal', 'QuotaExceededError');
      }
      return setItem.call(this, name, value);
    };
  }, progressKey);
  await button(page, 'Give up for now').click();
  await heading(page, 'Couldn’t save progress');
  assert.equal(await stored(page), before);
  await button(page, 'Try again').click();
  await button(page, 'Learn 5 flags').waitFor();
  assert.deepEqual(parseSavedProgress(await stored(page)), { version: 1, cards: {} });
  await page.reload();
  await button(page, 'Learn 5 flags').waitFor();
});

test('giving up on a legacy new prompt keeps due reviews and leaves another region’s cards enrolled', async t => {
  const page = await open(t);
  const now = new Date('2026-05-03T12:00:00Z');
  await page.clock.setFixedTime(now);
  const initial = addFive({ version: 1, cards: {} }, ['KR'], now);
  const scheduled = grade(initial, 'KR', false, now);
  const batch = JSON.stringify({ codes: firstFive, revealed: 0 });
  await page.evaluate(entries => {
    for (const [key, value] of entries) localStorage.setItem(key, value);
  }, [[progressKey, JSON.stringify(scheduled)], [pendingKey, batch], ['flag-trainer.ui.region', 'asia']]);
  await page.reload();
  const input = await recall(page, 'jp');
  await input.fill('Japan'); // Typing the answer without submitting must not grade it.
  const giveUp = button(page, 'Give up for now');
  const before = parseSavedProgress(await stored(page));
  assert.ok(before.cards.JP);

  await page.clock.setFixedTime(new Date(before.cards.KR.due));
  await giveUp.focus();
  await page.keyboard.press('Enter');
  await recall(page, 'kr');
  assert.equal(await page.locator('.stage').textContent(), 'Review · 1 due');
  assert.equal(await giveUp.count(), 0);
  const after = await stored(page);
  const { JP: _, ...kept } = before.cards;
  assert.deepEqual(parseSavedProgress(after), { ...before, cards: kept });

  await page.reload();
  await recall(page, 'kr');
  assert.equal(await stored(page), after, 'Legacy restore must not re-enroll Japan');
  await button(page, 'Don’t know').click();
  await heading(page, 'Skipped: South Korea');
  assert.equal(await giveUp.count(), 0, 'Review feedback must not offer to end a new round');
  await button(page, 'Next').click();
  await heading(page, 'No reviews due');
  await button(page, 'Learn 5 more').waitFor();
});

test('a legacy pending batch saved before enrolment adds only its original five, once', async t => {
  const page = await open(t);
  const batch = JSON.stringify({ codes: firstFive, revealed: 0 });
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [pendingKey, batch]);
  await page.reload();
  await recall(page, 'us');
  const enrolled = await stored(page);
  const { cards, reviewLog } = parseSavedProgress(enrolled);
  assert.deepEqual(Object.keys(cards), firstFive);
  assert.equal(reviewLog, undefined);
  await page.reload();
  await recall(page, 'us');
  assert.equal(await stored(page), enrolled);
});

test('refuses to start over when progress was written by a newer version', { skip: !!base }, async t => {
  const page = await open(t);
  const bytes = '{"version":99,"cards":{}}';
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [progressKey, bytes]);
  await page.reload();
  await heading(page, 'Couldn’t load progress');
  assert.equal(await stored(page), bytes);
  assert.equal(await button(page, 'Learn 5 flags').count(), 0);
});

export type BrowserHarness = {
  open: typeof open;
  heading: typeof heading;
  button: typeof button;
  flag: typeof flag;
  recall: typeof recall;
  stored: typeof stored;
};

regionTests(test, { open, heading, button, flag, recall, stored });
statsTests(test, { open, heading, stored, statsUrl: () => new URL('/stats', url).href });
progressBarsTests(test, { open, stored, statsUrl: () => new URL('/stats', url).href });
feedbackTests(test, { open, heading, button, flag, recall, stored });
