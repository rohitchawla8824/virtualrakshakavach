import mongoose, { Types } from 'mongoose';
import { AuthError } from '../auth/auth.errors.js';
import { requestEmailChange } from '../auth/auth.service.js';
import { hashPassword } from '../auth/auth.crypto.js';
import type { AuthContext } from '../auth/auth.types.js';
import {
  CustomerCounterModel,
  CustomerModel,
  EmployeeModel,
  AuthSessionModel,
  OneTimeTokenModel,
  UserModel,
} from '../identity/identity.model.js';
import { AuditLogModel } from '../operations/operations.model.js';
import { InvoiceModel, PaymentAllocationModel, PaymentModel } from '../finance/finance.model.js';
import { SubscriptionEventModel, SubscriptionModel } from '../subscriptions/subscription.model.js';
import {
  assignInitialSubscription,
  type SubscriptionPricing,
} from '../subscriptions/subscription.service.js';

type CustomerCreateInput = SubscriptionPricing & {
  displayName: string;
  shopName?: string;
  shopAddress?: string;
  email?: string;
  phone?: string;
  password?: string;
  subscriptionPlanId?: string;
  cameraCount: number;
  subscriptionStartsAt: string;
  installationChargePaise?: number;
  assignedEmployeeIds?: string[];
  primaryEmployeeId?: string;
};

type CustomerUpdateInput = {
  cameraCount?: number;
  displayName?: string;
  shopName?: string | null;
  shopAddress?: string | null;
  email?: string | null;
  phone?: string | null;
  installationChargePaise?: number;
  assignedEmployeeIds?: string[];
  primaryEmployeeId?: string | null;
};

function forbidden() {
  return new AuthError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
}

function notFound() {
  return new AuthError(404, 'CUSTOMER_NOT_FOUND', 'The requested customer was not found.');
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pageResult<T>(items: T[], total: number, page: number, limit: number) {
  return { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

function refString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && '_id' in value)
    return String((value as { _id: unknown })._id);
  return String(value);
}

function requireEmployeePermission(auth: AuthContext, permission: string) {
  if (auth.role === 'EMPLOYEE' && !auth.permissions.includes(permission)) throw forbidden();
}

const customerCounterId = 'customer-number';

async function nextCustomerNumber() {
  try {
    await CustomerCounterModel.updateOne(
      { _id: customerCounterId },
      { $setOnInsert: { value: 0 } },
      { upsert: true },
    );
  } catch (error) {
    if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000))
      throw error;
  }
  const counter = await CustomerCounterModel.findOneAndUpdate(
    { _id: customerCounterId },
    { $inc: { value: 1 } },
    { returnDocument: 'after' },
  );
  if (!counter || !Number.isSafeInteger(counter.value) || counter.value < 1)
    throw new Error('Customer ID sequence is unavailable.');
  return `VRK-${String(counter.value).padStart(6, '0')}`;
}

function isDuplicateKeyError(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

function isDuplicateField(error: unknown, field: string) {
  if (typeof error !== 'object' || error === null || !('keyPattern' in error)) return false;
  const keyPattern = error.keyPattern;
  return typeof keyPattern === 'object' && keyPattern !== null && field in keyPattern;
}

function assertPaiseTotal(values: number[]) {
  const total = values.reduce((sum, value) => sum + BigInt(value), 0n);
  if (total > BigInt(Number.MAX_SAFE_INTEGER))
    throw new AuthError(
      500,
      'FINANCIAL_TOTAL_OVERFLOW',
      'The financial summary exceeds the supported range.',
    );
  return Number(total);
}

async function installationChargeBilled(customerId: string) {
  return Boolean(
    await InvoiceModel.exists({
      customerId,
      status: { $nin: ['DRAFT', 'VOID'] },
      $or: [
        { installationChargeCustomerId: customerId },
        { 'lines.chargeType': 'INSTALLATION_CHARGE' },
      ],
    }),
  );
}

async function findAccessibleCustomer(customerId: string, auth: AuthContext) {
  if (!Types.ObjectId.isValid(customerId)) throw notFound();
  const filter: Record<string, unknown> = { _id: customerId };
  if (auth.role === 'CUSTOMER') {
    if (!auth.customerId || auth.customerId !== customerId) throw notFound();
  } else if (auth.role === 'EMPLOYEE') {
    requireEmployeePermission(auth, 'customers:read');
    if (!auth.employeeId) throw notFound();
    filter.assignedEmployeeIds = auth.employeeId;
  }
  const customer = await CustomerModel.findOne(filter)
    .populate('assignedEmployeeIds', 'displayName status')
    .populate('primaryEmployeeId', 'displayName status')
    .lean();
  if (!customer) throw notFound();
  return customer;
}

async function getFinancialSummary(customerId: string) {
  const invoices = await InvoiceModel.find({
    customerId,
    status: { $nin: ['DRAFT', 'VOID'] },
  })
    .select('_id totalPaise')
    .lean();
  const payments = await PaymentModel.find({ customerId, status: 'SUCCEEDED' })
    .select('_id amountPaise')
    .lean();
  const invoiceIds = invoices.map((invoice) => invoice._id);
  const paymentIds = payments.map((payment) => payment._id);
  const allocations =
    invoiceIds.length && paymentIds.length
      ? await PaymentAllocationModel.find({
          invoiceId: { $in: invoiceIds },
          paymentId: { $in: paymentIds },
        })
          .select('amountPaise')
          .lean()
      : [];
  const invoicedPaise = assertPaiseTotal(invoices.map((invoice) => invoice.totalPaise));
  const receivedPaise = assertPaiseTotal(payments.map((payment) => payment.amountPaise));
  const allocatedPaise = assertPaiseTotal(allocations.map((allocation) => allocation.amountPaise));
  return {
    invoiceCount: invoices.length,
    paymentCount: payments.length,
    invoicedPaise,
    receivedPaise,
    allocatedPaise,
    outstandingPaise: Math.max(0, invoicedPaise - allocatedPaise),
    advancePaise: Math.max(0, receivedPaise - allocatedPaise),
    currency: 'INR' as const,
  };
}

async function validateAssignments(employeeIds: string[], primaryEmployeeId?: string | null) {
  const normalizedIds = [...new Set(employeeIds)];
  if (normalizedIds.length !== employeeIds.length)
    throw new AuthError(
      400,
      'INVALID_ASSIGNMENT',
      'An employee cannot be assigned more than once.',
    );
  if (primaryEmployeeId && !normalizedIds.includes(primaryEmployeeId))
    throw new AuthError(
      400,
      'INVALID_PRIMARY_EMPLOYEE',
      'The primary employee must be included in the assigned employee list.',
    );
  const activeEmployees = await EmployeeModel.find({
    _id: { $in: normalizedIds },
    status: 'ACTIVE',
  })
    .select('_id')
    .lean();
  if (activeEmployees.length !== normalizedIds.length)
    throw new AuthError(400, 'INVALID_ASSIGNMENT', 'Choose active employee accounts only.');
  return { employeeIds: normalizedIds, primaryEmployeeId: primaryEmployeeId ?? undefined };
}

export async function listCustomers(
  auth: AuthContext,
  query: { q?: string; status?: 'ACTIVE' | 'INACTIVE'; page: number; limit: number },
) {
  if (auth.role === 'CUSTOMER') throw forbidden();
  requireEmployeePermission(auth, 'customers:read');
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (auth.role === 'EMPLOYEE') {
    if (!auth.employeeId) throw forbidden();
    filter.assignedEmployeeIds = auth.employeeId;
  }
  if (query.q) {
    const term = new RegExp(escapeRegex(query.q), 'i');
    filter.$or = [
      { customerNumber: term },
      { displayName: term },
      { shopName: term },
      { shopAddress: term },
      { email: term },
      { phone: term },
    ];
  }
  const [items, total] = await Promise.all([
    CustomerModel.find(filter)
      .select(
        'customerNumber userId displayName shopName shopAddress email phone cameraCount installationChargePaise assignedEmployeeIds primaryEmployeeId status archivedAt createdAt updatedAt',
      )
      .populate('assignedEmployeeIds', 'displayName status')
      .populate('primaryEmployeeId', 'displayName status')
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    CustomerModel.countDocuments(filter),
  ]);
  const customerIds = items.map((item) => item._id);
  const billedCustomerIds = customerIds.length
    ? await InvoiceModel.distinct('customerId', {
        customerId: { $in: customerIds },
        status: { $nin: ['DRAFT', 'VOID'] },
        $or: [
          { installationChargeCustomerId: { $in: customerIds } },
          { 'lines.chargeType': 'INSTALLATION_CHARGE' },
        ],
      })
    : [];
  const billed = new Set(billedCustomerIds.map(String));
  const subscriptions = customerIds.length
    ? await SubscriptionModel.find({
        customerId: { $in: customerIds },
        status: { $in: ['ACTIVE', 'UPCOMING'] },
      })
        .populate('planId', 'name pricePaise')
        .populate('invoiceId', 'totalPaise lines')
        .sort({ status: 1, startsAt: -1 })
        .lean()
    : [];
  const currentSubscriptionByCustomer = new Map<string, (typeof subscriptions)[number]>();
  for (const subscription of subscriptions) {
    const key = String(subscription.customerId);
    if (!currentSubscriptionByCustomer.has(key))
      currentSubscriptionByCustomer.set(key, subscription);
  }
  return pageResult(
    items.map((item) => ({
      ...item,
      installationChargePaise: item.installationChargePaise ?? 0,
      installationChargeBilled: billed.has(String(item._id)),
      currentSubscription: (() => {
        const subscription = currentSubscriptionByCustomer.get(String(item._id));
        if (!subscription) return null;
        const plan = subscription.planId as unknown as { name?: string; pricePaise?: number };
        const invoice = subscription.invoiceId as unknown as {
          totalPaise?: number;
          lines?: { nameSnapshot?: string }[];
        };
        return {
          id: String(subscription._id),
          planName:
            subscription.planNameSnapshot ??
            invoice?.lines?.[0]?.nameSnapshot ??
            plan?.name ??
            'Subscription',
          amountPaise: subscription.amountPaise ?? invoice?.totalPaise ?? plan?.pricePaise ?? 0,
          startsAt: subscription.startsAt,
          endsAt: subscription.endsAt,
          status: subscription.status,
        };
      })(),
    })),
    total,
    query.page,
    query.limit,
  );
}

export async function getCustomer(customerId: string, auth: AuthContext) {
  const customer = await findAccessibleCustomer(customerId, auth);
  const [financialSummary, isInstallationChargeBilled] = await Promise.all([
    getFinancialSummary(customer._id.toString()),
    installationChargeBilled(String(customer._id)),
  ]);
  const currentSubscription = await SubscriptionModel.findOne({
    customerId: customer._id,
    status: { $in: ['ACTIVE', 'UPCOMING'] },
  })
    .populate('planId', 'name pricePaise')
    .populate('invoiceId', 'totalPaise lines')
    .sort({ status: 1, startsAt: -1 })
    .lean();
  const currentPlan = currentSubscription?.planId as unknown as
    { name?: string; pricePaise?: number } | undefined;
  const currentInvoice = currentSubscription?.invoiceId as unknown as
    { totalPaise?: number; lines?: { nameSnapshot?: string }[] } | undefined;
  return {
    customer: {
      ...customer,
      installationChargePaise: customer.installationChargePaise ?? 0,
      installationChargeBilled: isInstallationChargeBilled,
      currentSubscription: currentSubscription
        ? {
            id: String(currentSubscription._id),
            planName:
              currentSubscription.planNameSnapshot ??
              currentInvoice?.lines?.[0]?.nameSnapshot ??
              currentPlan?.name ??
              'Subscription',
            amountPaise:
              currentSubscription.amountPaise ??
              currentInvoice?.totalPaise ??
              currentPlan?.pricePaise ??
              0,
            startsAt: currentSubscription.startsAt,
            endsAt: currentSubscription.endsAt,
            status: currentSubscription.status,
          }
        : null,
    },
    financialSummary,
  };
}

export async function getOwnCustomer(auth: AuthContext) {
  if (auth.role !== 'CUSTOMER' || !auth.customerId) throw forbidden();
  return getCustomer(auth.customerId, auth);
}

export async function createCustomer(input: CustomerCreateInput, auth: AuthContext) {
  if (auth.role === 'CUSTOMER') throw forbidden();
  if (auth.role === 'EMPLOYEE') requireEmployeePermission(auth, 'customers:create');
  if (auth.role === 'EMPLOYEE') requireEmployeePermission(auth, 'subscriptions:assign');
  if (auth.role === 'EMPLOYEE' && input.password) throw forbidden();
  const email = input.email?.trim().toLowerCase() || undefined;
  if (input.password && email && (await UserModel.exists({ email })))
    throw new AuthError(409, 'ACCOUNT_EXISTS', 'An account already exists for this email address.');

  let assignedEmployeeIds = input.assignedEmployeeIds ?? [];
  let primaryEmployeeId = input.primaryEmployeeId;
  if (auth.role === 'EMPLOYEE') {
    if (!auth.employeeId) throw forbidden();
    assignedEmployeeIds = [auth.employeeId];
    primaryEmployeeId = auth.employeeId;
  } else if (assignedEmployeeIds.length || primaryEmployeeId) {
    const validated = await validateAssignments(assignedEmployeeIds, primaryEmployeeId);
    assignedEmployeeIds = validated.employeeIds;
    primaryEmployeeId = validated.primaryEmployeeId;
  }

  let customerId: Types.ObjectId | undefined;
  let userId: Types.ObjectId | undefined;
  let allocatedCustomerNumber: string | undefined;
  try {
    const user = input.password
      ? await UserModel.create({
          ...(email ? { email } : {}),
          passwordHash: await hashPassword(input.password),
          role: 'CUSTOMER',
          status: 'ACTIVE',
          mustChangePassword: false,
        })
      : null;
    const auditAction = user ? 'CUSTOMER_ACCOUNT_CREATED' : 'CUSTOMER_PROFILE_CREATED';
    userId = user?._id;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const customerNumber = await nextCustomerNumber();
      try {
        const customer = await CustomerModel.create({
          customerNumber,
          displayName: input.displayName.trim().toUpperCase(),
          shopName: input.shopName,
          shopAddress: input.shopAddress,
          email,
          phone: input.phone,
          installationChargePaise: input.installationChargePaise ?? 0,
          cameraCount: input.cameraCount,
          ...(user ? { userId: user._id } : {}),
          assignedEmployeeIds,
          primaryEmployeeId,
        });
        customerId = customer._id;
        allocatedCustomerNumber = customerNumber;
        break;
      } catch (error) {
        if (!isDuplicateKeyError(error) || attempt === 2) throw error;
      }
    }
    if (!customerId || !allocatedCustomerNumber)
      throw new Error('Customer profile could not be created.');
    await AuditLogModel.create({
      actorUserId: auth.userId,
      action: auditAction,
      entityType: 'Customer',
      entityId: customerId,
      metadata: {
        customerNumber: allocatedCustomerNumber,
        ...(user ? { userId: user._id } : {}),
        installationChargePaise: input.installationChargePaise ?? 0,
      },
    });
    try {
      await assignInitialSubscription(
        {
          customerId: String(customerId),
          planId: input.subscriptionPlanId,
          startsAt: input.subscriptionStartsAt,
          cameraCount: input.cameraCount,
          durationMonths: input.durationMonths,
          pricePerCameraPaise: input.pricePerCameraPaise,
          customPlan: input.customPlan,
        },
        auth,
      );
    } catch (subscriptionError) {
      // A failed initial subscription must not leave a customer profile that violates
      // the required-subscription creation rule. Only this newly created profile is rolled back.
      const createdSubscription = await SubscriptionModel.findOne({ customerId })
        .select('_id invoiceId')
        .lean();
      if (createdSubscription) {
        await Promise.all([
          SubscriptionEventModel.deleteMany({ subscriptionId: createdSubscription._id }),
          ...(createdSubscription.invoiceId
            ? [InvoiceModel.deleteOne({ _id: createdSubscription.invoiceId, customerId })]
            : []),
          SubscriptionModel.deleteOne({ _id: createdSubscription._id }),
        ]);
      }
      throw subscriptionError;
    }
    return {
      customerId: allocatedCustomerNumber,
      email,
      delivery: user ? ('STAFF_HANDOFF' as const) : ('NONE' as const),
    };
  } catch (error) {
    await Promise.all([
      ...(customerId
        ? [
            CustomerModel.deleteOne({ _id: customerId }),
            AuditLogModel.deleteOne({
              actorUserId: auth.userId,
              action: userId ? 'CUSTOMER_ACCOUNT_CREATED' : 'CUSTOMER_PROFILE_CREATED',
              entityType: 'Customer',
              entityId: customerId,
            }),
          ]
        : []),
      ...(userId
        ? [
            UserModel.deleteOne({ _id: userId }),
            OneTimeTokenModel.deleteMany({ userId, purpose: 'INVITATION' }),
          ]
        : []),
    ]);
    if (isDuplicateField(error, 'email'))
      throw new AuthError(
        409,
        'ACCOUNT_EXISTS',
        'An account already exists for this email address.',
      );
    if (isDuplicateKeyError(error))
      throw new AuthError(
        500,
        'CUSTOMER_ID_CONFLICT',
        'A unique customer ID could not be allocated. Please retry.',
      );
    throw error;
  }
}

export async function activateExistingCustomerAccount(
  customerId: string,
  password: string,
  auth: AuthContext,
) {
  if (auth.role !== 'ADMIN') throw forbidden();
  const customer = await findAccessibleCustomer(customerId, auth);
  if (customer.archivedAt)
    throw new AuthError(409, 'CUSTOMER_REMOVED', 'This customer has been removed.');
  if (customer.userId)
    throw new AuthError(409, 'CUSTOMER_LOGIN_EXISTS', 'This customer already has a login account.');
  if (!customer.customerNumber)
    throw new AuthError(409, 'CUSTOMER_ID_PENDING', 'Run the customer identity migration first.');

  const email = customer.email?.trim().toLowerCase() || undefined;
  if (email && (await UserModel.exists({ email })))
    throw new AuthError(409, 'ACCOUNT_EXISTS', 'An account already exists for this email address.');

  let userId: Types.ObjectId | undefined;
  let linkedCustomer = false;
  let auditCreated = false;
  try {
    const user = await UserModel.create({
      ...(email ? { email } : {}),
      passwordHash: await hashPassword(password),
      role: 'CUSTOMER',
      status: 'ACTIVE',
      mustChangePassword: false,
    });
    userId = user._id;
    const linked = await CustomerModel.findOneAndUpdate(
      { _id: customer._id, status: 'ACTIVE', userId: null },
      { $set: { userId: user._id } },
      { returnDocument: 'after' },
    ).lean();
    if (!linked)
      throw new AuthError(
        409,
        'CUSTOMER_LOGIN_EXISTS',
        'This customer already has a login account.',
      );
    linkedCustomer = true;
    await AuditLogModel.create({
      actorUserId: auth.userId,
      action: 'CUSTOMER_ACCOUNT_CREATED',
      entityType: 'Customer',
      entityId: customer._id,
      metadata: { customerNumber: customer.customerNumber, userId: user._id },
    });
    auditCreated = true;
    return { customerId: customer.customerNumber, email, delivery: 'STAFF_HANDOFF' as const };
  } catch (error) {
    await Promise.all([
      ...(userId
        ? [
            UserModel.deleteOne({ _id: userId }),
            OneTimeTokenModel.deleteMany({ userId, purpose: 'INVITATION' }),
          ]
        : []),
      ...(auditCreated
        ? [
            AuditLogModel.deleteOne({
              actorUserId: auth.userId,
              action: 'CUSTOMER_ACCOUNT_CREATED',
              entityType: 'Customer',
              entityId: customer._id,
              'metadata.userId': userId,
            }),
          ]
        : []),
      ...(linkedCustomer
        ? [CustomerModel.updateOne({ _id: customer._id, userId }, { $unset: { userId: 1 } })]
        : []),
    ]);
    if (isDuplicateField(error, 'email'))
      throw new AuthError(
        409,
        'ACCOUNT_EXISTS',
        'An account already exists for this email address.',
      );
    throw error;
  }
}

export async function updateCustomer(
  customerId: string,
  input: CustomerUpdateInput,
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw forbidden();
  if (auth.role === 'EMPLOYEE') {
    requireEmployeePermission(auth, 'customers:update');
    if ('cameraCount' in input) requireEmployeePermission(auth, 'subscriptions:assign');
    if ('installationChargePaise' in input)
      requireEmployeePermission(auth, 'installation-charges:update');
    if ('assignedEmployeeIds' in input || 'primaryEmployeeId' in input) throw forbidden();
  }
  const current = await findAccessibleCustomer(customerId, auth);
  const update: Record<string, unknown> = {};
  const unset: Record<string, ''> = {};
  if (input.displayName !== undefined) update.displayName = input.displayName.trim().toUpperCase();
  if (input.cameraCount !== undefined) update.cameraCount = input.cameraCount;
  if (input.installationChargePaise !== undefined)
    update.installationChargePaise = input.installationChargePaise;
  if (input.email !== undefined) {
    if (current.userId)
      throw new AuthError(
        409,
        'EMAIL_CHANGE_REQUIRES_CONFIRMATION',
        'A login email can only be changed through email confirmation.',
      );
    if (input.email === null) unset.email = '';
    else update.email = input.email.trim().toLowerCase();
  }
  if (input.shopName !== undefined) {
    if (input.shopName === null) unset.shopName = '';
    else update.shopName = input.shopName;
  }
  if (input.shopAddress !== undefined) {
    if (input.shopAddress === null) unset.shopAddress = '';
    else update.shopAddress = input.shopAddress;
  }
  if (input.phone !== undefined) {
    if (input.phone === null) unset.phone = '';
    else update.phone = input.phone;
  }
  if (auth.role === 'ADMIN' && input.assignedEmployeeIds !== undefined) {
    const primary =
      input.primaryEmployeeId === undefined
        ? current.primaryEmployeeId
          ? refString(current.primaryEmployeeId)
          : undefined
        : input.primaryEmployeeId;
    const validated = await validateAssignments(input.assignedEmployeeIds, primary);
    update.assignedEmployeeIds = validated.employeeIds;
    if (validated.primaryEmployeeId) update.primaryEmployeeId = validated.primaryEmployeeId;
    else unset.primaryEmployeeId = '';
  } else if (auth.role === 'ADMIN' && input.primaryEmployeeId !== undefined) {
    const assignments = current.assignedEmployeeIds.map(refString);
    const validated = await validateAssignments(assignments, input.primaryEmployeeId);
    if (validated.primaryEmployeeId) update.primaryEmployeeId = validated.primaryEmployeeId;
    else unset.primaryEmployeeId = '';
  }
  const change: Record<string, unknown> = {};
  if (Object.keys(update).length) change.$set = update;
  if (Object.keys(unset).length) change.$unset = unset;
  const customer = await CustomerModel.findByIdAndUpdate(customerId, change, {
    returnDocument: 'after',
    runValidators: true,
  })
    .populate('assignedEmployeeIds', 'displayName status')
    .populate('primaryEmployeeId', 'displayName status')
    .lean();
  if (!customer) throw notFound();
  if (input.cameraCount !== undefined && input.cameraCount !== current.cameraCount) {
    const activeSubscription = await SubscriptionModel.findOne({
      customerId,
      status: { $in: ['ACTIVE', 'UPCOMING'] },
    })
      .select('_id cameraCount')
      .lean();
    if (activeSubscription)
      await SubscriptionEventModel.create({
        subscriptionId: activeSubscription._id,
        actorUserId: auth.userId,
        type: 'CAMERA_COUNT_CHANGED',
        metadata: {
          previousCameraCount: current.cameraCount ?? null,
          newCameraCount: input.cameraCount,
          appliesFrom: 'NEXT_RENEWAL',
          changedByRole: auth.role,
        },
        occurredAt: new Date(),
      });
  }
  await AuditLogModel.create({
    actorUserId: auth.userId,
    action: 'CUSTOMER_UPDATED',
    entityType: 'Customer',
    entityId: customer._id,
    metadata: { fields: [...Object.keys(update), ...Object.keys(unset)] },
  });
  return customer;
}

export async function archiveCustomer(customerId: string, auth: AuthContext) {
  if (auth.role !== 'ADMIN') throw forbidden();
  return mongoose.connection.transaction(async (session) => {
    const customer = await CustomerModel.findById(customerId, null, { session });
    if (!customer) throw notFound();
    if (customer.archivedAt) return customer;

    const archivedAt = new Date();
    customer.status = 'INACTIVE';
    customer.archivedAt = archivedAt;
    await customer.save({ session });
    if (customer.userId) {
      await UserModel.updateOne(
        { _id: customer.userId, role: 'CUSTOMER' },
        { $set: { status: 'SUSPENDED' } },
        { session },
      );
      await AuthSessionModel.updateMany(
        { userId: customer.userId, revokedAt: null },
        { $set: { revokedAt: archivedAt } },
        { session },
      );
    }
    await AuditLogModel.create(
      [
        {
          actorUserId: auth.userId,
          action: 'CUSTOMER_ARCHIVED',
          entityType: 'Customer',
          entityId: customer._id,
          metadata: {
            displayName: customer.displayName,
            customerNumber: customer.customerNumber ?? null,
            removedAt: archivedAt,
            status: 'INACTIVE',
          },
        },
      ],
      { session },
    );
    return customer;
  });
}

export async function setCustomerStatus(
  customerId: string,
  status: 'ACTIVE' | 'INACTIVE',
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw forbidden();
  if (auth.role === 'EMPLOYEE') requireEmployeePermission(auth, 'customers:update');
  const accessible = await findAccessibleCustomer(customerId, auth);
  return mongoose.connection.transaction(async (session) => {
    const customer = await CustomerModel.findById(accessible._id, null, { session });
    if (!customer) throw notFound();
    if (customer.archivedAt)
      throw new AuthError(409, 'CUSTOMER_REMOVED', 'This customer has been removed.');
    if (customer.status === status) return customer;
    const previousStatus = customer.status;
    customer.status = status;
    await customer.save({ session });
    if (customer.userId) {
      const user = await UserModel.findById(customer.userId, null, { session });
      if (user) {
        if (status === 'INACTIVE') {
          user.status = 'SUSPENDED';
          await user.save({ session });
          await AuthSessionModel.updateMany(
            { userId: user._id, revokedAt: null },
            { $set: { revokedAt: new Date() } },
            { session },
          );
        } else if (user.status === 'SUSPENDED') {
          user.status = 'ACTIVE';
          await user.save({ session });
        }
      }
    }
    await AuditLogModel.create(
      [
        {
          actorUserId: auth.userId,
          action: status === 'ACTIVE' ? 'CUSTOMER_ACTIVATED' : 'CUSTOMER_DEACTIVATED',
          entityType: 'Customer',
          entityId: customer._id,
          metadata: { changes: { status: { from: previousStatus, to: status } } },
        },
      ],
      { session },
    );
    return customer;
  });
}

export async function requestCustomerPasswordReset(
  customerId: string,
  password: string,
  auth: AuthContext,
) {
  // Staff may create an initial login when they have customers:create, but only
  // an administrator can replace credentials for an existing customer login.
  if (auth.role !== 'ADMIN') throw forbidden();
  const customer = await findAccessibleCustomer(customerId, auth);
  if (customer.archivedAt)
    throw new AuthError(409, 'CUSTOMER_REMOVED', 'This customer has been removed.');
  if (!customer.userId)
    throw new AuthError(
      409,
      'CUSTOMER_LOGIN_UNAVAILABLE',
      'An existing customer login is required to reset its password.',
    );
  const user = await UserModel.findOne({
    _id: customer.userId,
    role: 'CUSTOMER',
  }).select('+passwordHash');
  if (!user)
    throw new AuthError(
      409,
      'CUSTOMER_LOGIN_UNAVAILABLE',
      'An existing customer login is required to reset its password.',
    );
  user.passwordHash = await hashPassword(password);
  user.mustChangePassword = false;
  await user.save();
  await AuthSessionModel.updateMany(
    { userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  await AuditLogModel.create({
    actorUserId: auth.userId,
    action: 'CUSTOMER_PASSWORD_RESET',
    entityType: 'Customer',
    entityId: customer._id,
  });
  return { reset: true };
}

export async function requestCustomerEmailChange(
  customerId: string,
  email: string,
  auth: AuthContext,
) {
  const customer = await findAccessibleCustomer(customerId, auth);
  if (auth.role === 'EMPLOYEE') requireEmployeePermission(auth, 'customers:update');
  if (!customer.userId)
    throw new AuthError(409, 'NO_CUSTOMER_LOGIN', 'This customer has no login account.');
  return requestEmailChange(customer.userId.toString(), email, auth.userId);
}

export async function requestOwnEmailChange(email: string, auth: AuthContext) {
  if (auth.role !== 'CUSTOMER' || !auth.customerId) throw forbidden();
  const customer = await CustomerModel.findOne({
    _id: auth.customerId,
    userId: auth.userId,
    status: 'ACTIVE',
  });
  if (!customer) throw notFound();
  return requestEmailChange(auth.userId, email, auth.userId);
}

export async function listCustomerRecords(
  customerId: string,
  kind: 'subscriptions' | 'invoices' | 'payments',
  query: { page: number; limit: number },
  auth: AuthContext,
) {
  await findAccessibleCustomer(customerId, auth);
  const filter = { customerId };
  let loadItems: () => Promise<unknown[]>;
  let loadCount: () => Promise<number>;
  if (kind === 'subscriptions') {
    loadItems = () =>
      SubscriptionModel.find(filter)
        .select(
          'planId planNameSnapshot amountPaise invoiceId status startsAt endsAt gracePeriodDays createdAt updatedAt',
        )
        .populate('planId', 'name pricePaise currency')
        .populate('invoiceId', 'totalPaise lines')
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean();
    loadCount = () => SubscriptionModel.countDocuments(filter);
  } else if (kind === 'invoices') {
    loadItems = () =>
      InvoiceModel.find(filter)
        .select(
          'invoiceNumber issuedAt dueAt lines totalPaise currency status taxConfigurationStatus createdAt updatedAt',
        )
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean();
    loadCount = () => InvoiceModel.countDocuments(filter);
  } else {
    loadItems = () =>
      PaymentModel.find(filter)
        .select('amountPaise currency method status receivedAt createdAt')
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean();
    loadCount = () => PaymentModel.countDocuments(filter);
  }
  const [items, total] = await Promise.all([loadItems(), loadCount()]);
  return pageResult(items, total, query.page, query.limit);
}
