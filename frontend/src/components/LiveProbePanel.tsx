import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bluetooth, Radio, Save, Trash2, Bell, Share2, SlidersHorizontal, RotateCcw, Radar, RefreshCw } from 'lucide-react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { api, resolveUploadUrl } from '../api';
import type { Recipe } from '../types';
import { COOK_OUTCOMES, COOK_SOURCE_GROUPS, parseCookTempToC } from '../utils/cookSources';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend);
import {
  COMBUSTION_COMPANY_ID,
  COMBUSTION_DEVICE_INFO_SERVICE_UUID,
  COMBUSTION_FW_REV_CHAR_UUID,
  COMBUSTION_HW_REV_CHAR_UUID,
  COMBUSTION_PRODUCT_PROBE,
  COMBUSTION_PROBE_STATUS_CHAR_UUID,
  COMBUSTION_SERIAL_CHAR_UUID,
  COMBUSTION_SERVICE_UUID,
  COMBUSTION_UART_RX_CHAR_UUID,
  COMBUSTION_UART_SERVICE_UUID,
  COMBUSTION_UART_TX_CHAR_UUID,
  SAFECOOK_SIMPLIFIED_PRODUCTS,
  buildConfigureFoodSafeCommand,
  buildMeatNetConfigureFoodSafeCommand,
  buildMeatNetResetFoodSafeCommand,
  buildMeatNetSetPredictionCommand,
  buildReadLogsCommand,
  buildReadSessionInfoCommand,
  buildResetFoodSafeCommand,
  buildSetPredictionCommand,
  bytesToHex,
  decodeCombustionStatusPayload,
  decodeMeatNetProbeStatusPayload,
  decodeProbeStatusLogRange,
  decodeReadLogResponse,
  decodeReadSessionInfoResponse,
  detectRecipeSafeCookProduct,
  formatPredictionDuration,
  formatTemp,
  identifyCombustionDevice,
  isSilenceAlarmsUartFrame,
  isWebBluetoothSupported,
  parseMeatNetUartMessages,
  parseUartResponseFrame,
  readingsToCombustionCsv,
  resolveRecipeTargetTempC,
  type LiveProbeSample,
} from '../utils/combustionBle';
import {
  getKnownCombustionDeviceIds,
  getKnownWebBleDevices,
  pickBestWebBleDevice,
  pickFallbackReconnectDevice,
  rememberCombustionDeviceId,
} from '../utils/webBleRoaming';
import { requestTimerNotificationPermission, showTimerNotification } from '../utils/pwa';
import {
  connectNativeBleProbe,
  getNativeBleBridge,
  hasNativeCookAlarmSupport,
  isNativeAndroidBleAvailable,
  muteNativeCookAlarm,
  requestNativeBatteryExemption,
  sendNativeUartCommandAsync,
  setNativeKeepScreenOn,
  startNativeMeatNetScan,
  stopNativeLiveCook,
  triggerNativeCookAlarm,
  triggerNativeHaptic,
  updateNativeLiveCook,
} from '../utils/nativeBle';
import { extractCombustionMetricsFromCsv } from './CombustionChart';

interface LiveProbePanelProps {
  recipeId: string;
  selectedRecipe?: Recipe | null;
  tempUnit?: 'c' | 'f';
  showAllSensors?: boolean;
  onToggleAllSensors?: (next: boolean) => void;
  suggestedTargetC?: number | null;
  onSaved?: () => void;
}

interface ScannedMeatNetDevice {
  key: string;
  name: string;
  type: 'probe' | 'repeater' | 'grill_gauge' | 'display' | 'booster' | 'engine' | 'unknown';
  typeLabel: string;
  serial: string | null;
  rssi: number | null;
  coreC: number | null;
  lastSeenAt: number;
}

const LAST_PROBE_ID_KEY = 'combustion_last_probe_id';
const LAST_PROBE_NAME_KEY = 'combustion_last_probe_name';
const LIVE_SESSION_KEY = 'combustion_live_session_v1';
const PREFER_PASSIVE_BLE_KEY = 'combustion_prefer_passive_ble';

type ProbeSource = 'idle' | 'ble' | 'ble-adv' | 'stream';

export const LiveProbePanel: React.FC<LiveProbePanelProps> = ({
  recipeId,
  selectedRecipe = null,
  tempUnit: tempUnitProp = 'c',
  showAllSensors = false,
  onToggleAllSensors,
  suggestedTargetC = null,
  onSaved,
}) => {
  const [source, setSource] = useState<ProbeSource>('idle');
  const [tempUnit, setTempUnit] = useState<'c' | 'f'>(tempUnitProp);
  const [samples, setSamples] = useState<LiveProbeSample[]>(() => {
    try {
      const raw = sessionStorage.getItem(LIVE_SESSION_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.samples) ? parsed.samples.slice(-3600) : [];
    } catch {
      return [];
    }
  });
  const [targetInput, setTargetInput] = useState(() => {
    try {
      const raw = sessionStorage.getItem(LIVE_SESSION_KEY);
      if (!raw) return '';
      const parsed = JSON.parse(raw);
      return typeof parsed.targetInput === 'string' ? parsed.targetInput : '';
    } catch {
      return '';
    }
  });
  const [alertFired, setAlertFired] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [cookRating, setCookRating] = useState<number | null>(null);
  const [cookNote, setCookNote] = useState('');
  const [relayEnabled, setRelayEnabled] = useState(true);
  const [preferPassiveBle, setPreferPassiveBle] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PREFER_PASSIVE_BLE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [relayCount, setRelayCount] = useState(0);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [packetCount, setPacketCount] = useState(0);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  const [streamProbes, setStreamProbes] = useState<Array<{ probe_id: string; recipe_id?: string | null; count: number }>>([]);
  const [selectedStreamProbeId, setSelectedStreamProbeId] = useState<string | null>(null);
  const selectedStreamProbeIdRef = useRef<string | null>(null);
  const wakeLockRef = useRef<any>(null);
  const lastAutoSyncAtRef = useRef<number>(0);
  const syncingLogsRef = useRef<boolean>(false);
  const autoSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSampleRef = useRef<LiveProbeSample | null>(null);
  const [rememberedDevice, setRememberedDevice] = useState<any | null>(null);
  const [includeMeatNet, setIncludeMeatNet] = useState(true);
  const [lastRssi, setLastRssi] = useState<number | null>(null);
  const [showProbeSettings, setShowProbeSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'cook' | 'connection'>('cook');
  const [showSaveDetails, setShowSaveDetails] = useState(false);
  const [cookSource, setCookSource] = useState('');
  const [cookTemp, setCookTemp] = useState('');
  const [cookOutcome, setCookOutcome] = useState('');
  const [cookCutWeight, setCookCutWeight] = useState('');
  const [cookFuelSetup, setCookFuelSetup] = useState('');
  const [cookPhoto, setCookPhoto] = useState<string | null>(null);
  const [uploadingCookPhoto, setUploadingCookPhoto] = useState(false);
  const [predictionMode, setPredictionMode] = useState<0 | 1 | 2>(1);
  const [safeCookProduct, setSafeCookProduct] = useState<number>(2);
  const [sendingConfig, setSendingConfig] = useState(false);
  const [syncingLogs, setSyncingLogs] = useState(false);
  const [deviceInfo, setDeviceInfo] = useState<{ serial?: string; hwRev?: string; fwRev?: string } | null>(null);
  const [gattState, setGattState] = useState<'disconnected' | 'connecting' | 'connected' | 'reconnecting'>('disconnected');
  const [configStatus, setConfigStatus] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanListExpanded, setScanListExpanded] = useState(true);
  const [scannedDevices, setScannedDevices] = useState<ScannedMeatNetDevice[]>([]);
  const [selectedScanKey, setSelectedScanKey] = useState<string | null>(null);
  const [pullTempC, setPullTempC] = useState<number | null>(() => {
    try {
      const raw = sessionStorage.getItem(LIVE_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return typeof parsed.pullTempC === 'number' ? parsed.pullTempC : null;
    } catch {
      return null;
    }
  });
  const [restStartedAt, setRestStartedAt] = useState<number | null>(() => {
    try {
      const raw = sessionStorage.getItem(LIVE_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return typeof parsed.restStartedAt === 'number' ? parsed.restStartedAt : null;
    } catch {
      return null;
    }
  });
  const [restElapsedSec, setRestElapsedSec] = useState(0);
  const pullTempCRef = useRef<number | null>(pullTempC);
  const alertFiredRef = useRef<boolean>(alertFired);
  const prevHighLowAlarmingRef = useRef<boolean>(false);
  const prevPredictionModeRef = useRef<number>(0);
  const activeAlarmOscRef = useRef<OscillatorNode | null>(null);
  const markCookPulledRef = useRef<(explicitCoreC?: number | null) => void>(() => {});
  const silenceCookAlarmRef = useRef<(fromDisplay: boolean) => void>(() => {});
  const scanStopRef = useRef<{ stop: () => void } | null>(null);
  const scanListenerRef = useRef<((ev: any) => void) | null>(null);
  const selectedScanKeyRef = useRef<string | null>(null);

  const bleDeviceRef = useRef<any>(null);
  const bleCharRef = useRef<any>(null);
  const bleUartTxCharRef = useRef<any>(null);
  const bleStatusListenerRef = useRef<((ev: any) => void) | null>(null);
  const bleUartTxListenerRef = useRef<((ev: any) => void) | null>(null);
  const lastSampleAtRef = useRef<number>(0);
  const webReconnectInFlightRef = useRef<boolean>(false);
  const blePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const gattBusyRef = useRef(false);
  const gattBackoffUntilRef = useRef(0);
  const lastNotifyAtRef = useRef<number>(0);
  const advAbortRef = useRef<AbortController | null>(null);
  const disconnectHandlerRef = useRef<(() => void) | null>(null);
  const attachedDeviceRef = useRef<any>(null);
  const samplesRef = useRef<LiveProbeSample[]>(samples);
  const manualDisconnectRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const streamAbortRef = useRef(false);
  const streamLastRefreshRef = useRef(0);
  const [streamRestartKey, setStreamRestartKey] = useState(0);
  const lastRelayAtRef = useRef(0);
  const connectToDeviceRef = useRef<((device: any) => Promise<void>) | null>(null);
  const bleDiagRef = useRef<Array<{ ts: string; level: 'info' | 'warn' | 'error'; op: string; detail: string }>>([]);
  const [diagCount, setDiagCount] = useState(0);
  const [showDiag, setShowDiag] = useState(false);
  const [showLiveRate, setShowLiveRate] = useState(false);
  const pushBleDiag = useCallback(
    (level: 'info' | 'warn' | 'error', op: string, detail: string) => {
      const entry = { ts: new Date().toISOString(), level, op, detail };
      const arr = bleDiagRef.current;
      arr.push(entry);
      if (arr.length > 200) arr.splice(0, arr.length - 200);
      (window as any).__combustionBleDiag = arr;
      setDiagCount(arr.length);
    },
    []
  );
  const sessionStartRef = useRef<number | null>(null);
  const relayEnabledRef = useRef(relayEnabled);
  const targetCRef = useRef<number | null>(null);
  const targetInputFocusedRef = useRef(false);
  const lastProbeSetpointRef = useRef<number | null>(null);
  const lastLoadedRecipeIdRef = useRef<string>('');
  const lastPushedRecipeIdRef = useRef<string>('');
  const connectionKindRef = useRef<'probe' | 'meatnet'>('probe');
  const connectedProbeSerialRef = useRef<string | null>(null);
  const [connectedProbeSerial, setConnectedProbeSerial] = useState<string | null>(null);
  const sendUartCommandsRef = useRef<((frames: Uint8Array[], successLabel: string) => Promise<boolean>) | null>(null);

  const buildPredictionFrame = (targetTempC: number, mode: 0 | 1 | 2): Uint8Array => {
    if (connectionKindRef.current === 'meatnet' && connectedProbeSerialRef.current) {
      return buildMeatNetSetPredictionCommand(connectedProbeSerialRef.current, targetTempC, mode);
    }
    return buildSetPredictionCommand(targetTempC, mode);
  };
  const buildFoodSafeFrame = (productId: number): Uint8Array => {
    if (connectionKindRef.current === 'meatnet' && connectedProbeSerialRef.current) {
      return buildMeatNetConfigureFoodSafeCommand(connectedProbeSerialRef.current, productId);
    }
    return buildConfigureFoodSafeCommand(productId);
  };
  const buildResetFoodSafeFrame = (): Uint8Array => {
    if (connectionKindRef.current === 'meatnet' && connectedProbeSerialRef.current) {
      return buildMeatNetResetFoodSafeCommand(connectedProbeSerialRef.current);
    }
    return buildResetFoodSafeCommand();
  };
  const selectedRecipeRef = useRef<Recipe | null>(selectedRecipe);
  const safeCookProductRef = useRef<number>(safeCookProduct);

  const nativeBleDisconnectRef = useRef<(() => void) | null>(null);
  const bleSupported = useMemo(() => isWebBluetoothSupported() || isNativeAndroidBleAvailable(), []);
  const latest = samples[samples.length - 1] ?? null;

  useEffect(() => {
    samplesRef.current = samples;
  }, [samples]);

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

  useEffect(() => {
    selectedRecipeRef.current = selectedRecipe;
  }, [selectedRecipe]);

  useEffect(() => {
    safeCookProductRef.current = safeCookProduct;
  }, [safeCookProduct]);

  useEffect(() => {
    selectedScanKeyRef.current = selectedScanKey;
  }, [selectedScanKey]);

  // #3 Auto-suggest pull target when a recipe with a recognized protein is selected
  // Fall back to recipe-suggested target when no target is entered, no selectedRecipe is wired, and probe has no active setpoint
  useEffect(() => {
    if (selectedRecipe) return;
    if (latest?.prediction?.setpointC != null) return;
    if (suggestedTargetC == null || targetInput.trim() !== '') return;
    const val = tempUnit === 'f' ? Math.round((suggestedTargetC * 9) / 5 + 32) : suggestedTargetC;
    setTargetInput(String(val));
  }, [selectedRecipe, suggestedTargetC, tempUnit, targetInput, latest?.prediction?.setpointC]);

  // Auto-configure probe pull target and SafeCook preset when a recipe is selected from the dropdown
  // (or immediately upon GATT connect if the recipe was selected beforehand).
  useEffect(() => {
    if (!selectedRecipe?.id) {
      lastLoadedRecipeIdRef.current = '';
      lastPushedRecipeIdRef.current = '';
      return;
    }

    const resolvedTarget = resolveRecipeTargetTempC(selectedRecipe);
    const detectedSafeCook = detectRecipeSafeCookProduct(selectedRecipe);
    const isNewRecipe = selectedRecipe.id !== lastLoadedRecipeIdRef.current;

    if (isNewRecipe) {
      lastLoadedRecipeIdRef.current = selectedRecipe.id;
      lastPushedRecipeIdRef.current = '';

      if (resolvedTarget) {
        const displayVal =
          tempUnit === 'f'
            ? Math.round((resolvedTarget.tempC * 9) / 5 + 32)
            : Math.round(resolvedTarget.tempC * 10) / 10;
        setTargetInput(String(displayVal));
        setAlertFired(false);
        lastProbeSetpointRef.current = Math.round(resolvedTarget.tempC * 10) / 10;
      }
      if (detectedSafeCook != null) {
        setSafeCookProduct(detectedSafeCook);
      }
    }

    const isGattConnected =
      (isNativeAndroidBleAvailable() && gattState === 'connected') ||
      Boolean(bleDeviceRef.current?.gatt?.connected);
    const meatNetNeedsSerial =
      connectionKindRef.current === 'meatnet' && !connectedProbeSerialRef.current;

    const buildSummaryParts = (targetTempC: number | null, safeCookId: number | null): string[] => {
      const parts: string[] = [];
      if (targetTempC != null) {
        const label =
          isNewRecipe && resolvedTarget
            ? resolvedTarget.source === 'pull'
              ? 'Pull'
              : resolvedTarget.source === 'cook'
                ? 'Cook target'
                : 'Suggested pull'
            : 'Pull';
        parts.push(`${label} ${formatTemp(targetTempC, tempUnit)}`);
      }
      if (
        selectedRecipe.desired_cook_temp_c != null &&
        resolvedTarget?.source !== 'cook'
      ) {
        parts.push(`Cook target ${formatTemp(selectedRecipe.desired_cook_temp_c, tempUnit)}`);
      }
      if (safeCookId != null) {
        const safeCookLabel =
          SAFECOOK_SIMPLIFIED_PRODUCTS.find((p) => p.id === safeCookId)?.label ?? 'SafeCook';
        parts.push(`SafeCook: ${safeCookLabel}`);
      }
      return parts;
    };

    if (isGattConnected && !meatNetNeedsSerial && lastPushedRecipeIdRef.current !== selectedRecipe.id) {
      const effectiveTargetC = isNewRecipe
        ? resolvedTarget?.tempC ?? null
        : targetCRef.current != null && Number.isFinite(targetCRef.current) && targetCRef.current > 0
          ? targetCRef.current
          : resolvedTarget?.tempC ?? null;
      const effectiveSafeCook = isNewRecipe
        ? detectedSafeCook
        : safeCookProductRef.current > 0
          ? safeCookProductRef.current
          : detectedSafeCook;

      if (effectiveTargetC != null || effectiveSafeCook != null) {
        const frames: Uint8Array[] = [];
        if (effectiveTargetC != null) {
          const modeToSend: 1 | 2 = predictionMode === 2 ? 2 : 1;
          if (predictionMode === 0) setPredictionMode(1);
          lastProbeSetpointRef.current = Math.round(effectiveTargetC * 10) / 10;
          frames.push(buildPredictionFrame(effectiveTargetC, modeToSend));
        }
        if (effectiveSafeCook != null) {
          frames.push(buildFoodSafeFrame(effectiveSafeCook));
        }
        const parts = buildSummaryParts(effectiveTargetC, effectiveSafeCook);
        const summary = `Auto-configured probe: ${parts.join(' · ')}`;
        const recipeIdForPush = selectedRecipe.id;
        lastPushedRecipeIdRef.current = recipeIdForPush;
        const promise = sendUartCommandsRef.current?.(frames, summary);
        if (promise && typeof promise.then === 'function') {
          promise.then((ok) => {
            if (!ok && lastPushedRecipeIdRef.current === recipeIdForPush) {
              lastPushedRecipeIdRef.current = '';
            }
          });
        }
      }
    } else if (isNewRecipe) {
      const parts = buildSummaryParts(resolvedTarget?.tempC ?? null, detectedSafeCook);
      if (parts.length > 0) {
        setConfigStatus(`Loaded from recipe: ${parts.join(' · ')} (will auto-set when probe connects)`);
      }
    }
  }, [selectedRecipe, tempUnit, gattState, predictionMode, connectedProbeSerial]);

  // Sync the displayed PULL temp from the probe's active prediction setpoint when it changes
  useEffect(() => {
    const sp = latest?.prediction?.setpointC;
    if (sp == null || !Number.isFinite(sp) || sp <= 0) return;
    if (targetInputFocusedRef.current) return;
    if (sendingConfig) return;
    if (lastLoadedRecipeIdRef.current !== '' && lastPushedRecipeIdRef.current !== lastLoadedRecipeIdRef.current) {
      return;
    }
    const roundedC = Math.round(sp * 10) / 10;
    if (lastProbeSetpointRef.current === roundedC) return;
    lastProbeSetpointRef.current = roundedC;
    const displayVal = tempUnit === 'f' ? Math.round((roundedC * 9) / 5 + 32) : Math.round(roundedC * 10) / 10;
    setTargetInput(String(displayVal));
    setAlertFired(false);
  }, [latest?.prediction?.setpointC, tempUnit, sendingConfig]);

  // #2 Live rest timer tick once the user marks the cook as pulled
  useEffect(() => {
    pullTempCRef.current = pullTempC;
  }, [pullTempC]);

  useEffect(() => {
    alertFiredRef.current = alertFired;
  }, [alertFired]);

  const stopWebAudioAlarm = () => {
    const osc = activeAlarmOscRef.current;
    if (osc) {
      try {
        osc.stop();
      } catch {}
      activeAlarmOscRef.current = null;
    }
  };

  const silenceCookAlarm = (fromDisplay: boolean) => {
    stopWebAudioAlarm();
    muteNativeCookAlarm();
    if (fromDisplay) {
      setStatus('Alarm dismissed from Display');
    }
  };
  silenceCookAlarmRef.current = silenceCookAlarm;

  const markCookPulled = (explicitCoreC?: number | null) => {
    const effectivePull =
      pullTempCRef.current ??
      explicitCoreC ??
      lastSampleRef.current?.coreC ??
      samplesRef.current[samplesRef.current.length - 1]?.coreC ??
      null;
    if (effectivePull != null && Number.isFinite(effectivePull)) {
      pullTempCRef.current = effectivePull;
      setPullTempC(effectivePull);
    }
    setRestStartedAt((prev) => prev ?? Date.now());
    setRestElapsedSec(0);
    stopWebAudioAlarm();
    muteNativeCookAlarm();
    if (isNativeAndroidBleAvailable()) {
      const latestSample = lastSampleRef.current ?? samplesRef.current[samplesRef.current.length - 1];
      const curRecipe = selectedRecipeRef.current;
      const curSafeCookId = safeCookProductRef.current;
      const curSafeCookLabel =
        curSafeCookId > 0
          ? (SAFECOOK_SIMPLIFIED_PRODUCTS.find((p) => p.id === curSafeCookId)?.label ?? null)
          : null;
      const targetC =
        targetCRef.current != null && Number.isFinite(targetCRef.current) && targetCRef.current > 0
          ? targetCRef.current
          : latestSample?.prediction?.setpointC ?? null;
      updateNativeLiveCook({
        title: curRecipe?.title || latestSample?.probeId || 'Live Combustion Cook',
        coreC: latestSample?.coreC ?? effectivePull,
        surfaceC: latestSample?.surfaceC ?? null,
        ambientC: latestSample?.ambientC ?? null,
        targetC,
        desiredCookC: curRecipe?.desired_cook_temp_c ?? null,
        safeCookLabel: curSafeCookLabel,
        startC: samplesRef.current[0]?.coreC ?? effectivePull,
        etaSeconds: -1,
        stage: 'Resting',
      });
    }
  };
  markCookPulledRef.current = markCookPulled;

  useEffect(() => {
    if (restStartedAt == null) return;
    const timer = setInterval(() => {
      setRestElapsedSec(Math.max(0, Math.floor((Date.now() - restStartedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [restStartedAt]);

  // Trigger notification + chime once when core reaches target pull temperature
  useEffect(() => {
    if (!latest || targetC == null || alertFired) return;
    if (latest.coreC >= targetC) {
      setAlertFired(true);
      const alertText = `Probe reached ${formatTemp(latest.coreC, tempUnit)}`;
      if (hasNativeCookAlarmSupport()) {
        triggerNativeCookAlarm('Target Temp Reached', alertText);
      } else {
        showTimerNotification(alertText);
        triggerNativeHaptic(200);
        try {
          const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
          const osc = ctx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(880, ctx.currentTime);
          osc.connect(ctx.destination);
          activeAlarmOscRef.current = osc;
          osc.start();
          setTimeout(() => {
            try {
              osc.stop();
            } catch {}
            if (activeAlarmOscRef.current === osc) activeAlarmOscRef.current = null;
          }, 600);
        } catch {}
      }
    }
  }, [latest, targetC, alertFired, tempUnit]);

  const stopLeScan = () => {
    try {
      scanStopRef.current?.stop?.();
    } catch {}
    scanStopRef.current = null;
    if (scanListenerRef.current) {
      try {
        (navigator as any).bluetooth?.removeEventListener('advertisementreceived', scanListenerRef.current);
      } catch {}
      scanListenerRef.current = null;
    }
    setScanning(false);
  };

  const cleanupBle = () => {
    if (nativeBleDisconnectRef.current) {
      try {
        nativeBleDisconnectRef.current();
      } catch {}
      nativeBleDisconnectRef.current = null;
    }
    stopNativeLiveCook();
    setNativeKeepScreenOn(false);
    stopLeScan();
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (blePollRef.current) {
      clearInterval(blePollRef.current);
      blePollRef.current = null;
    }
    try {
      advAbortRef.current?.abort();
    } catch {}
    advAbortRef.current = null;
    try {
      if (bleCharRef.current && bleStatusListenerRef.current) {
        bleCharRef.current.removeEventListener?.('characteristicvaluechanged', bleStatusListenerRef.current);
      }
      bleCharRef.current?.stopNotifications?.();
    } catch {}
    try {
      if (bleUartTxCharRef.current && bleUartTxListenerRef.current) {
        bleUartTxCharRef.current.removeEventListener?.('characteristicvaluechanged', bleUartTxListenerRef.current);
      }
      bleUartTxCharRef.current?.stopNotifications?.();
    } catch {}
    try {
      bleDeviceRef.current?.gatt?.disconnect?.();
    } catch {}
    bleStatusListenerRef.current = null;
    bleUartTxListenerRef.current = null;
    bleUartTxCharRef.current = null;
    bleCharRef.current = null;
    bleDeviceRef.current = null;
    lastSampleAtRef.current = 0;
    webReconnectInFlightRef.current = false;
    gattBusyRef.current = false;
    connectionKindRef.current = 'probe';
    connectedProbeSerialRef.current = null;
    setConnectedProbeSerial(null);
    setGattState('disconnected');
  };

  const autoAttachAttemptedRef = useRef(false);
  // Look up previously paired probe via navigator.bluetooth.getDevices() (no picker needed)
  useEffect(() => {
    const nav = navigator as any;
    if (!bleSupported || typeof nav.bluetooth?.getDevices !== 'function') return;
    let active = true;
    const savedId = localStorage.getItem(LAST_PROBE_ID_KEY);
    const knownIds = new Set(getKnownCombustionDeviceIds(LAST_PROBE_ID_KEY));
    nav.bluetooth
      .getDevices()
      .then((devices: any[]) => {
        if (!active || !Array.isArray(devices) || devices.length === 0) return;
        // Prefer the last used Combustion device, or fall back to any other remembered paired device
        const match =
          (savedId ? devices.find((d) => d.id === savedId) : null) ??
          devices.find((d) => d?.id && knownIds.has(d.id) && d.gatt?.connected) ??
          devices.find((d) => d?.id && knownIds.has(d.id)) ??
          null;
        if (!match) return;
        setRememberedDevice(match);
        // If Chrome already holds an active GATT connection to this probe (e.g. after reload
        // or returning from another tab), re-attach listeners & polling immediately so the UI
        // never sits frozen showing "Disconnected".
        if (
          match.gatt?.connected &&
          !bleDeviceRef.current &&
          !manualDisconnectRef.current &&
          !autoAttachAttemptedRef.current
        ) {
          autoAttachAttemptedRef.current = true;
          pushBleDiag('info', 'auto-attach', `re-attaching active GATT session (${match.name || 'probe'})`);
          connectToDeviceRef.current?.(match).catch((e: any) => {
            pushBleDiag('warn', 'auto-attach', `failed: ${e?.message || e}`);
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [bleSupported, pushBleDiag]);

  // Disconnect cleanly on unmount
  useEffect(() => {
    return () => {
      manualDisconnectRef.current = true;
      streamAbortRef.current = true;
      lastPushedRecipeIdRef.current = '';
      cleanupBle();
    };
  }, []);

  // Update browser tab title with live core temp so you can glance from any tab
  useEffect(() => {
    const baseTitle = 'RustRecipes';
    if (source !== 'idle' && samples.length > 0) {
      const cur = samples[samples.length - 1];
      document.title = `${formatTemp(cur.coreC, tempUnit)} · Core — ${baseTitle}`;
    } else if (document.title.includes('· Core —')) {
      document.title = baseTitle;
    }
    return () => {
      if (document.title.includes('· Core —')) {
        document.title = baseTitle;
      }
    };
  }, [source, samples, tempUnit]);

  const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

  // Sync local tempUnit when parent prop changes
  useEffect(() => {
    setTempUnit(tempUnitProp);
  }, [tempUnitProp]);

  // Keep selectedStreamProbeIdRef in sync
  useEffect(() => {
    selectedStreamProbeIdRef.current = selectedStreamProbeId;
  }, [selectedStreamProbeId]);

  // Keep screen awake while actively connected (prevents phone BLE relay from sleeping)
  useEffect(() => {
    if (source === 'idle') {
      if (wakeLockRef.current) {
        wakeLockRef.current.release?.().catch(() => {});
        wakeLockRef.current = null;
      }
      return;
    }
    const acquire = async () => {
      try {
        const wl = (navigator as any).wakeLock;
        if (wl && typeof wl.request === 'function' && document.visibilityState === 'visible') {
          wakeLockRef.current = await wl.request('screen');
        }
      } catch {
        // Ignore if unsupported or battery saver blocks Wake Lock
      }
    };
    acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        acquire();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (wakeLockRef.current) {
        wakeLockRef.current.release?.().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [source]);

  // Tick every 2s when connected to power stale-reading warning
  useEffect(() => {
    if (source === 'idle' && !lastUpdatedAt) return;
    const id = setInterval(() => setNowTs(Date.now()), 2000);
    return () => clearInterval(id);
  }, [source, lastUpdatedAt]);

  // Persist active cook session to sessionStorage (survives accidental pull-to-refresh)
  useEffect(() => {
    if (samples.length === 0 && !pullTempC) return;
    try {
      sessionStorage.setItem(
        LIVE_SESSION_KEY,
        JSON.stringify({
          samples: samples.slice(-1200),
          targetInput,
          pullTempC,
          restStartedAt,
        })
      );
    } catch {
      // Ignore quota errors
    }
  }, [samples, targetInput, pullTempC, restStartedAt]);

  // Poll /api/v1/combustion/live with server-side Notify long-poll when in 'stream' mode
  useEffect(() => {
    if (source !== 'stream') return;
    streamAbortRef.current = false;
    let seq = 0;
    let firstFetch = true;
    let lastSeenTs = 0;
    let lastProbeKey: string | null = null;

    const loop = async () => {
      while (!streamAbortRef.current) {
        try {
          const wanted = selectedStreamProbeIdRef.current;
          const switchingProbe = lastProbeKey != null && wanted != null && wanted !== lastProbeKey;
          if (switchingProbe) {
            lastSeenTs = 0;
          }
          const res = await api.getCombustionLive({
            since: seq,
            wait: firstFetch ? 0 : 12,
            after_ts: !firstFetch && !switchingProbe && lastSeenTs > 0 ? lastSeenTs : undefined,
          });
          const wasFirst = firstFetch;
          firstFetch = false;
          if (streamAbortRef.current) break;
          seq = res.seq;
          setStreamProbes(
            res.probes.map((p) => ({
              probe_id: p.probe_id,
              recipe_id: p.recipe_id ?? null,
              count: p.readings.length,
            }))
          );
          const probe =
            (wanted ? res.probes.find((p) => p.probe_id === wanted) : null) ||
            res.probes.find((p) => p.recipe_id === recipeId) ||
            res.probes[0];
          if (probe) {
            if (!wanted && res.probes.length > 1) {
              setSelectedStreamProbeId(probe.probe_id);
            }
            const probeSwitched = lastProbeKey != null && lastProbeKey !== probe.probe_id;
            const serverStartMs =
              probe.started_at_sec && probe.started_at_sec > 1e9
                ? probe.started_at_sec * 1000
                : null;
            const firstReadingMs =
              probe.readings.length > 0 && probe.readings[0].timestamp_sec > 1e9
                ? probe.readings[0].timestamp_sec * 1000
                : null;
            const trueStartMs = serverStartMs ?? firstReadingMs;
            if (trueStartMs != null) {
              sessionStartRef.current = trueStartMs;
            }
            const mapped: LiveProbeSample[] = probe.readings.map((r) => ({
              timestampSec: r.timestamp_sec,
              coreC: r.core_c,
              surfaceC: r.surface_c,
              ambientC: r.ambient_c,
              targetC: r.target_c,
              probeId: r.probe_id,
              batteryOk: r.battery_ok ?? undefined,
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
            }));
            if (mapped.length > 0) {
              lastProbeKey = probe.probe_id;
              lastSeenTs = Math.max(lastSeenTs, mapped[mapped.length - 1].timestampSec);
              if (wasFirst || probeSwitched) {
                setSamples(mapped);
                setPacketCount(mapped.length);
              } else {
                setSamples((prev) => {
                  const next = [...prev, ...mapped];
                  next.sort((a, b) => a.timestampSec - b.timestampSec);
                  const sliced = next.slice(-3600);
                  setPacketCount(sliced.length);
                  return sliced;
                });
              }
              setLastUpdatedAt(Date.now());
            }
            setStatus(
              `Live stream: ${probe.probe_id} (${
                wasFirst || probeSwitched ? mapped.length : Math.max(samplesRef.current.length + mapped.length, mapped.length)
              } pts)`
            );
          } else {
            lastSeenTs = 0;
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
  }, [source, recipeId, streamRestartKey]);

  // Automatically reconnect the live stream if readings go stale (>=25s)
  useEffect(() => {
    if (source !== 'stream' || lastUpdatedAt == null) return;
    if (nowTs - lastUpdatedAt < 25_000) return;
    if (nowTs - streamLastRefreshRef.current < 25_000) return;
    streamLastRefreshRef.current = nowTs;
    setStatus('Stream stale — reconnecting…');
    setStreamRestartKey((k) => k + 1);
  }, [source, lastUpdatedAt, nowTs]);

  const recordSample = (decoded: LiveProbeSample) => {
    lastSampleAtRef.current = Date.now();
    if (sessionStartRef.current == null) {
      sessionStartRef.current = decoded.timestampSec * 1000;
    }
    const prevLast = lastSampleRef.current ?? samples[samples.length - 1] ?? null;
    const timeGap = Boolean(prevLast && decoded.timestampSec - prevLast.timestampSec >= 20);
    const seqGap = Boolean(
      prevLast &&
        typeof decoded.seq === 'number' &&
        typeof prevLast.seq === 'number' &&
        decoded.seq - prevLast.seq > 5
    );
    const shouldAutoSync = timeGap || seqGap;
    lastSampleRef.current = decoded;

    setSamples((prev) => {
      const last = prev[prev.length - 1];
      // Carry forward last known surface/ambient/raw sensors/prediction so interleaved
      // Instant Read or minimal BLE packets never make readout cards flash blank.
      const merged: LiveProbeSample = {
        ...decoded,
        surfaceC: decoded.surfaceC != null ? decoded.surfaceC : last?.surfaceC ?? null,
        ambientC: decoded.ambientC != null ? decoded.ambientC : last?.ambientC ?? null,
        rawSensorsC:
          decoded.rawSensorsC && decoded.rawSensorsC.length >= 8
            ? decoded.rawSensorsC
            : last?.rawSensorsC && last.rawSensorsC.length >= 8
              ? last.rawSensorsC
              : decoded.rawSensorsC ?? null,
        prediction: (() => {
          const cur = decoded.prediction;
          const prevPred = last?.prediction;
          if (!cur) return prevPred ?? null;
          // Never let an interleaved Instant Read frame overwrite a real cook prediction state.
          if (cur.stateLabel === 'Instant Read' && prevPred && prevPred.stateLabel !== 'Instant Read') {
            return prevPred;
          }
          if (cur.secondsRemaining != null) return cur;
          if (prevPred?.secondsRemaining != null && cur.stateLabel === 'Instant Read') {
            return prevPred;
          }
          return cur;
        })(),
        foodSafe: decoded.foodSafe ?? last?.foodSafe ?? null,
        batteryOk: decoded.batteryOk ?? last?.batteryOk,
        overheatingSensors:
          decoded.overheatingSensors && decoded.overheatingSensors.length > 0
            ? decoded.overheatingSensors
            : decoded.overheatingSensors ?? last?.overheatingSensors ?? [],
        probeColor: decoded.probeColor ?? last?.probeColor,
        probeNumber: decoded.probeNumber ?? last?.probeNumber,
        probeError: decoded.probeError ?? last?.probeError,
        sessionId: decoded.sessionId ?? last?.sessionId ?? null,
        samplePeriodMs: decoded.samplePeriodMs ?? last?.samplePeriodMs ?? null,
      };
      return [...prev.slice(-3599), merged];
    });
    setLastUpdatedAt(Date.now());
    setPacketCount((c) => c + 1);

    // Detect remote alarm dismissal / prediction clear from Combustion Display
    const highLowCleared =
      prevHighLowAlarmingRef.current && decoded.anyHighLowAlarming === false;
    const predClearedWhileAlerting =
      prevPredictionModeRef.current !== 0 &&
      decoded.prediction?.mode === 0 &&
      alertFiredRef.current;
    if (decoded.anyHighLowAlarming != null) {
      prevHighLowAlarmingRef.current = decoded.anyHighLowAlarming;
    }
    if (decoded.prediction != null) {
      prevPredictionModeRef.current = decoded.prediction.mode;
    }
    if (highLowCleared || predClearedWhileAlerting) {
      silenceCookAlarmRef.current(true);
    }

    // Feed Android 16+ Live Updates pill & background foreground service when running inside the native APK
    if (isNativeAndroidBleAvailable()) {
      const targetC =
        targetCRef.current != null && Number.isFinite(targetCRef.current) && targetCRef.current > 0
          ? targetCRef.current
          : decoded.prediction?.setpointC ?? null;
      const startC = samplesRef.current[0]?.coreC ?? decoded.coreC;
      const curRecipe = selectedRecipeRef.current;
      const curSafeCookId = safeCookProductRef.current;
      const curSafeCookLabel =
        curSafeCookId > 0
          ? (SAFECOOK_SIMPLIFIED_PRODUCTS.find((p) => p.id === curSafeCookId)?.label ?? null)
          : null;
      const isResting = pullTempCRef.current != null;
      updateNativeLiveCook({
        title: curRecipe?.title || decoded.probeId || 'Live Combustion Cook',
        coreC: decoded.coreC,
        surfaceC: decoded.surfaceC ?? lastSampleRef.current?.surfaceC ?? null,
        ambientC: decoded.ambientC ?? lastSampleRef.current?.ambientC ?? null,
        targetC,
        desiredCookC: curRecipe?.desired_cook_temp_c ?? null,
        safeCookLabel: curSafeCookLabel,
        startC,
        etaSeconds: isResting ? -1 : decoded.prediction?.secondsRemaining ?? -1,
        stage: isResting ? 'Resting' : decoded.prediction?.stateLabel || 'Cooking',
      });
    }

    // Automatically catch up missing historic logs over GATT after a gap (>=20s or >5 seq records)
    if (
      shouldAutoSync &&
      bleDeviceRef.current?.gatt?.connected &&
      !syncingLogsRef.current &&
      Date.now() - lastAutoSyncAtRef.current >= 30_000
    ) {
      if (autoSyncTimerRef.current) clearTimeout(autoSyncTimerRef.current);
      autoSyncTimerRef.current = setTimeout(() => {
        if (!syncingLogsRef.current && !gattBusyRef.current && bleDeviceRef.current?.gatt?.connected) {
          lastAutoSyncAtRef.current = Date.now();
          setStatus('Gap detected — catching up historic logs…');
          handleSyncProbeLogs().catch(() => {});
        }
      }, 1000);
    }

    // Phone-as-proxy relay: push throttled readings (~1/sec) to /api/v1/combustion/live
    if (relayEnabledRef.current) {
      const now = Date.now();
      if (now - lastRelayAtRef.current >= 1000) {
        lastRelayAtRef.current = now;
        const tsSec = decoded.timestampSec > 1e9 ? decoded.timestampSec : now / 1000;
        api
          .ingestCombustionLive({
            probe_id: decoded.probeId || 'phone-proxy',
            recipe_id: recipeId,
            core_c: decoded.coreC,
            surface_c: decoded.surfaceC,
            ambient_c: decoded.ambientC,
            target_c: targetCRef.current,
            battery_ok: decoded.batteryOk,
            prediction_seconds: decoded.prediction?.secondsRemaining ?? null,
            prediction_state: decoded.prediction?.stateLabel ?? null,
            prediction_setpoint_c: decoded.prediction?.setpointC ?? null,
            timestamp_sec: tsSec,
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
    let gotAnyPacket = false;
    let gotDecodedPacket = false;
    let advWatchTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!gotAnyPacket && !controller.signal.aborted) {
        setStatus(
          `No BLE broadcast yet from ${deviceName}. Make sure the probe is awake (out of charger), or open Settings → Connect via Bluetooth (GATT) on desktop.`
        );
      }
    }, 10000);
    controller.signal.addEventListener('abort', () => {
      if (advWatchTimer) {
        clearTimeout(advWatchTimer);
        advWatchTimer = null;
      }
    });

    device.addEventListener('advertisementreceived', (event: any) => {
      gotAnyPacket = true;
      if (advWatchTimer) {
        clearTimeout(advWatchTimer);
        advWatchTimer = null;
      }
      const mfgData: Map<number, DataView> | undefined = event.manufacturerData;
      const payload = mfgData?.get(COMBUSTION_COMPANY_ID);
      if (typeof event.rssi === 'number') setLastRssi(event.rssi);
      if (!payload) {
        setStatus(`Saw ${deviceName} broadcast without Combustion 0x09C7 data — try Settings → Connect via Bluetooth (GATT).`);
        return;
      }
      const info = identifyCombustionDevice(payload);
      // Accept both direct Probe (0x01) and MeatNet Repeater (0x02) repeated probe packets.
      // Skip Display (0x04), Booster (0x05), and Grill Gauge (0x03) node metadata packets.
      if (info.type !== 'probe' && info.type !== 'repeater') {
        if (!gotDecodedPacket) {
          setStatus(`Hearing ${info.label}${info.serial ? ` ${info.serial}` : ''} (${deviceName}) — waiting for probe/repeater packet…`);
        }
        return;
      }
      // Always display a stable "Probe" label so interleaved direct (0x01) and MeatNet Repeater (0x02) packets don't flicker.
      const label = info.serial ? `Probe ${info.serial}` : `Probe (${deviceName})`;
      const decoded = decodeCombustionStatusPayload(payload, label, true);
      if (decoded) {
        gotDecodedPacket = true;
        setStatus(`Receiving: ${label}`);
        setError(null);
        recordSample(decoded);
      } else if (!gotDecodedPacket) {
        setStatus(`${label} packet (${payload.byteLength}B: ${bytesToHex(payload).slice(0, 16)}…)`);
      }
    });
    await device.watchAdvertisements({ signal: controller.signal });
    setSource('ble-adv');
    setStatus(`Listening to BLE broadcasts: ${deviceName}…`);
    return true;
  };

  const detachBleCharListeners = () => {
    try {
      if (bleCharRef.current && bleStatusListenerRef.current) {
        bleCharRef.current.removeEventListener?.('characteristicvaluechanged', bleStatusListenerRef.current);
      }
    } catch {}
    try {
      if (bleUartTxCharRef.current && bleUartTxListenerRef.current) {
        bleUartTxCharRef.current.removeEventListener?.('characteristicvaluechanged', bleUartTxListenerRef.current);
      }
    } catch {}
    bleStatusListenerRef.current = null;
    bleUartTxListenerRef.current = null;
    bleUartTxCharRef.current = null;
  };

  const scheduleWebBleReconnectRef = useRef<((failedDevice: any, reason?: string) => void) | null>(null);
  const attemptBestSignalWebReconnectRef = useRef<((failedDevice: any, attempt: number) => Promise<void>) | null>(null);

  const attemptBestSignalWebReconnect = async (failedDevice: any, attempt: number) => {
    if (manualDisconnectRef.current || isNativeAndroidBleAvailable()) return;
    if (webReconnectInFlightRef.current) return;
    webReconnectInFlightRef.current = true;
    let targetDevice = failedDevice;
    try {
      const knownDevices = await getKnownWebBleDevices(
        [failedDevice, rememberedDevice].filter(Boolean),
        LAST_PROBE_ID_KEY
      );
      if (manualDisconnectRef.current) return;
      if (knownDevices.length > 1) {
        const picked = await pickBestWebBleDevice(knownDevices, {
          fallbackDevice: failedDevice,
          targetProbeSerial: connectedProbeSerialRef.current,
          scanWindowMs: 1500,
          onDiag: pushBleDiag,
        });
        if (manualDisconnectRef.current) return;
        if (picked.device) {
          targetDevice = picked.device;
          if (picked.roamed) {
            setStatus(
              `Switching to stronger ${picked.device.name || 'device'}${
                picked.rssi != null ? ` (${picked.rssi} dBm)` : ''
              }…`
            );
          }
        } else {
          targetDevice = pickFallbackReconnectDevice(knownDevices, failedDevice, attempt) ?? failedDevice;
        }
      }
      await connectToDevice(targetDevice, { isReconnect: true });
    } catch (err: any) {
      if (!manualDisconnectRef.current) {
        pushBleDiag('warn', 'web-reconnect-fail', `${targetDevice?.name || targetDevice?.id || 'device'}: ${err?.message || err}`);
        scheduleWebBleReconnectRef.current?.(targetDevice, err?.message || String(err));
      }
    } finally {
      webReconnectInFlightRef.current = false;
    }
  };
  attemptBestSignalWebReconnectRef.current = attemptBestSignalWebReconnect;

  const scheduleWebBleReconnect = (failedDevice: any, reason?: string) => {
    if (manualDisconnectRef.current || isNativeAndroidBleAvailable()) return;
    if (blePollRef.current) {
      clearInterval(blePollRef.current);
      blePollRef.current = null;
    }
    const maxAttempts = samplesRef.current.length > 0 ? 30 : 8;
    const attempt = reconnectAttemptsRef.current + 1;
    const name = failedDevice?.name || localStorage.getItem(LAST_PROBE_NAME_KEY) || 'combustion-ble';
    if (attempt > maxAttempts) {
      setGattState('disconnected');
      setStatus(`Disconnected from ${name} (auto-reconnect stopped after ${maxAttempts} tries)`);
      return;
    }
    reconnectAttemptsRef.current = attempt;
    const delayMs = Math.min(15_000, attempt === 1 ? 2000 : attempt * 2000);
    setGattState('reconnecting');
    setStatus(
      `Connection lost${reason ? ` (${reason})` : ''} — scanning for strongest device (${attempt}/${maxAttempts}) in ${delayMs / 1000}s…`
    );
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = setTimeout(() => {
      if (manualDisconnectRef.current) return;
      attemptBestSignalWebReconnectRef.current?.(failedDevice, attempt);
    }, delayMs);
  };
  scheduleWebBleReconnectRef.current = scheduleWebBleReconnect;

  useEffect(() => {
    if (typeof document === 'undefined' || isNativeAndroidBleAvailable()) return;
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (manualDisconnectRef.current || source !== 'ble') return;
      const ageMs = lastSampleAtRef.current > 0 ? Date.now() - lastSampleAtRef.current : Infinity;
      const dev = bleDeviceRef.current || rememberedDevice;
      if (!dev) return;
      if (bleDeviceRef.current?.gatt?.connected && connectionKindRef.current === 'probe' && bleCharRef.current && ageMs >= 4000) {
        if (!gattBusyRef.current && !syncingLogsRef.current) {
          gattBusyRef.current = true;
          bleCharRef.current
            .readValue()
            .then((val: DataView) => {
              const decoded = decodeCombustionStatusPayload(val, dev.name || 'combustion-ble', false);
              if (decoded) recordSample(decoded);
            })
            .catch(() => {})
            .finally(() => {
              gattBusyRef.current = false;
            });
        }
      } else if (!bleDeviceRef.current?.gatt?.connected || ageMs >= 15_000) {
        try {
          if (bleDeviceRef.current?.gatt?.connected) bleDeviceRef.current.gatt.disconnect();
        } catch {}
        attemptBestSignalWebReconnectRef.current?.(dev, 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [source, rememberedDevice]);

  const connectToDevice = async (device: any, connectOpts?: { isReconnect?: boolean }) => {
    const deviceName = device.name || localStorage.getItem(LAST_PROBE_NAME_KEY) || 'combustion-ble';

    // Stop any previous poll loop, reconnect timer, or passive advertisement watcher
    // so GATT and passive mode can never fight over the status line or radio.
    detachBleCharListeners();
    if (blePollRef.current) {
      clearInterval(blePollRef.current);
      blePollRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (advAbortRef.current) {
      try {
        advAbortRef.current.abort();
      } catch {}
      advAbortRef.current = null;
    }

    bleDeviceRef.current = device;
    setGattState('connecting');
    try {
      if (device.id) {
        localStorage.setItem(LAST_PROBE_ID_KEY, device.id);
        rememberCombustionDeviceId(device.id, LAST_PROBE_ID_KEY);
      }
      if (device.name) localStorage.setItem(LAST_PROBE_NAME_KEY, device.name);
      setRememberedDevice(device);
    } catch {}

    // Attach gattserverdisconnected only once per device to prevent duplicate reconnect storms
    if (attachedDeviceRef.current !== device) {
      if (attachedDeviceRef.current && disconnectHandlerRef.current) {
        try {
          attachedDeviceRef.current.removeEventListener('gattserverdisconnected', disconnectHandlerRef.current);
        } catch {}
      }
      const onDisconnect = () => {
        if (blePollRef.current) {
          clearInterval(blePollRef.current);
          blePollRef.current = null;
        }
        gattBusyRef.current = false;
        const name = device.name || localStorage.getItem(LAST_PROBE_NAME_KEY) || 'combustion-ble';
        if (manualDisconnectRef.current) {
          setGattState('disconnected');
          setStatus(`Disconnected from ${name}`);
          return;
        }
        scheduleWebBleReconnectRef.current?.(device);
      };
      device.addEventListener('gattserverdisconnected', onDisconnect);
      attachedDeviceRef.current = device;
      disconnectHandlerRef.current = onDisconnect;
    }

    const withTimeout = <T,>(promise: Promise<T>, ms: number, step: string): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${step} timed out after ${ms / 1000}s`)), ms);
        promise.then(
          (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          (err) => {
            clearTimeout(timer);
            reject(err);
          }
        );
      });

    // If user prefers Passive BLE (e.g. Android Chrome 159 GATT bug), skip GATT and go straight to watchAdvertisements()
    if (preferPassiveBle && !connectOpts?.isReconnect) {
      pushBleDiag('info', 'passive-preferred', `skipping GATT for ${deviceName}`);
      const started = await startAdvertisementFallback(device, deviceName).catch(() => false);
      if (started) {
        return;
      }
      pushBleDiag('warn', 'passive-preferred', 'passive mode unavailable — falling back to GATT');
    }

    // Try GATT connection first for reliable probe status or MeatNet UART notifications
    try {
      setStatus(`Connecting to ${deviceName}…`);
      const server = await withTimeout<any>(device.gatt.connect(), 8000, 'GATT connect');
      setStatus(`Discovering Combustion service on ${deviceName}…`);

      let probeService: any = null;
      try {
        probeService = await withTimeout<any>(
          server.getPrimaryService(COMBUSTION_SERVICE_UUID),
          5000,
          'Service discovery'
        );
      } catch {
        probeService = null;
      }

      const attachUartTx = async (forMeatNet: boolean): Promise<boolean> => {
        try {
          const uartService = await withTimeout<any>(
            server.getPrimaryService(COMBUSTION_UART_SERVICE_UUID),
            5000,
            'UART service discovery'
          );
          const txChar = await withTimeout<any>(
            uartService.getCharacteristic(COMBUSTION_UART_TX_CHAR_UUID),
            5000,
            'UART TX characteristic'
          );
          const onTxVal = (ev: any) => {
            const val: DataView | undefined = ev?.target?.value;
            if (!val || val.byteLength === 0) return;
            if (isSilenceAlarmsUartFrame(val)) {
              pushBleDiag('info', 'web-alarm-silenced', 'SILENCE_ALARMS (0x0C) received from Display');
              silenceCookAlarmRef.current(true);
            }
            if (forMeatNet) {
              const msgs = parseMeatNetUartMessages(val);
              for (const msg of msgs) {
                if (msg.kind === 'request' && msg.msgType === 0x45) {
                  const decoded = decodeMeatNetProbeStatusPayload(msg.payload, deviceName);
                  if (decoded) {
                    if (connectedProbeSerialRef.current !== decoded.serial) {
                      connectedProbeSerialRef.current = decoded.serial;
                      setConnectedProbeSerial(decoded.serial);
                    }
                    lastNotifyAtRef.current = Date.now();
                    setStatus(`Connected (MeatNet): ${deviceName}`);
                    setError(null);
                    recordSample(decoded.sample);
                  }
                }
              }
            }
          };
          txChar.addEventListener('characteristicvaluechanged', onTxVal);
          await withTimeout(txChar.startNotifications(), 8000, 'UART TX notifications');
          bleUartTxCharRef.current = txChar;
          bleUartTxListenerRef.current = onTxVal;
          pushBleDiag('info', 'web-uart-tx', `subscribed (${forMeatNet ? 'meatnet' : 'probe'})`);
          return true;
        } catch (uartErr: any) {
          pushBleDiag('warn', 'web-uart-tx', `unavailable: ${uartErr?.message || uartErr}`);
          if (forMeatNet) throw uartErr;
          return false;
        }
      };

      if (!probeService) {
        // MeatNet Booster / Display / Repeater node (UART-only GATT)
        connectionKindRef.current = 'meatnet';
        bleCharRef.current = null;
        setStatus(`Subscribing to MeatNet on ${deviceName}…`);
        await attachUartTx(true);
        reconnectAttemptsRef.current = 0;
        lastSampleAtRef.current = Date.now();
        lastNotifyAtRef.current = Date.now();
        setGattState('connected');
        setSource('ble');
        setStatus(`Connected (MeatNet): ${deviceName}`);

        blePollRef.current = setInterval(() => {
          if (!bleDeviceRef.current?.gatt?.connected) {
            if (blePollRef.current) {
              clearInterval(blePollRef.current);
              blePollRef.current = null;
            }
            return;
          }
          if (syncingLogsRef.current) return;
          if (lastSampleAtRef.current > 0 && Date.now() - lastSampleAtRef.current >= 24_000) {
            pushBleDiag('warn', 'web-stale-reconnect', `no MeatNet data for 24s on ${deviceName}`);
            try {
              bleDeviceRef.current.gatt.disconnect();
            } catch {}
            scheduleWebBleReconnectRef.current?.(bleDeviceRef.current, 'stale');
          }
        }, 4000);
        return;
      }

      connectionKindRef.current = 'probe';
      setStatus(`Getting probe characteristic…`);
      const characteristic = await withTimeout<any>(
        probeService.getCharacteristic(COMBUSTION_PROBE_STATUS_CHAR_UUID),
        8000,
        'Get characteristic'
      );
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

      const onStatusVal = (ev: any) => {
        handleValue(ev.target?.value, true);
      };
      characteristic.addEventListener('characteristicvaluechanged', onStatusVal);
      bleStatusListenerRef.current = onStatusVal;

      // Enable notifications FIRST (most reliable order on Android Chrome / Web Bluetooth).
      lastNotifyAtRef.current = 0;
      setStatus(`Enabling live notifications…`);
      let notifyErrMsg: string | null = null;
      let notifyTimedOutOrBusy = false;
      gattBusyRef.current = true;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const t0 = Date.now();
          try {
            await withTimeout(characteristic.startNotifications(), 10000, 'Start notifications');
            pushBleDiag('info', 'start-notifications', `ok in ${Date.now() - t0}ms (attempt ${attempt + 1})`);
            notifyErrMsg = null;
            break;
          } catch (ne: any) {
            const msg = String(ne?.message || ne);
            notifyErrMsg = msg;
            pushBleDiag('warn', 'start-notifications', `fail in ${Date.now() - t0}ms (attempt ${attempt + 1}): ${msg}`);
            // Never pile a second GATT op on top of a timed-out or in-progress native op on Android Chrome!
            if (/timed out|in progress|busy/i.test(msg)) {
              notifyTimedOutOrBusy = true;
              gattBackoffUntilRef.current = Date.now() + 6000;
              break;
            }
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 600));
            }
          }
        }
      } finally {
        gattBusyRef.current = false;
      }

      // Brief settle pause before initial read so the BLE stack releases the CCCD write cleanly
      await new Promise((r) => setTimeout(r, 200));

      // If startNotifications() timed out on Android Chrome, the native GATT queue is
      // wedged — starting a poll loop on top only triggers endless "GATT operation already
      // in progress" errors. Disconnecting cleanly lets the user/auto-reconnect recover.
      if (notifyTimedOutOrBusy) {
        pushBleDiag('warn', 'gatt-reset', 'disconnecting wedged GATT session after notification timeout');
        try {
          if (device.gatt?.connected) device.gatt.disconnect();
        } catch {}
        throw new Error(
          `Probe GATT notifications timed out (${notifyErrMsg}). Close the Combustion app if it is connected, then tap Bluetooth again.`
        );
      }
      let readErrMsg: string | null = null;
      if (Date.now() - lastNotifyAtRef.current > 500) {
        setStatus(`Reading initial temps from ${deviceName}…`);
        gattBusyRef.current = true;
        const t0 = Date.now();
        try {
          const initial: DataView = await withTimeout<DataView>(
            characteristic.readValue(),
            6000,
            'Initial read'
          );
          pushBleDiag('info', 'initial-read', `ok in ${Date.now() - t0}ms`);
          handleValue(initial, false);
        } catch (e: any) {
          readErrMsg = e?.message || String(e);
          pushBleDiag('warn', 'initial-read', `fail in ${Date.now() - t0}ms: ${readErrMsg}`);
          if (/timed out|in progress|busy/i.test(readErrMsg || '')) {
            gattBackoffUntilRef.current = Date.now() + 6000;
          }
        } finally {
          gattBusyRef.current = false;
        }
      }
      reconnectAttemptsRef.current = 0;
      lastSampleAtRef.current = Date.now();
      setGattState('connected');
      setSource('ble');

      // Best-effort UART TX subscription so Display SILENCE_ALARMS (0x0C) also silences phone/browser alarm
      if (!notifyErrMsg && !gattBusyRef.current && server.connected) {
        gattBusyRef.current = true;
        try {
          await attachUartTx(false);
        } finally {
          gattBusyRef.current = false;
        }
      }

      // Best-effort sequential read of Device Information Service (0x180A) only when notifications succeeded
      if (!notifyErrMsg && !gattBusyRef.current && server.connected) {
        gattBusyRef.current = true;
        try {
          const infoSvc = await withTimeout<any>(
            server.getPrimaryService(COMBUSTION_DEVICE_INFO_SERVICE_UUID),
            3000,
            'Device Info service'
          );
          const dec = new TextDecoder();
          const readSeq = async (uuid: number): Promise<string | undefined> => {
            try {
              const ch = await infoSvc.getCharacteristic(uuid);
              const v: DataView = await withTimeout<DataView>(ch.readValue(), 2500, 'Device Info read');
              return dec.decode(v).replace(/\0/g, '').trim() || undefined;
            } catch {
              return undefined;
            }
          };
          const serial = await readSeq(COMBUSTION_SERIAL_CHAR_UUID);
          const hwRev = await readSeq(COMBUSTION_HW_REV_CHAR_UUID);
          const fwRev = await readSeq(COMBUSTION_FW_REV_CHAR_UUID);
          if (serial || hwRev || fwRev) {
            setDeviceInfo({ serial, hwRev, fwRev });
          }
        } catch {
          // Optional service — ignore if absent or unsupported
        } finally {
          gattBusyRef.current = false;
        }
      }

      if (notifyErrMsg) {
        setStatus(`Connected: ${deviceName} (polling)`);
      } else if (readErrMsg) {
        setStatus(`Connected: ${deviceName} — waiting for reading…`);
      }

      // Polling fallback: faster cadence (2.5s) if notifications didn't start, otherwise 3.5s safety net
      const pollIntervalMs = notifyErrMsg ? 2500 : 3500;
      blePollRef.current = setInterval(async () => {
        if (!bleDeviceRef.current?.gatt?.connected) {
          if (blePollRef.current) {
            clearInterval(blePollRef.current);
            blePollRef.current = null;
          }
          return;
        }
        if (gattBusyRef.current || syncingLogsRef.current) return;
        if (lastSampleAtRef.current > 0 && Date.now() - lastSampleAtRef.current >= 24_000) {
          pushBleDiag('warn', 'web-stale-reconnect', `no probe data for 24s on ${deviceName}`);
          try {
            bleDeviceRef.current.gatt.disconnect();
          } catch {}
          scheduleWebBleReconnectRef.current?.(bleDeviceRef.current, 'stale');
          return;
        }
        if (Date.now() < gattBackoffUntilRef.current) return;
        if (Date.now() - lastNotifyAtRef.current < 4000) return;
        gattBusyRef.current = true;
        try {
          const val: DataView = await withTimeout<DataView>(
            characteristic.readValue(),
            4000,
            'Poll read'
          );
          handleValue(val, false);
        } catch (pollErr: any) {
          const msg = String(pollErr?.message || 'busy');
          if (/in progress|busy/i.test(msg)) {
            // Back off 6s so Chrome's internal GATT queue can drain cleanly
            gattBackoffUntilRef.current = Date.now() + 6000;
            pushBleDiag('warn', 'poll-backoff', `Backoff 6s (${msg})`);
          } else {
            pushBleDiag('warn', 'poll-error', msg);
            setStatus(`Connected: ${deviceName} — waiting for probe (${msg})`);
          }
        } finally {
          gattBusyRef.current = false;
        }
      }, pollIntervalMs);

      // Automatically catch up historic logs right after reconnecting if we already have prior cook data
      const prevSample = lastSampleRef.current;
      const hasPriorGap =
        samplesRef.current.length > 0 &&
        prevSample != null &&
        Date.now() - (lastUpdatedAt ?? 0) >= 20_000;
      if (hasPriorGap && !syncingLogsRef.current) {
        if (autoSyncTimerRef.current) clearTimeout(autoSyncTimerRef.current);
        autoSyncTimerRef.current = setTimeout(() => {
          if (!syncingLogsRef.current && !gattBusyRef.current && bleDeviceRef.current?.gatt?.connected) {
            lastAutoSyncAtRef.current = Date.now();
            setStatus('Reconnected — catching up historic logs…');
            handleSyncProbeLogs().catch(() => {});
          }
        }, 1200);
      }
    } catch (gattErr: any) {
      pushBleDiag('warn', 'gatt-connect', `failed: ${gattErr?.message || gattErr}`);
      if (blePollRef.current) {
        clearInterval(blePollRef.current);
        blePollRef.current = null;
      }
      // During auto-reconnect, throw back to the roaming scheduler instead of downgrading to passive mode
      if (connectOpts?.isReconnect) {
        throw gattErr;
      }
      // Only fall back to passive BLE advertisements if GATT is NOT currently connected
      if (device?.gatt?.connected) {
        setGattState('connected');
        setSource('ble');
        setStatus(`Connected: ${deviceName} — waiting for reading`);
        return;
      }
      const fellBack = await startAdvertisementFallback(device, deviceName).catch(() => false);
      pushBleDiag(fellBack ? 'warn' : 'error', 'passive-fallback', fellBack ? `fell back to passive BLE for ${deviceName}` : 'passive fallback unavailable');
      if (!fellBack) {
        throw new Error(
          `Paired with "${deviceName}", but GATT failed: ${gattErr?.message || gattErr}. Note: enable chrome://flags/#enable-experimental-web-platform-features for passive advertisement mode.`
        );
      }
    }
  };
  connectToDeviceRef.current = connectToDevice;

  const handleReconnectBle = async () => {
    if (!rememberedDevice) return;
    manualDisconnectRef.current = false;
    reconnectAttemptsRef.current = 0;
    setError(null);
    setRelayError(null);
    requestTimerNotificationPermission();
    cleanupBle();
    // Preserve active cook timer & samples when reconnecting mid-session
    if (samplesRef.current.length === 0) {
      sessionStartRef.current = null;
      setRelayCount(0);
      setPacketCount(0);
      setLastUpdatedAt(null);
    }
    try {
      const knownDevices = await getKnownWebBleDevices([rememberedDevice], LAST_PROBE_ID_KEY);
      let target = rememberedDevice;
      if (knownDevices.length > 1) {
        setStatus('Scanning paired devices for strongest signal…');
        const picked = await pickBestWebBleDevice(knownDevices, {
          fallbackDevice: rememberedDevice,
          targetProbeSerial: connectedProbeSerialRef.current,
          scanWindowMs: 1500,
          onDiag: pushBleDiag,
        });
        if (picked.device) target = picked.device;
      }
      pushBleDiag('info', 'reconnect', `starting GATT reconnect to ${target.name || 'probe'}`);
      await connectToDevice(target);
      if (target.gatt?.connected) {
        pushBleDiag('info', 'reconnect', 'connected (GATT)');
      } else {
        pushBleDiag('warn', 'reconnect', 'passive-fallback (GATT unavailable)');
      }
    } catch (err: any) {
      pushBleDiag('error', 'reconnect', `${err?.name ? `${err.name}: ` : ''}${err?.message || err}`);
      setError(`${err?.name ? `${err.name}: ` : ''}${err?.message || 'Failed to reconnect. Try pairing again.'}`);
      setStatus(null);
      cleanupBle();
      setSource('idle');
    }
  };

  const handleConnectBle = async (passiveOnly = false) => {
    manualDisconnectRef.current = false;
    reconnectAttemptsRef.current = 0;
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
    setLastRssi(null);

    // Prefer pure native Android BluetoothGatt / BluetoothLeScanner when inside the rustrecipes-android shell
    if (isNativeAndroidBleAvailable()) {
      const usePassive = passiveOnly || preferPassiveBle;
      pushBleDiag('info', 'native-ble', `starting native Android BLE (${usePassive ? 'passive' : 'gatt'})`);
      setGattState(usePassive ? 'disconnected' : 'connecting');
      nativeBleDisconnectRef.current = connectNativeBleProbe({
        passiveOnly: usePassive,
        onStatus: (msg) => setStatus(msg),
        onSample: (sample, rssi) => {
          if (typeof rssi === 'number') setLastRssi(rssi);
          recordSample(sample);
        },
        onConnected: (name, mode, meta) => {
          if (meta?.connectionKind) {
            connectionKindRef.current = meta.connectionKind;
          }
          if (meta?.probeSerial) {
            connectedProbeSerialRef.current = meta.probeSerial;
            setConnectedProbeSerial(meta.probeSerial);
          }
          setSource(mode === 'passive' ? 'ble-adv' : 'ble');
          setGattState(mode === 'gatt' ? 'connected' : 'disconnected');
          setStatus(
            mode === 'gatt'
              ? meta?.connectionKind === 'meatnet'
                ? `Connected (MeatNet GATT): ${name}`
                : `Connected (native GATT): ${name}`
              : `Receiving (native BLE): ${name}`
          );
          setError(null);
          setNativeKeepScreenOn(true);
          triggerNativeHaptic(35);
        },
        onProbeSerial: (serial) => {
          if (connectedProbeSerialRef.current !== serial) {
            connectedProbeSerialRef.current = serial;
            setConnectedProbeSerial(serial);
          }
        },
        onReconnecting: () => {
          setGattState('reconnecting');
        },
        onUiAction: (action) => {
          if (action === 'markPulled') {
            markCookPulledRef.current();
            triggerNativeHaptic(30);
          } else if (action === 'muteAlarm' || action === 'displayAlarmSilenced') {
            silenceCookAlarmRef.current(action === 'displayAlarmSilenced');
          }
        },
        onAlarmSilenced: () => {
          silenceCookAlarmRef.current(true);
        },
        onUartTx: (view) => {
          pushBleDiag('info', 'native-uart-tx', `${view.byteLength}B ${bytesToHex(view).slice(0, 32)}`);
        },
        onDiag: (level, op, detail) => {
          pushBleDiag(level, op, detail);
        },
        onDisconnected: () => {
          setGattState('disconnected');
          setStatus('Disconnected from probe');
        },
        onError: (msg) => {
          pushBleDiag('warn', 'native-ble', msg);
          setError(msg);
        },
      });
      return;
    }

    try {
      setStatus(
        includeMeatNet
          ? 'Scanning all MeatNet devices (Probe / Display / Booster)…'
          : 'Scanning for Combustion Probes (hiding Display/Booster)…'
      );
      const nav = navigator as any;
      let device: any;
      if (includeMeatNet) {
        device = await nav.bluetooth.requestDevice({
          filters: [
            { services: [COMBUSTION_SERVICE_UUID] },
            { manufacturerData: [{ companyIdentifier: COMBUSTION_COMPANY_ID }] },
          ],
          optionalServices: [COMBUSTION_SERVICE_UUID, COMBUSTION_UART_SERVICE_UUID, COMBUSTION_DEVICE_INFO_SERVICE_UUID],
          optionalManufacturerData: [COMBUSTION_COMPANY_ID],
        });
      } else {
        try {
          // Filter strictly to Product Type 0x01 (Predictive Probe) so Display (0x04) and Booster (0x05) are excluded.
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
            optionalServices: [COMBUSTION_SERVICE_UUID, COMBUSTION_UART_SERVICE_UUID, COMBUSTION_DEVICE_INFO_SERVICE_UUID],
            optionalManufacturerData: [COMBUSTION_COMPANY_ID],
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
            optionalServices: [COMBUSTION_SERVICE_UUID, COMBUSTION_UART_SERVICE_UUID, COMBUSTION_DEVICE_INFO_SERVICE_UUID],
            optionalManufacturerData: [COMBUSTION_COMPANY_ID],
          });
        }
      }

      if (passiveOnly) {
        const deviceName = device.name || 'combustion-ble';
        bleDeviceRef.current = device;
        try {
          if (device.id) {
            localStorage.setItem(LAST_PROBE_ID_KEY, device.id);
            rememberCombustionDeviceId(device.id, LAST_PROBE_ID_KEY);
          }
          if (device.name) localStorage.setItem(LAST_PROBE_NAME_KEY, device.name);
          setRememberedDevice(device);
        } catch {}
        const ok = await startAdvertisementFallback(device, deviceName).catch((advErr: any) => {
          throw new Error(
            `Passive mode failed: ${advErr?.message || advErr}. Enable chrome://flags/#enable-experimental-web-platform-features in Chrome.`
          );
        });
        if (!ok) {
          throw new Error(
            'Passive Broadcast Mode requires chrome://flags/#enable-experimental-web-platform-features in Chrome.'
          );
        }
        return;
      }

      try {
        await connectToDevice(device);
      } catch (gattErr: any) {
        if (isAndroid) {
          const deviceName = device.name || 'combustion-ble';
          setStatus(`GATT failed (${gattErr?.message || gattErr}) — falling back to Passive BLE…`);
          const ok = await startAdvertisementFallback(device, deviceName).catch(() => false);
          if (ok) {
            setStatus(`GATT unavailable — listening via Passive BLE: ${deviceName}…`);
            return;
          }
        }
        throw gattErr;
      }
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

  const sendUartCommands = async (frames: Uint8Array[], successLabel: string): Promise<boolean> => {
    if (frames.length === 0) return true;
    setConfigStatus(null);
    setError(null);
    const hexList = frames.map((frame) =>
      Array.from(frame).map((b) => b.toString(16).padStart(2, '0')).join(' ')
    );
    // Native Android BluetoothGatt UART write path (inside rustrecipes-android APK)
    if (isNativeAndroidBleAvailable() && gattState === 'connected') {
      setSendingConfig(true);
      try {
        for (let i = 0; i < frames.length; i++) {
          const ok = await sendNativeUartCommandAsync(frames[i], true);
          if (ok) {
            pushBleDiag('info', 'native-uart-write', `ok (${hexList[i]})`);
          } else {
            pushBleDiag('warn', 'native-uart-write', `failed (${hexList[i]})`);
            setError('Native Bluetooth UART write failed. Make sure the probe is connected via GATT.');
            return false;
          }
        }
        setConfigStatus(successLabel);
        return true;
      } finally {
        setSendingConfig(false);
      }
    }
    // Wait for any in-flight poll or historic log sync to finish instead of failing early
    const waitStart = Date.now();
    if (gattBusyRef.current || syncingLogsRef.current) {
      setConfigStatus(syncingLogsRef.current ? 'Waiting for log sync to finish…' : 'Waiting for Bluetooth operation…');
    }
    while ((gattBusyRef.current || syncingLogsRef.current) && Date.now() - waitStart < 15000) {
      await new Promise((r) => setTimeout(r, 150));
    }
    if (gattBusyRef.current || syncingLogsRef.current) {
      pushBleDiag('warn', 'uart-write', `skipped (${hexList.join(' | ')}): GATT still busy after 15s`);
      setError('Another Bluetooth GATT operation is in progress. Wait a moment and try again.');
      return false;
    }
    setSendingConfig(true);
    gattBusyRef.current = true;
    const t0 = Date.now();
    try {
      const targetDevice = bleDeviceRef.current || rememberedDevice;
      let server = targetDevice?.gatt;
      let reconnectedHere = false;
      if (!server || !server.connected) {
        if (targetDevice?.gatt) {
          setConfigStatus('Connecting over GATT to apply setting…');
          server = await targetDevice.gatt.connect();
          bleDeviceRef.current = targetDevice;
          reconnectedHere = true;
        } else {
          setError('Pair with the probe first (or click "Pair for Settings (GATT)" below) to write device settings.');
          return false;
        }
      }
      const uartWithTimeout = <T,>(p: Promise<T>, label: string): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error(`${label} timed out`)), 5000);
          p.then(
            (v) => {
              clearTimeout(t);
              resolve(v);
            },
            (e) => {
              clearTimeout(t);
              reject(e);
            }
          );
        });
      const uartService = await uartWithTimeout<any>(
        server.getPrimaryService(COMBUSTION_UART_SERVICE_UUID),
        'UART service'
      );
      const rxChar = await uartWithTimeout<any>(
        uartService.getCharacteristic(COMBUSTION_UART_RX_CHAR_UUID),
        'UART RX'
      );
      for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        const hex = hexList[i];
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await uartWithTimeout(rxChar.writeValue(frame), 'UART write');
            break;
          } catch (wErr: any) {
            const msg = String(wErr?.message || wErr);
            if (attempt === 0 && /in progress|busy/i.test(msg)) {
              await new Promise((r) => setTimeout(r, 400));
              continue;
            }
            throw wErr;
          }
        }
        pushBleDiag('info', 'uart-write', `ok in ${Date.now() - t0}ms [${hex}] (${successLabel})`);
      }
      setConfigStatus(successLabel);
      if (reconnectedHere && targetDevice) {
        // Re-attach notifications & polling so the UI doesn't stay "Disconnected"
        // with an open GATT socket underneath.
        pushBleDiag('info', 'auto-attach', 're-attaching listeners after UART reconnect');
        setTimeout(() => {
          if (!manualDisconnectRef.current && targetDevice.gatt?.connected) {
            connectToDeviceRef.current?.(targetDevice).catch(() => {});
          }
        }, 200);
      }
      return true;
    } catch (err: any) {
      const msg = String(err?.message || err);
      pushBleDiag('error', 'uart-write', `fail in ${Date.now() - t0}ms [${hexList.join(' | ')}]: ${msg}`);
      setError(`Failed to send command: ${msg}`);
      return false;
    } finally {
      gattBusyRef.current = false;
      setSendingConfig(false);
    }
  };
  sendUartCommandsRef.current = sendUartCommands;

  const sendUartCommand = (frame: Uint8Array, successLabel: string) =>
    sendUartCommands([frame], successLabel);

  const handleSyncProbeLogs = async () => {
    setConfigStatus(null);
    setError(null);
    if (syncingLogsRef.current || gattBusyRef.current) {
      setError('Another Bluetooth GATT operation is in progress. Wait a moment and try again.');
      return;
    }

    const withGattRetry = async <T,>(fn: () => Promise<T>, label: string): Promise<T> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const started = Date.now();
        try {
          const result = await new Promise<T>((resolve, reject) => {
            const t = setTimeout(() => reject(new Error(`${label} timed out`)), 5000);
            fn().then(
              (v) => {
                clearTimeout(t);
                resolve(v);
              },
              (e) => {
                clearTimeout(t);
                reject(e);
              }
            );
          });
          pushBleDiag('info', label, `ok in ${Date.now() - started}ms (attempt ${attempt + 1})`);
          return result;
        } catch (err: any) {
          const msg = String(err?.message || err);
          pushBleDiag('warn', label, `fail in ${Date.now() - started}ms (attempt ${attempt + 1}): ${msg}`);
          if (attempt < 2 && /in progress|busy/i.test(msg)) {
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
      throw new Error(`${label} failed`);
    };

    setSyncingLogs(true);
    syncingLogsRef.current = true;
    gattBusyRef.current = true;
    try {
      let server = bleDeviceRef.current?.gatt;
      if (!server || !server.connected) {
        if (bleDeviceRef.current?.gatt) {
          setConfigStatus('Connecting over GATT to catch up historic logs…');
          server = await withGattRetry(() => bleDeviceRef.current.gatt.connect(), 'GATT connect');
        } else {
          setError('Pair with the probe first (or click "Connect via Bluetooth (GATT)") to catch up logs.');
          return;
        }
      }

      const statusChar =
        bleCharRef.current ||
        (await (async () => {
          const statusService = await withGattRetry<any>(
            () => server.getPrimaryService(COMBUSTION_SERVICE_UUID),
            'Status service'
          );
          return withGattRetry<any>(
            () => statusService.getCharacteristic(COMBUSTION_PROBE_STATUS_CHAR_UUID),
            'Status characteristic'
          );
        })());
      const statusVal: DataView = await withGattRetry<DataView>(
        () => statusChar.readValue(),
        'Read status'
      );
      const range = decodeProbeStatusLogRange(statusVal);
      if (!range) {
        setConfigStatus('No historic logs reported by probe yet.');
        return;
      }

      const existingSeqs = samplesRef.current.map((s) => s.seq).filter((v): v is number => typeof v === 'number');
      const maxExistingSeq = existingSeqs.length > 0 ? Math.max(...existingSeqs) : -1;
      const MAX_BATCH = 600;
      const startSeq =
        maxExistingSeq >= range.minSeq && maxExistingSeq < range.maxSeq
          ? maxExistingSeq + 1
          : Math.max(range.minSeq, range.maxSeq - MAX_BATCH + 1);
      const endSeq = range.maxSeq;
      if (startSeq > endSeq) {
        setConfigStatus(`Already up to date (seq #${range.maxSeq}).`);
        return;
      }

      const uartService = await withGattRetry<any>(
        () => server.getPrimaryService(COMBUSTION_UART_SERVICE_UUID),
        'UART service'
      );
      const rxChar = await withGattRetry<any>(
        () => uartService.getCharacteristic(COMBUSTION_UART_RX_CHAR_UUID),
        'UART RX'
      );
      const txChar = await withGattRetry<any>(
        () => uartService.getCharacteristic(COMBUSTION_UART_TX_CHAR_UUID),
        'UART TX'
      );

      const collected: Array<{ seq: number; coreC: number; surfaceC: number | null; ambientC: number | null; rawSensorsC: number[] }> = [];
      let samplePeriodMs = 5000;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let doneResolve: (() => void) | null = null;

      const finish = () => {
        if (idleTimer) clearTimeout(idleTimer);
        doneResolve?.();
      };
      const bumpIdle = (ms = 1800) => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(finish, ms);
      };

      const onTx = (ev: any) => {
        const val: DataView | undefined = ev?.target?.value;
        if (!val) return;
        const parsed = parseUartResponseFrame(val);
        if (!parsed || !parsed.success) return;
        if (parsed.msgType === 0x03) {
          const info = decodeReadSessionInfoResponse(parsed.payload);
          if (info && info.samplePeriodMs >= 100 && info.samplePeriodMs <= 60000) {
            samplePeriodMs = info.samplePeriodMs;
          }
        } else if (parsed.msgType === 0x04) {
          const rec = decodeReadLogResponse(parsed.payload);
          if (rec) {
            collected.push(rec);
            setConfigStatus(`Syncing logs (${collected.length}/${endSeq - startSeq + 1})…`);
          }
          bumpIdle(1500);
        }
      };

      let txStarted = false;
      const alreadySubscribedTx = bleUartTxCharRef.current != null;
      if (!alreadySubscribedTx) {
        await withGattRetry(() => txChar.startNotifications(), 'UART notify');
        txStarted = true;
      }
      txChar.addEventListener('characteristicvaluechanged', onTx);
      try {
        await withGattRetry(() => rxChar.writeValue(buildReadSessionInfoCommand()), 'Read session info');
        await new Promise((r) => setTimeout(r, 250));
        setConfigStatus(`Requesting logs #${startSeq}–#${endSeq}…`);
        await withGattRetry(() => rxChar.writeValue(buildReadLogsCommand(startSeq, endSeq)), 'Request logs');
        await new Promise<void>((resolve) => {
          doneResolve = resolve;
          bumpIdle(4000);
        });
      } finally {
        txChar.removeEventListener('characteristicvaluechanged', onTx);
        if (txStarted && !alreadySubscribedTx) {
          await txChar.stopNotifications().catch(() => {});
        }
      }

      if (collected.length === 0) {
        setConfigStatus('No missing log records returned by probe.');
        return;
      }

      const nowSec = Date.now() / 1000;
      const periodSec = samplePeriodMs / 1000;
      const probeLabel = bleDeviceRef.current?.name || 'ble-probe';
      setSamples((prev) => {
        const bySeq = new Map<number, LiveProbeSample>();
        const withoutSeq: LiveProbeSample[] = [];
        for (const s of prev) {
          if (typeof s.seq === 'number') {
            bySeq.set(s.seq, s);
          } else {
            withoutSeq.push(s);
          }
        }
        for (const r of collected) {
          const estimatedTs = nowSec - Math.max(0, endSeq - r.seq) * periodSec;
          bySeq.set(r.seq, {
            timestampSec: estimatedTs,
            coreC: r.coreC,
            surfaceC: r.surfaceC,
            ambientC: r.ambientC,
            probeId: probeLabel,
            rawSensorsC: r.rawSensorsC,
            seq: r.seq,
          });
        }
        const merged = [...withoutSeq, ...Array.from(bySeq.values())];
        merged.sort((a, b) => a.timestampSec - b.timestampSec);
        return merged.slice(-3600);
      });
      setLastUpdatedAt(Date.now());
      setPacketCount((c) => Math.max(c, collected.length));
      setError(null);
      pushBleDiag('info', 'sync-logs', `synced ${collected.length} reading(s) (#${startSeq}-#${endSeq})`);
      setConfigStatus(`Synced ${collected.length} historic reading${collected.length === 1 ? '' : 's'} (#${startSeq}–#${endSeq}).`);
      // Mirror caught-up onboard history to the server relay in a single batch so Live Stream matches
      if (relayEnabledRef.current && collected.length > 0) {
        const relayProbeId = bleDeviceRef.current?.name || 'combustion-ble';
        const batchReadings = collected.map((r) => ({
          probe_id: relayProbeId,
          recipe_id: recipeId || undefined,
          core_c: r.coreC,
          surface_c: r.surfaceC ?? undefined,
          ambient_c: r.ambientC ?? undefined,
          target_c: targetCRef.current ?? undefined,
          timestamp_sec: nowSec - Math.max(0, endSeq - r.seq) * periodSec,
        }));
        api
          .ingestCombustionLive({
            probe_id: relayProbeId,
            recipe_id: recipeId || undefined,
            readings: batchReadings,
          })
          .then(() => {
            pushBleDiag('info', 'sync-relay', `mirrored ${batchReadings.length} catch-up reading(s) to Live Stream`);
          })
          .catch((re: any) => {
            pushBleDiag('warn', 'sync-relay', `failed: ${re?.message || re}`);
          });
      }
    } catch (err: any) {
      pushBleDiag('error', 'sync-logs', `${err?.message || err}`);
      setError(`Failed to sync logs: ${err?.message || err}`);
    } finally {
      gattBusyRef.current = false;
      syncingLogsRef.current = false;
      setSyncingLogs(false);
    }
  };

  const handleStartLeScan = async () => {
    setError(null);
    const nativeScan = isNativeAndroidBleAvailable();
    const nav = navigator as any;
    if (!nativeScan && (!bleSupported || typeof nav.bluetooth?.requestLEScan !== 'function')) {
      setError(
        'Nearby MeatNet Scanner requires Chrome with chrome://flags/#enable-experimental-web-platform-features enabled (or use the Bluetooth / Passive buttons).'
      );
      return;
    }
    cleanupBle();
    setScannedDevices([]);
    setSelectedScanKey(null);
    setScanListExpanded(true);
    setStatus(nativeScan ? 'Scanning nearby MeatNet devices (native BLE)…' : 'Scanning nearby MeatNet devices…');
    try {
      const onAdvPayload = (payload: DataView, deviceId: string, deviceName: string | null, rawRssi: number | null) => {
        const info = identifyCombustionDevice(payload);
        const key = info.serial || deviceId || deviceName || 'unknown';
        const decoded =
          info.type === 'probe' || info.type === 'repeater'
            ? decodeCombustionStatusPayload(
                payload,
                info.serial ? `Probe ${info.serial}` : info.label,
                true
              )
            : null;
        if (rawRssi != null && (!selectedScanKeyRef.current || selectedScanKeyRef.current === key)) {
          setLastRssi(rawRssi);
        }

        setScannedDevices((prev) => {
          const existing = prev.find((d) => d.key === key);
          let type = existing?.type ?? info.type;
          let typeLabel = existing?.typeLabel ?? info.label;
          if (!existing || existing.type === 'unknown') {
            type = info.type;
            typeLabel = info.label;
          } else if (info.type === 'probe' && existing.type !== 'probe') {
            type = 'probe';
            typeLabel = 'Probe';
          }

          const rssi =
            rawRssi == null
              ? existing?.rssi ?? null
              : existing?.rssi != null
                ? Math.round(existing.rssi * 0.7 + rawRssi * 0.3)
                : rawRssi;

          const updated: ScannedMeatNetDevice = {
            key,
            name: existing?.name || deviceName || typeLabel,
            type,
            typeLabel,
            serial: existing?.serial || info.serial,
            rssi,
            coreC: decoded?.coreC ?? existing?.coreC ?? null,
            lastSeenAt: Date.now(),
          };

          const rest = prev.filter((d) => d.key !== key);
          const next = [...rest, updated];

          const typeRank = (t: ScannedMeatNetDevice['type']) =>
            t === 'probe'
              ? 0
              : t === 'display'
                ? 1
                : t === 'booster'
                  ? 2
                  : t === 'grill_gauge'
                    ? 3
                    : t === 'repeater'
                      ? 4
                      : t === 'engine'
                        ? 5
                        : 6;
          next.sort((a, b) => {
            const diff = typeRank(a.type) - typeRank(b.type);
            return diff !== 0 ? diff : a.key.localeCompare(b.key);
          });
          return next;
        });

        if (selectedScanKeyRef.current === key && decoded) {
          const stableLabel = info.serial ? `Probe ${info.serial}` : 'Probe';
          setStatus(`Listening: ${stableLabel}`);
          recordSample(decoded);
        }
      };

      if (nativeScan) {
        const nativeScanHandle = startNativeMeatNetScan({
          onAdvertisement: (adv) => onAdvPayload(adv.payload, adv.deviceId, adv.name, adv.rssi),
          onError: (msg) => {
            setError(msg);
            setScanning(false);
          },
        });
        scanStopRef.current = nativeScanHandle;
        setScanning(true);
        return;
      }

      const scan = await nav.bluetooth.requestLEScan({
        filters: [{ manufacturerData: [{ companyIdentifier: COMBUSTION_COMPANY_ID }] }],
        keepRepeatedDevices: true,
      });
      scanStopRef.current = scan;
      setScanning(true);
      const onAdv = (event: any) => {
        const payload: DataView | undefined = event.manufacturerData?.get(COMBUSTION_COMPANY_ID);
        if (!payload) return;
        const rawRssi = typeof event.rssi === 'number' ? event.rssi : null;
        onAdvPayload(payload, event.device?.id || '', event.device?.name || null, rawRssi);
      };
      scanListenerRef.current = onAdv;
      nav.bluetooth.addEventListener('advertisementreceived', onAdv);
    } catch (err: any) {
      setScanning(false);
      if (err?.name === 'NotFoundError') {
        setStatus(null);
        return;
      }
      const msg = String(err?.message || err);
      if (err?.name === 'NotAllowedError' || /cancelled|permission/i.test(msg)) {
        setError(
          'Scan permission was rejected by the browser (a known Chrome Desktop quirk with experimental requestLEScan, or OS Bluetooth permission is off for Chrome). Try the Bluetooth button instead, or use your phone with Live Stream.'
        );
      } else {
        setError(`Scan failed: ${msg}`);
      }
      setStatus(null);
    }
  };

  const handleDisconnect = () => {
    manualDisconnectRef.current = true;
    streamAbortRef.current = true;
    lastPushedRecipeIdRef.current = '';
    setSelectedScanKey(null);
    setScannedDevices([]);
    cleanupBle();
    setSource('idle');
    setStatus(null);
  };

  const handleEndAndSaveCook = async () => {
    if (samples.length === 0) {
      handleDisconnect();
      return;
    }
    const parsedCookTemp = parseCookTempToC(cookTemp, tempUnit);
    if (parsedCookTemp.error) {
      setError(parsedCookTemp.error);
      return;
    }
    setSaving(true);
    setError(null);
    const targetRecipeId = recipeId || 'unassigned';
    const isUnassigned = !recipeId;
    const savedCount = samples.length;
    const probeIdToClear = latest?.probeId;
    const wasRelaying = isBleMode && relayEnabledRef.current;
    try {
      const csvText = readingsToCombustionCsv(samples);
      const file = new File([csvText], `combustion-live-${Date.now()}.csv`, { type: 'text/csv' });
      const uploadedUrl = await api.uploadFile(file);
      const metrics = extractCombustionMetricsFromCsv(csvText);
      await api.addCookLog(targetRecipeId, cookRating, cookNote.trim() || 'Live probe cook', {
        combustion_csv: uploadedUrl,
        ...(metrics || {}),
        cook_source: cookSource.trim() || null,
        cook_temp_c: parsedCookTemp.value,
        outcome: cookOutcome.trim() || null,
        cut_weight: cookCutWeight.trim() || null,
        fuel_setup: cookFuelSetup.trim() || null,
        cook_photo: cookPhoto,
      });
      if (wasRelaying && probeIdToClear) {
        api.ingestCombustionLive({ probe_id: probeIdToClear, action: 'clear' }).catch(() => {});
      }
      manualDisconnectRef.current = true;
      streamAbortRef.current = true;
      lastPushedRecipeIdRef.current = '';
      cleanupBle();
      setSource('idle');
      setSamples([]);
      try { sessionStorage.removeItem(LIVE_SESSION_KEY); } catch {}
      setAlertFired(false);
      setPacketCount(0);
      setLastUpdatedAt(null);
      pullTempCRef.current = null;
      prevHighLowAlarmingRef.current = false;
      prevPredictionModeRef.current = 0;
      setPullTempC(null);
      setRestStartedAt(null);
      setRestElapsedSec(0);
      setCookRating(null);
      setCookNote('');
      setCookSource('');
      setCookTemp('');
      setCookOutcome('');
      setCookCutWeight('');
      setCookFuelSetup('');
      setCookPhoto(null);
      setStatus(
        isUnassigned
          ? `Cook ended & saved (${savedCount} readings) to Unassigned History!`
          : `Cook ended & saved (${savedCount} readings) to Cook Log!`
      );
      onSaved?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to save live session.');
    } finally {
      setSaving(false);
    }
  };

  // Largest-Triangle-Three-Buckets (LTTB) downsampling keeps long cooks silky smooth
  // while preserving first, last, and every thermal peak/pull turn.
  const downsampleLttb = (items: LiveProbeSample[], threshold: number): LiveProbeSample[] => {
    if (items.length <= threshold || threshold < 3) return items;
    const out: LiveProbeSample[] = [items[0]];
    const bucketSize = (items.length - 2) / (threshold - 2);
    let a = 0;
    for (let i = 0; i < threshold - 2; i++) {
      const avgRangeStart = Math.floor((i + 1) * bucketSize) + 1;
      const avgRangeEnd = Math.min(items.length, Math.floor((i + 2) * bucketSize) + 1);
      let avgX = 0;
      let avgY = 0;
      const avgLen = Math.max(1, avgRangeEnd - avgRangeStart);
      for (let j = avgRangeStart; j < avgRangeEnd; j++) {
        avgX += items[j].timestampSec;
        avgY += items[j].coreC;
      }
      avgX /= avgLen;
      avgY /= avgLen;
      const rangeOffs = Math.floor(i * bucketSize) + 1;
      const rangeTo = Math.min(items.length - 1, Math.floor((i + 1) * bucketSize) + 1);
      let maxArea = -1;
      let nextA = rangeOffs;
      for (let j = rangeOffs; j < rangeTo; j++) {
        const area = Math.abs(
          (items[a].timestampSec - avgX) * (items[j].coreC - items[a].coreC) -
            (items[a].timestampSec - items[j].timestampSec) * (avgY - items[a].coreC)
        );
        if (area > maxArea) {
          maxArea = area;
          nextA = j;
        }
      }
      out.push(items[nextA]);
      a = nextA;
    }
    out.push(items[items.length - 1]);
    return out;
  };

  const liveChart = useMemo(() => {
    if (samples.length < 2) return null;
    const baseTs = samples[0].timestampSec;
    const plotSamples = downsampleLttb(samples, 400);
    const downsampled = plotSamples.length < samples.length;
    const toUnit = (c: number | null | undefined) =>
      c == null || !Number.isFinite(c)
        ? null
        : Math.round((tempUnit === 'f' ? (c * 9) / 5 + 32 : c) * 10) / 10;

    const labels = plotSamples.map((s) => {
      const elapsed = Math.max(0, Math.round(s.timestampSec - baseTs));
      const m = Math.floor(elapsed / 60);
      const sec = elapsed % 60;
      return `${m}:${sec.toString().padStart(2, '0')}`;
    });

    const latestSample = plotSamples[plotSamples.length - 1];
    const etaSecs = latestSample?.prediction?.secondsRemaining ?? null;
    const etaTargetC = latestSample?.prediction?.setpointC ?? targetC;
    const hasEtaProjection =
      etaSecs != null && etaSecs > 0 && etaSecs < 24 * 3600 && etaTargetC != null && Number.isFinite(etaTargetC);
    if (hasEtaProjection) {
      const etaMins = Math.max(1, Math.round(etaSecs / 60));
      labels.push(`ETA +${etaMins}m`);
    }

    const lastIdx = Math.max(0, plotSamples.length - 1);
    const padEta = (arr: Array<number | null>) => (hasEtaProjection ? [...arr, null] : arr);
    const datasets: any[] = [
      {
        label: `Core (°${tempUnit.toUpperCase()})`,
        data: padEta(plotSamples.map((s) => toUnit(s.coreC))),
        borderColor: '#f59e0b',
        backgroundColor: (ctx: any) => {
          const chart = ctx.chart;
          const area = chart?.chartArea;
          if (!area) return 'rgba(245, 158, 11, 0.14)';
          const grad = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
          grad.addColorStop(0, 'rgba(245, 158, 11, 0.28)');
          grad.addColorStop(0.75, 'rgba(245, 158, 11, 0.06)');
          grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
          return grad;
        },
        fill: true,
        borderWidth: 2.6,
        pointRadius: (ctx: any) => (ctx.dataIndex === lastIdx ? 4.5 : 0),
        pointHoverRadius: 6,
        pointBackgroundColor: '#fbbf24',
        pointBorderColor: '#0f172a',
        pointBorderWidth: 2,
        tension: 0.35,
      },
      {
        label: `Surface (°${tempUnit.toUpperCase()})`,
        data: padEta(plotSamples.map((s) => toUnit(s.surfaceC))),
        borderColor: '#fb7185',
        backgroundColor: 'transparent',
        borderWidth: 1.8,
        borderDash: [5, 4],
        pointRadius: 0,
        pointHoverRadius: 4,
        tension: 0.35,
      },
      {
        label: `Ambient (°${tempUnit.toUpperCase()})`,
        data: padEta(plotSamples.map((s) => toUnit(s.ambientC))),
        borderColor: 'rgba(56, 189, 248, 0.9)',
        backgroundColor: 'transparent',
        borderWidth: 1.7,
        pointRadius: 0,
        pointHoverRadius: 4,
        tension: 0.35,
      },
    ];

    if (hasEtaProjection) {
      const projData: Array<number | null> = new Array(labels.length).fill(null);
      projData[lastIdx] = toUnit(latestSample.coreC);
      projData[labels.length - 1] = toUnit(etaTargetC);
      datasets.push({
        label: `Projected Finish`,
        data: projData,
        borderColor: 'rgba(16, 185, 129, 0.75)',
        backgroundColor: 'transparent',
        borderWidth: 2,
        borderDash: [4, 4],
        pointRadius: (ctx: any) => (ctx.dataIndex === labels.length - 1 ? 4.5 : 0),
        pointBackgroundColor: '#10b981',
        pointBorderColor: '#0f172a',
        pointBorderWidth: 1.5,
        spanGaps: true,
        tension: 0,
      });
    }

    if (showLiveRate) {
      const rateData: Array<number | null> = plotSamples.map((s, idx) => {
        const backIdx = Math.max(0, idx - 6);
        const dtMin = (s.timestampSec - plotSamples[backIdx].timestampSec) / 60;
        if (idx === 0 || dtMin < 0.05) return null;
        const deltaC = s.coreC - plotSamples[backIdx].coreC;
        const deltaUnit = tempUnit === 'f' ? deltaC * 1.8 : deltaC;
        return Math.round((deltaUnit / dtMin) * 100) / 100;
      });
      datasets.push({
        label: `Rate (°${tempUnit.toUpperCase()}/min)`,
        data: padEta(rateData),
        yAxisID: 'yRate',
        borderColor: 'rgba(52, 211, 153, 0.85)',
        backgroundColor: 'transparent',
        borderWidth: 1.5,
        borderDash: [3, 3],
        pointRadius: 0,
        pointHoverRadius: 3,
        tension: 0.35,
      });
    }

    if (showAllSensors) {
      const sensorColors = ['#f97316', '#fb923c', '#eab308', '#a3e635', '#22c55e', '#14b8a6', '#06b6d4', '#818cf8'];
      for (let i = 0; i < 8; i++) {
        const series = plotSamples.map((s) => toUnit(s.rawSensorsC?.[i] ?? null));
        if (series.some((v) => v != null)) {
          datasets.push({
            label: `T${i + 1}`,
            data: padEta(series),
            borderColor: sensorColors[i],
            backgroundColor: 'transparent',
            borderWidth: 1.1,
            borderDash: [2, 2],
            pointRadius: 0,
            tension: 0.25,
          });
        }
      }
    }

    if (targetC != null) {
      const targetVal = toUnit(targetC);
      datasets.push({
        label: `Rest Start Target (${targetVal}°${tempUnit.toUpperCase()})`,
        data: labels.map(() => targetVal),
        borderColor: 'rgba(16, 185, 129, 0.9)',
        borderWidth: 1.5,
        borderDash: [6, 4],
        pointRadius: 0,
        tension: 0,
      });
    }

    // Mark the exact point on the curve where SafeCook reported "Safe" (state === 1)
    const latestSafe = plotSamples[plotSamples.length - 1]?.foodSafe;
    let safeIdx = -1;
    if (latestSafe?.state === 1) {
      if (latestSafe.safeSequenceNumber != null) {
        safeIdx = plotSamples.findIndex((s) => s.seq === latestSafe.safeSequenceNumber);
      }
      if (safeIdx === -1) {
        safeIdx = plotSamples.findIndex((s) => s.foodSafe?.state === 1);
      }
    }
    if (safeIdx >= 0) {
      datasets.push({
        label: `SafeCook Reached (${labels[safeIdx]})`,
        data: labels.map((_, idx) => (idx === safeIdx ? toUnit(plotSamples[safeIdx].coreC) : null)),
        borderColor: '#10b981',
        backgroundColor: '#10b981',
        pointRadius: 7,
        pointHoverRadius: 9,
        pointStyle: 'star',
        showLine: false,
      } as any);
    }

    const targetUnitVal = targetC != null ? toUnit(targetC) : null;
    const options: any = {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 6, right: 8, bottom: 2, left: 0 } },
      plugins: {
        legend: {
          position: 'top',
          align: 'start',
          labels: {
            color: '#cbd5e1',
            usePointStyle: true,
            pointStyle: 'circle',
            boxWidth: 7,
            boxHeight: 7,
            padding: 14,
            font: { size: 11, weight: '600' },
          },
        },
        tooltip: {
          backgroundColor: 'rgba(15, 23, 42, 0.94)',
          titleColor: '#f8fafc',
          bodyColor: '#e2e8f0',
          borderColor: 'rgba(148, 163, 184, 0.25)',
          borderWidth: 1,
          padding: 10,
          cornerRadius: 10,
          usePointStyle: true,
          boxPadding: 5,
          titleFont: { size: 11, weight: '700' },
          bodyFont: { size: 11.5 },
          callbacks: {
            afterBody: (items: any[]) => {
              if (!items?.length || targetUnitVal == null) return [];
              const idx = items[0].dataIndex;
              if (idx < 0 || idx >= plotSamples.length) return [];
              const core = toUnit(plotSamples[idx].coreC);
              if (core == null) return [];
              const diff = Math.round((targetUnitVal - core) * 10) / 10;
              return diff > 0
                ? [`Δ to Pull: +${diff.toFixed(1)}°${tempUnit.toUpperCase()}`]
                : [`Reached Rest Start (+${Math.abs(diff).toFixed(1)}°${tempUnit.toUpperCase()})`];
            },
          },
        },
      },
      scales: {
        x: {
          border: { display: false },
          ticks: { color: '#94a3b8', maxTicksLimit: 8, maxRotation: 0, font: { size: 10.5 } },
          grid: { display: false },
        },
        y: {
          border: { display: false },
          ticks: { color: '#94a3b8', padding: 6, font: { size: 10.5 } },
          grid: { color: 'rgba(148, 163, 184, 0.09)' },
        },
        ...(showLiveRate
          ? {
              yRate: {
                position: 'right',
                border: { display: false },
                ticks: { color: '#34d399', padding: 6, font: { size: 10 } },
                grid: { drawOnChartArea: false },
              },
            }
          : {}),
      },
    };

    return { data: { labels, datasets }, options, downsampled, totalPoints: samples.length, plottedPoints: plotSamples.length };
  }, [samples, targetC, tempUnit, showAllSensors, showLiveRate]);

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
      <div style={{ display: 'grid', gap: '0.65rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.96rem', flexWrap: 'wrap' }}>
            <span
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: source !== 'idle' ? 'rgba(245, 158, 11, 0.16)' : 'var(--bg-input)',
                border: `1px solid ${source !== 'idle' ? 'rgba(245, 158, 11, 0.35)' : 'var(--border)'}`,
                color: source !== 'idle' ? '#f59e0b' : 'var(--text-muted)',
              }}
            >
              <Radio size={15} />
            </span>
            <span>Live Combustion Probe</span>
            {status && (
              <span style={{ fontSize: '0.76rem', fontWeight: 500, color: 'var(--text-secondary)' }}>
                · {status}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              id="probe-unit-toggle-btn"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                const next = tempUnit === 'c' ? 'f' : 'c';
                const parsed = parseFloat(targetInput);
                if (Number.isFinite(parsed)) {
                  const converted = next === 'f' ? (parsed * 9) / 5 + 32 : ((parsed - 32) * 5) / 9;
                  setTargetInput(String(Math.round(converted * 10) / 10));
                }
                setTempUnit(next);
              }}
              title="Toggle display temperature unit between Celsius and Fahrenheit"
              style={{ fontSize: '0.76rem', fontWeight: 700, minHeight: 32, padding: '0 0.6rem' }}
            >
              °{tempUnit.toUpperCase()}
            </button>
            <button
              type="button"
              id="probe-settings-toggle-btn"
              className={`btn btn-sm ${showProbeSettings ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setShowProbeSettings((v) => !v)}
              title="Configure target temperature, prediction mode, SafeCook, and GATT options"
              style={{ fontSize: '0.78rem', minHeight: 32, padding: '0 0.7rem' }}
            >
              <SlidersHorizontal size={14} /> Settings
            </button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '0.5rem' }}>
          {source === 'idle' ? (
            <>
              {rememberedDevice && bleSupported && (
                <button
                  type="button"
                  id="probe-header-reconnect-btn"
                  className="btn btn-primary btn-sm"
                  style={{ minHeight: 40, justifyContent: 'center', fontWeight: 600 }}
                  onClick={handleReconnectBle}
                  title="Reconnect to your previously paired Combustion probe without reopening the Bluetooth picker"
                >
                  <Bluetooth size={15} /> Reconnect
                </button>
              )}
              <button
                type="button"
                id="probe-connect-ble-btn"
                className={`btn btn-sm ${isAndroid && !rememberedDevice ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minHeight: 40, justifyContent: 'center', fontWeight: 600, ...(!bleSupported ? { opacity: 0.7 } : {}) }}
                onClick={() => handleConnectBle(false)}
                title={
                  isAndroid
                    ? 'Connects via GATT first for full SafeCook/settings/log-sync support, and falls back to Passive BLE if GATT is unavailable.'
                    : 'Pair directly with your probe over GATT for live readings, SafeCook, device settings, and historic log sync.'
                }
              >
                <Bluetooth size={15} /> {rememberedDevice ? 'Pair New' : 'Bluetooth'}
              </button>
              {isAndroid && (
                <button
                  type="button"
                  id="probe-scan-nearby-btn"
                  className={`btn btn-sm ${scanning ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ minHeight: 40, justifyContent: 'center', fontWeight: 600, ...(!bleSupported ? { opacity: 0.7 } : {}) }}
                  onClick={() => {
                    if (scanning) {
                      stopLeScan();
                      setStatus(null);
                    } else {
                      handleStartLeScan();
                    }
                  }}
                  title="Show an in-page list of every nearby Combustion device (Probe, Display, Booster, Grill Gauge) with live signal quality and probe temps — pick which one to watch."
                >
                  <Radar size={15} /> {scanning ? 'Stop Scan' : 'Scan Nearby'}
                </button>
              )}
              <button
                type="button"
                id="probe-connect-stream-btn"
                className={`btn btn-sm ${!isAndroid ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minHeight: 40, justifyContent: 'center', fontWeight: 600 }}
                onClick={() => {
                  requestTimerNotificationPermission();
                  setSource('stream');
                }}
                title="Watch live temperatures remotely from another device (such as your phone acting as a Bluetooth relay proxy, or an ESP32 / Raspberry Pi script) with no Bluetooth needed on this device."
              >
                <Radio size={15} /> Live Stream
              </button>
            </>
          ) : (
            <>
              {isBleMode && (
                <button
                  type="button"
                  id="probe-relay-toggle-btn"
                  className={`btn btn-sm ${relayEnabled ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ minHeight: 40, justifyContent: 'center', fontWeight: 600 }}
                  onClick={() => setRelayEnabled((v) => !v)}
                  title="Use this phone as a proxy to stream probe readings to your other devices"
                >
                  <Share2 size={15} /> {relayEnabled ? `Relaying${relayCount > 0 ? ` (${relayCount})` : ''}` : 'Relay Off'}
                </button>
              )}
              {source === 'stream' && (
                <button
                  type="button"
                  id="probe-refresh-stream-btn"
                  className="btn btn-secondary btn-sm"
                  style={{ minHeight: 40, justifyContent: 'center', fontWeight: 600 }}
                  onClick={() => {
                    streamLastRefreshRef.current = Date.now();
                    setError(null);
                    setStatus('Refreshing live stream…');
                    setStreamRestartKey((k) => k + 1);
                  }}
                  title="Reconnect to the server live stream and fetch the latest probe readings immediately"
                >
                  <RefreshCw size={15} /> Refresh
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" style={{ minHeight: 40, justifyContent: 'center', fontWeight: 600 }} onClick={handleDisconnect}>
                Disconnect
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div id="live-probe-error" style={{ fontSize: '0.78rem', color: 'var(--danger, #ef4444)', lineHeight: 1.4 }}>{error}</div>
      )}

      {scanning && !scanListExpanded && (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ fontSize: '0.76rem' }}
            onClick={() => setScanListExpanded(true)}
          >
            Change device ({scannedDevices.length} nearby)
          </button>
        </div>
      )}

      {scanning && scanListExpanded && (
        <div
          id="meatnet-scan-list"
          style={{
            background: 'var(--bg-input)',
            padding: '0.7rem',
            borderRadius: 10,
            border: '1px solid var(--border)',
            display: 'grid',
            gap: '0.45rem',
          }}
        >
          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
            Nearby MeatNet Devices (Probes first)
          </div>
          {scannedDevices.length === 0 ? (
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              Listening for Combustion broadcasts…
            </div>
          ) : (
            scannedDevices.map((d) => {
              const sigLabel =
                d.rssi == null
                  ? 'Unknown'
                  : d.rssi >= -60
                    ? 'Excellent'
                    : d.rssi >= -70
                      ? 'Good'
                      : d.rssi >= -80
                        ? 'Fair'
                        : 'Weak';
              const sigColor =
                d.rssi == null ? 'var(--text-muted)' : d.rssi >= -70 ? '#10b981' : d.rssi >= -80 ? '#f59e0b' : '#ef4444';
              const isSelected = selectedScanKey === d.key;
              return (
                <div
                  key={d.key}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                    padding: '0.5rem 0.65rem',
                    borderRadius: 8,
                    background: 'var(--bg-secondary)',
                    border: isSelected ? '1px solid var(--accent)' : '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', fontSize: '0.82rem' }}>
                    <span
                      className="badge"
                      style={{
                        background:
                          d.type === 'probe'
                            ? 'rgba(245, 158, 11, 0.18)'
                            : d.type === 'booster'
                              ? 'rgba(59, 130, 246, 0.18)'
                              : 'rgba(139, 92, 246, 0.18)',
                        color:
                          d.type === 'probe' ? '#f59e0b' : d.type === 'booster' ? '#60a5fa' : '#a78bfa',
                        fontWeight: 700,
                      }}
                    >
                      {d.typeLabel}
                    </span>
                    <span style={{ fontWeight: 600 }}>{d.serial || d.name}</span>
                    {d.coreC != null && (
                      <span style={{ color: 'var(--accent)', fontWeight: 700 }}>
                        {formatTemp(d.coreC, tempUnit)}
                      </span>
                    )}
                    <span title={d.rssi != null ? `${d.rssi} dBm` : undefined} style={{ fontSize: '0.75rem', color: sigColor }}>
                      {sigLabel}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-sm ${isSelected ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ minHeight: 34 }}
                    onClick={() => {
                      requestTimerNotificationPermission();
                      setSelectedScanKey(d.key);
                      setScanListExpanded(false);
                      setSource('ble-adv');
                      setSamples([]);
                      setPacketCount(0);
                      setLastUpdatedAt(null);
                      pullTempCRef.current = null;
                      prevHighLowAlarmingRef.current = false;
                      prevPredictionModeRef.current = 0;
                      setPullTempC(null);
                      setRestStartedAt(null);
                      setRestElapsedSec(0);
                      sessionStartRef.current = null;
                      setStatus(`Listening: ${d.typeLabel}${d.serial ? ` ${d.serial}` : ''}`);
                    }}
                  >
                    {isSelected ? 'Watching' : 'Watch'}
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}
      {relayError && (
        <div style={{ fontSize: '0.76rem', color: '#f59e0b' }}>Relay warning: {relayError}</div>
      )}

      {source === 'stream' && streamProbes.length > 1 && (
        <div
          id="live-probe-stream-picker"
          style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', fontSize: '0.76rem' }}
        >
          <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Probe:</span>
          {streamProbes.map((p) => {
            const active = selectedStreamProbeId === p.probe_id;
            return (
              <button
                key={p.probe_id}
                type="button"
                className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minHeight: 28, padding: '0 0.55rem', fontSize: '0.72rem', fontWeight: 600 }}
                onClick={() => {
                  setSelectedStreamProbeId(p.probe_id);
                  setStreamRestartKey((k) => k + 1);
                }}
              >
                {p.probe_id} ({p.count})
              </button>
            );
          })}
        </div>
      )}

      {(latest || source !== 'idle') && (() => {
        const staleSec = lastUpdatedAt ? Math.floor((nowTs - lastUpdatedAt) / 1000) : 0;
        const isStale = Boolean(latest && lastUpdatedAt && staleSec >= 20);
        const dotColor = !latest ? '#f59e0b' : isStale ? '#f59e0b' : '#10b981';
        const dotGlow = !latest || isStale ? '0 0 0 3px rgba(245,158,11,0.2)' : '0 0 0 3px rgba(16,185,129,0.2)';
        return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            fontSize: '0.74rem',
            color: 'var(--text-secondary)',
            flexWrap: 'wrap',
            background: 'var(--bg-input)',
            border: `1px solid ${isStale ? 'rgba(245,158,11,0.45)' : 'var(--border)'}`,
            borderRadius: 999,
            padding: '0.32rem 0.7rem',
            width: 'fit-content',
            maxWidth: '100%',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              display: 'inline-block',
              background: dotColor,
              boxShadow: dotGlow,
            }}
          />
          <span style={{ fontWeight: 600, color: dotColor }}>
            {!latest
              ? 'Connected — waiting for reading…'
              : isStale
                ? `Stale · ${staleSec}s ago`
                : `Live (${packetCount} readings)`}
          </span>
          {source !== 'idle' && (
            <span
              id="live-probe-mode-badge"
              className="badge"
              style={{
                fontSize: '0.68rem',
                fontWeight: 700,
                background:
                  source === 'ble'
                    ? 'rgba(59, 130, 246, 0.16)'
                    : source === 'ble-adv'
                      ? 'rgba(245, 158, 11, 0.16)'
                      : 'rgba(16, 185, 129, 0.16)',
                color:
                  source === 'ble' ? '#60a5fa' : source === 'ble-adv' ? '#f59e0b' : '#10b981',
              }}
              title={
                source === 'ble'
                  ? `GATT connection state: ${gattState}`
                  : source === 'ble-adv'
                    ? 'Listening passively to BLE broadcasts (zero lock, works alongside Combustion app)'
                    : 'Receiving relayed live stream from server'
              }
            >
              {source === 'ble'
                ? `GATT · ${gattState === 'connected' ? 'Connected' : gattState === 'reconnecting' ? 'Reconnecting…' : gattState === 'connecting' ? 'Connecting…' : 'Disconnected'}`
                : source === 'ble-adv'
                  ? 'Passive BLE'
                  : 'Live Stream'}
            </span>
          )}
          {lastUpdatedAt && (
            <span>· Last update {new Date(lastUpdatedAt).toLocaleTimeString()}</span>
          )}
          {lastRssi != null && (() => {
            const label =
              lastRssi >= -60
                ? 'Excellent'
                : lastRssi >= -70
                  ? 'Good'
                  : lastRssi >= -80
                    ? 'Fair'
                    : 'Weak';
            const color =
              lastRssi >= -70 ? '#10b981' : lastRssi >= -80 ? '#f59e0b' : '#ef4444';
            return (
              <span title={`${lastRssi} dBm`} style={{ color }}>
                · Signal: {label}
              </span>
            );
          })()}
          {latest?.batteryOk != null && (
            <span
              id="live-probe-battery-status"
              style={{
                color: latest.batteryOk ? '#10b981' : '#ef4444',
                fontWeight: latest.batteryOk ? 500 : 700,
              }}
              title="Combustion's BLE protocol reports binary battery status (OK or Low)"
            >
              · Battery: {latest.batteryOk ? 'OK' : 'Low'}
            </span>
          )}
          {latest?.probeNumber != null && (
            <span title="Probe slot ID and color from BLE mode/ID byte">
              · #{latest.probeNumber}
              {latest.probeColor ? ` (${latest.probeColor})` : ''}
            </span>
          )}
        </div>
        );
      })()}

      {pullTempC != null && latest && (() => {
        const peakSincePull = Math.max(pullTempC, latest.coreC, ...samples.map((s) => s.coreC));
        const carryover = peakSincePull - pullTempC;
        const rm = Math.floor(restElapsedSec / 60);
        const rs = restElapsedSec % 60;
        return (
          <div
            id="live-probe-rest-banner"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem',
              padding: '0.55rem 0.8rem',
              borderRadius: 10,
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              fontSize: '0.82rem',
            }}
          >
            <span style={{ fontWeight: 700, color: '#10b981' }}>
              Resting · {rm}:{rs.toString().padStart(2, '0')}
            </span>
            <span>
              Rest Start <strong>{formatTemp(pullTempC, tempUnit)}</strong> → Peak{' '}
              <strong>{formatTemp(peakSincePull, tempUnit)}</strong>{' '}
              <span style={{ color: '#10b981', fontWeight: 700 }}>
                (+{(tempUnit === 'f' ? (carryover * 9) / 5 : carryover).toFixed(1)}°{tempUnit.toUpperCase()})
              </span>
            </span>
          </div>
        );
      })()}

      {(latest?.probeError || (latest?.overheatingSensors && latest.overheatingSensors.length > 0)) && (
        <div
          id="live-probe-overheat-banner"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.45rem',
            padding: '0.5rem 0.75rem',
            borderRadius: 10,
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.48)',
            color: '#ef4444',
            fontSize: '0.82rem',
            fontWeight: 700,
          }}
        >
          <span>
            {latest?.probeError
              ? '⚠ Probe Error Mode reported'
              : `⚠ Overheating sensor${latest!.overheatingSensors!.length === 1 ? '' : 's'}: ${latest!.overheatingSensors!.join(', ')}`}
          </span>
          <span style={{ fontWeight: 500, fontSize: '0.76rem' }}>
            Reduce heat or reposition probe immediately
          </span>
        </div>
      )}

      {latest?.foodSafe && (() => {
        const fs = latest.foodSafe;
        const isSafe = fs.state === 1;
        const isImpossible = fs.state === 2;
        const accent = isSafe ? '#10b981' : isImpossible ? '#ef4444' : '#f59e0b';
        const bg = isSafe
          ? 'rgba(16, 185, 129, 0.12)'
          : isImpossible
            ? 'rgba(239, 68, 68, 0.12)'
            : 'rgba(245, 158, 11, 0.10)';
        const border = isSafe
          ? 'rgba(16, 185, 129, 0.38)'
          : isImpossible
            ? 'rgba(239, 68, 68, 0.38)'
            : 'rgba(245, 158, 11, 0.32)';
        const safeSample =
          isSafe && fs.safeSequenceNumber != null
            ? samples.find((s) => s.seq === fs.safeSequenceNumber)
            : isSafe
              ? samples.find((s) => s.foodSafe?.state === 1)
              : undefined;
        return (
          <div
            id="live-probe-safecook-banner"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.45rem',
              padding: '0.45rem 0.75rem',
              borderRadius: 10,
              background: bg,
              border: `1px solid ${border}`,
              fontSize: '0.8rem',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span style={{ fontWeight: 700, color: accent }}>
              SafeCook: {fs.stateLabel}
            </span>
            <span style={{ color: 'var(--text-secondary)' }}>
              {safeSample
                ? `Reached at ${new Date(safeSample.timestampSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} (${formatTemp(safeSample.coreC, tempUnit)})`
                : fs.logReduction > 0
                  ? `${fs.logReduction.toFixed(1)} log reduction`
                  : fs.secondsAboveThreshold > 0
                    ? `${fs.secondsAboveThreshold}s above threshold`
                    : 'Monitoring pasteurization…'}
            </span>
          </div>
        );
      })()}

      {(latest || source !== 'idle') && (() => {
        // #4 Live rate of rise (°/min) over the last ~60s of samples
        let rateLabel: string | null = null;
        if (samples.length >= 2) {
          const last = samples[samples.length - 1];
          const ref = samples.find((s) => last.timestampSec - s.timestampSec <= 60) || samples[0];
          const dtMin = (last.timestampSec - ref.timestampSec) / 60;
          if (dtMin >= 0.08) {
            const dT = tempUnit === 'f' ? ((last.coreC - ref.coreC) * 9) / 5 : last.coreC - ref.coreC;
            const rate = dT / dtMin;
            rateLabel = `${rate >= 0 ? '+' : ''}${rate.toFixed(1)}°${tempUnit.toUpperCase()}/min`;
          }
        }
        // Progress bar from starting core temp toward pull target
        const startC = samples[0]?.coreC;
        const progressPct =
          latest && startC != null && targetC != null && targetC > startC
            ? Math.max(0, Math.min(100, Math.round(((latest.coreC - startC) / (targetC - startC)) * 100)))
            : null;
        return (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))',
            gap: '0.65rem',
          }}
        >
          <div
            style={{
              background: 'linear-gradient(135deg, rgba(245,158,11,0.18) 0%, var(--bg-input) 75%)',
              padding: '0.8rem 0.95rem',
              borderRadius: 12,
              border: `1px solid ${alertFired ? 'rgba(16,185,129,0.55)' : 'rgba(245,158,11,0.45)'}`,
              boxShadow: alertFired ? '0 2px 12px rgba(16,185,129,0.14)' : '0 2px 10px rgba(245,158,11,0.09)',
              display: 'grid',
              gap: '0.2rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.67rem', fontWeight: 700, color: alertFired ? '#10b981' : '#f59e0b', letterSpacing: '0.07em' }}>CORE</span>
              {rateLabel && (
                <span style={{ fontSize: '0.66rem', color: 'var(--text-secondary)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rateLabel}</span>
              )}
            </div>
            <div id="live-probe-core-temp" style={{ fontSize: '1.7rem', fontWeight: 800, color: alertFired ? 'var(--success)' : '#f59e0b', lineHeight: 1.15, fontVariantNumeric: 'tabular-nums' }}>
              {formatTemp(latest?.coreC, tempUnit)}
            </div>
            {progressPct != null && (
              <div style={{ height: 4, borderRadius: 999, background: 'rgba(245,158,11,0.18)', overflow: 'hidden', marginTop: 3 }}>
                <div style={{ width: `${progressPct}%`, height: '100%', background: progressPct >= 100 ? '#10b981' : '#f59e0b', transition: 'width 0.3s ease' }} />
              </div>
            )}
          </div>
          <div style={{ background: 'linear-gradient(135deg, rgba(239,68,68,0.08) 0%, var(--bg-input) 75%)', padding: '0.8rem 0.95rem', borderRadius: 12, border: '1px solid rgba(239,68,68,0.28)' }}>
            <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#ef4444', letterSpacing: '0.07em' }}>SURFACE</div>
            <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: 3, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>{formatTemp(latest?.surfaceC, tempUnit)}</div>
          </div>
          <div style={{ background: 'linear-gradient(135deg, rgba(59,130,246,0.08) 0%, var(--bg-input) 75%)', padding: '0.8rem 0.95rem', borderRadius: 12, border: '1px solid rgba(59,130,246,0.28)' }}>
            <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#60a5fa', letterSpacing: '0.07em' }}>AMBIENT</div>
            <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: 3, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>{formatTemp(latest?.ambientC, tempUnit)}</div>
          </div>
          {(() => {
            const pred = latest?.prediction;
            const predSetpoint = pred?.setpointC ?? null;
            const predStart = pred?.heatStartC ?? null;
            const predPct =
              predSetpoint != null && predStart != null && predSetpoint > predStart && latest?.coreC != null
                ? Math.max(0, Math.min(100, Math.round(((latest.coreC - predStart) / (predSetpoint - predStart)) * 100)))
                : progressPct;
            const displayText =
              pred?.secondsRemaining != null
                ? formatPredictionDuration(pred.secondsRemaining)
                : predPct != null && pred?.stateLabel !== 'Instant Read'
                  ? `${predPct}%`
                  : pred?.stateLabel && pred.stateLabel !== 'Instant Read'
                    ? pred.stateLabel
                    : predPct != null
                      ? `${predPct}%`
                      : pred?.stateLabel || '—';
            const subParts: string[] = [];
            if (pred?.secondsRemaining != null) {
              subParts.push(
                new Date(Date.now() + pred.secondsRemaining * 1000).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })
              );
              if (predPct != null) subParts.push(`${predPct}%`);
            } else if (pred?.stateLabel && pred.stateLabel !== 'Instant Read') {
              subParts.push(pred.stateLabel);
            }
            if (predSetpoint != null) subParts.push(formatTemp(predSetpoint, tempUnit));
            return (
              <div style={{ background: 'linear-gradient(135deg, rgba(16,185,129,0.09) 0%, var(--bg-input) 75%)', padding: '0.8rem 0.95rem', borderRadius: 12, border: '1px solid rgba(16,185,129,0.28)' }}>
                <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#10b981', letterSpacing: '0.07em' }}>ETA (PROBE)</div>
                <div id="live-probe-prediction" style={{ fontSize: '1.1rem', fontWeight: 700, color: pred?.secondsRemaining != null || predPct != null ? '#10b981' : 'var(--text-secondary)', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                  {displayText}
                </div>
                {subParts.length > 0 && (
                  <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                    {subParts.join(' · ')}
                  </div>
                )}
                {predPct != null && (
                  <div style={{ height: 4, borderRadius: 999, background: 'rgba(16,185,129,0.18)', overflow: 'hidden', marginTop: 4 }}>
                    <div style={{ width: `${predPct}%`, height: '100%', background: '#10b981', transition: 'width 0.3s ease' }} />
                  </div>
                )}
              </div>
            );
          })()}
          {(() => {
            const sampleSpanSec =
              samples.length >= 2
                ? Math.max(0, Math.round(samples[samples.length - 1].timestampSec - samples[0].timestampSec))
                : 0;
            const rawStart = sessionStartRef.current;
            const startMs = rawStart != null ? (rawStart < 1e12 ? rawStart * 1000 : rawStart) : null;
            const firstSampleMs =
              samples.length > 0 && samples[0].timestampSec > 1e9
                ? samples[0].timestampSec * 1000
                : null;
            const anchorMs =
              firstSampleMs != null && startMs != null
                ? Math.min(firstSampleMs, startMs)
                : firstSampleMs ?? startMs;
            const liveSpanSec =
              anchorMs != null && nowTs >= anchorMs
                ? Math.max(0, Math.floor((nowTs - anchorMs) / 1000))
                : 0;
            // Guard against any corrupted/uninitialized timestamp spans (> 7 days)
            const elapsedSec = Math.max(sampleSpanSec, liveSpanSec) < 7 * 86400
              ? Math.max(sampleSpanSec, liveSpanSec)
              : sampleSpanSec;
            const h = Math.floor(elapsedSec / 3600);
            const m = Math.floor((elapsedSec % 3600) / 60);
            const s = elapsedSec % 60;
            const elapsedLabel =
              samples.length === 0 && anchorMs == null
                ? '—'
                : h > 0
                  ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
                  : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            const startedAtMs =
              anchorMs != null && elapsedSec === Math.max(sampleSpanSec, liveSpanSec)
                ? anchorMs
                : samples.length > 0
                  ? nowTs - elapsedSec * 1000
                  : null;
            return (
              <div style={{ background: 'linear-gradient(135deg, rgba(139,92,246,0.10) 0%, var(--bg-input) 75%)', padding: '0.8rem 0.95rem', borderRadius: 12, border: '1px solid rgba(139,92,246,0.28)' }}>
                <div style={{ fontSize: '0.67rem', fontWeight: 700, color: '#a78bfa', letterSpacing: '0.07em' }}>ELAPSED</div>
                <div id="live-probe-elapsed" style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: 3, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>
                  {elapsedLabel}
                </div>
                {startedAtMs != null && (
                  <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                    Started {new Date(startedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                )}
              </div>
            );
          })()}
          <div style={{ background: 'var(--bg-input)', padding: '0.8rem 0.95rem', borderRadius: 12, border: `1px solid ${targetC != null ? 'rgba(245,158,11,0.38)' : 'var(--border)'}` }}>
            <div style={{ fontSize: '0.67rem', fontWeight: 700, color: targetC != null ? '#f59e0b' : 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 3, letterSpacing: '0.07em' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Bell size={11} /> REST START (°{tempUnit.toUpperCase()})
              </span>
              {latest?.prediction?.setpointC != null && (
                <span style={{ fontSize: '0.62rem', color: '#10b981', fontWeight: 700 }}>PROBE</span>
              )}
            </div>
            <input
              id="probe-pull-target-input"
              type="number"
              className="input"
              placeholder={tempUnit === 'f' ? '120' : '49'}
              value={targetInput}
              onFocus={() => {
                targetInputFocusedRef.current = true;
              }}
              onBlur={() => {
                targetInputFocusedRef.current = false;
              }}
              onChange={(e) => {
                setTargetInput(e.target.value);
                setAlertFired(false);
              }}
              style={{ padding: '0.3rem 0.5rem', fontSize: '1rem', fontWeight: 700, width: '100%', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}
            />
            {latest && pullTempC == null && (
              <button
                type="button"
                id="probe-mark-pulled-quick-btn"
                className="btn btn-secondary btn-sm"
                style={{ width: '100%', justifyContent: 'center', minHeight: 28, fontSize: '0.72rem', marginTop: 6 }}
                onClick={() => {
                  markCookPulled(latest.coreC);
                }}
              >
                Mark Pulled / Rest
              </button>
            )}
          </div>
        </div>
        );
      })()}

      {selectedRecipe && (() => {
        const safeCookId = detectRecipeSafeCookProduct(selectedRecipe);
        const safeCookLabel =
          safeCookId != null
            ? SAFECOOK_SIMPLIFIED_PRODUCTS.find((p) => p.id === safeCookId)?.label ?? null
            : null;
        const hasPull = selectedRecipe.pull_temp_c != null && Number.isFinite(selectedRecipe.pull_temp_c);
        const hasCook = selectedRecipe.desired_cook_temp_c != null && Number.isFinite(selectedRecipe.desired_cook_temp_c);
        if (!hasPull && !hasCook && !safeCookLabel) return null;
        const isConnected =
          (isNativeAndroidBleAvailable() && gattState === 'connected') ||
          Boolean(bleDeviceRef.current?.gatt?.connected);
        return (
          <div
            id="probe-recipe-preset-banner"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.45rem',
              padding: '0.5rem 0.75rem',
              borderRadius: 10,
              background: 'rgba(245, 158, 11, 0.08)',
              border: '1px solid rgba(245, 158, 11, 0.25)',
              fontSize: '0.78rem',
              color: 'var(--text-primary)',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem' }}>
              <span style={{ fontWeight: 700, color: '#f59e0b' }}>Recipe Preset:</span>
              {hasPull && <span className="badge">Rest Start {formatTemp(selectedRecipe.pull_temp_c, tempUnit)}</span>}
              {hasCook && <span className="badge">Cook {formatTemp(selectedRecipe.desired_cook_temp_c, tempUnit)}</span>}
              {safeCookLabel && <span className="badge">SafeCook: {safeCookLabel}</span>}
            </div>
            <span style={{ fontSize: '0.72rem', color: isConnected ? '#10b981' : 'var(--text-muted)', fontWeight: 600 }}>
              {isConnected ? 'Auto-applied to probe' : 'Ready for probe'}
            </span>
          </div>
        );
      })()}

      {source === 'idle' && !scanning && samples.length === 0 && (
        <div
          style={{
            padding: '1.5rem 1.1rem',
            borderRadius: 12,
            border: '1px dashed var(--border)',
            background: 'radial-gradient(circle at top, rgba(245,158,11,0.08), transparent 65%), var(--bg-input)',
            textAlign: 'center',
            color: 'var(--text-secondary)',
            fontSize: '0.84rem',
            display: 'grid',
            justifyItems: 'center',
            gap: '0.4rem',
          }}
        >
          <span
            style={{
              width: 40,
              height: 40,
              borderRadius: '50%',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(245,158,11,0.14)',
              color: '#f59e0b',
              border: '1px solid rgba(245,158,11,0.28)',
            }}
          >
            <Bluetooth size={18} />
          </span>
          <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.94rem' }}>
            No probe connected
          </div>
          <div style={{ maxWidth: 460, lineHeight: 1.45 }}>
            {isAndroid ? (
              <>Tap <strong>Bluetooth</strong> for passive live readings, <strong>Scan Nearby</strong> to pick from MeatNet devices, or <strong>Live Stream</strong> to watch remotely.</>
            ) : (
              <>Connect from your phone to relay live here, then tap <strong>Live Stream</strong> — or tap <strong>Bluetooth</strong> if this computer has BLE.</>
            )}
          </div>
        </div>
      )}

      {showAllSensors && latest?.rawSensorsC && latest.rawSensorsC.length > 0 && (
        <div
          id="live-probe-all-sensors"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(72px, 1fr))',
            gap: '0.35rem',
          }}
        >
          {latest.rawSensorsC.map((val, i) => (
            <div
              key={i}
              style={{
                background: 'var(--bg-input)',
                padding: '0.3rem 0.45rem',
                borderRadius: 6,
                textAlign: 'center',
                fontSize: '0.75rem',
              }}
            >
              <div style={{ fontSize: '0.64rem', color: 'var(--text-muted)' }}>T{i + 1}</div>
              <div style={{ fontWeight: 700 }}>{formatTemp(val, tempUnit)}</div>
            </div>
          ))}
        </div>
      )}

      {liveChart && (
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              id="probe-toggle-rate-btn"
              className={`btn btn-sm ${showLiveRate ? 'btn-primary' : 'btn-ghost'}`}
              style={{ fontSize: '0.7rem', minHeight: 26, padding: '0 0.55rem' }}
              onClick={() => setShowLiveRate((v) => !v)}
            >
              Rate (°{tempUnit.toUpperCase()}/min)
            </button>
            {liveChart.downsampled && (
              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                LTTB: {liveChart.plottedPoints}/{liveChart.totalPoints} pts
              </span>
            )}
          </div>
          <div style={{ height: 255, background: 'var(--bg-input)', borderRadius: 12, padding: '0.75rem 0.85rem', border: '1px solid var(--border)' }}>
            <Line data={liveChart.data} options={liveChart.options} />
          </div>
        </div>
      )}

      {(samples.length > 0 || source !== 'idle') && (
        <div style={{ display: 'grid', gap: '0.5rem', borderTop: '1px solid var(--border)', paddingTop: '0.65rem' }}>
          {samples.length > 0 && showSaveDetails && (
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ display: 'inline-flex', gap: 2 }} aria-label="Cook rating">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{
                      padding: '0.15rem 0.25rem',
                      minHeight: 30,
                      fontSize: '1rem',
                      color: (cookRating ?? 0) >= star ? '#f59e0b' : 'var(--text-muted)',
                    }}
                    onClick={() => setCookRating((prev) => (prev === star ? null : star))}
                    title={`Rate ${star} star${star === 1 ? '' : 's'}`}
                  >
                    {(cookRating ?? 0) >= star ? '★' : '☆'}
                  </button>
                ))}
              </div>
              <input
                type="text"
                id="probe-cook-note-input"
                className="input"
                placeholder="Optional cook note (e.g. rest start temp, crust, seasoning)…"
                value={cookNote}
                onChange={(e) => setCookNote(e.target.value)}
                style={{ flex: '1 1 200px', minHeight: 34, fontSize: '0.82rem', padding: '0.3rem 0.6rem' }}
              />
              <select
                id="probe-cook-source-select"
                className="input"
                aria-label="Cook source"
                value={cookSource}
                onChange={(e) => setCookSource(e.target.value)}
                style={{ flex: '0 1 165px', minHeight: 34, fontSize: '0.82rem', padding: '0.3rem 0.5rem' }}
              >
                <option value="">Cook method (optional)</option>
                {COOK_SOURCE_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.options.map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <input
                type="number"
                step="1"
                id="probe-cook-temp-input"
                className="input"
                aria-label={`Cook temp (°${tempUnit.toUpperCase()})`}
                placeholder={`Set °${tempUnit.toUpperCase()}`}
                value={cookTemp}
                onChange={(e) => setCookTemp(e.target.value)}
                style={{ width: 96, minHeight: 34, fontSize: '0.82rem', padding: '0.3rem 0.5rem' }}
              />
              <select
                id="probe-cook-outcome-select"
                className="input"
                aria-label="Outcome"
                value={cookOutcome}
                onChange={(e) => setCookOutcome(e.target.value)}
                style={{ flex: '0 1 140px', minHeight: 34, fontSize: '0.82rem', padding: '0.3rem 0.5rem' }}
              >
                <option value="">Outcome (optional)</option>
                {COOK_OUTCOMES.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
              <input
                type="text"
                id="probe-cook-weight-input"
                className="input"
                aria-label="Cut weight or thickness"
                placeholder="Weight / thickness"
                value={cookCutWeight}
                onChange={(e) => setCookCutWeight(e.target.value)}
                style={{ flex: '0 1 140px', minHeight: 34, fontSize: '0.82rem', padding: '0.3rem 0.5rem' }}
              />
              <input
                type="text"
                id="probe-cook-fuel-input"
                className="input"
                aria-label="Fuel or smoke setup"
                placeholder="Wood / fuel (optional)"
                value={cookFuelSetup}
                onChange={(e) => setCookFuelSetup(e.target.value)}
                style={{ flex: '0 1 155px', minHeight: 34, fontSize: '0.82rem', padding: '0.3rem 0.5rem' }}
              />
              <label className="btn btn-secondary btn-sm" style={{ cursor: uploadingCookPhoto ? 'wait' : 'pointer', minHeight: 34, fontSize: '0.78rem' }}>
                <span>{uploadingCookPhoto ? 'Uploading…' : cookPhoto ? 'Replace Photo' : 'Add Photo'}</span>
                <input
                  type="file"
                  accept="image/*"
                  aria-label="Cook photo"
                  style={{ display: 'none' }}
                  disabled={uploadingCookPhoto}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setUploadingCookPhoto(true);
                    try {
                      const uploaded = await api.uploadFile(file);
                      setCookPhoto(uploaded);
                    } catch (err: any) {
                      setError(err?.message || 'Failed to upload cook photo.');
                    } finally {
                      setUploadingCookPhoto(false);
                    }
                  }}
                />
              </label>
              {cookPhoto && (() => {
                const src = resolveUploadUrl(cookPhoto);
                if (!src) return null;
                return (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <img src={src} alt="Cook preview" style={{ width: 30, height: 30, borderRadius: 5, objectFit: 'cover', border: '1px solid var(--border)' }} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCookPhoto(null)} style={{ padding: '0.1rem 0.3rem', fontSize: '0.72rem' }}>
                      ✕
                    </button>
                  </span>
                );
              })()}
            </div>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {samples.length > 0 && (
            <button
              type="button"
              id="probe-toggle-note-btn"
              className={`btn btn-sm ${showSaveDetails ? 'btn-primary' : 'btn-ghost'}`}
              style={{ minHeight: 42, justifyContent: 'center', fontSize: '0.8rem' }}
              onClick={() => setShowSaveDetails((v) => !v)}
            >
              {cookRating != null || cookNote.trim() ? 'Note / Rating ✓' : '+ Note / Rating'}
            </button>
          )}
          <button
            type="button"
            id="probe-end-save-btn"
            className="btn btn-primary btn-sm"
            style={{ flex: '2 1 180px', minHeight: 42, justifyContent: 'center', fontWeight: 700 }}
            disabled={saving || samples.length === 0}
            onClick={handleEndAndSaveCook}
            title={samples.length === 0 ? 'Waiting for readings before saving' : 'Disconnect probe and save this session to the Cook Log'}
          >
            <Save size={15} /> {saving ? 'Saving…' : `End & Save Cook${samples.length > 0 ? ` (${samples.length})` : ''}`}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ flex: '1 1 100px', minHeight: 42, justifyContent: 'center' }}
            onClick={() => {
              if (samples.length > 0 && !window.confirm(`Discard this live cook session (${samples.length} readings)?`)) {
                return;
              }
              handleDisconnect();
              setSamples([]);
              try { sessionStorage.removeItem(LIVE_SESSION_KEY); } catch {}
              setAlertFired(false);
              setPacketCount(0);
              setLastUpdatedAt(null);
              pullTempCRef.current = null;
              prevHighLowAlarmingRef.current = false;
              prevPredictionModeRef.current = 0;
              setPullTempC(null);
              setRestStartedAt(null);
              setRestElapsedSec(0);
              setCookRating(null);
              setCookNote('');
              setCookSource('');
              setCookTemp('');
              setCookOutcome('');
              setCookCutWeight('');
              setCookFuelSetup('');
              setCookPhoto(null);
            }}
          >
            <Trash2 size={15} /> Discard
          </button>
          </div>
        </div>
      )}

      {showProbeSettings && (
        <div
          id="probe-settings-panel"
          style={{
            background: 'var(--bg-input)',
            padding: '0.9rem',
            borderRadius: 10,
            border: '1px solid var(--border)',
            display: 'grid',
            gap: '0.8rem',
            fontSize: '0.84rem',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '0.3rem',
              background: 'var(--bg-card)',
              padding: '0.25rem',
              borderRadius: 8,
              border: '1px solid var(--border)',
            }}
          >
            <button
              type="button"
              className={`btn btn-sm ${settingsTab === 'cook' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ minHeight: 32, justifyContent: 'center', fontWeight: 600, fontSize: '0.78rem' }}
              onClick={() => setSettingsTab('cook')}
            >
              Cook Config
            </button>
            <button
              type="button"
              className={`btn btn-sm ${settingsTab === 'connection' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ minHeight: 32, justifyContent: 'center', fontWeight: 600, fontSize: '0.78rem' }}
              onClick={() => setSettingsTab('connection')}
            >
              Connection &amp; Info
            </button>
          </div>

          {settingsTab === 'connection' && (
          <div
            style={{
              display: 'grid',
              gap: '0.55rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.45rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>
                  Probe Device Configuration (Bluetooth UART)
                </span>
                <span
                  id="probe-gatt-state-badge"
                  className="badge"
                  style={{
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    background:
                      gattState === 'connected'
                        ? 'rgba(16, 185, 129, 0.16)'
                        : gattState === 'connecting' || gattState === 'reconnecting'
                          ? 'rgba(245, 158, 11, 0.16)'
                          : 'rgba(148, 163, 184, 0.16)',
                    color:
                      gattState === 'connected'
                        ? '#10b981'
                        : gattState === 'connecting' || gattState === 'reconnecting'
                          ? '#f59e0b'
                          : 'var(--text-secondary)',
                  }}
                >
                  {gattState === 'connected'
                    ? 'GATT Connected'
                    : gattState === 'reconnecting'
                      ? 'Reconnecting…'
                      : gattState === 'connecting'
                        ? 'Connecting…'
                        : 'Disconnected'}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                {rememberedDevice && (
                  <button
                    type="button"
                    id="probe-reconnect-ble-btn"
                    className="btn btn-primary btn-sm"
                    style={{ fontSize: '0.74rem', minHeight: 32 }}
                    onClick={handleReconnectBle}
                    title="Reconnect via GATT without the picker. On Chrome, enable chrome://flags/#enable-web-bluetooth-new-permissions-backend to remember devices across reloads."
                  >
                    <Bluetooth size={13} /> Reconnect (GATT){rememberedDevice.name ? `: ${rememberedDevice.name}` : ''}
                  </button>
                )}
                <button
                  type="button"
                  id="probe-sync-logs-btn"
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: '0.74rem', minHeight: 32 }}
                  disabled={syncingLogs || sendingConfig}
                  onClick={handleSyncProbeLogs}
                  title="Download missing historic temperature readings from the probe's onboard memory over GATT UART"
                >
                  <RotateCcw size={13} /> {syncingLogs ? 'Syncing…' : 'Catch Up / Sync Logs'}
                </button>
                <button
                  type="button"
                  id="probe-connect-gatt-btn"
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: '0.74rem', minHeight: 32 }}
                  onClick={() => handleConnectBle(false)}
                  title="Open a direct GATT connection for writing settings to the probe"
                >
                  <Bluetooth size={13} /> Connect via Bluetooth (GATT)
                </button>
                {(!isAndroid || isNativeAndroidBleAvailable()) && (
                  <button
                    type="button"
                    id="probe-scan-nearby-btn"
                    className={`btn btn-sm ${scanning ? 'btn-primary' : 'btn-ghost'}`}
                    style={{ fontSize: '0.74rem', minHeight: 32 }}
                    onClick={() => {
                      if (scanning) {
                        stopLeScan();
                        setStatus(null);
                      } else {
                        handleStartLeScan();
                      }
                    }}
                    title="Experimental MeatNet scanner (may be blocked by desktop Chrome permission bugs)"
                  >
                    <Radar size={13} /> {scanning ? 'Stop Scan' : 'Scan Nearby (Experimental)'}
                  </button>
                )}
              </div>
            </div>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                userSelect: 'none',
              }}
              title="Include Combustion Display and Booster (MeatNet) nodes in the Bluetooth picker. Note: Chrome's native picker does not let web pages sort by signal strength."
            >
              <input
                id="probe-meatnet-toggle"
                type="checkbox"
                checked={includeMeatNet}
                onChange={(e) => setIncludeMeatNet(e.target.checked)}
              />
              Include Display / Booster (MeatNet) in Bluetooth picker
            </label>

            {(deviceInfo || latest?.sessionId != null || latest?.samplePeriodMs != null) && (
              <div
                id="probe-device-info"
                style={{
                  borderTop: '1px solid var(--border)',
                  paddingTop: '0.6rem',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '0.5rem 1rem',
                  fontSize: '0.76rem',
                  color: 'var(--text-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {deviceInfo?.serial && <span>Serial: <strong>{deviceInfo.serial}</strong></span>}
                {deviceInfo?.fwRev && <span>FW: <strong>{deviceInfo.fwRev}</strong></span>}
                {deviceInfo?.hwRev && <span>HW: <strong>{deviceInfo.hwRev}</strong></span>}
                {latest?.sessionId != null && (
                  <span>
                    Session: <strong>0x{latest.sessionId.toString(16).toUpperCase().padStart(8, '0')}</strong>
                  </span>
                )}
                {latest?.samplePeriodMs != null && (
                  <span>Sample period: <strong>{(latest.samplePeriodMs / 1000).toFixed(1)}s</strong></span>
                )}
              </div>
            )}

            {isNativeAndroidBleAvailable() && (() => {
              const bridge = getNativeBleBridge();
              return (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.45rem',
                    padding: '0.5rem 0.65rem',
                    borderRadius: 8,
                    background: 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.28)',
                    fontSize: '0.76rem',
                  }}
                >
                  <span>
                    <strong>Native Android BLE active</strong>
                    {bridge ? ` · v${bridge.getVersionName()}` : ''}
                  </span>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.7rem', minHeight: 28, padding: '0 0.5rem' }}
                      onClick={() => bridge?.changeServerUrl()}
                    >
                      Server URL
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.7rem', minHeight: 28, padding: '0 0.5rem' }}
                      onClick={() => bridge?.checkForUpdate()}
                    >
                      Check Update
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: '0.7rem', minHeight: 28, padding: '0 0.5rem' }}
                      onClick={() => requestNativeBatteryExemption()}
                    >
                      Battery
                    </button>
                  </div>
                </div>
              );
            })()}

            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.5rem',
                borderTop: '1px solid var(--border)',
                paddingTop: '0.6rem',
                fontSize: '0.78rem',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                id="probe-prefer-passive-ble-toggle"
                checked={preferPassiveBle}
                onChange={(e) => {
                  const next = e.target.checked;
                  setPreferPassiveBle(next);
                  try {
                    if (next) localStorage.setItem(PREFER_PASSIVE_BLE_KEY, '1');
                    else localStorage.removeItem(PREFER_PASSIVE_BLE_KEY);
                  } catch {}
                }}
                style={{ marginTop: 2 }}
              />
              <span>
                <strong>Prefer Passive BLE (skip GATT)</strong>
                <span style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginTop: 1 }}>
                  Connects instantly via BLE advertisements instead of waiting for GATT. Recommended on Android Chrome 159; turn off to re-test direct GATT controls.
                </span>
              </span>
            </label>

            <div
              id="probe-ble-diagnostics"
              style={{
                borderTop: '1px solid var(--border)',
                paddingTop: '0.6rem',
                display: 'grid',
                gap: '0.4rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                <button
                  type="button"
                  id="probe-toggle-diag-btn"
                  className="btn btn-ghost btn-sm"
                  style={{ fontSize: '0.72rem', minHeight: 28, padding: '0 0.5rem' }}
                  onClick={() => setShowDiag((v) => !v)}
                >
                  {showDiag ? 'Hide' : 'Show'} BLE Diagnostics ({diagCount})
                </button>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <button
                    type="button"
                    id="probe-copy-diag-btn"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.72rem', minHeight: 28, padding: '0 0.55rem' }}
                    onClick={() => {
                      const text = bleDiagRef.current
                        .map((e) => `${e.ts} [${e.level.toUpperCase()}] ${e.op}: ${e.detail}`)
                        .join('\n');
                      navigator.clipboard?.writeText(text || '(no BLE events recorded yet)').catch(() => {});
                    }}
                  >
                    Copy Log
                  </button>
                  <button
                    type="button"
                    id="probe-clear-diag-btn"
                    className="btn btn-ghost btn-sm"
                    style={{ fontSize: '0.72rem', minHeight: 28, padding: '0 0.45rem' }}
                    onClick={() => {
                      bleDiagRef.current = [];
                      (window as any).__combustionBleDiag = [];
                      setDiagCount(0);
                    }}
                  >
                    Clear
                  </button>
                </div>
              </div>
              {showDiag && (
                <pre
                  id="probe-diag-log"
                  style={{
                    margin: 0,
                    maxHeight: 180,
                    overflow: 'auto',
                    fontSize: '0.68rem',
                    lineHeight: 1.35,
                    padding: '0.5rem 0.6rem',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.45)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-secondary)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {bleDiagRef.current.length === 0
                    ? 'No BLE events recorded yet.'
                    : bleDiagRef.current
                        .slice(-60)
                        .map((e) => `${e.ts.slice(11, 23)} [${e.level}] ${e.op}: ${e.detail}`)
                        .join('\n')}
                </pre>
              )}
            </div>
          </div>
          )}

          {settingsTab === 'cook' && (
          <div style={{ display: 'grid', gap: '0.8rem' }}>
          {onToggleAllSensors && (
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                fontSize: '0.8rem',
                fontWeight: 600,
                color: showAllSensors ? '#f59e0b' : 'var(--text-secondary)',
                cursor: 'pointer',
                userSelect: 'none',
              }}
              title="Show all 8 individual probe sensors (T1–T8) in live view and cook history charts"
            >
              <input
                id="combustion-advanced-toggle"
                type="checkbox"
                checked={showAllSensors}
                onChange={(e) => onToggleAllSensors(e.target.checked)}
              />
              All Sensors (T1–T8)
            </label>
          )}
          {/* Quick pull temperature presets for one-tap mobile setup */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
            {[
              { label: 'Rare', c: 46 },
              { label: 'Med Rare', c: 49 },
              { label: 'Medium', c: 55 },
              { label: 'Pork', c: 58 },
              { label: 'Poultry', c: 74 },
            ].map((preset) => {
              const displayVal = tempUnit === 'f' ? Math.round((preset.c * 9) / 5 + 32) : preset.c;
              return (
                <button
                  key={preset.label}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: '0.76rem', minHeight: 34, padding: '0.2rem 0.55rem' }}
                  onClick={() => {
                    setTargetInput(String(displayVal));
                    setAlertFired(false);
                  }}
                >
                  {preset.label} {displayVal}°{tempUnit.toUpperCase()}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem', alignItems: 'end' }}>
            <label style={{ display: 'grid', gap: '0.25rem' }}>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Target (°{tempUnit.toUpperCase()})</span>
              <input
                type="number"
                className="input"
                placeholder={tempUnit === 'f' ? '129' : '54'}
                value={targetInput}
                onChange={(e) => {
                  setTargetInput(e.target.value);
                  setAlertFired(false);
                }}
                style={{ width: '100%', padding: '0.45rem 0.6rem', fontSize: '0.92rem', minHeight: 40 }}
              />
            </label>
            <label style={{ display: 'grid', gap: '0.25rem' }}>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Prediction Mode</span>
              <select
                className="input"
                value={predictionMode}
                onChange={(e) => setPredictionMode(Number(e.target.value) as 0 | 1 | 2)}
                style={{ width: '100%', padding: '0.45rem 0.6rem', fontSize: '0.88rem', minHeight: 40 }}
              >
                <option value={1}>Time to Removal</option>
                <option value={2}>Removal & Resting</option>
                <option value={0}>Prediction Off</option>
              </select>
            </label>
            <button
              type="button"
              id="probe-apply-prediction-btn"
              className="btn btn-primary btn-sm"
              style={{ minHeight: 40, justifyContent: 'center', fontWeight: 700 }}
              disabled={sendingConfig || (predictionMode !== 0 && targetC == null)}
              onClick={() => {
                const c = predictionMode === 0 ? 0 : (targetC ?? 54);
                const label =
                  predictionMode === 0
                    ? 'Prediction turned off on probe.'
                    : `Target set to ${formatTemp(c, tempUnit)} on probe!`;
                sendUartCommand(buildPredictionFrame(c, predictionMode), label);
              }}
            >
              Apply to Probe
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem', alignItems: 'end', borderTop: '1px solid var(--border)', paddingTop: '0.65rem' }}>
            <label style={{ display: 'grid', gap: '0.25rem' }}>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>SafeCook (USDA)</span>
              <select
                id="probe-safecook-select"
                className="input"
                value={safeCookProduct}
                onChange={(e) => setSafeCookProduct(Number(e.target.value))}
                style={{ width: '100%', padding: '0.45rem 0.6rem', fontSize: '0.88rem', minHeight: 40 }}
              >
                {SAFECOOK_SIMPLIFIED_PRODUCTS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              id="probe-apply-safecook-btn"
              className="btn btn-secondary btn-sm"
              style={{ minHeight: 40, justifyContent: 'center' }}
              disabled={sendingConfig}
              onClick={() => {
                const name = SAFECOOK_SIMPLIFIED_PRODUCTS.find((p) => p.id === safeCookProduct)?.label || 'SafeCook';
                sendUartCommand(
                  buildFoodSafeFrame(safeCookProduct),
                  `SafeCook configured: ${name}`
                );
              }}
            >
              Set SafeCook
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ minHeight: 40, justifyContent: 'center' }}
              disabled={sendingConfig}
              onClick={() => sendUartCommand(buildResetFoodSafeFrame(), 'SafeCook timer reset.')}
              title="Reset SafeCook log reduction and timer on the probe"
            >
              <RotateCcw size={14} /> Reset SafeCook
            </button>
          </div>

          {configStatus && (
            <div style={{ color: '#10b981', fontWeight: 600, fontSize: '0.82rem' }}>{configStatus}</div>
          )}
          </div>
          )}
        </div>
      )}
    </div>
  );
};
