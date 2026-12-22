import React, { useState, useMemo, useEffect } from 'react';
import { Activity, X, Check, Star, Sparkles } from 'lucide-react';
import type { Recipe, MealPlanItem } from '../types';
import { api } from '../api';
import { extractCombustionMetricsFromCsv } from './CombustionChart';

interface ShareCsvModalProps {
  filename: string;
  csvText: string;
  recipes: Recipe[];
  onClose: () => void;
  onAttached: (recipeId: string) => void;
}

export const ShareCsvModal: React.FC<ShareCsvModalProps> = ({
  filename,
  csvText,
  recipes,
  onClose,
  onAttached,
}) => {
  const [search, setSearch] = useState('');
  const [selectedRecipeId, setSelectedRecipeId] = useState<string>(recipes[0]?.id || '');
  const [autoMatchReason, setAutoMatchReason] = useState<string | null>(null);
  const [mealPlanItems, setMealPlanItems] = useState<MealPlanItem[]>([]);
  const [userPickedRecipe, setUserPickedRecipe] = useState(false);
  const [mode, setMode] = useState<'both' | 'cook_log' | 'recipe'>('both');
  const [rating, setRating] = useState<number | null>(5);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const metrics = useMemo(() => extractCombustionMetricsFromCsv(csvText), [csvText]);

  useEffect(() => {
    let active = true;
    api
      .getMealPlan()
      .then((items) => {
        if (active && Array.isArray(items)) setMealPlanItems(items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Auto-match best recipe from Meal Plan & filename keywords
  useEffect(() => {
    if (userPickedRecipe || recipes.length === 0) return;
    const stopWords = new Set(['combustion', 'cook', 'probe', 'data', 'csv', 'log', 'export', 'the', 'and', 'with']);
    const tokens = filename
      .toLowerCase()
      .replace(/\.csv$/i, '')
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !stopWords.has(t) && !/^\d+$/.test(t));

    const mealPlanIds = new Set(mealPlanItems.map((m) => m.recipe_id));
    let bestId = recipes[0].id;
    let bestScore = 0;
    let bestReason: string | null = null;

    for (const r of recipes) {
      let score = 0;
      const reasons: string[] = [];
      const titleLower = r.title.toLowerCase();

      if (mealPlanIds.has(r.id)) {
        score += 5;
        reasons.push('On Meal Plan');
      }
      const matchedTokens = tokens.filter((t) => titleLower.includes(t));
      if (matchedTokens.length > 0) {
        score += matchedTokens.length * 4;
        reasons.push(`Matches "${matchedTokens.slice(0, 2).join(', ')}"`);
      }
      if (r.combustion_csv) {
        score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestId = r.id;
        bestReason = reasons.join(' · ') || 'Previous probe recipe';
      }
    }

    if (bestScore > 0) {
      setSelectedRecipeId(bestId);
      setAutoMatchReason(bestReason);
    }
  }, [recipes, mealPlanItems, filename, userPickedRecipe]);

  const filteredRecipes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return recipes;
    return recipes.filter((r) => r.title.toLowerCase().includes(q));
  }, [recipes, search]);

  const handleAttach = async () => {
    if (!selectedRecipeId) {
      setError('Please select a recipe.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const file = new File([csvText], filename || 'combustion.csv', { type: 'text/csv' });
      const uploadedUrl = await api.uploadFile(file);

      if (mode === 'both' || mode === 'recipe') {
        const full = await api.getRecipe(selectedRecipeId);
        await api.updateRecipe(selectedRecipeId, { ...full, combustion_csv: uploadedUrl });
      }
      if (mode === 'both' || mode === 'cook_log') {
        await api.addCookLog(selectedRecipeId, rating, note, {
          combustion_csv: uploadedUrl,
          ...(metrics || {}),
        });
      }
      onAttached(selectedRecipeId);
    } catch (err: any) {
      setError(err.message || 'Failed to attach CSV');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      id="share-csv-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(0, 0, 0, 0.7)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
      }}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: 460,
          padding: '1.25rem',
          display: 'grid',
          gap: '0.9rem',
          maxHeight: '90vh',
          overflowY: 'auto',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Activity size={18} style={{ color: 'var(--accent)' }} />
            Attach Combustion CSV
          </h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', padding: '0.55rem 0.7rem', borderRadius: '8px', background: 'var(--bg-input)' }}>
          <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{filename}</div>
          {metrics ? (
            <div style={{ marginTop: '0.25rem' }}>
              Cook {Math.round(metrics.cook_duration_sec / 60)}m
              {metrics.rest_duration_sec != null ? ` · Rest ${Math.round(metrics.rest_duration_sec / 60)}m` : ''}
              {metrics.pull_temp_c != null ? ` · Pull ${metrics.pull_temp_c.toFixed(1)}°C` : ''}
              {` · Peak ${metrics.peak_temp_c.toFixed(1)}°C`}
              {metrics.carryover_c != null ? ` (+${metrics.carryover_c.toFixed(1)}°C)` : ''}
            </div>
          ) : (
            <div style={{ marginTop: '0.2rem', color: 'var(--text-muted)' }}>
              Ready to upload (preview metrics unavailable).
            </div>
          )}
        </div>

        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <label style={{ fontSize: '0.82rem', fontWeight: 600 }}>Select Recipe</label>
            {autoMatchReason && (
              <span
                id="share-csv-auto-match-badge"
                className="badge"
                style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: '0.25rem', background: 'rgba(16, 185, 129, 0.14)', color: 'var(--success, #10b981)' }}
              >
                <Sparkles size={11} /> {autoMatchReason}
              </span>
            )}
          </div>
          <input
            type="search"
            className="input"
            placeholder="Search recipes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ fontSize: '0.86rem' }}
          />
          <select
            id="share-csv-recipe-select"
            className="input"
            value={selectedRecipeId}
            onChange={(e) => {
              setSelectedRecipeId(e.target.value);
              setUserPickedRecipe(true);
              setAutoMatchReason(null);
            }}
            size={Math.min(5, Math.max(2, filteredRecipes.length))}
            style={{ fontSize: '0.86rem' }}
          >
            {filteredRecipes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {(
            [
              ['both', 'Recipe + Cook Log'],
              ['cook_log', 'Cook Log Only'],
              ['recipe', 'Recipe Chart Only'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              className={`btn btn-sm ${mode === val ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setMode(val)}
            >
              {label}
            </button>
          ))}
        </div>

        {(mode === 'both' || mode === 'cook_log') && (
          <div style={{ display: 'grid', gap: '0.45rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginRight: '0.35rem' }}>Rating:</span>
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ padding: '0.15rem', color: (rating ?? 0) >= star ? '#f59e0b' : 'var(--text-muted)' }}
                  onClick={() => setRating(star)}
                >
                  <Star size={16} fill={(rating ?? 0) >= star ? '#f59e0b' : 'transparent'} />
                </button>
              ))}
            </div>
            <input
              type="text"
              className="input"
              placeholder="Optional cook note (e.g. pulled at 49°C, rested 10m)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              style={{ fontSize: '0.85rem' }}
            />
          </div>
        )}

        {error && (
          <div style={{ fontSize: '0.82rem', color: 'var(--danger)' }}>{error}</div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            id="share-csv-attach-btn"
            className="btn btn-primary btn-sm"
            onClick={handleAttach}
            disabled={saving || !selectedRecipeId}
          >
            <Check size={14} /> {saving ? 'Attaching...' : 'Attach CSV'}
          </button>
        </div>
      </div>
    </div>
  );
};
