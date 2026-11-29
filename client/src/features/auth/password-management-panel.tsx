import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyRound, Mail } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Field, Panel } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { getCurrentUser, requestPasswordReset, updatePassword } from './auth-api';
import { hasValidPasswordLength, PASSWORD_LENGTH_ERROR } from './password-validation';

export function PasswordManagementPanel({ allowResetRequest = true }: { allowResetRequest?: boolean }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { show } = useToasts();
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [saving, setSaving] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [error, setError] = useState('');

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasValidPasswordLength(password)) {
      setError(PASSWORD_LENGTH_ERROR);
      return;
    }
    if (password !== confirmation) {
      setError('New passwords do not match.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await updatePassword(currentPassword, password);
      queryClient.clear();
      show('Password changed. Sign in again with your new password.', 'success');
      navigate('/login', { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not change the password.');
    } finally {
      setSaving(false);
    }
  }

  async function resetPassword() {
    setSendingReset(true);
    try {
      const user = await getCurrentUser();
      if (!user.email) {
        show(
          'A recovery email is not configured for this account. Contact an administrator.',
          'error',
        );
        return;
      }
      await requestPasswordReset(user.email);
      show(
        'If the account can receive recovery email, reset instructions have been sent.',
        'success',
      );
    } catch (caught) {
      show(
        caught instanceof Error ? caught.message : 'Could not request a password reset.',
        'error',
      );
    } finally {
      setSendingReset(false);
    }
  }

  return (
    <Panel className="p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-rose-50 text-[#C8102E]">
          <KeyRound size={19} />
        </span>
        <div>
          <h2 className="text-lg font-semibold">Password & security</h2>
          <p className="mt-1 text-sm text-slate-500">
            Use 6 to 12 characters. Changing your password signs out active sessions.
          </p>
        </div>
      </div>
      <form className="mt-5 grid gap-4 sm:grid-cols-2" onSubmit={changePassword}>
        <Field
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          required
          maxLength={12}
        />
        <span className="hidden sm:block" aria-hidden="true" />
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
          minLength={6}
          maxLength={12}
        />
        <Field
          label="Confirm new password"
          type="password"
          autoComplete="new-password"
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          required
          minLength={6}
          maxLength={12}
        />
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-danger sm:col-span-2">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" disabled={saving}>
            {saving ? 'Updating…' : 'Change password'}
          </Button>
          {allowResetRequest && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => void resetPassword()}
              disabled={sendingReset}
            >
              <Mail size={16} /> {sendingReset ? 'Sending…' : 'Send reset link'}
            </Button>
          )}
        </div>
      </form>
    </Panel>
  );
}
