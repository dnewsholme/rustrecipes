import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

const mockWindow: Record<string, any> = {};

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: mockWindow,
});

const {
  cancelNativeTimer,
  getNativeBiometricState,
  getNativeBleBridge,
  getRawNativeBridge,
  printNativeHtml,
  promptNativeBiometricLogin,
  scheduleNativeTimer,
} = await import('../src/utils/nativeBle.ts');

beforeEach(() => {
  for (const k of Object.keys(mockWindow)) delete mockWindow[k];
});

test('non-BLE bridge calls work even when Bluetooth adapter is unavailable', () => {
  const calls: Array<{ name: string; args: any[] }> = [];
  mockWindow.RustRecipesNativeBle = {
    isAvailable: () => false,
    scheduleTimer: (id: string, label: string, secs: number) => calls.push({ name: 'scheduleTimer', args: [id, label, secs] }),
    cancelTimer: (id: string) => calls.push({ name: 'cancelTimer', args: [id] }),
    printHtml: (html: string, job: string) => calls.push({ name: 'printHtml', args: [html, job] }),
  };

  assert.equal(getNativeBleBridge(), null);
  assert.ok(getRawNativeBridge());
  assert.equal(scheduleNativeTimer('t1', 'Boil Eggs', 0.2), true);
  assert.equal(scheduleNativeTimer('t2', 'Rest Steak', 124.7), true);
  cancelNativeTimer('t1');
  assert.equal(printNativeHtml('<h1>Report</h1>', 'Cook Report'), true);

  assert.deepEqual(calls, [
    { name: 'scheduleTimer', args: ['t1', 'Boil Eggs', 1] },
    { name: 'scheduleTimer', args: ['t2', 'Rest Steak', 125] },
    { name: 'cancelTimer', args: ['t1'] },
    { name: 'printHtml', args: ['<h1>Report</h1>', 'Cook Report'] },
  ]);
});

test('getNativeBiometricState reports supported, enabled, and hasSavedLogin', () => {
  mockWindow.RustRecipesNativeBle = {
    isAvailable: () => true,
    canUseBiometric: () => true,
    isBiometricLockEnabled: () => true,
    hasSavedBiometricLogin: () => true,
  };
  assert.deepEqual(getNativeBiometricState(), {
    supported: true,
    enabled: true,
    hasSavedLogin: true,
  });
});

test('promptNativeBiometricLogin resolves and restores previous event handler', async () => {
  const forwarded: any[] = [];
  const prevHandler = (ev: any) => forwarded.push(ev);
  mockWindow.__rrNativeBleEvent = prevHandler;
  mockWindow.RustRecipesNativeBle = {
    isAvailable: () => true,
    promptBiometricLogin: () => {
      mockWindow.__rrNativeBleEvent({ type: 'diag', level: 'info', op: 'noop', detail: 'hi' });
      mockWindow.__rrNativeBleEvent({ type: 'biometricLoginResult', success: true, token: 'rr_tok_123' });
    },
  };

  const res = await promptNativeBiometricLogin();
  assert.deepEqual(res, { success: true, message: undefined, token: 'rr_tok_123' });
  assert.equal(forwarded.length, 1);
  assert.equal(mockWindow.__rrNativeBleEvent, prevHandler);
});
