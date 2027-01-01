import { test, expect } from './coverage';
import { login } from './helpers';

test.describe('Combustion BLE Reliability (Strict Single-Flight Mock)', () => {
  test.afterEach(async ({ page }) => {
    await page.request
      .post('/api/v1/combustion/live', {
        data: { probe_id: '*', action: 'clear' },
      })
      .catch(() => {});
  });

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

  test('native Android BLE bridge serializes recipe UART writes and forwards cook metadata', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__nativeUartFrames = [];
      (window as any).__nativeWriteErrors = [];
      (window as any).__nativeLiveCookPayloads = [];
      let writeInFlight = false;

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };

      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };

      const b64ToBytes = (b64: string) => {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return Array.from(out);
      };

      // Build a minimal valid Combustion Instant Read advertisement (0x01, serial, 8x13-bit temps = 42.5°C, mode=1 Instant Read)
      const adv = new Uint8Array(20);
      adv[0] = 0x01; // Probe
      const rawTemp = Math.round((42.5 + 20.0) / 0.05); // 1250
      adv[5] = rawTemp & 0xff;
      adv[6] = (rawTemp >> 8) & 0x1f;
      adv[18] = 0x01; // Instant Read mode

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '0.2.0',
        getVersionCode: () => 2,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        startScan: () => {
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'AA:BB:CC:DD:EE:FF',
              name: 'Native Probe',
              rssi: -52,
              manufacturerData: { '2503': bytesToB64(adv) },
            });
          }, 15);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          setTimeout(() => emit({ type: 'connected', deviceId: addr }), 10);
          setTimeout(
            () =>
              emit({
                type: 'servicesDiscovered',
                status: 0,
                services: [
                  {
                    uuid: '00000100-caab-3792-3d44-97ae51c1407a',
                    characteristics: ['00000101-caab-3792-3d44-97ae51c1407a'],
                  },
                ],
              }),
            25
          );
        },
        disconnect: () => {},
        read: () => true,
        write: (svc: string, ch: string, b64: string) => {
          if (writeInFlight) {
            (window as any).__nativeWriteErrors.push('ERROR_GATT_WRITE_REQUEST_BUSY');
            return false;
          }
          writeInFlight = true;
          const bytes = b64ToBytes(b64);
          (window as any).__nativeUartFrames.push(bytes);
          setTimeout(() => {
            writeInFlight = false;
            emit({ type: 'write', serviceUuid: svc, charUuid: ch, status: 0 });
          }, 20);
          return true;
        },
        startNotifications: () => true,
        stopNotifications: () => true,
        updateLiveCook: (json: string) => {
          try {
            (window as any).__nativeLiveCookPayloads.push(JSON.parse(json));
          } catch {}
        },
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
      };
    });

    await login(page);
    const title = `Lamb Roast Native ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title,
        tags: ['lamb', 'roast'],
        ingredients: ['2kg leg of lamb'],
        markdown: '1. Roast lamb.',
        pull_temp_c: 51,
        desired_cook_temp_c: 60,
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const created = await createRes.json();

    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');
    await page.waitForFunction(
      () =>
        Array.isArray((window as any).__nativeLiveCookPayloads) &&
        (window as any).__nativeLiveCookPayloads.length >= 1,
      { timeout: 10000 }
    );

    // Select Lamb Roast while natively connected
    const picker = page.locator('#combustion-target-recipe-select');
    await picker.fill(title);
    await page.locator('#combustion-page-view ul button', { hasText: title }).first().click();

    await page.waitForFunction(
      () => (window as any).__nativeUartFrames.length >= 2,
      { timeout: 10000 }
    );
    const writeErrors: string[] = await page.evaluate(() => (window as any).__nativeWriteErrors);
    expect(writeErrors).toHaveLength(0);

    const frames: number[][] = await page.evaluate(() => (window as any).__nativeUartFrames);
    expect(frames[0][4]).toBe(0x05);
    expect((frames[0][6] | (frames[0][7] << 8)) & 0x3ff).toBe(510);
    expect(frames[1][4]).toBe(0x07);
    expect(frames[1][6]).toBe(5 << 3);

    // Wait briefly so React refs sync, then emit a GATT probe status notification (mode=1 Instant Read at 45.0°C)
    await page.waitForTimeout(50);
    await page.evaluate(() => {
      const gattPayload = new Uint8Array(24);
      const rawTemp = Math.round((45.0 + 20.0) / 0.05);
      gattPayload[8] = rawTemp & 0xff;
      gattPayload[9] = (rawTemp >> 8) & 0x1f;
      gattPayload[21] = 0x01; // Instant Read mode
      let s = '';
      for (let i = 0; i < gattPayload.length; i++) s += String.fromCharCode(gattPayload[i]);
      (window as any).__rrNativeBleEvent({
        type: 'notification',
        serviceUuid: '00000100-caab-3792-3d44-97ae51c1407a',
        charUuid: '00000101-caab-3792-3d44-97ae51c1407a',
        status: 0,
        value: btoa(s),
      });
    });

    await page.waitForFunction(
      (expectedTitle: string) =>
        ((window as any).__nativeLiveCookPayloads || []).some(
          (p: any) =>
            p.title === expectedTitle &&
            p.targetC === 51 &&
            p.desiredCookC === 60 &&
            p.safeCookLabel === 'Lamb Cuts'
        ),
      title,
      { timeout: 10000 }
    );

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(created.id)}`);
  });

  test('native Android BLE auto-reconnect updates ETA from 0% and visibilitychange polls stalled read', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__nativeReadCalls = 0;

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };

      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };

      const packGattSample = (opts: {
        coreC: number;
        state: number;
        mode: number;
        setpointC: number;
        heatStartC: number;
        secondsRemaining: number | null;
      }) => {
        const buf = new Uint8Array(30);
        const rawTemp = Math.round((opts.coreC + 20.0) / 0.05);
        // Write same temp into all 8 x 13-bit slots so core/surface/ambient are valid
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          buf[byteIdx] |= shifted & 0xff;
          buf[byteIdx + 1] |= (shifted >> 8) & 0xff;
          buf[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        buf[21] = 0x00; // Normal mode
        buf[22] = 0x00; // Battery OK, T1 core

        const spRaw = Math.round(opts.setpointC * 10);
        const hsRaw = Math.round(opts.heatStartC * 10);
        const secRaw = opts.secondsRemaining != null ? opts.secondsRemaining : 0x1ffff;
        let pred = 0n;
        pred |= BigInt(opts.state & 0xf);
        pred |= BigInt(opts.mode & 0x3) << 4n;
        pred |= BigInt(1) << 6n; // Removal prediction type
        pred |= BigInt(spRaw & 0x3ff) << 8n;
        pred |= BigInt(hsRaw & 0x3ff) << 18n;
        pred |= BigInt(secRaw & 0x1ffff) << 28n;
        for (let i = 0; i < 7; i++) {
          buf[23 + i] = Number((pred >> BigInt(i * 8)) & 0xffn);
        }
        return bytesToB64(buf);
      };

      (window as any).__emitGattSample = (opts: any) => {
        emit({
          type: 'notification',
          serviceUuid: '00000100-caab-3792-3d44-97ae51c1407a',
          charUuid: '00000101-caab-3792-3d44-97ae51c1407a',
          status: 0,
          value: packGattSample(opts),
        });
      };

      // Initial advertisement (20.0°C Instant Read)
      const adv = new Uint8Array(20);
      adv[0] = 0x01;
      const raw20 = Math.round((20.0 + 20.0) / 0.05);
      adv[5] = raw20 & 0xff;
      adv[6] = (raw20 >> 8) & 0x1f;
      adv[18] = 0x01;

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '0.2.0',
        getVersionCode: () => 2,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        startScan: () => {
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'AA:BB:CC:DD:EE:01',
              name: 'Probe Reconnect',
              rssi: -55,
              manufacturerData: { '2503': bytesToB64(adv) },
            });
          }, 15);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          setTimeout(() => emit({ type: 'connected', deviceId: addr }), 10);
          setTimeout(
            () =>
              emit({
                type: 'servicesDiscovered',
                status: 0,
                services: [
                  {
                    uuid: '00000100-caab-3792-3d44-97ae51c1407a',
                    characteristics: ['00000101-caab-3792-3d44-97ae51c1407a'],
                  },
                ],
              }),
            25
          );
        },
        reconnect: () => true,
        isGattConnected: () => true,
        disconnect: () => {},
        read: (svc: string, ch: string) => {
          (window as any).__nativeReadCalls += 1;
          // Respond to the read with a fresh Predicting sample once stalled test asks
          if ((window as any).__respondReadWith) {
            const payload = packGattSample((window as any).__respondReadWith);
            setTimeout(
              () =>
                emit({
                  type: 'read',
                  serviceUuid: svc,
                  charUuid: ch,
                  status: 0,
                  value: payload,
                }),
              10
            );
          }
          return true;
        },
        write: () => true,
        startNotifications: () => true,
        stopNotifications: () => true,
        updateLiveCook: () => {},
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
      };
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');

    await expect(page.locator('#live-probe-mode-badge')).toContainText('GATT · Connected', { timeout: 10000 });

    // Initial Cooking state at heatStartC -> 0% ETA
    await page.evaluate(() => {
      (window as any).__emitGattSample({
        coreC: 20.0,
        state: 2,
        mode: 1,
        setpointC: 51.0,
        heatStartC: 20.0,
        secondsRemaining: null,
      });
    });
    await expect(page.locator('#live-probe-prediction')).toContainText('0%');

    // Simulate auto-reconnect cycle
    await page.evaluate(() => {
      (window as any).__rrNativeBleEvent({
        type: 'reconnecting',
        deviceId: 'AA:BB:CC:DD:EE:01',
        attempt: 1,
        delayMs: 2000,
        autoConnect: false,
      });
    });
    await expect(page.locator('#live-probe-mode-badge')).toContainText('GATT · Reconnecting…');

    // Simulate reconnect completion + fresh Predicting packet
    await page.evaluate(() => {
      (window as any).__rrNativeBleEvent({
        type: 'servicesDiscovered',
        status: 0,
        services: [
          {
            uuid: '00000100-caab-3792-3d44-97ae51c1407a',
            characteristics: ['00000101-caab-3792-3d44-97ae51c1407a'],
          },
        ],
      });
      (window as any).__emitGattSample({
        coreC: 38.5,
        state: 3,
        mode: 1,
        setpointC: 51.0,
        heatStartC: 20.0,
        secondsRemaining: 900,
      });
    });
    await expect(page.locator('#live-probe-mode-badge')).toContainText('GATT · Connected');
    await expect(page.locator('#live-probe-prediction')).toContainText('15m 00s');

    // Simulate silent stall (>4s) followed by app foregrounding (visibilitychange)
    await page.waitForTimeout(4200);
    const readsBefore = await page.evaluate(() => (window as any).__nativeReadCalls);
    await page.evaluate(() => {
      (window as any).__respondReadWith = {
        coreC: 42.0,
        state: 3,
        mode: 1,
        setpointC: 51.0,
        heatStartC: 20.0,
        secondsRemaining: 600,
      };
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(async () => page.evaluate(() => (window as any).__nativeReadCalls)).toBeGreaterThan(readsBefore);
    await expect(page.locator('#live-probe-prediction')).toContainText('10m 00s');
  });

  test('selecting a recipe BEFORE connecting native Android BLE auto-pushes pull temp and SafeCook on connect', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__nativeUartFrames = [];
      let writeInFlight = false;

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };

      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };

      const b64ToBytes = (b64: string) => {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return Array.from(out);
      };

      // Stale previous-cook GATT status with setpoint 70.0°C (must NOT overwrite the recipe's 58°C)
      const oldGatt = new Uint8Array(30);
      const rawTemp = Math.round((22.0 + 20.0) / 0.05);
      for (let i = 0; i < 8; i++) {
        const bitStart = i * 13;
        const byteIdx = 8 + Math.floor(bitStart / 8);
        const bitOff = bitStart % 8;
        const shifted = rawTemp << bitOff;
        oldGatt[byteIdx] |= shifted & 0xff;
        oldGatt[byteIdx + 1] |= (shifted >> 8) & 0xff;
        oldGatt[byteIdx + 2] |= (shifted >> 16) & 0xff;
      }
      oldGatt[21] = 0x00;
      oldGatt[22] = 0x00;
      let pred = 0n;
      pred |= BigInt(2); // Cooking
      pred |= BigInt(1) << 4n; // Removal mode
      pred |= BigInt(1) << 6n;
      pred |= BigInt(700 & 0x3ff) << 8n; // Old 70.0°C setpoint
      pred |= BigInt(200 & 0x3ff) << 18n;
      pred |= BigInt(0x1ffff) << 28n;
      for (let i = 0; i < 7; i++) oldGatt[23 + i] = Number((pred >> BigInt(i * 8)) & 0xffn);
      const oldGattB64 = bytesToB64(oldGatt);

      const adv = new Uint8Array(20);
      adv[0] = 0x01;
      adv[5] = rawTemp & 0xff;
      adv[6] = (rawTemp >> 8) & 0x1f;
      adv[18] = 0x01;

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '0.2.0',
        getVersionCode: () => 2,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        startScan: () => {
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'AA:BB:CC:DD:EE:02',
              name: 'Pork Probe',
              rssi: -50,
              manufacturerData: { '2503': bytesToB64(adv) },
            });
          }, 15);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          setTimeout(() => emit({ type: 'connected', deviceId: addr }), 10);
          setTimeout(
            () =>
              emit({
                type: 'servicesDiscovered',
                status: 0,
                services: [
                  {
                    uuid: '00000100-caab-3792-3d44-97ae51c1407a',
                    characteristics: ['00000101-caab-3792-3d44-97ae51c1407a'],
                  },
                ],
              }),
            25
          );
        },
        reconnect: () => true,
        isGattConnected: () => true,
        disconnect: () => {},
        read: (svc: string, ch: string) => {
          setTimeout(() => emit({ type: 'read', serviceUuid: svc, charUuid: ch, status: 0, value: oldGattB64 }), 10);
          return true;
        },
        write: (svc: string, ch: string, b64: string) => {
          if (writeInFlight) return false;
          writeInFlight = true;
          (window as any).__nativeUartFrames.push(b64ToBytes(b64));
          setTimeout(() => {
            writeInFlight = false;
            emit({ type: 'write', serviceUuid: svc, charUuid: ch, status: 0 });
          }, 15);
          return true;
        },
        startNotifications: () => true,
        stopNotifications: () => true,
        updateLiveCook: () => {},
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
      };
    });

    await login(page);
    const title = `Pork Roast Pre-Connect ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title,
        tags: ['pork', 'roast'],
        ingredients: ['2kg pork loin'],
        markdown: '1. Roast pork.',
        pull_temp_c: 58,
        desired_cook_temp_c: 63,
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const created = await createRes.json();

    await page.goto('/combustion');

    // Select recipe BEFORE connecting probe
    const picker = page.locator('#combustion-target-recipe-select');
    await picker.fill(title);
    await page.locator('#combustion-page-view ul button', { hasText: title }).first().click();

    await page.click('#probe-settings-toggle-btn');
    await expect(page.locator('#probe-recipe-preset-banner')).toContainText('58.0°C');
    await expect(page.locator('#probe-safecook-select')).toHaveValue('3');
    expect(await page.evaluate(() => (window as any).__nativeUartFrames.length)).toBe(0);

    // Now connect the probe — both UART frames must be auto-pushed on connect
    await page.click('#probe-connect-ble-btn');
    await page.waitForFunction(() => (window as any).__nativeUartFrames.length >= 2, { timeout: 10000 });

    const frames: number[][] = await page.evaluate(() => (window as any).__nativeUartFrames);
    expect(frames[0][4]).toBe(0x05);
    expect((frames[0][6] | (frames[0][7] << 8)) & 0x3ff).toBe(580);
    expect(((frames[0][6] | (frames[0][7] << 8)) >> 10) & 0x3).toBe(1);
    expect(frames[1][4]).toBe(0x07);
    expect(frames[1][6]).toBe(3 << 3);

    // Old 70°C setpoint from initial GATT read must not overwrite recipe's 58°C
    await expect(page.locator('#probe-pull-target-input')).toHaveValue('58');

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(created.id)}`);
  });

  test('native Android BLE prefers stronger MeatNet Booster over weak Probe and tunnels status + commands', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__connectedDeviceId = null;
      (window as any).__nativeUartFrames = [];
      let writeInFlight = false;

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };

      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };

      const b64ToBytes = (b64: string) => {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return Array.from(out);
      };

      const rawTemp = (c: number) => Math.round((c + 20.0) / 0.05);
      const packAdv = (productType: number, serialNum: number, coreC: number) => {
        const buf = new Uint8Array(20);
        const view = new DataView(buf.buffer);
        buf[0] = productType;
        view.setUint32(1, serialNum, true);
        const rt = rawTemp(coreC);
        buf[5] = rt & 0xff;
        buf[6] = (rt >> 8) & 0x1f;
        buf[18] = 0x01; // Instant Read
        return bytesToB64(buf);
      };

      // Build MeatNet NodeProbeStatusRequest (0x45) with 10-byte NodeRequest header
      const buildMeatNetStatusFrame = (serialNum: number, coreC: number, secondsRemaining: number) => {
        const payload = new Uint8Array(35); // 4 serial + 30 ProbeStatus + 1 hopCount
        const pv = new DataView(payload.buffer);
        pv.setUint32(0, serialNum, true);
        const rt = rawTemp(coreC);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 4 + 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rt << bitOff;
          payload[byteIdx] |= shifted & 0xff;
          payload[byteIdx + 1] |= (shifted >> 8) & 0xff;
          payload[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        payload[4 + 21] = 0x00; // Normal mode
        payload[4 + 22] = 0x00; // Battery OK, T1 core
        let pred = 0n;
        pred |= BigInt(3); // Predicting
        pred |= BigInt(1) << 4n; // Removal mode
        pred |= BigInt(1) << 6n;
        pred |= BigInt(510 & 0x3ff) << 8n;
        pred |= BigInt(200 & 0x3ff) << 18n;
        pred |= BigInt(secondsRemaining & 0x1ffff) << 28n;
        for (let i = 0; i < 7; i++) payload[4 + 23 + i] = Number((pred >> BigInt(i * 8)) & 0xffn);
        payload[34] = 0x01; // hopCount

        const frame = new Uint8Array(10 + payload.length);
        const fv = new DataView(frame.buffer);
        frame[0] = 0xca;
        frame[1] = 0xfe;
        frame[4] = 0x45; // PROBE_STATUS
        fv.setUint32(5, 0x12345678, true); // reqId
        frame[9] = payload.length;
        frame.set(payload, 10);
        return bytesToB64(frame);
      };

      const SERIAL = 0x1000a717;
      const weakProbeAdv = packAdv(0x01, SERIAL, 40.0);
      const boosterNodeAdv = packAdv(0x05, 0x2000b828, 40.0);
      const boosterRepeatAdv = packAdv(0x02, SERIAL, 40.0);

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '0.2.0',
        getVersionCode: () => 2,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        startScan: () => {
          // Weak direct Probe arrives FIRST at -84 dBm
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'AA:AA:AA:AA:AA:01',
              name: 'Combustion Probe',
              rssi: -84,
              manufacturerData: { '2503': weakProbeAdv },
            });
          }, 10);
          // Strong MeatNet Booster arrives shortly after at -52 dBm (repeating probe data)
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'BB:BB:BB:BB:BB:02',
              name: 'Combustion Booster',
              rssi: -52,
              manufacturerData: { '2503': boosterNodeAdv },
            });
            emit({
              type: 'scanResult',
              deviceId: 'BB:BB:BB:BB:BB:02',
              name: 'Combustion Booster',
              rssi: -52,
              manufacturerData: { '2503': boosterRepeatAdv },
            });
          }, 100);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          (window as any).__connectedDeviceId = addr;
          setTimeout(() => emit({ type: 'connected', deviceId: addr }), 10);
          setTimeout(
            () =>
              emit({
                type: 'servicesDiscovered',
                status: 0,
                // Booster/Display exposes Nordic UART service only (no 00000100 Probe Status service)
                services: [
                  {
                    uuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
                    characteristics: [
                      '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
                      '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
                    ],
                  },
                ],
              }),
            25
          );
          setTimeout(
            () =>
              emit({
                type: 'notification',
                serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
                charUuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
                status: 0,
                value: buildMeatNetStatusFrame(SERIAL, 44.5, 720),
              }),
            60
          );
        },
        reconnect: () => true,
        isGattConnected: () => true,
        disconnect: () => {},
        read: () => true,
        write: (svc: string, ch: string, b64: string) => {
          if (writeInFlight) return false;
          writeInFlight = true;
          (window as any).__nativeUartFrames.push(b64ToBytes(b64));
          setTimeout(() => {
            writeInFlight = false;
            emit({ type: 'write', serviceUuid: svc, charUuid: ch, status: 0 });
          }, 15);
          return true;
        },
        startNotifications: () => true,
        stopNotifications: () => true,
        updateLiveCook: () => {},
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
      };
    });

    await login(page);
    const title = `Lamb MeatNet Test ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title,
        tags: ['lamb', 'roast'],
        ingredients: ['2kg lamb leg'],
        markdown: '1. Roast lamb.',
        pull_temp_c: 51,
        desired_cook_temp_c: 60,
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const created = await createRes.json();

    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');

    // Must wait through scan window and select the stronger Booster (BB:BB:BB:BB:BB:02)
    await page.waitForFunction(() => (window as any).__connectedDeviceId !== null, { timeout: 10000 });
    expect(await page.evaluate(() => (window as any).__connectedDeviceId)).toBe('BB:BB:BB:BB:BB:02');

    // MeatNet 0x45 status notification over UART TX must update Core temp and ETA
    await expect(page.locator('#live-probe-core-temp')).toContainText('44.5°C', { timeout: 10000 });
    await expect(page.locator('#live-probe-prediction')).toContainText('12m 00s');

    // Selecting a recipe must send MeatNet NodeRequest frames (10-byte header + LE probe serial 0x1000A717)
    const picker = page.locator('#combustion-target-recipe-select');
    await picker.fill(title);
    await page.locator('#combustion-page-view ul button', { hasText: title }).first().click();

    await page.waitForFunction(() => (window as any).__nativeUartFrames.length >= 2, { timeout: 10000 });
    const frames: number[][] = await page.evaluate(() => (window as any).__nativeUartFrames);
    // Frame 0: Set Prediction (0x05)
    expect(frames[0][0]).toBe(0xca);
    expect(frames[0][1]).toBe(0xfe);
    expect(frames[0][4]).toBe(0x05);
    expect(frames[0][9]).toBe(6); // 4 serial + 2 prediction
    expect(frames[0].slice(10, 14)).toEqual([0x17, 0xa7, 0x00, 0x10]); // 0x1000A717 LE
    expect((frames[0][14] | (frames[0][15] << 8)) & 0x3ff).toBe(510);
    // Frame 1: Configure FoodSafe (0x07)
    expect(frames[1][4]).toBe(0x07);
    expect(frames[1][9]).toBe(14); // 4 serial + 10 foodsafe
    expect(frames[1].slice(10, 14)).toEqual([0x17, 0xa7, 0x00, 0x10]);
    expect(frames[1][14]).toBe(5 << 3); // Lamb Cuts

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(created.id)}`);
  });

  test('notification shade markPulled action enters Resting state, mutes alarm, and keeps Resting on subsequent probe readings', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__nativeLiveCookPayloads = [];
      (window as any).__muteCookAlarmCalls = 0;
      (window as any).__triggerCookAlarmCalls = 0;

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };
      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };
      const packGattSample = (coreC: number, state: number, mode: number, setpointC: number, secondsRemaining: number | null) => {
        const buf = new Uint8Array(30);
        const rawTemp = Math.round((coreC + 20.0) / 0.05);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          buf[byteIdx] |= shifted & 0xff;
          buf[byteIdx + 1] |= (shifted >> 8) & 0xff;
          buf[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        buf[21] = 0x00;
        buf[22] = 0x00;
        const spRaw = Math.round(setpointC * 10);
        const secRaw = secondsRemaining != null ? secondsRemaining : 0x1ffff;
        let pred = 0n;
        pred |= BigInt(state & 0xf);
        pred |= BigInt(mode & 0x3) << 4n;
        pred |= BigInt(1) << 6n;
        pred |= BigInt(spRaw & 0x3ff) << 8n;
        pred |= BigInt(200 & 0x3ff) << 18n;
        pred |= BigInt(secRaw & 0x1ffff) << 28n;
        for (let i = 0; i < 7; i++) {
          buf[23 + i] = Number((pred >> BigInt(i * 8)) & 0xffn);
        }
        return bytesToB64(buf);
      };

      (window as any).__emitSample = (coreC: number, state: number, mode: number, setpointC: number, sec: number | null) => {
        emit({
          type: 'notification',
          serviceUuid: '00000100-caab-3792-3d44-97ae51c1407a',
          charUuid: '00000101-caab-3792-3d44-97ae51c1407a',
          status: 0,
          value: packGattSample(coreC, state, mode, setpointC, sec),
        });
      };

      const adv = new Uint8Array(24);
      adv[0] = 0x01;
      adv[1] = 0x17;
      adv[2] = 0xa7;
      adv[3] = 0x00;
      adv[4] = 0x10;
      const rawInit = Math.round((48.0 + 20.0) / 0.05);
      adv[5] = rawInit & 0xff;
      adv[6] = (rawInit >> 8) & 0x1f;
      adv[18] = 0x01;

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '1.3.2',
        getVersionCode: () => 132,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        startScan: () => {
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'AA:BB:CC:DD:EE:11',
              name: 'Native Probe',
              rssi: -50,
              manufacturerData: { '2503': bytesToB64(adv) },
            });
          }, 15);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          setTimeout(() => emit({ type: 'connected', deviceId: addr }), 10);
          setTimeout(
            () =>
              emit({
                type: 'servicesDiscovered',
                status: 0,
                services: [
                  {
                    uuid: '00000100-caab-3792-3d44-97ae51c1407a',
                    characteristics: ['00000101-caab-3792-3d44-97ae51c1407a'],
                  },
                ],
              }),
            25
          );
        },
        disconnect: () => {},
        read: () => true,
        write: () => true,
        startNotifications: () => true,
        stopNotifications: () => true,
        updateLiveCook: (json: string) => {
          try {
            (window as any).__nativeLiveCookPayloads.push(JSON.parse(json));
          } catch {}
        },
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
        triggerCookAlarm: () => {
          (window as any).__triggerCookAlarmCalls++;
        },
        muteCookAlarm: () => {
          (window as any).__muteCookAlarmCalls++;
        },
      };
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');
    await page.waitForFunction(
      () => (window as any).__nativeLiveCookPayloads.length >= 1,
      { timeout: 10000 }
    );

    // Emit reading at 51.0°C with target 50.0°C so alarm triggers
    await page.evaluate(() => {
      (window as any).__emitSample(51.0, 3, 2, 50.0, 60);
    });
    await page.waitForFunction(() => (window as any).__triggerCookAlarmCalls >= 1, { timeout: 10000 });

    // Trigger notification shade "Mark Pulled" action
    await page.evaluate(() => {
      (window as any).__rrNativeBleEvent({ type: 'uiAction', action: 'markPulled' });
    });

    await expect(page.locator('#live-probe-rest-banner')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#live-probe-rest-banner')).toContainText('Resting');
    await expect(page.locator('#live-probe-rest-banner')).toContainText('51.0°C');
    expect(await page.evaluate(() => (window as any).__muteCookAlarmCalls)).toBeGreaterThanOrEqual(1);

    const afterMark = await page.evaluate(() => {
      const arr = (window as any).__nativeLiveCookPayloads;
      return arr[arr.length - 1];
    });
    expect(afterMark.stage).toBe('Resting');
    expect(afterMark.etaSeconds).toBe(-1);

    // Emit subsequent probe reading still reporting Predicting (state=3) -> must STAY Resting!
    await page.evaluate(() => {
      (window as any).__emitSample(52.5, 3, 2, 50.0, 120);
    });
    await expect(page.locator('#live-probe-rest-banner')).toContainText('52.5°C', { timeout: 10000 });
    const afterNext = await page.evaluate(() => {
      const arr = (window as any).__nativeLiveCookPayloads;
      return arr[arr.length - 1];
    });
    expect(afterNext.stage).toBe('Resting');
    expect(afterNext.etaSeconds).toBe(-1);
  });

  test('dismissing alarm on Combustion Display (MeatNet SILENCE_ALARMS 0x0C) stops phone alarm', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__triggerCookAlarmCalls = 0;
      (window as any).__muteCookAlarmCalls = 0;

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };
      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };
      const crc16 = (data: Uint8Array) => {
        let crc = 0xffff;
        for (let i = 0; i < data.length; i++) {
          crc ^= data[i] << 8;
          for (let b = 0; b < 8; b++) {
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
          }
        }
        return crc;
      };
      const wrapNodeReq = (msgType: number, payload: Uint8Array) => {
        const body = new Uint8Array(6 + payload.length);
        body[0] = msgType;
        body[1] = 0x42;
        body[5] = payload.length;
        body.set(payload, 6);
        const crc = crc16(body);
        const frame = new Uint8Array(4 + body.length);
        frame[0] = 0xca;
        frame[1] = 0xfe;
        frame[2] = crc & 0xff;
        frame[3] = (crc >> 8) & 0xff;
        frame.set(body, 4);
        return bytesToB64(frame);
      };
      const buildMeatNetStatus = (coreC: number, setpointC: number) => {
        const payload = new Uint8Array(34);
        payload[0] = 0x17;
        payload[1] = 0xa7;
        payload[2] = 0x00;
        payload[3] = 0x10;
        const rawTemp = Math.round((coreC + 20.0) / 0.05);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 4 + 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          payload[byteIdx] |= shifted & 0xff;
          payload[byteIdx + 1] |= (shifted >> 8) & 0xff;
          payload[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        payload[4 + 21] = 0x00;
        payload[4 + 22] = 0x00;
        const spRaw = Math.round(setpointC * 10);
        let pred = 0n;
        pred |= BigInt(3);
        pred |= BigInt(2) << 4n;
        pred |= BigInt(1) << 6n;
        pred |= BigInt(spRaw & 0x3ff) << 8n;
        pred |= BigInt(200 & 0x3ff) << 18n;
        pred |= BigInt(30) << 28n;
        for (let i = 0; i < 7; i++) {
          payload[4 + 23 + i] = Number((pred >> BigInt(i * 8)) & 0xffn);
        }
        return wrapNodeReq(0x45, payload);
      };

      (window as any).__emitDisplaySilence = () => {
        const payload = new Uint8Array(16);
        payload[0] = 1; // global = true
        emit({
          type: 'notification',
          serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
          charUuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
          status: 0,
          value: wrapNodeReq(0x0c, payload),
        });
      };

      const boosterAdv = new Uint8Array(24);
      boosterAdv[0] = 0x02; // repeater/display carrying probe data
      boosterAdv[1] = 0x17;
      boosterAdv[2] = 0xa7;
      boosterAdv[3] = 0x00;
      boosterAdv[4] = 0x10;
      const rawInit = Math.round((49.0 + 20.0) / 0.05);
      boosterAdv[5] = rawInit & 0xff;
      boosterAdv[6] = (rawInit >> 8) & 0x1f;
      boosterAdv[18] = 0x01;

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '1.3.2',
        getVersionCode: () => 132,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        startScan: () => {
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'CC:CC:CC:CC:CC:03',
              name: 'Combustion Display',
              rssi: -42,
              manufacturerData: { '2503': bytesToB64(boosterAdv) },
            });
          }, 15);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          setTimeout(() => emit({ type: 'connected', deviceId: addr }), 10);
          setTimeout(() => {
            emit({
              type: 'servicesDiscovered',
              status: 0,
              services: [
                {
                  uuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
                  characteristics: [
                    '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
                    '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
                  ],
                },
              ],
            });
            setTimeout(() => {
              emit({
                type: 'notification',
                serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
                charUuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
                status: 0,
                value: buildMeatNetStatus(51.2, 50.0),
              });
            }, 40);
          }, 25);
        },
        disconnect: () => {},
        read: () => true,
        write: () => true,
        startNotifications: () => true,
        stopNotifications: () => true,
        updateLiveCook: () => {},
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
        triggerCookAlarm: () => {
          (window as any).__triggerCookAlarmCalls++;
        },
        muteCookAlarm: () => {
          (window as any).__muteCookAlarmCalls++;
        },
      };
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');

    await page.waitForFunction(() => (window as any).__triggerCookAlarmCalls >= 1, { timeout: 10000 });
    expect(await page.evaluate(() => (window as any).__muteCookAlarmCalls)).toBe(0);

    // Display sends MeatNet SILENCE_ALARMS (0x0C)
    await page.evaluate(() => {
      (window as any).__emitDisplaySilence();
    });

    await page.waitForFunction(() => (window as any).__muteCookAlarmCalls >= 1, { timeout: 10000 });
    await expect(page.getByText('Alarm dismissed from Display')).toBeVisible({ timeout: 10000 });
  });

  test('native Android BLE roams to strongest device on reconnect (MeatNet Booster -> direct Probe) and re-subscribes', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__startNotifyCalls = [];
      (window as any).__targetSerialCalls = [];

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };
      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };
      const crc16 = (data: Uint8Array) => {
        let crc = 0xffff;
        for (let i = 0; i < data.length; i++) {
          crc ^= data[i] << 8;
          for (let b = 0; b < 8; b++) {
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
          }
        }
        return crc;
      };
      const buildMeatNetStatus = (coreC: number) => {
        const payload = new Uint8Array(34);
        payload[0] = 0x17;
        payload[1] = 0xa7;
        payload[2] = 0x00;
        payload[3] = 0x10;
        const rawTemp = Math.round((coreC + 20.0) / 0.05);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 4 + 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          payload[byteIdx] |= shifted & 0xff;
          payload[byteIdx + 1] |= (shifted >> 8) & 0xff;
          payload[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        const body = new Uint8Array(6 + payload.length);
        body[0] = 0x45;
        body[1] = 0x01;
        body[5] = payload.length;
        body.set(payload, 6);
        const crc = crc16(body);
        const frame = new Uint8Array(4 + body.length);
        frame[0] = 0xca;
        frame[1] = 0xfe;
        frame[2] = crc & 0xff;
        frame[3] = (crc >> 8) & 0xff;
        frame.set(body, 4);
        return bytesToB64(frame);
      };
      const buildDirectStatus = (coreC: number) => {
        const buf = new Uint8Array(30);
        const rawTemp = Math.round((coreC + 20.0) / 0.05);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          buf[byteIdx] |= shifted & 0xff;
          buf[byteIdx + 1] |= (shifted >> 8) & 0xff;
          buf[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        return bytesToB64(buf);
      };

      (window as any).__simulateRoamToDirectProbe = () => {
        emit({
          type: 'disconnected',
          deviceId: 'BB:BB:BB:BB:BB:01',
          status: 8,
          willReconnect: true,
          attempt: 1,
        });
        emit({
          type: 'reconnecting',
          deviceId: 'AA:AA:AA:AA:AA:02',
          name: 'Direct Probe Near',
          rssi: -46,
          roamed: true,
          attempt: 1,
          delayMs: 0,
          autoConnect: false,
        });
        emit({
          type: 'connected',
          deviceId: 'AA:AA:AA:AA:AA:02',
          name: 'Direct Probe Near',
        });
        emit({
          type: 'servicesDiscovered',
          deviceId: 'AA:AA:AA:AA:AA:02',
          status: 0,
          services: [
            {
              uuid: '00000100-caab-3792-3d44-97ae51c1407a',
              characteristics: ['00000101-caab-3792-3d44-97ae51c1407a'],
            },
            {
              uuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
              characteristics: [
                '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
                '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
              ],
            },
          ],
        });
        setTimeout(() => {
          emit({
            type: 'notification',
            serviceUuid: '00000100-caab-3792-3d44-97ae51c1407a',
            charUuid: '00000101-caab-3792-3d44-97ae51c1407a',
            status: 0,
            value: buildDirectStatus(48.2),
          });
        }, 30);
      };

      const boosterAdv = new Uint8Array(24);
      boosterAdv[0] = 0x02;
      boosterAdv[1] = 0x17;
      boosterAdv[2] = 0xa7;
      boosterAdv[3] = 0x00;
      boosterAdv[4] = 0x10;
      const rawInit = Math.round((44.0 + 20.0) / 0.05);
      boosterAdv[5] = rawInit & 0xff;
      boosterAdv[6] = (rawInit >> 8) & 0x1f;
      boosterAdv[18] = 0x01;

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '1.3.3',
        getVersionCode: () => 133,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        setTargetProbeSerial: (serial: string) => {
          (window as any).__targetSerialCalls.push(serial);
        },
        startScan: () => {
          setTimeout(() => {
            emit({
              type: 'scanResult',
              deviceId: 'BB:BB:BB:BB:BB:01',
              name: 'Kitchen Booster',
              rssi: -52,
              manufacturerData: { '2503': bytesToB64(boosterAdv) },
            });
          }, 15);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          setTimeout(() => emit({ type: 'connected', deviceId: addr, name: 'Kitchen Booster' }), 10);
          setTimeout(() => {
            emit({
              type: 'servicesDiscovered',
              deviceId: addr,
              status: 0,
              services: [
                {
                  uuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
                  characteristics: [
                    '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
                    '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
                  ],
                },
              ],
            });
            setTimeout(() => {
              emit({
                type: 'notification',
                serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
                charUuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
                status: 0,
                value: buildMeatNetStatus(45.0),
              });
            }, 30);
          }, 25);
        },
        disconnect: () => {},
        read: () => true,
        write: () => true,
        startNotifications: (svc: string, ch: string) => {
          (window as any).__startNotifyCalls.push(`${svc}/${ch}`.toLowerCase());
          return true;
        },
        stopNotifications: () => true,
        updateLiveCook: () => {},
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
      };
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');

    await expect(page.locator('#live-probe-core-temp')).toContainText('45.0°C', { timeout: 10000 });
    expect(await page.evaluate(() => (window as any).__targetSerialCalls)).toContain('1000A717');

    // Roam from MeatNet Booster -> stronger direct Probe
    await page.evaluate(() => {
      (window as any).__simulateRoamToDirectProbe();
    });

    await expect(page.locator('#live-probe-core-temp')).toContainText('48.2°C', { timeout: 10000 });
    const notifyCalls: string[] = await page.evaluate(() => (window as any).__startNotifyCalls);
    expect(notifyCalls).toContain(
      '00000100-caab-3792-3d44-97ae51c1407a/00000101-caab-3792-3d44-97ae51c1407a'
    );
  });

  test('native Android BLE fallback rescans and picks stronger Display when reconnect fires without bridge.reconnect', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__connectHistory = [];
      let scanCount = 0;

      const emit = (ev: any) => {
        if (typeof (window as any).__rrNativeBleEvent === 'function') {
          (window as any).__rrNativeBleEvent(ev);
        }
      };
      const bytesToB64 = (bytes: Uint8Array) => {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      };
      const makeAdv = (productType: number, tempC: number) => {
        const buf = new Uint8Array(24);
        buf[0] = productType;
        buf[1] = 0x17;
        buf[2] = 0xa7;
        buf[3] = 0x00;
        buf[4] = 0x10;
        const raw = Math.round((tempC + 20.0) / 0.05);
        buf[5] = raw & 0xff;
        buf[6] = (raw >> 8) & 0x1f;
        buf[18] = 0x01;
        return bytesToB64(buf);
      };

      (window as any).RustRecipesNativeBle = {
        isAvailable: () => true,
        getVersionName: () => '1.2.9',
        getVersionCode: () => 129,
        changeServerUrl: () => {},
        checkForUpdate: () => {},
        ensurePermissions: () => {},
        startScan: () => {
          scanCount++;
          const currentScan = scanCount;
          setTimeout(() => {
            if (currentScan === 1) {
              emit({
                type: 'scanResult',
                deviceId: 'AA:AA:AA:AA:AA:01',
                name: 'Weak Probe',
                rssi: -58,
                manufacturerData: { '2503': makeAdv(0x01, 42.0) },
              });
            } else {
              emit({
                type: 'scanResult',
                deviceId: 'AA:AA:AA:AA:AA:01',
                name: 'Weak Probe',
                rssi: -88,
                manufacturerData: { '2503': makeAdv(0x01, 42.0) },
              });
              emit({
                type: 'scanResult',
                deviceId: 'CC:CC:CC:CC:CC:03',
                name: 'Hall Display',
                rssi: -44,
                manufacturerData: { '2503': makeAdv(0x02, 42.0) },
              });
            }
          }, 15);
        },
        stopScan: () => {},
        connect: (addr: string) => {
          (window as any).__connectHistory.push(addr);
          setTimeout(() => emit({ type: 'connected', deviceId: addr }), 10);
          setTimeout(
            () =>
              emit({
                type: 'servicesDiscovered',
                deviceId: addr,
                status: 0,
                services: [
                  {
                    uuid: addr.startsWith('CC')
                      ? '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
                      : '00000100-caab-3792-3d44-97ae51c1407a',
                    characteristics: addr.startsWith('CC')
                      ? ['6e400003-b5a3-f393-e0a9-e50e24dcca9e']
                      : ['00000101-caab-3792-3d44-97ae51c1407a'],
                  },
                ],
              }),
            25
          );
        },
        disconnect: () => {},
        read: () => true,
        write: () => true,
        startNotifications: () => true,
        stopNotifications: () => true,
        updateLiveCook: () => {},
        stopLiveCook: () => {},
        setKeepScreenOn: () => {},
      };

      (window as any).__triggerVisibilityReconnect = () => {
        emit({
          type: 'disconnected',
          deviceId: 'AA:AA:AA:AA:AA:01',
          status: 8,
          willReconnect: true,
          attempt: 1,
        });
        const realNow = Date.now;
        Date.now = () => realNow() + 20000;
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        setTimeout(() => {
          Date.now = realNow;
        }, 50);
      };
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');

    await page.waitForFunction(
      () => (window as any).__connectHistory.length >= 1,
      { timeout: 10000 }
    );
    expect(await page.evaluate(() => (window as any).__connectHistory[0])).toBe('AA:AA:AA:AA:AA:01');

    // Trigger stale reconnect on older APK (no bridge.reconnect) -> must rescan and pick CC:CC:CC:CC:CC:03
    await page.evaluate(() => {
      (window as any).__triggerVisibilityReconnect();
    });

    await page.waitForFunction(
      () => (window as any).__connectHistory.length >= 2,
      { timeout: 10000 }
    );
    expect(await page.evaluate(() => (window as any).__connectHistory[1])).toBe('CC:CC:CC:CC:CC:03');
  });

  test('Web Bluetooth supports MeatNet Booster/Display GATT telemetry (0x45), recipe commands, and SILENCE_ALARMS (0x0C)', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).__webUartWrites = [];

      const crc16 = (data: Uint8Array) => {
        let crc = 0xffff;
        for (let i = 0; i < data.length; i++) {
          crc ^= data[i] << 8;
          for (let b = 0; b < 8; b++) {
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
          }
        }
        return crc;
      };
      const wrapNodeReq = (msgType: number, payload: Uint8Array) => {
        const body = new Uint8Array(6 + payload.length);
        body[0] = msgType;
        body[1] = 0x11;
        body[5] = payload.length;
        body.set(payload, 6);
        const crc = crc16(body);
        const frame = new Uint8Array(4 + body.length);
        frame[0] = 0xca;
        frame[1] = 0xfe;
        frame[2] = crc & 0xff;
        frame[3] = (crc >> 8) & 0xff;
        frame.set(body, 4);
        return new DataView(frame.buffer);
      };
      const buildMeatNetStatus = (coreC: number, setpointC: number, secondsRemaining: number) => {
        const payload = new Uint8Array(34);
        payload[0] = 0x17;
        payload[1] = 0xa7;
        payload[2] = 0x00;
        payload[3] = 0x10;
        const rawTemp = Math.round((coreC + 20.0) / 0.05);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 4 + 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          payload[byteIdx] |= shifted & 0xff;
          payload[byteIdx + 1] |= (shifted >> 8) & 0xff;
          payload[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        const spRaw = Math.round(setpointC * 10);
        let pred = 0n;
        pred |= BigInt(3);
        pred |= BigInt(2) << 4n;
        pred |= BigInt(1) << 6n;
        pred |= BigInt(spRaw & 0x3ff) << 8n;
        pred |= BigInt(200 & 0x3ff) << 18n;
        pred |= BigInt(secondsRemaining & 0x1ffff) << 28n;
        for (let i = 0; i < 7; i++) {
          payload[4 + 23 + i] = Number((pred >> BigInt(i * 8)) & 0xffn);
        }
        return wrapNodeReq(0x45, payload);
      };

      const txListeners: Array<(ev: any) => void> = [];
      const txChar = {
        uuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
        addEventListener: (t: string, fn: any) => {
          if (t === 'characteristicvaluechanged') txListeners.push(fn);
        },
        removeEventListener: (t: string, fn: any) => {
          if (t === 'characteristicvaluechanged') {
            const i = txListeners.indexOf(fn);
            if (i >= 0) txListeners.splice(i, 1);
          }
        },
        startNotifications: async () => {
          setTimeout(() => {
            const view = buildMeatNetStatus(51.2, 50.0, 420);
            txListeners.forEach((fn) => fn({ target: { value: view } }));
          }, 25);
        },
        stopNotifications: async () => {},
      };
      const rxChar = {
        uuid: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
        writeValue: async (frame: Uint8Array) => {
          (window as any).__webUartWrites.push(Array.from(frame));
        },
      };
      const uartService = {
        getCharacteristic: async (uuid: string) => {
          if (uuid === '6e400003-b5a3-f393-e0a9-e50e24dcca9e') return txChar;
          if (uuid === '6e400002-b5a3-f393-e0a9-e50e24dcca9e') return rxChar;
          throw new Error(`Unknown char ${uuid}`);
        },
      };
      const device: any = {
        id: 'web-booster-1',
        name: 'Kitchen Booster',
        addEventListener: () => {},
        removeEventListener: () => {},
        gatt: {
          connected: false,
          getPrimaryService: async (uuid: string) => {
            if (uuid === '00000100-caab-3792-3d44-97ae51c1407a') {
              throw Object.assign(new Error('No Services matching UUID'), { name: 'NotFoundError' });
            }
            if (uuid === '6e400001-b5a3-f393-e0a9-e50e24dcca9e') return uartService;
            throw new Error(`Unknown svc ${uuid}`);
          },
          connect: async () => {
            device.gatt.connected = true;
            return device.gatt;
          },
          disconnect: () => {
            device.gatt.connected = false;
          },
        },
      };

      (window as any).__emitWebSilenceAlarms = () => {
        const payload = new Uint8Array(16);
        payload[0] = 1;
        const view = wrapNodeReq(0x0c, payload);
        txListeners.forEach((fn) => fn({ target: { value: view } }));
      };

      Object.defineProperty(navigator, 'bluetooth', {
        configurable: true,
        value: {
          getDevices: async () => [],
          requestDevice: async () => device,
        },
      });
    });

    await login(page);
    const title = `WebBT Lamb MeatNet ${Date.now()}`;
    const createRes = await page.request.post('/api/v1/recipes', {
      data: {
        title,
        tags: ['lamb', 'roast'],
        ingredients: ['2kg lamb leg'],
        markdown: '1. Roast lamb.',
        pull_temp_c: 51,
        desired_cook_temp_c: 60,
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const created = await createRes.json();

    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');

    await expect(page.locator('#live-probe-core-temp')).toContainText('51.2°C', { timeout: 10000 });
    await expect(page.locator('#live-probe-prediction')).toContainText('7m 00s');

    const picker = page.locator('#combustion-target-recipe-select');
    await picker.fill(title);
    await page.locator('#combustion-page-view ul button', { hasText: title }).first().click();

    await page.waitForFunction(() => (window as any).__webUartWrites.length >= 2, { timeout: 10000 });
    const writes: number[][] = await page.evaluate(() => (window as any).__webUartWrites);
    expect(writes[0][4]).toBe(0x05);
    expect(writes[0].slice(10, 14)).toEqual([0x17, 0xa7, 0x00, 0x10]);
    expect(writes[1][4]).toBe(0x07);
    expect(writes[1][14]).toBe(5 << 3);

    await page.evaluate(() => {
      (window as any).__emitWebSilenceAlarms();
    });
    await expect(page.getByText('Alarm dismissed from Display')).toBeVisible({ timeout: 10000 });

    await page.request.delete(`/api/v1/recipes/${encodeURIComponent(created.id)}`);
  });

  test('Web Bluetooth roams to strongest paired MeatNet device on disconnect via watchAdvertisements RSSI', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('combustion_last_probe_id', 'booster-a');
      localStorage.setItem('combustion_known_device_ids', JSON.stringify(['booster-a', 'display-b']));
      (window as any).__webConnectLog = [];

      const crc16 = (data: Uint8Array) => {
        let crc = 0xffff;
        for (let i = 0; i < data.length; i++) {
          crc ^= data[i] << 8;
          for (let b = 0; b < 8; b++) {
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
          }
        }
        return crc;
      };
      const buildMeatNetStatus = (coreC: number) => {
        const payload = new Uint8Array(34);
        payload[0] = 0x17;
        payload[1] = 0xa7;
        payload[2] = 0x00;
        payload[3] = 0x10;
        const rawTemp = Math.round((coreC + 20.0) / 0.05);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 4 + 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          payload[byteIdx] |= shifted & 0xff;
          payload[byteIdx + 1] |= (shifted >> 8) & 0xff;
          payload[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        const body = new Uint8Array(6 + payload.length);
        body[0] = 0x45;
        body[1] = 0x01;
        body[5] = payload.length;
        body.set(payload, 6);
        const crc = crc16(body);
        const frame = new Uint8Array(4 + body.length);
        frame[0] = 0xca;
        frame[1] = 0xfe;
        frame[2] = crc & 0xff;
        frame[3] = (crc >> 8) & 0xff;
        frame.set(body, 4);
        return new DataView(frame.buffer);
      };
      const makeMfgMap = () => {
        const adv = new Uint8Array(24);
        adv[0] = 0x02;
        adv[1] = 0x17;
        adv[2] = 0xa7;
        adv[3] = 0x00;
        adv[4] = 0x10;
        const dv = new DataView(adv.buffer);
        return new Map([[2503, dv]]);
      };

      const makeDevice = (id: string, name: string, coreC: number, advRssi: number) => {
        const discListeners: Array<() => void> = [];
        const advListeners: Array<(ev: any) => void> = [];
        const txListeners: Array<(ev: any) => void> = [];
        const dev: any = {
          id,
          name,
          addEventListener: (t: string, fn: any) => {
            if (t === 'gattserverdisconnected') discListeners.push(fn);
            if (t === 'advertisementreceived') advListeners.push(fn);
          },
          removeEventListener: (t: string, fn: any) => {
            const arr = t === 'gattserverdisconnected' ? discListeners : t === 'advertisementreceived' ? advListeners : [];
            const i = arr.indexOf(fn);
            if (i >= 0) arr.splice(i, 1);
          },
          watchAdvertisements: async () => {
            setTimeout(() => {
              advListeners.forEach((fn) => fn({ rssi: advRssi, manufacturerData: makeMfgMap() }));
            }, 30);
          },
          __fireDisconnect: () => {
            dev.gatt.connected = false;
            discListeners.slice().forEach((fn) => fn());
          },
          gatt: {
            connected: false,
            connect: async () => {
              (window as any).__webConnectLog.push(id);
              dev.gatt.connected = true;
              return {
                connected: true,
                getPrimaryService: async (uuid: string) => {
                  if (uuid === '00000100-caab-3792-3d44-97ae51c1407a') {
                    throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
                  }
                  if (uuid === '6e400001-b5a3-f393-e0a9-e50e24dcca9e') {
                    return {
                      getCharacteristic: async (cuuid: string) => {
                        if (cuuid === '6e400003-b5a3-f393-e0a9-e50e24dcca9e') {
                          return {
                            addEventListener: (t: string, fn: any) => {
                              if (t === 'characteristicvaluechanged') txListeners.push(fn);
                            },
                            removeEventListener: (t: string, fn: any) => {
                              const i = txListeners.indexOf(fn);
                              if (i >= 0) txListeners.splice(i, 1);
                            },
                            startNotifications: async () => {
                              setTimeout(() => {
                                txListeners.forEach((fn) => fn({ target: { value: buildMeatNetStatus(coreC) } }));
                              }, 20);
                            },
                            stopNotifications: async () => {},
                          };
                        }
                        throw new Error(`Unknown char ${cuuid}`);
                      },
                    };
                  }
                  throw new Error(`Unknown svc ${uuid}`);
                },
              };
            },
            disconnect: () => {
              dev.gatt.connected = false;
            },
          },
        };
        return dev;
      };

      const boosterA = makeDevice('booster-a', 'Kitchen Booster', 45.0, -86);
      const displayB = makeDevice('display-b', 'Hall Display', 47.5, -44);
      (window as any).__dropBoosterA = () => boosterA.__fireDisconnect();

      Object.defineProperty(navigator, 'bluetooth', {
        configurable: true,
        value: {
          getDevices: async () => [boosterA, displayB],
          requestDevice: async () => boosterA,
        },
      });
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');
    await expect(page.locator('#live-probe-core-temp')).toContainText('45.0°C', { timeout: 10000 });

    // Drop booster-a -> must watchAdvertisements, see display-b (-44 dBm) > booster-a (-86 dBm), and roam
    await page.evaluate(() => {
      (window as any).__dropBoosterA();
    });

    await expect(page.locator('#live-probe-core-temp')).toContainText('47.5°C', { timeout: 10000 });
    const log: string[] = await page.evaluate(() => (window as any).__webConnectLog);
    expect(log).toEqual(['booster-a', 'display-b']);
  });

  test('Web Bluetooth retries and rotates to alternate paired device when reconnect gatt.connect() rejects', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('combustion_last_probe_id', 'booster-a');
      localStorage.setItem('combustion_known_device_ids', JSON.stringify(['booster-a', 'display-b']));
      (window as any).__webConnectAttempts = [];

      const crc16 = (data: Uint8Array) => {
        let crc = 0xffff;
        for (let i = 0; i < data.length; i++) {
          crc ^= data[i] << 8;
          for (let b = 0; b < 8; b++) {
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
          }
        }
        return crc;
      };
      const buildMeatNetStatus = (coreC: number) => {
        const payload = new Uint8Array(34);
        payload[0] = 0x17;
        payload[1] = 0xa7;
        payload[2] = 0x00;
        payload[3] = 0x10;
        const rawTemp = Math.round((coreC + 20.0) / 0.05);
        for (let i = 0; i < 8; i++) {
          const bitStart = i * 13;
          const byteIdx = 4 + 8 + Math.floor(bitStart / 8);
          const bitOff = bitStart % 8;
          const shifted = rawTemp << bitOff;
          payload[byteIdx] |= shifted & 0xff;
          payload[byteIdx + 1] |= (shifted >> 8) & 0xff;
          payload[byteIdx + 2] |= (shifted >> 16) & 0xff;
        }
        const body = new Uint8Array(6 + payload.length);
        body[0] = 0x45;
        body[1] = 0x01;
        body[5] = payload.length;
        body.set(payload, 6);
        const crc = crc16(body);
        const frame = new Uint8Array(4 + body.length);
        frame[0] = 0xca;
        frame[1] = 0xfe;
        frame[2] = crc & 0xff;
        frame[3] = (crc >> 8) & 0xff;
        frame.set(body, 4);
        return new DataView(frame.buffer);
      };

      const makeDevice = (id: string, name: string, coreC: number, failAfterFirst: boolean) => {
        let count = 0;
        const discListeners: Array<() => void> = [];
        const txListeners: Array<(ev: any) => void> = [];
        const dev: any = {
          id,
          name,
          addEventListener: (t: string, fn: any) => {
            if (t === 'gattserverdisconnected') discListeners.push(fn);
          },
          removeEventListener: (t: string, fn: any) => {
            const i = discListeners.indexOf(fn);
            if (i >= 0) discListeners.splice(i, 1);
          },
          __fireDisconnect: () => {
            dev.gatt.connected = false;
            discListeners.slice().forEach((fn) => fn());
          },
          gatt: {
            connected: false,
            connect: async () => {
              count++;
              (window as any).__webConnectAttempts.push(id);
              if (failAfterFirst && count > 1) {
                throw new Error('NetworkError: device out of range');
              }
              dev.gatt.connected = true;
              return {
                connected: true,
                getPrimaryService: async (uuid: string) => {
                  if (uuid === '00000100-caab-3792-3d44-97ae51c1407a') {
                    throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
                  }
                  if (uuid === '6e400001-b5a3-f393-e0a9-e50e24dcca9e') {
                    return {
                      getCharacteristic: async () => ({
                        addEventListener: (t: string, fn: any) => {
                          if (t === 'characteristicvaluechanged') txListeners.push(fn);
                        },
                        removeEventListener: (t: string, fn: any) => {
                          const i = txListeners.indexOf(fn);
                          if (i >= 0) txListeners.splice(i, 1);
                        },
                        startNotifications: async () => {
                          setTimeout(() => {
                            txListeners.forEach((fn) => fn({ target: { value: buildMeatNetStatus(coreC) } }));
                          }, 20);
                        },
                        stopNotifications: async () => {},
                      }),
                    };
                  }
                  throw new Error(`Unknown svc ${uuid}`);
                },
              };
            },
            disconnect: () => {
              dev.gatt.connected = false;
            },
          },
        };
        return dev;
      };

      const boosterA = makeDevice('booster-a', 'Kitchen Booster', 43.0, true);
      const displayB = makeDevice('display-b', 'Hall Display', 46.5, false);
      (window as any).__dropBoosterA = () => boosterA.__fireDisconnect();

      Object.defineProperty(navigator, 'bluetooth', {
        configurable: true,
        value: {
          getDevices: async () => [boosterA, displayB],
          requestDevice: async () => boosterA,
        },
      });
    });

    await login(page);
    await page.goto('/combustion');
    await page.click('#probe-connect-ble-btn');
    await expect(page.locator('#live-probe-core-temp')).toContainText('43.0°C', { timeout: 10000 });

    // Disconnect booster-a (which now throws NetworkError on reconnect) -> must retry & rotate to display-b
    await page.evaluate(() => {
      (window as any).__dropBoosterA();
    });

    await expect(page.locator('#live-probe-core-temp')).toContainText('46.5°C', { timeout: 15000 });
    const attempts: string[] = await page.evaluate(() => (window as any).__webConnectAttempts);
    expect(attempts).toContain('display-b');
  });
});
