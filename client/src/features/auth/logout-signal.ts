export const LOGOUT_SIGNAL = 'vrk:session-logout';

type LogoutSignal = { key: string; idleLogout: boolean; pending: boolean };
let latest: LogoutSignal | undefined;

export function parseLogoutSignal(value: unknown): LogoutSignal | undefined {
  if (!value || typeof value !== 'object') return;
  if (
    'key' in value &&
    typeof value.key === 'string' &&
    'idleLogout' in value &&
    typeof value.idleLogout === 'boolean' &&
    'pending' in value &&
    typeof value.pending === 'boolean'
  )
    return { key: value.key, idleLogout: value.idleLogout, pending: value.pending };
}

export function readLogoutSignal() {
  try {
    return parseLogoutSignal(JSON.parse(localStorage.getItem(LOGOUT_SIGNAL) ?? 'null')) ?? latest;
  } catch {
    return latest;
  }
}

export function rememberLogout(signal: LogoutSignal, publish = false) {
  latest = signal;
  if (!publish) return;
  try {
    localStorage.setItem(LOGOUT_SIGNAL, JSON.stringify(signal));
  } catch {
    // BroadcastChannel still delivers the update if storage is unavailable.
  }
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(LOGOUT_SIGNAL);
    channel.postMessage(signal);
    channel.close();
  }
}
