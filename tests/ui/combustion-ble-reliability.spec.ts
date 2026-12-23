import { test, expect } from '@playwright/test';
import { login } from './helpers';

test.describe('Combustion BLE Reliability (Strict Single-Flight Mock)', () => {
  test('header Reconnect button appears for remembered device and auto-attaches active GATT session', async ({ page }) => {
    await page.addInitScript(() => {
      const listeners = new Map<string, Array<(ev: any) => void>>();
      const addListener = (key: string, fn: (ev: any) => void) => {
        const arr = listeners.get(key) || [];
        arr.push(fn);
        listeners.set(key, arr);
      };
      let inFlight = false;
      const runSingleFlight = async <T,>(fn: () => Promise<T>): Promise<T> => {
        if (inFlight) {
          throw new DOMException('GATT operation already in progress.', 'NetworkError');
        }
        inFlight = true;
        try {
          await new Promise((r) => setTimeout(r, 15));
          return await fn();
        } finally {
          inFlight = false;
        }
      };

      const fakeChar = {
        readValue: () => runSingleFlight(async () => new DataView(new ArrayBuffer(20))),
        writeValue: () => runSingleFlight(async () => undefined),
        startNotifications: () => runSingleFlight(async () => fakeChar),
        stopNotifications: () => runSingleFlight(async () => fakeChar),
        addEventListener: (ev: string, fn: any) => addListener(`char:${ev}`, fn),
        removeEventListener: () => {},
      };

      const fakeService = {
        getCharacteristic: async () => fakeChar,
      };

      const fakeServer: any = {
        connected: true,
        connect: () => runSingleFlight(async () => {
          fakeServer.connected = true;
          return fakeServer;
        }),
        disconnect: () => {
          fakeServer.connected = false;
        },
        getPrimaryService: async () => fakeService,
      };

      const fakeDevice = {
        id: 'mock-probe-1',
        name: 'Mock Combustion Probe',
        gatt: fakeServer,
        addEventListener: (ev: string, fn: any) => addListener(`dev:${ev}`, fn),
        removeEventListener: () => {},
      };

      localStorage.setItem('combustion_last_probe_id', 'mock-probe-1');
      Object.defineProperty(navigator, 'bluetooth', {
        configurable: true,
        value: {
          getDevices: async () => [fakeDevice],
          requestDevice: async () => fakeDevice,
        },
      });
    });

    await login(page);
    await page.goto('/combustion');
    await expect(page.locator('#probe-settings-toggle-btn')).toBeVisible();
    // Auto-attach should kick in because fakeDevice.gatt.connected === true
    await page.waitForFunction(() => Array.isArray((window as any).__combustionBleDiag) && (window as any).__combustionBleDiag.length > 0, { timeout: 10000 });
    const diag = await page.evaluate(() => (window as any).__combustionBleDiag);
    expect(diag.some((d: any) => d.op === 'auto-attach')).toBe(true);
  });

  test('Live Stream uses server started_at_sec and incremental after_ts polling', async ({ page }) => {
    const startSec = Math.floor(Date.now() / 1000) - 900; // 15 min ago
    const seenUrls: string[] = [];

    await page.route('**/api/v1/combustion/live**', async (route) => {
      const url = route.request().url();
      seenUrls.push(url);
      if (url.includes('after_ts=')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            seq: 2,
            probes: [
              {
                probe_id: 'mock-relay-1',
                started_at_sec: startSec,
                updated_at_sec: startSec + 905,
                latest: { probe_id: 'mock-relay-1', core_c: 50.2, timestamp_sec: startSec + 905 },
                readings: [{ probe_id: 'mock-relay-1', core_c: 50.2, timestamp_sec: startSec + 905 }],
              },
            ],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          seq: 1,
          probes: [
            {
              probe_id: 'mock-relay-1',
              started_at_sec: startSec,
              updated_at_sec: startSec + 900,
              latest: { probe_id: 'mock-relay-1', core_c: 49.5, timestamp_sec: startSec + 900 },
              readings: [
                { probe_id: 'mock-relay-1', core_c: 42.0, timestamp_sec: startSec },
                { probe_id: 'mock-relay-1', core_c: 49.5, timestamp_sec: startSec + 900 },
              ],
            },
          ],
        }),
      });
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-stream-btn');
    await expect(page.locator('main')).toContainText('50.2°C', { timeout: 10000 });
    await expect(page.locator('main')).toContainText('15:');
    expect(seenUrls.some((u) => u.includes('after_ts='))).toBe(true);
  });
});
