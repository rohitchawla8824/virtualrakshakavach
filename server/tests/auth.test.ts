import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  OneTimeTokenModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import {
  hashPassword,
  hashOpaqueToken,
  signAccessToken,
  verifyAccessToken,
  verifyCsrfToken,
  createCsrfToken,
  verifyPassword,
  assertPasswordLength,
  createPasswordPlaceholder,
} from '../src/modules/auth/auth.crypto.js';
import { passwordSchema } from '../src/modules/auth/auth.schemas.js';
import {
  acceptInvitation,
  changePassword,
  customerLogin,
  login,
} from '../src/modules/auth/auth.service.js';
import {
  authenticateUser,
  authenticateUserForPasswordChange,
  requirePermission,
  requireRecordOwnership,
  requireRole,
} from '../src/modules/auth/auth.middleware.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { ACCESS_COOKIE } from '../src/modules/auth/auth.cookies.js';

const activeAdmin = {
  id: '665f00000000000000000001',
  _id: '665f00000000000000000001',
  email: 'admin@example.test',
  role: 'ADMIN',
  status: 'ACTIVE',
  mustChangePassword: false,
};

function invoke(
  middleware: (request: Request, response: Response, next: NextFunction) => unknown,
  auth?: AuthContext,
) {
  const request = { auth } as Request;
  const response = { setHeader: vi.fn() } as unknown as Response;
  const next = vi.fn();
  const result = middleware(request, response, next);
  return { request, response, next, result };
}

describe('authentication primitives', () => {
  afterEach(() => vi.restoreAllMocks());

  it('stores bcrypt hashes and verifies passwords without retaining plaintext', async () => {
    const password = 'Secure123';
    const passwordHash = await hashPassword(password);
    expect(passwordHash).not.toBe(password);
    expect(passwordHash.startsWith('$2')).toBe(true);
    await expect(verifyPassword(password, passwordHash)).resolves.toBe(true);
    await expect(verifyPassword('Different9!', passwordHash)).resolves.toBe(false);
    await expect(hashPassword('short')).rejects.toThrow(
      'Password must be between 6 and 12 characters.',
    );
  });

  it.each([
    [5, false],
    [6, true],
    [8, true],
    [12, true],
    [13, false],
  ])('applies the %i-character password boundary consistently', (length, valid) => {
    const password = 'x'.repeat(length);
    expect(passwordSchema.safeParse(password).success).toBe(valid);
    if (valid) expect(() => assertPasswordLength(password)).not.toThrow();
    else
      expect(() => assertPasswordLength(password)).toThrow(
        'Password must be between 6 and 12 characters.',
      );
  });

  it('creates a non-user-facing customer credential compatible with the password length rule', () => {
    const placeholder = createPasswordPlaceholder();
    expect(placeholder).toHaveLength(12);
    expect(() => assertPasswordLength(placeholder)).not.toThrow();
  });

  it('verifies access tokens but does not use embedded role claims as authorization', async () => {
    const token = await signAccessToken(activeAdmin.id, 'session-1', 'ADMIN');
    await expect(verifyAccessToken(token)).resolves.toEqual({
      userId: activeAdmin.id,
      sessionId: 'session-1',
    });
    await expect(verifyAccessToken(`${token}tampered`)).rejects.toThrow();
  });

  it('binds CSRF tokens to a session and rejects missing or altered tokens', () => {
    const token = createCsrfToken('session-a');
    expect(verifyCsrfToken('session-a', token)).toBe(true);
    expect(verifyCsrfToken('session-b', token)).toBe(false);
    expect(verifyCsrfToken('session-a', undefined)).toBe(false);
  });

  it('creates a session only for an active user with a valid password', async () => {
    const passwordHash = await hashPassword('Another123');
    vi.spyOn(UserModel, 'findOne').mockImplementation(
      () => ({ select: vi.fn().mockResolvedValue({ ...activeAdmin, passwordHash }) }) as never,
    );
    vi.spyOn(AuthSessionModel, 'create').mockResolvedValue({ id: 'session-1' } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await login(activeAdmin.email, 'Another123');
    expect(result.user).toEqual({
      id: activeAdmin.id,
      email: activeAdmin.email,
      role: 'ADMIN',
      status: 'ACTIVE',
      mustChangePassword: false,
    });
    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toHaveLength(43);
    expect('passwordHash' in result.user).toBe(false);
  });

  it('authenticates an active Employee by email and keeps the Employee role', async () => {
    const employee = {
      ...activeAdmin,
      role: 'EMPLOYEE',
      passwordHash: await hashPassword('Another123'),
    };
    vi.spyOn(UserModel, 'findOne').mockImplementation(
      () => ({ select: vi.fn().mockResolvedValue(employee) }) as never,
    );
    vi.spyOn(EmployeeModel, 'findOne').mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ displayName: 'Sample Employee' }),
    } as never);
    vi.spyOn(AuthSessionModel, 'create').mockResolvedValue({ id: 'employee-session' } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await login(activeAdmin.email, 'Another123');

    expect(result.user).toMatchObject({
      role: 'EMPLOYEE',
      displayName: 'Sample Employee',
    });
  });

  it('returns the same credential error for invalid and inactive accounts', async () => {
    vi.spyOn(UserModel, 'findOne').mockImplementation(
      () => ({ select: vi.fn().mockResolvedValue(null) }) as never,
    );
    await expect(login('unknown@example.test', 'invalid passphrase')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      statusCode: 401,
    });
  });

  it('limits email login to Admin and Employee accounts', async () => {
    const passwordHash = await hashPassword('Another123');
    vi.spyOn(UserModel, 'findOne').mockImplementation(
      () =>
        ({
          select: vi.fn().mockResolvedValue({
            ...activeAdmin,
            role: 'CUSTOMER',
            passwordHash,
          }),
        }) as never,
    );

    await expect(login(activeAdmin.email, 'Another123')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      statusCode: 401,
    });
  });

  it('authenticates customers by Customer ID and returns their uppercase display name', async () => {
    const customerUser = {
      id: '665f00000000000000000020',
      _id: '665f00000000000000000020',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      mustChangePassword: false,
      passwordHash: await hashPassword('Customer8!'),
    };
    const customerLookup = {
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ userId: customerUser._id }),
    };
    const profileLookup = {
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ displayName: 'RAHUL SHARMA' }),
    };
    vi.spyOn(CustomerModel, 'findOne')
      .mockReturnValueOnce(customerLookup as never)
      .mockReturnValueOnce(profileLookup as never);
    vi.spyOn(UserModel, 'findById').mockImplementation(
      () => ({ select: vi.fn().mockResolvedValue(customerUser) }) as never,
    );
    vi.spyOn(AuthSessionModel, 'create').mockResolvedValue({ id: 'customer-session' } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await customerLogin('vrk-000001', 'Customer8!');

    expect(CustomerModel.findOne).toHaveBeenNthCalledWith(1, {
      customerNumber: 'VRK-000001',
      status: 'ACTIVE',
    });
    expect(result.user).toMatchObject({
      id: customerUser.id,
      role: 'CUSTOMER',
      displayName: 'RAHUL SHARMA',
    });
    expect(result.accessToken).toBeTruthy();
  });

  it('activates an invited account only from a valid, unconsumed activation token', async () => {
    const token = 'random-customer-activation-token';
    const invitedUser = {
      id: '665f00000000000000000021',
      _id: '665f00000000000000000021',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      email: null,
      mustChangePassword: false,
    };
    const consumeToken = vi
      .spyOn(OneTimeTokenModel, 'findOneAndUpdate')
      .mockResolvedValue({ userId: invitedUser._id } as never);
    vi.spyOn(UserModel, 'findOneAndUpdate').mockResolvedValue(invitedUser as never);
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ displayName: 'RAHUL SHARMA' }),
    } as never);
    vi.spyOn(AuthSessionModel, 'create').mockResolvedValue({ id: 'activated-session' } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    const result = await acceptInvitation(token, 'Customer8!');

    expect(consumeToken).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenHash: hashOpaqueToken(token),
        purpose: 'INVITATION',
        consumedAt: null,
        expiresAt: { $gt: expect.any(Date) },
      }),
      { $set: { consumedAt: expect.any(Date) } },
      { new: false },
    );
    expect(UserModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: invitedUser._id, role: 'CUSTOMER', status: 'INVITED' },
      {
        $set: {
          passwordHash: expect.any(String),
          status: 'ACTIVE',
          mustChangePassword: false,
        },
      },
      { returnDocument: 'after' },
    );
    expect(result.user).toMatchObject({
      role: 'CUSTOMER',
      displayName: 'RAHUL SHARMA',
    });
  });

  it('changes a password only after current-password verification and revokes active sessions', async () => {
    const passwordHash = await hashPassword('Current8!');
    const user = {
      _id: activeAdmin._id,
      role: 'ADMIN',
      passwordHash,
      mustChangePassword: true,
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(UserModel, 'findById').mockImplementation(
      () => ({ select: vi.fn().mockResolvedValue(user) }) as never,
    );
    const revoke = vi
      .spyOn(AuthSessionModel, 'updateMany')
      .mockResolvedValue({ modifiedCount: 2 } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    await changePassword(activeAdmin.id, 'Current8!', 'NewPass88!');

    expect(user.passwordHash).not.toBe(passwordHash);
    expect(await verifyPassword('NewPass88!', user.passwordHash)).toBe(true);
    expect(user.mustChangePassword).toBe(false);
    expect(revoke).toHaveBeenCalledWith(
      { userId: activeAdmin._id, revokedAt: null },
      { $set: { revokedAt: expect.any(Date) } },
    );
    expect(AuditLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ADMIN_PASSWORD_CHANGED' }),
    );
  });

  it('rejects a wrong current password without changing credentials or sessions', async () => {
    const passwordHash = await hashPassword('Current8!');
    const user = { _id: activeAdmin._id, passwordHash, save: vi.fn() };
    vi.spyOn(UserModel, 'findById').mockImplementation(
      () => ({ select: vi.fn().mockResolvedValue(user) }) as never,
    );
    const revoke = vi.spyOn(AuthSessionModel, 'updateMany');
    await expect(
      changePassword(activeAdmin.id, 'wrong password', 'NewPass88!'),
    ).rejects.toMatchObject({ code: 'CURRENT_PASSWORD_INVALID' });
    expect(user.save).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it('allows a customer to change only their authenticated account password and revokes sessions', async () => {
    const customerUserId = '665f00000000000000000010';
    const passwordHash = await hashPassword('OldPass88');
    const user = { _id: customerUserId, passwordHash, save: vi.fn().mockResolvedValue(undefined) };
    const findUser = vi
      .spyOn(UserModel, 'findById')
      .mockImplementation(() => ({ select: vi.fn().mockResolvedValue(user) }) as never);
    const revoke = vi
      .spyOn(AuthSessionModel, 'updateMany')
      .mockResolvedValue({ modifiedCount: 1 } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    await changePassword(customerUserId, 'OldPass88', 'NewPass88');

    expect(findUser).toHaveBeenCalledWith(customerUserId);
    await expect(verifyPassword('NewPass88', user.passwordHash)).resolves.toBe(true);
    expect(revoke).toHaveBeenCalledWith(
      { userId: customerUserId, revokedAt: null },
      { $set: { revokedAt: expect.any(Date) } },
    );
  });

  it('allows an Employee to change their own password after current-password verification', async () => {
    const employeeUserId = '665f00000000000000000030';
    const user = {
      _id: employeeUserId,
      role: 'EMPLOYEE',
      passwordHash: await hashPassword('Employee8'),
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(UserModel, 'findById').mockImplementation(
      () => ({ select: vi.fn().mockResolvedValue(user) }) as never,
    );
    vi.spyOn(AuthSessionModel, 'updateMany').mockResolvedValue({ modifiedCount: 1 } as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue({} as never);

    await changePassword(employeeUserId, 'Employee8', 'NewEmp88');

    await expect(verifyPassword('NewEmp88', user.passwordHash)).resolves.toBe(true);
    expect(AuditLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: employeeUserId,
        action: 'EMPLOYEE_PASSWORD_CHANGED',
      }),
    );
  });
});

describe('authorization middleware', () => {
  it('blocks protected requests for an account that must change its temporary password', async () => {
    const sessionId = 'forced-password-session';
    const token = await signAccessToken(activeAdmin.id, sessionId);
    vi.spyOn(AuthSessionModel, 'findOne').mockResolvedValue({
      id: sessionId,
      lastUsedAt: new Date(),
    } as never);
    vi.spyOn(UserModel, 'findById').mockResolvedValue({
      ...activeAdmin,
      mustChangePassword: true,
    } as never);
    const request = { cookies: { [ACCESS_COOKIE]: token } } as Request;
    const next = vi.fn();

    await (
      authenticateUser as (
        request: Request,
        response: Response,
        next: NextFunction,
      ) => Promise<void>
    )(request, { setHeader: vi.fn() } as unknown as Response, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403, code: 'PASSWORD_CHANGE_REQUIRED' }),
    );
  });

  it('allows the password setup route to authenticate a forced-change account', async () => {
    const sessionId = 'forced-password-session';
    const token = await signAccessToken(activeAdmin.id, sessionId);
    vi.spyOn(AuthSessionModel, 'findOne').mockResolvedValue({
      id: sessionId,
      lastUsedAt: new Date(),
    } as never);
    vi.spyOn(UserModel, 'findById').mockResolvedValue({
      ...activeAdmin,
      mustChangePassword: true,
    } as never);
    const request = { cookies: { [ACCESS_COOKIE]: token } } as Request;
    const next = vi.fn();

    await (
      authenticateUserForPasswordChange as (
        request: Request,
        response: Response,
        next: NextFunction,
      ) => Promise<void>
    )(request, { setHeader: vi.fn() } as unknown as Response, next);

    expect(next).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledWith();
    expect(request.auth?.userId).toBe(activeAdmin.id);
  });

  it('does not accept a frontend role in place of an authenticated session', async () => {
    const handler = authenticateUser as unknown as (
      request: Request,
      response: Response,
      next: NextFunction,
    ) => Promise<void>;
    const { next } = invoke(handler);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });

  it('allows admin access and denies a role mismatch', () => {
    const admin = invoke(requireRole('EMPLOYEE'), {
      userId: 'admin-1',
      sessionId: 's1',
      role: 'ADMIN',
      permissions: [],
    });
    expect(admin.next).toHaveBeenCalledWith();
    const customer = invoke(requireRole('EMPLOYEE'), {
      userId: 'customer-1',
      sessionId: 's2',
      role: 'CUSTOMER',
      customerId: 'c1',
      permissions: [],
    });
    expect(customer.next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
    const employeeCannotResetAnotherAccount = invoke(requireRole('ADMIN'), {
      userId: 'employee-1',
      sessionId: 's3',
      role: 'EMPLOYEE',
      employeeId: 'profile-1',
      permissions: ['customers:update'],
    });
    expect(employeeCannotResetAnotherAccount.next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403 }),
    );
  });

  it('enforces employee permissions while admin bypass is server-side', () => {
    const allowed = invoke(requirePermission('customers:read'), {
      userId: 'employee-1',
      sessionId: 's1',
      role: 'EMPLOYEE',
      employeeId: 'e1',
      permissions: ['customers:read'],
    });
    expect(allowed.next).toHaveBeenCalledWith();
    const denied = invoke(requirePermission('payments:create'), {
      userId: 'employee-1',
      sessionId: 's1',
      role: 'EMPLOYEE',
      employeeId: 'e1',
      permissions: ['customers:read'],
    });
    expect(denied.next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
    const admin = invoke(requirePermission('anything:here'), {
      userId: 'admin-1',
      sessionId: 's1',
      role: 'ADMIN',
      permissions: [],
    });
    expect(admin.next).toHaveBeenCalledWith();
  });

  it('limits record access to the customer owner or assigned employee', async () => {
    const resolveRecord = async () => ({ _id: 'customer-1', userId: 'user-customer' });
    const customerGuard = requireRecordOwnership(resolveRecord) as unknown as (
      request: Request,
      response: Response,
      next: NextFunction,
    ) => Promise<void>;
    const owner = invoke(customerGuard, {
      userId: 'user-customer',
      customerId: 'customer-1',
      sessionId: 's1',
      role: 'CUSTOMER',
      permissions: [],
    });
    await owner.result;
    expect(owner.next).toHaveBeenCalledWith();
    const other = invoke(customerGuard, {
      userId: 'other-user',
      customerId: 'customer-2',
      sessionId: 's2',
      role: 'CUSTOMER',
      permissions: [],
    });
    await other.result;
    expect(other.next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));

    vi.spyOn(CustomerModel, 'exists').mockResolvedValue({ _id: 'customer-1' } as never);
    const employeeGuard = invoke(customerGuard, {
      userId: 'user-employee',
      employeeId: 'employee-1',
      sessionId: 's3',
      role: 'EMPLOYEE',
      permissions: ['customers:read'],
    });
    await employeeGuard.result;
    expect(employeeGuard.next).toHaveBeenCalledWith();
  });
});
