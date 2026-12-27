import mongoose, { Types, type ClientSession } from 'mongoose';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { CustomerModel, DeletedCustomerReferralModel, EmployeeModel } from '../identity/identity.model.js';
import { InvoiceModel } from '../finance/finance.model.js';
import { customerInvoiceTerms, invoiceBusiness } from '../finance/customer-invoice-terms.js';
import { PlanModel } from '../catalogue/catalogue.model.js';
import { AuditLogModel } from '../operations/operations.model.js';
import { enqueueForCustomer, enqueueNotification } from '../operations/notification.service.js';
import { SubscriptionEventModel, SubscriptionModel } from './subscription.model.js';

type Duration = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY' | 'CUSTOM';
export type SubscriptionPricing = {
  cameraCount?: number;
  durationMonths?: number;
  pricePerCameraPaise?: number;
  customPlan?: {
    name: string;
    durationMonths: number;
    pricePerCameraPaise?: number;
    amountPaise?: number;
  };
};
type Period = { startsAt: Date; endsAt: Date };
const deny = () =>
  new AuthError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const missing = () =>
  new AuthError(404, 'SUBSCRIPTION_NOT_FOUND', 'The requested subscription was not found.');
function permission(auth: AuthContext, key: string) {
  if (auth.role === 'CUSTOMER' || (auth.role === 'EMPLOYEE' && !auth.permissions.includes(key)))
    throw deny();
}

export function calculatePeriod(start: Date, duration: Duration, customDays?: number): Period {
  const startsAt = new Date(start);
  const endsAt = new Date(start);
  if (duration === 'CUSTOM') {
    if (!customDays || !Number.isSafeInteger(customDays) || customDays < 1 || customDays > 3650)
      throw new AuthError(400, 'INVALID_DURATION', 'Custom plan duration must be 1 to 3650 days.');
    endsAt.setUTCDate(endsAt.getUTCDate() + customDays);
  } else {
    const months = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 }[duration];
    const day = startsAt.getUTCDate();
    endsAt.setUTCDate(1);
    endsAt.setUTCMonth(endsAt.getUTCMonth() + months);
    const lastDay = new Date(
      Date.UTC(endsAt.getUTCFullYear(), endsAt.getUTCMonth() + 1, 0),
    ).getUTCDate();
    endsAt.setUTCDate(Math.min(day, lastDay));
  }
  return { startsAt, endsAt };
}
export function calculateMonthPeriod(start: Date, months: number): Period {
  if (!Number.isSafeInteger(months) || months < 1 || months > 120)
    throw new AuthError(400, 'INVALID_DURATION', 'Duration must be 1 to 120 whole months.');
  const endsAt = new Date(start);
  const day = endsAt.getUTCDate();
  endsAt.setUTCDate(1);
  endsAt.setUTCMonth(endsAt.getUTCMonth() + months);
  endsAt.setUTCDate(
    Math.min(
      day,
      new Date(Date.UTC(endsAt.getUTCFullYear(), endsAt.getUTCMonth() + 1, 0)).getUTCDate(),
    ),
  );
  return { startsAt: new Date(start), endsAt };
}
export function calculateCameraTotal(pricePerCameraPaise: number, cameraCount: number) {
  if (
    !Number.isSafeInteger(pricePerCameraPaise) ||
    pricePerCameraPaise < 0 ||
    !Number.isSafeInteger(cameraCount) ||
    cameraCount < 1 ||
    cameraCount > 100000
  )
    throw new AuthError(
      400,
      'INVALID_PRICING',
      'Enter a valid price and positive whole camera count.',
    );
  const total = BigInt(pricePerCameraPaise) * BigInt(cameraCount);
  if (total > BigInt(Number.MAX_SAFE_INTEGER))
    throw new AuthError(400, 'INVALID_PRICING', 'Subscription total is too large.');
  return Number(total);
}

function page<T>(items: T[], total: number, p: number, limit: number) {
  return { items, pagination: { page: p, limit, total, pages: Math.ceil(total / limit) } };
}
function ref(value: unknown) {
  return String(
    value && typeof value === 'object' && '_id' in value ? (value as { _id: unknown })._id : value,
  );
}

async function changedBy(auth: AuthContext) {
  if (auth.role !== 'EMPLOYEE' || !auth.employeeId) return { changedByRole: auth.role };
  const employee = await EmployeeModel.findById(auth.employeeId).select('employeeCode').lean();
  return {
    changedByRole: auth.role,
    ...(employee?.employeeCode ? { changedByEmployeeId: employee.employeeCode } : {}),
  };
}

async function customerAccess(
  customerId: string,
  auth: AuthContext,
  permissionKey = 'subscriptions:read',
) {
  if (!Types.ObjectId.isValid(customerId)) throw missing();
  if (auth.role === 'CUSTOMER') {
    if (auth.customerId !== customerId) throw missing();
  } else if (auth.role === 'EMPLOYEE') {
    permission(auth, permissionKey);
    const assigned = await CustomerModel.exists({
      _id: customerId,
      assignedEmployeeIds: auth.employeeId,
      status: 'ACTIVE',
    });
    if (!assigned) throw missing();
  }
  const customer = await CustomerModel.findOne({ _id: customerId, status: 'ACTIVE' })
    .select('_id userId')
    .lean();
  if (!customer) throw missing();
  return customer;
}

async function event(
  subscriptionId: Types.ObjectId | string,
  actorUserId: string | undefined,
  type: 'ASSIGNED' | 'RENEWED' | 'CANCELLED' | 'STATUS_CHANGED' | 'EXPIRY_REMINDER_SENT',
  metadata: Record<string, unknown> = {},
  session?: ClientSession,
) {
  const record = {
    subscriptionId,
    actorUserId,
    type,
    metadata,
    occurredAt: new Date(),
  };
  if (session) await SubscriptionEventModel.create([record], { session });
  else await SubscriptionEventModel.create(record);
}

export async function listPlans(auth: AuthContext, q = '', status = 'ACTIVE', p = 1, limit = 20) {
  if (
    auth.role === 'CUSTOMER' ||
    (auth.role === 'EMPLOYEE' &&
      !auth.permissions.includes('subscriptions:read') &&
      !auth.permissions.includes('subscriptions:assign')) ||
    (auth.role !== 'ADMIN' && status !== 'ACTIVE')
  )
    throw deny();
  const filter: Record<string, unknown> = { status };
  if (q) filter.name = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const [items, total] = await Promise.all([
    PlanModel.find(filter).sort({ name: 1 }).lean(),
    PlanModel.countDocuments(filter),
  ]);
  const months = (item: (typeof items)[number]) =>
    ({ MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12, CUSTOM: Number.POSITIVE_INFINITY })[
      item.duration as Duration
    ];
  items.sort((a, b) => months(a) - months(b) || a.name.localeCompare(b.name));
  return page(items.slice((p - 1) * limit, p * limit), total, p, limit);
}

export async function createPlan(
  input: {
    name: string;
    description?: string;
    duration: Duration;
    customDurationDays?: number;
    customDurationMonths?: number;
    pricePaise: number;
  },
  auth: AuthContext,
) {
  if (auth.role !== 'ADMIN') throw deny();
  const plan = await PlanModel.create(input);
  await AuditLogModel.create({
    actorUserId: auth.userId,
    action: 'SUBSCRIPTION_PLAN_CREATED',
    entityType: 'Plan',
    entityId: plan._id,
    metadata: { after: plan.toObject() },
  });
  return plan;
}

export async function updatePlan(
  planId: string,
  input: Partial<{
    name: string;
    description: string;
    duration: Duration;
    customDurationDays: number;
    customDurationMonths: number;
    pricePaise: number;
    status: 'ACTIVE' | 'INACTIVE';
  }>,
  auth: AuthContext,
) {
  if (auth.role !== 'ADMIN') throw deny();
  const plan = await PlanModel.findById(planId);
  if (!plan || plan.status === 'ARCHIVED') throw missing();
  const before = plan.toObject();
  if (
    (input.customDurationDays !== undefined && input.customDurationMonths !== undefined) ||
    ((input.duration ?? plan.duration) !== 'CUSTOM' &&
      (input.customDurationDays !== undefined || input.customDurationMonths !== undefined))
  )
    throw new AuthError(400, 'INVALID_DURATION', 'Choose one duration for a custom template.');
  Object.assign(plan, input);
  if (input.duration && input.duration !== 'CUSTOM') {
    plan.customDurationDays = undefined;
    plan.customDurationMonths = undefined;
  }
  if (input.customDurationMonths !== undefined) plan.customDurationDays = undefined;
  if (input.customDurationDays !== undefined) plan.customDurationMonths = undefined;
  if (plan.duration === 'CUSTOM' && !plan.customDurationDays && !plan.customDurationMonths)
    throw new AuthError(400, 'INVALID_DURATION', 'Enter the custom template duration.');
  await plan.save();
  await AuditLogModel.create({
    actorUserId: auth.userId,
    action: 'SUBSCRIPTION_PLAN_UPDATED',
    entityType: 'Plan',
    entityId: plan._id,
    metadata: { before, after: plan.toObject() },
  });
  return plan;
}

export async function archivePlan(planId: string, auth: AuthContext) {
  if (auth.role !== 'ADMIN') throw deny();
  const plan = await PlanModel.findById(planId);
  if (!plan) throw missing();
  if (plan.status === 'ARCHIVED') return plan;
  const before = plan.toObject();
  plan.status = 'ARCHIVED';
  await plan.save();
  await AuditLogModel.create({
    actorUserId: auth.userId,
    action: 'SUBSCRIPTION_PLAN_ARCHIVED',
    entityType: 'Plan',
    entityId: plan._id,
    metadata: { before, after: plan.toObject() },
  });
  return plan;
}

type SubscriptionDocument = InstanceType<typeof SubscriptionModel>;
type SubscriptionCustomer = { installationChargePaise?: number | null; referral?: { installationWaived?: boolean | null } | null; customerNumber?: string | null; shopName?: string | null; shopAddress?: string | null; displayName: string };

async function issueSubscriptionBalance(
  subscription: SubscriptionDocument,
  customer: SubscriptionCustomer,
  dueAt: Date,
  session: ClientSession,
) {
  const invoiceId = new Types.ObjectId();
  const amountPaise = subscription.amountPaise!;
  const planName = subscription.planNameSnapshot!;
  const installationEligible = !subscription.previousSubscriptionId ||
    (Boolean(customer.referral) && !subscription.referrerResume);
  const priorBilling = installationEligible && await InvoiceModel.exists({
    customerId: subscription.customerId,
    status: { $ne: 'DRAFT' },
    $or: [
      { subscriptionId: { $type: 'objectId' } },
      { installationChargeCustomerId: subscription.customerId },
      { 'lines.chargeType': 'INSTALLATION_CHARGE' },
    ],
  }).session(session);
  const installationPaise = installationEligible && !priorBilling
    ? (customer.referral?.installationWaived ? 0 : customer.installationChargePaise ?? 0)
    : undefined;
  const totalPaise = amountPaise + (installationPaise ?? 0);
  if (!Number.isSafeInteger(totalPaise))
    throw new AuthError(400, 'INVALID_AMOUNT', 'Subscription and installation total is too large.');
  const cameraCount = subscription.cameraCount!;
  const duration = subscription.durationMonths
    ? `${subscription.durationMonths} months`
    : `${subscription.durationDaysSnapshot} days`;
  const invoice = {
    _id: invoiceId,
    invoiceNumber: `DUE-${invoiceId.toString().toUpperCase()}`,
    customerId: subscription.customerId,
    subscriptionId: subscription._id,
    sourceKey: subscription.renewalKey
      ? `subscription:${subscription.renewalKey}`
      : `subscription:${subscription.id}:initial`,
    customerSnapshot: {
      customerNumber: customer.customerNumber,
      shopName: customer.shopName,
      address: customer.shopAddress,
      displayName: customer.displayName,
    },
    serviceStartsAt: subscription.startsAt,
    serviceEndsAt: subscription.endsAt,
    documentKind: 'BALANCE' as const,
    ...(installationPaise !== undefined ? { installationChargeCustomerId: subscription.customerId } : {}),
    invoiceBusiness,
    invoiceTerms: customerInvoiceTerms,
    issuedAt: new Date(),
    dueAt,
    lines: [{
      nameSnapshot: planName,
      descriptionSnapshot: `${duration} | ${cameraCount} cameras`,
      quantity: subscription.fixedAmount ? 1 : cameraCount,
      unitPricePaise: subscription.fixedAmount ? amountPaise : subscription.pricePerCameraPaise,
      lineTotalPaise: amountPaise,
    }, ...(installationPaise !== undefined ? [{
      chargeType: 'INSTALLATION_CHARGE' as const,
      nameSnapshot: 'Installation Charges',
      descriptionSnapshot: customer.referral?.installationWaived
        ? 'Installation Charges (Company Sponsored)' : 'Installation Charges',
      quantity: 1,
      unitPricePaise: installationPaise,
      lineTotalPaise: installationPaise,
    }] : [])],
    subtotalPaise: totalPaise,
    discountPaise: 0,
    taxPaise: 0,
    totalPaise,
    currency: 'INR' as const,
    status: 'ISSUED' as const,
    taxConfigurationStatus: 'PENDING_APPROVAL' as const,
  };
  await InvoiceModel.create([invoice], { session });
  subscription.invoiceId = invoiceId;
  await subscription.save({ session });
  return invoiceId;
}

async function createPeriod(
  customerId: string,
  planId: string | undefined,
  startsAt: Date,
  auth: AuthContext,
  opts: {
    renewalKey?: string;
    previousId?: string;
    invoiceDueAt?: Date;
    periodNumber?: number;
  } & SubscriptionPricing = {},
  session?: ClientSession,
) {
  if (Boolean(planId) === Boolean(opts.customPlan))
    throw new AuthError(400, 'PLAN_UNAVAILABLE', 'Choose one active or custom plan.');
  const planQuery = planId ? PlanModel.findOne({ _id: planId, status: 'ACTIVE' }) : null;
  if (session) planQuery?.session(session);
  const plan = planQuery ? await planQuery.lean() : null;
  if (planId && !plan)
    throw new AuthError(400, 'PLAN_UNAVAILABLE', 'Choose an active subscription plan.');
  const customerQuery = CustomerModel.findById(customerId)
    .select('cameraCount customerNumber displayName shopName shopAddress installationChargePaise referral.installationWaived');
  if (session) customerQuery.session(session);
  const customer = await customerQuery.lean();
  if (!customer) throw missing();
  const cameraCount = opts.cameraCount ?? customer.cameraCount;
  if (cameraCount === undefined || cameraCount === null)
    throw new AuthError(
      400,
      'CAMERA_COUNT_REQUIRED',
      'Enter the number of cameras before assigning a subscription.',
    );
  const pricePerCameraPaise =
    opts.customPlan?.pricePerCameraPaise ?? opts.pricePerCameraPaise ?? plan?.pricePaise;
  const fixedAmount = opts.customPlan?.amountPaise;
  if (fixedAmount !== undefined) calculateCameraTotal(0, cameraCount);
  const amountPaise =
    fixedAmount === undefined
      ? calculateCameraTotal(pricePerCameraPaise ?? -1, cameraCount)
      : calculateCameraTotal(fixedAmount, 1);
  const durationMonths =
    opts.customPlan?.durationMonths ??
    opts.durationMonths ??
    (plan?.duration === 'CUSTOM'
      ? (plan.customDurationMonths ?? undefined)
      : ({ MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 } as Record<string, number>)[
          plan?.duration ?? ''
        ]);
  const period = durationMonths
    ? calculateMonthPeriod(startsAt, durationMonths)
    : calculatePeriod(startsAt, plan!.duration as Duration, plan!.customDurationDays ?? undefined);
  const planName = opts.customPlan?.name ?? plan!.name;
  const now = new Date();
  const status: 'EXPIRED' | 'UPCOMING' | 'ACTIVE' =
    period.endsAt < now ? 'EXPIRED' : period.startsAt > now ? 'UPCOMING' : 'ACTIVE';
  const record = {
    customerId,
    ...(planId ? { planId } : {}),
    planNameSnapshot: planName,
    cameraCount,
    pricePerCameraPaise,
    ...(fixedAmount !== undefined ? { fixedAmount: true } : {}),
    ...(durationMonths ? { durationMonths } : {}),
    customPrice: Boolean(opts.customPlan || (plan && pricePerCameraPaise !== plan.pricePaise)),
    customDuration: Boolean(
      opts.customPlan ||
      (plan &&
        opts.durationMonths !== undefined &&
        opts.durationMonths !==
          (plan.customDurationMonths ??
            ({ MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 } as Record<string, number>)[
              plan.duration
            ])),
    ),
    nextDueAt: period.endsAt,
    paymentStatus: 'UNPAID' as const,
    ...(durationMonths ? {} : { durationDaysSnapshot: plan?.customDurationDays }),
    amountPaise,
    startsAt: period.startsAt,
    endsAt: period.endsAt,
    status,
    renewalKey: opts.renewalKey,
    previousSubscriptionId: opts.previousId,
    periodNumber: opts.periodNumber ?? 1,
  };
  const persistPeriod = async (writeSession: ClientSession) => {
    const [subscription] = await SubscriptionModel.create([record], { session: writeSession });
    const invoiceId = await issueSubscriptionBalance(subscription, customer, opts.invoiceDueAt ?? now, writeSession);
    return { subscription, invoiceId };
  };
  const { subscription, invoiceId } = session
    ? await persistPeriod(session)
    : await mongoose.connection.transaction(persistPeriod);
  const actor = await changedBy(auth);
  await event(subscription._id, auth.userId, opts.previousId ? 'RENEWED' : 'ASSIGNED', {
    invoiceId: invoiceId.toString(),
    newPlanId: plan?._id ? String(plan._id) : null,
    newPlanName: planName,
    newAmountPaise: amountPaise,
    cameraCount,
    pricePerCameraPaise,
    durationMonths: durationMonths ?? null,
    startsAt: period.startsAt,
    endsAt: period.endsAt,
    ...actor,
    periodNumber: subscription.periodNumber,
  }, session);

  if (opts.previousId) {
    await enqueueForCustomer({
      customerId,
      type: 'SUBSCRIPTION_RENEWED',
      message: `Your ${planName} subscription has been renewed through ${new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(period.endsAt)}.`,
      entityType: 'Subscription',
      entityId: subscription._id,
      deduplicationKey: `subscription-renewed:${subscription._id}`,
    });
  }
  return subscription;
}

// Serialize referral scheduling and deferred billing for the same referrer.
export async function lockReferrerSchedule(customerId: Types.ObjectId | string, session: ClientSession) {
  await CustomerModel.updateOne({ _id: customerId }, { $inc: { referralScheduleVersion: 1 } }, { session });
}

const kolkataOffsetMs = 330 * 60_000;
const pendingReferrerReward = {
  'referral.rewardRecipient': 'REFERRER',
  'referral.cancelledAt': null,
  'referral.complimentarySubscriptionId': null,
} as const;

function nextKolkataDay(date: Date) {
  const local = new Date(date.getTime() + kolkataOffsetMs);
  local.setUTCHours(0, 0, 0, 0);
  local.setUTCDate(local.getUTCDate() + 1);
  return local.getTime() - kolkataOffsetMs;
}

function calculateReferrerMonthPeriod(start: Date, months: number): Period {
  const local = calculateMonthPeriod(new Date(start.getTime() + kolkataOffsetMs), months);
  return { startsAt: start, endsAt: new Date(local.endsAt.getTime() - kolkataOffsetMs) };
}

export async function scheduleReferrerCredits(
  customerId: Types.ObjectId | string,
  now: Date,
  session: ClientSession,
) {
  const referrer = await CustomerModel.exists({ _id: customerId, status: 'ACTIVE', archivedAt: null }).session(session);
  if (!referrer) return;
  const paid = await SubscriptionModel.findOne({
    customerId, status: { $ne: 'CANCELLED' }, complimentary: { $ne: true }, referralBillingPending: { $ne: true },
    cameraCount: { $gt: 0 }, amountPaise: { $gte: 0 },
    $or: [{ durationMonths: { $gt: 0 } }, { durationDaysSnapshot: { $gt: 0 } }],
  }).sort({ endsAt: -1 }).session(session).lean();
  if (!paid) return;

  const filter = { ...pendingReferrerReward, 'referral.referrerId': customerId };
  const current = await CustomerModel.find(filter).select('_id referral').session(session).lean();
  const deleted = await DeletedCustomerReferralModel.find(filter)
    .select('_id referral deletedAt').session(session).lean();
  const pending = [...current, ...deleted].sort((left, right) =>
    (left.referral?.appliedAt.getTime() ?? 0) - (right.referral?.appliedAt.getTime() ?? 0) ||
    String(left._id).localeCompare(String(right._id)),
  );
  if (!pending.length) return;

  const latestCredit = await SubscriptionModel.findOne({
    customerId, referralRewardFor: { $exists: true }, status: { $ne: 'CANCELLED' },
  }).sort({ endsAt: -1 }).session(session).lean();
  const afterPaid = paid.endsAt >= now ? nextKolkataDay(paid.endsAt) : now.getTime();
  let start = new Date(Math.max(afterPaid, latestCredit?.endsAt.getTime() ?? 0));
  const previous = latestCredit && latestCredit.endsAt >= paid.endsAt ? latestCredit : paid;
  let previousId = previous._id;
  let periodNumber = previous.periodNumber;
  const snapshot = {
    customerId, planId: paid.planId, planNameSnapshot: paid.planNameSnapshot,
    cameraCount: paid.cameraCount, pricePerCameraPaise: paid.pricePerCameraPaise,
    fixedAmount: paid.fixedAmount, customPrice: paid.customPrice, customDuration: paid.customDuration,
  };
  for (const recipient of pending) {
    const period = calculateReferrerMonthPeriod(start, 1);
    const [credit] = await SubscriptionModel.create([{
      ...snapshot, ...period, nextDueAt: period.endsAt, durationMonths: 1,
      amountPaise: 0, paymentStatus: 'COMPLIMENTARY', complimentary: true,
      status: start > now ? 'UPCOMING' : 'ACTIVE', referralRewardFor: recipient._id,
      renewalKey: `referrer-credit:${recipient._id}`,
      previousSubscriptionId: previousId, periodNumber: ++periodNumber,
    }], { session });
    const update = { $set: {
      'referral.startsAt': period.startsAt, 'referral.endsAt': period.endsAt,
      'referral.complimentarySubscriptionId': credit._id,
    } };
    if ('deletedAt' in recipient)
      await DeletedCustomerReferralModel.updateOne({ _id: recipient._id }, update, { session });
    else await CustomerModel.updateOne({ _id: recipient._id }, update, { session });
    await event(credit._id, undefined, 'ASSIGNED', { referralRewardFor: recipient._id, ...period }, session);
    previousId = credit._id;
    start = period.endsAt;
  }

  const period = paid.durationMonths
    ? calculateReferrerMonthPeriod(start, paid.durationMonths)
    : calculatePeriod(start, 'CUSTOM', paid.durationDaysSnapshot ?? undefined);
  const continuation = {
    ...snapshot, ...period, nextDueAt: period.endsAt, durationMonths: paid.durationMonths,
    durationDaysSnapshot: paid.durationDaysSnapshot, amountPaise: paid.amountPaise,
    previousSubscriptionId: previousId, periodNumber: periodNumber + 1,
    status: 'UPCOMING' as const, paymentStatus: 'UNPAID' as const, referrerResume: true, referralBillingPending: true,
  };
  const resume = await SubscriptionModel.findOne({
    customerId, referrerResume: true, referralBillingPending: true, invoiceId: null,
  }).session(session);
  if (resume) {
    resume.set(continuation);
    await resume.save({ session });
  } else {
    await SubscriptionModel.create([continuation], { session });
  }
}

export async function cancelReferrerCredit(
  customerId: Types.ObjectId,
  creditId: Types.ObjectId | undefined | null,
  now: Date,
  session: ClientSession,
) {
  await lockReferrerSchedule(customerId, session);
  if (!creditId) return;
  const credit = await SubscriptionModel.findOne({ _id: creditId, customerId, referralRewardFor: { $exists: true } }).session(session);
  if (!credit || credit.endsAt <= now)
    throw new AuthError(409, 'REFERRAL_ALREADY_USED', 'The complimentary period has already finished.');
  const future = await SubscriptionModel.find({
    customerId, referralRewardFor: { $exists: true }, status: 'UPCOMING', startsAt: { $gte: credit.endsAt },
  }).sort({ startsAt: 1 }).session(session);
  const resume = await SubscriptionModel.findOne({
    customerId, referrerResume: true, referralBillingPending: true, invoiceId: null,
  }).session(session);
  const cutover = new Date(Math.max(now.getTime(), credit.startsAt.getTime()));
  credit.status = 'CANCELLED';
  if (credit.startsAt < now) {
    credit.endsAt = now;
    credit.nextDueAt = now;
  }
  await credit.save({ session });
  let start = cutover;
  let previousId = credit.startsAt < now ? credit._id : credit.previousSubscriptionId;
  for (const row of future) {
    const period = calculateReferrerMonthPeriod(start, 1);
    row.set({ ...period, nextDueAt: period.endsAt, previousSubscriptionId: previousId });
    await row.save({ session });
    const update = { $set: {
      'referral.startsAt': period.startsAt, 'referral.endsAt': period.endsAt,
    } };
    const saved = await CustomerModel.updateOne({ _id: row.referralRewardFor }, update, { session });
    if (saved.matchedCount === 0)
      await DeletedCustomerReferralModel.updateOne({ _id: row.referralRewardFor }, update, { session });
    start = period.endsAt;
    previousId = row._id;
  }
  if (resume) {
    const period = resume.durationMonths
      ? calculateReferrerMonthPeriod(start, resume.durationMonths)
      : calculatePeriod(start, 'CUSTOM', resume.durationDaysSnapshot ?? undefined);
    resume.set({ ...period, nextDueAt: period.endsAt, previousSubscriptionId: previousId });
    await resume.save({ session });
  }
}

/** Create the required first subscription while a staff member creates a customer. */
export async function assignInitialSubscription(
  input: { customerId: string; planId?: string; startsAt: string } & SubscriptionPricing,
  auth: AuthContext,
  session?: ClientSession,
) {
  if (auth.role === 'CUSTOMER') throw deny();
  permission(auth, 'subscriptions:assign');
  // A transaction caller has just created and assigned this customer in the same session.
  if (!session) await customerAccess(input.customerId, auth, 'subscriptions:assign');
  const startsAt = new Date(input.startsAt);
  if (!Number.isFinite(startsAt.getTime()))
    throw new AuthError(400, 'INVALID_DATE', 'Provide a valid subscription start date.');
  const lookup = SubscriptionModel.exists({
    customerId: input.customerId,
    status: { $in: ['ACTIVE', 'UPCOMING'] },
  });
  const existing = await (session ? lookup.session(session) : lookup);
  if (existing)
    throw new AuthError(
      409,
      'ACTIVE_SUBSCRIPTION_EXISTS',
      'This customer already has an active or upcoming subscription.',
    );
  return createPeriod(input.customerId, input.planId, startsAt, auth, input, session);
}

export async function assignSubscription(
  input: {
    customerId: string;
    planId?: string;
    startsAt: string;
    invoiceDueAt?: string;
  } & SubscriptionPricing,
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw deny();
  permission(auth, 'subscriptions:assign');
  await customerAccess(input.customerId, auth, 'subscriptions:assign');
  const startsAt = new Date(input.startsAt);
  if (!Number.isFinite(startsAt.getTime()))
    throw new AuthError(400, 'INVALID_DATE', 'Provide a valid subscription start date.');
  const existing = await SubscriptionModel.exists({
    customerId: input.customerId,
    $or: [
      { status: { $in: ['ACTIVE', 'UPCOMING'] } },
      { status: 'EXPIRED', complimentary: true, endsAt: { $gt: startsAt } },
    ],
  });
  if (existing)
    throw new AuthError(
      409,
      'ACTIVE_SUBSCRIPTION_EXISTS',
      'This customer already has an active or upcoming subscription, or the start date overlaps complimentary coverage.',
    );
  return createPeriod(input.customerId, input.planId, startsAt, auth, {
    invoiceDueAt: input.invoiceDueAt ? new Date(input.invoiceDueAt) : undefined,
    cameraCount: input.cameraCount,
    durationMonths: input.durationMonths,
    pricePerCameraPaise: input.pricePerCameraPaise,
    customPlan: input.customPlan,
  });
}

export async function renewSubscription(
  subscriptionId: string,
  input: {
    renewalKey: string;
    planId?: string;
    startsAt?: string;
    invoiceDueAt?: string;
  } & SubscriptionPricing,
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw deny();
  permission(auth, 'subscriptions:assign');
  if (!Types.ObjectId.isValid(subscriptionId)) throw missing();
  const current = await SubscriptionModel.findById(subscriptionId);
  if (!current || current.status === 'CANCELLED') throw missing();
  await customerAccess(ref(current.customerId), auth, 'subscriptions:assign');
  if (current.complimentary || current.referralBillingPending)
    throw new AuthError(409, 'REFERRAL_BILLING_SCHEDULED', 'The first billable referral period is already scheduled.');
  const existing = await SubscriptionModel.findOne({ renewalKey: input.renewalKey });
  if (existing) return existing;
  const alreadyScheduled = await SubscriptionModel.exists({
    $or: [
      { previousSubscriptionId: current._id },
      { customerId: current.customerId, referrerResume: true, referralBillingPending: true },
    ],
    status: { $in: ['ACTIVE', 'UPCOMING'] },
  });
  if (alreadyScheduled)
    throw new AuthError(
      409,
      'RENEWAL_ALREADY_SCHEDULED',
      'A next subscription period is already scheduled for this customer.',
    );
  const startsAt = input.startsAt
    ? new Date(input.startsAt)
    : new Date(Math.max(current.endsAt.getTime(), Date.now()));
  let next;
  try {
    next = await createPeriod(
      ref(current.customerId),
      input.customPlan
        ? undefined
        : (input.planId ?? (current.planId ? ref(current.planId) : undefined)),
      startsAt,
      auth,
      {
        renewalKey: input.renewalKey,
        previousId: current.id,
        periodNumber: current.periodNumber + 1,
        invoiceDueAt: input.invoiceDueAt ? new Date(input.invoiceDueAt) : undefined,
        cameraCount: input.cameraCount,
        durationMonths:
          input.durationMonths ??
          (!input.planId && current.customDuration
            ? (current.durationMonths ?? undefined)
            : undefined),
        pricePerCameraPaise:
          input.pricePerCameraPaise ??
          (!input.planId && current.customPrice
            ? (current.pricePerCameraPaise ?? undefined)
            : undefined),
        customPlan:
          input.customPlan ??
          (!input.planId && !current.planId
            ? {
                name: current.planNameSnapshot ?? 'Custom Plan',
                durationMonths: current.durationMonths ?? 1,
                ...(current.fixedAmount
                  ? { amountPaise: current.amountPaise ?? 0 }
                  : { pricePerCameraPaise: current.pricePerCameraPaise ?? 0 }),
              }
            : undefined),
      },
    );
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
      const raced = await SubscriptionModel.findOne({ renewalKey: input.renewalKey });
      if (raced) return raced;
    }
    throw error;
  }
  const actor = await changedBy(auth);
  await event(current._id, auth.userId, 'RENEWED', {
    nextSubscriptionId: next.id,
    renewalKey: input.renewalKey,
    previousPlanId: current.planId ? ref(current.planId) : null,
    previousPlanName: current.planNameSnapshot,
    previousAmountPaise: current.amountPaise,
    newPlanId: next.planId ? ref(next.planId) : null,
    previousCameraCount: current.cameraCount,
    newCameraCount: next.cameraCount,
    previousPricePerCameraPaise: current.pricePerCameraPaise,
    newPricePerCameraPaise: next.pricePerCameraPaise,
    newPlanName: next.planNameSnapshot,
    newAmountPaise: next.amountPaise,
    startsAt: next.startsAt,
    endsAt: next.endsAt,
    ...actor,
  });
  return next;
}

export async function cancelSubscription(subscriptionId: string, auth: AuthContext) {
  if (auth.role === 'CUSTOMER') throw deny();
  permission(auth, 'subscriptions:assign');
  if (!Types.ObjectId.isValid(subscriptionId)) throw missing();
  const subscription = await SubscriptionModel.findById(subscriptionId);
  if (!subscription) throw missing();
  await customerAccess(ref(subscription.customerId), auth, 'subscriptions:assign');
  if (subscription.complimentary || subscription.referralBillingPending)
    throw new AuthError(409, 'REFERRAL_MANAGED_SEPARATELY', 'Referral benefits are managed from the customer profile.');
  if (subscription.status !== 'CANCELLED') {
    const before = subscription.status;
    subscription.status = 'CANCELLED';
    await subscription.save();
    const actor = await changedBy(auth);
    await event(subscription._id, auth.userId, 'CANCELLED', {
      previousStatus: before,
      previousPlanName: subscription.planNameSnapshot,
      previousAmountPaise: subscription.amountPaise,
      startsAt: subscription.startsAt,
      endsAt: subscription.endsAt,
      ...actor,
    });
  }
  return subscription;
}

export async function listSubscriptions(
  auth: AuthContext,
  args: {
    page: number;
    limit: number;
    q?: string;
    status?: string;
    expiringWithinDays?: number;
    customerId?: string;
  },
) {
  const filter: Record<string, unknown> = {};
  if (auth.role === 'CUSTOMER') filter.customerId = auth.customerId;
  else {
    permission(auth, 'subscriptions:read');
    if (auth.role === 'EMPLOYEE') {
      const customers = await CustomerModel.find({
        assignedEmployeeIds: auth.employeeId,
        status: 'ACTIVE',
      }).distinct('_id');
      filter.customerId = { $in: customers };
    }
    if (args.customerId) {
      await customerAccess(args.customerId, auth);
      filter.customerId = args.customerId;
    }
  }
  if (args.status) filter.status = args.status;
  if (args.expiringWithinDays) {
    filter.status = 'ACTIVE';
    filter.endsAt = {
      $gte: new Date(),
      $lte: new Date(Date.now() + args.expiringWithinDays * 86_400_000),
    };
  }
  const [items, total] = await Promise.all([
    SubscriptionModel.find(filter)
      .populate('customerId', 'customerNumber displayName cameraCount')
      .populate('planId', 'name duration customDurationDays customDurationMonths pricePaise status')
      .populate('invoiceId', 'invoiceNumber totalPaise status lines.nameSnapshot')
      .sort({ startsAt: -1 })
      .skip((args.page - 1) * args.limit)
      .limit(args.limit)
      .lean(),
    SubscriptionModel.countDocuments(filter),
  ]);
  return page(items, total, args.page, args.limit);
}

export async function subscriptionHistory(
  subscriptionId: string,
  auth: AuthContext,
  p = 1,
  limit = 20,
) {
  const sub = await SubscriptionModel.findById(subscriptionId).select('customerId');
  if (!sub) throw missing();
  await customerAccess(ref(sub.customerId), auth);
  const [items, total] = await Promise.all([
    SubscriptionEventModel.find({ subscriptionId })
      .sort({ occurredAt: -1 })
      .skip((p - 1) * limit)
      .limit(limit)
      .lean(),
    SubscriptionEventModel.countDocuments({ subscriptionId }),
  ]);
  return page(items, total, p, limit);
}

export async function runSubscriptionExpiryJob(now = new Date()) {
  const expiredRecords = await SubscriptionModel.find({
    referralBillingPending: { $ne: true },
    status: { $in: ['UPCOMING', 'ACTIVE'] },
    endsAt: { $lt: now },
  })
    .select('_id customerId endsAt')
    .lean();
  let expiredCount = 0;
  for (const subscription of expiredRecords) {
    const changed = await SubscriptionModel.updateOne(
      { _id: subscription._id, status: { $in: ['UPCOMING', 'ACTIVE'] }, endsAt: { $lt: now } },
      { $set: { status: 'EXPIRED' } },
    );
    if (!changed.modifiedCount) continue;
    expiredCount += 1;
    const expiryDate = new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeZone: 'Asia/Kolkata',
    }).format(subscription.endsAt);
    await enqueueForCustomer({
      customerId: subscription.customerId,
      type: 'SUBSCRIPTION_EXPIRED',
      message: `Your subscription expired on ${expiryDate}. Contact us to renew your protection.`,
      entityType: 'Subscription',
      entityId: subscription._id,
      deduplicationKey: `subscription-expired:${subscription._id}`,
    });
    await event(subscription._id, undefined, 'STATUS_CHANGED', { status: 'EXPIRED' });
  }
  await SubscriptionModel.updateMany(
    { status: 'UPCOMING', referralBillingPending: { $ne: true }, startsAt: { $lte: now }, endsAt: { $gte: now } },
    { $set: { status: 'ACTIVE' } },
  );
  const soon = new Date(now.getTime() + 7 * 86_400_000);
  const expiring = await SubscriptionModel.find({
    status: 'ACTIVE',
    complimentary: { $ne: true },
    endsAt: { $gte: now, $lte: soon },
  })
    .select('_id customerId endsAt')
    .lean();
  const reminderRecipients = expiring.length
    ? await CustomerModel.find({ _id: { $in: expiring.map((sub) => sub.customerId) } })
        .select('userId')
        .lean()
    : [];
  const reminderUsers = new Map(
    reminderRecipients.map((customer) => [String(customer._id), customer.userId]),
  );
  for (const sub of expiring) {
    const userId = reminderUsers.get(String(sub.customerId));
    if (!userId) continue;
    const dateKey = sub.endsAt.toISOString().slice(0, 10);
    const expiryDate = new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeZone: 'Asia/Kolkata',
    }).format(sub.endsAt);
    await enqueueNotification({
      userId,
      type: 'SUBSCRIPTION_EXPIRING',
      message: `Your subscription expires on ${expiryDate}. Renew soon to keep your protection active.`,
      entityType: 'Subscription',
      entityId: sub._id,
      deduplicationKey: `subscription-expiry:${sub._id}:${dateKey}`,
    });
    await SubscriptionEventModel.updateOne(
      {
        subscriptionId: sub._id,
        type: 'EXPIRY_REMINDER_SENT',
        'metadata.reminderForDate': dateKey,
      },
      {
        $setOnInsert: {
          subscriptionId: sub._id,
          type: 'EXPIRY_REMINDER_SENT',
          occurredAt: now,
          metadata: { reminderForDate: dateKey },
        },
      },
      { upsert: true },
    );
  }
  return { expired: expiredCount, remindersChecked: expiring.length };
}

export async function billDueReferralPeriods(now: Date) {
  const [currentReferrers, deletedReferrers] = await Promise.all([
    CustomerModel.distinct('referral.referrerId', pendingReferrerReward),
    DeletedCustomerReferralModel.distinct('referral.referrerId', pendingReferrerReward),
  ]);
  for (const referrerId of new Set([...currentReferrers, ...deletedReferrers].map(String))) {
    await mongoose.connection.transaction(async session => {
      await lockReferrerSchedule(referrerId, session);
      await scheduleReferrerCredits(referrerId, now, session);
    });
  }
  const candidates = await SubscriptionModel.find({
    referralBillingPending: true, startsAt: { $lte: now },
  }).select('_id customerId referrerResume').lean();
  for (const candidate of candidates) {
    await mongoose.connection.transaction(async (session) => {
      if (candidate.referrerResume) await lockReferrerSchedule(candidate.customerId, session);
      const period = await SubscriptionModel.findOne({
        _id: candidate._id, referralBillingPending: true, startsAt: { $lte: now }, invoiceId: null,
      }).session(session);
      if (!period) return;
      const customer = await CustomerModel.findOne({
        _id: period.customerId, status: 'ACTIVE', archivedAt: null,
      }).session(session).lean();
      if (!customer || (!period.referrerResume && !customer.referral)) return;
      period.referralBillingPending = false;
      period.status = period.endsAt <= now ? 'EXPIRED' : 'ACTIVE';
      const invoiceId = await issueSubscriptionBalance(period, customer, period.startsAt, session);
      await SubscriptionModel.updateOne(
        { _id: period.previousSubscriptionId, complimentary: true, status: { $ne: 'CANCELLED' } },
        { $set: { status: 'EXPIRED' } }, { session },
      );
      if (!period.referrerResume) {
        await CustomerModel.updateOne(
          { _id: customer._id }, { $set: { 'referral.billedAt': now } }, { session },
        );
      }
      await AuditLogModel.create([{
        action: 'REFERRAL_BILLING_STARTED', entityType: 'Customer', entityId: customer._id,
        metadata: { invoiceId, subscriptionId: period._id, amountPaise: period.amountPaise },
      }], { session });
    });
  }
}

export async function expireMissedPeriods() {
  const now = new Date();
  await billDueReferralPeriods(now);
  return runSubscriptionExpiryJob(now);
}
