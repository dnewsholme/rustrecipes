import React, { useState, useEffect, lazy, Suspense } from 'react';
import { Header } from './components/Header';
import { RecipeCard } from './components/RecipeCard';
import { LoginModal } from './components/LoginModal';
import { PasskeysModal } from './components/PasskeysModal';
import { ApiTokensModal } from './components/ApiTokensModal';
import { ImportModal } from './components/ImportModal';
import { TimerOverlay } from './components/TimerOverlay';
import { ToastContainer } from './components/Toast';
import { findRecipeAllergens } from './utils/allergens';
import { hydrateLayoutFromPreferences } from './utils/sections';
import {
  flushOfflineShoppingQueue,
  requestTimerNotificationPermission,
  showTimerNotification,
  updateAppBadge,
} from './utils/pwa';
import {
  OFFLINE_SYNC_EVENT,
  cacheMealPlan,
  cacheRecipesList,
  cacheShoppingList,
  clearOfflineStorage,
  clearSyncQueue,
  describeSyncAction,
  enqueueSyncAction,
  flushOfflineSyncQueue,
  getCachedMealPlan,
  getCachedRecipesList,
  getCachedShoppingList,
  getPendingSyncCount,
  getPendingSyncQueue,
  isNetworkError,
  removeCachedRecipe,
  removeSyncAction,
  setCurrentOfflineUserId,
} from './utils/offlineSync';
import {
  base64ToFile,
  cancelNativeTimer,
  consumeNativeBackgroundSyncSnapshot,
  consumePendingSharedFile,
  hasNativeTimerSupport,
  installNativePullToRefreshTouchGuard,
  muteNativeCookAlarm,
  printNativeOrBrowser,
  scheduleNativeTimer,
  setNativePullToRefreshBase,
  setNativeTimerMuted,
  subscribeNativeBridgeEvent,
  syncNativeDynamicShortcuts,
  syncNativeSystemBarTheme,
  triggerNativeHaptic,
} from './utils/nativeBle';

const RecipeDetail = lazy(() =>
  import('./components/RecipeDetail').then((m) => ({ default: m.RecipeDetail }))
);
const RecipeEditor = lazy(() =>
  import('./components/RecipeEditor').then((m) => ({ default: m.RecipeEditor }))
);
const ShoppingListView = lazy(() =>
  import('./components/ShoppingListView').then((m) => ({ default: m.ShoppingListView }))
);
const MealPlanView = lazy(() =>
  import('./components/MealPlanView').then((m) => ({ default: m.MealPlanView }))
);
const CookingTempsView = lazy(() =>
  import('./components/CookingTempsView').then((m) => ({ default: m.CookingTempsView }))
);
const CombustionPageView = lazy(() =>
  import('./components/CombustionPageView').then((m) => ({ default: m.CombustionPageView }))
);
const CookingHistoryView = lazy(() =>
  import('./components/CookingHistoryView').then((m) => ({ default: m.CookingHistoryView }))
);
const ShareCsvModal = lazy(() =>
  import('./components/ShareCsvModal').then((m) => ({ default: m.ShareCsvModal }))
);
const AdminDashboardView = lazy(() =>
  import('./components/AdminDashboardView').then((m) => ({ default: m.AdminDashboardView }))
);
const UserSettingsView = lazy(() =>
  import('./components/UserSettingsView').then((m) => ({ default: m.UserSettingsView }))
);
import type { Recipe, AuthState, ActiveTimer, UserPreferences, RecipeCollection } from './types';
import { DEFAULT_USER_PREFERENCES } from './types';
import { api, getAppBase, resolveMediaUrl } from './api';
import { applyAccentColor, type ThemeId } from './utils/theme';
import {
  Sparkles,
  Star,
  Plus,
  Tag,
  ChevronDown,
  ChevronUp,
  X,
  Search,
  Clock,
  Users,
} from 'lucide-react';

export const App: React.FC = () => {
  const [auth, setAuth] = useState<AuthState>({
    user: null,
    config: {
      app_base: '',
      google_auth_enabled: false,
      oidc_auth_enabled: false,
      oidc_provider_name: '',
    },
  });

  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [totalRecipeCount, setTotalRecipeCount] = useState<number>(0);
  const [featuredSeed] = useState<number>(() => Math.random());
  const [loading, setLoading] = useState(true);
  const [collections, setCollections] = useState<RecipeCollection[]>([]);
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() =>
    localStorage.getItem('recipe_view_mode') === 'list' ? 'list' : 'grid'
  );
  const [activeView, setActiveView] = useState<string>('recipes');
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null);
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null);

  // Filters & Tags
  const [searchQuery, setSearchQuery] = useState('');
  const [isTagsExpanded, setIsTagsExpanded] = useState<boolean>(false);
  const [tagSearch, setTagSearch] = useState('');
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [filterTab, setFilterTab] = useState<'all' | 'favorites' | 'mine' | 'shared'>('all');
  const [hideAllergens, setHideAllergens] = useState(false);
  const [sortOrder, setSortOrder] = useState<'default' | 'recent' | 'rating' | 'least-recent'>('default');
  const [sharedRecipe, setSharedRecipe] = useState<Recipe | null>(null);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const [showPublic, setShowPublic] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(() => getPendingSyncCount());
  const [syncingOffline, setSyncingOffline] = useState<boolean>(false);
  const [syncInspectorOpen, setSyncInspectorOpen] = useState<boolean>(false);
  const [recentIds, setRecentIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('recent_recipes') || '[]');
    } catch {
      return [];
    }
  });

  const showToast = (msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3000);
  };

  // #7 Track recently viewed recipes
  useEffect(() => {
    if (activeView === 'recipe-detail' && selectedRecipeId) {
      setRecentIds((prev) => {
        const next = [selectedRecipeId, ...prev.filter((id) => id !== selectedRecipeId)].slice(0, 5);
        localStorage.setItem('recent_recipes', JSON.stringify(next));
        return next;
      });
    }
  }, [activeView, selectedRecipeId]);

  // Multi-select recipe cards
  const [selectedRecipeIds, setSelectedRecipeIds] = useState<Set<string>>(new Set());
  const [addedToMealsSuccess, setAddedToMealsSuccess] = useState(false);
  const [shoppingPortions, setShoppingPortions] = useState<number>(1);
  const [shoppingUnit, setShoppingUnit] = useState<string>('metric');

  // Modals
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [loginModalTab, setLoginModalTab] = useState<'login' | 'register'>('login');
  const [passkeysModalOpen, setPasskeysModalOpen] = useState(false);
  const [apiTokensModalOpen, setApiTokensModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);

  // #4 Global keyboard shortcuts (/ or Cmd/Ctrl+K to focus search, Esc to clear/close)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !inInput)) {
        const input = document.getElementById('search-input') as HTMLInputElement | null;
        if (input) {
          e.preventDefault();
          input.focus();
          input.select();
        }
      } else if (e.key === 'Escape') {
        if (loginModalOpen) setLoginModalOpen(false);
        else if (passkeysModalOpen) setPasskeysModalOpen(false);
        else if (apiTokensModalOpen) setApiTokensModalOpen(false);
        else if (importModalOpen) setImportModalOpen(false);
        else if (inInput && target?.id === 'search-input') {
          setSearchQuery('');
          (target as HTMLInputElement).blur();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loginModalOpen, passkeysModalOpen, apiTokensModalOpen, importModalOpen]);

  // Counts
  const [shoppingListCount, setShoppingListCount] = useState(0);
  const [mealPlanCount, setMealPlanCount] = useState(0);
  const [mealPlanIds, setMealPlanIds] = useState<Set<string>>(new Set());
  const [mealPlanDayById, setMealPlanDayById] = useState<Record<string, string | null>>({});
  const [combustionInitialRecipeId, setCombustionInitialRecipeId] = useState<string | null>(null);

  // Theme
  const [theme, setTheme] = useState<ThemeId>(() => {
    const saved = localStorage.getItem('theme') as ThemeId | null;
    if (saved && ['dark', 'light', 'botanical', 'nord', 'midnight', 'espresso'].includes(saved)) {
      return saved;
    }
    return 'dark';
  });
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<any>(null);
  const [sharedImportUrl, setSharedImportUrl] = useState('');
  const [sharedImportImage, setSharedImportImage] = useState<File | null>(null);
  const [sharedCsv, setSharedCsv] = useState<{ filename: string; text: string } | null>(null);
  const [pwaUpdateWorker, setPwaUpdateWorker] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e);
    };
    const onInstalled = () => setDeferredInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('share_url') || params.get('share_text') || params.get('url') || '';
    const match = raw.match(/https?:\/\/[^\s]+/);
    if (match) {
      setSharedImportUrl(match[0]);
      setImportModalOpen(true);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (params.get('shared_csv') === '1' && 'caches' in window) {
      window.history.replaceState({}, '', window.location.pathname);
      (async () => {
        try {
          const cache = await caches.open('rustrecipes-shared-csv');
          const keys = await cache.keys();
          const csvReq = keys.find((k) => k.url.endsWith('__shared_csv__'));
          if (!csvReq) return;
          const resp = await cache.match(csvReq);
          if (!resp) return;
          const text = await resp.text();
          const filename = resp.headers.get('X-Shared-Filename') || 'combustion.csv';
          await cache.delete(csvReq);
          setSharedCsv({ filename, text });
        } catch {
          // ignore
        }
      })();
    }
  }, []);
  const [prefs, setPrefs] = useState<UserPreferences>(() => {
    try {
      const cached = JSON.parse(localStorage.getItem('user_prefs_v1') || 'null');
      return cached ? { ...DEFAULT_USER_PREFERENCES, ...cached } : DEFAULT_USER_PREFERENCES;
    } catch {
      return DEFAULT_USER_PREFERENCES;
    }
  });
  const defaultUnit = prefs.default_unit;
  const prevUserIdRef = React.useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const nextUserId = auth.user?.id ?? null;
    if (prevUserIdRef.current !== undefined && prevUserIdRef.current !== nextUserId) {
      void clearOfflineStorage();
      setRecentIds([]);
    }
    prevUserIdRef.current = nextUserId;
    setCurrentOfflineUserId(nextUserId);

    if (auth.user) {
      api.getUserPreferences()
        .then((loaded) => {
          const merged = { ...DEFAULT_USER_PREFERENCES, ...loaded };
          setPrefs(merged);
          localStorage.setItem('user_prefs_v1', JSON.stringify(merged));
          localStorage.setItem('defaultUnit', merged.default_unit);
          localStorage.setItem('wakelock_auto', String(merged.auto_wakelock_cook));
          localStorage.setItem('shopping_group_by_aisle', String(merged.shopping_group_by_aisle));
          localStorage.setItem('timer_sound_enabled', String(merged.timer_sound));
          hydrateLayoutFromPreferences(merged);
          if (merged.default_sort) setSortOrder(merged.default_sort);
          if (merged.default_filter_tab) setFilterTab(merged.default_filter_tab);
        })
        .catch(() => {});
      api.listCollections()
        .then((res) => setCollections(res.collections || []))
        .catch(() => {});
    } else {
      setCollections([]);
      setSelectedCollectionId(null);
    }
  }, [auth.user?.id]);

  // Timers (persisted across page reloads with endAtMs timestamp)
  const TIMERS_STORAGE_KEY = 'rustrecipes_active_timers_v1';
  const [timers, setTimers] = useState<Array<ActiveTimer & { endAtMs?: number | null }>>(() => {
    try {
      const raw = localStorage.getItem(TIMERS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const now = Date.now();
      return parsed
        .filter((t) => t && typeof t.id === 'string' && typeof t.label === 'string')
        .map((t) => {
          const isRunning = Boolean(t.isRunning);
          const endAtMs = typeof t.endAtMs === 'number' ? t.endAtMs : null;
          const remainingSeconds =
            isRunning && endAtMs != null
              ? Math.max(0, Math.ceil((endAtMs - now) / 1000))
              : Math.max(0, Number(t.remainingSeconds) || 0);
          return {
            id: t.id,
            label: t.label,
            totalSeconds: Math.max(1, Number(t.totalSeconds) || remainingSeconds || 1),
            remainingSeconds,
            isRunning: isRunning && remainingSeconds > 0,
            muted: Boolean(t.muted),
            endAtMs: isRunning && remainingSeconds > 0 ? endAtMs : null,
          };
        })
        .filter((t) => t.remainingSeconds > 0);
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      if (timers.length === 0) {
        localStorage.removeItem(TIMERS_STORAGE_KEY);
      } else {
        localStorage.setItem(TIMERS_STORAGE_KEY, JSON.stringify(timers));
      }
    } catch {
      // ignore quota errors
    }
  }, [timers]);

  // Native notification "Cancel" action → remove matching timer
  useEffect(() => {
    const onNativeCancel = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id) setTimers((prev) => prev.filter((t) => t.id !== id));
    };
    window.addEventListener('rr-timer-cancel', onNativeCancel);
    return () => window.removeEventListener('rr-timer-cancel', onNativeCancel);
  }, []);

  // Apply theme to document and sync Android system bars when running in native shell
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
    syncNativeSystemBarTheme(theme);
  }, [theme]);

  // Smart Android pull-to-refresh: enable on browse views, disable on forms / live BLE / modals
  useEffect(() => {
    const browseViews = new Set([
      'recipes',
      'recipe-detail',
      'shopping-list',
      'meal-plan',
      'history',
      'temps',
      'about',
    ]);
    setNativePullToRefreshBase(browseViews.has(activeView));
  }, [activeView]);

  useEffect(() => installNativePullToRefreshTouchGuard(), []);

  // Apply custom site title & accent color when configured in Admin Settings
  useEffect(() => {
    document.title = auth.config?.site_title?.trim() || 'RustRecipes';
    const localAccent = localStorage.getItem('accent_color');
    applyAccentColor(localAccent || auth.config?.site_accent_color || 'amber');
  }, [auth.config?.site_title, auth.config?.site_accent_color]);

  const loadPlannedMeals = async () => {
    try {
      const meals = await api.getMealPlan();
      cacheMealPlan(meals);
      setMealPlanCount(meals.length);
      setMealPlanIds(new Set(meals.map((m) => m.recipe_id)));
      const dayMap: Record<string, string | null> = {};
      for (const m of meals) {
        if (m.recipe_id) dayMap[m.recipe_id] = m.day_of_week || null;
      }
      setMealPlanDayById(dayMap);
      const todayIso = new Date().toISOString().slice(0, 10);
      const todaysMeal = meals.find((m: any) => typeof m.date === 'string' && m.date.startsWith(todayIso) && m.recipe_id);
      if (todaysMeal && /^[A-Za-z0-9_-]+$/.test(String(todaysMeal.recipe_id))) {
        const mealTitle = (todaysMeal as any).recipe_title || (todaysMeal as any).title || 'Meal Plan';
        const recentRaw = localStorage.getItem('rr_last_recipe_shortcut');
        const shortcuts: Array<{ id: string; title: string; path: string; kind?: string }> = [
          { id: 'tonight_meal', title: `Tonight: ${mealTitle}`, path: `/recipe/${todaysMeal.recipe_id}`, kind: 'meal' },
        ];
        if (recentRaw) {
          try {
            const parsed = JSON.parse(recentRaw);
            if (
              parsed?.id &&
              parsed?.title &&
              typeof parsed?.path === 'string' &&
              /^\/recipe\/[A-Za-z0-9_-]+$/.test(parsed.path)
            ) {
              shortcuts.push(parsed);
            }
          } catch {}
        }
        syncNativeDynamicShortcuts(shortcuts);
      }
    } catch (err) {
      if (isNetworkError(err)) {
        const cached = getCachedMealPlan();
        if (cached) {
          setMealPlanCount(cached.meals.length);
          setMealPlanIds(new Set(cached.meals.map((m) => m.recipe_id)));
        }
      }
    }
  };

  // Load Auth, Meal plan, Shopping count
  const refreshAuthAndCounts = async () => {
    try {
      const authData = await api.getAuth();
      setAuth(authData);
    } catch {
      // not logged in
    }

    await loadPlannedMeals();

    try {
      const list = await api.getShoppingList();
      cacheShoppingList(list);
      setShoppingListCount(list.filter((i) => !i.checked).length);
    } catch {
      const cached = getCachedShoppingList();
      if (cached) {
        setShoppingListCount(cached.items.filter((i) => !i.checked).length);
      }
    }
  };

  useEffect(() => {
    refreshAuthAndCounts();
  }, []);

  // Handle URL path routing on mount and popstate
  useEffect(() => {
    const handleLocation = () => {
      const appBase = getAppBase();
      let path = window.location.pathname;
      if (appBase && path.startsWith(appBase)) {
        path = path.slice(appBase.length);
      }
      if (!path.startsWith('/')) {
        path = '/' + path;
      }

      if (path.startsWith('/share/')) {
        const token = path.replace('/share/', '').replace(/\/+$/, '');
        if (token) {
          setSelectedRecipeId(null);
          setActiveView('shared-recipe');
          setSharedError(null);
          setSharedRecipe(null);
          api.getSharedRecipe(token)
            .then((r) => setSharedRecipe(r))
            .catch((e: any) => setSharedError(e?.message || 'Share link invalid or expired'));
        }
      } else if (path.startsWith('/recipe/')) {
        const sub = path.replace('/recipe/', '');
        if (sub.endsWith('/edit')) {
          const id = sub.slice(0, -5).replace(/\/+$/, '');
          setSelectedRecipeId(id);
          setActiveView('recipe-edit');
        } else {
          const id = sub.replace(/\/+$/, '');
          if (id) {
            setSelectedRecipeId(id);
            setActiveView('recipe-detail');
          } else {
            setSelectedRecipeId(null);
            setActiveView('recipes');
          }
        }
      } else if (path === '/new') {
        setSelectedRecipeId(null);
        setEditingRecipe(null);
        setActiveView('recipe-edit');
      } else if (path === '/shopping-list' || path === '/shopping-list/') {
        setSelectedRecipeId(null);
        setActiveView('shopping-list');
      } else if (path === '/meal-plan' || path === '/meal-plan/') {
        setSelectedRecipeId(null);
        setActiveView('meal-plan');
      } else if (path === '/temps' || path === '/temps/' || path === '/cooking-temps' || path === '/cooking-temps/') {
        setSelectedRecipeId(null);
        setActiveView('temps');
      } else if (path === '/combustion' || path === '/combustion/') {
        setSelectedRecipeId(null);
        const recipeParam = new URLSearchParams(window.location.search).get('recipe');
        setCombustionInitialRecipeId(recipeParam && recipeParam.trim() ? recipeParam.trim() : null);
        setActiveView('combustion');
      } else if (path === '/history' || path === '/history/' || path === '/cook-history') {
        setSelectedRecipeId(null);
        setActiveView('history');
      } else if (path === '/settings' || path === '/settings/') {
        setActiveView('settings');
      } else if (path === '/admin' || path === '/admin/') {
        setSelectedRecipeId(null);
        setActiveView('admin');
      } else if (path === '/admin/users' || path === '/admin/users/') {
        setSelectedRecipeId(null);
        setActiveView('admin_users');
      } else if (path === '/about' || path === '/about/') {
        setSelectedRecipeId(null);
        setActiveView('about');
      } else if (path === '/login') {
        setSelectedRecipeId(null);
        setLoginModalTab('login');
        setLoginModalOpen(true);
      } else if (path === '/register') {
        setSelectedRecipeId(null);
        setLoginModalTab('register');
        setLoginModalOpen(true);
      } else {
        setSelectedRecipeId(null);
        setEditingRecipe(null);
        setActiveView('recipes');
      }
    };

    handleLocation();
    window.addEventListener('popstate', handleLocation);
    return () => window.removeEventListener('popstate', handleLocation);
  }, []);

  // Sync browser URL
  const navigateTo = (view: string, id?: string, replace = false) => {
    const base = getAppBase();
    setActiveView(view);
    let targetPath = base ? `${base}/` : '/';

    if (view === 'recipes') {
      setSelectedRecipeId(null);
      setEditingRecipe(null);
      targetPath = base ? `${base}/` : '/';
    } else if (view === 'recipe-detail' && id) {
      setSelectedRecipeId(id);
      targetPath = `${base}/recipe/${id}`;
    } else if (view === 'recipe-edit') {
      if (!id) setSelectedRecipeId(null);
      targetPath = id ? `${base}/recipe/${id}/edit` : `${base}/new`;
    } else if (view === 'shopping-list') {
      setSelectedRecipeId(null);
      targetPath = `${base}/shopping-list`;
    } else if (view === 'meal-plan') {
      setSelectedRecipeId(null);
      targetPath = `${base}/meal-plan`;
    } else if (view === 'temps') {
      setSelectedRecipeId(null);
      targetPath = `${base}/temps`;
    } else if (view === 'combustion') {
      setSelectedRecipeId(null);
      setCombustionInitialRecipeId(id || null);
      targetPath = id
        ? `${base}/combustion?recipe=${encodeURIComponent(id)}`
        : `${base}/combustion`;
    } else if (view === 'history') {
      setSelectedRecipeId(null);
      targetPath = `${base}/history`;
    } else if (view === 'settings') {
      targetPath = `${base}/settings`;
    } else if (view === 'admin') {
      setSelectedRecipeId(null);
      targetPath = `${base}/admin`;
    } else if (view === 'admin_users') {
      setSelectedRecipeId(null);
      targetPath = `${base}/admin/users`;
    } else if (view === 'about') {
      setSelectedRecipeId(null);
      targetPath = `${base}/about`;
    }

    if (window.location.pathname !== targetPath) {
      if (replace) {
        window.history.replaceState({ view, id }, '', targetPath);
      } else {
        window.history.pushState({ view, id }, '', targetPath);
      }
    }
  };

  // Fetch recipe catalog
  const loadRecipes = async (clearFilters = false) => {
    setLoading(true);
    const activeQ = clearFilters ? undefined : (searchQuery || undefined);
    const activeFav = clearFilters ? undefined : (filterTab === 'favorites' ? true : undefined);
    try {
      const data = await api.getRecipes({
        q: activeQ,
        favorite: activeFav,
      });
      const fetched = data.recipes || [];
      setRecipes(fetched);
      if (!activeQ && !activeFav) {
        const total = typeof data.total === 'number' ? data.total : fetched.length;
        setTotalRecipeCount(total);
        cacheRecipesList(fetched, total);
      }
    } catch (err) {
      console.error('Failed to load recipes', err);
      const cached = getCachedRecipesList();
      if (cached) {
        let fallback = cached.recipes;
        if (activeFav) fallback = fallback.filter((r) => r.favorite);
        if (activeQ) {
          const ql = activeQ.toLowerCase();
          fallback = fallback.filter(
            (r) =>
              r.title.toLowerCase().includes(ql) ||
              (r.description || '').toLowerCase().includes(ql) ||
              (r.tags || []).some((t) => t.toLowerCase().includes(ql))
          );
        }
        setRecipes(fallback);
        if (!activeQ && !activeFav) setTotalRecipeCount(cached.total);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRecipes();
  }, [searchQuery, filterTab, auth.user?.id]);

  const runOfflineSync = async (silentIfEmpty = true) => {
    if (syncingOffline || !navigator.onLine) return;
    setSyncingOffline(true);
    try {
      const [shoppingSynced, syncRes] = await Promise.all([
        flushOfflineShoppingQueue(),
        flushOfflineSyncQueue(),
      ]);
      setPendingSyncCount(syncRes.remaining);
      if (shoppingSynced || syncRes.synced > 0) {
        const parts: string[] = [];
        if (syncRes.synced > 0) parts.push(`${syncRes.synced} offline change${syncRes.synced === 1 ? '' : 's'}`);
        if (shoppingSynced) parts.push('shopping list');
        showToast(`Synced ${parts.join(' and ')}!`);
        loadRecipes();
        loadPlannedMeals();
      } else if (syncRes.failed > 0) {
        showToast(`${syncRes.failed} offline change${syncRes.failed === 1 ? '' : 's'} could not be synced`, 'err');
      } else if (!silentIfEmpty) {
        showToast('Everything is up to date');
      }
    } finally {
      setSyncingOffline(false);
    }
  };

  // #1 Offline shopping/recipes/meal-plan sync, #3 PWA update banner, and #7 OS File Handler (launchQueue)
  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false);
      runOfflineSync(true);
    };
    const onOffline = () => setIsOffline(true);
    const onSyncChanged = (e: Event) => {
      const count = (e as CustomEvent<{ count?: number }>).detail?.count;
      setPendingSyncCount(typeof count === 'number' ? count : getPendingSyncCount());
    };
    const ingestBgSync = () => {
      const snap = consumeNativeBackgroundSyncSnapshot();
      if (!snap) return;
      try {
        if (snap.recipesJson) {
          const parsed = JSON.parse(snap.recipesJson);
          if (Array.isArray(parsed?.recipes)) {
            cacheRecipesList(parsed.recipes, typeof parsed.total === 'number' ? parsed.total : parsed.recipes.length);
            if (!navigator.onLine) {
              setRecipes(parsed.recipes);
              setTotalRecipeCount(typeof parsed.total === 'number' ? parsed.total : parsed.recipes.length);
            }
          }
        }
        if (snap.mealPlanJson) {
          const parsed = JSON.parse(snap.mealPlanJson);
          const meals = parsed?.meals || (Array.isArray(parsed) ? parsed : null);
          if (Array.isArray(meals)) {
            cacheMealPlan(meals);
            if (!navigator.onLine) {
              setMealPlanCount(meals.length);
              setMealPlanIds(new Set(meals.map((m: any) => m.recipe_id)));
            }
          }
        }
        if (snap.shoppingListJson) {
          const parsed = JSON.parse(snap.shoppingListJson);
          const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
          if (Array.isArray(list)) {
            cacheShoppingList(list);
            if (!navigator.onLine) {
              setShoppingListCount(list.filter((i: any) => !i.checked).length);
            }
          }
        }
      } catch {
        // Ignore malformed snapshot
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        ingestBgSync();
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(OFFLINE_SYNC_EVENT, onSyncChanged);
    document.addEventListener('visibilitychange', onVisibility);
    ingestBgSync();
    if (navigator.onLine) {
      runOfflineSync(true);
    }

    const handleIncomingSharedImage = (ev: { kind: string; mimeType: string; dataBase64: string }) => {
      if (ev.kind !== 'image' || !ev.dataBase64) return;
      try {
        const ext = (ev.mimeType.split('/')[1] || 'jpg').replace(/[^a-z0-9]/gi, '');
        const file = base64ToFile(ev.dataBase64, `shared-recipe.${ext}`, ev.mimeType || 'image/jpeg');
        setSharedImportImage(file);
        setImportModalOpen(true);
      } catch {
        // Ignore invalid base64
      }
    };
    const pendingShared = consumePendingSharedFile();
    if (pendingShared?.kind === 'image') {
      handleIncomingSharedImage(pendingShared);
    }
    const unsubShared = subscribeNativeBridgeEvent((ev) => {
      if (ev.type === 'sharedFile' && ev.kind === 'image') {
        consumePendingSharedFile();
        handleIncomingSharedImage(ev);
      }
    });

    const onUpdate = (e: Event) => {
      const worker = (e as CustomEvent<ServiceWorker>).detail;
      if (worker) setPwaUpdateWorker(worker);
    };
    window.addEventListener('pwa-update-available', onUpdate);

    // File Handling API: open .csv directly from OS Files app
    const lq = (window as any).launchQueue;
    if (lq && typeof lq.setConsumer === 'function') {
      lq.setConsumer(async (launchParams: any) => {
        if (!launchParams?.files?.length) return;
        try {
          const handle = launchParams.files[0];
          const file: File = await handle.getFile();
          const text = await file.text();
          setSharedCsv({ filename: file.name || 'combustion.csv', text });
        } catch {
          // ignore
        }
      });
    }

    return () => {
      unsubShared();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(OFFLINE_SYNC_EVENT, onSyncChanged);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pwa-update-available', onUpdate);
    };
  }, []);

  // #4 Update home-screen App Icon Badge with active timers or unchecked shopping items
  useEffect(() => {
    const activeTimers = timers.filter((t) => t.isRunning && t.remainingSeconds > 0).length;
    updateAppBadge(activeTimers > 0 ? activeTimers : shoppingListCount);
  }, [timers, shoppingListCount]);

  // Timers countdown ticker (anchored to endAtMs so reloads/throttling stay accurate)
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      setTimers((prev) =>
        prev.map((t) => {
          if (!t.isRunning || t.remainingSeconds <= 0) return t;
          const next =
            t.endAtMs != null
              ? Math.max(0, Math.ceil((t.endAtMs - now) / 1000))
              : t.remainingSeconds - 1;
          if (next === 0 && t.remainingSeconds > 0) {
            if (!t.muted && !hasNativeTimerSupport()) {
              showTimerNotification(t.label);
              triggerNativeHaptic(250);
              if (localStorage.getItem('timer_sound_enabled') !== 'false') {
                try {
                  const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
                  const osc = ctx.createOscillator();
                  osc.type = 'sine';
                  osc.frequency.setValueAtTime(800, ctx.currentTime);
                  osc.connect(ctx.destination);
                  osc.start();
                  osc.stop(ctx.currentTime + 0.8);
                } catch {}
              }
            }
            return { ...t, remainingSeconds: 0, isRunning: false, endAtMs: null };
          }
          return { ...t, remainingSeconds: next };
        })
      );
    };
    const interval = setInterval(tick, 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const onNativeCancel = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id) {
        setTimers((prev) => prev.filter((t) => t.id !== id));
      }
    };
    const onNativeExtend = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; deltaSeconds?: number }>).detail;
      if (detail?.id && detail.deltaSeconds && detail.deltaSeconds > 0) {
        handleAddTimerSeconds(detail.id, detail.deltaSeconds, false);
      }
    };
    const onDeepLinkTimer = (e: Event) => {
      const detail = (e as CustomEvent<{ seconds?: number; label?: string }>).detail;
      if (detail?.seconds && detail.seconds > 0) {
        handleStartTimerSeconds(detail.label || 'Cooking Timer', detail.seconds, false);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('rr-timer-cancel', onNativeCancel);
    window.addEventListener('rr-timer-extend', onNativeExtend);
    window.addEventListener('rr-deep-link-timer', onDeepLinkTimer);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('rr-timer-cancel', onNativeCancel);
      window.removeEventListener('rr-timer-extend', onNativeExtend);
      window.removeEventListener('rr-deep-link-timer', onDeepLinkTimer);
    };
  }, []);

  const handleStartTimerSeconds = (label: string, seconds: number, syncNative = true) => {
    const secs = Math.max(1, Math.round(seconds));
    requestTimerNotificationPermission();
    const timerId = Math.random().toString(36).substring(7);
    const newTimer: ActiveTimer = {
      id: timerId,
      label,
      totalSeconds: secs,
      remainingSeconds: secs,
      isRunning: true,
      muted: false,
      endAtMs: Date.now() + secs * 1000,
    };
    if (syncNative) {
      scheduleNativeTimer(timerId, label, secs);
      if (localStorage.getItem('timer_sound_enabled') === 'false') {
        setNativeTimerMuted(timerId, true);
      }
    }
    setTimers((prev) => [...prev, newTimer]);
  };

  const handleStartTimer = (label: string, minutes: number) => {
    handleStartTimerSeconds(label, Math.max(1, Math.round(minutes * 60)));
  };

  const handleAddTimerSeconds = (id: string, deltaSeconds: number, syncNative = true) => {
    if (deltaSeconds <= 0) return;
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const baseRem =
          t.isRunning && t.endAtMs != null
            ? Math.max(0, Math.ceil((t.endAtMs - Date.now()) / 1000))
            : t.remainingSeconds;
        const nextRem = baseRem + deltaSeconds;
        if (t.isRunning) {
          if (syncNative) {
            scheduleNativeTimer(t.id, t.label, nextRem);
          }
          return {
            ...t,
            totalSeconds: Math.max(t.totalSeconds, nextRem),
            remainingSeconds: nextRem,
            endAtMs: Date.now() + nextRem * 1000,
          };
        }
        return {
          ...t,
          totalSeconds: Math.max(t.totalSeconds, nextRem),
          remainingSeconds: nextRem,
        };
      })
    );
  };

  const handleToggleMuteTimer = (id: string) => {
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const nextMuted = !t.muted;
        setNativeTimerMuted(id, nextMuted);
        if (nextMuted && t.remainingSeconds === 0) {
          muteNativeCookAlarm();
        }
        return { ...t, muted: nextMuted };
      })
    );
  };

  const handleStopAllTimerAlarms = () => {
    muteNativeCookAlarm();
    setTimers((prev) => {
      prev.forEach((t) => {
        if (t.remainingSeconds === 0) cancelNativeTimer(t.id);
      });
      return prev.filter((t) => t.remainingSeconds > 0);
    });
  };

  const handleToggleTimer = (id: string) => {
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const nextRunning = !t.isRunning;
        if (nextRunning && t.remainingSeconds > 0) {
          scheduleNativeTimer(t.id, t.label, t.remainingSeconds);
          return { ...t, isRunning: true, endAtMs: Date.now() + t.remainingSeconds * 1000 };
        } else {
          cancelNativeTimer(t.id);
          return { ...t, isRunning: false, endAtMs: null };
        }
      })
    );
  };

  const handleResetTimer = (id: string) => {
    cancelNativeTimer(id);
    setTimers((prev) =>
      prev.map((t) =>
        t.id === id ? { ...t, remainingSeconds: t.totalSeconds, isRunning: false, endAtMs: null } : t
      )
    );
  };

  const handleRemoveTimer = (id: string) => {
    cancelNativeTimer(id);
    setTimers((prev) => prev.filter((t) => t.id !== id));
  };

  const handleToggleFavorite = async (id: string) => {
    // Optimistically flip immediately for snappy feedback; queue offline or revert on failure.
    setRecipes((prev) => {
      const next = prev.map((r) => (r.id === id ? { ...r, favorite: !r.favorite } : r));
      cacheRecipesList(next, totalRecipeCount || next.length);
      return next;
    });
    try {
      await api.toggleFavorite(id);
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueSyncAction({ type: 'recipe_favorite', recipeId: id });
        showToast('Saved favorite offline — will sync when online');
        return;
      }
      console.error('Failed to toggle favorite', err);
      setRecipes((prev) =>
        prev.map((r) => (r.id === id ? { ...r, favorite: !r.favorite } : r))
      );
    }
  };

  const handleToggleMealPlan = async (id: string) => {
    if (!auth.user && navigator.onLine) {
      setLoginModalOpen(true);
      return;
    }
    const wasInPlan = mealPlanIds.has(id);
    try {
      if (wasInPlan) {
        await api.removeFromMealPlan(id);
      } else {
        await api.addToMealPlan(id);
      }
      await loadPlannedMeals();
    } catch (err) {
      if (isNetworkError(err)) {
        const cached = getCachedMealPlan();
        const meals = cached?.meals || [];
        let nextMeals = meals;
        if (wasInPlan) {
          enqueueSyncAction({ type: 'meal_plan_remove', recipeId: id });
          nextMeals = meals.filter((m) => m.recipe_id !== id);
        } else {
          enqueueSyncAction({ type: 'meal_plan_add', recipeIds: [id] });
          const rec = recipes.find((r) => r.id === id);
          if (!meals.some((m) => m.recipe_id === id)) {
            nextMeals = [
              ...meals,
              {
                recipe_id: id,
                title: rec?.title || id,
                image: rec?.image || undefined,
                checked: false,
                has_recipe: true,
              },
            ];
          }
        }
        cacheMealPlan(nextMeals);
        setMealPlanCount(nextMeals.length);
        setMealPlanIds(new Set(nextMeals.map((m) => m.recipe_id)));
        showToast('Meal plan change saved offline — will sync when online');
        return;
      }
      console.error('Failed to toggle meal plan', err);
    }
  };

  const handleToggleRecipeSelection = (id: string) => {
    setSelectedRecipeIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleAddSelectedToMealPlan = async () => {
    if (selectedRecipeIds.size === 0) return;
    const ids = Array.from(selectedRecipeIds);
    try {
      await api.addToMealPlan(ids);
      await loadPlannedMeals();
      setAddedToMealsSuccess(true);
      setTimeout(() => setAddedToMealsSuccess(false), 2000);
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueSyncAction({ type: 'meal_plan_add', recipeIds: ids });
        const cached = getCachedMealPlan();
        const nextMeals = [...(cached?.meals || [])];
        for (const id of ids) {
          if (!nextMeals.some((m) => m.recipe_id === id)) {
            const rec = recipes.find((r) => r.id === id);
            nextMeals.push({
              recipe_id: id,
              title: rec?.title || id,
              image: rec?.image || undefined,
              checked: false,
              has_recipe: true,
            });
          }
        }
        cacheMealPlan(nextMeals);
        setMealPlanCount(nextMeals.length);
        setMealPlanIds(new Set(nextMeals.map((m) => m.recipe_id)));
        setAddedToMealsSuccess(true);
        showToast('Added to meal plan offline — will sync when online');
        setTimeout(() => setAddedToMealsSuccess(false), 2000);
        return;
      }
      console.error('Failed to add selected recipes to meal plan', err);
    }
  };

  const handleGenerateShoppingList = async () => {
    if (selectedRecipeIds.size === 0) return;
    try {
      await api.generateShoppingList(
        Array.from(selectedRecipeIds),
        shoppingPortions,
        shoppingUnit
      );
      navigateTo('shopping-list');
    } catch (err) {
      console.error('Failed to generate shopping list', err);
    }
  };

  const handleAddToShoppingList = async (recipe: Recipe) => {
    try {
      const updated = await api.generateShoppingList([recipe.id], recipe.servings || 1, 'metric', true);
      setShoppingListCount(updated.filter((i) => !i.checked).length);
      showToast(`Added ingredients from ${recipe.title} to shopping list!`);
    } catch (err) {
      console.error('Failed to add ingredients to shopping list', err);
    }
  };

  const handleDeleteRecipe = async (id: string) => {
    if (confirm('Are you sure you want to delete this recipe?')) {
      try {
        await api.deleteRecipe(id);
        removeCachedRecipe(id);
        setTotalRecipeCount((c) => Math.max(0, c - 1));
        navigateTo('recipes');
        loadRecipes();
      } catch (err) {
        if (isNetworkError(err)) {
          enqueueSyncAction({ type: 'recipe_delete', recipeId: id });
          removeCachedRecipe(id);
          setRecipes((prev) => prev.filter((r) => r.id !== id));
          setTotalRecipeCount((c) => Math.max(0, c - 1));
          navigateTo('recipes');
          showToast('Deleted offline — will sync when online');
          return;
        }
        console.error('Failed to delete recipe', err);
      }
    }
  };

  const handleToggleTag = (tag: string) => {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  };

  // Collect all unique tags
  const allTags = Array.from(
    new Set(recipes.flatMap((r) => r.tags || []).filter((t) => t.length > 0))
  );

  // Filter recipes using multi-user isolation and AND logic for selectedTags
  const filteredRecipes = recipes.filter((r) => {
    // Multi-user isolation filter:
    // If logged in and NOT admin: only show own recipes by default, unless showPublic is true
    if (auth.user && !auth.user.is_admin) {
      const isOwner = r.owner_id === auth.user.id;
      if (!isOwner && !r.shared_with_me && (!showPublic || !r.is_public)) {
        return false;
      }
    }

    if (filterTab === 'favorites' && !r.favorite) return false;
    if (filterTab === 'shared' && !r.shared_with_me) return false;
    if (hideAllergens && prefs.allergens?.trim() && findRecipeAllergens(r, prefs.allergens).length > 0) {
      return false;
    }
    if (selectedCollectionId) {
      const col = collections.find((c) => c.id === selectedCollectionId);
      if (col && !col.recipe_ids.includes(r.id)) return false;
    }
    if (selectedTags.has('has-video') && !r.has_video && !r.video_url) return false;
    if (selectedTags.has('has-combustion') && !r.has_combustion && !r.combustion_csv) return false;
    if (selectedTags.has('is-favorite') && !r.favorite) return false;

    if (selectedTags.size === 0) return true;
    const rTags = (r.tags || []).map((t) => t.toLowerCase());
    for (const reqTag of selectedTags) {
      if (reqTag === 'has-video' || reqTag === 'has-combustion' || reqTag === 'is-favorite') continue;
      if (!rTags.includes(reqTag)) return false;
    }
    return true;
  });

  const sortedFilteredRecipes = [...filteredRecipes].sort((a, b) => {
    if (sortOrder === 'recent') {
      return (b.last_made_at || 0) - (a.last_made_at || 0);
    }
    if (sortOrder === 'least-recent') {
      return (a.last_made_at || 0) - (b.last_made_at || 0);
    }
    if (sortOrder === 'rating') {
      return (b.avg_rating || 0) - (a.avg_rating || 0);
    }
    return 0;
  });

  // Dynamic tag visibility set: tags present in currently matching recipes
  const availableTags = new Set<string>();
  filteredRecipes.forEach((r) => {
    (r.tags || []).forEach((t) => availableTags.add(t.toLowerCase()));
    if (r.has_video || r.video_url) availableTags.add('has-video');
    if (r.has_combustion || r.combustion_csv) availableTags.add('has-combustion');
    if (r.favorite) availableTags.add('is-favorite');
  });

  return (
    <div className="app-container">
      <Header
        auth={auth}
        activeView={activeView}
        setActiveView={navigateTo}
        onNavigate={navigateTo}
        shoppingListCount={shoppingListCount}
        mealPlanCount={mealPlanCount}
        recipeCount={totalRecipeCount || recipes.length}
        onOpenLogin={() => setLoginModalOpen(true)}
        onOpenPasskeys={() => setPasskeysModalOpen(true)}
        onOpenApiTokens={() => setApiTokensModalOpen(true)}
        onOpenImport={() => setImportModalOpen(true)}
        onLogout={async () => {
          await api.logout();
          await clearOfflineStorage();
          setCurrentOfflineUserId(null);
          setRecentIds([]);
          setPrefs(DEFAULT_USER_PREFERENCES);
          setAuth({ ...auth, user: null });
          navigateTo('recipes');
        }}
        onOpenNewRecipe={() => {
          setEditingRecipe(null);
          navigateTo('recipe-edit');
        }}
        theme={theme}
        setTheme={setTheme}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        timers={timers}
        onStartTimerSeconds={handleStartTimerSeconds}
        onToggleTimer={handleToggleTimer}
        onAddTimerSeconds={handleAddTimerSeconds}
        onRemoveTimer={handleRemoveTimer}
        onStopTimerAlarms={handleStopAllTimerAlarms}
      />

      <main className="main-content">
        {(isOffline || pendingSyncCount > 0) && (
          <div
            id="offline-sync-banner"
            className="no-print"
            style={{
              padding: '0.5rem 0.9rem',
              marginBottom: '0.85rem',
              borderRadius: '10px',
              background: isOffline ? 'rgba(245, 158, 11, 0.14)' : 'rgba(59, 130, 246, 0.14)',
              border: `1px solid ${isOffline ? 'rgba(245, 158, 11, 0.35)' : 'rgba(59, 130, 246, 0.35)'}`,
              color: 'var(--text-primary)',
              fontSize: '0.84rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              flexWrap: 'wrap',
            }}
          >
            <span>
              {isOffline
                ? `Offline mode — showing cached recipes & meal plan${pendingSyncCount > 0 ? ` (${pendingSyncCount} pending sync)` : ''}`
                : `${pendingSyncCount} offline change${pendingSyncCount === 1 ? '' : 's'} waiting to sync`}
            </span>
            {pendingSyncCount > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <button
                  type="button"
                  id="offline-sync-review-btn"
                  className="btn btn-secondary btn-sm"
                  style={{ padding: '0.2rem 0.6rem', fontSize: '0.78rem' }}
                  onClick={() => setSyncInspectorOpen(true)}
                >
                  Review
                </button>
                {!isOffline && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ padding: '0.2rem 0.6rem', fontSize: '0.78rem' }}
                    disabled={syncingOffline}
                    onClick={() => runOfflineSync(false)}
                  >
                    {syncingOffline ? 'Syncing...' : 'Sync now'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {auth.config?.maintenance_banner && (
          <div
            id="maintenance-banner"
            style={{
              padding: '0.65rem 1rem',
              marginBottom: '1rem',
              borderRadius: '10px',
              background: 'rgba(245, 158, 11, 0.14)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              color: 'var(--text-primary)',
              fontSize: '0.88rem',
              fontWeight: 500,
              textAlign: 'center',
            }}
          >
            {auth.config.maintenance_banner}
          </div>
        )}
        {/* RECIPES CATALOG VIEW */}
        {activeView === 'recipes' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            {/* Featured Hero Recipe Banner (Modern Slate Kitchen #2) */}
            {prefs.show_featured_hero && !searchQuery && selectedTags.size === 0 && filterTab === 'all' && (() => {
              const starredWithImage = recipes.filter((r) => r.favorite && r.image);
              const starred = recipes.filter((r) => r.favorite);
              const hydrationWithImage = recipes.filter((r) => (r.overall_hydration || 0) > 0 && r.image);
              const withImage = recipes.filter((r) => r.image);
              const pool =
                starredWithImage.length > 0
                  ? starredWithImage
                  : starred.length > 0
                    ? starred
                    : hydrationWithImage.length > 0
                      ? hydrationWithImage
                      : withImage;
              const featured = pool.length > 0 ? pool[Math.floor(featuredSeed * pool.length)] : undefined;
              if (!featured) return null;
              return (
                <div
                  id="featured-recipe-hero"
                  className="featured-hero"
                  onClick={() => navigateTo('recipe-detail', featured.id)}
                >
                  <img
                    src={resolveMediaUrl(featured.image)}
                    alt={featured.title}
                    className="featured-hero-img"
                    decoding="async"
                    fetchPriority="high"
                    referrerPolicy="no-referrer"
                  />
                  <div className="featured-hero-overlay">
                    <div style={{ maxWidth: '640px' }}>
                      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
                        <span className="badge badge-accent">FEATURED</span>
                        {featured.overall_hydration ? (
                          <span className="badge badge-success">{Math.round(featured.overall_hydration)}% Hydration</span>
                        ) : null}
                        {featured.cook_time && (
                          <span className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                            <Clock size={12} /> {featured.cook_time}
                          </span>
                        )}
                      </div>
                      <h2 style={{ margin: 0, fontSize: '1.65rem', fontWeight: 800, color: '#f9fafb', letterSpacing: '-0.02em' }}>
                        {featured.title}
                      </h2>
                      {featured.description && (
                        <p
                          style={{
                            margin: '0.35rem 0 0',
                            fontSize: '0.9rem',
                            color: '#d1d5db',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {featured.description}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigateTo('recipe-detail', featured.id);
                      }}
                    >
                      Open Recipe
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* Filter Tabs & Tag Bar */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  id="filter-tab-all"
                  onClick={() => setFilterTab('all')}
                  className={`btn btn-sm ${filterTab === 'all' ? 'btn-primary' : 'btn-secondary'}`}
                >
                  All Recipes
                </button>
                <button
                  id="filter-tab-favorites"
                  onClick={() => setFilterTab('favorites')}
                  className={`btn btn-sm ${filterTab === 'favorites' ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}
                >
                  <Star size={14} fill={filterTab === 'favorites' ? '#fff' : 'none'} />
                  <span>Favorites</span>
                </button>
                {auth.user && (
                  <button
                    id="filter-tab-shared"
                    onClick={() => setFilterTab('shared')}
                    className={`btn btn-sm ${filterTab === 'shared' ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}
                  >
                    <Users size={14} />
                    <span>Shared with me</span>
                  </button>
                )}
                <select
                  aria-label="Sort recipes"
                  className="input"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value as any)}
                  style={{ width: 'auto', padding: '0.35rem 0.6rem', fontSize: '0.82rem' }}
                >
                  <option value="default">Sort: Default</option>
                  <option value="recent">Recently Made</option>
                  <option value="least-recent">Haven&apos;t Made in a While</option>
                  <option value="rating">Highest Rated</option>
                </select>
                <div className="btn-group" style={{ display: 'inline-flex', gap: '0.2rem' }}>
                  <button
                    type="button"
                    id="view-mode-grid-btn"
                    onClick={() => { setViewMode('grid'); localStorage.setItem('recipe_view_mode', 'grid'); }}
                    className={`btn btn-sm ${viewMode === 'grid' ? 'btn-primary' : 'btn-secondary'}`}
                    title="Grid view"
                  >
                    Grid
                  </button>
                  <button
                    type="button"
                    id="view-mode-list-btn"
                    onClick={() => { setViewMode('list'); localStorage.setItem('recipe_view_mode', 'list'); }}
                    className={`btn btn-sm ${viewMode === 'list' ? 'btn-primary' : 'btn-secondary'}`}
                    title="List view"
                  >
                    List
                  </button>
                </div>
                {collections.map((col) => {
                  const active = selectedCollectionId === col.id;
                  return (
                    <button
                      key={col.id}
                      type="button"
                      className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setSelectedCollectionId(active ? null : col.id)}
                      title={col.description || `Filter by ${col.name}`}
                    >
                      {col.name} ({col.recipe_ids.length})
                    </button>
                  );
                })}

                {allTags.length > 0 && (
                  <button
                    id="toggle-filters-btn"
                    onClick={() => setIsTagsExpanded(!isTagsExpanded)}
                    className={`btn btn-sm ${selectedTags.size > 0 || isTagsExpanded ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}
                    title={isTagsExpanded ? 'Collapse tags' : 'Filter by tags'}
                  >
                    <Tag size={14} />
                    <span>Tags</span>
                    {selectedTags.size > 0 ? (
                      <span style={{ fontSize: '0.75rem', fontWeight: 600 }}>
                        ({selectedTags.size})
                      </span>
                    ) : (
                      <span style={{ fontSize: '0.75rem', opacity: 0.8 }}>
                        ({allTags.length})
                      </span>
                    )}
                    {isTagsExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                )}

                {selectedTags.size > 0 && (
                  <button
                    onClick={() => setSelectedTags(new Set())}
                    className="badge badge-accent"
                    style={{
                      cursor: 'pointer',
                      border: 'none',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.25rem',
                      padding: '0.25rem 0.6rem',
                    }}
                    title="Clear selected tags"
                  >
                    <span>Clear {selectedTags.size} tags</span>
                    <X size={12} />
                  </button>
                )}
              </div>

              {/* Tag filters (collapsed until clicked) */}
              {allTags.length > 0 && isTagsExpanded && (
                <div
                  style={{
                    width: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.75rem',
                    padding: '0.85rem 1rem',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--shadow-sm)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', maxWidth: 300 }}>
                    <Search size={14} color="var(--text-muted)" />
                    <input
                      id="tag-search"
                      type="text"
                      value={tagSearch}
                      onChange={(e) => setTagSearch(e.target.value)}
                      placeholder="Search tags..."
                      className="input"
                      style={{ padding: '0.3rem 0.5rem', fontSize: '0.85rem', flex: 1 }}
                    />
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      id="show-public-btn"
                      onClick={() => setShowPublic(!showPublic)}
                      className={`action-filter-btn btn btn-sm ${showPublic ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ cursor: 'pointer', fontSize: '0.8rem', padding: '0.2rem 0.6rem' }}
                      title="Show Public Recipes"
                    >
                      Show Public
                    </button>

                    <button
                      onClick={() => {
                        setSelectedTags(new Set());
                        setFilterTab('all');
                      }}
                      className={`action-filter-btn badge ${selectedTags.size === 0 && filterTab === 'all' ? 'badge-accent' : ''}`}
                      id="clear-tag-filters-btn"
                      style={{ cursor: 'pointer', border: 'none' }}
                    >
                      All Tags
                    </button>

                    <button
                      className={`tag-filter-btn badge ${selectedTags.has('is-favorite') ? 'badge-accent' : ''}`}
                      data-tag="is-favorite"
                      onClick={() => handleToggleTag('is-favorite')}
                      style={{
                        cursor: 'pointer',
                        border: 'none',
                        display:
                          (!tagSearch || 'favorites'.includes(tagSearch.toLowerCase())) &&
                          (selectedTags.has('is-favorite') || availableTags.has('is-favorite'))
                            ? 'inline-flex'
                            : 'none',
                      }}
                    >
                      Favorites
                    </button>
                    <button
                      className={`tag-filter-btn badge ${selectedTags.has('has-video') ? 'badge-accent' : ''}`}
                      data-tag="has-video"
                      onClick={() => handleToggleTag('has-video')}
                      style={{
                        cursor: 'pointer',
                        border: 'none',
                        display:
                          (!tagSearch || 'video'.includes(tagSearch.toLowerCase())) &&
                          (selectedTags.has('has-video') || availableTags.has('has-video'))
                            ? 'inline-flex'
                            : 'none',
                      }}
                    >
                      Video
                    </button>
                    <button
                      className={`tag-filter-btn badge ${selectedTags.has('has-combustion') ? 'badge-accent' : ''}`}
                      data-tag="has-combustion"
                      onClick={() => handleToggleTag('has-combustion')}
                      style={{
                        cursor: 'pointer',
                        border: 'none',
                        display:
                          (!tagSearch || 'combustion'.includes(tagSearch.toLowerCase())) &&
                          (selectedTags.has('has-combustion') || availableTags.has('has-combustion'))
                            ? 'inline-flex'
                            : 'none',
                      }}
                    >
                      Combustion
                    </button>
                    {allTags.map((tag) => {
                      const lower = tag.toLowerCase();
                      const matchesSearch = !tagSearch || lower.includes(tagSearch.toLowerCase());
                      const isAvailable = selectedTags.size === 0 || availableTags.has(lower) || selectedTags.has(lower);
                      const isVisible = matchesSearch && isAvailable;

                      return (
                        <button
                          key={tag}
                          onClick={() => handleToggleTag(lower)}
                          className={`tag-filter-btn badge ${selectedTags.has(lower) ? 'badge-accent' : ''}`}
                          data-tag={lower}
                          style={{
                            cursor: 'pointer',
                            border: 'none',
                            display: isVisible ? 'inline-flex' : 'none',
                          }}
                        >
                          #{tag}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {prefs.allergens?.trim() && (
                <div style={{ marginTop: '0.5rem' }}>
                  <button
                    type="button"
                    id="hide-allergens-toggle-btn"
                    className={`btn btn-sm ${hideAllergens ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setHideAllergens((v) => !v)}
                    style={{ fontSize: '0.78rem', padding: '0.25rem 0.65rem' }}
                  >
                    {hideAllergens ? 'Showing Allergen-Free Only' : `Hide my allergens (${prefs.allergens})`}
                  </button>
                </div>
              )}
            </div>

            {/* Recipes Grid / List */}
            {loading ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                  gap: '1.5rem',
                }}
              >
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                    <div className="skeleton" style={{ height: 180, borderRadius: 0 }} />
                    <div style={{ padding: '1rem', display: 'grid', gap: '0.55rem' }}>
                      <div className="skeleton" style={{ height: 18, width: '72%' }} />
                      <div className="skeleton" style={{ height: 13, width: '92%' }} />
                      <div className="skeleton" style={{ height: 13, width: '48%' }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredRecipes.length === 0 ? (
              <div className="card" style={{ padding: '4rem 2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                <Sparkles size={48} strokeWidth={1} style={{ marginBottom: '1rem', color: 'var(--accent)' }} />
                <h3 style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '0.5rem' }}>
                  No recipes found
                </h3>
                <p style={{ fontSize: '0.95rem', marginBottom: '1.5rem' }}>
                  {searchQuery || selectedTags.size > 0
                    ? 'Try clearing your search or tag filter.'
                    : 'Start by creating your first recipe or importing from a URL!'}
                </p>
                {auth.user && (
                  <button
                    onClick={() => { setEditingRecipe(null); navigateTo('recipe-edit'); }}
                    className="btn btn-primary"
                  >
                    <Plus size={16} /> Create Recipe
                  </button>
                )}
              </div>
            ) : (
              <>
              {(() => {
                const recentRecipes = recentIds
                  .map((id) => recipes.find((r) => r.id === id))
                  .filter((r): r is Recipe => Boolean(r));
                if (recentRecipes.length === 0 || searchQuery.trim() || selectedTags.size > 0) return null;
                return (
                  <div style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginRight: '0.2rem' }}>
                      Jump back in:
                    </span>
                    {recentRecipes.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.22rem 0.6rem', fontSize: '0.78rem' }}
                        onClick={() => navigateTo('recipe-detail', r.id)}
                      >
                        {r.title}
                      </button>
                    ))}
                  </div>
                );
              })()}
              {viewMode === 'list' ? (
                <div className="recipe-list-view">
                  {sortedFilteredRecipes.map((recipe) => (
                    <div
                      key={recipe.id}
                      className="recipe-list-row"
                      onClick={() => navigateTo('recipe-detail', recipe.id)}
                    >
                      {recipe.image && (
                        <img
                          src={resolveMediaUrl(recipe.image)}
                          alt={recipe.title}
                          style={{ width: 52, height: 52, objectFit: 'cover', borderRadius: 8, flexShrink: 0 }}
                        />
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: '0.96rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {recipe.title}
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                          {recipe.prep_time && <span>Prep {recipe.prep_time}</span>}
                          {recipe.cook_time && <span>Cook {recipe.cook_time}</span>}
                          {recipe.avg_rating != null && <span>★ {recipe.avg_rating.toFixed(1)}</span>}
                          {recipe.tags.slice(0, 3).map((t) => (
                            <span key={t}>#{t}</span>
                          ))}
                        </div>
                      </div>
                      {recipe.favorite && <Star size={15} fill="var(--accent)" color="var(--accent)" />}
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
                    gap: '1.5rem',
                  }}
                >
                  {sortedFilteredRecipes.map((recipe) => (
                    <RecipeCard
                      key={recipe.id}
                      recipe={recipe}
                      onSelect={(r) => navigateTo('recipe-detail', r.id)}
                      onToggleFavorite={auth.user ? handleToggleFavorite : undefined}
                      canFavorite={!!auth.user}
                      isSelected={selectedRecipeIds.has(recipe.id)}
                      onToggleSelect={handleToggleRecipeSelection}
                      allergens={prefs.allergens}
                    />
                  ))}
                </div>
              )}
              </>
            )}
          </div>
        )}

        <Suspense
          fallback={
            <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
              Loading view...
            </div>
          }
        >
        {/* SHARED READ-ONLY RECIPE VIEW (#3) */}
        {activeView === 'shared-recipe' && (
          <div style={{ maxWidth: '820px', margin: '0 auto' }}>
            <div className="no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigateTo('recipes')}>
                Back to Recipes
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => printNativeOrBrowser('RustRecipes Shopping List')}>
                Print
              </button>
            </div>
            {sharedError ? (
              <div className="card" style={{ padding: '2rem', textAlign: 'center', color: 'var(--danger)' }}>
                {sharedError}
              </div>
            ) : !sharedRecipe ? (
              <div className="card" style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                Loading shared recipe...
              </div>
            ) : (
              <div className="card" style={{ padding: '2rem' }}>
                <div style={{ marginBottom: '0.5rem' }}>
                  <span className="badge badge-success">Shared Read-Only Recipe</span>
                </div>
                <h1 style={{ margin: '0.25rem 0 0.75rem' }}>{sharedRecipe.title}</h1>
                {sharedRecipe.description && (
                  <p style={{ color: 'var(--text-secondary)', marginBottom: '1rem' }}>{sharedRecipe.description}</p>
                )}
                {sharedRecipe.image && (
                  <img
                    src={resolveMediaUrl(sharedRecipe.image)}
                    alt={sharedRecipe.title}
                    style={{ width: '100%', maxHeight: '360px', objectFit: 'cover', borderRadius: 'var(--radius-md)', marginBottom: '1.25rem' }}
                  />
                )}
                {sharedRecipe.ingredients?.length > 0 && (
                  <div style={{ marginBottom: '1.5rem' }}>
                    <h3 style={{ marginBottom: '0.5rem' }}>Ingredients</h3>
                    <ul style={{ paddingLeft: '1.25rem', display: 'grid', gap: '0.25rem' }}>
                      {sharedRecipe.ingredients.map((ing, i) => (
                        <li key={i}>{ing}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {sharedRecipe.steps?.length > 0 ? (
                  <div>
                    <h3 style={{ marginBottom: '0.5rem' }}>Instructions</h3>
                    <ol style={{ paddingLeft: '1.25rem', display: 'grid', gap: '0.5rem' }}>
                      {sharedRecipe.steps.map((st, i) => (
                        <li key={i}>{st.instruction}</li>
                      ))}
                    </ol>
                  </div>
                ) : sharedRecipe.html ? (
                  <div dangerouslySetInnerHTML={{ __html: sharedRecipe.html }} />
                ) : (
                  <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{sharedRecipe.markdown}</pre>
                )}
              </div>
            )}
          </div>
        )}

        {/* RECIPE DETAIL VIEW */}
        {activeView === 'recipe-detail' && selectedRecipeId && (
          <RecipeDetail
            recipeId={selectedRecipeId}
            auth={auth}
            defaultUnit={defaultUnit}
            defaultTemp={prefs.default_temp}
            autoBakersMode={prefs.auto_bakers_mode}
            allergens={prefs.allergens}
            onBack={() => {
              if (window.history.length > 1) {
                window.history.back();
              } else {
                navigateTo('recipes');
              }
            }}
            onEdit={(r) => {
              setEditingRecipe(r);
              navigateTo('recipe-edit', r.id);
            }}
            onDelete={handleDeleteRecipe}
            onStartTimer={handleStartTimer}
            onAddToShoppingList={handleAddToShoppingList}
            onToggleMealPlan={handleToggleMealPlan}
            onToggleFavorite={handleToggleFavorite}
            isPlanned={mealPlanIds.has(selectedRecipeId)}
          />
        )}

        {/* RECIPE EDITOR VIEW */}
        {activeView === 'recipe-edit' && (
          <RecipeEditor
            defaultIsPublic={prefs.default_recipe_public}
            defaultTemp={prefs.default_temp}
            initialRecipe={editingRecipe}
            onSave={(saved) => {
              setSearchQuery('');
              setFilterTab('all');
              loadRecipes(true);
              navigateTo('recipe-detail', saved.id);
            }}
            onCancel={() => {
              if (window.history.length > 1) {
                window.history.back();
              } else {
                navigateTo(selectedRecipeId ? 'recipe-detail' : 'recipes', selectedRecipeId || undefined);
              }
            }}
            onOpenImport={() => setImportModalOpen(true)}
          />
        )}

        {/* SHOPPING LIST VIEW */}
        {activeView === 'shopping-list' && (
          <ShoppingListView
            defaultUnit={defaultUnit}
            defaultGroupByAisle={prefs.shopping_group_by_aisle}
            excludedPantry={prefs.excluded_pantry}
            onItemCountChange={setShoppingListCount}
            onBack={() => {
              if (window.history.length > 1) {
                window.history.back();
              } else {
                navigateTo('recipes');
              }
            }}
          />
        )}

        {/* MEAL PLAN VIEW */}
        {activeView === 'meal-plan' && (
          <MealPlanView
            weekStartsOn={prefs.week_starts_on}
            recipes={recipes}
            onSelectRecipe={(id) => navigateTo('recipe-detail', id)}
            onLaunchProbe={(id) => navigateTo('combustion', id)}
            onCountChange={setMealPlanCount}
            onMealsChange={loadPlannedMeals}
            onNavigateToShopping={() => navigateTo('shopping-list')}
            onToast={showToast}
          />
        )}

        {/* COMBUSTION PROBE VIEW */}
        {activeView === 'combustion' && (
          <CombustionPageView
            recipes={recipes}
            initialRecipeId={combustionInitialRecipeId}
            mealPlanRecipeIds={mealPlanIds}
            mealPlanDayById={mealPlanDayById}
            onBack={() => {
              if (window.history.length > 1) {
                window.history.back();
              } else {
                navigateTo('recipes');
              }
            }}
            onSelectRecipe={(recipeId) => navigateTo('recipe-detail', recipeId)}
            onOpenCsvAttach={(filename, text) => setSharedCsv({ filename, text })}
            onRecipeUpdated={(updated) =>
              setRecipes((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)))
            }
          />
        )}

        {/* COOKING HISTORY & INSIGHTS VIEW */}
        {activeView === 'history' && (
          <CookingHistoryView
            recipes={recipes}
            onBack={() => {
              if (window.history.length > 1) {
                window.history.back();
              } else {
                navigateTo('recipes');
              }
            }}
            onSelectRecipe={(recipeId) => navigateTo('recipe-detail', recipeId)}
            onOpenProbe={() => navigateTo('combustion')}
            onRecipeUpdated={(updated) =>
              setRecipes((prev) => prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r)))
            }
          />
        )}

        {/* COOKING TEMPERATURES VIEW */}
        {activeView === 'temps' && (
          <CookingTempsView
            onBack={() => {
              if (window.history.length > 1) {
                window.history.back();
              } else {
                navigateTo('recipes');
              }
            }}
          />
        )}

        {/* USER SETTINGS VIEW */}
        {activeView === 'settings' && (
          <UserSettingsView
            auth={auth}
            theme={theme}
            setTheme={setTheme}
            prefs={prefs}
            setPrefs={setPrefs}
            canInstallPwa={Boolean(deferredInstallPrompt)}
            onInstallPwa={async () => {
              if (!deferredInstallPrompt) return;
              deferredInstallPrompt.prompt();
              await deferredInstallPrompt.userChoice.catch(() => {});
              setDeferredInstallPrompt(null);
            }}
            onBack={() => navigateTo('recipes')}
            onOpenPasskeys={() => setPasskeysModalOpen(true)}
            onOpenApiTokens={() => setApiTokensModalOpen(true)}
          />
        )}

        {/* ADMIN DASHBOARD VIEW */}
        {(activeView === 'admin' || activeView === 'admin_users' || activeView === 'about') && (
          <AdminDashboardView
            currentUser={auth.user}
            initialTab={
              activeView === 'admin_users'
                ? 'users'
                : activeView === 'about'
                  ? 'about'
                  : 'overview'
            }
            onBack={() => navigateTo('recipes')}
            onAuthChanged={() => {
              api.getAuth().then(setAuth).catch(() => {});
            }}
          />
        )}
        </Suspense>
      </main>

      {/* Floating Timers Overlay */}
      <TimerOverlay
        timers={timers}
        onToggleTimer={handleToggleTimer}
        onResetTimer={handleResetTimer}
        onRemoveTimer={handleRemoveTimer}
        onToggleMuteTimer={handleToggleMuteTimer}
      />

      {/* Floating Bottom Shopping List / Meal Plan Bar */}
      {selectedRecipeIds.size > 0 && activeView === 'recipes' && (
        <div
          id="shopping-list-bar"
          className="shopping-list-bar"
          style={{
            display: 'flex',
            position: 'fixed',
            bottom: '20px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1000,
            padding: '0.65rem 0.9rem',
            borderRadius: '14px',
            boxShadow: '0 18px 40px -8px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(245, 158, 11, 0.18)',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border)',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '0.6rem',
            flexWrap: 'wrap',
            maxWidth: 'calc(100vw - 24px)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', paddingRight: '0.35rem' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: '24px',
                height: '24px',
                padding: '0 0.45rem',
                borderRadius: '999px',
                background: 'rgba(245, 158, 11, 0.16)',
                color: 'var(--accent)',
                fontSize: '0.8rem',
                fontWeight: 700,
              }}
            >
              {selectedRecipeIds.size}
            </span>
            <span style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
              selected
            </span>
            <button
              id="deselect-all-btn"
              onClick={() => setSelectedRecipeIds(new Set())}
              className="action-bar-btn btn btn-ghost btn-sm"
              style={{ fontSize: '0.78rem', padding: '0.25rem 0.5rem', color: 'var(--text-secondary)' }}
              title="Clear selection"
            >
              Deselect All
            </button>
          </div>

          <div style={{ width: '1px', height: '24px', background: 'var(--border)' }} className="hide-mobile" />

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <label htmlFor="shopping-portions" style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Portions:
            </label>
            <input
              id="shopping-portions"
              type="number"
              min="1"
              value={shoppingPortions}
              onChange={(e) => setShoppingPortions(Number(e.target.value) || 1)}
              className="input"
              style={{ width: '62px', padding: '0.32rem 0.45rem', fontSize: '0.82rem', textAlign: 'center' }}
            />
            <select
              id="shopping-unit"
              value={shoppingUnit}
              onChange={(e) => setShoppingUnit(e.target.value)}
              className="input"
              style={{ width: 'auto', padding: '0.32rem 0.55rem', fontSize: '0.82rem' }}
            >
              <option value="original">Original</option>
              <option value="metric">Metric</option>
              <option value="imperial">Imperial</option>
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              onClick={handleAddSelectedToMealPlan}
              className="action-bar-btn btn btn-secondary btn-sm btn-meals"
              style={{
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                borderColor: addedToMealsSuccess ? 'rgba(16, 185, 129, 0.5)' : 'var(--border)',
                color: addedToMealsSuccess ? '#10b981' : 'var(--text-primary)',
              }}
            >
              {addedToMealsSuccess ? '✓ Added to Planned Meals' : 'Add to Planned Meals'}
            </button>

            <button
              onClick={handleGenerateShoppingList}
              className="action-bar-btn btn btn-primary btn-sm"
              style={{ fontWeight: 600 }}
            >
              Generate Shopping List
            </button>
          </div>
        </div>
      )}

      {/* Modals */}
      {loginModalOpen && (
        <LoginModal
          auth={auth}
          initialTab={loginModalTab}
          onClose={() => setLoginModalOpen(false)}
          onLoginSuccess={(user) => {
            setAuth({ ...auth, user });
            loadPlannedMeals();
            setLoginModalOpen(false);
          }}
        />
      )}

      {passkeysModalOpen && (
        <PasskeysModal onClose={() => setPasskeysModalOpen(false)} />
      )}

      {apiTokensModalOpen && (
        <ApiTokensModal
          currentUser={auth.user}
          onClose={() => setApiTokensModalOpen(false)}
        />
      )}

      {importModalOpen && (
        <ImportModal
          initialUrl={sharedImportUrl}
          initialImageFile={sharedImportImage}
          onClose={() => {
            setImportModalOpen(false);
            setSharedImportUrl('');
            setSharedImportImage(null);
          }}
          onImportSuccess={(recipe) => {
            setEditingRecipe({ ...recipe, is_public: prefs.default_recipe_public });
            setSearchQuery('');
            setFilterTab('all');
            loadRecipes(true);
            showToast(`Imported "${recipe.title}"`);
            navigateTo('recipe-edit', recipe.id || undefined);
          }}
        />
      )}

      {sharedCsv && (
        <Suspense fallback={null}>
          <ShareCsvModal
            filename={sharedCsv.filename}
            csvText={sharedCsv.text}
            recipes={recipes}
            onClose={() => setSharedCsv(null)}
            onAttached={(recipeId) => {
              setSharedCsv(null);
              loadRecipes(true);
              showToast('Combustion CSV attached!');
              navigateTo('recipe-detail', recipeId);
            }}
          />
        </Suspense>
      )}

      {/* #3 PWA Update Available Banner */}
      {pwaUpdateWorker && (
        <div
          id="pwa-update-banner"
          className="no-print"
          style={{
            position: 'fixed',
            bottom: '1.25rem',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 9998,
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            padding: '0.6rem 1rem',
            borderRadius: '999px',
            background: 'var(--bg-card)',
            border: '1px solid var(--accent)',
            boxShadow: 'var(--shadow-lg)',
            fontSize: '0.85rem',
          }}
        >
          <span>New version available</span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ padding: '0.2rem 0.65rem', fontSize: '0.78rem' }}
            onClick={() => {
              navigator.serviceWorker?.addEventListener(
                'controllerchange',
                () => window.location.reload(),
                { once: true }
              );
              pwaUpdateWorker.postMessage({ type: 'SKIP_WAITING' });
            }}
          >
            Refresh
          </button>
        </div>
      )}

      {/* #5 Lightweight Toast Notification */}
      {toast && (
        <div
          role="status"
          className="no-print"
          style={{
            position: 'fixed',
            bottom: '1.5rem',
            right: '1.5rem',
            zIndex: 9999,
            padding: '0.65rem 1rem',
            borderRadius: 'var(--radius-md)',
            background: toast.type === 'err' ? '#ef4444' : 'var(--bg-card)',
            color: toast.type === 'err' ? '#fff' : 'var(--text-primary)',
            border: `1px solid ${toast.type === 'err' ? '#ef4444' : 'var(--success)'}`,
            boxShadow: 'var(--shadow-lg)',
            fontSize: '0.88rem',
            fontWeight: 500,
          }}
        >
          {toast.msg}
        </div>
      )}
      {/* Offline Sync Queue Inspector Modal */}
      {syncInspectorOpen && (
        <div
          id="offline-sync-inspector-modal"
          className="no-print"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10000,
            background: 'rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
          onClick={() => setSyncInspectorOpen(false)}
        >
          <div
            className="card"
            style={{ width: '100%', maxWidth: 460, maxHeight: '80vh', overflowY: 'auto', padding: '1.25rem' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem' }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>
                Offline Sync Queue ({pendingSyncCount})
              </h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSyncInspectorOpen(false)}>
                <X size={16} />
              </button>
            </div>
            {(() => {
              const items = getPendingSyncQueue();
              if (items.length === 0) {
                return (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', margin: '0.5rem 0' }}>
                    No pending offline changes.
                  </p>
                );
              }
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {items.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        padding: '0.55rem 0.7rem',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--bg-secondary)',
                        border: '1px solid var(--border)',
                        fontSize: '0.82rem',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                          {describeSyncAction(item)}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {new Date(item.ts).toLocaleString()}
                          {item.retries > 0 ? ` · Retries: ${item.retries}/3` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--danger)', padding: '0.2rem 0.45rem', fontSize: '0.75rem' }}
                        onClick={() => removeSyncAction(item.id)}
                      >
                        Discard
                      </button>
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', marginTop: '0.65rem' }}>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => {
                        if (confirm('Discard all pending offline changes?')) {
                          clearSyncQueue();
                          setSyncInspectorOpen(false);
                        }
                      }}
                    >
                      Discard All
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={isOffline || syncingOffline}
                      onClick={() => {
                        setSyncInspectorOpen(false);
                        runOfflineSync(false);
                      }}
                    >
                      {syncingOffline ? 'Syncing...' : 'Retry All'}
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      <ToastContainer />
    </div>
  );
};

export default App;
