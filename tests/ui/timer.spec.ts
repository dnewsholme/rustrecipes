import { test, expect } from './coverage';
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

  test('floating timer pill syncs with header timer and expands controls on click', async ({ page }) => {
    const isMobile = await page.evaluate(() => window.innerWidth <= 900);
    if (isMobile) {
      await page.click('#settings-dropdown-btn');
      await page.click('#timer-toggle-btn');
    } else {
      await page.click('#sidebar-timer-btn');
    }
    await page.fill('#timer-m', '2');
    await page.click('#timer-start-btn');

    // Floating pill should appear for header-started timer
    const pill = page.locator('.timer-pill').first();
    await expect(pill).toBeVisible();
    await expect(pill).toContainText('02:0');

    // Clicking the pill opens Pause / Mute / Cancel controls
    await pill.click();
    const popover = page.locator('.timer-popover');
    await expect(popover).toBeVisible();
    await expect(popover.getByRole('button', { name: 'Pause' })).toBeVisible();
    await expect(popover.getByRole('button', { name: 'Mute' })).toBeVisible();
    await expect(popover.getByRole('button', { name: 'Cancel' })).toBeVisible();

    // Clicking Mute toggles to Unmute
    await popover.getByRole('button', { name: 'Mute' }).click();
    await expect(popover.getByRole('button', { name: 'Unmute' })).toBeVisible();

    // Clicking Cancel removes the timer from both the pill and header timer
    await popover.getByRole('button', { name: 'Cancel' }).click();
    await expect(pill).toHaveCount(0);
    if (isMobile) {
      await page.click('#settings-dropdown-btn');
      await page.click('#timer-toggle-btn');
    } else {
      await page.click('#sidebar-timer-btn');
    }
    await expect(page.locator('#timer-display')).toHaveText('00:00:00');
  });

  test('does not fire browser AudioContext beep when native Android timer bridge is present', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__audioCtxCreated = 0;
      (window as any).__nativeTimersScheduled = 0;
      const OrigAudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const WrappedAudioCtx = function (this: any, ...args: any[]) {
        (window as any).__audioCtxCreated += 1;
        return OrigAudioCtx ? new OrigAudioCtx(...args) : {};
      };
      (window as any).AudioContext = WrappedAudioCtx;
      (window as any).webkitAudioContext = WrappedAudioCtx;
      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        scheduleTimer: () => {
          (window as any).__nativeTimersScheduled += 1;
        },
        cancelTimer: () => {},
        setTimerMuted: () => {},
      };
    });

    await page.goto('/');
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

    await expect(page.locator(triggerBtn)).toHaveClass(/alarm-pulsing/, { timeout: 5000 });
    const counts = await page.evaluate(() => ({
      audio: (window as any).__audioCtxCreated,
      native: (window as any).__nativeTimersScheduled,
    }));
    expect(counts.native).toBeGreaterThanOrEqual(1);
    expect(counts.audio).toBe(0);
  });
});
