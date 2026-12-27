import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { app } from '../src/app.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { createCsrfToken, signAccessToken } from '../src/modules/auth/auth.crypto.js';
import { ACCESS_COOKIE } from '../src/modules/auth/auth.cookies.js';
import { PlanModel } from '../src/modules/catalogue/catalogue.model.js';
import { InvoiceModel } from '../src/modules/finance/finance.model.js';
import { AuditLogModel, NotificationModel } from '../src/modules/operations/operations.model.js';
import {
  SubscriptionEventModel,
  SubscriptionModel,
} from '../src/modules/subscriptions/subscription.model.js';
import {
  assignSubscription,
  calculatePeriod,
  calculateMonthPeriod,
  calculateCameraTotal,
  listPlans,
  listSubscriptions,
  runSubscriptionExpiryJob,
} from '../src/modules/subscriptions/subscription.service.js';
import {
  assignSubscriptionSchema,
  createPlanSchema,
} from '../src/modules/subscriptions/subscription.schemas.js';

const employee: AuthContext = {
  userId: '665f00000000000000000001',
  sessionId: 'sub-test',
  role: 'EMPLOYEE',
  employeeId: '665f00000000000000000002',
  permissions: [],
};
const admin: AuthContext = {
  userId: '665f00000000000000000009',
  sessionId: 'sub-admin-test',
  role: 'ADMIN',
  permissions: [],
};
const customerProfileId = '665f00000000000000000011';
const customerSession: AuthContext = {
  userId: '665f00000000000000000010',
  customerId: customerProfileId,
  sessionId: 'customer-subscription-test',
  role: 'CUSTOMER',
  permissions: [],
};
function chain(value: unknown) {
  const q = {
    select: vi.fn(() => q),
    populate: vi.fn(() => q),
    sort: vi.fn(() => q),
    skip: vi.fn(() => q),
    limit: vi.fn(() => q),
    lean: vi.fn().mockResolvedValue(value),
  };
  return q;
}

describe('subscription rules', () => {
  afterEach(() => vi.restoreAllMocks());

  async function sessionHeaders(auth: AuthContext) {
    vi.spyOn(AuthSessionModel, 'findOne').mockResolvedValue({
      id: auth.sessionId,
      lastUsedAt: new Date(),
    } as never);
    vi.spyOn(UserModel, 'findById').mockResolvedValue({
      id: auth.userId,
      _id: auth.userId,
      status: 'ACTIVE',
      role: auth.role,
    } as never);
    return {
      Cookie: `${ACCESS_COOKIE}=${await signAccessToken(auth.userId, auth.sessionId)}`,
      'x-csrf-token': createCsrfToken(auth.sessionId),
    };
  }

  const plansPath = '/api/v1/subscriptions/plans';
  const template = { name: 'Bronze', duration: 'MONTHLY', pricePaise: 300000 };

  it.each([employee, customerSession])(
    'blocks global plan writes for $role via the API',
    async (auth) => {
      vi.spyOn(EmployeeModel, 'findOne').mockResolvedValue({
        id: employee.employeeId,
        permissions: ['subscriptions:manage', 'subscriptions:assign', 'subscriptions:read'],
      } as never);
      vi.spyOn(CustomerModel, 'findOne').mockResolvedValue({ id: customerProfileId } as never);
      const headers = await sessionHeaders(auth);
      const create = vi.spyOn(PlanModel, 'create');
      const lookup = vi.spyOn(PlanModel, 'findById');
      const planPath = `${plansPath}/665f00000000000000000012`;
      const responses = await Promise.all([
        request(app).post(plansPath).set(headers).send(template),
        request(app).patch(planPath).set(headers).send({ pricePaise: 1, status: 'INACTIVE' }),
        request(app).delete(planPath).set(headers),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('FORBIDDEN');
      }
      expect(create).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it('allows Admin to edit, deactivate, reactivate and remove a plan with an audit trail', async () => {
    const headers = await sessionHeaders(admin);
    const plan = new PlanModel(template);
    vi.spyOn(plan, 'save').mockResolvedValue(plan as never);
    vi.spyOn(PlanModel, 'create').mockResolvedValue(plan as never);
    vi.spyOn(PlanModel, 'findById').mockResolvedValue(plan as never);
    const audit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);
    const removePlan = vi.spyOn(PlanModel, 'deleteOne');
    const updateSubscription = vi.spyOn(SubscriptionModel, 'updateMany');
    const updateInvoice = vi.spyOn(InvoiceModel, 'updateMany');
    const planPath = `${plansPath}/${plan.id}`;
    expect((await request(app).post(plansPath).set(headers).send(template)).status).toBe(201);
    const edit = await request(app).patch(planPath).set(headers).send({
      name: 'Bronze Plus',
      duration: 'CUSTOM',
      customDurationMonths: 5,
      pricePaise: 350000,
    });
    expect(edit.status).toBe(200);
    expect(edit.body.plan).toMatchObject({
      name: 'Bronze Plus',
      duration: 'CUSTOM',
      customDurationMonths: 5,
      pricePaise: 350000,
    });
    for (const status of ['INACTIVE', 'ACTIVE']) {
      const response = await request(app).patch(planPath).set(headers).send({ status });
      expect(response.status).toBe(200);
      expect(response.body.plan.status).toBe(status);
    }
    const removed = await request(app).delete(planPath).set(headers);
    expect(removed.status).toBe(200);
    expect(removed.body.plan.status).toBe('ARCHIVED');
    expect(audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actorUserId: admin.userId,
        action: 'SUBSCRIPTION_PLAN_ARCHIVED',
        metadata: expect.objectContaining({
          before: expect.objectContaining({ status: 'ACTIVE' }),
        }),
      }),
    );
    expect(removePlan).not.toHaveBeenCalled();
    expect(updateSubscription).not.toHaveBeenCalled();
    expect(updateInvoice).not.toHaveBeenCalled();
  });

  it('uses camera quantity for a standard plan and bills a fixed custom amount once', async () => {
    const session = {};
    vi.spyOn(mongoose.connection, 'transaction').mockImplementation(async (work) => work(session as never));
    const plan = new PlanModel(template);
    vi.spyOn(PlanModel, 'findOne').mockReturnValue(chain(plan) as never);
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(chain({ _id: customerProfileId }) as never);
    vi.spyOn(CustomerModel, 'findById').mockReturnValue(chain({ cameraCount: 2, installationChargePaise: 400000 }) as never);
    vi.spyOn(SubscriptionModel, 'exists').mockResolvedValue(null);
    vi.spyOn(InvoiceModel, 'exists')
      .mockReturnValueOnce({ session: vi.fn().mockResolvedValue(null) } as never)
      .mockReturnValueOnce({ session: vi.fn().mockResolvedValue({ _id: 'prior' }) } as never);
    vi.spyOn(SubscriptionModel, 'create').mockImplementation((async (data: object[]) => {
      const subscription = new SubscriptionModel(data[0]);
      vi.spyOn(subscription, 'save').mockResolvedValue(subscription as never);
      return [subscription];
    }) as never);
    const createInvoice = vi
      .spyOn(InvoiceModel, 'create')
      .mockImplementation((async (data: object[]) => [new InvoiceModel(data[0])]) as never);
    vi.spyOn(SubscriptionEventModel, 'create').mockResolvedValue({} as never);
    const base = { customerId: customerProfileId, startsAt: '2026-12-10T00:00:00Z' };
    const standard = await assignSubscription({ ...base, planId: plan.id }, admin);
    expect(standard).toMatchObject({
      amountPaise: 600000,
      cameraCount: 2,
      paymentStatus: 'UNPAID',
    });
    expect(createInvoice).toHaveBeenLastCalledWith([expect.objectContaining({
      totalPaise: 1000000,
      lines: [
        expect.objectContaining({ lineTotalPaise: 600000 }),
        expect.objectContaining({ nameSnapshot: 'Installation Charges', lineTotalPaise: 400000 }),
      ],
    })], { session });
    const custom = await assignSubscription(
      {
        ...base,
        cameraCount: 4,
        customPlan: { name: 'Special', durationMonths: 5, amountPaise: 600001 },
      },
      admin,
    );
    expect(custom).toMatchObject({
      amountPaise: 600001,
      cameraCount: 4,
      durationMonths: 5,
      fixedAmount: true,
    });
    expect(createInvoice).toHaveBeenLastCalledWith(
      [expect.objectContaining({
        totalPaise: 600001,
        lines: [
          expect.objectContaining({ quantity: 1, unitPricePaise: 600001, lineTotalPaise: 600001 }),
        ],
      })], { session },
    );
    expect(standard.amountPaise).toBe(600000);
  });

  it('rejects an unavailable plan before creating an assigned subscription or invoice', async () => {
    const planId = '665f00000000000000000012';
    const lookup = vi.spyOn(PlanModel, 'findOne').mockReturnValue(chain(null) as never);
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(chain({ _id: customerProfileId }) as never);
    vi.spyOn(SubscriptionModel, 'exists').mockResolvedValue(null);
    const create = vi.spyOn(SubscriptionModel, 'create');
    const invoice = vi.spyOn(InvoiceModel, 'create');
    await expect(
      assignSubscription(
        {
          customerId: customerProfileId,
          planId,
          startsAt: '2026-12-10T00:00:00Z',
          cameraCount: 2,
        },
        admin,
      ),
    ).rejects.toMatchObject({ code: 'PLAN_UNAVAILABLE' });
    expect(lookup).toHaveBeenCalledWith({ _id: planId, status: 'ACTIVE' });
    expect(create).not.toHaveBeenCalled();
    expect(invoice).not.toHaveBeenCalled();
  });

  it('sorts standard plans by numeric month duration with custom templates last', async () => {
    vi.spyOn(PlanModel, 'find').mockReturnValue(
      chain([
        { name: 'Gold', duration: 'HALF_YEARLY' },
        { name: 'Platinum', duration: 'YEARLY' },
        { name: 'Silver', duration: 'QUARTERLY' },
        { name: 'Custom', duration: 'CUSTOM', customDurationDays: 20 },
        { name: 'Bronze', duration: 'MONTHLY' },
      ]) as never,
    );
    vi.spyOn(PlanModel, 'countDocuments').mockResolvedValue(5);
    const result = await listPlans(admin);
    expect(result.items.map((item) => item.duration)).toEqual([
      'MONTHLY',
      'QUARTERLY',
      'HALF_YEARLY',
      'YEARLY',
      'CUSTOM',
    ]);
  });

  it('calculates calendar month periods with end-of-month clamping', () => {
    expect(calculatePeriod(new Date('2024-01-31T10:00:00Z'), 'MONTHLY').endsAt.toISOString()).toBe(
      '2024-02-29T10:00:00.000Z',
    );
    expect(calculatePeriod(new Date('2025-01-31T10:00:00Z'), 'MONTHLY').endsAt.toISOString()).toBe(
      '2025-02-28T10:00:00.000Z',
    );
    expect(
      calculatePeriod(new Date('2025-03-31T10:00:00Z'), 'QUARTERLY').endsAt.toISOString(),
    ).toBe('2025-06-30T10:00:00.000Z');
    expect(calculatePeriod(new Date('2025-02-28T10:00:00Z'), 'YEARLY').endsAt.toISOString()).toBe(
      '2026-02-28T10:00:00.000Z',
    );
  });

  it('scopes customer subscription reads to the authenticated customer', async () => {
    const find = vi.spyOn(SubscriptionModel, 'find').mockReturnValue(chain([]) as never);
    vi.spyOn(SubscriptionModel, 'countDocuments').mockResolvedValue(0);

    await listSubscriptions(customerSession, {
      page: 1,
      limit: 20,
      customerId: '665f00000000000000000099',
    });

    expect(find).toHaveBeenCalledWith({ customerId: customerSession.customerId });
  });

  it('denies customers from assigning subscriptions', async () => {
    const find = vi.spyOn(SubscriptionModel, 'find');
    await expect(
      assignSubscription(
        {
          customerId: customerProfileId,
          planId: '665f00000000000000000012',
          startsAt: '2026-12-10T00:00:00.000Z',
        },
        customerSession,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(find).not.toHaveBeenCalled();
  });

  it('enforces employee assignment permission for customer-specific custom plans', async () => {
    const findCustomer = vi.spyOn(CustomerModel, 'findOne');
    const input = {
      customerId: customerProfileId,
      startsAt: '2026-12-10T00:00:00.000Z',
      cameraCount: 4,
      customPlan: { name: 'Special', durationMonths: 5, pricePerCameraPaise: 150000 },
    };
    await expect(assignSubscription(input, employee)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(findCustomer).not.toHaveBeenCalled();

    const assigned = vi.spyOn(CustomerModel, 'exists').mockResolvedValue(null);
    await expect(
      assignSubscription(input, { ...employee, permissions: ['subscriptions:assign'] }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(assigned).toHaveBeenCalled();
  });

  it('rejects a second active or upcoming subscription for the same customer', async () => {
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(chain({ _id: customerProfileId }) as never);
    vi.spyOn(SubscriptionModel, 'exists').mockResolvedValue({ _id: 'existing' } as never);
    const create = vi.spyOn(SubscriptionModel, 'create');
    await expect(
      assignSubscription(
        {
          customerId: customerProfileId,
          planId: '665f00000000000000000012',
          startsAt: '2026-12-10T00:00:00.000Z',
        },
        admin,
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'ACTIVE_SUBSCRIPTION_EXISTS' });
    expect(create).not.toHaveBeenCalled();
  });

  it('adds exact custom days and rejects invalid durations', () => {
    expect(
      calculatePeriod(new Date('2025-01-01T00:00:00Z'), 'CUSTOM', 45).endsAt.toISOString(),
    ).toBe('2025-02-15T00:00:00.000Z');
    expect(() => calculatePeriod(new Date(), 'CUSTOM', 0)).toThrowError(
      expect.objectContaining({ code: 'INVALID_DURATION' }),
    );
  });

  it('calculates per-camera totals in integer paise without multiplying by duration', () => {
    expect(calculateCameraTotal(300000, 1)).toBe(300000);
    expect(calculateCameraTotal(300000, 2)).toBe(600000);
    expect(calculateCameraTotal(1500000, 4)).toBe(6000000);
    expect(() => calculateCameraTotal(300000, 0)).toThrow();
    expect(() => calculateCameraTotal(300000, 1.5)).toThrow();
  });

  it('supports five-month custom periods and validates custom plan pricing', () => {
    expect(calculateMonthPeriod(new Date('2026-01-31T12:00:00Z'), 5).endsAt.toISOString()).toBe(
      '2026-06-30T12:00:00.000Z',
    );
    expect(
      assignSubscriptionSchema.safeParse({
        customerId: '665f00000000000000000001',
        startsAt: '2026-01-31T12:00:00.000Z',
        cameraCount: 4,
        customPlan: {
          name: 'Special Business Plan',
          durationMonths: 5,
          pricePerCameraPaise: 150000,
        },
      }).success,
    ).toBe(true);
    expect(
      assignSubscriptionSchema.safeParse({
        customerId: '665f00000000000000000001',
        startsAt: '2026-01-31T12:00:00.000Z',
        cameraCount: 0,
        customPlan: {
          name: 'Special Business Plan',
          durationMonths: 5,
          pricePerCameraPaise: 150000,
        },
      }).success,
    ).toBe(false);
  });

  it('validates custom plan duration and date inputs', () => {
    expect(
      createPlanSchema.safeParse({ name: 'Monthly', duration: 'MONTHLY', pricePaise: 100 }).success,
    ).toBe(true);
    expect(
      createPlanSchema.safeParse({ name: 'Custom', duration: 'CUSTOM', pricePaise: 100 }).success,
    ).toBe(false);
    expect(
      createPlanSchema.safeParse({
        name: 'Custom',
        duration: 'CUSTOM',
        customDurationMonths: 5,
        pricePaise: 150000,
      }).success,
    ).toBe(true);
    expect(
      createPlanSchema.safeParse({
        name: 'Monthly',
        duration: 'MONTHLY',
        customDurationDays: 30,
        pricePaise: -1,
      }).success,
    ).toBe(false);
    expect(
      assignSubscriptionSchema.safeParse({
        customerId: '665f00000000000000000001',
        planId: '665f00000000000000000002',
        startsAt: '2025-01-01',
      }).success,
    ).toBe(false);
  });

  it('denies employee plan reads without permission before database access', async () => {
    const findSpy = vi.spyOn(PlanModel, 'find');
    await expect(listPlans(employee)).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('denies employee subscription portal reads without the subscription permission', async () => {
    const find = vi.spyOn(SubscriptionModel, 'find');
    await expect(listSubscriptions(employee, { page: 1, limit: 20 })).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(find).not.toHaveBeenCalled();
  });

  it('runs expiry and reminder checks idempotently through unique notification keys', async () => {
    vi.spyOn(SubscriptionModel, 'updateMany').mockResolvedValue({ modifiedCount: 2 } as never);
    vi.spyOn(SubscriptionModel, 'updateOne').mockResolvedValue({ modifiedCount: 1 } as never);
    vi.spyOn(SubscriptionModel, 'find')
      .mockReturnValueOnce(
        chain([
          {
            _id: '665f00000000000000000003',
            customerId: '665f00000000000000000004',
            endsAt: new Date('2024-12-30T00:00:00Z'),
          },
        ]) as never,
      )
      .mockReturnValueOnce(
        chain([
          {
            _id: '665f00000000000000000006',
            customerId: '665f00000000000000000004',
            endsAt: new Date('2025-01-05T00:00:00Z'),
          },
        ]) as never,
      );
    const customerQuery = {
      select: vi.fn().mockReturnThis(),
      session: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ userId: '665f00000000000000000005' }),
    };
    vi.spyOn(CustomerModel, 'findById').mockReturnValue(customerQuery as never);
    const findRecipients = vi.spyOn(CustomerModel, 'find').mockReturnValue(
      chain([{ _id: '665f00000000000000000004', userId: '665f00000000000000000005' }]) as never,
    );
    vi.spyOn(UserModel, 'findById').mockReturnValue({
      select: vi.fn().mockReturnThis(),
      session: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(null),
    } as never);
    vi.spyOn(NotificationModel, 'updateOne').mockResolvedValue({ upsertedCount: 1 } as never);
    vi.spyOn(SubscriptionEventModel, 'create').mockResolvedValue({} as never);
    vi.spyOn(SubscriptionEventModel, 'updateOne').mockResolvedValue({ upsertedCount: 1 } as never);

    const result = await runSubscriptionExpiryJob(new Date('2025-01-01T00:00:00Z'));

    expect(result).toEqual({ expired: 1, remindersChecked: 1 });
    expect(findRecipients).toHaveBeenCalledOnce();
    expect(findRecipients).toHaveBeenCalledWith({ _id: { $in: ['665f00000000000000000004'] } });
    expect(NotificationModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        deduplicationKey: expect.stringContaining('subscription-expiry:'),
      }),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({ channel: 'IN_APP', type: 'SUBSCRIPTION_EXPIRING' }),
      }),
      expect.objectContaining({ upsert: true }),
    );
    expect(SubscriptionEventModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'EXPIRY_REMINDER_SENT' }),
      expect.anything(),
      { upsert: true },
    );
  });

  it('requires authentication for subscription endpoints', async () => {
    const response = await request(app).get('/api/v1/subscriptions');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
  });
});
