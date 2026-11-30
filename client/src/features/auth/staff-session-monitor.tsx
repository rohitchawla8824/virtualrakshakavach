import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Outlet, useLocation } from 'react-router-dom';
import {
  AuthApiError,
  getCurrentUser,
  getSessionStatus,
  IDLE_TIMEOUT_EVENT,
  sendSessionActivity,
} from './auth-api';
import {
  getStaffLogout,
  parseSessionSignal,
  publishSessionSignal,
  STAFF_LOGOUT_SIGNAL,
  STAFF_SESSION_SIGNAL,
  useSessionLogout,
} from './session-logout';

const ACTIVITY_EVENTS = [
  'pointermove',
  'pointerdown',
  'click',
  'keydown',
  'wheel',
  'scroll',
  'touchstart',
  'touchmove',
  'input',
  'change',
  'submit',
];
const ACTIVITY_INTERVAL_MS = 5_000;

export function StaffSessionMonitor() {
  const session = useQuery({
    queryKey: ['auth', 'session'],
    queryFn: getCurrentUser,
    enabled: false,
  });
  const staff = session.data?.role === 'ADMIN' || session.data?.role === 'EMPLOYEE';
  const staffId = staff ? session.data?.id : undefined;
  const { pathname } = useLocation();
  const endSession = useSessionLogout();
  const family = useRef<string | undefined>(undefined);
  const ending = useRef(false);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    function finish(idleLogout: boolean, remote = false) {
      if (ending.current) return;
      ending.current = true;
      setBlocked(true);
      void endSession({ idleLogout, remote, key: family.current }).finally(() => {
        ending.current = false;
        setBlocked(false);
      });
    }

    const onIdleTimeout = () => finish(true);
    window.addEventListener(IDLE_TIMEOUT_EVENT, onIdleTimeout);
    if (!staffId) return () => window.removeEventListener(IDLE_TIMEOUT_EVENT, onIdleTimeout);

    let stopped = false;
    const activityAbort = new AbortController();
    let deadline = 0;
    let lastSent = -Infinity;
    let pendingEvent: number | undefined;
    let sending = false;
    let checking = false;
    let deadlineTimer: number;
    let activityTimer: number;
    let retryTimer: number;

    function scheduleDeadline() {
      window.clearTimeout(deadlineTimer);
      deadlineTimer = window.setTimeout(
        () => void checkStatus(),
        Math.max(0, deadline - Date.now()),
      );
    }

    async function checkStatus() {
      if (checking || stopped || ending.current) return;
      checking = true;
      try {
        const { idle } = await getSessionStatus(AbortSignal.timeout(3_000));
        if (stopped || ending.current) return;
        if (!idle || (family.current && family.current !== idle.key)) {
          finish(false, true);
          return;
        }
        family.current = idle.key;
        const loggedOut = getStaffLogout(idle.key);
        if (loggedOut) {
          finish(loggedOut.idleLogout, true);
          return;
        }
        if (idle.remainingMs <= 0) {
          finish(true);
          return;
        }
        deadline = Math.max(deadline, Date.now() + idle.remainingMs);
        scheduleDeadline();
        scheduleActivity();
      } catch (error) {
        if (stopped || ending.current) return;
        if (error instanceof AuthApiError && error.status === 401) finish(false, true);
        else if (deadline && Date.now() >= deadline) finish(true, true);
        else {
          window.clearTimeout(retryTimer);
          retryTimer = window.setTimeout(() => void checkStatus(), ACTIVITY_INTERVAL_MS);
        }
      } finally {
        checking = false;
      }
    }

    function scheduleActivity() {
      if (stopped || ending.current || sending || pendingEvent === undefined || !family.current)
        return;
      window.clearTimeout(activityTimer);
      const delay = Math.max(0, lastSent + ACTIVITY_INTERVAL_MS - performance.now());
      activityTimer = window.setTimeout(() => void reportActivity(), delay);
    }

    async function reportActivity() {
      if (stopped || ending.current || pendingEvent === undefined) return;
      if (Date.now() >= deadline) {
        void checkStatus();
        return;
      }
      const eventAt = pendingEvent;
      pendingEvent = undefined;
      if (performance.now() - eventAt > 60_000) return;
      lastSent = performance.now();
      sending = true;
      try {
        const idle = await sendSessionActivity(
          eventAt,
          AbortSignal.any([activityAbort.signal, AbortSignal.timeout(3_000)]),
        );
        if (stopped || ending.current || family.current !== idle.key) return;
        deadline = Math.max(deadline, Date.now() + idle.remainingMs);
        publishSessionSignal({ key: idle.key, deadline });
        scheduleDeadline();
      } catch {
        if (stopped || ending.current) return;
        pendingEvent ??= eventAt;
        void checkStatus();
      } finally {
        sending = false;
        scheduleActivity();
      }
    }

    function onActivity(event: Event) {
      if (!event.isTrusted || document.visibilityState !== 'visible' || ending.current) return;
      const now = performance.now();
      // A scroll event can come from navigation or an application script.
      if (event.type === 'scroll' && now - lastInputAt > 1_000) return;
      if (event.type !== 'scroll') lastInputAt = now;
      pendingEvent = now;
      scheduleActivity();
    }

    let lastInputAt = -Infinity;
    function onStorage(event: StorageEvent) {
      if (event.key !== STAFF_SESSION_SIGNAL && event.key !== STAFF_LOGOUT_SIGNAL) return;
      const signal = parseSessionSignal(event.newValue);
      if (!signal || signal.key !== family.current) return;
      if ('idleLogout' in signal) finish(signal.idleLogout, true);
      else if (signal.deadline > deadline) {
        deadline = signal.deadline;
        scheduleDeadline();
      }
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') void checkStatus();
    }

    function onPageHide(event: PageTransitionEvent) {
      if (event.persisted) document.getElementById('root')?.setAttribute('hidden', '');
    }

    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }

    for (const type of ACTIVITY_EVENTS)
      window.addEventListener(type, onActivity, { capture: true, passive: true });
    window.addEventListener('storage', onStorage);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);
    void checkStatus();

    return () => {
      stopped = true;
      family.current = undefined;
      activityAbort.abort();
      window.clearTimeout(deadlineTimer);
      window.clearTimeout(activityTimer);
      window.clearTimeout(retryTimer);
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, onActivity, true);
      window.removeEventListener(IDLE_TIMEOUT_EVENT, onIdleTimeout);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [endSession, staffId]);

  return blocked && pathname !== '/login' ? null : <Outlet />;
}
