import React, { useEffect, useState, useRef, useMemo } from 'react';
import Papa from 'papaparse';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { Activity, Download, RotateCcw, TrendingUp, Upload, Clock, X, FileText, GitCompare } from 'lucide-react';
import { resolveUploadUrl } from '../api';
import type { CookLogEntry } from '../types';
import { printNativeHtml } from '../utils/nativeBle';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend
);

interface CombustionChartProps {
  csvUrl: string;
  tempUnit: 'c' | 'f';
  recipeTitle?: string;
  previousCsvUrl?: string | null;
  cookLogs?: CookLogEntry[];
  onApplyCookTime?: (cookTimeText: string) => void | Promise<void>;
  onApplyRecipeTemps?: (temps: { pullTempC: number | null; finalTempC: number | null }) => void | Promise<void>;
  showAllSensors?: boolean;
  pullTempC?: number | null;
}

export interface ExtractedCookMetrics {
  cook_duration_sec: number;
  rest_duration_sec: number | null;
  pull_temp_c: number | null;
  peak_temp_c: number;
  carryover_c: number | null;
}

export function extractCombustionMetricsFromCsv(csvText: string): ExtractedCookMetrics | null {
  try {
    const parsed = parseCombustionCsv(csvText);
    const summary = detectCombustionEvents(parsed, 'c');
    if (!summary) return null;
    return {
      cook_duration_sec: Math.round(summary.cookDurationSec),
      rest_duration_sec: summary.restDurationSec != null ? Math.round(summary.restDurationSec) : null,
      pull_temp_c: summary.pullCoreC != null ? Math.round(summary.pullCoreC * 10) / 10 : null,
      peak_temp_c: Math.round(summary.peakCoreC * 10) / 10,
      carryover_c: summary.carryoverC != null ? Math.round(summary.carryoverC * 10) / 10 : null,
    };
  } catch {
    return null;
  }
}

interface AnnotationMarker {
  index: number;
  label: string;
  color: string;
  position?: 'top' | 'bottom';
}

interface ParsedCombustionData {
  timestampsSec: number[];
  coreC: (number | null)[];
  surfaceC: (number | null)[];
  ambientC: (number | null)[];
  rawSensorsC: (number | null)[][];
}

interface CombustionPhaseSummary {
  cookStartIdx: number;
  pullIdx: number | null;
  peakIdx: number;
  probeRemovedIdx: number | null;
  stallStartIdx: number | null;
  stallEndIdx: number | null;
  cookDurationSec: number;
  restDurationSec: number | null;
  stallDurationSec: number | null;
  peakCoreC: number;
  pullCoreC: number | null;
  carryoverC: number | null;
  maxSurfaceCoreDeltaC: number | null;
  probeRemovedSec: number | null;
  markers: AnnotationMarker[];
}

type ZoomPhase = 'all' | 'cook' | 'rest' | 'stall';

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins < 60) {
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function formatRecipeCookTime(seconds: number): string {
  const totalMins = Math.max(1, Math.round(seconds / 60));
  if (totalMins < 60) return `${totalMins} min`;
  const hrs = Math.floor(totalMins / 60);
  const rem = totalMins % 60;
  return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

function parseCombustionCsv(csvText: string): ParsedCombustionData {
  const lines = csvText.split('\n');
  const headerIdx = lines.findIndex((l) => l.startsWith('Timestamp'));
  if (headerIdx === -1) {
    throw new Error('Invalid Combustion CSV format: Timestamp column not found');
  }

  const dataText = lines.slice(headerIdx).join('\n');
  const parsed = Papa.parse<any>(dataText, {
    header: true,
    dynamicTyping: true,
    skipEmptyLines: true,
  });

  const rows = parsed.data;
  if (!rows || rows.length === 0) {
    throw new Error('No temperature data points found in CSV');
  }

  const toNum = (val: any): number | null =>
    val === undefined || val === null || val === '' || isNaN(Number(val)) ? null : Number(val);

  const rawSensorsC: (number | null)[][] = Array.from({ length: 8 }, (_, idx) => {
    const col = `T${idx + 1}`;
    return rows.map((r) => toNum(r[col]));
  });

  return {
    timestampsSec: rows.map((r) => parseFloat(r['Timestamp']) || 0),
    coreC: rows.map((r) => toNum(r['VirtualCoreTemperature'])),
    surfaceC: rows.map((r) => toNum(r['VirtualSurfaceTemperature'])),
    ambientC: rows.map((r) => toNum(r['VirtualAmbientTemperature'])),
    rawSensorsC,
  };
}

function detectCookStartIdx(timestampsSec: number[], ambientC: (number | null)[]): number {
  const baselineAmb = ambientC.find((v) => v != null) ?? 22;
  for (let i = 0; i < timestampsSec.length; i++) {
    const a = ambientC[i];
    if (a != null && (a >= 45 || a - baselineAmb >= 15)) {
      return i;
    }
  }
  return 0;
}

function detectCombustionEvents(
  data: ParsedCombustionData,
  tempUnit: 'c' | 'f',
  manualPullTempC?: number | null
): CombustionPhaseSummary | null {
  const { timestampsSec, coreC, surfaceC, ambientC } = data;
  const n = timestampsSec.length;
  if (n < 3) return null;

  const fmtTemp = (c: number) =>
    tempUnit === 'f' ? `${((c * 9) / 5 + 32).toFixed(1)}°F` : `${c.toFixed(1)}°C`;

  // 1. Cook Start
  const cookStartIdx = detectCookStartIdx(timestampsSec, ambientC);

  // 2. Peak Core Temperature
  let peakIdx = cookStartIdx;
  let peakCoreC = -Infinity;
  for (let i = cookStartIdx; i < n; i++) {
    const c = coreC[i];
    if (c != null && c > peakCoreC) {
      peakCoreC = c;
      peakIdx = i;
    }
  }
  if (!Number.isFinite(peakCoreC)) return null;

  // 3. Peak Ambient & Pull / Rest detection
  let maxAmbC = -Infinity;
  let maxAmbIdx = cookStartIdx;
  for (let i = cookStartIdx; i < n; i++) {
    const a = ambientC[i];
    if (a != null && a > maxAmbC) {
      maxAmbC = a;
      maxAmbIdx = i;
    }
  }

  let pullIdx: number | null = null;
  if (maxAmbC >= 60) {
    const restThreshold = Math.max(45, Math.min(maxAmbC - 25, maxAmbC * 0.6));
    for (let i = maxAmbIdx; i < n - 3; i++) {
      const a = ambientC[i];
      if (a != null && a <= restThreshold) {
        let stayedLow = true;
        const checkEnd = Math.min(n, i + 6);
        for (let j = i; j < checkEnd; j++) {
          const aj = ambientC[j];
          if (aj != null && aj > restThreshold + 12) {
            stayedLow = false;
            break;
          }
        }
        if (stayedLow) {
          pullIdx = i;
          break;
        }
      }
    }
  }

  // 3b. Manual pull temperature override: locate where the rising core curve reaches manualPullTempC
  const hasManualPull = manualPullTempC != null && Number.isFinite(manualPullTempC);
  if (hasManualPull) {
    let matchedIdx: number | null = null;
    let prevIdx: number | null = null;
    for (let i = cookStartIdx; i <= peakIdx; i++) {
      const ci = coreC[i];
      if (ci == null) continue;
      if (ci >= manualPullTempC) {
        if (prevIdx != null && coreC[prevIdx] != null) {
          const prevDiff = Math.abs(coreC[prevIdx]! - manualPullTempC);
          const currDiff = Math.abs(ci - manualPullTempC);
          matchedIdx = prevDiff <= currDiff ? prevIdx : i;
        } else {
          matchedIdx = i;
        }
        break;
      }
      prevIdx = i;
    }
    if (matchedIdx == null) {
      let bestIdx = peakIdx;
      let bestDiff = Infinity;
      for (let i = cookStartIdx; i <= peakIdx; i++) {
        const ci = coreC[i];
        if (ci == null) continue;
        const diff = Math.abs(ci - manualPullTempC);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }
      matchedIdx = bestIdx;
    }
    pullIdx = matchedIdx;
  }

  // 4. Probe Removed detection
  let probeRemovedIdx: number | null = null;
  const searchRemovedFrom = Math.max(peakIdx, pullIdx ?? 0);
  if (peakCoreC >= 45 && searchRemovedFrom < n - 1) {
    for (let i = searchRemovedFrom; i < n - 1; i++) {
      const ci = coreC[i];
      if (ci == null) continue;
      for (let j = i + 1; j < n && timestampsSec[j] - timestampsSec[i] <= 60; j++) {
        const cj = coreC[j];
        if (cj != null && ci - cj >= 8) {
          probeRemovedIdx = i;
          break;
        }
      }
      if (probeRemovedIdx != null) break;
      const si = surfaceC[i];
      if (ci <= 32 && (si == null || si <= 34)) {
        probeRemovedIdx = i;
        break;
      }
    }
  }

  // 5. BBQ Stall detection (core stays within 2.5°C band inside 68–76°C for >= 15 min)
  const cookEndIdx = pullIdx ?? peakIdx;
  let stallStartIdx: number | null = null;
  let stallEndIdx: number | null = null;
  let bestStallDur = 0;
  for (let i = cookStartIdx; i < cookEndIdx; i++) {
    const ci = coreC[i];
    if (ci == null || ci < 68 || ci > 76) continue;
    let minC = ci;
    let maxC = ci;
    let j = i + 1;
    while (j <= cookEndIdx) {
      const cj = coreC[j];
      if (cj == null) {
        j++;
        continue;
      }
      const nextMin = Math.min(minC, cj);
      const nextMax = Math.max(maxC, cj);
      if (nextMax - nextMin > 2.5 || cj < 66 || cj > 78) break;
      minC = nextMin;
      maxC = nextMax;
      j++;
    }
    const end = j - 1;
    const dur = timestampsSec[end] - timestampsSec[i];
    if (dur >= 900 && dur > bestStallDur) {
      bestStallDur = dur;
      stallStartIdx = i;
      stallEndIdx = end;
    }
  }

  // 6. Max Surface-to-Core ΔT during cook phase
  let maxSurfaceCoreDeltaC: number | null = null;
  for (let i = cookStartIdx; i <= cookEndIdx; i++) {
    const s = surfaceC[i];
    const c = coreC[i];
    if (s != null && c != null) {
      const delta = s - c;
      if (maxSurfaceCoreDeltaC == null || delta > maxSurfaceCoreDeltaC) {
        maxSurfaceCoreDeltaC = delta;
      }
    }
  }

  // 7. Ambient event markers (lid open / flip / flare-up during cook, max 4)
  const ambientEvents: AnnotationMarker[] = [];
  let lastEventTs = -Infinity;
  for (let i = cookStartIdx + 2; i < cookEndIdx - 2 && ambientEvents.length < 4; i++) {
    const prev = ambientC[i - 2];
    const curr = ambientC[i];
    const next = ambientC[Math.min(cookEndIdx, i + 4)];
    if (prev == null || curr == null || next == null) continue;
    if (timestampsSec[i] - lastEventTs < 120) continue;
    const drop = prev - curr;
    const spike = curr - prev;
    if (drop >= 18 && Math.abs(next - prev) <= 18) {
      ambientEvents.push({ index: i, label: 'Lid / Flip', color: '#38bdf8', position: 'top' });
      lastEventTs = timestampsSec[i];
    } else if (spike >= 25 && Math.abs(next - prev) <= 22) {
      ambientEvents.push({ index: i, label: 'Flare-up', color: '#fb923c', position: 'top' });
      lastEventTs = timestampsSec[i];
    }
  }

  const endIdx = probeRemovedIdx ?? n - 1;
  const cookDurationSec = Math.max(0, timestampsSec[cookEndIdx] - timestampsSec[cookStartIdx]);
  const restDurationSec =
    pullIdx != null && endIdx > pullIdx
      ? Math.max(0, timestampsSec[endIdx] - timestampsSec[pullIdx])
      : null;

  const pullCoreC = hasManualPull
    ? manualPullTempC!
    : pullIdx != null
      ? coreC[pullIdx]
      : null;
  const carryoverC =
    pullCoreC != null && peakCoreC >= pullCoreC ? peakCoreC - pullCoreC : null;

  const markers: AnnotationMarker[] = [...ambientEvents];
  if (cookStartIdx > 0) {
    markers.push({ index: cookStartIdx, label: 'Cook Start', color: '#22c55e', position: 'top' });
  }
  if (stallStartIdx != null) {
    markers.push({ index: stallStartIdx, label: 'BBQ Stall', color: '#eab308', position: 'bottom' });
  }
  if (pullIdx != null) {
    markers.push({
      index: pullIdx,
      label: pullCoreC != null ? `Rest Start (${fmtTemp(pullCoreC)})` : 'Rest Start',
      color: '#f59e0b',
      position: 'top',
    });
  }
  if (peakIdx !== pullIdx && peakIdx !== probeRemovedIdx) {
    markers.push({
      index: peakIdx,
      label: `Peak ${fmtTemp(peakCoreC)}`,
      color: '#ef4444',
      position: 'bottom',
    });
  }
  if (probeRemovedIdx != null) {
    markers.push({
      index: probeRemovedIdx,
      label: 'Probe Removed',
      color: '#a855f7',
      position: 'top',
    });
  }

  return {
    cookStartIdx,
    pullIdx,
    peakIdx,
    probeRemovedIdx,
    stallStartIdx,
    stallEndIdx,
    cookDurationSec,
    restDurationSec,
    stallDurationSec: bestStallDur > 0 ? bestStallDur : null,
    peakCoreC,
    pullCoreC,
    carryoverC,
    maxSurfaceCoreDeltaC,
    probeRemovedSec: probeRemovedIdx != null ? timestampsSec[probeRemovedIdx] : null,
    markers,
  };
}

function computeRatePerMin(timestampsSec: number[], coreC: (number | null)[], tempUnit: 'c' | 'f'): (number | null)[] {
  const n = timestampsSec.length;
  const windowHalf = Math.min(3, Math.floor(n / 4));
  const out: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - windowHalf);
    const hi = Math.min(n - 1, i + windowHalf);
    const cLo = coreC[lo];
    const cHi = coreC[hi];
    const dtMin = (timestampsSec[hi] - timestampsSec[lo]) / 60;
    if (cLo != null && cHi != null && dtMin > 0.05) {
      const dC = cHi - cLo;
      const rate = (tempUnit === 'f' ? (dC * 9) / 5 : dC) / dtMin;
      out[i] = Math.round(rate * 100) / 100;
    }
  }
  return out;
}

export const CombustionChart: React.FC<CombustionChartProps> = ({
  csvUrl,
  tempUnit,
  recipeTitle,
  previousCsvUrl,
  cookLogs,
  onApplyCookTime,
  onApplyRecipeTemps,
  showAllSensors = false,
  pullTempC = null,
}) => {
  const [rawData, setRawData] = useState<ParsedCombustionData | null>(null);
  const [compareData, setCompareData] = useState<{ name: string; data: ParsedCombustionData } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoomPhase, setZoomPhase] = useState<ZoomPhase>('all');
  const [showRateOfRise, setShowRateOfRise] = useState(false);
  const [targetTempInput, setTargetTempInput] = useState('');
  const [applyingCookTime, setApplyingCookTime] = useState(false);
  const [applyingRecipeTemps, setApplyingRecipeTemps] = useState(false);
  const chartRef = useRef<any>(null);
  const compareInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let isCancelled = false;
    setLoading(true);
    setError(null);
    setZoomPhase('all');

    const fullUrl = resolveUploadUrl(csvUrl);
    if (!fullUrl) {
      setError('Invalid or untrusted CSV URL');
      setLoading(false);
      return;
    }

    fetch(fullUrl, { credentials: 'same-origin' })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load CSV file');
        return res.text();
      })
      .then((csvText) => {
        if (isCancelled) return;
        const parsed = parseCombustionCsv(csvText);
        (window as any).combustionRawData = parsed;
        setRawData(parsed);
        setLoading(false);
      })
      .catch((err) => {
        if (!isCancelled) {
          setError(err.message || 'Error parsing combustion data');
          setLoading(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [csvUrl]);

  const annotations = useMemo(
    () => (rawData ? detectCombustionEvents(rawData, tempUnit, pullTempC) : null),
    [rawData, tempUnit, pullTempC]
  );

  // Target temp in °C (parsed from user input in active unit)
  const targetTempC = useMemo(() => {
    const val = parseFloat(targetTempInput);
    if (!Number.isFinite(val) || val <= 0) return null;
    return tempUnit === 'f' ? ((val - 32) * 5) / 9 : val;
  }, [targetTempInput, tempUnit]);

  // Hold time above target temp (seconds)
  const holdAboveTargetSec = useMemo(() => {
    if (!rawData || targetTempC == null) return null;
    let total = 0;
    for (let i = 1; i < rawData.timestampsSec.length; i++) {
      const prev = rawData.coreC[i - 1];
      const curr = rawData.coreC[i];
      if (prev != null && curr != null && prev >= targetTempC && curr >= targetTempC) {
        total += Math.max(0, rawData.timestampsSec[i] - rawData.timestampsSec[i - 1]);
      }
    }
    return total;
  }, [rawData, targetTempC]);

  // Slice range for click-to-zoom phase view
  const [sliceStart, sliceEnd] = useMemo(() => {
    if (!rawData || !annotations) return [0, 0];
    const last = rawData.timestampsSec.length - 1;
    if (zoomPhase === 'cook') {
      const end = annotations.pullIdx ?? annotations.peakIdx;
      return [Math.max(0, annotations.cookStartIdx - 2), Math.min(last, end + 2)];
    }
    if (zoomPhase === 'rest' && annotations.pullIdx != null) {
      const end = annotations.probeRemovedIdx ?? last;
      return [Math.max(0, annotations.pullIdx - 2), Math.min(last, end + 2)];
    }
    if (zoomPhase === 'stall' && annotations.stallStartIdx != null && annotations.stallEndIdx != null) {
      return [Math.max(0, annotations.stallStartIdx - 3), Math.min(last, annotations.stallEndIdx + 3)];
    }
    return [0, last];
  }, [rawData, annotations, zoomPhase]);

  const convertTemp = (val: number | null) => {
    if (val === null) return null;
    return tempUnit === 'f' ? (val * 9) / 5 + 32 : val;
  };

  const chartData = useMemo(() => {
    if (!rawData) return null;
    const endExcl = sliceEnd + 1;
    const tsSlice = rawData.timestampsSec.slice(sliceStart, endExcl);
    const coreCSlice = rawData.coreC.slice(sliceStart, endExcl);
    const surfCSlice = rawData.surfaceC.slice(sliceStart, endExcl);
    const ambCSlice = rawData.ambientC.slice(sliceStart, endExcl);

    const datasets: any[] = [
      {
        label: `Core (°${tempUnit.toUpperCase()})`,
        data: coreCSlice.map(convertTemp),
        borderColor: '#ef4444',
        backgroundColor: 'rgba(239, 68, 68, 0.1)',
        tension: 0.2,
        pointRadius: 0,
        borderWidth: 2,
        yAxisID: 'y',
      },
      {
        label: `Surface (°${tempUnit.toUpperCase()})`,
        data: surfCSlice.map(convertTemp),
        borderColor: '#f59e0b',
        backgroundColor: 'rgba(245, 158, 11, 0.1)',
        tension: 0.2,
        pointRadius: 0,
        borderWidth: 2,
        yAxisID: 'y',
      },
      {
        label: `Ambient (°${tempUnit.toUpperCase()})`,
        data: ambCSlice.map(convertTemp),
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59, 130, 246, 0.1)',
        tension: 0.2,
        pointRadius: 0,
        borderWidth: 2,
        yAxisID: 'y',
      },
    ];

    if (showAllSensors && rawData.rawSensorsC) {
      const sensorColors = ['#f97316', '#fb923c', '#eab308', '#a3e635', '#22c55e', '#14b8a6', '#06b6d4', '#818cf8'];
      rawData.rawSensorsC.forEach((series, i) => {
        const sliced = series.slice(sliceStart, endExcl);
        if (sliced.some((v) => v != null)) {
          datasets.push({
            label: `T${i + 1}`,
            data: sliced.map(convertTemp),
            borderColor: sensorColors[i],
            backgroundColor: 'transparent',
            tension: 0.2,
            pointRadius: 0,
            borderWidth: 1.1,
            borderDash: [2, 2],
            yAxisID: 'y',
          });
        }
      });
    }

    if (showRateOfRise) {
      const rates = computeRatePerMin(tsSlice, coreCSlice, tempUnit);
      const cookStartOrig = annotations?.cookStartIdx ?? 0;
      const maskedRates = rates.map((val, idx) =>
        sliceStart + idx < cookStartOrig ? null : val
      );
      datasets.push({
        label: `Rate (°${tempUnit.toUpperCase()}/min)`,
        data: maskedRates,
        borderColor: '#10b981',
        backgroundColor: 'transparent',
        borderDash: [4, 3],
        tension: 0.3,
        pointRadius: 0,
        borderWidth: 1.5,
        yAxisID: 'yRate',
      });
    }

    if (compareData && annotations) {
      const cmpStartIdx = detectCookStartIdx(compareData.data.timestampsSec, compareData.data.ambientC);
      const cmpBaseTs = compareData.data.timestampsSec[cmpStartIdx] ?? 0;
      const baseTs = rawData.timestampsSec[annotations.cookStartIdx] ?? 0;
      const cmpPoints = compareData.data.timestampsSec
        .slice(cmpStartIdx)
        .map((t, idx) => ({
          relSec: t - cmpBaseTs,
          core: compareData.data.coreC[cmpStartIdx + idx],
        }));

      const aligned = tsSlice.map((ts) => {
        const rel = ts - baseTs;
        if (rel < 0 || cmpPoints.length === 0) return null;
        // Find nearest timestamp in comparison cook
        let best = cmpPoints[0];
        let bestDiff = Math.abs(best.relSec - rel);
        for (let k = 1; k < cmpPoints.length; k++) {
          const diff = Math.abs(cmpPoints[k].relSec - rel);
          if (diff < bestDiff) {
            best = cmpPoints[k];
            bestDiff = diff;
          } else if (cmpPoints[k].relSec > rel) {
            break;
          }
        }
        return bestDiff <= 30 ? convertTemp(best.core) : null;
      });

      datasets.push({
        label: `Compare: ${compareData.name} Core`,
        data: aligned,
        borderColor: '#06b6d4',
        backgroundColor: 'transparent',
        borderDash: [6, 4],
        tension: 0.2,
        pointRadius: 0,
        borderWidth: 2,
        yAxisID: 'y',
      });
    }

    return {
      labels: tsSlice.map((ts) => (ts / 60).toFixed(1)),
      datasets,
    };
  }, [rawData, annotations, sliceStart, sliceEnd, tempUnit, showRateOfRise, compareData]);

  const options = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: false as const,
      interaction: {
        mode: 'index' as const,
        intersect: false,
      },
      layout: { padding: { top: 6, right: 8, bottom: 2, left: 0 } },
      scales: {
        x: {
          border: { display: false },
          title: {
            display: true,
            text: 'Time (min)',
            color: '#94a3b8',
            font: { size: 11, weight: 600 },
          },
          grid: {
            display: false,
          },
          ticks: { color: '#94a3b8', maxRotation: 0, maxTicksLimit: 10, font: { size: 10.5 } },
        },
        y: {
          position: 'left' as const,
          border: { display: false },
          title: {
            display: true,
            text: `Temperature (°${tempUnit.toUpperCase()})`,
            color: '#94a3b8',
            font: { size: 11, weight: 600 },
          },
          grid: {
            color: 'rgba(148, 163, 184, 0.09)',
          },
          ticks: { color: '#94a3b8', padding: 6, font: { size: 10.5 } },
        },
        ...(showRateOfRise
          ? {
              yRate: {
                position: 'right' as const,
                border: { display: false },
                title: {
                  display: true,
                  text: `Rate (°${tempUnit.toUpperCase()}/min)`,
                  color: '#10b981',
                  font: { size: 11, weight: 600 },
                },
                grid: { drawOnChartArea: false },
                ticks: { color: '#10b981', padding: 6, font: { size: 10.5 } },
              },
            }
          : {}),
      },
      plugins: {
        legend: {
          position: 'top' as const,
          align: 'start' as const,
          labels: {
            color: '#cbd5e1',
            usePointStyle: true,
            pointStyle: 'circle' as const,
            boxWidth: 7,
            boxHeight: 7,
            padding: 14,
            font: { size: 11, weight: 600 },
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
          titleFont: { size: 11, weight: 700 },
          bodyFont: { size: 11.5 },
        },
      },
    }),
    [tempUnit, showRateOfRise]
  );

  const pluginStateRef = useRef({
    annotations,
    sliceStart,
    sliceEnd,
    targetTempC,
    tempUnit,
  });
  pluginStateRef.current = {
    annotations,
    sliceStart,
    sliceEnd,
    targetTempC,
    tempUnit,
  };

  useEffect(() => {
    if (chartRef.current && typeof chartRef.current.update === 'function') {
      chartRef.current.update('none');
    }
  }, [annotations, sliceStart, sliceEnd, targetTempC, tempUnit]);

  const annotationsPlugin = useMemo(
    () => ({
      id: 'combustionAnnotations',
      beforeDatasetsDraw(chart: any) {
        const { annotations: curAnnotations, sliceStart: curSliceStart, sliceEnd: curSliceEnd } = pluginStateRef.current;
        if (!curAnnotations) return;
        const { ctx, chartArea, scales } = chart;
        if (!chartArea || !scales?.x) return;
        const xScale = scales.x;
        const maxLocalIdx = (chart.data.labels?.length ?? 1) - 1;
        const toLocal = (idx: number) => idx - curSliceStart;

        const drawBand = (startOrig: number, endOrig: number, color: string) => {
          const lo = Math.max(0, Math.min(maxLocalIdx, toLocal(startOrig)));
          const hi = Math.max(0, Math.min(maxLocalIdx, toLocal(endOrig)));
          if (hi <= lo) return;
          const x1 = xScale.getPixelForValue(lo);
          const x2 = xScale.getPixelForValue(hi);
          if (x2 > x1) {
            ctx.fillStyle = color;
            ctx.fillRect(x1, chartArea.top, x2 - x1, chartArea.bottom - chartArea.top);
          }
        };

        ctx.save();
        // Cooking band
        drawBand(curAnnotations.cookStartIdx, curAnnotations.pullIdx ?? curAnnotations.peakIdx, 'rgba(249, 115, 22, 0.06)');
        // BBQ Stall band
        if (curAnnotations.stallStartIdx != null && curAnnotations.stallEndIdx != null) {
          drawBand(curAnnotations.stallStartIdx, curAnnotations.stallEndIdx, 'rgba(234, 179, 8, 0.14)');
        }
        // Resting band
        if (curAnnotations.pullIdx != null) {
          const restEnd = curAnnotations.probeRemovedIdx ?? curSliceEnd;
          drawBand(curAnnotations.pullIdx, restEnd, 'rgba(59, 130, 246, 0.08)');
        }
        ctx.restore();
      },
      afterDatasetsDraw(chart: any) {
        const {
          annotations: curAnnotations,
          sliceStart: curSliceStart,
          sliceEnd: curSliceEnd,
          targetTempC: curTargetTempC,
          tempUnit: curTempUnit,
        } = pluginStateRef.current;
        const { ctx, chartArea, scales } = chart;
        if (!chartArea || !scales?.x || !scales?.y) return;
        const xScale = scales.x;
        const yScale = scales.y;

        ctx.save();
        ctx.font = '600 10px system-ui, -apple-system, sans-serif';
        ctx.textBaseline = 'middle';

        // Horizontal target temp line
        if (curTargetTempC != null) {
          const targetDisplay = curTempUnit === 'f' ? (curTargetTempC * 9) / 5 + 32 : curTargetTempC;
          const y = yScale.getPixelForValue(targetDisplay);
          if (y >= chartArea.top && y <= chartArea.bottom) {
            ctx.beginPath();
            ctx.setLineDash([6, 4]);
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = '#14b8a6';
            ctx.moveTo(chartArea.left, y);
            ctx.lineTo(chartArea.right, y);
            ctx.stroke();
            ctx.setLineDash([]);

            const label = `Target ${targetDisplay.toFixed(1)}°${curTempUnit.toUpperCase()}`;
            const w = ctx.measureText(label).width + 10;
            const py = Math.max(chartArea.top + 2, y - 18);
            ctx.fillStyle = '#0d9488';
            ctx.fillRect(chartArea.right - w - 4, py, w, 15);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(label, chartArea.right - w + 1, py + 7.5);
          }
        }

        // Vertical event markers
        if (curAnnotations) {
          for (const marker of curAnnotations.markers) {
            const localIdx = marker.index - curSliceStart;
            if (localIdx < 0 || localIdx > curSliceEnd - curSliceStart) continue;
            const x = xScale.getPixelForValue(localIdx);
            if (x < chartArea.left || x > chartArea.right) continue;

            ctx.beginPath();
            ctx.setLineDash([4, 4]);
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = marker.color;
            ctx.moveTo(x, chartArea.top);
            ctx.lineTo(x, chartArea.bottom);
            ctx.stroke();
            ctx.setLineDash([]);

            const padX = 5;
            const textW = ctx.measureText(marker.label).width;
            const pillW = textW + padX * 2;
            const pillH = 16;
            let pillX = x - pillW / 2;
            if (pillX < chartArea.left + 2) pillX = chartArea.left + 2;
            if (pillX + pillW > chartArea.right - 2) pillX = chartArea.right - pillW - 2;
            const pillY = marker.position === 'bottom' ? chartArea.bottom - pillH - 4 : chartArea.top + 4;

            ctx.fillStyle = marker.color;
            ctx.beginPath();
            if (typeof (ctx as any).roundRect === 'function') {
              (ctx as any).roundRect(pillX, pillY, pillW, pillH, 4);
            } else {
              ctx.rect(pillX, pillY, pillW, pillH);
            }
            ctx.fill();

            ctx.fillStyle = '#ffffff';
            ctx.fillText(marker.label, pillX + padX, pillY + pillH / 2);
          }
        }
        ctx.restore();
      },
    }),
    []
  );

  useEffect(() => {
    if (chartRef.current) {
      (window as any).combustionChart = chartRef.current;
    }
  }, [chartData, tempUnit]);

  const avgHistoricalCarryoverC = useMemo(() => {
    const vals = (cookLogs || [])
      .map((l) => l.carryover_c)
      .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0.5);
    if (vals.length === 0) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }, [cookLogs]);

  const handleLoadPreviousComparison = async () => {
    if (!previousCsvUrl) return;
    const safeUrl = resolveUploadUrl(previousCsvUrl);
    if (!safeUrl) {
      setError('Invalid or untrusted previous cook CSV URL');
      return;
    }
    try {
      const res = await fetch(safeUrl, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Failed to load previous cook CSV');
      const text = await res.text();
      const parsed = parseCombustionCsv(text);
      setCompareData({ name: 'Previous Cook', data: parsed });
    } catch (err: any) {
      setError(err.message || 'Unable to load previous cook CSV');
    }
  };

  const handleExportReport = () => {
    const chart = chartRef.current;
    if (!chart || typeof chart.toBase64Image !== 'function' || !annotations) return;
    const rawImgUrl = String(chart.toBase64Image('image/png', 1) || '');
    const safeImgUrl = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(rawImgUrl) ? rawImgUrl : '';
    const fmtT = (c: number) =>
      tempUnit === 'f' ? `${((c * 9) / 5 + 32).toFixed(1)}°F` : `${c.toFixed(1)}°C`;
    const latest = cookLogs && cookLogs.length > 0 ? cookLogs[0] : null;
    const rawTitle = recipeTitle || 'Cook Report';
    const safeTitle = escapeHtml(rawTitle);
    const safeDocTitle = escapeHtml(`Cook Report - ${recipeTitle || 'Recipe'}`);
    const safeGeneratedAt = escapeHtml(new Date().toLocaleDateString());
    const safeRating = latest?.rating != null ? escapeHtml(String(latest.rating)) : '';
    const safeNote = latest?.note ? escapeHtml(latest.note) : '';
    const safeCookDur = escapeHtml(formatDuration(annotations.cookDurationSec));
    const safeRestDur = annotations.restDurationSec != null ? escapeHtml(formatDuration(annotations.restDurationSec)) : '';
    const safePeakCore = escapeHtml(fmtT(annotations.peakCoreC));
    const safePullCore = annotations.pullCoreC != null ? escapeHtml(fmtT(annotations.pullCoreC)) : '';
    const safeCarryover =
      annotations.carryoverC != null
        ? escapeHtml(
            `+${(tempUnit === 'f' ? (annotations.carryoverC * 9) / 5 : annotations.carryoverC).toFixed(1)}°${tempUnit.toUpperCase()}`
          )
        : '';
    const reportHtml = `<!doctype html><html><head><meta charset="utf-8"><title>${safeDocTitle}</title>
      <style>
        body{font-family:system-ui,-apple-system,sans-serif;max-width:780px;margin:2rem auto;color:#111827;padding:0 1rem}
        h1{margin:0 0 .25rem} .sub{color:#6b7280;margin-bottom:1.25rem;font-size:.9rem}
        .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:.75rem;margin-bottom:1.25rem}
        .card{border:1px solid #e5e7eb;border-radius:8px;padding:.65rem .8rem;background:#f9fafb}
        .lbl{font-size:.75rem;color:#6b7280;text-transform:uppercase} .val{font-size:1.1rem;font-weight:700;margin-top:.15rem}
        img{width:100%;border:1px solid #e5e7eb;border-radius:8px;background:#0f172a}
        @media print{button{display:none}}
      </style></head><body>
      <h1>${safeTitle}</h1>
      <div class="sub">Combustion Predictive Thermometer Cook Report · Generated ${safeGeneratedAt}</div>
      <div class="grid">
        <div class="card"><div class="lbl">Cook Time</div><div class="val">${safeCookDur}</div></div>
        ${safeRestDur ? `<div class="card"><div class="lbl">Rest Time</div><div class="val">${safeRestDur}</div></div>` : ''}
        <div class="card"><div class="lbl">Peak Core</div><div class="val">${safePeakCore}</div></div>
        ${safePullCore ? `<div class="card"><div class="lbl">Rest Start Temp</div><div class="val">${safePullCore}</div></div>` : ''}
        ${safeCarryover ? `<div class="card"><div class="lbl">Carryover</div><div class="val">${safeCarryover}</div></div>` : ''}
      </div>
      ${safeImgUrl ? `<img src="${safeImgUrl}" alt="Combustion Chart" />` : ''}
      ${latest ? `<div style="margin-top:1rem;padding:.75rem;border:1px solid #e5e7eb;border-radius:8px"><strong>Latest Cook Log</strong>${safeRating ? ` · ${safeRating}/5 ★` : ''}${safeNote ? `<p style="margin:.4rem 0 0">${safeNote}</p>` : ''}</div>` : ''}
      <div style="margin-top:1.25rem"><button onclick="window.print()" style="padding:.5rem 1rem;cursor:pointer">Print / Save PDF</button></div>
      </body></html>`;
    if (printNativeHtml(reportHtml, `Cook Report - ${recipeTitle || 'Recipe'}`)) {
      return;
    }
    const blob = new Blob([reportHtml], { type: 'text/html;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    const win = window.open(blobUrl, '_blank', 'noopener,noreferrer,width=860,height=680');
    if (!win) {
      URL.revokeObjectURL(blobUrl);
      return;
    }
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  };

  const handleExportPng = () => {
    const chart = chartRef.current;
    if (!chart || typeof chart.toBase64Image !== 'function') return;
    const url = chart.toBase64Image('image/png', 1);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'combustion-chart.png';
    a.click();
  };

  const handleCompareFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseCombustionCsv(String(reader.result || ''));
        setCompareData({ name: file.name.replace(/\.csv$/i, ''), data: parsed });
      } catch (err: any) {
        setError(err.message || 'Invalid comparison CSV');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  if (loading) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
        Loading combustion thermometer data...
      </div>
    );
  }

  if (error || !chartData) {
    return (
      <div style={{ padding: '1.5rem', background: 'rgba(239, 68, 68, 0.1)', borderRadius: 'var(--radius-md)', color: 'var(--danger)' }}>
        {error || 'Unable to render temperature chart'}
      </div>
    );
  }

  const fmtDelta = (c: number) =>
    tempUnit === 'f' ? `+${((c * 9) / 5).toFixed(1)}°F` : `+${c.toFixed(1)}°C`;
  const fmtTempVal = (c: number) =>
    tempUnit === 'f' ? `${((c * 9) / 5 + 32).toFixed(1)}°F` : `${c.toFixed(1)}°C`;

  const phaseBtnStyle = (active: boolean): React.CSSProperties => ({
    cursor: 'pointer',
    background: active ? 'rgba(249, 115, 22, 0.18)' : 'transparent',
    border: active ? '1px solid var(--accent)' : '1px solid transparent',
    borderRadius: '6px',
    padding: '0.15rem 0.45rem',
    color: 'var(--text-secondary)',
    fontSize: '0.8rem',
  });

  return (
    <div style={{ width: '100%', position: 'relative' }}>
      {/* Header & Controls */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.55rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--accent)', fontWeight: 600 }}>
          <Activity size={18} />
          <span>Combustion Predictive Thermometer Profile</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            Target:
            <input
              id="combustion-target-temp"
              type="number"
              step="0.5"
              placeholder={`°${tempUnit.toUpperCase()}`}
              value={targetTempInput}
              onChange={(e) => setTargetTempInput(e.target.value)}
              className="input"
              style={{ width: '68px', padding: '0.2rem 0.4rem', fontSize: '0.78rem' }}
            />
          </label>

          <button
            type="button"
            id="combustion-rate-toggle"
            className={`btn btn-sm ${showRateOfRise ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setShowRateOfRise((v) => !v)}
            style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
            title="Toggle core heating/cooling rate (°/min)"
          >
            <TrendingUp size={13} /> Rate
          </button>

          <input
            ref={compareInputRef}
            id="combustion-compare-input"
            type="file"
            accept=".csv,text/csv"
            onChange={handleCompareFile}
            style={{ display: 'none' }}
          />
          {previousCsvUrl && !compareData && (
            <button
              type="button"
              id="combustion-compare-prev-btn"
              className="btn btn-secondary btn-sm"
              onClick={handleLoadPreviousComparison}
              style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
              title="Overlay your previous logged cook CSV aligned at Cook Start"
            >
              <GitCompare size={13} /> Compare Prev
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => compareInputRef.current?.click()}
            style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
            title="Overlay a second Combustion CSV aligned at Cook Start"
          >
            <Upload size={13} /> Compare CSV
          </button>
          {compareData && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setCompareData(null)}
              style={{ fontSize: '0.75rem', padding: '0.2rem 0.45rem' }}
              title={`Clear comparison (${compareData.name})`}
            >
              <X size={13} /> {compareData.name}
            </button>
          )}

          {zoomPhase !== 'all' && (
            <button
              type="button"
              id="combustion-reset-zoom-btn"
              className="btn btn-secondary btn-sm"
              onClick={() => setZoomPhase('all')}
              style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
            >
              <RotateCcw size={13} /> Reset Zoom
            </button>
          )}

          <button
            type="button"
            id="combustion-export-png-btn"
            className="btn btn-secondary btn-sm"
            onClick={handleExportPng}
            style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
            title="Download annotated chart as PNG"
          >
            <Download size={13} /> PNG
          </button>
          <button
            type="button"
            id="combustion-report-btn"
            className="btn btn-secondary btn-sm"
            onClick={handleExportReport}
            style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
            title="Open printable shareable Cook Report card"
          >
            <FileText size={13} /> Report
          </button>
        </div>
      </div>

      {/* Automatic Annotations & Click-to-Zoom Summary Strip */}
      {annotations && (
        <div
          id="combustion-annotations-summary"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '0.45rem 0.85rem',
            alignItems: 'center',
            padding: '0.45rem 0.7rem',
            marginBottom: '0.6rem',
            borderRadius: '8px',
            background: 'rgba(148, 163, 184, 0.08)',
            border: '1px solid var(--border-color)',
            fontSize: '0.8rem',
            color: 'var(--text-secondary)',
          }}
        >
          <button
            type="button"
            style={phaseBtnStyle(zoomPhase === 'cook')}
            onClick={() => setZoomPhase((z) => (z === 'cook' ? 'all' : 'cook'))}
            title="Click to zoom into the cooking phase"
          >
            <strong style={{ color: '#f97316' }}>Cook:</strong> {formatDuration(annotations.cookDurationSec)}
          </button>

          {annotations.stallDurationSec != null && (
            <button
              type="button"
              style={phaseBtnStyle(zoomPhase === 'stall')}
              onClick={() => setZoomPhase((z) => (z === 'stall' ? 'all' : 'stall'))}
              title="Click to zoom into the BBQ stall plateau"
            >
              <strong style={{ color: '#eab308' }}>Stall:</strong> {formatDuration(annotations.stallDurationSec)}
            </button>
          )}

          {annotations.restDurationSec != null && (
            <button
              type="button"
              style={phaseBtnStyle(zoomPhase === 'rest')}
              onClick={() => setZoomPhase((z) => (z === 'rest' ? 'all' : 'rest'))}
              title="Click to zoom into the resting phase"
            >
              <strong style={{ color: '#3b82f6' }}>Rest:</strong> {formatDuration(annotations.restDurationSec)}
            </button>
          )}

          {annotations.pullCoreC != null && (
            <span className="combustion-pull-summary">
              <strong style={{ color: '#f59e0b' }}>Rest Start:</strong> {fmtTempVal(annotations.pullCoreC)}
            </span>
          )}

          <span>
            <strong style={{ color: '#ef4444' }}>Peak Core:</strong> {fmtTempVal(annotations.peakCoreC)}
            {annotations.carryoverC != null && annotations.carryoverC >= 0.5 && (
              <span style={{ color: 'var(--text-muted)' }}> ({fmtDelta(annotations.carryoverC)} carryover)</span>
            )}
          </span>

          {annotations.maxSurfaceCoreDeltaC != null && annotations.maxSurfaceCoreDeltaC > 0 && (
            <span>
              <strong style={{ color: '#f59e0b' }}>Max ΔT:</strong>{' '}
              {tempUnit === 'f'
                ? `${((annotations.maxSurfaceCoreDeltaC * 9) / 5).toFixed(1)}°F`
                : `${annotations.maxSurfaceCoreDeltaC.toFixed(1)}°C`}
            </span>
          )}

          <span>
            <strong style={{ color: '#a855f7' }}>Probe Removed:</strong>{' '}
            {annotations.probeRemovedSec != null
              ? `${(annotations.probeRemovedSec / 60).toFixed(1)} min`
              : 'Not detected'}
          </span>

          {targetTempC != null && holdAboveTargetSec != null && (
            <span>
              <strong style={{ color: '#14b8a6' }}>Hold ≥ target:</strong>{' '}
              {formatDuration(holdAboveTargetSec)}
            </span>
          )}

          {avgHistoricalCarryoverC != null && (
            <span id="combustion-carryover-predictor">
              <strong style={{ color: '#22c55e' }}>Avg Carryover:</strong>{' '}
              {fmtDelta(avgHistoricalCarryoverC)}
              {targetTempC != null && (
                <span style={{ color: 'var(--text-muted)' }}>
                  {' '}(pull at {fmtTempVal(targetTempC - avgHistoricalCarryoverC)})
                </span>
              )}
            </span>
          )}

          {onApplyRecipeTemps && (annotations.pullCoreC != null || Number.isFinite(annotations.peakCoreC)) && (
            <button
              type="button"
              id="combustion-apply-recipe-temps-btn"
              className="btn btn-secondary btn-sm"
              disabled={applyingRecipeTemps}
              style={{ marginLeft: onApplyCookTime ? undefined : 'auto', fontSize: '0.73rem', padding: '0.15rem 0.45rem' }}
              onClick={async () => {
                setApplyingRecipeTemps(true);
                try {
                  await onApplyRecipeTemps({
                    pullTempC: annotations.pullCoreC != null ? Math.round(annotations.pullCoreC * 10) / 10 : null,
                    finalTempC: Number.isFinite(annotations.peakCoreC) ? Math.round(annotations.peakCoreC * 10) / 10 : null,
                  });
                } finally {
                  setApplyingRecipeTemps(false);
                }
              }}
              title="Save rest start and peak/final temperatures to this recipe"
            >
              {applyingRecipeTemps ? 'Saving...' : 'Use as Recipe Temps'}
            </button>
          )}
          {onApplyCookTime && annotations.cookDurationSec >= 60 && (
            <button
              type="button"
              id="combustion-apply-cook-time-btn"
              className="btn btn-secondary btn-sm"
              disabled={applyingCookTime}
              style={{ marginLeft: onApplyRecipeTemps ? undefined : 'auto', fontSize: '0.73rem', padding: '0.15rem 0.45rem' }}
              onClick={async () => {
                setApplyingCookTime(true);
                try {
                  await onApplyCookTime(formatRecipeCookTime(annotations.cookDurationSec));
                } finally {
                  setApplyingCookTime(false);
                }
              }}
              title="Save detected cook duration to this recipe's Cook Time"
            >
              <Clock size={12} /> {applyingCookTime ? 'Saving...' : 'Use as Cook Time'}
            </button>
          )}
        </div>
      )}

      <div style={{ width: '100%', height: 320 }}>
        <Line
          id="combustionChart"
          ref={(node) => {
            chartRef.current = node;
            if (node) {
              (window as any).combustionChart = node;
            }
          }}
          data={chartData}
          options={options}
          plugins={[annotationsPlugin]}
        />
      </div>
    </div>
  );
};
