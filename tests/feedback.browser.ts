import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { test as nodeTest } from 'node:test';
import type { Page } from 'playwright-core';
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

export function feedbackTests(test: typeof nodeTest, { open, heading, button, flag, recall }: Pick<BrowserHarness, 'open' | 'heading' | 'button' | 'flag' | 'recall'>) {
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
        if (guess === null) assert.deepEqual(result, neutral, 'Skip must stay neutral');
        else {
          const [red, green, blue] = rgb(result.background);
          const gap = label === 'Correct' ? green - Math.max(red, blue) : red - Math.max(green, blue);
          assert.ok(gap >= 12, `${label} needs a noticeable ${label === 'Correct' ? 'green' : 'red'} canvas`);
          assert.notEqual(result.background, neutral.background);
          assert.equal(result.scheme, colorScheme);
          colours.push(result.background);
        }
        for (const text of ['.result', '.outcome', '.stage', '.site-nav a', '.region-picker']) {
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
      await recall(page, 'jp');
      assert.deepEqual(await canvas(page), neutral);
    });
  }
}
