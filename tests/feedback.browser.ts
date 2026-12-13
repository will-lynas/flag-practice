import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { test as nodeTest } from 'node:test';
import type { Locator, Page } from 'playwright-core';
import type { BrowserHarness } from './browser.smoke.ts';

function rgb(color: string) {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/u.exec(color);
  assert.ok(match, `Expected an opaque RGB color, got ${color}`);
  return match.slice(1).map(Number);
}

function contrast(a: string, b: string) {
  const luminance = (color: string) => rgb(color).reduce((sum, channel, index) => {
    const s = channel / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
  }, 0);
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

const canvas = (page: Page) => page.locator('html').evaluate(el => {
  const style = getComputedStyle(el);
  return { background: style.backgroundColor, scheme: style.colorScheme };
});

const recentAnswers = (page: Page) => page.getByRole('list', { name: 'Recent answers, oldest to newest', exact: true });

export function feedbackTests(test: typeof nodeTest, { open, heading, button, flag, recall, stored }: BrowserHarness) {
  test('recall shows the last accepted keyboard answer without adding a tab stop', async t => {
    const page = await open(t);
    await button(page, 'Learn 5 flags').click();
    const input = await recall(page, 'us');
    const recent = recentAnswers(page);
    const flagBefore = await page.locator('.flag').boundingBox();
    const actionBefore = await button(page, 'Submit').boundingBox();
    assert.ok(flagBefore && actionBefore);
    assert.equal(await recent.count(), 0);

    await page.keyboard.press('Enter');
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
    assert.equal(await recent.count(), 0, 'An input refusal must not count as an answer');
    await input.fill('United');
    await page.keyboard.down('Enter');
    await heading(page, 'Correct: United States');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    const next = button(page, 'Next');
    assert.equal(await next.evaluate(el => el === document.activeElement), true, 'Held Enter must not advance');
    const actionAfter = await next.boundingBox();
    assert.ok(actionAfter);
    assert.deepEqual([actionAfter.x, actionAfter.y, actionAfter.height], [actionBefore.x, actionBefore.y, actionBefore.height]);
    assert.deepEqual(await page.locator('.flag').boundingBox(), flagBefore);
    await page.keyboard.press('Enter');

    await recall(page, 'gb');
    assert.deepEqual(await page.locator('.flag').boundingBox(), flagBefore);
    assert.deepEqual(await button(page, 'Submit').boundingBox(), actionBefore);
    assert.match(await recent.ariaSnapshot(), /listitem:[^\n]*Newest: Correct/);
    const marker = recent.getByRole('listitem');
    assert.equal(await marker.getByText('✓', { exact: true }).count(), 0);
    const dot = await marker.evaluate(el => {
      const style = getComputedStyle(el);
      return { fill: style.backgroundColor, width: el.getBoundingClientRect().width, outline: style.outlineStyle };
    });
    assert.notEqual(dot.fill, 'rgba(0, 0, 0, 0)');
    assert.ok(dot.width > 0 && dot.width <= 8);
    assert.equal(dot.outline, 'none');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await button(page, 'Give up for now').evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.getByLabel('Region').evaluate(el => el === document.activeElement), true);
  });

  test('compact touch practice shows only the latest five outcomes for the page session', async t => {
    const width = 320;
    const height = 382;
    const page = await open(t, { colorScheme: 'dark', viewport: { width, height }, isMobile: true, hasTouch: true });
    await page.clock.setFixedTime(new Date('2026-05-03T12:00:00Z'));
    await page.evaluate(() => { Math.random = () => 0; });
    const recent = recentAnswers(page);
    // At this height tap and focus can scroll, without moving the elements in the document.
    const box = (locator: Locator) => locator.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x: x + window.scrollX, y: y + window.scrollY, width, height };
    });
    await button(page, 'Learn 5 flags').tap();
    const originalFlag = await box(page.locator('.flag'));
    const originalSubmit = await box(button(page, 'Submit'));
    for (const [code, guess, result] of [
      ['us', 'United States', 'Correct: United States'],
      ['gb', 'Canada', 'Not quite: United Kingdom'],
      ['ca', 'Canada', 'Correct: Canada'],
      ['jp', null, 'Skipped: Japan'],
      ['fr', 'France', 'Correct: France'],
      ['gb', 'France', 'Not quite: United Kingdom'],
    ] as const) {
      const input = await recall(page, code);
      assert.deepEqual(await box(page.locator('.flag')), originalFlag);
      assert.deepEqual(await box(button(page, 'Submit')), originalSubmit);
      if (guess === null) await button(page, 'Don’t know').tap();
      else {
        await input.fill(guess);
        await page.getByRole('option', { name: guess, exact: true }).tap();
      }
      await heading(page, result);
      const next = button(page, 'Next');
      const revealed = await box(next);
      assert.deepEqual([revealed.x, revealed.y, revealed.height], [originalSubmit.x, originalSubmit.y, originalSubmit.height], result);
      if (code === 'fr') await page.clock.setFixedTime(new Date('2026-05-03T12:10:00Z'));
      await next.tap();
    }
    await recall(page, 'jp');

    const markers = recent.getByRole('listitem');
    assert.equal(await markers.count(), 5);
    const labels = await recent.ariaSnapshot();
    assert.deepEqual(labels.split('\n').slice(1).map(line => /^\s*- listitem: "?([^"]+)"?$/.exec(line)?.[1]),
      ['Incorrect', 'Correct', 'Skipped', 'Correct', 'Newest: Incorrect']);
    const painted = await markers.evaluateAll(items => items.map(item => {
      const style = getComputedStyle(item);
      const { x, y, width, height } = item.getBoundingClientRect();
      return { x, y, width, height, glyph: item.querySelector('[aria-hidden]')?.textContent,
        color: style.backgroundColor, outline: style.outlineStyle, border: style.borderWidth,
        radius: style.borderRadius };
    }));
    assert.ok(painted.every(marker => marker.glyph === undefined && marker.outline === 'none'
      && marker.border === '0px' && marker.radius === '50%'));
    const [red, green, neutral] = painted.slice(0, 3).map(marker => rgb(marker.color));
    assert.ok(red[0] > Math.max(red[1], red[2]) && green[1] > Math.max(green[0], green[2]));
    assert.ok(Math.max(...neutral) - Math.min(...neutral) < 20, 'Skip must be neutral');
    const background = (await canvas(page)).background;
    const flagTop = await page.locator('.flag').evaluate(el => el.getBoundingClientRect().top);
    for (const [index, marker] of painted.entries()) {
      assert.ok(contrast(marker.color, background) >= 3, 'Dots must be visible');
      assert.ok(marker.width === marker.height && (marker.width === 6 || marker.width === 7));
      assert.ok(marker.x >= 0 && marker.x + marker.width < width && marker.y >= 0);
      assert.ok(marker.y + marker.height < flagTop);
      if (index) assert.ok(marker.x > painted[index - 1].x + painted[index - 1].width);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if (process.env.FLAG_FEEDBACK_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.FLAG_FEEDBACK_SCREENSHOTS, 'recent-answers-compact.png') });
    }

    const saved = await stored(page);
    await page.getByRole('link', { name: 'Stats' }).tap();
    assert.equal(await recent.count(), 0);
    await page.getByRole('link', { name: 'Practice' }).tap();
    await recall(page, 'jp');
    assert.equal(await recent.ariaSnapshot(), labels, 'In-page navigation must not add or reset outcomes');
    await page.reload();
    await recall(page, 'jp');
    assert.equal(await recent.count(), 0, 'Saved FSRS reviews must not populate the session strip');
    assert.equal(await stored(page), saved);
    assert.deepEqual(await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)]),
      [['flag-trainer:progress:v1'], []]);
  });

  for (const [colorScheme, width, height] of [['light', 800, 720], ['dark', 390, 382]] as const) {
    test(`answer feedback distinctly tints the canvas in ${colorScheme} appearance`, async t => {
      const page = await open(t, { colorScheme, viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
      await page.clock.setFixedTime(new Date('2026-05-03T12:00:00Z'));
      const neutral = await canvas(page);
      await button(page, 'Learn 5 flags').click();
      const colours = [];
      for (const [code, country, guess, label] of [
        ['us', 'United States', 'United States', 'Correct'],
        ['gb', 'United Kingdom', 'Canada', 'Not quite'],
        ['ca', 'Canada', null, 'Skipped'],
        ['jp', 'Japan', 'Japan', 'Correct'],
        ['fr', 'France', 'Canada', 'Not quite'],
      ] as const) {
        const input = await recall(page, code);
        assert.deepEqual(await canvas(page), neutral, 'Recall must not retain a feedback tint');
        const flagBefore = await page.locator('.flag').boundingBox();
        const submit = await button(page, 'Submit').boundingBox();
        assert.ok(flagBefore && submit);
        if (guess === null) await button(page, 'Don’t know').click();
        else {
          await input.fill(guess);
          await input.press('Enter');
        }
        await heading(page, `${label}: ${country}`);
        await flag(page, code, `Flag of ${country}`);
        const next = button(page, 'Next');
        const revealed = await next.boundingBox();
        assert.ok(revealed);
        assert.deepEqual(await page.locator('.flag').boundingBox(), flagBefore);
        // Submit and Next have different intrinsic widths on main; the new paint must not move either.
        assert.deepEqual([revealed.x, revealed.y, revealed.height], [submit.x, submit.y, submit.height]);
        const result = await canvas(page);
        for (const color of await recentAnswers(page).getByRole('listitem')
          .evaluateAll(items => items.map(item => getComputedStyle(item).backgroundColor))) {
          assert.ok(contrast(color, result.background) >= 3, 'Dots must stay visible on the feedback tint');
        }
        if (guess === null) assert.deepEqual(result, neutral, 'Skip must stay neutral');
        else {
          const [red, green, blue] = rgb(result.background);
          const gap = label === 'Correct' ? green - Math.max(red, blue) : red - Math.max(green, blue);
          assert.ok(gap >= 12, `${label} needs a noticeable ${label === 'Correct' ? 'green' : 'red'} canvas`);
          assert.notEqual(result.background, neutral.background);
          assert.equal(result.scheme, colorScheme);
          colours.push(result.background);
        }
        for (const text of ['.result', '.outcome', '.stage', '.give-up', '.site-nav a', '.region-picker']) {
          const color = await page.locator(text).first().evaluate(el => getComputedStyle(el).color);
          assert.ok(contrast(color, result.background) >= 4.5, `${label} ${text} must be readable`);
        }
        const action = await next.evaluate(el => {
          const style = getComputedStyle(el);
          return { color: style.color, fill: style.backgroundColor, outline: style.outlineColor, focus: el.matches(':focus-visible') };
        });
        assert.ok(contrast(action.color, action.fill) >= 4.5, 'Next text must be readable');
        assert.ok(contrast(action.fill, result.background) >= 3, 'Next must stand out from the canvas');
        if (action.focus) assert.ok(contrast(action.outline, result.background) >= 3, 'Next focus must be visible');
        assert.deepEqual(await page.evaluate(() => document.getAnimations().map(anim => anim.playState)), []);
        if (process.env.FLAG_FEEDBACK_SCREENSHOTS) {
          await page.screenshot({ path: join(process.env.FLAG_FEEDBACK_SCREENSHOTS, `${colorScheme}-${code}.png`) });
        }
        await next.press('Enter');
      }
      assert.equal(new Set(colours).size, 2);
      await heading(page, 'No reviews due');
      assert.deepEqual(await canvas(page), neutral);
      await page.clock.setFixedTime(new Date('2026-05-03T12:10:00Z'));
      await page.evaluate(() => { Math.random = () => 0; window.dispatchEvent(new Event('focus')); });
      await recall(page, 'gb');
      assert.deepEqual(await canvas(page), neutral);
    });
  }
}
