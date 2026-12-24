import React, { useState, useEffect, useRef } from 'react';
import {
  useHiddenSections,
  useMobileNavItems,
  useSectionOrder,
  type ToggleableSection,
} from '../utils/sections';
import { createPortal } from 'react-dom';
import {
  ChefHat,
  Plus,
  ShoppingCart,
  Calendar,
  LogIn,
  LogOut,
  BookOpen,
  Search,
  Shield,
  ChevronDown,
  Thermometer,
  Activity,
  History,
  Clock,
  X,
  Wand2,
  Settings,
  Utensils,
} from 'lucide-react';
import type { AuthState } from '../types';
import { getAppBase, resolveMediaUrl } from '../api';
import { requestTimerNotificationPermission, showTimerNotification } from '../utils/pwa';
import {
  cancelNativeTimer,
  getRawNativeBridge,
  muteNativeCookAlarm,
  scheduleNativeTimer,
  triggerNativeCookAlarm,
  triggerNativeHaptic,
} from '../utils/nativeBle';

import type { ThemeId } from '../utils/theme';
interface HeaderProps {
  auth: AuthState;
  activeView: string;
  setActiveView: (view: string) => void;
  onNavigate?: (view: string, id?: string) => void;
  shoppingListCount: number;
  mealPlanCount: number;
  recipeCount?: number;
  onOpenLogin: () => void;
  onOpenPasskeys: () => void;
  onOpenApiTokens?: () => void;
  onLogout: () => void;
  onOpenNewRecipe: () => void;
  onOpenImport?: () => void;
  theme: ThemeId;
  setTheme: (t: ThemeId) => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  activeRecipeName?: string;
  activeRecipeCookTime?: string;
}

export const Header: React.FC<HeaderProps> = ({
  auth,
  activeView,
  setActiveView,
  onNavigate,
  shoppingListCount,
  mealPlanCount,
  recipeCount = 0,
  onOpenLogin,
  onLogout,
  onOpenNewRecipe,
  onOpenImport,
  searchQuery,
  setSearchQuery,
  activeRecipeCookTime,
}) => {
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [settingsDropdownOpen, setSettingsDropdownOpen] = useState(false);
  const [timerOpen, setTimerOpen] = useState(false);
  const [timerAnchor, setTimerAnchor] = useState<{ top: number; left: number } | null>(null);
  const [addDropdownOpen, setAddDropdownOpen] = useState(false);
  const [mobileAddMenuOpen, setMobileAddMenuOpen] = useState(false);

  // WakeLock State
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(() => {
    return localStorage.getItem('manualWakeLock') === 'true';
  });
  const wakeLockRef = useRef<any>(null);

  const navigate = (view: string, id?: string) => {
    setMobileAddMenuOpen(false);
    if (onNavigate) {
      onNavigate(view, id);
    } else {
      setActiveView(view);
    }
  };

  // Quick timer state (persisted in localStorage with endAtMs + synced to native Android AlarmManager)
  const HEADER_TIMER_KEY = 'rustrecipes_header_timer_v1';
  const HEADER_TIMER_NATIVE_ID = 'header_cooking_timer';
  const initialHeaderTimer = (() => {
    try {
      const raw = localStorage.getItem(HEADER_TIMER_KEY);
      if (!raw) return { remaining: 0, running: false, endAtMs: null as number | null, alarm: false };
      const p = JSON.parse(raw);
      const running = Boolean(p?.running);
      const endAtMs = typeof p?.endAtMs === 'number' ? p.endAtMs : null;
      if (running && endAtMs != null) {
        const rem = Math.max(0, Math.ceil((endAtMs - Date.now()) / 1000));
        if (rem === 0) {
          return { remaining: 0, running: false, endAtMs: null, alarm: true };
        }
        return { remaining: rem, running: true, endAtMs, alarm: false };
      }
      return {
        remaining: Math.max(0, Number(p?.remaining) || 0),
        running: false,
        endAtMs: null,
        alarm: Boolean(p?.alarm),
      };
    } catch {
      return { remaining: 0, running: false, endAtMs: null as number | null, alarm: false };
    }
  })();

  const [timerInputM, setTimerInputM] = useState('');
  const [timerInputS, setTimerInputS] = useState('');
  const [timerRemaining, setTimerRemaining] = useState(initialHeaderTimer.remaining);
  const [timerRunning, setTimerRunning] = useState(initialHeaderTimer.running);
  const [timerEndAtMs, setTimerEndAtMs] = useState<number | null>(initialHeaderTimer.endAtMs);
  const [timerAlarm, setTimerAlarm] = useState(initialHeaderTimer.alarm);

  useEffect(() => {
    try {
      if (!timerRunning && timerRemaining === 0 && !timerAlarm) {
        localStorage.removeItem(HEADER_TIMER_KEY);
      } else {
        localStorage.setItem(
          HEADER_TIMER_KEY,
          JSON.stringify({
            remaining: timerRemaining,
            running: timerRunning,
            endAtMs: timerEndAtMs,
            alarm: timerAlarm,
          })
        );
      }
    } catch {
      // ignore quota errors
    }
  }, [timerRemaining, timerRunning, timerEndAtMs, timerAlarm]);

  const profileRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const timerPanelRef = useRef<HTMLDivElement>(null);
  const sidebarTimerRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const mobileAddRef = useRef<HTMLDivElement>(null);

  // WakeLock Effect
  const hiddenSections = useHiddenSections();
  const sectionOrder = useSectionOrder();
  const mobileNavItems = useMobileNavItems();
  const renderMobileNavItem = (key: ToggleableSection | undefined) => {
    if (!key) return null;
    if (key === 'meal_plan') {
      return (
        <button
          key={key}
          id="mobile-nav-meal-plan"
          type="button"
          onClick={() => navigate('meal-plan')}
          className={`mobile-nav-item ${activeView === 'meal-plan' ? 'active' : ''}`}
        >
          <div style={{ position: 'relative', display: 'inline-flex' }}>
            <Calendar size={20} />
            {mealPlanCount > 0 && <span className="mobile-nav-badge">{mealPlanCount}</span>}
          </div>
          <span>Plan</span>
        </button>
      );
    }
    if (key === 'shopping') {
      return (
        <button
          key={key}
          id="mobile-nav-shopping"
          type="button"
          onClick={() => navigate('shopping-list')}
          className={`mobile-nav-item ${activeView === 'shopping-list' ? 'active' : ''}`}
        >
          <div style={{ position: 'relative', display: 'inline-flex' }}>
            <ShoppingCart size={20} />
            {shoppingListCount > 0 && <span className="mobile-nav-badge">{shoppingListCount}</span>}
          </div>
          <span>Shop</span>
        </button>
      );
    }
    if (key === 'temps') {
      return (
        <button
          key={key}
          id="mobile-nav-temps"
          type="button"
          onClick={() => navigate('temps')}
          className={`mobile-nav-item ${activeView === 'temps' ? 'active' : ''}`}
        >
          <Thermometer size={20} />
          <span>Temps</span>
        </button>
      );
    }
    if (key === 'combustion') {
      return (
        <button
          key={key}
          id="mobile-nav-combustion"
          type="button"
          onClick={() => navigate('combustion')}
          className={`mobile-nav-item ${activeView === 'combustion' ? 'active' : ''}`}
        >
          <Activity size={20} />
          <span>Probe</span>
        </button>
      );
    }
    return (
      <button
        key={key}
        id="mobile-nav-history"
        type="button"
        onClick={() => navigate('history')}
        className={`mobile-nav-item ${activeView === 'history' ? 'active' : ''}`}
      >
        <History size={20} />
        <span>History</span>
      </button>
    );
  };
  useEffect(() => {
    const shouldKeepAwake = wakeLockActive || timerRunning;

    const requestLock = async () => {
      if ('wakeLock' in navigator && shouldKeepAwake) {
        try {
          if (!wakeLockRef.current) {
            wakeLockRef.current = await (navigator as any).wakeLock.request('screen');
            wakeLockRef.current.addEventListener('release', () => {
              wakeLockRef.current = null;
            });
          }
        } catch (err) {
          console.debug('WakeLock request failed:', err);
        }
      }
    };

    const releaseLock = async () => {
      if (wakeLockRef.current && !shouldKeepAwake) {
        try {
          await wakeLockRef.current.release();
          wakeLockRef.current = null;
        } catch (err) {
          console.debug('WakeLock release failed:', err);
        }
      }
    };

    if (shouldKeepAwake) {
      requestLock();
    } else {
      releaseLock();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && (wakeLockActive || timerRunning)) {
        requestLock();
      }
    };

    const handleStorage = () => {
      setWakeLockActive(localStorage.getItem('manualWakeLock') === 'true');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, [wakeLockActive, timerRunning]);

  const fireHeaderTimerAlert = () => {
    showTimerNotification('Cooking Timer');
    if (!getRawNativeBridge()?.scheduleTimer) {
      triggerNativeCookAlarm('Timer Finished', 'Cooking Timer is done!');
    }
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
  };

  const stopHeaderTimerAlarm = () => {
    setTimerAlarm(false);
    setTimerRemaining(0);
    setTimerRunning(false);
    setTimerEndAtMs(null);
    cancelNativeTimer(HEADER_TIMER_NATIVE_ID);
    muteNativeCookAlarm();
  };

  // Timer countdown (anchored to timerEndAtMs so page reloads & backgrounding stay exact)
  useEffect(() => {
    if (!timerRunning) return;
    const tick = () => {
      const next =
        timerEndAtMs != null
          ? Math.max(0, Math.ceil((timerEndAtMs - Date.now()) / 1000))
          : Math.max(0, timerRemaining - 1);
      if (next <= 0) {
        setTimerRemaining(0);
        setTimerRunning(false);
        setTimerEndAtMs(null);
        setTimerAlarm(true);
        fireHeaderTimerAlert();
      } else {
        setTimerRemaining(next);
      }
    };
    const interval = setInterval(tick, 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [timerRunning, timerEndAtMs]);

  // Native notification "Cancel" action → stop the Header timer in the web UI
  useEffect(() => {
    const onNativeCancel = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id === HEADER_TIMER_NATIVE_ID) {
        setTimerAlarm(false);
        setTimerRunning(false);
        setTimerRemaining(0);
        setTimerEndAtMs(null);
      }
    };
    window.addEventListener('rr-timer-cancel', onNativeCancel);
    return () => window.removeEventListener('rr-timer-cancel', onNativeCancel);
  }, []);

  const formatTimerDisplay = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const startHeaderTimerWithSeconds = (secs: number) => {
    if (secs <= 0) return;
    requestTimerNotificationPermission();
    const endAt = Date.now() + secs * 1000;
    setTimerAlarm(false);
    setTimerRemaining(secs);
    setTimerEndAtMs(endAt);
    setTimerRunning(true);
    scheduleNativeTimer(HEADER_TIMER_NATIVE_ID, 'Cooking Timer', secs);
  };

  const handleTimerReset = () => {
    setTimerAlarm(false);
    setTimerRunning(false);
    setTimerRemaining(0);
    setTimerEndAtMs(null);
    cancelNativeTimer(HEADER_TIMER_NATIVE_ID);
    muteNativeCookAlarm();
  };

  const handleTimerAddSeconds = (deltaSecs: number) => {
    if (deltaSecs <= 0) return;
    if (timerRemaining === 0 && !timerRunning) {
      startHeaderTimerWithSeconds(deltaSecs);
      return;
    }
    const baseRem =
      timerRunning && timerEndAtMs != null
        ? Math.max(0, Math.ceil((timerEndAtMs - Date.now()) / 1000))
        : timerRemaining;
    const nextRem = baseRem + deltaSecs;
    setTimerAlarm(false);
    setTimerRemaining(nextRem);
    if (timerRunning) {
      setTimerEndAtMs(Date.now() + nextRem * 1000);
      scheduleNativeTimer(HEADER_TIMER_NATIVE_ID, 'Cooking Timer', nextRem);
    }
  };

  const handleTimerStartPause = () => {
    if (timerAlarm) {
      stopHeaderTimerAlarm();
      return;
    }
    if (timerRunning) {
      const rem =
        timerEndAtMs != null
          ? Math.max(0, Math.ceil((timerEndAtMs - Date.now()) / 1000))
          : timerRemaining;
      setTimerRemaining(rem);
      setTimerRunning(false);
      setTimerEndAtMs(null);
      cancelNativeTimer(HEADER_TIMER_NATIVE_ID);
    } else {
      if (timerRemaining === 0) {
        const mins = parseInt(timerInputM, 10) || 0;
        const secs = parseInt(timerInputS, 10) || 0;
        const total = Math.max(0, mins * 60 + secs);
        if (total > 0) {
          startHeaderTimerWithSeconds(total);
        }
      } else {
        startHeaderTimerWithSeconds(timerRemaining);
      }
    }
  };

  const handleStartSuggestion = (seconds: number) => {
    startHeaderTimerWithSeconds(seconds);
  };

  // Close menus when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileDropdownOpen(false);
      }
      if (
        settingsRef.current &&
        !settingsRef.current.contains(target) &&
        !(timerPanelRef.current && timerPanelRef.current.contains(target)) &&
        !(sidebarTimerRef.current && sidebarTimerRef.current.contains(target))
      ) {
        setSettingsDropdownOpen(false);
        setTimerOpen(false);
      }
      if (addRef.current && !addRef.current.contains(target)) {
        setAddDropdownOpen(false);
      }
      if (mobileAddRef.current && !mobileAddRef.current.contains(target)) {
        setMobileAddMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <>
      <header className="glass app-header" style={{ position: 'sticky', top: 0, zIndex: 100, borderBottom: '1px solid var(--border)' }}>
        <div
          className="app-header-container"
          style={{
            maxWidth: 1280,
            margin: '0 auto',
            padding: '0.75rem 1.5rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
          }}
        >
          {/* Brand / Logo */}
          <div
            className="logo header-brand"
            onClick={() => navigate('recipes')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
              cursor: 'pointer',
              fontWeight: 800,
              fontSize: '1.25rem',
              color: 'var(--text-primary)',
              letterSpacing: '-0.02em',
            }}
          >
            <div
              style={{
                background: auth.config?.site_logo_url?.trim() ? 'transparent' : 'var(--accent)',
                color: '#fff',
                padding: auth.config?.site_logo_url?.trim() ? 0 : '0.4rem',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
              }}
            >
              {auth.config?.site_logo_url?.trim() ? (
                <img
                  src={resolveMediaUrl(auth.config.site_logo_url.trim())}
                  alt={auth.config?.site_title?.trim() || 'Logo'}
                  style={{ width: 32, height: 32, objectFit: 'contain', display: 'block', borderRadius: 'var(--radius-md)' }}
                />
              ) : (
                <ChefHat size={22} />
              )}
            </div>
            <span>{auth.config?.site_title?.trim() || 'RustRecipes'}</span>
          </div>

          {/* Global Search Center */}
          <div className="header-search-container" style={{ flex: 1, maxWidth: '420px', position: 'relative' }}>
            <Search size={16} style={{ position: 'absolute', left: '0.85rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              id="header-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search recipes, tags, ingredients... (Ctrl+K)"
              className="header-search-input"
            />
          </div>

          {/* Nav actions */}
          <div className="header-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            {/* Desktop Add Recipe Dropdown (moved to bottom nav on mobile) */}
            <div ref={addRef} className="hide-mobile" style={{ position: 'relative' }}>
              <button
                id="add-recipe-dropdown-btn"
                onClick={() => setAddDropdownOpen(!addDropdownOpen)}
                className="btn btn-primary btn-sm"
                style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}
              >
                <Plus size={16} />
                <span>New Recipe</span>
                <ChevronDown size={14} style={{ opacity: 0.7 }} />
              </button>

              {addDropdownOpen && (
                <div
                  className="dropdown-content glass"
                  style={{
                    display: 'block',
                    position: 'absolute',
                    top: 'calc(100% + 0.5rem)',
                    left: 0,
                    minWidth: '160px',
                    padding: '0.4rem',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border)',
                    background: 'var(--bg-secondary)',
                    boxShadow: 'var(--shadow-lg)',
                    zIndex: 1000,
                  }}
                >
                  <button
                    onClick={() => {
                      setAddDropdownOpen(false);
                      onOpenNewRecipe();
                    }}
                    className="dropdown-item"
                    style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                  >
                    <Plus size={15} />
                    <span>Create New</span>
                  </button>
                  <button
                    onClick={() => {
                      setAddDropdownOpen(false);
                      if (onOpenImport) onOpenImport();
                    }}
                    className="dropdown-item"
                    style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                  >
                    <Wand2 size={15} />
                    <span>Import Recipe</span>
                  </button>
                </div>
              )}
            </div>

            {/* Desktop Sidebar Recipes link */}
            <button
              type="button"
              onClick={() => navigate('recipes')}
              className={`btn btn-sm show-when-sidebar sidebar-nav-item-desktop sidebar-nav-between ${activeView === 'recipes' || activeView === 'recipe-detail' || activeView === 'recipe-edit' ? 'btn-primary' : 'btn-ghost'}`}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <BookOpen size={17} />
                <span>Recipes</span>
              </span>
              <span className="sidebar-count-pill">{recipeCount}</span>
            </button>

            {sectionOrder.map((key) => {
              if (hiddenSections.has(key)) return null;
              if (key === 'meal_plan') {
                return (
                  <button
                    key={key}
                    onClick={() => navigate('meal-plan')}
                    className={`btn btn-sm hide-mobile sidebar-nav-item-desktop sidebar-nav-between ${activeView === 'meal-plan' ? 'btn-primary' : 'btn-ghost'}`}
                    style={{ position: 'relative' }}
                    title="Meal Plan"
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <Calendar size={17} />
                      <span className="show-when-sidebar">Meal Plan</span>
                    </span>
                    {mealPlanCount > 0 && (
                      <span className="sidebar-count-pill header-count-badge">
                        {mealPlanCount}
                      </span>
                    )}
                  </button>
                );
              }
              if (key === 'shopping') {
                return (
                  <button
                    key={key}
                    onClick={() => navigate('shopping-list')}
                    className={`btn btn-sm hide-mobile sidebar-nav-item-desktop sidebar-nav-between ${activeView === 'shopping-list' ? 'btn-primary' : 'btn-ghost'}`}
                    style={{ position: 'relative' }}
                    title="Shopping List"
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <ShoppingCart size={17} />
                      <span className="show-when-sidebar">Shopping List</span>
                    </span>
                    {shoppingListCount > 0 && (
                      <span className="sidebar-count-pill header-count-badge">
                        {shoppingListCount}
                      </span>
                    )}
                  </button>
                );
              }
              if (key === 'temps') {
                return (
                  <button
                    key={key}
                    id="temps-toggle-btn"
                    onClick={() => navigate('temps')}
                    className={`btn btn-sm hide-mobile sidebar-nav-item-desktop ${activeView === 'temps' ? 'btn-primary' : 'btn-ghost'}`}
                    title="Cooking Temperatures"
                  >
                    <Thermometer size={17} />
                    <span className="show-when-sidebar">Cooking Temps</span>
                  </button>
                );
              }
              if (key === 'combustion') {
                return (
                  <button
                    key={key}
                    id="combustion-toggle-btn"
                    onClick={() => navigate('combustion')}
                    className={`btn btn-sm hide-mobile sidebar-nav-item-desktop ${activeView === 'combustion' ? 'btn-primary' : 'btn-ghost'}`}
                    title="Combustion Probe & Cook Histories"
                  >
                    <Activity size={17} />
                    <span className="show-when-sidebar">Combustion Probe</span>
                  </button>
                );
              }
              if (key === 'history') {
                return (
                  <button
                    key={key}
                    id="history-toggle-btn"
                    onClick={() => navigate('history')}
                    className={`btn btn-sm hide-mobile sidebar-nav-item-desktop ${activeView === 'history' ? 'btn-primary' : 'btn-ghost'}`}
                    title="Cooking History & Insights"
                  >
                    <History size={17} />
                    <span className="show-when-sidebar">Cooking History</span>
                  </button>
                );
              }
              return null;
            })}

            <button
              ref={sidebarTimerRef}
              id="sidebar-timer-btn"
              type="button"
              onClick={() => {
                if (timerAlarm) {
                  stopHeaderTimerAlarm();
                } else {
                  setTimerOpen((prev) => {
                    const next = !prev;
                    if (next && sidebarTimerRef.current) {
                      const r = sidebarTimerRef.current.getBoundingClientRect();
                      const panelHeight = 410;
                      const top = Math.max(12, Math.min(r.top, window.innerHeight - panelHeight - 12));
                      setTimerAnchor({ top, left: r.right + 12 });
                    }
                    return next;
                  });
                }
              }}
              className={`btn btn-sm show-when-sidebar sidebar-nav-item-desktop sidebar-nav-between ${timerAlarm ? 'alarm-pulsing' : timerOpen ? 'btn-primary' : 'btn-ghost'}`}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <Clock size={17} />
                <span>Cooking Timer</span>
              </span>
              {timerAlarm ? (
                <span className="badge badge-danger" style={{ fontSize: '0.68rem', padding: '0.1rem 0.4rem' }}>
                  Done!
                </span>
              ) : timerRunning ? (
                <span className="badge badge-accent" style={{ fontSize: '0.68rem', padding: '0.1rem 0.4rem' }}>
                  {formatTimerDisplay(timerRemaining)}
                </span>
              ) : null}
            </button>

            <button
              id="sidebar-settings-btn"
              type="button"
              onClick={() => navigate('settings')}
              className={`btn btn-sm show-when-sidebar sidebar-nav-item-desktop ${activeView === 'settings' ? 'btn-primary' : 'btn-ghost'}`}
            >
              <Settings size={17} />
              <span>Settings</span>
            </button>

            {auth.user?.is_admin && (
              <button
                type="button"
                onClick={() => navigate('admin')}
                className={`btn btn-sm show-when-sidebar sidebar-nav-item-desktop ${activeView === 'admin' || activeView === 'admin_users' || activeView === 'about' ? 'btn-primary' : 'btn-ghost'}`}
              >
                <Shield size={17} />
                <span>Admin Panel</span>
              </button>
            )}

            {/* Desktop Sidebar API Guide link (bottom) */}
            <a
              id="api-guide-link"
              href={`${getAppBase()}/api/docs`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm show-when-sidebar sidebar-nav-item-desktop btn-ghost"
            >
              <BookOpen size={17} />
              <span>API Guide</span>
            </a>

            <div className="sidebar-spacer show-when-sidebar" />

            <div className="header-utility-row">

            {/* Mobile Settings Menu (Cooking Timer + link to Settings) */}
            <div ref={settingsRef} className="hide-when-sidebar" style={{ position: 'relative' }}>
              <button
                id="settings-dropdown-btn"
                onClick={() => {
                  if (timerAlarm) {
                    stopHeaderTimerAlarm();
                  } else {
                    setSettingsDropdownOpen((prev) => !prev);
                  }
                }}
                className={`btn btn-ghost btn-sm ${timerAlarm ? 'alarm-pulsing' : ''}`}
                title="Settings"
                style={{
                  position: 'relative',
                  padding: '0.45rem',
                  background: settingsDropdownOpen || timerOpen ? 'var(--surface-hover)' : 'transparent',
                }}
              >
                <Settings size={18} />
                {(timerRunning || wakeLockActive) && (
                  <span
                    style={{
                      position: 'absolute',
                      top: '-2px',
                      right: '-2px',
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      background: 'var(--accent)',
                    }}
                  />
                )}
              </button>

              {settingsDropdownOpen && (
                <div
                  id="settings-dropdown"
                  className="dropdown-content dropdown-menu glass"
                  style={{
                    display: 'block',
                    position: 'absolute',
                    top: 'calc(100% + 0.5rem)',
                    right: 0,
                    minWidth: '235px',
                    padding: '0.5rem',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border)',
                    background: 'var(--bg-secondary)',
                    boxShadow: 'var(--shadow-lg)',
                    zIndex: 1000,
                  }}
                >
                  <div style={{ padding: '0.35rem 0.75rem', borderBottom: '1px solid var(--border)', marginBottom: '0.35rem', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Settings & Tools
                  </div>

                  {/* Cooking Timer Toggle */}
                  <button
                    id="timer-toggle-btn"
                    type="button"
                    onClick={() => {
                      if (timerAlarm) {
                        stopHeaderTimerAlarm();
                      } else {
                        setTimerOpen((prev) => !prev);
                      }
                    }}
                    className={`dropdown-item ${timerAlarm ? 'alarm-pulsing' : ''}`}
                    style={{ justifyContent: 'space-between' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <Clock size={16} />
                      <span>Cooking Timer</span>
                    </span>
                    {timerRunning && (
                      <span className="badge badge-accent" style={{ fontSize: '0.7rem', padding: '0.1rem 0.4rem' }}>
                        {formatTimerDisplay(timerRemaining)}
                      </span>
                    )}
                  </button>

                  {/* User Settings Link */}
                  <button
                    id="open-user-settings-btn"
                    type="button"
                    onClick={() => {
                      setSettingsDropdownOpen(false);
                      navigate('settings');
                    }}
                    className="dropdown-item"
                    title="Open User Settings"
                    style={{ justifyContent: 'space-between' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <Settings size={16} />
                      <span>Settings</span>
                    </span>
                  </button>
                </div>
              )}
            </div>

              {/* Timer Panel (portaled to body so backdrop-filter on sidebar never clips or offsets fixed positioning) */}
              {timerOpen && createPortal(
                <div
                  ref={timerPanelRef}
                  id="timer-panel"
                  className="card glass"
                  style={{
                    position: 'fixed',
                    ...(window.innerWidth > 900
                      ? timerAnchor
                        ? { top: `${timerAnchor.top}px`, left: `${timerAnchor.left}px` }
                        : { bottom: '1.25rem', left: '264px' }
                      : { top: '4.25rem', right: '1rem' }),
                    minWidth: '260px',
                    width: 'min(320px, calc(100vw - 2rem))',
                    maxHeight: 'calc(100vh - 24px)',
                    overflowY: 'auto',
                    padding: '1.15rem',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--shadow-lg)',
                    zIndex: 1001,
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                    <span style={{ fontWeight: 700, fontSize: '0.95rem' }}>Cooking Timer</span>
                    <button onClick={() => setTimerOpen(false)} className="btn btn-ghost btn-sm" style={{ padding: '0.25rem' }}>
                      <X size={16} />
                    </button>
                  </div>

                  <div
                    id="timer-display"
                    style={{
                      fontSize: '2rem',
                      fontWeight: 800,
                      textAlign: 'center',
                      fontFamily: 'monospace',
                      marginBottom: '0.75rem',
                      color: timerAlarm ? 'var(--danger)' : 'var(--text-primary)',
                    }}
                  >
                    {formatTimerDisplay(timerRemaining)}
                  </div>

                  {/* Quick tap presets (start immediately when idle, or add time while running/paused) */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(3, 1fr)',
                      gap: '0.4rem',
                      marginBottom: '0.75rem',
                    }}
                  >
                    {timerRemaining === 0 && !timerRunning ? (
                      [
                        { label: '1m', secs: 60 },
                        { label: '3m', secs: 180 },
                        { label: '5m', secs: 300 },
                        { label: '10m', secs: 600 },
                        { label: '15m', secs: 900 },
                        { label: '30m', secs: 1800 },
                      ].map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => handleStartSuggestion(p.secs)}
                          className="btn btn-secondary btn-sm"
                          style={{ minHeight: 38, fontWeight: 600, justifyContent: 'center' }}
                        >
                          {p.label}
                        </button>
                      ))
                    ) : (
                      [
                        { label: '+30s', secs: 30 },
                        { label: '+1m', secs: 60 },
                        { label: '+5m', secs: 300 },
                      ].map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => handleTimerAddSeconds(p.secs)}
                          className="btn btn-secondary btn-sm"
                          style={{ minHeight: 38, fontWeight: 600, justifyContent: 'center' }}
                        >
                          {p.label}
                        </button>
                      ))
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.75rem', alignItems: 'center' }}>
                    <input
                      id="timer-m"
                      type="number"
                      inputMode="numeric"
                      min="0"
                      placeholder="Min"
                      value={timerInputM}
                      onChange={(e) => setTimerInputM(e.target.value)}
                      className="input"
                      style={{ flex: 1, minWidth: 0, padding: '0.5rem 0.45rem', fontSize: '0.9rem', textAlign: 'center' }}
                    />
                    <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>:</span>
                    <input
                      id="timer-s"
                      type="number"
                      inputMode="numeric"
                      min="0"
                      placeholder="Sec"
                      value={timerInputS}
                      onChange={(e) => setTimerInputS(e.target.value)}
                      className="input"
                      style={{ flex: 1, minWidth: 0, padding: '0.5rem 0.45rem', fontSize: '0.9rem', textAlign: 'center' }}
                    />
                    <button
                      id="timer-start-btn"
                      onClick={handleTimerStartPause}
                      className="btn btn-primary btn-sm"
                      style={{ padding: '0.5rem 0.85rem', minHeight: 38 }}
                    >
                      {timerAlarm ? 'Stop Alarm' : timerRunning ? 'Pause' : 'Start'}
                    </button>
                    {(timerRemaining > 0 || timerRunning) && !timerAlarm && (
                      <button
                        id="timer-reset-btn"
                        type="button"
                        onClick={handleTimerReset}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.5rem 0.65rem', minHeight: 38 }}
                      >
                        Reset
                      </button>
                    )}
                  </div>

                  {/* Suggestions */}
                  <div id="timer-suggestions" style={{ borderTop: '1px solid var(--border-color)', paddingTop: '0.75rem' }}>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.4rem' }}>
                      Suggestions:
                    </span>
                    <div id="suggestion-list" style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                      <button
                        onClick={() => handleStartSuggestion(300)}
                        className="btn btn-secondary btn-sm"
                        style={{ fontSize: '0.8rem', justifyContent: 'flex-start' }}
                      >
                        5 mins
                      </button>
                      <button
                        onClick={() => handleStartSuggestion(activeRecipeCookTime ? 1800 : 600)}
                        className="btn btn-secondary btn-sm"
                        style={{ fontSize: '0.8rem', justifyContent: 'flex-start' }}
                      >
                        {activeRecipeCookTime ? `Cook time (${activeRecipeCookTime})` : '10 mins'}
                      </button>
                    </div>
                  </div>
                </div>,
                document.body
              )}

            {!auth.user && (
              <button
                id="modern-login-btn"
                onClick={onOpenLogin}
                className="btn btn-secondary btn-sm login-btn"
                style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}
              >
                <LogIn size={16} />
                <span>Login</span>
              </button>
            )}

            {/* Account Management Dropdown */}
            <div ref={profileRef} style={{ position: 'relative' }}>
              <button
                id="profile-dropdown-btn"
                onClick={() => setProfileDropdownOpen((prev) => !prev)}
                className="btn btn-ghost btn-sm"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  padding: '0.35rem 0.6rem',
                  borderRadius: 'var(--radius-md)',
                  background: profileDropdownOpen ? 'var(--surface-hover)' : 'transparent',
                }}
                title="Account Management"
              >
                <div
                  style={{
                    width: '24px',
                    height: '24px',
                    borderRadius: '50%',
                    background: auth.user ? (auth.user.is_admin ? 'var(--accent)' : 'var(--surface-hover)') : 'var(--border-color)',
                    color: auth.user ? (auth.user.is_admin ? '#fff' : 'var(--text-primary)') : 'var(--text-muted)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontWeight: 700,
                    fontSize: '0.75rem',
                    overflow: 'hidden',
                  }}
                >
                  {auth.user?.avatar_url ? (
                    <img
                      src={auth.user.avatar_url}
                      alt={auth.user.email}
                      referrerPolicy="no-referrer"
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  ) : auth.user ? (
                    auth.user.email.charAt(0).toUpperCase()
                  ) : (
                    <ChefHat size={14} />
                  )}
                </div>
                <span
                  className="hide-mobile"
                  style={{
                    maxWidth: '120px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: '0.85rem',
                  }}
                >
                  {auth.user ? auth.user.email : 'Account'}
                </span>
                <ChevronDown size={14} style={{ opacity: 0.7 }} />
              </button>

              {/* Profile / Account Management Dropdown */}
              {profileDropdownOpen && (
                <div
                  id="profile-dropdown"
                  className="dropdown-content dropdown-menu glass"
                  style={{
                    display: 'block',
                    position: 'absolute',
                    top: 'calc(100% + 0.5rem)',
                    right: 0,
                    minWidth: '220px',
                    padding: '0.5rem',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border)',
                    background: 'var(--bg-secondary)',
                    boxShadow: 'var(--shadow-lg)',
                    zIndex: 1000,
                  }}
                >
                  {auth.user ? (
                    <>
                      <div style={{ padding: '0.4rem 0.75rem', borderBottom: '1px solid var(--border)', marginBottom: '0.35rem' }}>
                        <div style={{ fontWeight: 600, fontSize: '0.8rem', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {auth.user.email}
                        </div>
                        {auth.user.is_admin && (
                          <span className="badge" style={{ fontSize: '0.65rem', padding: '0.1rem 0.35rem', background: 'rgba(249, 115, 22, 0.15)', color: 'var(--accent)', border: 'none' }}>
                            Admin
                          </span>
                        )}
                      </div>

                      <button
                        id="user-settings-menu-btn"
                        onClick={() => {
                          setProfileDropdownOpen(false);
                          navigate('settings');
                        }}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                      >
                        <Settings size={16} />
                        <span>Settings</span>
                      </button>

                      {!hiddenSections.has('temps') && (
                      <button
                        id="mobile-menu-temps-btn"
                        type="button"
                        onClick={() => {
                          setProfileDropdownOpen(false);
                          navigate('temps');
                        }}
                        className="dropdown-item hide-when-sidebar"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                      >
                        <Thermometer size={16} />
                        <span>Cooking Temps</span>
                      </button>
                      )}

                      {!hiddenSections.has('history') && (
                      <button
                        id="mobile-menu-history-btn"
                        type="button"
                        onClick={() => {
                          setProfileDropdownOpen(false);
                          navigate('history');
                        }}
                        className="dropdown-item hide-when-sidebar"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                      >
                        <History size={16} />
                        <span>Cooking History</span>
                      </button>
                      )}

                      <a
                        href={`${getAppBase()}/api/docs`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setProfileDropdownOpen(false)}
                        className="dropdown-item hide-when-sidebar mobile-api-guide-link"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', textDecoration: 'none', color: 'inherit' }}
                      >
                        <BookOpen size={16} />
                        <span>API Guide</span>
                      </a>

                      {auth.user.is_admin && (
                        <button
                          id="manage-users-menu-btn"
                          onClick={() => {
                            setProfileDropdownOpen(false);
                            navigate('admin');
                          }}
                          className="dropdown-item"
                          style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                        >
                          <Shield size={16} />
                          <span>Admin Panel</span>
                        </button>
                      )}

                      <div style={{ height: '1px', background: 'var(--border-color)', margin: '0.35rem 0' }} />

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          setProfileDropdownOpen(false);
                          onLogout();
                        }}
                      >
                        <button
                          type="submit"
                          className="dropdown-item"
                          style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', color: 'var(--danger)' }}
                        >
                          <LogOut size={16} />
                          <span>Logout</span>
                        </button>
                      </form>
                    </>
                  ) : (
                    <>
                      <a
                        href={`${getAppBase()}/api/docs`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setProfileDropdownOpen(false)}
                        className="dropdown-item hide-when-sidebar mobile-api-guide-link"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', textDecoration: 'none', color: 'inherit' }}
                      >
                        <BookOpen size={16} />
                        <span>API Guide</span>
                      </a>

                      <div style={{ height: '1px', background: 'var(--border-color)', margin: '0.35rem 0' }} />
                      <a
                        href="/login"
                        onClick={(e) => {
                          e.preventDefault();
                          setProfileDropdownOpen(false);
                          onOpenLogin();
                        }}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', textDecoration: 'none', color: 'inherit' }}
                      >
                        <LogIn size={16} />
                        <span>Login</span>
                      </a>
                    </>
                  )}
                </div>
              )}
            </div>
            </div>
          </div>
        </div>
      </header>

      {/* Mobile App-Style Bottom Navigation Bar */}
      <nav
        id="mobile-bottom-nav"
        className="mobile-bottom-nav show-mobile-only"
        aria-label="Mobile Navigation"
      >
        <button
          id="mobile-nav-recipes"
          type="button"
          onClick={() => navigate('recipes')}
          className={`mobile-nav-item ${activeView === 'recipes' || activeView === 'recipe-detail' ? 'active' : ''}`}
        >
          <Utensils size={20} />
          <span>Recipes</span>
        </button>

        {renderMobileNavItem(mobileNavItems[0])}

        <div ref={mobileAddRef} style={{ position: 'relative', display: 'flex', justifyContent: 'center' }}>
          <button
            id="mobile-nav-add"
            type="button"
            onClick={() => setMobileAddMenuOpen((prev) => !prev)}
            className={`mobile-nav-item ${activeView === 'recipe-edit' ? 'active' : ''}`}
          >
            <div className="mobile-nav-fab">
              <Plus size={20} />
            </div>
            <span>New</span>
          </button>

          {mobileAddMenuOpen && (
            <div
              className="dropdown-content glass"
              style={{
                position: 'absolute',
                bottom: 'calc(100% + 0.6rem)',
                left: '50%',
                transform: 'translateX(-50%)',
                minWidth: '170px',
                padding: '0.4rem',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border)',
                background: 'var(--bg-secondary)',
                boxShadow: 'var(--shadow-lg)',
                zIndex: 1002,
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setMobileAddMenuOpen(false);
                  onOpenNewRecipe();
                }}
                className="dropdown-item"
              >
                <Plus size={15} />
                <span>Create New</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileAddMenuOpen(false);
                  if (onOpenImport) onOpenImport();
                }}
                className="dropdown-item"
              >
                <Wand2 size={15} />
                <span>Import Recipe</span>
              </button>
            </div>
          )}
        </div>

        {mobileNavItems.slice(1, 3).map((k) => renderMobileNavItem(k))}
      </nav>
    </>
  );
};
