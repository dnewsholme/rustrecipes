import { test as base, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const COVERAGE_DIR = path.resolve(process.cwd(), 'coverage-playwright', 'raw');

/**
 * Extended Playwright `test` fixture that automatically records Chromium V8
 * JavaScript coverage when `PW_COVERAGE=1` is set (zero overhead otherwise).
 */
export const test = base.extend({
  page: async ({ page, browserName }, use, testInfo) => {
    const enabled = process.env.PW_COVERAGE === '1' && browserName === 'chromium';
    if (enabled) {
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
    }
    await use(page);
    if (enabled) {
      try {
        const entries = await page.coverage.stopJSCoverage();
        const appEntries = entries.filter((e) => e.url.includes('/assets/') && e.url.endsWith('.js'));
        if (appEntries.length > 0) {
          fs.mkdirSync(COVERAGE_DIR, { recursive: true });
          const safeName = `${testInfo.file.replace(/[^a-zA-Z0-9_-]/g, '_')}-${testInfo.testId}-${testInfo.retry}.json`;
          fs.writeFileSync(
            path.join(COVERAGE_DIR, safeName),
            JSON.stringify(
              appEntries.map((e) => ({
                url: e.url,
                sourceLength: e.source?.length ?? 0,
                functions: e.functions,
              }))
            )
          );
        }
      } catch {
        // Ignore if page already closed before coverage flush
      }
    }
  },
});

export { expect };
