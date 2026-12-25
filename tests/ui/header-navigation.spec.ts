import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Header Navigation, Settings & Account Menus (Desktop)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    const isMobile = await page.evaluate(() => window.innerWidth <= 768);
    if (isMobile) {
      test.skip();
    }
  });

  test('should display desktop header layout and hide mobile bottom nav', async ({ page }) => {
    await expect(page.locator('#profile-dropdown-btn')).toBeVisible();
    await expect(page.locator('#sidebar-timer-btn')).toBeVisible();
    await expect(page.locator('#sidebar-settings-btn')).toBeVisible();
    await expect(page.locator('#temps-toggle-btn')).toBeVisible();

    // Mobile bottom navigation and duplicate settings gear are hidden on desktop
    await expect(page.locator('#mobile-bottom-nav')).not.toBeVisible();
    await expect(page.locator('#settings-dropdown-btn')).not.toBeVisible();

    // Standalone passkeys button is not in the top navigation bar
    await expect(page.locator('#modern-manage-passkeys-btn')).toHaveCount(0);

    // Every desktop sidebar nav item should align on the same left edge with vertically centered icon + label
    const alignmentIssues = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('.sidebar-nav-item-desktop')).filter((el) => {
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && el.getBoundingClientRect().width > 0;
      });
      if (items.length < 2) return ['Expected at least 2 visible sidebar items'];
      const refLeft = items[0].getBoundingClientRect().left;
      const issues: string[] = [];
      for (const el of items) {
        const label = (el.textContent || '').trim();
        const rect = el.getBoundingClientRect();
        if (Math.abs(rect.left - refLeft) > 2) {
          issues.push(`${label}: left=${rect.left.toFixed(1)} != ref=${refLeft.toFixed(1)}`);
        }
        const svg = el.querySelector('svg');
        const textSpan = Array.from(el.querySelectorAll('span')).find(
          (s) => s.children.length === 0 && (s.textContent || '').trim().length > 0
        );
        if (svg && textSpan) {
          const sr = svg.getBoundingClientRect();
          const tr = textSpan.getBoundingClientRect();
          const iconCenterY = sr.top + sr.height / 2;
          const textCenterY = tr.top + tr.height / 2;
          if (Math.abs(iconCenterY - textCenterY) > 3) {
            issues.push(`${label}: icon/text vertical center mismatch (${iconCenterY.toFixed(1)} vs ${textCenterY.toFixed(1)})`);
          }
          if (tr.left < sr.right + 4) {
            issues.push(`${label}: insufficient gap between icon and text (${(tr.left - sr.right).toFixed(1)}px)`);
          }
        }
      }
      return issues;
    });
    expect(alignmentIssues).toEqual([]);
  });

  test('Sidebar links to Cooking Timer and Settings page with WakeLock, Dark Mode, and Default Units', async ({ page }) => {
    await page.click('#sidebar-timer-btn');
    await expect(page.locator('#timer-panel')).toBeVisible();
    await page.click('#sidebar-timer-btn');

    await page.click('#sidebar-settings-btn');
    await expect(page).toHaveURL(/\/settings/);
    await expect(page.locator('#user-settings-view')).toBeVisible();

    await expect(page.locator('#wakelock-btn')).toBeVisible();
    await expect(page.locator('#theme-toggle-btn')).toBeVisible();
    await expect(page.locator('#default-unit-metric-btn')).toBeVisible();
    await expect(page.locator('#default-unit-imperial-btn')).toBeVisible();

    // Toggle dark/light theme from User Settings page
    const initialTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await page.click('#theme-toggle-btn');
    const updatedTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(updatedTheme).not.toEqual(initialTheme);
  });

  test('Account management dropdown stays deduplicated on desktop while sidebar holds Settings & Admin Panel', async ({ page }) => {
    // Desktop: API Guide and Settings live directly in the left sidebar
    await expect(page.locator('#api-guide-link')).toBeVisible();
    await expect(page.locator('#sidebar-settings-btn')).toBeVisible();
    await page.click('#profile-dropdown-btn');
    await expect(page.locator('#profile-dropdown')).toBeVisible();
    await expect(page.locator('#profile-dropdown')).not.toContainText('Cooking Temperatures');
    await expect(page.locator('#profile-dropdown')).not.toContainText('Settings');
    await expect(page.locator('#profile-dropdown a', { hasText: 'API Guide' })).not.toBeVisible();

    // Log in and verify Settings & Admin Panel are NOT duplicated in the profile dropdown on desktop
    await login(page);
    await expect(page.locator('#modern-manage-passkeys-btn')).toHaveCount(0);
    await expect(page.locator('#sidebar-admin-btn')).toBeVisible();
    await page.click('#profile-dropdown-btn');
    await expect(page.locator('#user-settings-menu-btn')).toHaveCount(0);
    await expect(page.locator('#modern-export-data-btn')).toHaveCount(0);
    await expect(page.locator('#manage-users-menu-btn')).not.toBeVisible();
    await expect(page.locator('#mobile-menu-temps-btn')).not.toBeVisible();
    await expect(page.locator('#mobile-menu-history-btn')).not.toBeVisible();

    // Open User Settings page via left sidebar and verify Passkeys, API Tokens, and Household Management live there
    await page.click('#sidebar-settings-btn');
    await expect(page).toHaveURL(/\/settings/);
    await expect(page.locator('#user-settings-view')).toBeVisible();
    await page.click('#settings-tab-household');
    await expect(page.locator('#household-settings-section')).toBeVisible();
    await page.click('#settings-tab-security');
    await expect(page.locator('#manage-passkeys-btn')).toBeVisible();
    await expect(page.locator('#manage-api-tokens-btn')).toBeVisible();

    // Open API Tokens modal, generate a token, verify Bearer access, and revoke it
    await page.click('#manage-api-tokens-btn');
    await expect(page.locator('#api-tokens-modal')).toBeVisible();
    await expect(page.locator('#api-token-permission-scope')).toContainText('Admin Scope');
    await page.fill('#new-api-token-name-input', 'Playwright Test Token');
    await page.click('#generate-api-token-btn');

    const tokenValueEl = page.locator('#generated-api-token-value');
    await expect(tokenValueEl).toBeVisible();
    const rawToken = (await tokenValueEl.innerText()).trim();
    expect(rawToken.startsWith('rm_')).toBe(true);
    await expect(page.locator('#api-tokens-list')).toContainText('Playwright Test Token');

    // Revoke the generated token and close modal
    await page.locator('#api-tokens-list .delete-api-token-btn').first().click();
    await expect(page.locator('#api-tokens-list')).not.toContainText('Playwright Test Token');
    await page.click('#close-api-tokens-btn');
    await expect(page.locator('#api-tokens-modal')).not.toBeVisible();

    // Verify Admin Panel page opens for admin via left sidebar
    await page.click('#sidebar-admin-btn');
    await expect(page).toHaveURL(/\/admin/);
    await expect(page.locator('h1:has-text("Administration")')).toBeVisible();
    await page.click('button:has-text("Users")');
    await expect(page.locator('h3:has-text("Registered Users")')).toBeVisible();
  });

  test('Cooking Temperatures opens as a separate page with protein selector and doneness temps', async ({ page }) => {
    await page.click('#temps-toggle-btn');
    await expect(page).toHaveURL(/\/temps/);
    await expect(page.locator('#cooking-temps-page')).toBeVisible();
    await expect(page.locator('#selected-protein-title')).toContainText('Beef Doneness Temperatures');
    await expect(page.locator('#doneness-levels-list')).toContainText('Medium Rare');
    await expect(page.locator('#doneness-levels-list')).toContainText('54°C');
    await expect(page.locator('#doneness-levels-list')).toContainText('49°C');

    // Switch protein to Poultry
    await page.click('#protein-selector button[data-protein="poultry"]');
    await expect(page.locator('#selected-protein-title')).toContainText('Poultry Doneness Temperatures');
    await expect(page.locator('#doneness-levels-list')).toContainText('74°C');

    // Switch protein to Lamb
    await page.click('#protein-selector button[data-protein="lamb"]');
    await expect(page.locator('#selected-protein-title')).toContainText('Lamb Doneness Temperatures');
    await expect(page.locator('#doneness-levels-list')).toContainText('Rare');
  });
});

test.describe('Bottom App-Style Navigation & Menus (Mobile)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/');
  });

  test('should display bottom app-style navigation bar on mobile', async ({ page }) => {
    const bottomNav = page.locator('#mobile-bottom-nav');
    await expect(bottomNav).toBeVisible();

    await expect(page.locator('#mobile-nav-recipes')).toBeVisible();
    await expect(page.locator('#mobile-nav-meal-plan')).toBeVisible();
    await expect(page.locator('#mobile-nav-add')).toBeVisible();
    await expect(page.locator('#mobile-nav-shopping')).toBeVisible();
    await expect(page.locator('#mobile-nav-combustion')).toBeVisible();

    // Navigate to Combustion Probe via bottom bar
    await page.click('#mobile-nav-combustion');
    await expect(page).toHaveURL(/\/combustion/);
    await expect(page.locator('#combustion-page-view')).toBeVisible();
  });

  test('Account management and Settings menus work on mobile without duplicates', async ({ page }) => {
    await page.click('#settings-dropdown-btn');
    await expect(page.locator('#settings-dropdown')).toBeVisible();
    await expect(page.locator('#timer-toggle-btn')).toBeVisible();
    await expect(page.locator('#open-user-settings-btn')).toBeVisible();

    await page.click('#profile-dropdown-btn');
    await expect(page.locator('#profile-dropdown')).toBeVisible();
    await expect(page.locator('#profile-dropdown a', { hasText: 'API Guide' })).toBeVisible();
    // Settings cog exists, so Settings must not be duplicated in profile dropdown
    await expect(page.locator('#user-settings-menu-btn')).toHaveCount(0);
    // Overflow sections (not in bottom bar) appear in profile dropdown; bottom bar ones do not
    await expect(page.locator('#mobile-menu-temps-btn')).toBeVisible();
    await expect(page.locator('#mobile-menu-history-btn')).toBeVisible();
    await expect(page.locator('#mobile-menu-meal-plan-btn')).toHaveCount(0);
    await expect(page.locator('#mobile-menu-shopping-btn')).toHaveCount(0);
    await expect(page.locator('#mobile-menu-combustion-btn')).toHaveCount(0);

    await page.click('#settings-dropdown-btn');
    await page.click('#open-user-settings-btn');
    await expect(page).toHaveURL(/\/settings/);
    await expect(page.locator('#wakelock-btn')).toBeVisible();
    await expect(page.locator('#theme-toggle-btn')).toBeVisible();
  });

  test('Mobile layout hide/show and bottom-bar swapping stay in sync with profile overflow menu', async ({ page }) => {
    await page.click('#settings-dropdown-btn');
    await page.click('#open-user-settings-btn');
    await expect(page).toHaveURL(/\/settings/);
    await page.click('#settings-tab-layout');

    // Hide Meal Plan -> disappears from bottom bar AND does not appear in profile overflow menu
    await page.click('#toggle-section-meal_plan');
    await expect(page.locator('#mobile-nav-meal-plan')).toHaveCount(0);
    await page.click('#profile-dropdown-btn');
    await expect(page.locator('#mobile-menu-meal-plan-btn')).toHaveCount(0);
    await page.click('#profile-dropdown-btn');

    // Show Meal Plan again -> returns to bottom bar
    await page.click('#toggle-section-meal_plan');
    await expect(page.locator('#mobile-nav-meal-plan')).toBeVisible();

    // Swap History into bottom bar (replaces Meal Plan, the oldest slot)
    await page.click('#mobile-slot-history');
    await expect(page.locator('#mobile-nav-history')).toBeVisible();
    await expect(page.locator('#mobile-nav-meal-plan')).toHaveCount(0);

    // Displaced Meal Plan now appears in profile overflow menu; History no longer does
    await page.click('#profile-dropdown-btn');
    await expect(page.locator('#mobile-menu-meal-plan-btn')).toBeVisible();
    await expect(page.locator('#mobile-menu-history-btn')).toHaveCount(0);
  });
});
