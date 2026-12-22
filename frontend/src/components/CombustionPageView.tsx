import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowLeft, ExternalLink, Link2, Trash2, Upload } from 'lucide-react';
import type { Recipe, RecentCookLogEntry, UserCookStats } from '../types';
import { api, resolveMediaUrl } from '../api';
import { LiveProbePanel } from './LiveProbePanel';
import { showToast } from './Toast';

const CombustionChart = React.lazy(() =>
  import('./CombustionChart').then((m) => ({ default: m.CombustionChart }))
);

interface RecipePickerProps {
  id?: string;
  recipes: Recipe[];
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  maxWidth?: number;
}

const RecipePicker: React.FC<RecipePickerProps> = ({
  id,
  recipes,
  value,
  onChange,
  placeholder = 'Search or select recipe…',
  maxWidth = 999,
}) => {
  const selectedRecipe = useMemo(
    () => recipes.find((r) => r.id === value) || null,
    [recipes, value]
  );
  const [query, setQuery] = useState(selectedRecipe?.title || '');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery(selectedRecipe?.title || '');
    }
  }, [selectedRecipe?.title, open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = !q || q === (selectedRecipe?.title || '').toLowerCase()
      ? recipes
      : recipes.filter((r) => r.title.toLowerCase().includes(q));
    return list.slice(0, 12);
  }, [recipes, query, selectedRecipe?.title]);

  return (
    <div style={{ position: 'relative', width: '100%', maxWidth }}>
      <input
        id={id}
        type="search"
        className="input"
        placeholder={placeholder}
        value={query}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          if (!e.target.value.trim()) onChange('');
        }}
        style={{ width: '100%', fontSize: '0.9rem', padding: '0.45rem 0.7rem', minHeight: 40 }}
      />
      {open && (
        <ul
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 50,
            listStyle: 'none',
            margin: 0,
            padding: '0.25rem',
            maxHeight: 240,
            overflowY: 'auto',
            borderRadius: 10,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-lg)',
          }}
        >
          {filtered.length === 0 ? (
            <li style={{ padding: '0.55rem 0.7rem', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
              No matching recipes
            </li>
          ) : (
            filtered.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChange(r.id);
                    setQuery(r.title);
                    setOpen(false);
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '0.55rem 0.7rem',
                    border: 'none',
                    borderRadius: 7,
                    cursor: 'pointer',
                    fontSize: '0.86rem',
                    color: r.id === value ? 'var(--accent)' : 'var(--text-primary)',
                    fontWeight: r.id === value ? 700 : 400,
                    background: r.id === value ? 'rgba(245, 158, 11, 0.12)' : 'transparent',
                  }}
                >
                  {r.title}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
};

interface CombustionPageViewProps {
  recipes: Recipe[];
  onBack: () => void;
  onSelectRecipe: (recipeId: string) => void;
  onOpenCsvAttach: (filename: string, csvText: string) => void;
}

export const CombustionPageView: React.FC<CombustionPageViewProps> = ({
  recipes,
  onBack,
  onSelectRecipe,
  onOpenCsvAttach,
}) => {
  const [tempUnit, setTempUnit] = useState<'c' | 'f'>(() =>
    typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f' ? 'f' : 'c'
  );
  const [showAllSensors, setShowAllSensors] = useState<boolean>(() =>
    typeof localStorage !== 'undefined' && localStorage.getItem('combustion_advanced_sensors') === 'true'
  );
  const [targetRecipeId, setTargetRecipeId] = useState<string>('');
  const [history, setHistory] = useState<RecentCookLogEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [expandedChartId, setExpandedChartId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'live' | 'history' | 'insights'>('live');
  const [cookStats, setCookStats] = useState<UserCookStats | null>(null);
  const [showAllUnassignedOnly, setShowAllUnassignedOnly] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRating, setEditRating] = useState<number | null>(null);
  const [editNote, setEditNote] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSaveEdit = async (entry: RecentCookLogEntry) => {
    setSavingEdit(true);
    try {
      await api.updateCookLog(entry.recipe_id, entry.id, editRating, editNote.trim());
      setHistory((prev) =>
        prev.map((x) =>
          x.id === entry.id ? { ...x, rating: editRating, note: editNote.trim() } : x
        )
      );
      setEditingId(null);
      showToast('Cook note and rating updated.');
    } catch (err: any) {
      showToast(err?.message || 'Failed to update cook history', { kind: 'error' });
    } finally {
      setSavingEdit(false);
    }
  };

  const loadHistory = async () => {
    setLoadingHistory(true);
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
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  const probeHistory = useMemo(
    () => history.filter((h) => !!h.combustion_csv),
    [history]
  );

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return probeHistory.filter((h) => {
      if (showAllUnassignedOnly && h.recipe_id !== 'unassigned') return false;
      if (!q) return true;
      return (
        h.recipe_title.toLowerCase().includes(q) ||
        (h.note || '').toLowerCase().includes(q)
      );
    });
  }, [probeHistory, historyQuery, showAllUnassignedOnly]);

  const historyStats = useMemo(() => {
    const carryovers = probeHistory
      .map((h) => h.carryover_c)
      .filter((v): v is number => v != null && Number.isFinite(v));
    const avgCarryoverC =
      carryovers.length > 0
        ? carryovers.reduce((a, b) => a + b, 0) / carryovers.length
        : null;
    const longestSec = probeHistory.reduce(
      (max, h) => Math.max(max, h.cook_duration_sec ?? 0),
      0
    );
    return { count: probeHistory.length, avgCarryoverC, longestSec };
  }, [probeHistory]);

  const suggestedTargetC = useMemo(() => {
    const recipe = recipes.find((r) => r.id === targetRecipeId);
    if (!recipe) return null;
    const t = recipe.title.toLowerCase();
    if (/brisket|pulled pork|pork shoulder|boston butt|chuck roast/.test(t)) return 94;
    if (/chicken|turkey|poultry|duck|hen/.test(t)) return 74;
    if (/pork|chop|tenderloin|loin/.test(t)) return 58;
    if (/salmon|fish|trout|cod|tuna/.test(t)) return 52;
    if (/steak|ribeye|sirloin|strip|filet|beef|lamb|prime rib|roast/.test(t)) return 49;
    return null;
  }, [recipes, targetRecipeId]);

  const handleToggleUnit = (unit: 'c' | 'f') => {
    setTempUnit(unit);
    try {
      localStorage.setItem('temp_unit', unit);
    } catch {}
  };

  const handleAssociateCook = async (entry: RecentCookLogEntry) => {
    const destRecipeId = reassignTargets[entry.id];
    if (!destRecipeId || !entry.combustion_csv) return;
    if (destRecipeId === entry.recipe_id) {
      showToast('This cook is already linked to that recipe.');
      return;
    }
    setLinkingId(entry.id);
    try {
      await api.addCookLog(destRecipeId, entry.rating ?? null, entry.note || 'Associated Combustion cook', {
        combustion_csv: entry.combustion_csv,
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
      await loadHistory();
    } catch (err: any) {
      showToast(err?.message || 'Failed to associate cook history', { kind: 'error' });
    } finally {
      setLinkingId(null);
    }
  };

  const handleDeleteCook = async (entry: RecentCookLogEntry) => {
    if (!window.confirm(`Delete this cook history entry from "${entry.recipe_title}"?`)) {
      return;
    }
    try {
      await api.deleteCookLog(entry.recipe_id, entry.id);
      setHistory((prev) => prev.filter((x) => x.id !== entry.id));
      if (expandedChartId === entry.id) setExpandedChartId(null);
      showToast('Cook history deleted.');
    } catch (err: any) {
      showToast(err?.message || 'Failed to delete cook history', { kind: 'error' });
    }
  };

  return (
    <div id="combustion-page-view" className="container" style={{ maxWidth: 960, padding: '1rem 1rem 3rem' }}>
      {/* Hero Header */}
      <div
        className="card"
        style={{
          padding: '1.1rem 1.25rem',
          marginBottom: '1rem',
          display: 'grid',
          gap: '0.85rem',
          background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.12) 0%, var(--bg-secondary) 55%)',
          border: '1px solid rgba(245, 158, 11, 0.25)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onBack} style={{ padding: '0.35rem 0.55rem' }}>
              <ArrowLeft size={16} />
            </button>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: 'rgba(245, 158, 11, 0.18)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#f59e0b',
                flexShrink: 0,
              }}
            >
              <Activity size={20} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 800, letterSpacing: '-0.02em' }}>
                Combustion Probe
              </h2>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Live telemetry, MeatNet scanner & cook history
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                fontSize: '0.78rem',
                fontWeight: 600,
                color: showAllSensors ? '#f59e0b' : 'var(--text-secondary)',
                cursor: 'pointer',
                userSelect: 'none',
                padding: '0.32rem 0.65rem',
                borderRadius: 999,
                border: showAllSensors ? '1px solid rgba(245, 158, 11, 0.45)' : '1px solid var(--border)',
                background: showAllSensors ? 'rgba(245, 158, 11, 0.14)' : 'var(--bg-input)',
              }}
              title="Show all 8 individual probe sensors (T1–T8) in live view and cook history charts"
            >
              <input
                id="combustion-advanced-toggle"
                type="checkbox"
                checked={showAllSensors}
                onChange={(e) => {
                  const next = e.target.checked;
                  setShowAllSensors(next);
                  try {
                    localStorage.setItem('combustion_advanced_sensors', String(next));
                  } catch {}
                }}
              />
              All Sensors (T1–T8)
            </label>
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
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const text = await file.text();
                onOpenCsvAttach(file.name, text);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ borderRadius: 999, padding: '0.32rem 0.75rem' }}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} /> Import CSV
            </button>
          </div>
        </div>
      </div>

      {/* Segmented Tabs (full-width thumb-friendly on mobile) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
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
          id="combustion-tab-live"
          className={`btn btn-sm ${activeTab === 'live' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ minHeight: 40, justifyContent: 'center', fontWeight: 700 }}
          onClick={() => setActiveTab('live')}
        >
          Live Probe
        </button>
        <button
          type="button"
          id="combustion-tab-history"
          className={`btn btn-sm ${activeTab === 'history' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ minHeight: 40, justifyContent: 'center', fontWeight: 700 }}
          onClick={() => setActiveTab('history')}
        >
          Histories ({probeHistory.length})
        </button>
        <button
          type="button"
          id="combustion-tab-insights"
          className={`btn btn-sm ${activeTab === 'insights' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ minHeight: 40, justifyContent: 'center', fontWeight: 700 }}
          onClick={() => setActiveTab('insights')}
        >
          Insights
        </button>
      </div>

      {/* Live Probe & Relay Config */}
      {activeTab === 'live' && (
      <div className="card" style={{ padding: '1rem', marginBottom: '1.25rem', display: 'grid', gap: '0.85rem', overflow: 'visible' }}>
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Live Probe & Relay Config</h3>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 2 }}>
              Connect via Bluetooth (and optionally relay to other devices) or watch a live stream.
            </div>
          </div>
          <div style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem' }}>
            <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Link to recipe (optional — defaults to Unassigned):</span>
            <RecipePicker
              id="combustion-target-recipe-select"
              recipes={recipes}
              value={targetRecipeId}
              onChange={setTargetRecipeId}
              placeholder="Filter recipes…"
              maxWidth={999}
            />
          </div>
        </div>

        <LiveProbePanel
          recipeId={targetRecipeId}
          tempUnit={tempUnit}
          showAllSensors={showAllSensors}
          suggestedTargetC={suggestedTargetC}
          onSaved={loadHistory}
        />
      </div>
      )}

      {/* Combustion Cook Histories */}
      {activeTab === 'history' && (
      <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.85rem', overflow: 'visible' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
          <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
            Combustion Cook Histories ({filteredHistory.length})
          </h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={loadHistory}>
            Refresh
          </button>
        </div>

        {probeHistory.length > 0 && (
          <>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
              <span className="badge">{historyStats.count} Total Cooks</span>
              {historyStats.avgCarryoverC != null && (
                <span className="badge">
                  Avg Carryover +{(tempUnit === 'f' ? (historyStats.avgCarryoverC * 9) / 5 : historyStats.avgCarryoverC).toFixed(1)}°{tempUnit.toUpperCase()}
                </span>
              )}
              {historyStats.longestSec > 0 && (
                <span className="badge">
                  Longest Cook {Math.round(historyStats.longestSec / 60)}m
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                id="history-filter-all-btn"
                className={`btn btn-sm ${!showAllUnassignedOnly ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minHeight: 34, fontSize: '0.78rem' }}
                onClick={() => setShowAllUnassignedOnly(false)}
              >
                All ({probeHistory.length})
              </button>
              <button
                type="button"
                id="history-filter-unassigned-btn"
                className={`btn btn-sm ${showAllUnassignedOnly ? 'btn-primary' : 'btn-secondary'}`}
                style={{ minHeight: 34, fontSize: '0.78rem' }}
                onClick={() => setShowAllUnassignedOnly(true)}
              >
                Unassigned ({probeHistory.filter((h) => h.recipe_id === 'unassigned').length})
              </button>
              <input
                type="search"
                className="input"
                placeholder="Search cook histories by recipe or note…"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                style={{ flex: '1 1 200px', fontSize: '0.88rem', padding: '0.45rem 0.7rem', minHeight: 36 }}
              />
            </div>
          </>
        )}

        {loadingHistory ? (
          <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>Loading cook histories…</div>
        ) : filteredHistory.length === 0 ? (
          <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
            {probeHistory.length === 0 ? (
              <>No Combustion cook histories saved yet. Connect a live probe or click <strong>Import CSV</strong>.</>
            ) : (
              'No cook histories match your search.'
            )}
          </div>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.65rem' }}>
            {filteredHistory.map((entry) => (
              <li
                key={entry.id}
                style={{
                  padding: '0.85rem 1rem',
                  background: 'var(--bg-input)',
                  borderRadius: 12,
                  border: '1px solid var(--border)',
                  borderLeft: '3px solid #f59e0b',
                  display: 'grid',
                  gap: '0.6rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.92rem', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <span>{entry.recipe_title}</span>
                      {entry.recipe_id === 'unassigned' && (
                        <span
                          className="badge"
                          style={{
                            fontSize: '0.68rem',
                            fontWeight: 700,
                            background: 'rgba(245, 158, 11, 0.16)',
                            color: '#f59e0b',
                          }}
                        >
                          Unassigned
                        </span>
                      )}
                      <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                        {new Date(entry.made_at * 1000).toLocaleString()}
                      </span>
                    </div>
                    {editingId === entry.id ? (
                      <div style={{ display: 'grid', gap: '0.4rem', marginTop: '0.35rem', minWidth: 240 }}>
                        <div style={{ display: 'inline-flex', gap: 2 }} aria-label="Edit rating">
                          {[1, 2, 3, 4, 5].map((star) => (
                            <button
                              key={star}
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{
                                padding: '0.1rem 0.25rem',
                                minHeight: 28,
                                fontSize: '1rem',
                                color: (editRating ?? 0) >= star ? '#f59e0b' : 'var(--text-muted)',
                              }}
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
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={savingEdit}
                            onClick={() => handleSaveEdit(entry)}
                          >
                            {savingEdit ? 'Saving…' : 'Save'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginTop: 2 }}>
                          {entry.rating != null && (
                            <span style={{ color: '#f59e0b', fontSize: '0.85rem', letterSpacing: 1 }} title={`${entry.rating}/5`}>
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
                      </>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.35rem', fontSize: '0.74rem' }}>
                      {entry.cook_duration_sec != null && (
                        <span className="badge">Cook {Math.round(entry.cook_duration_sec / 60)}m</span>
                      )}
                      {entry.pull_temp_c != null && entry.peak_temp_c != null && (
                        <span className="badge">
                          Pull {entry.pull_temp_c.toFixed(1)}°C → Peak {entry.peak_temp_c.toFixed(1)}°C
                          {entry.carryover_c != null ? ` (+${entry.carryover_c.toFixed(1)}°C)` : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        setExpandedChartId((prev) => (prev === entry.id ? null : entry.id))
                      }
                    >
                      {expandedChartId === entry.id ? 'Hide Chart' : 'Show Chart'}
                    </button>
                    {entry.recipe_id !== 'unassigned' && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onSelectRecipe(entry.recipe_id)}
                      >
                        <ExternalLink size={13} /> Recipe
                      </button>
                    )}
                    {entry.combustion_csv && (
                      <a
                        href={resolveMediaUrl(entry.combustion_csv)}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-ghost btn-sm"
                      >
                        CSV
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      title="Delete cook history entry"
                      aria-label="Delete cook history entry"
                      style={{ color: 'var(--danger, #ef4444)', padding: '0.25rem 0.4rem' }}
                      onClick={() => handleDeleteCook(entry)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {/* Associate / copy cook history to another recipe */}
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.78rem' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Associate with recipe:</span>
                  <RecipePicker
                    recipes={recipes}
                    value={reassignTargets[entry.id] || ''}
                    onChange={(id) =>
                      setReassignTargets((prev) => ({ ...prev, [entry.id]: id }))
                    }
                    placeholder="Search recipe…"
                    maxWidth={240}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!reassignTargets[entry.id] || linkingId === entry.id}
                    onClick={() => handleAssociateCook(entry)}
                  >
                    <Link2 size={13} /> {linkingId === entry.id ? 'Linking…' : 'Link to Cook Log'}
                  </button>
                </div>

                {expandedChartId === entry.id && entry.combustion_csv && (
                  <div style={{ paddingTop: '0.4rem', borderTop: '1px solid var(--border)' }}>
                    <React.Suspense
                      fallback={
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '0.5rem 0' }}>
                          Loading chart…
                        </div>
                      }
                    >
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
            ))}
          </ul>
        )}
      </div>
      )}

      {/* Cook Insights Tab */}
      {activeTab === 'insights' && (() => {
        const pullTemps = probeHistory
          .map((h) => h.pull_temp_c)
          .filter((v): v is number => v != null && Number.isFinite(v));
        const peakTemps = probeHistory
          .map((h) => h.peak_temp_c)
          .filter((v): v is number => v != null && Number.isFinite(v));
        const carryovers = probeHistory
          .map((h) => h.carryover_c)
          .filter((v): v is number => v != null && Number.isFinite(v));
        const restSecs = probeHistory
          .map((h) => h.rest_duration_sec)
          .filter((v): v is number => v != null && v > 0);
        const cookSecs = probeHistory
          .map((h) => h.cook_duration_sec)
          .filter((v): v is number => v != null && v > 0);
        const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
        const fmtT = (c: number | null) =>
          c == null ? '—' : `${(tempUnit === 'f' ? (c * 9) / 5 + 32 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;
        const fmtD = (c: number | null) =>
          c == null ? '—' : `+${(tempUnit === 'f' ? (c * 9) / 5 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;
        const avgCookMin = avg(cookSecs) != null ? `${Math.round(avg(cookSecs)! / 60)}m` : '—';
        const longestCookMin = cookSecs.length ? `${Math.round(Math.max(...cookSecs) / 60)}m` : '—';
        const avgRestMin = avg(restSecs) != null ? `${Math.round(avg(restSecs)! / 60)}m` : '—';
        const months = cookStats?.monthly_counts || [];
        const maxMonth = Math.max(1, ...months.map((m) => m.count));

        return (
          <div id="combustion-insights-panel" style={{ display: 'grid', gap: '1rem' }}>
            {/* Top KPI grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.65rem' }}>
              {[
                { label: 'TOTAL COOKS', value: cookStats ? String(cookStats.total_cooks) : String(history.length), color: '#f59e0b' },
                { label: 'UNIQUE RECIPES', value: cookStats ? String(cookStats.unique_recipes) : '—', color: '#60a5fa' },
                { label: 'AVG RATING', value: cookStats?.avg_rating != null ? `${cookStats.avg_rating.toFixed(1)} ★` : '—', color: '#f59e0b' },
                { label: 'PROBE COOKS', value: String(probeHistory.length), color: '#10b981' },
                { label: 'AVG COOK TIME', value: avgCookMin, color: 'var(--text-primary)' },
                { label: 'AVG CARRYOVER', value: fmtD(avg(carryovers)), color: '#10b981' },
              ].map((kpi) => (
                <div
                  key={kpi.label}
                  className="card"
                  style={{ padding: '0.85rem 1rem', display: 'grid', gap: 4, fontVariantNumeric: 'tabular-nums' }}
                >
                  <div style={{ fontSize: '0.66rem', fontWeight: 700, letterSpacing: '0.07em', color: 'var(--text-muted)' }}>
                    {kpi.label}
                  </div>
                  <div style={{ fontSize: '1.45rem', fontWeight: 800, color: kpi.color }}>
                    {kpi.value}
                  </div>
                </div>
              ))}
            </div>

            {/* Probe Telemetry Summary */}
            <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.7rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Combustion Telemetry Averages</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '0.6rem', fontVariantNumeric: 'tabular-nums' }}>
                <div style={{ background: 'var(--bg-input)', padding: '0.65rem 0.85rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700 }}>AVG PULL</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{fmtT(avg(pullTemps))}</div>
                </div>
                <div style={{ background: 'var(--bg-input)', padding: '0.65rem 0.85rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700 }}>AVG PEAK</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{fmtT(avg(peakTemps))}</div>
                </div>
                <div style={{ background: 'var(--bg-input)', padding: '0.65rem 0.85rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700 }}>AVG REST</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{avgRestMin}</div>
                </div>
                <div style={{ background: 'var(--bg-input)', padding: '0.65rem 0.85rem', borderRadius: 10, border: '1px solid var(--border)' }}>
                  <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 700 }}>LONGEST COOK</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{longestCookMin}</div>
                </div>
              </div>
            </div>

            {/* Monthly Activity Bar Chart */}
            {months.length > 0 && (
              <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.75rem' }}>
                <h3 style={{ margin: 0, fontSize: '1rem' }}>Cooks by Month</h3>
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.5rem', height: 120, overflowX: 'auto', paddingBottom: 4 }}>
                  {months.map((m) => (
                    <div key={m.month} style={{ flex: '1 0 36px', display: 'grid', justifyItems: 'center', gap: 4 }}>
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontWeight: 700 }}>{m.count}</span>
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 42,
                          height: Math.max(8, Math.round((m.count / maxMonth) * 82)),
                          borderRadius: '6px 6px 2px 2px',
                          background: 'linear-gradient(180deg, #f59e0b 0%, rgba(245,158,11,0.45) 100%)',
                        }}
                      />
                      <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>{m.month.slice(5)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Top Recipes & Highest Rated */}
            {cookStats && (cookStats.top_recipes.length > 0 || cookStats.highest_rated.length > 0) && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem' }}>
                {cookStats.top_recipes.length > 0 && (
                  <div className="card" style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.55rem' }}>
                    <h3 style={{ margin: 0, fontSize: '1rem' }}>Most Cooked</h3>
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
                    <h3 style={{ margin: 0, fontSize: '1rem' }}>Highest Rated</h3>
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

            {/* Top Tags */}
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
        );
      })()}
    </div>
  );
};
