import type { InferSchemaType } from 'mongoose';
import type { AuthSessionModel } from '../identity/identity.model.js';
import { AuthError } from './auth.errors.js';
import type { UserRole } from './auth.types.js';

export const STAFF_IDLE_MS = 600_000;

type Session = InferSchemaType<typeof AuthSessionModel.schema>;

export function isStaff(role: UserRole) {
  return role === 'ADMIN' || role === 'EMPLOYEE';
}

export function idleSessionStatus(session: Session, role: UserRole) {
  if (!isStaff(role)) return undefined;
  const lastActivity = session.lastUsedAt ?? session.createdAt;
  return {
    key: session.familyId,
    remainingMs: Math.max(0, (lastActivity?.getTime() ?? 0) + STAFF_IDLE_MS - Date.now()),
  };
}

export function idleSessionExpired() {
  return new AuthError(
    401,
    'SESSION_IDLE_TIMEOUT',
    'You have been logged out due to inactivity. Please log in again.',
  );
}

export function requireActiveIdleSession(session: Session, role: UserRole) {
  if (idleSessionStatus(session, role)?.remainingMs === 0) throw idleSessionExpired();
}

export function activeIdleFilter(now: Date) {
  const cutoff = new Date(now.getTime() - STAFF_IDLE_MS);
  return {
    $or: [{ lastUsedAt: { $gt: cutoff } }, { lastUsedAt: null, createdAt: { $gt: cutoff } }],
  };
}
