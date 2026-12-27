import { customerPaymentInvoices, customerPaymentInvoicePdf } from './payment-invoices.js';
import { Router, type RequestHandler } from 'express';
import multer, { MulterError } from 'multer';
import { AuthError } from '../auth/auth.errors.js';
import { validateRequest } from '../../middleware/validate-request.js';
import { authenticateUser, requireCsrf } from '../auth/auth.middleware.js';
import {
  createPaymentSubmissionController,
  billingOverviewController,
  createInvoiceController,
  createRefundController,
  customerLedgerController,
  decidePaymentSubmissionController,
  decideRefundController,
  getInvoiceController,
  getSubscriptionStatementController,
  subscriptionStatementPdfController,
  listPaymentSubmissionsController,
  issueInvoiceController,
  invoicePdfController,
  listTaxConfigurationsController,
  listRefundsController,
  listInvoicesController,
  listPaymentsController,
  listCollectionOverviewController,
  getPaymentController,
  paymentSubmissionProofController,
  receiptPdfController,
  recordPaymentController,
  taxConfigurationController,
  voidInvoiceController,
  reissueSubscriptionInvoiceController,
} from './finance.controller.js';
import {
  createInvoiceSchema,
  invoiceListSchema,
  paymentListSchema,
  collectionListSchema,
  recordPaymentSchema,
  refundIdSchema,
  refundSchema,
  taxConfigurationSchema,
  invoiceVoidSchema,
  paymentSubmissionDecisionSchema,
  paymentSubmissionIdSchema,
  paymentSubmissionListSchema,
  paymentSubmissionSchema,
} from './finance.schemas.js';
import { z } from 'zod';
const id = z.object({ invoiceId: z.string().regex(/^[a-f\d]{24}$/i) });
const payId = z.object({ paymentId: z.string().regex(/^[a-f\d]{24}$/i) });
const customerId = z.object({ customerId: z.string().regex(/^[a-f\d]{24}$/i) });
const decision = z.object({ approve: z.boolean() }).strict();
const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 4, fieldSize: 16 * 1024, parts: 5 },
  fileFilter(_request, file, callback) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      callback(
        new AuthError(
          400,
          'INVALID_PAYMENT_PROOF',
          'Upload a JPEG, PNG, or WebP payment screenshot.',
        ),
      );
      return;
    }
    callback(null, true);
  },
}).single('proof');
const parsePaymentProof: RequestHandler = (request, response, next) => {
  proofUpload(request, response, (error) => {
    if (error instanceof MulterError) {
      next(
        new AuthError(
          error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
          error.code === 'LIMIT_FILE_SIZE' ? 'PAYMENT_PROOF_TOO_LARGE' : 'INVALID_UPLOAD',
          error.code === 'LIMIT_FILE_SIZE'
            ? 'Payment screenshot must not exceed 2 MB.'
            : 'Payment screenshot upload is invalid.',
        ),
      );
      return;
    }
    next(error);
  });
};
export const invoiceRouter = Router();
invoiceRouter.use(authenticateUser);
invoiceRouter.get('/overview', billingOverviewController);
invoiceRouter.get('/received', customerPaymentInvoices);
invoiceRouter.get('/received/:paymentId/:balanceId/pdf', customerPaymentInvoicePdf);
invoiceRouter.get('/statements/:invoiceId', validateRequest({ params: id }), getSubscriptionStatementController);
invoiceRouter.get('/statements/:invoiceId/pdf', validateRequest({ params: id }), subscriptionStatementPdfController);
invoiceRouter.get('/', validateRequest({ query: invoiceListSchema }), listInvoicesController);
invoiceRouter.post(
  '/',
  requireCsrf,
  validateRequest({ body: createInvoiceSchema }),
  createInvoiceController,
);
invoiceRouter.get('/:invoiceId', validateRequest({ params: id }), getInvoiceController);
invoiceRouter.post(
  '/:invoiceId/issue',
  requireCsrf,
  validateRequest({ params: id }),
  issueInvoiceController,
);
invoiceRouter.post(
  '/:invoiceId/void',
  requireCsrf,
  validateRequest({ params: id, body: invoiceVoidSchema }),
  voidInvoiceController,
);
invoiceRouter.post('/:invoiceId/reissue', requireCsrf, validateRequest({ params: id }), reissueSubscriptionInvoiceController);
invoiceRouter.get('/:invoiceId/pdf', validateRequest({ params: id }), invoicePdfController);
export const paymentRouter = Router();
paymentRouter.use(authenticateUser);
paymentRouter.get(
  '/collection-overview',
  validateRequest({ query: collectionListSchema }),
  listCollectionOverviewController,
);
paymentRouter.get('/', validateRequest({ query: paymentListSchema }), listPaymentsController);
paymentRouter.post(
  '/',
  requireCsrf,
  validateRequest({ body: recordPaymentSchema }),
  recordPaymentController,
);
paymentRouter.get(
  '/submissions',
  validateRequest({ query: paymentSubmissionListSchema }),
  listPaymentSubmissionsController,
);
paymentRouter.post(
  '/submissions',
  requireCsrf,
  parsePaymentProof,
  validateRequest({ body: paymentSubmissionSchema }),
  createPaymentSubmissionController,
);
paymentRouter.patch(
  '/submissions/:submissionId/decision',
  requireCsrf,
  validateRequest({
    params: paymentSubmissionIdSchema,
    body: paymentSubmissionDecisionSchema,
  }),
  decidePaymentSubmissionController,
);
paymentRouter.get(
  '/submissions/:submissionId/proof',
  validateRequest({ params: paymentSubmissionIdSchema }),
  paymentSubmissionProofController,
);
paymentRouter.get('/:paymentId', validateRequest({ params: payId }), getPaymentController);
paymentRouter.get(
  '/:paymentId/receipt.pdf',
  validateRequest({ params: payId }),
  receiptPdfController,
);
export const ledgerRouter = Router();
ledgerRouter.use(authenticateUser);
ledgerRouter.get('/:customerId', validateRequest({ params: customerId }), customerLedgerController);
export const refundRouter = Router();
refundRouter.use(authenticateUser);
refundRouter.get('/', listRefundsController);
refundRouter.post(
  '/',
  requireCsrf,
  validateRequest({ body: refundSchema }),
  createRefundController,
);
refundRouter.patch(
  '/:refundId/decision',
  requireCsrf,
  validateRequest({ params: refundIdSchema, body: decision }),
  decideRefundController,
);
export const taxRouter = Router();
taxRouter.use(authenticateUser);
taxRouter.get('/', listTaxConfigurationsController);
taxRouter.post(
  '/',
  requireCsrf,
  validateRequest({ body: taxConfigurationSchema }),
  taxConfigurationController,
);
