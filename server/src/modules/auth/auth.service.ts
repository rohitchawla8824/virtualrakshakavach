import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  OneTimeTokenModel,
  UserModel,
} from '../identity/identity.model.js';
import { AuditLogModel } from '../operations/operations.model.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AuthError, invalidCredentials } from './auth.errors.js';
import {
  assertAuthConfiguration,
  createCsrfToken,
  createOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  signAccessToken,
  verifyPassword,
  verifyAccessToken,
  verifyCsrfToken,
} from './auth.crypto.js';
import { emailDeliveryConfigured, sendAccountLink } from './auth.mailer.js';
import type { UserRole } from './auth.types.js';
import {
  activeIdleFilter,
  idleSessionStatus,
  isStaff,
  requireActiveIdleSession,
} from './auth.idle.js';

const dummyPasswordHash = bcrypt.hash(randomBytes(32).toString('hex'), env.BCRYPT_ROUNDS);
const DAY_MS = 24 * 60 * 60 * 1000;
// Match the browser's maximum persistent cookie lifetime for customer refresh credentials.
const CUSTOMER_REFRESH_TTL_MS = 400 * DAY_MS;
const EMAIL_CHANGE_TTL_MS = DAY_MS;
const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;

export type PublicUser = {
  id: string;
  email?: string;
  displayName?: string;
  role: UserRole;
  status: string;
  mustChangePassword: boolean;
};
export type IssuedSession = {
  user: PublicUser;
  sessionId: string;
  sessionKey: string;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  refreshExpiresAt: Date;
};

function publicUser(user: {
  id: string;
  email?: string | null;
  role: UserRole;
  status: string;
  mustChangePassword: boolean;
}): PublicUser {
  return {
    id: user.id,
    email: user.email ?? undefined,
    role: user.role,
    status: user.status,
    mustChangePassword: user.mustChangePassword,
  };
}

async function createSession(
  user: { id: string; role: UserRole; email?: string | null },
  familyId: string = randomUUID(),
  familyExpiresAt?: Date | null,
  userAgent?: string,
  lastActivity?: Date,
): Promise<IssuedSession> {
  assertAuthConfiguration();
  const now = new Date();
  const absoluteExpiry =
    user.role === 'CUSTOMER'
      ? null
      : (familyExpiresAt ?? new Date(now.getTime() + env.AUTH_SESSION_MAX_DAYS * DAY_MS));
  const refreshExpiresAt = new Date(
    absoluteExpiry
      ? Math.min(now.getTime() + env.AUTH_REFRESH_TTL_DAYS * DAY_MS, absoluteExpiry.getTime())
      : now.getTime() + CUSTOMER_REFRESH_TTL_MS,
  );
  const refreshToken = createOpaqueToken();
  const session = await AuthSessionModel.create({
    userId: user.id,
    familyId,
    refreshTokenHash: hashOpaqueToken(refreshToken),
    expiresAt: refreshExpiresAt,
    familyExpiresAt: absoluteExpiry,
    userAgent: userAgent?.slice(0, 300),
    lastUsedAt: lastActivity ?? now,
  });
  const accessToken = await signAccessToken(user.id, session.id);
  return {
    user: {
      id: user.id,
      email: user.email ?? undefined,
      role: user.role,
      status: 'ACTIVE',
      mustChangePassword: false,
    },
    sessionId: session.id,
    sessionKey: session.familyId,
    accessToken,
    refreshToken,
    csrfToken: createCsrfToken(session.id),
    refreshExpiresAt,
  };
}

export async function login(email: string, password: string, userAgent?: string) {
  assertAuthConfiguration();
  const user = await UserModel.findOne({ email: email.trim().toLowerCase() }).select(
    '+passwordHash',
  );
  const hash = user?.passwordHash ?? (await dummyPasswordHash);
  const passwordMatches = await verifyPassword(password, hash).catch(() => false);
  if (
    !user ||
    !passwordMatches ||
    user.status !== 'ACTIVE' ||
    !['ADMIN', 'EMPLOYEE'].includes(user.role)
  )
    throw invalidCredentials();
  const session = await createSession(
    { id: user.id, role: user.role as UserRole, email: user.email },
    randomUUID(),
    undefined,
    userAgent,
  );
  await AuditLogModel.create({
    actorUserId: user._id,
    action: 'AUTH_LOGIN',
    entityType: 'User',
    entityId: user._id,
  });
  return { ...session, user: await publicUserWithName(user) };
}

export async function customerLogin(customerNumber: string, password: string, userAgent?: string) {
  assertAuthConfiguration();
  const customer = await CustomerModel.findOne({
    customerNumber: customerNumber.trim().toUpperCase(),
    status: 'ACTIVE',
  })
    .select('userId')
    .lean();
  const user = customer?.userId
    ? await UserModel.findById(customer.userId).select('+passwordHash')
    : null;
  const hash = user?.passwordHash ?? (await dummyPasswordHash);
  const passwordMatches = await verifyPassword(password, hash).catch(() => false);
  if (
    !customer ||
    !user ||
    !passwordMatches ||
    user.status !== 'ACTIVE' ||
    user.role !== 'CUSTOMER'
  )
    throw invalidCredentials();

  const session = await createSession(
    { id: user.id, role: 'CUSTOMER', email: user.email },
    randomUUID(),
    undefined,
    userAgent,
  );
  await AuditLogModel.create({
    actorUserId: user._id,
    action: 'AUTH_LOGIN',
    entityType: 'User',
    entityId: user._id,
  });
  return { ...session, user: await publicUserWithName(user) };
}

async function publicUserWithName(user: {
  id: string;
  email?: string | null;
  role: UserRole;
  status: string;
  mustChangePassword: boolean;
}) {
  const displayName =
    user.role === 'EMPLOYEE'
      ? (await EmployeeModel.findOne({ userId: user.id }).select('displayName').lean())?.displayName
      : user.role === 'CUSTOMER'
        ? (await CustomerModel.findOne({ userId: user.id }).select('displayName').lean())
            ?.displayName
        : undefined;
  return { ...publicUser(user), ...(displayName ? { displayName } : {}) };
}

export async function changePassword(
  userId: string,
  currentPassword: string,
  nextPassword: string,
) {
  assertAuthConfiguration();
  if (currentPassword === nextPassword)
    throw new AuthError(
      400,
      'PASSWORD_UNCHANGED',
      'Choose a new password different from the current one.',
    );
  const user = await UserModel.findById(userId).select('+passwordHash');
  if (!user || !(await verifyPassword(currentPassword, user.passwordHash).catch(() => false)))
    throw new AuthError(400, 'CURRENT_PASSWORD_INVALID', 'The current password is incorrect.');
  user.passwordHash = await hashPassword(nextPassword);
  user.mustChangePassword = false;
  await user.save();
  await AuthSessionModel.updateMany(
    { userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  await AuditLogModel.create({
    actorUserId: user._id,
    action: `${user.role}_PASSWORD_CHANGED`,
    entityType: 'User',
    entityId: user._id,
  });
}

export async function rotateRefreshToken(refreshToken: string, userAgent?: string) {
  assertAuthConfiguration();
  const refreshTokenHash = hashOpaqueToken(refreshToken);
  const session = await AuthSessionModel.findOne({ refreshTokenHash }).select('+refreshTokenHash');
  if (!session)
    throw new AuthError(401, 'INVALID_SESSION', 'Your session has expired. Please sign in again.');
  if (session.revokedAt) {
    if (session.replacedBySessionId) {
      await AuthSessionModel.updateMany(
        { familyId: session.familyId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );
    }
    throw new AuthError(401, 'INVALID_SESSION', 'Your session has expired. Please sign in again.');
  }

  const now = new Date();
  if (session.expiresAt <= now || (session.familyExpiresAt && session.familyExpiresAt <= now)) {
    await AuthSessionModel.updateOne(
      { _id: session._id, revokedAt: null },
      { $set: { revokedAt: now } },
    );
    throw new AuthError(401, 'INVALID_SESSION', 'Your session has expired. Please sign in again.');
  }
  const user = await UserModel.findById(session.userId);
  if (!user || user.status !== 'ACTIVE') {
    await AuthSessionModel.updateMany(
      { familyId: session.familyId, revokedAt: null },
      { $set: { revokedAt: now } },
    );
    throw new AuthError(401, 'INVALID_SESSION', 'Your session has expired. Please sign in again.');
  }

  const staff = isStaff(user.role);
  requireActiveIdleSession(session, user.role);
  const next = await createSession(
    { id: user.id, role: user.role as UserRole, email: user.email },
    session.familyId,
    session.familyExpiresAt,
    userAgent,
    staff ? (session.lastUsedAt ?? session.createdAt) : undefined,
  );
  const rotationTime = new Date();
  const rotated = await AuthSessionModel.findOneAndUpdate(
    {
      _id: session._id,
      revokedAt: null,
      expiresAt: { $gt: rotationTime },
      ...(staff
        ? { familyExpiresAt: { $gt: rotationTime }, ...activeIdleFilter(rotationTime) }
        : activeSessionFamilyFilter(rotationTime)),
    },
    {
      $set: {
        revokedAt: rotationTime,
        replacedBySessionId: next.sessionId,
        ...(!staff && {
          expiresAt: new Date(
            Math.min(
              session.expiresAt.getTime(),
              rotationTime.getTime() + env.AUTH_REFRESH_TTL_DAYS * DAY_MS,
            ),
          ),
        }),
      },
    },
    { returnDocument: 'before' },
  );
  if (!rotated) {
    await AuthSessionModel.updateOne(
      { refreshTokenHash: hashOpaqueToken(next.refreshToken) },
      { $set: { revokedAt: now } },
    );
    await AuthSessionModel.updateMany(
      { familyId: session.familyId, revokedAt: null },
      { $set: { revokedAt: now } },
    );
    requireActiveIdleSession(session, user.role);
    throw new AuthError(401, 'INVALID_SESSION', 'Your session has expired. Please sign in again.');
  }
  // Carry activity recorded on the previous token while rotation was in flight.
  if (staff)
    await AuthSessionModel.updateOne(
      { _id: next.sessionId, revokedAt: null },
      { $max: { lastUsedAt: rotated.lastUsedAt ?? rotated.createdAt } },
    );
  return next;
}

export async function revokeLoginSession({
  refreshToken,
  accessToken,
  csrfToken,
  sessionKey,
}: {
  refreshToken?: string;
  accessToken?: string;
  csrfToken?: string;
  sessionKey?: string;
}) {
  let session = refreshToken
    ? await AuthSessionModel.findOne({ refreshTokenHash: hashOpaqueToken(refreshToken) })
    : null;
  if (!session && accessToken) {
    const claims = await verifyAccessToken(accessToken).catch(() => null);
    if (claims)
      session = await AuthSessionModel.findOne({ _id: claims.sessionId, userId: claims.userId });
  }
  if (!session) return true;
  // An older tab may still be completing logout when another account has signed in.
  if (sessionKey && sessionKey !== session.familyId) return false;
  const now = new Date();
  if (
    !session.replacedBySessionId &&
    (session.revokedAt || session.expiresAt <= now ||
      (session.familyExpiresAt && session.familyExpiresAt <= now))
  )
    return true;
  if (!verifyCsrfToken(session.id, csrfToken))
    throw new AuthError(
      403,
      'CSRF_INVALID',
      'The request could not be verified. Try signing out again.',
    );
  await AuthSessionModel.updateMany(
    { familyId: session.familyId, revokedAt: null },
    { $set: { revokedAt: now } },
  );
  return true;
}

export async function recordSessionActivity(refreshToken: string, ageMs: number) {
  const session = await getRefreshSession(refreshToken);
  if (!session) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  const user = await UserModel.findById(session.userId);
  if (!user || user.status !== 'ACTIVE')
    throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  if (!isStaff(user.role))
    throw new AuthError(403, 'FORBIDDEN', 'This action is available to staff only.');

  const now = new Date();
  const updated = await AuthSessionModel.findOneAndUpdate(
    {
      _id: session._id,
      revokedAt: null,
      expiresAt: { $gt: now },
      familyExpiresAt: { $gt: now },
      ...activeIdleFilter(now),
    },
    { $max: { lastUsedAt: new Date(now.getTime() - ageMs) } },
    { returnDocument: 'after' },
  );
  if (!updated) {
    requireActiveIdleSession(session, user.role);
    throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  }
  return idleSessionStatus(updated, user.role);
}

export function activeSessionFamilyFilter(now: Date) {
  return { $or: [{ familyExpiresAt: { $gt: now } }, { familyExpiresAt: { $type: 'null' as const } }] };
}

export function getRefreshSession(refreshToken: string) {
  const now = new Date();
  return AuthSessionModel.findOne({
    refreshTokenHash: hashOpaqueToken(refreshToken),
    revokedAt: null,
    expiresAt: { $gt: now },
    ...activeSessionFamilyFilter(now),
  });
}

export async function getActiveSession(sessionId: string, userId: string) {
  const now = new Date();
  return AuthSessionModel.findOne({
    _id: sessionId,
    userId,
    revokedAt: null,
    expiresAt: { $gt: now },
    ...activeSessionFamilyFilter(now),
  });
}

export async function loadPublicUser(userId: string) {
  const user = await UserModel.findById(userId);
  if (!user || user.status !== 'ACTIVE') return null;
  return publicUserWithName(user);
}

export async function createCustomerInvitation(userId: string, email?: string) {
  const token = createOpaqueToken();
  await OneTimeTokenModel.create({
    userId,
    tokenHash: hashOpaqueToken(token),
    purpose: 'INVITATION',
    expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
  });
  const activationUrl = new URL('/invite/accept', env.FRONTEND_URL);
  activationUrl.searchParams.set('token', token);

  if (email && emailDeliveryConfigured()) {
    try {
      await sendAccountLink(email, 'account activation', token);
      return { delivery: 'EMAIL' as const };
    } catch (error) {
      logger.warn(
        { errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Customer activation email delivery failed; secure staff handoff is required.',
      );
    }
  }
  return { delivery: 'STAFF_HANDOFF' as const, activationUrl: activationUrl.toString() };
}

export async function requestEmailChange(
  userId: string,
  targetEmailInput: string,
  actorUserId: string,
) {
  const targetEmail = targetEmailInput.trim().toLowerCase();
  const user = await UserModel.findById(userId);
  if (!user || user.status !== 'ACTIVE')
    throw new AuthError(404, 'CUSTOMER_NOT_FOUND', 'The customer account was not found.');
  const customer = await CustomerModel.findOne({ userId: user._id }).select('_id');
  if (!customer)
    throw new AuthError(404, 'CUSTOMER_NOT_FOUND', 'The customer account was not found.');
  if (user.email === targetEmail) return { status: 'UNCHANGED' as const };
  if (await UserModel.exists({ email: targetEmail }))
    throw new AuthError(409, 'EMAIL_IN_USE', 'That email address is already linked to an account.');
  if (!emailDeliveryConfigured())
    throw new AuthError(503, 'EMAIL_NOT_CONFIGURED', 'Account email delivery is not configured.');

  const token = createOpaqueToken();
  await OneTimeTokenModel.updateMany(
    { userId: user._id, purpose: 'EMAIL_CHANGE', consumedAt: null },
    { $set: { consumedAt: new Date() } },
  );
  await OneTimeTokenModel.create({
    userId: user._id,
    tokenHash: hashOpaqueToken(token),
    purpose: 'EMAIL_CHANGE',
    targetEmail,
    expiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
  });
  try {
    await sendAccountLink(targetEmail, 'email change', token);
  } catch {
    await OneTimeTokenModel.updateOne(
      { tokenHash: hashOpaqueToken(token), purpose: 'EMAIL_CHANGE', consumedAt: null },
      { $set: { consumedAt: new Date() } },
    );
    throw new AuthError(503, 'EMAIL_DELIVERY_FAILED', 'The confirmation email could not be sent.');
  }
  await AuditLogModel.create({
    actorUserId,
    action: 'CUSTOMER_EMAIL_CHANGE_REQUESTED',
    entityType: 'Customer',
    entityId: customer._id,
    metadata: { confirmationExpiresInHours: 24 },
  });
  return { status: 'CONFIRMATION_SENT' as const };
}

export async function confirmEmailChange(token: string) {
  const tokenHash = hashOpaqueToken(token);
  const now = new Date();
  const pending = await OneTimeTokenModel.findOne({
    tokenHash,
    purpose: 'EMAIL_CHANGE',
    consumedAt: null,
    expiresAt: { $gt: now },
  });
  if (!pending?.targetEmail)
    throw new AuthError(
      400,
      'INVALID_EMAIL_CHANGE',
      'This email confirmation link is invalid or expired.',
    );

  const targetEmail = pending.targetEmail.trim().toLowerCase();
  if (await UserModel.exists({ email: targetEmail, _id: { $ne: pending.userId } }))
    throw new AuthError(409, 'EMAIL_IN_USE', 'That email address is already linked to an account.');

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const consumed = await OneTimeTokenModel.findOneAndUpdate(
        { _id: pending._id, consumedAt: null, expiresAt: { $gt: now } },
        { $set: { consumedAt: now } },
        { new: false, session },
      );
      if (!consumed)
        throw new AuthError(
          400,
          'INVALID_EMAIL_CHANGE',
          'This email confirmation link is invalid or expired.',
        );
      const updatedUser = await UserModel.findOneAndUpdate(
        { _id: pending.userId, status: 'ACTIVE' },
        { $set: { email: targetEmail } },
        { returnDocument: 'after', session },
      );
      if (!updatedUser)
        throw new AuthError(
          400,
          'INVALID_EMAIL_CHANGE',
          'This email confirmation link is invalid or expired.',
        );
      await CustomerModel.updateOne(
        { userId: pending.userId },
        { $set: { email: targetEmail } },
        { session },
      );
      await AuthSessionModel.updateMany(
        { userId: pending.userId, revokedAt: null },
        { $set: { revokedAt: now } },
        { session },
      );
      const customer = await CustomerModel.findOne({ userId: pending.userId })
        .select('_id')
        .session(session);
      if (!customer)
        throw new AuthError(
          400,
          'INVALID_EMAIL_CHANGE',
          'This email confirmation link is invalid or expired.',
        );
      await AuditLogModel.create(
        [
          {
            actorUserId: pending.userId,
            action: 'CUSTOMER_EMAIL_CHANGED',
            entityType: 'Customer',
            entityId: customer._id,
          },
        ],
        { session },
      );
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000)
      throw new AuthError(
        409,
        'EMAIL_IN_USE',
        'That email address is already linked to an account.',
      );
    throw error;
  } finally {
    await session.endSession();
  }
}

export async function acceptInvitation(token: string, password: string, userAgent?: string) {
  assertAuthConfiguration();
  const now = new Date();
  const consumed = await OneTimeTokenModel.findOneAndUpdate(
    {
      tokenHash: hashOpaqueToken(token),
      purpose: 'INVITATION',
      consumedAt: null,
      expiresAt: { $gt: now },
    },
    { $set: { consumedAt: now } },
    { new: false },
  );
  if (!consumed)
    throw new AuthError(400, 'INVALID_INVITATION', 'This invitation link is invalid or expired.');
  const passwordHash = await hashPassword(password);
  const user = await UserModel.findOneAndUpdate(
    { _id: consumed.userId, role: 'CUSTOMER', status: 'INVITED' },
    { $set: { passwordHash, status: 'ACTIVE', mustChangePassword: false } },
    { returnDocument: 'after' },
  );
  if (!user)
    throw new AuthError(400, 'INVALID_INVITATION', 'This invitation link is invalid or expired.');
  await AuditLogModel.create({
    actorUserId: user._id,
    action: 'AUTH_INVITATION_ACCEPTED',
    entityType: 'User',
    entityId: user._id,
  });
  const session = await createSession(
    { id: user.id, role: user.role as UserRole, email: user.email },
    randomUUID(),
    undefined,
    userAgent,
  );
  return { ...session, user: await publicUserWithName(user) };
}

export async function setAccountStatus(
  userId: string,
  status: 'ACTIVE' | 'SUSPENDED',
  actorUserId: string,
) {
  const existingUser = await UserModel.findById(userId);
  if (!existingUser)
    throw new AuthError(404, 'USER_NOT_FOUND', 'The requested account was not found.');
  if (existingUser.status === 'INVITED' && status === 'ACTIVE') {
    throw new AuthError(
      409,
      'INVITATION_PENDING',
      'The account must be activated through its invitation link.',
    );
  }
  const user = await UserModel.findByIdAndUpdate(
    userId,
    { $set: { status } },
    { returnDocument: 'after' },
  );
  if (!user) throw new AuthError(404, 'USER_NOT_FOUND', 'The requested account was not found.');
  if (status === 'SUSPENDED')
    await AuthSessionModel.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  let entityType = 'User';
  let entityId = user._id;
  if (user.role === 'EMPLOYEE') {
    const employee = await EmployeeModel.findOneAndUpdate(
      { userId: user._id },
      { $set: { status: status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE' } },
      { returnDocument: 'after' },
    );
    if (employee) {
      entityType = 'Employee';
      entityId = employee._id;
    }
  } else if (user.role === 'CUSTOMER') {
    const customer = await CustomerModel.findOneAndUpdate(
      { userId: user._id },
      { $set: { status: status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE' } },
      { returnDocument: 'after' },
    );
    if (customer) {
      entityType = 'Customer';
      entityId = customer._id;
    }
  }
  await AuditLogModel.create({
    actorUserId,
    action: status === 'ACTIVE' ? 'ACCOUNT_ACTIVATED' : 'ACCOUNT_DEACTIVATED',
    entityType,
    entityId,
    metadata: {
      changes: {
        accountStatus: { to: status },
        profileStatus: { to: status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE' },
      },
    },
  });
  return publicUser(user);
}

export async function verifyRawPassword(password: string, passwordHash: string) {
  try {
    return await verifyPassword(password, passwordHash);
  } catch {
    return false;
  }
}
