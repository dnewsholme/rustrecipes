import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Award,
  BarChart3,
  Calendar,
  Camera,
  ChevronDown,
  ChevronUp,
  Clock,
  Columns3,
  Download,
  ExternalLink,
  Flame,
  History,
  LayoutGrid,
  Link2,
  List,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Sparkles,
  Thermometer,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type { Recipe, RecentCookLogEntry, UserCookStats } from '../types';
import { api, resolveMediaUrl, resolveUploadUrl } from '../api';
import {
  COOK_OUTCOMES,
  COOK_SOURCE_GROUPS,
  formatCookTemp,
  formatCookTempForInput,
  formatDurationCompact,
  getCookSourceStyle,
  getOutcomeStyle,
  isLiveFireCookSource,
  parseCookTempToC,
  parseDurationMinutesToSec,
} from '../utils/cookSources';
import { showToast } from './Toast';
import { CookYearReviewModal, computeChefPersona } from './CookYearReviewModal';

const CombustionChart = React.lazy(() =>
  import('./CombustionChart').then((m) => ({ default: m.CombustionChart }))
);

interface CookingHistoryViewProps {
  recipes: Recipe[];
  onBack: () => void;
  onSelectRecipe: (recipeId: string) => void;
  onOpenProbe?: () => void;
  onRecipeUpdated?: (recipe: Recipe) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORDERED_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]; // Mon -> Sun
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayKey(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dateInputToEpoch(dateStr: string, fallbackEpochSec: number): number {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return fallbackEpochSec;
  const [y, m, d] = parts;
  const orig = new Date(fallbackEpochSec * 1000);
  if (orig.getFullYear() === y && orig.getMonth() === m - 1 && orig.getDate() === d) {
    return fallbackEpochSec;
  }
  const next = new Date(y, m - 1, d, orig.getHours(), orig.getMinutes(), orig.getSeconds());
  return Math.floor(next.getTime() / 1000);
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  const idx = Number(m) - 1;
  if (!y || !Number.isFinite(idx) || idx < 0 || idx > 11) return ym;
  return `${MONTH_NAMES[idx]} '${y.slice(2)}`;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

function formatRelativeTime(epochSec: number): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const diffSec = Math.max(0, nowSec - epochSec);
  const d = new Date(epochSec * 1000);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400 && dayKey(epochSec) === dayKey(nowSec)) return `${Math.floor(diffSec / 3600)}h ago`;

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey(epochSec) === dayKey(yesterday.getTime() / 1000)) return `Yesterday · ${hhmm}`;

  const diffDays = Math.floor(diffSec / 86_400);
  if (diffDays < 7) return `${WEEKDAYS[d.getDay()]} · ${hhmm}`;
  if (diffDays < 30) return `${diffDays}d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function timelineGroupLabel(epochSec: number): string {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const entryMs = epochSec * 1000;
  const entryDate = new Date(entryMs);
  const entryDayStart = new Date(entryDate.getFullYear(), entryDate.getMonth(), entryDate.getDate()).getTime();
  const daysAgo = Math.round((todayStart - entryDayStart) / 86_400_000);

  if (daysAgo <= 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  if (daysAgo < 7) return 'Earlier This Week';
  return entryDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function computeStreaks(entries: RecentCookLogEntry[]): { current: number; longest: number } {
  if (entries.length === 0) return { current: 0, longest: 0 };
  const days = Array.from(new Set(entries.map((e) => dayKey(e.made_at)))).sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < days.length; i++) {
    const prev = new Date(`${days[i - 1]}T00:00:00`);
    const cur = new Date(`${days[i]}T00:00:00`);
    const diffDays = Math.round((cur.getTime() - prev.getTime()) / 86_400_000);
    if (diffDays === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else if (diffDays > 1) {
      run = 1;
    }
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86_400_000);
  const daySet = new Set(days);
  let cursor = daySet.has(dayKey(today.getTime() / 1000))
    ? today
    : daySet.has(dayKey(yesterday.getTime() / 1000))
      ? yesterday
      : null;
  let current = 0;
  while (cursor && daySet.has(dayKey(cursor.getTime() / 1000))) {
    current += 1;
    cursor = new Date(cursor.getTime() - 86_400_000);
  }
  return { current, longest };
}

function timeOfDayLabel(hour: number): string {
  if (hour >= 5 && hour < 11) return 'Morning (5–11am)';
  if (hour >= 11 && hour < 15) return 'Lunch (11am–3pm)';
  if (hour >= 15 && hour < 18) return 'Afternoon (3–6pm)';
  if (hour >= 18 && hour < 22) return 'Dinner (6–10pm)';
  return 'Late Night (10pm–5am)';
}

function csvCell(v: string | number | null | undefined): string {
  const s = v == null ? '' : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export const CookingHistoryView: React.FC<CookingHistoryViewProps> = ({
  recipes,
  onBack,
  onSelectRecipe,
  onRecipeUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<'history' | 'insights'>('history');
  const [history, setHistory] = useState<RecentCookLogEntry[]>([]);
  const [cookStats, setCookStats] = useState<UserCookStats | null>(null);
  const [loading, setLoading] = useState(true);

  const [filterMode, setFilterMode] = useState<'all' | 'probe' | 'top' | 'photo' | 'unassigned'>('all');
  const [timeRange, setTimeRange] = useState<'all' | '7d' | '30d' | '90d' | 'year'>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'rating' | 'duration'>('newest');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [cookSourceFilter, setCookSourceFilter] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'photos'>('list');
  const [query, setQuery] = useState('');
  const [lightboxPhoto, setLightboxPhoto] = useState<{ url: string; title: string } | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [compareRecipeId, setCompareRecipeId] = useState<string | null>(null);
  const [showQuickMore, setShowQuickMore] = useState(false);
  const [showEditMore, setShowEditMore] = useState(false);
  const [showYearReview, setShowYearReview] = useState(false);

  const [tempUnit, setTempUnit] = useState<'c' | 'f'>(() =>
    typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f' ? 'f' : 'c'
  );
  const [showAllSensors] = useState(
    typeof localStorage !== 'undefined' && localStorage.getItem('combustion_advanced_sensors') === 'true'
  );

  const [expandedChartId, setExpandedChartId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRating, setEditRating] = useState<number | null>(null);
  const [editNote, setEditNote] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editPullTemp, setEditPullTemp] = useState('');
  const [editCookSource, setEditCookSource] = useState('');
  const [editCookTemp, setEditCookTemp] = useState('');
  const [editDurationMin, setEditDurationMin] = useState('');
  const [editOutcome, setEditOutcome] = useState('');
  const [editCutWeight, setEditCutWeight] = useState('');
  const [editFuelSetup, setEditFuelSetup] = useState('');
  const [editCookPhoto, setEditCookPhoto] = useState<string | null>(null);
  const [uploadingEditPhoto, setUploadingEditPhoto] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [applyingTempsId, setApplyingTempsId] = useState<string | null>(null);

  // Quick-log form state
  const [showQuickLog, setShowQuickLog] = useState(false);
  const [quickLogRecipeId, setQuickLogRecipeId] = useState('');
  const [quickLogRating, setQuickLogRating] = useState<number | null>(null);
  const [quickLogNote, setQuickLogNote] = useState('');
  const [quickLogCookSource, setQuickLogCookSource] = useState('');
  const [quickLogCookTemp, setQuickLogCookTemp] = useState('');
  const [quickLogDurationMin, setQuickLogDurationMin] = useState('');
  const [quickLogOutcome, setQuickLogOutcome] = useState('');
  const [quickLogCutWeight, setQuickLogCutWeight] = useState('');
  const [quickLogFuelSetup, setQuickLogFuelSetup] = useState('');
  const [quickLogCookPhoto, setQuickLogCookPhoto] = useState<string | null>(null);
  const [uploadingQuickPhoto, setUploadingQuickPhoto] = useState(false);
  const [savingQuickLog, setSavingQuickLog] = useState(false);
  const quickLogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!lightboxPhoto && !compareRecipeId && !openMenuId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (openMenuId) setOpenMenuId(null);
        else if (lightboxPhoto) setLightboxPhoto(null);
        else if (compareRecipeId) setCompareRecipeId(null);
      }
    };
    const onPointerDown = () => {
      if (openMenuId) setOpenMenuId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    if (openMenuId) {
      window.addEventListener('mousedown', onPointerDown);
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [lightboxPhoto, compareRecipeId, openMenuId]);

  const toggleTempUnit = () => {
    setTempUnit((prev) => {
      const next = prev === 'c' ? 'f' : 'c';
      try {
        localStorage.setItem('temp_unit', next);
      } catch {}
      return next;
    });
  };

  const loadData = async () => {
    setLoading(true);
    try {
      const [res, stats] = await Promise.all([
        api.getRecentCookLogs(250),
        api.getCookStats().catch(() => null),
      ]);
      setHistory(res.entries || []);
      if (stats) setCookStats(stats);
    } catch {
      setHistory([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const recipeMap = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);
  const sortedRecipes = useMemo(
    () => [...recipes].sort((a, b) => a.title.localeCompare(b.title)),
    [recipes]
  );

  // Compute chronological repeat number for each cook entry per recipe
  const repeatNumberById = useMemo(() => {
    const map = new Map<string, number>();
    const counts = new Map<string, number>();
    const chronological = [...history].sort((a, b) => a.made_at - b.made_at);
    for (const h of chronological) {
      if (h.recipe_id === 'unassigned') continue;
      const next = (counts.get(h.recipe_id) || 0) + 1;
      counts.set(h.recipe_id, next);
      map.set(h.id, next);
    }
    return map;
  }, [history]);

  const probeHistory = useMemo(() => history.filter((h) => !!h.combustion_csv), [history]);
  const topRatedHistory = useMemo(() => history.filter((h) => (h.rating ?? 0) >= 4), [history]);
  const photoHistory = useMemo(() => history.filter((h) => !!h.cook_photo), [history]);
  const unassignedHistory = useMemo(() => history.filter((h) => h.recipe_id === 'unassigned'), [history]);
  const availableCookSources = useMemo(() => {
    const set = new Set<string>();
    for (const h of history) {
      const s = (h.cook_source || '').trim();
      if (s) set.add(s);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [history]);
  const recipeCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const h of history) {
      if (h.recipe_id === 'unassigned') continue;
      map.set(h.recipe_id, (map.get(h.recipe_id) || 0) + 1);
    }
    return map;
  }, [history]);
  const compareEntries = useMemo(() => {
    if (!compareRecipeId) return [];
    return history
      .filter((h) => h.recipe_id === compareRecipeId)
      .sort((a, b) => b.made_at - a.made_at);
  }, [history, compareRecipeId]);

  const filteredHistory = useMemo(() => {
    const q = query.trim().toLowerCase();
    const nowSec = Math.floor(Date.now() / 1000);
    const minTs =
      timeRange === '7d' ? nowSec - 7 * 86_400
        : timeRange === '30d' ? nowSec - 30 * 86_400
          : timeRange === '90d' ? nowSec - 90 * 86_400
            : timeRange === 'year' ? nowSec - 365 * 86_400
              : 0;

    const list = history.filter((h) => {
      if (filterMode === 'probe' && !h.combustion_csv) return false;
      if (filterMode === 'top' && (h.rating ?? 0) < 4) return false;
      if (filterMode === 'photo' && !h.cook_photo) return false;
      if (filterMode === 'unassigned' && h.recipe_id !== 'unassigned') return false;
      if (minTs > 0 && h.made_at < minTs) return false;
      const rec = recipeMap.get(h.recipe_id);
      if (activeTag) {
        const hasTag = rec?.tags?.some((t) => t.toLowerCase() === activeTag.toLowerCase());
        if (!hasTag) return false;
      }
      if (outcomeFilter && (h.outcome || '').toLowerCase() !== outcomeFilter.toLowerCase()) return false;
      if (cookSourceFilter && (h.cook_source || '').toLowerCase() !== cookSourceFilter.toLowerCase()) return false;
      if (!q) return true;
      return (
        h.recipe_title.toLowerCase().includes(q) ||
        (h.note || '').toLowerCase().includes(q) ||
        (h.cook_source || '').toLowerCase().includes(q) ||
        (h.outcome || '').toLowerCase().includes(q) ||
        (h.cut_weight || '').toLowerCase().includes(q) ||
        (h.fuel_setup || '').toLowerCase().includes(q) ||
        (rec?.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'oldest': return a.made_at - b.made_at;
        case 'rating': return (b.rating ?? -1) - (a.rating ?? -1) || b.made_at - a.made_at;
        case 'duration': return (b.cook_duration_sec ?? -1) - (a.cook_duration_sec ?? -1) || b.made_at - a.made_at;
        default: return b.made_at - a.made_at;
      }
    });
  }, [history, filterMode, timeRange, sortBy, activeTag, outcomeFilter, cookSourceFilter, query, recipeMap]);

  // Group into timeline sections when sorting chronologically
  const groupedHistory = useMemo(() => {
    if (sortBy === 'rating' || sortBy === 'duration') {
      return [{ label: sortBy === 'rating' ? 'By Highest Rating' : 'By Longest Cook', entries: filteredHistory }];
    }
    const groups: Array<{ label: string; entries: RecentCookLogEntry[] }> = [];
    for (const entry of filteredHistory) {
      const label = timelineGroupLabel(entry.made_at);
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.entries.push(entry);
      } else {
        groups.push({ label, entries: [entry] });
      }
    }
    return groups;
  }, [filteredHistory, sortBy]);

  const handleQuickLogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickLogRecipeId) {
      showToast('Pick a recipe first.', { kind: 'error' });
      return;
    }
    const parsedTemp = parseCookTempToC(quickLogCookTemp, tempUnit);
    if (parsedTemp.error) {
      showToast(parsedTemp.error, { kind: 'error' });
      return;
    }
    const parsedDur = parseDurationMinutesToSec(quickLogDurationMin);
    if (parsedDur.error) {
      showToast(parsedDur.error, { kind: 'error' });
      return;
    }
    setSavingQuickLog(true);
    try {
      await api.addCookLog(quickLogRecipeId, quickLogRating, quickLogNote.trim(), {
        cook_source: quickLogCookSource.trim() || null,
        cook_temp_c: parsedTemp.value,
        cook_duration_sec: parsedDur.value,
        outcome: quickLogOutcome.trim() || null,
        cut_weight: quickLogCutWeight.trim() || null,
        fuel_setup: quickLogFuelSetup.trim() || null,
        cook_photo: quickLogCookPhoto,
      });
      setShowQuickLog(false);
      setQuickLogRecipeId('');
      setQuickLogRating(null);
      setQuickLogNote('');
      setQuickLogCookSource('');
      setQuickLogCookTemp('');
      setQuickLogDurationMin('');
      setQuickLogOutcome('');
      setQuickLogCutWeight('');
      setQuickLogFuelSetup('');
      setQuickLogCookPhoto(null);
      setShowQuickMore(false);
      showToast('Cook logged!');
      await loadData();
    } catch (err: any) {
      showToast(err?.message || 'Failed to log cook', { kind: 'error' });
    } finally {
      setSavingQuickLog(false);
    }
  };

  const openCookAgain = (entry: RecentCookLogEntry) => {
    setQuickLogRecipeId(entry.recipe_id);
    setQuickLogRating(null);
    setQuickLogNote('');
    setQuickLogOutcome('');
    setQuickLogDurationMin('');
    setQuickLogCookPhoto(null);
    setQuickLogCookSource(entry.cook_source || '');
    setQuickLogCookTemp(formatCookTempForInput(entry.cook_temp_c, tempUnit));
    setQuickLogCutWeight(entry.cut_weight || '');
    setQuickLogFuelSetup(entry.fuel_setup || '');
    setShowQuickMore(Boolean(entry.cut_weight || entry.fuel_setup));
    setShowQuickLog(true);
    if (entry.cook_source || entry.cook_temp_c != null || entry.cut_weight || entry.fuel_setup) {
      showToast('Pre-filled method & setup from previous cook');
    }
    window.setTimeout(() => {
      quickLogRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  };

  const handleExportCsv = () => {
    const header = ['Date', 'Recipe', 'Rating', 'Outcome', 'Cook Source', `Cook Temp (${tempUnit.toUpperCase()})`, 'Cut Weight', 'Fuel / Smoke', 'Note', 'Cook Min', 'Rest Min', `Rest Start (${tempUnit.toUpperCase()})`, `Peak (${tempUnit.toUpperCase()})`, `Carryover (${tempUnit.toUpperCase()})`];
    const toUnit = (c: number | null | undefined) =>
      c == null || !Number.isFinite(c) ? '' : (tempUnit === 'f' ? (c * 9) / 5 + 32 : c).toFixed(1);
    const toDelta = (c: number | null | undefined) =>
      c == null || !Number.isFinite(c) ? '' : (tempUnit === 'f' ? (c * 9) / 5 : c).toFixed(1);
    const rows = filteredHistory.map((h) => [
      new Date(h.made_at * 1000).toISOString(),
      h.recipe_title,
      h.rating ?? '',
      h.outcome || '',
      h.cook_source || '',
      toUnit(h.cook_temp_c),
      h.cut_weight || '',
      h.fuel_setup || '',
      h.note || '',
      h.cook_duration_sec != null ? Math.round(h.cook_duration_sec / 60) : '',
      h.rest_duration_sec != null ? Math.round(h.rest_duration_sec / 60) : '',
      toUnit(h.pull_temp_c),
      toUnit(h.peak_temp_c),
      toDelta(h.carryover_c),
    ]);
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rustrecipes-history-${dayKey(Date.now() / 1000)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${filteredHistory.length} cooks to CSV.`);
  };

  const startEditing = (entry: RecentCookLogEntry) => {
    setEditingId(entry.id);
    setEditRating(entry.rating ?? null);
    setEditNote(entry.note || '');
    setEditDate(dayKey(entry.made_at));
    setEditCookSource(entry.cook_source || '');
    setEditCookTemp(formatCookTempForInput(entry.cook_temp_c, tempUnit));
    setEditDurationMin(
      entry.cook_duration_sec != null && entry.cook_duration_sec > 0
        ? String(Math.round(entry.cook_duration_sec / 60))
        : ''
    );
    setEditOutcome(entry.outcome || '');
    setEditCutWeight(entry.cut_weight || '');
    setEditFuelSetup(entry.fuel_setup || '');
    setEditCookPhoto(entry.cook_photo || null);
    setEditPullTemp(
      entry.pull_temp_c != null && Number.isFinite(entry.pull_temp_c)
        ? (tempUnit === 'f' ? (entry.pull_temp_c * 9) / 5 + 32 : entry.pull_temp_c).toFixed(1)
        : ''
    );
    setShowEditMore(
      Boolean(
        entry.pull_temp_c != null ||
        entry.peak_temp_c != null ||
        (entry.cook_duration_sec != null && entry.cook_duration_sec > 0) ||
        entry.cut_weight ||
        entry.fuel_setup ||
        entry.combustion_csv
      )
    );
    setOpenMenuId(null);
  };

  const handleSaveEdit = async (entry: RecentCookLogEntry) => {
    const rawPull = editPullTemp.trim();
    let nextPullTempC: number | null = null;
    if (rawPull !== '') {
      const parsed = Number.parseFloat(rawPull);
      if (!Number.isFinite(parsed)) {
        showToast('Enter a valid rest start temperature.', { kind: 'error' });
        return;
      }
      const cVal = tempUnit === 'f' ? ((parsed - 32) * 5) / 9 : parsed;
      const rounded = Math.round(cVal * 10) / 10;
      if (rounded < 0 || rounded > 300) {
        showToast('Rest start temperature must be between 0 and 300 °C.', { kind: 'error' });
        return;
      }
      nextPullTempC = rounded;
    }
    const parsedCookTemp = parseCookTempToC(editCookTemp, tempUnit);
    if (parsedCookTemp.error) {
      showToast(parsedCookTemp.error, { kind: 'error' });
      return;
    }
    const parsedDur = parseDurationMinutesToSec(editDurationMin);
    if (parsedDur.error) {
      showToast(parsedDur.error, { kind: 'error' });
      return;
    }
    const nextCookSource = editCookSource.trim() || null;
    const nextCookTempC = parsedCookTemp.value;
    const nextCookDurationSec = parsedDur.value;
    const nextOutcome = editOutcome.trim() || null;
    const nextCutWeight = editCutWeight.trim() || null;
    const nextFuelSetup = editFuelSetup.trim() || null;
    const nextCookPhoto = editCookPhoto;
    const nextCarryoverC =
      nextPullTempC != null && entry.peak_temp_c != null
        ? Math.round(Math.max(0, entry.peak_temp_c - nextPullTempC) * 10) / 10
        : null;
    setSavingEdit(true);
    const nextMadeAt = editDate ? dateInputToEpoch(editDate, entry.made_at) : entry.made_at;
    try {
      await api.updateCookLog(
        entry.recipe_id,
        entry.id,
        editRating,
        editNote.trim(),
        nextMadeAt !== entry.made_at ? nextMadeAt : undefined,
        nextPullTempC,
        {
          cookSource: nextCookSource,
          cookTempC: nextCookTempC,
          cookDurationSec: nextCookDurationSec,
          outcome: nextOutcome,
          cutWeight: nextCutWeight,
          fuelSetup: nextFuelSetup,
          cookPhoto: nextCookPhoto,
        }
      );
      setHistory((prev) =>
        prev.map((x) =>
          x.id === entry.id
            ? {
                ...x,
                rating: editRating,
                note: editNote.trim(),
                made_at: nextMadeAt,
                cook_duration_sec: nextCookDurationSec,
                pull_temp_c: nextPullTempC,
                carryover_c: nextCarryoverC,
                cook_source: nextCookSource,
                cook_temp_c: nextCookTempC,
                outcome: nextOutcome,
                cut_weight: nextCutWeight,
                fuel_setup: nextFuelSetup,
                cook_photo: nextCookPhoto,
              }
            : x
        )
      );
      setEditingId(null);
      showToast('Cook entry updated.');
    } catch (err: any) {
      showToast(err?.message || 'Failed to update cook history', { kind: 'error' });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleApplyRecipeTemps = async (entry: RecentCookLogEntry) => {
    if (entry.recipe_id === 'unassigned') return;
    if (entry.pull_temp_c == null && entry.peak_temp_c == null) return;
    setApplyingTempsId(entry.id);
    try {
      const full = await api.getRecipe(entry.recipe_id);
      const nextPull =
        entry.pull_temp_c != null && Number.isFinite(entry.pull_temp_c)
          ? Math.round(entry.pull_temp_c * 10) / 10
          : full.pull_temp_c ?? null;
      const nextFinal =
        entry.peak_temp_c != null && Number.isFinite(entry.peak_temp_c)
          ? Math.round(entry.peak_temp_c * 10) / 10
          : full.desired_cook_temp_c ?? null;
      const updated = await api.updateRecipe(entry.recipe_id, {
        ...full,
        pull_temp_c: nextPull,
        desired_cook_temp_c: nextFinal,
      });
      onRecipeUpdated?.(updated);
      const parts: string[] = [];
      if (nextPull != null) parts.push(`Rest Start ${fmtTemp(nextPull)}`);
      if (nextFinal != null) parts.push(`Final ${fmtTemp(nextFinal)}`);
      showToast(`Updated recipe temps: ${parts.join(' · ')}`);
    } catch (err: any) {
      showToast(err?.message || 'Failed to update recipe temps', { kind: 'error' });
    } finally {
      setApplyingTempsId(null);
    }
  };

  const handleDelete = async (entry: RecentCookLogEntry) => {
    if (!window.confirm(`Delete this cook history entry from "${entry.recipe_title}"?`)) return;
    try {
      await api.deleteCookLog(entry.recipe_id, entry.id);
      setHistory((prev) => prev.filter((x) => x.id !== entry.id));
      if (expandedChartId === entry.id) setExpandedChartId(null);
      showToast('Cook history deleted.');
    } catch (err: any) {
      showToast(err?.message || 'Failed to delete cook history', { kind: 'error' });
    }
  };

  const handleMoveToRecipe = async (entry: RecentCookLogEntry) => {
    const destId = reassignTargets[entry.id];
    if (!destId) return;
    if (destId === entry.recipe_id) {
      showToast('Already linked to that recipe.');
      return;
    }
    setLinkingId(entry.id);
    try {
      await api.addCookLog(destId, entry.rating ?? null, entry.note || 'Moved cook history', {
        combustion_csv: entry.combustion_csv ?? null,
        cook_duration_sec: entry.cook_duration_sec ?? null,
        rest_duration_sec: entry.rest_duration_sec ?? null,
        pull_temp_c: entry.pull_temp_c ?? null,
        peak_temp_c: entry.peak_temp_c ?? null,
        carryover_c: entry.carryover_c ?? null,
        cook_source: entry.cook_source ?? null,
        cook_temp_c: entry.cook_temp_c ?? null,
        outcome: entry.outcome ?? null,
        cut_weight: entry.cut_weight ?? null,
        fuel_setup: entry.fuel_setup ?? null,
        cook_photo: entry.cook_photo ?? null,
      });
      await api.deleteCookLog(entry.recipe_id, entry.id).catch(() => {});
      setReassignTargets((prev) => {
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
      showToast('Cook history moved to recipe!');
      await loadData();
    } catch (err: any) {
      showToast(err?.message || 'Failed to move cook history', { kind: 'error' });
    } finally {
      setLinkingId(null);
    }
  };

  const fmtTemp = (c: number | null | undefined) =>
    c == null || !Number.isFinite(c)
      ? '—'
      : `${(tempUnit === 'f' ? (c * 9) / 5 + 32 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;

  const fmtDelta = (c: number | null | undefined) =>
    c == null || !Number.isFinite(c)
      ? '—'
      : `+${(tempUnit === 'f' ? (c * 9) / 5 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;

  const handleFilterByTag = (tag: string) => {
    setActiveTag((prev) => (prev?.toLowerCase() === tag.toLowerCase() ? null : tag));
    setActiveTab('history');
  };

  const insights = useMemo(() => {
    const streaks = computeStreaks(history);
    const weekdayCounts = new Array(7).fill(0);
    const hourBuckets: Record<string, number> = {};
    const ratingCounts = [0, 0, 0, 0, 0];
    const countsByDay: Record<string, number> = {};

    const now = new Date();
    const thisMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    let cooksThisMonth = 0;

    for (const h of history) {
      const d = new Date(h.made_at * 1000);
      const dk = dayKey(h.made_at);
      countsByDay[dk] = (countsByDay[dk] || 0) + 1;
      if (dk.startsWith(thisMonthPrefix)) cooksThisMonth += 1;
      weekdayCounts[d.getDay()] += 1;
      const bucket = timeOfDayLabel(d.getHours());
      hourBuckets[bucket] = (hourBuckets[bucket] || 0) + 1;
      if (h.rating != null && h.rating >= 1 && h.rating <= 5) {
        ratingCounts[Math.round(h.rating) - 1] += 1;
      }
    }

    // 12-week calendar heatmap (84 days ending today, aligned to Monday start)
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayDowMon = (today.getDay() + 6) % 7; // Mon=0..Sun=6
    const endSunday = new Date(today.getTime() + (6 - todayDowMon) * 86_400_000);
    const startMonday = new Date(endSunday.getTime() - (12 * 7 - 1) * 86_400_000);
    const heatmapWeeks: Array<Array<{ key: string; count: number; isFuture: boolean; label: string }>> = [];
    for (let w = 0; w < 12; w++) {
      const week: Array<{ key: string; count: number; isFuture: boolean; label: string }> = [];
      for (let d = 0; d < 7; d++) {
        const cellDate = new Date(startMonday.getTime() + (w * 7 + d) * 86_400_000);
        const key = dayKey(cellDate.getTime() / 1000);
        const isFuture = cellDate.getTime() > today.getTime();
        const count = isFuture ? 0 : countsByDay[key] || 0;
        const label = cellDate.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        week.push({ key, count, isFuture, label });
      }
      heatmapWeeks.push(week);
    }

    const assignedCooks = history.filter((h) => h.recipe_id !== 'unassigned');
    const uniqueCookedIds = new Set(assignedCooks.map((h) => h.recipe_id));
    const uniqueCount = cookStats?.unique_recipes ?? uniqueCookedIds.size;
    const totalCount = cookStats?.total_cooks ?? history.length;
    const repeatRatePct = assignedCooks.length > 0
      ? Math.round(((assignedCooks.length - uniqueCookedIds.size) / assignedCooks.length) * 100)
      : 0;
    const libraryExploredPct = recipes.length > 0
      ? Math.min(100, Math.round((uniqueCookedIds.size / recipes.length) * 100))
      : 0;

    // Forgotten favourites: rated 4★+ or cooked 2+ times, not made in >= 14 days
    const byRecipe = new Map<string, { title: string; count: number; ratingSum: number; ratingCnt: number; lastMade: number }>();
    for (const h of assignedCooks) {
      const cur = byRecipe.get(h.recipe_id) || {
        title: h.recipe_title,
        count: 0,
        ratingSum: 0,
        ratingCnt: 0,
        lastMade: 0,
      };
      cur.count += 1;
      if (h.rating != null) {
        cur.ratingSum += h.rating;
        cur.ratingCnt += 1;
      }
      if (h.made_at > cur.lastMade) cur.lastMade = h.made_at;
      byRecipe.set(h.recipe_id, cur);
    }
    const cutoff14d = Math.floor(Date.now() / 1000) - 14 * 86_400;
    const forgottenFavorites = Array.from(byRecipe.entries())
      .map(([recipe_id, v]) => ({
        recipe_id,
        title: v.title,
        count: v.count,
        avgRating: v.ratingCnt > 0 ? v.ratingSum / v.ratingCnt : null,
        lastMade: v.lastMade,
      }))
      .filter((r) => r.lastMade < cutoff14d && (r.count >= 2 || (r.avgRating ?? 0) >= 4) && recipeMap.has(r.recipe_id))
      .sort((a, b) => (b.avgRating ?? 0) - (a.avgRating ?? 0) || b.count - a.count || a.lastMade - b.lastMade)
      .slice(0, 4);

    const favWeekdayIdx = weekdayCounts.reduce(
      (best, cnt, i) => (cnt > weekdayCounts[best] ? i : best),
      0
    );
    const favWeekday = history.length > 0 ? WEEKDAYS[favWeekdayIdx] : '—';
    const favTime = Object.entries(hourBuckets).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';

    const pullTemps = probeHistory.map((h) => h.pull_temp_c).filter((v): v is number => v != null && Number.isFinite(v));
    const peakTemps = probeHistory.map((h) => h.peak_temp_c).filter((v): v is number => v != null && Number.isFinite(v));
    const carryovers = probeHistory.map((h) => h.carryover_c).filter((v): v is number => v != null && Number.isFinite(v));
    const restSecs = probeHistory.map((h) => h.rest_duration_sec).filter((v): v is number => v != null && v > 0);
    const cookSecs = probeHistory.map((h) => h.cook_duration_sec).filter((v): v is number => v != null && v > 0);
    const totalProbeHours = cookSecs.reduce((a, b) => a + b, 0) / 3600;
    const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

    const highestPeakEntry = probeHistory.reduce<RecentCookLogEntry | null>(
      (best, e) => (e.peak_temp_c != null && (best?.peak_temp_c == null || e.peak_temp_c > best.peak_temp_c) ? e : best),
      null
    );
    const biggestCarryoverEntry = probeHistory.reduce<RecentCookLogEntry | null>(
      (best, e) => (e.carryover_c != null && (best?.carryover_c == null || e.carryover_c > best.carryover_c) ? e : best),
      null
    );

    const nutritionCooks = history
      .map((h) => ({ entry: h, n: recipeMap.get(h.recipe_id)?.nutrition }))
      .filter((x): x is { entry: RecentCookLogEntry; n: NonNullable<Recipe['nutrition']> } => !!x.n);
    const cals = nutritionCooks.map((x) => x.n.calories).filter((v): v is number => v != null && Number.isFinite(v));
    const prot = nutritionCooks.map((x) => x.n.protein_g).filter((v): v is number => v != null && Number.isFinite(v));
    const carbs = nutritionCooks.map((x) => x.n.carbs_g).filter((v): v is number => v != null && Number.isFinite(v));
    const fat = nutritionCooks.map((x) => x.n.fat_g).filter((v): v is number => v != null && Number.isFinite(v));
    const fiber = nutritionCooks.map((x) => x.n.fiber_g).filter((v): v is number => v != null && Number.isFinite(v));
    const avgProt = avg(prot);
    const avgCarbs = avg(carbs);
    const avgFat = avg(fat);
    const macroTotal = (avgProt ?? 0) + (avgCarbs ?? 0) + (avgFat ?? 0);
    const highestProtein = nutritionCooks.reduce<{ title: string; g: number } | null>(
      (best, x) =>
        x.n.protein_g != null && (best == null || x.n.protein_g > best.g)
          ? { title: x.entry.recipe_title, g: x.n.protein_g }
          : best,
      null
    );
    const lowestCal = nutritionCooks.reduce<{ title: string; kcal: number } | null>(
      (best, x) =>
        x.n.calories != null && x.n.calories > 0 && (best == null || x.n.calories < best.kcal)
          ? { title: x.entry.recipe_title, kcal: x.n.calories }
          : best,
      null
    );

    const avgRatingFallback = (() => {
      const rated = history.map((h) => h.rating).filter((v): v is number => v != null && Number.isFinite(v));
      return avg(rated);
    })();

    const sourceCountsMap = new Map<string, number>();
    for (const h of history) {
      const s = (h.cook_source || '').trim();
      if (s) sourceCountsMap.set(s, (sourceCountsMap.get(s) || 0) + 1);
    }
    const cookSourceCounts = Array.from(sourceCountsMap.entries())
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source))
      .slice(0, 8);

    const outcomeCountsMap = new Map<string, number>();
    for (const h of history) {
      const o = (h.outcome || '').trim();
      if (o) outcomeCountsMap.set(o, (outcomeCountsMap.get(o) || 0) + 1);
    }
    const outcomeCounts = Array.from(outcomeCountsMap.entries())
      .map(([outcome, count]) => ({ outcome, count }))
      .sort((a, b) => b.count - a.count || a.outcome.localeCompare(b.outcome));

    // Most cooked meal by day of week (Mon -> Sun)
    const weekdayRecipeMaps: Array<Map<string, { recipeId: string; title: string; count: number }>> =
      Array.from({ length: 7 }, () => new Map());
    let weekendCount = 0;
    let totalCookSecAll = 0;
    let liveFireCount = 0;
    let outcomeTagged = 0;
    let outcomeWins = 0;
    let hottestSetTempEntry: RecentCookLogEntry | null = null;
    const fuelCountsMap = new Map<string, number>();

    for (const h of history) {
      const dow = new Date(h.made_at * 1000).getDay();
      if (dow === 0 || dow === 6) weekendCount += 1;
      if (h.cook_duration_sec != null && h.cook_duration_sec > 0) totalCookSecAll += h.cook_duration_sec;
      if (h.cook_source && isLiveFireCookSource(h.cook_source)) liveFireCount += 1;
      if (h.outcome) {
        outcomeTagged += 1;
        if (h.outcome === 'Best Yet' || h.outcome === 'Spot On') outcomeWins += 1;
      }
      if (h.cook_temp_c != null && (!hottestSetTempEntry || h.cook_temp_c > (hottestSetTempEntry.cook_temp_c ?? -Infinity))) {
        hottestSetTempEntry = h;
      }
      const fuel = (h.fuel_setup || '').trim();
      if (fuel) fuelCountsMap.set(fuel, (fuelCountsMap.get(fuel) || 0) + 1);
      if (h.recipe_id !== 'unassigned') {
        const m = weekdayRecipeMaps[dow];
        const cur = m.get(h.recipe_id) || { recipeId: h.recipe_id, title: h.recipe_title, count: 0 };
        cur.count += 1;
        m.set(h.recipe_id, cur);
      }
    }

    const topMealByWeekday = ORDERED_WEEKDAYS.map((dow) => {
      const top = Array.from(weekdayRecipeMaps[dow].values()).sort((a, b) => b.count - a.count)[0] || null;
      return {
        dow,
        dayLabel: WEEKDAYS[dow],
        totalCooks: weekdayCounts[dow],
        topRecipeId: top?.recipeId || null,
        topRecipeTitle: top?.title || null,
        topCount: top?.count || 0,
      };
    });
    const weekendPct = history.length > 0 ? Math.round((weekendCount / history.length) * 100) : 0;
    const weekdayPct = history.length > 0 ? 100 - weekendPct : 0;
    const busiestDateEntry = Object.entries(countsByDay).sort((a, b) => b[1] - a[1])[0] || null;
    const busiestDate = busiestDateEntry ? { key: busiestDateEntry[0], count: busiestDateEntry[1] } : null;
    const totalCookHours = totalCookSecAll / 3600;
    const outcomeWinRatePct = outcomeTagged > 0 ? Math.round((outcomeWins / outcomeTagged) * 100) : null;
    const topFuelEntry = Array.from(fuelCountsMap.entries()).sort((a, b) => b[1] - a[1])[0] || null;
    const topFuelSetup = topFuelEntry ? { name: topFuelEntry[0], count: topFuelEntry[1] } : null;
    const persona = computeChefPersona({
      totalCount,
      uniqueCount,
      repeatRatePct,
      probeCount: probeHistory.length,
      weekendPct,
      topCookSource: cookSourceCounts[0]?.source || null,
      liveFireCount,
    });

    return {
      streaks,
      cooksThisMonth,
      uniqueCount,
      totalCount,
      uniqueCookedCount: uniqueCookedIds.size,
      repeatRatePct,
      libraryExploredPct,
      avgRating: cookStats?.avg_rating ?? avgRatingFallback,
      heatmapWeeks,
      forgottenFavorites,
      weekdayCounts,
      favWeekday,
      favTime,
      ratingCounts,
      cookSourceCounts,
      outcomeCounts,
      topMealByWeekday,
      weekendPct,
      weekdayPct,
      busiestDate,
      totalCookHours,
      outcomeWinRatePct,
      outcomeTagged,
      hottestSetTempEntry,
      topFuelSetup,
      persona,
      avgPull: avg(pullTemps),
      avgPeak: avg(peakTemps),
      avgCarryover: avg(carryovers),
      avgCookMin: avg(cookSecs) != null ? Math.round(avg(cookSecs)! / 60) : null,
      avgRestMin: avg(restSecs) != null ? Math.round(avg(restSecs)! / 60) : null,
      longestCookMin: cookSecs.length ? Math.round(Math.max(...cookSecs) / 60) : null,
      totalProbeHours,
      highestPeakEntry,
      biggestCarryoverEntry,
      nutrition: nutritionCooks.length
        ? {
            count: nutritionCooks.length,
            avgCal: avg(cals),
            avgProt,
            avgCarbs,
            avgFat,
            avgFiber: avg(fiber),
            macroTotal,
            highestProtein,
            lowestCal,
          }
        : null,
    };
  }, [history, probeHistory, recipes, recipeMap, cookStats]);

  const heatmapColor = (count: number, isFuture: boolean) => {
    if (isFuture) return 'transparent';
    if (count <= 0) return 'var(--bg-secondary)';
    if (count === 1) return 'rgba(245, 158, 11, 0.32)';
    if (count === 2) return 'rgba(245, 158, 11, 0.60)';
    return '#f59e0b';
  };

  return (
    <div id="cooking-history-page" className="container" style={{ maxWidth: 980, padding: '1rem 1rem 3rem' }}>
      {/* Header */}
      <div
        className="card"
        style={{
          padding: '0.7rem 1rem',
          marginBottom: '0.85rem',
          background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.12) 0%, var(--bg-secondary) 60%)',
          border: '1px solid rgba(245, 158, 11, 0.28)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.55rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onBack} style={{ padding: '0.25rem 0.45rem' }} aria-label="Back">
              <ArrowLeft size={16} />
            </button>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 9,
                background: 'rgba(245, 158, 11, 0.18)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#f59e0b',
                flexShrink: 0,
              }}
            >
              <History size={17} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800, letterSpacing: '-0.01em' }}>
                Cooking History
              </h2>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              id="history-year-review-btn"
              className="btn btn-sm"
              disabled={history.length === 0}
              onClick={() => setShowYearReview(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontWeight: 700,
                background: 'linear-gradient(135deg, #f59e0b 0%, #ea580c 100%)',
                color: '#fff',
                border: 'none',
                opacity: history.length === 0 ? 0.45 : 1,
              }}
            >
              <Sparkles size={14} /> <span>Year in Review</span>
            </button>
            <button
              type="button"
              id="history-temp-unit-btn"
              className="btn btn-secondary btn-sm"
              onClick={toggleTempUnit}
              title="Toggle temperature unit"
              style={{ fontWeight: 700, minWidth: 44 }}
            >
              °{tempUnit.toUpperCase()}
            </button>
            <button
              type="button"
              id="history-export-csv-btn"
              className="btn btn-secondary btn-sm"
              onClick={handleExportCsv}
              disabled={filteredHistory.length === 0}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Download size={14} /> <span>Export CSV</span>
            </button>
            <button
              type="button"
              id="history-log-cook-btn"
              className="btn btn-primary btn-sm"
              onClick={() => setShowQuickLog((v) => !v)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Plus size={14} /> <span>Log Cook</span>
            </button>
          </div>
        </div>
      </div>

      {/* Inline Quick-Log Form */}
      {showQuickLog && (
        <div
          ref={quickLogRef}
          id="history-quick-log-form"
          className="card"
          style={{
            padding: '0.9rem 1.1rem',
            marginBottom: '0.85rem',
            border: '1px solid rgba(245, 158, 11, 0.35)',
          }}
        >
          <form onSubmit={handleQuickLogSubmit} style={{ display: 'grid', gap: '0.65rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '0.92rem' }}>Log a Cook</strong>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowQuickLog(false)} style={{ padding: '0.15rem 0.35rem' }}>
                <X size={15} />
              </button>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="input"
                required
                value={quickLogRecipeId}
                onChange={(e) => setQuickLogRecipeId(e.target.value)}
                style={{ flex: '2 1 220px', minHeight: 38, fontSize: '0.86rem' }}
              >
                <option value="">Choose a recipe…</option>
                {sortedRecipes.map((r) => (
                  <option key={r.id} value={r.id}>{r.title}</option>
                ))}
              </select>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{
                      padding: '0.15rem 0.25rem',
                      minHeight: 32,
                      fontSize: '1.15rem',
                      color: (quickLogRating ?? 0) >= star ? '#f59e0b' : 'var(--text-muted)',
                    }}
                    onClick={() => setQuickLogRating((prev) => (prev === star ? null : star))}
                    aria-label={`${star} star${star === 1 ? '' : 's'}`}
                  >
                    {(quickLogRating ?? 0) >= star ? '★' : '☆'}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                className="input"
                aria-label="Cook source"
                value={quickLogCookSource}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuickLogCookSource(val);
                  if (isLiveFireCookSource(val)) setShowQuickMore(true);
                }}
                style={{ flex: '1 1 180px', minHeight: 36, fontSize: '0.84rem' }}
              >
                <option value="">Cook source (optional)…</option>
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
                step="0.5"
                className="input"
                aria-label="Cook temperature"
                placeholder={`Cook temp (°${tempUnit.toUpperCase()})`}
                value={quickLogCookTemp}
                onChange={(e) => setQuickLogCookTemp(e.target.value)}
                style={{ flex: '0 1 155px', minHeight: 36, fontSize: '0.84rem' }}
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-expanded={showQuickMore}
                onClick={() => setShowQuickMore((v) => !v)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.78rem', minHeight: 36 }}
              >
                {showQuickMore ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                More details
              </button>
            </div>
            {showQuickMore && (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="number"
                  step="1"
                  min="1"
                  className="input"
                  aria-label="Cook duration minutes"
                  placeholder="Cook time (min)"
                  value={quickLogDurationMin}
                  onChange={(e) => setQuickLogDurationMin(e.target.value)}
                  style={{ flex: '0 1 140px', minHeight: 36, fontSize: '0.84rem' }}
                />
                <input
                  type="text"
                  className="input"
                  aria-label="Cut weight or thickness"
                  placeholder="Cut weight / thickness (e.g. 1.8 kg, 3.5 cm)"
                  value={quickLogCutWeight}
                  onChange={(e) => setQuickLogCutWeight(e.target.value)}
                  style={{ flex: '1 1 200px', minHeight: 36, fontSize: '0.84rem' }}
                />
                <input
                  type="text"
                  className="input"
                  aria-label="Fuel or smoke setup"
                  placeholder={isLiveFireCookSource(quickLogCookSource) ? 'Wood / fuel (e.g. Oak + Hickory, lump charcoal)' : 'Wood / fuel / setup (optional)'}
                  value={quickLogFuelSetup}
                  onChange={(e) => setQuickLogFuelSetup(e.target.value)}
                  style={{ flex: '1 1 210px', minHeight: 36, fontSize: '0.84rem' }}
                />
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }} role="group" aria-label="Outcome tags">
              <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginRight: 2 }}>Outcome:</span>
              {COOK_OUTCOMES.map((opt) => {
                const active = quickLogOutcome === opt;
                const st = getOutcomeStyle(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    className="badge"
                    aria-pressed={active}
                    onClick={() => setQuickLogOutcome((prev) => (prev === opt ? '' : opt))}
                    style={{
                      cursor: 'pointer',
                      fontSize: '0.74rem',
                      padding: '0.2rem 0.55rem',
                      background: active ? st.bg : 'var(--bg-input)',
                      border: `1px solid ${active ? st.border : 'var(--border)'}`,
                      color: active ? st.color : 'var(--text-secondary)',
                      fontWeight: active ? 700 : 500,
                    }}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <label
                className="btn btn-secondary btn-sm"
                style={{ cursor: uploadingQuickPhoto ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <Camera size={14} />
                <span>{uploadingQuickPhoto ? 'Uploading…' : quickLogCookPhoto ? 'Replace Photo' : 'Add Photo'}</span>
                <input
                  type="file"
                  accept="image/*"
                  aria-label="Cook photo"
                  style={{ display: 'none' }}
                  disabled={uploadingQuickPhoto}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setUploadingQuickPhoto(true);
                    try {
                      const uploaded = await api.uploadFile(file);
                      setQuickLogCookPhoto(uploaded);
                    } catch (err: any) {
                      showToast(err?.message || 'Failed to upload cook photo', { kind: 'error' });
                    } finally {
                      setUploadingQuickPhoto(false);
                    }
                  }}
                />
              </label>
              {quickLogCookPhoto && (() => {
                const src = resolveUploadUrl(quickLogCookPhoto);
                if (!src) return null;
                return (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <img src={src} alt="Cook preview" style={{ width: 34, height: 34, borderRadius: 6, objectFit: 'cover', border: '1px solid var(--border)' }} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setQuickLogCookPhoto(null)} aria-label="Remove cook photo" style={{ padding: '0.15rem 0.3rem' }}>
                      <X size={13} />
                    </button>
                  </div>
                );
              })()}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input
                type="text"
                className="input"
                value={quickLogNote}
                placeholder="Optional note (e.g. used 10% less salt, pulled at 54°C)…"
                onChange={(e) => setQuickLogNote(e.target.value)}
                style={{ flex: '1 1 240px', minHeight: 36, fontSize: '0.85rem' }}
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={savingQuickLog}>
                {savingQuickLog ? 'Saving…' : 'Save Cook'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Always-Visible Summary Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '0.6rem',
          marginBottom: '0.85rem',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {[
          {
            label: 'TOTAL COOKS',
            value: String(insights.totalCount),
            sub: insights.cooksThisMonth > 0 ? `+${insights.cooksThisMonth} this month` : 'No cooks this month',
            color: '#f59e0b',
          },
          {
            label: 'UNIQUE RECIPES',
            value: String(insights.uniqueCount),
            sub: recipes.length > 0 ? `${insights.libraryExploredPct}% of library cooked` : '—',
            color: '#60a5fa',
          },
          {
            label: 'CURRENT STREAK',
            value: `${insights.streaks.current}d`,
            sub: `Best: ${insights.streaks.longest}d`,
            color: '#10b981',
          },
          {
            label: 'AVG RATING',
            value: insights.avgRating != null ? `${insights.avgRating.toFixed(1)} ★` : '—',
            sub: `${probeHistory.length} with probe`,
            color: '#a78bfa',
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="card"
            style={{ padding: '0.7rem 0.9rem', display: 'grid', gap: 2 }}
          >
            <div style={{ fontSize: '0.64rem', fontWeight: 700, letterSpacing: '0.07em', color: 'var(--text-muted)' }}>
              {kpi.label}
            </div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: kpi.color, lineHeight: 1.2 }}>
              {kpi.value}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{kpi.sub}</div>
          </div>
        ))}
      </div>

      {/* Segmented Tabs */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '0.35rem',
          padding: '0.25rem',
          marginBottom: '1rem',
          borderRadius: 10,
          background: 'var(--bg-input)',
          border: '1px solid var(--border)',
        }}
      >
        <button
          type="button"
          id="history-tab-list"
          className={`btn btn-sm ${activeTab === 'history' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ minHeight: 40, justifyContent: 'center', fontWeight: 700 }}
          onClick={() => setActiveTab('history')}
        >
          <History size={15} /> All Cooks ({history.length})
        </button>
        <button
          type="button"
          id="history-tab-insights"
          className={`btn btn-sm ${activeTab === 'insights' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ minHeight: 40, justifyContent: 'center', fontWeight: 700 }}
          onClick={() => setActiveTab('insights')}
        >
          <BarChart3 size={15} /> Insights &amp; Fun Stats
        </button>
      </div>

      {activeTab === 'history' && (
        <div className="card" style={{ padding: '1rem 1.2rem', display: 'grid', gap: '0.9rem', overflow: 'visible' }}>
          {/* Filter Bar */}
          <div style={{ display: 'grid', gap: '0.55rem' }}>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className={`btn btn-sm ${filterMode === 'all' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setFilterMode('all')}
              >
                All ({history.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${filterMode === 'probe' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setFilterMode('probe')}
              >
                With Probe ({probeHistory.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${filterMode === 'top' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setFilterMode('top')}
              >
                Rated 4★+ ({topRatedHistory.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${filterMode === 'photo' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setFilterMode('photo')}
              >
                <Camera size={13} /> With Photo ({photoHistory.length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${filterMode === 'unassigned' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setFilterMode('unassigned')}
              >
                Unassigned ({unassignedHistory.length})
              </button>
              <div style={{ marginLeft: 'auto', display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--bg-input)', padding: 2 }}>
                <button
                  type="button"
                  id="history-view-list"
                  className={`btn btn-sm ${viewMode === 'list' ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setViewMode('list')}
                  style={{ borderRadius: 6, padding: '0.2rem 0.5rem', minHeight: 28, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.76rem' }}
                >
                  <List size={13} /> List
                </button>
                <button
                  type="button"
                  id="history-view-photos"
                  className={`btn btn-sm ${viewMode === 'photos' ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setViewMode('photos')}
                  style={{ borderRadius: 6, padding: '0.2rem 0.5rem', minHeight: 28, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.76rem' }}
                >
                  <LayoutGrid size={13} /> Photos
                </button>
              </div>
              {activeTag && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{
                    background: 'rgba(245, 158, 11, 0.2)',
                    border: '1px solid rgba(245, 158, 11, 0.45)',
                    color: '#f59e0b',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                  onClick={() => setActiveTag(null)}
                >
                  #{activeTag} <X size={12} />
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="search"
                className="input"
                placeholder="Search recipe, note, or tag…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ flex: '2 1 200px', minHeight: 36, fontSize: '0.85rem', padding: '0.35rem 0.65rem' }}
              />
              <select
                className="input"
                value={cookSourceFilter}
                onChange={(e) => setCookSourceFilter(e.target.value)}
                aria-label="Cook source filter"
                style={{ flex: '0 1 155px', minHeight: 36, fontSize: '0.82rem', padding: '0.3rem 0.55rem' }}
              >
                <option value="">All methods</option>
                {availableCookSources.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <select
                className="input"
                value={outcomeFilter}
                onChange={(e) => setOutcomeFilter(e.target.value)}
                aria-label="Outcome filter"
                style={{ flex: '0 1 145px', minHeight: 36, fontSize: '0.82rem', padding: '0.3rem 0.55rem' }}
              >
                <option value="">All outcomes</option>
                {COOK_OUTCOMES.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
              <select
                className="input"
                value={timeRange}
                onChange={(e) => setTimeRange(e.target.value as typeof timeRange)}
                aria-label="Time range"
                style={{ flex: '0 1 135px', minHeight: 36, fontSize: '0.82rem', padding: '0.3rem 0.55rem' }}
              >
                <option value="all">All time</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
                <option value="90d">Last 90 days</option>
                <option value="year">Last year</option>
              </select>
              <select
                className="input"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                aria-label="Sort order"
                style={{ flex: '0 1 140px', minHeight: 36, fontSize: '0.82rem', padding: '0.3rem 0.55rem' }}
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="rating">Highest rated</option>
                <option value="duration">Longest cook</option>
              </select>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={loadData}
                title="Refresh"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 36 }}
              >
                <RefreshCw size={14} /> Refresh
              </button>
            </div>
          </div>

          {loading ? (
            <div style={{ padding: '1rem 0', color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
              Loading cooking history…
            </div>
          ) : filteredHistory.length === 0 ? (
            <div style={{ padding: '1.75rem 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.9rem', display: 'grid', gap: '0.5rem', justifyItems: 'center' }}>
              <UtensilsCrossed size={28} style={{ opacity: 0.45 }} />
              <span>No matching cooks yet. Mark recipes made from Meal Plan, Recipe pages, or click <strong>Log Cook</strong> above!</span>
            </div>
          ) : viewMode === 'photos' ? (
            (() => {
              const galleryEntries = filteredHistory.filter((h) => !!h.cook_photo && !!resolveUploadUrl(h.cook_photo));
              if (galleryEntries.length === 0) {
                return (
                  <div id="cook-photo-gallery" style={{ padding: '1.75rem 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.9rem', display: 'grid', gap: '0.45rem', justifyItems: 'center' }}>
                    <Camera size={28} style={{ opacity: 0.45 }} />
                    <span>No cook photos match your current filters. Add a photo when logging or editing a cook!</span>
                  </div>
                );
              }
              return (
                <div
                  id="cook-photo-gallery"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                    gap: '0.85rem',
                  }}
                >
                  {galleryEntries.map((entry) => {
                    const photoSrc = resolveUploadUrl(entry.cook_photo)!;
                    const ost = entry.outcome ? getOutcomeStyle(entry.outcome) : null;
                    const st = entry.cook_source ? getCookSourceStyle(entry.cook_source) : null;
                    const tempLabel = formatCookTemp(entry.cook_temp_c, tempUnit);
                    return (
                      <div
                        key={entry.id}
                        style={{
                          borderRadius: 12,
                          overflow: 'hidden',
                          border: '1px solid var(--border)',
                          background: 'var(--bg-input)',
                          display: 'grid',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setLightboxPhoto({ url: photoSrc, title: entry.recipe_title })}
                          aria-label={`View cook photo for ${entry.recipe_title}`}
                          style={{ padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', position: 'relative', aspectRatio: '4 / 3', width: '100%', overflow: 'hidden' }}
                        >
                          <img src={photoSrc} alt={`${entry.recipe_title} cook photo`} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                          {entry.outcome && ost && (
                            <span
                              className="badge"
                              style={{
                                position: 'absolute',
                                top: 8,
                                left: 8,
                                background: 'rgba(15, 23, 42, 0.8)',
                                border: `1px solid ${ost.border}`,
                                color: ost.color,
                                fontWeight: 700,
                                fontSize: '0.7rem',
                              }}
                            >
                              {entry.outcome}
                            </span>
                          )}
                          {entry.rating != null && (
                            <span
                              style={{
                                position: 'absolute',
                                bottom: 8,
                                right: 8,
                                background: 'rgba(15, 23, 42, 0.78)',
                                color: '#f59e0b',
                                padding: '0.1rem 0.4rem',
                                borderRadius: 999,
                                fontSize: '0.72rem',
                                fontWeight: 700,
                              }}
                            >
                              {'★'.repeat(entry.rating)}
                            </span>
                          )}
                        </button>
                        <div style={{ padding: '0.6rem 0.7rem', display: 'grid', gap: '0.25rem' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.86rem', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {entry.recipe_title}
                          </div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <span>{formatRelativeTime(entry.made_at)}</span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              aria-label="Edit cook"
                              onClick={() => {
                                setViewMode('list');
                                startEditing(entry);
                              }}
                              style={{ padding: '0.1rem 0.35rem', fontSize: '0.7rem', minHeight: 22 }}
                            >
                              <Pencil size={11} /> Edit
                            </button>
                          </div>
                          {(entry.cook_source || tempLabel) && (
                            <div style={{ fontSize: '0.72rem', color: st?.color || 'var(--text-secondary)', fontWeight: 600 }}>
                              {[entry.cook_source, tempLabel].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()
          ) : (
            <div style={{ display: 'grid', gap: '1.1rem' }}>
              {groupedHistory.map((group) => (
                <section key={group.label} style={{ display: 'grid', gap: '0.6rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border)', paddingBottom: '0.3rem' }}>
                    <h3 style={{ margin: 0, fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                      {group.label}
                    </h3>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                      {group.entries.length} {group.entries.length === 1 ? 'cook' : 'cooks'}
                    </span>
                  </div>

                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.65rem' }}>
                    {group.entries.map((entry) => {
                      const isUnassigned = entry.recipe_id === 'unassigned';
                      const hasProbe = !!entry.combustion_csv;
                      const recipe = recipeMap.get(entry.recipe_id);
                      const repeatNum = repeatNumberById.get(entry.id) || 1;
                      const fullDate = new Date(entry.made_at * 1000).toLocaleString();
                      const thumbUrl = recipe?.image ? resolveMediaUrl(recipe.image) : null;

                      return (
                        <li
                          key={entry.id}
                          style={{
                            padding: '0.8rem 0.95rem',
                            background: 'var(--bg-input)',
                            borderRadius: 12,
                            border: '1px solid var(--border)',
                            borderLeft: `3px solid ${hasProbe ? '#f59e0b' : isUnassigned ? '#ef4444' : '#60a5fa'}`,
                            display: 'grid',
                            gap: '0.55rem',
                          }}
                        >
                          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', flexWrap: 'wrap' }}>
                            {/* Recipe Thumbnail */}
                            {!isUnassigned && (
                              <button
                                type="button"
                                onClick={() => onSelectRecipe(entry.recipe_id)}
                                style={{
                                  width: 48,
                                  height: 48,
                                  borderRadius: 10,
                                  overflow: 'hidden',
                                  border: '1px solid var(--border)',
                                  padding: 0,
                                  background: 'var(--bg-secondary)',
                                  flexShrink: 0,
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: 'var(--text-muted)',
                                }}
                                aria-label={`Open ${entry.recipe_title}`}
                              >
                                {thumbUrl ? (
                                  <img
                                    src={thumbUrl}
                                    alt={entry.recipe_title}
                                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                    loading="lazy"
                                  />
                                ) : (
                                  <UtensilsCrossed size={18} />
                                )}
                              </button>
                            )}

                            {/* Main Content */}
                            <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: '0.94rem', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                {isUnassigned ? (
                                  <span>Unassigned Cook</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    style={{ padding: 0, fontWeight: 700, fontSize: '0.94rem', color: 'var(--text-primary)', textAlign: 'left' }}
                                    onClick={() => onSelectRecipe(entry.recipe_id)}
                                  >
                                    {entry.recipe_title}
                                  </button>
                                )}
                                {!isUnassigned && (recipeCountById.get(entry.recipe_id) || 0) >= 2 && (
                                  <button
                                    type="button"
                                    className="badge"
                                    onClick={() => setCompareRecipeId(entry.recipe_id)}
                                    aria-label={`Compare cooks for ${entry.recipe_title}`}
                                    title="Compare all cooks of this recipe side by side"
                                    style={{ fontSize: '0.66rem', background: 'rgba(96,165,250,0.14)', border: '1px solid rgba(96,165,250,0.35)', color: '#60a5fa', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3 }}
                                  >
                                    <Columns3 size={10} /> {ordinal(repeatNum)} time
                                  </button>
                                )}
                                {entry.outcome && (() => {
                                  const ost = getOutcomeStyle(entry.outcome);
                                  return (
                                    <span
                                      className="badge"
                                      style={{ fontSize: '0.68rem', background: ost.bg, border: `1px solid ${ost.border}`, color: ost.color, fontWeight: 700 }}
                                    >
                                      {entry.outcome}
                                    </span>
                                  );
                                })()}
                                {isUnassigned && (
                                  <span className="badge" style={{ fontSize: '0.66rem', background: 'rgba(245,158,11,0.16)', color: '#f59e0b', fontWeight: 700 }}>
                                    Unassigned
                                  </span>
                                )}
                                {hasProbe && (
                                  <span className="badge" style={{ fontSize: '0.66rem', background: 'rgba(16,185,129,0.14)', color: '#10b981', fontWeight: 700 }}>
                                    Probe
                                  </span>
                                )}
                                <span
                                  title={fullDate}
                                  style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: '0.78rem' }}
                                >
                                  {formatRelativeTime(entry.made_at)}
                                </span>
                              </div>

                              {editingId === entry.id ? (
                                <div
                                  style={{
                                    display: 'grid',
                                    gap: '0.5rem',
                                    marginTop: '0.45rem',
                                    padding: '0.65rem 0.75rem',
                                    background: 'var(--bg-secondary)',
                                    borderRadius: 10,
                                    border: '1px solid var(--border)',
                                    maxWidth: 520,
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.45rem' }}>
                                    <div style={{ display: 'inline-flex', gap: 2 }}>
                                      {[1, 2, 3, 4, 5].map((star) => (
                                        <button
                                          key={star}
                                          type="button"
                                          className="btn btn-ghost btn-sm"
                                          style={{ padding: '0.1rem 0.25rem', minHeight: 28, fontSize: '1rem', color: (editRating ?? 0) >= star ? '#f59e0b' : 'var(--text-muted)' }}
                                          onClick={() => setEditRating((prev) => (prev === star ? null : star))}
                                        >
                                          {(editRating ?? 0) >= star ? '★' : '☆'}
                                        </button>
                                      ))}
                                    </div>
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                      <Calendar size={13} />
                                      <span>Date made</span>
                                      <input
                                        type="date"
                                        className="input"
                                        aria-label="Date made"
                                        value={editDate}
                                        onChange={(e) => setEditDate(e.target.value)}
                                        style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30 }}
                                      />
                                    </label>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--text-secondary)', flex: '1 1 175px' }}>
                                      <Flame size={13} />
                                      <select
                                        className="input"
                                        aria-label="Cook source"
                                        value={editCookSource}
                                        onChange={(e) => setEditCookSource(e.target.value)}
                                        style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, flex: 1 }}
                                      >
                                        <option value="">Cook source…</option>
                                        {COOK_SOURCE_GROUPS.map((group) => (
                                          <optgroup key={group.label} label={group.label}>
                                            {group.options.map((opt) => (
                                              <option key={opt} value={opt}>{opt}</option>
                                            ))}
                                          </optgroup>
                                        ))}
                                      </select>
                                    </label>
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                      <span>Set (°{tempUnit.toUpperCase()})</span>
                                      <input
                                        type="number"
                                        step="0.5"
                                        className="input"
                                        aria-label="Cook temperature"
                                        placeholder={tempUnit === 'f' ? '392' : '200'}
                                        value={editCookTemp}
                                        onChange={(e) => setEditCookTemp(e.target.value)}
                                        style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, width: 78 }}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      aria-expanded={showEditMore}
                                      onClick={() => setShowEditMore((v) => !v)}
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '0.74rem', minHeight: 30, marginLeft: 'auto' }}
                                    >
                                      {showEditMore ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                      More details
                                    </button>
                                  </div>
                                  {showEditMore && (
                                    <div style={{ display: 'grid', gap: '0.45rem' }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                          <span>Rest Start (°{tempUnit.toUpperCase()})</span>
                                          <input
                                            type="number"
                                            step="0.1"
                                            className="input"
                                            aria-label="Rest start temperature"
                                            placeholder={tempUnit === 'f' ? '124' : '51'}
                                            value={editPullTemp}
                                            onChange={(e) => setEditPullTemp(e.target.value)}
                                            style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, width: 74 }}
                                          />
                                        </label>
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                          <Clock size={12} />
                                          <input
                                            type="number"
                                            step="1"
                                            min="0"
                                            className="input"
                                            aria-label="Cook duration minutes"
                                            placeholder="Min"
                                            value={editDurationMin}
                                            onChange={(e) => setEditDurationMin(e.target.value)}
                                            style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, width: 68 }}
                                          />
                                        </label>
                                      </div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                        <input
                                          type="text"
                                          className="input"
                                          aria-label="Cut weight or thickness"
                                          placeholder="Cut weight / thickness…"
                                          value={editCutWeight}
                                          onChange={(e) => setEditCutWeight(e.target.value)}
                                          style={{ fontSize: '0.78rem', padding: '0.25rem 0.5rem', minHeight: 30, flex: '1 1 160px' }}
                                        />
                                        <input
                                          type="text"
                                          className="input"
                                          aria-label="Fuel or smoke setup"
                                          placeholder="Wood / fuel / smoke…"
                                          value={editFuelSetup}
                                          onChange={(e) => setEditFuelSetup(e.target.value)}
                                          style={{ fontSize: '0.78rem', padding: '0.25rem 0.5rem', minHeight: 30, flex: '1 1 170px' }}
                                        />
                                      </div>
                                    </div>
                                  )}
                                  <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', alignItems: 'center' }} role="group" aria-label="Edit outcome">
                                    {COOK_OUTCOMES.map((opt) => {
                                      const active = editOutcome === opt;
                                      const st = getOutcomeStyle(opt);
                                      return (
                                        <button
                                          key={opt}
                                          type="button"
                                          className="badge"
                                          aria-pressed={active}
                                          onClick={() => setEditOutcome((prev) => (prev === opt ? '' : opt))}
                                          style={{
                                            cursor: 'pointer',
                                            fontSize: '0.7rem',
                                            padding: '0.14rem 0.45rem',
                                            background: active ? st.bg : 'var(--bg-input)',
                                            border: `1px solid ${active ? st.border : 'var(--border)'}`,
                                            color: active ? st.color : 'var(--text-secondary)',
                                            fontWeight: active ? 700 : 500,
                                          }}
                                        >
                                          {opt}
                                        </button>
                                      );
                                    })}
                                  </div>
                                  <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
                                    <label className="btn btn-secondary btn-sm" style={{ cursor: uploadingEditPhoto ? 'wait' : 'pointer', fontSize: '0.74rem', padding: '0.18rem 0.5rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                      <Camera size={12} />
                                      <span>{uploadingEditPhoto ? 'Uploading…' : editCookPhoto ? 'Replace Photo' : 'Add Photo'}</span>
                                      <input
                                        type="file"
                                        accept="image/*"
                                        aria-label="Edit cook photo"
                                        style={{ display: 'none' }}
                                        disabled={uploadingEditPhoto}
                                        onChange={async (e) => {
                                          const file = e.target.files?.[0];
                                          e.target.value = '';
                                          if (!file) return;
                                          setUploadingEditPhoto(true);
                                          try {
                                            const uploaded = await api.uploadFile(file);
                                            setEditCookPhoto(uploaded);
                                          } catch (err: any) {
                                            showToast(err?.message || 'Failed to upload cook photo', { kind: 'error' });
                                          } finally {
                                            setUploadingEditPhoto(false);
                                          }
                                        }}
                                      />
                                    </label>
                                    {editCookPhoto && (() => {
                                      const src = resolveUploadUrl(editCookPhoto);
                                      if (!src) return null;
                                      return (
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                          <img src={src} alt="Cook photo preview" style={{ width: 28, height: 28, borderRadius: 5, objectFit: 'cover', border: '1px solid var(--border)' }} />
                                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditCookPhoto(null)} aria-label="Remove cook photo" style={{ padding: '0.1rem 0.25rem', fontSize: '0.72rem' }}>
                                            Remove
                                          </button>
                                        </span>
                                      );
                                    })()}
                                  </div>
                                  <input
                                    type="text"
                                    className="input"
                                    value={editNote}
                                    placeholder="Add a note about this cook…"
                                    onChange={(e) => setEditNote(e.target.value)}
                                    style={{ fontSize: '0.8rem', padding: '0.3rem 0.55rem', minHeight: 32 }}
                                  />
                                  <div style={{ display: 'flex', gap: '0.35rem' }}>
                                    <button type="button" className="btn btn-primary btn-sm" disabled={savingEdit} onClick={() => handleSaveEdit(entry)}>
                                      {savingEdit ? 'Saving…' : 'Save'}
                                    </button>
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingId(null)}>
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                (entry.rating != null || entry.note) && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginTop: 3 }}>
                                    {entry.rating != null && (
                                      <span style={{ color: '#f59e0b', fontSize: '0.86rem', letterSpacing: 1 }}>
                                        {'★'.repeat(entry.rating)}{'☆'.repeat(Math.max(0, 5 - entry.rating))}
                                      </span>
                                    )}
                                    {entry.note && (
                                      <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>{entry.note}</span>
                                    )}
                                  </div>
                                )
                              )}

                              {/* Refined Tabular Cook Spec Table + Optional Photo */}
                              {(() => {
                                const hasMethod = Boolean(entry.cook_source || entry.cook_temp_c != null);
                                const hasTemps = entry.pull_temp_c != null;
                                const hasDuration = Boolean(
                                  (entry.cook_duration_sec != null && entry.cook_duration_sec > 0) ||
                                  (entry.rest_duration_sec != null && entry.rest_duration_sec > 0)
                                );
                                const hasWeight = Boolean(entry.cut_weight);
                                const hasFuel = Boolean(entry.fuel_setup);
                                const hasSpecs = hasMethod || hasTemps || hasDuration || hasWeight || hasFuel;
                                const photoSrc = entry.cook_photo ? resolveUploadUrl(entry.cook_photo) : null;
                                if (!hasSpecs && !photoSrc) return null;

                                const thStyle: React.CSSProperties = {
                                  textAlign: 'left',
                                  padding: '0.42rem 0.75rem',
                                  fontSize: '0.64rem',
                                  fontWeight: 700,
                                  letterSpacing: '0.07em',
                                  textTransform: 'uppercase',
                                  color: 'var(--text-muted)',
                                  background: 'rgba(148, 163, 184, 0.07)',
                                  borderRight: '1px solid rgba(148, 163, 184, 0.14)',
                                  borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
                                  whiteSpace: 'nowrap',
                                  width: '1%',
                                  verticalAlign: 'middle',
                                };
                                const tdStyle: React.CSSProperties = {
                                  padding: '0.42rem 0.75rem',
                                  fontSize: '0.8rem',
                                  fontWeight: 600,
                                  fontVariantNumeric: 'tabular-nums',
                                  color: 'var(--text-primary)',
                                  borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
                                  whiteSpace: 'normal',
                                  wordBreak: 'break-word',
                                  verticalAlign: 'middle',
                                };
                                const cols: Array<{ key: string; header: React.ReactNode; cell: React.ReactNode }> = [];
                                if (hasMethod) {
                                  const st = getCookSourceStyle(entry.cook_source);
                                  const tempLabel = formatCookTemp(entry.cook_temp_c, tempUnit);
                                  cols.push({
                                    key: 'method',
                                    header: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Flame size={10} /> Method</span>,
                                    cell: (
                                      <span style={{ color: st.color, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                        <span>
                                          {entry.cook_source && tempLabel
                                            ? `${entry.cook_source} · ${tempLabel}`
                                            : entry.cook_source || `Set ${tempLabel}`}
                                        </span>
                                      </span>
                                    ),
                                  });
                                }
                                if (hasTemps) {
                                  cols.push({
                                    key: 'temps',
                                    header: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Thermometer size={10} /> Internal Temps</span>,
                                    cell: (
                                      <span style={{ color: '#10b981', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                        {entry.peak_temp_c != null
                                          ? `Rest Start ${fmtTemp(entry.pull_temp_c)} → Peak ${fmtTemp(entry.peak_temp_c)}${entry.carryover_c != null ? ` (${fmtDelta(entry.carryover_c)})` : ''}`
                                          : `Rest Start ${fmtTemp(entry.pull_temp_c)}`}
                                      </span>
                                    ),
                                  });
                                }
                                if (hasDuration) {
                                  cols.push({
                                    key: 'duration',
                                    header: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Clock size={10} /> Duration</span>,
                                    cell: (
                                      <span>
                                        {entry.cook_duration_sec != null && entry.cook_duration_sec > 0 && `Cook ${formatDurationCompact(entry.cook_duration_sec)}`}
                                        {entry.rest_duration_sec != null && entry.rest_duration_sec > 0 && (
                                          <span style={{ color: 'var(--text-secondary)' }}>
                                            {entry.cook_duration_sec != null && entry.cook_duration_sec > 0 ? ' · ' : ''}
                                            Rest {formatDurationCompact(entry.rest_duration_sec)}
                                          </span>
                                        )}
                                      </span>
                                    ),
                                  });
                                }
                                if (hasWeight) {
                                  cols.push({
                                    key: 'weight',
                                    header: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Scale size={10} /> Cut / Weight</span>,
                                    cell: <span>{entry.cut_weight}</span>,
                                  });
                                }
                                if (hasFuel) {
                                  cols.push({
                                    key: 'fuel',
                                    header: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Flame size={10} /> Fuel / Smoke</span>,
                                    cell: <span style={{ color: '#f59e0b' }}>{entry.fuel_setup}</span>,
                                  });
                                }
                                return (
                                  <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'center', marginTop: '0.55rem', flexWrap: 'wrap' }}>
                                    {hasSpecs && (
                                      <div
                                        className="cook-spec-grid"
                                        style={{
                                          flex: '1 1 260px',
                                          overflow: 'hidden',
                                          borderRadius: 12,
                                          border: '1px solid rgba(148, 163, 184, 0.22)',
                                          background: 'var(--bg-secondary)',
                                          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.03)',
                                        }}
                                      >
                                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                          <tbody>
                                            {cols.map((col, idx) => {
                                              const isLast = idx === cols.length - 1;
                                              return (
                                                <tr key={col.key}>
                                                  <th
                                                    scope="row"
                                                    style={{
                                                      ...thStyle,
                                                      borderBottom: isLast ? 'none' : thStyle.borderBottom,
                                                    }}
                                                  >
                                                    {col.header}
                                                  </th>
                                                  <td
                                                    style={{
                                                      ...tdStyle,
                                                      borderBottom: isLast ? 'none' : tdStyle.borderBottom,
                                                    }}
                                                  >
                                                    {col.cell}
                                                  </td>
                                                </tr>
                                              );
                                            })}
                                          </tbody>
                                        </table>
                                      </div>
                                    )}
                                    {photoSrc && (
                                      <button
                                        type="button"
                                        onClick={() => setLightboxPhoto({ url: photoSrc, title: entry.recipe_title })}
                                        aria-label={`View cook photo for ${entry.recipe_title}`}
                                        style={{
                                          padding: 0,
                                          border: '1px solid rgba(148, 163, 184, 0.28)',
                                          borderRadius: 12,
                                          overflow: 'hidden',
                                          cursor: 'pointer',
                                          background: 'var(--bg-secondary)',
                                          display: 'inline-flex',
                                          position: 'relative',
                                          width: 72,
                                          height: 72,
                                          flexShrink: 0,
                                        }}
                                      >
                                        <img
                                          src={photoSrc}
                                          alt={`${entry.recipe_title} cook photo`}
                                          loading="lazy"
                                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                        />
                                        <span
                                          style={{
                                            position: 'absolute',
                                            right: 4,
                                            bottom: 4,
                                            width: 19,
                                            height: 19,
                                            borderRadius: 999,
                                            background: 'rgba(0, 0, 0, 0.65)',
                                            color: '#fff',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                          }}
                                        >
                                          <Camera size={10} />
                                        </span>
                                      </button>
                                    )}
                                  </div>
                                );
                              })()}

                              {/* Nutrition & Tag Pills */}
                              {((recipe?.nutrition?.calories != null && recipe.nutrition.calories > 0) || (recipe?.tags && recipe.tags.length > 0)) && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.35rem', fontSize: '0.72rem' }}>
                                  {recipe?.nutrition?.calories != null && recipe.nutrition.calories > 0 && (
                                    <span className="badge" style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-secondary)' }}>
                                      {Math.round(recipe.nutrition.calories)} kcal
                                      {recipe.nutrition.protein_g != null ? ` · ${recipe.nutrition.protein_g.toFixed(0)}g P` : ''}
                                    </span>
                                  )}
                                  {recipe?.tags?.slice(0, 3).map((tag) => (
                                    <button
                                      key={tag}
                                      type="button"
                                      className="badge"
                                      onClick={() => handleFilterByTag(tag)}
                                      style={{
                                        border: '1px solid var(--border)',
                                        background: activeTag?.toLowerCase() === tag.toLowerCase()
                                          ? 'rgba(245, 158, 11, 0.22)'
                                          : 'transparent',
                                        color: activeTag?.toLowerCase() === tag.toLowerCase()
                                          ? '#f59e0b'
                                          : 'var(--text-muted)',
                                        cursor: 'pointer',
                                        padding: '0.1rem 0.4rem',
                                      }}
                                    >
                                      #{tag}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>

                            {/* Actions */}
                            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center', position: 'relative' }}>
                              <button
                                type="button"
                                className={`btn btn-sm ${editingId === entry.id ? 'btn-primary' : 'btn-secondary'}`}
                                aria-label="Edit cook"
                                title="Edit cook details"
                                onClick={() => (editingId === entry.id ? setEditingId(null) : startEditing(entry))}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}
                              >
                                <Pencil size={13} /> Edit
                              </button>
                              {hasProbe && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => setExpandedChartId((prev) => (prev === entry.id ? null : entry.id))}
                                >
                                  {expandedChartId === entry.id ? 'Hide Chart' : 'Show Chart'}
                                </button>
                              )}
                              {!isUnassigned && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => openCookAgain(entry)}
                                  title="Log this recipe again (pre-fills method & setup)"
                                  style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                                >
                                  <RotateCcw size={13} /> Again
                                </button>
                              )}
                              <div style={{ position: 'relative' }} onMouseDown={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  aria-label="More cook actions"
                                  aria-haspopup="menu"
                                  aria-expanded={openMenuId === entry.id}
                                  onClick={() => setOpenMenuId((prev) => (prev === entry.id ? null : entry.id))}
                                  style={{ padding: '0.25rem 0.35rem' }}
                                >
                                  <MoreVertical size={15} />
                                </button>
                                {openMenuId === entry.id && (
                                  <div
                                    role="menu"
                                    className="dropdown-content dropdown-menu glass"
                                    style={{
                                      position: 'absolute',
                                      right: 0,
                                      top: 'calc(100% + 4px)',
                                      minWidth: 185,
                                      padding: '0.3rem',
                                      zIndex: 80,
                                      background: 'var(--bg-secondary)',
                                      border: '1px solid var(--border)',
                                      borderRadius: 10,
                                      boxShadow: 'var(--shadow-lg)',
                                      display: 'grid',
                                      gap: 2,
                                    }}
                                  >
                                    {!isUnassigned && (entry.pull_temp_c != null || entry.peak_temp_c != null) && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="dropdown-item"
                                        disabled={applyingTempsId === entry.id}
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          handleApplyRecipeTemps(entry);
                                        }}
                                        style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%', textAlign: 'left', padding: '0.45rem 0.6rem', borderRadius: 7, fontSize: '0.82rem' }}
                                      >
                                        <Thermometer size={14} /> {applyingTempsId === entry.id ? 'Saving…' : 'Set Recipe Temps'}
                                      </button>
                                    )}
                                    {!isUnassigned && (recipeCountById.get(entry.recipe_id) || 0) >= 2 && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="dropdown-item"
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          setCompareRecipeId(entry.recipe_id);
                                        }}
                                        style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%', textAlign: 'left', padding: '0.45rem 0.6rem', borderRadius: 7, fontSize: '0.82rem' }}
                                      >
                                        <Columns3 size={14} /> Compare Cooks ({recipeCountById.get(entry.recipe_id)})
                                      </button>
                                    )}
                                    {!isUnassigned && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="dropdown-item"
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          onSelectRecipe(entry.recipe_id);
                                        }}
                                        style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%', textAlign: 'left', padding: '0.45rem 0.6rem', borderRadius: 7, fontSize: '0.82rem' }}
                                      >
                                        <ExternalLink size={14} /> Open Recipe
                                      </button>
                                    )}
                                    {(() => {
                                      const safeCsvUrl = resolveUploadUrl(entry.combustion_csv);
                                      if (!safeCsvUrl) return null;
                                      return (
                                        <a
                                          href={safeCsvUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          role="menuitem"
                                          className="dropdown-item"
                                          onClick={() => setOpenMenuId(null)}
                                          style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%', textAlign: 'left', padding: '0.45rem 0.6rem', borderRadius: 7, fontSize: '0.82rem', color: 'inherit', textDecoration: 'none' }}
                                        >
                                          <Download size={14} /> Download CSV
                                        </a>
                                      );
                                    })()}
                                    <button
                                      type="button"
                                      role="menuitem"
                                      className="dropdown-item"
                                      aria-label="Delete cook history"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        handleDelete(entry);
                                      }}
                                      style={{ display: 'flex', alignItems: 'center', gap: 7, width: '100%', textAlign: 'left', padding: '0.45rem 0.6rem', borderRadius: 7, fontSize: '0.82rem', color: 'var(--danger, #ef4444)' }}
                                    >
                                      <Trash2 size={14} /> Delete Cook
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>

                          {isUnassigned && (
                            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                              <select
                                className="input"
                                value={reassignTargets[entry.id] || ''}
                                onChange={(e) => setReassignTargets((prev) => ({ ...prev, [entry.id]: e.target.value }))}
                                style={{ flex: '1 1 200px', minHeight: 34, fontSize: '0.82rem' }}
                              >
                                <option value="">Link to recipe…</option>
                                {sortedRecipes.map((r) => (
                                  <option key={r.id} value={r.id}>{r.title}</option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={!reassignTargets[entry.id] || linkingId === entry.id}
                                onClick={() => handleMoveToRecipe(entry)}
                              >
                                <Link2 size={13} /> {linkingId === entry.id ? 'Linking…' : 'Link'}
                              </button>
                            </div>
                          )}

                          {hasProbe && expandedChartId === entry.id && entry.combustion_csv && (
                            <div style={{ marginTop: '0.35rem' }}>
                              <React.Suspense fallback={<div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Loading chart…</div>}>
                                <CombustionChart
                                  csvUrl={entry.combustion_csv}
                                  tempUnit={tempUnit}
                                  recipeTitle={entry.recipe_title}
                                  showAllSensors={showAllSensors}
                                  pullTempC={entry.pull_temp_c ?? null}
                                />
                              </React.Suspense>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'insights' && (
        <div id="cooking-insights-panel" style={{ display: 'grid', gap: '1rem' }}>
          {/* Kitchen Replay CTA Banner */}
          {history.length > 0 && (
            <button
              type="button"
              onClick={() => setShowYearReview(true)}
              style={{
                width: '100%',
                textAlign: 'left',
                padding: '1rem 1.25rem',
                borderRadius: 14,
                border: '1px solid rgba(251, 191, 36, 0.35)',
                background: 'linear-gradient(135deg, rgba(124, 45, 18, 0.65) 0%, rgba(30, 27, 75, 0.72) 100%)',
                color: '#f8fafc',
                cursor: 'pointer',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '0.75rem',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'grid', gap: 4 }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.09em', textTransform: 'uppercase', color: '#fde68a' }}>
                  <Sparkles size={14} /> Kitchen Replay
                </div>
                <div style={{ fontSize: '1.15rem', fontWeight: 800 }}>
                  Your Chef Persona: <span style={{ color: insights.persona.color }}>{insights.persona.title}</span>
                </div>
                <div style={{ fontSize: '0.8rem', opacity: 0.86 }}>{insights.persona.subtitle}</div>
              </div>
              <span
                style={{
                  padding: '0.45rem 0.95rem',
                  borderRadius: 999,
                  background: '#fbbf24',
                  color: '#0f172a',
                  fontWeight: 800,
                  fontSize: '0.82rem',
                  whiteSpace: 'nowrap',
                }}
              >
                Open Year in Review →
              </span>
            </button>
          )}

          {/* Most Cooked Meal by Day of Week */}
          <div id="insights-meal-by-day" className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Calendar size={16} style={{ color: '#60a5fa' }} /> Most Cooked Meal by Day
              </h3>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                {insights.weekdayPct}% Weekdays · {insights.weekendPct}% Weekends
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(118px, 1fr))', gap: '0.5rem' }}>
              {insights.topMealByWeekday.map((d) => {
                const isBusiest = insights.favWeekday === d.dayLabel && d.totalCooks > 0;
                return (
                  <div
                    key={d.dayLabel}
                    style={{
                      padding: '0.6rem 0.65rem',
                      borderRadius: 10,
                      border: isBusiest ? '1px solid rgba(96, 165, 250, 0.45)' : '1px solid var(--border)',
                      background: isBusiest ? 'rgba(96, 165, 250, 0.1)' : 'var(--bg-input)',
                      display: 'grid',
                      gap: 4,
                      alignContent: 'start',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.7rem', fontWeight: 800, color: isBusiest ? '#60a5fa' : 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      <span>{d.dayLabel}</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{d.totalCooks > 0 ? `${d.totalCooks}` : '—'}</span>
                    </div>
                    {d.topRecipeId && d.topRecipeTitle ? (
                      <button
                        type="button"
                        onClick={() => onSelectRecipe(d.topRecipeId!)}
                        style={{
                          padding: 0,
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--text-primary)',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          textAlign: 'left',
                          cursor: 'pointer',
                          lineHeight: 1.3,
                        }}
                        title={`${d.topRecipeTitle} (${d.topCount}× on ${d.dayLabel})`}
                      >
                        {d.topRecipeTitle}
                      </button>
                    ) : (
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>—</span>
                    )}
                    {d.topCount > 0 && (
                      <span style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                        {d.topCount}× cooked
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Fun Kitchen Records & Rhythm */}
          <div id="insights-fun-records" className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.7rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Award size={16} style={{ color: '#f59e0b' }} /> Fun Kitchen Records
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.55rem', fontVariantNumeric: 'tabular-nums' }}>
              <div style={{ padding: '0.65rem 0.75rem', borderRadius: 10, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Nailed It Rate</div>
                <div style={{ fontSize: '1.22rem', fontWeight: 800, color: '#10b981', marginTop: 2 }}>
                  {insights.outcomeWinRatePct != null ? `${insights.outcomeWinRatePct}%` : '—'}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                  {insights.outcomeTagged > 0 ? 'Best Yet / Spot On' : 'Tag outcomes to track'}
                </div>
              </div>
              <div style={{ padding: '0.65rem 0.75rem', borderRadius: 10, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Active Cook Time</div>
                <div style={{ fontSize: '1.22rem', fontWeight: 800, color: '#60a5fa', marginTop: 2 }}>
                  {insights.totalCookHours > 0 ? `${insights.totalCookHours.toFixed(1)}h` : '—'}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>Across logged cooks</div>
              </div>
              <div style={{ padding: '0.65rem 0.75rem', borderRadius: 10, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Busiest Day Ever</div>
                <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#f59e0b', marginTop: 2 }}>
                  {insights.busiestDate ? `${insights.busiestDate.count} cooks` : '—'}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                  {insights.busiestDate ? insights.busiestDate.key : '—'}
                </div>
              </div>
              <div style={{ padding: '0.65rem 0.75rem', borderRadius: 10, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Hottest Set Temp</div>
                <div style={{ fontSize: '1.22rem', fontWeight: 800, color: '#f97316', marginTop: 2 }}>
                  {insights.hottestSetTempEntry?.cook_temp_c != null
                    ? formatCookTemp(insights.hottestSetTempEntry.cook_temp_c, tempUnit)
                    : '—'}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {insights.hottestSetTempEntry?.recipe_title || 'Log cook temps'}
                </div>
              </div>
              <div style={{ padding: '0.65rem 0.75rem', borderRadius: 10, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Favorite Fuel</div>
                <div style={{ fontSize: '1.04rem', fontWeight: 800, color: '#fbbf24', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {insights.topFuelSetup ? insights.topFuelSetup.name : '—'}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                  {insights.topFuelSetup ? `Used ${insights.topFuelSetup.count}×` : 'Log BBQ fuel/wood'}
                </div>
              </div>
            </div>
            {/* Weekend vs Weekday split bar */}
            {history.length > 0 && (
              <div style={{ display: 'grid', gap: 5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                  <span>Weekdays ({insights.weekdayPct}%)</span>
                  <span>Weekends ({insights.weekendPct}%)</span>
                </div>
                <div style={{ display: 'flex', height: 10, borderRadius: 999, overflow: 'hidden', background: 'var(--bg-input)' }}>
                  <div style={{ width: `${insights.weekdayPct}%`, background: '#60a5fa' }} />
                  <div style={{ width: `${insights.weekendPct}%`, background: '#f59e0b' }} />
                </div>
              </div>
            )}
          </div>

          {/* 12-Week Cooking Activity Heatmap */}
          <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.7rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Calendar size={16} style={{ color: '#f59e0b' }} /> Last 12 Weeks Activity
              </h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                <span>Less</span>
                {[0, 1, 2, 3].map((lvl) => (
                  <span
                    key={lvl}
                    style={{
                      width: 11,
                      height: 11,
                      borderRadius: 3,
                      background: heatmapColor(lvl, false),
                      border: '1px solid var(--border)',
                    }}
                  />
                ))}
                <span>More</span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingBottom: 4 }}>
              <div style={{ display: 'grid', gridTemplateRows: 'repeat(7, 14px)', gap: 3, fontSize: '0.62rem', color: 'var(--text-muted)', paddingRight: 4, alignItems: 'center' }}>
                <span>M</span><span></span><span>W</span><span></span><span>F</span><span></span><span>S</span>
              </div>
              {insights.heatmapWeeks.map((week, wi) => (
                <div key={wi} style={{ display: 'grid', gridTemplateRows: 'repeat(7, 14px)', gap: 3 }}>
                  {week.map((cell) => (
                    <div
                      key={cell.key}
                      title={cell.isFuture ? '' : `${cell.label}: ${cell.count} cook${cell.count === 1 ? '' : 's'}`}
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: 3,
                        background: heatmapColor(cell.count, cell.isFuture),
                        border: cell.isFuture ? 'none' : '1px solid var(--border)',
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>

          {/* Hero KPI Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.65rem' }}>
            {[
              { label: 'TOTAL COOKS', value: String(insights.totalCount), color: '#f59e0b' },
              { label: 'UNIQUE RECIPES', value: String(insights.uniqueCount), color: '#60a5fa' },
              { label: 'AVG RATING', value: insights.avgRating != null ? `${insights.avgRating.toFixed(1)} ★` : '—', color: '#f59e0b' },
              { label: 'CURRENT STREAK', value: `${insights.streaks.current}d`, color: '#10b981' },
              { label: 'LONGEST STREAK', value: `${insights.streaks.longest}d`, color: '#10b981' },
              { label: 'REPEAT RATE', value: `${insights.repeatRatePct}%`, color: '#60a5fa' },
              { label: 'PROBE HOURS', value: insights.totalProbeHours > 0 ? `${insights.totalProbeHours.toFixed(1)}h` : '—', color: '#a78bfa' },
            ].map((kpi) => (
              <div key={kpi.label} className="card" style={{ padding: '0.8rem 0.95rem', display: 'grid', gap: 4, fontVariantNumeric: 'tabular-nums' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, letterSpacing: '0.07em', color: 'var(--text-muted)' }}>
                  {kpi.label}
                </div>
                <div style={{ fontSize: '1.42rem', fontWeight: 800, color: kpi.color }}>
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* Forgotten Favourites */}
          {insights.forgottenFavorites.length > 0 && (
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.7rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                <RotateCcw size={16} style={{ color: '#60a5fa' }} /> Worth Making Again
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.6rem' }}>
                {insights.forgottenFavorites.map((fav) => {
                  const rec = recipeMap.get(fav.recipe_id);
                  const thumb = rec?.image ? resolveMediaUrl(rec.image) : null;
                  return (
                    <button
                      key={fav.recipe_id}
                      type="button"
                      onClick={() => onSelectRecipe(fav.recipe_id)}
                      style={{
                        display: 'flex',
                        gap: '0.6rem',
                        alignItems: 'center',
                        padding: '0.55rem 0.65rem',
                        borderRadius: 10,
                        border: '1px solid var(--border)',
                        background: 'var(--bg-input)',
                        textAlign: 'left',
                        cursor: 'pointer',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <div style={{ width: 40, height: 40, borderRadius: 8, overflow: 'hidden', background: 'var(--bg-secondary)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                        {thumb ? <img src={thumb} alt={fav.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" /> : <UtensilsCrossed size={16} />}
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 700, fontSize: '0.84rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fav.title}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {fav.avgRating != null ? `${fav.avgRating.toFixed(1)}★ · ` : ''}
                          {fav.count}× · Last {formatRelativeTime(fav.lastMade)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Fun Kitchen Habits & Records */}
          <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.75rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Award size={17} style={{ color: '#f59e0b' }} /> Kitchen Highlights &amp; Records
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '0.65rem' }}>
              <div style={{ background: 'var(--bg-input)', padding: '0.7rem 0.9rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Calendar size={12} /> FAVORITE DAY
                </div>
                <div style={{ fontSize: '1.15rem', fontWeight: 700, marginTop: 3 }}>{insights.favWeekday}</div>
              </div>
              <div style={{ background: 'var(--bg-input)', padding: '0.7rem 0.9rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Clock size={12} /> FAVORITE TIME
                </div>
                <div style={{ fontSize: '0.96rem', fontWeight: 700, marginTop: 5 }}>{insights.favTime}</div>
              </div>
              <div style={{ background: 'var(--bg-input)', padding: '0.7rem 0.9rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Flame size={12} style={{ color: '#ef4444' }} /> HIGHEST PEAK TEMP
                </div>
                <div style={{ fontSize: '1.1rem', fontWeight: 700, marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
                  {fmtTemp(insights.highestPeakEntry?.peak_temp_c)}
                </div>
                {insights.highestPeakEntry && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 2 }}>{insights.highestPeakEntry.recipe_title}</div>
                )}
              </div>
              <div style={{ background: 'var(--bg-input)', padding: '0.7rem 0.9rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700 }}>
                  BIGGEST CARRYOVER
                </div>
                <div style={{ fontSize: '1.1rem', fontWeight: 700, marginTop: 3, color: '#10b981', fontVariantNumeric: 'tabular-nums' }}>
                  {fmtDelta(insights.biggestCarryoverEntry?.carryover_c)}
                </div>
                {insights.biggestCarryoverEntry && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 2 }}>{insights.biggestCarryoverEntry.recipe_title}</div>
                )}
              </div>
              <div style={{ background: 'var(--bg-input)', padding: '0.7rem 0.9rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700 }}>
                  LIBRARY EXPLORED
                </div>
                <div style={{ fontSize: '1.1rem', fontWeight: 700, marginTop: 3, color: '#60a5fa', fontVariantNumeric: 'tabular-nums' }}>
                  {recipes.length > 0 ? `${insights.libraryExploredPct}%` : '—'}
                </div>
                {recipes.length > 0 && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 2 }}>
                    {insights.uniqueCookedCount} / {recipes.length} recipes
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Cooks by Weekday & Rating Distribution */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem' }}>
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.7rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Cooks by Day of Week</h3>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.45rem', height: 110 }}>
                {ORDERED_WEEKDAYS.map((dayIdx) => {
                  const cnt = insights.weekdayCounts[dayIdx];
                  const maxD = Math.max(1, ...insights.weekdayCounts);
                  return (
                    <div key={dayIdx} style={{ flex: 1, display: 'grid', justifyItems: 'center', gap: 4 }}>
                      <span style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', fontWeight: 700 }}>{cnt}</span>
                      <div
                        style={{
                          width: '100%',
                          height: Math.max(6, Math.round((cnt / maxD) * 72)),
                          borderRadius: '6px 6px 2px 2px',
                          background: cnt === maxD && cnt > 0
                            ? 'linear-gradient(180deg, #10b981 0%, rgba(16,185,129,0.45) 100%)'
                            : 'linear-gradient(180deg, #60a5fa 0%, rgba(96,165,250,0.35) 100%)',
                        }}
                      />
                      <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>{WEEKDAYS[dayIdx]}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.6rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Rating Distribution</h3>
              <div style={{ display: 'grid', gap: '0.4rem' }}>
                {[5, 4, 3, 2, 1].map((star) => {
                  const cnt = insights.ratingCounts[star - 1];
                  const totalRated = Math.max(1, insights.ratingCounts.reduce((a, b) => a + b, 0));
                  const pct = Math.round((cnt / totalRated) * 100);
                  return (
                    <div key={star} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem', fontVariantNumeric: 'tabular-nums' }}>
                      <span style={{ width: 28, color: '#f59e0b', fontWeight: 700 }}>{star}★</span>
                      <div style={{ flex: 1, height: 10, borderRadius: 999, background: 'var(--bg-input)', overflow: 'hidden' }}>
                        <div style={{ width: `${pct}%`, height: '100%', background: '#f59e0b' }} />
                      </div>
                      <span style={{ width: 52, textAlign: 'right', color: 'var(--text-secondary)', fontSize: '0.75rem' }}>
                        {cnt} ({pct}%)
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Nutrition Snapshot */}
          <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Nutrition Snapshot (per serving avg)</h3>
              {insights.nutrition && (
                <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                  Based on {insights.nutrition.count} cook{insights.nutrition.count === 1 ? '' : 's'} with nutrition data
                </span>
              )}
            </div>
            {!insights.nutrition ? (
              <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                No nutrition data on your cooked recipes yet. Open a recipe → <strong>Edit → Estimate Nutrition</strong> (or run <strong>Nutrition Backfill</strong> in Admin → Scheduled Jobs) to populate this snapshot.
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: '0.55rem', fontVariantNumeric: 'tabular-nums' }}>
                  <div style={{ background: 'var(--bg-input)', padding: '0.6rem 0.8rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                    <div style={{ fontSize: '0.64rem', color: 'var(--text-muted)', fontWeight: 700 }}>AVG CALORIES</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 700, color: '#f59e0b' }}>
                      {insights.nutrition.avgCal != null ? `${Math.round(insights.nutrition.avgCal)} kcal` : '—'}
                    </div>
                  </div>
                  <div style={{ background: 'var(--bg-input)', padding: '0.6rem 0.8rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                    <div style={{ fontSize: '0.64rem', color: '#10b981', fontWeight: 700 }}>PROTEIN</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                      {insights.nutrition.avgProt != null ? `${insights.nutrition.avgProt.toFixed(0)}g` : '—'}
                    </div>
                  </div>
                  <div style={{ background: 'var(--bg-input)', padding: '0.6rem 0.8rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                    <div style={{ fontSize: '0.64rem', color: '#60a5fa', fontWeight: 700 }}>CARBS</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                      {insights.nutrition.avgCarbs != null ? `${insights.nutrition.avgCarbs.toFixed(0)}g` : '—'}
                    </div>
                  </div>
                  <div style={{ background: 'var(--bg-input)', padding: '0.6rem 0.8rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                    <div style={{ fontSize: '0.64rem', color: '#f97316', fontWeight: 700 }}>FAT</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                      {insights.nutrition.avgFat != null ? `${insights.nutrition.avgFat.toFixed(0)}g` : '—'}
                    </div>
                  </div>
                  <div style={{ background: 'var(--bg-input)', padding: '0.6rem 0.8rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                    <div style={{ fontSize: '0.64rem', color: 'var(--text-muted)', fontWeight: 700 }}>FIBER</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                      {insights.nutrition.avgFiber != null ? `${insights.nutrition.avgFiber.toFixed(1)}g` : '—'}
                    </div>
                  </div>
                </div>
                {insights.nutrition.macroTotal > 0 && (
                  <div style={{ display: 'grid', gap: 4 }}>
                    <div style={{ display: 'flex', height: 10, borderRadius: 999, overflow: 'hidden', gap: 2 }}>
                      <div style={{ flex: insights.nutrition.avgProt ?? 0, background: '#10b981' }} title="Protein" />
                      <div style={{ flex: insights.nutrition.avgCarbs ?? 0, background: '#60a5fa' }} title="Carbs" />
                      <div style={{ flex: insights.nutrition.avgFat ?? 0, background: '#f97316' }} title="Fat" />
                    </div>
                    <div style={{ display: 'flex', gap: '0.9rem', flexWrap: 'wrap', fontSize: '0.72rem', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                      <span style={{ color: '#10b981' }}>
                        Protein {Math.round(((insights.nutrition.avgProt ?? 0) / insights.nutrition.macroTotal) * 100)}%
                      </span>
                      <span style={{ color: '#60a5fa' }}>
                        Carbs {Math.round(((insights.nutrition.avgCarbs ?? 0) / insights.nutrition.macroTotal) * 100)}%
                      </span>
                      <span style={{ color: '#f97316' }}>
                        Fat {Math.round(((insights.nutrition.avgFat ?? 0) / insights.nutrition.macroTotal) * 100)}%
                      </span>
                    </div>
                  </div>
                )}
                {(insights.nutrition.highestProtein || insights.nutrition.lowestCal) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1.25rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    {insights.nutrition.highestProtein && (
                      <span>
                        Highest protein: <strong>{insights.nutrition.highestProtein.title}</strong> ({insights.nutrition.highestProtein.g.toFixed(0)}g)
                      </span>
                    )}
                    {insights.nutrition.lowestCal && (
                      <span>
                        Lightest meal: <strong>{insights.nutrition.lowestCal.title}</strong> ({Math.round(insights.nutrition.lowestCal.kcal)} kcal)
                      </span>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Combustion Telemetry Averages */}
          <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.7rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>Combustion Telemetry Averages</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: '0.6rem', fontVariantNumeric: 'tabular-nums' }}>
              {[
                { label: 'PROBE COOKS', value: String(probeHistory.length) },
                { label: 'AVG PULL', value: fmtTemp(insights.avgPull) },
                { label: 'AVG PEAK', value: fmtTemp(insights.avgPeak) },
                { label: 'AVG CARRYOVER', value: fmtDelta(insights.avgCarryover) },
                { label: 'AVG COOK', value: insights.avgCookMin != null ? `${insights.avgCookMin}m` : '—' },
                { label: 'AVG REST', value: insights.avgRestMin != null ? `${insights.avgRestMin}m` : '—' },
                { label: 'LONGEST COOK', value: insights.longestCookMin != null ? `${insights.longestCookMin}m` : '—' },
              ].map((stat) => (
                <div key={stat.label} style={{ background: 'var(--bg-input)', padding: '0.6rem 0.8rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '0.64rem', color: 'var(--text-muted)', fontWeight: 700 }}>{stat.label}</div>
                  <div style={{ fontSize: '1.1rem', fontWeight: 700, marginTop: 2 }}>{stat.value}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Monthly Activity Bar Chart */}
          {cookStats && cookStats.monthly_counts.length > 0 && (
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.75rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Cooks by Month</h3>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.5rem', height: 126, overflowX: 'auto', paddingBottom: 4 }}>
                {cookStats.monthly_counts.map((m) => {
                  const maxM = Math.max(1, ...cookStats.monthly_counts.map((x) => x.count));
                  return (
                    <div key={m.month} style={{ flex: '1 0 46px', display: 'grid', justifyItems: 'center', gap: 4 }}>
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontWeight: 700 }}>{m.count}</span>
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 42,
                          height: Math.max(8, Math.round((m.count / maxM) * 82)),
                          borderRadius: '6px 6px 2px 2px',
                          background: 'linear-gradient(180deg, #f59e0b 0%, rgba(245,158,11,0.45) 100%)',
                        }}
                      />
                      <span style={{ fontSize: '0.64rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                        {formatMonthLabel(m.month)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Cook Methods Breakdown (clickable filters) */}
          {insights.cookSourceCounts.length > 0 && (
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.6rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Flame size={16} style={{ color: '#f97316' }} /> Cook Methods Breakdown
                </h3>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Click a method to filter cook history</span>
              </div>
              <div style={{ display: 'grid', gap: '0.35rem' }}>
                {insights.cookSourceCounts.map(({ source, count }) => {
                  const maxCount = insights.cookSourceCounts[0].count;
                  const pct = Math.max(8, Math.round((count / maxCount) * 100));
                  const st = getCookSourceStyle(source);
                  return (
                    <button
                      key={source}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setCookSourceFilter(source);
                        setActiveTab('history');
                      }}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(120px, 160px) 1fr auto',
                        alignItems: 'center',
                        gap: '0.6rem',
                        fontSize: '0.82rem',
                        width: '100%',
                        padding: '0.28rem 0.45rem',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontWeight: 600, color: st.color }}>{source}</span>
                      <div style={{ height: 8, borderRadius: 999, background: 'var(--bg-input)', overflow: 'hidden' }}>
                        <div style={{ width: `${pct}%`, height: '100%', background: st.color, borderRadius: 999 }} />
                      </div>
                      <span style={{ fontWeight: 700, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>{count}×</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Top Recipes & Highest Rated */}
          {cookStats && (cookStats.top_recipes.length > 0 || cookStats.highest_rated.length > 0) && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem' }}>
              {cookStats.top_recipes.length > 0 && (
                <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.55rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1rem' }}>Most Cooked Recipes</h3>
                  <div style={{ display: 'grid', gap: '0.4rem' }}>
                    {cookStats.top_recipes.map((r) => {
                      const rec = recipeMap.get(r.recipe_id);
                      const thumb = rec?.image ? resolveMediaUrl(rec.image) : null;
                      return (
                        <button
                          key={r.recipe_id}
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ justifyContent: 'space-between', padding: '0.35rem 0.5rem', gap: '0.55rem' }}
                          onClick={() => onSelectRecipe(r.recipe_id)}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', minWidth: 0 }}>
                            <span style={{ width: 28, height: 28, borderRadius: 6, overflow: 'hidden', background: 'var(--bg-input)', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                              {thumb ? <img src={thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" /> : <UtensilsCrossed size={12} />}
                            </span>
                            <span style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {r.recipe_title}
                            </span>
                          </span>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{formatRelativeTime(r.last_made_at)}</span>
                            <span className="badge">{r.cook_count}×</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {cookStats.highest_rated.length > 0 && (
                <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.55rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1rem' }}>Highest Rated Recipes</h3>
                  <div style={{ display: 'grid', gap: '0.4rem' }}>
                    {cookStats.highest_rated.map((r) => {
                      const rec = recipeMap.get(r.recipe_id);
                      const thumb = rec?.image ? resolveMediaUrl(rec.image) : null;
                      return (
                        <button
                          key={r.recipe_id}
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ justifyContent: 'space-between', padding: '0.35rem 0.5rem', gap: '0.55rem' }}
                          onClick={() => onSelectRecipe(r.recipe_id)}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', minWidth: 0 }}>
                            <span style={{ width: 28, height: 28, borderRadius: 6, overflow: 'hidden', background: 'var(--bg-input)', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                              {thumb ? <img src={thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" /> : <UtensilsCrossed size={12} />}
                            </span>
                            <span style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {r.recipe_title}
                            </span>
                          </span>
                          <span style={{ color: '#f59e0b', fontWeight: 700, fontSize: '0.8rem', flexShrink: 0 }}>
                            {r.avg_rating != null ? `${r.avg_rating.toFixed(1)} ★` : '—'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Cook Outcomes Breakdown (clickable filters) */}
          {insights.outcomeCounts.length > 0 && (
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.6rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Award size={16} style={{ color: '#f59e0b' }} /> Cook Outcomes Breakdown
                </h3>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Click an outcome to filter cook history</span>
              </div>
              <div style={{ display: 'grid', gap: '0.35rem' }}>
                {insights.outcomeCounts.map(({ outcome, count }) => {
                  const maxCount = insights.outcomeCounts[0].count;
                  const pct = Math.max(8, Math.round((count / maxCount) * 100));
                  const ost = getOutcomeStyle(outcome);
                  return (
                    <button
                      key={outcome}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setOutcomeFilter(outcome);
                        setActiveTab('history');
                      }}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'minmax(120px, 160px) 1fr auto',
                        alignItems: 'center',
                        gap: '0.6rem',
                        fontSize: '0.82rem',
                        width: '100%',
                        padding: '0.28rem 0.45rem',
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontWeight: 600, color: ost.color }}>{outcome}</span>
                      <div style={{ height: 10, borderRadius: 999, background: 'var(--bg-input)', overflow: 'hidden' }}>
                        <div style={{ width: `${pct}%`, height: '100%', borderRadius: 999, background: ost.color }} />
                      </div>
                      <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-secondary)', minWidth: 28, textAlign: 'right' }}>{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Top Cooked Tags (clickable filters) */}
          {cookStats && cookStats.top_tags.length > 0 && (
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.6rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <h3 style={{ margin: 0, fontSize: '1rem' }}>Top Cooked Tags</h3>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Click a tag to filter cook history</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                {cookStats.top_tags.map((t) => (
                  <button
                    key={t.tag}
                    type="button"
                    className="badge"
                    onClick={() => handleFilterByTag(t.tag)}
                    style={{
                      fontSize: '0.78rem',
                      cursor: 'pointer',
                      border: '1px solid var(--border)',
                      background: activeTag?.toLowerCase() === t.tag.toLowerCase()
                        ? 'rgba(245, 158, 11, 0.22)'
                        : 'var(--bg-input)',
                      color: activeTag?.toLowerCase() === t.tag.toLowerCase()
                        ? '#f59e0b'
                        : 'var(--text-primary)',
                    }}
                  >
                    #{t.tag} · {t.count}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Side-by-Side Cook Comparison Modal */}
      {compareRecipeId && compareEntries.length > 0 && (() => {
        const recipeTitle = compareEntries[0].recipe_title;
        const ratings = compareEntries.map((c) => c.rating).filter((v): v is number => v != null);
        const avgRating = ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null;
        const durs = compareEntries.map((c) => c.cook_duration_sec).filter((v): v is number => v != null && v > 0);
        const avgDurSec = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : null;
        const carries = compareEntries.map((c) => c.carryover_c).filter((v): v is number => v != null);
        const avgCarry = carries.length ? carries.reduce((a, b) => a + b, 0) / carries.length : null;
        const thStyle: React.CSSProperties = {
          position: 'sticky',
          top: 0,
          zIndex: 1,
          textAlign: 'left',
          padding: '0.62rem 0.85rem',
          fontSize: '0.66rem',
          fontWeight: 800,
          letterSpacing: '0.07em',
          textTransform: 'uppercase',
          color: 'var(--text-muted)',
          background: 'var(--bg-input)',
          borderBottom: '1px solid rgba(148, 163, 184, 0.25)',
          whiteSpace: 'nowrap',
        };
        const tdStyle: React.CSSProperties = {
          padding: '0.65rem 0.85rem',
          fontSize: '0.82rem',
          borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
          verticalAlign: 'middle',
          fontVariantNumeric: 'tabular-nums',
        };
        return (
          <div
            id="cook-compare-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Compare cooks for ${recipeTitle}`}
            onClick={() => setCompareRecipeId(null)}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1900,
              background: 'rgba(0, 0, 0, 0.72)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
          >
            <div
              className="card"
              onClick={(e) => e.stopPropagation()}
              style={{
                width: 'min(96vw, 1080px)',
                maxHeight: '88vh',
                display: 'grid',
                gridTemplateRows: 'auto auto 1fr',
                gap: '0.75rem',
                padding: '1rem 1.2rem',
                overflow: 'hidden',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.08rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Columns3 size={17} style={{ color: '#60a5fa' }} /> Compare Cooks — {recipeTitle}
                  </h3>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCompareRecipeId(null)} aria-label="Close comparison">
                  <X size={16} />
                </button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', fontSize: '0.78rem' }}>
                <span className="badge">{compareEntries.length} Attempts</span>
                {avgRating != null && <span className="badge">Avg {avgRating.toFixed(1)} ★</span>}
                {avgDurSec != null && <span className="badge">Avg Cook {formatDurationCompact(avgDurSec)}</span>}
                {avgCarry != null && <span className="badge">Avg Carryover {fmtDelta(avgCarry)}</span>}
              </div>
              <div style={{ overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-input)' }}>
                      <th style={thStyle}>#</th>
                      <th style={thStyle}>Date</th>
                      <th style={thStyle}>Rating</th>
                      <th style={thStyle}>Outcome</th>
                      <th style={thStyle}>Method / Temp</th>
                      <th style={thStyle}>Cut / Weight</th>
                      <th style={thStyle}>Fuel / Smoke</th>
                      <th style={thStyle}>Duration</th>
                      <th style={thStyle}>Internal Temps</th>
                      <th style={thStyle}>Note</th>
                      <th style={thStyle}>Photo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compareEntries.map((c) => {
                      const num = repeatNumberById.get(c.id) || 1;
                      const ost = c.outcome ? getOutcomeStyle(c.outcome) : null;
                      const st = c.cook_source ? getCookSourceStyle(c.cook_source) : null;
                      const tempStr = formatCookTemp(c.cook_temp_c, tempUnit);
                      const photoSrc = c.cook_photo ? resolveUploadUrl(c.cook_photo) : null;
                      const isBest = c.outcome === 'Best Yet';
                      return (
                        <tr key={c.id} style={{ background: isBest ? 'rgba(245, 158, 11, 0.06)' : undefined }}>
                          <td style={{ ...tdStyle, fontWeight: 700, color: '#60a5fa' }}>#{num}</td>
                          <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{new Date(c.made_at * 1000).toLocaleDateString()}</td>
                          <td style={{ ...tdStyle, color: '#f59e0b', whiteSpace: 'nowrap' }}>
                            {c.rating != null ? '★'.repeat(c.rating) : '—'}
                          </td>
                          <td style={tdStyle}>
                            {c.outcome && ost ? (
                              <span className="badge" style={{ background: ost.bg, border: `1px solid ${ost.border}`, color: ost.color, fontWeight: 700, whiteSpace: 'nowrap' }}>
                                {c.outcome}
                              </span>
                            ) : '—'}
                          </td>
                          <td style={{ ...tdStyle, color: st?.color, fontWeight: c.cook_source ? 600 : 400, whiteSpace: 'nowrap' }}>
                            {[c.cook_source, tempStr].filter(Boolean).join(' · ') || '—'}
                          </td>
                          <td style={tdStyle}>{c.cut_weight || '—'}</td>
                          <td style={tdStyle}>{c.fuel_setup || '—'}</td>
                          <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>
                            {c.cook_duration_sec != null && c.cook_duration_sec > 0 ? formatDurationCompact(c.cook_duration_sec) : '—'}
                          </td>
                          <td style={{ ...tdStyle, whiteSpace: 'nowrap', color: c.pull_temp_c != null ? '#10b981' : undefined }}>
                            {c.pull_temp_c != null && c.peak_temp_c != null
                              ? `${fmtTemp(c.pull_temp_c)} → ${fmtTemp(c.peak_temp_c)}`
                              : c.pull_temp_c != null
                                ? fmtTemp(c.pull_temp_c)
                                : '—'}
                          </td>
                          <td style={{ ...tdStyle, maxWidth: 220 }}>{c.note || '—'}</td>
                          <td style={tdStyle}>
                            {photoSrc ? (
                              <button
                                type="button"
                                onClick={() => setLightboxPhoto({ url: photoSrc, title: `${recipeTitle} (#${num})` })}
                                style={{ padding: 0, border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden', width: 38, height: 38, cursor: 'pointer', display: 'inline-flex' }}
                              >
                                <img src={photoSrc} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              </button>
                            ) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Year in Review (Kitchen Replay) Modal */}
      {showYearReview && (
        <CookYearReviewModal
          history={history}
          recipes={recipes}
          tempUnit={tempUnit}
          onClose={() => setShowYearReview(false)}
          onSelectRecipe={onSelectRecipe}
        />
      )}

      {/* Cook Photo Lightbox Modal */}
      {lightboxPhoto && (
        <div
          id="cook-photo-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Cook photo for ${lightboxPhoto.title}`}
          onClick={() => setLightboxPhoto(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 2000,
            background: 'rgba(0, 0, 0, 0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1.25rem',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              maxWidth: 'min(92vw, 900px)',
              maxHeight: '90vh',
              display: 'grid',
              gap: '0.5rem',
              justifyItems: 'center',
            }}
          >
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setLightboxPhoto(null)}
              aria-label="Close photo"
              style={{ position: 'absolute', top: 8, right: 8, zIndex: 2 }}
            >
              <X size={16} />
            </button>
            <img
              src={lightboxPhoto.url}
              alt={`${lightboxPhoto.title} cook photo`}
              style={{ maxWidth: '100%', maxHeight: '82vh', borderRadius: 12, objectFit: 'contain', boxShadow: '0 20px 60px rgba(0,0,0,0.6)' }}
            />
            <span style={{ color: '#e2e8f0', fontSize: '0.88rem', fontWeight: 600 }}>{lightboxPhoto.title}</span>
          </div>
        </div>
      )}
    </div>
  );
};
