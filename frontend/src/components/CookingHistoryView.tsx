import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Award,
  BarChart3,
  Calendar,
  Clock,
  ExternalLink,
  Flame,
  History,
  Link2,
  Trash2,
} from 'lucide-react';
import type { Recipe, RecentCookLogEntry, UserCookStats } from '../types';
import { api, resolveMediaUrl } from '../api';
import { showToast } from './Toast';

const CombustionChart = React.lazy(() =>
  import('./CombustionChart').then((m) => ({ default: m.CombustionChart }))
);

interface CookingHistoryViewProps {
  recipes: Recipe[];
  onBack: () => void;
  onSelectRecipe: (recipeId: string) => void;
  onOpenProbe: () => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ORDERED_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]; // Mon -> Sun

function dayKey(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

export const CookingHistoryView: React.FC<CookingHistoryViewProps> = ({
  recipes,
  onBack,
  onSelectRecipe,
  onOpenProbe,
}) => {
  const [activeTab, setActiveTab] = useState<'history' | 'insights'>('history');
  const [history, setHistory] = useState<RecentCookLogEntry[]>([]);
  const [cookStats, setCookStats] = useState<UserCookStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterMode, setFilterMode] = useState<'all' | 'probe' | 'unassigned'>('all');
  const [query, setQuery] = useState('');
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
  const [savingEdit, setSavingEdit] = useState(false);
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});
  const [linkingId, setLinkingId] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [res, stats] = await Promise.all([
        api.getRecentCookLogs(100),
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

  const probeHistory = useMemo(() => history.filter((h) => !!h.combustion_csv), [history]);
  const unassignedHistory = useMemo(() => history.filter((h) => h.recipe_id === 'unassigned'), [history]);

  const filteredHistory = useMemo(() => {
    const q = query.trim().toLowerCase();
    return history.filter((h) => {
      if (filterMode === 'probe' && !h.combustion_csv) return false;
      if (filterMode === 'unassigned' && h.recipe_id !== 'unassigned') return false;
      if (!q) return true;
      return (
        h.recipe_title.toLowerCase().includes(q) ||
        (h.note || '').toLowerCase().includes(q)
      );
    });
  }, [history, filterMode, query]);

  const handleToggleUnit = (u: 'c' | 'f') => {
    setTempUnit(u);
    try {
      localStorage.setItem('temp_unit', u);
    } catch {}
  };

  const handleSaveEdit = async (entry: RecentCookLogEntry) => {
    setSavingEdit(true);
    try {
      await api.updateCookLog(entry.recipe_id, entry.id, editRating, editNote.trim());
      setHistory((prev) =>
        prev.map((x) => (x.id === entry.id ? { ...x, rating: editRating, note: editNote.trim() } : x))
      );
      setEditingId(null);
      showToast('Cook note and rating updated.');
    } catch (err: any) {
      showToast(err?.message || 'Failed to update cook history', { kind: 'error' });
    } finally {
      setSavingEdit(false);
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

  // Fun derived insights
  const insights = useMemo(() => {
    const streaks = computeStreaks(history);
    const weekdayCounts = new Array(7).fill(0);
    const hourBuckets: Record<string, number> = {};
    const ratingCounts = [0, 0, 0, 0, 0]; // 1..5

    for (const h of history) {
      const d = new Date(h.made_at * 1000);
      weekdayCounts[d.getDay()] += 1;
      const bucket = timeOfDayLabel(d.getHours());
      hourBuckets[bucket] = (hourBuckets[bucket] || 0) + 1;
      if (h.rating != null && h.rating >= 1 && h.rating <= 5) {
        ratingCounts[Math.round(h.rating) - 1] += 1;
      }
    }

    const favWeekdayIdx = weekdayCounts.reduce(
      (best, cnt, i) => (cnt > weekdayCounts[best] ? i : best),
      0
    );
    const favWeekday = history.length > 0 ? WEEKDAYS[favWeekdayIdx] : '—';
    const favTime =
      Object.entries(hourBuckets).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';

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

    // Nutrition insights across cooked recipes that have nutrition metadata
    const recipeMap = new Map(recipes.map((r) => [r.id, r]));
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

    return {
      streaks,
      weekdayCounts,
      favWeekday,
      favTime,
      ratingCounts,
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
  }, [history, probeHistory, recipes]);

  const sortedRecipes = useMemo(
    () => [...recipes].sort((a, b) => a.title.localeCompare(b.title)),
    [recipes]
  );

  return (
    <div id="cooking-history-page" className="container" style={{ maxWidth: 960, padding: '1rem 1rem 3rem' }}>
      {/* Hero Header */}
      <div
        className="card"
        style={{
          padding: '1.1rem 1.25rem',
          marginBottom: '1rem',
          background: 'linear-gradient(135deg, rgba(245,158,11,0.14) 0%, rgba(59,130,246,0.06) 100%)',
          border: '1px solid rgba(245,158,11,0.28)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onBack} style={{ padding: '0.4rem' }}>
              <ArrowLeft size={18} />
            </button>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: 'linear-gradient(135deg, #f59e0b, #ea580c)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#0f172a',
                flexShrink: 0,
              }}
            >
              <History size={21} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.25rem' }}>Cooking History</h2>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                Every cooked recipe, date &amp; time, Combustion graph, and fun kitchen insights
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', borderRadius: 999, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--bg-input)', padding: 2 }}>
              {(['c', 'f'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  className={`btn btn-sm ${tempUnit === u ? 'btn-primary' : 'btn-ghost'}`}
                  style={{ borderRadius: 999, padding: '0.2rem 0.65rem', fontWeight: 700, fontSize: '0.78rem' }}
                  onClick={() => handleToggleUnit(u)}
                >
                  °{u.toUpperCase()}
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onOpenProbe}>
              <Activity size={14} /> Live Probe
            </button>
          </div>
        </div>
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
        <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.85rem', overflow: 'visible' }}>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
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
              className={`btn btn-sm ${filterMode === 'unassigned' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setFilterMode('unassigned')}
            >
              Unassigned ({unassignedHistory.length})
            </button>
            <input
              type="search"
              className="input"
              placeholder="Search recipe or note…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ flex: '1 1 200px', minHeight: 36, fontSize: '0.86rem', padding: '0.35rem 0.65rem' }}
            />
            <button type="button" className="btn btn-ghost btn-sm" onClick={loadData}>
              Refresh
            </button>
          </div>

          {loading ? (
            <div style={{ padding: '1rem 0', color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
              Loading cooking history…
            </div>
          ) : filteredHistory.length === 0 ? (
            <div style={{ padding: '1.25rem 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
              No matching cooks yet. Mark recipes made from Meal Plan, Recipe pages, or the Live Probe!
            </div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.7rem' }}>
              {filteredHistory.map((entry) => {
                const isUnassigned = entry.recipe_id === 'unassigned';
                const hasProbe = !!entry.combustion_csv;
                return (
                  <li
                    key={entry.id}
                    style={{
                      padding: '0.85rem 1rem',
                      background: 'var(--bg-input)',
                      borderRadius: 12,
                      border: '1px solid var(--border)',
                      borderLeft: `3px solid ${hasProbe ? '#f59e0b' : isUnassigned ? '#ef4444' : '#60a5fa'}`,
                      display: 'grid',
                      gap: '0.55rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '0.94rem', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                          {isUnassigned ? (
                            <span>Unassigned Cook</span>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ padding: 0, fontWeight: 700, fontSize: '0.94rem', color: 'var(--text-primary)' }}
                              onClick={() => onSelectRecipe(entry.recipe_id)}
                            >
                              {entry.recipe_title}
                            </button>
                          )}
                          {isUnassigned && (
                            <span className="badge" style={{ fontSize: '0.68rem', background: 'rgba(245,158,11,0.16)', color: '#f59e0b', fontWeight: 700 }}>
                              Unassigned
                            </span>
                          )}
                          {hasProbe && (
                            <span className="badge" style={{ fontSize: '0.68rem', background: 'rgba(16,185,129,0.14)', color: '#10b981', fontWeight: 700 }}>
                              Probe
                            </span>
                          )}
                          <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                            {new Date(entry.made_at * 1000).toLocaleString()}
                          </span>
                        </div>

                        {editingId === entry.id ? (
                          <div style={{ display: 'grid', gap: '0.4rem', marginTop: '0.4rem', minWidth: 240 }}>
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
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginTop: 3 }}>
                            {entry.rating != null && (
                              <span style={{ color: '#f59e0b', fontSize: '0.86rem', letterSpacing: 1 }}>
                                {'★'.repeat(entry.rating)}{'☆'.repeat(Math.max(0, 5 - entry.rating))}
                              </span>
                            )}
                            {entry.note && (
                              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{entry.note}</span>
                            )}
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ fontSize: '0.72rem', padding: '0.1rem 0.35rem', minHeight: 24 }}
                              onClick={() => {
                                setEditingId(entry.id);
                                setEditRating(entry.rating ?? null);
                                setEditNote(entry.note || '');
                              }}
                            >
                              {entry.note || entry.rating != null ? 'Edit note/rating' : '+ Note / rating'}
                            </button>
                          </div>
                        )}

                        {(entry.cook_duration_sec != null || entry.peak_temp_c != null) && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.35rem', fontSize: '0.74rem' }}>
                            {entry.cook_duration_sec != null && (
                              <span className="badge">Cook {Math.round(entry.cook_duration_sec / 60)}m</span>
                            )}
                            {entry.pull_temp_c != null && entry.peak_temp_c != null && (
                              <span className="badge">
                                Pull {fmtTemp(entry.pull_temp_c)} → Peak {fmtTemp(entry.peak_temp_c)}
                                {entry.carryover_c != null ? ` (${fmtDelta(entry.carryover_c)})` : ''}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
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
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSelectRecipe(entry.recipe_id)}>
                            <ExternalLink size={13} /> Recipe
                          </button>
                        )}
                        {entry.combustion_csv && (
                          <a href={resolveMediaUrl(entry.combustion_csv)} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                            CSV
                          </a>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: 'var(--danger, #ef4444)' }}
                          onClick={() => handleDelete(entry)}
                          title="Delete cook history"
                        >
                          <Trash2 size={14} />
                        </button>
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
                          />
                        </React.Suspense>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {activeTab === 'insights' && (
        <div id="cooking-insights-panel" style={{ display: 'grid', gap: '1rem' }}>
          {/* Hero KPI Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.65rem' }}>
            {[
              { label: 'TOTAL COOKS', value: cookStats ? String(cookStats.total_cooks) : String(history.length), color: '#f59e0b' },
              { label: 'UNIQUE RECIPES', value: cookStats ? String(cookStats.unique_recipes) : '—', color: '#60a5fa' },
              { label: 'AVG RATING', value: cookStats?.avg_rating != null ? `${cookStats.avg_rating.toFixed(1)} ★` : '—', color: '#f59e0b' },
              { label: 'CURRENT STREAK', value: `${insights.streaks.current}d`, color: '#10b981' },
              { label: 'LONGEST STREAK', value: `${insights.streaks.longest}d`, color: '#10b981' },
              { label: 'PROBE HOURS', value: insights.totalProbeHours > 0 ? `${insights.totalProbeHours.toFixed(1)}h` : '—', color: '#a78bfa' },
            ].map((kpi) => (
              <div key={kpi.label} className="card" style={{ padding: '0.85rem 1rem', display: 'grid', gap: 4, fontVariantNumeric: 'tabular-nums' }}>
                <div style={{ fontSize: '0.66rem', fontWeight: 700, letterSpacing: '0.07em', color: 'var(--text-muted)' }}>
                  {kpi.label}
                </div>
                <div style={{ fontSize: '1.5rem', fontWeight: 800, color: kpi.color }}>
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* Fun Kitchen Habits & Records */}
          <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.75rem' }}>
            <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Award size={17} style={{ color: '#f59e0b' }} /> Kitchen Highlights &amp; Records
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.65rem' }}>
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
                      <span style={{ width: 26, textAlign: 'right', color: 'var(--text-secondary)' }}>{cnt}</span>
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
                  <div style={{ display: 'flex', height: 10, borderRadius: 999, overflow: 'hidden', gap: 2 }}>
                    <div style={{ flex: insights.nutrition.avgProt ?? 0, background: '#10b981' }} title="Protein" />
                    <div style={{ flex: insights.nutrition.avgCarbs ?? 0, background: '#60a5fa' }} title="Carbs" />
                    <div style={{ flex: insights.nutrition.avgFat ?? 0, background: '#f97316' }} title="Fat" />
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
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.5rem', height: 120, overflowX: 'auto', paddingBottom: 4 }}>
                {cookStats.monthly_counts.map((m) => {
                  const maxM = Math.max(1, ...cookStats.monthly_counts.map((x) => x.count));
                  return (
                    <div key={m.month} style={{ flex: '1 0 36px', display: 'grid', justifyItems: 'center', gap: 4 }}>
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
                      <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>{m.month.slice(5)}</span>
                    </div>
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
                  <div style={{ display: 'grid', gap: '0.35rem' }}>
                    {cookStats.top_recipes.map((r) => (
                      <button
                        key={r.recipe_id}
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ justifyContent: 'space-between', padding: '0.45rem 0.6rem' }}
                        onClick={() => onSelectRecipe(r.recipe_id)}
                      >
                        <span style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.recipe_title}
                        </span>
                        <span className="badge">{r.cook_count}×</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {cookStats.highest_rated.length > 0 && (
                <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.55rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1rem' }}>Highest Rated Recipes</h3>
                  <div style={{ display: 'grid', gap: '0.35rem' }}>
                    {cookStats.highest_rated.map((r) => (
                      <button
                        key={r.recipe_id}
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ justifyContent: 'space-between', padding: '0.45rem 0.6rem' }}
                        onClick={() => onSelectRecipe(r.recipe_id)}
                      >
                        <span style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {r.recipe_title}
                        </span>
                        <span style={{ color: '#f59e0b', fontWeight: 700, fontSize: '0.8rem' }}>
                          {r.avg_rating != null ? `${r.avg_rating.toFixed(1)} ★` : '—'}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

                          {/* Top Cooked Tags */}
          {cookStats && cookStats.top_tags.length > 0 && (
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.6rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Top Cooked Tags</h3>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                {cookStats.top_tags.map((t) => (
                  <span key={t.tag} className="badge" style={{ fontSize: '0.78rem' }}>
                    {t.tag} · {t.count}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
