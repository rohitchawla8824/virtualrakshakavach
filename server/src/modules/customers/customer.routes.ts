import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { validateRequest } from '../../middleware/validate-request.js';
import {
  activateExistingCustomerAccountController,
  archiveCustomerController,
  unarchiveCustomerController,
  permanentlyDeleteCustomerController,
  setCustomerStatusController,
  resetCustomerPasswordController,
  createCustomerController,
  cancelReferralController,
  correctReferrerController,
  listReferrersController,
  getCustomerController,
  getOwnCustomerController,
  listCustomerRecordsController,
  listOwnCustomerRecordsController,
  listCustomersController,
  requestCustomerEmailChangeController,
  requestOwnEmailChangeController,
  updateCustomerController,
} from './customer.controller.js';
import {
  createCustomerSchema,
  cancelReferralSchema,
  correctReferrerSchema,
  referrerQuerySchema,
  customerIdParamsSchema,
  customerOwnRecordParamsSchema,
  customerListQuerySchema,
  customerRecordParamsSchema,
  customerStatusSchema,
  customerPasswordResetSchema,
  emailChangeSchema,
  relatedListQuerySchema,
  updateCustomerSchema,
} from './customer.schemas.js';
import { authenticateUser, requireCsrf, requireRole } from '../auth/auth.middleware.js';

export const customerRouter = Router();
customerRouter.use(authenticateUser);
const emailChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});

customerRouter.get(
  '/',
  validateRequest({ query: customerListQuerySchema }),
  listCustomersController,
);
customerRouter.post(
  '/',
  requireCsrf,
  validateRequest({ body: createCustomerSchema }),
  createCustomerController,
);
customerRouter.get('/referrers', validateRequest({ query: referrerQuerySchema }), listReferrersController);
customerRouter.post(
  '/:customerId/referral/cancel',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema, body: cancelReferralSchema }),
  cancelReferralController,
);
customerRouter.patch(
  '/:customerId/referral',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema, body: correctReferrerSchema }),
  correctReferrerController,
);
customerRouter.patch(
  '/:customerId/status',
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema, body: customerStatusSchema }),
  setCustomerStatusController,
);
customerRouter.post(
  '/:customerId/password-reset',
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema, body: customerPasswordResetSchema }),
  resetCustomerPasswordController,
);
customerRouter.post(
  '/:customerId/activation',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema, body: customerPasswordResetSchema }),
  activateExistingCustomerAccountController,
);

customerRouter.get('/me', getOwnCustomerController);
customerRouter.get(
  '/me/:kind',
  validateRequest({ params: customerOwnRecordParamsSchema, query: relatedListQuerySchema }),
  listOwnCustomerRecordsController,
);
customerRouter.post(
  '/me/email-change',
  emailChangeLimiter,
  requireCsrf,
  validateRequest({ body: emailChangeSchema }),
  requestOwnEmailChangeController,
);

customerRouter.post(
  '/:customerId/email-change',
  emailChangeLimiter,
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema }),
  validateRequest({ body: emailChangeSchema }),
  requestCustomerEmailChangeController,
);
customerRouter.get(
  '/:customerId/:kind',
  validateRequest({ params: customerRecordParamsSchema, query: relatedListQuerySchema }),
  listCustomerRecordsController,
);
customerRouter.get(
  '/:customerId',
  validateRequest({ params: customerIdParamsSchema }),
  getCustomerController,
);
customerRouter.patch(
  '/:customerId',
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema, body: updateCustomerSchema }),
  updateCustomerController,
);
customerRouter.post(
  '/:customerId/unarchive',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema }),
  unarchiveCustomerController,
);
customerRouter.delete(
  '/:customerId/permanent',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema }),
  permanentlyDeleteCustomerController,
);
customerRouter.delete(
  '/:customerId',
  requireRole('ADMIN'),
  requireCsrf,
  validateRequest({ params: customerIdParamsSchema }),
  archiveCustomerController,
);
