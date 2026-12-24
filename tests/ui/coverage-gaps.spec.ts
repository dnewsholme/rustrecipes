import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Additional UI Coverage', () => {
  test.describe.configure({ mode: 'serial' });

  test('Cook Mode detects compound duration "2hrs 30mins" and starts H:MM:SS timer', async ({ page }) => {
    await login(page);
    const title = `TEST-CompoundTimer-${Date.now()}`;
    await page.goto('/new');
    await page.fill('#title', title);
    await page.fill('#ingredients', '1kg brisket');
    await page.fill('#markdown', 'Roast for 2hrs 30mins at 180C.');
    await page.getByRole('button', { name: 'Save Recipe' }).click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });
    const recipeId = page.url().split('/').pop() || '';

    try {
      await page.getByRole('button', { name: /Cook Mode/i }).click();
      const timerBtn = page.getByRole('button', { name: /2hrs 30mins/i });
      await expect(timerBtn).toBeVisible();
      await timerBtn.click();

      // Timer overlay should format >= 1h as H:MM:SS (e.g., 2:30:00 or 2:29:59)
      await expect(page.locator('.timer-pill').getByText(/2:(?:30:00|29:5\d)/)).toBeVisible();
    } finally {
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
    }
  });

  test('User Settings displays MFA, Password sections and persists unit preference across reload', async ({ page }) => {
    await login(page);
    await page.goto('/settings');

    await page.click('#settings-tab-security');
    await expect(page.locator('#mfa-settings-section')).toBeVisible();
    await expect(page.locator('#password-settings-section')).toBeVisible();

    await page.click('#settings-tab-general');
    await page.locator('#default-unit-metric-btn').click();
    await expect(page.locator('#default-unit-metric-btn')).toHaveClass(/btn-primary/);

    await page.reload();
    await expect(page.locator('#default-unit-metric-btn')).toHaveClass(/btn-primary/);

    // Restore original default
    await page.locator('#default-unit-original-btn').click();
    await expect(page.locator('#default-unit-original-btn')).toHaveClass(/btn-primary/);
  });

  test('Login modal shows Register tab by default when public registration is allowed', async ({ page }) => {
    await page.goto('/login');
    await expect(page.locator('#register-tab-btn')).toBeVisible();
  });

  test('Home library collection pill filters recipes to collection members', async ({ page }) => {
    await login(page);
    const title = `TEST-ColRecipe-${Date.now()}`;
    await page.goto('/new');
    await page.fill('#title', title);
    await page.fill('#ingredients', '200g pasta');
    await page.fill('#markdown', 'Boil 10 minutes.');
    await page.getByRole('button', { name: 'Save Recipe' }).click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });
    const recipeId = page.url().split('/').pop() || '';

    const colName = `PWCol-${Date.now()}`;
    const colRes = await page.request.post('/api/v1/collections', { data: { name: colName } });
    expect(colRes.ok()).toBe(true);
    const col = await colRes.json();
    await page.request.post(`/api/v1/collections/${encodeURIComponent(col.id)}/recipes`, {
      data: { recipe_id: recipeId },
    });

    try {
      await page.goto('/');
      const pill = page.getByRole('button', { name: new RegExp(colName) });
      await expect(pill).toBeVisible();
      await pill.click();
      await expect(page.locator('.recipe-card')).toHaveCount(1);
      await expect(page.locator('.recipe-card h3')).toHaveText(title);
    } finally {
      await page.request.delete(`/api/v1/collections/${encodeURIComponent(col.id)}`);
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
    }
  });

  test('Custom site_title updates header brand and document title', async ({ page }) => {
    await login(page);
    const customTitle = 'KitchenHub Test';
    const upd = await page.request.put('/api/v1/admin/settings', {
      data: { site_title: customTitle },
    });
    expect(upd.ok()).toBe(true);

    try {
      await page.goto('/');
      await expect(page).toHaveTitle(customTitle);
      await expect(page.locator('.header-brand')).toContainText(customTitle);
    } finally {
      await page.request.put('/api/v1/admin/settings', {
        data: { site_title: 'RustRecipes' },
      });
    }
  });
});
