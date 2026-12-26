import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { clearSessionCredentials, signOut, type CurrentUser } from './auth-api';
import {
  LOGOUT_SIGNAL,
  parseLogoutSignal,
  readLogoutSignal,
  rememberLogout,
} from './logout-signal';

export const IDLE_LOGOUT_MESSAGE =
  'You have been logged out due to inactivity. Please log in again.';

export function useSessionLogout() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return useCallback(
    async ({
      idleLogout = false,
      remote = false,
      key,
    }: {
      idleLogout?: boolean;
      remote?: boolean;
      key?: string;
    } = {}) => {
      key ??= queryClient.getQueryData<CurrentUser>(['auth', 'session'])?.sessionKey;
      if (!remote && idleLogout) {
        // Confirm the deadline with the server in case activity in another tab extended it.
        const ended = await signOut({ idleOnly: true, key }).catch(() => true);
        if (!ended) return false;
        if (key) rememberLogout({ key, idleLogout, pending: false }, true);
      }
      let revoke: Promise<boolean> | undefined;
      if (!remote && !idleLogout) {
        if (key) rememberLogout({ key, idleLogout, pending: true }, true);
        revoke = signOut({ key });
      }
      clearSessionCredentials();
      queryClient.clear();
      await navigate('/login', {
        replace: true,
        flushSync: !remote && !idleLogout,
        state: { idleLogout },
      });
      // Keep the session blocked locally if the network is down. Retry when it returns.
      await revoke?.catch(() => undefined);
      return true;
    },
    [navigate, queryClient],
  );
}

export function useLogoutSync(sessionKey?: string) {
  const queryClient = useQueryClient();
  const endSession = useSessionLogout();
  const initialized = useRef(false);

  useEffect(() => {
    function receive(value: unknown) {
      const signal = parseLogoutSignal(value);
      const active = queryClient.getQueryData<CurrentUser>(['auth', 'session']);
      if (!signal || signal.key !== active?.sessionKey) return;
      rememberLogout(signal);
      void endSession({ key: signal.key, idleLogout: signal.idleLogout, remote: true });
    }
    function onStorage(event: StorageEvent) {
      if (event.key !== LOGOUT_SIGNAL || !event.newValue) return;
      try {
        receive(JSON.parse(event.newValue));
      } catch {
        // Ignore malformed storage events.
      }
    }
    function retry() {
      const signal = readLogoutSignal();
      if (signal?.pending) void signOut({ key: signal.key }).catch(() => undefined);
    }
    const channel =
      typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(LOGOUT_SIGNAL);
    if (channel) channel.onmessage = (event) => receive(event.data);
    window.addEventListener('storage', onStorage);
    window.addEventListener('online', retry);
    const saved = readLogoutSignal();
    if (sessionKey && saved?.key === sessionKey) receive(saved);
    if (!initialized.current) {
      initialized.current = true;
      if (!sessionKey) retry();
    }
    return () => {
      channel?.close();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('online', retry);
    };
  }, [endSession, queryClient, sessionKey]);

  useEffect(() => {
    if (!sessionKey) return;
    function onPageHide(event: PageTransitionEvent) {
      if (event.persisted) document.getElementById('root')?.setAttribute('hidden', '');
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [sessionKey]);
}
