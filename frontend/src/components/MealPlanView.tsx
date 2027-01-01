import React, { useState, useEffect, useRef } from 'react';
import {
  Activity,
  Calendar,
  CheckCircle2,
  Circle,
  Trash2,
  ShoppingCart,
  Utensils,
  ArrowRight,
  Plus,
  GripVertical,
  Users,
  Clock,
  Star,
} from 'lucide-react';
import type { MealPlanItem, Recipe, RecentCookLogEntry } from '../types';
import { api, resolveMediaUrl } from '../api';
import {
  cacheMealPlan,
  enqueueSyncAction,
  getCachedMealPlan,
  isNetworkError,
} from '../utils/offlineSync';

export const DAYS_OF_WEEK = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

const DESSERT_TAGS = new Set([
  'dessert',
  'desserts',
  'pudding',
  'puddings',
  'sweet',
  'sweets',
  'sweet treat',
  'sweet treats',
  'cake',
  'cakes',
  'cupcake',
  'cupcakes',
  'cookie',
  'cookies',
  'brownie',
  'brownies',
  'cheesecake',
  'cheesecakes',
  'ice cream',
  'ice-cream',
  'gelato',
  'sorbet',
  'tiramisu',
  'mousse',
  'crumble',
  'crumbles',
  'biscuit',
  'biscuits',
  'fudge',
  'candy',
  'confectionery',
  'patisserie',
  'scone',
  'scones',
  'flapjack',
  'flapjacks',
  'muffin',
  'muffins',
  'sweet pastry',
  'dessert pie',
  'sweet tart',
  'fruit tart',
  'lemon tart',
  'chocolate tart',
]);

const SAVORY_COURSE_TAGS = new Set([
  'dinner',
  'main',
  'main course',
  'entree',
  'lunch',
  'savory',
  'savoury',
  'starter',
  'appetizer',
  'side',
  'soup',
  'salad',
]);

const DESSERT_TITLE_RE =
  /\b(?:cheesecakes?|brownies?|cupcakes?|tiramisu|panna cotta|cr[eè]me br[uû]l[eé]e|ice cream|gelato|sorbet|milkshakes?|sundaes?|parfaits?|meringues?|pavlova|macarons?|truffles?|fudge|flapjacks?|shortbread|gingerbread|lemon drizzle|victoria sponge|sponge cake|banana bread|sticky toffee pudding|bread and butter pudding|rice pudding|chocolate mousse|crumbles?|(?:apple|cherry|pecan|pumpkin|key lime|banoffee|blueberry|rhubarb|peach|lemon meringue|chocolate|berry) pie|(?:bakewell|treacle|lemon|chocolate|fruit|custard|jam|berry) tart|cookies?|scones?|doughnuts?|donuts?|churros?|profiteroles?|eclairs?|baklava|clafoutis|cobbler|affogato|cannoli|blondies?|rocky road|eton mess|trifle|tarte tatin|chocolate fondant|red velvet|cinnamon rolls?)\b/i;

const CAKE_TITLE_RE = /\bcakes?\b/i;
const SAVORY_CAKE_RE =
  /\b(?:fish|crab|potato|rice|oat|pan|corn|polenta|salmon|cod|tuna|bean|lentil|veggie|vegetable|chickpea)\s+cakes?\b|\boatcakes?\b|\bpancakes?\b/i;

export function isDessertRecipe(recipe: Pick<Recipe, 'title' | 'tags'>): boolean {
  const tags = (recipe.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tags.some((t) => t.includes('dessert') || DESSERT_TAGS.has(t))) {
    return true;
  }
  if (tags.some((t) => SAVORY_COURSE_TAGS.has(t))) {
    return false;
  }
  const title = (recipe.title || '').trim();
  if (DESSERT_TITLE_RE.test(title)) {
    return true;
  }
  if (CAKE_TITLE_RE.test(title) && !SAVORY_CAKE_RE.test(title)) {
    return true;
  }
  return false;
}

interface MealPlanViewProps {
  recipes?: Recipe[];
  weekStartsOn?: 'monday' | 'sunday';
  onSelectRecipe: (id: string) => void;
  onLaunchProbe?: (id: string) => void;
  onCountChange?: (count: number) => void;
  onMealsChange?: () => void;
  onNavigateToShopping: () => void;
  onToast?: (msg: string, type?: 'ok' | 'err') => void;
}

export const MealPlanView: React.FC<MealPlanViewProps> = ({
  recipes: propRecipes,
  weekStartsOn = 'monday',
  onSelectRecipe,
  onLaunchProbe,
  onCountChange,
  onMealsChange,
  onNavigateToShopping,
  onToast,
}) => {
  const [meals, setMeals] = useState<MealPlanItem[]>([]);
  const [availableRecipes, setAvailableRecipes] = useState<Recipe[]>(propRecipes || []);
  const [manualMealInput, setManualMealInput] = useState('');
  const [suggestions, setSuggestions] = useState<Recipe[]>([]);
  const [selectedSuggestionId, setSelectedSuggestionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [dragOverZone, setDragOverZone] = useState<string | null>(null);
  const [household, setHousehold] = useState<any | null>(null);
  const [showHousehold, setShowHousehold] = useState(false);
  const [hhName, setHhName] = useState('');
  const [hhCode, setHhCode] = useState('');
  const [hhError, setHhError] = useState<string | null>(null);
  const [recentCooks, setRecentCooks] = useState<RecentCookLogEntry[]>([]);
  const [showRecentCooks, setShowRecentCooks] = useState(false);
  const [batchMultipliers, setBatchMultipliers] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('meal_plan_multipliers') || '{}');
    } catch {
      return {};
    }
  });
  const cycleMultiplier = (recipeId: string) => {
    setBatchMultipliers((prev) => {
      const cur = prev[recipeId] || 1;
      const nextVal = cur === 1 ? 2 : cur === 2 ? 3 : 1;
      const next = { ...prev, [recipeId]: nextVal };
      localStorage.setItem('meal_plan_multipliers', JSON.stringify(next));
      return next;
    });
  };
  const draggedRecipeIdRef = useRef<string | null>(null);
  const pointerDragRef = useRef<{ recipeId: string; originDay: string } | null>(null);

  useEffect(() => {
    const handleGlobalMouseUp = () => {
      pointerDragRef.current = null;
    };
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalMouseUp);
  }, []);

  useEffect(() => {
    if (propRecipes && propRecipes.length > 0) {
      setAvailableRecipes(propRecipes);
    } else {
      api.getRecipes().then((res) => setAvailableRecipes(res.recipes || [])).catch(() => {});
    }
  }, [propRecipes]);

  useEffect(() => {
    if (manualMealInput.trim().length > 0 && !selectedSuggestionId) {
      const q = manualMealInput.toLowerCase();
      setSuggestions(availableRecipes.filter((r) => r.title.toLowerCase().includes(q)));
    }
  }, [availableRecipes]);

  const loadMeals = async () => {
    try {
      const data = await api.getMealPlan();
      setMeals(data);
      cacheMealPlan(data);
      onCountChange?.(data.length);
      onMealsChange?.();
    } catch (err) {
      console.error('Failed to load meal plan', err);
      const cached = getCachedMealPlan();
      if (cached) {
        setMeals(cached.meals);
        onCountChange?.(cached.meals.length);
      }
    } finally {
      setLoading(false);
    }
  };

  const loadRecentCooks = () => {
    api.getRecentCookLogs(20).then((res) => setRecentCooks(res.entries || [])).catch(() => {});
  };

  useEffect(() => {
    loadMeals();
    api.getHousehold().then((res) => setHousehold(res.household)).catch(() => {});
    loadRecentCooks();
  }, []);

  const handleManualMealChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setManualMealInput(val);
    setSelectedSuggestionId(null);
    if (val.trim().length > 0) {
      const q = val.toLowerCase();
      const matched = availableRecipes.filter((r) => r.title.toLowerCase().includes(q));
      setSuggestions(matched);
    } else {
      setSuggestions([]);
    }
  };

  const handleSelectSuggestion = (recipe: Recipe) => {
    setManualMealInput(recipe.title);
    setSelectedSuggestionId(recipe.id);
    setSuggestions([]);
  };

  const handleAddManualMeal = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const val = manualMealInput.trim();
    if (!val) return;
    const exactMatch = !selectedSuggestionId
      ? availableRecipes.find((r) => r.title.toLowerCase() === val.toLowerCase())
      : undefined;
    const idToSend = selectedSuggestionId || exactMatch?.id || `manual:${val}`;
    setManualMealInput('');
    setSelectedSuggestionId(null);
    setSuggestions([]);
    try {
      await api.addToMealPlan(idToSend);
      await loadMeals();
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueSyncAction({ type: 'meal_plan_add', recipeIds: [idToSend] });
        const matched = availableRecipes.find((r) => r.id === idToSend);
        const nextMeals: MealPlanItem[] = meals.some((m) => m.recipe_id === idToSend)
          ? meals
          : [
              ...meals,
              {
                recipe_id: idToSend,
                title: matched?.title || val,
                image: matched?.image || undefined,
                checked: false,
                has_recipe: Boolean(matched) && !idToSend.startsWith('manual:'),
              },
            ];
        setMeals(nextMeals);
        cacheMealPlan(nextMeals);
        onCountChange?.(nextMeals.length);
        onMealsChange?.();
        return;
      }
      console.error('Failed to add meal', err);
    }
  };

  const epochToDateInput = (epochSec: number): string => {
    const d = new Date(epochSec * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const dateInputToEpoch = (dateStr: string, fallbackEpochSec: number): number => {
    const parts = dateStr.split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return fallbackEpochSec;
    const [y, m, d] = parts;
    const orig = new Date(fallbackEpochSec * 1000);
    if (orig.getFullYear() === y && orig.getMonth() === m - 1 && orig.getDate() === d) {
      return fallbackEpochSec;
    }
    return Math.floor(new Date(y, m - 1, d, orig.getHours(), orig.getMinutes(), orig.getSeconds()).getTime() / 1000);
  };

  const handleUpdateCookDate = async (entry: RecentCookLogEntry, dateStr: string) => {
    if (!dateStr) return;
    const nextMadeAt = dateInputToEpoch(dateStr, entry.made_at);
    if (nextMadeAt === entry.made_at) return;
    setRecentCooks((prev) =>
      prev.map((x) => (x.id === entry.id ? { ...x, made_at: nextMadeAt } : x))
    );
    try {
      await api.updateCookLog(
        entry.recipe_id,
        entry.id,
        entry.rating ?? null,
        entry.note || '',
        nextMadeAt
      );
      onToast?.(`Updated date made to ${new Date(nextMadeAt * 1000).toLocaleDateString()}.`, 'ok');
    } catch (err) {
      console.error('Failed to update cook date', err);
      onToast?.('Failed to update date made.', 'err');
      await loadRecentCooks();
    }
  };

  const handleToggle = async (recipeId: string) => {
    const updated = meals.map((m) =>
      m.recipe_id === recipeId ? { ...m, checked: !m.checked } : m
    );
    setMeals(updated);
    cacheMealPlan(updated);
    try {
      await api.toggleMealPlan(recipeId);
      loadRecentCooks();
      onMealsChange?.();
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueSyncAction({ type: 'meal_plan_toggle', recipeId });
        return;
      }
      console.error('Failed to toggle meal item', err);
    }
  };

  const handleAssignDay = async (recipeId: string, dayOfWeek: string | null) => {
    const normalized = dayOfWeek && dayOfWeek !== 'Unassigned' ? dayOfWeek : null;
    const nextMeals = meals.map((m) =>
      m.recipe_id === recipeId ? { ...m, day_of_week: normalized } : m
    );
    setMeals(nextMeals);
    cacheMealPlan(nextMeals);
    try {
      await api.assignMealPlanDay(recipeId, normalized);
      onMealsChange?.();
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueSyncAction({ type: 'meal_plan_assign', recipeId, dayOfWeek: normalized });
        return;
      }
      console.error('Failed to assign meal day', err);
      await loadMeals();
    }
  };

  const handleRemove = async (recipeId: string) => {
    const updated = meals.filter((m) => m.recipe_id !== recipeId);
    setMeals(updated);
    cacheMealPlan(updated);
    onCountChange?.(updated.length);
    try {
      await api.removeFromMealPlan(recipeId);
      onMealsChange?.();
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueSyncAction({ type: 'meal_plan_remove', recipeId });
        return;
      }
      console.error('Failed to remove from meal plan', err);
    }
  };

  const handleClear = async () => {
    if (confirm('Clear entire meal plan?')) {
      try {
        await api.clearMealPlan();
      } catch (err) {
        if (isNetworkError(err)) {
          enqueueSyncAction({ type: 'meal_plan_clear' });
        } else {
          throw err;
        }
      }
      setMeals([]);
      cacheMealPlan([]);
      onCountChange?.(0);
      onMealsChange?.();
    }
  };

  const handleClearCompleted = async () => {
    const done = meals.filter((m) => m.checked);
    if (done.length === 0) return;
    const remaining = meals.filter((m) => !m.checked);
    setMeals(remaining);
    cacheMealPlan(remaining);
    onCountChange?.(remaining.length);
    for (const m of done) {
      await api.removeFromMealPlan(m.recipe_id).catch((err) => {
        if (isNetworkError(err)) {
          enqueueSyncAction({ type: 'meal_plan_remove', recipeId: m.recipe_id });
        }
      });
    }
    onMealsChange?.();
  };

  const handleShopUnchecked = async () => {
    const unchecked = meals.filter((m) => !m.checked && !m.recipe_id.startsWith('manual:'));
    if (unchecked.length === 0) return;
    setSyncing(true);
    try {
      const recipeIds: string[] = [];
      for (const m of unchecked) {
        const mult = batchMultipliers[m.recipe_id] || 1;
        for (let i = 0; i < mult; i++) {
          recipeIds.push(m.recipe_id);
        }
      }
      await api.generateShoppingList(recipeIds, undefined, 'metric', true);
      onNavigateToShopping();
    } catch (err) {
      console.error('Failed to sync unchecked meals to shopping list', err);
    } finally {
      setSyncing(false);
    }
  };

  const handleSuggestWeek = async () => {
    if (suggesting) return;
    const orderedDays =
      weekStartsOn === 'sunday'
        ? (['Sunday', ...DAYS_OF_WEEK.slice(0, 6)] as const)
        : DAYS_OF_WEEK;
    const usedDays = new Set(meals.map((m) => (m.day_of_week || '').toLowerCase()));
    const emptyDays = orderedDays.filter((d) => !usedDays.has(d.toLowerCase()));
    if (emptyDays.length === 0) {
      onToast?.('All days of the week already have meals planned.', 'ok');
      return;
    }

    setSuggesting(true);
    try {
      let pool = availableRecipes;
      if (pool.length === 0) {
        const res = await api.getRecipes();
        pool = res.recipes || [];
        setAvailableRecipes(pool);
      }
      const plannedIds = new Set(meals.map((m) => m.recipe_id));
      const candidates = pool
        .filter((r) => !plannedIds.has(r.id) && !isDessertRecipe(r))
        .map((r) => {
          let score = 0;
          if (r.favorite) score += 100;
          if (r.avg_rating) score += r.avg_rating * 15;
          if (!r.last_made_at) score += 40;
          else if (Date.now() / 1000 - r.last_made_at < 7 * 86400) score -= 30;
          score += Math.random() * 25;
          return { r, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, emptyDays.length);
      if (candidates.length === 0) {
        onToast?.('No additional unplanned recipes available to suggest.', 'ok');
        return;
      }

      await api.addToMealPlan(candidates.map((c) => c.r.id));
      for (let i = 0; i < candidates.length; i++) {
        await api.assignMealPlanDay(candidates[i].r.id, emptyDays[i]);
      }
      await loadMeals();
      onToast?.(
        `Added ${candidates.length} suggested meal${candidates.length === 1 ? '' : 's'} to your week`,
        'ok'
      );
    } catch (err) {
      console.error('Failed to suggest meal plan', err);
      onToast?.('Failed to suggest meal plan. Please try again.', 'err');
      await loadMeals().catch(() => {});
    } finally {
      setSuggesting(false);
    }
  };

  const handleSyncToShoppingList = async () => {
    if (meals.length === 0) return;
    setSyncing(true);
    try {
      const recipeIds: string[] = [];
      for (const m of meals) {
        const mult = batchMultipliers[m.recipe_id] || 1;
        for (let i = 0; i < mult; i++) {
          recipeIds.push(m.recipe_id);
        }
      }
      await api.generateShoppingList(recipeIds, undefined, 'metric', true);
      onNavigateToShopping();
    } catch (err) {
      console.error('Failed to sync to shopping list', err);
    } finally {
      setSyncing(false);
    }
  };

  const renderMealCard = (meal: MealPlanItem) => {
    const hasRecipe =
      meal.has_recipe !== undefined ? meal.has_recipe : !meal.recipe_id.startsWith('manual:');
    const currentDay = meal.day_of_week || 'Unassigned';

    return (
      <div
        key={meal.recipe_id}
        className="card meal-plan-card"
        draggable
        data-recipe-id={meal.recipe_id}
        data-day={currentDay}
        onMouseDown={(e) => {
          const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
          if (tag === 'button' || tag === 'select' || tag === 'option') return;
          pointerDragRef.current = { recipeId: meal.recipe_id, originDay: currentDay };
        }}
        onDragStart={(e) => {
          draggedRecipeIdRef.current = meal.recipe_id;
          pointerDragRef.current = null;
          if (e.dataTransfer) {
            e.dataTransfer.setData('text/plain', meal.recipe_id);
            e.dataTransfer.effectAllowed = 'move';
          }
        }}
        onDragEnd={() => {
          draggedRecipeIdRef.current = null;
          pointerDragRef.current = null;
          setDragOverZone(null);
        }}
        style={{
          padding: '0.85rem 1rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          background: meal.checked ? 'var(--bg-input)' : 'var(--bg-card)',
          cursor: 'grab',
          transition: 'var(--transition)',
          flexWrap: 'wrap',
          userSelect: 'none',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            flex: 1,
            minWidth: 180,
          }}
        >
          <span
            className="meal-drag-handle"
            title="Drag to a day of the week"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              color: 'var(--text-muted)',
              cursor: 'grab',
            }}
          >
            <GripVertical size={18} />
          </span>

          <div
            onClick={() => handleToggle(meal.recipe_id)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
              cursor: 'pointer',
              flex: 1,
            }}
          >
            {meal.checked ? (
              <CheckCircle2 size={20} color="var(--success)" />
            ) : (
              <Circle size={20} color="var(--text-muted)" />
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
              {meal.image && !failedImages[meal.recipe_id] ? (
                <img
                  src={resolveMediaUrl(meal.image)}
                  alt=""
                  draggable={false}
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setFailedImages((prev) => ({ ...prev, [meal.recipe_id]: true }))
                  }
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 'var(--radius-sm)',
                    objectFit: 'cover',
                  }}
                />
              ) : (
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Utensils size={16} color="var(--text-muted)" />
                </div>
              )}

              <span
                style={{
                  fontSize: '1rem',
                  fontWeight: 600,
                  color: meal.checked ? 'var(--text-muted)' : 'var(--text-primary)',
                  textDecoration: meal.checked ? 'line-through' : 'none',
                }}
              >
                {meal.title || meal.recipe_id.replace('manual:', '')}
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          {meal.checked && !meal.recipe_id.startsWith('manual:') && (() => {
            const matchedCook = recentCooks.find((c) => c.recipe_id === meal.recipe_id);
            if (!matchedCook) return null;
            return (
              <input
                type="date"
                className="input"
                aria-label={`Date made for ${meal.title || meal.recipe_id}`}
                title="Change date made"
                value={epochToDateInput(matchedCook.made_at)}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => handleUpdateCookDate(matchedCook, e.target.value)}
                style={{
                  padding: '0.2rem 0.4rem',
                  fontSize: '0.78rem',
                  minHeight: 28,
                  width: 'auto',
                }}
              />
            );
          })()}
          <select
            className="input meal-day-select"
            aria-label="Assign day of week"
            value={meal.day_of_week || ''}
            onChange={(e) => handleAssignDay(meal.recipe_id, e.target.value || null)}
            onClick={(e) => e.stopPropagation()}
            style={{
              padding: '0.25rem 0.5rem',
              fontSize: '0.8rem',
              width: 'auto',
              minWidth: 105,
            }}
          >
            <option value="">Unassigned</option>
            {DAYS_OF_WEEK.map((day) => (
              <option key={day} value={day}>
                {day}
              </option>
            ))}
          </select>

          {hasRecipe && onLaunchProbe && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onLaunchProbe(meal.recipe_id);
              }}
              className="btn btn-secondary btn-sm"
              aria-label="Start Combustion probe cook"
              title="Start Combustion probe cook with this recipe"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', color: '#f59e0b' }}
            >
              <Activity size={14} />
              <span>Probe</span>
            </button>
          )}
          {hasRecipe && (
            <button
              onClick={() => onSelectRecipe(meal.recipe_id)}
              className="btn btn-secondary btn-sm"
              style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}
            >
              <span>View Recipe</span>
              <ArrowRight size={14} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            title="Cycle batch multiplier (1x / 2x / 3x) for shopping list"
            onClick={(e) => {
              e.stopPropagation();
              cycleMultiplier(meal.recipe_id);
            }}
            style={{ fontSize: '0.75rem', padding: '0.2rem 0.45rem', color: (batchMultipliers[meal.recipe_id] || 1) > 1 ? 'var(--accent)' : 'var(--text-muted)', fontWeight: 700 }}
          >
            {batchMultipliers[meal.recipe_id] || 1}×
          </button>
          <button
            onClick={() => handleRemove(meal.recipe_id)}
            className="btn btn-ghost btn-sm"
            style={{ color: 'var(--text-muted)' }}
            title="Remove from meal plan"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
        Loading meal plan...
      </div>
    );
  }

  const unassignedMeals = meals.filter(
    (m) =>
      !m.day_of_week ||
      !DAYS_OF_WEEK.some((d) => d.toLowerCase() === m.day_of_week?.toLowerCase())
  );

  const renderDropZone = (
    zoneKey: string,
    label: string,
    zoneMeals: MealPlanItem[],
    emptyHint: string
  ) => {
    const isOver = dragOverZone === zoneKey;
    const zoneId = `meal-day-${zoneKey.toLowerCase()}`;

    return (
      <section
        key={zoneKey}
        id={zoneId}
        data-day={zoneKey}
        className={`meal-day-zone ${isOver ? 'drag-over' : ''}`}
        onDragEnter={(e) => {
          e.preventDefault();
          setDragOverZone(zoneKey);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'move';
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDragOverZone(null);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          const recipeId =
            e.dataTransfer?.getData('text/plain') ||
            draggedRecipeIdRef.current ||
            pointerDragRef.current?.recipeId;
          draggedRecipeIdRef.current = null;
          pointerDragRef.current = null;
          setDragOverZone(null);
          if (recipeId) {
            handleAssignDay(recipeId, zoneKey === 'Unassigned' ? null : zoneKey);
          }
        }}
        onMouseUp={() => {
          if (
            !draggedRecipeIdRef.current &&
            pointerDragRef.current &&
            pointerDragRef.current.originDay.toLowerCase() !== zoneKey.toLowerCase()
          ) {
            const { recipeId } = pointerDragRef.current;
            pointerDragRef.current = null;
            draggedRecipeIdRef.current = null;
            setDragOverZone(null);
            handleAssignDay(recipeId, zoneKey === 'Unassigned' ? null : zoneKey);
          }
        }}
        style={{
          padding: '1rem 1.15rem',
          borderRadius: 'var(--radius-lg)',
          border: isOver ? '2px dashed var(--accent)' : '1px solid var(--border)',
          background: isOver ? 'var(--accent-subtle)' : 'var(--bg-secondary)',
          transition: 'border-color 0.15s ease, background 0.15s ease',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '0.65rem',
          }}
        >
          <h2
            style={{
              fontSize: '0.95rem',
              fontWeight: 700,
              color: zoneKey === 'Unassigned' ? 'var(--accent)' : 'var(--text-primary)',
              margin: 0,
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
            }}
          >
            <span>{label}</span>
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            {(() => {
              const recipeMap = new Map(availableRecipes.map((r) => [r.id, r]));
              let dayKcal = 0;
              let dayProt = 0;
              let hasNut = false;
              for (const m of zoneMeals) {
                const n = recipeMap.get(m.recipe_id)?.nutrition;
                if (n?.calories != null && Number.isFinite(n.calories)) {
                  dayKcal += n.calories;
                  hasNut = true;
                }
                if (n?.protein_g != null && Number.isFinite(n.protein_g)) {
                  dayProt += n.protein_g;
                }
              }
              if (!hasNut || zoneKey === 'Unassigned') return null;
              return (
                <span
                  className="badge"
                  style={{ fontSize: '0.68rem', padding: '0.12rem 0.45rem', background: 'rgba(245,158,11,0.14)', color: '#f59e0b', fontVariantNumeric: 'tabular-nums' }}
                  title="Total per-serving nutrition for meals on this day"
                >
                  {Math.round(dayKcal)} kcal{dayProt > 0 ? ` · ${Math.round(dayProt)}g P` : ''}
                </span>
              );
            })()}
            <span
              className="badge"
              style={{
                fontSize: '0.75rem',
                padding: '0.15rem 0.5rem',
              }}
            >
              {zoneMeals.length}
            </span>
          </div>
        </div>

        {zoneMeals.length === 0 ? (
          <div
            className="meal-day-empty"
            style={{
              padding: '0.65rem 0.75rem',
              borderRadius: 'var(--radius-md)',
              border: '1px dashed var(--border)',
              color: 'var(--text-muted)',
              fontSize: '0.85rem',
              textAlign: 'center',
            }}
          >
            {emptyHint}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {zoneMeals.map((meal) => renderMealCard(meal))}
          </div>
        )}
      </section>
    );
  };

  return (
    <div style={{ maxWidth: 920, margin: '0 auto', animation: 'fadeIn 0.2s ease-out' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '1.5rem',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800 }}>Weekly Meal Plan</h1>
          <button
            type="button"
            className="btn btn-secondary btn-sm no-print"
            onClick={() => setShowHousehold((v) => !v)}
            style={{ marginLeft: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
          >
            <Users size={14} /> {household ? household.name : 'Household'}
          </button>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            {meals.length} {meals.length === 1 ? 'meal' : 'meals'} scheduled — drag meals from
            Unassigned onto any day of the week
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            id="meal-plan-suggest-btn"
            onClick={handleSuggestWeek}
            disabled={suggesting}
            className="btn btn-secondary btn-sm no-print"
            title="Auto-fill empty days with favorites and least-recently-cooked recipes (excludes desserts)"
          >
            <Plus size={15} />
            <span>{suggesting ? 'Suggesting...' : 'Suggest Week'}</span>
          </button>
          {meals.length > 0 && (
            <>
              <button
                type="button"
                id="meal-plan-shop-unchecked-btn"
                onClick={handleShopUnchecked}
                disabled={syncing || !meals.some((m) => !m.checked && !m.recipe_id.startsWith('manual:'))}
                className="btn btn-primary btn-sm"
                style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}
                title="Add ingredients only for meals you haven't marked as made yet"
              >
                <ShoppingCart size={15} />
                <span>{syncing ? 'Adding...' : 'Shop Unchecked'}</span>
              </button>
              <button
                onClick={handleSyncToShoppingList}
                disabled={syncing}
                className="btn btn-secondary btn-sm"
                style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}
                title="Add ingredients for all scheduled meals"
              >
                <ShoppingCart size={15} />
                <span>Shop All</span>
              </button>
              {meals.some((m) => m.checked) && (
                <button
                  type="button"
                  id="meal-plan-clear-done-btn"
                  onClick={handleClearCompleted}
                  className="btn btn-secondary btn-sm no-print"
                >
                  Clear Done ({meals.filter((m) => m.checked).length})
                </button>
              )}
              <button onClick={handleClear} className="btn btn-danger btn-sm">
                <Trash2 size={15} />
                <span>Clear</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Weekly Nutrition Summary Bar */}
      {(() => {
        const recipeMap = new Map(availableRecipes.map((r) => [r.id, r]));
        let kcal = 0;
        let prot = 0;
        let carbs = 0;
        let fat = 0;
        let count = 0;
        for (const m of meals) {
          const n = recipeMap.get(m.recipe_id)?.nutrition;
          if (!n) continue;
          if (n.calories != null && Number.isFinite(n.calories)) {
            kcal += n.calories;
            count += 1;
          }
          if (n.protein_g != null && Number.isFinite(n.protein_g)) prot += n.protein_g;
          if (n.carbs_g != null && Number.isFinite(n.carbs_g)) carbs += n.carbs_g;
          if (n.fat_g != null && Number.isFinite(n.fat_g)) fat += n.fat_g;
        }
        if (count === 0) return null;
        return (
          <div
            id="meal-plan-nutrition-bar"
            className="card no-print"
            style={{
              padding: '0.6rem 1rem',
              marginBottom: '1rem',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '0.5rem 1.2rem',
              alignItems: 'center',
              fontSize: '0.8rem',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <strong style={{ color: '#f59e0b' }}>Weekly Nutrition ({count} meals):</strong>
            <span>Avg <strong>{Math.round(kcal / count)} kcal</strong> / meal</span>
            <span>Total <strong>{Math.round(kcal)} kcal</strong></span>
            <span>Protein <strong>{Math.round(prot)}g</strong></span>
            <span>Carbs <strong>{Math.round(carbs)}g</strong></span>
            <span>Fat <strong>{Math.round(fat)}g</strong></span>
          </div>
        );
      })()}

      {showHousehold && (
        <div className="card no-print" style={{ padding: '1rem 1.25rem', marginBottom: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
            <strong style={{ fontSize: '0.92rem' }}>Shared Household (Meal Plan &amp; Shopping List)</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowHousehold(false)}>Close</button>
          </div>
          {hhError && (
            <div style={{ color: 'var(--danger)', fontSize: '0.84rem', marginBottom: '0.5rem' }}>{hhError}</div>
          )}
          {household ? (
            <div style={{ display: 'grid', gap: '0.45rem', fontSize: '0.86rem' }}>
              <div>
                Household: <strong>{household.name}</strong> &middot; Invite Code:{' '}
                <code style={{ padding: '0.15rem 0.45rem', background: 'var(--bg-input)', borderRadius: '6px' }}>
                  {household.invite_code}
                </code>
              </div>
              <div style={{ color: 'var(--text-secondary)' }}>
                Members: {(household.members || []).map((m: any) => m.email).join(', ')}
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={async () => {
                    await api.leaveHousehold();
                    setHousehold(null);
                    loadMeals();
                  }}
                >
                  Leave Household
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setHhError(null);
                  try {
                    const res = await api.createHousehold(hhName || 'My Household');
                    setHousehold(res.household);
                    setHhName('');
                    loadMeals();
                  } catch (err: any) {
                    setHhError(err.message || 'Failed to create household');
                  }
                }}
                style={{ display: 'flex', gap: '0.4rem' }}
              >
                <input className="input" placeholder="Household name" value={hhName} onChange={(e) => setHhName(e.target.value)} style={{ width: '160px' }} />
                <button type="submit" className="btn btn-primary btn-sm">Create</button>
              </form>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setHhError(null);
                  try {
                    const res = await api.joinHousehold(hhCode);
                    setHousehold(res.household);
                    setHhCode('');
                    loadMeals();
                  } catch (err: any) {
                    setHhError(err.message || 'Invalid invite code');
                  }
                }}
                style={{ display: 'flex', gap: '0.4rem' }}
              >
                <input className="input" placeholder="Invite code" value={hhCode} onChange={(e) => setHhCode(e.target.value)} style={{ width: '140px' }} />
                <button type="submit" className="btn btn-secondary btn-sm">Join</button>
              </form>
            </div>
          )}
        </div>
      )}

      {/* Manual entry input with autocomplete suggestions */}
      <div style={{ position: 'relative', marginBottom: '1.25rem' }}>
        <form onSubmit={handleAddManualMeal} style={{ display: 'flex', gap: '0.5rem' }}>
          <input
            id="manual-meal-input"
            type="text"
            value={manualMealInput}
            onChange={handleManualMealChange}
            placeholder="Add a recipe or custom meal (added to Unassigned)..."
            className="input"
            style={{ flex: 1, padding: '0.55rem 0.85rem', fontSize: '0.95rem' }}
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.3rem',
              padding: '0.55rem 1rem',
            }}
          >
            <Plus size={16} />
            <span>Add</span>
          </button>
        </form>

        {suggestions.length > 0 && (
          <div
            id="manual-meal-suggestions"
            style={{
              position: 'absolute',
              top: 'calc(100% + 4px)',
              left: 0,
              right: 0,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-lg)',
              zIndex: 1000,
              maxHeight: '200px',
              overflowY: 'auto',
            }}
          >
            {suggestions.map((s) => (
              <div
                key={s.id}
                onClick={() => handleSelectSuggestion(s)}
                style={{
                  padding: '0.55rem 0.9rem',
                  cursor: 'pointer',
                  fontSize: '0.9rem',
                  borderBottom: '1px solid var(--border-color)',
                  transition: 'background 0.15s ease',
                }}
              >
                {s.title}
              </div>
            ))}
          </div>
        )}
      </div>

      {meals.length === 0 && (
        <div
          className="card"
          style={{
            padding: '2.25rem',
            textAlign: 'center',
            color: 'var(--text-muted)',
            marginBottom: '1.25rem',
          }}
        >
          <Calendar
            size={44}
            strokeWidth={1}
            style={{ marginBottom: '0.75rem', color: 'var(--text-muted)' }}
          />
          <h3
            style={{
              fontSize: '1.1rem',
              fontWeight: 600,
              color: 'var(--text-primary)',
              marginBottom: '0.4rem',
            }}
          >
            No meals planned yet
          </h3>
          <p style={{ fontSize: '0.9rem', margin: 0 }}>
            Add recipes above or from the recipe list — new meals start in Unassigned and can be
            dragged onto any day of the week.
          </p>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {renderDropZone(
          'Unassigned',
          'Unassigned Meals',
          unassignedMeals,
          'Added meals appear here first — drag them to a day below'
        )}

        <div
          id="meal-plan-days-grid"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.85rem',
          }}
        >
          {(weekStartsOn === 'sunday'
            ? (['Sunday', ...DAYS_OF_WEEK.slice(0, 6)] as const)
            : DAYS_OF_WEEK
          ).map((day) => {
            const dayMeals = meals.filter(
              (m) => m.day_of_week?.toLowerCase() === day.toLowerCase()
            );
            return renderDropZone(day, day, dayMeals, `Drop meals here for ${day}`);
          })}
        </div>
      </div>

      {/* Recently Made Cook History Timeline */}
      <section
        id="recent-cooks-section"
        style={{
          marginTop: '1.5rem',
          padding: '1rem 1.15rem',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border)',
          background: 'var(--bg-secondary)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer',
          }}
          onClick={() => setShowRecentCooks((v) => !v)}
        >
          <h2
            style={{
              fontSize: '0.95rem',
              fontWeight: 700,
              margin: 0,
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
            }}
          >
            <Clock size={16} />
            <span>Recently Made</span>
            <span className="badge" style={{ fontSize: '0.72rem' }}>
              {recentCooks.length}
            </span>
          </h2>
          <button type="button" className="btn btn-ghost btn-sm">
            {showRecentCooks ? 'Hide' : 'Show'}
          </button>
        </div>

        {showRecentCooks && (
          <div style={{ marginTop: '0.85rem', display: 'grid', gap: '0.6rem' }}>
            {recentCooks.length === 0 ? (
              <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                No cook logs yet. Mark a planned meal as made or log a cook on any recipe!
              </div>
            ) : (
              recentCooks.map((entry) => (
                <div
                  key={entry.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    padding: '0.65rem 0.85rem',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border)',
                    background: 'var(--bg-primary)',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => onSelectRecipe(entry.recipe_id)}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          color: 'var(--text-primary)',
                          fontWeight: 600,
                          fontSize: '0.9rem',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        {entry.recipe_title}
                      </button>
                      {entry.rating != null && entry.rating > 0 && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.15rem', color: '#f59e0b', fontSize: '0.8rem', fontWeight: 600 }}>
                          <Star size={12} fill="#f59e0b" />
                          {entry.rating}/5
                        </span>
                      )}
                    </div>
                    {entry.note && (
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                        {entry.note}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                    <input
                      type="date"
                      className="input"
                      aria-label={`Date made for ${entry.recipe_title}`}
                      title="Change date made"
                      value={epochToDateInput(entry.made_at)}
                      onChange={(e) => handleUpdateCookDate(entry, e.target.value)}
                      style={{
                        padding: '0.18rem 0.4rem',
                        fontSize: '0.78rem',
                        minHeight: 28,
                        width: 'auto',
                      }}
                    />
                    <button
                      type="button"
                      title="Delete from recently made"
                      aria-label={`Delete ${entry.recipe_title} from recently made`}
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--danger)', padding: '0.25rem' }}
                      onClick={async () => {
                        try {
                          await api.deleteCookLog(entry.recipe_id, entry.id);
                          setRecentCooks((prev) => prev.filter((x) => x.id !== entry.id));
                        } catch (err) {
                          console.error('Failed to delete cook log entry', err);
                        }
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* Make Again Suggestions (4-5★ not made in > 30 days) */}
      {(() => {
        const thirtyDaysAgo = Math.floor(Date.now() / 1000) - 30 * 86400;
        const plannedIds = new Set(meals.map((m) => m.recipe_id));
        const candidates = availableRecipes
          .filter(
            (r) =>
              !plannedIds.has(r.id) &&
              !isDessertRecipe(r) &&
              (r.avg_rating ?? 0) >= 4 &&
              (r.last_made_at ?? 0) > 0 &&
              (r.last_made_at ?? 0) < thirtyDaysAgo
          )
          .sort((a, b) => (b.avg_rating ?? 0) - (a.avg_rating ?? 0) || (a.last_made_at ?? 0) - (b.last_made_at ?? 0))
          .slice(0, 4);
        if (candidates.length === 0) return null;
        return (
          <section id="make-again-section" className="card" style={{ padding: '1.25rem 1.5rem', marginTop: '1.25rem' }}>
            <h2 style={{ margin: '0 0 0.75rem', fontSize: '1.1rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Star size={18} style={{ color: '#f59e0b' }} />
              Make Again Suggestions
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '0.6rem' }}>
              {candidates.map((r) => (
                <div
                  key={r.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.55rem 0.75rem',
                    background: 'var(--bg-input)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <button
                      type="button"
                      onClick={() => onSelectRecipe(r.id)}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--text-primary)',
                        fontWeight: 600,
                        fontSize: '0.86rem',
                        cursor: 'pointer',
                        padding: 0,
                        textAlign: 'left',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        maxWidth: '100%',
                        display: 'block',
                      }}
                    >
                      {r.title}
                    </button>
                    <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                      {r.avg_rating?.toFixed(1)}★ · {Math.floor((Date.now() / 1000 - (r.last_made_at || 0)) / 86400)}d ago
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem', flexShrink: 0 }}
                    onClick={async () => {
                      await api.addToMealPlan(r.id);
                      await loadMeals();
                    }}
                  >
                    <Plus size={12} /> Plan
                  </button>
                </div>
              ))}
            </div>
          </section>
        );
      })()}

      {/* Cook Insights moved to dedicated /history page */}
      <div
        id="cook-stats-section"
        className="card no-print"
        style={{
          padding: '0.75rem 1.1rem',
          marginTop: '1.25rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.5rem',
          fontSize: '0.84rem',
          color: 'var(--text-secondary)',
        }}
      >
        <span>
          <Star size={14} style={{ color: 'var(--accent)', verticalAlign: '-2px', marginRight: 6 }} />
          Full Cook Stats, Streaks &amp; Nutrition Insights now live on the <strong>Cooking History</strong> page.
        </span>
      </div>
    </div>
  );
};
