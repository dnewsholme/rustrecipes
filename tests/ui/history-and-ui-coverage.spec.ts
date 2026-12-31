import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Cooking History, Date Editing, and Deep UI Coverage', () => {
  test('Cooking History: quick log, search, filters, sort, edit date/note, insights, CSV export, and delete', async ({ page }) => {
    await login(page);

    const title = `TEST-HistoryCov-${Date.now()}`;
    const tag = `histcov-${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title,
        tags: [tag],
        ingredients: ['200g pasta', '100g pesto'],
        markdown: 'Boil pasta and stir in pesto.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const recipe = await createRes.json();

    try {
      await page.goto('/history');
      await expect(page.getByRole('heading', { name: /Cooking History/i }).first()).toBeVisible({ timeout: 10000 });

      // Open Quick Log form and log a cook
      await page.getByRole('button', { name: 'Log Cook', exact: true }).click();
      await page.locator('form select').first().selectOption(recipe.id);
      const noteInput = page.locator('form input[type="text"], form textarea').first();
      if (await noteInput.isVisible().catch(() => false)) {
        await noteInput.fill('Initial history log note');
      }
      await page.locator('form button[type="submit"]').first().click();

      // Verify entry appears
      await expect(page.locator('main').getByText(title).first()).toBeVisible({ timeout: 10000 });

      // Toggle temperature unit °C -> °F -> °C
      await page.locator('main').getByRole('button', { name: '°C', exact: true }).click();
      await page.locator('main').getByRole('button', { name: '°F', exact: true }).click();

      // Edit date / note (including the new Date made picker!)
      await page.locator('main').getByRole('button', { name: /Edit date/i }).first().click();
      const dateInput = page.locator('input[type="date"][aria-label="Date made"]').first();
      await expect(dateInput).toBeVisible();
      await dateInput.fill('2026-12-20');
      await page.locator('input[placeholder*="note about this cook" i]').first().fill('Backdated from UI test');
      await page.locator('main').getByRole('button', { name: 'Save', exact: true }).first().click();
      await expect(page.locator('main').getByText('Backdated from UI test').first()).toBeVisible({ timeout: 10000 });

      // Confirm persisted after reload
      await page.reload();
      await expect(page.locator('main').getByText('Backdated from UI test').first()).toBeVisible({ timeout: 10000 });

      // Exercise history search box (scoped to main so we don't hit global header search)
      const histSearch = page.getByRole('searchbox', { name: /Search recipe, note, or tag/i });
      await histSearch.fill(title);
      await expect(page.locator('main').getByText(title).first()).toBeVisible();
      await histSearch.fill('');

      // Exercise filter pills
      for (const re of [/^With Probe/, /^Rated 4/, /^Unassigned/, /^All \(/]) {
        await page.locator('main').getByRole('button', { name: re }).first().click();
      }

      // Exercise Time range & Sort order comboboxes
      const timeRange = page.getByRole('combobox', { name: 'Time range' });
      for (const opt of ['7d', '30d', '90d', 'year', 'all']) {
        await timeRange.selectOption(opt).catch(() => {});
      }
      const sortOrder = page.getByRole('combobox', { name: 'Sort order' });
      for (const opt of ['oldest', 'rating', 'duration', 'newest']) {
        await sortOrder.selectOption(opt).catch(() => {});
      }

      // Exercise Export CSV
      const exportBtn = page.locator('main').getByRole('button', { name: 'Export CSV' });
      const dlPromise = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
      await exportBtn.click();
      const dl = await dlPromise;
      if (dl) {
        expect(dl.suggestedFilename()).toContain('.csv');
      }

      // Exercise Insights & Fun Stats tab
      await page.locator('main').getByRole('button', { name: /Insights & Fun Stats/i }).click();
      await expect(page.locator('main')).toContainText(/streak|top|monthly|cooks|insights/i);
      await page.locator('main').getByRole('button', { name: /All Cooks/i }).click();

      // Refresh button
      await page.locator('main').getByRole('button', { name: 'Refresh', exact: true }).click();
    } finally {
      const logsRes = await page.request.get(`/api/v1/recipes/${encodeURIComponent(recipe.id)}/cook-log`);
      if (logsRes.ok()) {
        for (const l of (await logsRes.json()).entries || []) {
          await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipe.id)}/cook-log/${encodeURIComponent(l.id)}`);
        }
      }
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipe.id)}`);
    }
  });

  test('Meal Plan: editing date made on completed meal card persists to /history', async ({ page }) => {
    await login(page);
    const title = `TEST-MealDate-${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title,
        tags: ['dinner'],
        ingredients: ['300g salmon'],
        markdown: 'Bake at 200C for 15 minutes.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const recipe = await createRes.json();

    try {
      await page.request.post('/api/v1/meal-plan', { data: { recipe_ids: [recipe.id] } });
      await page.goto('/meal-plan');

      const card = page.locator('.meal-plan-card').filter({ hasText: title });
      await expect(card).toBeVisible({ timeout: 10000 });
      await card.getByText(title).click();

      const cardDate = card.locator('input[type="date"]');
      await expect(cardDate).toBeVisible({ timeout: 10000 });
      await cardDate.fill('2026-12-18');

      await page.reload();
      const cardAfter = page.locator('.meal-plan-card').filter({ hasText: title });
      await expect(cardAfter.locator('input[type="date"]')).toHaveValue('2026-12-18', { timeout: 10000 });

      const logsRes = await page.request.get(`/api/v1/recipes/${encodeURIComponent(recipe.id)}/cook-log`);
      if (logsRes.ok()) {
        const logs = (await logsRes.json()).entries || [];
        expect(logs.length).toBeGreaterThan(0);
        const d = new Date(logs[0].made_at * 1000);
        const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        expect(ymd).toBe('2026-12-18');
        for (const l of logs) {
          await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipe.id)}/cook-log/${encodeURIComponent(l.id)}`);
        }
      }
    } finally {
      await page.request.delete(`/api/v1/meal-plan/${encodeURIComponent(recipe.id)}`);
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipe.id)}`);
    }
  });

  test('About, User Settings tabs, and Admin sub-views render and handle interactions', async ({ page }) => {
    await login(page);

    await page.goto('/about');
    await expect(page.locator('body')).toContainText(/RustRecipes/i);

    await page.goto('/settings');
    for (const tabSel of ['#settings-tab-general', '#settings-tab-preferences', '#settings-tab-security', '#settings-tab-household', '#settings-tab-data']) {
      const btn = page.locator(tabSel);
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
      }
    }

    await page.goto('/admin');
    for (const label of ['Overview', 'Users', 'Logs', 'Scheduled Jobs', 'Site Settings', 'Exports & Backups', 'MCP Server']) {
      const b = page.getByRole('button', { name: label, exact: true }).first();
      if (await b.isVisible().catch(() => false)) {
        await b.click();
      }
    }
  });

  test('Combustion page: live probe push, °C/°F toggle, settings toggle, and archive cleanup', async ({ page }) => {
    await login(page);
    const probeId = `pw-cov-probe-${Date.now()}`;
    const nowSec = Math.floor(Date.now() / 1000) - 60;

    const pushRes = await page.request.post('/api/v1/combustion/live', {
      data: {
        probe_id: probeId,
        readings: [
          { probe_id: probeId, timestamp_sec: nowSec, core_c: 48.0, surface_c: 62.0, ambient_c: 175.0 },
          { probe_id: probeId, timestamp_sec: nowSec + 20, core_c: 54.2, surface_c: 70.1, ambient_c: 178.0 },
        ],
      },
    });
    expect(pushRes.ok()).toBeTruthy();

    try {
      await page.goto('/combustion');
      await expect(page.locator('#probe-settings-toggle-btn')).toBeVisible({ timeout: 10000 });
      await page.click('#probe-settings-toggle-btn');

      const fBtn = page.getByRole('button', { name: /°F|Fahrenheit/i }).first();
      if (await fBtn.isVisible().catch(() => false)) {
        await fBtn.click();
      }
      const cBtn = page.getByRole('button', { name: /°C|Celsius/i }).first();
      if (await cBtn.isVisible().catch(() => false)) {
        await cBtn.click();
      }
    } finally {
      await page.request.post('/api/v1/combustion/live', {
        data: { probe_id: probeId, action: 'clear' },
      });
    }
  });
});
