import { z } from 'zod';
import { subscriptionPricingSchema } from '../subscriptions/subscription.schemas.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const phone = z.string().trim().max(32).optional();

export const customerIdParamsSchema = z.object({ customerId: objectId }).strict();
export const referrerQuerySchema = z.object({ q: z.string().trim().max(100).default('') }).strict();
export const cancelReferralSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export const correctReferrerSchema = cancelReferralSchema.extend({ referrerId: objectId });
export const customerRecordParamsSchema = z
  .object({ customerId: objectId, kind: z.enum(['subscriptions', 'invoices', 'payments']) })
  .strict();
export const customerOwnRecordParamsSchema = z
  .object({ kind: z.enum(['subscriptions', 'invoices', 'payments']) })
  .strict();
export const customerListQuerySchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
export const relatedListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
export const createCustomerSchema = z
  .object({
    displayName: z.string().trim().min(1).max(160),
    shopName: z.string().trim().max(160).optional(),
    shopAddress: z.string().trim().max(1_000).optional(),
    email: z.union([z.string().trim().email().max(254), z.literal('')]).optional(),
    phone,
    password: z
      .string()
      .min(6, 'Password must be between 6 and 12 characters.')
      .max(12, 'Password must be between 6 and 12 characters.')
      .optional(),
    subscriptionPlanId: objectId.optional(),
    referredByCustomerId: objectId.optional(),
    cameraCount: z.number().int().safe().min(1).max(100000).optional(),
    subscriptionStartsAt: z.iso.datetime({ offset: true }),
    installationChargePaise: z.number().int().safe().min(0).optional(),
    assignedEmployeeIds: z.array(objectId).max(50).optional(),
    primaryEmployeeId: objectId.optional(),
  })
  .merge(subscriptionPricingSchema.omit({ cameraCount: true }))
  .strict()
  .refine(
    (v) => Boolean(v.referredByCustomerId) ||
      (Boolean(v.subscriptionPlanId) !== Boolean(v.customPlan) && v.cameraCount !== undefined),
    'Choose a saved or custom plan and enter a camera count.',
  )
  .refine(
    (v) => !v.referredByCustomerId || [
      v.subscriptionPlanId, v.customPlan, v.durationMonths, v.pricePerCameraPaise, v.cameraCount,
    ].every((setting) => setting === undefined),
    'For the referral plan, only the subscription start date can be set.',
  );
export const updateCustomerSchema = z
  .object({
    cameraCount: z.number().int().safe().min(1).max(100000).optional(),
    displayName: z.string().trim().min(1).max(160).optional(),
    shopName: z.union([z.string().trim().max(160), z.null()]).optional(),
    shopAddress: z.union([z.string().trim().max(1_000), z.null()]).optional(),
    email: z.union([z.string().trim().email().max(254), z.null()]).optional(),
    phone: z.union([z.string().trim().max(32), z.null()]).optional(),
    installationChargePaise: z.number().int().safe().min(0).optional(),
    assignedEmployeeIds: z.array(objectId).max(50).optional(),
    primaryEmployeeId: z.union([objectId, z.null()]).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one editable field is required.');
export const emailChangeSchema = z.object({ email: z.string().trim().email().max(254) }).strict();
export const customerStatusSchema = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }).strict();
export const customerPasswordResetSchema = z
  .object({
    password: z
      .string()
      .min(6, 'Password must be between 6 and 12 characters.')
      .max(12, 'Password must be between 6 and 12 characters.'),
  })
  .strict();
export const emailChangeConfirmSchema = z.object({ token: z.string().min(32).max(200) }).strict();
