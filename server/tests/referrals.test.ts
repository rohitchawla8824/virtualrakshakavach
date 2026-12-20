import mongoose, { Types, type ClientSession } from 'mongoose';
import { expect, it, vi } from 'vitest';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { PlanModel } from '../src/modules/catalogue/catalogue.model.js';
import {
  cancelCustomerReferral,
  correctCustomerReferrer,
  createCustomer,
  listEligibleReferrers,
  referralPhoneKey,
} from '../src/modules/customers/customer.service.js';
import { createCustomerSchema, updateCustomerSchema } from '../src/modules/customers/customer.schemas.js';
import { CustomerCounterModel, CustomerModel, DeletedCustomerReferralModel } from '../src/modules/identity/identity.model.js';
import { InvoiceModel, PaymentModel } from '../src/modules/finance/finance.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import { getReport } from '../src/modules/reports/report.service.js';
import { SubscriptionEventModel, SubscriptionModel } from '../src/modules/subscriptions/subscription.model.js';
import { billDueReferralPeriods } from '../src/modules/subscriptions/subscription.service.js';

const admin: AuthContext = { userId: String(new Types.ObjectId()), role: 'ADMIN', permissions: [], sessionId: 'test' };
const employee: AuthContext = {
  ...admin, role: 'EMPLOYEE', employeeId: String(new Types.ObjectId()), permissions: ['subscriptions:assign'],
};

function query<T>(value: T) {
  const chain = {
    session: () => chain, select: () => chain, sort: () => chain, limit: () => chain,
    skip: () => chain, lean: async () => value,
    then: (resolve: (result: T) => unknown) => Promise.resolve(value).then(resolve),
  };
  return chain as never;
}

function stubTransaction() {
  const session = {} as ClientSession;
  vi.spyOn(mongoose.connection, 'transaction').mockImplementation((operation) =>
    operation(session),
  );
  return session;
}

const onboarding = {
  displayName: 'Synthetic Shop',
  phone: '+91 00000-00001',
  referredByCustomerId: String(new Types.ObjectId()),
  subscriptionStartsAt: '2099-01-31T06:30:00Z',
  installationChargePaise: 50000,
};

function initialCustomerMocks(referrerPhone = '0000000002', existing = false) {
  const customer = new CustomerModel({
    customerNumber: 'VRK-000003', displayName: 'SYNTHETIC SHOP', installationChargePaise: 0,
  });
  const session = stubTransaction();
  vi.spyOn(CustomerCounterModel, 'updateOne').mockResolvedValue({} as never);
  vi.spyOn(CustomerCounterModel, 'findOneAndUpdate').mockResolvedValue({ value: 3 } as never);
  vi.spyOn(CustomerModel, 'findOne').mockReturnValue(query({
    _id: new Types.ObjectId(onboarding.referredByCustomerId), customerNumber: 'VRK-000001',
    displayName: 'SYNTHETIC REFERRER', phone: referrerPhone,
  }));
  vi.spyOn(CustomerModel, 'exists').mockReturnValue(query(existing ? { _id: customer._id } : null));
  vi.spyOn(DeletedCustomerReferralModel, 'exists').mockReturnValue(query(null));
  const create = vi.spyOn(CustomerModel, 'create').mockResolvedValue([customer] as never);
  const update = vi.spyOn(CustomerModel, 'updateOne').mockResolvedValue({} as never);
  return { customer, session, create, update };
}

it('bills the new customer normally and queues two free months for the existing referrer', async () => {
  const { customer, session, create, update } = initialCustomerMocks();
  const audit = vi.spyOn(AuditLogModel, 'create');
  // Exercise Mongoose's real Model.create session handling without writing to MongoDB.
  const saveAudit = vi.spyOn(AuditLogModel.prototype, '$save').mockImplementation(async function (
    this: InstanceType<typeof AuditLogModel>,
  ) {
    await this.validate();
    return this;
  });
  const planId = new Types.ObjectId();
  const referrerId = new Types.ObjectId(onboarding.referredByCustomerId);
  const existingPeriod = new SubscriptionModel({
    customerId: referrerId, planId, planNameSnapshot: 'Bronze',
    cameraCount: 4, pricePerCameraPaise: 300000, durationMonths: 1, amountPaise: 1200000,
    startsAt: new Date('2098-12-31T06:30:00Z'),
    endsAt: new Date('2099-01-31T06:30:00Z'), status: 'ACTIVE',
  });
  const anotherRecipient = new Types.ObjectId();
  vi.spyOn(PlanModel, 'findOne').mockReturnValue(query({ _id: planId, duration: 'MONTHLY', name: 'Bronze', pricePaise: 300000 }));
  vi.spyOn(CustomerModel, 'findById').mockReturnValue(query(customer));
  vi.spyOn(CustomerModel, 'exists').mockReturnValueOnce(query(null)).mockReturnValueOnce(query({ _id: referrerId }));
  vi.spyOn(CustomerModel, 'find').mockReturnValue(query([{ _id: customer._id }]));
  vi.spyOn(DeletedCustomerReferralModel, 'find').mockReturnValue(query([{ _id: anotherRecipient, deletedAt: new Date() }]));
  const updateDeletedReferral = vi.spyOn(DeletedCustomerReferralModel, 'updateOne').mockResolvedValue({} as never);
  vi.spyOn(SubscriptionModel, 'exists').mockReturnValue(query(null));
  vi.spyOn(SubscriptionModel, 'findOne').mockReturnValueOnce(query(existingPeriod))
    .mockReturnValueOnce(query(null)).mockReturnValueOnce(query(null));
  const subscriptions = vi.spyOn(SubscriptionModel, 'create').mockImplementation((docs) =>
    Promise.resolve((docs as unknown as object[]).map((doc) => {
      const record = new SubscriptionModel(doc);
      vi.spyOn(record, 'save').mockResolvedValue(record);
      return record;
    })) as never,
  );
  vi.spyOn(SubscriptionEventModel, 'create').mockResolvedValue([] as never);
  const invoices = vi.spyOn(InvoiceModel, 'create').mockResolvedValue([] as never);
  vi.spyOn(InvoiceModel, 'exists').mockReturnValue(query(null));
  const payments = vi.spyOn(PaymentModel, 'create');

  await expect(createCustomer({ ...onboarding, subscriptionPlanId: String(planId), cameraCount: 2 }, admin))
    .resolves.toMatchObject({ customerId: 'VRK-000003' });
  expect(create).toHaveBeenCalledWith([expect.objectContaining({ installationChargePaise: 0, cameraCount: 2 })], { session });
  expect(invoices).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
    customerId: customer._id, totalPaise: 600000,
  })], { session });
  expect(subscriptions).toHaveBeenNthCalledWith(2, [expect.objectContaining({
    customerId: referrerId, cameraCount: 4, planNameSnapshot: 'Bronze',
    startsAt: new Date('2099-01-31T18:30:00Z'), endsAt: new Date('2099-02-28T18:30:00Z'),
    amountPaise: 0, complimentary: true, referralRewardFor: customer._id,
  })], { session });
  expect(subscriptions).toHaveBeenNthCalledWith(3, [expect.objectContaining({
    customerId: referrerId, referralRewardFor: anotherRecipient,
    startsAt: new Date('2099-02-28T18:30:00Z'), endsAt: new Date('2099-03-31T18:30:00Z'),
    amountPaise: 0,
  })], { session });
  expect(updateDeletedReferral).toHaveBeenCalledWith({ _id: anotherRecipient }, {
    $set: expect.objectContaining({ 'referral.complimentarySubscriptionId': expect.any(Types.ObjectId) }),
  }, { session });
  expect(subscriptions).toHaveBeenNthCalledWith(4, [expect.objectContaining({
    customerId: referrerId, amountPaise: 1200000, referralBillingPending: true,
    startsAt: new Date('2099-03-31T18:30:00Z'), referrerResume: true,
  })], { session });
  expect(update).toHaveBeenCalledWith({ _id: customer._id }, { $set: { referral: expect.objectContaining({
    rewardRecipient: 'REFERRER', referrerNumber: 'VRK-000001', sponsoredInstallationPaise: 50000,
  }) } }, { session });
  expect(audit).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ actorUserId: admin.userId, action: 'CUSTOMER_REFERRAL_APPLIED' }),
  ]), { session, ordered: true });
  expect(saveAudit).toHaveBeenCalledTimes(2);
  expect(payments).not.toHaveBeenCalled();
  expect(existingPeriod.endsAt).toEqual(new Date('2099-01-31T06:30:00Z'));
});

it('requires normal plan and camera pricing inputs for a referred customer', () => {
  expect(createCustomerSchema.safeParse(onboarding).success).toBe(false);
  expect(createCustomerSchema.safeParse({
    ...onboarding, subscriptionPlanId: String(new Types.ObjectId()), cameraCount: 2,
  }).success).toBe(true);
});

it('blocks a repeat referral after the original customer profile was permanently deleted', async () => {
  const { create } = initialCustomerMocks();
  vi.spyOn(DeletedCustomerReferralModel, 'exists').mockReturnValue(query({ _id: new Types.ObjectId() }));
  await expect(createCustomer(onboarding, admin)).rejects.toMatchObject({ code: 'REFERRAL_IDENTITY_EXISTS' });
  expect(create).not.toHaveBeenCalled();
});

it('includes preserved referrals in reports without a link to the deleted profile', async () => {
  const appliedAt = new Date('2026-12-01T10:00:00Z');
  const aggregate = vi.spyOn(CustomerModel, 'aggregate').mockResolvedValue([{
    customers: [{
      _id: new Types.ObjectId(), customerNumber: 'VRK-000003', deletedAt: new Date(),
      referral: { customerName: 'Synthetic customer', referrerName: 'Synthetic referrer',
        referrerNumber: 'VRK-000001', appliedAt, rewardRecipient: 'REFERRER',
        installationWaived: true, sponsoredInstallationPaise: 50000, valuePaise: 0 },
    }],
    count: [{ total: 1 }], companyCosts: [{ totalPaise: '50000' }],
  }]);
  const report = await getReport('referrals', { from: '2026-12-01', to: '2026-12-31',
    period: 'daily', page: 1, limit: 10 }, admin);
  expect(aggregate).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ $unionWith: expect.objectContaining({ coll: DeletedCustomerReferralModel.collection.name }) }),
  ]));
  expect(report).toMatchObject({
    items: [{ customerId: 'VRK-000003' }],
    summary: { totalReferredCustomers: 1, companyBorneInstallationPaise: '50000' },
  });
  expect(report.items[0]).not.toHaveProperty('id');
});

it.each([
  ['0000000001', false, 'SELF_REFERRAL'],
  ['0000000002', true, 'REFERRAL_IDENTITY_EXISTS'],
] as const)('rejects an ineligible claim before creating a profile (%s, %s)', async (phone, existing, code) => {
  const { create } = initialCustomerMocks(phone, existing);
  await expect(createCustomer(onboarding, admin)).rejects.toMatchObject({ code });
  expect(create).not.toHaveBeenCalled();
});

it('enforces employee permissions and blocks adding a referral to an existing profile', async () => {
  await expect(createCustomer(onboarding, employee)).rejects.toMatchObject({ statusCode: 403 });
  await expect(listEligibleReferrers('', employee)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(cancelCustomerReferral(onboarding.referredByCustomerId, 'Test', employee)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(correctCustomerReferrer(onboarding.referredByCustomerId, String(new Types.ObjectId()), 'Test', employee))
    .rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(correctCustomerReferrer(onboarding.referredByCustomerId, onboarding.referredByCustomerId, 'Test', admin))
    .rejects.toMatchObject({ code: 'SELF_REFERRAL' });
  await expect(getReport('referrals', { period: 'daily', page: 1, limit: 10 }, {
    ...employee, permissions: ['finance:read'],
  })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(updateCustomerSchema.safeParse({ referredByCustomerId: onboarding.referredByCustomerId }).success).toBe(false);
});

it.each([false, true])('resumes billing at saved camera pricing exactly once (referrer: %s)', async (referrerResume) => {
  const session = stubTransaction();
  vi.spyOn(CustomerModel, 'distinct').mockResolvedValue([] as never);
  vi.spyOn(DeletedCustomerReferralModel, 'distinct').mockResolvedValue([] as never);
  const freeId = new Types.ObjectId();
  const customerId = new Types.ObjectId();
  const startsAt = new Date('2099-02-28T06:30:00Z');
  const paid = new SubscriptionModel({
    customerId, startsAt, endsAt: new Date('2099-03-28T06:30:00Z'), status: 'UPCOMING',
    previousSubscriptionId: freeId, amountPaise: 600000, pricePerCameraPaise: 300000,
    planNameSnapshot: 'Bronze', durationMonths: 1, cameraCount: 2, referralBillingPending: true,
    referrerResume,
  });
  vi.spyOn(paid, 'save').mockResolvedValue(paid);
  const dueQuery = vi.spyOn(SubscriptionModel, 'find').mockReturnValue(query([{ _id: paid._id, customerId, referrerResume }]));
  vi.spyOn(SubscriptionModel, 'findOne').mockImplementation(() =>
    query(paid.referralBillingPending ? paid : null),
  );
  vi.spyOn(CustomerModel, 'findOne').mockReturnValue(query({
    _id: customerId, displayName: 'SYNTHETIC SHOP', ...(referrerResume ? {} : { referral: { startsAt, installationWaived: true } }),
  }));
  const updateCustomer = vi.spyOn(CustomerModel, 'updateOne').mockResolvedValue({} as never);
  vi.spyOn(SubscriptionModel, 'updateOne').mockResolvedValue({} as never);
  vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
  const invoice = vi.spyOn(InvoiceModel, 'create').mockResolvedValue([] as never);
  vi.spyOn(InvoiceModel, 'exists').mockReturnValue(query(null));

  await billDueReferralPeriods(startsAt);
  await billDueReferralPeriods(startsAt);
  expect(dueQuery).toHaveBeenCalledWith({ referralBillingPending: true, startsAt: { $lte: startsAt } });
  expect(invoice).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
    customerId, totalPaise: 600000, status: 'ISSUED', serviceStartsAt: startsAt,
    lines: [expect.objectContaining({ quantity: 2, unitPricePaise: 300000 }), ...(referrerResume ? [] : [
      expect.objectContaining({ nameSnapshot: 'Installation Charges', chargeType: 'INSTALLATION_CHARGE', lineTotalPaise: 0 }),
    ])],
  })], { session });
  expect(paid.referralBillingPending).toBe(false);
  if (referrerResume) {
    expect(updateCustomer).toHaveBeenCalledWith({ _id: customerId }, { $inc: { referralScheduleVersion: 1 } }, { session });
    expect(updateCustomer).not.toHaveBeenCalledWith({ _id: customerId }, { $set: { 'referral.billedAt': startsAt } }, { session });
  }
});

it('allows Admin to cancel a scheduled benefit with its history and standard plan preserved', async () => {
  const session = stubTransaction();
  const startsAt = new Date('2099-01-31T06:30:00Z');
  const customerId = new Types.ObjectId();
  const freeId = new Types.ObjectId();
  const paid = new SubscriptionModel({
    customerId, previousSubscriptionId: freeId, amountPaise: 600000,
    startsAt: new Date('2099-02-28T06:30:00Z'), endsAt: new Date('2099-03-28T06:30:00Z'),
    durationMonths: 1, referralBillingPending: true,
  });
  vi.spyOn(paid, 'save').mockResolvedValue(paid);
  vi.spyOn(CustomerModel, 'findById').mockReturnValue(query({
    _id: customerId, referral: {
      startsAt, endsAt: paid.startsAt, sponsoredInstallationPaise: 50000,
    },
  }));
  vi.spyOn(SubscriptionModel, 'findOne').mockReturnValue(query(paid));
  const updateSubscription = vi.spyOn(SubscriptionModel, 'updateOne').mockResolvedValue({} as never);
  const updateCustomer = vi.spyOn(CustomerModel, 'updateOne').mockResolvedValue({} as never);
  vi.spyOn(SubscriptionEventModel, 'create').mockResolvedValue([] as never);
  vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);

  await cancelCustomerReferral(String(customerId), 'Synthetic cancellation', admin);
  expect(paid).toMatchObject({ startsAt, amountPaise: 600000, referralBillingPending: true });
  expect(updateSubscription).toHaveBeenCalledWith(
    { _id: freeId, complimentary: true }, { $set: { status: 'CANCELLED' } }, { session },
  );
  expect(updateCustomer).toHaveBeenCalledWith({ _id: customerId }, {
    $set: expect.objectContaining({ 'referral.cancelledAt': expect.any(Date),
      'referral.installationWaived': false, installationChargePaise: 50000 }),
  }, { session });
});

it('normalizes phone numbers to the same referral identity', () => {
  expect(referralPhoneKey('+91 (00000) 00001')).toBe(referralPhoneKey('0000000001'));
});
