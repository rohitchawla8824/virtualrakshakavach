import { z } from 'zod';

const id = z.string().regex(/^[a-f\d]{24}$/i);
const page = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const invoiceListSchema = page
  .extend({
    customerId: id.optional(),
    status: z.enum(['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID', 'OVERDUE']).optional(),
    paymentStatus: z.enum(['UNPAID', 'PARTIALLY_PAID', 'PAID']).optional(),
    q: z.string().trim().max(100).optional(),
    view: z.literal('consolidated').optional(),
    tab: z.enum(['ALL', 'PAID', 'UNPAID', 'VOID']).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((value) => !value.from || !value.to || new Date(value.to) >= new Date(value.from), {
    message: 'End date cannot be before start date.',
    path: ['to'],
  });
export const paymentListSchema = page.extend({
  view: z.literal('collections').optional(),
  customerId: id.optional(),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'REVERSED']).optional(),
});
export const collectionListSchema = page
  .extend({
    period: z.enum(['all', 'today', 'month', 'custom']).default('all'),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine(
    ({ period, from, to }) => period === 'custom' ? Boolean(from && to && from <= to) : !from && !to,
    { message: 'Choose a valid start and end date for a custom range.', path: ['to'] },
  );
const invoiceLineSchema = z
  .object({
    productId: id,
    quantity: z.number().int().min(1).max(10_000),
    unitPricePaise: z.number().int().safe().min(0).optional(),
    discountPaise: z.number().int().safe().min(0).default(0),
    description: z.string().trim().max(2_000).optional(),
    taxConfigurationId: id.optional(),
  })
  .strict();
const invoiceFields = {
  customerGstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/)
    .optional(),
  customerState: z.string().trim().min(1).max(64).optional(),
  customerStateCode: z
    .string()
    .regex(/^\d{2}$/)
    .optional(),
  customerId: id,
  issuedAt: z.iso.datetime({ offset: true }).optional(),
  dueAt: z.iso.datetime({ offset: true }),
  lines: z.array(invoiceLineSchema).min(1).max(100),
  discountPaise: z.number().int().safe().min(0).default(0),
  taxConfigurationId: id.optional(),
  billingAddress: z.string().trim().max(1_000).optional(),
  notes: z.string().trim().max(2_000).optional(),
  paymentTerms: z.string().trim().max(1_000).optional(),
  paymentInstructions: z.string().trim().max(1_000).optional(),
};
export const createInvoiceSchema = z
  .object({ ...invoiceFields, action: z.enum(['DRAFT', 'ISSUE']).default('ISSUE') })
  .strict()
  .extend({
    installationChargePaise: z.number().int().safe().min(0).optional(),
  })
  .refine((value) => !value.issuedAt || new Date(value.dueAt) >= new Date(value.issuedAt), {
    message: 'Due date cannot be before invoice date.',
    path: ['dueAt'],
  });
export const updateDraftInvoiceSchema = z
  .object({
    customerId: id.optional(),
    issuedAt: z.iso.datetime({ offset: true }).optional(),
    dueAt: z.iso.datetime({ offset: true }).optional(),
    lines: z.array(invoiceLineSchema).min(1).max(100).optional(),
    discountPaise: z.number().int().safe().min(0).optional(),
    taxConfigurationId: id.optional(),
    billingAddress: z.string().trim().max(1_000).optional(),
    notes: z.string().trim().max(2_000).optional(),
    paymentTerms: z.string().trim().max(1_000).optional(),
    paymentInstructions: z.string().trim().max(1_000).optional(),
  })
  .strict();
export const invoiceVoidSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export const recordPaymentSchema = z
  .object({
    customerId: id,
    subscriptionStatementId: id.optional(),
    amountPaise: z.number().int().safe().min(1),
    method: z.enum(['CASH', 'BANK_TRANSFER']),
    status: z.enum(['SUCCEEDED', 'FAILED']).default('SUCCEEDED'),
    idempotencyKey: z.string().trim().min(8).max(128),
    reference: z.string().trim().max(120).optional(),
    receivedAt: z.iso.datetime({ offset: true }).optional(),
    allocations: z
      .array(z.object({ invoiceId: id, amountPaise: z.number().int().safe().min(1) }).strict())
      .max(100)
      .optional(),
  })
  .strict();
const multipartPaise = z
  .string()
  .regex(/^[1-9]\d{0,15}$/)
  .transform(Number)
  .pipe(z.number().int().safe().min(1));
export const paymentSubmissionSchema = z
  .object({
    invoiceId: z.string().regex(/^(?:sub-)?[a-f\d]{24}$/i),
    amountPaise: multipartPaise,
    transactionReference: z
      .string()
      .trim()
      .min(6)
      .max(80)
      .regex(/^[A-Za-z0-9][A-Za-z0-9./_-]*$/),
    receivedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export const paymentSubmissionListSchema = z.object({
  status: z.enum(['PENDING_VERIFICATION', 'APPROVED', 'REJECTED']).optional(),
});
export const paymentSubmissionIdSchema = z.object({ submissionId: id });
export const paymentSubmissionDecisionSchema = z
  .object({
    approve: z.boolean(),
    verifiedAmountPaise: z.number().int().safe().min(1).optional(),
    allocations: z.array(z.object({ invoiceId: id, amountPaise: z.number().int().safe().min(1) }).strict()).min(1).max(100).optional(),
    note: z.string().trim().min(3).max(500),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.approve && value.verifiedAmountPaise === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['verifiedAmountPaise'],
        message: 'Enter the amount verified by staff.',
      });
    }
    if (!value.approve && (value.verifiedAmountPaise !== undefined || value.allocations !== undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['verifiedAmountPaise'],
        message: 'A verified amount is only used when approving a payment.',
      });
    }
  });
export const refundSchema = z
  .object({
    paymentId: id,
    invoiceId: id.optional(),
    amountPaise: z.number().int().safe().min(1),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export const refundIdSchema = z.object({ refundId: id });
export const taxConfigurationSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    rateBps: z.number().int().min(0).max(10_000),
    mode: z.enum(['EXCLUSIVE', 'INCLUSIVE']),
    active: z.boolean().default(true),
  })
  .strict();
export const taxIdSchema = z.object({ taxConfigurationId: id });
