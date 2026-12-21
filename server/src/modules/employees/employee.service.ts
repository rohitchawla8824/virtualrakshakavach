import { Types } from 'mongoose';
import { hashPassword } from '../auth/auth.crypto.js';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { AuthSessionModel, EmployeeModel, UserModel } from '../identity/identity.model.js';
import { AuditLogModel } from '../operations/operations.model.js';
import { nextEmployeeCode } from './employee-id.js';
import { enquiryPermissions } from '../enquiries/enquiry.permissions.js';

export const employeePermissionCatalog = [
  'dashboard:read',
  'cameras:view',
  'cameras:monitor',
  'cameras:status',
  'cameras:report-issue',
  'cameras:incidents',
  'cameras:history',
  'cameras:reports',
  'cameras:notify',
  'customers:read',
  'customers:create',
  'customers:update',
  'installation-charges:update',
  'subscriptions:read',
  'subscriptions:assign',
  'subscriptions:manage',
  'finance:read',
  'invoices:create',
  'payments:record',
  'payments:verify',
  'notifications:bulk',
  'refunds:request',
  'products:read',
  ...enquiryPermissions,
] as const;
const validEmployeePermissions = new Set<string>(employeePermissionCatalog);

function normalizePermissions(permissions: string[]) {
  const unique = [...new Set(permissions)];
  if (unique.some((permission) => !validEmployeePermissions.has(permission)))
    throw new AuthError(400, 'INVALID_PERMISSION', 'One or more employee permissions are invalid.');
  return unique;
}

export async function createEmployeeAccount(
  input: {
    email: string;
    displayName: string;
    phone?: string;
    permissions: string[];
    temporaryPassword: string;
  },
  actorUserId: string,
) {
  const permissions = normalizePermissions(input.permissions);
  const email = input.email.trim().toLowerCase();
  if (await UserModel.exists({ email }))
    throw new AuthError(409, 'ACCOUNT_EXISTS', 'An account already exists for this email address.');

  const passwordHash = await hashPassword(input.temporaryPassword);
  let userId: Types.ObjectId | undefined;
  let employeeId: Types.ObjectId | undefined;
  try {
    const user = await UserModel.create({
      email,
      passwordHash,
      role: 'EMPLOYEE',
      status: 'INVITED',
      mustChangePassword: true,
    });
    userId = user._id;
    const employeeCode = await nextEmployeeCode();
    const employee = await EmployeeModel.create({
      employeeCode,
      userId: user._id,
      displayName: input.displayName,
      phone: input.phone,
      permissions,
    });
    employeeId = employee._id;
    await AuditLogModel.create({
      actorUserId,
      action: 'AUTH_EMPLOYEE_CREATED',
      entityType: 'Employee',
      entityId: employee._id,
      metadata: {
        changes: {
          employeeCode: { to: employeeCode },
          displayName: { to: input.displayName },
          phone: { to: input.phone ?? null },
          permissions: { to: permissions },
        },
      },
    });
    user.status = 'ACTIVE';
    await user.save();
    return { employeeId: employee.id, employeeCode, email };
  } catch (error) {
    await Promise.all([
      ...(userId ? [UserModel.deleteOne({ _id: userId })] : []),
      ...(employeeId
        ? [
            EmployeeModel.deleteOne({ _id: employeeId }),
            AuditLogModel.deleteOne({
              actorUserId,
              action: 'AUTH_EMPLOYEE_CREATED',
              entityType: 'Employee',
              entityId: employeeId,
            }),
          ]
        : []),
    ]);
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
      throw new AuthError(
        409,
        'ACCOUNT_EXISTS',
        'An account already exists for this email address.',
      );
    throw error;
  }
}

export async function listEmployees(page: number, limit: number) {
  const [employees, total] = await Promise.all([
    EmployeeModel.find()
      .select('employeeCode userId displayName phone permissions status createdAt updatedAt')
      .sort({ createdAt: -1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    EmployeeModel.countDocuments(),
  ]);
  const users = await UserModel.find({ _id: { $in: employees.map((employee) => employee.userId) } })
    .select('email status mustChangePassword')
    .lean();
  const byId = new Map(users.map((user) => [user._id.toString(), user]));
  return {
    items: employees.map((employee) => {
      const user = byId.get(employee.userId.toString());
      return {
        ...employee,
        id: employee._id.toString(),
        email: user?.email ?? '',
        accountStatus: user?.status ?? 'SUSPENDED',
        mustChangePassword: user?.mustChangePassword ?? true,
      };
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  };
}

export async function updateEmployee(
  employeeId: string,
  input: { displayName?: string; phone?: string | null; permissions?: string[] },
  actorUserId: string,
) {
  const employee = await EmployeeModel.findById(employeeId);
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile was not found.');
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (input.displayName !== undefined && input.displayName !== employee.displayName) {
    changes.displayName = { from: employee.displayName, to: input.displayName };
    employee.displayName = input.displayName;
  }
  if (input.phone !== undefined && input.phone !== (employee.phone ?? null)) {
    changes.phone = { from: employee.phone ?? null, to: input.phone };
    employee.phone = input.phone ?? undefined;
  }
  if (input.permissions !== undefined) {
    const permissions = normalizePermissions(input.permissions);
    const before = [...employee.permissions].sort();
    const after = [...permissions].sort();
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      changes.permissions = { from: before, to: after };
      employee.permissions = permissions;
    }
  }
  if (Object.keys(changes).length) {
    await employee.save();
    await AuditLogModel.create({
      actorUserId,
      action: 'EMPLOYEE_UPDATED',
      entityType: 'Employee',
      entityId: employee._id,
      metadata: { changes },
    });
  }
  return employee;
}

export async function setEmployeeStatus(
  employeeId: string,
  status: 'ACTIVE' | 'INACTIVE',
  actorUserId: string,
) {
  const employee = await EmployeeModel.findById(employeeId);
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile was not found.');
  const user = await UserModel.findById(employee.userId);
  if (!user || user.role !== 'EMPLOYEE')
    throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee account was not found.');
  if (status === 'ACTIVE' && user.status === 'INVITED')
    throw new AuthError(
      409,
      'INVITATION_PENDING',
      'The employee must accept the invitation before access can be activated.',
    );
  if (employee.status === status && user.status === (status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED'))
    return { status };
  const previousStatus = employee.status;
  employee.status = status;
  await employee.save();
  user.status = status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED';
  await user.save();
  if (status === 'INACTIVE')
    await AuthSessionModel.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  await AuditLogModel.create({
    actorUserId,
    action: status === 'ACTIVE' ? 'EMPLOYEE_ACTIVATED' : 'EMPLOYEE_DEACTIVATED',
    entityType: 'Employee',
    entityId: employee._id,
    metadata: { changes: { status: { from: previousStatus, to: status } } },
  });
  return { status };
}

export async function resetEmployeePassword(
  employeeId: string,
  password: string,
  actorUserId: string,
) {
  const employee = await EmployeeModel.findById(employeeId).select('userId').lean();
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile was not found.');
  const user = await UserModel.findOne({
    _id: employee.userId,
    role: 'EMPLOYEE',
  });
  if (!user)
    throw new AuthError(
      409,
      'EMPLOYEE_LOGIN_UNAVAILABLE',
      'This employee does not have an active login account.',
    );
  user.passwordHash = await hashPassword(password);
  user.mustChangePassword = false;
  await user.save();
  await AuthSessionModel.updateMany(
    { userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  await AuditLogModel.create({
    actorUserId,
    action: 'EMPLOYEE_PASSWORD_RESET_BY_ADMIN',
    entityType: 'Employee',
    entityId: employee._id,
  });
  return { reset: true };
}

export async function listAssignableEmployees(page: number, limit: number) {
  const filter = { status: 'ACTIVE' as const };
  const [items, total] = await Promise.all([
    EmployeeModel.find(filter)
      .select('displayName status')
      .sort({ displayName: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    EmployeeModel.countDocuments(filter),
  ]);
  return {
    items: items.map(({ _id, displayName, status }) => ({
      id: _id.toString(),
      displayName,
      status,
    })),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  };
}

export async function getOwnEmployeeProfile(auth: AuthContext) {
  if (auth.role !== 'EMPLOYEE' || !auth.employeeId)
    throw new AuthError(403, 'FORBIDDEN', 'Employee profile access is required.');
  const employee = await EmployeeModel.findOne({
    _id: auth.employeeId,
    userId: auth.userId,
    status: 'ACTIVE',
  })
    .select('employeeCode displayName phone permissions status createdAt updatedAt')
    .lean();
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile was not found.');
  return employee;
}
