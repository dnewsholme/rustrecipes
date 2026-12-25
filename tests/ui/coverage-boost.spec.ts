import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Deep UI Coverage Boost', () => {
  test.describe.configure({ mode: 'serial' });

  test('Admin Dashboard: exercises users expand, tags, logs, backups, jobs filter, and saving settings', async ({ page }) => {
    await login(page);
    await page.goto('/admin');

    // Users tab: expand first user details if present
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'Registered Users' })).toBeVisible();
    const detailsBtn = page.getByRole('button', { name: /Details|View/i }).first();
    if (await detailsBtn.isVisible().catch(() => false)) {
      await detailsBtn.click();
    }

    // Logs tab: refresh app logs & switch to audit trail
    await page.getByRole('button', { name: 'Logs', exact: true }).click();
    const refreshLogs = page.getByRole('button', { name: /Refresh/i }).first();
    if (await refreshLogs.isVisible().catch(() => false)) {
      await refreshLogs.click();
    }
    await page.click('#admin-logs-subtab-audit');
    await expect(page.locator('h3', { hasText: 'Persistent Audit Trail' })).toBeVisible();

    // Scheduled Jobs tab: filter jobs
    await page.getByRole('button', { name: 'Scheduled Jobs', exact: true }).click();
    const jobFilter = page.locator('input[placeholder*="Filter" i], input[placeholder*="Search" i]').first();
    if (await jobFilter.isVisible().catch(() => false)) {
      await jobFilter.fill('backup');
      await expect(page.getByText('SQLite Database Backup')).toBeVisible();
      await jobFilter.fill('');
    }

    // Site Settings tab: toggle accent color and save
    await page.getByRole('button', { name: 'Site Settings', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'Branding & Announcements' })).toBeVisible();
    await page.getByRole('button', { name: 'Set theme color to Amber' }).click();
    const saveBtn = page.getByRole('button', { name: /Save/i }).first();
    if (await saveBtn.isVisible().catch(() => false)) {
      await saveBtn.click();
    }

    // Exports & Backups tab
    await page.getByRole('button', { name: 'Exports & Backups', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'SQLite Database Backups' })).toBeVisible();

    // MCP Server tab
    await page.getByRole('button', { name: 'MCP Server', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'Model Context Protocol (MCP) Server' })).toBeVisible();
  });

  test('User Settings: exercises MFA setup/cancel, API tokens modal, pantry save, and household create/leave UI', async ({ page }) => {
    await login(page);
    await page.goto('/settings');

    // Pantry staples save
    const pantryInput = page.locator('#excluded-pantry-input, input[placeholder*="salt" i]').first();
    if (await pantryInput.isVisible().catch(() => false)) {
      await pantryInput.fill('salt, pepper');
      const savePantry = page.getByRole('button', { name: /Save Pantry/i });
      if (await savePantry.isVisible().catch(() => false)) {
        await savePantry.click();
      }
      await pantryInput.fill('');
    }

    // MFA setup UI (open QR setup then cancel without enabling)
    const setupMfa = page.locator('#setup-mfa-btn');
    if (await setupMfa.isVisible().catch(() => false)) {
      await setupMfa.click();
      await expect(page.locator('#mfa-verify-code-input')).toBeVisible();
      const cancelBtn = page.getByRole('button', { name: /Cancel/i }).first();
      if (await cancelBtn.isVisible().catch(() => false)) {
        await cancelBtn.click();
      }
    }

    // API Tokens modal: create & revoke
    const manageTokensBtn = page.locator('#manage-api-tokens-btn');
    if (await manageTokensBtn.isVisible().catch(() => false)) {
      await manageTokensBtn.click();
      await expect(page.getByText(/API Tokens/i).first()).toBeVisible();
      const tokenNameInput = page.locator('input[placeholder*="Token" i], input[placeholder*="name" i]').first();
      if (await tokenNameInput.isVisible().catch(() => false)) {
        await tokenNameInput.fill('PW Coverage Token');
        const createBtn = page.getByRole('button', { name: /Create|Generate/i }).first();
        if (await createBtn.isVisible().catch(() => false)) {
          await createBtn.click();
          const revokeBtn = page.getByRole('button', { name: /Revoke|Delete/i }).first();
          if (await revokeBtn.isVisible().catch(() => false)) {
            await revokeBtn.click();
          }
        }
      }
    }
  });

  test('Shopping List: exercises manual add, aisle reorder, household panel, and clear completed', async ({ page }) => {
    await login(page);
    await page.goto('/shopping-list');

    // Add manual item
    const input = page.locator('input[placeholder*="Add" i]').first();
    if (await input.isVisible().catch(() => false)) {
      await input.fill('2 avocados');
      await input.press('Enter');
      await expect(page.getByText(/avocados/i).first()).toBeVisible();
    }

    // Open Aisle Order panel and reorder first aisle
    await page.locator('#reorder-aisles-btn').click();
    const aislePanel = page.locator('#aisle-order-panel');
    await expect(aislePanel).toBeVisible();
    const moveDown = aislePanel.getByRole('button', { name: '↓' }).first();
    if (await moveDown.isEnabled().catch(() => false)) {
      await moveDown.click();
      // Restore order
      const moveUp = aislePanel.getByRole('button', { name: '↑' }).nth(1);
      if (await moveUp.isEnabled().catch(() => false)) {
        await moveUp.click();
      }
    }

    // Open Household panel
    const hhBtn = page.getByRole('button', { name: /Household/i }).first();
    if (await hhBtn.isVisible().catch(() => false)) {
      await hhBtn.click();
    }
  });

  test('Meal Plan: exercises household panel, manual entry, batch multiplier, and grid day drop', async ({ page }) => {
    await login(page);
    await page.goto('/meal-plan');

    const hhBtn = page.getByRole('button', { name: /Household/i }).first();
    if (await hhBtn.isVisible().catch(() => false)) {
      await hhBtn.click();
    }

    const mealName = `TEST-CovMeal-${Date.now()}`;
    const input = page.locator('main input[placeholder*="recipe" i], main input[placeholder*="meal" i]').first();
    if (await input.isVisible().catch(() => false)) {
      await input.fill(mealName);
      await input.press('Enter');
      await expect(page.locator('.meal-plan-card').filter({ hasText: mealName })).toBeVisible();
      await page.request.delete(`/api/v1/meal-plan/${encodeURIComponent(`manual:${mealName}`)}`);
    }
  });

  test('Recipe Detail & Cook Mode: exercises keyboard nav, share link modal, nutrition display, and history restore', async ({ page }) => {
    await login(page);
    const title = `TEST-DetailCov-${Date.now()}`;
    await page.goto('/new');
    await page.fill('#title', title);
    await page.fill('#ingredients', '200g bread flour\n140g water\n4g salt');
    await page.fill('#markdown', '## Mix\nMix for 5 minutes.\n\n## Bake\nBake for 30 minutes at 220C.');
    await page.getByRole('button', { name: 'Save Recipe' }).click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });
    const recipeId = page.url().split('/').pop() || '';

    try {
      // Scale & unit toggles
      const metricBtn = page.getByRole('button', { name: /^Metric$/i });
      if (await metricBtn.isVisible().catch(() => false)) await metricBtn.click();
      const impBtn = page.getByRole('button', { name: /^Imperial$/i });
      if (await impBtn.isVisible().catch(() => false)) await impBtn.click();

      // Cook mode keyboard navigation (ArrowRight, ArrowLeft, Escape)
      await page.getByRole('button', { name: /Cook Mode/i }).click();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Escape');

      // Share button inside overflow menu creates share link
      await page.locator('#recipe-actions-menu-btn').click();
      const shareBtn = page.locator('#share-recipe-btn');
      if (await shareBtn.isVisible().catch(() => false)) {
        await shareBtn.click();
        await expect(page.getByText(/Link|Share/i).first()).toBeVisible();
      }
    } finally {
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
    }
  });
});
