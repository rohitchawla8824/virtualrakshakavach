import { Router } from 'express';
import { authenticateUser } from '../auth/auth.middleware.js';
import { myNotificationsController } from './notification.controller.js';

export const notificationRouter = Router();
notificationRouter.use(authenticateUser);
notificationRouter.get('/', myNotificationsController);
