import { readLogoutSignal, rememberLogout } from './logout-signal';

const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || '/api/v1';

export type AccountRole = 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER';
export type CurrentUser = {
  id: string;
  email?: string;
  displayName?: string;
  role: AccountRole;
  status: string;
  mustChangePassword: boolean;
  permissions?: string[];
  sessionKey?: string;
};
export type IdleSession = { key: string; remainingMs: number };
export const IDLE_TIMEOUT_EVENT = 'vrk:session-idle-timeout';
const IDLE_TIMEOUT_CODE = 'SESSION_IDLE_TIMEOUT';
let csrfToken: string | undefined;
let authRevision = 0;
let staffSessionKey: string | undefined;
let sessionKey: string | undefined;
let sessionRole: AccountRole | undefined;
let logoutRequest: Promise<boolean> | undefined;

function withSessionLock<T>(callback: () => Promise<T>) {
  return navigator.locks?.request('vrk:session', callback) ?? callback();
}

export function clearSessionCredentials() {
  authRevision += 1;
  csrfToken = undefined;
  staffSessionKey = undefined;
  sessionKey = undefined;
  sessionRole = undefined;
}

export class AuthApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string | number,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'AuthApiError';
  }
}

async function withApiTimeout<T>(
  timeoutMs: number,
  callerSignal: AbortSignal | null | undefined,
  send: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  try {
    return await send(signal);
  } catch (error) {
    if (timeout.aborted && signal.reason === timeout.reason) {
      throw new AuthApiError('The server took too long to respond.', 504, 'API_TIMEOUT');
    }
    throw error;
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const revision = authRevision;
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  return withApiTimeout(65_000, init.signal, async (signal) => {
    const response = await fetch(`${apiBaseUrl}${path}`, {
      cache: 'no-store',
      ...init,
      signal,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init.body && !isFormData ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as {
        error?: { message?: string; code?: string | number; requestId?: string };
      } | null;
      if (revision === authRevision && payload?.error?.code === IDLE_TIMEOUT_CODE)
        window.dispatchEvent(new Event(IDLE_TIMEOUT_EVENT));
      throw new AuthApiError(
        payload?.error?.message ?? 'Request failed. Please try again.',
        response.status,
        payload?.error?.code,
        payload?.error?.requestId ?? response.headers.get('x-request-id') ?? undefined,
      );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  });
}

export async function authenticatedApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const revision = authRevision;
  ensureSession(revision, sessionKey);
  const method = (init.method ?? 'GET').toUpperCase();
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(method);
  const send = async () => {
    if (readOnly) return apiRequest<T>(path, init);
    if (!csrfToken) await fetchCsrfToken();
    try {
      return await apiRequest<T>(path, { ...init, headers: { ...init.headers, ...csrfHeaders() } });
    } catch (error) {
      if (!(error instanceof AuthApiError) || error.code !== 'CSRF_INVALID') throw error;
      await fetchCsrfToken();
      return apiRequest<T>(path, { ...init, headers: { ...init.headers, ...csrfHeaders() } });
    }
  };
  const isCustomer = sessionRole === 'CUSTOMER';
  const key = isCustomer ? sessionKey : staffSessionKey;
  try {
    const result = await send();
    ensureSession(revision, sessionKey);
    return result;
  } catch (error) {
    ensureSession(revision, sessionKey);
    if (!key || !(error instanceof AuthApiError) || error.code !== 'UNAUTHENTICATED') throw error;
    const status = await getSessionStatus(init.signal ?? undefined);
    if ((isCustomer ? status.sessionKey : status.idle?.key) !== key) throw error;
    const user = await getCurrentUser();
    if (user.sessionKey !== key) throw error;
    ensureSession(revision, key);
    const result = await send();
    ensureSession(revision, sessionKey);
    return result;
  }
}

export async function authenticatedApiDownload(path: string): Promise<Blob> {
  const revision = authRevision;
  await getCurrentUser();
  ensureSession(revision, sessionKey);
  return withApiTimeout(90_000, undefined, async (signal) => {
    const response = await fetch(`${apiBaseUrl}${path}`, {
      credentials: 'include',
      signal,
      cache: 'no-store',
      headers: { Accept: 'text/csv' },
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as {
        error?: { message?: string; code?: string | number };
      } | null;
      throw new AuthApiError(
        payload?.error?.message ?? 'Download failed. Please try again.',
        response.status,
        payload?.error?.code,
      );
    }
    const blob = await response.blob();
    ensureSession(revision, sessionKey);
    return blob;
  });
}

function csrfHeaders() {
  if (!csrfToken) throw new AuthApiError('Your session needs to be refreshed. Sign in again.', 401);
  return { 'x-csrf-token': csrfToken };
}

function initializeSession(session: { user: CurrentUser; csrfToken: string }) {
  clearSessionCredentials();
  csrfToken = session.csrfToken;
  sessionKey = session.user.sessionKey;
  sessionRole = session.user.role;
  return session.user;
}

export function signIn(email: string, password: string) {
  return withSessionLock(async () =>
    initializeSession(
      await apiRequest<{ user: CurrentUser; csrfToken: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }),
    ),
  );
}

export function signInCustomer(customerNumber: string, password: string) {
  return withSessionLock(async () =>
    initializeSession(
      await apiRequest<{ user: CurrentUser; csrfToken: string }>('/auth/customer/login', {
        method: 'POST',
        body: JSON.stringify({ customerNumber, password }),
      }),
    ),
  );
}

function ensureSession(revision: number, key?: string) {
  if (revision !== authRevision || (key && readLogoutSignal()?.key === key))
    throw new AuthApiError('Please sign in to continue.', 401, 'SESSION_SIGNED_OUT');
}

function readSessionStatus(signal?: AbortSignal) {
  return apiRequest<{ csrfToken: string; sessionKey?: string; idle?: IdleSession }>('/auth/csrf', {
    signal,
  });
}

export async function getSessionStatus(signal?: AbortSignal) {
  const revision = authRevision;
  const result = await readSessionStatus(signal);
  ensureSession(revision, result.sessionKey);
  csrfToken = result.csrfToken;
  sessionKey = result.sessionKey;
  staffSessionKey = result.idle?.key;
  return result;
}

async function fetchCsrfToken() {
  return (await getSessionStatus()).csrfToken;
}

export function sendSessionActivity(eventAt: number, signal: AbortSignal) {
  return withSessionLock(async () => {
    if (signal.aborted) throw signal.reason;
    const revision = authRevision;
    async function send() {
      ensureSession(revision, sessionKey);
      return apiRequest<{ idle: IdleSession; csrfToken?: string }>('/auth/activity', {
        method: 'POST',
        headers: csrfHeaders(),
        body: JSON.stringify({ ageMs: Math.min(60_000, Math.floor(performance.now() - eventAt)) }),
        signal,
      });
    }
    if (!csrfToken) await getSessionStatus(signal);
    const result = await send().catch(async (error: unknown) => {
      if (!(error instanceof AuthApiError) || error.code !== 'CSRF_INVALID') throw error;
      await getSessionStatus(signal);
      return send();
    });
    ensureSession(revision, result.idle.key);
    if (!signal.aborted && result.csrfToken) csrfToken = result.csrfToken;
    return result.idle;
  });
}

async function refreshSession(revision: number) {
  const token = await fetchCsrfToken();
  ensureSession(revision, sessionKey);
  const result = await apiRequest<{ user: CurrentUser; csrfToken: string }>('/auth/refresh', {
    method: 'POST',
    headers: { 'x-csrf-token': token },
  });
  ensureSession(revision, result.user.sessionKey);
  csrfToken = result.csrfToken;
}

export async function getCurrentUser() {
  const revision = authRevision;
  const load = async () => {
    const { user } = await apiRequest<{ user: CurrentUser }>('/auth/me');
    ensureSession(revision, user.sessionKey);
    sessionKey = user.sessionKey;
    sessionRole = user.role;
    return user;
  };
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof AuthApiError) || error.code !== 'UNAUTHENTICATED') throw error;
    return withSessionLock(async () => {
      ensureSession(revision, sessionKey);
      try {
        return await load();
      } catch (currentError) {
        if (!(currentError instanceof AuthApiError) || currentError.code !== 'UNAUTHENTICATED')
          throw currentError;
        await refreshSession(revision);
        return load();
      }
    });
  }
}

export function signOut({
  key,
  idleOnly = false,
}: { key?: string; idleOnly?: boolean } = {}): Promise<boolean> {
  if (logoutRequest)
    return idleOnly ? logoutRequest : logoutRequest.then((ended) => ended || signOut({ key }));
  const savedCsrf = key === sessionKey ? csrfToken : undefined;
  logoutRequest = withSessionLock(async () => {
    const marker = readLogoutSignal();
    if (key && marker?.key === key && !marker.pending) return true;
    const signal = AbortSignal.timeout(8_000);
    const send = (token?: string) =>
      apiRequest<void>('/auth/logout', {
        method: 'POST',
        body: key ? JSON.stringify({ sessionKey: key }) : undefined,
        headers: token ? { 'x-csrf-token': token } : {},
        keepalive: true,
        signal,
      });
    let needsStatus = idleOnly || !savedCsrf;
    if (!needsStatus) {
      try {
        await send(savedCsrf);
      } catch (error) {
        if (!(error instanceof AuthApiError) || error.code !== 'CSRF_INVALID') throw error;
        needsStatus = true;
      }
    }
    if (needsStatus) {
      const status = await readSessionStatus(signal).catch((error: unknown) => {
        if (error instanceof AuthApiError && error.status === 401) return undefined;
        throw error;
      });
      const differentSession = status && key && status.sessionKey !== key;
      if (!differentSession) {
        if (status && idleOnly && status.idle?.remainingMs !== 0) return false;
        await send(status?.csrfToken);
      }
    }
    const current = readLogoutSignal();
    if (key && current?.key === key) rememberLogout({ ...current, pending: false }, true);
    return true;
  }).finally(() => {
    logoutRequest = undefined;
  });
  return logoutRequest;
}

export async function updatePassword(currentPassword: string, password: string) {
  await authenticatedApiRequest<void>('/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, password }),
  });
  csrfToken = undefined;
}

export function acceptInvitation(token: string, password: string) {
  return withSessionLock(async () =>
    initializeSession(
      await apiRequest<{ user: CurrentUser; csrfToken: string }>('/auth/invitations/accept', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      }),
    ),
  );
}

export async function confirmEmailChange(token: string) {
  const result = await apiRequest<{ message: string }>('/auth/email-change/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  csrfToken = undefined;
  return result;
}
