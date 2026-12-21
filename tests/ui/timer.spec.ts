import { test, expect } from '@playwright/test';
import { login, createRecipeFromFixture } from './helpers';

test.describe('Cooking Timer', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('can set and start a timer from sidebar or settings menu', async ({ page }) => {
    const isMobile = await page.evaluate(() => window.innerWidth <= 900);
    if (isMobile) {
      await page.click('#settings-dropdown-btn');
      await page.click('#timer-toggle-btn');
    } else {
      await page.click('#sidebar-timer-btn');
    }
    const panel = page.locator('#timer-panel');
    await expect(panel).toBeVisible();

    // Ensure the timer panel is fully inside the viewport (catches backdrop-filter/fixed bugs)
    const box = await panel.boundingBox();
    const vp = page.viewportSize();
    expect(box).not.toBeNull();
    expect(vp).not.toBeNull();
    if (box && vp) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
      expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    }

    // Set 3 seconds
    await page.fill('#timer-s', '3');
    await page.click('#timer-start-btn');

    // Check it's running
    await expect(page.locator('#timer-start-btn')).toHaveText('Pause');

    // Wait for it to finish (allow some buffer)
    await expect(page.locator('#timer-start-btn')).toHaveText('Stop Alarm', { timeout: 10000 });
    const triggerBtn = isMobile ? '#settings-dropdown-btn' : '#sidebar-timer-btn';
    await expect(page.locator(triggerBtn)).toHaveClass(/alarm-pulsing/);
  });

  test('can dismiss alarm by clicking timer trigger button', async ({ page }) => {
    const isMobile = await page.evaluate(() => window.innerWidth <= 900);
    const triggerBtn = isMobile ? '#settings-dropdown-btn' : '#sidebar-timer-btn';
    if (isMobile) {
      await page.click('#settings-dropdown-btn');
      await page.click('#timer-toggle-btn');
    } else {
      await page.click('#sidebar-timer-btn');
    }
    await page.fill('#timer-s', '1');
    await page.click('#timer-start-btn');

    // Wait for alarm
    await expect(page.locator(triggerBtn)).toHaveClass(/alarm-pulsing/, { timeout: 5000 });

    // Click trigger button to stop alarm
    await page.click(triggerBtn);

    // Check it stopped
    await expect(page.locator(triggerBtn)).not.toHaveClass(/alarm-pulsing/);
    await expect(page.locator('#timer-display')).toHaveText('00:00:00');
  });

  test('timer suggestions appear on recipe page', async ({ page }) => {
    // Ensure we have a recipe with times
    await login(page);
    const slug = await createRecipeFromFixture(page, 'tests/fixtures/test-recipe.md');

    await page.goto(`/recipe/${slug}`);
    const isMobile = await page.evaluate(() => window.innerWidth <= 900);
    if (isMobile) {
      await page.click('#settings-dropdown-btn');
      await page.click('#timer-toggle-btn');
    } else {
      await page.click('#sidebar-timer-btn');
    }
    await expect(page.locator('#timer-suggestions')).toBeVisible();

    // Click a suggestion (e.g., Cook time)
    const suggestion = page.locator('#suggestion-list button').first();
    await suggestion.click();

    // Verify timer started with a value
    await expect(page.locator('#timer-display')).not.toHaveText('00:00:00');
    await expect(page.locator('#timer-start-btn')).toHaveText('Pause');
  });
});
