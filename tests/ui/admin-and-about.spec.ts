import { test, expect } from '@playwright/test';
import { login } from './helpers';

test.describe('Admin Panel Tabs & About', () => {
  test('Admin Panel tabs including About load cleanly for admin user', async ({ page }) => {
    await login(page);
    await page.goto('/admin');

    await expect(page.locator('h1', { hasText: 'Administration' })).toBeVisible();

    // Overview tab (default)
    await expect(page.locator('h3', { hasText: 'System & Capabilities' })).toBeVisible();

    // Users tab
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'Registered Users' })).toBeVisible();

    // OIDC & Auth tab
    await page.getByRole('button', { name: 'OIDC & Auth', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'OpenID Connect (OIDC) Settings' })).toBeVisible();

    // Logs tab + Audit Trail sub-tab
    await page.getByRole('button', { name: 'Logs', exact: true }).click();
    await expect(page.locator('#admin-logs-subtab-app')).toBeVisible();
    await expect(page.locator('#admin-logs-subtab-audit')).toBeVisible();

    await page.click('#admin-logs-subtab-audit');
    await expect(page.locator('h3', { hasText: 'Persistent Audit Trail' })).toBeVisible();

    // Exports & Backups tab
    await page.getByRole('button', { name: 'Exports & Backups', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'Export & Import Options' })).toBeVisible();
    await expect(page.locator('h3', { hasText: 'SQLite Database Backups' })).toBeVisible();
    await expect(page.locator('#admin-import-recipes-zip-btn')).toBeVisible();

    // Scheduled Jobs tab
    await page.getByRole('button', { name: 'Scheduled Jobs', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'Scheduled Jobs' })).toBeVisible();
    await expect(page.getByText('SQLite Database Backup')).toBeVisible();
    await expect(page.locator('#run-job-sqlite_backup-btn')).toBeVisible();

    // MCP Server tab
    await page.getByRole('button', { name: 'MCP Server', exact: true }).click();
    await expect(page.locator('h3', { hasText: 'Model Context Protocol (MCP) Server' })).toBeVisible();

    // About tab
    await page.getByRole('button', { name: 'About', exact: true }).click();
    await expect(page.getByText('Components & Versions')).toBeVisible();
    await expect(page.getByText('Axum', { exact: true })).toBeVisible();
    await expect(page.getByText('Tokio', { exact: true })).toBeVisible();
    await expect(page.getByText('rusqlite', { exact: true })).toBeVisible();
    await expect(page.getByText('SQLite', { exact: true })).toBeVisible();
    await expect(page.getByText('React', { exact: true })).toBeVisible();
    await expect(page.getByText('Vite', { exact: true })).toBeVisible();
    await expect(page.getByText('TypeScript', { exact: true })).toBeVisible();
  });
});
