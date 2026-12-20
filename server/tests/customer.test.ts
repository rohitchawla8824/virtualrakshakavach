import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { app } from '../src/app.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import {
  AuthSessionModel,
  CustomerCounterModel,
  CustomerModel,
  DeletedCustomerReferralModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import { InvoiceModel, PaymentModel, PaymentSubmissionModel } from '../src/modules/finance/finance.model.js';
import { SubscriptionModel } from '../src/modules/subscriptions/subscription.model.js';
import { assignInitialSubscription } from '../src/modules/subscriptions/subscription.service.js';
import {
  requestCustomerPasswordReset,
  archiveCustomer,
  permanentlyDeleteCustomer,
  createCustomer,
  getCustomer,
  listCustomers,
  updateCustomer,
  setCustomerStatus,
} from '../src/modules/customers/customer.service.js';
import {
  createCsrfToken,
  hashPassword,
  signAccessToken,
  verifyPassword,
} from '../src/modules/auth/auth.crypto.js';
import { ACCESS_COOKIE } from '../src/modules/auth/auth.cookies.js';
import { customerRouter } from '../src/modules/customers/customer.routes.js';
import {
  createCustomerSchema,
  customerListQuerySchema,
  updateCustomerSchema,
} from '../src/modules/customers/customer.schemas.js';

vi.mock('../src/modules/auth/auth.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/auth.service.js')>();
  return {
    ...actual,
    createCustomerInvitation: vi.fn().mockResolvedValue({
      delivery: 'STAFF_HANDOFF',
      activationUrl: 'https://example.test/invite/accept?token=one-time',
    }),
    requestEmailChange: vi.fn(),
  };
});

it.each([
  { archived: false, invoice: false, expected: 'CUSTOMER_NOT_ARCHIVED' },
  { archived: true, invoice: true, expected: 'CUSTOMER_HAS_INVOICES' },
  { archived: true, invoice: false, expected: undefined },
  { archived: true, invoice: false, expected: undefined, hasReferral: true },
])('permanently deletes only eligible archived profiles (%j)', async ({ archived, invoice, expected, hasReferral }) => {
  const id = new Types.ObjectId();
  const auth: AuthContext = { userId: String(new Types.ObjectId()), role: 'ADMIN', sessionId: 'test', permissions: [] };
  const session = {} as mongoose.ClientSession;
  vi.spyOn(mongoose.connection, 'transaction').mockImplementation((callback) => callback(session));
  const referral = hasReferral ? { referrerId: new Types.ObjectId(), phoneKey: '0000000001' } : undefined;
  vi.spyOn(CustomerModel, 'findById').mockResolvedValue({
    _id: id, status: archived ? 'INACTIVE' : 'ACTIVE', archivedAt: archived ? new Date() : undefined,
    referral,
  } as never);
  const saveReferral = vi.spyOn(DeletedCustomerReferralModel, 'create').mockResolvedValue([] as never);
  const invoiceLookup = vi.spyOn(InvoiceModel, 'exists').mockReturnValue({
    session: vi.fn().mockResolvedValue(invoice ? { _id: new Types.ObjectId() } : null),
  } as never);
  for (const model of [PaymentModel, PaymentSubmissionModel, CustomerModel]) {
    vi.spyOn(model, 'exists').mockReturnValue({ session: vi.fn().mockResolvedValue(null) } as never);
  }
  vi.spyOn(SubscriptionModel, 'updateMany').mockResolvedValue({} as never);
  const deletion = vi.spyOn(CustomerModel, 'deleteOne').mockResolvedValue({ deletedCount: 1 } as never);
  const audit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);

  if (expected) {
    await expect(permanentlyDeleteCustomer(String(id), auth)).rejects.toMatchObject({ code: expected });
    expect(deletion).not.toHaveBeenCalled();
  } else {
    await permanentlyDeleteCustomer(String(id), auth);
    expect(invoiceLookup).toHaveBeenCalledWith({ customerId: String(id), status: { $ne: 'VOID' } });
    expect(deletion).toHaveBeenCalledWith({ _id: id }, { session });
    if (hasReferral) {
      expect(saveReferral).toHaveBeenCalledWith([
        expect.objectContaining({ _id: id, referral, deletedAt: expect.any(Date) }),
      ], { session });
    } else expect(saveReferral).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith([expect.objectContaining({
      action: 'CUSTOMER_PERMANENTLY_DELETED', entityId: id,
    })], { session });
  }
});
vi.mock('../src/modules/subscriptions/subscription.service.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/modules/subscriptions/subscription.service.js')>();
  return {
    ...actual,
    assignInitialSubscription: vi.fn().mockResolvedValue({ id: 'new-subscription' }),
  };
});

const admin: AuthContext = {
  userId: '665f00000000000000000001',
  sessionId: 'session-admin',
  role: 'ADMIN',
  permissions: [],
};
const employee: AuthContext = {
  userId: '665f00000000000000000002',
  employeeId: '665f00000000000000000003',
  sessionId: 'session-employee',
  role: 'EMPLOYEE',
  permissions: ['customers:create', 'customers:read', 'customers:update', 'subscriptions:assign'],
};
const customerAccount: AuthContext = {
  userId: '665f00000000000000000020',
  customerId: '665f00000000000000000008',
  sessionId: 'session-customer',
  role: 'CUSTOMER',
  permissions: [],
};

function mockTransaction() {
  const session = {};
  vi
    .spyOn(mongoose.connection, 'transaction')
    .mockImplementation(async (work) => work(session as never));
  return session;
}

async function sessionHeaders(auth: AuthContext) {
  vi.spyOn(AuthSessionModel, 'findOne').mockResolvedValue({
    id: auth.sessionId,
    lastUsedAt: new Date(),
  } as never);
  vi.spyOn(UserModel, 'findById').mockResolvedValue({
    id: auth.userId,
    _id: auth.userId,
    role: auth.role,
    status: 'ACTIVE',
  } as never);
  return {
    Cookie: `${ACCESS_COOKIE}=${await signAccessToken(auth.userId, auth.sessionId)}`,
    'x-csrf-token': createCsrfToken(auth.sessionId),
  };
}
const requiredSubscription = {
  subscriptionPlanId: '665f00000000000000000031',
  cameraCount: 1,
  subscriptionStartsAt: '2026-11-30T06:30:00.000Z',
};

function chain(value: unknown) {
  const query = {
    select: vi.fn(() => query),
    populate: vi.fn(() => query),
    sort: vi.fn(() => query),
    skip: vi.fn(() => query),
    limit: vi.fn(() => query),
    lean: vi.fn().mockResolvedValue(value),
  };
  return query;
}

describe('customer management service', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [480_000, null, undefined],
    [0, { nameSnapshot: 'Installation Charges', chargeType: 'INSTALLATION_CHARGE', lineTotalPaise: 400_000 }, 400_000],
    [0, { nameSnapshot: 'Site setup', descriptionSnapshot: 'Installation Charge', lineTotalPaise: 350_000 }, 350_000],
    [0, { nameSnapshot: 'Installation Charges', chargeType: 'INSTALLATION_CHARGE', lineTotalPaise: 0 }, 0],
  ] as const)('returns configured and invoiced installation amounts separately (%j)', async (configured, line, invoiced) => {
    const _id = new Types.ObjectId();
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(chain({ _id, installationChargePaise: configured }) as never);
    vi.spyOn(CustomerModel, 'find').mockReturnValue(chain([]) as never);
    vi.spyOn(DeletedCustomerReferralModel, 'find').mockReturnValue(chain([]) as never);
    vi.spyOn(SubscriptionModel, 'findOne').mockReturnValue(chain(null) as never);
    vi.spyOn(InvoiceModel, 'find').mockReturnValue(chain([]) as never);
    vi.spyOn(PaymentModel, 'find').mockReturnValue(chain([]) as never);
    const findInvoice = vi.spyOn(InvoiceModel, 'findOne').mockReturnValue(chain(line ? {
      lines: [line, { nameSnapshot: 'Monitoring plan', lineTotalPaise: 300_000 }],
    } : null) as never);

    const { customer } = await getCustomer(String(_id), admin);

    expect(customer.installationChargePaise).toBe(configured);
    expect(customer.installationInvoicedPaise).toBe(invoiced);
    expect(customer.installationChargeBilled).toBe(Boolean(line));
    expect(findInvoice).toHaveBeenCalledWith(expect.objectContaining({
      customerId: String(_id),
      status: { $nin: ['DRAFT', 'VOID'] },
    }));
  });

  it('limits employee customer searches to assigned records and paginates', async () => {
    const query = chain([]);
    vi.spyOn(CustomerModel, 'find').mockReturnValue(query as never);
    vi.spyOn(CustomerModel, 'countDocuments').mockResolvedValue(0);
    vi.spyOn(InvoiceModel, 'distinct').mockResolvedValue([] as never);
    vi.spyOn(SubscriptionModel, 'find').mockReturnValue(chain([]) as never);

    const result = await listCustomers(employee, {
      q: 'Asha',
      status: 'ACTIVE',
      page: 2,
      limit: 10,
    });

    expect(CustomerModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        assignedEmployeeIds: employee.employeeId,
        status: 'ACTIVE',
        $or: expect.arrayContaining([
          { customerNumber: expect.any(RegExp) },
          { shopName: expect.any(RegExp) },
          { shopAddress: expect.any(RegExp) },
        ]),
      }),
    );
    expect(query.skip).toHaveBeenCalledWith(10);
    expect(result.pagination).toEqual({ page: 2, limit: 10, total: 0, pages: 0 });
  });

  it('denies employees without the customer read permission', async () => {
    const restricted = { ...employee, permissions: [] };
    const findSpy = vi.spyOn(CustomerModel, 'find');
    await expect(
      listCustomers(restricted, { status: undefined, page: 1, limit: 20 }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('denies employee profile updates without the update permission', async () => {
    const restricted = { ...employee, permissions: ['customers:read'] };
    const findSpy = vi.spyOn(CustomerModel, 'findOne');
    await expect(
      updateCustomer('665f00000000000000000008', { displayName: 'Changed name' }, restricted),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('requires a separate installation charge permission before loading customer data', async () => {
    const restricted = { ...employee, permissions: ['customers:read', 'customers:update'] };
    const findSpy = vi.spyOn(CustomerModel, 'findOne');
    await expect(
      updateCustomer('665f00000000000000000008', { installationChargePaise: 5000 }, restricted),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('prevents customers from resolving another customer profile', async () => {
    const ownCustomer: AuthContext = {
      userId: '665f00000000000000000010',
      customerId: '665f00000000000000000011',
      sessionId: 'session-customer',
      role: 'CUSTOMER',
      permissions: [],
    };
    const findSpy = vi.spyOn(CustomerModel, 'findOne');
    await expect(getCustomer('665f00000000000000000012', ownCustomer)).rejects.toMatchObject({
      statusCode: 404,
      code: 'CUSTOMER_NOT_FOUND',
    });
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('creates active accounts with staff-set hashed passwords and concurrent unique IDs', async () => {
    const ensureCounter = vi
      .spyOn(CustomerCounterModel, 'updateOne')
      .mockResolvedValue({} as never);
    const allocateNumber = vi
      .spyOn(CustomerCounterModel, 'findOneAndUpdate')
      .mockResolvedValueOnce({ value: 1 } as never)
      .mockResolvedValueOnce({ value: 2 } as never);
    vi.spyOn(UserModel, 'exists').mockResolvedValue(null);
    const createUser = vi
      .spyOn(UserModel, 'create')
      .mockResolvedValue({ _id: '665f00000000000000000020' } as never);
    const createProfile = vi.spyOn(CustomerModel, 'create').mockImplementation(
      async (document) =>
        ({
          ...document,
          _id: new Types.ObjectId(),
        }) as never,
    );
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const [withoutEmail, withEmail] = await Promise.all([
      createCustomer(
        {
          ...requiredSubscription,
          displayName: 'Asha Rao',
          password: 'Asha123',
          installationChargePaise: 0,
        },
        admin,
      ),
      createCustomer(
        {
          ...requiredSubscription,
          displayName: 'Asha Stores',
          email: 'asha@example.test',
          password: 'Store123',
          installationChargePaise: 50_000,
        },
        admin,
      ),
    ]);

    expect([withoutEmail.customerId, withEmail.customerId].sort()).toEqual([
      'VRK-000001',
      'VRK-000002',
    ]);
    expect(withEmail.email).toBe('asha@example.test');
    expect(withoutEmail.delivery).toBe('STAFF_HANDOFF');
    expect(withEmail.delivery).toBe('STAFF_HANDOFF');
    expect(ensureCounter).toHaveBeenCalledTimes(2);
    expect(allocateNumber).toHaveBeenCalledTimes(2);
    expect(allocateNumber).toHaveBeenCalledWith(
      { _id: 'customer-number' },
      { $inc: { value: 1 } },
      { returnDocument: 'after' },
    );
    const createdProfiles = createProfile.mock.calls.map(([profile]) => profile);
    expect(createdProfiles.map((profile) => profile.customerNumber).sort()).toEqual([
      'VRK-000001',
      'VRK-000002',
    ]);
    expect(createdProfiles.map((profile) => profile.displayName).sort()).toEqual([
      'ASHA RAO',
      'ASHA STORES',
    ]);
    expect(createdProfiles.find((profile) => profile.displayName === 'ASHA RAO')?.email).toBe(
      undefined,
    );
    expect(createdProfiles.find((profile) => profile.displayName === 'ASHA STORES')?.email).toBe(
      'asha@example.test',
    );
    expect(
      createdProfiles.find((profile) => profile.displayName === 'ASHA RAO')
        ?.installationChargePaise,
    ).toBe(0);
    expect(
      createdProfiles.find((profile) => profile.displayName === 'ASHA STORES')
        ?.installationChargePaise,
    ).toBe(50_000);
    expect(createUser).toHaveBeenCalledTimes(2);
    expect(assignInitialSubscription).toHaveBeenCalledTimes(2);
    for (const [input] of createUser.mock.calls) {
      expect(input).toMatchObject({
        role: 'CUSTOMER',
        status: 'ACTIVE',
        mustChangePassword: false,
      });
      expect(input.passwordHash).not.toBe('Asha123');
      expect(input.passwordHash).not.toBe('Store123');
    }
  });

  it('requires explicit customer creation permission for employees', async () => {
    const restricted = { ...employee, permissions: ['customers:read'] };
    const createSpy = vi.spyOn(CustomerModel, 'create');
    await expect(
      createCustomer(
        { ...requiredSubscription, displayName: 'Asha Rao', password: 'Asha123' },
        restricted,
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('requires subscription assignment permission before an Employee creates a customer', async () => {
    const restricted = { ...employee, permissions: ['customers:create'] };
    const createSpy = vi.spyOn(CustomerModel, 'create');
    await expect(
      createCustomer({ ...requiredSubscription, displayName: 'Asha Rao' }, restricted),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('lets an employee create a customer profile without creating customer credentials', async () => {
    vi.spyOn(CustomerCounterModel, 'updateOne').mockResolvedValue({} as never);
    vi.spyOn(CustomerCounterModel, 'findOneAndUpdate').mockResolvedValue({ value: 3 } as never);
    const createUser = vi
      .spyOn(UserModel, 'create')
      .mockResolvedValue({ _id: '665f00000000000000000020' } as never);
    const createProfile = vi.spyOn(CustomerModel, 'create').mockResolvedValue({
      _id: '665f00000000000000000021',
    } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await createCustomer(
      { ...requiredSubscription, displayName: 'Asha Rao' },
      employee,
    );

    expect(createUser).not.toHaveBeenCalled();
    expect(result.delivery).toBe('NONE');
    expect(createProfile).toHaveBeenCalledWith(
      expect.objectContaining({ assignedEmployeeIds: [employee.employeeId] }),
    );
    expect(createProfile.mock.calls[0]?.[0]).not.toHaveProperty('userId');
  });

  it('blocks an employee from creating customer credentials through a direct service call', async () => {
    const createSpy = vi.spyOn(UserModel, 'create');
    const profileSpy = vi.spyOn(CustomerModel, 'create');
    await expect(
      createCustomer(
        { ...requiredSubscription, displayName: 'Asha Rao', password: 'Asha123' },
        employee,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(createSpy).not.toHaveBeenCalled();
    expect(profileSpy).not.toHaveBeenCalled();
  });

  it('allows only Admin to reset an existing customer password and revokes its sessions', async () => {
    const customerId = '665f00000000000000000008';
    const customerUserId = '665f00000000000000000020';
    const customerQuery = chain({
      _id: customerId,
      userId: customerUserId,
      status: 'ACTIVE',
    });
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(customerQuery as never);
    const passwordHash = await hashPassword('OldPass8');
    const user = {
      _id: customerUserId,
      passwordHash,
      mustChangePassword: true,
      save: vi.fn().mockResolvedValue(undefined),
    };
    const userQuery = { select: vi.fn().mockResolvedValue(user) };
    vi.spyOn(UserModel, 'findOne').mockReturnValue(userQuery as never);
    const revoke = vi
      .spyOn(AuthSessionModel, 'updateMany')
      .mockResolvedValue({ modifiedCount: 1 } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    await expect(requestCustomerPasswordReset(customerId, 'NewPass88', admin)).resolves.toEqual({
      reset: true,
    });

    expect(user.passwordHash).not.toBe('NewPass88');
    await expect(verifyPassword('NewPass88', user.passwordHash)).resolves.toBe(true);
    expect(user.mustChangePassword).toBe(false);
    expect(revoke).toHaveBeenCalledWith(
      { userId: customerUserId, revokedAt: null },
      { $set: { revokedAt: expect.any(Date) } },
    );
    expect(AuditLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CUSTOMER_PASSWORD_RESET', entityId: customerId }),
    );
  });

  it('does not allow an Employee with customer update permission to reset an existing password', async () => {
    const customerQuery = vi.spyOn(CustomerModel, 'findOne');
    await expect(
      requestCustomerPasswordReset('665f00000000000000000008', 'NewPass88', employee),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(customerQuery).not.toHaveBeenCalled();
  });

  it('does not allow a Customer to reset any customer password through the admin endpoint', async () => {
    const customerQuery = vi.spyOn(CustomerModel, 'findOne');
    await expect(
      requestCustomerPasswordReset('665f00000000000000000008', 'NewPass88', {
        userId: '665f00000000000000000010',
        customerId: '665f00000000000000000011',
        sessionId: 'session-customer',
        role: 'CUSTOMER',
        permissions: [],
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(customerQuery).not.toHaveBeenCalled();
  });

  it('prevents employees from archiving customer accounts', async () => {
    const findById = vi.spyOn(CustomerModel, 'findById');
    await expect(archiveCustomer('665f00000000000000000008', employee)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(findById).not.toHaveBeenCalled();
  });

  it('does not let employees change assignments, even with profile edit access', async () => {
    const findOneSpy = vi.spyOn(CustomerModel, 'findOne');
    await expect(
      updateCustomer(
        '665f00000000000000000008',
        { assignedEmployeeIds: ['665f00000000000000000003'] },
        employee,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(findOneSpy).not.toHaveBeenCalled();
  });

  it('lets an authorized employee deactivate an assigned customer and revokes sessions', async () => {
    mockTransaction();
    const id = '665f00000000000000000008';
    const accessible = chain({ _id: id, userId: '665f00000000000000000020', status: 'ACTIVE' });
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(accessible as never);
    const customerDoc = {
      _id: id,
      userId: '665f00000000000000000020',
      status: 'ACTIVE',
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(CustomerModel, 'findById').mockResolvedValue(customerDoc as never);
    const userDoc = {
      _id: customerDoc.userId,
      status: 'ACTIVE',
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(UserModel, 'findById').mockResolvedValue(userDoc as never);
    const revoke = vi
      .spyOn(AuthSessionModel, 'updateMany')
      .mockResolvedValue({ modifiedCount: 1 } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    await expect(setCustomerStatus(id, 'INACTIVE', employee)).resolves.toMatchObject({
      status: 'INACTIVE',
    });
    expect(userDoc.status).toBe('SUSPENDED');
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('allows Admin to update the profile and a valid primary assignment', async () => {
    const employeeId = '665f00000000000000000003';
    const currentQuery = chain({
      _id: '665f00000000000000000008',
      assignedEmployeeIds: [],
      primaryEmployeeId: null,
    });
    const resultQuery = chain({
      _id: '665f00000000000000000008',
      displayName: 'UPDATED CUSTOMER',
      assignedEmployeeIds: [{ _id: employeeId, displayName: 'Employee One', status: 'ACTIVE' }],
      primaryEmployeeId: { _id: employeeId, displayName: 'Employee One', status: 'ACTIVE' },
    });
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(currentQuery as never);
    vi.spyOn(EmployeeModel, 'find').mockReturnValue(chain([{ _id: employeeId }]) as never);
    const updateSpy = vi
      .spyOn(CustomerModel, 'findByIdAndUpdate')
      .mockReturnValue(resultQuery as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await updateCustomer(
      '665f00000000000000000008',
      {
        displayName: 'Updated customer',
        shopName: 'Updated Store',
        shopAddress: 'New Sample Address',
        installationChargePaise: 0,
        assignedEmployeeIds: [employeeId],
        primaryEmployeeId: employeeId,
      },
      admin,
    );

    expect(result.displayName).toBe('UPDATED CUSTOMER');
    expect(updateSpy).toHaveBeenCalledWith(
      '665f00000000000000000008',
      {
        $set: {
          displayName: 'UPDATED CUSTOMER',
          shopName: 'Updated Store',
          shopAddress: 'New Sample Address',
          installationChargePaise: 0,
          assignedEmployeeIds: [employeeId],
          primaryEmployeeId: employeeId,
        },
      },
      { returnDocument: 'after', runValidators: true },
    );
  });

  it.each([employee, customerAccount])('rejects direct removal by $role', async (auth) => {
    const headers = await sessionHeaders(auth);
    vi.spyOn(EmployeeModel, 'findOne').mockResolvedValue({
      id: employee.employeeId,
      permissions: employee.permissions,
    } as never);
    vi.spyOn(CustomerModel, 'findOne').mockResolvedValue({
      id: customerAccount.customerId,
    } as never);
    const lookup = vi.spyOn(CustomerModel, 'findById');
    const response = await request(app)
      .delete(`/api/v1/customers/${customerAccount.customerId}`)
      .set(headers);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
    const unarchive = await request(app)
      .post(`/api/v1/customers/${customerAccount.customerId}/unarchive`)
      .set(headers);
    expect(unarchive.status).toBe(403);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('lets Admin archive a customer, revokes access, and leaves financial records in place', async () => {
    const headers = await sessionHeaders(admin);
    const session = mockTransaction();
    const customer = new CustomerModel({
      _id: customerAccount.customerId,
      customerNumber: 'VRK-000008',
      displayName: 'Sample customer',
      userId: customerAccount.userId,
    });
    const save = vi.spyOn(customer, 'save').mockResolvedValue(customer);
    vi.spyOn(CustomerModel, 'findById').mockResolvedValue(customer);
    const suspend = vi
      .spyOn(UserModel, 'updateOne')
      .mockResolvedValue({ modifiedCount: 1 } as never);
    const revoke = vi
      .spyOn(AuthSessionModel, 'updateMany')
      .mockResolvedValue({ modifiedCount: 1 } as never);
    const audit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);
    const deleteSpy = vi.spyOn(CustomerModel, 'deleteOne');
    const deleteInvoices = vi.spyOn(InvoiceModel, 'deleteMany');
    const deletePayments = vi.spyOn(PaymentModel, 'deleteMany');
    const deleteSubscriptions = vi.spyOn(SubscriptionModel, 'deleteMany');

    const url = `/api/v1/customers/${customer.id}`;
    const result = await request(app).delete(url).set(headers);
    expect(result.status).toBe(200);
    expect(result.body.customer).toMatchObject({ id: customer.id, status: 'INACTIVE' });
    expect(customer.archivedAt).toBeInstanceOf(Date);
    expect(save).toHaveBeenCalledWith({ session });
    expect(suspend).toHaveBeenCalledWith(
      { _id: customer.userId, role: 'CUSTOMER' },
      { $set: { status: 'SUSPENDED' } },
      { session },
    );
    expect(revoke).toHaveBeenCalledWith(
      { userId: customer.userId, revokedAt: null },
      { $set: { revokedAt: customer.archivedAt } },
      { session },
    );
    expect(audit).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          actorUserId: admin.userId,
          action: 'CUSTOMER_ARCHIVED',
          entityId: customer._id,
          metadata: {
            displayName: 'SAMPLE CUSTOMER',
            customerNumber: 'VRK-000008',
            removedAt: customer.archivedAt,
            status: 'INACTIVE',
          },
        }),
      ],
      { session },
    );
    expect((await request(app).delete(url).set(headers)).status).toBe(200);
    expect(audit).toHaveBeenCalledOnce();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(deleteInvoices).not.toHaveBeenCalled();
    expect(deletePayments).not.toHaveBeenCalled();
    expect(deleteSubscriptions).not.toHaveBeenCalled();

    const lookup = vi
      .spyOn(CustomerModel, 'findOne')
      .mockImplementation(
        (filter) => chain(filter?.status === customer.status ? customer : null) as never,
      );
    const login = await request(app).post('/api/v1/auth/customer/login').send({
      customerNumber: 'VRK-000008',
      password: 'Customer8!',
    });
    expect(lookup).toHaveBeenCalledWith({ customerNumber: 'VRK-000008', status: 'ACTIVE' });
    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('restores an archived customer and existing login through the Admin unarchive endpoint', async () => {
    const headers = await sessionHeaders(admin);
    const session = mockTransaction();
    const customer = new CustomerModel({
      _id: customerAccount.customerId,
      customerNumber: 'VRK-000008',
      displayName: 'Sample customer',
      userId: customerAccount.userId,
      status: 'INACTIVE',
      archivedAt: new Date(),
    });
    const save = vi.spyOn(customer, 'save').mockResolvedValue(customer);
    vi.spyOn(CustomerModel, 'findById').mockResolvedValue(customer);
    const restoreLogin = vi.spyOn(UserModel, 'updateOne').mockResolvedValue({ modifiedCount: 1 } as never);
    const audit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    const url = `/api/v1/customers/${customer.id}/unarchive`;

    expect((await request(app).post(url).set(headers)).status).toBe(204);
    expect(customer.status).toBe('ACTIVE');
    expect(customer.archivedAt).toBeUndefined();
    expect(save).toHaveBeenCalledWith({ session });
    expect(restoreLogin).toHaveBeenCalledWith(
      { _id: customer.userId, role: 'CUSTOMER', status: 'SUSPENDED' },
      { $set: { status: 'ACTIVE' } },
      { session },
    );
    expect(audit).toHaveBeenCalledWith(
      [expect.objectContaining({ action: 'CUSTOMER_UNARCHIVED', entityId: customer._id })],
      { session },
    );
    expect((await request(app).post(url).set(headers)).status).toBe(204);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('blocks the ordinary status endpoint from reactivating a removed customer', async () => {
    mockTransaction();
    const id = customerAccount.customerId!;
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(chain({ _id: id }) as never);
    vi.spyOn(CustomerModel, 'findById').mockResolvedValue({
      status: 'INACTIVE',
      archivedAt: new Date(),
    } as never);
    await expect(setCustomerStatus(id, 'ACTIVE', employee)).rejects.toMatchObject({
      code: 'CUSTOMER_REMOVED',
    });
  });

  it('rejects a primary employee who is not assigned to the customer', async () => {
    const customerQuery = chain({
      _id: '665f00000000000000000008',
      assignedEmployeeIds: [],
      primaryEmployeeId: null,
    });
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue(customerQuery as never);
    const employeeFindSpy = vi.spyOn(EmployeeModel, 'find');
    await expect(
      updateCustomer(
        '665f00000000000000000008',
        {
          assignedEmployeeIds: ['665f00000000000000000003'],
          primaryEmployeeId: '665f00000000000000000009',
        },
        admin,
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_PRIMARY_EMPLOYEE' });
    expect(employeeFindSpy).not.toHaveBeenCalled();
  });
});

describe('customer API access boundaries', () => {
  it('requires authentication before customer records can be listed', async () => {
    const response = await request(app).get('/api/v1/customers');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('does not expose a customer self-profile mutation endpoint', async () => {
    const routePaths = customerRouter.stack.flatMap((layer) =>
      layer.route?.methods.patch ? [layer.route.path] : [],
    );
    expect(routePaths).not.toContain('/me');
  });

  it('rejects invalid search, pagination and customer input', async () => {
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        cameraCount: 0,
      }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        cameraCount: 1.5,
      }).success,
    ).toBe(false);
    expect(updateCustomerSchema.safeParse({ cameraCount: 4 }).success).toBe(true);
    expect(
      createCustomerSchema.safeParse({
        displayName: 'Asha',
        cameraCount: 4,
        subscriptionStartsAt: '2026-12-13T12:00:00.000Z',
        customPlan: {
          name: 'Special Business Plan',
          durationMonths: 5,
          pricePerCameraPaise: 150000,
        },
      }).success,
    ).toBe(true);
    expect(
      customerListQuerySchema.safeParse({ page: '0', limit: '500', unexpected: 'x' }).success,
    ).toBe(false);
    expect(createCustomerSchema.safeParse({ displayName: 'Asha' }).success).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        email: 'not-an-email',
        password: 'Asha123',
      }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: 'Asha123',
      }).success,
    ).toBe(true);
    expect(
      createCustomerSchema.safeParse({ ...requiredSubscription, displayName: 'Asha' }).success,
    ).toBe(true);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: '12345',
      }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: '1234567890123',
      }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: 'Asha123',
        installationChargePaise: 0,
      }).success,
    ).toBe(true);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: 'Asha123',
        installationChargePaise: -1,
      }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: 'Asha123',
        email: 'asha@example.test',
      }).success,
    ).toBe(true);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: 'Asha123',
        shopName: 'Asha General Store',
        shopAddress: '12 Sample Road',
      }).success,
    ).toBe(true);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: 'Asha123',
        shopName: 'S'.repeat(161),
      }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        ...requiredSubscription,
        displayName: 'Asha',
        password: 'Asha123',
        email: 'invalid-email',
      }).success,
    ).toBe(false);
    expect(
      updateCustomerSchema.safeParse({
        shopName: 'Asha General Store',
        shopAddress: '12 Sample Road',
      }).success,
    ).toBe(true);
    expect(
      updateCustomerSchema.safeParse({
        shopAddress: 'A'.repeat(1_001),
      }).success,
    ).toBe(false);
    expect(updateCustomerSchema.safeParse({ installationChargePaise: 0 }).success).toBe(true);
    expect(updateCustomerSchema.safeParse({ installationChargePaise: -1 }).success).toBe(false);
    expect(CustomerModel.schema.path('customerNumber').options.immutable).toBe(true);
    expect(new CustomerModel({ displayName: 'Shree Balaji Traders' }).displayName).toBe(
      'SHREE BALAJI TRADERS',
    );
    expect(new CustomerModel({ displayName: 'Customer' }).installationChargePaise).toBe(0);
    expect(
      new CustomerModel({ displayName: 'Customer', shopName: 'Shree Balaji Traders' }).shopName,
    ).toBe('Shree Balaji Traders');
    await expect(
      new UserModel({ role: 'CUSTOMER', passwordHash: 'hashed', status: 'INVITED' }).validate(),
    ).resolves.toBeUndefined();
    await expect(
      new UserModel({ role: 'EMPLOYEE', passwordHash: 'hashed', status: 'INVITED' }).validate(),
    ).rejects.toMatchObject({ errors: { email: expect.anything() } });
    expect(UserModel.schema.indexes().find(([fields]) => 'email' in fields)?.[1]).toMatchObject({
      unique: true,
      sparse: true,
      name: 'users_email_unique',
    });
    expect(
      CustomerModel.schema.indexes().find(([fields]) => 'customerNumber' in fields)?.[1],
    ).toMatchObject({ unique: true, sparse: true, name: 'customers_number_unique' });
  });
});
