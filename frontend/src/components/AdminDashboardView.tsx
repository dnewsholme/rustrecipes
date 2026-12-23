import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  ArrowLeft,
  Shield,
  Activity,
  Users,
  KeyRound,
  ScrollText,
  Download,
  Upload,
  Database,
  RefreshCw,
  RotateCcw,
  Trash2,
  Plus,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Search,
  Plug,
  Save,
  Sparkles,
  Info,
  Clock,
  Play,
} from 'lucide-react';
import { AboutView } from './AboutView';
import type {
  AdminSettings,
  AdminSystemInfo,
  AdminUser,
  AuditLogEntry,
  BackupFileInfo,
  LogEntry,
  ScheduledJob,
  ScheduledJobLogEntry,
  User,
} from '../types';
import { api, resolveMediaUrl } from '../api';
import { ACCENT_PRESETS, applyAccentColor } from '../utils/theme';

type AdminTab = 'overview' | 'users' | 'oidc' | 'integrations' | 'site' | 'logs' | 'exports' | 'jobs' | 'mcp' | 'about';

const SettingHelp: React.FC<{ text: string }> = ({ text }) => (
  <span className="setting-help" tabIndex={0} aria-label={text}>
    <Info size={13} />
    <span className="setting-help-bubble" role="tooltip">
      {text}
    </span>
  </span>
);

interface AdminDashboardViewProps {
  currentUser: User | null;
  onBack: () => void;
  initialTab?: AdminTab;
  onAuthChanged?: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUnixTimestamp(val: string): string {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return val;
  return new Date(num * 1000).toLocaleString();
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({
  currentUser,
  onBack,
  initialTab = 'overview',
  onAuthChanged,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Overview state
  const [sysInfo, setSysInfo] = useState<AdminSystemInfo | null>(null);
  const [loadingSys, setLoadingSys] = useState(false);

  // Users state
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserIsAdmin, setNewUserIsAdmin] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [resetPasswordUser, setResetPasswordUser] = useState<AdminUser | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');

  // OIDC state
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [secretInput, setSecretInput] = useState('');
  const [googleSecretInput, setGoogleSecretInput] = useState('');
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [smtpPasswordInput, setSmtpPasswordInput] = useState('');
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [testingGemini, setTestingGemini] = useState(false);
  const [geminiTestResult, setGeminiTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [geminiModels, setGeminiModels] = useState<Array<{ id: string; display_name: string }>>([]);
  const [loadingGeminiModels, setLoadingGeminiModels] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [testEmailTo, setTestEmailTo] = useState('');
  const [savingOidc, setSavingOidc] = useState(false);
  const [testingOidc, setTestingOidc] = useState(false);
  const [discoveryResult, setDiscoveryResult] = useState<{
    authorization_endpoint: string;
    token_endpoint: string;
    userinfo_endpoint?: string;
  } | null>(null);

  // Logs state
  const [logsSubTab, setLogsSubTab] = useState<'app' | 'audit'>('app');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logTargets, setLogTargets] = useState<string[]>([]);
  const [logLevel, setLogLevel] = useState('');
  const [logTarget, setLogTarget] = useState('');
  const [logSearch, setLogSearch] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [autoRefreshLogs, setAutoRefreshLogs] = useState(false);

  // Audit Trail state
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Backups state
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState<string | null>(null);
  const [importingZip, setImportingZip] = useState(false);
  const importZipInputRef = useRef<HTMLInputElement>(null);

  // MCP copy state
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Scheduled Jobs state
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [jobIntervals, setJobIntervals] = useState<Record<string, string>>({});
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);
  const [savingJobId, setSavingJobId] = useState<string | null>(null);
  const [jobSearch, setJobSearch] = useState('');
  const [jobStatusFilter, setJobStatusFilter] = useState<'all' | 'enabled' | 'disabled' | 'errors'>('all');
  const [jobCategoryFilter, setJobCategoryFilter] = useState<'all' | 'recipes' | 'media' | 'cooking' | 'system'>('all');
  const [jobDurations, setJobDurations] = useState<Record<string, number>>({});
  const [expandedJobLogs, setExpandedJobLogs] = useState<Record<string, boolean>>({});
  const [jobLogs, setJobLogs] = useState<Record<string, ScheduledJobLogEntry[]>>({});
  const [loadingJobLogs, setLoadingJobLogs] = useState<Record<string, boolean>>({});
  const [jobLogsErrorsOnly, setJobLogsErrorsOnly] = useState<Record<string, boolean>>({});

  const loadJobLogs = useCallback(async (jobId: string) => {
    setLoadingJobLogs((prev) => ({ ...prev, [jobId]: true }));
    try {
      const entries = await api.getAdminJobLogs(jobId, 50);
      setJobLogs((prev) => ({ ...prev, [jobId]: entries }));
    } catch (e: any) {
      showNotice('err', e.message || `Failed to load logs for ${jobId}`);
    } finally {
      setLoadingJobLogs((prev) => ({ ...prev, [jobId]: false }));
    }
  }, []);

  const showNotice = (type: 'ok' | 'err', text: string) => {
    setNotice({ type, text });
    if (type === 'ok') {
      setTimeout(() => setNotice((prev) => (prev?.text === text ? null : prev)), 4000);
    }
  };

  const loadSystemInfo = useCallback(async () => {
    setLoadingSys(true);
    try {
      setSysInfo(await api.getAdminSystemInfo());
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load system info');
    } finally {
      setLoadingSys(false);
    }
  }, []);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      setUsers(await api.listAdminUsers());
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load users');
    } finally {
      setLoadingUsers(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      setSettings(await api.getAdminSettings());
      setSecretInput('');
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load settings');
    }
  }, []);

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await api.getAdminLogs({
        limit: 250,
        level: logLevel || undefined,
        target: logTarget || undefined,
        search: logSearch || undefined,
      });
      setLogs(res.entries || []);
      setLogTotal(res.total || 0);
      setLogTargets(res.targets || []);
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load logs');
    } finally {
      setLoadingLogs(false);
    }
  }, [logLevel, logTarget, logSearch]);

  const loadAuditLogs = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const entries = await api.getAdminAuditLogs(200);
      setAuditLogs(entries);
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load audit trail');
    } finally {
      setLoadingAudit(false);
    }
  }, []);

  const loadBackups = useCallback(async () => {
    setLoadingBackups(true);
    try {
      setBackups(await api.listAdminBackups());
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load backups');
    } finally {
      setLoadingBackups(false);
    }
  }, []);

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const list = await api.listAdminJobs();
      setJobs(list);
      const map: Record<string, string> = {};
      for (const j of list) map[j.id] = String(j.interval_hours);
      setJobIntervals(map);
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load scheduled jobs');
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  const [oauthClients, setOauthClients] = useState<any[]>([]);
  const [mcpActivity, setMcpActivity] = useState<any[]>([]);
  const [loadingMcpExtra, setLoadingMcpExtra] = useState(false);
  const [tagsList, setTagsList] = useState<Array<{ name: string; count: number }>>([]);
  const [renameFrom, setRenameFrom] = useState('');
  const [renameTo, setRenameTo] = useState('');
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);

  const loadTagsList = useCallback(async () => {
    try {
      const res = await api.listTags();
      setTagsList(res.tags || []);
    } catch {
      // ignore
    }
  }, []);

  const loadMcpExtras = useCallback(async () => {
    setLoadingMcpExtra(true);
    try {
      const [clientsRes, activityRes] = await Promise.all([
        api.getAdminOAuthClients(),
        api.getAdminMcpActivity({ limit: 50 }),
      ]);
      setOauthClients(clientsRes.clients || []);
      setMcpActivity(activityRes.entries || []);
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to load MCP OAuth & activity');
    } finally {
      setLoadingMcpExtra(false);
    }
  }, []);

  const loadGeminiModels = useCallback(async (showFeedback = false) => {
    setLoadingGeminiModels(true);
    try {
      const res = await api.listAdminGeminiModels();
      if (res.ok && Array.isArray(res.models)) {
        setGeminiModels(res.models);
        if (showFeedback) {
          showNotice('ok', `Loaded ${res.models.length} Gemini models.`);
        }
      } else if (showFeedback) {
        showNotice('err', res.error || 'Could not load Gemini models.');
      }
    } catch (e: any) {
      if (showFeedback) showNotice('err', e.message || 'Could not load Gemini models.');
    } finally {
      setLoadingGeminiModels(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'overview' || activeTab === 'mcp') loadSystemInfo();
    if (activeTab === 'overview') loadTagsList();
    if (activeTab === 'mcp') loadMcpExtras();
    if (activeTab === 'users') loadUsers();
    if (activeTab === 'oidc' || activeTab === 'site') {
      loadSettings();
    }
    if (activeTab === 'integrations') {
      loadSettings();
      loadGeminiModels(false);
    }
    if (activeTab === 'logs') {
      if (logsSubTab === 'audit') loadAuditLogs();
      else loadLogs();
    }
    if (activeTab === 'exports') loadBackups();
    if (activeTab === 'jobs') loadJobs();
  }, [activeTab, logsSubTab, loadSystemInfo, loadMcpExtras, loadUsers, loadSettings, loadLogs, loadAuditLogs, loadBackups, loadJobs]);

  useEffect(() => {
    if (activeTab !== 'logs' || logsSubTab !== 'app' || !autoRefreshLogs) return;
    const id = setInterval(() => {
      loadLogs();
    }, 3000);
    return () => clearInterval(id);
  }, [activeTab, logsSubTab, autoRefreshLogs, loadLogs]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    });
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingUser(true);
    try {
      await api.createAdminUser({
        email: newUserEmail.trim(),
        password: newUserPassword,
        is_admin: newUserIsAdmin,
      });
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserIsAdmin(false);
      showNotice('ok', 'User created successfully.');
      loadUsers();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to create user');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleRole = async (u: AdminUser) => {
    try {
      await api.updateAdminUserRole(u.id, !u.is_admin);
      showNotice('ok', `Updated role for ${u.email}.`);
      loadUsers();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to update role');
    }
  };

  const handleDeleteUser = async (u: AdminUser) => {
    if (!window.confirm(`Delete user ${u.email} and their data?`)) return;
    try {
      await api.deleteAdminUser(u.id);
      showNotice('ok', `Deleted user ${u.email}.`);
      loadUsers();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to delete user');
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPasswordUser || !resetPasswordVal.trim()) return;
    try {
      await api.resetAdminUserPassword(resetPasswordUser.id, resetPasswordVal);
      showNotice('ok', `Password reset for ${resetPasswordUser.email}.`);
      setResetPasswordUser(null);
      setResetPasswordVal('');
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to reset password');
    }
  };

  const handleSaveOidc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavingOidc(true);
    try {
      const payload: Partial<AdminSettings> & {
        oidc_client_secret?: string;
        google_client_secret?: string;
        gemini_api_key?: string;
        smtp_password?: string;
      } = {
        ...settings,
      };
      if (secretInput.trim()) {
        payload.oidc_client_secret = secretInput.trim();
      }
      if (googleSecretInput.trim()) {
        payload.google_client_secret = googleSecretInput.trim();
      }
      if (geminiKeyInput.trim()) {
        payload.gemini_api_key = geminiKeyInput.trim();
      }
      if (smtpPasswordInput.trim()) {
        payload.smtp_password = smtpPasswordInput.trim();
      }
      const updated = await api.updateAdminSettings(payload);
      setSettings(updated);
      setSecretInput('');
      setGoogleSecretInput('');
      setGeminiKeyInput('');
      setSmtpPasswordInput('');
      showNotice('ok', 'Settings saved and active immediately.');
      if (onAuthChanged) onAuthChanged();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to save settings');
    } finally {
      setSavingOidc(false);
    }
  };

  const handleTestDiscovery = async () => {
    if (!settings?.oidc_issuer_url?.trim()) {
      showNotice('err', 'Enter an OIDC Issuer URL first.');
      return;
    }
    setTestingOidc(true);
    setDiscoveryResult(null);
    try {
      const res = await api.testOidcDiscovery(settings.oidc_issuer_url.trim());
      setDiscoveryResult(res);
      showNotice('ok', 'OIDC discovery endpoint responded successfully.');
    } catch (e: any) {
      showNotice('err', e.message || 'Discovery failed');
    } finally {
      setTestingOidc(false);
    }
  };

  const handleClearLogs = async () => {
    if (!window.confirm('Clear all in-memory application logs?')) return;
    try {
      await api.clearAdminLogs();
      showNotice('ok', 'Application logs cleared.');
      loadLogs();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to clear logs');
    }
  };

  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    try {
      const info = await api.createAdminBackup();
      showNotice('ok', `Backup created: ${info.filename}`);
      loadBackups();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to create backup');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleDeleteBackup = async (filename: string) => {
    if (!window.confirm(`Delete backup ${filename}?`)) return;
    try {
      await api.deleteAdminBackup(filename);
      showNotice('ok', `Deleted ${filename}`);
      loadBackups();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to delete backup');
    }
  };

  const handleRestoreBackup = async (filename: string) => {
    if (
      !window.confirm(
        `Restore database from "${filename}"? The current database will be snapshotted first for safety, then replaced with this backup.`
      )
    ) {
      return;
    }
    setRestoringBackup(filename);
    try {
      const res = await api.restoreAdminBackup(filename);
      const msg = res?.safety_snapshot
        ? `Restored database from ${res.restored_from || filename} (safety snapshot: ${res.safety_snapshot}).`
        : `Restored database from ${filename}.`;
      showNotice('ok', msg);
      loadBackups();
      loadSystemInfo();
    } catch (e: any) {
      showNotice('err', e.message || 'Failed to restore backup');
    } finally {
      setRestoringBackup(null);
    }
  };

  const handleImportRecipesZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingZip(true);
    try {
      const res = await api.importAllRecipesZip(file);
      const parts = [
        `${res.imported} imported`,
        res.updated > 0 ? `${res.updated} updated` : null,
        res.failed > 0 ? `${res.failed} failed` : null,
      ].filter(Boolean);
      showNotice(
        res.failed > 0 && res.imported === 0 && res.updated === 0 ? 'err' : 'ok',
        `ZIP import complete: ${parts.join(', ')}.`
      );
      loadSystemInfo();
    } catch (err: any) {
      showNotice('err', err.message || 'Failed to import recipes ZIP');
    } finally {
      setImportingZip(false);
      if (importZipInputRef.current) {
        importZipInputRef.current.value = '';
      }
    }
  };

  const mcpOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const mcpUrl = `${mcpOrigin}${sysInfo?.mcp_endpoint || '/mcp'}`;
  const mcpClientConfig = JSON.stringify(
    {
      mcpServers: {
        recipemanager: {
          url: mcpUrl,
          headers: {
            Authorization: 'Bearer YOUR_API_TOKEN',
          },
        },
      },
    },
    null,
    2
  );

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <Activity size={16} /> },
    { id: 'users', label: 'Users', icon: <Users size={16} /> },
    { id: 'oidc', label: 'OIDC & Auth', icon: <KeyRound size={16} /> },
    { id: 'integrations', label: 'AI & Email', icon: <Sparkles size={16} /> },
    { id: 'site', label: 'Site Settings', icon: <Shield size={16} /> },
    { id: 'logs', label: 'Logs', icon: <ScrollText size={16} /> },
    { id: 'exports', label: 'Exports & Backups', icon: <Database size={16} /> },
    { id: 'jobs', label: 'Scheduled Jobs', icon: <Clock size={16} /> },
    { id: 'mcp', label: 'MCP Server', icon: <Plug size={16} /> },
    { id: 'about', label: 'About', icon: <Info size={16} /> },
  ];

  const cardStyle: React.CSSProperties = {
    background: 'var(--bg-card)',
    border: '1px solid var(--border-color)',
    borderRadius: '14px',
    padding: '1.25rem',
    minWidth: 0,
    maxWidth: '100%',
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '0.55rem 0.75rem',
    borderRadius: '8px',
    border: '1px solid var(--border-color)',
    background: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    fontSize: '0.9rem',
  };

  const levelColor = (lvl: string) => {
    switch (lvl.toUpperCase()) {
      case 'ERROR':
        return '#ef4444';
      case 'WARN':
        return '#f59e0b';
      case 'DEBUG':
        return '#8b5cf6';
      default:
        return '#10b981';
    }
  };

  return (
    <div style={{ maxWidth: '1120px', margin: '0 auto', paddingBottom: '3rem' }}>
      {/* Header */}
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <button
            onClick={onBack}
            className="btn btn-ghost btn-sm"
            title="Back to Recipes"
            style={{ padding: '0.5rem' }}
          >
            <ArrowLeft size={20} />
          </button>
          <div>
            <h1
              style={{
                fontSize: '1.65rem',
                fontWeight: 800,
                color: 'var(--text-primary)',
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                margin: 0,
              }}
            >
              <Shield size={24} style={{ color: 'var(--accent)' }} />
              Administration
            </h1>
            <p style={{ color: 'var(--text-secondary)', margin: '0.2rem 0 0', fontSize: '0.9rem' }}>
              Users, OIDC single sign-on, application logs, backups, exports, and MCP server
            </p>
          </div>
        </div>
      </div>

      {/* Notice Banner */}
      {notice && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.6rem',
            padding: '0.75rem 1rem',
            marginBottom: '1rem',
            borderRadius: '10px',
            border: `1px solid ${notice.type === 'ok' ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
            background: notice.type === 'ok' ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)',
            color: notice.type === 'ok' ? '#10b981' : '#ef4444',
            fontSize: '0.9rem',
          }}
        >
          {notice.type === 'ok' ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Tab Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.4rem',
          borderBottom: '1px solid var(--border-color)',
          paddingBottom: '0.6rem',
          marginBottom: '1.5rem',
        }}
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`btn btn-sm ${active ? 'btn-primary' : 'btn-ghost'}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                whiteSpace: 'nowrap',
              }}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Overview Tab */}
      {activeTab === 'overview' && (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={loadSystemInfo}
              className="btn btn-secondary btn-sm"
              disabled={loadingSys}
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
          {sysInfo ? (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '0.9rem',
                }}
              >
                {[
                  { label: 'Recipes', value: `${sysInfo.stats.recipe_count} (${sysInfo.stats.public_recipe_count} public)` },
                  { label: 'Users', value: `${sysInfo.stats.user_count} (${sysInfo.stats.admin_count} admin)` },
                  { label: 'Passkeys', value: String(sysInfo.stats.passkey_count) },
                  { label: 'API Tokens', value: String(sysInfo.stats.api_token_count) },
                  { label: 'Database Size', value: formatBytes(sysInfo.stats.db_size_bytes) },
                  { label: 'Buffered Logs', value: String(sysInfo.log_entries) },
                ].map((stat) => (
                  <div key={stat.label} style={cardStyle}>
                    <div style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', marginBottom: '0.35rem' }}>
                      {stat.label}
                    </div>
                    <div style={{ color: 'var(--text-primary)', fontSize: '1.25rem', fontWeight: 700 }}>
                      {stat.value}
                    </div>
                  </div>
                ))}
              </div>
              <div style={cardStyle}>
                <h3 style={{ margin: '0 0 0.85rem', fontSize: '1rem' }}>System & Capabilities</h3>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: '0.6rem',
                    fontSize: '0.9rem',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <div>Version: <strong style={{ color: 'var(--text-primary)' }}>v{sysInfo.app_version}</strong></div>
                  <div>Platform: <strong style={{ color: 'var(--text-primary)' }}>{sysInfo.os}/{sysInfo.arch}</strong></div>
                  <div>SQLite: <strong style={{ color: 'var(--text-primary)' }}>{sysInfo.stats.sqlite_version}</strong></div>
                  <div>OIDC: <strong style={{ color: sysInfo.oidc_enabled ? '#10b981' : 'var(--text-secondary)' }}>{sysInfo.oidc_enabled ? `Enabled (${sysInfo.oidc_provider_name || 'SSO'})` : 'Disabled'}</strong></div>
                  <div>Google OAuth: <strong style={{ color: sysInfo.google_auth_enabled ? '#10b981' : 'var(--text-secondary)' }}>{sysInfo.google_auth_enabled ? 'Enabled' : 'Disabled'}</strong></div>
                  <div>MCP Server: <strong style={{ color: '#10b981' }}>Enabled ({sysInfo.mcp_endpoint})</strong></div>
                </div>
              </div>

              {/* Manage / Merge Tags (#5) */}
              <div style={cardStyle}>
                <h3 style={{ margin: '0 0 0.65rem', fontSize: '1rem' }}>Manage Tags ({tagsList.length})</h3>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!renameFrom.trim() || !renameTo.trim()) return;
                    try {
                      const res = await api.renameTag(renameFrom.trim(), renameTo.trim());
                      showNotice('ok', `Renamed "${res.from_tag}" → "${res.to_tag}" across ${res.updated_recipes} recipe(s).`);
                      setRenameFrom('');
                      setRenameTo('');
                      loadTagsList();
                    } catch (err: any) {
                      showNotice('err', err.message || 'Failed to rename tag');
                    }
                  }}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}
                >
                  <select className="input" value={renameFrom} onChange={(e) => setRenameFrom(e.target.value)} style={{ width: '200px' }}>
                    <option value="">Select tag to rename/merge...</option>
                    {tagsList.map((t) => (
                      <option key={t.name} value={t.name}>{t.name} ({t.count})</option>
                    ))}
                  </select>
                  <span style={{ color: 'var(--text-muted)' }}>→</span>
                  <input className="input" placeholder="New or existing tag name" value={renameTo} onChange={(e) => setRenameTo(e.target.value)} style={{ width: '210px' }} />
                  <button type="submit" className="btn btn-primary btn-sm" disabled={!renameFrom || !renameTo.trim()}>Rename / Merge</button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={!renameFrom}
                    onClick={async () => {
                      if (!renameFrom) return;
                      if (!window.confirm(`Remove tag "${renameFrom}" from all recipes you can modify?`)) return;
                      try {
                        const res = await api.deleteTag(renameFrom);
                        showNotice('ok', `Removed tag "${res.tag}" from ${res.updated_recipes} recipe(s).`);
                        setRenameFrom('');
                        setRenameTo('');
                        loadTagsList();
                      } catch (err: any) {
                        showNotice('err', err.message || 'Failed to remove tag');
                      }
                    }}
                  >
                    Remove Tag
                  </button>
                </form>
              </div>
            </>
          ) : (
            <div style={cardStyle}>Loading system information...</div>
          )}
        </div>
      )}

      {/* Users Tab */}
      {activeTab === 'users' && (
        <div className="admin-tab-grid">
          <form onSubmit={handleCreateUser} style={cardStyle}>
            <h3 style={{ margin: '0 0 0.9rem', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Plus size={16} /> Create User
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
              <div>
                <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Email</label>
                <input
                  type="email"
                  required
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  placeholder="chef@example.com"
                  style={inputStyle}
                />
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newUserPassword}
                  onChange={(e) => setNewUserPassword(e.target.value)}
                  placeholder="••••••••"
                  style={inputStyle}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.9rem', paddingBottom: '0.45rem' }}>
                <input
                  type="checkbox"
                  checked={newUserIsAdmin}
                  onChange={(e) => setNewUserIsAdmin(e.target.checked)}
                />
                Administrator
              </label>
              <button type="submit" className="btn btn-primary btn-sm" disabled={creatingUser}>
                {creatingUser ? 'Creating...' : 'Create User'}
              </button>
            </div>
          </form>

          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Registered Users ({users.length})</h3>
              <button type="button" onClick={loadUsers} className="btn btn-ghost btn-sm" disabled={loadingUsers}>
                <RefreshCw size={14} /> Refresh
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                    <th style={{ padding: '0.6rem' }}>Email</th>
                    <th style={{ padding: '0.6rem' }}>Role</th>
                    <th style={{ padding: '0.6rem' }}>Auth</th>
                    <th style={{ padding: '0.6rem' }}>Owned Data</th>
                    <th style={{ padding: '0.6rem' }}>Household</th>
                    <th style={{ padding: '0.6rem' }}>Joined</th>
                    <th style={{ padding: '0.6rem', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => {
                    const isSelf = currentUser?.id === u.id;
                    const isExpanded = expandedUserId === u.id;
                    return (
                      <React.Fragment key={u.id}>
                        <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
                          <td style={{ padding: '0.65rem', fontWeight: 600 }}>
                            {u.email} {isSelf && <span style={{ fontSize: '0.75rem', color: 'var(--accent)' }}>(you)</span>}
                          </td>
                          <td style={{ padding: '0.65rem' }}>
                            <span
                              style={{
                                padding: '0.15rem 0.5rem',
                                borderRadius: '999px',
                                fontSize: '0.75rem',
                                fontWeight: 600,
                                background: u.is_admin ? 'rgba(99,102,241,0.18)' : 'rgba(148,163,184,0.15)',
                                color: u.is_admin ? '#818cf8' : 'var(--text-secondary)',
                              }}
                            >
                              {u.is_admin ? 'Admin' : 'User'}
                            </span>
                          </td>
                          <td style={{ padding: '0.65rem', color: 'var(--text-secondary)' }}>
                            {u.has_password ? 'Password' : 'SSO / OIDC'}
                            {u.passkey_count > 0 && (
                              <span style={{ fontSize: '0.75rem', marginLeft: '0.35rem', color: 'var(--accent)' }}>
                                +{u.passkey_count} passkey{u.passkey_count === 1 ? '' : 's'}
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '0.65rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                            <strong style={{ color: 'var(--text-primary)' }}>{u.recipe_count ?? 0}</strong> recipes
                            {(u.private_recipe_count ?? 0) > 0 && ` (${u.private_recipe_count} priv)`}
                            {' · '}
                            {u.favorite_count ?? 0} favs
                            {' · '}
                            {u.cook_log_count ?? 0} cooked
                          </td>
                          <td style={{ padding: '0.65rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                            {u.household_name || '—'}
                          </td>
                          <td style={{ padding: '0.65rem', fontSize: '0.8rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {u.created_at ? u.created_at.slice(0, 10) : '—'}
                          </td>
                          <td style={{ padding: '0.65rem', textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => setExpandedUserId(isExpanded ? null : u.id)}
                              >
                                {isExpanded ? 'Hide' : 'Details'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={isSelf && u.is_admin}
                                onClick={() => handleToggleRole(u)}
                                title={u.is_admin ? 'Demote to User' : 'Promote to Admin'}
                              >
                                {u.is_admin ? 'Demote' : 'Make Admin'}
                              </button>
                              {u.has_password && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => {
                                    setResetPasswordUser(u);
                                    setResetPasswordVal('');
                                  }}
                                >
                                  Reset PW
                                </button>
                              )}
                              {!isSelf && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  style={{ color: '#ef4444' }}
                                  onClick={() => handleDeleteUser(u)}
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr style={{ background: 'var(--bg-primary)', borderBottom: '1px solid var(--border-color)' }}>
                            <td colSpan={7} style={{ padding: '0.85rem 1rem' }}>
                              <div
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                                  gap: '0.6rem',
                                  fontSize: '0.82rem',
                                }}
                              >
                                <div><span style={{ color: 'var(--text-secondary)' }}>Public Recipes:</span> <strong>{u.public_recipe_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Private Recipes:</span> <strong>{u.private_recipe_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Favorites:</span> <strong>{u.favorite_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Cook Logs:</span> <strong>{u.cook_log_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Recipe Notes:</span> <strong>{u.notes_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Meal Plan Items:</span> <strong>{u.meal_plan_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Shopping Lists:</span> <strong>{u.shopping_list_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Passkeys:</span> <strong>{u.passkey_count}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>API Tokens:</span> <strong>{u.api_token_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>OAuth Grants:</span> <strong>{u.oauth_grant_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Active Shares:</span> <strong>{u.share_link_count ?? 0}</strong></div>
                                <div><span style={{ color: 'var(--text-secondary)' }}>Household:</span> <strong>{u.household_name || 'None'}</strong></div>
                              </div>
                              <div style={{ marginTop: '0.55rem', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                User ID: <code>{u.id}</code> &middot; Joined: {u.created_at || 'Unknown'}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {resetPasswordUser && (
            <form onSubmit={handleResetPassword} style={cardStyle}>
              <h4 style={{ margin: '0 0 0.75rem' }}>Reset password for {resetPasswordUser.email}</h4>
              <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                <input
                  type="password"
                  required
                  minLength={6}
                  placeholder="New password"
                  value={resetPasswordVal}
                  onChange={(e) => setResetPasswordVal(e.target.value)}
                  style={{ ...inputStyle, maxWidth: '300px' }}
                />
                <button type="submit" className="btn btn-primary btn-sm">Update Password</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setResetPasswordUser(null)}>Cancel</button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* OIDC Settings Tab */}
      {activeTab === 'oidc' && (
        <div style={cardStyle}>
          {settings ? (
            <form onSubmit={handleSaveOidc} style={{ display: 'grid', gap: '1rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem' }}>OpenID Connect (OIDC) Settings</h3>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    Saved directly in SQLite and applied immediately without restarting.
                  </p>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={settings.oidc_enabled}
                    onChange={(e) => setSettings({ ...settings, oidc_enabled: e.target.checked })}
                  />
                  Enable OIDC Login
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.85rem' }}>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Provider Name</label>
                  <input
                    type="text"
                    value={settings.oidc_provider_name}
                    onChange={(e) => setSettings({ ...settings, oidc_provider_name: e.target.value })}
                    placeholder="Pocket ID"
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Admin Group Claim</label>
                  <input
                    type="text"
                    value={settings.oidc_admin_group}
                    onChange={(e) => setSettings({ ...settings, oidc_admin_group: e.target.value })}
                    placeholder="admins"
                    style={inputStyle}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Issuer URL</label>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <input
                    type="url"
                    value={settings.oidc_issuer_url}
                    onChange={(e) => setSettings({ ...settings, oidc_issuer_url: e.target.value })}
                    placeholder="https://pocketid.example.com"
                    style={{ ...inputStyle, flex: '1 1 200px', minWidth: 0 }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleTestDiscovery}
                    disabled={testingOidc}
                  >
                    <Sparkles size={14} /> {testingOidc ? 'Testing...' : 'Test Discovery'}
                  </button>
                </div>
                {discoveryResult && (
                  <div style={{ marginTop: '0.5rem', fontSize: '0.8rem', color: '#10b981', background: 'rgba(16,185,129,0.08)', padding: '0.5rem 0.75rem', borderRadius: '8px' }}>
                    <div><strong>Auth:</strong> {discoveryResult.authorization_endpoint}</div>
                    <div><strong>Token:</strong> {discoveryResult.token_endpoint}</div>
                    {discoveryResult.userinfo_endpoint && (
                      <div><strong>Userinfo:</strong> {discoveryResult.userinfo_endpoint}</div>
                    )}
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.85rem' }}>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Client ID</label>
                  <input
                    type="text"
                    value={settings.oidc_client_id}
                    onChange={(e) => setSettings({ ...settings, oidc_client_id: e.target.value })}
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    Client Secret {settings.oidc_client_secret_configured ? `(saved: ${settings.oidc_client_secret_masked})` : ''}
                  </label>
                  <input
                    type="password"
                    value={secretInput}
                    onChange={(e) => setSecretInput(e.target.value)}
                    placeholder={settings.oidc_client_secret_configured ? 'Leave blank to keep current secret' : 'Enter client secret'}
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Redirect URI</label>
                  <input
                    type="url"
                    value={settings.oidc_redirect_uri}
                    onChange={(e) => setSettings({ ...settings, oidc_redirect_uri: e.target.value })}
                    placeholder="https://recipes.example.com/login/oidc/callback"
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Scopes</label>
                  <input
                    type="text"
                    value={settings.oidc_scopes}
                    onChange={(e) => setSettings({ ...settings, oidc_scopes: e.target.value })}
                    placeholder="openid email profile groups"
                    style={inputStyle}
                  />
                </div>
              </div>

              {/* Google OAuth Settings */}
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.15rem', display: 'grid', gap: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h4 style={{ margin: 0, fontSize: '0.98rem' }}>Google OAuth Settings</h4>
                  {settings.google_env_configured && (
                    <span className="badge" style={{ fontSize: '0.72rem' }}>Env configured</span>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem' }}>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Google Client ID</label>
                    <input
                      type="text"
                      value={settings.google_client_id || ''}
                      onChange={(e) => setSettings({ ...settings, google_client_id: e.target.value })}
                      placeholder="xxx.apps.googleusercontent.com"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Google Client Secret {settings.google_client_secret_configured ? `(saved: ${settings.google_client_secret_masked})` : ''}
                    </label>
                    <input
                      type="password"
                      value={googleSecretInput}
                      onChange={(e) => setGoogleSecretInput(e.target.value)}
                      placeholder={settings.google_client_secret_configured ? 'Leave blank to keep current secret' : 'Enter Google client secret'}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Redirect URI</label>
                    <input
                      type="url"
                      value={settings.google_redirect_uri || ''}
                      onChange={(e) => setSettings({ ...settings, google_redirect_uri: e.target.value })}
                      placeholder="https://recipes.example.com/login/google/callback"
                      style={inputStyle}
                    />
                  </div>
                </div>
              </div>

              {/* Registration & Access Control */}
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.15rem', display: 'grid', gap: '0.75rem' }}>
                <h4 style={{ margin: 0, fontSize: '0.98rem' }}>Registration &amp; Access Control</h4>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={settings.allow_registration !== false}
                    onChange={(e) => setSettings({ ...settings, allow_registration: e.target.checked })}
                  />
                  <span>
                    Allow public self-registration
                    <SettingHelp text="When disabled, only admins can create local accounts (OIDC/SSO sign-ins still work)." />
                  </span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.require_login)}
                    onChange={(e) => setSettings({ ...settings, require_login: e.target.checked })}
                  />
                  <span>
                    Private-instance mode
                    <SettingHelp text="Requires users to sign in before viewing any recipes, even ones marked public." />
                  </span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.9rem' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.sso_only_mode)}
                    onChange={(e) => setSettings({ ...settings, sso_only_mode: e.target.checked })}
                  />
                  <span>
                    SSO-only mode
                    <SettingHelp text="Blocks local email/password login whenever OIDC or Google OAuth is configured." />
                  </span>
                </label>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    Allowed Signup Domains (optional)
                    <SettingHelp text="Comma-separated list of email domains allowed to register (e.g. example.com). Leave blank to allow any domain." />
                  </label>
                  <input
                    type="text"
                    value={settings.allowed_signup_domains || ''}
                    onChange={(e) => setSettings({ ...settings, allowed_signup_domains: e.target.value })}
                    placeholder="example.com, family.org"
                    style={inputStyle}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={savingOidc}>
                  <Save size={14} /> {savingOidc ? 'Saving...' : 'Save Auth Settings'}
                </button>
              </div>
            </form>
          ) : (
            <div>Loading authentication settings...</div>
          )}
        </div>
      )}

      {/* AI & Email Tab */}
      {activeTab === 'integrations' && (
        <div className="admin-tab-grid">
          {settings ? (
            <form onSubmit={handleSaveOidc} style={{ ...cardStyle, display: 'grid', gap: '1.25rem' }}>
              {/* Gemini AI Configuration */}
              <div style={{ display: 'grid', gap: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Gemini AI Configuration</h3>
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    {settings.gemini_api_key_configured
                      ? `Configured (${settings.gemini_api_key_masked})`
                      : 'Not configured'}
                    {settings.gemini_env_configured ? ' · env fallback present' : ''}
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem', alignItems: 'end' }}>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Gemini API Key {settings.gemini_api_key_configured ? `(saved: ${settings.gemini_api_key_masked})` : ''}
                      <SettingHelp text="Used for AI recipe imports from URLs, text, YouTube transcripts, and cookbook photos. Overrides GEMINI_API_KEY env var." />
                    </label>
                    <input
                      id="admin-gemini-api-key-input"
                      type="password"
                      value={geminiKeyInput}
                      onChange={(e) => setGeminiKeyInput(e.target.value)}
                      placeholder={settings.gemini_api_key_configured ? 'Leave blank to keep current API key' : 'Enter GEMINI_API_KEY'}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.15rem' }}>
                      <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                        Gemini Model {geminiModels.length > 0 ? `(${geminiModels.length} live)` : ''}
                        <SettingHelp text="Fetched directly from Gemini's /v1beta/models API. Automatically falls back if the primary model returns 503." />
                      </label>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '0.1rem 0.4rem', fontSize: '0.72rem' }}
                        disabled={loadingGeminiModels}
                        onClick={() => loadGeminiModels(true)}
                      >
                        <RefreshCw size={11} /> {loadingGeminiModels ? 'Loading...' : 'Refresh'}
                      </button>
                    </div>
                    <select
                      id="admin-gemini-model-select"
                      value={settings.gemini_model || 'gemini-flash-latest'}
                      onChange={(e) => setSettings({ ...settings, gemini_model: e.target.value })}
                      style={inputStyle}
                    >
                      {geminiModels.length > 0 ? (
                        <>
                          {settings.gemini_model &&
                            !geminiModels.some((m) => m.id === settings.gemini_model) && (
                              <option value={settings.gemini_model}>{settings.gemini_model} (saved)</option>
                            )}
                          {geminiModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id}
                            </option>
                          ))}
                        </>
                      ) : (
                        <>
                          <option value="gemini-flash-latest">gemini-flash-latest</option>
                          <option value="gemini-3.6-flash">gemini-3.6-flash</option>
                          <option value="gemini-3.8-flash">gemini-3.8-flash</option>
                          <option value="gemini-helium">gemini-helium</option>
                          <option value="gemini-flash-lite-latest">gemini-flash-lite-latest</option>
                          {settings.gemini_model &&
                            ![
                              'gemini-flash-latest',
                              'gemini-3.6-flash',
                              'gemini-3.8-flash',
                              'gemini-helium',
                              'gemini-flash-lite-latest',
                            ].includes(settings.gemini_model) && (
                              <option value={settings.gemini_model}>{settings.gemini_model} (saved)</option>
                            )}
                        </>
                      )}
                    </select>
                  </div>
                  <div style={{ display: 'grid', gap: '0.25rem', minWidth: 200 }}>
                    <label htmlFor="admin-gemini-nutrition-model-select" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                      Nutrition Backfill Model (cheaper)
                    </label>
                    <select
                      id="admin-gemini-nutrition-model-select"
                      value={settings.gemini_nutrition_model || 'gemini-flash-lite-latest'}
                      onChange={(e) => setSettings({ ...settings, gemini_nutrition_model: e.target.value })}
                      style={inputStyle}
                    >
                      <option value="gemini-flash-lite-latest">gemini-flash-lite-latest (recommended)</option>
                      <option value="gemini-flash-latest">gemini-flash-latest</option>
                      <option value="gemini-3.6-flash">gemini-3.6-flash</option>
                      <option value="gemini-3.8-flash">gemini-3.8-flash</option>
                      <option value="gemini-helium">gemini-helium</option>
                      {geminiModels
                        .filter(
                          (m) =>
                            ![
                              'gemini-flash-lite-latest',
                              'gemini-flash-latest',
                              'gemini-3.6-flash',
                              'gemini-3.8-flash',
                              'gemini-helium',
                            ].includes(m.id)
                        )
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.id}
                          </option>
                        ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    id="admin-test-gemini-btn"
                    className="btn btn-secondary btn-sm"
                    disabled={testingGemini}
                    onClick={async () => {
                      setTestingGemini(true);
                      setGeminiTestResult(null);
                      try {
                        const res = await api.testAdminGemini(settings.gemini_model || undefined);
                        if (res.ok) {
                          const msg = res.message || 'Gemini key is valid.';
                          setGeminiTestResult({ ok: true, text: msg });
                          showNotice('ok', msg);
                        } else {
                          const msg = res.error || 'Gemini key test failed.';
                          setGeminiTestResult({ ok: false, text: msg });
                          showNotice('err', msg);
                        }
                      } catch (e: any) {
                        const msg = e.message || 'Gemini key test failed.';
                        setGeminiTestResult({ ok: false, text: msg });
                        showNotice('err', msg);
                      } finally {
                        setTestingGemini(false);
                      }
                    }}
                  >
                    {testingGemini ? 'Testing...' : 'Test Gemini Key'}
                  </button>
                </div>
                {geminiTestResult && (
                  <div
                    role="status"
                    style={{
                      fontSize: '0.84rem',
                      padding: '0.55rem 0.75rem',
                      borderRadius: '8px',
                      background: geminiTestResult.ok ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
                      color: geminiTestResult.ok ? '#10b981' : '#ef4444',
                      border: `1px solid ${geminiTestResult.ok ? 'rgba(16,185,129,0.35)' : 'rgba(239,68,68,0.35)'}`,
                      wordBreak: 'break-word',
                    }}
                  >
                    {geminiTestResult.text}
                  </div>
                )}
              </div>

              {/* Email (SMTP) Configuration */}
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.15rem', display: 'grid', gap: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Email (SMTP) Configuration</h3>
                  {settings.smtp_env_configured && (
                    <span className="badge" style={{ fontSize: '0.72rem' }}>Env fallback detected</span>
                  )}
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.9rem' }}>
                  <input
                    id="admin-smtp-enabled"
                    type="checkbox"
                    checked={Boolean(settings.smtp_enabled)}
                    onChange={(e) => setSettings({ ...settings, smtp_enabled: e.target.checked })}
                  />
                  <span>
                    Enable SMTP Email Delivery
                    <SettingHelp text="Turns outbound SMTP email on or off globally." />
                  </span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.9rem' }}>
                  <input
                    id="admin-welcome-email-enabled"
                    type="checkbox"
                    checked={settings.welcome_email_enabled !== false}
                    onChange={(e) => setSettings({ ...settings, welcome_email_enabled: e.target.checked })}
                  />
                  <span>
                    Send Welcome Email on Registration
                    <SettingHelp text="Sends a welcome email in the background whenever a new user registers or signs in for the first time via OAuth/OIDC." />
                  </span>
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem' }}>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      SMTP Host
                      <SettingHelp text="Hostname or IP of your SMTP mail relay (e.g. smtp.gmail.com, smtp.brevo.com)." />
                    </label>
                    <input
                      id="admin-smtp-host"
                      type="text"
                      value={settings.smtp_host || ''}
                      onChange={(e) => setSettings({ ...settings, smtp_host: e.target.value })}
                      placeholder="smtp.example.com"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      SMTP Port
                      <SettingHelp text="Usually 587 for STARTTLS, 465 for implicit TLS/SSL, or 25/1025 for plain relays." />
                    </label>
                    <input
                      id="admin-smtp-port"
                      type="text"
                      value={settings.smtp_port || '587'}
                      onChange={(e) => setSettings({ ...settings, smtp_port: e.target.value })}
                      placeholder="587"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Encryption / TLS
                      <SettingHelp text="Must match your SMTP server's port requirement (STARTTLS on 587, TLS/SSL on 465)." />
                    </label>
                    <select
                      id="admin-smtp-tls"
                      value={settings.smtp_tls || 'starttls'}
                      onChange={(e) => setSettings({ ...settings, smtp_tls: e.target.value })}
                      style={inputStyle}
                    >
                      <option value="starttls">STARTTLS (Port 587)</option>
                      <option value="tls">TLS / SSL (Port 465)</option>
                      <option value="none">None (Plain)</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      SMTP Username
                      <SettingHelp text="Leave blank if your internal SMTP relay does not require authentication." />
                    </label>
                    <input
                      id="admin-smtp-user"
                      type="text"
                      value={settings.smtp_user || ''}
                      onChange={(e) => setSettings({ ...settings, smtp_user: e.target.value })}
                      placeholder="noreply@example.com"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      SMTP Password {settings.smtp_password_configured ? `(saved: ${settings.smtp_password_masked})` : ''}
                      <SettingHelp text="Stored securely in SQLite. Leave blank to keep the existing saved password." />
                    </label>
                    <input
                      id="admin-smtp-password"
                      type="password"
                      value={smtpPasswordInput}
                      onChange={(e) => setSmtpPasswordInput(e.target.value)}
                      placeholder={settings.smtp_password_configured ? 'Leave blank to keep current password' : 'Enter SMTP password'}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      From Email
                      <SettingHelp text="Sender email address shown in the From header of outgoing emails." />
                    </label>
                    <input
                      id="admin-smtp-from-email"
                      type="email"
                      value={settings.smtp_from_email || ''}
                      onChange={(e) => setSettings({ ...settings, smtp_from_email: e.target.value })}
                      placeholder="recipes@example.com"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      From Name
                      <SettingHelp text="Friendly sender display name (also used in welcome email subjects)." />
                    </label>
                    <input
                      id="admin-smtp-from-name"
                      type="text"
                      value={settings.smtp_from_name || 'RustRecipes'}
                      onChange={(e) => setSettings({ ...settings, smtp_from_name: e.target.value })}
                      placeholder="RustRecipes"
                      style={inputStyle}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="email"
                    value={testEmailTo}
                    onChange={(e) => setTestEmailTo(e.target.value)}
                    placeholder="Test recipient (defaults to your email)"
                    style={{ ...inputStyle, flex: '1 1 200px', minWidth: 0 }}
                  />
                  <button
                    type="button"
                    id="admin-test-smtp-btn"
                    className="btn btn-secondary btn-sm"
                    disabled={testingSmtp}
                    onClick={async () => {
                      setTestingSmtp(true);
                      try {
                        const res = await api.testAdminSmtp(testEmailTo.trim() || undefined);
                        if (res.ok) showNotice('ok', res.message || 'Test email sent.');
                        else showNotice('err', res.error || 'SMTP test failed.');
                      } catch (e: any) {
                        showNotice('err', e.message || 'SMTP test failed.');
                      } finally {
                        setTestingSmtp(false);
                      }
                    }}
                  >
                    {testingSmtp ? 'Sending...' : 'Send Test Email'}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={savingOidc}>
                  <Save size={14} /> {savingOidc ? 'Saving...' : 'Save AI & Email Settings'}
                </button>
              </div>
            </form>
          ) : (
            <div>Loading integration settings...</div>
          )}
        </div>
      )}

      {/* Site Settings Tab */}
      {activeTab === 'site' && (
        <div className="admin-tab-grid">
          {settings ? (
            <form onSubmit={handleSaveOidc} style={{ ...cardStyle, display: 'grid', gap: '1.25rem' }}>
              {/* Branding & Announcements */}
              <div style={{ display: 'grid', gap: '0.75rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Branding &amp; Announcements</h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem' }}>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Site Title / App Name
                      <SettingHelp text="Displayed in the header/sidebar, browser tab title, MFA issuer, and outgoing emails." />
                    </label>
                    <input
                      type="text"
                      value={settings.site_title || 'RustRecipes'}
                      onChange={(e) => setSettings({ ...settings, site_title: e.target.value })}
                      placeholder="RustRecipes"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Custom Logo URL
                      <SettingHelp text="Optional image URL or uploaded PNG/JPG/WebP/SVG file shown in place of the chef hat icon in the header/sidebar." />
                    </label>
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                      <input
                        id="site-logo-url-input"
                        type="text"
                        value={settings.site_logo_url || ''}
                        onChange={(e) => setSettings({ ...settings, site_logo_url: e.target.value })}
                        placeholder="https://... or upload"
                        style={{ ...inputStyle, flex: 1 }}
                      />
                      <label
                        className="btn btn-secondary btn-sm"
                        style={{ cursor: uploadingLogo ? 'wait' : 'pointer', flexShrink: 0, opacity: uploadingLogo ? 0.7 : 1 }}
                      >
                        {uploadingLogo ? 'Uploading…' : 'Upload'}
                        <input
                          type="file"
                          accept="image/*,.svg"
                          disabled={uploadingLogo}
                          style={{ display: 'none' }}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setUploadingLogo(true);
                            try {
                              const url = await api.uploadFile(file);
                              const updated = await api.updateAdminSettings({ site_logo_url: url });
                              setSettings(updated);
                              showNotice('ok', 'Custom logo uploaded and saved.');
                              if (onAuthChanged) onAuthChanged();
                            } catch (err: any) {
                              showNotice('err', err.message || 'Failed to upload logo');
                            } finally {
                              setUploadingLogo(false);
                            }
                          }}
                        />
                      </label>
                    </div>
                    {settings.site_logo_url && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.4rem' }}>
                        <img
                          src={resolveMediaUrl(settings.site_logo_url)}
                          alt="Custom logo preview"
                          style={{ width: 28, height: 28, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border)' }}
                        />
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {settings.site_logo_url}
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: 'var(--danger)', padding: '0.15rem 0.4rem', fontSize: '0.75rem' }}
                          onClick={async () => {
                            try {
                              const updated = await api.updateAdminSettings({ site_logo_url: '' });
                              setSettings(updated);
                              if (onAuthChanged) onAuthChanged();
                            } catch (err: any) {
                              showNotice('err', err.message || 'Failed to clear logo');
                            }
                          }}
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Theme Accent Color
                      <SettingHelp text="Default accent color applied across buttons, highlights, and PWA chrome." />
                    </label>
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
                      {ACCENT_PRESETS.map((p) => {
                        const selected = (settings.site_accent_color || 'amber') === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            title={p.label}
                            aria-label={`Set theme color to ${p.label}`}
                            onClick={() => {
                              setSettings({ ...settings, site_accent_color: p.id });
                              localStorage.removeItem('accent_color');
                              applyAccentColor(p.id);
                            }}
                            style={{
                              width: 28,
                              height: 28,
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
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Runtime Log Level
                      <SettingHelp text="Takes effect immediately without restarting the server." />
                    </label>
                    <select
                      value={settings.runtime_log_level || 'INFO'}
                      onChange={(e) => setSettings({ ...settings, runtime_log_level: e.target.value })}
                      style={inputStyle}
                    >
                      <option value="ERROR">ERROR</option>
                      <option value="WARN">WARN</option>
                      <option value="INFO">INFO</option>
                      <option value="DEBUG">DEBUG</option>
                      <option value="TRACE">TRACE</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    Announcement / Maintenance Banner (optional)
                    <SettingHelp text="When non-empty, displays a banner across the top of the app for all users." />
                  </label>
                  <input
                    type="text"
                    value={settings.maintenance_banner || ''}
                    onChange={(e) => setSettings({ ...settings, maintenance_banner: e.target.value })}
                    placeholder="e.g. Scheduled backup maintenance at 22:00 UTC"
                    style={inputStyle}
                  />
                </div>
              </div>

              {/* Security, Rate Limits & Defaults */}
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.15rem', display: 'grid', gap: '0.75rem' }}>
                <h4 style={{ margin: 0, fontSize: '0.98rem' }}>Security, Rate Limits &amp; Defaults</h4>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.85rem' }}>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Share Link Expiry (days)
                      <SettingHelp text="Default lifetime applied when creating a new private recipe share link." />
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={settings.share_default_expiry_days ?? 7}
                      onChange={(e) => setSettings({ ...settings, share_default_expiry_days: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Session Lifetime (days)
                      <SettingHelp text="How long login and OIDC sessions stay valid before requiring sign-in again." />
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={settings.session_lifetime_days ?? 30}
                      onChange={(e) => setSettings({ ...settings, session_lifetime_days: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Auth Rate Limit (/min)
                      <SettingHelp text="Maximum login/auth requests per minute per client IP." />
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={1000}
                      value={settings.rate_limit_auth_per_min ?? 30}
                      onChange={(e) => setSettings({ ...settings, rate_limit_auth_per_min: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      API Rate Limit (/min)
                      <SettingHelp text="Maximum REST API requests per minute per client IP." />
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={5000}
                      value={settings.rate_limit_api_per_min ?? 120}
                      onChange={(e) => setSettings({ ...settings, rate_limit_api_per_min: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      MCP Rate Limit (/min)
                      <SettingHelp text="Maximum MCP JSON-RPC requests per minute per client IP." />
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={2000}
                      value={settings.rate_limit_mcp_per_min ?? 60}
                      onChange={(e) => setSettings({ ...settings, rate_limit_mcp_per_min: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    CORS Allowed Origins (optional)
                    <SettingHelp text="Comma-separated list of external browser origins allowed to call the API." />
                  </label>
                  <input
                    type="text"
                    value={settings.cors_allowed_origins || ''}
                    onChange={(e) => setSettings({ ...settings, cors_allowed_origins: e.target.value })}
                    placeholder="https://app.example.com"
                    style={inputStyle}
                  />
                </div>
              </div>

              {/* Storage & Media Optimization */}
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '1.15rem', display: 'grid', gap: '0.75rem' }}>
                <h4 style={{ margin: 0, fontSize: '0.98rem' }}>Storage &amp; Media Optimization</h4>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.85rem' }}>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Backup Retention Count
                      <SettingHelp text="Number of automated SQLite backups kept by the scheduled backup job." />
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={settings.job_sqlite_backup_retention ?? 7}
                      onChange={(e) => setSettings({ ...settings, job_sqlite_backup_retention: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Max Upload Size (MB)
                      <SettingHelp text="Maximum size allowed for recipe image and CSV uploads." />
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={settings.max_upload_size_mb ?? 20}
                      onChange={(e) => setSettings({ ...settings, max_upload_size_mb: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Thumbnail Width (px)
                      <SettingHelp text="Target pixel width for generated card thumbnails." />
                    </label>
                    <input
                      type="number"
                      min={160}
                      max={1600}
                      value={settings.thumbnail_width_px ?? 480}
                      onChange={(e) => setSettings({ ...settings, thumbnail_width_px: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Thumbnail Quality (30-100)
                      <SettingHelp text="WebP/JPEG compression quality for card thumbnails (higher = sharper, larger files)." />
                    </label>
                    <input
                      type="number"
                      min={30}
                      max={100}
                      value={settings.thumbnail_quality ?? 80}
                      onChange={(e) => setSettings({ ...settings, thumbnail_quality: Number(e.target.value) })}
                      style={inputStyle}
                    />
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={savingOidc}>
                  <Save size={14} /> {savingOidc ? 'Saving...' : 'Save Site Settings'}
                </button>
              </div>
            </form>
          ) : (
            <div>Loading site settings...</div>
          )}
        </div>
      )}

      {/* Logs Tab */}
      {activeTab === 'logs' && (
        <div className="admin-tab-grid">
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <button
              id="admin-logs-subtab-app"
              type="button"
              onClick={() => setLogsSubTab('app')}
              className={`btn btn-sm ${logsSubTab === 'app' ? 'btn-primary' : 'btn-secondary'}`}
            >
              Application Logs
            </button>
            <button
              id="admin-logs-subtab-audit"
              type="button"
              onClick={() => setLogsSubTab('audit')}
              className={`btn btn-sm ${logsSubTab === 'audit' ? 'btn-primary' : 'btn-secondary'}`}
            >
              Audit Trail
            </button>
          </div>

          {logsSubTab === 'app' ? (
            <div style={cardStyle}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center', marginBottom: '0.9rem' }}>
                <div style={{ position: 'relative', flex: '1 1 160px', minWidth: 0 }}>
                  <Search size={14} style={{ position: 'absolute', left: '0.65rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)' }} />
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Search logs..."
                    style={{ ...inputStyle, paddingLeft: '2rem' }}
                  />
                </div>
                <select
                  value={logLevel}
                  onChange={(e) => setLogLevel(e.target.value)}
                  style={{ ...inputStyle, width: 'auto' }}
                >
                  <option value="">All Levels</option>
                  <option value="ERROR">ERROR</option>
                  <option value="WARN">WARN</option>
                  <option value="INFO">INFO</option>
                  <option value="DEBUG">DEBUG</option>
                </select>
                <select
                  value={logTarget}
                  onChange={(e) => setLogTarget(e.target.value)}
                  style={{ ...inputStyle, width: 'auto', maxWidth: '220px' }}
                >
                  <option value="">All Modules</option>
                  {logTargets.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={autoRefreshLogs}
                    onChange={(e) => setAutoRefreshLogs(e.target.checked)}
                  />
                  Auto
                </label>
                <button type="button" onClick={loadLogs} className="btn btn-secondary btn-sm" disabled={loadingLogs}>
                  <RefreshCw size={14} /> Refresh
                </button>
                <button type="button" onClick={handleClearLogs} className="btn btn-ghost btn-sm" style={{ color: '#ef4444' }}>
                  <Trash2 size={14} /> Clear
                </button>
              </div>

              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
                Showing {logs.length} of {logTotal} buffered entries
              </div>

              <div
                style={{
                  maxHeight: '520px',
                  overflowY: 'auto',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border-color)',
                  borderRadius: '10px',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: '0.78rem',
                }}
              >
                {logs.length === 0 ? (
                  <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                    No log entries match your filters.
                  </div>
                ) : (
                  logs.map((entry) => (
                    <div key={entry.id} className="admin-log-row">
                      <div className="admin-log-meta">
                        <span style={{ color: 'var(--text-secondary)' }}>{entry.timestamp}</span>
                        <span style={{ color: levelColor(entry.level), fontWeight: 700 }}>{entry.level}</span>
                        <span style={{ color: 'var(--accent)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }} title={entry.target}>
                          {entry.target}
                        </span>
                      </div>
                      <span style={{ color: 'var(--text-primary)', wordBreak: 'break-word', minWidth: 0 }}>{entry.message}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div style={cardStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1rem' }}>Persistent Audit Trail</h3>
                  <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                    Recorded administrative actions stored in SQLite ({auditLogs.length} shown)
                  </p>
                </div>
                <button type="button" onClick={loadAuditLogs} className="btn btn-secondary btn-sm" disabled={loadingAudit}>
                  <RefreshCw size={14} /> Refresh
                </button>
              </div>
              {loadingAudit && auditLogs.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  Loading audit trail...
                </div>
              ) : auditLogs.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                  No audit events recorded yet.
                </div>
              ) : (
                <div style={{ overflowX: 'auto', maxHeight: '520px', overflowY: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                        <th style={{ padding: '0.55rem' }}>Timestamp</th>
                        <th style={{ padding: '0.55rem' }}>Actor</th>
                        <th style={{ padding: '0.55rem' }}>Action</th>
                        <th style={{ padding: '0.55rem' }}>Details</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.map((entry) => (
                        <tr key={entry.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                          <td style={{ padding: '0.55rem', whiteSpace: 'nowrap', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            {entry.timestamp}
                          </td>
                          <td style={{ padding: '0.55rem', fontWeight: 500 }}>
                            {entry.actor_email || entry.actor_id || 'system'}
                          </td>
                          <td style={{ padding: '0.55rem' }}>
                            <code style={{ padding: '0.15rem 0.45rem', borderRadius: '6px', background: 'var(--bg-primary)', border: '1px solid var(--border-color)', fontSize: '0.78rem', color: 'var(--accent)' }}>
                              {entry.action}
                            </code>
                          </td>
                          <td style={{ padding: '0.55rem', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
                            {entry.details || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Exports & Backups Tab */}
      {activeTab === 'exports' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div style={cardStyle}>
            <h3 style={{ margin: '0 0 0.75rem', fontSize: '1rem' }}>Export & Import Options</h3>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <a
                href={api.getUserExportUrl()}
                download
                className="btn btn-secondary btn-sm"
                style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
              >
                <Download size={14} /> Export My Data (JSON)
              </a>
              <a
                href={api.getAdminExportAllRecipesUrl()}
                download
                className="btn btn-primary btn-sm"
                style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
              >
                <Download size={14} /> Export All Recipes (ZIP)
              </a>
              <input
                ref={importZipInputRef}
                id="admin-import-recipes-zip-input"
                type="file"
                accept=".zip,application/zip"
                onChange={handleImportRecipesZip}
                style={{ display: 'none' }}
              />
              <button
                id="admin-import-recipes-zip-btn"
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={importingZip}
                onClick={() => importZipInputRef.current?.click()}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
              >
                <Upload size={14} /> {importingZip ? 'Importing...' : 'Import Recipes (ZIP)'}
              </button>
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>SQLite Database Backups</h3>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="button" onClick={loadBackups} className="btn btn-ghost btn-sm" disabled={loadingBackups}>
                  <RefreshCw size={14} /> Refresh
                </button>
                <button type="button" onClick={handleCreateBackup} className="btn btn-primary btn-sm" disabled={creatingBackup}>
                  <Database size={14} /> {creatingBackup ? 'Creating...' : 'Create Backup'}
                </button>
              </div>
            </div>
            {backups.length === 0 ? (
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', margin: 0 }}>
                No backups created yet. Click &ldquo;Create Backup&rdquo; to snapshot the SQLite database safely via <code>VACUUM INTO</code>.
              </p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                      <th style={{ padding: '0.55rem' }}>Filename</th>
                      <th style={{ padding: '0.55rem' }}>Size</th>
                      <th style={{ padding: '0.55rem' }}>Created</th>
                      <th style={{ padding: '0.55rem', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backups.map((b) => (
                      <tr key={b.filename} style={{ borderBottom: '1px solid var(--border-color)' }}>
                        <td style={{ padding: '0.6rem', fontFamily: 'monospace' }}>{b.filename}</td>
                        <td style={{ padding: '0.6rem' }}>{formatBytes(b.size_bytes)}</td>
                        <td style={{ padding: '0.6rem', color: 'var(--text-secondary)' }}>{formatUnixTimestamp(b.created_at)}</td>
                        <td style={{ padding: '0.6rem', textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              title={`Restore ${b.filename}`}
                              disabled={restoringBackup === b.filename}
                              onClick={() => handleRestoreBackup(b.filename)}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', color: 'var(--accent)' }}
                            >
                              <RotateCcw size={14} />
                              <span>{restoringBackup === b.filename ? 'Restoring...' : 'Restore'}</span>
                            </button>
                            <a
                              href={api.getAdminBackupDownloadUrl(b.filename)}
                              download
                              className="btn btn-ghost btn-sm"
                              title={`Download ${b.filename}`}
                              style={{ textDecoration: 'none' }}
                            >
                              <Download size={14} />
                            </a>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              title={`Delete ${b.filename}`}
                              style={{ color: '#ef4444' }}
                              onClick={() => handleDeleteBackup(b.filename)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MCP Server Tab */}
      {activeTab === 'mcp' && (
        <div className="admin-tab-grid">
          <div style={cardStyle}>
            <h3 style={{ margin: '0 0 0.5rem', fontSize: '1.05rem' }}>Model Context Protocol (MCP) Server</h3>
            <p style={{ margin: '0 0 1rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              Connect AI assistants directly to Recipe Manager using Streamable HTTP (JSON-RPC 2.0). Authenticate with a personal API token from your profile menu (<code>Authorization: Bearer &lt;token&gt;</code>) or the <code>API_TOKEN</code> environment variable.
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
              <code style={{ padding: '0.5rem 0.75rem', borderRadius: '8px', background: 'var(--bg-primary)', border: '1px solid var(--border-color)', fontSize: '0.88rem', wordBreak: 'break-all', maxWidth: '100%' }}>
                {mcpUrl}
              </code>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText('url', mcpUrl)}>
                {copiedKey === 'url' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'url' ? 'Copied' : 'Copy URL'}
              </button>
            </div>

            <div style={{ marginBottom: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>MCP Client Config</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText('cfg', mcpClientConfig)}>
                {copiedKey === 'cfg' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'cfg' ? 'Copied' : 'Copy JSON'}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                padding: '0.9rem',
                borderRadius: '10px',
                background: 'var(--bg-primary)',
                border: '1px solid var(--border-color)',
                overflowX: 'auto',
                fontSize: '0.82rem',
              }}
            >
              {mcpClientConfig}
            </pre>
          </div>

          <div style={cardStyle}>
            {(() => {
              const mcpTools = [
                'list_recipes', 'get_recipe', 'create_recipe', 'update_recipe', 'bulk_update_recipes', 'delete_recipe',
                'toggle_favorite', 'get_recipe_notes', 'save_recipe_notes',
                'get_meal_plan', 'add_to_meal_plan', 'remove_from_meal_plan', 'suggest_meal_plan',
                'get_shopping_list', 'generate_shopping_list',
                'search_by_ingredients', 'get_tags', 'rename_tag', 'delete_tag',
                'list_collections', 'get_user_preferences',
                'log_recipe_cooked', 'get_cook_history', 'update_cook_log', 'get_cook_stats', 'delete_cook_log',
                'get_combustion_live', 'push_combustion_reading', 'clear_combustion_live', 'archive_combustion_live', 'get_combustion_history',
                'get_cooking_temps', 'get_spices', 'import_recipe_from_url',
                'get_system_info (admin)', 'get_application_logs (admin)', 'list_admin_jobs (admin)', 'run_admin_job (admin)',
              ];
              return (
                <>
                  <h4 style={{ margin: '0 0 0.65rem' }}>Available MCP Tools ({mcpTools.length})</h4>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', fontSize: '0.8rem' }}>
                    {mcpTools.map((t) => (
                      <code
                        key={t}
                        style={{
                          padding: '0.25rem 0.55rem',
                          borderRadius: '6px',
                          background: 'var(--bg-primary)',
                          border: '1px solid var(--border-color)',
                        }}
                      >
                        {t}
                      </code>
                    ))}
                  </div>
                </>
              );
            })()}
          </div>

          {/* Connected OAuth Apps (#1) */}
          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <h4 style={{ margin: 0 }}>Connected OAuth Apps ({oauthClients.length})</h4>
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadMcpExtras} disabled={loadingMcpExtra}>
                <RefreshCw size={14} /> Refresh
              </button>
            </div>
            {oauthClients.length === 0 ? (
              <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>No OAuth MCP clients registered yet.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Client</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Active Tokens</th>
                      <th style={{ padding: '0.45rem 0.5rem' }}>Last Token</th>
                      <th style={{ padding: '0.45rem 0.5rem', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {oauthClients.map((c: any) => (
                      <tr key={c.client_id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                        <td style={{ padding: '0.5rem' }}>
                          <div style={{ fontWeight: 600 }}>{c.client_name}</div>
                          <code style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{c.client_id}</code>
                        </td>
                        <td style={{ padding: '0.5rem' }}>{c.active_token_count}</td>
                        <td style={{ padding: '0.5rem', color: 'var(--text-secondary)' }}>
                          {c.last_token_issued_at ? new Date(c.last_token_issued_at * 1000).toLocaleString() : 'Never'}
                        </td>
                        <td style={{ padding: '0.5rem', textAlign: 'right' }}>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={async () => {
                              try {
                                await api.revokeAdminOAuthClient(c.client_id);
                                showNotice('ok', `Revoked OAuth client "${c.client_name}".`);
                                loadMcpExtras();
                              } catch (err: any) {
                                showNotice('err', err.message || 'Failed to revoke client');
                              }
                            }}
                          >
                            Revoke
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* MCP Activity Feed (#9) */}
          <div style={cardStyle}>
            <h4 style={{ margin: '0 0 0.75rem' }}>Recent MCP Activity ({mcpActivity.length})</h4>
            {mcpActivity.length === 0 ? (
              <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>No MCP tool calls recorded yet.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>
                      <th style={{ padding: '0.4rem 0.5rem' }}>Time</th>
                      <th style={{ padding: '0.4rem 0.5rem' }}>User</th>
                      <th style={{ padding: '0.4rem 0.5rem' }}>Tool</th>
                      <th style={{ padding: '0.4rem 0.5rem' }}>Auth</th>
                      <th style={{ padding: '0.4rem 0.5rem' }}>Status</th>
                      <th style={{ padding: '0.4rem 0.5rem' }}>Duration</th>
                      <th style={{ padding: '0.4rem 0.5rem' }}>Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mcpActivity.map((ev: any) => (
                      <tr key={ev.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                        <td style={{ padding: '0.4rem 0.5rem', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                          {new Date(ev.timestamp * 1000).toLocaleString()}
                        </td>
                        <td style={{ padding: '0.4rem 0.5rem', whiteSpace: 'nowrap' }}>{ev.user_email || ev.user_id}</td>
                        <td style={{ padding: '0.4rem 0.5rem' }}><code>{ev.tool_name || ev.event_type}</code></td>
                        <td style={{ padding: '0.4rem 0.5rem' }}>{ev.auth_method}</td>
                        <td style={{ padding: '0.4rem 0.5rem' }}>
                          <span style={{ color: ev.status === 'ok' ? '#10b981' : '#ef4444', fontWeight: 600 }}>
                            {ev.status}
                          </span>
                        </td>
                        <td style={{ padding: '0.4rem 0.5rem', color: 'var(--text-secondary)' }}>
                          {ev.elapsed_ms != null ? `${ev.elapsed_ms}ms` : '—'}
                        </td>
                        <td style={{ padding: '0.4rem 0.5rem', color: 'var(--text-secondary)' }}>{ev.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Scheduled Jobs Tab */}
      {activeTab === 'jobs' && (() => {
        const JOB_CATEGORY_MAP: Record<string, 'recipes' | 'media' | 'cooking' | 'system'> = {
          recipe_entity_cleanup: 'recipes',
          recipe_intro_cleanup: 'recipes',
          recipe_nutrition_backfill: 'recipes',
          recipe_tag_backfill: 'recipes',
          aisle_backfill: 'recipes',
          thumbnail_backfill: 'media',
          external_image_cache: 'media',
          orphaned_upload_cleanup: 'media',
          cook_log_merge: 'cooking',
          combustion_stale_prune: 'cooking',
          sqlite_backup: 'system',
          sqlite_optimize: 'system',
          expired_token_cleanup: 'system',
          audit_log_prune: 'system',
          job_log_prune: 'system',
        };
        const CATEGORY_META: Array<{ id: 'recipes' | 'media' | 'cooking' | 'system'; label: string }> = [
          { id: 'recipes', label: 'Recipes & AI' },
          { id: 'media', label: 'Media & Images' },
          { id: 'cooking', label: 'Cooking' },
          { id: 'system', label: 'System & Security' },
        ];
        const getJobCategory = (id: string) => JOB_CATEGORY_MAP[id] || 'system';
        const enabledCount = jobs.filter((j) => j.enabled).length;
        const disabledCount = jobs.length - enabledCount;
        const errorCount = jobs.filter((j) => j.last_status && j.last_status !== 'ok').length;
        const q = jobSearch.trim().toLowerCase();
        const visibleJobs = jobs.filter((j) => {
          if (jobStatusFilter === 'enabled' && !j.enabled) return false;
          if (jobStatusFilter === 'disabled' && j.enabled) return false;
          if (jobStatusFilter === 'errors' && (!j.last_status || j.last_status === 'ok')) return false;
          if (jobCategoryFilter !== 'all' && getJobCategory(j.id) !== jobCategoryFilter) return false;
          if (q) {
            return (
              j.name.toLowerCase().includes(q) ||
              j.description.toLowerCase().includes(q) ||
              j.id.toLowerCase().includes(q)
            );
          }
          return true;
        });

        const groupedJobs = CATEGORY_META.map((cat) => ({
          ...cat,
          items: visibleJobs.filter((j) => getJobCategory(j.id) === cat.id),
        })).filter((g) => g.items.length > 0);

        const renderJobCard = (job: ScheduledJob) => {
          const isError = !!job.last_status && job.last_status !== 'ok';
          const isExpanded = !!expandedJobLogs[job.id];
          const accentColor = isError
            ? 'var(--danger)'
            : job.enabled
              ? 'var(--success, #10b981)'
              : 'var(--border-color)';
          return (
            <div
              key={job.id}
              style={{
                ...cardStyle,
                display: 'flex',
                flexDirection: 'column',
                gap: '0.65rem',
                padding: '0.9rem 1rem',
                borderLeft: `3px solid ${accentColor}`,
                opacity: job.enabled || isError ? 1 : 0.78,
                gridColumn: isExpanded ? '1 / -1' : undefined,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.6rem' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.94rem', color: 'var(--text-primary)' }}>{job.name}</strong>
                    {isError ? (
                      <span className="badge" style={{ fontSize: '0.68rem', color: 'var(--danger)', border: '1px solid rgba(239,68,68,0.35)' }}>
                        Error
                      </span>
                    ) : job.last_status === 'ok' ? (
                      <span className="badge badge-success" style={{ fontSize: '0.68rem' }}>OK</span>
                    ) : null}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted, var(--text-secondary))', fontFamily: 'monospace', marginTop: '0.1rem' }}>
                    {job.id}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.35rem', flexShrink: 0 }}>
                  <button
                    type="button"
                    id={`logs-job-${job.id}-btn`}
                    className="btn btn-secondary btn-sm"
                    style={{ whiteSpace: 'nowrap', padding: '0.28rem 0.55rem', fontSize: '0.78rem' }}
                    onClick={() => {
                      const nextOpen = !expandedJobLogs[job.id];
                      setExpandedJobLogs((prev) => ({ ...prev, [job.id]: nextOpen }));
                      if (nextOpen) {
                        loadJobLogs(job.id);
                      }
                    }}
                  >
                    <ScrollText size={13} /> {isExpanded ? 'Hide' : 'Logs'}
                  </button>
                  <button
                    type="button"
                    id={`run-job-${job.id}-btn`}
                    className="btn btn-primary btn-sm"
                    style={{ whiteSpace: 'nowrap', padding: '0.28rem 0.6rem', fontSize: '0.78rem' }}
                    disabled={runningJobId === job.id}
                    onClick={async () => {
                      setRunningJobId(job.id);
                      const started = performance.now();
                      try {
                        await api.runAdminJob(job.id);
                        const elapsedMs = Math.round(performance.now() - started);
                        setJobDurations((prev) => ({ ...prev, [job.id]: elapsedMs }));
                        showNotice('ok', `Job "${job.name}" completed in ${elapsedMs}ms.`);
                        loadJobs();
                        if (expandedJobLogs[job.id]) {
                          loadJobLogs(job.id);
                        }
                      } catch (e: any) {
                        showNotice('err', e.message || 'Job failed');
                        loadJobs();
                        if (expandedJobLogs[job.id]) {
                          loadJobLogs(job.id);
                        }
                      } finally {
                        setRunningJobId(null);
                      }
                    }}
                  >
                    <Play size={13} /> {runningJobId === job.id ? 'Running...' : 'Run'}
                  </button>
                </div>
              </div>

              <p style={{ margin: 0, fontSize: '0.81rem', lineHeight: 1.4, color: 'var(--text-secondary)' }}>
                {job.description}
              </p>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '0.45rem 1rem',
                  fontSize: '0.76rem',
                  color: 'var(--text-secondary)',
                  background: 'var(--bg-elevated, rgba(128,128,128,0.06))',
                  borderRadius: '8px',
                  padding: '0.4rem 0.6rem',
                }}
              >
                <div>
                  Last:{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {job.last_run_epoch ? formatUnixTimestamp(String(job.last_run_epoch)) : 'Never'}
                  </strong>
                </div>
                <div>
                  Next:{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {job.enabled && job.next_run_epoch ? formatUnixTimestamp(String(job.next_run_epoch)) : 'Paused'}
                  </strong>
                </div>
                {(jobDurations[job.id] ?? job.last_duration_ms) != null && (
                  <div style={{ color: 'var(--success, #10b981)' }}>
                    <strong>{jobDurations[job.id] ?? job.last_duration_ms}ms</strong>
                  </div>
                )}
              </div>

              {job.last_error && (
                <div style={{ fontSize: '0.78rem', color: 'var(--danger)', background: 'rgba(239,68,68,0.1)', padding: '0.45rem 0.65rem', borderRadius: '8px', wordBreak: 'break-word' }}>
                  {job.last_error}
                </div>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto', borderTop: '1px solid var(--border-color)', paddingTop: '0.6rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    <input
                      type="checkbox"
                      checked={job.enabled}
                      disabled={savingJobId === job.id}
                      onChange={async (e) => {
                        setSavingJobId(job.id);
                        try {
                          await api.updateAdminJob(job.id, { enabled: e.target.checked });
                          showNotice('ok', `Job ${e.target.checked ? 'enabled' : 'disabled'}.`);
                          loadJobs();
                        } catch (err: any) {
                          showNotice('err', err.message || 'Failed to update job');
                        } finally {
                          setSavingJobId(null);
                        }
                      }}
                    />
                    {job.enabled ? 'On' : 'Off'}
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.8rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                    Every
                    <input
                      type="number"
                      min={1}
                      max={720}
                      value={jobIntervals[job.id] ?? String(job.interval_hours)}
                      onChange={(e) => setJobIntervals((prev) => ({ ...prev, [job.id]: e.target.value }))}
                      style={{ ...inputStyle, width: '62px', padding: '0.22rem 0.4rem', fontSize: '0.8rem', height: 28 }}
                    />
                    h
                  </label>

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ padding: '0.22rem 0.55rem', fontSize: '0.76rem', minHeight: 28, whiteSpace: 'nowrap' }}
                    disabled={savingJobId === job.id}
                    onClick={async () => {
                      const hrs = Number(jobIntervals[job.id]);
                      if (!Number.isFinite(hrs) || hrs < 1 || hrs > 720) {
                        showNotice('err', 'Interval must be between 1 and 720 hours.');
                        return;
                      }
                      setSavingJobId(job.id);
                      try {
                        await api.updateAdminJob(job.id, { interval_hours: Math.round(hrs) });
                        showNotice('ok', 'Schedule saved.');
                        loadJobs();
                      } catch (err: any) {
                        showNotice('err', err.message || 'Failed to save schedule');
                      } finally {
                        setSavingJobId(null);
                      }
                    }}
                  >
                    <Save size={12} /> Save
                  </button>
                </div>

                {(job.id === 'thumbnail_backfill' ||
                  job.id === 'recipe_entity_cleanup' ||
                  job.id === 'recipe_intro_cleanup' ||
                  job.id === 'recipe_nutrition_backfill' ||
                  job.id === 'recipe_tag_backfill') && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', marginLeft: 'auto' }}>
                    {job.id === 'thumbnail_backfill' && (
                      <button
                        type="button"
                        id="rebuild-all-thumbnails-btn"
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.22rem 0.55rem', fontSize: '0.76rem', minHeight: 28, whiteSpace: 'nowrap' }}
                        disabled={savingJobId === job.id || runningJobId === job.id}
                        title="Delete all existing thumbnails and recreate them from the full-resolution uploads"
                        onClick={async () => {
                          if (!window.confirm('Delete all existing thumbnails and recreate them now?')) return;
                          setSavingJobId(job.id);
                          setRunningJobId(job.id);
                          try {
                            const res = await api.resetAdminJobProcessed(job.id);
                            await api.runAdminJob(job.id);
                            showNotice('ok', `Deleted ${res.cleared} old thumbnail(s) and recreated thumbnails.`);
                            loadJobs();
                            if (expandedJobLogs[job.id]) {
                              loadJobLogs(job.id);
                            }
                          } catch (err: any) {
                            showNotice('err', err.message || 'Failed to rebuild thumbnails');
                          } finally {
                            setSavingJobId(null);
                            setRunningJobId(null);
                          }
                        }}
                      >
                        <RotateCcw size={12} /> {runningJobId === job.id ? 'Rebuilding...' : 'Rebuild All'}
                      </button>
                    )}

                    {job.id === 'recipe_nutrition_backfill' && (
                      <button
                        type="button"
                        id="recalculate-all-nutrition-btn"
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.22rem 0.55rem', fontSize: '0.76rem', minHeight: 28, whiteSpace: 'nowrap' }}
                        disabled={savingJobId === job.id || runningJobId === job.id}
                        title="Recalculate and overwrite nutrition info on all recipes (uses local USDA estimates first, then Gemini if configured)"
                        onClick={async () => {
                          if (!window.confirm('Recalculate and overwrite nutrition info on ALL recipes now? (Uses local estimates first, then Gemini batches if configured.)')) return;
                          setSavingJobId(job.id);
                          setRunningJobId(job.id);
                          const started = performance.now();
                          try {
                            await api.runAdminJob(job.id, { force: true });
                            const elapsedMs = Math.round(performance.now() - started);
                            setJobDurations((prev) => ({ ...prev, [job.id]: elapsedMs }));
                            showNotice('ok', `Recalculated nutrition info across recipes in ${elapsedMs}ms.`);
                            loadJobs();
                            if (expandedJobLogs[job.id]) {
                              loadJobLogs(job.id);
                            }
                          } catch (err: any) {
                            showNotice('err', err.message || 'Failed to recalculate nutrition');
                            loadJobs();
                          } finally {
                            setSavingJobId(null);
                            setRunningJobId(null);
                          }
                        }}
                      >
                        <RotateCcw size={12} /> {runningJobId === job.id ? 'Recalculating...' : 'Recalculate All'}
                      </button>
                    )}

                    {(job.id === 'recipe_entity_cleanup' ||
                      job.id === 'recipe_intro_cleanup' ||
                      job.id === 'recipe_nutrition_backfill' ||
                      job.id === 'recipe_tag_backfill') && (
                      <button
                        type="button"
                        id={`reset-job-${job.id}-btn`}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.22rem 0.55rem', fontSize: '0.76rem', minHeight: 28, whiteSpace: 'nowrap' }}
                        disabled={savingJobId === job.id}
                        title="Clear the processed-recipes queue so the next run re-scans all recipes"
                        onClick={async () => {
                          setSavingJobId(job.id);
                          try {
                            const res = await api.resetAdminJobProcessed(job.id);
                            showNotice('ok', `Reset ${res.cleared} processed recipe(s) for "${job.name}".`);
                          } catch (err: any) {
                            showNotice('err', err.message || 'Failed to reset job queue');
                          } finally {
                            setSavingJobId(null);
                          }
                        }}
                      >
                        <RotateCcw size={12} /> Reset Queue
                      </button>
                    )}
                  </div>
                )}
              </div>

              {isExpanded && (() => {
                    const allEntries = jobLogs[job.id] || [];
                    const errorsOnly = !!jobLogsErrorsOnly[job.id];
                    const displayedEntries = errorsOnly
                      ? allEntries.filter((e) => e.status !== 'ok')
                      : allEntries;
                    return (
                    <div
                      id={`job-logs-panel-${job.id}`}
                      style={{
                        borderTop: '1px solid var(--border-color)',
                        paddingTop: '0.75rem',
                        display: 'grid',
                        gap: '0.5rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <strong style={{ fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                          Run History Logs ({displayedEntries.length}{errorsOnly ? ` / ${allEntries.length}` : ''})
                        </strong>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              id={`job-logs-errors-only-${job.id}`}
                              checked={errorsOnly}
                              onChange={(e) =>
                                setJobLogsErrorsOnly((prev) => ({ ...prev, [job.id]: e.target.checked }))
                              }
                            />
                            Errors only
                          </label>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={!!loadingJobLogs[job.id]}
                            onClick={() => loadJobLogs(job.id)}
                            style={{ padding: '0.2rem 0.55rem', fontSize: '0.78rem' }}
                          >
                            <RefreshCw size={12} /> {loadingJobLogs[job.id] ? 'Loading...' : 'Refresh'}
                          </button>
                          <button
                            type="button"
                            id={`clear-job-logs-${job.id}-btn`}
                            className="btn btn-secondary btn-sm"
                            disabled={!!loadingJobLogs[job.id] || allEntries.length === 0}
                            onClick={async () => {
                              try {
                                const res = await api.clearAdminJobLogs(job.id);
                                setJobLogs((prev) => ({ ...prev, [job.id]: [] }));
                                showNotice('ok', `Cleared ${res.removed} log entr${res.removed === 1 ? 'y' : 'ies'}.`);
                                loadJobs();
                              } catch (err: any) {
                                showNotice('err', err.message || 'Failed to clear logs');
                              }
                            }}
                            style={{ padding: '0.2rem 0.55rem', fontSize: '0.78rem' }}
                          >
                            <Trash2 size={12} /> Clear
                          </button>
                        </div>
                      </div>

                      {loadingJobLogs[job.id] && !allEntries.length ? (
                        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Loading logs...</div>
                      ) : displayedEntries.length === 0 ? (
                        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                          {errorsOnly
                            ? 'No error logs recorded for this job.'
                            : 'No run logs recorded yet. Run the job to capture execution logs.'}
                        </div>
                      ) : (
                        <div style={{ display: 'grid', gap: '0.45rem', maxHeight: '320px', overflowY: 'auto' }}>
                          {displayedEntries.map((entry) => (
                            <div
                              key={entry.id}
                              style={{
                                background: 'var(--bg-primary)',
                                border: '1px solid var(--border-color)',
                                borderRadius: '8px',
                                padding: '0.55rem 0.75rem',
                                fontSize: '0.8rem',
                                display: 'grid',
                                gap: '0.3rem',
                              }}
                            >
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                                <span
                                  className={`badge ${entry.status === 'ok' ? 'badge-success' : ''}`}
                                  style={{
                                    fontSize: '0.68rem',
                                    color: entry.status === 'ok' ? undefined : 'var(--danger)',
                                  }}
                                >
                                  {entry.status.toUpperCase()}
                                </span>
                                <span style={{ color: 'var(--text-secondary)' }}>
                                  {formatUnixTimestamp(String(entry.started_at))}
                                </span>
                                <span style={{ color: 'var(--text-secondary)' }}>
                                  {entry.duration_ms}ms
                                </span>
                                <span style={{ color: 'var(--text-secondary)' }}>
                                  trigger: <code style={{ fontSize: '0.75rem' }}>{entry.trigger}</code>
                                </span>
                              </div>
                              <div style={{ color: entry.status === 'ok' ? 'var(--text-primary)' : 'var(--danger)' }}>
                                {entry.summary}
                              </div>
                              {entry.details && (
                                <pre
                                  style={{
                                    margin: '0.2rem 0 0',
                                    padding: '0.45rem 0.6rem',
                                    background: 'rgba(0,0,0,0.2)',
                                    borderRadius: '6px',
                                    fontSize: '0.74rem',
                                    lineHeight: 1.45,
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-word',
                                    color: 'var(--text-secondary)',
                                    maxHeight: '180px',
                                    overflowY: 'auto',
                                  }}
                                >
                                  {entry.details}
                                </pre>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    );
                  })()}
                </div>
          );
        };

        const filterPill = (active: boolean, danger = false): React.CSSProperties => ({
          padding: '0.28rem 0.7rem',
          borderRadius: '999px',
          fontSize: '0.78rem',
          fontWeight: active ? 600 : 500,
          border: `1px solid ${active ? (danger ? 'var(--danger)' : 'var(--accent-color, var(--primary))') : 'var(--border-color)'}`,
          background: active
            ? danger
              ? 'rgba(239,68,68,0.14)'
              : 'rgba(139,92,246,0.14)'
            : 'transparent',
          color: active ? (danger ? 'var(--danger)' : 'var(--text-primary)') : 'var(--text-secondary)',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        });

        return (
          <div className="admin-tab-grid" style={{ display: 'grid', gap: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem' }}>Scheduled Jobs</h3>
                <button type="button" style={filterPill(jobStatusFilter === 'all')} onClick={() => setJobStatusFilter('all')}>
                  All ({jobs.length})
                </button>
                <button type="button" style={filterPill(jobStatusFilter === 'enabled')} onClick={() => setJobStatusFilter('enabled')}>
                  Enabled ({enabledCount})
                </button>
                {disabledCount > 0 && (
                  <button type="button" style={filterPill(jobStatusFilter === 'disabled')} onClick={() => setJobStatusFilter('disabled')}>
                    Disabled ({disabledCount})
                  </button>
                )}
                <button type="button" style={filterPill(jobStatusFilter === 'errors', true)} onClick={() => setJobStatusFilter('errors')}>
                  Errors ({errorCount})
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  type="search"
                  className="input"
                  placeholder="Filter jobs..."
                  value={jobSearch}
                  onChange={(e) => setJobSearch(e.target.value)}
                  style={{ width: 200, padding: '0.35rem 0.65rem', fontSize: '0.84rem' }}
                />
                <button type="button" onClick={loadJobs} className="btn btn-secondary btn-sm" disabled={loadingJobs}>
                  <RefreshCw size={14} /> Refresh
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`btn btn-sm ${jobCategoryFilter === 'all' ? 'btn-primary' : 'btn-ghost'}`}
                style={{ padding: '0.24rem 0.65rem', fontSize: '0.78rem' }}
                onClick={() => setJobCategoryFilter('all')}
              >
                All Categories
              </button>
              {CATEGORY_META.map((cat) => {
                const count = jobs.filter((j) => getJobCategory(j.id) === cat.id).length;
                if (count === 0) return null;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className={`btn btn-sm ${jobCategoryFilter === cat.id ? 'btn-primary' : 'btn-ghost'}`}
                    style={{ padding: '0.24rem 0.65rem', fontSize: '0.78rem' }}
                    onClick={() => setJobCategoryFilter(cat.id)}
                  >
                    {cat.label} ({count})
                  </button>
                );
              })}
            </div>

            {visibleJobs.length === 0 ? (
              <div style={cardStyle}>
                {jobs.length === 0 ? 'No scheduled jobs registered.' : 'No scheduled jobs match your filter.'}
              </div>
            ) : (
              groupedJobs.map((group) => (
                <section key={group.id} style={{ display: 'grid', gap: '0.6rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <h4 style={{ margin: 0, fontSize: '0.82rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                      {group.label}
                    </h4>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted, var(--text-secondary))' }}>
                      ({group.items.length})
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
                      gap: '0.75rem',
                    }}
                  >
                    {group.items.map(renderJobCard)}
                  </div>
                </section>
              ))
            )}
          </div>
        );
      })()}

      {/* About Tab */}
      {activeTab === 'about' && (
        <AboutView onBack={onBack} embedded />
      )}
    </div>
  );
};
