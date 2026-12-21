import { useState } from 'react';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { ArrowRight, CodeXml, Eye, EyeOff, LockKeyhole, Mail, UserRound } from 'lucide-react';
import { BrandLogo } from '@/components/brand/brand-logo';
import { LoginContactLinks } from '@/components/business-contact/business-contact';
import { BackButton } from '@/components/ui/back-button';
import { Button, Field } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { IDLE_LOGOUT_MESSAGE } from './session-logout';
import { hasValidPasswordLength, PASSWORD_LENGTH_ERROR } from './password-validation';
import {
  acceptInvitation,
  confirmEmailChange,
  getCurrentUser,
  signIn,
  signInCustomer,
  updatePassword,
  type AccountRole,
} from './auth-api';

const rolePaths: Record<AccountRole, string> = {
  ADMIN: '/admin',
  EMPLOYEE: '/employee',
  CUSTOMER: '/portal',
};

function BrandPanel() {
  return (
    <aside className="relative flex min-h-[88px] flex-col justify-between px-4 py-5 sm:px-8 lg:min-h-[100dvh] lg:p-12">
      <div className="relative flex items-center gap-3">
        <BrandLogo />
        <div>
          <p className="font-bold">Virtual Raksha Kavach</p>
          <p className="text-xs text-white/55">Business management, reimagined</p>
        </div>
      </div>
      <div className="relative hidden max-w-lg pt-10 lg:block">
        <div className="mb-5 flex size-12 items-center justify-center rounded-2xl border border-action/30 bg-action/10">
          <LockKeyhole size={22} className="text-rose-400" />
        </div>
        <h2 className="text-4xl font-bold leading-tight tracking-tight">
          One secure space for your business.
        </h2>
        <p className="mt-5 max-w-md text-base leading-7 text-white/60">
          Manage customers, subscriptions and day-to-day operations with confidence.
        </p>
        <div className="mt-8 flex items-center gap-3 text-sm text-white/55">
          <span className="size-2 rounded-full bg-rose-500 shadow-[0_0_14px_rgba(200,16,46,0.9)]" />
          <span>Built around your business needs</span>
        </div>
      </div>
      <div className="relative hidden items-center justify-between text-xs text-white/40 lg:flex">
        <span>© 2026 Virtual Raksha Kavach</span>
        <span>Secure business workspace</span>
      </div>
    </aside>
  );
}

export function LoginPage() {
  const { state } = useLocation();
  const idleLogout = (state as { idleLogout?: boolean } | null)?.idleLogout;
  const [visible, setVisible] = useState(false);
  const [email, setEmail] = useState('');
  const [customerNumber, setCustomerNumber] = useState('');
  const [customerLogin, setCustomerLogin] = useState(false);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const { show, view } = useToasts();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasValidPasswordLength(password)) {
      show(PASSWORD_LENGTH_ERROR, 'error');
      return;
    }
    setSubmitting(true);
    try {
      const user = customerLogin
        ? await signInCustomer(customerNumber, password)
        : await signIn(email, password);
      // Employee permissions come from /auth/me, not the login response.
      const sessionUser =
        user.role === 'EMPLOYEE' && !user.mustChangePassword ? await getCurrentUser() : user;
      queryClient.setQueryData(['auth', 'session'], sessionUser);
      queryClient.setQueryData(['current-user'], sessionUser);
      navigate(sessionUser.mustChangePassword ? '/first-login-password' : '/welcome', {
        replace: true,
      });
    } catch (error) {
      show(error instanceof Error ? error.message : 'Sign-in failed. Please try again.', 'error');
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <div className="auth-screen relative flex min-h-[100dvh] flex-col bg-[#080808] text-white lg:grid lg:grid-cols-[minmax(0,1.04fr)_minmax(0,0.96fr)]">
      <div aria-hidden="true" className="auth-backdrop">
        <div className="auth-grid" />
        <div className="auth-glow auth-glow-primary" />
        <div className="auth-glow auth-glow-secondary" />
      </div>
      <BrandPanel />
      <main className="relative flex min-w-0 flex-1 justify-center px-3 pb-5 sm:px-6 lg:items-center lg:py-4">
        <motion.div
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          className="auth-card w-full max-w-[480px] self-start rounded-3xl border border-white/10 bg-white/[0.045] p-4 shadow-[0_24px_100px_rgba(0,0,0,0.45)] backdrop-blur-xl sm:p-5 lg:self-auto"
        >
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-rose-400">
              Welcome back
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-white">
              Sign in to your account
            </h1>
            <p className="mt-1 text-sm text-white/55">
              Enter your details to access your workspace.
            </p>
          </div>
          {idleLogout && (
            <p role="status" className="mt-3 text-sm text-rose-200">
              {IDLE_LOGOUT_MESSAGE}
            </p>
          )}
          <div className="mt-3 grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-black/30 p-1">
            {[
              { label: 'Admin & Employee', customer: false },
              { label: 'Customer', customer: true },
            ].map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={customerLogin === option.customer}
                onClick={() => setCustomerLogin(option.customer)}
                className={`min-h-11 rounded-lg px-2 text-sm font-semibold transition ${
                  customerLogin === option.customer
                    ? 'bg-[#C8102E] text-white shadow-sm'
                    : 'text-white/60 hover:bg-white/5 hover:text-white'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <form className="mt-3 space-y-3" onSubmit={submit}>
            <label className="block space-y-1 text-sm font-medium text-white/80 sm:space-y-1.5">
              <span>{customerLogin ? 'Customer ID' : 'Email address'}</span>
              <span className="relative block">
                {customerLogin ? (
                  <UserRound
                    size={17}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/35"
                  />
                ) : (
                  <Mail
                    size={17}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/35"
                  />
                )}
                <input
                  required
                  type={customerLogin ? 'text' : 'email'}
                  autoComplete={customerLogin ? 'username' : 'email'}
                  value={customerLogin ? customerNumber : email}
                  onChange={(event) =>
                    customerLogin
                      ? setCustomerNumber(event.target.value.toUpperCase())
                      : setEmail(event.target.value)
                  }
                  placeholder={customerLogin ? 'VRK-000001' : 'you@company.com'}
                  className="auth-input w-full rounded-xl border border-white/10 bg-black/35 py-3 pl-10 pr-3 text-base text-white placeholder:text-white/30"
                />
              </span>
            </label>
            <label className="block space-y-1 text-sm font-medium text-white/80 sm:space-y-1.5">
              <span>Password</span>
              <span className="relative block">
                <LockKeyhole
                  size={17}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-white/35"
                />
                <input
                  required
                  type={visible ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="auth-input w-full rounded-xl border border-white/10 bg-black/35 py-3 pl-10 pr-12 text-base text-white placeholder:text-white/30"
                />
                <button
                  type="button"
                  aria-label={visible ? 'Hide password' : 'Show password'}
                  onClick={() => setVisible(!visible)}
                  className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-md text-white/60 transition hover:text-white"
                >
                  {visible ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>
            <p className="text-right text-xs text-white/45">
              For password assistance, contact your administrator.
            </p>
            <Button type="submit" className="min-h-11 w-full" disabled={submitting}>
              {submitting ? 'Signing in…' : 'Sign in'} {!submitting && <ArrowRight size={17} />}
            </Button>
          </form>
          <p className="mt-3 text-center text-xs leading-5 text-white/40">
            Protected workspace · Your account access is managed by your administrator.
          </p>
          <LoginContactLinks />
          <footer className="mt-2 border-t border-white/10 px-2 pt-3 text-center text-sm leading-5 text-white/75">
            <CodeXml aria-hidden="true" size={16} className="mr-1.5 inline text-rose-400" />
            Designed &amp; Developed by{' '}
            <strong className="whitespace-nowrap font-bold text-white">
              Rohit <span className="text-rose-400">Chawla</span>
            </strong>
          </footer>
        </motion.div>
      </main>
      {view}
    </div>
  );
}

export function FirstLoginPasswordPage() {
  const session = useQuery({
    queryKey: ['auth', 'session'],
    queryFn: getCurrentUser,
    retry: false,
  });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { show, view } = useToasts();
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (session.isPending)
    return <main className="min-h-screen bg-surface" aria-label="Loading account" />;
  if (session.isError || !session.data) return <Navigate to="/login" replace />;
  if (!session.data.mustChangePassword)
    return <Navigate to={rolePaths[session.data.role]} replace />;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasValidPasswordLength(password)) {
      setError(PASSWORD_LENGTH_ERROR);
      return;
    }
    if (password !== confirmation) {
      setError('New passwords do not match.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await updatePassword(currentPassword, password);
      queryClient.removeQueries({ queryKey: ['auth', 'session'], exact: true });
      show('Password updated. Sign in again with your new password.', 'success');
      navigate('/login', { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update your password.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface px-5 py-10">
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className="panel w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 shadow-sm sm:p-9"
      >
        <div className="mb-7 flex items-center gap-3">
          <BrandLogo size="small" />
          <span className="text-sm font-bold text-navy">Virtual Raksha Kavach</span>
        </div>
        <div className="grid size-12 place-items-center rounded-2xl bg-cyan-50 text-cyan">
          <LockKeyhole size={22} />
        </div>
        <p className="mt-6 text-xs font-bold uppercase tracking-[0.16em] text-cyan">
          First sign-in
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-navy">
          Change your temporary password
        </h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          Set a new password before continuing. Use 6 to 12 characters.
        </p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field
            label="Temporary password"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            required
          />
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
          <Field
            label="Confirm new password"
            type="password"
            autoComplete="new-password"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            required
          />
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {error}
            </p>
          )}
          <Button className="w-full" type="submit" disabled={submitting}>
            {submitting ? 'Updating…' : 'Set new password'}
          </Button>
        </form>
      </motion.section>
      {view}
    </main>
  );
}

function CompleteAccountForm() {
  const [searchParams] = useSearchParams();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { show, view } = useToasts();
  const token = searchParams.get('token') ?? '';

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token)
      return show('This link is incomplete. Request a new email from your administrator.', 'error');
    if (!hasValidPasswordLength(password)) return show(PASSWORD_LENGTH_ERROR, 'error');
    if (password !== confirmation) return show('The passwords do not match.', 'error');
    setSubmitting(true);
    try {
      const user = await acceptInvitation(token, password);
      queryClient.setQueryData(['auth', 'session'], user);
      navigate('/welcome', { replace: true });
    } catch (error) {
      show(error instanceof Error ? error.message : 'The link could not be used.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface px-5 py-10">
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className="panel w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 shadow-sm sm:p-9"
      >
        <div className="mb-7 flex items-center gap-3">
          <BrandLogo size="small" />
          <span className="text-sm font-bold text-navy">Virtual Raksha Kavach</span>
        </div>
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-cyan">Secure account</p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-navy">Set your password</h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          Use 6 to 12 characters. This one-time account activation link expires after 24 hours and
          cannot be reused.
        </p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
          <Field
            label="Confirm password"
            type="password"
            autoComplete="new-password"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            required
          />
          <Button className="w-full" type="submit" disabled={submitting || !token}>
            {submitting ? 'Saving…' : 'Activate account'}
          </Button>
        </form>
        {!token && (
          <p role="alert" className="mt-4 text-sm text-danger">
            This link is missing its one-time token. Request a fresh email.
          </p>
        )}
        <BackButton fallbackTo="/login" className="mt-6" />
      </motion.section>
      {view}
    </main>
  );
}

export function InvitationAcceptPage() {
  return <CompleteAccountForm />;
}

export function EmailChangeConfirmPage() {
  const [searchParams] = useSearchParams();
  const [submitting, setSubmitting] = useState(false);
  const [complete, setComplete] = useState(false);
  const { show, view } = useToasts();
  const token = searchParams.get('token') ?? '';

  async function confirm() {
    if (!token) return show('This confirmation link is incomplete.', 'error');
    setSubmitting(true);
    try {
      const result = await confirmEmailChange(token);
      setComplete(true);
      show(result.message, 'success');
    } catch (error) {
      show(error instanceof Error ? error.message : 'Email could not be confirmed.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface px-5 py-10">
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className="panel w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 shadow-sm sm:p-9"
      >
        <div className="mb-7 flex items-center gap-3">
          <BrandLogo size="small" />
          <span className="text-sm font-bold text-navy">Virtual Raksha Kavach</span>
        </div>
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-cyan">
          Email verification
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-navy">
          {complete ? 'Email confirmed' : 'Confirm your new email'}
        </h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          {complete
            ? 'Your email has been updated. Sign in again with your new address.'
            : 'Confirm this one-time link to update the email used for your account sign-in.'}
        </p>
        {!complete && (
          <Button
            className="mt-6 w-full"
            onClick={() => void confirm()}
            disabled={submitting || !token}
          >
            {submitting ? 'Confirming…' : 'Confirm email address'}
          </Button>
        )}
        {!token && (
          <p role="alert" className="mt-4 text-sm text-danger">
            This link is missing its confirmation token. Request an email change again.
          </p>
        )}
        <BackButton fallbackTo="/login" className="mt-6" />
      </motion.section>
      {view}
    </main>
  );
}
