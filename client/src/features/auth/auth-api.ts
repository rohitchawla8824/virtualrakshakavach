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
};
export type IdleSession = { key: string; remainingMs: number };
export const IDLE_TIMEOUT_EVENT = 'vrk:session-idle-timeout';
const IDLE_TIMEOUT_CODE = 'SESSION_IDLE_TIMEOUT';
let csrfToken: string | undefined;
let authRevision = 0;
let staffSessionKey: string | undefined;

function withSessionLock<T>(callback: () => Promise<T>) {
  return navigator.locks?.request('vrk:session', callback) ?? callback();
}

export function clearSessionCredentials() {
  authRevision += 1;
  csrfToken = undefined;
  staffSessionKey = undefined;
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

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const revision = authRevision;
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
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
}

export async function authenticatedApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  const key = staffSessionKey;
  try {
    return await send();
  } catch (error) {
    if (!key || !(error instanceof AuthApiError) || error.code !== 'UNAUTHENTICATED') throw error;
    const { idle } = await getSessionStatus(init.signal ?? undefined);
    if (idle?.key !== key) throw error;
    await getCurrentUser();
    return send();
  }
}

export async function authenticatedApiDownload(path: string): Promise<Blob> {
  await getCurrentUser();
  const response = await fetch(`${apiBaseUrl}${path}`, {
    credentials: 'include',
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
  return response.blob();
}

function csrfHeaders() {
  if (!csrfToken) throw new AuthApiError('Your session needs to be refreshed. Sign in again.', 401);
  return { 'x-csrf-token': csrfToken };
}

export async function signIn(email: string, password: string) {
  const session = await apiRequest<{ user: CurrentUser; csrfToken: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  clearSessionCredentials();
  csrfToken = session.csrfToken;
  return session.user;
}

export async function signInCustomer(customerNumber: string, password: string) {
  const session = await apiRequest<{ user: CurrentUser; csrfToken: string }>(
    '/auth/customer/login',
    {
      method: 'POST',
      body: JSON.stringify({ customerNumber, password }),
    },
  );
  clearSessionCredentials();
  csrfToken = session.csrfToken;
  return session.user;
}

export async function getSessionStatus(signal?: AbortSignal) {
  const revision = authRevision;
  const result = await apiRequest<{ csrfToken: string; idle?: IdleSession }>('/auth/csrf', {
    signal,
    cache: 'no-store',
  });
  if (revision === authRevision) {
    csrfToken = result.csrfToken;
    staffSessionKey = result.idle?.key;
  }
  return result;
}

async function fetchCsrfToken() {
  return (await getSessionStatus()).csrfToken;
}

export function sendSessionActivity(eventAt: number, signal: AbortSignal) {
  return withSessionLock(async () => {
    if (signal.aborted) throw signal.reason;
    async function send() {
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
    if (!signal.aborted && result.csrfToken) csrfToken = result.csrfToken;
    return result.idle;
  });
}

async function refreshSession() {
  const token = await fetchCsrfToken();
  const result = await apiRequest<{ user: CurrentUser; csrfToken: string }>('/auth/refresh', {
    method: 'POST',
    headers: { 'x-csrf-token': token },
  });
  csrfToken = result.csrfToken;
  return result.user;
}

export async function getCurrentUser() {
  const load = async () => (await apiRequest<{ user: CurrentUser }>('/auth/me')).user;
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof AuthApiError) || error.code !== 'UNAUTHENTICATED') throw error;
    return withSessionLock(async () => {
      try {
        return await load();
      } catch (currentError) {
        if (!(currentError instanceof AuthApiError) || currentError.code !== 'UNAUTHENTICATED')
          throw currentError;
        await refreshSession();
        return load();
      }
    });
  }
}

export function signOut({
  signal,
  idleOnly = false,
  key,
}: { signal?: AbortSignal; idleOnly?: boolean; key?: string } = {}) {
  return withSessionLock(async () => {
    if (signal?.aborted) throw signal.reason;
    let idle: IdleSession | undefined;
    try {
      idle = (await getSessionStatus(signal)).idle;
      if (idleOnly && (idle?.remainingMs !== 0 || (key && key !== idle.key))) return undefined;
      await apiRequest<void>('/auth/logout', {
        method: 'POST',
        headers: csrfToken ? csrfHeaders() : {},
        signal,
      });
    } catch (error) {
      if (!(error instanceof AuthApiError) || error.status !== 401) throw error;
    } finally {
      clearSessionCredentials();
    }
    return idle;
  });
}

export async function updatePassword(currentPassword: string, password: string) {
  await authenticatedApiRequest<void>('/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, password }),
  });
  csrfToken = undefined;
}

export async function acceptInvitation(token: string, password: string) {
  const session = await apiRequest<{ user: CurrentUser; csrfToken: string }>(
    '/auth/invitations/accept',
    { method: 'POST', body: JSON.stringify({ token, password }) },
  );
  clearSessionCredentials();
  csrfToken = session.csrfToken;
  return session.user;
}

export async function confirmEmailChange(token: string) {
  const result = await apiRequest<{ message: string }>('/auth/email-change/confirm', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
  csrfToken = undefined;
  return result;
}
