import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowLeft, Camera, ExternalLink, Link2, Pencil, Thermometer, Trash2, Upload, X } from 'lucide-react';
import type { Recipe, RecentCookLogEntry } from '../types';
import { api, resolveUploadUrl } from '../api';
import { LiveProbePanel } from './LiveProbePanel';
import { showToast } from './Toast';
import { base64ToFile, consumePendingSharedFile } from '../utils/nativeBle';
import {
  COOK_OUTCOMES,
  COOK_SOURCE_GROUPS,
  formatCookTemp,
  formatCookTempForInput,
  formatDurationCompact,
  getCookSourceStyle,
  getOutcomeStyle,
  parseCookTempToC,
  parseDurationMinutesToSec,
} from '../utils/cookSources';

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
  mealPlanRecipeIds?: Set<string>;
  mealPlanDayById?: Record<string, string | null>;
}

const RecipePicker: React.FC<RecipePickerProps> = ({
  id,
  recipes,
  value,
  onChange,
  placeholder = 'Search or select recipe…',
  maxWidth = 999,
  mealPlanRecipeIds,
  mealPlanDayById,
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

  const { planned, others } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = !q || q === (selectedRecipe?.title || '').toLowerCase()
      ? recipes
      : recipes.filter((r) => r.title.toLowerCase().includes(q));
    if (!mealPlanRecipeIds || mealPlanRecipeIds.size === 0) {
      return { planned: [] as Recipe[], others: matched.slice(0, 15) };
    }
    const p: Recipe[] = [];
    const o: Recipe[] = [];
    for (const r of matched) {
      if (mealPlanRecipeIds.has(r.id)) p.push(r);
      else o.push(r);
    }
    const remaining = Math.max(0, 15 - p.length);
    return { planned: p, others: o.slice(0, remaining) };
  }, [recipes, query, selectedRecipe?.title, mealPlanRecipeIds]);

  const renderOption = (r: Recipe, isPlanned: boolean) => {
    const day = mealPlanDayById?.[r.id];
    return (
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
            fontWeight: r.id === value ? 700 : isPlanned ? 600 : 400,
            background: r.id === value ? 'rgba(245, 158, 11, 0.12)' : 'transparent',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title}</span>
          {isPlanned && (
            <span
              className="badge"
              style={{
                fontSize: '0.66rem',
                fontWeight: 700,
                flexShrink: 0,
                background: 'rgba(245, 158, 11, 0.15)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                color: '#f59e0b',
              }}
            >
              {day ? `Meal Plan · ${day}` : 'Meal Plan'}
            </span>
          )}
        </button>
      </li>
    );
  };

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
            maxHeight: 280,
            overflowY: 'auto',
            borderRadius: 10,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow-lg)',
          }}
        >
          {planned.length === 0 && others.length === 0 ? (
            <li style={{ padding: '0.55rem 0.7rem', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
              No matching recipes
            </li>
          ) : (
            <>
              {planned.length > 0 && (
                <>
                  <li style={{ padding: '0.35rem 0.7rem 0.2rem', fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#f59e0b' }}>
                    On Meal Plan
                  </li>
                  {planned.map((r) => renderOption(r, true))}
                </>
              )}
              {others.length > 0 && planned.length > 0 && (
                <li style={{ padding: '0.45rem 0.7rem 0.2rem', fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--text-muted)', borderTop: '1px solid var(--border)', marginTop: 4 }}>
                  All Recipes
                </li>
              )}
              {others.map((r) => renderOption(r, false))}
            </>
          )}
        </ul>
      )}
    </div>
  );
};

interface CombustionPageViewProps {
  recipes: Recipe[];
  initialRecipeId?: string | null;
  mealPlanRecipeIds?: Set<string>;
  mealPlanDayById?: Record<string, string | null>;
  onBack: () => void;
  onSelectRecipe: (recipeId: string) => void;
  onOpenCsvAttach: (filename: string, csvText: string) => void;
  onRecipeUpdated?: (recipe: Recipe) => void;
}

export const CombustionPageView: React.FC<CombustionPageViewProps> = ({
  recipes,
  initialRecipeId = null,
  mealPlanRecipeIds,
  mealPlanDayById,
  onBack,
  onSelectRecipe,
  onOpenCsvAttach,
  onRecipeUpdated,
}) => {
  const [tempUnit, setTempUnit] = useState<'c' | 'f'>(() =>
    typeof localStorage !== 'undefined' && localStorage.getItem('temp_unit') === 'f' ? 'f' : 'c'
  );
  const [showAllSensors, setShowAllSensors] = useState<boolean>(() =>
    typeof localStorage !== 'undefined' && localStorage.getItem('combustion_advanced_sensors') === 'true'
  );
  const [targetRecipeId, setTargetRecipeId] = useState<string>(initialRecipeId || '');
  useEffect(() => {
    if (initialRecipeId) {
      setTargetRecipeId(initialRecipeId);
      setActiveTab('live');
    }
  }, [initialRecipeId]);
  const [history, setHistory] = useState<RecentCookLogEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [expandedChartId, setExpandedChartId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'live' | 'history'>('live');
  const [showAllUnassignedOnly, setShowAllUnassignedOnly] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [reassignTargets, setReassignTargets] = useState<Record<string, string>>({});
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [applyingTempsId, setApplyingTempsId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRating, setEditRating] = useState<number | null>(null);
  const [editNote, setEditNote] = useState('');
  const [editPullTemp, setEditPullTemp] = useState('');
  const [editCookSource, setEditCookSource] = useState('');
  const [editCookTemp, setEditCookTemp] = useState('');
  const [editDurationMin, setEditDurationMin] = useState('');
  const [editOutcome, setEditOutcome] = useState('');
  const [editCutWeight, setEditCutWeight] = useState('');
  const [editFuelSetup, setEditFuelSetup] = useState('');
  const [editCookPhoto, setEditCookPhoto] = useState<string | null>(null);
  const [uploadingEditPhoto, setUploadingEditPhoto] = useState(false);
  const [lightboxPhoto, setLightboxPhoto] = useState<{ url: string; title: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fmtTemp = (c: number) =>
    `${(tempUnit === 'f' ? (c * 9) / 5 + 32 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;

  const fmtDelta = (c: number) =>
    `+${(tempUnit === 'f' ? (c * 9) / 5 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;

  const startEditing = (entry: RecentCookLogEntry) => {
    setEditingId(entry.id);
    setEditRating(entry.rating ?? null);
    setEditNote(entry.note || '');
    setEditPullTemp(
      entry.pull_temp_c != null && Number.isFinite(entry.pull_temp_c)
        ? (tempUnit === 'f' ? (entry.pull_temp_c * 9) / 5 + 32 : entry.pull_temp_c).toFixed(1)
        : ''
    );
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
    try {
      await api.updateCookLog(
        entry.recipe_id,
        entry.id,
        editRating,
        editNote.trim(),
        undefined,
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

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return probeHistory.filter((h) => {
      if (showAllUnassignedOnly && h.recipe_id !== 'unassigned') return false;
      if (!q) return true;
      return (
        h.recipe_title.toLowerCase().includes(q) ||
        (h.note || '').toLowerCase().includes(q) ||
        (h.cook_source || '').toLowerCase().includes(q) ||
        (h.outcome || '').toLowerCase().includes(q) ||
        (h.cut_weight || '').toLowerCase().includes(q) ||
        (h.fuel_setup || '').toLowerCase().includes(q)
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

  const selectedRecipe = useMemo(
    () => recipes.find((r) => r.id === targetRecipeId) ?? null,
    [recipes, targetRecipeId]
  );

  const handleToggleUnit = (unit: 'c' | 'f') => {
    setTempUnit(unit);
    try {
      localStorage.setItem('temp_unit', unit);
    } catch {}
  };

  useEffect(() => {
    const shared = consumePendingSharedFile();
    if (!shared || shared.kind !== 'csv' || !fileInputRef.current) return;
    try {
      const file = base64ToFile(shared.dataBase64, 'shared-combustion.csv', shared.mimeType || 'text/csv');
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInputRef.current.files = dt.files;
      fileInputRef.current.dispatchEvent(new Event('change', { bubbles: true }));
      showToast('Loaded shared Combustion CSV');
    } catch {
      // Ignore malformed shared file
    }
  }, []);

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
      await loadHistory();
    } catch (err: any) {
      showToast(err?.message || 'Failed to associate cook history', { kind: 'error' });
    } finally {
      setLinkingId(null);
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
      {/* Compact Header */}
      <div
        className="card"
        style={{
          padding: '0.65rem 1rem',
          marginBottom: '0.85rem',
          background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.10) 0%, var(--bg-secondary) 60%)',
          border: '1px solid rgba(245, 158, 11, 0.25)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onBack} style={{ padding: '0.25rem 0.45rem' }}>
              <ArrowLeft size={16} />
            </button>
            <div
              style={{
                width: 30,
                height: 30,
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
              <Activity size={16} />
            </div>
            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, letterSpacing: '-0.01em' }}>
              Combustion Probe
            </h2>
          </div>

          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', borderRadius: 999, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--bg-input)', padding: 2 }}>
              {(['c', 'f'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  className={`btn btn-sm ${tempUnit === u ? 'btn-primary' : 'btn-ghost'}`}
                  style={{ borderRadius: 999, padding: '0.15rem 0.55rem', fontWeight: 700, fontSize: '0.75rem' }}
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
          Probe Histories ({probeHistory.length})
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
              mealPlanRecipeIds={mealPlanRecipeIds}
              mealPlanDayById={mealPlanDayById}
            />
          </div>
        </div>

        <LiveProbePanel
          recipeId={targetRecipeId}
          selectedRecipe={selectedRecipe}
          tempUnit={tempUnit}
          showAllSensors={showAllSensors}
          onToggleAllSensors={(next) => {
            setShowAllSensors(next);
            try {
              localStorage.setItem('combustion_advanced_sensors', String(next));
            } catch {}
          }}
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
                        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            <span>Method</span>
                            <select
                              className="input"
                              aria-label="Cook source"
                              value={editCookSource}
                              onChange={(e) => setEditCookSource(e.target.value)}
                              style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, minWidth: 140 }}
                            >
                              <option value="">None</option>
                              {COOK_SOURCE_GROUPS.map((group) => (
                                <optgroup key={group.label} label={group.label}>
                                  {group.options.map((opt) => (
                                    <option key={opt} value={opt}>{opt}</option>
                                  ))}
                                </optgroup>
                              ))}
                              {editCookSource &&
                                !COOK_SOURCE_GROUPS.some((g) => g.options.includes(editCookSource)) && (
                                  <option value={editCookSource}>{editCookSource}</option>
                                )}
                            </select>
                          </label>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            <span>Set (°{tempUnit.toUpperCase()})</span>
                            <input
                              type="number"
                              step="1"
                              className="input"
                              aria-label="Cook temperature"
                              placeholder={tempUnit === 'f' ? 'e.g. 375' : 'e.g. 190'}
                              value={editCookTemp}
                              onChange={(e) => setEditCookTemp(e.target.value)}
                              style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, width: 88 }}
                            />
                          </label>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            <span>Rest Start (°{tempUnit.toUpperCase()})</span>
                            <input
                              type="number"
                              step="0.1"
                              className="input"
                              aria-label="Rest start temperature"
                              placeholder={tempUnit === 'f' ? 'e.g. 124' : 'e.g. 51'}
                              value={editPullTemp}
                              onChange={(e) => setEditPullTemp(e.target.value)}
                              style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, width: 88 }}
                            />
                          </label>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            <span>Time (m)</span>
                            <input
                              type="number"
                              step="1"
                              min="0"
                              className="input"
                              aria-label="Cook duration minutes"
                              placeholder="Min"
                              value={editDurationMin}
                              onChange={(e) => setEditDurationMin(e.target.value)}
                              style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, width: 72 }}
                            />
                          </label>
                        </div>
                        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                          <select
                            className="input"
                            aria-label="Outcome"
                            value={editOutcome}
                            onChange={(e) => setEditOutcome(e.target.value)}
                            style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, minWidth: 130 }}
                          >
                            <option value="">Outcome…</option>
                            {COOK_OUTCOMES.map((o) => (
                              <option key={o} value={o}>{o}</option>
                            ))}
                          </select>
                          <input
                            type="text"
                            className="input"
                            aria-label="Cut weight or thickness"
                            placeholder="Cut weight…"
                            value={editCutWeight}
                            onChange={(e) => setEditCutWeight(e.target.value)}
                            style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, flex: '1 1 120px' }}
                          />
                          <input
                            type="text"
                            className="input"
                            aria-label="Fuel or smoke setup"
                            placeholder="Wood / fuel…"
                            value={editFuelSetup}
                            onChange={(e) => setEditFuelSetup(e.target.value)}
                            style={{ fontSize: '0.78rem', padding: '0.2rem 0.45rem', minHeight: 30, flex: '1 1 130px' }}
                          />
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
                                <img src={src} alt="Cook preview" style={{ width: 28, height: 28, borderRadius: 5, objectFit: 'cover', border: '1px solid var(--border)' }} />
                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditCookPhoto(null)} style={{ fontSize: '0.72rem', padding: '0.1rem 0.3rem' }}>
                                  Remove
                                </button>
                              </span>
                            );
                          })()}
                        </div>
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
                        {(entry.rating != null || entry.note) && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', marginTop: 2 }}>
                            {entry.rating != null && (
                              <span style={{ color: '#f59e0b', fontSize: '0.85rem', letterSpacing: 1 }} title={`${entry.rating}/5`}>
                                {'★'.repeat(entry.rating)}{'☆'.repeat(Math.max(0, 5 - entry.rating))}
                              </span>
                            )}
                            {entry.note && (
                              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{entry.note}</span>
                            )}
                          </div>
                        )}
                      </>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.35rem', fontSize: '0.74rem' }}>
                      {entry.outcome && (() => {
                        const ost = getOutcomeStyle(entry.outcome);
                        return (
                          <span className="badge" style={{ background: ost.bg, border: `1px solid ${ost.border}`, color: ost.color, fontWeight: 700 }}>
                            {entry.outcome}
                          </span>
                        );
                      })()}
                      {(entry.cook_source || entry.cook_temp_c != null) && (() => {
                        const style = getCookSourceStyle(entry.cook_source);
                        const tempStr = formatCookTemp(entry.cook_temp_c, tempUnit);
                        const label = [entry.cook_source, tempStr].filter(Boolean).join(' · ');
                        return (
                          <span
                            className="badge"
                            style={{
                              background: style.bg,
                              border: `1px solid ${style.border}`,
                              color: style.color,
                              fontWeight: 600,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {label}
                          </span>
                        );
                      })()}
                      {entry.cut_weight && <span className="badge">{entry.cut_weight}</span>}
                      {entry.fuel_setup && (
                        <span className="badge" style={{ background: 'rgba(217, 119, 6, 0.12)', border: '1px solid rgba(217, 119, 6, 0.3)', color: '#f59e0b' }}>
                          {entry.fuel_setup}
                        </span>
                      )}
                      {entry.cook_duration_sec != null && (
                        <span className="badge">Cook {formatDurationCompact(entry.cook_duration_sec)}</span>
                      )}
                      {entry.pull_temp_c != null && entry.peak_temp_c != null ? (
                        <span className="badge" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          Rest Start {fmtTemp(entry.pull_temp_c)} → Peak {fmtTemp(entry.peak_temp_c)}
                          {entry.carryover_c != null ? ` (${fmtDelta(entry.carryover_c)})` : ''}
                        </span>
                      ) : entry.pull_temp_c != null ? (
                        <span className="badge" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          Rest Start {fmtTemp(entry.pull_temp_c)}
                        </span>
                      ) : null}
                    </div>
                    {entry.cook_photo && (() => {
                      const src = resolveUploadUrl(entry.cook_photo);
                      if (!src) return null;
                      return (
                        <div style={{ marginTop: '0.4rem' }}>
                          <button
                            type="button"
                            onClick={() => setLightboxPhoto({ url: src, title: entry.recipe_title })}
                            aria-label={`View cook photo for ${entry.recipe_title}`}
                            style={{ padding: 0, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', cursor: 'pointer', width: 56, height: 56, background: 'var(--bg-secondary)', display: 'inline-flex' }}
                          >
                            <img src={src} alt={`${entry.recipe_title} cook photo`} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          </button>
                        </div>
                      );
                    })()}
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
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
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        setExpandedChartId((prev) => (prev === entry.id ? null : entry.id))
                      }
                    >
                      {expandedChartId === entry.id ? 'Hide Chart' : 'Show Chart'}
                    </button>
                    {entry.recipe_id !== 'unassigned' && (entry.pull_temp_c != null || entry.peak_temp_c != null) && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={applyingTempsId === entry.id}
                        onClick={() => handleApplyRecipeTemps(entry)}
                        title="Save this cook's rest start & peak/final temps to the recipe"
                      >
                        <Thermometer size={13} /> {applyingTempsId === entry.id ? 'Saving…' : 'Set Recipe Temps'}
                      </button>
                    )}
                    {entry.recipe_id !== 'unassigned' && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => onSelectRecipe(entry.recipe_id)}
                      >
                        <ExternalLink size={13} /> Recipe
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
                          className="btn btn-ghost btn-sm"
                        >
                          CSV
                        </a>
                      );
                    })()}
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
                    mealPlanRecipeIds={mealPlanRecipeIds}
                    mealPlanDayById={mealPlanDayById}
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
                        pullTempC={entry.pull_temp_c ?? null}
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

      {lightboxPhoto && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxPhoto(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.25rem' }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ position: 'relative', maxWidth: 'min(92vw, 900px)', display: 'grid', gap: '0.5rem', justifyItems: 'center' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setLightboxPhoto(null)} aria-label="Close photo" style={{ position: 'absolute', top: 8, right: 8 }}>
              <X size={16} />
            </button>
            <img src={lightboxPhoto.url} alt={`${lightboxPhoto.title} cook photo`} style={{ maxWidth: '100%', maxHeight: '82vh', borderRadius: 12, objectFit: 'contain' }} />
            <span style={{ color: '#e2e8f0', fontSize: '0.88rem', fontWeight: 600 }}>{lightboxPhoto.title}</span>
          </div>
        </div>
      )}
    </div>
  );
};
