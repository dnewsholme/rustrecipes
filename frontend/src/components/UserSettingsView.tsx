import React, { useState, useEffect } from 'react';
import {
  TOGGLEABLE_SECTIONS,
  hydrateLayoutFromPreferences,
  moveSection,
  reorderSection,
  resetSectionsLayout,
  serializeLayoutPrefs,
  setSectionHidden,
  toggleMobileNavItem,
  useHiddenSections,
  useMobileNavItems,
  useSectionOrder,
  type ToggleableSection,
} from '../utils/sections';
import { checkPwaManifestHealth, type PwaManifestHealth } from '../utils/pwa';
import {
  getNativeAppHealth,
  getNativeBackgroundSyncInfo,
  getNativeBiometricState,
  getNativeBiometricTokenId,
  getNativeExactAlarmStatus,
  isNativeAndroidBleAvailable,
  openNativeAppHealthAction,
  requestNativeExactAlarmPermission,
  setNativeBackgroundSyncInterval,
  setNativeBiometricLock,
  setNativeBiometricToken,
  triggerNativeBackgroundSync,
  type NativeAppHealthReport,
} from '../utils/nativeBle';
import {
  ArrowLeft,
  Moon,
  Sun,
  Lightbulb,
  Users,
  Key,
  KeyRound,
  Copy,
  Check,
  UserPlus,
  Trash2,
  Scale,
  LogOut,
  Thermometer,
  ShoppingCart,
  Home,
  Download,
  Mail,
  Bell,
} from 'lucide-react';
import type { AuthState, UserPreferences } from '../types';
import { api, getAppBase } from '../api';
import { ACCENT_PRESETS, THEME_PRESETS, applyAccentColor, isLightTheme, type ThemeId } from '../utils/theme';

interface UserSettingsViewProps {
  auth: AuthState;
  theme: ThemeId;
  setTheme: (t: ThemeId) => void;
  prefs: UserPreferences;
  setPrefs: (p: UserPreferences) => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
  onBack: () => void;
  onOpenPasskeys: () => void;
  onOpenApiTokens: () => void;
}

export const UserSettingsView: React.FC<UserSettingsViewProps> = ({
  auth,
  theme,
  setTheme,
  prefs,
  setPrefs,
  canInstallPwa = false,
  onInstallPwa,
  onBack,
  onOpenPasskeys,
  onOpenApiTokens,
}) => {
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(() => {
    return localStorage.getItem('manualWakeLock') === 'true';
  });
  const [manifestHealth, setManifestHealth] = useState<PwaManifestHealth | null>(null);
  const [biometricState, setBiometricState] = useState(() => getNativeBiometricState());
  const [bgSyncInfo, setBgSyncInfo] = useState(() => getNativeBackgroundSyncInfo());
  const [appHealth, setAppHealth] = useState<NativeAppHealthReport | null>(() => getNativeAppHealth());

  const refreshAppHealth = () => {
    setAppHealth(getNativeAppHealth());
    setBgSyncInfo(getNativeBackgroundSyncInfo());
  };

  useEffect(() => {
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        setAppHealth(getNativeAppHealth());
        setBgSyncInfo(getNativeBackgroundSyncInfo());
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, []);

  useEffect(() => {
    if (isNativeAndroidBleAvailable()) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches) return;
    let cancelled = false;
    checkPwaManifestHealth().then((result) => {
      if (!cancelled) setManifestHealth(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [savingPref, setSavingPref] = useState(false);
  const [pantryInput, setPantryInput] = useState(prefs.excluded_pantry || '');
  const [allergensInput, setAllergensInput] = useState(prefs.allergens || '');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Household state
  const hiddenSections = useHiddenSections();
  const sectionOrder = useSectionOrder();
  const mobileNavItems = useMobileNavItems();
  const [dragSectionKey, setDragSectionKey] = useState<ToggleableSection | null>(null);
  const [activeTab, setActiveTab] = useState<'general' | 'layout' | 'household' | 'security'>('general');
  const [household, setHousehold] = useState<any | null>(null);
  const [pendingInvites, setPendingInvites] = useState<any[]>([]);
  const [loadingHousehold, setLoadingHousehold] = useState(false);
  const [hhName, setHhName] = useState('');
  const [hhCode, setHhCode] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [userDirectory, setUserDirectory] = useState<Array<{ id: string; email: string }>>([]);
  const [copiedCode, setCopiedCode] = useState(false);

  // Password state
  const [hasPassword, setHasPassword] = useState<boolean>(true);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [accentColor, setAccentColor] = useState<string>(
    () => localStorage.getItem('accent_color') || auth.config?.site_accent_color || 'amber'
  );

  // OAuth Grants & Linked Accounts & MFA & Sessions
  const [oauthGrants, setOauthGrants] = useState<any[]>([]);
  const [sessions, setSessions] = useState<import('../types').UserSessionInfo[]>([]);
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaRecoveryRemaining, setMfaRecoveryRemaining] = useState(0);
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauth_url: string; qr_data_url: string } | null>(null);
  const [mfaCodeInput, setMfaCodeInput] = useState('');
  const [mfaDisableCode, setMfaDisableCode] = useState('');
  const [mfaNewRecoveryCodes, setMfaNewRecoveryCodes] = useState<string[] | null>(null);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [linkedAccounts, setLinkedAccounts] = useState<
    Array<{ id: string; provider: string; provider_email: string; linked_at: number }>
  >([]);
  const [linkProviders, setLinkProviders] = useState({
    oidc_enabled: false,
    oidc_provider_name: 'OIDC',
    google_enabled: false,
  });

  const loadLinkedAccounts = async () => {
    if (!auth.user) return;
    try {
      const res = await api.listLinkedAccounts();
      setLinkedAccounts(res.accounts || []);
      if (typeof res.has_password === 'boolean') {
        setHasPassword(res.has_password);
      }
      setLinkProviders({
        oidc_enabled: res.oidc_enabled,
        oidc_provider_name: res.oidc_provider_name || 'OIDC',
        google_enabled: res.google_enabled,
      });
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setPantryInput(prefs.excluded_pantry || '');
  }, [prefs.excluded_pantry]);

  useEffect(() => {
    setAllergensInput(prefs.allergens || '');
  }, [prefs.allergens]);

  const showNotice = (kind: 'ok' | 'err', text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => setNotice(null), 4000);
  };

  const loadHousehold = async () => {
    if (!auth.user) return;
    setLoadingHousehold(true);
    try {
      const res = await api.getHousehold();
      setHousehold(res.household || null);
      setPendingInvites(Array.isArray(res.pending_invites) ? res.pending_invites : []);
    } catch {
      // ignore
    } finally {
      setLoadingHousehold(false);
    }
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linked = params.get('linked');
    const linkErr = params.get('link_error');
    if (linked) {
      showNotice('ok', `Successfully linked ${linked.toUpperCase()} account.`);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (linkErr) {
      showNotice('err', `Could not link account: ${linkErr}`);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (auth.user) {
      loadHousehold();
      loadLinkedAccounts();
      api.listSessions().then((res) => setSessions(res.sessions || [])).catch(() => {});
      api.getMfaStatus()
        .then((res) => {
          setMfaEnabled(res.enabled);
          setMfaRecoveryRemaining(res.recovery_codes_remaining || 0);
        })
        .catch(() => {});
      api.listUserDirectory().then((res) => setUserDirectory(res.users || [])).catch(() => {});
      fetch(`${getAppBase()}/auth/oauth/grants`)
        .then((r) => (r.ok ? r.json() : { grants: [] }))
        .then((d) => setOauthGrants(d.grants || []))
        .catch(() => {});
    }
  }, [auth.user?.id]);

  const toggleWakeLock = () => {
    if (!('wakeLock' in navigator)) {
      showNotice('err', 'Your browser does not support keeping the screen on.');
      return;
    }
    const next = !wakeLockActive;
    setWakeLockActive(next);
    localStorage.setItem('manualWakeLock', String(next));
    window.dispatchEvent(new Event('storage'));
    showNotice('ok', next ? 'Screen wake lock enabled.' : 'Screen wake lock disabled.');
  };

  const updatePrefs = async (patch: Partial<UserPreferences>, successMsg?: string) => {
    const next: UserPreferences = { ...prefs, ...patch };
    setPrefs(next);
    localStorage.setItem('user_prefs_v1', JSON.stringify(next));
    localStorage.setItem('defaultUnit', next.default_unit);
    localStorage.setItem('wakelock_auto', String(next.auto_wakelock_cook));
    localStorage.setItem('shopping_group_by_aisle', String(next.shopping_group_by_aisle));
    localStorage.setItem('timer_sound_enabled', String(next.timer_sound));

    if (!auth.user) {
      showNotice('ok', successMsg || 'Settings updated.');
      return;
    }
    setSavingPref(true);
    try {
      const saved = await api.saveUserPreferences(next);
      setPrefs(saved);
      hydrateLayoutFromPreferences(saved);
      localStorage.setItem('user_prefs_v1', JSON.stringify(saved));
      showNotice('ok', successMsg || 'Settings saved.');
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to save settings.');
    } finally {
      setSavingPref(false);
    }
  };

  const handleCreateHousehold = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.createHousehold(hhName.trim() || 'My Household');
      setHousehold(res.household);
      setHhName('');
      showNotice('ok', `Created household "${res.household.name}".`);
    } catch (err: any) {
      showNotice('err', err.message || 'Failed to create household.');
    }
  };

  const handleJoinHousehold = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hhCode.trim()) return;
    try {
      const res = await api.joinHousehold(hhCode.trim());
      setHousehold(res.household);
      setHhCode('');
      showNotice('ok', `Joined household "${res.household.name}".`);
    } catch (err: any) {
      showNotice('err', err.message || 'Invalid invite code.');
    }
  };

  const handleAddMemberByEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberEmail.trim()) return;
    try {
      const res = await api.addHouseholdMember(memberEmail.trim());
      if (res.household) setHousehold(res.household);
      setMemberEmail('');
      if (res.invited) {
        showNotice('ok', 'Invitation sent.');
        loadHousehold();
      } else {
        showNotice('ok', 'Added user to your household.');
      }
    } catch (err: any) {
      showNotice('err', err.message || 'Could not add user to household.');
    }
  };

  const handleAcceptInvite = async (inviteId: string) => {
    try {
      const res = await api.acceptHouseholdInvite(inviteId);
      setHousehold(res.household || null);
      setPendingInvites((prev) => prev.filter((inv) => inv.id !== inviteId));
      showNotice('ok', 'Joined household.');
    } catch (err: any) {
      showNotice('err', err.message || 'Failed to accept invitation.');
    }
  };

  const handleDeclineInvite = async (inviteId: string) => {
    try {
      await api.declineHouseholdInvite(inviteId);
      setPendingInvites((prev) => prev.filter((inv) => inv.id !== inviteId));
      showNotice('ok', 'Invitation declined.');
    } catch (err: any) {
      showNotice('err', err.message || 'Failed to decline invitation.');
    }
  };

  const handleRemoveMember = async (userId: string, email: string) => {
    if (!window.confirm(`Remove ${email} from your household?`)) return;
    try {
      const res = await api.removeHouseholdMember(userId);
      setHousehold(res.household || null);
      showNotice('ok', `Removed ${email} from your household.`);
    } catch (err: any) {
      showNotice('err', err.message || 'Failed to remove member.');
    }
  };

  const handleLeaveHousehold = async () => {
    if (!window.confirm('Leave your current household?')) return;
    try {
      await api.leaveHousehold();
      setHousehold(null);
      showNotice('ok', 'Left household.');
    } catch (err: any) {
      showNotice('err', err.message || 'Failed to leave household.');
    }
  };

  const handleRevokeGrant = async (clientId: string) => {
    try {
      const res = await fetch(`${getAppBase()}/auth/oauth/grants/${encodeURIComponent(clientId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('Failed to revoke app access');
      setOauthGrants((prev) => prev.filter((g) => g.client_id !== clientId));
      showNotice('ok', 'Revoked connected app access.');
    } catch (err: any) {
      showNotice('err', err.message || 'Failed to revoke access.');
    }
  };

  const cardStyle: React.CSSProperties = {
    padding: '1.25rem',
    borderRadius: 'var(--radius-lg)',
    border: '1px solid var(--border)',
    background: 'var(--bg-secondary)',
    display: 'grid',
    gap: '0.95rem',
    minWidth: 0,
    maxWidth: '100%',
  };

  const rowStyle: React.CSSProperties = {
    borderTop: '1px solid var(--border)',
    paddingTop: '0.85rem',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '0.85rem',
    flexWrap: 'wrap',
  };

  return (
    <div id="user-settings-view" style={{ maxWidth: 820, margin: '0 auto', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '1.25rem', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <button type="button" onClick={onBack} className="btn btn-secondary btn-sm">
            <ArrowLeft size={16} /> Back
          </button>
          <div>
            <h1 style={{ margin: 0, fontSize: '1.45rem', fontWeight: 800 }}>Settings</h1>
            {auth.user && (
              <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                Signed in as <strong>{auth.user.email}</strong>
              </div>
            )}
          </div>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          style={{
            padding: '0.7rem 1rem',
            borderRadius: '10px',
            fontSize: '0.88rem',
            background: notice.kind === 'ok' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
            color: notice.kind === 'ok' ? '#10b981' : 'var(--danger)',
            border: `1px solid ${notice.kind === 'ok' ? 'rgba(16,185,129,0.35)' : 'rgba(239,68,68,0.35)'}`,
          }}
        >
          {notice.text}
        </div>
      )}

      {/* Segmented Tabs matching /combustion and /history */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: auth.user ? 'repeat(4, 1fr)' : 'repeat(2, 1fr)',
          gap: '0.35rem',
          padding: '0.25rem',
          borderRadius: 10,
          background: 'var(--bg-input)',
          border: '1px solid var(--border)',
        }}
      >
        <button
          type="button"
          id="settings-tab-general"
          className={`btn btn-sm ${activeTab === 'general' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ minHeight: 38, justifyContent: 'center', fontWeight: 700 }}
          onClick={() => setActiveTab('general')}
        >
          General
        </button>
        <button
          type="button"
          id="settings-tab-layout"
          className={`btn btn-sm ${activeTab === 'layout' ? 'btn-primary' : 'btn-ghost'}`}
          style={{ minHeight: 38, justifyContent: 'center', fontWeight: 700 }}
          onClick={() => setActiveTab('layout')}
        >
          Layout
        </button>
        {auth.user && (
          <button
            type="button"
            id="settings-tab-household"
            className={`btn btn-sm ${activeTab === 'household' ? 'btn-primary' : 'btn-ghost'}`}
            style={{ minHeight: 38, justifyContent: 'center', fontWeight: 700 }}
            onClick={() => setActiveTab('household')}
          >
            Household
          </button>
        )}
        {auth.user && (
          <button
            type="button"
            id="settings-tab-security"
            className={`btn btn-sm ${activeTab === 'security' ? 'btn-primary' : 'btn-ghost'}`}
            style={{ minHeight: 38, justifyContent: 'center', fontWeight: 700 }}
            onClick={() => setActiveTab('security')}
          >
            Security
          </button>
        )}
      </div>

      {/* 1. Appearance & Cooking Defaults */}
      {activeTab === 'general' && (
      <>
      <section style={cardStyle}>
        <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Preferences &amp; Cooking Defaults</h2>

        <div style={{ display: 'grid', gap: '0.65rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Theme</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Pick a color palette for your kitchen workspace.
              </div>
            </div>
            <button
              type="button"
              id="theme-toggle-btn"
              onClick={() => setTheme(isLightTheme(theme) ? 'dark' : 'light')}
              className="btn btn-secondary btn-sm"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', minWidth: 120, justifyContent: 'center' }}
            >
              {isLightTheme(theme) ? <Moon size={15} /> : <Sun size={15} />}
              <span>{isLightTheme(theme) ? 'Dark Mode' : 'Light Mode'}</span>
            </button>
          </div>

          <div
            id="theme-preset-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))',
              gap: '0.5rem',
            }}
          >
            {THEME_PRESETS.map((preset) => {
              const selected = theme === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  id={`theme-preset-${preset.id}`}
                  aria-pressed={selected}
                  onClick={() => setTheme(preset.id)}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.35rem',
                    padding: '0.55rem 0.65rem',
                    borderRadius: 10,
                    textAlign: 'left',
                    cursor: 'pointer',
                    background: preset.previewBg,
                    color: preset.previewText,
                    border: selected ? '2px solid var(--accent)' : '1px solid var(--border-color)',
                    boxShadow: selected ? '0 0 0 2px var(--accent-glow)' : 'none',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem' }}>
                    <span
                      style={{
                        display: 'inline-block',
                        width: 24,
                        height: 12,
                        borderRadius: 4,
                        background: preset.previewCard,
                        border: '1px solid rgba(128,128,128,0.28)',
                      }}
                    />
                    <span
                      style={{
                        display: 'inline-block',
                        width: 8,
                        height: 8,
                        borderRadius: '999px',
                        background: selected ? 'var(--accent)' : 'rgba(128,128,128,0.35)',
                      }}
                    />
                  </div>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, lineHeight: 1.2 }}>{preset.label}</div>
                  <div style={{ fontSize: '0.68rem', opacity: 0.72, lineHeight: 1.2 }}>{preset.description}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Accent Color</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Choose your preferred highlight color across buttons, links, and badges.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {ACCENT_PRESETS.map((p) => {
              const selected = accentColor === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.label}
                  aria-label={`Use ${p.label} accent color`}
                  onClick={() => {
                    setAccentColor(p.id);
                    localStorage.setItem('accent_color', p.id);
                    applyAccentColor(p.id);
                  }}
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: '999px',
                    background: p.accent,
                    border: selected ? '2px solid var(--text-primary)' : '2px solid transparent',
                    boxShadow: selected ? `0 0 0 2px ${p.accent}` : 'none',
                    cursor: 'pointer',
                  }}
                />
              );
            })}
          </div>
        </div>

        {canInstallPwa && onInstallPwa && (
          <div style={rowStyle}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Install App</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Install this app to your home screen for offline access and launcher search.
              </div>
            </div>
            <button
              type="button"
              id="install-pwa-btn"
              onClick={onInstallPwa}
              className="btn btn-primary btn-sm"
            >
              <Download size={15} /> Install App
            </button>
          </div>
        )}

        {(isNativeAndroidBleAvailable() || Boolean(appHealth)) && (
          <div
            id="android-native-settings"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
              padding: '0.75rem 0.9rem',
              borderRadius: 10,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                Android App
                {appHealth?.appVersion ? (
                  <span style={{ marginLeft: '0.45rem', fontWeight: 500, fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                    v{appHealth.appVersion}
                  </span>
                ) : null}
              </div>
              {appHealth && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <span
                    id="android-health-summary-badge"
                    className="badge"
                    style={
                      appHealth.issueCount === 0
                        ? { background: 'rgba(16, 185, 129, 0.14)', color: '#10b981' }
                        : { background: 'rgba(245, 158, 11, 0.16)', color: '#f59e0b' }
                    }
                  >
                    {appHealth.issueCount === 0
                      ? 'All Good'
                      : `${appHealth.issueCount} ${appHealth.issueCount === 1 ? 'item needs' : 'items need'} attention`}
                  </span>
                  <button
                    type="button"
                    id="android-health-refresh-btn"
                    className="btn btn-secondary btn-sm"
                    style={{ padding: '0.2rem 0.55rem', fontSize: '0.75rem' }}
                    onClick={refreshAppHealth}
                  >
                    Refresh
                  </button>
                </div>
              )}
            </div>
            {bgSyncInfo && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>Background Sync</div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    Refresh cached recipes &amp; meal plan automatically.
                    {bgSyncInfo.lastSyncedAt > 0
                      ? ` Last: ${new Date(bgSyncInfo.lastSyncedAt).toLocaleString()}`
                      : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <select
                    id="android-bg-sync-interval"
                    className="input"
                    style={{ width: 'auto', padding: '0.25rem 0.5rem', fontSize: '0.8rem' }}
                    value={bgSyncInfo.intervalHours}
                    onChange={(e) => {
                      const hrs = Number(e.target.value);
                      setNativeBackgroundSyncInterval(hrs);
                      setBgSyncInfo({ ...bgSyncInfo, intervalHours: hrs });
                    }}
                  >
                    <option value={0}>Off</option>
                    <option value={1}>Every 1h</option>
                    <option value={3}>Every 3h</option>
                    <option value={6}>Every 6h</option>
                    <option value={12}>Every 12h</option>
                  </select>
                  <button
                    type="button"
                    id="android-bg-sync-now"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      triggerNativeBackgroundSync();
                      setTimeout(() => setBgSyncInfo(getNativeBackgroundSyncInfo()), 1000);
                    }}
                  >
                    Sync now
                  </button>
                </div>
              </div>
            )}
            {appHealth ? (
              <div
                id="android-app-health"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.45rem',
                  paddingTop: '0.4rem',
                  borderTop: '1px solid var(--border)',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: '0.86rem' }}>App Health &amp; Permissions</div>
                {appHealth.checks.map((chk) => {
                  const pillStyle =
                    chk.status === 'ok'
                      ? { background: 'rgba(16, 185, 129, 0.14)', color: '#10b981' }
                      : chk.status === 'warn'
                        ? { background: 'rgba(245, 158, 11, 0.16)', color: '#f59e0b' }
                        : { background: 'rgba(148, 163, 184, 0.16)', color: 'var(--text-secondary)' };
                  const pillLabel =
                    chk.status === 'ok'
                      ? 'OK'
                      : chk.status === 'warn'
                        ? 'Action needed'
                        : chk.status === 'off'
                          ? 'Off'
                          : 'Unavailable';
                  return (
                    <div
                      key={chk.id}
                      id={`android-health-row-${chk.id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.65rem',
                        flexWrap: 'wrap',
                        padding: '0.45rem 0.6rem',
                        borderRadius: 8,
                        background: 'var(--bg-primary)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: '0.84rem' }}>{chk.label}</span>
                          <span className="badge" style={{ ...pillStyle, fontSize: '0.7rem', padding: '0.1rem 0.45rem' }}>
                            {pillLabel}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                          {chk.detail}
                        </div>
                      </div>
                      {chk.action && chk.status !== 'ok' && (
                        <button
                          type="button"
                          id={`android-health-action-${chk.id}`}
                          className={`btn btn-sm ${chk.status === 'warn' ? 'btn-primary' : 'btn-secondary'}`}
                          style={{ fontSize: '0.76rem', padding: '0.25rem 0.6rem' }}
                          onClick={() => openNativeAppHealthAction(chk.action!)}
                        >
                          {chk.actionLabel || 'Fix'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              (() => {
                const exactStatus = getNativeExactAlarmStatus();
                if (!exactStatus.supported) return null;
                return (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>Exact Timer Alarms</div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                        Ensure cooking timers fire on time even in battery-saving Doze mode.
                      </div>
                    </div>
                    {exactStatus.allowed ? (
                      <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.14)', color: '#10b981' }}>
                        Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        id="android-exact-alarm-btn"
                        className="btn btn-primary btn-sm"
                        onClick={() => requestNativeExactAlarmPermission()}
                      >
                        Allow Exact Alarms
                      </button>
                    )}
                  </div>
                );
              })()
            )}
          </div>
        )}

        {manifestHealth && !manifestHealth.ok && (
          <div
            id="pwa-manifest-warning"
            style={{
              padding: '0.7rem 0.85rem',
              borderRadius: 10,
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              fontSize: '0.82rem',
              lineHeight: 1.45,
              color: 'var(--text-primary)',
            }}
          >
            <strong style={{ color: '#f59e0b' }}>PWA manifest blocked or invalid:</strong>{' '}
            {manifestHealth.reason}
          </div>
        )}

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Keep Screen Awake</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Prevent your screen from dimming while browsing recipes.
            </div>
          </div>
          <button
            type="button"
            id="wakelock-btn"
            onClick={toggleWakeLock}
            className={`btn btn-sm ${wakeLockActive ? 'btn-primary' : 'btn-secondary'}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', minWidth: 100, justifyContent: 'center' }}
          >
            <Lightbulb size={15} />
            <span>{wakeLockActive ? 'On' : 'Off'}</span>
          </button>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Auto Wake Lock in Cook Mode</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Automatically keep the screen awake while Cook Mode is open.
            </div>
          </div>
          <button
            type="button"
            id="pref-auto-wakelock-btn"
            disabled={savingPref}
            onClick={() => updatePrefs({ auto_wakelock_cook: !prefs.auto_wakelock_cook })}
            className={`btn btn-sm ${prefs.auto_wakelock_cook ? 'btn-primary' : 'btn-secondary'}`}
            style={{ minWidth: 72 }}
          >
            {prefs.auto_wakelock_cook ? 'On' : 'Off'}
          </button>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <Scale size={15} /> Default Units
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Default measurement system for recipes and shopping lists.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {(['original', 'metric', 'imperial'] as const).map((u) => (
              <button
                key={u}
                type="button"
                id={`default-unit-${u}-btn`}
                disabled={savingPref}
                onClick={() => updatePrefs({ default_unit: u }, `Default units saved (${u}).`)}
                className={`btn btn-sm ${prefs.default_unit === u ? 'btn-primary' : 'btn-secondary'}`}
                style={{ textTransform: 'capitalize' }}
              >
                {u}
              </button>
            ))}
          </div>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <Thermometer size={15} /> Default Temperature Unit
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Choose °C or °F independently of weight/volume units.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {([
              { id: 'original', label: 'Original' },
              { id: 'c', label: '°C' },
              { id: 'f', label: '°F' },
            ] as const).map((t) => (
              <button
                key={t.id}
                type="button"
                id={`default-temp-${t.id}-btn`}
                disabled={savingPref}
                onClick={() => updatePrefs({ default_temp: t.id })}
                className={`btn btn-sm ${prefs.default_temp === t.id ? 'btn-primary' : 'btn-secondary'}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Default Recipe Visibility</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Whether newly created recipes start as Public or Private.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <button
              type="button"
              disabled={savingPref}
              onClick={() => updatePrefs({ default_recipe_public: false })}
              className={`btn btn-sm ${!prefs.default_recipe_public ? 'btn-primary' : 'btn-secondary'}`}
            >
              Private
            </button>
            <button
              type="button"
              disabled={savingPref}
              onClick={() => updatePrefs({ default_recipe_public: true })}
              className={`btn btn-sm ${prefs.default_recipe_public ? 'btn-primary' : 'btn-secondary'}`}
            >
              Public
            </button>
          </div>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Auto Baker&apos;s % Mode</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Automatically enable hydration &amp; baker&apos;s percentages on bread/dough recipes.
            </div>
          </div>
          <button
            type="button"
            disabled={savingPref}
            onClick={() => updatePrefs({ auto_bakers_mode: !prefs.auto_bakers_mode })}
            className={`btn btn-sm ${prefs.auto_bakers_mode ? 'btn-primary' : 'btn-secondary'}`}
            style={{ minWidth: 72 }}
          >
            {prefs.auto_bakers_mode ? 'On' : 'Off'}
          </button>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <Bell size={15} /> Timer Alert Sound
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Play an audio alert when a cooking timer completes.
            </div>
          </div>
          <button
            type="button"
            disabled={savingPref}
            onClick={() => updatePrefs({ timer_sound: !prefs.timer_sound })}
            className={`btn btn-sm ${prefs.timer_sound ? 'btn-primary' : 'btn-secondary'}`}
            style={{ minWidth: 72 }}
          >
            {prefs.timer_sound ? 'On' : 'Off'}
          </button>
        </div>
      </section>

      {/* 2. Shopping List & Meal Plan */}
      <section style={cardStyle}>
        <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <ShoppingCart size={17} /> Shopping List &amp; Meal Plan
        </h2>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Group by Aisle</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Organize shopping list items by grocery aisle by default.
            </div>
          </div>
          <button
            type="button"
            disabled={savingPref}
            onClick={() => updatePrefs({ shopping_group_by_aisle: !prefs.shopping_group_by_aisle })}
            className={`btn btn-sm ${prefs.shopping_group_by_aisle ? 'btn-primary' : 'btn-secondary'}`}
            style={{ minWidth: 72 }}
          >
            {prefs.shopping_group_by_aisle ? 'On' : 'Off'}
          </button>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Week Starts On</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              First day displayed in the Meal Plan calendar.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            {(['monday', 'sunday'] as const).map((day) => (
              <button
                key={day}
                type="button"
                disabled={savingPref}
                onClick={() => updatePrefs({ week_starts_on: day })}
                className={`btn btn-sm ${prefs.week_starts_on === day ? 'btn-primary' : 'btn-secondary'}`}
                style={{ textTransform: 'capitalize' }}
              >
                {day}
              </button>
            ))}
          </div>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'grid', gap: '0.45rem' }}>
          <label htmlFor="pref-excluded-pantry" style={{ fontWeight: 600, fontSize: '0.94rem' }}>
            Excluded Pantry Staples
          </label>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Comma-separated ingredients you always keep on hand (e.g. <code>salt, black pepper, water, olive oil</code>).
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <input
              id="pref-excluded-pantry"
              type="text"
              className="input"
              value={pantryInput}
              onChange={(e) => setPantryInput(e.target.value)}
              placeholder="salt, water, olive oil"
              style={{ flex: '1 1 200px', minWidth: 0 }}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={savingPref}
              onClick={() => updatePrefs({ excluded_pantry: pantryInput }, 'Pantry staples saved.')}
            >
              Save
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gap: '0.4rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.85rem' }}>
          <label htmlFor="pref-allergens" style={{ fontWeight: 600, fontSize: '0.94rem' }}>
            Allergens
          </label>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Comma-separated allergens to watch for (e.g. <code>peanut, tree nut, dairy, egg, gluten, soy, shellfish</code>). Recipes containing them will show a warning banner at the top of the page.
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <input
              id="pref-allergens"
              type="text"
              className="input"
              value={allergensInput}
              onChange={(e) => setAllergensInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  updatePrefs({ allergens: allergensInput }, 'Allergens saved.');
                }
              }}
              placeholder="peanut, dairy, egg, gluten"
              style={{ flex: '1 1 200px', minWidth: 0 }}
            />
            <button
              type="button"
              id="save-allergens-btn"
              className="btn btn-secondary btn-sm"
              disabled={savingPref}
              onClick={() => updatePrefs({ allergens: allergensInput }, 'Allergens saved.')}
            >
              Save
            </button>
          </div>
        </div>
      </section>
      </>
      )}

      {/* 3. Home Screen Preferences */}
      {activeTab === 'layout' && (
      <>
      <section style={cardStyle}>
        <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <Home size={17} /> Home Screen
        </h2>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Default Sort Order</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Initial sorting applied to your recipe catalog.
            </div>
          </div>
          <select
            id="pref-default-sort"
            className="input"
            value={prefs.default_sort}
            disabled={savingPref}
            onChange={(e) => updatePrefs({ default_sort: e.target.value as UserPreferences['default_sort'] })}
            style={{ width: 'auto', minWidth: 160 }}
          >
            <option value="default">Default</option>
            <option value="recent">Recently Made</option>
            <option value="least-recent">Haven&apos;t Made in a While</option>
            <option value="rating">Highest Rated</option>
          </select>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Default Filter Tab</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Which tab opens first when you visit the home screen.
            </div>
          </div>
          <select
            id="pref-default-tab"
            className="input"
            value={prefs.default_filter_tab}
            disabled={savingPref}
            onChange={(e) => updatePrefs({ default_filter_tab: e.target.value as UserPreferences['default_filter_tab'] })}
            style={{ width: 'auto', minWidth: 160 }}
          >
            <option value="all">All Recipes</option>
            <option value="favorites">Favorites</option>
            <option value="shared">Shared with me</option>
          </select>
        </div>

        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Show Featured Hero Banner</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Hide for a more compact recipe grid on the home screen.
            </div>
          </div>
          <button
            type="button"
            disabled={savingPref}
            onClick={() => updatePrefs({ show_featured_hero: !prefs.show_featured_hero })}
            className={`btn btn-sm ${prefs.show_featured_hero ? 'btn-primary' : 'btn-secondary'}`}
            style={{ minWidth: 72 }}
          >
            {prefs.show_featured_hero ? 'On' : 'Off'}
          </button>
        </div>
      </section>

      {/* Visible Navigation Sections */}
      <section id="visible-sections-settings" style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Visible Navigation Sections</h2>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Drag or use ↑/↓ to reorder the sidebar, and toggle sections you don&apos;t use.
            </p>
          </div>
          <button
            type="button"
            id="reset-layout-btn"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              resetSectionsLayout();
              updatePrefs(serializeLayoutPrefs(), 'Layout reset to defaults.');
            }}
          >
            Reset layout
          </button>
        </div>
        <div style={{ display: 'grid', gap: '0.55rem' }}>
          {sectionOrder.map((key, idx) => {
            const sec = TOGGLEABLE_SECTIONS.find((s) => s.key === key);
            if (!sec) return null;
            const visible = !hiddenSections.has(sec.key);
            return (
              <div
                key={sec.key}
                draggable
                onDragStart={() => setDragSectionKey(sec.key)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragSectionKey && dragSectionKey !== sec.key) {
                    reorderSection(dragSectionKey, sec.key);
                    updatePrefs(serializeLayoutPrefs(), 'Sidebar order saved.');
                  }
                  setDragSectionKey(null);
                }}
                onDragEnd={() => setDragSectionKey(null)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  padding: '0.55rem 0.75rem',
                  borderRadius: 10,
                  background: 'var(--bg-input)',
                  border: `1px solid ${dragSectionKey === sec.key ? 'var(--accent)' : 'var(--border)'}`,
                  cursor: 'grab',
                }}
              >
                <span style={{ color: 'var(--text-muted)', fontSize: '1rem', userSelect: 'none' }} title="Drag to reorder">
                  ⠿
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{sec.label}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>{sec.description}</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '0.2rem 0.45rem', minWidth: 28 }}
                    disabled={idx === 0}
                    onClick={() => {
                      moveSection(sec.key, -1);
                      updatePrefs(serializeLayoutPrefs(), 'Sidebar order saved.');
                    }}
                    title="Move up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '0.2rem 0.45rem', minWidth: 28 }}
                    disabled={idx === sectionOrder.length - 1}
                    onClick={() => {
                      moveSection(sec.key, 1);
                      updatePrefs(serializeLayoutPrefs(), 'Sidebar order saved.');
                    }}
                    title="Move down"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    id={`toggle-section-${sec.key}`}
                    onClick={() => {
                      setSectionHidden(sec.key, visible);
                      updatePrefs(serializeLayoutPrefs(), `${sec.label} ${visible ? 'hidden' : 'shown'}.`);
                    }}
                    className={`btn btn-sm ${visible ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ minWidth: 72 }}
                  >
                    {visible ? 'Shown' : 'Hidden'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.8rem', display: 'grid', gap: '0.5rem' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>Mobile Bottom Bar Shortcuts (up to 3)</div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              Pick up to 3 visible sections for the mobile bottom bar. Other visible sections appear under the user profile menu in the order above.
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
            {sectionOrder.map((key) => {
              const sec = TOGGLEABLE_SECTIONS.find((s) => s.key === key);
              if (!sec) return null;
              const hidden = hiddenSections.has(sec.key);
              const active = !hidden && mobileNavItems.includes(sec.key);
              return (
                <button
                  key={sec.key}
                  type="button"
                  id={`mobile-slot-${sec.key}`}
                  disabled={hidden}
                  title={hidden ? 'Show this section above to add it to the mobile bottom bar' : undefined}
                  className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                  style={hidden ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
                  onClick={() => {
                    toggleMobileNavItem(sec.key);
                    updatePrefs(serializeLayoutPrefs(), 'Mobile bar shortcuts saved.');
                  }}
                >
                  {sec.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>
      </>
      )}

      {/* Household Management */}
      {auth.user && activeTab === 'household' && (
        <section id="household-settings-section" style={cardStyle}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Users size={18} /> Household Management
            </h2>
            {household && (
              <button type="button" onClick={handleLeaveHousehold} className="btn btn-ghost btn-sm" style={{ color: 'var(--danger)' }}>
                <LogOut size={14} /> Leave Household
              </button>
            )}
          </div>

          <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            Members of the same household automatically share shopping lists and meal plans.
          </p>

          {pendingInvites.length > 0 && (
            <div id="household-pending-invites" style={{ display: 'grid', gap: '0.5rem' }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                Pending Invitations ({pendingInvites.length})
              </div>
              {pendingInvites.map((inv: any) => (
                <div
                  key={inv.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                    padding: '0.65rem 0.85rem',
                    borderRadius: '8px',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border)',
                    fontSize: '0.88rem',
                  }}
                >
                  <div style={{ minWidth: 0, wordBreak: 'break-word' }}>
                    <strong>{inv.household_name || inv.name || 'Household'}</strong>
                    {inv.invited_by_email && (
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                        Invited by {inv.invited_by_email}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleAcceptInvite(inv.id)}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleDeclineInvite(inv.id)}
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {loadingHousehold ? (
            <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>Loading household...</div>
          ) : household ? (
            <div style={{ display: 'grid', gap: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', padding: '0.85rem', borderRadius: '10px', background: 'var(--bg-primary)', border: '1px solid var(--border)' }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.98rem' }}>{household.name}</div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                    Invite Code: <code style={{ fontWeight: 700, color: 'var(--accent)' }}>{household.invite_code}</code>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(household.invite_code).catch(() => {});
                    setCopiedCode(true);
                    setTimeout(() => setCopiedCode(false), 1800);
                  }}
                >
                  {copiedCode ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedCode ? 'Copied' : 'Copy Code'}</span>
                </button>
              </div>

              <div style={{ display: 'grid', gap: '0.45rem' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Members ({(household.members || []).length})
                </div>
                {(household.members || []).map((m: any) => (
                  <div
                    key={m.user_id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '0.5rem 0.75rem',
                      borderRadius: '8px',
                      background: 'var(--bg-primary)',
                      border: '1px solid var(--border)',
                      fontSize: '0.88rem',
                      gap: '0.5rem',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, wordBreak: 'break-all' }}>
                      <span>{m.email}</span>
                      <span className="badge" style={{ fontSize: '0.7rem', textTransform: 'capitalize' }}>
                        {m.role}
                      </span>
                    </div>
                    {m.user_id !== auth.user?.id && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title={`Remove ${m.email}`}
                        onClick={() => handleRemoveMember(m.user_id, m.email)}
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <form onSubmit={handleAddMemberByEmail} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: '0.85rem' }}>
                <input
                  id="household-add-member-email"
                  type="email"
                  list="household-user-directory"
                  className="input"
                  required
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                  placeholder="Add registered user by email..."
                  style={{ flex: '1 1 200px', minWidth: 0 }}
                />
                <datalist id="household-user-directory">
                  {userDirectory
                    .filter((u) => !(household.members || []).some((m: any) => m.user_id === u.id))
                    .map((u) => (
                      <option key={u.id} value={u.email} />
                    ))}
                </datalist>
                <button type="submit" id="household-add-member-btn" className="btn btn-primary btn-sm">
                  <UserPlus size={14} /> Add Member
                </button>
              </form>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '0.85rem' }}>
              <form onSubmit={handleCreateHousehold} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  className="input"
                  value={hhName}
                  onChange={(e) => setHhName(e.target.value)}
                  placeholder="Household name (e.g. Home Kitchen)"
                  style={{ flex: '1 1 200px', minWidth: 0 }}
                />
                <button type="submit" className="btn btn-primary btn-sm">
                  Create Household
                </button>
              </form>
              <form onSubmit={handleJoinHousehold} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  className="input"
                  value={hhCode}
                  onChange={(e) => setHhCode(e.target.value)}
                  placeholder="Or enter invite code to join..."
                  style={{ flex: '1 1 200px', minWidth: 0 }}
                />
                <button type="submit" className="btn btn-secondary btn-sm">
                  Join Household
                </button>
              </form>
            </div>
          )}
        </section>
      )}

      {/* Linked Accounts (OIDC / Google) */}
      {auth.user && activeTab === 'security' && (
        <section id="linked-accounts-section" style={cardStyle}>
          <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Linked Accounts</h2>
          <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            Link external OIDC or Google accounts so you can sign in to this account using any connected provider.
          </p>

          {linkedAccounts.length === 0 ? (
            <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
              No external accounts linked yet.
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '0.45rem' }}>
              {linkedAccounts.map((acc) => (
                <div
                  key={acc.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    padding: '0.55rem 0.75rem',
                    borderRadius: '8px',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border)',
                    fontSize: '0.88rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, wordBreak: 'break-all' }}>
                    <span className="badge badge-accent" style={{ fontSize: '0.7rem', textTransform: 'uppercase' }}>
                      {acc.provider === 'oidc' ? linkProviders.oidc_provider_name : acc.provider}
                    </span>
                    <span>{acc.provider_email}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ color: 'var(--danger)' }}
                    onClick={async () => {
                      if (!window.confirm(`Unlink ${acc.provider_email} (${acc.provider})?`)) return;
                      try {
                        await api.unlinkAccount(acc.id);
                        setLinkedAccounts((prev) => prev.filter((a) => a.id !== acc.id));
                        showNotice('ok', 'Account unlinked.');
                      } catch (err: any) {
                        showNotice('err', err.message || 'Could not unlink account.');
                      }
                    }}
                  >
                    <Trash2 size={14} /> Unlink
                  </button>
                </div>
              ))}
            </div>
          )}

          {(linkProviders.oidc_enabled || linkProviders.google_enabled) && (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: '0.85rem' }}>
              {linkProviders.oidc_enabled && (
                <a
                  id="link-oidc-account-btn"
                  href={`${getAppBase()}/login/oidc?link=1`}
                  className="btn btn-secondary btn-sm"
                >
                  Link {linkProviders.oidc_provider_name} Account
                </a>
              )}
              {linkProviders.google_enabled && (
                <a
                  id="link-google-account-btn"
                  href={`${getAppBase()}/login/google?link=1`}
                  className="btn btn-secondary btn-sm"
                >
                  Link Google Account
                </a>
              )}
            </div>
          )}
        </section>
      )}

      {/* 4. Security, Notifications, Integrations & Data */}
      {auth.user && activeTab === 'security' && (
        <section style={cardStyle}>
          <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Account, Security &amp; Data</h2>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Mail size={15} /> Email Notifications
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Receive optional emails (e.g. when recipes are shared with you).
              </div>
            </div>
            <button
              type="button"
              disabled={savingPref}
              onClick={() => updatePrefs({ email_notifications: !prefs.email_notifications })}
              className={`btn btn-sm ${prefs.email_notifications ? 'btn-primary' : 'btn-secondary'}`}
              style={{ minWidth: 72 }}
            >
              {prefs.email_notifications ? 'On' : 'Off'}
            </button>
          </div>

          {/* Change / Set Local Password */}
          <form
            id="password-settings-section"
            onSubmit={async (e) => {
              e.preventDefault();
              if (newPassword.trim().length < 8) {
                showNotice('err', 'New password must be at least 8 characters.');
                return;
              }
              if (newPassword !== confirmNewPassword) {
                showNotice('err', 'New passwords do not match.');
                return;
              }
              setSavingPassword(true);
              try {
                await api.changeUserPassword(
                  hasPassword ? currentPassword : undefined,
                  newPassword.trim()
                );
                setHasPassword(true);
                setCurrentPassword('');
                setNewPassword('');
                setConfirmNewPassword('');
                showNotice('ok', hasPassword ? 'Password updated successfully.' : 'Password set successfully.');
              } catch (err: any) {
                showNotice('err', err.message || 'Failed to update password.');
              } finally {
                setSavingPassword(false);
              }
            }}
            style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'grid', gap: '0.65rem' }}
          >
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>
                {hasPassword ? 'Change Password' : 'Set Local Password'}
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {hasPassword
                  ? 'Update your local login password (minimum 8 characters).'
                  : 'You signed up via SSO. Set an optional local backup password here.'}
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.5rem' }}>
              {hasPassword && (
                <input
                  id="current-password-input"
                  type="password"
                  className="input"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Current password"
                />
              )}
              <input
                id="new-password-input"
                type="password"
                className="input"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (min 8 chars)"
              />
              <input
                id="confirm-new-password-input"
                type="password"
                className="input"
                required
                minLength={8}
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Confirm new password"
              />
            </div>
            <div>
              <button type="submit" id="save-password-btn" className="btn btn-secondary btn-sm" disabled={savingPassword}>
                {savingPassword ? 'Saving...' : hasPassword ? 'Update Password' : 'Set Password'}
              </button>
            </div>
          </form>

          <div style={rowStyle}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Passkeys</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Sign in securely with Face ID, Touch ID, or a hardware security key.
              </div>
            </div>
            <button type="button" id="manage-passkeys-btn" onClick={onOpenPasskeys} className="btn btn-secondary btn-sm">
              <KeyRound size={14} /> Manage Passkeys
            </button>
          </div>

          {isNativeAndroidBleAvailable() && biometricState.supported && (
            <div style={rowStyle} id="android-biometric-settings-row">
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Biometric Sign-In</div>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  Save your current session on this Android device so you can sign in with fingerprint, face, or device PIN from the login screen.
                </div>
              </div>
              <button
                type="button"
                id="android-biometric-toggle"
                className={`btn btn-sm ${biometricState.enabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={async () => {
                  const next = !biometricState.enabled;
                  if (next) {
                    try {
                      const created = await api.createApiToken('Android Biometric Sign-In');
                      if (setNativeBiometricToken(created.token, created.id)) {
                        setBiometricState({ ...biometricState, enabled: true, hasSavedLogin: true });
                      } else {
                        await api.deleteApiToken(created.id).catch(() => {});
                      }
                    } catch {
                      // ignore
                    }
                  } else {
                    const existingId = getNativeBiometricTokenId();
                    if (existingId) {
                      await api.deleteApiToken(existingId).catch(() => {});
                    }
                    setNativeBiometricLock(false);
                    setBiometricState({ ...biometricState, enabled: false, hasSavedLogin: false });
                  }
                }}
              >
                {biometricState.enabled ? 'On' : 'Off'}
              </button>
            </div>
          )}

          {/* Two-Factor Authentication (TOTP MFA) */}
          <div id="mfa-settings-section" style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'grid', gap: '0.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <span>Two-Factor Authentication (MFA)</span>
                  <span className={`badge ${mfaEnabled ? 'badge-success' : ''}`} style={{ fontSize: '0.7rem' }}>
                    {mfaEnabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  {mfaEnabled
                    ? `Protected with an authenticator app (${mfaRecoveryRemaining} recovery codes remaining).`
                    : 'Add an authenticator app (Bitwarden, 1Password, Authy, Google Authenticator) for extra sign-in security.'}
                </div>
              </div>
              {!mfaEnabled && !mfaSetup && (
                <button
                  type="button"
                  id="setup-mfa-btn"
                  disabled={mfaBusy}
                  className="btn btn-secondary btn-sm"
                  onClick={async () => {
                    setMfaBusy(true);
                    setMfaNewRecoveryCodes(null);
                    try {
                      const data = await api.setupMfa();
                      setMfaSetup(data);
                    } catch (err: any) {
                      showNotice('err', err.message || 'Failed to start MFA setup.');
                    } finally {
                      setMfaBusy(false);
                    }
                  }}
                >
                  Set Up Authenticator
                </button>
              )}
            </div>

            {mfaSetup && !mfaEnabled && (
              <div style={{ padding: '1rem', borderRadius: '10px', background: 'var(--bg-primary)', border: '1px solid var(--border)', display: 'grid', gap: '0.75rem' }}>
                <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                  1. Scan this QR code with your authenticator app (or copy the secret key below):
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                  <img
                    src={mfaSetup.qr_data_url}
                    alt="MFA QR Code"
                    style={{ width: 160, height: 160, borderRadius: '8px', background: '#fff', padding: '6px' }}
                  />
                  <div style={{ display: 'grid', gap: '0.4rem', minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Manual Secret Key:</div>
                    <code style={{ padding: '0.4rem 0.6rem', borderRadius: '6px', background: 'var(--bg-secondary)', border: '1px solid var(--border)', wordBreak: 'break-all', fontSize: '0.82rem' }}>
                      {mfaSetup.secret}
                    </code>
                  </div>
                </div>
                <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                  2. Enter the 6-digit code from your app to activate MFA:
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <input
                    id="mfa-verify-code-input"
                    type="text"
                    className="input"
                    value={mfaCodeInput}
                    onChange={(e) => setMfaCodeInput(e.target.value)}
                    placeholder="123456"
                    style={{ width: 140, fontFamily: 'monospace', letterSpacing: '0.12em' }}
                  />
                  <button
                    type="button"
                    id="mfa-enable-btn"
                    className="btn btn-primary btn-sm"
                    disabled={mfaBusy}
                    onClick={async () => {
                      setMfaBusy(true);
                      try {
                        const res = await api.enableMfa(mfaCodeInput.trim());
                        setMfaEnabled(true);
                        setMfaSetup(null);
                        setMfaCodeInput('');
                        setMfaNewRecoveryCodes(res.recovery_codes);
                        setMfaRecoveryRemaining(res.recovery_codes.length);
                        showNotice('ok', 'Two-factor authentication enabled! Save your recovery codes.');
                      } catch (err: any) {
                        showNotice('err', err.message || 'Invalid verification code.');
                      } finally {
                        setMfaBusy(false);
                      }
                    }}
                  >
                    Verify &amp; Enable
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setMfaSetup(null);
                      setMfaCodeInput('');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {mfaNewRecoveryCodes && (
              <div style={{ padding: '1rem', borderRadius: '10px', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.35)', display: 'grid', gap: '0.55rem' }}>
                <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>Save your one-time recovery codes!</div>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  Each code can be used once if you lose access to your authenticator app. They will not be shown again.
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.4rem' }}>
                  {mfaNewRecoveryCodes.map((c) => (
                    <code key={c} style={{ padding: '0.35rem 0.5rem', borderRadius: '6px', background: 'var(--bg-primary)', border: '1px solid var(--border)', textAlign: 'center', fontWeight: 600 }}>
                      {c}
                    </code>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ width: 'fit-content' }}
                  onClick={() => {
                    navigator.clipboard?.writeText(mfaNewRecoveryCodes.join('\n')).catch(() => {});
                    showNotice('ok', 'Recovery codes copied to clipboard.');
                  }}
                >
                  <Copy size={14} /> Copy Codes
                </button>
              </div>
            )}

            {mfaEnabled && (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  id="mfa-disable-code-input"
                  type="text"
                  className="input"
                  value={mfaDisableCode}
                  onChange={(e) => setMfaDisableCode(e.target.value)}
                  placeholder="Enter 6-digit or recovery code"
                  style={{ flex: '1 1 200px', minWidth: 0, maxWidth: 260 }}
                />
                <button
                  type="button"
                  id="disable-mfa-btn"
                  className="btn btn-ghost btn-sm"
                  style={{ color: 'var(--danger)' }}
                  disabled={mfaBusy}
                  onClick={async () => {
                    setMfaBusy(true);
                    try {
                      await api.disableMfa(mfaDisableCode.trim());
                      setMfaEnabled(false);
                      setMfaDisableCode('');
                      setMfaNewRecoveryCodes(null);
                      setMfaRecoveryRemaining(0);
                      showNotice('ok', 'Two-factor authentication disabled.');
                    } catch (err: any) {
                      showNotice('err', err.message || 'Invalid code.');
                    } finally {
                      setMfaBusy(false);
                    }
                  }}
                >
                  Disable MFA
                </button>
              </div>
            )}
          </div>

          <div id="active-sessions-section" style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'grid', gap: '0.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Active Sessions ({sessions.length})</div>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  Devices currently signed in to your account.
                </div>
              </div>
              {sessions.length > 1 && (
                <button
                  type="button"
                  id="revoke-other-sessions-btn"
                  className="btn btn-ghost btn-sm"
                  style={{ color: 'var(--danger)' }}
                  onClick={async () => {
                    try {
                      const res = await api.revokeOtherSessions();
                      const fresh = await api.listSessions();
                      setSessions(fresh.sessions || []);
                      showNotice('ok', `Signed out ${res.removed} other session(s).`);
                    } catch (err: any) {
                      showNotice('err', err.message || 'Failed to revoke sessions');
                    }
                  }}
                >
                  Sign out other devices
                </button>
              )}
            </div>
            {sessions.length === 0 ? (
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>No tracked sessions yet.</div>
            ) : (
              sessions.map((s) => (
                <div
                  key={s.session_id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    padding: '0.5rem 0.75rem',
                    borderRadius: '8px',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border)',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                      <span>{s.provider.toUpperCase()}</span>
                      {s.is_current && <span className="badge badge-success" style={{ fontSize: '0.68rem' }}>Current</span>}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', wordBreak: 'break-word' }}>
                      {s.user_agent || 'Unknown device'}{s.ip_address ? ` · ${s.ip_address}` : ''} · Last seen {new Date(s.last_seen_at * 1000).toLocaleString()}
                    </div>
                  </div>
                  {!s.is_current && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--danger)' }}
                      onClick={async () => {
                        try {
                          await api.revokeSession(s.session_id);
                          setSessions((prev) => prev.filter((x) => x.session_id !== s.session_id));
                          showNotice('ok', 'Session revoked.');
                        } catch (err: any) {
                          showNotice('err', err.message || 'Failed to revoke session');
                        }
                      }}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>API Tokens</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Manage personal bearer tokens for scripts, integrations, and MCP clients.
              </div>
            </div>
            <button type="button" id="manage-api-tokens-btn" onClick={onOpenApiTokens} className="btn btn-secondary btn-sm">
              <Key size={14} /> Manage API Tokens
            </button>
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Export My Data</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Download all your recipes, notes, meal plans, and shopping lists as JSON.
              </div>
            </div>
            <a
              id="settings-export-data-btn"
              href={`${getAppBase()}/api/v1/user/export`}
              download
              className="btn btn-secondary btn-sm"
            >
              <Download size={14} /> Export JSON
            </a>
          </div>

          {oauthGrants.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'grid', gap: '0.5rem' }}>
              <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Connected OAuth Apps ({oauthGrants.length})</div>
              {oauthGrants.map((g: any) => (
                <div
                  key={g.client_id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    padding: '0.5rem 0.75rem',
                    borderRadius: '8px',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border)',
                    fontSize: '0.86rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <span>{g.client_name || g.client_id}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ color: 'var(--danger)' }}
                    onClick={() => handleRevokeGrant(g.client_id)}
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
