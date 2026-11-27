import { Types } from 'mongoose';
import { hashPassword } from '../auth/auth.crypto.js';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { EmployeeModel, UserModel } from '../identity/identity.model.js';
import { AuditLogModel } from '../operations/operations.model.js';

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
    const employee = await EmployeeModel.create({
      userId: user._id,
      displayName: input.displayName,
      phone: input.phone,
      permissions: input.permissions,
    });
    employeeId = employee._id;
    await AuditLogModel.create({
      actorUserId,
      action: 'AUTH_EMPLOYEE_CREATED',
      entityType: 'Employee',
      entityId: employee._id,
    });
    user.status = 'ACTIVE';
    await user.save();
    return { employeeId: employee.id, email: user.email };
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
    .select('displayName phone permissions status createdAt updatedAt')
    .lean();
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile was not found.');
  return employee;
}

export async function updateOwnEmployeeProfile(
  input: { displayName?: string; phone?: string | null },
  auth: AuthContext,
) {
  if (auth.role !== 'EMPLOYEE' || !auth.employeeId)
    throw new AuthError(403, 'FORBIDDEN', 'Employee profile access is required.');
  const employee = await EmployeeModel.findOne({
    _id: auth.employeeId,
    userId: auth.userId,
    status: 'ACTIVE',
  });
  if (!employee) throw new AuthError(404, 'EMPLOYEE_NOT_FOUND', 'Employee profile was not found.');
  if (input.displayName !== undefined) employee.displayName = input.displayName;
  if (input.phone !== undefined) employee.phone = input.phone ?? undefined;
  await employee.save();
  await AuditLogModel.create({
    actorUserId: auth.userId,
    action: 'EMPLOYEE_PROFILE_UPDATED',
    entityType: 'Employee',
    entityId: employee._id,
  });
  return getOwnEmployeeProfile(auth);
}
