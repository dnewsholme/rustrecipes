import { test, expect } from './coverage';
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

  test('selecting a recipe on combustion page auto-sets probe pull temp and SafeCook via BLE UART', async ({ page }) => {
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

      (window as any).__writtenUartFrames = [];
      const fakeChar = {
        readValue: () => runSingleFlight(async () => new DataView(new ArrayBuffer(20))),
        writeValue: (frame: any) =>
          runSingleFlight(async () => {
            const bytes = Array.from(
              new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength)
            );
            (window as any).__writtenUartFrames.push(bytes);
          }),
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
        connect: () =>
          runSingleFlight(async () => {
            fakeServer.connected = true;
            return fakeServer;
          }),
        disconnect: () => {
          fakeServer.connected = false;
        },
        getPrimaryService: async () => fakeService,
      };

      const fakeDevice = {
        id: 'mock-probe-uart',
        name: 'Mock Combustion Probe',
        gatt: fakeServer,
        addEventListener: (ev: string, fn: any) => addListener(`dev:${ev}`, fn),
        removeEventListener: () => {},
      };

      localStorage.setItem('combustion_last_probe_id', 'mock-probe-uart');
      Object.defineProperty(navigator, 'bluetooth', {
        configurable: true,
        value: {
          getDevices: async () => [fakeDevice],
          requestDevice: async () => fakeDevice,
        },
      });
    });

    await login(page);
    const suffix = Date.now();
    const seededIds: string[] = [];
    const seed = async (data: Record<string, any>) => {
      const res = await page.request.post('/api/v1/recipes', { data });
      expect(res.ok()).toBeTruthy();
      const json = await res.json();
      seededIds.push(json.id);
      return json.title as string;
    };

    const lambTitle = await seed({
      title: `Lamb Roast BLE ${suffix}`,
      tags: ['lamb', 'roast'],
      ingredients: ['2kg leg of lamb', '500ml chicken stock'],
      markdown: '1. Roast lamb.',
      pull_temp_c: 51,
      desired_cook_temp_c: 60,
    });
    const chickenTitle = await seed({
      title: `Roast Chicken BLE ${suffix}`,
      tags: ['chicken'],
      ingredients: ['1 whole chicken'],
      markdown: '1. Roast chicken.',
      pull_temp_c: 68,
      desired_cook_temp_c: 74,
    });
    const burgerTitle = await seed({
      title: `Beef Smash Burgers BLE ${suffix}`,
      tags: ['burger'],
      ingredients: ['500g ground beef'],
      markdown: '1. Smash and sear.',
      pull_temp_c: 71,
    });
    await seed({
      title: `Country Sourdough BLE ${suffix}`,
      tags: ['bread'],
      ingredients: ['500g flour', '350g water'],
      markdown: '1. Bake.',
    });

    await page.goto('/combustion');
    await page.waitForFunction(
      () =>
        Array.isArray((window as any).__combustionBleDiag) &&
        (window as any).__combustionBleDiag.some((d: any) => d.op === 'auto-attach'),
      { timeout: 10000 }
    );
    await expect(page.locator('#probe-settings-toggle-btn')).toBeVisible();
    await page.click('#probe-settings-toggle-btn');

    const pickRecipe = async (title: string) => {
      const picker = page.locator('#combustion-target-recipe-select');
      await picker.fill(title);
      await page.locator('#combustion-page-view ul button', { hasText: title }).first().click();
    };

    // 1. Lamb Roast (pull 51°C, cook 60°C, Lamb Cuts = 5 even with chicken stock ingredient)
    await pickRecipe(lambTitle);
    await expect(page.locator('#probe-pull-target-input')).toHaveValue('51');
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('Lamb Cuts');
    await expect(page.locator('#probe-safecook-select')).toHaveValue('5');
    await page.waitForFunction(() => (window as any).__writtenUartFrames.length >= 2, { timeout: 10000 });

    let frames: number[][] = await page.evaluate(() => (window as any).__writtenUartFrames);
    const pred0 = frames.find((f) => f[4] === 0x05);
    const safe0 = frames.find((f) => f[4] === 0x07);
    expect(pred0).toBeTruthy();
    expect((pred0![6] | (pred0![7] << 8)) & 0x3ff).toBe(510);
    expect(((pred0![6] | (pred0![7] << 8)) >> 10) & 0x3).toBe(1);
    expect(safe0).toBeTruthy();
    expect(safe0![6]).toBe(5 << 3);

    // 2. Roast Chicken (overrides pull 68°C, Any Poultry = 1)
    await pickRecipe(chickenTitle);
    await expect(page.locator('#probe-pull-target-input')).toHaveValue('68');
    await expect(page.locator('#probe-safecook-select')).toHaveValue('1');
    await page.waitForFunction(() => (window as any).__writtenUartFrames.length >= 4, { timeout: 10000 });
    frames = await page.evaluate(() => (window as any).__writtenUartFrames);
    expect((frames[2][6] | (frames[2][7] << 8)) & 0x3ff).toBe(680);
    expect(frames[3][6]).toBe(1 << 3);

    // 3. Beef Smash Burgers (pull 71°C, Ground Meats = 6)
    await pickRecipe(burgerTitle);
    await expect(page.locator('#probe-pull-target-input')).toHaveValue('71');
    await expect(page.locator('#probe-safecook-select')).toHaveValue('6');
    await page.waitForFunction(() => (window as any).__writtenUartFrames.length >= 6, { timeout: 10000 });
    frames = await page.evaluate(() => (window as any).__writtenUartFrames);
    expect((frames[4][6] | (frames[4][7] << 8)) & 0x3ff).toBe(710);
    expect(frames[5][6]).toBe(6 << 3);

    const diagErrors = await page.evaluate(() =>
      ((window as any).__combustionBleDiag || []).filter(
        (d: any) => d.op === 'uart-write' && d.level === 'error'
      )
    );
    expect(diagErrors).toHaveLength(0);

    for (const id of seededIds) {
      await page.request.delete(`/api/v1/recipes/${encodeURIComponent(id)}`);
    }
  });
});
