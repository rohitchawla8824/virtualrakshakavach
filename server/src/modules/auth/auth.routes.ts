import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { validateRequest } from '../../middleware/validate-request.js';
import {
  acceptInvitationController,
  changePasswordController,
  confirmEmailChangeController,
  customerLoginController,
  csrfController,
  currentUserController,
  loginController,
  logoutController,
  refreshController,
  sessionActivityController,
  setAccountStatusController,
} from './auth.controller.js';
import {
  authenticateCsrfSource,
  authenticateUser,
  authenticateUserForPasswordChange,
  requireCsrf,
  requireRefreshCsrf,
  requireRole,
} from './auth.middleware.js';
import { passwordSchema } from './auth.schemas.js';
import { z } from 'zod';

const loginSchema = z
  .object({ email: z.string().trim().email().max(254), password: passwordSchema })
  .strict();
const customerLoginSchema = z
  .object({
    customerNumber: z
      .string()
      .trim()
      .regex(/^VRK-?\d{6,}$/i)
      .max(32),
    password: passwordSchema,
  })
  .strict();
const invitationAcceptSchema = z
  .object({ token: z.string().min(32).max(200), password: passwordSchema })
  .strict();
const confirmEmailChangeSchema = z.object({ token: z.string().min(32).max(200) }).strict();
const statusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) }).strict();
const userIdSchema = z.object({ userId: z.string().regex(/^[a-f\d]{24}$/i) });

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: { code: 'LOGIN_RATE_LIMITED', message: 'Too many sign-in attempts. Try again later.' },
  },
});
const oneTimeActionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'ONE_TIME_ACTION_RATE_LIMITED',
      message: 'Too many requests. Try again later.',
    },
  },
});

export const authRouter = Router();
authRouter.use((_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  next();
});
authRouter.post('/login', loginLimiter, validateRequest({ body: loginSchema }), loginController);
authRouter.post(
  '/customer/login',
  loginLimiter,
  validateRequest({ body: customerLoginSchema }),
  customerLoginController,
);
authRouter.post(
  '/change-password',
  authenticateUserForPasswordChange,
  requireCsrf,
  validateRequest({
    body: z
      .object({ currentPassword: z.string().min(1).max(128), password: passwordSchema })
      .strict(),
  }),
  changePasswordController,
);
authRouter.post(
  '/logout',
  validateRequest({
    body: z.object({ sessionKey: z.string().min(1).max(128).optional() }).optional(),
  }),
  logoutController,
);
authRouter.post('/refresh', requireRefreshCsrf, refreshController);
authRouter.post(
  '/activity',
  requireRefreshCsrf,
  validateRequest({ body: z.object({ ageMs: z.number().int().min(0).max(60_000) }).strict() }),
  sessionActivityController,
);
authRouter.get('/csrf', authenticateCsrfSource, csrfController);
authRouter.get('/me', authenticateUserForPasswordChange, currentUserController);
authRouter.post(
  '/email-change/confirm',
  oneTimeActionLimiter,
  validateRequest({ body: confirmEmailChangeSchema }),
  confirmEmailChangeController,
);
authRouter.post(
  '/invitations/accept',
  oneTimeActionLimiter,
  validateRequest({ body: invitationAcceptSchema }),
  acceptInvitationController,
);
authRouter.patch(
  '/users/:userId/status',
  authenticateUser,
  requireCsrf,
  requireRole('ADMIN'),
  validateRequest({ params: userIdSchema, body: statusSchema }),
  setAccountStatusController,
);
