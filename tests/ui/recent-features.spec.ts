import { test, expect } from '@playwright/test';
import { login } from './helpers';

test.describe('Recent Features Coverage', () => {
  test('Admin branding logo input and theme accent color swatches work', async ({ page }) => {
    await login(page);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Site Settings', exact: true }).click();

    await expect(page.locator('#site-logo-url-input')).toBeVisible();

    await page.getByRole('button', { name: 'Set theme color to Emerald' }).click();
    const emeraldAccent = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    );
    expect(emeraldAccent.toLowerCase()).toBe('#10b981');

    // Restore Amber default so other tests aren't affected
    await page.getByRole('button', { name: 'Set theme color to Amber' }).click();
    const amberAccent = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    );
    expect(amberAccent.toLowerCase()).toBe('#f59e0b');
  });

  test('User Settings shows active sessions and per-user accent color swatches', async ({ page }) => {
    await login(page);
    await page.goto('/settings');

    await expect(page.locator('#active-sessions-section')).toBeVisible();
    await expect(page.locator('#active-sessions-section')).toContainText('Current');

    await page.getByRole('button', { name: 'Use Blue accent color' }).click();
    const blueAccent = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    );
    expect(blueAccent.toLowerCase()).toBe('#3b82f6');

    // Restore Amber
    await page.getByRole('button', { name: 'Use Amber accent color' }).click();
  });

  test('Home library supports Grid / List view toggle', async ({ page }) => {
    await login(page);
    await page.goto('/');

    const listBtn = page.locator('#view-mode-list-btn');
    const gridBtn = page.locator('#view-mode-grid-btn');
    await expect(listBtn).toBeVisible();
    await expect(gridBtn).toBeVisible();

    await listBtn.click();
    await expect(listBtn).toHaveClass(/btn-primary/);

    await gridBtn.click();
    await expect(gridBtn).toHaveClass(/btn-primary/);
  });

  test('Shopping list opens custom aisle order panel', async ({ page }) => {
    await login(page);
    await page.goto('/shopping-list');

    await page.locator('#reorder-aisles-btn').click();
    await expect(page.locator('#aisle-order-panel')).toBeVisible();
    await expect(page.locator('#aisle-order-panel')).toContainText('Customize Supermarket Aisle Order');
  });

  test('Recipe editor nutrition button, collections panel, and version history diff work', async ({ page }) => {
    await login(page);
    await page.goto('/new');

    await expect(page.locator('#estimate-nutrition-btn')).toBeVisible();

    const uniqueTitle = `TEST-History-${Date.now()}`;
    await page.fill('#title', uniqueTitle);
    await page.fill('#ingredients', '100g flour\n60g water');
    await page.fill('#markdown', 'Mix and bake for 20 minutes.');
    await page.getByRole('button', { name: 'Save Recipe' }).click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });

    // Collections panel
    await page.locator('#recipe-collections-btn').click();
    await expect(page.locator('#recipe-collections-panel')).toBeVisible();

    // Edit recipe to generate a version snapshot
    await page.getByRole('button', { name: 'Edit Recipe' }).click();
    const updatedTitle = `${uniqueTitle}-v2`;
    await page.fill('#title', updatedTitle);
    await page.getByRole('button', { name: 'Save Recipe' }).click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });

    // Version history & Diff
    await page.locator('#recipe-history-btn').click();
    const historyPanel = page.locator('#recipe-history-panel');
    await expect(historyPanel).toBeVisible();
    await expect(historyPanel).toContainText(uniqueTitle);

    await historyPanel.getByRole('button', { name: 'Diff' }).first().click();
    await expect(historyPanel).toContainText(`- Title: ${uniqueTitle}`);
    await expect(historyPanel).toContainText(`+ Title: ${updatedTitle}`);

    // Clean up temporary test recipe
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.waitForURL('/', { timeout: 10000 });
  });
});
