import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { verifyPassword } from '../src/modules/auth/auth.crypto.js';
import { CustomerModel, EmployeeModel, UserModel } from '../src/modules/identity/identity.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import {
  archiveCustomer,
  createCustomer,
  getCustomer,
  listCustomers,
  updateCustomer,
} from '../src/modules/customers/customer.service.js';
import {
  createCustomerSchema,
  customerListQuerySchema,
} from '../src/modules/customers/customer.schemas.js';

vi.mock('../src/modules/auth/auth.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/auth.service.js')>();
  return { ...actual, requestEmailChange: vi.fn() };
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
  permissions: ['customers:read', 'customers:update'],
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

  it('limits employee customer searches to assigned records and paginates', async () => {
    const query = chain([]);
    vi.spyOn(CustomerModel, 'find').mockReturnValue(query as never);
    vi.spyOn(CustomerModel, 'countDocuments').mockResolvedValue(0);

    const result = await listCustomers(employee, {
      q: 'Asha',
      status: 'ACTIVE',
      page: 2,
      limit: 10,
    });

    expect(CustomerModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ assignedEmployeeIds: employee.employeeId, status: 'ACTIVE' }),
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

  it('lets every employee create a customer with a hashed temporary password', async () => {
    const temporaryPassword = 'Temporary Customer 2026!';
    const user = {
      _id: '665f00000000000000000004',
      id: '665f00000000000000000004',
      email: 'asha@example.test',
      status: 'INVITED',
      save: vi.fn().mockResolvedValue(undefined),
    };
    const customer = {
      _id: '665f00000000000000000005',
      id: '665f00000000000000000005',
    };
    vi.spyOn(UserModel, 'exists').mockResolvedValue(null);
    vi.spyOn(CustomerModel, 'exists').mockResolvedValue(null);
    const createUser = vi.spyOn(UserModel, 'create').mockResolvedValue(user as never);
    const createProfile = vi.spyOn(CustomerModel, 'create').mockResolvedValue(customer as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await createCustomer(
      {
        displayName: 'Asha Rao',
        email: 'asha@example.test',
        temporaryPassword,
      },
      { ...employee, permissions: [] },
    );

    expect(createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'asha@example.test',
        role: 'CUSTOMER',
        status: 'INVITED',
        mustChangePassword: true,
        passwordHash: expect.stringMatching(/^\$2/),
      }),
    );
    const createInput = createUser.mock.calls[0]?.[0] as { passwordHash: string };
    await expect(verifyPassword(temporaryPassword, createInput.passwordHash)).resolves.toBe(true);
    expect(user.status).toBe('ACTIVE');
    expect(user.save).toHaveBeenCalledOnce();
    expect(createProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: user._id,
        email: 'asha@example.test',
        assignedEmployeeIds: [employee.employeeId],
        primaryEmployeeId: employee.employeeId,
      }),
    );
    expect(result).toEqual({ customerId: customer.id, email: user.email });
    expect(result).not.toHaveProperty('passwordHash');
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

  it('allows Admin to update the profile and a valid primary assignment', async () => {
    const employeeId = '665f00000000000000000003';
    const currentQuery = chain({
      _id: '665f00000000000000000008',
      assignedEmployeeIds: [],
      primaryEmployeeId: null,
    });
    const resultQuery = chain({
      _id: '665f00000000000000000008',
      displayName: 'Updated customer',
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
        assignedEmployeeIds: [employeeId],
        primaryEmployeeId: employeeId,
      },
      admin,
    );

    expect(result.displayName).toBe('Updated customer');
    expect(updateSpy).toHaveBeenCalledWith(
      '665f00000000000000000008',
      {
        $set: {
          displayName: 'Updated customer',
          assignedEmployeeIds: [employeeId],
          primaryEmployeeId: employeeId,
        },
      },
      { returnDocument: 'after', runValidators: true },
    );
  });

  it('archives without deleting the customer profile', async () => {
    const customer = {
      _id: '665f00000000000000000008',
      status: 'ACTIVE',
      userId: null,
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(CustomerModel, 'findById').mockResolvedValue(customer as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);
    const deleteSpy = vi.spyOn(CustomerModel, 'deleteOne');

    const result = await archiveCustomer(customer._id, admin);

    expect(result.status).toBe('INACTIVE');
    expect(customer.save).toHaveBeenCalledOnce();
    expect(deleteSpy).not.toHaveBeenCalled();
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

  it('rejects invalid search, pagination and customer input', () => {
    expect(
      customerListQuerySchema.safeParse({ page: '0', limit: '500', unexpected: 'x' }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({ displayName: 'Asha', email: 'not-an-email' }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({ displayName: 'Asha', email: 'asha@example.test' }).success,
    ).toBe(false);
    expect(
      createCustomerSchema.safeParse({
        displayName: 'Asha',
        email: 'asha@example.test',
        temporaryPassword: 'Strong temporary password 2026!',
      }).success,
    ).toBe(true);
  });
});
