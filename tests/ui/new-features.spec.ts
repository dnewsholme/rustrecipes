import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Scheduled Job Logs, Nutrition Fields, and Allergen Warnings', () => {
  test.describe.configure({ mode: 'serial' });

  test('Admin Scheduled Jobs: shows intro cleanup & nutrition backfill, runs job, views/filters/clears logs', async ({ page }) => {
    await login(page);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Scheduled Jobs', exact: true }).click();

    await expect(page.getByText('Recipe Intro Cleanup')).toBeVisible();
    await expect(page.getByText('Recipe Nutrition Backfill')).toBeVisible();

    // Expand logs panel for Recipe Intro Cleanup
    await page.click('#logs-job-recipe_intro_cleanup-btn');
    const panel = page.locator('#job-logs-panel-recipe_intro_cleanup');
    await expect(panel).toBeVisible();

    // Run job now and verify a log entry appears with email trigger
    await page.click('#run-job-recipe_intro_cleanup-btn');
    await expect(panel.getByText(/Scanned \d+ unprocessed recipe/i).first()).toBeVisible({ timeout: 15000 });
    await expect(panel.getByText(/OK/).first()).toBeVisible();
    await expect(panel.locator('code').first()).toContainText('@');

    // Errors-only filter hides OK runs
    await page.click('#job-logs-errors-only-recipe_intro_cleanup');
    await expect(panel.getByText('No error logs recorded for this job.')).toBeVisible();
    await page.click('#job-logs-errors-only-recipe_intro_cleanup');
    await expect(panel.getByText(/OK/).first()).toBeVisible();

    // Clear logs and verify empty state
    await page.click('#clear-job-logs-recipe_intro_cleanup-btn');
    await expect(panel.getByText(/No run logs recorded yet/i)).toBeVisible();

    // Reset queue button works
    await page.click('#reset-job-recipe_nutrition_backfill-btn');
    await expect(page.getByText(/Reset \d+ processed recipe/i)).toBeVisible();
  });

  test('Recipe Editor nutrition fields, macro split, and allergen warnings (synonyms + card badge + detail banner)', async ({ page }) => {
    await login(page);

    // 1. Configure allergens in User Settings
    await page.goto('/settings');
    const allergenInput = page.locator('#pref-allergens');
    await expect(allergenInput).toBeVisible();
    await allergenInput.fill('dairy, egg');
    await page.click('#save-allergens-btn');
    await expect(page.getByText('Allergens saved.')).toBeVisible();

    // 2. Create a recipe with editable nutrition fields + butter (dairy synonym) + egg in directions
    const recipeTitle = `Allergen Test Pastry ${Date.now()}`;
    await page.goto('/new');
    await page.fill('#title', recipeTitle);
    await page.fill('#ingredients', '200g flour\n100g unsalted butter\n1 tbsp sugar');
    await page.fill('#markdown', '## Instructions\n1. Mix dough.\n2. Brush with egg wash and bake.');

    // Fill nutrition fields
    await page.fill('#nutrition-calories', '400');
    await page.fill('#nutrition-protein_g', '10');
    await page.fill('#nutrition-carbs_g', '50');
    await page.fill('#nutrition-fat_g', '18');
    await page.fill('#nutrition-fiber_g', '3');
    await page.fill('#nutrition-sugar_g', '12');
    await page.fill('#nutrition-sodium_mg', '250');

    await page.click('#save-recipe-btn');

    // 3. Verify nutrition bar, source badge, macro split, and allergen warning banner on RecipeDetail
    await expect(page.locator('#recipe-nutrition-bar')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#recipe-nutrition-bar')).toContainText('400 kcal');
    await expect(page.locator('#recipe-nutrition-source')).toContainText('Manual');
    await expect(page.locator('#recipe-macro-split')).toBeVisible();
    await expect(page.locator('#recipe-macro-split')).toContainText('Macros:');

    const banner = page.locator('#recipe-allergen-warning');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('dairy');
    await expect(banner).toContainText('egg');
    await expect(banner).toContainText('unsalted butter');

    // 4. Verify allergen badge appears on the home recipe card and Hide my allergens filter works
    await page.goto('/');
    const card = page.locator('.recipe-card', { hasText: recipeTitle });
    await expect(card).toBeVisible({ timeout: 10000 });
    await expect(card.locator('.recipe-allergen-badge')).toBeVisible();
    await expect(card.locator('.recipe-allergen-badge')).toContainText('dairy');

    await page.click('#hide-allergens-toggle-btn');
    await expect(card).toHaveCount(0);
    await page.click('#hide-allergens-toggle-btn');
    await expect(card).toBeVisible();

    // 5. Clean up test recipe and clear allergens setting
    await card.click();
    await page.waitForURL(/\/recipe\//, { timeout: 10000 });
    await page.locator('#recipe-actions-menu-btn').click();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.waitForURL('/', { timeout: 10000 });

    await page.goto('/settings');
    await page.locator('#pref-allergens').fill('');
    await page.click('#save-allergens-btn');
    await expect(page.getByText('Allergens saved.')).toBeVisible();
  });
});
