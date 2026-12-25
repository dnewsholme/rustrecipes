import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Recent Features Coverage', () => {
  test.describe.configure({ mode: 'serial' });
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

    await page.click('#settings-tab-security');
    await expect(page.locator('#active-sessions-section')).toBeVisible();
    await expect(page.locator('#active-sessions-section')).toContainText('Current');

    await page.click('#settings-tab-general');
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

    // Primary actions remain visible by default; secondary actions live in the overflow menu
    await expect(page.locator('#start-cook-mode-btn')).toBeVisible();
    await expect(page.locator('#recipe-favorite-btn')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit Recipe' })).toBeVisible();
    await expect(page.locator('#recipe-actions-menu-btn')).toBeVisible();
    await expect(page.locator('#recipe-collections-btn')).not.toBeVisible();
    await expect(page.locator('#recipe-history-btn')).not.toBeVisible();
    await expect(page.locator('#share-recipe-btn')).not.toBeVisible();
    await expect(page.locator('#recipe-detail-plan-btn')).not.toBeVisible();

    // Collections panel
    await page.locator('#recipe-actions-menu-btn').click();
    await page.locator('#recipe-collections-btn').click();
    await expect(page.locator('#recipe-collections-panel')).toBeVisible();

    // Edit recipe to generate a version snapshot
    await page.getByRole('button', { name: 'Edit Recipe' }).click();
    const updatedTitle = `${uniqueTitle}-v2`;
    await page.fill('#title', updatedTitle);
    await page.getByRole('button', { name: 'Save Recipe' }).click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });

    // Version history & Diff
    await page.locator('#recipe-actions-menu-btn').click();
    await page.locator('#recipe-history-btn').click();
    const historyPanel = page.locator('#recipe-history-panel');
    await expect(historyPanel).toBeVisible();
    await expect(historyPanel).toContainText(uniqueTitle);

    await historyPanel.getByRole('button', { name: 'Diff' }).first().click();
    await expect(historyPanel).toContainText(`- Title: ${uniqueTitle}`);
    await expect(historyPanel).toContainText(`+ Title: ${updatedTitle}`);

    // Clean up temporary test recipe
    page.once('dialog', (d) => d.accept());
    await page.locator('#recipe-actions-menu-btn').click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.waitForURL('/', { timeout: 10000 });
  });

  test('Default recipe privacy preference sets #is_public unchecked on /new', async ({ page }) => {
    await login(page);
    await page.goto('/settings');

    await page.getByRole('button', { name: 'Private', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Private', exact: true })).toHaveClass(/btn-primary/);

    await page.goto('/new');
    await expect(page.locator('#is_public')).toBeVisible();
    await expect(page.locator('#is_public')).not.toBeChecked();

    // Restore Public default so other specs remain unaffected
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Public', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Public', exact: true })).toHaveClass(/btn-primary/);
  });

  test('AI Photo import exposes both camera capture and gallery upload options', async ({ page }) => {
    await login(page);
    await page.goto('/new');

    await page.getByRole('button', { name: /Import/i }).first().click();
    await page.getByRole('button', { name: /AI Photo/i }).click();

    const cameraBtn = page.locator('#photo-import-camera-btn');
    const uploadBtn = page.locator('#photo-import-upload-btn');
    await expect(cameraBtn).toBeVisible();
    await expect(uploadBtn).toBeVisible();
    await expect(cameraBtn.locator('input[type="file"]')).toHaveAttribute('capture', 'environment');
    await expect(uploadBtn.locator('input[type="file"]')).toHaveAttribute('accept', 'image/*');
  });

  test('Meal plan Recently Made refreshes immediately on tick and supports deletion', async ({ page }) => {
    await login(page);
    const title = `TEST-RecentCook-${Date.now()}`;
    await page.goto('/new');
    await page.fill('#title', title);
    await page.fill('#ingredients', '1 egg');
    await page.fill('#markdown', 'Fry for 2 minutes.');
    await page.getByRole('button', { name: 'Save Recipe' }).click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });
    const recipeId = page.url().split('/').pop() || '';

    // Add to meal plan via API and open /meal-plan
    await page.request.post('/api/v1/meal-plan', { data: { recipe_ids: [recipeId] } });
    await page.goto('/meal-plan');

    // Expand Recently Made section before ticking
    await page.getByRole('heading', { name: /Recently Made/i }).click();

    // Tick the recipe card as made (click the recipe title div which calls handleToggle)
    const card = page.locator('.meal-plan-card').filter({ hasText: title });
    await expect(card).toBeVisible();
    await card.getByText(title).click();

    // Entry should appear immediately without reload
    const deleteCookBtn = page.getByRole('button', { name: `Delete ${title} from recently made` });
    await expect(deleteCookBtn).toBeVisible({ timeout: 5000 });

    // Delete from Recently Made
    await deleteCookBtn.click();
    await expect(deleteCookBtn).toHaveCount(0);

    // Clean up meal plan and temporary recipe
    await page.request.delete(`/api/v1/meal-plan/${encodeURIComponent(recipeId)}`);
    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('Household members can save to meal plan without FK errors', async ({ page }) => {
    await login(page);
    const hhRes = await page.request.post('/api/v1/household', { data: { name: 'PW Test Household' } });
    expect(hhRes.ok()).toBe(true);

    try {
      const mealName = `TEST-HH-Meal-${Date.now()}`;
      const addRes = await page.request.post('/api/v1/meal-plan', {
        data: { recipe_ids: [`manual:${mealName}`] },
      });
      expect(addRes.status()).toBe(204);

      await page.goto('/meal-plan');
      await expect(page.locator('.meal-plan-card').filter({ hasText: mealName })).toBeVisible();

      await page.request.delete(`/api/v1/meal-plan/${encodeURIComponent(`manual:${mealName}`)}`);
    } finally {
      await page.request.post('/api/v1/household/leave');
    }
  });
});
