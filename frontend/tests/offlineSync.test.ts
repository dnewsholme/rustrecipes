import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

// Minimal in-memory localStorage & window/navigator shims for Node test runner
const store = new Map<string, string>();
let isOnline = true;
const emittedEvents: Array<{ type: string; count?: number }> = [];

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  },
});

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    get onLine() {
      return isOnline;
    },
  },
});

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    location: { pathname: '/' },
    dispatchEvent: (e: Event & { detail?: { count?: number } }) => {
      emittedEvents.push({ type: e.type, count: e.detail?.count });
      return true;
    },
  },
});

const {
  buildOfflineRecipe,
  cacheMealPlan,
  cacheRecipeDetail,
  cacheRecipesList,
  clearSyncQueue,
  describeSyncAction,
  enqueueSyncAction,
  flushOfflineSyncQueue,
  getCachedMealPlan,
  getCachedRecipeDetail,
  getCachedRecipesList,
  getPendingSyncCount,
  getPendingSyncQueue,
  isNetworkError,
  removeCachedRecipe,
  removeSyncAction,
} = await import('../src/utils/offlineSync.ts');

function makeExecutor(overrides: Record<string, (...args: any[]) => Promise<any>> = {}) {
  const calls: Array<{ method: string; args: any[] }> = [];
  const noop = (method: string) => async (...args: any[]) => {
    calls.push({ method, args });
    if (overrides[method]) return overrides[method](...args);
    return undefined;
  };
  return {
    calls,
    executor: {
      createRecipe: noop('createRecipe'),
      updateRecipe: noop('updateRecipe'),
      deleteRecipe: noop('deleteRecipe'),
      toggleFavorite: noop('toggleFavorite'),
      saveRecipeNotes: noop('saveRecipeNotes'),
      addToMealPlan: noop('addToMealPlan'),
      toggleMealPlan: noop('toggleMealPlan'),
      assignMealPlanDay: noop('assignMealPlanDay'),
      removeFromMealPlan: noop('removeFromMealPlan'),
      clearMealPlan: noop('clearMealPlan'),
    },
  };
}

beforeEach(() => {
  store.clear();
  isOnline = true;
  emittedEvents.length = 0;
});

test('caches and retrieves recipes list, detail fallback, and meal plan', () => {
  const recipe = buildOfflineRecipe('r1', {
    title: 'Sourdough Loaf',
    tags: ['bread'],
    ingredients: ['500g flour', '350g water'],
    markdown: 'Mix and bake.',
  });
  cacheRecipesList([recipe], 1);
  assert.equal(getCachedRecipesList()?.total, 1);
  assert.equal(getCachedRecipesList()?.recipes[0].title, 'Sourdough Loaf');

  // Detail falls back to list cache before explicit detail cache exists
  assert.equal(getCachedRecipeDetail('r1')?.recipe.title, 'Sourdough Loaf');

  cacheRecipeDetail({ ...recipe, title: 'Country Loaf' });
  assert.equal(getCachedRecipeDetail('r1')?.recipe.title, 'Country Loaf');

  removeCachedRecipe('r1');
  assert.equal(getCachedRecipesList()?.recipes.length, 0);
  assert.equal(getCachedRecipeDetail('r1'), null);

  cacheMealPlan([{ recipe_id: 'r2', title: 'Pasta', checked: false, day_of_week: 'Monday' }]);
  assert.equal(getCachedMealPlan()?.meals[0].day_of_week, 'Monday');
});

test('deduplicates recipe_notes and collapses earlier meal_plan ops on clear', () => {
  enqueueSyncAction({ type: 'recipe_notes', recipeId: 'r1', notes: 'first draft' });
  enqueueSyncAction({ type: 'recipe_notes', recipeId: 'r1', notes: 'final notes' });
  assert.equal(getPendingSyncCount(), 1);
  assert.equal((getPendingSyncQueue()[0] as any).notes, 'final notes');

  enqueueSyncAction({ type: 'meal_plan_add', recipeIds: ['r1'] });
  enqueueSyncAction({ type: 'meal_plan_assign', recipeId: 'r1', dayOfWeek: 'Tuesday' });
  enqueueSyncAction({ type: 'meal_plan_clear' });

  const q = getPendingSyncQueue();
  assert.equal(q.length, 2);
  assert.equal(q[0].type, 'recipe_notes');
  assert.equal(q[1].type, 'meal_plan_clear');
});

test('replays FIFO queue and remaps tempId created offline', async () => {
  const tempId = 'offline-123';
  const input = {
    title: 'Offline Curry',
    tags: ['dinner'],
    ingredients: ['curry paste'],
    markdown: 'Simmer.',
  };
  cacheRecipeDetail(buildOfflineRecipe(tempId, input));
  enqueueSyncAction({ type: 'recipe_create', tempId, input });
  enqueueSyncAction({ type: 'recipe_favorite', recipeId: tempId });
  enqueueSyncAction({ type: 'meal_plan_add', recipeIds: [tempId] });
  enqueueSyncAction({ type: 'meal_plan_assign', recipeId: tempId, dayOfWeek: 'Friday' });

  const { calls, executor } = makeExecutor({
    createRecipe: async () => ({ id: 'server-999' }),
  });

  const res = await flushOfflineSyncQueue(executor);
  assert.deepEqual(res, { synced: 4, failed: 0, remaining: 0 });
  assert.equal(getPendingSyncCount(), 0);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['createRecipe', 'toggleFavorite', 'addToMealPlan', 'assignMealPlanDay']
  );
  assert.equal(calls[1].args[0], 'server-999');
  assert.deepEqual(calls[2].args[0], ['server-999']);
  assert.equal(calls[3].args[0], 'server-999');
  assert.equal(getCachedRecipeDetail(tempId), null);
});

test('stops replay on network error and preserves remaining FIFO order', async () => {
  enqueueSyncAction({ type: 'recipe_favorite', recipeId: 'r1' });
  enqueueSyncAction({ type: 'meal_plan_toggle', recipeId: 'r2' });
  enqueueSyncAction({ type: 'meal_plan_remove', recipeId: 'r3' });

  const { executor } = makeExecutor({
    toggleMealPlan: async () => {
      throw new TypeError('Failed to fetch');
    },
  });

  const res = await flushOfflineSyncQueue(executor);
  assert.deepEqual(res, { synced: 1, failed: 0, remaining: 2 });
  assert.deepEqual(
    getPendingSyncQueue().map((a) => a.type),
    ['meal_plan_toggle', 'meal_plan_remove']
  );
});

test('drops permanently failing action after max retries and detects network errors', async () => {
  isOnline = false;
  assert.equal(isNetworkError(new Error('anything')), true);
  isOnline = true;
  assert.equal(isNetworkError(new TypeError('Failed to fetch')), true);
  assert.equal(isNetworkError(new Error('404 Not Found')), false);

  enqueueSyncAction({ type: 'recipe_delete', recipeId: 'missing' });
  const { executor } = makeExecutor({
    deleteRecipe: async () => {
      throw new Error('404 Not Found');
    },
  });

  assert.equal((await flushOfflineSyncQueue(executor)).remaining, 1);
  assert.equal((await flushOfflineSyncQueue(executor)).remaining, 1);
  const third = await flushOfflineSyncQueue(executor);
  assert.deepEqual(third, { synced: 0, failed: 1, remaining: 0 });
  clearSyncQueue();
  assert.equal(getPendingSyncCount(), 0);
});

test('describes and removes individual sync queue items', () => {
  const a1 = enqueueSyncAction({
    type: 'recipe_create',
    tempId: 'tmp-1',
    input: { title: 'Focaccia', tags: [], ingredients: [], markdown: '' },
  });
  const a2 = enqueueSyncAction({
    type: 'meal_plan_assign',
    recipeId: 'r1',
    dayOfWeek: 'Sunday',
  });
  assert.equal(describeSyncAction(a1), 'Create recipe: Focaccia');
  assert.equal(describeSyncAction(a2), 'Assign meal to Sunday (r1)');
  removeSyncAction(a1.id);
  assert.equal(getPendingSyncCount(), 1);
  assert.equal(getPendingSyncQueue()[0].id, a2.id);
});
