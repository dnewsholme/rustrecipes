#!/usr/bin/env node
/**
 * Real Chrome + Live Site Combustion Probe Soak Test
 *
 * Usage:
 *   node scripts/combustion-live-soak.mjs [--url https://dnewsholme.co.uk/recipes/combustion] [--cycles 3] [--cdp http://127.0.0.1:9222]
 *
 * Modes:
 *   - With --cdp: attaches to an already-running Chrome started with --remote-debugging-port=9222
 *   - Without --cdp: launches a visible Chrome window with a persistent profile (~/.cache/combustion-soak-profile)
 *     so login cookies and Web Bluetooth device permissions survive across runs.
 *
 * Press Enter in this terminal once you are logged in and connected to your probe in Chrome.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const TARGET_URL = getArg('--url', 'https://dnewsholme.co.uk/recipes/combustion');
const CYCLES = Math.max(1, parseInt(getArg('--cycles', '3'), 10) || 3);
const CDP_URL = getArg('--cdp', '');
const REPORT_PATH = path.resolve(process.cwd(), 'scripts/combustion-soak-report.json');

const waitForEnter = (prompt) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt, () => {
      rl.close();
      resolve();
    });
  });

const main = async () => {
  let browser;
  let context;
  let ownedContext = false;

  if (CDP_URL) {
    console.log(`Attaching to Chrome via CDP: ${CDP_URL}`);
    browser = await chromium.connectOverCDP(CDP_URL);
    context = browser.contexts()[0] ?? (await browser.newContext());
  } else {
    const userDataDir = path.join(os.homedir(), '.cache', 'combustion-soak-profile');
    fs.mkdirSync(userDataDir, { recursive: true });
    console.log(`Launching Chrome with persistent profile: ${userDataDir}`);
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      channel: 'chrome',
      args: [
        '--enable-features=WebBluetooth,WebBluetoothNewPermissionsBackend',
        '--enable-experimental-web-platform-features',
      ],
    });
    ownedContext = true;
  }

  const page = context.pages().find((p) => p.url().includes('/combustion')) ?? (await context.newPage());
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push({ ts: new Date().toISOString(), text: msg.text() });
  });
  page.on('pageerror', (err) => {
    pageErrors.push({ ts: new Date().toISOString(), text: String(err) });
  });

  if (!page.url().includes('/combustion')) {
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
  }

  await waitForEnter(
    `\n1. Log in (if needed) on ${TARGET_URL}\n` +
      `2. Connect your Combustion probe via GATT in the browser\n` +
      `3. Press ENTER here to start ${CYCLES} automated soak cycle(s)... `
  );

  const results = [];
  for (let i = 1; i <= CYCLES; i++) {
    console.log(`\n=== Cycle ${i}/${CYCLES} ===`);
    const cycleStart = Date.now();
    const diagBefore = await page.evaluate(() => (window.__combustionBleDiag || []).length);

    // Check Elapsed timer sanity (guard against seconds-vs-ms bugs like 498957:00:27)
    const elapsedText = await page.evaluate(() => {
      const el = document.querySelector('#probe-elapsed-value');
      return el ? el.textContent?.trim() : null;
    });
    const elapsedOk = !elapsedText || !/^(\d{3,}):/.test(elapsedText);

    // Trigger Catch Up / Sync Logs
    const syncBtn = page.locator('#probe-sync-logs-btn');
    let syncOk = false;
    let syncNote = 'button not visible (open Probe Settings -> Connection)';
    if (await syncBtn.isVisible().catch(() => false)) {
      await syncBtn.click();
      await page.waitForTimeout(1000);
      await page
        .waitForFunction(
          () => {
            const b = document.querySelector('#probe-sync-logs-btn');
            return b && !b.hasAttribute('disabled');
          },
          { timeout: 25000 }
        )
        .catch(() => {});
      const errText = await page.evaluate(() => {
        const el = document.querySelector('[role="alert"]');
        return el ? el.textContent?.trim() : null;
      });
      syncOk = !errText;
      syncNote = errText || 'completed without alert';
    }

    // Wait for steady notifications/polls
    await page.waitForTimeout(5000);

    const newDiag = await page.evaluate((before) => {
      const all = window.__combustionBleDiag || [];
      return all.slice(before);
    }, diagBefore);
    const warnings = newDiag.filter((e) => e.level === 'warn' || e.level === 'error');
    const inProgressHits = newDiag.filter((e) => /in progress|busy/i.test(e.detail));

    // Check server Live Stream persistence
    let liveApi = null;
    try {
      const apiBase = new URL('/recipes/api/v1/combustion/live?wait=0', TARGET_URL).toString();
      liveApi = await page.evaluate(async (url) => {
        const r = await fetch(url, { credentials: 'include' });
        if (!r.ok) return { ok: false, status: r.status };
        const data = await r.json();
        return {
          ok: true,
          probeCount: (data.probes || []).length,
          readings: data.probes?.[0]?.readings?.length ?? 0,
          startedAtSec: data.probes?.[0]?.started_at_sec ?? null,
        };
      }, apiBase);
    } catch (e) {
      liveApi = { ok: false, error: String(e) };
    }

    const cycleReport = {
      cycle: i,
      durationMs: Date.now() - cycleStart,
      elapsedText,
      elapsedOk,
      syncOk,
      syncNote,
      diagEvents: newDiag.length,
      warnings: warnings.length,
      gattInProgressHits: inProgressHits.length,
      liveApi,
    };
    results.push(cycleReport);
    console.log(JSON.stringify(cycleReport, null, 2));
  }

  const finalDiag = await page.evaluate(() => window.__combustionBleDiag || []);
  const report = {
    ranAt: new Date().toISOString(),
    url: TARGET_URL,
    cycles: CYCLES,
    results,
    consoleErrors,
    pageErrors,
    bleDiagnostics: finalDiag,
  };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  console.log(`\nSaved full diagnostics report to ${REPORT_PATH}`);

  if (ownedContext) {
    await context.close();
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
