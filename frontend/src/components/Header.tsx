import React, { useState, useEffect, useRef } from 'react';
import {
  ChefHat,
  Plus,
  ShoppingCart,
  Calendar,
  LogIn,
  LogOut,
  Key,
  KeyRound,
  Moon,
  Sun,
  BookOpen,
  Search,
  Download,
  Shield,
  ChevronDown,
  Thermometer,
  Clock,
  X,
  Wand2,
  Lightbulb,
  Settings,
  Utensils,
  Info,
} from 'lucide-react';
import type { AuthState } from '../types';
import { getAppBase } from '../api';

interface HeaderProps {
  auth: AuthState;
  activeView: string;
  setActiveView: (view: string) => void;
  onNavigate?: (view: string, id?: string) => void;
  shoppingListCount: number;
  mealPlanCount: number;
  onOpenLogin: () => void;
  onOpenPasskeys: () => void;
  onOpenApiTokens?: () => void;
  onLogout: () => void;
  onOpenNewRecipe: () => void;
  onOpenImport?: () => void;
  theme: 'dark' | 'light';
  setTheme: (t: 'dark' | 'light') => void;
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
  onOpenLogin,
  onOpenPasskeys,
  onOpenApiTokens,
  onLogout,
  onOpenNewRecipe,
  onOpenImport,
  theme,
  setTheme,
  searchQuery,
  setSearchQuery,
  activeRecipeCookTime,
}) => {
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [settingsDropdownOpen, setSettingsDropdownOpen] = useState(false);
  const [timerOpen, setTimerOpen] = useState(false);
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

  // Quick timer state
  const [timerInputS, setTimerInputS] = useState('');
  const [timerRemaining, setTimerRemaining] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const [timerAlarm, setTimerAlarm] = useState(false);

  const profileRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const mobileAddRef = useRef<HTMLDivElement>(null);

  // WakeLock Effect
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

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [wakeLockActive, timerRunning]);

  const toggleWakeLock = async () => {
    if (!('wakeLock' in navigator)) {
      alert('Your browser does not support keeping the screen on.');
      return;
    }
    const next = !wakeLockActive;
    setWakeLockActive(next);
    localStorage.setItem('manualWakeLock', String(next));
  };

  // Timer countdown
  useEffect(() => {
    let interval: any = null;
    if (timerRunning && timerRemaining > 0) {
      interval = setInterval(() => {
        setTimerRemaining((prev) => {
          if (prev <= 1) {
            setTimerRunning(false);
            setTimerAlarm(true);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [timerRunning, timerRemaining]);

  const formatTimerDisplay = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const handleTimerStartPause = () => {
    if (timerAlarm) {
      setTimerAlarm(false);
      setTimerRemaining(0);
      setTimerRunning(false);
      return;
    }
    if (timerRunning) {
      setTimerRunning(false);
    } else {
      if (timerRemaining === 0) {
        const secs = parseInt(timerInputS, 10) || 0;
        if (secs > 0) {
          setTimerRemaining(secs);
          setTimerRunning(true);
        }
      } else {
        setTimerRunning(true);
      }
    }
  };

  const handleStartSuggestion = (seconds: number) => {
    setTimerAlarm(false);
    setTimerRemaining(seconds);
    setTimerRunning(true);
  };

  // Close menus when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileDropdownOpen(false);
      }
      if (settingsRef.current && !settingsRef.current.contains(target)) {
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
                background: 'var(--accent)',
                color: '#fff',
                padding: '0.4rem',
                borderRadius: 'var(--radius-md)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <ChefHat size={22} />
            </div>
            <span>RustRecipes</span>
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

            {/* Desktop Cooking Temperatures Page Button (moved to bottom nav on mobile) */}
            <button
              id="temps-toggle-btn"
              onClick={() => navigate('temps')}
              className={`btn btn-sm hide-mobile ${activeView === 'temps' ? 'btn-primary' : 'btn-ghost'}`}
              title="Cooking Temperatures"
              style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.45rem' }}
            >
              <Thermometer size={18} />
            </button>

            {/* Desktop Meal Plan (shown in left sidebar on >=900px and bottom nav on mobile) */}
            <button
              onClick={() => navigate('meal-plan')}
              className={`btn btn-sm hide-mobile hide-when-sidebar ${activeView === 'meal-plan' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ position: 'relative', padding: '0.45rem' }}
              title="Meal Plan"
            >
              <Calendar size={18} />
              {mealPlanCount > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: '-4px',
                    right: '-4px',
                    background: 'var(--accent)',
                    color: '#fff',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    width: '18px',
                    height: '18px',
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {mealPlanCount}
                </span>
              )}
            </button>

            {/* Desktop Shopping List (shown in left sidebar on >=900px and bottom nav on mobile) */}
            <button
              onClick={() => navigate('shopping-list')}
              className={`btn btn-sm hide-mobile hide-when-sidebar ${activeView === 'shopping-list' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ position: 'relative', padding: '0.45rem' }}
              title="Shopping List"
            >
              <ShoppingCart size={18} />
              {shoppingListCount > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    top: '-4px',
                    right: '-4px',
                    background: 'var(--accent)',
                    color: '#fff',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    width: '18px',
                    height: '18px',
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {shoppingListCount}
                </span>
              )}
            </button>

            {/* Settings Menu (Cooking Timer, WakeLock, Dark Mode toggle) */}
            <div ref={settingsRef} style={{ position: 'relative' }}>
              <button
                id="settings-dropdown-btn"
                onClick={() => {
                  if (timerAlarm) {
                    setTimerAlarm(false);
                    setTimerRemaining(0);
                    setTimerRunning(false);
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
                        setTimerAlarm(false);
                        setTimerRemaining(0);
                        setTimerRunning(false);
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

                  {/* WakeLock Toggle */}
                  <button
                    id="wakelock-btn"
                    type="button"
                    onClick={toggleWakeLock}
                    className="dropdown-item"
                    title={wakeLockActive ? 'Screen Awake (Active)' : 'Keep Screen On'}
                    style={{ justifyContent: 'space-between' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      <Lightbulb size={16} color={wakeLockActive ? 'var(--accent)' : undefined} />
                      <span>Keep Screen On</span>
                    </span>
                    <span
                      className={`badge ${wakeLockActive ? 'badge-accent' : ''}`}
                      style={{ fontSize: '0.7rem', padding: '0.1rem 0.45rem' }}
                    >
                      {wakeLockActive ? 'On' : 'Off'}
                    </span>
                  </button>

                  {/* Dark Mode / Theme Toggle */}
                  <button
                    id="theme-toggle-btn"
                    type="button"
                    onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                    className="dropdown-item"
                    title="Toggle theme"
                    style={{ justifyContent: 'space-between' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                      {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
                      <span>Dark Mode</span>
                    </span>
                    <span
                      className={`badge ${theme === 'dark' ? 'badge-accent' : ''}`}
                      style={{ fontSize: '0.7rem', padding: '0.1rem 0.45rem' }}
                    >
                      {theme === 'dark' ? 'On' : 'Off'}
                    </span>
                  </button>
                </div>
              )}

              {/* Timer Panel */}
              {timerOpen && (
                <div
                  id="timer-panel"
                  className="card glass"
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 0.5rem)',
                    right: 0,
                    minWidth: '260px',
                    padding: '1.25rem',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--shadow-lg)',
                    zIndex: 1001,
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                    <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>Cooking Timer</span>
                    <button onClick={() => setTimerOpen(false)} className="btn btn-ghost btn-sm" style={{ padding: '0.2rem' }}>
                      <X size={15} />
                    </button>
                  </div>

                  <div
                    id="timer-display"
                    style={{
                      fontSize: '1.75rem',
                      fontWeight: 800,
                      textAlign: 'center',
                      fontFamily: 'monospace',
                      marginBottom: '1rem',
                      color: timerAlarm ? 'var(--danger)' : 'var(--text-primary)',
                    }}
                  >
                    {formatTimerDisplay(timerRemaining)}
                  </div>

                  <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
                    <input
                      id="timer-s"
                      type="number"
                      min="0"
                      placeholder="Secs"
                      value={timerInputS}
                      onChange={(e) => setTimerInputS(e.target.value)}
                      className="input"
                      style={{ flex: 1, padding: '0.4rem', fontSize: '0.85rem' }}
                    />
                    <button
                      id="timer-start-btn"
                      onClick={handleTimerStartPause}
                      className="btn btn-primary btn-sm"
                      style={{ padding: '0.4rem 0.8rem' }}
                    >
                      {timerAlarm ? 'Stop Alarm' : timerRunning ? 'Pause' : 'Start'}
                    </button>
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
                </div>
              )}
            </div>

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
                  }}
                >
                  {auth.user ? auth.user.email.charAt(0).toUpperCase() : <ChefHat size={14} />}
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
                        id="manage-passkeys-btn"
                        onClick={() => {
                          setProfileDropdownOpen(false);
                          onOpenPasskeys();
                        }}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                      >
                        <Key size={16} />
                        <span>Manage Passkeys</span>
                      </button>

                      <button
                        id="manage-api-tokens-btn"
                        onClick={() => {
                          setProfileDropdownOpen(false);
                          onOpenApiTokens?.();
                        }}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                      >
                        <KeyRound size={16} />
                        <span>API Tokens</span>
                      </button>

                      <a
                        id="modern-export-data-btn"
                        href={`${getAppBase()}/api/v1/user/export`}
                        download
                        onClick={() => setProfileDropdownOpen(false)}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', textDecoration: 'none', color: 'inherit' }}
                      >
                        <Download size={16} />
                        <span>Export My Data (JSON)</span>
                      </a>

                      <a
                        id="api-guide-link"
                        href={`${getAppBase()}/api/docs`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setProfileDropdownOpen(false)}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', textDecoration: 'none', color: 'inherit' }}
                      >
                        <BookOpen size={16} />
                        <span>API Guide</span>
                      </a>

                      <button
                        id="about-menu-btn"
                        onClick={() => {
                          setProfileDropdownOpen(false);
                          navigate('about');
                        }}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                      >
                        <Info size={16} />
                        <span>About</span>
                      </button>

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
                        id="api-guide-link"
                        href={`${getAppBase()}/api/docs`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setProfileDropdownOpen(false)}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem', textDecoration: 'none', color: 'inherit' }}
                      >
                        <BookOpen size={16} />
                        <span>API Guide</span>
                      </a>

                      <button
                        id="about-menu-btn"
                        onClick={() => {
                          setProfileDropdownOpen(false);
                          navigate('about');
                        }}
                        className="dropdown-item"
                        style={{ width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem' }}
                      >
                        <Info size={16} />
                        <span>About</span>
                      </button>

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

        <button
          id="mobile-nav-meal-plan"
          type="button"
          onClick={() => navigate('meal-plan')}
          className={`mobile-nav-item ${activeView === 'meal-plan' ? 'active' : ''}`}
        >
          <div style={{ position: 'relative', display: 'inline-flex' }}>
            <Calendar size={20} />
            {mealPlanCount > 0 && (
              <span className="mobile-nav-badge">{mealPlanCount}</span>
            )}
          </div>
          <span>Plan</span>
        </button>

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

        <button
          id="mobile-nav-shopping"
          type="button"
          onClick={() => navigate('shopping-list')}
          className={`mobile-nav-item ${activeView === 'shopping-list' ? 'active' : ''}`}
        >
          <div style={{ position: 'relative', display: 'inline-flex' }}>
            <ShoppingCart size={20} />
            {shoppingListCount > 0 && (
              <span className="mobile-nav-badge">{shoppingListCount}</span>
            )}
          </div>
          <span>Shop</span>
        </button>

        <button
          id="mobile-nav-temps"
          type="button"
          onClick={() => navigate('temps')}
          className={`mobile-nav-item ${activeView === 'temps' ? 'active' : ''}`}
        >
          <Thermometer size={20} />
          <span>Temps</span>
        </button>
      </nav>
    </>
  );
};
