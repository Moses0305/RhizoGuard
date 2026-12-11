import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  LogIn,
  Moon,
  Sprout,
  Sun,
  UserPlus,
  X,
} from 'lucide-react';
import {
  fetchAuthStatus,
  loginAsViewer,
  loginWithAccount,
  registerAccount,
} from '../services/aiClient';
import type { AuthSessionInfo, AuthStatusInfo, UserRole } from '../types/telemetry';

interface LoginScreenProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onAuthenticated: (session: AuthSessionInfo) => void;
}

type LoginTab = 'account' | 'viewer';

export const LoginScreen: React.FC<LoginScreenProps> = ({
  theme,
  onToggleTheme,
  onAuthenticated,
}) => {
  const [authStatus, setAuthStatus] = useState<AuthStatusInfo | null>(null);
  const [loginTab, setLoginTab] = useState<LoginTab>('account');

  // Regular Account Log In (Facebook-style card)
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Viewer Log In (Name + password 12345)
  const [viewerName, setViewerName] = useState('');
  const [viewerPassword, setViewerPassword] = useState('');
  const [showViewerPassword, setShowViewerPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Facebook-style "Create New Account" modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [signupName, setSignupName] = useState('');
  const [signupUsername, setSignupUsername] = useState('');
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

  const handleViewerLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);

    if (viewerName.trim().length < 2) {
      setErrorMsg('Please enter your name (at least 2 characters).');
      return;
    }
    if (!viewerPassword.trim()) {
      setErrorMsg('Please enter the viewer password.');
      return;
    }

    setLoading(true);
    try {
      const res = await loginAsViewer({
        displayName: viewerName.trim(),
        password: viewerPassword.trim(),
      });
      if (!res.ok || !res.session) {
        setErrorMsg(res.error ?? 'Incorrect viewer password.');
        return;
      }
      onAuthenticated(res.session);
    } catch {
      setErrorMsg('Unable to connect to RhizoGuard server.');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenCreateModal = () => {
    setSignupError(null);
    setSignupName('');
    setSignupUsername('');
    setSignupPassword('');
    setSignupConfirm('');
    setSignupInviteCode('');
    setSignupRole('PERSONNEL');
    setShowCreateModal(true);
  };

  const needsAdminInviteCode =
    signupRole === 'ADMIN' && Boolean(authStatus?.hasAdminAccount);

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
      setLoginTab('account');
      setUsername(res.account.username);
      setPassword('');
      setErrorMsg(null);
      setNoticeMsg(
        `Account created for ${res.account.displayName} (${res.account.role === 'PERSONNEL' ? 'Ranger' : res.account.role === 'ADMIN' ? 'Admin' : 'Viewer'})! Enter your password and click Log In.`
      );
    } catch {
      setSignupError('Unable to connect to RhizoGuard registration server.');
    } finally {
      setSignupLoading(false);
    }
  };

  return (
    <div className="min-h-screen coastal-canvas text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Subtle Top Right Theme Toggle */}
      <header className="w-full max-w-6xl mx-auto px-4 sm:px-8 pt-5 flex items-center justify-end">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={
            theme === 'dark'
              ? 'Switch to Sunlit Estuary Daylight Mode'
              : 'Switch to Mangrove Canopy Night Mode'
          }
          className="inline-flex items-center gap-2 rounded-xl border border-emerald-900/15 dark:border-teal-400/25 bg-white/90 dark:bg-[#0E262E] px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-emerald-50 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap"
        >
          {theme === 'dark' ? (
            <>
              <Sun className="h-4 w-4 text-amber-400 shrink-0" />
              <span>Daylight Mode</span>
            </>
          ) : (
            <>
              <Moon className="h-4 w-4 text-emerald-800 shrink-0" />
              <span>Canopy Night</span>
            </>
          )}
        </button>
      </header>

      {/* Facebook-style Two-Column Login Layout */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-8 py-8 sm:py-12 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          {/* Left Column: Clean Brand & Site Intro */}
          <section className="lg:col-span-6 space-y-5 text-center lg:text-left">
            <div className="inline-flex items-center gap-3.5 justify-center lg:justify-start">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white shadow-md shrink-0">
                <Sprout className="h-7 w-7" />
              </div>
              <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-emerald-700 dark:text-emerald-400">
                RhizoGuard
              </h1>
            </div>

            <p className="text-lg sm:text-2xl font-medium text-slate-800 dark:text-slate-100 leading-snug max-w-xl mx-auto lg:mx-0">
              Monitor <em>Rhizophora apiculata</em> health, estuarine water quality, and patrol sightings at{' '}
              <span className="font-bold text-emerald-700 dark:text-teal-300">
                Tawsan Mangrove Forest Ecopark
              </span>
              .
            </p>

            <div className="pt-2 flex flex-wrap justify-center lg:justify-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
              <span className="rounded-lg border border-emerald-900/10 dark:border-teal-400/15 bg-white/60 dark:bg-[#0E262E]/70 px-3 py-1.5 font-medium">
                Viewer · Name + Viewer Password
              </span>
              <span className="rounded-lg border border-emerald-900/10 dark:border-teal-400/15 bg-white/60 dark:bg-[#0E262E]/70 px-3 py-1.5 font-medium">
                Ranger · Patrol &amp; Sighting Queue
              </span>
              <span className="rounded-lg border border-emerald-900/10 dark:border-teal-400/15 bg-white/60 dark:bg-[#0E262E]/70 px-3 py-1.5 font-medium">
                Admin · Full Telemetry &amp; Setup
              </span>
            </div>
          </section>

          {/* Right Column: Classic Facebook-style Login Card */}
          <section className="lg:col-span-6 w-full max-w-md mx-auto">
            <div className="rounded-2xl estuarine-glass p-6 sm:p-7 shadow-2xl space-y-5">
              {/* Switcher between Regular Account Log In & Viewer Entry */}
              <div
                role="tablist"
                aria-label="Sign in method"
                className="grid grid-cols-2 rounded-xl bg-emerald-950/[0.05] dark:bg-[#07171C] p-1 border border-emerald-900/10 dark:border-teal-400/15"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={loginTab === 'account'}
                  onClick={() => {
                    setLoginTab('account');
                    setErrorMsg(null);
                  }}
                  className={`rounded-lg py-2 text-xs sm:text-sm font-semibold transition-all ${
                    loginTab === 'account'
                      ? 'bg-white dark:bg-emerald-600 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Account Log In
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={loginTab === 'viewer'}
                  onClick={() => {
                    setLoginTab('viewer');
                    setErrorMsg(null);
                    setNoticeMsg(null);
                  }}
                  className={`rounded-lg py-2 text-xs sm:text-sm font-semibold transition-all ${
                    loginTab === 'viewer'
                      ? 'bg-white dark:bg-cyan-600 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Viewer Log In
                </button>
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

              {loginTab === 'account' ? (
                <form onSubmit={(e) => void handleAccountLogin(e)} className="space-y-3.5">
                  <div>
                    <label htmlFor="login-username" className="sr-only">
                      Email or username
                    </label>
                    <input
                      id="login-username"
                      type="text"
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Email or username"
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-4 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>

                  <div className="relative">
                    <label htmlFor="login-password" className="sr-only">
                      Password
                    </label>
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Password"
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] pl-4 pr-11 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-3 text-base font-bold text-white shadow-sm disabled:opacity-60 transition-colors min-h-[48px]"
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
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 hover:bg-teal-600 dark:bg-teal-600 dark:hover:bg-teal-500 px-6 py-3 text-sm font-bold text-white shadow-xs transition-colors min-h-[44px]"
                    >
                      <UserPlus className="h-4 w-4" />
                      <span>Create new account</span>
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={(e) => void handleViewerLogin(e)} className="space-y-3.5">
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    Ecopark visitors &amp; guests only need to enter their name and the Viewer password to open the read-only Sanctuary Monitor.
                  </p>

                  <div>
                    <label
                      htmlFor="viewer-name"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Your Name
                    </label>
                    <input
                      id="viewer-name"
                      type="text"
                      value={viewerName}
                      onChange={(e) => setViewerName(e.target.value)}
                      maxLength={60}
                      placeholder="Enter your name"
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-4 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="viewer-password"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Viewer Password
                    </label>
                    <div className="relative">
                      <input
                        id="viewer-password"
                        type={showViewerPassword ? 'text' : 'password'}
                        value={viewerPassword}
                        onChange={(e) => setViewerPassword(e.target.value)}
                        placeholder="Enter viewer password"
                        className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] pl-4 pr-11 py-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowViewerPassword((prev) => !prev)}
                        aria-label={showViewerPassword ? 'Hide viewer password' : 'Show viewer password'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1"
                      >
                        {showViewerPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 px-4 py-3 text-base font-bold text-white shadow-sm disabled:opacity-60 transition-colors min-h-[48px]"
                  >
                    <Eye className="h-4 w-4" />
                    <span>{loading ? 'Entering...' : 'Log In as Viewer'}</span>
                  </button>
                </form>
              )}
            </div>

            <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
              <strong>Tawsan Mangrove Forest Ecopark</strong> · Station RHIZO-STN-01
            </p>
          </section>
        </div>
      </main>

      {/* Facebook-style "Create a new account" Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="signup-modal-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-[#EFF6F4] dark:bg-[#0B2027] border border-emerald-900/15 dark:border-teal-400/25 shadow-2xl overflow-hidden">
            <div className="flex items-start justify-between border-b border-emerald-900/10 dark:border-teal-400/15 px-6 py-4">
              <div>
                <h2
                  id="signup-modal-title"
                  className="font-display text-2xl font-bold text-slate-900 dark:text-white"
                >
                  Create a new account
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                  It&apos;s quick and easy.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Close create account modal"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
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
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Ecopark visitors use the <strong>Viewer Log In</strong> tab directly (name + viewer password).
                </p>
                {signupRole === 'ADMIN' && !authStatus?.hasAdminAccount && (
                  <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    First Admin registration — no station code required yet.
                  </p>
                )}
              </div>

              {needsAdminInviteCode && (
                <div>
                  <label
                    htmlFor="signup-invite"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                  >
                    Station Admin Code
                  </label>
                  <input
                    id="signup-invite"
                    type="password"
                    value={signupInviteCode}
                    onChange={(e) => setSignupInviteCode(e.target.value)}
                    placeholder="Enter Station Admin Code"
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
          </div>
        </div>
      )}
    </div>
  );
};
