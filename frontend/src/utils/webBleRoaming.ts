import { COMBUSTION_COMPANY_ID, identifyCombustionDevice } from './combustionBle';
import { pickBestCombustionCandidate, type CombustionScanCandidate } from './nativeBle';

export const KNOWN_COMBUSTION_IDS_KEY = 'combustion_known_device_ids';
const MAX_KNOWN_IDS = 16;

export function getKnownCombustionDeviceIds(lastProbeIdKey = 'combustion_last_probe_id'): string[] {
  if (typeof localStorage === 'undefined') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: string | null | undefined) => {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  try {
    add(localStorage.getItem(lastProbeIdKey));
    const stored = localStorage.getItem(KNOWN_COMBUSTION_IDS_KEY);
    if (stored) {
      const arr = JSON.parse(stored);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item === 'string') add(item);
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
  return out;
}

export function rememberCombustionDeviceId(
  id: string | null | undefined,
  lastProbeIdKey = 'combustion_last_probe_id'
): void {
  const clean = typeof id === 'string' ? id.trim() : '';
  if (!clean || typeof localStorage === 'undefined') return;
  try {
    const existing = getKnownCombustionDeviceIds(lastProbeIdKey).filter((x) => x !== clean);
    const next = [clean, ...existing].slice(0, MAX_KNOWN_IDS);
    localStorage.setItem(KNOWN_COMBUSTION_IDS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export async function getKnownWebBleDevices(
  fallbackDevices: any[] = [],
  lastProbeIdKey = 'combustion_last_probe_id'
): Promise<any[]> {
  const knownIds = new Set(getKnownCombustionDeviceIds(lastProbeIdKey));
  const byId = new Map<string, any>();

  for (const d of fallbackDevices) {
    if (d && typeof d.id === 'string' && d.id) {
      byId.set(d.id, d);
    }
  }

  const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
  if (typeof nav?.bluetooth?.getDevices === 'function') {
    try {
      const devices: any[] = await nav.bluetooth.getDevices();
      if (Array.isArray(devices)) {
        for (const d of devices) {
          if (d && typeof d.id === 'string' && knownIds.has(d.id) && !byId.has(d.id)) {
            byId.set(d.id, d);
          }
        }
      }
    } catch {
      // Ignore getDevices errors
    }
  }

  return Array.from(byId.values());
}

export async function pickBestWebBleDevice(
  devices: any[],
  opts: {
    fallbackDevice?: any;
    targetProbeSerial?: string | null;
    scanWindowMs?: number;
    onDiag?: (level: 'info' | 'warn' | 'error', op: string, detail: string) => void;
  } = {}
): Promise<{ device: any | null; rssi: number | null; roamed: boolean }> {
  if (devices.length === 0) {
    return { device: opts.fallbackDevice ?? null, rssi: null, roamed: false };
  }
  const watchable = devices.filter((d) => typeof d?.watchAdvertisements === 'function');
  if (watchable.length === 0) {
    return { device: null, rssi: null, roamed: false };
  }

  const candidates = new Map<string, CombustionScanCandidate>();
  const deviceById = new Map<string, any>();
  const abort = new AbortController();
  const listeners: Array<{ device: any; fn: (ev: any) => void }> = [];

  for (const d of watchable) {
    if (!d?.id) continue;
    deviceById.set(d.id, d);
    const onAdv = (ev: any) => {
      if (typeof ev?.rssi !== 'number' || !Number.isFinite(ev.rssi)) return;
      let isDirectProbe = false;
      let isMeatNetNode = true;
      let hasProbeData = true;
      let deviceLabel = 'Device';
      let probeSerial: string | null = null;
      const mfg: DataView | undefined = ev?.manufacturerData?.get?.(COMBUSTION_COMPANY_ID);
      if (mfg && mfg.byteLength > 0) {
        const info = identifyCombustionDevice(mfg);
        isDirectProbe = info.type === 'probe';
        isMeatNetNode =
          info.type === 'display' ||
          info.type === 'booster' ||
          info.type === 'repeater' ||
          info.type === 'grill_gauge' ||
          info.type === 'engine';
        hasProbeData = info.type === 'probe' || info.type === 'repeater';
        deviceLabel = info.label;
        if (hasProbeData && info.serial) probeSerial = info.serial;
      }
      const existing = candidates.get(d.id);
      const rssi = existing ? Math.round(existing.rssi * 0.5 + ev.rssi * 0.5) : ev.rssi;
      candidates.set(d.id, {
        deviceId: d.id,
        name: d.name || existing?.name || deviceLabel,
        rssi,
        isDirectProbe: Boolean(existing?.isDirectProbe || isDirectProbe),
        isMeatNetNode: Boolean(existing?.isMeatNetNode || isMeatNetNode),
        hasProbeData: Boolean(existing?.hasProbeData || hasProbeData),
        deviceLabel:
          deviceLabel === 'Booster' || deviceLabel === 'Display' || deviceLabel === 'Probe'
            ? deviceLabel
            : existing?.deviceLabel || deviceLabel,
        probeSerial: probeSerial || existing?.probeSerial || null,
      });
    };
    try {
      d.addEventListener?.('advertisementreceived', onAdv);
      listeners.push({ device: d, fn: onAdv });
      Promise.resolve(d.watchAdvertisements({ signal: abort.signal })).catch(() => {});
    } catch {
      // Ignore unsupported/blocked watchAdvertisements on individual device
    }
  }

  const scanWindowMs = opts.scanWindowMs ?? 1500;
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, scanWindowMs);
    abort.signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

  try {
    abort.abort();
  } catch {
    // Ignore
  }
  for (const { device, fn } of listeners) {
    try {
      device.removeEventListener?.('advertisementreceived', fn);
    } catch {
      // Ignore
    }
  }

  if (candidates.size === 0) {
    return { device: null, rssi: null, roamed: false };
  }

  const best = pickBestCombustionCandidate(
    Array.from(candidates.values()),
    opts.targetProbeSerial
  );
  if (!best) {
    return { device: null, rssi: null, roamed: false };
  }
  const winner = deviceById.get(best.deviceId) ?? null;
  if (!winner) {
    return { device: null, rssi: null, roamed: false };
  }
  const roamed = Boolean(opts.fallbackDevice?.id && winner.id !== opts.fallbackDevice.id);
  opts.onDiag?.(
    'info',
    'web-pick-best',
    `selected ${winner.name || winner.id} (${best.rssi} dBm, roamed=${roamed}) from ${candidates.size} device(s)`
  );
  return { device: winner, rssi: best.rssi, roamed };
}

export function pickFallbackReconnectDevice(
  devices: any[],
  previousDevice: any,
  attempt: number
): any | null {
  if (devices.length === 0) return previousDevice ?? null;
  if (devices.length === 1) return devices[0];
  const prevId = previousDevice?.id;
  const others = devices.filter((d) => d?.id && d.id !== prevId);
  const ordered =
    attempt > 1 && others.length > 0
      ? [...others, ...devices.filter((d) => d?.id === prevId)]
      : devices;
  const idx = Math.max(0, attempt - 1) % ordered.length;
  return ordered[idx] ?? previousDevice ?? null;
}
