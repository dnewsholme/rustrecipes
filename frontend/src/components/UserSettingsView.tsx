import React, { useState, useEffect } from 'react';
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
} from 'lucide-react';
import type { AuthState } from '../types';
import { api } from '../api';

interface UserSettingsViewProps {
  auth: AuthState;
  theme: 'dark' | 'light';
  setTheme: (t: 'dark' | 'light') => void;
  defaultUnit: 'original' | 'metric' | 'imperial';
  setDefaultUnit: (u: 'original' | 'metric' | 'imperial') => void;
  onBack: () => void;
  onOpenPasskeys: () => void;
  onOpenApiTokens: () => void;
}

export const UserSettingsView: React.FC<UserSettingsViewProps> = ({
  auth,
  theme,
  setTheme,
  defaultUnit,
  setDefaultUnit,
  onBack,
  onOpenPasskeys,
  onOpenApiTokens,
}) => {
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(() => {
    return localStorage.getItem('manualWakeLock') === 'true';
  });
  const [savingUnit, setSavingUnit] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Household state
  const [household, setHousehold] = useState<any | null>(null);
  const [loadingHousehold, setLoadingHousehold] = useState(false);
  const [hhName, setHhName] = useState('');
  const [hhCode, setHhCode] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [userDirectory, setUserDirectory] = useState<Array<{ id: string; email: string }>>([]);
  const [copiedCode, setCopiedCode] = useState(false);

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
    } catch {
      // ignore
    } finally {
      setLoadingHousehold(false);
    }
  };

  useEffect(() => {
    if (auth.user) {
      loadHousehold();
      api.listUserDirectory().then((res) => setUserDirectory(res.users || [])).catch(() => {});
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

  const handleUnitChange = async (unit: 'original' | 'metric' | 'imperial') => {
    setDefaultUnit(unit);
    localStorage.setItem('defaultUnit', unit);
    if (!auth.user) {
      showNotice('ok', `Default units set to ${unit}.`);
      return;
    }
    setSavingUnit(true);
    try {
      await api.saveUserPreferences(unit);
      showNotice('ok', `Default units saved (${unit}).`);
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to save default units.');
    } finally {
      setSavingUnit(false);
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
      setHousehold(res.household);
      setMemberEmail('');
      showNotice('ok', 'Added user to your household.');
    } catch (err: any) {
      showNotice('err', err.message || 'Could not add user to household.');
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

  const cardStyle: React.CSSProperties = {
    padding: '1.35rem',
    borderRadius: 'var(--radius-lg)',
    border: '1px solid var(--border)',
    background: 'var(--bg-secondary)',
    display: 'grid',
    gap: '1rem',
  };

  return (
    <div id="user-settings-view" style={{ maxWidth: 820, margin: '0 auto', display: 'grid', gap: '1.25rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <button type="button" onClick={onBack} className="btn btn-secondary btn-sm">
            <ArrowLeft size={16} /> Back
          </button>
          <div>
            <h1 style={{ margin: 0, fontSize: '1.45rem', fontWeight: 800 }}>User Settings</h1>
            {auth.user && (
              <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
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

      {/* Appearance & Cooking Preferences */}
      <section style={cardStyle}>
        <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Preferences</h2>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem' }}>Theme</div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Switch between dark and light appearance.
            </div>
          </div>
          <button
            type="button"
            id="theme-toggle-btn"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', minWidth: 125, justifyContent: 'center' }}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            <span>{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>
          </button>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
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
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', minWidth: 125, justifyContent: 'center' }}
          >
            <Lightbulb size={15} />
            <span>{wakeLockActive ? 'On' : 'Off'}</span>
          </button>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: '0.94rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <Scale size={15} /> Default Units
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              Choose the default measurement system for recipes and shopping lists.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {(['original', 'metric', 'imperial'] as const).map((u) => (
              <button
                key={u}
                type="button"
                id={`default-unit-${u}-btn`}
                disabled={savingUnit}
                onClick={() => handleUnitChange(u)}
                className={`btn btn-sm ${defaultUnit === u ? 'btn-primary' : 'btn-secondary'}`}
                style={{ textTransform: 'capitalize' }}
              >
                {u}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Household Management */}
      {auth.user && (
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

              {/* Members list */}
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
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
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

              {/* Add registered user by email */}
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
                  style={{ flex: '1 1 220px' }}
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
                  style={{ flex: '1 1 220px' }}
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
                  style={{ flex: '1 1 220px' }}
                />
                <button type="submit" className="btn btn-secondary btn-sm">
                  Join Household
                </button>
              </form>
            </div>
          )}
        </section>
      )}

      {/* Security & Access */}
      {auth.user && (
        <section style={cardStyle}>
          <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700 }}>Security &amp; Integrations</h2>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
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
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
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
        </section>
      )}
    </div>
  );
};
