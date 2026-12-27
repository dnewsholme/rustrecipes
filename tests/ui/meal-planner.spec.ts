import { test, expect } from './coverage';
import { login, createRecipeFromFixture } from './helpers';

test.describe('Meal Planner', () => {
  test.beforeEach(async ({ page }) => {
    page.on('console', msg => console.log('PAGE LOG:', msg.text()));
    page.on('pageerror', err => console.error('PAGE ERROR:', err.message));

    await login(page);
    await page.request.delete('/api/v1/meal-plan', {
      headers: { Origin: 'http://localhost:3000' },
    });
    await createRecipeFromFixture(page, 'tests/fixtures/test-recipe.md');
    await page.goto('/');
  });

  test('should add recipes from home screen, manage custom entries, links, and clear on /meal-plan', async ({ page }) => {
    const checkboxes = page.locator('.recipe-select-checkbox');
    await checkboxes.first().waitFor();

    const recipeCard = page.locator('.recipe-card').first();
    const recipeTitle = await recipeCard.locator('h3').innerText();

    await checkboxes.first().check();

    // Verify action bar appears
    const bar = page.locator('#shopping-list-bar');
    await expect(bar).toBeVisible();

    const addBtn = page.locator('button:has-text("Add to Planned Meals")');
    await addBtn.click();

    // Selection persists! Click Deselect All button
    await expect(bar).toBeVisible();
    await page.locator('#deselect-all-btn').click();
    await expect(bar).not.toBeVisible();

    // Navigate to dedicated /meal-plan page
    await page.goto('/meal-plan');

    const mealCards = page.locator('.meal-plan-card');
    await expect(mealCards).toHaveCount(1);
    await expect(mealCards.first()).toContainText(recipeTitle);
    await expect(mealCards.first().locator('button:has-text("View Recipe")')).toBeVisible();

    // Test adding manual free-form entry
    const manualInput = page.locator('#manual-meal-input');
    await manualInput.fill('Burger Night');
    await manualInput.press('Enter');

    await expect(mealCards).toHaveCount(2);
    const manualCard = mealCards.filter({ hasText: 'Burger Night' });
    await expect(manualCard).toBeVisible();
    await expect(manualCard.locator('button:has-text("View Recipe")')).toHaveCount(0);

    // Clear Planner on /meal-plan
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('button:has-text("Clear")').click();
    await expect(mealCards).toHaveCount(0);
  });

  test('should allow removing a single item from /meal-plan', async ({ page }) => {
    const checkboxes = page.locator('.recipe-select-checkbox');
    await checkboxes.first().waitFor();
    const recipeCard = page.locator('.recipe-card').first();
    const recipeTitle = await recipeCard.locator('h3').innerText();
    await checkboxes.first().check();
    await page.locator('button:has-text("Add to Planned Meals")').click();

    await page.goto('/meal-plan');
    const manualInput = page.locator('#manual-meal-input');
    await manualInput.fill('Burger Night');
    await manualInput.press('Enter');

    const mealCards = page.locator('.meal-plan-card');
    await expect(mealCards).toHaveCount(2);

    // Remove manual entry ("Burger Night")
    const manualCard = mealCards.filter({ hasText: 'Burger Night' });
    await manualCard.locator('button[title="Remove from meal plan"]').click();

    await expect(mealCards).toHaveCount(1);
    await expect(mealCards.first()).toContainText(recipeTitle);

    // Reload to verify persistence
    await page.reload();
    await expect(mealCards).toHaveCount(1);
    await expect(mealCards.first()).toContainText(recipeTitle);

    // Remove remaining recipe
    await mealCards.first().locator('button[title="Remove from meal plan"]').click();
    await expect(mealCards).toHaveCount(0);
  });

  test('should only show View Recipe button on /meal-plan page for items linked to a recipe', async ({ page }) => {
    const checkboxes = page.locator('.recipe-select-checkbox');
    await checkboxes.first().waitFor();
    const recipeCard = page.locator('.recipe-card').first();
    const recipeTitle = await recipeCard.locator('h3').innerText();
    await checkboxes.first().check();
    await page.locator('button:has-text("Add to Planned Meals")').click();

    await page.goto('/meal-plan');
    const manualInput = page.locator('#manual-meal-input');
    await manualInput.fill('Burger Night');
    await manualInput.press('Enter');

    const mealPlanCards = page.locator('main .meal-plan-card');
    await expect(mealPlanCards).toHaveCount(2);

    const linkedCard = mealPlanCards.filter({ hasText: recipeTitle });
    const manualCard = mealPlanCards.filter({ hasText: 'Burger Night' });
    await expect(linkedCard.locator('button:has-text("View Recipe")')).toBeVisible();
    await expect(manualCard.locator('button:has-text("View Recipe")')).toHaveCount(0);
  });

  test('should allow adding meals with autocomplete and custom entries on the /meal-plan screen', async ({ page }) => {
    const recipeCard = page.locator('.recipe-card').first();
    const recipeTitle = await recipeCard.locator('h3').innerText();
    const truncatedTitle = recipeTitle.substring(0, Math.min(recipeTitle.length, 5));

    await page.goto('/meal-plan');

    // 1. Type partial recipe title and select from autocomplete suggestions
    const manualInput = page.locator('#manual-meal-input');
    await expect(manualInput).toBeVisible();
    await manualInput.fill(truncatedTitle);

    const suggestionsDiv = page.locator('#manual-meal-suggestions');
    await expect(suggestionsDiv).toBeVisible();
    const suggestionItem = suggestionsDiv.locator('div', { hasText: recipeTitle }).first();
    await expect(suggestionItem).toBeVisible();
    await suggestionItem.click();
    await expect(suggestionsDiv).not.toBeVisible();

    await page.locator('form button[type="submit"]:has-text("Add")').click();

    // 2. Also add a custom free-form meal directly on /meal-plan
    await manualInput.fill('Taco Tuesday');
    await manualInput.press('Enter');

    const mealPlanCards = page.locator('main .meal-plan-card');
    await expect(mealPlanCards).toHaveCount(2);

    const linkedCard = mealPlanCards.filter({ hasText: recipeTitle });
    const manualCard = mealPlanCards.filter({ hasText: 'Taco Tuesday' });
    await expect(linkedCard.locator('button:has-text("View Recipe")')).toBeVisible();
    await expect(manualCard.locator('button:has-text("View Recipe")')).toHaveCount(0);
  });

  test('should place added meals in Unassigned and allow drag-and-drop onto days of the week', async ({ page }) => {
    await page.goto('/meal-plan');

    const manualInput = page.locator('#manual-meal-input');
    await manualInput.fill('Pizza Night');
    await manualInput.press('Enter');
    await manualInput.fill('Roast Chicken');
    await manualInput.press('Enter');

    const unassignedZone = page.locator('#meal-day-unassigned');
    const mondayZone = page.locator('#meal-day-monday');
    const fridayZone = page.locator('#meal-day-friday');

    // Both added meals should start in Unassigned
    await expect(unassignedZone.locator('.meal-plan-card')).toHaveCount(2);
    await expect(mondayZone.locator('.meal-plan-card')).toHaveCount(0);
    await expect(fridayZone.locator('.meal-plan-card')).toHaveCount(0);

    // Drag "Pizza Night" onto Friday and "Roast Chicken" onto Monday
    const pizzaCard = unassignedZone.locator('.meal-plan-card', { hasText: 'Pizza Night' });
    await pizzaCard.dragTo(fridayZone);

    await expect(fridayZone.locator('.meal-plan-card', { hasText: 'Pizza Night' })).toBeVisible();
    await expect(unassignedZone.locator('.meal-plan-card')).toHaveCount(1);

    const chickenCard = unassignedZone.locator('.meal-plan-card', { hasText: 'Roast Chicken' });
    await chickenCard.dragTo(mondayZone);

    await expect(mondayZone.locator('.meal-plan-card', { hasText: 'Roast Chicken' })).toBeVisible();
    await expect(unassignedZone.locator('.meal-plan-card')).toHaveCount(0);

    // Reload to verify server-side persistence of day assignments
    await page.reload();
    await expect(fridayZone.locator('.meal-plan-card', { hasText: 'Pizza Night' })).toBeVisible();
    await expect(mondayZone.locator('.meal-plan-card', { hasText: 'Roast Chicken' })).toBeVisible();
    await expect(unassignedZone.locator('.meal-plan-card')).toHaveCount(0);

    // Drag "Pizza Night" back to Unassigned
    const fridayPizza = fridayZone.locator('.meal-plan-card', { hasText: 'Pizza Night' });
    await fridayPizza.evaluate((el, targetSel) => {
      const target = document.querySelector(targetSel)!;
      const dt = new DataTransfer();
      el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      el.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, '#meal-day-unassigned');
    await expect(unassignedZone.locator('.meal-plan-card', { hasText: 'Pizza Night' })).toBeVisible();
    await expect(fridayZone.locator('.meal-plan-card')).toHaveCount(0);
  });

  test('should add to plan from the recipe detail page and toggle plan state', async ({ page }) => {
    // 1. Go to home page and get the title of the first recipe
    await page.goto('/');
    const recipeCard = page.locator('.recipe-card').first();
    const recipeTitle = await recipeCard.locator('h3').innerText();

    // 2. Click to open the recipe detail page
    await recipeCard.locator('h3').click();
    await page.waitForURL(/\/recipe\//);

    // 3. Open overflow actions menu and locate "Add to Plan" button
    await page.locator('#recipe-actions-menu-btn').click();
    const planBtn = page.locator('#recipe-detail-plan-btn');
    await expect(planBtn).toBeVisible();
    await expect(planBtn).toContainText('Add to Plan');
    await expect(planBtn).not.toHaveClass(/dropdown-item-active/);

    // 4. Click "Add to Plan" (menu closes)
    await planBtn.click();

    // 5. Re-open overflow menu to verify button updated to "Planned" with active style
    await page.locator('#recipe-actions-menu-btn').click();
    await expect(page.locator('#recipe-detail-plan-btn')).toContainText('Planned');
    await expect(page.locator('#recipe-detail-plan-btn')).toHaveClass(/dropdown-item-active/);

    // 6. Navigate to /meal-plan and verify the recipe is present
    await page.goto('/meal-plan');
    const unassignedZone = page.locator('#meal-day-unassigned');
    await expect(unassignedZone.locator('.meal-plan-card', { hasText: recipeTitle })).toBeVisible();

    // 7. Go back to the recipe detail page and click "Planned" to remove it
    await page.goto('/');
    const sameRecipeCard = page.locator('.recipe-card').first();
    await sameRecipeCard.locator('h3').click();
    await page.waitForURL(/\/recipe\//);

    await page.locator('#recipe-actions-menu-btn').click();
    const plannedBtn = page.locator('#recipe-detail-plan-btn');
    await expect(plannedBtn).toContainText('Planned');
    await expect(plannedBtn).toHaveClass(/dropdown-item-active/);

    await plannedBtn.click();
    await page.locator('#recipe-actions-menu-btn').click();
    await expect(page.locator('#recipe-detail-plan-btn')).toContainText('Add to Plan');
    await expect(page.locator('#recipe-detail-plan-btn')).not.toHaveClass(/dropdown-item-active/);

    // 8. Verify it was removed from /meal-plan
    await page.goto('/meal-plan');
    await expect(page.locator('#meal-day-unassigned').locator('.meal-plan-card', { hasText: recipeTitle })).toHaveCount(0);
  });

  test('should suggest meals for empty days when clicking Suggest Week', async ({ page }) => {
    await page.goto('/meal-plan');
    await expect(page.locator('.meal-plan-card')).toHaveCount(0);

    await page.locator('#meal-plan-suggest-btn').click();
    await expect(page.locator('#meal-day-monday .meal-plan-card')).toHaveCount(1);
    const suggestedCount = await page.locator('.meal-plan-card').count();
    expect(suggestedCount).toBeGreaterThan(0);

    // Reload and confirm the suggested meal persisted on the backend
    await page.reload();
    await expect(page.locator('#meal-day-monday .meal-plan-card')).toHaveCount(1);
  });

  test('should exclude desserts when clicking Suggest Week', async ({ page }) => {
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: 'TEST Chocolate Brownie Sundae',
        tags: ['dessert'],
        ingredients: ['200g dark chocolate'],
        markdown: 'Bake and serve.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const dessert = await createRes.json();

    try {
      await page.goto('/meal-plan');
      await expect(page.locator('.meal-plan-card')).toHaveCount(0);

      await page.locator('#meal-plan-suggest-btn').click();
      await expect(page.locator('#meal-day-monday .meal-plan-card')).toHaveCount(1);
      const count = await page.locator('.meal-plan-card').count();
      expect(count).toBeGreaterThanOrEqual(1);
      await expect(
        page.locator('.meal-plan-card', { hasText: 'TEST Chocolate Brownie Sundae' })
      ).toHaveCount(0);
    } finally {
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(dessert.id)}`);
    }
  });
});
