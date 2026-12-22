import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bluetooth, Radio, Save, Trash2, Bell, Copy, Check } from 'lucide-react';
import { api } from '../api';
import {
  COMBUSTION_COMPANY_ID,
  COMBUSTION_PROBE_STATUS_CHAR_UUID,
  COMBUSTION_SERVICE_UUID,
  decodeCombustionStatusPayload,
  formatTemp,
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

type ProbeSource = 'idle' | 'ble' | 'stream';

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
  const [showRelayHelp, setShowRelayHelp] = useState(false);
  const [copiedRelay, setCopiedRelay] = useState(false);
  const bleDeviceRef = useRef<any>(null);
  const bleCharRef = useRef<any>(null);
  const streamAbortRef = useRef(false);

  const bleSupported = useMemo(() => isWebBluetoothSupported(), []);
  const latest = samples[samples.length - 1] ?? null;

  const targetC = useMemo(() => {
    const num = parseFloat(targetInput);
    if (!Number.isFinite(num)) return null;
    return tempUnit === 'f' ? ((num - 32) * 5) / 9 : num;
  }, [targetInput, tempUnit]);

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

  // Disconnect BLE cleanly on unmount
  useEffect(() => {
    return () => {
      streamAbortRef.current = true;
      try {
        bleCharRef.current?.stopNotifications?.();
        bleDeviceRef.current?.gatt?.disconnect?.();
      } catch {}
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
              }))
            );
            setStatus(`Live stream: ${probe.probe_id} (${probe.readings.length} pts)`);
          } else {
            setStatus('Waiting for Pi / ESP32 stream data…');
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

  const handleConnectBle = async () => {
    setError(null);
    if (!bleSupported) {
      setError('Web Bluetooth is not supported in this browser (use Chrome on Android or Desktop, or use Live Stream).');
      return;
    }
    requestTimerNotificationPermission();
    try {
      setStatus('Scanning for Combustion probe…');
      const nav = navigator as any;
      const device = await nav.bluetooth.requestDevice({
        filters: [
          { services: [COMBUSTION_SERVICE_UUID] },
          { manufacturerData: [{ companyIdentifier: COMBUSTION_COMPANY_ID }] },
        ],
        optionalServices: [COMBUSTION_SERVICE_UUID],
      });
      bleDeviceRef.current = device;
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(COMBUSTION_SERVICE_UUID);
      const characteristic = await service.getCharacteristic(COMBUSTION_PROBE_STATUS_CHAR_UUID);
      bleCharRef.current = characteristic;

      const onNotify = (ev: any) => {
        const value: DataView = ev.target?.value;
        if (!value) return;
        const decoded = decodeCombustionStatusPayload(value, device.name || 'combustion-ble');
        if (decoded) {
          setSamples((prev) => [...prev.slice(-3599), decoded]);
        }
      };

      characteristic.addEventListener('characteristicvaluechanged', onNotify);
      await characteristic.startNotifications();
      setSource('ble');
      setStatus(`Connected: ${device.name || 'Combustion Probe'}`);
    } catch (err: any) {
      if (err?.name === 'NotFoundError') {
        setStatus(null);
        return;
      }
      setError(err?.message || 'Failed to connect via Bluetooth.');
      setStatus(null);
    }
  };

  const handleDisconnect = () => {
    streamAbortRef.current = true;
    try {
      bleCharRef.current?.stopNotifications?.();
      bleDeviceRef.current?.gatt?.disconnect?.();
    } catch {}
    bleCharRef.current = null;
    bleDeviceRef.current = null;
    setSource('idle');
    setStatus(null);
  };

  const handleSaveCookLog = async () => {
    if (samples.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const csvText = readingsToCombustionCsv(samples);
      const file = new File([csvText], `combustion-live-${Date.now()}.csv`, { type: 'text/csv' });
      const uploadedUrl = await api.uploadFile(file);
      const metrics = extractCombustionMetricsFromCsv(csvText);
      await api.addCookLog(recipeId, null, 'Live probe cook', {
        combustion_csv: uploadedUrl,
        ...(metrics || {}),
      });
      setStatus(`Saved ${samples.length} readings to cook log!`);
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.9rem' }}>
          <Radio size={16} style={{ color: source !== 'idle' ? 'var(--accent)' : 'var(--text-muted)' }} />
          <span>Live Combustion Probe</span>
          {status && <span style={{ fontSize: '0.75rem', fontWeight: 400, color: 'var(--text-secondary)' }}>· {status}</span>}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {source === 'idle' ? (
            <>
              <button
                type="button"
                id="probe-connect-ble-btn"
                className="btn btn-primary btn-sm"
                onClick={handleConnectBle}
                disabled={!bleSupported}
                title={bleSupported ? 'Connect via Web Bluetooth' : 'Web Bluetooth not supported here'}
              >
                <Bluetooth size={14} /> Bluetooth
              </button>
              <button
                type="button"
                id="probe-connect-stream-btn"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  requestTimerNotificationPermission();
                  setSource('stream');
                }}
              >
                <Radio size={14} /> Live Stream
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleDisconnect}>
              Disconnect
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowRelayHelp((v) => !v)}
            style={{ fontSize: '0.75rem' }}
          >
            Pi/ESP32
          </button>
        </div>
      </div>

      {error && (
        <div style={{ fontSize: '0.78rem', color: 'var(--danger, #ef4444)' }}>{error}</div>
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

      {samples.length > 0 && (
        <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={saving}
            onClick={handleSaveCookLog}
          >
            <Save size={14} /> {saving ? 'Saving…' : 'Save to Cook Log'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setSamples([]);
              setAlertFired(false);
            }}
          >
            <Trash2 size={14} /> Clear
          </button>
        </div>
      )}

      {showRelayHelp && (
        <div style={{ background: 'var(--bg-input)', padding: '0.55rem', borderRadius: 8, fontSize: '0.74rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
            <span style={{ fontWeight: 600 }}>POST readings from a Raspberry Pi / ESP32:</span>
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
