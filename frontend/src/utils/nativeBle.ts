import {
  COMBUSTION_COMPANY_ID,
  COMBUSTION_PROBE_STATUS_CHAR_UUID,
  COMBUSTION_SERVICE_UUID,
  COMBUSTION_UART_RX_CHAR_UUID,
  COMBUSTION_UART_SERVICE_UUID,
  COMBUSTION_UART_TX_CHAR_UUID,
  decodeCombustionStatusPayload,
  decodeMeatNetProbeStatusPayload,
  identifyCombustionDevice,
  isSilenceAlarmsUartFrame,
  parseMeatNetUartMessages,
  type LiveProbeSample,
} from './combustionBle';

export interface NativeLiveCookPayload {
  title: string;
  coreC: number | null;
  surfaceC: number | null;
  ambientC: number | null;
  targetC: number | null;
  desiredCookC?: number | null;
  safeCookLabel?: string | null;
  startC: number | null;
  etaSeconds: number;
  stage: string;
}

export interface NativeBleBridgeApi {
  isAvailable(): boolean;
  getVersionName(): string;
  getVersionCode(): number;
  changeServerUrl(): void;
  checkForUpdate(): void;
  ensurePermissions(): void;
  startScan(serviceUuidsJson?: string): void;
  stopScan(): void;
  connect(deviceAddress: string): void;
  reconnect?(): boolean;
  setTargetProbeSerial?(serial: string): void;
  isGattConnected?(): boolean;
  disconnect(): void;
  read(serviceUuid: string, charUuid: string): boolean;
  write(serviceUuid: string, charUuid: string, base64Data: string, withResponse: boolean): boolean;
  startNotifications(serviceUuid: string, charUuid: string): boolean;
  stopNotifications(serviceUuid: string, charUuid: string): boolean;
  updateLiveCook(json: string): void;
  stopLiveCook(): void;
  setKeepScreenOn?(enabled: boolean): void;
  requestBatteryOptimizationExemption?(): void;
  triggerCookAlarm?(title: string, message: string): void;
  muteCookAlarm?(): void;
  vibrate?(durationMs: number): void;
  setVolumeNavEnabled?(enabled: boolean): void;
  printCurrentPage?(jobName: string): void;
  printHtml?(html: string, jobName: string): void;
  scheduleTimer?(timerId: string, label: string, durationSeconds: number): void;
  cancelTimer?(timerId: string): void;
  setTimerMuted?(timerId: string, muted: boolean): void;
  canScheduleExactAlarms?(): boolean;
  requestExactAlarmPermission?(): void;
  isNativeVoiceAvailable?(): boolean;
  startVoiceCommands?(): boolean;
  stopVoiceCommands?(): void;
  speakText?(text: string): void;
  stopSpeaking?(): void;
  canWriteNfc?(): boolean;
  writeNfcUri?(uri: string, label: string): void;
  setSystemBarTheme?(bgHex: string, isLight: boolean): void;
  canUseBiometric?(): boolean;
  isBiometricLockEnabled?(): boolean;
  setBiometricLockEnabled?(enabled: boolean): boolean;
  hasSavedBiometricLogin?(): boolean;
  promptBiometricLogin?(): void;
  setBiometricToken?(token: string, tokenId: string): boolean;
  getBiometricTokenId?(): string;
  getBackgroundSyncIntervalHours?(): number;
  setBackgroundSyncIntervalHours?(hours: number): void;
  getLastBackgroundSyncAt?(): number;
  triggerBackgroundSyncNow?(): void;
  consumeBackgroundSyncSnapshot?(): string;
  shareText?(title: string, text: string, url: string): void;
  updateDynamicShortcuts?(shortcutsJson: string): void;
  setPullToRefreshEnabled?(enabled: boolean): void;
  getAppHealthJson?(): string;
  openAppHealthAction?(action: string): void;
}

export type NativeSharedFileEvent = {
  type: 'sharedFile';
  kind: 'csv' | 'image';
  mimeType: string;
  dataBase64: string;
};

export type NativeBleEvent =
  | {
      type: 'scanResult';
      deviceId: string;
      name: string | null;
      rssi: number;
      manufacturerData?: Record<string, string>;
    }
  | { type: 'connected'; deviceId: string; name?: string | null }
  | { type: 'disconnected'; deviceId: string; status: number; willReconnect?: boolean; attempt?: number }
  | {
      type: 'reconnecting';
      deviceId: string;
      name?: string | null;
      rssi?: number;
      roamed?: boolean;
      attempt: number;
      delayMs: number;
      autoConnect?: boolean;
    }
  | { type: 'servicesDiscovered'; status: number; services: Array<{ uuid: string; characteristics: string[] }> }
  | { type: 'read' | 'notification'; serviceUuid: string; charUuid: string; status: number; value: string }
  | { type: 'write' | 'descriptorWrite'; serviceUuid: string; charUuid: string; status: number }
  | { type: 'uiAction'; action: 'markPulled' | 'muteAlarm' | string }
  | { type: 'volumeKey'; direction: 'up' | 'down' }
  | { type: 'voiceCommand'; command: 'next' | 'previous' | 'repeat' | 'timer'; transcript: string; minutes?: number }
  | { type: 'voiceState'; listening: boolean; error?: string }
  | { type: 'biometricLoginResult'; success: boolean; message?: string; token?: string }
  | { type: 'diag'; level: 'info' | 'warn' | 'error'; op: string; detail: string }
  | NativeSharedFileEvent
  | { type: 'error'; message: string };

declare global {
  interface Window {
    RustRecipesNativeBle?: NativeBleBridgeApi;
    __rrNativeBleEvent?: (event: NativeBleEvent) => void;
    __rrPendingSharedFile?: NativeSharedFileEvent;
  }
}

export function getRawNativeBridge(): NativeBleBridgeApi | null {
  if (typeof window === 'undefined') return null;
  return window.RustRecipesNativeBle ?? null;
}

export function getNativeBleBridge(): NativeBleBridgeApi | null {
  const bridge = getRawNativeBridge();
  if (!bridge) return null;
  try {
    return bridge.isAvailable() ? bridge : null;
  } catch {
    return null;
  }
}

export function isNativeAndroidBleAvailable(): boolean {
  return getNativeBleBridge() !== null;
}

export function hasNativeTimerSupport(): boolean {
  return Boolean(getRawNativeBridge()?.scheduleTimer);
}

export function hasNativeCookAlarmSupport(): boolean {
  return Boolean(getRawNativeBridge()?.triggerCookAlarm);
}

export function updateNativeLiveCook(payload: NativeLiveCookPayload): void {
  const bridge = getNativeBleBridge();
  if (!bridge) return;
  try {
    bridge.updateLiveCook(JSON.stringify(payload));
  } catch {
    // Non-fatal UI enhancement
  }
}

export function stopNativeLiveCook(): void {
  const bridge = getNativeBleBridge();
  if (!bridge) return;
  try {
    bridge.stopLiveCook();
  } catch {
    // Non-fatal
  }
}

export function setNativeKeepScreenOn(enabled: boolean): void {
  const bridge = getNativeBleBridge();
  if (!bridge?.setKeepScreenOn) return;
  try {
    bridge.setKeepScreenOn(enabled);
  } catch {
    // Older APK without keep-screen-on method
  }
}

export function requestNativeBatteryExemption(): void {
  const bridge = getNativeBleBridge();
  if (!bridge?.requestBatteryOptimizationExemption) return;
  try {
    bridge.requestBatteryOptimizationExemption();
  } catch {
    // Older APK
  }
}

export function triggerNativeCookAlarm(title: string, message: string): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.triggerCookAlarm) return;
  try {
    bridge.triggerCookAlarm(title, message);
  } catch {
    // Older APK
  }
}

export function muteNativeCookAlarm(): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.muteCookAlarm) return;
  try {
    bridge.muteCookAlarm();
  } catch {
    // Older APK
  }
}

export function triggerNativeHaptic(durationMs = 25): void {
  const bridge = getNativeBleBridge();
  if (bridge?.vibrate) {
    try {
      bridge.vibrate(durationMs);
      return;
    } catch {
      // Fall back to navigator.vibrate
    }
  }
  try {
    navigator.vibrate?.(durationMs);
  } catch {
    // Unsupported
  }
}

export function setNativeVolumeNavEnabled(enabled: boolean): void {
  const bridge = getNativeBleBridge();
  if (!bridge?.setVolumeNavEnabled) return;
  try {
    bridge.setVolumeNavEnabled(enabled);
  } catch {
    // Older APK
  }
}

const THEME_BAR_COLORS: Record<string, { hex: string; isLight: boolean }> = {
  dark: { hex: '#0f1115', isLight: false },
  light: { hex: '#f8fafc', isLight: true },
  botanical: { hex: '#f4f1ea', isLight: true },
  nord: { hex: '#2e3440', isLight: false },
  midnight: { hex: '#000000', isLight: false },
  espresso: { hex: '#17120e', isLight: false },
};

export function syncNativeSystemBarTheme(themeId: string): void {
  const bridge = getNativeBleBridge();
  if (!bridge?.setSystemBarTheme) return;
  const spec = THEME_BAR_COLORS[themeId] || THEME_BAR_COLORS.dark;
  try {
    bridge.setSystemBarTheme(spec.hex, spec.isLight);
  } catch {
    // Older APK
  }
}

export function printNativeOrBrowser(jobName = 'RustRecipes'): void {
  const bridge = getRawNativeBridge();
  if (bridge?.printCurrentPage) {
    try {
      bridge.printCurrentPage(jobName);
      return;
    } catch {
      // Fallback
    }
  }
  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    window.print();
  }
}

export function printNativeHtml(html: string, jobName = 'RustRecipes Report'): boolean {
  const bridge = getRawNativeBridge();
  if (!bridge?.printHtml) return false;
  try {
    bridge.printHtml(html, jobName);
    return true;
  } catch {
    return false;
  }
}

export function scheduleNativeTimer(timerId: string, label: string, durationSeconds: number): boolean {
  const bridge = getRawNativeBridge();
  if (!bridge?.scheduleTimer) return false;
  try {
    bridge.scheduleTimer(timerId, label, Math.max(1, Math.round(durationSeconds)));
    return true;
  } catch {
    return false;
  }
}

export function cancelNativeTimer(timerId: string): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.cancelTimer) return;
  try {
    bridge.cancelTimer(timerId);
  } catch {
    // Older APK
  }
}

export function setNativeTimerMuted(timerId: string, muted: boolean): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.setTimerMuted) return;
  try {
    bridge.setTimerMuted(timerId, muted);
  } catch {
    // Older APK
  }
}

export function getNativeExactAlarmStatus(): { supported: boolean; allowed: boolean } {
  const bridge = getRawNativeBridge();
  if (!bridge?.canScheduleExactAlarms) return { supported: false, allowed: true };
  try {
    return { supported: true, allowed: Boolean(bridge.canScheduleExactAlarms()) };
  } catch {
    return { supported: false, allowed: true };
  }
}

export function requestNativeExactAlarmPermission(): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.requestExactAlarmPermission) return;
  try {
    bridge.requestExactAlarmPermission();
  } catch {
    // Older APK
  }
}

export function isNativeVoiceAvailable(): boolean {
  const bridge = getRawNativeBridge();
  if (!bridge?.isNativeVoiceAvailable) return false;
  try {
    return Boolean(bridge.isNativeVoiceAvailable());
  } catch {
    return false;
  }
}

export function startNativeVoiceCommands(): boolean {
  const bridge = getRawNativeBridge();
  if (!bridge?.startVoiceCommands) return false;
  try {
    return Boolean(bridge.startVoiceCommands());
  } catch {
    return false;
  }
}

export function stopNativeVoiceCommands(): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.stopVoiceCommands) return;
  try {
    bridge.stopVoiceCommands();
  } catch {
    // Older APK
  }
}

export function speakTextNativeOrWeb(text: string): void {
  const clean = text.trim();
  if (!clean) return;
  const bridge = getRawNativeBridge();
  if (bridge?.speakText) {
    try {
      bridge.speakText(clean);
      return;
    } catch {
      // Fallback to Web Speech API
    }
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(clean);
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore unavailable synthesis
    }
  }
}

export function stopSpeechNativeOrWeb(): void {
  const bridge = getRawNativeBridge();
  if (bridge?.stopSpeaking) {
    try {
      bridge.stopSpeaking();
      return;
    } catch {
      // Fallback
    }
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
}

export function canWriteNfcTag(): boolean {
  const bridge = getRawNativeBridge();
  if (!bridge?.canWriteNfc) return false;
  try {
    return Boolean(bridge.canWriteNfc());
  } catch {
    return false;
  }
}

export function writeNfcRecipeTag(slug: string, title: string): boolean {
  const bridge = getRawNativeBridge();
  if (!bridge?.writeNfcUri) return false;
  try {
    bridge.writeNfcUri(`rustrecipes://recipe/${encodeURIComponent(slug)}`, title);
    return true;
  } catch {
    return false;
  }
}

// Smart native pull-to-refresh controller (ref-counted locks so modals/Cook Mode/nested scroll never fight)
let pullToRefreshBaseEnabled = true;
let pullToRefreshLockCount = 0;

function syncNativePullToRefresh(): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.setPullToRefreshEnabled) return;
  try {
    bridge.setPullToRefreshEnabled(pullToRefreshBaseEnabled && pullToRefreshLockCount === 0);
  } catch {
    // Older APK
  }
}

export function setNativePullToRefreshBase(enabled: boolean): void {
  pullToRefreshBaseEnabled = enabled;
  syncNativePullToRefresh();
}

export function lockNativePullToRefresh(): () => void {
  pullToRefreshLockCount += 1;
  syncNativePullToRefresh();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    pullToRefreshLockCount = Math.max(0, pullToRefreshLockCount - 1);
    syncNativePullToRefresh();
  };
}

function shouldBlockPullToRefreshForTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      '[role="dialog"], .modal-overlay, .modal-backdrop, .cook-mode-modal, input, textarea, select, canvas, [data-no-pull-refresh]'
    )
  ) {
    return true;
  }
  let el: HTMLElement | null = target as HTMLElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    const overflowY = style.overflowY;
    const overflowX = style.overflowX;
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollTop > 0) {
      return true;
    }
    if (
      (overflowX === 'auto' || overflowX === 'scroll') &&
      el.scrollWidth > el.clientWidth + 4
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function installNativePullToRefreshTouchGuard(): () => void {
  if (typeof window === 'undefined') return () => {};
  let gestureUnlock: (() => void) | null = null;
  const releaseGesture = () => {
    if (gestureUnlock) {
      gestureUnlock();
      gestureUnlock = null;
    }
  };
  const onTouchStart = (e: TouchEvent) => {
    releaseGesture();
    if (!getRawNativeBridge()?.setPullToRefreshEnabled) return;
    if (shouldBlockPullToRefreshForTarget(e.target)) {
      gestureUnlock = lockNativePullToRefresh();
    }
  };
  window.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  window.addEventListener('touchend', releaseGesture, { passive: true, capture: true });
  window.addEventListener('touchcancel', releaseGesture, { passive: true, capture: true });
  return () => {
    releaseGesture();
    window.removeEventListener('touchstart', onTouchStart, true);
    window.removeEventListener('touchend', releaseGesture, true);
    window.removeEventListener('touchcancel', releaseGesture, true);
  };
}

export interface NativeAppHealthCheck {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'off' | 'unsupported';
  detail: string;
  action?: string;
  actionLabel?: string;
}

export interface NativeAppHealthReport {
  appVersion: string;
  versionCode: number;
  androidSdk: number;
  serverHost: string;
  online: boolean;
  lastSyncAt: number;
  summaryStatus: 'ok' | 'warn';
  issueCount: number;
  checks: NativeAppHealthCheck[];
}

export function getNativeAppHealth(): NativeAppHealthReport | null {
  const bridge = getRawNativeBridge();
  if (!bridge?.getAppHealthJson) return null;
  try {
    const raw = bridge.getAppHealthJson();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.checks)) return null;
    return parsed as NativeAppHealthReport;
  } catch {
    return null;
  }
}

export function openNativeAppHealthAction(action: string): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.openAppHealthAction || !action.trim()) return;
  try {
    bridge.openAppHealthAction(action.trim());
  } catch {
    // Older APK
  }
}

const nativeEventListeners = new Set<(event: NativeBleEvent) => void>();

export function subscribeNativeBridgeEvent(listener: (event: NativeBleEvent) => void): () => void {
  nativeEventListeners.add(listener);
  if (typeof window !== 'undefined') {
    const existing = window.__rrNativeBleEvent;
    const wrapped = (ev: NativeBleEvent) => {
      nativeEventListeners.forEach((fn) => fn(ev));
      if (existing && existing !== wrapped) {
        existing(ev);
      }
    };
    if (!(existing as any)?.__rrHasFanout) {
      (wrapped as any).__rrHasFanout = true;
      window.__rrNativeBleEvent = wrapped;
    }
  }
  return () => {
    nativeEventListeners.delete(listener);
  };
}

export function getNativeBiometricState(): {
  supported: boolean;
  enabled: boolean;
  hasSavedLogin: boolean;
} {
  const bridge = getRawNativeBridge();
  if (!bridge?.canUseBiometric || !bridge?.isBiometricLockEnabled) {
    return { supported: false, enabled: false, hasSavedLogin: false };
  }
  try {
    return {
      supported: Boolean(bridge.canUseBiometric()),
      enabled: Boolean(bridge.isBiometricLockEnabled()),
      hasSavedLogin: Boolean(bridge.hasSavedBiometricLogin?.()),
    };
  } catch {
    return { supported: false, enabled: false, hasSavedLogin: false };
  }
}

export function setNativeBiometricToken(token: string, tokenId: string): boolean {
  const bridge = getRawNativeBridge();
  if (!bridge?.setBiometricToken) return false;
  try {
    return Boolean(bridge.setBiometricToken(token, tokenId));
  } catch {
    return false;
  }
}

export function getNativeBiometricTokenId(): string {
  const bridge = getRawNativeBridge();
  if (!bridge?.getBiometricTokenId) return '';
  try {
    return bridge.getBiometricTokenId() || '';
  } catch {
    return '';
  }
}

export function promptNativeBiometricLogin(): Promise<{
  success: boolean;
  message?: string;
  token?: string;
}> {
  const bridge = getRawNativeBridge();
  if (!bridge?.promptBiometricLogin) {
    return Promise.resolve({ success: false, message: 'Biometric sign-in is unavailable in this app version.' });
  }
  return new Promise((resolve) => {
    let settled = false;
    const unsubscribe = subscribeNativeBridgeEvent((ev: NativeBleEvent) => {
      if (settled || ev.type !== 'biometricLoginResult') return;
      settled = true;
      unsubscribe();
      resolve({ success: ev.success, message: ev.message, token: ev.token });
    });
    try {
      bridge.promptBiometricLogin?.();
    } catch {
      settled = true;
      unsubscribe();
      resolve({ success: false, message: 'Failed to launch biometric prompt.' });
    }
  });
}

export function setNativeBiometricLock(enabled: boolean): boolean {
  const bridge = getNativeBleBridge();
  if (!bridge?.setBiometricLockEnabled) return false;
  try {
    return Boolean(bridge.setBiometricLockEnabled(enabled));
  } catch {
    return false;
  }
}

export function getNativeBackgroundSyncInfo(): { intervalHours: number; lastSyncedAt: number } | null {
  const bridge = getNativeBleBridge();
  if (!bridge?.getBackgroundSyncIntervalHours) return null;
  try {
    return {
      intervalHours: bridge.getBackgroundSyncIntervalHours(),
      lastSyncedAt: bridge.getLastBackgroundSyncAt?.() || 0,
    };
  } catch {
    return null;
  }
}

export function setNativeBackgroundSyncInterval(hours: number): void {
  const bridge = getNativeBleBridge();
  if (!bridge?.setBackgroundSyncIntervalHours) return;
  try {
    bridge.setBackgroundSyncIntervalHours(hours);
  } catch {
    // Older APK
  }
}

export function triggerNativeBackgroundSync(): void {
  const bridge = getNativeBleBridge();
  if (!bridge?.triggerBackgroundSyncNow) return;
  try {
    bridge.triggerBackgroundSyncNow();
  } catch {
    // Older APK
  }
}

export function consumeNativeBackgroundSyncSnapshot(): {
  updatedAt: number;
  recipesJson?: string;
  mealPlanJson?: string;
  shoppingListJson?: string;
} | null {
  const bridge = getNativeBleBridge();
  if (!bridge?.consumeBackgroundSyncSnapshot) return null;
  try {
    const raw = bridge.consumeBackgroundSyncSnapshot();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function consumePendingSharedFile(): NativeSharedFileEvent | null {
  if (typeof window === 'undefined') return null;
  const pending = window.__rrPendingSharedFile ?? null;
  if (pending) {
    delete window.__rrPendingSharedFile;
  }
  return pending;
}

export async function shareNativeOrWeb(opts: {
  title: string;
  text: string;
  url?: string;
}): Promise<'shared' | 'copied' | 'failed'> {
  const bridge = getRawNativeBridge();
  if (bridge?.shareText) {
    try {
      bridge.shareText(opts.title, opts.text, opts.url || '');
      return 'shared';
    } catch {
      // Fall through to Web Share / Clipboard
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: opts.title,
        text: opts.text,
        ...(opts.url ? { url: opts.url } : {}),
      });
      return 'shared';
    } catch {
      // Fall through to clipboard
    }
  }
  const copyPayload = opts.url ? (opts.text ? `${opts.text}\n${opts.url}` : opts.url) : opts.text;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText && copyPayload) {
    try {
      await navigator.clipboard.writeText(copyPayload);
      return 'copied';
    } catch {
      return 'failed';
    }
  }
  return 'failed';
}

export function syncNativeDynamicShortcuts(
  items: Array<{ id: string; title: string; path: string; kind?: string }>
): void {
  const bridge = getRawNativeBridge();
  if (!bridge?.updateDynamicShortcuts) return;
  try {
    bridge.updateDynamicShortcuts(JSON.stringify(items.slice(0, 2)));
  } catch {
    // Older APK without dynamic shortcut bridge
  }
}

export function base64ToFile(b64: string, filename: string, mimeType: string): File {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new File([bytes], filename, { type: mimeType });
}

export function sendNativeUartCommand(frame: Uint8Array, withResponse = true): boolean {
  const bridge = getNativeBleBridge();
  if (!bridge) return false;
  try {
    return bridge.write(
      COMBUSTION_UART_SERVICE_UUID,
      COMBUSTION_UART_RX_CHAR_UUID,
      bytesToBase64(frame),
      withResponse
    );
  } catch {
    return false;
  }
}

/**
 * Sends a UART frame over native Android BluetoothGatt and waits for its corresponding
 * `onCharacteristicWrite` ACK before returning (avoiding overlapping writes on older APKs).
 */
export function sendNativeUartCommandAsync(
  frame: Uint8Array,
  withResponse = true,
  timeoutMs = 4000
): Promise<boolean> {
  if (!withResponse) {
    return Promise.resolve(sendNativeUartCommand(frame, false));
  }
  const bridge = getNativeBleBridge();
  if (!bridge) return Promise.resolve(false);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const targetChar = COMBUSTION_UART_RX_CHAR_UUID.toLowerCase();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      // Graceful fallback for older APKs that may not emit write callbacks reliably.
      resolve(true);
    }, timeoutMs);

    const unsubscribe = subscribeNativeBridgeEvent((ev: NativeBleEvent) => {
      if (settled || ev.type !== 'write') return;
      if (ev.charUuid.toLowerCase() !== targetChar) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(ev.status === 0);
    });

    let started = false;
    try {
      started = bridge.write(
        COMBUSTION_UART_SERVICE_UUID,
        COMBUSTION_UART_RX_CHAR_UUID,
        bytesToBase64(frame),
        true
      );
    } catch {
      started = false;
    }
    if (!started && !settled) {
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(false);
    }
  });
}

export function base64ToDataView(b64: string): DataView {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new DataView(bytes.buffer);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export interface CombustionScanCandidate {
  deviceId: string;
  name: string;
  rssi: number;
  isDirectProbe: boolean;
  isMeatNetNode: boolean;
  hasProbeData: boolean;
  deviceLabel: string;
  probeSerial: string | null;
}

/**
 * Ranks discovered Combustion BLE devices by effective RSSI.
 * Prefer candidates actively carrying probe data (direct Probe 0x01 or Booster/Display
 * repeating 0x02). MeatNet repeaters get a small +3 dBm tie-breaker when signal is
 * comparable because they offer better range, battery, and 4-slot concurrency.
 */
export function pickBestCombustionCandidate(
  candidates: CombustionScanCandidate[],
  targetProbeSerial?: string | null
): CombustionScanCandidate | null {
  if (candidates.length === 0) return null;
  const target = targetProbeSerial?.trim().toUpperCase() || null;
  let serialPool = candidates;
  if (target) {
    const matching = candidates.filter((c) => c.probeSerial?.toUpperCase() === target);
    if (matching.length > 0) {
      serialPool = matching;
    } else {
      const compatible = candidates.filter(
        (c) => !c.probeSerial || c.probeSerial.toUpperCase() === target
      );
      if (compatible.length > 0) serialPool = compatible;
    }
  }
  const withProbeData = serialPool.filter((c) => c.hasProbeData);
  const pool = withProbeData.length > 0 ? withProbeData : serialPool;
  let best = pool[0];
  let bestScore = best.rssi + (best.isMeatNetNode && best.hasProbeData ? 3 : 0);
  for (let i = 1; i < pool.length; i++) {
    const c = pool[i];
    const score = c.rssi + (c.isMeatNetNode && c.hasProbeData ? 3 : 0);
    if (score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

export interface ConnectNativeBleOptions {
  passiveOnly?: boolean;
  scanWindowMs?: number;
  pollIntervalMs?: number;
  staleReadMs?: number;
  staleReconnectMs?: number;
  onStatus: (status: string) => void;
  onSample: (sample: LiveProbeSample, rssi?: number) => void;
  onConnected: (
    deviceName: string,
    mode: 'gatt' | 'passive',
    meta?: { connectionKind?: 'probe' | 'meatnet'; probeSerial?: string | null }
  ) => void;
  onProbeSerial?: (serial: string) => void;
  onReconnecting?: (info: { attempt: number; delayMs?: number; autoConnect?: boolean }) => void;
  onDisconnected: () => void;
  onError: (msg: string) => void;
  onUiAction?: (action: string) => void;
  onAlarmSilenced?: (reason: string) => void;
  onUartTx?: (value: DataView) => void;
  onDiag?: (level: 'info' | 'warn' | 'error', op: string, detail: string) => void;
}

/**
 * Connects to a Combustion probe using pure native Android BluetoothGatt / BluetoothLeScanner
 * exposed by the rustrecipes-android shell (bypassing Chromium's Android Web Bluetooth wrapper).
 */
export function connectNativeBleProbe(opts: ConnectNativeBleOptions): () => void {
  const bridge = getNativeBleBridge();
  if (!bridge) {
    opts.onError('Native Android BLE bridge is unavailable.');
    return () => {};
  }

  bridge.ensurePermissions();
  let stopped = false;
  let connectedAddress: string | null = null;
  let deviceName = 'Combustion Probe';
  let connecting = false;
  let isGattReady = false;
  let subscribedAddress: string | null = null;
  let subscribedKind: 'probe' | 'meatnet' | null = null;
  let roamingRescan = false;
  let roamingFallbackAddress: string | null = null;
  let lastSampleAt = 0;
  let connectionKind: 'probe' | 'meatnet' = 'probe';
  let activeProbeSerial: string | null = null;
  const candidates = new Map<string, CombustionScanCandidate>();
  let scanWindowTimer: ReturnType<typeof setTimeout> | null = null;

  const setActiveProbeSerial = (serial: string) => {
    activeProbeSerial = serial;
    try {
      bridge.setTargetProbeSerial?.(serial);
    } catch {
      // Older APK without setTargetProbeSerial
    }
    opts.onProbeSerial?.(serial);
  };

  const startBestSignalRescan = (fallbackAddr: string) => {
    if (scanWindowTimer != null) {
      clearTimeout(scanWindowTimer);
      scanWindowTimer = null;
    }
    candidates.clear();
    roamingRescan = true;
    roamingFallbackAddress = fallbackAddr;
    connecting = false;
    isGattReady = false;
    opts.onStatus('Scanning for strongest Combustion / MeatNet device…');
    try {
      bridge.startScan(undefined);
    } catch {
      roamingRescan = false;
      bridge.connect(fallbackAddr);
      return;
    }
    scanWindowTimer = setTimeout(pickAndConnectBestCandidate, scanWindowMs);
  };

  const triggerReconnect = () => {
    if (!connectedAddress) return;
    isGattReady = false;
    lastSampleAt = Date.now();
    opts.onReconnecting?.({ attempt: 1 });
    opts.onStatus(`Signal stalled — scanning for strongest device…`);
    try {
      if (bridge.reconnect) {
        if (!bridge.reconnect()) {
          startBestSignalRescan(connectedAddress);
        }
      } else {
        startBestSignalRescan(connectedAddress);
      }
    } catch {
      // Next watchdog tick will retry
    }
  };

  const scanWindowMs = opts.scanWindowMs ?? 1500;
  const pollIntervalMs = opts.pollIntervalMs ?? 4000;
  const staleReadMs = opts.staleReadMs ?? 6000;
  const staleReconnectMs = opts.staleReconnectMs ?? 24000;

  const staleTimer =
    !opts.passiveOnly && typeof setInterval === 'function'
      ? setInterval(() => {
          if (stopped || !isGattReady || !connectedAddress || lastSampleAt <= 0) return;
          const ageMs = Date.now() - lastSampleAt;
          if (ageMs >= staleReconnectMs) {
            opts.onDiag?.(
              'warn',
              'native-stale-reconnect',
              `no samples for ${Math.round(ageMs / 1000)}s — reconnecting`
            );
            triggerReconnect();
          } else if (ageMs >= staleReadMs && connectionKind === 'probe') {
            try {
              bridge.read(COMBUSTION_SERVICE_UUID, COMBUSTION_PROBE_STATUS_CHAR_UUID);
            } catch {
              // Ignore transient errors
            }
          }
        }, pollIntervalMs)
      : null;

  const onVisibilityChange = () => {
    if (stopped || opts.passiveOnly || !connectedAddress) return;
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    const ageMs = lastSampleAt > 0 ? Date.now() - lastSampleAt : Infinity;
    if (isGattReady && connectionKind === 'probe' && ageMs >= 4000) {
      try {
        bridge.read(COMBUSTION_SERVICE_UUID, COMBUSTION_PROBE_STATUS_CHAR_UUID);
      } catch {
        // Ignore
      }
    } else if (!isGattReady && ageMs >= 15000) {
      triggerReconnect();
    }
  };
  if (!opts.passiveOnly && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const pickAndConnectBestCandidate = () => {
    scanWindowTimer = null;
    if (stopped || connecting) return;
    if (!roamingRescan && connectedAddress) return;
    const wasRoaming = roamingRescan;
    const fallbackAddr = roamingFallbackAddress;
    roamingRescan = false;
    roamingFallbackAddress = null;
    const best = pickBestCombustionCandidate(
      Array.from(candidates.values()),
      activeProbeSerial
    );
    if (!best) {
      if (wasRoaming && fallbackAddr) {
        connecting = true;
        connectedAddress = fallbackAddr;
        bridge.stopScan();
        opts.onStatus(`Reconnecting to ${deviceName}…`);
        bridge.connect(fallbackAddr);
      }
      return;
    }
    connecting = true;
    const roamed = Boolean(wasRoaming && fallbackAddr && best.deviceId !== fallbackAddr);
    connectedAddress = best.deviceId;
    if (best.probeSerial) {
      setActiveProbeSerial(best.probeSerial);
    }
    deviceName =
      best.name && best.name !== best.deviceLabel
        ? best.name
        : `${best.deviceLabel} (${best.deviceId.slice(-5)})`;
    opts.onDiag?.(
      'info',
      'native-pick-best',
      `selected ${deviceName} (${best.rssi} dBm, roamed=${roamed}) from ${candidates.size} device(s)`
    );
    bridge.stopScan();
    opts.onStatus(
      roamed
        ? `Switching to stronger ${deviceName} (${best.rssi} dBm)…`
        : `Connecting natively to ${deviceName} (${best.rssi} dBm)…`
    );
    bridge.connect(best.deviceId);
  };

  const unsubscribe = subscribeNativeBridgeEvent((ev: NativeBleEvent) => {
    if (stopped) return;
    if (ev.type === 'error') {
      opts.onError(ev.message);
      return;
    }
    if (ev.type === 'scanResult') {
      const mfgB64 = ev.manufacturerData?.[String(COMBUSTION_COMPANY_ID)];
      if (!mfgB64) return;
      const view = base64ToDataView(mfgB64);
      const info = identifyCombustionDevice(view);
      if (info.type === 'probe' || info.type === 'repeater') {
        if (info.serial) {
          setActiveProbeSerial(info.serial);
        }
        const decoded = decodeCombustionStatusPayload(view, ev.name || deviceName, true);
        if (decoded) {
          lastSampleAt = Date.now();
          if (opts.passiveOnly) {
            opts.onConnected(decoded.probeId || deviceName, 'passive', {
              connectionKind: 'probe',
              probeSerial: info.serial ?? activeProbeSerial,
            });
            opts.onStatus(`Receiving (native BLE): ${decoded.probeId || deviceName}`);
          }
          opts.onSample(decoded, ev.rssi);
        }
      }
      if (!opts.passiveOnly && ((!connecting && !connectedAddress) || roamingRescan)) {
        const existing = candidates.get(ev.deviceId);
        const isDirect = info.type === 'probe';
        const isNode =
          info.type === 'display' ||
          info.type === 'booster' ||
          info.type === 'repeater' ||
          info.type === 'grill_gauge' ||
          info.type === 'engine';
        const hasData = info.type === 'probe' || info.type === 'repeater';
        const friendlyLabel =
          info.type === 'booster' || info.type === 'display' || info.type === 'probe'
            ? info.label
            : existing?.deviceLabel || info.label;
        const rssi =
          existing != null
            ? Math.round(existing.rssi * 0.5 + ev.rssi * 0.5)
            : ev.rssi;
        candidates.set(ev.deviceId, {
          deviceId: ev.deviceId,
          name: ev.name || existing?.name || friendlyLabel,
          rssi,
          isDirectProbe: Boolean(existing?.isDirectProbe || isDirect),
          isMeatNetNode: Boolean(existing?.isMeatNetNode || isNode),
          hasProbeData: Boolean(existing?.hasProbeData || hasData),
          deviceLabel: friendlyLabel,
          probeSerial:
            (info.type === 'probe' || info.type === 'repeater' ? info.serial : null) ||
            existing?.probeSerial ||
            null,
        });
        if (!scanWindowTimer) {
          opts.onStatus('Scanning for strongest Combustion / MeatNet device…');
          scanWindowTimer = setTimeout(pickAndConnectBestCandidate, scanWindowMs);
        }
      }
      return;
    }
    if (ev.type === 'connected') {
      if (ev.deviceId) {
        connectedAddress = ev.deviceId;
      }
      if (ev.name) {
        deviceName = ev.name;
      }
      opts.onStatus(`Discovering Combustion service on ${deviceName}…`);
      return;
    }
    if (ev.type === 'servicesDiscovered') {
      if (ev.status !== 0) {
        opts.onError(`Service discovery failed (status ${ev.status})`);
        return;
      }
      const svcUuids = (ev.services || []).map((s) => s.uuid.toLowerCase());
      const hasProbeService = svcUuids.includes(COMBUSTION_SERVICE_UUID.toLowerCase());
      const hasUartService = svcUuids.includes(COMBUSTION_UART_SERVICE_UUID.toLowerCase());
      connectionKind = hasProbeService ? 'probe' : hasUartService ? 'meatnet' : 'probe';

      isGattReady = true;
      lastSampleAt = Date.now();
      let okNotify = true;
      if (subscribedAddress !== connectedAddress || subscribedKind !== connectionKind) {
        if (connectionKind === 'probe') {
          okNotify = bridge.startNotifications(
            COMBUSTION_SERVICE_UUID,
            COMBUSTION_PROBE_STATUS_CHAR_UUID
          );
        }
        // Subscribe to UART TX (6e400003) for MeatNet status (0x45), log sync & command ACKs
        const okUart = bridge.startNotifications(
          COMBUSTION_UART_SERVICE_UUID,
          COMBUSTION_UART_TX_CHAR_UUID
        );
        if (connectionKind === 'meatnet') {
          okNotify = okUart;
        }
        subscribedAddress = connectedAddress;
        subscribedKind = connectionKind;
      }
      if (connectionKind === 'probe') {
        bridge.read(COMBUSTION_SERVICE_UUID, COMBUSTION_PROBE_STATUS_CHAR_UUID);
      }
      opts.onConnected(deviceName, 'gatt', {
        connectionKind,
        probeSerial: activeProbeSerial,
      });
      opts.onStatus(
        connectionKind === 'meatnet'
          ? `Connected (MeatNet GATT): ${deviceName}`
          : okNotify
            ? `Connected (native GATT): ${deviceName}`
            : `Connected (native GATT, reading): ${deviceName}`
      );
      return;
    }
    if (ev.type === 'read' || ev.type === 'notification') {
      if (!ev.value) return;
      const charUuid = ev.charUuid.toLowerCase();
      if (charUuid === COMBUSTION_UART_TX_CHAR_UUID.toLowerCase()) {
        const view = base64ToDataView(ev.value);
        opts.onUartTx?.(view);
        if (isSilenceAlarmsUartFrame(view)) {
          muteNativeCookAlarm();
          opts.onDiag?.('info', 'native-alarm-silenced', 'SILENCE_ALARMS (0x0C) received from Display');
          opts.onAlarmSilenced?.('display');
        }
        if (connectionKind === 'meatnet') {
          const msgs = parseMeatNetUartMessages(view);
          for (const msg of msgs) {
            if (msg.kind === 'request' && msg.msgType === 0x45) {
              const decoded = decodeMeatNetProbeStatusPayload(msg.payload);
              if (decoded) {
                setActiveProbeSerial(decoded.serial);
                lastSampleAt = Date.now();
                opts.onSample(decoded.sample);
              }
            }
          }
        }
        return;
      }
      if (charUuid !== COMBUSTION_PROBE_STATUS_CHAR_UUID.toLowerCase()) return;
      const view = base64ToDataView(ev.value);
      const decoded = decodeCombustionStatusPayload(view, deviceName, false);
      if (decoded) {
        lastSampleAt = Date.now();
        opts.onSample(decoded);
      }
      return;
    }
    if (ev.type === 'reconnecting') {
      isGattReady = false;
      if (ev.deviceId) {
        connectedAddress = ev.deviceId;
      }
      if (ev.name) {
        deviceName = ev.name;
      }
      opts.onReconnecting?.({ attempt: ev.attempt, delayMs: ev.delayMs, autoConnect: ev.autoConnect });
      const modeLabel = ev.autoConnect ? 'waiting in range' : `attempt ${ev.attempt}`;
      opts.onStatus(
        ev.roamed
          ? `Switching to stronger ${deviceName}${ev.rssi != null ? ` (${ev.rssi} dBm)` : ''}…`
          : `Signal lost — scanning for strongest device (${modeLabel})…`
      );
      return;
    }
    if (ev.type === 'disconnected') {
      isGattReady = false;
      if (ev.willReconnect) {
        opts.onReconnecting?.({ attempt: ev.attempt ?? 1 });
        opts.onStatus('Signal lost — scanning for strongest device…');
        return;
      }
      connectedAddress = null;
      connecting = false;
      subscribedAddress = null;
      subscribedKind = null;
      opts.onDisconnected();
      return;
    }
    if (ev.type === 'uiAction') {
      opts.onUiAction?.(ev.action);
      return;
    }
    if (ev.type === 'diag') {
      opts.onDiag?.(ev.level, ev.op, ev.detail);
    }
  });

  opts.onStatus(
    opts.passiveOnly
      ? 'Scanning natively for Combustion advertisements…'
      : 'Scanning for strongest Combustion / MeatNet device…'
  );
  // Unfiltered scan so Boosters (0x05), Displays (0x04), Repeaters (0x02), and Probes (0x01) are all discovered.
  bridge.startScan(undefined);

  return () => {
    stopped = true;
    if (scanWindowTimer != null) clearTimeout(scanWindowTimer);
    if (staleTimer != null) clearInterval(staleTimer);
    if (!opts.passiveOnly && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    unsubscribe();
    try {
      bridge.stopScan();
      bridge.disconnect();
    } catch {
      // Ignore cleanup errors
    }
  };
}

export interface NativeScanAdvertisement {
  deviceId: string;
  name: string | null;
  rssi: number;
  payload: DataView;
}

/**
 * Runs an unfiltered native Android BluetoothLeScanner scan for MeatNet advertisements
 * (Probe, Display, Booster, etc.) and delivers decoded manufacturerData DataViews.
 */
export function startNativeMeatNetScan(opts: {
  onAdvertisement: (adv: NativeScanAdvertisement) => void;
  onError: (msg: string) => void;
}): { stop: () => void } {
  const bridge = getNativeBleBridge();
  if (!bridge) {
    opts.onError('Native Android BLE bridge is unavailable.');
    return { stop: () => {} };
  }
  bridge.ensurePermissions();
  let stopped = false;

  const unsubscribe = subscribeNativeBridgeEvent((ev: NativeBleEvent) => {
    if (stopped) return;
    if (ev.type === 'error') {
      opts.onError(ev.message);
      return;
    }
    if (ev.type === 'scanResult') {
      const mfgB64 = ev.manufacturerData?.[String(COMBUSTION_COMPANY_ID)];
      if (!mfgB64) return;
      opts.onAdvertisement({
        deviceId: ev.deviceId,
        name: ev.name,
        rssi: ev.rssi,
        payload: base64ToDataView(mfgB64),
      });
    }
  });

  bridge.startScan(undefined);

  return {
    stop: () => {
      stopped = true;
      unsubscribe();
      try {
        bridge.stopScan();
      } catch {
        // Ignore
      }
    },
  };
}
