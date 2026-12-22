import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowLeft, ExternalLink, Link2, Trash2, Upload } from 'lucide-react';
import type { Recipe, RecentCookLogEntry } from '../types';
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
  const [targetRecipeId, setTargetRecipeId] = useState<string>(recipes[0]?.id || '');
  const [history, setHistory] = useState<RecentCookLogEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [expandedChartId, setExpandedChartId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'live' | 'history'>('live');
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!targetRecipeId && recipes.length > 0) {
      setTargetRecipeId(recipes[0].id);
    }
  }, [recipes, targetRecipeId]);

  const loadHistory = async () => {
    setLoadingHistory(true);
    try {
      const res = await api.getRecentCookLogs(100);
      setHistory(res.entries || []);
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

  const handleToggleUnit = (unit: 'c' | 'f') => {
    setTempUnit(unit);
    try {
      localStorage.setItem('temp_unit', unit);
    } catch {}
  };

  const handleAssociateCook = async (entry: RecentCookLogEntry) => {
    const destRecipeId = reassignTargets[entry.id];
    if (!destRecipeId || !entry.combustion_csv) return;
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
      showToast('Cook history linked to recipe!');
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
            <ArrowLeft size={16} /> Back
          </button>
          <h2 style={{ margin: 0, fontSize: '1.35rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Activity size={20} style={{ color: 'var(--accent)' }} />
            <span>Combustion Probe</span>
          </h2>
        </div>

        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.3rem',
              fontSize: '0.78rem',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              userSelect: 'none',
              padding: '0.2rem 0.45rem',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: showAllSensors ? 'rgba(245, 158, 11, 0.12)' : 'transparent',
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
            Advanced (All Sensors)
          </label>
          <div style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
            {(['c', 'f'] as const).map((u) => (
              <button
                key={u}
                type="button"
                className={`btn btn-sm ${tempUnit === u ? 'btn-primary' : 'btn-ghost'}`}
                style={{ borderRadius: 0, padding: '0.25rem 0.65rem' }}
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
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} /> Import CSV
          </button>
        </div>
      </div>

      {/* Segmented Tabs (full-width thumb-friendly on mobile) */}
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
          Cook Histories ({probeHistory.length})
        </button>
      </div>

      {/* Live Probe & Relay Config */}
      {activeTab === 'live' && (
      <div className="card" style={{ padding: '1rem', marginBottom: '1.25rem', display: 'grid', gap: '0.85rem' }}>
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Live Probe & Relay Config</h3>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 2 }}>
              Connect via Bluetooth (and optionally relay to other devices) or watch a live stream.
            </div>
          </div>
          <div style={{ display: 'grid', gap: '0.3rem', fontSize: '0.82rem' }}>
            <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Save cooks to:</span>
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
          onSaved={loadHistory}
        />
      </div>
      )}

      {/* Combustion Cook Histories */}
      {activeTab === 'history' && (
      <div className="card" style={{ padding: '1rem 1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
          <h3 style={{ margin: 0, fontSize: '1.02rem' }}>
            Combustion Cook Histories ({probeHistory.length})
          </h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={loadHistory}>
            Refresh
          </button>
        </div>

        {loadingHistory ? (
          <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>Loading cook histories…</div>
        ) : probeHistory.length === 0 ? (
          <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
            No Combustion cook histories saved yet. Connect a live probe above or click <strong>Import CSV</strong>.
          </div>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.65rem' }}>
            {probeHistory.map((entry) => (
              <li
                key={entry.id}
                style={{
                  padding: '0.7rem 0.85rem',
                  background: 'var(--bg-input)',
                  borderRadius: 'var(--radius-sm)',
                  display: 'grid',
                  gap: '0.5rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                      {entry.recipe_title}
                      <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: '0.8rem', marginLeft: 8 }}>
                        {new Date(entry.made_at * 1000).toLocaleString()}
                      </span>
                    </div>
                    {entry.note && (
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 2 }}>{entry.note}</div>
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
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => onSelectRecipe(entry.recipe_id)}
                    >
                      <ExternalLink size={13} /> Recipe
                    </button>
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
    </div>
  );
};
