import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { verifyPassword } from '../src/modules/auth/auth.crypto.js';
import { AuthSessionModel, EmployeeModel, UserModel } from '../src/modules/identity/identity.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import {
  createEmployeeAccount,
  getOwnEmployeeProfile,
  updateEmployee,
  setEmployeeStatus,
} from '../src/modules/employees/employee.service.js';

const employeeAuth: AuthContext = {
  userId: '665f00000000000000000001',
  employeeId: '665f00000000000000000002',
  sessionId: 'portal-session',
  role: 'EMPLOYEE',
  permissions: ['customers:read'],
};

describe('employee portal profile access', () => {
  afterEach(() => vi.restoreAllMocks());

  it('denies non-employee roles before querying employee profile data', async () => {
    const find = vi.spyOn(EmployeeModel, 'findOne');
    await expect(
      getOwnEmployeeProfile({
        ...employeeAuth,
        role: 'CUSTOMER',
        customerId: '665f00000000000000000003',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(find).not.toHaveBeenCalled();
  });

  it('requires an authenticated employee session for portal profile routes', async () => {
    const profile = await request(app).get('/api/v1/employees/me');
    const update = await request(app)
      .patch('/api/v1/employees/me')
      .send({ displayName: 'New Name' });
    const create = await request(app).post('/api/v1/employees').send({});
    expect(profile.status).toBe(401);
    expect(update.status).toBe(401);
    expect(create.status).toBe(401);
  });

  it('creates an employee with a hashed temporary password and requires first-login change', async () => {
    const temporaryPassword = 'Temp password 2026!';
    const user = {
      _id: employeeAuth.userId,
      id: employeeAuth.userId,
      email: 'new.employee@example.test',
      status: 'INVITED',
      save: vi.fn().mockResolvedValue(undefined),
    };
    const employee = { _id: employeeAuth.employeeId, id: employeeAuth.employeeId };
    vi.spyOn(UserModel, 'exists').mockResolvedValue(null);
    const createUser = vi.spyOn(UserModel, 'create').mockResolvedValue(user as never);
    vi.spyOn(EmployeeModel, 'create').mockResolvedValue(employee as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await createEmployeeAccount(
      {
        email: ' New.Employee@example.test ',
        displayName: 'New Employee',
        permissions: ['customers:read'],
        temporaryPassword,
      },
      '665f00000000000000000009',
    );

    expect(createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'new.employee@example.test',
        role: 'EMPLOYEE',
        status: 'INVITED',
        mustChangePassword: true,
        passwordHash: expect.stringMatching(/^\$2/),
      }),
    );
    const createInput = createUser.mock.calls[0]?.[0] as { passwordHash: string };
    await expect(verifyPassword(temporaryPassword, createInput.passwordHash)).resolves.toBe(true);
    expect(user.status).toBe('ACTIVE');
    expect(user.save).toHaveBeenCalledOnce();
    expect(result).toEqual({ employeeId: employee.id, email: user.email });
    expect(result).not.toHaveProperty('passwordHash');
    expect(AuditLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'AUTH_EMPLOYEE_CREATED',
        entityType: 'Employee',
        entityId: employee._id,
      }),
    );
  });

  it('rejects duplicate employee login emails before creating credentials', async () => {
    vi.spyOn(UserModel, 'exists').mockResolvedValue({ _id: employeeAuth.userId } as never);
    const createUser = vi.spyOn(UserModel, 'create');

    await expect(
      createEmployeeAccount(
        {
          email: 'existing@example.test',
          displayName: 'Existing Employee',
          permissions: [],
          temporaryPassword: 'Temp password 2026!',
        },
        '665f00000000000000000009',
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'ACCOUNT_EXISTS' });
    expect(createUser).not.toHaveBeenCalled();
  });

  it('binds employee profile lookup to both authenticated user and employee IDs', async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ displayName: 'Employee', permissions: ['customers:read'] }),
    };
    const find = vi.spyOn(EmployeeModel, 'findOne').mockReturnValue(query as never);
    await expect(getOwnEmployeeProfile(employeeAuth)).resolves.toMatchObject({
      displayName: 'Employee',
    });
    expect(find).toHaveBeenCalledWith({
      _id: employeeAuth.employeeId,
      userId: employeeAuth.userId,
      status: 'ACTIVE',
    });
  });

  it('allows admin-managed profile and permission changes and records the changed fields', async () => {
    const employeeDoc = {
      _id: employeeAuth.employeeId,
      displayName: 'Old name',
      phone: '111',
      permissions: ['customers:read'],
      save: vi.fn().mockResolvedValue(undefined),
    };
    const find = vi.spyOn(EmployeeModel, 'findById').mockResolvedValue(employeeDoc as never);
    const audit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    await expect(
      updateEmployee(String(employeeDoc._id), { displayName: 'New name', phone: '222', permissions: ['dashboard:read'] }, employeeAuth.userId),
    ).resolves.toMatchObject({ displayName: 'New name', permissions: ['dashboard:read'] });
    expect(find).toHaveBeenCalledWith(String(employeeDoc._id));
    expect(employeeDoc.save).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: employeeAuth.userId, entityId: employeeDoc._id, metadata: expect.objectContaining({ changes: expect.objectContaining({ displayName: expect.any(Object), phone: expect.any(Object), permissions: expect.any(Object) }) }) }),
    );
  });

  it('rejects employee permissions outside the administrator grant list', async () => {
    const exists = vi.spyOn(UserModel, 'exists');
    await expect(createEmployeeAccount({ email: 'employee@example.test', displayName: 'Employee', permissions: ['users:invite'], temporaryPassword: 'Temp password 2026!' }, employeeAuth.userId)).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_PERMISSION' });
    expect(exists).not.toHaveBeenCalled();
  });

  it('deactivates the employee and revokes active sessions', async () => {
    const employeeDoc = { _id: employeeAuth.employeeId, userId: employeeAuth.userId, status: 'ACTIVE', save: vi.fn().mockResolvedValue(undefined) };
    const userDoc = { _id: employeeAuth.userId, role: 'EMPLOYEE', status: 'ACTIVE', save: vi.fn().mockResolvedValue(undefined) };
    vi.spyOn(EmployeeModel, 'findById').mockResolvedValue(employeeDoc as never);
    vi.spyOn(UserModel, 'findById').mockResolvedValue(userDoc as never);
    const revoke = vi.spyOn(AuthSessionModel, 'updateMany').mockResolvedValue({ modifiedCount: 2 } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);
    await expect(setEmployeeStatus(String(employeeDoc._id), 'INACTIVE', '665f00000000000000000009')).resolves.toEqual({ status: 'INACTIVE' });
    expect(employeeDoc.status).toBe('INACTIVE');
    expect(userDoc.status).toBe('SUSPENDED');
    expect(revoke).toHaveBeenCalledWith({ userId: userDoc._id, revokedAt: null }, expect.objectContaining({ $set: expect.objectContaining({ revokedAt: expect.any(Date) }) }));
  });
});
