import mongoose from 'mongoose';
import type { z } from 'zod';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { createCustomerSchema } from '../customers/customer.schemas.js';
import { createCustomer, referralPhoneKey } from '../customers/customer.service.js';
import { CustomerModel, UserModel } from '../identity/identity.model.js';
import { SubscriptionModel } from '../subscriptions/subscription.model.js';
import { Enquiry } from './enquiry.service.js';
import { enquiryScope, requireEnquiryPermission } from './enquiry.permissions.js';
import { EnquiryNotice } from './enquiry.notifications.js';

export { createCustomerSchema };

export async function convertEnquiry(
  auth: AuthContext,
  id: string,
  input: z.infer<typeof createCustomerSchema>,
) {
  requireEnquiryPermission(auth, 'enquiries:convert');
  if (
    auth.role === 'EMPLOYEE' &&
    !['customers:create', 'subscriptions:assign'].every((grant) => auth.permissions.includes(grant))
  ) {
    throw new AuthError(
      403,
      'ENQUIRY_FORBIDDEN',
      'Customer creation and subscription assignment permissions are required.',
    );
  }
  const filter = { ...enquiryScope(auth), enquiryId: id, archivedAt: null };
  const item = await Enquiry.findOne(filter).lean();
  if (!item) throw new AuthError(404, 'ENQUIRY_NOT_FOUND', 'Enquiry not found.');
  if (item.convertedCustomerId) return { customerId: item.convertedCustomerId };
  const now = new Date();
  const existingSource = await CustomerModel.findOne({ sourceEnquiryId: id })
    .select('customerNumber')
    .lean();
  if (existingSource && (await SubscriptionModel.exists({ customerId: existingSource._id }))) {
    return finalize(existingSource.customerNumber!);
  }
  if (!(await Enquiry.exists({ ...filter, status: { $ne: 'Closed' } }))) {
    throw new AuthError(409, 'ENQUIRY_CLOSED', 'Reopen this enquiry before converting it.');
  }
  const locked = await Enquiry.findOneAndUpdate(
    { ...filter, convertedCustomerId: null, conversionStartedAt: null },
    { $set: { conversionStartedAt: now } },
  );
  if (!locked)
    throw new AuthError(409, 'CONVERSION_PENDING', 'A conversion is already in progress.');
  let customerId: string;
  try {
    const submittedPhone = referralPhoneKey(input.phone || item.mobileNumber);
    const phonePatterns = [...new Set([submittedPhone, referralPhoneKey(item.mobileNumber)])].map(
      (number) => new RegExp(`^\\D*(?:(?:9\\D*1|0)\\D*)?${number.split('').join('\\D*')}\\D*$`),
    );
    const email = input.email?.trim().toLowerCase() || undefined;
    const emails = [
      ...new Set(
        [item.email?.toLowerCase(), email].filter((value): value is string => Boolean(value)),
      ),
    ];
    if (
      (await CustomerModel.exists({
        $or: [
          { phone: { $in: phonePatterns } },
          ...(emails.length ? [{ email: { $in: emails } }] : []),
        ],
      })) ||
      (emails.length && (await UserModel.exists({ email: { $in: emails } })))
    ) {
      throw new AuthError(
        409,
        'CUSTOMER_EXISTS',
        'A customer or account already uses this phone number or email.',
      );
    }
    const result = await createCustomer(
      { ...input, phone: input.phone || item.mobileNumber },
      auth,
      {
        sourceEnquiryId: id,
        enquiryConversionPhone: referralPhoneKey(item.mobileNumber),
        ...(email ? { enquiryConversionEmail: email } : {}),
      },
    );
    customerId = result.customerId;
  } catch (error) {
    await Enquiry.updateOne(
      { enquiryId: id, conversionStartedAt: now },
      { $unset: { conversionStartedAt: 1 } },
    );
    if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) {
      throw new AuthError(
        409,
        'CUSTOMER_EXISTS',
        'A customer already uses this phone number or email.',
      );
    }
    throw error;
  }
  return finalize(customerId);

  async function finalize(createdId: string) {
    await mongoose.connection.transaction(async (session) => {
      const updated = await Enquiry.updateOne(
        { enquiryId: id, convertedCustomerId: null },
        {
          $set: { convertedCustomerId: createdId, status: 'Converted to Customer' },
          $unset: { conversionStartedAt: 1 },
          $inc: { revision: 1 },
          $push: {
            activityHistory: {
              action: 'Converted to customer',
              previous: item?.status,
              next: createdId,
              performedBy: auth.userId,
              performedAt: now,
            },
          },
        },
        { session },
      );
      if (updated.modifiedCount)
        await EnquiryNotice.deleteMany({
          enquiryId: id,
          kind: { $in: ['Follow-up due', 'Site visit due'] },
          readAt: null,
        }).session(session);
    });
    return { customerId: createdId };
  }
}
