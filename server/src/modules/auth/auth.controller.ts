import type { RequestHandler } from 'express';
import { UserModel } from '../identity/identity.model.js';
import { AuthError } from './auth.errors.js';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  accessCookieOptions,
  clearAuthCookies,
  refreshCookieOptions,
} from './auth.cookies.js';
import { createCsrfToken } from './auth.crypto.js';
import { idleSessionStatus } from './auth.idle.js';
import {
  acceptInvitation,
  confirmEmailChange,
  changePassword,
  customerLogin,
  getActiveSession,
  getRefreshSession,
  recordSessionActivity,
  loadPublicUser,
  login,
  requestEmailChange,
  revokeLoginSession,
  rotateRefreshToken,
  setAccountStatus,
} from './auth.service.js';

function setSessionCookies(
  response: Parameters<RequestHandler>[1],
  session: Awaited<ReturnType<typeof login>>,
) {
  response.cookie(ACCESS_COOKIE, session.accessToken, accessCookieOptions);
  response.cookie(REFRESH_COOKIE, session.refreshToken, {
    ...refreshCookieOptions,
    maxAge: session.refreshExpiresAt.getTime() - Date.now(),
  });
}

export const loginController: RequestHandler = async (request, response) => {
  const session = await login(request.body.email, request.body.password, request.get('user-agent'));
  setSessionCookies(response, session);
  response.status(200).json({
    user: { ...session.user, sessionKey: session.sessionKey },
    csrfToken: session.csrfToken,
  });
};

export const customerLoginController: RequestHandler = async (request, response) => {
  const session = await customerLogin(
    request.body.customerNumber,
    request.body.password,
    request.get('user-agent'),
  );
  setSessionCookies(response, session);
  response.status(200).json({
    user: { ...session.user, sessionKey: session.sessionKey },
    csrfToken: session.csrfToken,
  });
};

export const changePasswordController: RequestHandler = async (request, response) => {
  if (!request.auth) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  await changePassword(request.auth.userId, request.body.currentPassword, request.body.password);
  clearAuthCookies(response);
  response.status(204).end();
};

export const refreshController: RequestHandler = async (request, response) => {
  const refreshToken = request.cookies[REFRESH_COOKIE] as string;
  const session = await rotateRefreshToken(refreshToken, request.get('user-agent'));
  setSessionCookies(response, session);
  response.status(200).json({
    user: { ...session.user, sessionKey: session.sessionKey },
    csrfToken: session.csrfToken,
  });
};

export const csrfController: RequestHandler = async (request, response) => {
  const refreshToken = request.cookies[REFRESH_COOKIE] as string | undefined;
  const session = refreshToken
    ? await getRefreshSession(refreshToken)
    : request.auth
      ? await getActiveSession(request.auth.sessionId, request.auth.userId)
      : null;
  if (!session) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  const user = await UserModel.findById(session.userId);
  if (!user || user.status !== 'ACTIVE')
    throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  // Keep CSRF available at idle expiry so the existing logout endpoint can clear cookies.
  response.status(200).json({
    csrfToken: createCsrfToken(session.id),
    idle: idleSessionStatus(session, user.role),
    sessionKey: session.familyId,
  });
};

export const sessionActivityController: RequestHandler = async (request, response) => {
  const refreshToken = request.cookies[REFRESH_COOKIE] as string;
  const idle = await recordSessionActivity(refreshToken, request.body.ageMs);
  const renewed = request.cookies[ACCESS_COOKIE]
    ? undefined
    : await rotateRefreshToken(refreshToken, request.get('user-agent'));
  if (renewed) setSessionCookies(response, renewed);
  response.status(200).json({ idle, csrfToken: renewed?.csrfToken });
};

export const logoutController: RequestHandler = async (request, response) => {
  const shouldClear = await revokeLoginSession({
    refreshToken: request.cookies?.[REFRESH_COOKIE],
    accessToken: request.cookies?.[ACCESS_COOKIE],
    csrfToken: request.get('x-csrf-token'),
    sessionKey: request.body?.sessionKey,
  });
  if (shouldClear) {
    clearAuthCookies(response);
    response.setHeader('Clear-Site-Data', '"cache"');
  }
  response.status(204).end();
};

export const currentUserController: RequestHandler = async (request, response) => {
  const user = await loadPublicUser(request.auth!.userId);
  if (!user) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  response.status(200).json({
    user: { ...user, permissions: request.auth!.permissions, sessionKey: request.auth!.sessionKey },
  });
};

export const requestEmailChangeController: RequestHandler = async (request, response) => {
  const result = await requestEmailChange(
    request.body.userId,
    request.body.email,
    request.auth!.userId,
  );
  response.status(202).json({ result });
};

export const confirmEmailChangeController: RequestHandler = async (request, response) => {
  await confirmEmailChange(request.body.token);
  clearAuthCookies(response);
  response.status(200).json({ message: 'Email address confirmed. Please sign in again.' });
};

export const acceptInvitationController: RequestHandler = async (request, response) => {
  const session = await acceptInvitation(
    request.body.token,
    request.body.password,
    request.get('user-agent'),
  );
  setSessionCookies(response, session);
  response.status(200).json({
    user: { ...session.user, sessionKey: session.sessionKey },
    csrfToken: session.csrfToken,
  });
};

export const setAccountStatusController: RequestHandler = async (request, response) => {
  const user = await setAccountStatus(
    String(request.params.userId),
    request.body.status,
    request.auth!.userId,
  );
  response.status(200).json({ user });
};
