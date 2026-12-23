import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Modern SPA UI End-to-End Suite', () => {
  test.beforeEach(async () => {
    test.skip(test.info().project.name !== 'chromium', 'Chromium-only for CDP WebAuthn virtual authenticator');
  });

  test('should load modern UI, open login modal, and show passkey/OAuth options', async ({ page }) => {
    const consoleLogs: string[] = [];
    page.on('console', msg => {
      consoleLogs.push(msg.text());
    });

    // Navigate to modern UI explicitly
    await page.goto('/app');
    await page.waitForLoadState('load');

    // Verify Modern SPA branding
    await expect(page.locator('text=RustRecipes')).toBeVisible();

    // Open Login Modal
    await page.click('#modern-login-btn');
    await expect(page.locator('text=Sign in with Passkey / WebAuthn')).toBeVisible();

    // Verify email & password fields exist
    await expect(page.locator('input[type="text"][placeholder*="admin"]')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeVisible();
  });

  test('should register and list passkeys in the modern UI', async ({ page, context }) => {

    // 1. Set up virtual authenticator in Chromium CDP
    const cdpSession = await context.newCDPSession(page);
    await cdpSession.send('WebAuthn.enable');
    await cdpSession.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'usb',
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    // 2. Log in using standard credentials
    await login(page);

    // 3. Navigate to modern UI
    await page.goto('/app');
    await page.waitForLoadState('load');

    // 4. Open Passkeys Management modal via User Settings page
    await page.click('#profile-dropdown-btn');
    await page.click('#user-settings-menu-btn');
    await expect(page).toHaveURL(/\/settings/);
    await page.click('#settings-tab-security');
    await expect(page.locator('#manage-passkeys-btn')).toBeVisible();
    await page.click('#manage-passkeys-btn');
    await expect(page.locator('#modern-passkeys-list')).toBeVisible();
    await expect(page.locator('#modern-passkeys-list')).not.toContainText('Loading passkeys...');

    // 5. Register a new passkey from Modern UI
    await page.fill('#modern-passkey-name-input', 'Modern Virtual Passkey');
    await page.click('#modern-register-passkey-btn');

    // 6. Verify passkey was added to the list
    await expect(page.locator('#modern-passkeys-list')).toContainText('Modern Virtual Passkey', { timeout: 10000 });

    // Cleanup virtual authenticator
    await cdpSession.send('WebAuthn.disable');
  });

  test('should have rustrecipes site title, wakelock button, and PWA manifest', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('load');

    // Title should be rustrecipes (case-insensitive to match HTML & default site_title)
    await expect(page).toHaveTitle(/rustrecipes/i);

    // Wakelock button should exist inside Settings page (via sidebar on desktop, dropdown on mobile)
    const isMobile = await page.evaluate(() => window.innerWidth <= 900);
    if (isMobile) {
      await page.click('#settings-dropdown-btn');
      await page.click('#open-user-settings-btn');
    } else {
      await page.click('#sidebar-settings-btn');
    }
    await expect(page).toHaveURL(/\/settings/);
    const wakeLockBtn = page.locator('#wakelock-btn');
    await expect(wakeLockBtn).toBeVisible();

    // PWA manifest link should exist (rewritten to explicit base-prefixed path by server)
    const manifestLink = page.locator('link[rel="manifest"]');
    await expect(manifestLink).toHaveAttribute('href', /\/manifest\.json(\?|$)/);
  });

  test('browser back button navigates back to previous views properly', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('load');

    // Navigate to Shopping List via header
    await page.click('button[title="Shopping List"]');
    await expect(page.locator('#shopping-list-ul')).toBeVisible();
    expect(page.url()).toContain('/shopping-list');

    // Click browser back button
    await page.goBack();
    await page.waitForLoadState('load');

    // Should return to recipes catalog view
    await expect(page.locator('#shopping-list-ul')).not.toBeVisible();
    await expect(page.locator('.recipes-grid, .recipe-content, .logo')).toBeVisible();

    // Click browser forward button
    await page.goForward();
    await page.waitForLoadState('load');

    // Should be back on Shopping List view
    await expect(page.locator('#shopping-list-ul')).toBeVisible();
  });
});
