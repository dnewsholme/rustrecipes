import { api } from '../api';
import type { MealPlanItem, Recipe, RecipeInput, ShoppingListItem } from '../types';

export const OFFLINE_RECIPES_KEY = 'rustrecipes_offline_recipes_v1';
export const OFFLINE_RECIPE_DETAIL_PREFIX = 'rustrecipes_offline_recipe_detail_v1:';
export const OFFLINE_MEAL_PLAN_KEY = 'rustrecipes_offline_meal_plan_v1';
export const OFFLINE_SHOPPING_LIST_KEY = 'rustrecipes_offline_shopping_list_v1';
export const OFFLINE_SYNC_QUEUE_KEY = 'rustrecipes_offline_sync_queue_v1';
export const OFFLINE_SYNC_EVENT = 'rustrecipes-sync-changed';
const MAX_RETRIES = 3;

let currentOfflineUserId: string | null = null;

export function setCurrentOfflineUserId(userId: string | null): void {
  currentOfflineUserId = userId || null;
}

export function getCurrentOfflineUserId(): string | null {
  return currentOfflineUserId;
}

/**
 * Clears user-scoped SW caches and localStorage keys on logout or user switch.
 */
export async function clearOfflineStorage(): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      const keysToRemove: string[] = [
        'rustrecipes_offline_shopping_queue',
        'recent_recipes',
        'rr_last_recipe_shortcut',
        'user_prefs_v1',
      ];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('rustrecipes_offline_')) {
          keysToRemove.push(k);
        }
      }
      for (const k of new Set(keysToRemove)) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore storage errors
  }
  emitSyncChanged(0);

  try {
    if (typeof caches !== 'undefined') {
      await Promise.all([
        caches.delete('rustrecipes-data-v1'),
        caches.delete('rustrecipes-shared-csv'),
      ]);
    }
  } catch {
    // ignore cache errors
  }
}

export type OfflineSyncAction =
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'recipe_create'; tempId: string; input: RecipeInput }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'recipe_update'; recipeId: string; input: RecipeInput }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'recipe_delete'; recipeId: string }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'recipe_favorite'; recipeId: string }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'recipe_notes'; recipeId: string; notes: string }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'meal_plan_add'; recipeIds: string[] }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'meal_plan_toggle'; recipeId: string }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'meal_plan_assign'; recipeId: string; dayOfWeek: string | null }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'meal_plan_remove'; recipeId: string }
  | { id: string; ts: number; retries: number; userId?: string | null; type: 'meal_plan_clear' };

export type OfflineSyncActionInput =
  | { type: 'recipe_create'; tempId: string; input: RecipeInput }
  | { type: 'recipe_update'; recipeId: string; input: RecipeInput }
  | { type: 'recipe_delete'; recipeId: string }
  | { type: 'recipe_favorite'; recipeId: string }
  | { type: 'recipe_notes'; recipeId: string; notes: string }
  | { type: 'meal_plan_add'; recipeIds: string[] }
  | { type: 'meal_plan_toggle'; recipeId: string }
  | { type: 'meal_plan_assign'; recipeId: string; dayOfWeek: string | null }
  | { type: 'meal_plan_remove'; recipeId: string }
  | { type: 'meal_plan_clear' };

export interface SyncExecutor {
  createRecipe: (input: RecipeInput) => Promise<{ id: string }>;
  updateRecipe: (id: string, input: RecipeInput) => Promise<unknown>;
  deleteRecipe: (id: string) => Promise<unknown>;
  toggleFavorite: (id: string) => Promise<unknown>;
  saveRecipeNotes: (id: string, notes: string) => Promise<unknown>;
  addToMealPlan: (recipeIds: string[]) => Promise<unknown>;
  toggleMealPlan: (recipeId: string) => Promise<unknown>;
  assignMealPlanDay: (recipeId: string, dayOfWeek: string | null) => Promise<unknown>;
  removeFromMealPlan: (recipeId: string) => Promise<unknown>;
  clearMealPlan: () => Promise<unknown>;
}

const defaultExecutor: SyncExecutor = {
  createRecipe: (input) => api.createRecipe(input),
  updateRecipe: (id, input) => api.updateRecipe(id, input),
  deleteRecipe: (id) => api.deleteRecipe(id),
  toggleFavorite: (id) => api.toggleFavorite(id),
  saveRecipeNotes: (id, notes) => api.saveRecipeNotes(id, notes),
  addToMealPlan: (recipeIds) => api.addToMealPlan(recipeIds),
  toggleMealPlan: (recipeId) => api.toggleMealPlan(recipeId),
  assignMealPlanDay: (recipeId, dayOfWeek) => api.assignMealPlanDay(recipeId, dayOfWeek),
  removeFromMealPlan: (recipeId) => api.removeFromMealPlan(recipeId),
  clearMealPlan: () => api.clearMealPlan(),
};

let flushInFlight: Promise<{ synced: number; failed: number; remaining: number }> | null = null;

function safeGetItem(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage quota errors
  }
}

function safeRemoveItem(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

function emitSyncChanged(count: number): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(OFFLINE_SYNC_EVENT, { detail: { count } }));
  }
}

export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  const name = (err as { name?: string }).name || '';
  const msg = String((err as { message?: string }).message || err).toLowerCase();
  if (name === 'TypeError' && (msg.includes('fetch') || msg.includes('network') || msg.includes('load failed'))) {
    return true;
  }
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('offline')
  );
}

function isSnapshotForCurrentUser(snapshotUserId: unknown): boolean {
  if (!currentOfflineUserId) return true;
  if (typeof snapshotUserId !== 'string' || !snapshotUserId) return false;
  return snapshotUserId === currentOfflineUserId;
}

export function cacheRecipesList(recipes: Recipe[], total?: number): void {
  const payload = {
    recipes,
    total: typeof total === 'number' ? total : recipes.length,
    updatedAt: Date.now(),
    userId: currentOfflineUserId,
  };
  safeSetItem(OFFLINE_RECIPES_KEY, JSON.stringify(payload));
}

export function getCachedRecipesList(): { recipes: Recipe[]; total: number; updatedAt: number } | null {
  const raw = safeGetItem(OFFLINE_RECIPES_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.recipes)) return null;
    if (!isSnapshotForCurrentUser(parsed.userId)) return null;
    return {
      recipes: parsed.recipes as Recipe[],
      total: typeof parsed.total === 'number' ? parsed.total : parsed.recipes.length,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

export function cacheRecipeDetail(recipe: Recipe): void {
  if (!recipe?.id) return;
  safeSetItem(
    `${OFFLINE_RECIPE_DETAIL_PREFIX}${recipe.id}`,
    JSON.stringify({ recipe, updatedAt: Date.now(), userId: currentOfflineUserId })
  );
}

export function getCachedRecipeDetail(id: string): { recipe: Recipe; updatedAt: number } | null {
  if (!id) return null;
  const raw = safeGetItem(`${OFFLINE_RECIPE_DETAIL_PREFIX}${id}`);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.recipe?.id && isSnapshotForCurrentUser(parsed.userId)) {
        return {
          recipe: parsed.recipe as Recipe,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
        };
      }
    } catch {
      // fall through to list cache
    }
  }
  const list = getCachedRecipesList();
  const match = list?.recipes.find((r) => r.id === id);
  if (match) {
    return { recipe: match, updatedAt: list?.updatedAt || 0 };
  }
  return null;
}

export function removeCachedRecipe(id: string): void {
  safeRemoveItem(`${OFFLINE_RECIPE_DETAIL_PREFIX}${id}`);
  const list = getCachedRecipesList();
  if (list) {
    const next = list.recipes.filter((r) => r.id !== id);
    cacheRecipesList(next, Math.max(0, list.total - 1));
  }
}

export function upsertCachedRecipe(recipe: Recipe): void {
  cacheRecipeDetail(recipe);
  const list = getCachedRecipesList();
  if (list) {
    const exists = list.recipes.some((r) => r.id === recipe.id);
    const next = exists
      ? list.recipes.map((r) => (r.id === recipe.id ? recipe : r))
      : [recipe, ...list.recipes];
    cacheRecipesList(next, exists ? list.total : list.total + 1);
  }
}

export function cacheMealPlan(meals: MealPlanItem[]): void {
  safeSetItem(
    OFFLINE_MEAL_PLAN_KEY,
    JSON.stringify({ meals, updatedAt: Date.now(), userId: currentOfflineUserId })
  );
}

export function getCachedMealPlan(): { meals: MealPlanItem[]; updatedAt: number } | null {
  const raw = safeGetItem(OFFLINE_MEAL_PLAN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.meals)) return null;
    if (!isSnapshotForCurrentUser(parsed.userId)) return null;
    return {
      meals: parsed.meals as MealPlanItem[],
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

export function cacheShoppingList(items: ShoppingListItem[]): void {
  safeSetItem(
    OFFLINE_SHOPPING_LIST_KEY,
    JSON.stringify({ items, updatedAt: Date.now(), userId: currentOfflineUserId })
  );
}

export function getCachedShoppingList(): { items: ShoppingListItem[]; updatedAt: number } | null {
  const raw = safeGetItem(OFFLINE_SHOPPING_LIST_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    if (!isSnapshotForCurrentUser(parsed.userId)) return null;
    return {
      items: parsed.items as ShoppingListItem[],
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

export function buildOfflineRecipe(tempId: string, input: RecipeInput, ownerId = ''): Recipe {
  return {
    id: tempId,
    title: input.title,
    description: input.description ?? null,
    image: input.image ?? null,
    source_url: input.source_url ?? null,
    tags: input.tags || [],
    servings: input.servings ?? null,
    prep_time: input.prep_time ?? null,
    cook_time: input.cook_time ?? null,
    ingredients: input.ingredients || [],
    structured_ingredients: (input.ingredients || []).map((raw, idx) => ({
      raw_text: raw,
      name: raw,
      is_header: raw.trim().startsWith('#'),
      sort_order: idx,
    })),
    steps: [],
    markdown: input.markdown || '',
    combustion_csv: input.combustion_csv ?? null,
    video_url: input.video_url ?? null,
    favorite: false,
    is_public: Boolean(input.is_public),
    owner_id: ownerId,
    is_owner: true,
    nutrition: input.nutrition ?? null,
    desired_cook_temp_c: input.desired_cook_temp_c ?? null,
    pull_temp_c: input.pull_temp_c ?? null,
  };
}

export function getPendingSyncQueue(): OfflineSyncAction[] {
  const raw = safeGetItem(OFFLINE_SYNC_QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineSyncAction[]) : [];
  } catch {
    return [];
  }
}

function saveSyncQueue(queue: OfflineSyncAction[]): void {
  if (queue.length === 0) {
    safeRemoveItem(OFFLINE_SYNC_QUEUE_KEY);
  } else {
    safeSetItem(OFFLINE_SYNC_QUEUE_KEY, JSON.stringify(queue));
  }
  emitSyncChanged(queue.length);
}

export function getPendingSyncCount(): number {
  return getPendingSyncQueue().length;
}

export function clearSyncQueue(): void {
  saveSyncQueue([]);
}

export function removeSyncAction(id: string): void {
  const next = getPendingSyncQueue().filter((a) => a.id !== id);
  saveSyncQueue(next);
}

export function describeSyncAction(action: OfflineSyncAction): string {
  switch (action.type) {
    case 'recipe_create':
      return `Create recipe: ${action.input.title || 'Untitled'}`;
    case 'recipe_update':
      return `Update recipe: ${action.input.title || action.recipeId}`;
    case 'recipe_delete':
      return `Delete recipe (${action.recipeId})`;
    case 'recipe_favorite':
      return `Toggle favorite (${action.recipeId})`;
    case 'recipe_notes':
      return `Save notes (${action.recipeId})`;
    case 'meal_plan_add':
      return `Add ${action.recipeIds.length} meal${action.recipeIds.length === 1 ? '' : 's'} to plan`;
    case 'meal_plan_toggle':
      return `Toggle meal done (${action.recipeId})`;
    case 'meal_plan_assign':
      return `Assign meal to ${action.dayOfWeek || 'Unassigned'} (${action.recipeId})`;
    case 'meal_plan_remove':
      return `Remove meal from plan (${action.recipeId})`;
    case 'meal_plan_clear':
      return 'Clear meal plan';
  }
}

export function enqueueSyncAction(actionInput: OfflineSyncActionInput): OfflineSyncAction {
  const action = {
    ...actionInput,
    id: `sync_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
    retries: 0,
    userId: currentOfflineUserId,
  } as OfflineSyncAction;

  let queue = getPendingSyncQueue();
  if (action.type === 'meal_plan_clear') {
    queue = queue.filter((a) => !a.type.startsWith('meal_plan_'));
  } else if (action.type === 'recipe_notes') {
    queue = queue.filter((a) => !(a.type === 'recipe_notes' && a.recipeId === action.recipeId));
  }

  queue.push(action);
  saveSyncQueue(queue);
  return action;
}

function remapId(id: string, idMap: Map<string, string>): string {
  return idMap.get(id) || id;
}

async function runAction(
  action: OfflineSyncAction,
  executor: SyncExecutor,
  idMap: Map<string, string>
): Promise<void> {
  switch (action.type) {
    case 'recipe_create': {
      const created = await executor.createRecipe(action.input);
      if (created?.id && action.tempId) {
        idMap.set(action.tempId, created.id);
        removeCachedRecipe(action.tempId);
      }
      return;
    }
    case 'recipe_update':
      await executor.updateRecipe(remapId(action.recipeId, idMap), action.input);
      return;
    case 'recipe_delete':
      await executor.deleteRecipe(remapId(action.recipeId, idMap));
      return;
    case 'recipe_favorite':
      await executor.toggleFavorite(remapId(action.recipeId, idMap));
      return;
    case 'recipe_notes':
      await executor.saveRecipeNotes(remapId(action.recipeId, idMap), action.notes);
      return;
    case 'meal_plan_add':
      await executor.addToMealPlan(action.recipeIds.map((id) => remapId(id, idMap)));
      return;
    case 'meal_plan_toggle':
      await executor.toggleMealPlan(remapId(action.recipeId, idMap));
      return;
    case 'meal_plan_assign':
      await executor.assignMealPlanDay(remapId(action.recipeId, idMap), action.dayOfWeek);
      return;
    case 'meal_plan_remove':
      await executor.removeFromMealPlan(remapId(action.recipeId, idMap));
      return;
    case 'meal_plan_clear':
      await executor.clearMealPlan();
      return;
  }
}

export async function flushOfflineSyncQueue(
  executor: SyncExecutor = defaultExecutor
): Promise<{ synced: number; failed: number; remaining: number }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { synced: 0, failed: 0, remaining: getPendingSyncCount() };
  }
  if (flushInFlight) {
    return flushInFlight;
  }

  flushInFlight = (async () => {
    const queue = getPendingSyncQueue();
    if (queue.length === 0) {
      return { synced: 0, failed: 0, remaining: 0 };
    }

    let synced = 0;
    let failed = 0;
    const remaining: OfflineSyncAction[] = [];
    const idMap = new Map<string, string>();

    for (let i = 0; i < queue.length; i++) {
      const action = queue[i];
      // Discard queued mutations whose userId does not match the currently logged-in user
      if (!currentOfflineUserId || !action.userId || action.userId !== currentOfflineUserId) {
        continue;
      }
      try {
        await runAction(action, executor, idMap);
        synced += 1;
      } catch (err) {
        if (isNetworkError(err)) {
          // Stop replaying to preserve FIFO order once network drops again
          remaining.push(action, ...queue.slice(i + 1));
          break;
        }
        const nextRetries = (action.retries || 0) + 1;
        if (nextRetries >= MAX_RETRIES) {
          failed += 1;
        } else {
          remaining.push({ ...action, retries: nextRetries });
        }
      }
    }

    saveSyncQueue(remaining);
    return { synced, failed, remaining: remaining.length };
  })();

  try {
    return await flushInFlight;
  } finally {
    flushInFlight = null;
  }
}
