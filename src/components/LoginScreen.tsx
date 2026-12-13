import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  LogIn,
  MapPin,
  Moon,
  Sprout,
  Sun,
  UserPlus,
  X,
} from 'lucide-react';
import {
  fetchAuthStatus,
  loginWithAccount,
  registerAccount,
} from '../services/aiClient';
import type { AuthSessionInfo, AuthStatusInfo, UserRole } from '../types/telemetry';
import mangrovePhoto from '../assets/images/mangrove_healthy_canopy_1796843616248.jpg';
import { DashboardDialog } from './DashboardDialog';
import { AccountContactFields } from './AccountContactFields';
import { EMPTY_ACCOUNT_CONTACTS } from '../utils/accountContacts';

interface LoginScreenProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onAuthenticated: (session: AuthSessionInfo) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  theme,
  onToggleTheme,
  onAuthenticated,
}) => {
  const [authStatus, setAuthStatus] = useState<AuthStatusInfo | null>(null);

  // Regular Account Log In (Facebook-style card)
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Facebook-style "Create New Account" modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [signupName, setSignupName] = useState('');
  const [signupUsername, setSignupUsername] = useState('');
  const [signupContacts, setSignupContacts] = useState(EMPTY_ACCOUNT_CONTACTS);
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirm, setSignupConfirm] = useState('');
  const [signupRole, setSignupRole] = useState<UserRole>('PERSONNEL');
  const [signupInviteCode, setSignupInviteCode] = useState('');
  const [signupLoading, setSignupLoading] = useState(false);
  const [signupError, setSignupError] = useState<string | null>(null);

  const refreshStatus = async () => {
    const status = await fetchAuthStatus();
    setAuthStatus(status);
  };

  useEffect(() => {
    void refreshStatus();
  }, []);

  const handleAccountLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);

    if (!username.trim() || !password) {
      setErrorMsg('Please enter your email or username and password.');
      return;
    }

    setLoading(true);
    try {
      const res = await loginWithAccount({
        username: username.trim(),
        password,
      });
      if (!res.ok || !res.session) {
        setErrorMsg(res.error ?? 'Incorrect email/username or password.');
        return;
      }
      onAuthenticated(res.session);
    } catch {
      setErrorMsg('Unable to reach RhizoGuard authentication server.');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenCreateModal = () => {
    setSignupError(null);
    setSignupName('');
    setSignupUsername('');
    setSignupContacts(EMPTY_ACCOUNT_CONTACTS);
    setSignupPassword('');
    setSignupConfirm('');
    setSignupInviteCode('');
    setSignupRole('PERSONNEL');
    setShowCreateModal(true);
  };

  const needsInviteCode = signupRole === 'ADMIN'
    ? Boolean(authStatus?.hasAdminAccount || authStatus?.adminViaEnv)
    : Boolean(authStatus?.rangerInviteRequired);

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSignupError(null);

    if (signupName.trim().length < 2) {
      setSignupError('Please enter your full name.');
      return;
    }
    if (signupUsername.trim().length < 3) {
      setSignupError('Please enter a valid email or username (at least 3 characters).');
      return;
    }
    if (signupPassword.length < 6) {
      setSignupError('Password must be at least 6 characters.');
      return;
    }
    if (signupPassword !== signupConfirm) {
      setSignupError('Passwords do not match.');
      return;
    }

    setSignupLoading(true);
    try {
      const res = await registerAccount({
        ...signupContacts,
        displayName: signupName.trim(),
        username: signupUsername.trim(),
        password: signupPassword,
        role: signupRole,
        inviteCode: signupInviteCode.trim() || undefined,
      });
      if (!res.ok || !res.account) {
        setSignupError(res.error ?? 'Unable to create account.');
        return;
      }
      await refreshStatus();
      setShowCreateModal(false);
      setUsername(res.account.username);
      setPassword('');
      setErrorMsg(null);
      setNoticeMsg(
        `Account created for ${res.account.displayName} (${res.account.role === 'PERSONNEL' ? 'Ranger' : 'Admin'})! Enter your password and click Log In.`
      );
    } catch {
      setSignupError('Unable to connect to RhizoGuard registration server.');
    } finally {
      setSignupLoading(false);
    }
  };

  return (
    <div className="login-shell min-h-dvh coastal-canvas flex flex-col">
      <header className="w-full max-w-6xl mx-auto px-4 sm:px-8 py-4 sm:py-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <span className="brand-mark flex h-10 w-10 items-center justify-center"><Sprout className="h-5 w-5" /></span>
          <p className="login-brand font-display text-2xl font-semibold">RhizoGuard</p>
        </div>
        <button type="button" onClick={onToggleTheme} aria-label={theme === 'dark' ? 'Switch to daylight mode' : 'Switch to night mode'}
          className="secondary-action px-3 text-xs font-semibold">
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          <span>{theme === 'dark' ? 'Daylight' : 'Night'}</span>
        </button>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-8 pt-3 pb-8 sm:py-10 flex items-center">
        <div className="w-full grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-12 items-stretch">
          <section className="login-scene order-2 md:order-1 p-6 sm:p-8 lg:p-10" aria-label="Mangrove sanctuary">
            <img src={mangrovePhoto} alt="Mangrove canopy and exposed roots along a calm estuary" />
            <div className="max-w-md">
              <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-100">
                <MapPin className="h-4 w-4 shrink-0" /> Tawsan Mangrove Forest Ecopark
              </p>
              <p className="mt-3 font-display text-3xl lg:text-4xl leading-tight font-semibold text-balance">Mangrove sanctuary monitoring</p>
              <p className="mt-2 text-sm leading-relaxed text-emerald-50">Track water conditions and field sightings to protect <em>Rhizophora apiculata</em>.</p>
            </div>
          </section>

          <section className="order-1 md:order-2 w-full max-w-lg mx-auto self-center">
            <div className="estuarine-glass p-5 sm:p-7 lg:p-8 space-y-5">
              <div>
                <h1 className="page-heading">Sign in to RhizoGuard</h1>
                <p className="page-description mt-2">Use your Ranger or Admin account to access station telemetry and patrol tools.</p>
              </div>

              {noticeMsg && (
                <div
                  role="status"
                  className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 flex items-start gap-2"
                >
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>{noticeMsg}</span>
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300"
                >
                  {errorMsg}
                </div>
              )}

              <form onSubmit={(e) => void handleAccountLogin(e)} className="space-y-3.5">
                  <div>
                    <label htmlFor="login-username" className="block mb-1.5 text-sm font-semibold">
                      Email or username
                    </label>
                    <input
                      id="login-username"
                      type="text"
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-4 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div className="relative">
                    <label htmlFor="login-password" className="block mb-1.5 text-sm font-semibold">
                      Password
                    </label>
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] pl-4 pr-11 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 bottom-0.5 w-11 inline-grid place-items-center rounded-lg text-[var(--muted)]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="primary-action w-full px-4 py-3 text-sm font-bold disabled:opacity-60"
                  >
                    <LogIn className="h-4 w-4" />
                    <span>{loading ? 'Logging in...' : 'Log In'}</span>
                  </button>

                  <div className="relative py-2">
                    <div className="absolute inset-0 flex items-center">
                      <div className="w-full border-t border-slate-200 dark:border-teal-400/15" />
                    </div>
                  </div>

                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      onClick={handleOpenCreateModal}
                      className="secondary-action w-full px-4 text-sm font-semibold"
                    >
                      <UserPlus className="h-4 w-4" />
                      <span>Create new account</span>
                    </button>
                  </div>
                </form>
            </div>

            <p className="mt-4 text-center text-xs text-[var(--muted)]">Station RHIZO-STN-01</p>
          </section>
        </div>
      </main>

      {showCreateModal && (
        <DashboardDialog titleId="signup-modal-title" onClose={() => setShowCreateModal(false)} width="max-w-md">
            <div className="flex items-start justify-between border-b border-emerald-900/10 dark:border-teal-400/15 px-6 py-4">
              <div>
                <h2
                  id="signup-modal-title"
                  className="font-display text-2xl font-bold text-slate-900 dark:text-white"
                >
                  Create a new account
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                  Register as a Ranger or Admin.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Close create account modal"
                data-dialog-focus
                className="icon-control"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateAccount(e)} className="p-6 space-y-3.5">
              <div>
                <label
                  htmlFor="signup-name"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                >
                  Full name
                </label>
                <input
                  id="signup-name"
                  type="text"
                  value={signupName}
                  onChange={(e) => setSignupName(e.target.value)}
                  placeholder="e.g. Juan Dela Cruz"
                  className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label
                  htmlFor="signup-username"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                >
                  Email or username
                </label>
                <input
                  id="signup-username"
                  type="text"
                  value={signupUsername}
                  onChange={(e) => setSignupUsername(e.target.value)}
                  placeholder="e.g. juan.ranger or juan@menro.gov.ph"
                  className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <AccountContactFields value={signupContacts} onChange={setSignupContacts} disabled={signupLoading} />
              <p className="text-xs text-[var(--muted)]">Choose the station where you work. Your station’s alert contacts are managed separately.</p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="signup-password"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                  >
                    New password
                  </label>
                  <input
                    id="signup-password"
                    type="password"
                    autoComplete="new-password"
                    value={signupPassword}
                    onChange={(e) => setSignupPassword(e.target.value)}
                    placeholder="Min 6 characters"
                    className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="signup-confirm"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                  >
                    Confirm password
                  </label>
                  <input
                    id="signup-confirm"
                    type="password"
                    autoComplete="new-password"
                    value={signupConfirm}
                    onChange={(e) => setSignupConfirm(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="signup-role"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                >
                  Account role
                </label>
                <select
                  id="signup-role"
                  value={signupRole}
                  onChange={(e) => setSignupRole(e.target.value as UserRole)}
                  className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="PERSONNEL">Ranger (Bantay Dagat / MENRO Patrol)</option>
                  <option value="ADMIN">Admin (Station Command &amp; Setup)</option>
                </select>
                {signupRole === 'ADMIN' && !needsInviteCode && (
                  <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    First Admin registration — no station code required yet.
                  </p>
                )}
              </div>

              {needsInviteCode && (
                <div>
                  <label
                    htmlFor="signup-invite"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                  >
                    {signupRole === 'ADMIN' ? 'Station Admin code' : 'Ranger invite code'}
                  </label>
                  <input
                    id="signup-invite"
                    type="password"
                    value={signupInviteCode}
                    onChange={(e) => setSignupInviteCode(e.target.value)}
                    autoComplete="off"
                    required
                    className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              )}

              {signupError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-300"
                >
                  {signupError}
                </div>
              )}

              <button
                type="submit"
                disabled={signupLoading}
                className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-3 text-sm font-bold text-white shadow-sm disabled:opacity-60 transition-colors min-h-[46px]"
              >
                {signupLoading ? 'Creating account...' : 'Sign Up'}
              </button>
            </form>
        </DashboardDialog>
      )}
    </div>
  );
};
