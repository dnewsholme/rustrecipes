import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bluetooth, Radio, Save, Trash2, Bell, Copy, Check, Share2 } from 'lucide-react';
import { api } from '../api';
import {
  COMBUSTION_COMPANY_ID,
  COMBUSTION_PRODUCT_PROBE,
  COMBUSTION_PROBE_STATUS_CHAR_UUID,
  COMBUSTION_SERVICE_UUID,
  bytesToHex,
  decodeCombustionStatusPayload,
  formatPredictionDuration,
  formatTemp,
  identifyCombustionDevice,
  isWebBluetoothSupported,
  readingsToCombustionCsv,
  type LiveProbeSample,
} from '../utils/combustionBle';
import { requestTimerNotificationPermission, showTimerNotification } from '../utils/pwa';
import { extractCombustionMetricsFromCsv } from './CombustionChart';

interface LiveProbePanelProps {
  recipeId: string;
  tempUnit?: 'c' | 'f';
  onSaved?: () => void;
}

const LAST_PROBE_ID_KEY = 'combustion_last_probe_id';
const LAST_PROBE_NAME_KEY = 'combustion_last_probe_name';

type ProbeSource = 'idle' | 'ble' | 'ble-adv' | 'stream';

export const LiveProbePanel: React.FC<LiveProbePanelProps> = ({
  recipeId,
  tempUnit = 'c',
  onSaved,
}) => {
  const [source, setSource] = useState<ProbeSource>('idle');
  const [samples, setSamples] = useState<LiveProbeSample[]>([]);
  const [targetInput, setTargetInput] = useState('');
  const [alertFired, setAlertFired] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [relayEnabled, setRelayEnabled] = useState(true);
  const [relayCount, setRelayCount] = useState(0);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [packetCount, setPacketCount] = useState(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [showRelayHelp, setShowRelayHelp] = useState(false);
  const [copiedRelay, setCopiedRelay] = useState(false);
  const [rememberedDevice, setRememberedDevice] = useState<any | null>(null);

  const bleDeviceRef = useRef<any>(null);
  const bleCharRef = useRef<any>(null);
  const blePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastNotifyAtRef = useRef<number>(0);
  const advAbortRef = useRef<AbortController | null>(null);
  const streamAbortRef = useRef(false);
  const lastRelayAtRef = useRef(0);
  const sessionStartRef = useRef<number | null>(null);
  const relayEnabledRef = useRef(relayEnabled);
  const targetCRef = useRef<number | null>(null);

  const bleSupported = useMemo(() => isWebBluetoothSupported(), []);
  const latest = samples[samples.length - 1] ?? null;

  const targetC = useMemo(() => {
    const num = parseFloat(targetInput);
    if (!Number.isFinite(num)) return null;
    return tempUnit === 'f' ? ((num - 32) * 5) / 9 : num;
  }, [targetInput, tempUnit]);

  useEffect(() => {
    relayEnabledRef.current = relayEnabled;
  }, [relayEnabled]);

  useEffect(() => {
    targetCRef.current = targetC;
  }, [targetC]);

  // Trigger notification + chime once when core reaches target pull temperature
  useEffect(() => {
    if (!latest || targetC == null || alertFired) return;
    if (latest.coreC >= targetC) {
      setAlertFired(true);
      showTimerNotification(`Probe reached ${formatTemp(latest.coreC, tempUnit)}`);
      try {
        const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.connect(ctx.destination);
        osc.start();
        setTimeout(() => osc.stop(), 600);
      } catch {}
    }
  }, [latest, targetC, alertFired, tempUnit]);

  const cleanupBle = () => {
    if (blePollRef.current) {
      clearInterval(blePollRef.current);
      blePollRef.current = null;
    }
    try {
      advAbortRef.current?.abort();
    } catch {}
    advAbortRef.current = null;
    try {
      bleCharRef.current?.stopNotifications?.();
    } catch {}
    try {
      bleDeviceRef.current?.gatt?.disconnect?.();
    } catch {}
    bleCharRef.current = null;
    bleDeviceRef.current = null;
  };

  // Look up previously paired probe via navigator.bluetooth.getDevices() (no picker needed)
  useEffect(() => {
    const nav = navigator as any;
    if (!bleSupported || typeof nav.bluetooth?.getDevices !== 'function') return;
    let active = true;
    const savedId = localStorage.getItem(LAST_PROBE_ID_KEY);
    nav.bluetooth
      .getDevices()
      .then((devices: any[]) => {
        if (!active || !Array.isArray(devices) || devices.length === 0) return;
        const match = (savedId && devices.find((d) => d.id === savedId)) || devices[0];
        if (match) setRememberedDevice(match);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [bleSupported]);

  // Disconnect cleanly on unmount
  useEffect(() => {
    return () => {
      streamAbortRef.current = true;
      cleanupBle();
    };
  }, []);

  // Poll /api/v1/combustion/live with server-side Notify long-poll when in 'stream' mode
  useEffect(() => {
    if (source !== 'stream') return;
    streamAbortRef.current = false;
    let seq = 0;

    const loop = async () => {
      while (!streamAbortRef.current) {
        try {
          const res = await api.getCombustionLive({ since: seq, wait: 12 });
          if (streamAbortRef.current) break;
          seq = res.seq;
          const probe =
            res.probes.find((p) => p.recipe_id === recipeId) || res.probes[0];
          if (probe) {
            setSamples(
              probe.readings.map((r) => ({
                timestampSec: r.timestamp_sec,
                coreC: r.core_c,
                surfaceC: r.surface_c,
                ambientC: r.ambient_c,
                targetC: r.target_c,
                probeId: r.probe_id,
                prediction:
                  r.prediction_state || r.prediction_seconds != null || r.prediction_setpoint_c != null
                    ? {
                        state: 3,
                        stateLabel: r.prediction_state || 'Predicting',
                        mode: r.prediction_seconds != null ? 1 : 0,
                        type: 1,
                        setpointC: r.prediction_setpoint_c ?? null,
                        heatStartC: null,
                        secondsRemaining: r.prediction_seconds ?? null,
                        estimatedCoreC: null,
                      }
                    : null,
              }))
            );
            setPacketCount(probe.readings.length);
            setLastUpdatedAt(Date.now());
            setStatus(`Live stream: ${probe.probe_id} (${probe.readings.length} pts)`);
          } else {
            setStatus('Waiting for phone proxy or Pi / ESP32 stream…');
          }
          setError(null);
        } catch (err: any) {
          if (streamAbortRef.current) break;
          setError(err?.message || 'Live stream disconnected');
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };
    loop();
    return () => {
      streamAbortRef.current = true;
    };
  }, [source, recipeId]);

  const recordSample = (decoded: LiveProbeSample) => {
    if (sessionStartRef.current == null) {
      sessionStartRef.current = decoded.timestampSec;
    }
    setSamples((prev) => [...prev.slice(-3599), decoded]);
    setLastUpdatedAt(Date.now());
    setPacketCount((c) => c + 1);

    // Phone-as-proxy relay: push throttled readings (~1/sec) to /api/v1/combustion/live
    if (relayEnabledRef.current) {
      const now = Date.now();
      if (now - lastRelayAtRef.current >= 1000) {
        lastRelayAtRef.current = now;
        const relSec = Math.max(0, decoded.timestampSec - (sessionStartRef.current ?? decoded.timestampSec));
        api
          .ingestCombustionLive({
            probe_id: decoded.probeId || 'phone-proxy',
            recipe_id: recipeId,
            core_c: decoded.coreC,
            surface_c: decoded.surfaceC,
            ambient_c: decoded.ambientC,
            target_c: targetCRef.current,
            prediction_seconds: decoded.prediction?.secondsRemaining ?? null,
            prediction_state: decoded.prediction?.stateLabel ?? null,
            prediction_setpoint_c: decoded.prediction?.setpointC ?? null,
            timestamp_sec: relSec,
          })
          .then(() => {
            setRelayCount((c) => c + 1);
            setRelayError(null);
          })
          .catch((err: any) => {
            setRelayError(err?.message || 'Relay failed');
          });
      }
    }
  };

  const startAdvertisementFallback = async (device: any, deviceName: string): Promise<boolean> => {
    if (typeof device.watchAdvertisements !== 'function') {
      return false;
    }
    const controller = new AbortController();
    advAbortRef.current = controller;
    device.addEventListener('advertisementreceived', (event: any) => {
      const mfgData: Map<number, DataView> | undefined = event.manufacturerData;
      const payload = mfgData?.get(COMBUSTION_COMPANY_ID);
      if (!payload) return;
      const info = identifyCombustionDevice(payload);
      const label = info.serial ? `${info.label} ${info.serial}` : `${info.label} (${deviceName})`;
      const decoded = decodeCombustionStatusPayload(payload, label, true);
      if (decoded) {
        setStatus(`Receiving: ${label}`);
        setError(null);
        recordSample(decoded);
      } else {
        setStatus(`${label} packet (${payload.byteLength}B: ${bytesToHex(payload).slice(0, 16)}…)`);
      }
    });
    await device.watchAdvertisements({ signal: controller.signal });
    setSource('ble-adv');
    setStatus(`Listening to BLE broadcasts: ${deviceName}…`);
    return true;
  };

  const connectToDevice = async (device: any) => {
    const deviceName = device.name || localStorage.getItem(LAST_PROBE_NAME_KEY) || 'combustion-ble';
    bleDeviceRef.current = device;
    try {
      if (device.id) localStorage.setItem(LAST_PROBE_ID_KEY, device.id);
      if (device.name) localStorage.setItem(LAST_PROBE_NAME_KEY, device.name);
      setRememberedDevice(device);
    } catch {}

    device.addEventListener('gattserverdisconnected', () => {
      setStatus(`Disconnected from ${deviceName}`);
    });

    // Try GATT connection first for reliable probe status notifications
    try {
      setStatus(`Connecting to ${deviceName}…`);
      const server = await device.gatt.connect();
      setStatus(`Discovering Combustion service on ${deviceName}…`);
      const service = await server.getPrimaryService(COMBUSTION_SERVICE_UUID);
      setStatus(`Subscribing to probe readings…`);
      const characteristic = await service.getCharacteristic(COMBUSTION_PROBE_STATUS_CHAR_UUID);
      bleCharRef.current = characteristic;

      const handleValue = (value: DataView | undefined, fromNotify: boolean) => {
        if (!value || value.byteLength === 0) return;
        if (fromNotify) lastNotifyAtRef.current = Date.now();
        const decoded = decodeCombustionStatusPayload(value, deviceName, false);
        if (decoded) {
          setStatus(`Connected: ${deviceName}`);
          setError(null);
          recordSample(decoded);
        } else {
          setStatus(`Connected: ${deviceName} (raw ${value.byteLength}B: ${bytesToHex(value).slice(0, 20)}…)`);
        }
      };

      characteristic.addEventListener('characteristicvaluechanged', (ev: any) => {
        handleValue(ev.target?.value, true);
      });

      // Read initial value BEFORE startNotifications to avoid GATT "operation in progress" errors
      let readErrMsg: string | null = null;
      try {
        const initial: DataView = await characteristic.readValue();
        handleValue(initial, false);
      } catch (e: any) {
        readErrMsg = e?.message || String(e);
      }

      lastNotifyAtRef.current = 0;
      await characteristic.startNotifications();
      setSource('ble');

      if (readErrMsg) {
        setStatus(`Connected: ${deviceName} — waiting for notify (read: ${readErrMsg})`);
      }

      // Polling fallback: if Android/probe doesn't push notifications within 4s, poll readValue() every 2.5s
      blePollRef.current = setInterval(async () => {
        if (Date.now() - lastNotifyAtRef.current < 4000) return;
        try {
          const val: DataView = await characteristic.readValue();
          handleValue(val, false);
        } catch (pollErr: any) {
          setStatus(`Connected: ${deviceName} — waiting for probe (${pollErr?.message || 'busy'})`);
        }
      }, 2500);
    } catch (gattErr: any) {
      // Fallback to passive BLE advertisements (useful on Android when pairing a Booster/Display or GATT fails)
      const fellBack = await startAdvertisementFallback(device, deviceName).catch(() => false);
      if (!fellBack) {
        throw new Error(
          `Paired with "${deviceName}", but GATT failed: ${gattErr?.message || gattErr}. Note: enable chrome://flags/#enable-experimental-web-platform-features for passive advertisement mode.`
        );
      }
    }
  };

  const handleReconnectBle = async () => {
    if (!rememberedDevice) return;
    setError(null);
    setRelayError(null);
    requestTimerNotificationPermission();
    cleanupBle();
    sessionStartRef.current = null;
    setRelayCount(0);
    setPacketCount(0);
    setLastUpdatedAt(null);
    try {
      await connectToDevice(rememberedDevice);
    } catch (err: any) {
      setError(`${err?.name ? `${err.name}: ` : ''}${err?.message || 'Failed to reconnect. Try pairing again.'}`);
      setStatus(null);
      cleanupBle();
      setSource('idle');
    }
  };

  const handleConnectBle = async () => {
    setError(null);
    setRelayError(null);
    if (!bleSupported) {
      setError(
        'Web Bluetooth is unavailable in this browser. On Linux Chrome/Edge, enable chrome://flags/#enable-experimental-web-platform-features (or use Live Stream to watch from your phone proxy). Firefox and Safari do not support Web Bluetooth.'
      );
      return;
    }
    requestTimerNotificationPermission();
    cleanupBle();
    sessionStartRef.current = null;
    setRelayCount(0);
    setPacketCount(0);
    setLastUpdatedAt(null);

    try {
      setStatus('Scanning for Combustion Probes (hiding Display/Booster)…');
      const nav = navigator as any;
      let device: any;
      try {
        // Filter strictly to Product Type 0x01 (Predictive Probe) so Display (0x02) and Booster (0x03) are excluded.
        device = await nav.bluetooth.requestDevice({
          filters: [
            {
              manufacturerData: [
                {
                  companyIdentifier: COMBUSTION_COMPANY_ID,
                  dataPrefix: new Uint8Array([COMBUSTION_PRODUCT_PROBE]),
                },
              ],
            },
          ],
          optionalServices: [COMBUSTION_SERVICE_UUID],
        });
      } catch (filterErr: any) {
        // If user cancelled or browser rejected dataPrefix filter, surface cancel or fall back gracefully
        if (filterErr?.name === 'NotFoundError') {
          throw filterErr;
        }
        setStatus('Opening Bluetooth picker (all Combustion devices)…');
        device = await nav.bluetooth.requestDevice({
          filters: [
            { services: [COMBUSTION_SERVICE_UUID] },
            { manufacturerData: [{ companyIdentifier: COMBUSTION_COMPANY_ID }] },
          ],
          optionalServices: [COMBUSTION_SERVICE_UUID],
        });
      }

      await connectToDevice(device);
    } catch (err: any) {
      if (err?.name === 'NotFoundError') {
        setStatus('No Bluetooth device selected.');
        return;
      }
      setError(`${err?.name ? `${err.name}: ` : ''}${err?.message || 'Failed to connect via Bluetooth.'}`);
      setStatus(null);
      cleanupBle();
      setSource('idle');
    }
  };

  const handleDisconnect = () => {
    streamAbortRef.current = true;
    cleanupBle();
    setSource('idle');
    setStatus(null);
  };

  const handleEndAndSaveCook = async () => {
    if (samples.length === 0) {
      handleDisconnect();
      return;
    }
    setSaving(true);
    setError(null);
    const savedCount = samples.length;
    const probeIdToClear = latest?.probeId;
    const wasRelaying = isBleMode && relayEnabledRef.current;
    try {
      const csvText = readingsToCombustionCsv(samples);
      const file = new File([csvText], `combustion-live-${Date.now()}.csv`, { type: 'text/csv' });
      const uploadedUrl = await api.uploadFile(file);
      const metrics = extractCombustionMetricsFromCsv(csvText);
      await api.addCookLog(recipeId, null, 'Live probe cook', {
        combustion_csv: uploadedUrl,
        ...(metrics || {}),
      });
      if (wasRelaying && probeIdToClear) {
        api.ingestCombustionLive({ probe_id: probeIdToClear, action: 'clear' }).catch(() => {});
      }
      streamAbortRef.current = true;
      cleanupBle();
      setSource('idle');
      setSamples([]);
      setAlertFired(false);
      setPacketCount(0);
      setLastUpdatedAt(null);
      setStatus(`Cook ended & saved (${savedCount} readings) to Cook Log!`);
      onSaved?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to save live session.');
    } finally {
      setSaving(false);
    }
  };

  const sparkline = useMemo(() => {
    if (samples.length < 2) return null;
    const w = 260;
    const h = 54;
    const cores = samples.map((s) => s.coreC);
    const min = Math.min(...cores) - 2;
    const max = Math.max(...cores, targetC ?? -Infinity) + 2;
    const range = Math.max(1, max - min);
    const pts = samples
      .map((s, i) => {
        const x = (i / (samples.length - 1)) * w;
        const y = h - ((s.coreC - min) / range) * h;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const targetY = targetC != null ? h - ((targetC - min) / range) * h : null;
    return { w, h, pts, targetY };
  }, [samples, targetC]);

  const relaySnippet = `curl -X POST "${window.location.origin}${document.querySelector('meta[name="app-base"]')?.getAttribute('content') || ''}/api/v1/combustion/live" \\
  -H "Authorization: Bearer YOUR_API_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"probe_id":"meatnet-1","recipe_id":"${recipeId}","core_c":51.2,"surface_c":72.4,"ambient_c":125.0}'`;

  const isBleMode = source === 'ble' || source === 'ble-adv';

  return (
    <div
      id="live-probe-panel"
      className="card"
      style={{
        padding: '0.9rem 1rem',
        marginBottom: '1rem',
        display: 'grid',
        gap: '0.65rem',
        border: source !== 'idle' ? '1px solid var(--accent)' : undefined,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.9rem', flexWrap: 'wrap' }}>
          <Radio size={16} style={{ color: source !== 'idle' ? 'var(--accent)' : 'var(--text-muted)' }} />
          <span>Live Combustion Probe</span>
          {status && <span style={{ fontSize: '0.75rem', fontWeight: 400, color: 'var(--text-secondary)' }}>· {status}</span>}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {source === 'idle' ? (
            <>
              {rememberedDevice && (
                <button
                  type="button"
                  id="probe-reconnect-ble-btn"
                  className="btn btn-primary btn-sm"
                  onClick={handleReconnectBle}
                  title="Reconnect without the picker. On Chrome, enable chrome://flags/#enable-web-bluetooth-new-permissions-backend to remember devices across reloads."
                >
                  <Bluetooth size={14} /> Reconnect{rememberedDevice.name ? `: ${rememberedDevice.name}` : ''}
                </button>
              )}
              <button
                type="button"
                id="probe-connect-ble-btn"
                className={`btn btn-sm ${rememberedDevice ? 'btn-secondary' : 'btn-primary'}`}
                onClick={handleConnectBle}
                style={!bleSupported ? { opacity: 0.7 } : undefined}
                title={
                  bleSupported
                    ? 'Pair via Web Bluetooth. Tip: enable chrome://flags/#enable-web-bluetooth-new-permissions-backend in Chrome to remember the probe across reloads.'
                    : 'Click for Web Bluetooth setup instructions'
                }
              >
                <Bluetooth size={14} /> {rememberedDevice ? 'Pair New' : 'Bluetooth'}
              </button>
              <button
                type="button"
                id="probe-connect-stream-btn"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  requestTimerNotificationPermission();
                  setSource('stream');
                }}
                title="Watch a live stream relayed from your phone or a Pi/ESP32"
              >
                <Radio size={14} /> Live Stream
              </button>
            </>
          ) : (
            <>
              {isBleMode && (
                <button
                  type="button"
                  id="probe-relay-toggle-btn"
                  className={`btn btn-sm ${relayEnabled ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setRelayEnabled((v) => !v)}
                  title="Use this phone as a proxy to stream probe readings to your other devices"
                >
                  <Share2 size={14} /> {relayEnabled ? `Relaying${relayCount > 0 ? ` (${relayCount})` : ''}` : 'Relay Off'}
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleDisconnect}>
                Disconnect
              </button>
            </>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowRelayHelp((v) => !v)}
            style={{ fontSize: '0.75rem' }}
          >
            API
          </button>
        </div>
      </div>

      {error && (
        <div id="live-probe-error" style={{ fontSize: '0.78rem', color: 'var(--danger, #ef4444)', lineHeight: 1.4 }}>{error}</div>
      )}
      {relayError && (
        <div style={{ fontSize: '0.76rem', color: '#f59e0b' }}>Relay warning: {relayError}</div>
      )}

      {(latest || source !== 'idle') && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem', color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              display: 'inline-block',
              background: latest ? '#10b981' : '#f59e0b',
              boxShadow: latest ? '0 0 0 3px rgba(16,185,129,0.2)' : '0 0 0 3px rgba(245,158,11,0.2)',
            }}
          />
          <span style={{ fontWeight: 600, color: latest ? '#10b981' : '#f59e0b' }}>
            {latest ? `Live (${packetCount} readings)` : 'Connected — waiting for reading…'}
          </span>
          {lastUpdatedAt && (
            <span>· Last update {new Date(lastUpdatedAt).toLocaleTimeString()}</span>
          )}
        </div>
      )}

      {(latest || source !== 'idle') && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(95px, 1fr))', gap: '0.5rem' }}>
          <div style={{ background: 'var(--bg-input)', padding: '0.45rem 0.6rem', borderRadius: 8 }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>CORE</div>
            <div id="live-probe-core-temp" style={{ fontSize: '1.15rem', fontWeight: 800, color: alertFired ? 'var(--success)' : 'var(--accent)' }}>
              {formatTemp(latest?.coreC, tempUnit)}
            </div>
          </div>
          <div style={{ background: 'var(--bg-input)', padding: '0.45rem 0.6rem', borderRadius: 8 }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>SURFACE</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>{formatTemp(latest?.surfaceC, tempUnit)}</div>
          </div>
          <div style={{ background: 'var(--bg-input)', padding: '0.45rem 0.6rem', borderRadius: 8 }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>AMBIENT</div>
            <div style={{ fontSize: '1.1rem', fontWeight: 700 }}>{formatTemp(latest?.ambientC, tempUnit)}</div>
          </div>
          <div style={{ background: 'var(--bg-input)', padding: '0.45rem 0.6rem', borderRadius: 8 }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>ETA (PROBE)</div>
            <div id="live-probe-prediction" style={{ fontSize: '0.98rem', fontWeight: 700, color: latest?.prediction?.secondsRemaining != null ? '#10b981' : 'var(--text-secondary)' }}>
              {latest?.prediction?.secondsRemaining != null
                ? formatPredictionDuration(latest.prediction.secondsRemaining)
                : latest?.prediction?.stateLabel || '—'}
            </div>
            {latest?.prediction?.secondsRemaining != null && (
              <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                {new Date(Date.now() + latest.prediction.secondsRemaining * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                {latest.prediction.setpointC != null ? ` · ${formatTemp(latest.prediction.setpointC, tempUnit)}` : ''}
              </div>
            )}
          </div>
          <div style={{ background: 'var(--bg-input)', padding: '0.45rem 0.6rem', borderRadius: 8 }}>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 3 }}>
              <Bell size={11} /> PULL (°{tempUnit.toUpperCase()})
            </div>
            <input
              type="number"
              className="input"
              placeholder={tempUnit === 'f' ? '120' : '49'}
              value={targetInput}
              onChange={(e) => {
                setTargetInput(e.target.value);
                setAlertFired(false);
              }}
              style={{ padding: '0.15rem 0.35rem', fontSize: '0.88rem', width: '100%', marginTop: 2 }}
            />
          </div>
        </div>
      )}

      {sparkline && (
        <svg viewBox={`0 0 ${sparkline.w} ${sparkline.h}`} style={{ width: '100%', height: 56, overflow: 'visible' }}>
          {sparkline.targetY != null && (
            <line
              x1={0}
              x2={sparkline.w}
              y1={sparkline.targetY}
              y2={sparkline.targetY}
              stroke="#10b981"
              strokeDasharray="4 3"
              strokeWidth={1.2}
            />
          )}
          <polyline
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2}
            points={sparkline.pts}
          />
        </svg>
      )}

      {(samples.length > 0 || source !== 'idle') && (
        <div style={{ display: 'flex', gap: '0.45rem', justifyContent: 'flex-end', flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: '0.55rem' }}>
          <button
            type="button"
            id="probe-end-save-btn"
            className="btn btn-primary btn-sm"
            disabled={saving || samples.length === 0}
            onClick={handleEndAndSaveCook}
            title={samples.length === 0 ? 'Waiting for readings before saving' : 'Disconnect probe and save this session to the Cook Log'}
          >
            <Save size={14} /> {saving ? 'Saving…' : `End & Save Cook${samples.length > 0 ? ` (${samples.length})` : ''}`}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              handleDisconnect();
              setSamples([]);
              setAlertFired(false);
              setPacketCount(0);
              setLastUpdatedAt(null);
            }}
          >
            <Trash2 size={14} /> Discard
          </button>
        </div>
      )}

      {showRelayHelp && (
        <div style={{ background: 'var(--bg-input)', padding: '0.55rem', borderRadius: 8, fontSize: '0.74rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span style={{ fontWeight: 600 }}>POST readings from any device / script:</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ padding: '0.1rem 0.35rem', fontSize: '0.72rem' }}
              onClick={() => {
                navigator.clipboard.writeText(relaySnippet).catch(() => {});
                setCopiedRelay(true);
                setTimeout(() => setCopiedRelay(false), 1500);
              }}
            >
              {copiedRelay ? <Check size={12} /> : <Copy size={12} />} {copiedRelay ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all', opacity: 0.9 }}>{relaySnippet}</pre>
        </div>
      )}
    </div>
  );
};
