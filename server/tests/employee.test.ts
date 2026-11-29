import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Types } from 'mongoose';
import { app } from '../src/app.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { hashPassword, verifyPassword } from '../src/modules/auth/auth.crypto.js';
import {
  AuthSessionModel,
  EmployeeCounterModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import {
  createEmployeeAccount,
  getOwnEmployeeProfile,
  updateEmployee,
  setEmployeeStatus,
  resetEmployeePassword,
} from '../src/modules/employees/employee.service.js';
import {
  ensureEmployeeIdentifiers,
  formatEmployeeCode,
} from '../src/modules/employees/employee-id.js';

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
    const temporaryPassword = 'EmpPass8!';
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
    vi.spyOn(EmployeeCounterModel, 'updateOne').mockResolvedValue({} as never);
    vi.spyOn(EmployeeCounterModel, 'findOneAndUpdate').mockResolvedValue({ value: 1 } as never);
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
    expect(result).toEqual({
      employeeId: employee.id,
      employeeCode: 'VRK-EMP01',
      email: user.email,
    });
    expect(result).not.toHaveProperty('passwordHash');
    expect(AuditLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'AUTH_EMPLOYEE_CREATED',
        entityType: 'Employee',
        entityId: employee._id,
      }),
    );
  });

  it('allocates different employee IDs atomically during concurrent account creation', async () => {
    let counter = 0;
    let userSequence = 30;
    vi.spyOn(UserModel, 'exists').mockResolvedValue(null);
    vi.spyOn(UserModel, 'create').mockImplementation(
      async (input) =>
        ({
          _id: `665f0000000000000000${String(userSequence++).padStart(4, '0')}`,
          email: input.email,
          status: 'INVITED',
          save: vi.fn().mockResolvedValue(undefined),
        }) as never,
    );
    vi.spyOn(EmployeeCounterModel, 'updateOne').mockResolvedValue({} as never);
    vi.spyOn(EmployeeCounterModel, 'findOneAndUpdate').mockImplementation(
      async () =>
        ({
          value: ++counter,
        }) as never,
    );
    vi.spyOn(EmployeeModel, 'create').mockImplementation(
      async (input) =>
        ({
          ...input,
          _id: new Types.ObjectId(),
          id: new Types.ObjectId().toString(),
        }) as never,
    );
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const created = await Promise.all([
      createEmployeeAccount(
        {
          email: 'one@example.test',
          displayName: 'Employee One',
          permissions: [],
          temporaryPassword: 'EmpPass8!',
        },
        '665f00000000000000000009',
      ),
      createEmployeeAccount(
        {
          email: 'two@example.test',
          displayName: 'Employee Two',
          permissions: [],
          temporaryPassword: 'EmpPass9!',
        },
        '665f00000000000000000009',
      ),
    ]);

    expect(created.map((employee) => employee.employeeCode).sort()).toEqual([
      'VRK-EMP01',
      'VRK-EMP02',
    ]);
  });

  it('formats sequence values and rejects duplicate or malformed legacy employee IDs', async () => {
    expect(formatEmployeeCode(1)).toBe('VRK-EMP01');
    expect(formatEmployeeCode(12)).toBe('VRK-EMP12');
    expect(formatEmployeeCode(100)).toBe('VRK-EMP100');
    expect(() => formatEmployeeCode(0)).toThrow('Employee ID sequence is invalid.');

    vi.spyOn(EmployeeModel.collection, 'updateMany').mockResolvedValue({} as never);
    vi.spyOn(EmployeeModel.collection, 'createIndex').mockResolvedValue('employees_code_unique');
    const existingQuery = {
      select: vi.fn().mockReturnThis(),
      lean: vi
        .fn()
        .mockResolvedValue([{ employeeCode: 'VRK-EMP01' }, { employeeCode: 'VRK-EMP01' }]),
    };
    vi.spyOn(EmployeeModel, 'find').mockReturnValue(existingQuery as never);
    await expect(ensureEmployeeIdentifiers()).rejects.toThrow(/invalid or duplicated/);
    expect(EmployeeModel.collection.createIndex).not.toHaveBeenCalled();
  });

  it('declares the employee code immutable and uniquely indexed', () => {
    expect(EmployeeModel.schema.path('employeeCode')?.options.immutable).toBe(true);
    expect(EmployeeModel.schema.indexes()).toContainEqual([
      { employeeCode: 1 },
      expect.objectContaining({ unique: true, sparse: true, name: 'employees_code_unique' }),
    ]);
  });

  it('backfills existing employee profiles without touching their other fields', async () => {
    vi.spyOn(EmployeeModel.collection, 'updateMany').mockResolvedValue({} as never);
    const existingQuery = {
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([{ employeeCode: 'VRK-EMP08' }]),
    };
    const legacyRecords = [{ _id: 'employee-oldest' }, { _id: 'employee-next' }];
    const missingQuery = {
      select: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      cursor: vi.fn().mockReturnValue({
        async *[Symbol.asyncIterator]() {
          yield* legacyRecords;
        },
      }),
    };
    vi.spyOn(EmployeeModel, 'find').mockImplementation((filter) =>
      (filter as { employeeCode?: { $exists?: boolean } }).employeeCode?.$exists === false
        ? (missingQuery as never)
        : (existingQuery as never),
    );
    vi.spyOn(EmployeeModel.collection, 'createIndex').mockResolvedValue('employees_code_unique');
    vi.spyOn(EmployeeCounterModel, 'updateOne').mockResolvedValue({} as never);
    let counter = 8;
    vi.spyOn(EmployeeCounterModel, 'findOneAndUpdate').mockImplementation(
      async () =>
        ({
          value: ++counter,
        }) as never,
    );
    const update = vi
      .spyOn(EmployeeModel.collection, 'updateOne')
      .mockResolvedValue({ modifiedCount: 1 } as never);
    vi.spyOn(EmployeeModel, 'countDocuments').mockResolvedValue(0);

    await expect(ensureEmployeeIdentifiers()).resolves.toEqual({ assigned: 2, existing: 1 });
    expect(update).toHaveBeenNthCalledWith(
      1,
      { _id: 'employee-oldest', employeeCode: { $exists: false } },
      { $set: { employeeCode: 'VRK-EMP09' } },
    );
    expect(update).toHaveBeenNthCalledWith(
      2,
      { _id: 'employee-next', employeeCode: { $exists: false } },
      { $set: { employeeCode: 'VRK-EMP10' } },
    );
    expect(EmployeeModel.collection.createIndex).toHaveBeenCalledWith(
      { employeeCode: 1 },
      { unique: true, sparse: true, name: 'employees_code_unique' },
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
          temporaryPassword: 'EmpPass8!',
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
      updateEmployee(
        String(employeeDoc._id),
        { displayName: 'New name', phone: '222', permissions: ['dashboard:read'] },
        employeeAuth.userId,
      ),
    ).resolves.toMatchObject({ displayName: 'New name', permissions: ['dashboard:read'] });
    expect(find).toHaveBeenCalledWith(String(employeeDoc._id));
    expect(employeeDoc.save).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: employeeAuth.userId,
        entityId: employeeDoc._id,
        metadata: expect.objectContaining({
          changes: expect.objectContaining({
            displayName: expect.any(Object),
            phone: expect.any(Object),
            permissions: expect.any(Object),
          }),
        }),
      }),
    );
  });

  it('rejects employee permissions outside the administrator grant list', async () => {
    const exists = vi.spyOn(UserModel, 'exists');
    await expect(
      createEmployeeAccount(
        {
          email: 'employee@example.test',
          displayName: 'Employee',
          permissions: ['users:invite'],
          temporaryPassword: 'EmpPass8!',
        },
        employeeAuth.userId,
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_PERMISSION' });
    expect(exists).not.toHaveBeenCalled();
  });

  it('deactivates the employee and revokes active sessions', async () => {
    const employeeDoc = {
      _id: employeeAuth.employeeId,
      userId: employeeAuth.userId,
      status: 'ACTIVE',
      save: vi.fn().mockResolvedValue(undefined),
    };
    const userDoc = {
      _id: employeeAuth.userId,
      role: 'EMPLOYEE',
      status: 'ACTIVE',
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(EmployeeModel, 'findById').mockResolvedValue(employeeDoc as never);
    vi.spyOn(UserModel, 'findById').mockResolvedValue(userDoc as never);
    const revoke = vi
      .spyOn(AuthSessionModel, 'updateMany')
      .mockResolvedValue({ modifiedCount: 2 } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);
    await expect(
      setEmployeeStatus(String(employeeDoc._id), 'INACTIVE', '665f00000000000000000009'),
    ).resolves.toEqual({ status: 'INACTIVE' });
    expect(employeeDoc.status).toBe('INACTIVE');
    expect(userDoc.status).toBe('SUSPENDED');
    expect(revoke).toHaveBeenCalledWith(
      { userId: userDoc._id, revokedAt: null },
      expect.objectContaining({ $set: expect.objectContaining({ revokedAt: expect.any(Date) }) }),
    );
  });
});

describe('admin employee password reset', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sets a bcrypt password, revokes active sessions, and audits the Admin reset', async () => {
    const employeeId = '665f00000000000000000020';
    const employeeUserId = '665f00000000000000000021';
    const profileQuery = {
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ _id: employeeId, userId: employeeUserId }),
    };
    vi.spyOn(EmployeeModel, 'findById').mockReturnValue(profileQuery as never);
    const user = {
      _id: employeeUserId,
      passwordHash: await hashPassword('OldPass8'),
      mustChangePassword: true,
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(UserModel, 'findOne').mockResolvedValue(user as never);
    const revoke = vi.spyOn(AuthSessionModel, 'updateMany').mockResolvedValue({} as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    await expect(
      resetEmployeePassword(employeeId, 'NewPass8', '665f00000000000000000001'),
    ).resolves.toEqual({ reset: true });

    expect(user.passwordHash).not.toBe('NewPass8');
    await expect(verifyPassword('NewPass8', user.passwordHash)).resolves.toBe(true);
    expect(user.mustChangePassword).toBe(false);
    expect(revoke).toHaveBeenCalledWith(
      { userId: employeeUserId, revokedAt: null },
      { $set: { revokedAt: expect.any(Date) } },
    );
    expect(AuditLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: '665f00000000000000000001',
        action: 'EMPLOYEE_PASSWORD_RESET_BY_ADMIN',
        entityId: employeeId,
      }),
    );
  });
});
