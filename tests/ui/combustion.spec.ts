import { test, expect } from './coverage';
import { login } from './helpers';
import * as path from 'path';

test.describe('Combustion Data', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('can create recipe with combustion data and verify graph', async ({ page }) => {
    // Navigate to create new recipe page
    await page.click('#add-recipe-dropdown-btn');
    await page.click('text=Create New');

    // Fill in basic info
    await page.fill('#title', 'Roast Chicken with Probe');
    await page.fill('#tags', 'chicken, combustion');
    await page.fill('#ingredients', '1 whole chicken\nSalt\nPepper');

    // Upload combustion CSV fixture
    const csvPath = path.resolve(__dirname, '../fixtures/ProbeData_1000A717_20260503135928.csv');
    await page.setInputFiles('#combustion_csv_upload', csvPath);

    // Save recipe and wait for redirect
    await Promise.all([
      page.waitForURL(/\/recipe\//, { timeout: 30000 }),
      page.getByRole('button', { name: 'Save Recipe' }).click()
    ]);
    await expect(page.locator('h1')).toContainText('Roast Chicken with Probe');

    // Determine if we are in mobile layout (where tabs are used)
    const isMobile = await page.evaluate(() => window.innerWidth <= 768);

    // Switch to Graph tab if on mobile
    if (isMobile) {
      const graphTab = page.locator('button.tab-btn:has-text("Graph")');
      await graphTab.click({ force: true });
      // Wait for the tab to actually become active in the DOM
      await page.waitForSelector('#graph-tab.active', { timeout: 10000 });
    }

    // Wait for the CSV data to be parsed and the chart to be initialized
    // This is crucial for Safari which might be slower with the microtask queue
    await page.waitForFunction(() => (window as any).combustionRawData !== null, { timeout: 10000 });

    // Verify chart exists and is visible
    const chart = page.locator('#combustionChart');
    await page.waitForFunction(() => {
        const el = document.getElementById('combustionChart');
        return el && el.clientWidth > 0;
    }, { timeout: 10000 });
    await expect(chart).toBeVisible();

    // Verify initial axis labels (defaults to Celsius)
    // Note: We check the Chart.js instance directly since text in canvas isn't in DOM
    await page.waitForFunction(() => (window as any).combustionChart?.options?.scales?.x?.title?.text !== undefined, { timeout: 10000 });
    let xAxisTitle = await page.evaluate(() => (window as any).combustionChart.options.scales.x.title.text);
    expect(xAxisTitle).toBe('Time (min)');

    await page.waitForFunction(() => (window as any).combustionChart?.options?.scales?.y?.title?.text !== undefined, { timeout: 10000 });
    let yAxisTitle = await page.evaluate(() => (window as any).combustionChart.options.scales.y.title.text);
    expect(yAxisTitle).toBe('Temperature (°C)');

    // Switch to Fahrenheit and verify label updates
    if (isMobile) {
      await page.locator('button.tab-btn:has-text("Ingredients")').click({ force: true });
      await page.waitForSelector('#ingredients-tab.active');
    }
    await page.click('#temp-f');
    
    // Check graph again
    if (isMobile) {
      const graphTab = page.locator('button.tab-btn:has-text("Graph")');
      await graphTab.click({ force: true });
      await page.waitForSelector('#graph-tab.active');
    }
    yAxisTitle = await page.evaluate(() => (window as any).combustionChart.options.scales.y.title.text);
    expect(yAxisTitle).toBe('Temperature (°F)');

    // Switch back to Celsius
    if (isMobile) {
      await page.locator('button.tab-btn:has-text("Ingredients")').click({ force: true });
      await page.waitForSelector('#ingredients-tab.active');
    }
    await page.click('#temp-c');
    if (isMobile) {
      const graphTab = page.locator('button.tab-btn:has-text("Graph")');
      await graphTab.click({ force: true });
      await page.waitForSelector('#graph-tab.active');
    }
    yAxisTitle = await page.evaluate(() => (window as any).combustionChart.options.scales.y.title.text);
    expect(yAxisTitle).toBe('Temperature (°C)');
  });

  test('combustion page settings drawer, unit toggle, multi-probe picker, and session persistence', async ({ page }) => {
    await page.goto('/combustion');
    await expect(page.locator('#live-probe-panel')).toBeVisible();

    // API button should no longer be on the main probe panel
    await expect(page.locator('#live-probe-panel').getByRole('button', { name: 'API', exact: true })).toHaveCount(0);

    // Open Settings drawer -> Connection & Info tab and verify GATT + MeatNet controls live inside it
    await page.click('#probe-settings-toggle-btn');
    await expect(page.locator('#probe-settings-panel')).toBeVisible();
    await page.locator('#probe-settings-panel').getByRole('button', { name: 'Connection & Info' }).click();
    await expect(page.locator('#probe-settings-panel #probe-connect-gatt-btn')).toBeVisible();
    await expect(page.locator('#probe-settings-panel #probe-meatnet-toggle')).toBeVisible();

    // Push two live probes via API to verify multi-probe picker and session persistence
    await page.evaluate(async () => {
      await fetch('/api/v1/combustion/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ probe_id: '*', action: 'clear' }),
      });
      await fetch('/api/v1/combustion/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ probe_id: 'ui-probe-a', core_c: 48.0, surface_c: 65.0, ambient_c: 120.0 }),
      });
      await fetch('/api/v1/combustion/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ probe_id: 'ui-probe-b', core_c: 61.5, surface_c: 78.0, ambient_c: 135.0 }),
      });
    });

    await page.click('#probe-connect-stream-btn');
    await expect(page.locator('#live-probe-stream-picker')).toBeVisible({ timeout: 10000 });
    await page.locator('#live-probe-stream-picker button', { hasText: 'ui-probe-b' }).click();
    await page.evaluate(async () => {
      await fetch('/api/v1/combustion/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ probe_id: 'ui-probe-b', core_c: 61.5, surface_c: 78.0, ambient_c: 135.0 }),
      });
    });
    await expect(page.locator('#live-probe-core-temp')).toContainText('61.5', { timeout: 10000 });

    // Unit toggle flips °C -> °F and converts pull target input
    const pullInput = page.locator('#live-probe-panel input[type="number"]').first();
    await pullInput.fill('55');
    await page.click('#probe-unit-toggle-btn');
    await expect(page.locator('#probe-unit-toggle-btn')).toContainText('°F');
    await expect(pullInput).toHaveValue('131');

    // Session persistence across reload
    await page.reload();
    await expect(page.locator('#live-probe-panel')).toBeVisible();
    await expect(page.locator('#live-probe-core-temp')).toContainText('61.5', { timeout: 10000 });

    // Clean up test live probes
    await page.evaluate(async () => {
      await fetch('/api/v1/combustion/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ probe_id: '*', action: 'clear' }),
      });
    });
  });

  test('cooking history page and tabbed settings layout controls', async ({ page }) => {
    await page.goto('/history');
    await expect(page.locator('#cooking-history-page')).toBeVisible();
    await page.click('#history-tab-insights');
    await expect(page.locator('#cooking-insights-panel')).toBeVisible();
    await expect(page.locator('#cooking-insights-panel')).toContainText('Nutrition Snapshot');

    await page.goto('/settings');
    await expect(page.locator('#settings-tab-general')).toBeVisible();
    await page.click('#settings-tab-layout');
    await expect(page.locator('#visible-sections-settings')).toBeVisible();
    await expect(page.locator('#reset-layout-btn')).toBeVisible();

    // Hide Cooking Temps and verify toggle updates
    const tempsToggle = page.locator('#toggle-section-temps');
    await expect(tempsToggle).toContainText('Shown');
    await tempsToggle.click();
    await expect(tempsToggle).toContainText('Hidden');

    // Reset layout back to defaults
    await page.click('#reset-layout-btn');
    await expect(tempsToggle).toContainText('Shown');
  });

  test('combustion page header controls, recipe picker, and probe history CRUD', async ({ page }) => {
    const uniqueTitle = `Combustion Coverage Steak ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: uniqueTitle,
        ingredients: ['1 ribeye steak'],
        markdown: '1. Sear and rest.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const createdRecipe = await createRes.json();
    const recipeId = createdRecipe.id;

    // Seed an unassigned Combustion cook log with telemetry
    const seedRes = await page.request.post('/api/v1/recipes/unassigned/cook-log', {
      data: {
        rating: 4,
        note: 'Initial probe coverage test',
        combustion_csv: '/uploads/coverage-probe-test.csv',
        cook_duration_sec: 1800,
        pull_temp_c: 52.0,
        peak_temp_c: 55.5,
        carryover_c: 3.5,
      },
    });
    expect(seedRes.ok()).toBeTruthy();

    await page.goto('/combustion');
    await expect(page.locator('#combustion-page-view')).toBeVisible();

    // Header °F / °C toggle
    await page.locator('#combustion-page-view').getByRole('button', { name: '°F', exact: true }).first().click();
    await page.locator('#combustion-page-view').getByRole('button', { name: '°C', exact: true }).first().click();

    // Target RecipePicker search, empty state, and selection (exercises suggestedTargetC)
    const targetPicker = page.locator('#combustion-target-recipe-select');
    await targetPicker.fill('zzz-no-match-xyz');
    await expect(page.locator('text=No matching recipes')).toBeVisible();
    await targetPicker.fill(uniqueTitle);
    await page.locator('#combustion-page-view ul button', { hasText: uniqueTitle }).first().click();

    // Switch to Probe Histories tab
    await page.click('#combustion-tab-history');
    await expect(page.getByText('Combustion Cook Histories')).toBeVisible();
    await expect(page.getByText('Total Cooks')).toBeVisible();
    await expect(page.getByText('Avg Carryover')).toBeVisible();
    await expect(page.getByText('Longest Cook')).toBeVisible();

    // Filter pills & search box
    await page.click('#history-filter-unassigned-btn');
    await page.click('#history-filter-all-btn');
    const searchInput = page.locator('input[placeholder="Search cook histories by recipe or note…"]');
    await searchInput.fill('zzz-no-history-match');
    await expect(page.getByText('No cook histories match your search.')).toBeVisible();
    await searchInput.fill('Initial probe coverage test');

    const entryRow = page.locator('#combustion-page-view ul > li').first();
    await expect(entryRow).toContainText('Initial probe coverage test');

    // Edit note & rating inline (Cancel + Save)
    await entryRow.getByRole('button', { name: 'Edit cook' }).click();
    await entryRow.getByRole('button', { name: 'Cancel' }).click();
    await entryRow.getByRole('button', { name: 'Edit cook' }).click();
    await entryRow.locator('div[aria-label="Edit rating"] button').nth(4).click();
    const noteInput = entryRow.locator('input[placeholder="Add a note about this cook…"]');
    await noteInput.fill('Updated juicy steak');
    await entryRow.getByRole('button', { name: 'Save' }).click();

    await searchInput.fill('Updated juicy steak');
    const updatedRow = page.locator('#combustion-page-view ul > li').first();
    await expect(updatedRow).toContainText('Updated juicy steak');

    // Expand / collapse inline chart
    await updatedRow.getByRole('button', { name: 'Show Chart' }).click();
    await expect(updatedRow.getByRole('button', { name: 'Hide Chart' })).toBeVisible();
    await updatedRow.getByRole('button', { name: 'Hide Chart' }).click();

    // Link unassigned cook to the created recipe (moves instead of duplicating)
    const assocPicker = updatedRow.locator('input[placeholder="Search recipe…"]');
    await assocPicker.fill(uniqueTitle);
    await updatedRow.locator('ul button', { hasText: uniqueTitle }).first().click();
    await updatedRow.getByRole('button', { name: 'Link to Cook Log' }).click();
    await expect(page.locator('#combustion-page-view li', { hasText: uniqueTitle }).first()).toBeVisible({ timeout: 10000 });

    // Delete the linked cook history entry
    const linkedRow = page.locator('#combustion-page-view li', { hasText: uniqueTitle }).first();
    page.once('dialog', (d) => d.accept());
    await linkedRow.locator('button[aria-label="Delete cook history entry"]').click();
    await expect(linkedRow).toHaveCount(0);

    // Clean up test recipe
    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('can save, display, convert, and clear optional desired cook temp and pull temp on recipes', async ({ page }) => {
    const title = `UI Temp Roast Lamb ${Date.now()}`;
    await page.click('#add-recipe-dropdown-btn');
    await page.click('text=Create New');

    await page.fill('#title', title);
    await page.fill('#tags', 'lamb, roast');
    await page.fill('#ingredients', '2kg leg of lamb\n500ml chicken stock');
    await page.fill('#markdown', '1. Roast until pull temp.');
    await page.fill('#desired_cook_temp', '60');
    await page.fill('#pull_temp', '51');

    await Promise.all([
      page.waitForURL(/\/recipe\//, { timeout: 30000 }),
      page.getByRole('button', { name: 'Save Recipe' }).click(),
    ]);
    const recipeUrl = page.url();
    const recipeId = recipeUrl.split('/recipe/')[1]?.split(/[?#]/)[0];

    await expect(page.locator('#recipe-pull-temp-badge')).toContainText('51°C');
    await expect(page.locator('#recipe-desired-cook-temp-badge')).toContainText('60°C');

    // Toggle to Fahrenheit on detail page
    await page.click('#temp-f');
    await expect(page.locator('#recipe-pull-temp-badge')).toContainText('123.8°F');
    await expect(page.locator('#recipe-desired-cook-temp-badge')).toContainText('140°F');
    await page.click('#temp-c');

    // Disconnected /combustion selection loads pull temp & SafeCook without Bluetooth error
    await page.goto('/combustion');
    await expect(page.locator('#live-probe-panel')).toBeVisible();
    const targetPicker = page.locator('#combustion-target-recipe-select');
    await targetPicker.fill(title);
    await page.locator('#combustion-page-view ul button', { hasText: title }).first().click();

    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Rest Start 51.0°C');
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Cook 60.0°C');
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Lamb Cuts');
    await page.click('#probe-settings-toggle-btn');
    await expect(page.locator('#probe-settings-panel input[type="number"]').first()).toHaveValue('51');
    await expect(page.locator('#probe-safecook-select')).toHaveValue('5');

    // Edit recipe: verify pre-filled, convert units in editor, then clear both optional temps
    await page.goto(`/recipe/${recipeId}`);
    await page.getByRole('button', { name: 'Edit' }).first().click();
    await expect(page.locator('#desired_cook_temp')).toHaveValue('60');
    await expect(page.locator('#pull_temp')).toHaveValue('51');
    await page.click('#editor-temp-unit-f');
    await expect(page.locator('#desired_cook_temp')).toHaveValue('140');
    await expect(page.locator('#pull_temp')).toHaveValue('123.8');
    await page.click('#editor-temp-unit-c');
    await expect(page.locator('#desired_cook_temp')).toHaveValue('60');
    await expect(page.locator('#pull_temp')).toHaveValue('51');

    await page.fill('#desired_cook_temp', '');
    await page.fill('#pull_temp', '');
    await Promise.all([
      page.waitForURL(/\/recipe\//, { timeout: 30000 }),
      page.getByRole('button', { name: 'Save Recipe' }).click(),
    ]);
    await expect(page.locator('#recipe-pull-temp-badge')).toHaveCount(0);
    await expect(page.locator('#recipe-desired-cook-temp-badge')).toHaveCount(0);

    if (recipeId) {
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
    }
  });

  test('can manually edit pull temp in cooking history and combustion probe histories', async ({ page }) => {
    const uniqueTitle = `Pull Temp Edit Lamb ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: uniqueTitle,
        ingredients: ['1 leg of lamb'],
        markdown: '1. Roast lamb.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const createdRecipe = await createRes.json();
    const recipeId = createdRecipe.id;

    const logRes = await page.request.post(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log`, {
      data: {
        rating: 5,
        note: 'Initial wrong pull temp',
        combustion_csv: '/uploads/pull-edit-test.csv',
        cook_duration_sec: 3809,
        rest_duration_sec: 490,
        pull_temp_c: 59.9,
        peak_temp_c: 65.4,
        carryover_c: 5.5,
      },
    });
    expect(logRes.ok()).toBeTruthy();
    const logEntry = await logRes.json();

    // 1. Edit on /history
    await page.goto('/history');
    await expect(page.locator('#cooking-history-page')).toBeVisible();
    const historyRow = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await expect(historyRow).toContainText('Rest Start 59.9°C → Peak 65.4°C (+5.5°C)');

    await historyRow.getByRole('button', { name: 'Edit cook' }).click();
    await historyRow.locator('input[aria-label="Rest start temperature"]').fill('51');
    await historyRow.getByRole('button', { name: 'Save' }).click();

    await expect(historyRow).toContainText('Rest Start 51.0°C → Peak 65.4°C (+14.4°C)');
    await page.reload();
    const reloadedHistoryRow = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await expect(reloadedHistoryRow).toContainText('Rest Start 51.0°C → Peak 65.4°C (+14.4°C)');

    // 2. Edit on /combustion Probe Histories tab
    await page.goto('/combustion');
    await page.click('#combustion-tab-history');
    const combRow = page.locator('#combustion-page-view li', { hasText: uniqueTitle }).first();
    await expect(combRow).toContainText('Rest Start 51.0°C → Peak 65.4°C (+14.4°C)');

    await combRow.getByRole('button', { name: 'Edit cook' }).click();
    await combRow.locator('input[aria-label="Rest start temperature"]').fill('52.5');
    await combRow.getByRole('button', { name: 'Save' }).click();
    await expect(combRow).toContainText('Rest Start 52.5°C → Peak 65.4°C (+12.9°C)');

    await page.reload();
    await page.click('#combustion-tab-history');
    const reloadedCombRow = page.locator('#combustion-page-view li', { hasText: uniqueTitle }).first();
    await expect(reloadedCombRow).toContainText('Rest Start 52.5°C → Peak 65.4°C (+12.9°C)');

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log/${encodeURIComponent(logEntry.id)}`);
    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('supports cook source and cook temp in cooking history and combustion probe histories', async ({ page }) => {
    const uniqueTitle = `Cook Source Test ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: uniqueTitle,
        ingredients: ['500g chicken wings'],
        markdown: '1. Cook wings until crispy.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const createdRecipe = await createRes.json();
    const recipeId = createdRecipe.id;

    // 1. Quick-log a cook in /history with Air Fryer @ 190°C
    await page.goto('/history');
    await expect(page.locator('#cooking-history-page')).toBeVisible();
    await page.getByRole('button', { name: 'Log Cook' }).click();
    const quickForm = page.locator('#cooking-history-page form').first();
    await quickForm.locator('select').first().selectOption(recipeId);
    await quickForm.locator('select[aria-label="Cook source"]').selectOption('Air Fryer');
    await quickForm.locator('input[aria-label="Cook temperature"]').fill('190');
    await quickForm.locator('input[placeholder*="Optional note"]').fill('Crispy air fryer batch');
    await quickForm.getByRole('button', { name: 'Save Cook' }).click();

    const quickRow = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await expect(quickRow).toContainText('Air Fryer · 190°C');
    await expect(quickRow).toContainText('Crispy air fryer batch');

    await page.reload();
    const reloadedQuickRow = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await expect(reloadedQuickRow).toContainText('Air Fryer · 190°C');

    // 2. Edit an entry with probe data in /history to set Convection Oven @ 200°C + Pull 51°C
    const probeLogRes = await page.request.post(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log`, {
      data: {
        rating: 4,
        note: 'Oven probe test',
        combustion_csv: '/uploads/cook-source-test.csv',
        cook_duration_sec: 2400,
        rest_duration_sec: 300,
        pull_temp_c: 55.0,
        peak_temp_c: 65.4,
        carryover_c: 10.4,
      },
    });
    expect(probeLogRes.ok()).toBeTruthy();
    const probeLogEntry = await probeLogRes.json();

    await page.reload();
    const probeRow = page.locator('#cooking-history-page li', { hasText: 'Oven probe test' }).first();
    await probeRow.getByRole('button', { name: 'Edit cook' }).click();
    const editArea = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).filter({ has: page.locator('select[aria-label="Cook source"]') }).first();
    await editArea.locator('select[aria-label="Cook source"]').selectOption('Convection Oven');
    await editArea.locator('input[aria-label="Cook temperature"]').fill('200');
    await editArea.locator('input[aria-label="Rest start temperature"]').fill('51');
    await editArea.getByRole('button', { name: 'Save' }).click();

    const editedProbeRow = page.locator('#cooking-history-page li', { hasText: 'Oven probe test' }).first();
    await expect(editedProbeRow).toContainText('Convection Oven · 200°C');
    await expect(editedProbeRow).toContainText('Rest Start 51.0°C → Peak 65.4°C (+14.4°C)');

    // 3. Toggle to °F and verify conversion (200°C -> 392°F)
    await page.locator('#cooking-history-page').getByRole('button', { name: /°C/ }).first().click();
    await expect(editedProbeRow).toContainText('Convection Oven · 392°F');
    // Toggle back to °C
    await page.locator('#cooking-history-page').getByRole('button', { name: /°F/ }).first().click();
    await expect(editedProbeRow).toContainText('Convection Oven · 200°C');

    // 4. Search filtering by cook source
    const searchInput = page.locator('#cooking-history-page input[placeholder*="Search recipe"]');
    await searchInput.fill('Convection Oven');
    await expect(page.locator('#cooking-history-page li', { hasText: 'Oven probe test' })).toBeVisible();
    await expect(page.locator('#cooking-history-page li', { hasText: 'Crispy air fryer batch' })).toHaveCount(0);
    await searchInput.fill('');

    // 5. Verify & edit cook source/temp on /combustion Probe Histories tab
    await page.goto('/combustion');
    await page.click('#combustion-tab-history');
    const combRow = page.locator('#combustion-page-view li', { hasText: uniqueTitle }).first();
    await expect(combRow).toContainText('Convection Oven · 200°C');

    await combRow.getByRole('button', { name: 'Edit cook' }).click();
    await combRow.locator('select[aria-label="Cook source"]').selectOption('Charcoal BBQ');
    await combRow.locator('input[aria-label="Cook temperature"]').fill('220');
    await combRow.getByRole('button', { name: 'Save' }).click();
    await expect(combRow).toContainText('Charcoal BBQ · 220°C');

    await page.reload();
    await page.click('#combustion-tab-history');
    const reloadedCombRow = page.locator('#combustion-page-view li', { hasText: uniqueTitle }).first();
    await expect(reloadedCombRow).toContainText('Charcoal BBQ · 220°C');

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log/${encodeURIComponent(probeLogEntry.id)}`);
    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('supports outcome, cut weight, manual cook time, fuel setup, and cook photo in cooking history', async ({ page }) => {
    const uniqueTitle = `Cook Rich Meta ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: uniqueTitle,
        ingredients: ['1.8 kg pork shoulder'],
        markdown: '1. Smoke low and slow.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const createdRecipe = await createRes.json();
    const recipeId = createdRecipe.id;

    // 1x1 transparent PNG buffer
    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );

    await page.goto('/history');
    await expect(page.locator('#cooking-history-page')).toBeVisible();
    await page.getByRole('button', { name: 'Log Cook' }).click();
    const quickForm = page.locator('#cooking-history-page form').first();
    await quickForm.locator('select').first().selectOption(recipeId);
    await quickForm.locator('select[aria-label="Cook source"]').selectOption('Charcoal BBQ');
    await quickForm.locator('input[aria-label="Cook temperature"]').fill('220');
    await quickForm.locator('input[aria-label="Cook duration minutes"]').fill('90');
    await quickForm.locator('input[aria-label="Cut weight or thickness"]').fill('1.8 kg');
    await quickForm.locator('input[aria-label="Fuel or smoke setup"]').fill('Oak + Hickory');
    await quickForm.getByRole('button', { name: 'Best Yet' }).click();
    await quickForm.locator('input[aria-label="Cook photo"]').setInputFiles({
      name: 'cook-result.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await expect(quickForm.locator('img[alt="Cook preview"]')).toBeVisible();
    await quickForm.locator('input[placeholder*="Optional note"]').fill('Smoke ring was great');
    await quickForm.getByRole('button', { name: 'Save Cook' }).click();

    const row = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await expect(row).toContainText('Best Yet');
    await expect(row).toContainText('Charcoal BBQ · 220°C');
    await expect(row).toContainText('1.8 kg');
    await expect(row).toContainText('Oak + Hickory');
    await expect(row).toContainText('Cook 1h 30m');

    // Open cook photo lightbox
    await row.locator(`button[aria-label="View cook photo for ${uniqueTitle}"]`).click();
    await expect(page.locator('#cook-photo-lightbox')).toBeVisible();
    await page.locator('#cook-photo-lightbox button[aria-label="Close photo"]').click();
    await expect(page.locator('#cook-photo-lightbox')).toHaveCount(0);

    // Verify persistence across reload
    await page.reload();
    const reloadedRow = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await expect(reloadedRow).toContainText('Best Yet');
    await expect(reloadedRow).toContainText('1.8 kg');
    await expect(reloadedRow).toContainText('Oak + Hickory');
    await expect(reloadedRow).toContainText('Cook 1h 30m');

    // Outcome filter
    const outcomeSelect = page.locator('#cooking-history-page select[aria-label="Outcome filter"]');
    await outcomeSelect.selectOption('Too Dry');
    await expect(page.locator('#cooking-history-page li', { hasText: uniqueTitle })).toHaveCount(0);
    await outcomeSelect.selectOption('Best Yet');
    await expect(page.locator('#cooking-history-page li', { hasText: uniqueTitle })).toBeVisible();
    await outcomeSelect.selectOption('');

    // Edit all fields
    await reloadedRow.getByRole('button', { name: 'Edit cook' }).click();
    const editArea = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).filter({ has: page.locator('select[aria-label="Cook source"]') }).first();
    await editArea.locator('input[aria-label="Cook duration minutes"]').fill('75');
    await editArea.locator('input[aria-label="Cut weight or thickness"]').fill('1.6 kg');
    await editArea.locator('input[aria-label="Fuel or smoke setup"]').fill('Applewood');
    await editArea.getByRole('button', { name: 'Spot On' }).click();
    await editArea.getByRole('button', { name: 'Save' }).click();

    await page.reload();
    const editedRow = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await expect(editedRow).toContainText('Spot On');
    await expect(editedRow).toContainText('Cook 1h 15m');
    await expect(editedRow).toContainText('1.6 kg');
    await expect(editedRow).toContainText('Applewood');

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('displays manually set pull temp on expanded Combustion chart', async ({ page }) => {
    const uniqueTitle = `Manual Pull Chart ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: uniqueTitle,
        ingredients: ['1 leg of lamb'],
        markdown: '1. Roast lamb.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const { id: recipeId } = await createRes.json();

    // Flat ambient (so auto-pull detection will NOT fire), core rises from 20 -> 51 -> 65.4 -> 60
    const csvLines = [
      'Timestamp,VirtualCoreTemperature,VirtualSurfaceTemperature,VirtualAmbientTemperature',
      '0,20.0,30.0,180.0',
      '600,35.0,55.0,180.0',
      '1200,45.0,70.0,180.0',
      '1800,51.0,78.0,180.0',
      '2400,60.0,82.0,180.0',
      '3000,65.4,80.0,180.0',
      '3600,62.0,70.0,180.0',
    ].join('\n');

    const uploadRes = await page.request.post('/api/v1/uploads/csv', {
      multipart: {
        file: {
          name: 'manual-pull-chart.csv',
          mimeType: 'text/csv',
          buffer: Buffer.from(csvLines, 'utf-8'),
        },
      },
    });
    expect(uploadRes.ok()).toBeTruthy();
    const uploadJson = await uploadRes.json();
    const csvUrl = uploadJson.data?.filePath || uploadJson.filePath || uploadJson.url;
    expect(csvUrl).toBeTruthy();

    const logRes = await page.request.post(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log`, {
      data: {
        rating: 5,
        note: 'Chart pull sync test',
        combustion_csv: csvUrl,
        cook_duration_sec: 3600,
        peak_temp_c: 65.4,
      },
    });
    expect(logRes.ok()).toBeTruthy();

    await page.goto('/history');
    const row = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    await row.getByRole('button', { name: 'Show Chart' }).click();
    const summary = row.locator('#combustion-annotations-summary');
    await expect(summary).toBeVisible();
    await expect(summary.locator('.combustion-pull-summary')).toHaveCount(0);

    // Manually set pull temp to 51°C and verify the open chart updates immediately
    await row.getByRole('button', { name: 'Edit cook' }).click();
    const editArea = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).filter({ has: page.locator('select[aria-label="Cook source"]') }).first();
    await editArea.locator('input[aria-label="Rest start temperature"]').fill('51');
    await editArea.getByRole('button', { name: 'Save' }).click();

    await expect(summary.locator('.combustion-pull-summary')).toContainText('Rest Start: 51.0°C');
    await expect(summary).toContainText('14.4°C carryover');
    await expect(row.locator('canvas#combustionChart')).toBeVisible();

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('can apply rest start and peak temps from cook history to update recipe targets', async ({ page }) => {
    const uniqueTitle = `Apply Recipe Temps ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: uniqueTitle,
        ingredients: ['1 leg of lamb'],
        markdown: '1. Roast lamb.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const { id: recipeId } = await createRes.json();

    const logRes = await page.request.post(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log`, {
      data: {
        rating: 5,
        note: 'Great cook',
        pull_temp_c: 51.0,
        peak_temp_c: 65.4,
        carryover_c: 14.4,
      },
    });
    expect(logRes.ok()).toBeTruthy();

    await page.goto('/history');
    const row = page.locator('#cooking-history-page li', { hasText: uniqueTitle }).first();
    const putPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/v1/recipes/${recipeId}`) && res.request().method() === 'PUT'
    );
    await row.getByRole('button', { name: 'More cook actions' }).click();
    await page.getByRole('menuitem', { name: 'Set Recipe Temps' }).click();
    const putRes = await putPromise;
    expect(putRes.ok()).toBeTruthy();

    // Verify on recipe page
    await page.goto(`/recipe/${recipeId}`);
    await expect(page.locator('#recipe-pull-temp-badge')).toContainText('Rest Start: 51°C');
    await expect(page.locator('#recipe-desired-cook-temp-badge')).toContainText('Cook Target: 65.4°C');

    // Verify preset banner and probe target on /combustion
    await page.goto('/combustion');
    await page.locator('#combustion-target-recipe-select').fill(uniqueTitle);
    await page.getByRole('button', { name: uniqueTitle }).click();
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Rest Start 51.0°C');
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Cook 65.4°C');
    await page.click('#probe-settings-toggle-btn');
    await expect(page.locator('#probe-settings-panel input[type="number"]').first()).toHaveValue('51');

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('supports tabular spec grid, overflow menu, photo gallery, smart cook again, compare cooks, and clickable insights', async ({ page }) => {
    const uniqueTitle = `Compare & Gallery ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: uniqueTitle,
        ingredients: ['2 kg brisket'],
        markdown: '1. Smoke low and slow.',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const { id: recipeId } = await createRes.json();

    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const uploadRes = await page.request.post('/api/v1/uploads/image', {
      multipart: {
        file: {
          name: 'gallery-test.png',
          mimeType: 'image/png',
          buffer: pngBuffer,
        },
      },
    });
    expect(uploadRes.ok()).toBeTruthy();
    const uploadJson = await uploadRes.json();
    const photoUrl = uploadJson.data?.filePath || uploadJson.filePath || uploadJson.url;
    expect(photoUrl).toBeTruthy();

    await page.request.post(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log`, {
      data: {
        rating: 4,
        outcome: 'Spot On',
        cook_source: 'Smoker',
        cook_temp_c: 110,
        cut_weight: '2.0 kg',
        fuel_setup: 'Post Oak',
        cook_duration_sec: 7200,
        pull_temp_c: 88,
        peak_temp_c: 94,
        carryover_c: 6,
        note: 'First attempt',
        cook_photo: photoUrl,
      },
    });
    await page.request.post(`/api/v1/recipes/${encodeURIComponent(recipeId)}/cook-log`, {
      data: {
        rating: 5,
        outcome: 'Best Yet',
        cook_source: 'Smoker',
        cook_temp_c: 115,
        cut_weight: '2.2 kg',
        fuel_setup: 'Oak + Cherry',
        cook_duration_sec: 6600,
        pull_temp_c: 89,
        peak_temp_c: 95,
        carryover_c: 6,
        note: 'Second attempt nailed it',
      },
    });

    await page.goto('/history');
    const latestRow = page.locator('#cooking-history-page li', { hasText: 'Second attempt nailed it' }).first();

    // Tabular Cook Spec Grid labels
    await expect(latestRow.locator('.cook-spec-grid')).toContainText('Method');
    await expect(latestRow.locator('.cook-spec-grid')).toContainText('Internal Temps');
    await expect(latestRow.locator('.cook-spec-grid')).toContainText('Duration');
    await expect(latestRow.locator('.cook-spec-grid')).toContainText('Cut / Weight');
    await expect(latestRow.locator('.cook-spec-grid')).toContainText('Fuel / Smoke');

    // Photo Gallery view & With Photo filter
    await page.click('#history-view-photos');
    await expect(page.locator('#cook-photo-gallery')).toContainText(uniqueTitle);
    await page.click('#history-view-list');

    await page.locator('#cooking-history-page').getByRole('button', { name: /With Photo/ }).click();
    await expect(page.locator('#cooking-history-page li', { hasText: uniqueTitle })).toHaveCount(1);
    await page.locator('#cooking-history-page').getByRole('button', { name: /^All \(/ }).click();

    // Cook source filter
    await page.locator('#cooking-history-page select[aria-label="Cook source filter"]').selectOption('Smoker');
    await expect(page.locator('#cooking-history-page li', { hasText: uniqueTitle })).toHaveCount(2);
    await page.locator('#cooking-history-page select[aria-label="Cook source filter"]').selectOption('');

    // Compare Cooks Modal
    await latestRow.getByRole('button', { name: `Compare cooks for ${uniqueTitle}` }).click();
    const compareModal = page.locator('#cook-compare-modal');
    await expect(compareModal).toBeVisible();
    await expect(compareModal).toContainText('First attempt');
    await expect(compareModal).toContainText('Second attempt nailed it');
    await compareModal.getByRole('button', { name: 'Close comparison' }).click();
    await expect(compareModal).toHaveCount(0);

    // Smart Cook Again pre-fill
    await latestRow.getByRole('button', { name: 'Again' }).click();
    const quickForm = page.locator('#history-quick-log-form');
    await expect(quickForm).toBeVisible();
    await expect(quickForm.locator('select[aria-label="Cook source"]')).toHaveValue('Smoker');
    await expect(quickForm.locator('input[aria-label="Cook temperature"]')).toHaveValue('115');
    await expect(quickForm.locator('input[aria-label="Cut weight or thickness"]')).toHaveValue('2.2 kg');
    await expect(quickForm.locator('input[aria-label="Fuel or smoke setup"]')).toHaveValue('Oak + Cherry');

    // Clickable Insights Bars & New Fun Stats
    await page.click('#history-tab-insights');
    await expect(page.locator('#insights-meal-by-day')).toBeVisible();
    await expect(page.locator('#insights-meal-by-day')).toContainText(uniqueTitle);
    await expect(page.locator('#insights-fun-records')).toBeVisible();
    await expect(page.locator('#insights-fun-records')).toContainText('Nailed It Rate');

    // Year in Review (Kitchen Replay) Modal
    await page.click('#history-year-review-btn');
    const replayModal = page.locator('#cook-year-review-modal');
    await expect(replayModal).toBeVisible();
    await expect(replayModal).toContainText('Your Chef Persona');
    await replayModal.getByRole('button', { name: /Next/ }).click();
    await expect(replayModal).toContainText('Your Signature Dishes');
    await replayModal.getByRole('button', { name: /Next/ }).click();
    await expect(replayModal).toContainText('Weekly Rhythm');
    await replayModal.getByRole('button', { name: /Next/ }).click();
    await expect(replayModal).toContainText('Heat, Fire & Technique');
    await replayModal.getByRole('button', { name: /Next/ }).click();
    await expect(replayModal).toContainText('Probe & Precision Records');
    await replayModal.getByRole('button', { name: /Next/ }).click();
    await expect(replayModal.locator('#year-review-copy-btn')).toBeVisible();
    await replayModal.getByRole('button', { name: 'Close Year in Review' }).click();
    await expect(replayModal).toHaveCount(0);

    // Clickable Cook Methods bar filters /history
    await page.locator('#cooking-history-page').getByRole('button', { name: /Smoker/ }).first().click();
    await expect(page.locator('#cooking-history-page select[aria-label="Cook source filter"]')).toHaveValue('Smoker');

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(recipeId)}`);
  });

  test('launches combustion probe cook from meal plan and lists meal plan recipes first in picker', async ({ page }) => {
    const suffix = Date.now();
    const unplannedTitle = `AAA Unplanned Soup ${suffix}`;
    const plannedTitle = `ZZZ Planned Lamb Roast ${suffix}`;

    const uRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: unplannedTitle,
        ingredients: ['1 onion'],
        markdown: '1. Simmer soup.',
      },
    });
    expect(uRes.ok()).toBeTruthy();
    const { id: unplannedId } = await uRes.json();

    const pRes = await page.request.post('/api/v1/recipes', {
      data: {
        title: plannedTitle,
        ingredients: ['1 leg of lamb'],
        markdown: '1. Roast lamb.',
        pull_temp_c: 52.0,
        desired_cook_temp_c: 60.0,
      },
    });
    expect(pRes.ok()).toBeTruthy();
    const { id: plannedId } = await pRes.json();

    // Add planned recipe to meal plan
    const mpRes = await page.request.post('/api/v1/meal-plan', {
      data: { recipe_ids: [plannedId] },
    });
    expect(mpRes.ok()).toBeTruthy();

    // 1. On /combustion, meal plan recipe appears at the top of the selector under "On Meal Plan"
    await page.goto('/combustion');
    await expect(page.locator('#live-probe-panel')).toBeVisible();
    await page.locator('#combustion-target-recipe-select').click();
    const dropdown = page.locator('#combustion-page-view ul').first();
    await expect(dropdown).toContainText('On Meal Plan');
    await expect(dropdown.locator('button').first()).toContainText(plannedTitle);

    // 2. On /meal-plan, clicking Probe quick action opens /combustion pre-populated with that recipe
    await page.goto('/meal-plan');
    const mealCard = page.locator('main').locator('div', { hasText: plannedTitle }).filter({
      has: page.locator('button[aria-label="Start Combustion probe cook"]'),
    }).last();
    await mealCard.locator('button[aria-label="Start Combustion probe cook"]').click();

    await expect(page).toHaveURL(new RegExp(`/combustion\\?recipe=${plannedId}`));
    await expect(page.locator('#combustion-target-recipe-select')).toHaveValue(plannedTitle);
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Rest Start 52.0°C');
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Cook 60.0°C');

    // Cleanup
    await page.request.delete(`/api/v1/meal-plan/${encodeURIComponent(plannedId)}`);
    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(unplannedId)}`);
    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(plannedId)}`);
  });
});
