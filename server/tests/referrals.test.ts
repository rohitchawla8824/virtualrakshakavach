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
import { CustomerCounterModel, CustomerModel } from '../src/modules/identity/identity.model.js';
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
  const create = vi.spyOn(CustomerModel, 'create').mockResolvedValue([customer] as never);
  const update = vi.spyOn(CustomerModel, 'updateOne').mockResolvedValue({} as never);
  const audit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
  return { customer, session, create, update, audit };
}

it('assigns only the fixed free month at onboarding and waives installation', async () => {
  const { customer, session, create, update, audit } = initialCustomerMocks();
  const planLookup = vi.spyOn(PlanModel, 'findOne');
  const subscriptions = vi.spyOn(SubscriptionModel, 'create').mockImplementation((docs) =>
    Promise.resolve((docs as unknown as object[]).map((doc) => new SubscriptionModel(doc))) as never,
  );
  vi.spyOn(SubscriptionEventModel, 'create').mockResolvedValue([] as never);
  const invoices = vi.spyOn(InvoiceModel, 'create');
  const payments = vi.spyOn(PaymentModel, 'create');

  await expect(createCustomer(onboarding, admin)).resolves.toMatchObject({ customerId: 'VRK-000003' });
  expect(create).toHaveBeenCalledWith([expect.objectContaining({ installationChargePaise: 0 })], { session });
  expect(subscriptions).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
    planNameSnapshot: 'First Month Free', durationMonths: 1,
    complimentary: true, amountPaise: 0, paymentStatus: 'COMPLIMENTARY',
    endsAt: new Date('2099-02-28T06:30:00Z'),
  })], { session });
  expect(update).toHaveBeenCalledWith({ _id: customer._id }, { $set: { referral: expect.objectContaining({
    referrerNumber: 'VRK-000001', valuePaise: 0, complimentarySubscriptionId: expect.any(Types.ObjectId),
    phoneKey: '0000000001', sponsoredInstallationPaise: 50000, installationWaived: true,
  }) } }, { session });
  expect(audit).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ actorUserId: admin.userId, action: 'CUSTOMER_REFERRAL_APPLIED' }),
  ]), { session });
  expect(invoices).not.toHaveBeenCalled();
  expect(payments).not.toHaveBeenCalled();
  expect(planLookup).not.toHaveBeenCalled();
});

it.each([
  { subscriptionPlanId: String(new Types.ObjectId()) },
  { durationMonths: 2 },
  { cameraCount: 2 },
  { pricePerCameraPaise: 0 },
  { customPlan: { name: 'Custom', durationMonths: 1, amountPaise: 0 } },
])('rejects overrides of the referral plan (%j)', async (override) => {
  expect(createCustomerSchema.safeParse(onboarding).success).toBe(true);
  expect(createCustomerSchema.safeParse({ ...onboarding, ...override }).success).toBe(false);
  await expect(createCustomer({ ...onboarding, ...override }, admin))
    .rejects.toMatchObject({ code: 'REFERRAL_PLAN_FIXED' });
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

it('uses saved camera pricing when billing becomes due and issues exactly one invoice on repeated runs', async () => {
  const session = stubTransaction();
  const freeId = new Types.ObjectId();
  const customerId = new Types.ObjectId();
  const startsAt = new Date('2099-02-28T06:30:00Z');
  const paid = new SubscriptionModel({
    customerId, startsAt, endsAt: new Date('2099-03-28T06:30:00Z'), status: 'UPCOMING',
    previousSubscriptionId: freeId, amountPaise: 600000, pricePerCameraPaise: 300000,
    planNameSnapshot: 'Bronze', durationMonths: 1, cameraCount: 2, referralBillingPending: true,
  });
  vi.spyOn(paid, 'save').mockResolvedValue(paid);
  const dueQuery = vi.spyOn(SubscriptionModel, 'find').mockReturnValue(query([{ _id: paid._id }]));
  vi.spyOn(SubscriptionModel, 'findOne').mockImplementation(() =>
    query(paid.referralBillingPending ? paid : null),
  );
  vi.spyOn(CustomerModel, 'findOne').mockReturnValue(query({
    _id: customerId, displayName: 'SYNTHETIC SHOP', referral: { startsAt },
  }));
  vi.spyOn(CustomerModel, 'updateOne').mockResolvedValue({} as never);
  vi.spyOn(SubscriptionModel, 'updateOne').mockResolvedValue({} as never);
  vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
  const invoice = vi.spyOn(InvoiceModel, 'create').mockResolvedValue([] as never);

  await billDueReferralPeriods(startsAt);
  await billDueReferralPeriods(startsAt);
  expect(dueQuery).toHaveBeenCalledWith({ referralBillingPending: true, startsAt: { $lte: startsAt } });
  expect(invoice).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
    customerId, totalPaise: 600000, status: 'ISSUED', serviceStartsAt: startsAt,
    lines: [expect.objectContaining({ quantity: 2, unitPricePaise: 300000 })],
  })], { session });
  expect(paid.referralBillingPending).toBe(false);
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
