import React, { useState, useEffect } from 'react';
import { X, Key, LogIn, UserPlus, Fingerprint } from 'lucide-react';
import { decodeRequestOptions, serializeAssertion } from '../webauthn';
import type { AuthState } from '../types';
import { api, getAppBase } from '../api';
import { getNativeBiometricState, promptNativeBiometricLogin } from '../utils/nativeBle';

interface LoginModalProps {
  auth: AuthState;
  initialTab?: 'login' | 'register';
  onClose: () => void;
  onLoginSuccess: (user: any) => void;
}

const LOGIN_ERROR_MESSAGES: Record<string, string> = {
  invalid_credentials: 'Invalid email or password.',
  sso_failed: 'Single sign-on failed. Please try again.',
  sso_disabled: 'Single sign-on is disabled on this server.',
  oidc_error: 'OpenID sign-in failed. Please try again.',
  google_error: 'Google sign-in failed. Please try again.',
  account_disabled: 'This account has been disabled.',
  mfa_required: 'Two-factor authentication code required.',
  mfa_invalid: 'Invalid verification code.',
  session_expired: 'Your session expired. Please sign in again.',
  registration_closed: 'New account registration is disabled.',
  state_mismatch: 'Sign-in state could not be verified. Please try again.',
};

function sanitizeLoginError(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  return LOGIN_ERROR_MESSAGES[trimmed] || 'Authentication failed. Please try again.';
}

function isSafeRelativeRedirect(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\');
}

export const LoginModal: React.FC<LoginModalProps> = ({ auth, initialTab = 'login', onClose, onLoginSuccess }) => {
  const [tab, setTab] = useState<'login' | 'register'>(initialTab);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [ssoMfaPending, setSsoMfaPending] = useState(
    () => new URLSearchParams(window.location.search).get('mfa') === '1'
  );
  const [totpCode, setTotpCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const err = new URLSearchParams(window.location.search).get('error');
    return sanitizeLoginError(err);
  });
  const [config, setConfig] = useState(auth.config);
  const [hasBiometricLogin] = useState(() => getNativeBiometricState().hasSavedLogin);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    api.getAuth().then((res) => {
      if (res.config) setConfig(res.config);
    }).catch(() => {});
  }, []);

  const hasSsoProvider = Boolean(config?.oidc_auth_enabled || config?.google_auth_enabled);
  const ssoOnly = Boolean(config?.sso_only_mode && hasSsoProvider);
  const allowRegistration = config?.allow_registration !== false && !ssoOnly;

  useEffect(() => {
    if (!allowRegistration && tab === 'register') {
      setTab('login');
    }
  }, [allowRegistration, tab]);

  const handleSsoMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const base = getAppBase();
    try {
      const res = await api.verifyMfa(totpCode.trim());
      if (res.redirect_to && isSafeRelativeRedirect(res.redirect_to)) {
        window.location.assign(res.redirect_to);
        return;
      }
      if (res.user) {
        onLoginSuccess(res.user);
      }
      setSsoMfaPending(false);
      onClose();
      window.history.pushState(null, '', base ? `${base}/` : '/');
    } catch (err: any) {
      setError(err.message || 'Invalid verification code');
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const base = getAppBase();
    try {
      if (tab === 'login') {
        const res = await api.login(email, password, mfaRequired ? totpCode.trim() : undefined);
        if (res.mfa_required) {
          setMfaRequired(true);
          setLoading(false);
          return;
        }
        onLoginSuccess(res.user);
        onClose();
        window.history.pushState(null, '', base ? `${base}/` : '/');
      } else {
        // Form post to /register
        const res = await fetch(`${base}/register`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ email, password, confirm_password: confirmPassword || password }).toString(),
        });
        if (!res.ok) {
          const msg = await res.text().catch(() => '');
          throw new Error(msg.trim() || 'Registration failed');
        }
        // Now login
        const loginRes = await api.login(email, password);
        onLoginSuccess(loginRes.user);
        onClose();
        window.history.pushState(null, '', base ? `${base}/` : '/');
      }
    } catch (err: any) {
      setError(err.message || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleBiometricLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await promptNativeBiometricLogin();
      if (!res.success) {
        if (res.message) setError(res.message);
        return;
      }
      if (!res.token) {
        setError('No biometric token stored. Re-enable Biometric Sign-In in Security settings.');
        return;
      }
      const loginRes = await api.tokenLogin(res.token);
      if (loginRes.user) {
        onLoginSuccess(loginRes.user);
        onClose();
        const base = getAppBase();
        window.history.pushState(null, '', base ? `${base}/` : '/');
      } else {
        setError('Saved biometric token is no longer valid. Re-enable Biometric Sign-In in Security settings.');
      }
    } catch (err: any) {
      setError(err.message || 'Biometric sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeyLogin = async () => {
    if (!email.trim()) {
      setError('Please enter your email or username first to authenticate with a passkey');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const emailLookup = email.trim();
      const startData = await api.loginPasskeyStart(emailLookup);
      const rawOptions = startData.challenge?.publicKey || startData.publicKey;
      if (!rawOptions) {
        throw new Error('Invalid authentication challenge received from server');
      }

      const publicKey = decodeRequestOptions(rawOptions);
      const credential = await navigator.credentials.get({ publicKey });
      if (!credential) {
        throw new Error('Passkey authentication was not completed');
      }

      await api.loginPasskeyFinish({
        auth_id: startData.auth_id,
        email: emailLookup,
        credential: serializeAssertion(credential),
      });

      const authData = await api.getAuth();
      if (authData.user) {
        onLoginSuccess(authData.user);
        onClose();
        const base = getAppBase();
        window.history.pushState(null, '', base ? `${base}/` : '/');
      }
    } catch (err: any) {
      setError(err.message || 'Passkey login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              onClick={() => { setTab('login'); setError(null); }}
              className={`btn btn-sm ${tab === 'login' ? 'btn-primary' : 'btn-ghost'}`}
            >
              <LogIn size={15} />
              <span>Login</span>
            </button>
            {allowRegistration && (
              <button
                id="register-tab-btn"
                onClick={() => { setTab('register'); setError(null); }}
                className={`btn btn-sm ${tab === 'register' ? 'btn-primary' : 'btn-ghost'}`}
              >
                <UserPlus size={15} />
                <span>Register</span>
              </button>
            )}
          </div>

          <button onClick={onClose} className="btn btn-ghost btn-sm" style={{ padding: '0.35rem' }}>
            <X size={18} />
          </button>
        </div>

        {error && (
          <div
            id="client-error-alert"
            style={{
              padding: '0.65rem 0.9rem',
              background: 'rgba(239, 68, 68, 0.15)',
              color: 'var(--danger)',
              borderRadius: 'var(--radius-md)',
              fontSize: '0.85rem',
              marginBottom: '1.25rem',
            }}
          >
            {error}
          </div>
        )}

        {/* Native Android Biometric Sign-In Button */}
        {tab === 'login' && hasBiometricLogin && !ssoMfaPending && (
          <div style={{ marginBottom: '0.85rem' }}>
            <button
              id="biometric-login-btn"
              type="button"
              onClick={handleBiometricLogin}
              disabled={loading}
              className="btn btn-primary"
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', padding: '0.75rem' }}
            >
              <Fingerprint size={18} />
              <span>Sign in with Biometrics</span>
            </button>
          </div>
        )}

        {ssoMfaPending ? (
          <form onSubmit={handleSsoMfaSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', margin: 0 }}>
              Two-factor authentication is enabled on your account. Enter your authenticator or recovery code to complete sign-in.
            </p>
            <div>
              <label htmlFor="totp_code" style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                Authenticator or Recovery Code
              </label>
              <input
                id="totp_code"
                name="totp_code"
                type="text"
                autoFocus
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="6-digit code or XXXX-XXXX"
                className="input"
                style={{ fontFamily: 'monospace', letterSpacing: '0.1em' }}
              />
            </div>
            <button
              id="mfa-verify-submit-btn"
              type="submit"
              disabled={loading}
              className="btn btn-primary"
              style={{ width: '100%', padding: '0.75rem' }}
            >
              {loading ? 'Verifying...' : 'Verify & Sign In'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setSsoMfaPending(false);
                setTotpCode('');
                setError(null);
                const base = getAppBase();
                window.history.replaceState(null, '', base ? `${base}/login` : '/login');
              }}
            >
              Cancel
            </button>
          </form>
        ) : ssoOnly ? (
          <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
            Local password login is disabled on this server. Please sign in using your SSO provider below.
          </p>
        ) : (
        <>
        {/* Passkey Login Button (Only on login tab) */}
        {tab === 'login' && (
          <div style={{ marginBottom: '1.25rem' }}>
            <button
              id="passkey-login-btn"
              type="button"
              onClick={handlePasskeyLogin}
              disabled={loading}
              className="btn btn-secondary"
              style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', padding: '0.75rem', borderColor: 'var(--accent)' }}
            >
              <Key size={18} color="var(--accent)" />
              <span>Sign in with Passkey / WebAuthn</span>
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', margin: '1rem 0' }}>
              <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>or with password</span>
              <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
            </div>
          </div>
        )}

        {/* Password Form */}
        <form onSubmit={handlePasswordSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              Email address
            </label>
            <input
              id="email"
              name="email"
              type="text"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin or user@example.com"
              className="input"
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="input"
            />
          </div>

          {tab === 'login' && mfaRequired && (
            <div>
              <label htmlFor="totp_code" style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                Authenticator or Recovery Code
              </label>
              <input
                id="totp_code"
                name="totp_code"
                type="text"
                autoFocus
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="6-digit code or XXXX-XXXX"
                className="input"
                style={{ fontFamily: 'monospace', letterSpacing: '0.1em' }}
              />
            </div>
          )}

          {tab === 'register' && (
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.3rem' }}>
                Confirm Password
              </label>
              <input
                id="confirm_password"
                name="confirm_password"
                type="password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                className="input"
              />
            </div>
          )}

          <button
            id="login-submit-btn"
            type="submit"
            disabled={loading}
            className="btn btn-primary"
            style={{ width: '100%', marginTop: '0.5rem', padding: '0.75rem' }}
          >
            {loading ? 'Please wait...' : tab === 'login' ? 'Sign In' : 'Create Account'}
          </button>
        </form>
        </>
        )}

        {/* OIDC / Google OAuth */}
        {!ssoMfaPending && (config?.google_auth_enabled || config?.oidc_auth_enabled) && (
          <div style={{ marginTop: '1.5rem', paddingTop: '1.25rem', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {config.oidc_auth_enabled && (
              <a
                id="oidc-login-btn"
                href={`${getAppBase()}/login/oidc`}
                onClick={() => console.info(`[Auth] Navigating to OIDC login: ${getAppBase()}/login/oidc (${config.oidc_provider_name || 'OpenID'})`)}
                className="btn btn-secondary"
                style={{ width: '100%', textDecoration: 'none', justifyContent: 'center' }}
              >
                Sign in with {config.oidc_provider_name || 'OpenID'}
              </a>
            )}
            {config.google_auth_enabled && (
              <a
                id="google-login-btn"
                href={`${getAppBase()}/login/google`}
                onClick={() => console.info(`[Auth] Navigating to Google OAuth login: ${getAppBase()}/login/google`)}
                className="btn btn-secondary"
                style={{ width: '100%', textDecoration: 'none', justifyContent: 'center' }}
              >
                Sign in with Google
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
