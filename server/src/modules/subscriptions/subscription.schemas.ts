import { z } from 'zod';

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid identifier.');
const date = z.iso.datetime({ offset: true });
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const customPlan = z
  .object({
    name: z.string().trim().min(1).max(160),
    durationMonths: z.number().int().min(1).max(120),
    pricePerCameraPaise: z.number().int().safe().min(0).optional(),
    amountPaise: z.number().int().safe().min(0).optional(),
  })
  .strict()
  .refine(
    (value) => (value.amountPaise === undefined) !== (value.pricePerCameraPaise === undefined),
    'Provide one custom subscription amount.',
  );
export const subscriptionPricingSchema = z.object({
  cameraCount: z.number().int().min(1).max(100000).optional(),
  durationMonths: z.number().int().min(1).max(120).optional(),
  pricePerCameraPaise: z.number().int().safe().min(0).optional(),
  customPlan: customPlan.optional(),
});

export const planIdParamsSchema = z.object({ planId: id });
export const subscriptionIdParamsSchema = z.object({ subscriptionId: id });
export const customerIdParamsSchema = z.object({ customerId: id });
export const planListSchema = pageQuery.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
});
export const subscriptionListSchema = pageQuery.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['UPCOMING', 'ACTIVE', 'EXPIRED', 'CANCELLED']).optional(),
  expiringWithinDays: z.coerce.number().int().min(1).max(365).optional(),
  customerId: id.optional(),
});
export const createPlanSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2_000).optional(),
    duration: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM']),
    customDurationDays: z.number().int().min(1).max(3_650).optional(),
    customDurationMonths: z.number().int().min(1).max(120).optional(),
    pricePaise: z.number().int().safe().min(0),
  })
  .strict()
  .refine(
    (v) =>
      v.duration === 'CUSTOM'
        ? Number(v.customDurationDays !== undefined) +
            Number(v.customDurationMonths !== undefined) ===
          1
        : v.customDurationDays === undefined && v.customDurationMonths === undefined,
    {
      message: 'Provide either custom duration days or months for CUSTOM plans.',
      path: ['customDurationDays'],
    },
  );
export const updatePlanSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(2_000).optional(),
    duration: z.enum(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM']).optional(),
    customDurationDays: z.number().int().min(1).max(3_650).optional(),
    customDurationMonths: z.number().int().min(1).max(120).optional(),
    pricePaise: z.number().int().safe().min(0).optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  })
  .strict();
export const assignSubscriptionSchema = z
  .object({
    customerId: id,
    planId: id.optional(),
    startsAt: date,
    invoiceDueAt: date.optional(),
  })
  .merge(subscriptionPricingSchema)
  .strict()
  .refine(
    (v) => Boolean(v.planId) !== Boolean(v.customPlan),
    'Choose a saved plan or a custom plan.',
  );
export const renewSubscriptionSchema = z
  .object({
    renewalKey: z.string().trim().min(8).max(128),
    planId: id.optional(),
    startsAt: date.optional(),
    invoiceDueAt: date.optional(),
  })
  .merge(subscriptionPricingSchema)
  .strict()
  .refine((v) => !(v.planId && v.customPlan), 'Choose one plan.');
export const relatedSubscriptionQuerySchema = pageQuery;
