import { Router, type RequestHandler } from 'express';
import multer, { MulterError } from 'multer';
import { Types } from 'mongoose';
import { z } from 'zod';
import { authenticateUser, requireCsrf, requireRole } from '../auth/auth.middleware.js';
import type { AuthContext } from '../auth/auth.types.js';
import { AuthError } from '../auth/auth.errors.js';
import { CustomerModel, EmployeeModel, UserModel } from '../identity/identity.model.js';
import { NotificationModel } from '../operations/operations.model.js';
import { exportRows } from '../reports/insights-export.js';
import {
  Camera,
  CameraAudit,
  CameraIncident,
  CameraIssue,
  CameraSettings,
  cameraTypes,
  connections,
  methods,
  healthStates,
  issueCategories,
  incidentCategories,
  issueStates,
} from './camera.model.js';
import {
  cameraGrants,
  cameraScope,
  customerCapacity,
  forbidden,
  getCameraSettings,
  missing,
  nextNumber,
  readCamera,
  readImage,
  recordEvent,
  requireCameraGrant,
  saveCamera,
  searchPattern,
  validateAssignments,
  visibleCamera,
} from './camera.service.js';

const id = z.string().regex(/^[a-f0-9]{24}$/i);
const label = (max: number) => z.string().trim().min(1).max(max);
const cameraFields = z
  .object({
    assetTag: label(100).transform((value) => value.toUpperCase()),
    name: label(120),
    brand: label(80),
    modelNumber: label(100),
    kind: z.enum(cameraTypes),
    connection: z.enum(connections),
    location: label(150),
    installationAddress: z.string().trim().max(500).optional(),
    installedOn: z.iso.date().nullable().optional(),
    notes: z.string().trim().max(1500).optional(),
    enabled: z.boolean().optional(),
    customerLive: z.boolean().optional(),
    employeeLive: z.boolean().optional(),
  })
  .strict();
const assignment = z
  .object({
    customerId: id.nullable(),
    employeeId: id.nullable(),
    confirmed: z.boolean().default(false),
  })
  .strict();
const pageQuery = z
  .object({
    q: z.string().trim().max(100).default(''),
    customerId: id.optional(),
    employeeId: id.optional(),
    cameraId: id.optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(24),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    sort: z.enum(['NEWEST', 'OLDEST', 'NUMBER', 'CUSTOMER']).default('NEWEST'),
    status: z
      .enum([
        ...healthStates,
        ...issueStates,
        'ASSIGNED',
        'UNASSIGNED',
        'DISABLED',
        'UNCONFIGURED',
        'OPEN_ISSUES',
        'GRANTED',
        'DENIED',
      ])
      .optional(),
    format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
  })
  .strict()
  .refine(({ from, to }) => !from || !to || from <= to, {
    message: 'End date must follow start date.',
  });
type PageQuery = z.infer<typeof pageQuery>;
const obj = (value: string) => new Types.ObjectId(value);
const offset = (query: PageQuery) => (query.page - 1) * query.limit;
const order = (query: PageQuery): Record<string, 1 | -1> =>
  query.sort === 'CUSTOMER'
    ? { customerId: 1, number: 1, _id: 1 }
    : query.sort === 'NUMBER'
      ? { number: 1, _id: 1 }
      : query.sort === 'OLDEST'
        ? { createdAt: 1, _id: 1 }
        : { createdAt: -1, _id: -1 };
const dateFilter = (q: PageQuery) =>
  q.from || q.to
    ? {
        createdAt: {
          ...(q.from ? { $gte: new Date(q.from + 'T00:00:00+05:30') } : {}),
          ...(q.to
            ? { $lt: new Date(new Date(q.to + 'T00:00:00+05:30').getTime() + 86400000) }
            : {}),
        },
      }
    : {};
const admin = requireRole('ADMIN');
import { trialRouter } from './camera-trial.routes.js';
import { discardGatewaySource } from './camera-source.service.js';
export const cameraRouter = Router();
cameraRouter.use(authenticateUser, (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

cameraRouter.use(trialRouter);

cameraRouter.get('/settings', async (req, res) => {
  const settings = await getCameraSettings();
  res.json(
    req.auth!.role === 'ADMIN'
      ? settings
      : { launched: settings.launched, providerReady: settings.providerReady },
  );
});
cameraRouter.patch('/settings', admin, requireCsrf, async (req, res) => {
  const settings = z
    .object({ launched: z.boolean(), retentionDays: z.number().int().min(30).max(3650) })
    .strict()
    .parse(req.body);
  await saveCamera(async (session) => {
    await CameraSettings.findByIdAndUpdate('global', { $set: settings }, { upsert: true, session });
    await recordEvent(req.auth!, 'SERVICE_SETTINGS_CHANGED', null, session, {
      reason: settings.launched ? 'PORTAL_ENABLED' : 'PORTAL_DISABLED',
    });
  });
  res.json(await getCameraSettings());
});

cameraRouter.get('/summary', admin, async (_req, res) => {
  const scope = { removedAt: null };
  const [groups, staff, issues] = await Promise.all([
    Camera.aggregate<{
      _id: null;
      total: number;
      assigned: number;
      disabled: number;
      online: number;
      offline: number;
      unknown: number;
      unconfigured: number;
    }>([
      { $match: scope },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          assigned: {
            $sum: { $cond: [{ $ne: [{ $ifNull: ['$customerId', null] }, null] }, 1, 0] },
          },
          disabled: { $sum: { $cond: [{ $eq: ['$enabled', false] }, 1, 0] } },
          online: { $sum: { $cond: [{ $eq: ['$health', 'ONLINE'] }, 1, 0] } },
          offline: { $sum: { $cond: [{ $eq: ['$health', 'OFFLINE'] }, 1, 0] } },
          unknown: { $sum: { $cond: [{ $eq: ['$health', 'UNKNOWN'] }, 1, 0] } },
          unconfigured: {
            $sum: { $cond: [{ $ne: ['$configurationStatus', 'CONFIGURED'] }, 1, 0] },
          },
        },
      },
    ]),
    EmployeeModel.countDocuments({
      status: 'ACTIVE',
      permissions: { $all: [cameraGrants.live, cameraGrants.view] },
    }),
    CameraIssue.countDocuments({ status: { $in: ['OPEN', 'IN_PROGRESS'] } }),
  ]);
  const {
    total = 0,
    assigned = 0,
    disabled = 0,
    online = 0,
    offline = 0,
    unknown = 0,
    unconfigured = 0,
  } = groups[0] ?? {};
  res.json({
    total,
    assigned,
    unassigned: total - assigned,
    disabled,
    online,
    offline,
    unknown,
    unconfigured,
    staff,
    issues,
  });
});

cameraRouter.get('/directory', admin, async (req, res) => {
  const { q, type } = z
    .object({
      q: z.string().trim().max(100).default(''),
      type: z.enum(['customers', 'employees', 'monitoring']),
    })
    .strict()
    .parse(req.query);
  const search = searchPattern(q);
  if (type === 'customers') {
    const matches = await CustomerModel.find({
      status: 'ACTIVE',
      archivedAt: null,
      $or: [{ displayName: search }, { customerNumber: search }, { shopName: search }],
    })
      .select('displayName customerNumber shopName shopAddress')
      .sort({ displayName: 1 })
      .limit(40)
      .lean();
    res.json({
      items: matches.map((c) => ({
        id: String(c._id),
        name: c.displayName,
        number: c.customerNumber,
        shop: c.shopName,
        address: c.shopAddress,
      })),
    });
    return;
  }
  const matches = await EmployeeModel.find({
    status: 'ACTIVE',
    $or: [{ displayName: search }, { employeeCode: search }],
    ...(type === 'monitoring'
      ? { permissions: { $all: [cameraGrants.view, cameraGrants.live] } }
      : {}),
  })
    .select('displayName employeeCode')
    .sort({ displayName: 1 })
    .limit(40)
    .lean();
  res.json({
    items: matches.map((e) => ({ id: String(e._id), name: e.displayName, number: e.employeeCode })),
  });
});

cameraRouter.get('/capacity/:id', async (req, res) => {
  const customerId = id.parse(req.params.id);
  if (
    req.auth!.role !== 'ADMIN' &&
    !(req.auth!.role === 'CUSTOMER' && req.auth!.customerId === customerId)
  )
    throw forbidden();
  res.json(await customerCapacity(customerId, req.auth!));
});

function inventoryFilter(auth: AuthContext, q: PageQuery) {
  const filter: Record<string, unknown> = { ...cameraScope(auth), ...dateFilter(q) };
  if (q.status && healthStates.some((state) => state === q.status)) {
    if (auth.role === 'EMPLOYEE') requireCameraGrant(auth, cameraGrants.health);
    filter.health = q.status;
  } else if (q.status === 'DISABLED') filter.enabled = false;
  else if (q.status === 'ASSIGNED' && auth.role !== 'CUSTOMER') filter.customerId = { $ne: null };
  else if (q.status === 'UNASSIGNED') {
    if (auth.role !== 'ADMIN') throw forbidden();
    filter.customerId = null;
  } else if (q.status === 'UNCONFIGURED') filter.configurationStatus = { $ne: 'CONFIGURED' };
  if (q.customerId) {
    if (auth.role === 'CUSTOMER' && auth.customerId !== q.customerId) throw missing();
    filter.customerId = obj(q.customerId);
  }
  if (q.employeeId) {
    if (auth.role !== 'ADMIN') throw forbidden();
    filter.employeeId = obj(q.employeeId);
  }
  if (q.cameraId) filter._id = obj(q.cameraId);
  return filter;
}

cameraRouter.get('/', async (req, res) => {
  const auth = req.auth!;
  if (auth.role === 'EMPLOYEE') requireCameraGrant(auth, cameraGrants.view);
  const q = pageQuery.parse(req.query);
  if (q.format !== 'json') requireCameraGrant(auth, cameraGrants.reports);
  const filter = inventoryFilter(auth, q);
  if (q.q) {
    const search = searchPattern(q.q);
    const customerIds =
      auth.role === 'CUSTOMER'
        ? []
        : await CustomerModel.find({
            $or: [{ displayName: search }, { customerNumber: search }, { shopName: search }],
          }).distinct('_id');
    filter.$or = [
      { number: search },
      { name: search },
      { location: search },
      { customerId: { $in: customerIds } },
      ...(auth.role === 'ADMIN'
        ? [{ assetTag: search }, { brand: search }, { modelNumber: search }]
        : []),
    ];
  }
  const [records, total, settings] = await Promise.all([
    Camera.find(filter)
      .sort(order(q))
      .skip(q.format === 'json' ? offset(q) : 0)
      .limit(q.format === 'json' ? q.limit : 5001),
    Camera.countDocuments(filter),
    getCameraSettings(),
  ]);
  if (records.length > 5000)
    throw new AuthError(400, 'EXPORT_LIMIT', 'Filter to 5,000 records or fewer.');
  const customers = await CustomerModel.find({
    _id: { $in: records.flatMap((c) => (c.customerId ? [c.customerId] : [])) },
  })
    .select('displayName customerNumber shopName')
    .lean();
  const employees =
    auth.role === 'ADMIN'
      ? await EmployeeModel.find({
          _id: { $in: records.flatMap((c) => (c.employeeId ? [c.employeeId] : [])) },
        })
          .select('displayName employeeCode')
          .lean()
      : [];
  const customerNames = new Map(customers.map((c) => [String(c._id), c]));
  const employeeNames = new Map(employees.map((e) => [String(e._id), e]));
  const items = records.map((camera) => {
    const row = visibleCamera(camera, auth);
    const customer = customerNames.get(String(camera.customerId));
    const employee = employeeNames.get(String(camera.employeeId));
    return {
      ...row,
      customerName: customer?.displayName,
      customerNumber: customer?.customerNumber,
      shopName: customer?.shopName,
      ...(auth.role === 'ADMIN'
        ? { employeeName: employee?.displayName, employeeCode: employee?.employeeCode }
        : {}),
    };
  });
  if (q.format !== 'json') {
    await exportRows(
      res,
      q.format,
      'camera-inventory',
      q.from ?? '',
      q.to ?? '',
      items.map(
        ({
          number,
          name,
          location,
          customerName,
          customerNumber,
          enabled,
          health,
          configurationStatus,
          ...rest
        }) => ({
          number,
          name,
          location,
          customerName,
          customerNumber,
          enabled,
          health,
          configurationStatus,
          ...('employeeName' in rest
            ? { employeeName: rest.employeeName, employeeCode: rest.employeeCode }
            : {}),
        }),
      ),
    );
  } else
    res.json({ items, total, launched: settings.launched, providerReady: settings.providerReady });
});

cameraRouter.post('/', admin, requireCsrf, async (req, res) => {
  const input = cameraFields
    .extend({ customerId: id.nullable().default(null), employeeId: id.nullable().default(null) })
    .parse(req.body);
  const auth = req.auth!;
  const saved = await saveCamera(async (session) => {
    await validateAssignments(input.customerId, input.employeeId, session);
    const camera = await new Camera({ ...input, number: await nextNumber('CAM', session) }).save({
      session,
    });
    await recordEvent(auth, 'CAMERA_REGISTERED', camera, session);
    return visibleCamera(camera, auth);
  });
  res.status(201).json(saved);
});

cameraRouter.patch('/:id', admin, requireCsrf, async (req, res) => {
  const cameraId = id.parse(req.params.id),
    patch = cameraFields.partial().parse(req.body),
    auth = req.auth!;
  const saved = await saveCamera(async (session) => {
    const camera = await readCamera(cameraId, auth, session);
    if (!camera) throw missing();
    const accessFields = ['enabled', 'customerLive', 'employeeLive'] as const;
    const changes = accessFields.filter(
      (field) => patch[field] !== undefined && patch[field] !== camera[field],
    );
    camera.set(patch);
    await camera.save({ session });
    await recordEvent(
      auth,
      changes.length ? 'ACCESS_CHANGED' : 'CAMERA_UPDATED',
      camera,
      session,
      changes.length
        ? { reason: changes.map((field) => field + '=' + String(camera[field])).join(', ') }
        : {},
    );
    return visibleCamera(camera, auth);
  });
  res.json(saved);
});

cameraRouter.post('/:id/assignment', admin, requireCsrf, async (req, res) => {
  const cameraId = id.parse(req.params.id),
    body = assignment.parse(req.body),
    auth = req.auth!;
  const saved = await saveCamera(async (session) => {
    const camera = await readCamera(cameraId, auth, session).select('+streamSource');
    if (!camera) throw missing();
    const customerChanged = (camera.customerId?.toString() ?? null) !== body.customerId;
    const employeeChanged = (camera.employeeId?.toString() ?? null) !== body.employeeId;
    if (!customerChanged && !employeeChanged)
      return { camera: visibleCamera(camera, auth), discarded: undefined as string | undefined };
    if (
      ((customerChanged && camera.customerId) || (employeeChanged && camera.employeeId)) &&
      !body.confirmed
    )
      throw new AuthError(
        409,
        'CONFIRM_REASSIGNMENT',
        'Confirm the camera reassignment. Existing access will be revoked.',
      );
    await validateAssignments(body.customerId, body.employeeId, session);
    const previous = {
      previousCustomerId: camera.customerId,
      previousEmployeeId: camera.employeeId,
    };
    const discarded = customerChanged ? (camera.streamRevision ?? undefined) : undefined;
    camera.set({
      ...(discarded
        ? {
            streamRevision: undefined,
            streamSource: undefined,
            streamingEnabled: false,
            configurationStatus: 'NOT_CONFIGURED',
            health: 'UNKNOWN',
            lastHealthCheck: undefined,
            lastSuccessfulConnection: undefined,
          }
        : {}),
      customerId: body.customerId,
      employeeId: body.employeeId,
      ...(customerChanged
        ? { customerLive: false, employeeLive: false }
        : employeeChanged
          ? { employeeLive: false }
          : {}),
    });
    await camera.save({ session });
    await recordEvent(auth, 'ASSIGNMENT_CHANGED', camera, session, previous);
    return { camera: visibleCamera(camera, auth), discarded };
  });
  await discardGatewaySource(saved.discarded);
  res.json(saved.camera);
});

cameraRouter.delete('/:id', admin, requireCsrf, async (req, res) => {
  const cameraId = id.parse(req.params.id),
    auth = req.auth!;
  const discarded = await saveCamera(async (session) => {
    const camera = await readCamera(cameraId, auth, session).select('+streamSource');
    if (!camera) throw missing();
    const revision = camera.streamRevision;
    camera.set({
      streamRevision: undefined,
      streamSource: undefined,
      removedAt: new Date(),
      enabled: false,
      customerLive: false,
      employeeLive: false,
      streamingEnabled: false,
    });
    await camera.save({ session });
    await recordEvent(auth, 'CAMERA_REMOVED', camera, session);
    return revision;
  });
  await discardGatewaySource(discarded);
  res.status(204).end();
});

cameraRouter.patch('/:id/configuration', admin, requireCsrf, async (req, res) => {
  const cameraId = id.parse(req.params.id),
    auth = req.auth!;
  const input = z
    .object({ method: z.enum(methods).nullable(), disabled: z.boolean() })
    .strict()
    .parse(req.body);
  const saved = await saveCamera(async (session) => {
    const camera = await readCamera(cameraId, auth, session);
    if (!camera) throw missing();
    if (camera.streamRevision)
      throw new AuthError(409, 'MANAGED_STREAM', 'Manage this camera in Stream URL settings.');
    camera.set({
      method: input.method,
      configurationStatus: input.disabled ? 'DISABLED' : 'NOT_CONFIGURED',
      streamingEnabled: false,
    });
    await camera.save({ session });
    await recordEvent(auth, 'CONFIGURATION_CHANGED', camera, session, {
      reason: input.disabled ? 'DISABLED' : (input.method ?? 'NOT_CONFIGURED'),
    });
    return visibleCamera(camera, auth);
  });
  res.json(saved);
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 7, fieldSize: 4096 },
}).single('attachment');
const attachment: RequestHandler = (req, res, next) => {
  upload(req, res, (error) => {
    if (error instanceof MulterError)
      next(
        new AuthError(400, 'INVALID_ATTACHMENT', 'Choose one PNG or JPEG attachment up to 2 MB.'),
      );
    else next(error);
  });
};
const issueInput = z
  .object({ category: z.enum(issueCategories), description: label(1800) })
  .strict();
const incidentInput = z
  .object({
    category: z.enum(incidentCategories),
    description: label(1800),
    occurredAt: z.iso.datetime({ offset: true }),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
    actionTaken: z.string().trim().max(1000).default(''),
  })
  .strict()
  .refine((input) => Date.parse(input.occurredAt) <= Date.now(), {
    message: 'Incident time must be in the past.',
  });

for (const kind of ['issues', 'incidents'] as const) {
  const incident = kind === 'incidents';
  const Model = incident ? (CameraIncident as unknown as typeof CameraIssue) : CameraIssue;
  cameraRouter.post(
    '/:id/' + kind,
    requireCsrf,
    (req, _res, next) => {
      const auth = req.auth!;
      if (incident) requireCameraGrant(auth, cameraGrants.incident);
      else if (auth.role === 'EMPLOYEE') requireCameraGrant(auth, cameraGrants.issue);
      next();
    },
    attachment,
    async (req, res) => {
      const auth = req.auth!,
        cameraId = id.parse(req.params.id);
      const input = (incident ? incidentInput : issueInput).parse(req.body);
      const evidence = readImage(req.file);
      const ticket = await saveCamera(async (session) => {
        const camera = await readCamera(cameraId, auth, session);
        if (!camera) throw missing();
        if (!camera.customerId)
          throw new AuthError(
            409,
            'CUSTOMER_REQUIRED',
            'Assign a customer before reporting this camera.',
          );
        const ticket = await new Model({
          ...input,
          number: await nextNumber(incident ? 'INC' : 'ISS', session),
          cameraId: camera._id,
          cameraNumber: camera.number,
          location: camera.location,
          customerId: camera.customerId,
          reportedBy: auth.userId,
          hasAttachment: Boolean(evidence),
          attachment: evidence,
        }).save({ session });
        await recordEvent(auth, incident ? 'INCIDENT_REPORTED' : 'ISSUE_REPORTED', camera, session);
        return { id: String(ticket._id), number: ticket.number };
      });
      res.status(201).json(ticket);
    },
  );

  function enforceRead(auth: AuthContext) {
    if (incident) requireCameraGrant(auth, cameraGrants.incident);
    else if (
      auth.role === 'EMPLOYEE' &&
      !auth.permissions.includes(cameraGrants.issue) &&
      !auth.permissions.includes(cameraGrants.view)
    )
      throw forbidden();
  }
  async function ticketScope(auth: AuthContext) {
    enforceRead(auth);
    if (auth.role === 'ADMIN') return {};
    if (auth.role === 'CUSTOMER') {
      if (!auth.customerId) throw forbidden();
      return { customerId: obj(auth.customerId) };
    }
    const assigned = await Camera.find(cameraScope(auth)).select('customerId').lean();
    return assigned.length
      ? {
          $and: [
            {
              $or: assigned.map((camera) => ({
                cameraId: camera._id,
                customerId: camera.customerId,
              })),
            },
          ],
        }
      : { cameraId: { $in: [] } };
  }
  cameraRouter.get('/' + kind, async (req, res) => {
    const auth = req.auth!,
      q = pageQuery.parse(req.query);
    if (q.format !== 'json') requireCameraGrant(auth, cameraGrants.reports);
    const filter: Record<string, unknown> = { ...(await ticketScope(auth)), ...dateFilter(q) };
    const conditions: Record<string, unknown>[] = [];
    if (q.customerId) conditions.push({ customerId: obj(q.customerId) });
    if (q.cameraId) conditions.push({ cameraId: obj(q.cameraId) });
    if (q.employeeId && auth.role === 'ADMIN' && !incident)
      conditions.push({ assignedEmployeeId: obj(q.employeeId) });
    if (q.status)
      filter.status = q.status === 'OPEN_ISSUES' ? { $in: ['OPEN', 'IN_PROGRESS'] } : q.status;
    if (q.q) {
      const search = searchPattern(q.q);
      filter.$or = [
        { number: search },
        { cameraNumber: search },
        { location: search },
        { category: search },
        { description: search },
      ];
    }
    if (conditions.length)
      filter.$and = [...(Array.isArray(filter.$and) ? filter.$and : []), ...conditions];
    const [rows, total] = await Promise.all([
      Model.find(filter)
        .select(
          auth.role === 'ADMIN'
            ? '-attachment'
            : '-attachment -internalNotes -assignedEmployeeId -reportedBy',
        )
        .sort(order(q))
        .skip(q.format === 'json' ? offset(q) : 0)
        .limit(q.format === 'json' ? q.limit : 5001)
        .lean(),
      Model.countDocuments(filter),
    ]);
    const items = rows.map(({ _id, ...row }) => ({ id: String(_id), ...row }));
    if (q.format !== 'json') {
      if (items.length > 5000)
        throw new AuthError(400, 'EXPORT_LIMIT', 'Filter to 5,000 records or fewer.');
      await exportRows(res, q.format, 'camera-' + kind, q.from ?? '', q.to ?? '', items);
    } else res.json({ items, total });
  });

  cameraRouter.get('/' + kind + '/:id/attachment', async (req, res) => {
    const auth = req.auth!,
      ticketId = id.parse(req.params.id);
    const ticket = await Model.findOne({ _id: ticketId, ...(await ticketScope(auth)) }).select(
      '+attachment',
    );
    if (!ticket?.attachment?.data) throw missing();
    const mime = ticket.attachment.mime;
    if (mime !== 'image/png' && mime !== 'image/jpeg') throw missing();
    res
      .set('X-Content-Type-Options', 'nosniff')
      .attachment(ticket.number + (mime === 'image/png' ? '.png' : '.jpg'))
      .type(mime)
      .send(ticket.attachment.data);
  });

  cameraRouter.patch('/' + kind + '/:id', admin, requireCsrf, async (req, res) => {
    const ticketId = id.parse(req.params.id);
    const shared = z
      .object({
        status: z.enum(issueStates).optional(),
        internalNotes: z.string().trim().max(1500).optional(),
      })
      .strict();
    const issuePatch = shared.extend({
      assignedEmployeeId: id.nullable().optional(),
      resolution: z.string().trim().max(300).optional(),
    });
    const patch = (incident ? shared : issuePatch).parse(req.body);
    const auth = req.auth!;
    await saveCamera(async (session) => {
      const ticket = await Model.findById(ticketId).session(session);
      if (!ticket) throw missing();
      if (
        'assignedEmployeeId' in patch &&
        patch.assignedEmployeeId &&
        !(await EmployeeModel.exists({ _id: patch.assignedEmployeeId, status: 'ACTIVE' }).session(
          session,
        ))
      )
        throw new AuthError(400, 'INVALID_EMPLOYEE', 'Choose an active employee.');
      ticket.set(patch);
      await ticket.save({ session });
      const camera = await Camera.findById(ticket.cameraId).session(session);
      await recordEvent(auth, incident ? 'INCIDENT_UPDATED' : 'ISSUE_UPDATED', camera, session);
    });
    res.status(204).end();
  });
}

cameraRouter.post('/:id/notify-customer', requireCsrf, async (req, res) => {
  const auth = req.auth!;
  requireCameraGrant(auth, cameraGrants.notify);
  const cameraId = id.parse(req.params.id);
  const body = z
    .object({ message: label(300), issueId: id.optional() })
    .strict()
    .parse(req.body);
  await saveCamera(async (session) => {
    const camera = await readCamera(cameraId, auth, session);
    if (!camera?.customerId) throw missing();
    const issue = body.issueId
      ? await CameraIssue.findOne({
          _id: body.issueId,
          cameraId,
          customerId: camera.customerId,
        }).session(session)
      : null;
    if (body.issueId && !issue) throw missing();
    const customer = await CustomerModel.findOne({
      _id: camera.customerId,
      status: 'ACTIVE',
      archivedAt: null,
    })
      .select('displayName userId')
      .session(session);
    if (
      !customer?.userId ||
      !(await UserModel.exists({
        _id: customer.userId,
        role: 'CUSTOMER',
        status: 'ACTIVE',
      }).session(session))
    )
      throw new AuthError(
        409,
        'CUSTOMER_UNAVAILABLE',
        'The customer has no active portal account.',
      );
    await new NotificationModel({
      userId: customer.userId,
      receiverName: customer.displayName,
      receiverRole: 'CUSTOMER',
      senderId: auth.userId,
      senderRole: auth.role,
      title: issue ? 'Camera issue update' : 'Camera update',
      message: body.message,
      entityType: issue ? 'CameraIssue' : 'Camera',
      entityId: issue?._id ?? camera._id,
      type: 'MANUAL',
      channel: 'IN_APP',
      status: 'SENT',
      sentAt: new Date(),
    }).save({ session });
    if (issue) {
      issue.resolution = body.message;
      await issue.save({ session });
    }
    await recordEvent(auth, 'CUSTOMER_NOTIFIED', camera, session);
  });
  res.status(204).end();
});

cameraRouter.get('/history', async (req, res) => {
  const auth = req.auth!,
    q = pageQuery.parse(req.query);
  requireCameraGrant(auth, cameraGrants.history);
  if (q.format !== 'json') requireCameraGrant(auth, cameraGrants.reports);
  const filter: Record<string, unknown> = { ...dateFilter(q) };
  if (auth.role === 'EMPLOYEE') filter.actorId = obj(auth.userId);
  const conditions: Record<string, unknown>[] = [];
  if (q.customerId)
    conditions.push({
      $or: [{ customerId: obj(q.customerId) }, { previousCustomerId: obj(q.customerId) }],
    });
  if (q.employeeId && auth.role === 'ADMIN') {
    const employee = await EmployeeModel.findById(q.employeeId).select('userId').lean();
    conditions.push({
      $or: [
        { employeeId: obj(q.employeeId) },
        { previousEmployeeId: obj(q.employeeId) },
        ...(employee?.userId ? [{ actorId: employee.userId }] : []),
      ],
    });
  }
  if (q.cameraId) filter.cameraId = obj(q.cameraId);
  if (q.status) filter.access = q.status;
  if (q.q) {
    const search = searchPattern(q.q);
    filter.$or = [{ cameraNumber: search }, { event: search }, { reason: search }];
  }
  if (conditions.length) filter.$and = conditions;
  const [events, total] = await Promise.all([
    CameraAudit.find(filter)
      .select('-expiresAt')
      .sort(q.sort === 'NUMBER' ? { cameraNumber: 1, _id: 1 } : order(q))
      .skip(q.format === 'json' ? offset(q) : 0)
      .limit(q.format === 'json' ? q.limit : 5001)
      .lean(),
    CameraAudit.countDocuments(filter),
  ]);
  const now = Date.now();
  const items = events.map(({ viewExpiresAt, ...event }) => ({
    ...event,
    endedAt:
      event.endedAt ??
      (viewExpiresAt && viewExpiresAt.getTime() <= now ? viewExpiresAt : undefined),
  }));
  if (q.format !== 'json') {
    if (items.length > 5000)
      throw new AuthError(400, 'EXPORT_LIMIT', 'Filter to 5,000 records or fewer.');
    await exportRows(res, q.format, 'camera-history', q.from ?? '', q.to ?? '', items);
  } else res.json({ items, total });
});

cameraRouter.get('/:id', async (req, res) => {
  const auth = req.auth!;
  if (auth.role === 'EMPLOYEE') requireCameraGrant(auth, cameraGrants.view);
  const camera = await readCamera(id.parse(req.params.id), auth);
  if (!camera) throw missing();
  res.json(visibleCamera(camera, auth));
});
