import type { Request, RequestHandler } from 'express';
import { AuthError } from '../auth/auth.errors.js';
import { listMyNotifications } from './notification.service.js';

function auth(request: Request) {
  if (!request.auth) throw new AuthError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  return request.auth;
}

export const myNotificationsController: RequestHandler = async (request, response) => {
  const items = await listMyNotifications(auth(request));
  response.json({
    items: items.map(({ _id, ...item }) => ({ ...item, id: String(_id) })),
  });
};
