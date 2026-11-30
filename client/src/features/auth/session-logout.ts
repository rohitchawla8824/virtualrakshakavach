import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { clearSessionCredentials, signOut } from './auth-api';

export const IDLE_LOGOUT_MESSAGE =
  'You have been logged out due to inactivity. Please log in again.';
export const STAFF_SESSION_SIGNAL = 'vrk:staff-session';
export const STAFF_LOGOUT_SIGNAL = 'vrk:staff-session-logout';

type SessionSignal = { key: string; deadline: number } | { key: string; idleLogout: boolean };

export function publishSessionSignal(signal: SessionSignal) {
  try {
    const name = 'idleLogout' in signal ? STAFF_LOGOUT_SIGNAL : STAFF_SESSION_SIGNAL;
    localStorage.setItem(name, JSON.stringify(signal));
  } catch {
    // The server still enforces the shared deadline when browser storage is unavailable.
  }
}

export function parseSessionSignal(value: string | null): SessionSignal | undefined {
  if (!value) return;
  try {
    const signal = JSON.parse(value) as SessionSignal;
    if (typeof signal?.key !== 'string') return;
    if ('deadline' in signal && Number.isFinite(signal.deadline)) return signal;
    if ('idleLogout' in signal && typeof signal.idleLogout === 'boolean') return signal;
  } catch {
    // Ignore unavailable or malformed browser storage.
  }
}

export function getStaffLogout(key: string) {
  try {
    const signal = parseSessionSignal(localStorage.getItem(STAFF_LOGOUT_SIGNAL));
    if (signal?.key === key && 'idleLogout' in signal) return signal;
  } catch {
    // Some browser settings disable storage.
  }
}

export function useSessionLogout() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return useCallback(
    async ({
      idleLogout = false,
      remote = false,
      key,
    }: { idleLogout?: boolean; remote?: boolean; key?: string } = {}) => {
      if (!remote) {
        try {
          const idle = await signOut({
            signal: idleLogout ? AbortSignal.timeout(3_000) : undefined,
            idleOnly: idleLogout,
            key,
          });
          key ??= idle?.key;
          idleLogout ||= idle?.remainingMs === 0;
        } catch (error) {
          if (!idleLogout) throw error;
        }
        if (key) publishSessionSignal({ key, idleLogout });
      }
      clearSessionCredentials();
      queryClient.clear();
      await navigate('/login', { replace: true, state: { idleLogout } });
    },
    [navigate, queryClient],
  );
}
