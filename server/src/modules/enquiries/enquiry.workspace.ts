import mongoose, { Types, type ClientSession, type QueryFilter } from 'mongoose';
import { z } from 'zod';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { EmployeeModel, UserModel } from '../identity/identity.model.js';
import { Enquiry, enquiryPriorities, enquiryStatuses } from './enquiry.service.js';
import { enquiryScope, requireEnquiryPermission } from './enquiry.permissions.js';
import { EnquiryNotice } from './enquiry.notifications.js';

export const snapshots = [
  'total',
  'new',
  'today',
  'follow-ups',
  'today-follow-ups',
  'upcoming-follow-ups',
  'overdue-follow-ups',
  'visits',
  'converted',
  'closed',
  'archived',
] as const;
const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const reference = z.string().regex(/^VRK-ENQ-\d{4}-\d{6,}$/);
export const parseReference = (id: unknown) => reference.parse(id);
export const listQuery = z.object({
  q: z.string().trim().max(100).default(''),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  employee: objectId.optional(),
  status: z.enum(enquiryStatuses).optional(),
  priority: z.enum(enquiryPriorities).optional(),
  property: z.string().trim().max(80).optional(),
  view: z.enum(snapshots).default('total'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  sort: z.enum(['newest', 'oldest', 'name']).default('newest'),
});

const scheduleDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
export const enquiryAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('assign'), employee: objectId.nullable() }),
  z.strictObject({
    action: z.literal('status'),
    value: z.enum(enquiryStatuses.filter((status) => status !== 'Converted to Customer')),
  }),
  z.strictObject({ action: z.literal('priority'), value: z.enum(enquiryPriorities) }),
  z.strictObject({ action: z.literal('note'), text: z.string().trim().min(1).max(2000) }),
  z.strictObject({
    action: z.literal('follow-up'),
    date: scheduleDate.nullable(),
    notes: z.string().trim().max(1500).default(''),
  }),
  z.strictObject({ action: z.literal('site-visit'), date: scheduleDate.nullable() }),
  z.strictObject({ action: z.literal('archive') }),
]);

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const istDate = (date: string) => new Date(`${date}T00:00:00+05:30`);
const day = 86_400_000;
const today = () =>
  istDate(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format());
const notFound = () => new AuthError(404, 'ENQUIRY_NOT_FOUND', 'Enquiry not found.');

type EnquiryFilter = QueryFilter<InstanceType<typeof Enquiry>>;

function viewFilter(view: (typeof snapshots)[number]): EnquiryFilter {
  const now = new Date();
  const start = today();
  const end = new Date(start.getTime() + day);
  const open = { $nin: ['Closed', 'Not Interested', 'Converted to Customer'] as const };
  switch (view) {
    case 'new':
      return { status: 'New' };
    case 'today':
      return { createdAt: { $gte: start, $lt: end } };
    case 'follow-ups':
      return { status: open, followUpDate: { $type: 'date' } };
    case 'today-follow-ups':
      return { status: open, followUpDate: { $gte: start, $lt: end } };
    case 'upcoming-follow-ups':
      return { status: open, followUpDate: { $gte: now } };
    case 'overdue-follow-ups':
      return { status: open, followUpDate: { $lt: now } };
    case 'visits':
      return { status: open, siteVisitDate: { $gte: now } };
    case 'converted':
      return { status: 'Converted to Customer' };
    case 'closed':
      return { status: 'Closed' };
    default:
      return {};
  }
}

function enquiryFilter(auth: AuthContext, query: z.infer<typeof listQuery>): EnquiryFilter {
  const scope = enquiryScope(auth);
  if (query.view === 'archived' && auth.role !== 'ADMIN')
    throw new AuthError(403, 'ENQUIRY_FORBIDDEN', 'Only admins can view the archive.');
  const range = {
    ...(query.from ? { $gte: istDate(query.from) } : {}),
    ...(query.to ? { $lt: new Date(istDate(query.to).getTime() + day) } : {}),
  };
  const search = query.q
    ? [
        { fullName: { $regex: escape(query.q), $options: 'i' } },
        { enquiryId: { $regex: escape(query.q), $options: 'i' } },
        ...(/^[+\d()\s-]+$/.test(query.q) && /\d/.test(query.q)
          ? [{ mobileNumber: { $regex: query.q.replace(/\D/g, '') } }]
          : []),
      ]
    : [];
  return {
    $and: [
      scope,
      { archivedAt: query.view === 'archived' ? { $ne: null } : null },
      viewFilter(query.view),
      ...(search.length ? [{ $or: search }] : []),
      ...(query.status ? [{ status: query.status }] : []),
      ...(query.priority ? [{ priority: query.priority }] : []),
      ...(query.property
        ? [{ propertyType: { $regex: `^${escape(query.property)}(?:$|:)`, $options: 'i' } }]
        : []),
      ...(query.employee ? [{ assignedEmployee: new Types.ObjectId(query.employee) }] : []),
      ...(query.from || query.to ? [{ createdAt: range }] : []),
    ],
  };
}

const listFields =
  'enquiryId fullName mobileNumber propertyType location serviceInterest selectedPlan assignedEmployee priority status createdAt';
const sorts = { newest: '-createdAt -_id', oldest: 'createdAt _id', name: 'fullName _id' };

export async function listWorkspaceEnquiries(auth: AuthContext, query: z.infer<typeof listQuery>) {
  const filter = enquiryFilter(auth, query);
  const [items, total] = await Promise.all([
    Enquiry.find(filter)
      .sort(sorts[query.sort])
      .skip((query.page - 1) * 25)
      .limit(25)
      .select(listFields)
      .populate('assignedEmployee', 'displayName')
      .lean(),
    Enquiry.countDocuments(filter),
  ]);
  return { items, total, page: query.page, pageSize: 25 };
}

export async function enquiryStats(auth: AuthContext) {
  const scope = enquiryScope(auth);
  const keys = snapshots.filter((key) => key !== 'archived');
  const [stats] = await Enquiry.aggregate([
    { $match: { ...scope, archivedAt: null } },
    {
      $facet: Object.fromEntries(
        keys.map((key) => [key, [{ $match: viewFilter(key) }, { $count: 'count' }]]),
      ),
    },
  ]);
  return Object.fromEntries(keys.map((key) => [key, stats?.[key]?.[0]?.count ?? 0]));
}

export async function enquiryDetails(auth: AuthContext, id: string) {
  const item = await Enquiry.findOne({
    ...enquiryScope(auth),
    enquiryId: id,
    ...(auth.role === 'ADMIN' ? {} : { archivedAt: null }),
  })
    .select('-_id -revision -conversionStartedAt')
    .populate('assignedEmployee', 'displayName')
    .populate('activityHistory.performedBy internalNotes.author assignedBy', 'displayName')
    .lean();
  if (!item) throw notFound();
  return item;
}

export async function eligibleEmployees(auth: AuthContext) {
  if (auth.role !== 'ADMIN')
    throw new AuthError(403, 'ENQUIRY_FORBIDDEN', 'Only admins can assign enquiries.');
  return EmployeeModel.aggregate([
    { $match: { status: 'ACTIVE', permissions: 'enquiries:view' } },
    {
      $lookup: {
        from: UserModel.collection.name,
        localField: 'userId',
        foreignField: '_id',
        as: 'account',
      },
    },
    { $match: { account: { $elemMatch: { role: 'EMPLOYEE', status: 'ACTIVE' } } } },
    { $sort: { displayName: 1, _id: 1 } },
    { $project: { displayName: 1 } },
  ]);
}

const requiredPermission = {
  status: 'enquiries:status',
  note: 'enquiries:notes',
  'follow-up': 'enquiries:follow-ups',
  'site-visit': 'enquiries:site-visits',
} as const;

export async function updateWorkspaceEnquiry(
  auth: AuthContext,
  id: string,
  input: z.infer<typeof enquiryAction>,
) {
  const scope = enquiryScope(auth);
  if (input.action in requiredPermission)
    requireEnquiryPermission(
      auth,
      requiredPermission[input.action as keyof typeof requiredPermission],
    );
  else if (auth.role !== 'ADMIN')
    throw new AuthError(403, 'ENQUIRY_FORBIDDEN', 'This action requires an admin.');
  const now = new Date();
  await mongoose.connection.transaction(async (session) => {
    const filter = { ...scope, enquiryId: id, archivedAt: null };
    const item = await Enquiry.findOne(filter).session(session).lean();
    if (!item) throw notFound();
    if (item.conversionStartedAt && ['archive', 'assign', 'status'].includes(input.action)) {
      throw new AuthError(
        409,
        'CONVERSION_PENDING',
        'Wait for the customer conversion before changing this enquiry.',
      );
    }
    const set: Record<string, unknown> = {};
    const push: Record<string, unknown> = {};
    let previous: unknown;
    let next: unknown;
    let assignee = item.assignedEmployee;
    switch (input.action) {
      case 'assign': {
        const employee = input.employee
          ? await EmployeeModel.findOne({
              _id: input.employee,
              status: 'ACTIVE',
              permissions: 'enquiries:view',
            })
              .session(session)
              .lean()
          : null;
        if (
          input.employee &&
          (!employee ||
            !(await UserModel.exists({
              _id: employee.userId,
              role: 'EMPLOYEE',
              status: 'ACTIVE',
            }).session(session)))
        ) {
          throw new AuthError(
            400,
            'INELIGIBLE_EMPLOYEE',
            'Choose an active employee with enquiry access.',
          );
        }
        if (String(item.assignedEmployee ?? '') === String(employee?._id ?? '')) return;
        previous = item.assignedEmployee;
        next = employee?._id ?? null;
        assignee = employee?._id ?? null;
        Object.assign(set, { assignedEmployee: next, assignedAt: now, assignedBy: auth.userId });
        if (employee) {
          await EnquiryNotice.create(
            [
              {
                userId: employee.userId,
                enquiryId: id,
                kind: 'Enquiry assigned',
                dueAt: now,
                deduplicationKey: `assignment:${id}:${(item.revision ?? 0) + 1}`,
              },
            ],
            { session },
          );
        }
        break;
      }
      case 'status':
        if (item.convertedCustomerId && input.value !== 'Closed')
          throw new AuthError(409, 'ALREADY_CONVERTED', 'This enquiry has a linked customer.');
        previous = item.status;
        next = set.status = input.value;
        break;
      case 'priority':
        previous = item.priority;
        next = set.priority = input.value;
        break;
      case 'note':
        next = input.text;
        push.internalNotes = { text: input.text, author: auth.userId, createdAt: now };
        break;
      case 'follow-up':
        previous = { date: item.followUpDate, notes: item.followUpNotes };
        next = { date: input.date, notes: input.notes };
        Object.assign(set, { followUpDate: input.date, followUpNotes: input.notes });
        break;
      case 'site-visit':
        previous = item.siteVisitDate;
        next = set.siteVisitDate = input.date;
        break;
      case 'archive':
        previous = null;
        next = set.archivedAt = now;
        break;
    }
    push.activityHistory = {
      action: input.action,
      previous,
      next,
      performedBy: auth.userId,
      performedAt: now,
    };
    const updated = await Enquiry.updateOne(
      filter,
      { $set: set, $push: push, $inc: { revision: 1 } },
      { session },
    );
    if (!updated.matchedCount) throw notFound();
    if (input.action !== 'note' && input.action !== 'priority') {
      const recipient = assignee
        ? await EmployeeModel.findById(assignee).select('userId').session(session).lean()
        : null;
      await reconcileReminders(id, recipient?.userId, set, item, session);
    }
  });
  return enquiryDetails(auth, id);
}

async function reconcileReminders(
  id: string,
  userId: Types.ObjectId | undefined,
  change: Record<string, unknown>,
  item: { status?: string | null; followUpDate?: Date | null; siteVisitDate?: Date | null },
  session: ClientSession,
) {
  const disabled =
    change.archivedAt ||
    ['Closed', 'Not Interested', 'Converted to Customer'].includes(
      String(change.status ?? item.status),
    );
  const recipients = userId
    ? [userId]
    : (
        await UserModel.find({ role: 'ADMIN', status: 'ACTIVE' })
          .select('_id')
          .session(session)
          .lean()
      ).map((admin) => admin._id);
  for (const [kind, date] of [
    ['Follow-up due', 'followUpDate' in change ? change.followUpDate : item.followUpDate],
    ['Site visit due', 'siteVisitDate' in change ? change.siteVisitDate : item.siteVisitDate],
  ] as const) {
    const keys =
      !disabled && date instanceof Date
        ? recipients.map((recipient) => `${kind}:${id}:${recipient}:${date.toISOString()}`)
        : [];
    await EnquiryNotice.deleteMany({
      enquiryId: id,
      kind,
      deduplicationKey: { $nin: keys },
      readAt: null,
    }).session(session);
    if (!(date instanceof Date)) continue;
    for (const [index, key] of keys.entries()) {
      await EnquiryNotice.updateOne(
        { deduplicationKey: key },
        {
          $setOnInsert: { userId: recipients[index], enquiryId: id, kind, dueAt: date },
        },
        { upsert: true, session },
      );
    }
  }
}

export async function enquiryNotices(auth: AuthContext) {
  const scope = enquiryScope(auth);
  const rows = await EnquiryNotice.aggregate([
    { $match: { userId: new Types.ObjectId(auth.userId), dueAt: { $lte: new Date() } } },
    {
      $lookup: {
        from: Enquiry.collection.name,
        localField: 'enquiryId',
        foreignField: 'enquiryId',
        as: 'record',
      },
    },
    { $match: { record: { $elemMatch: { ...scope, archivedAt: null } } } },
    { $sort: { dueAt: -1, _id: -1 } },
    {
      $facet: {
        items: [{ $limit: 50 }, { $project: { enquiryId: 1, kind: 1, dueAt: 1, readAt: 1 } }],
        unread: [{ $match: { readAt: null } }, { $count: 'count' }],
      },
    },
  ]);
  return { items: rows[0]?.items ?? [], unread: rows[0]?.unread[0]?.count ?? 0 };
}

export async function markEnquiryRead(auth: AuthContext, id: string) {
  const scope = enquiryScope(auth);
  await mongoose.connection.transaction(async (session) => {
    if (!(await Enquiry.exists({ ...scope, enquiryId: id, archivedAt: null }).session(session)))
      throw notFound();
    await EnquiryNotice.updateMany(
      { userId: auth.userId, enquiryId: id, dueAt: { $lte: new Date() }, readAt: null },
      { readAt: new Date() },
      { session },
    );
  });
}

export async function exportEnquiries(auth: AuthContext, query: z.infer<typeof listQuery>) {
  if (auth.role !== 'ADMIN')
    throw new AuthError(403, 'ENQUIRY_FORBIDDEN', 'Only admins can export enquiries.');
  const rows = await Enquiry.find(enquiryFilter(auth, query))
    .sort(sorts[query.sort])
    .limit(10001)
    .select(listFields)
    .populate<{ assignedEmployee: { displayName: string } | null }>(
      'assignedEmployee',
      'displayName',
    )
    .lean();
  if (rows.length > 10000)
    throw new AuthError(
      400,
      'EXPORT_LIMIT',
      'Narrow the filters to export up to 10,000 enquiries.',
    );
  const cell = (value: unknown) => {
    const text = String(value ?? '');
    return `"${(/^[\s]*[=+@-]|^[\r\n\t]/.test(text) ? "'" : '') + text.replaceAll('"', '""')}"`;
  };
  return [
    'Enquiry ID,Name,Mobile,Property,Location,Service,Plan,Assigned employee,Priority,Status,Submitted (IST)',
    ...rows.map((row) =>
      [
        row.enquiryId,
        row.fullName,
        row.mobileNumber,
        row.propertyType,
        row.location,
        row.serviceInterest,
        row.selectedPlan,
        row.assignedEmployee?.displayName,
        row.priority,
        row.status,
        new Intl.DateTimeFormat('en-IN', {
          dateStyle: 'short',
          timeStyle: 'short',
          timeZone: 'Asia/Kolkata',
        }).format(row.createdAt),
      ]
        .map(cell)
        .join(','),
    ),
  ].join('\r\n');
}
