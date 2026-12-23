import mongoose, { Types, type ClientSession } from 'mongoose';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { CustomerModel, EmployeeModel } from '../identity/identity.model.js';
import { SubscriptionModel } from '../subscriptions/subscription.model.js';
import {
  Camera,
  CameraAudit,
  CameraCounter,
  CameraSettings,
  type CameraDocument,
} from './camera.model.js';

export const cameraGrants = {
  view: 'cameras:view',
  live: 'cameras:monitor',
  health: 'cameras:status',
  issue: 'cameras:report-issue',
  incident: 'cameras:incidents',
  history: 'cameras:history',
  reports: 'cameras:reports',
  notify: 'cameras:notify',
} as const;

export const missing = () => new AuthError(404, 'NOT_FOUND', 'Camera record not found.');
export const forbidden = () =>
  new AuthError(403, 'FORBIDDEN', 'You do not have camera access for this action.');
export function requireCameraGrant(auth: AuthContext, grant: string) {
  if (auth.role === 'ADMIN') return;
  if (auth.role !== 'EMPLOYEE' || !auth.employeeId || !auth.permissions.includes(grant))
    throw forbidden();
}

export function cameraScope(auth: AuthContext) {
  if (auth.role === 'ADMIN') return { removedAt: null };
  if (auth.role === 'CUSTOMER' && auth.customerId)
    return { removedAt: null, customerId: new Types.ObjectId(auth.customerId) };
  if (auth.role === 'EMPLOYEE' && auth.employeeId)
    return { removedAt: null, employeeId: new Types.ObjectId(auth.employeeId) };
  throw forbidden();
}

export function readCamera(id: string, auth: AuthContext, session?: ClientSession) {
  return Camera.findOne({ ...cameraScope(auth), _id: id }).session(session ?? null);
}

export function visibleCamera(camera: CameraDocument, auth: AuthContext) {
  const base = {
    id: String(camera._id),
    number: camera.number,
    name: camera.name,
    location: camera.location,
    customerId: camera.customerId ? String(camera.customerId) : null,
    enabled: camera.enabled,
    liveAccess:
      camera.enabled &&
      camera.configurationStatus !== 'DISABLED' &&
      (auth.role === 'ADMIN' ||
        (auth.role === 'CUSTOMER'
          ? camera.customerLive
          : camera.employeeLive && auth.permissions.includes(cameraGrants.live))),
    ...(auth.role !== 'EMPLOYEE' || auth.permissions.includes(cameraGrants.health)
      ? {
          health: camera.health,
          lastHealthCheck: camera.lastHealthCheck,
        }
      : {}),
    configurationStatus: camera.configurationStatus,
  };
  return auth.role !== 'ADMIN'
    ? base
    : {
        ...base,
        assetTag: camera.assetTag,
        brand: camera.brand,
        modelNumber: camera.modelNumber,
        kind: camera.kind,
        connection: camera.connection,
        employeeId: camera.employeeId ? String(camera.employeeId) : null,
        installationAddress: camera.installationAddress,
        installedOn: camera.installedOn,
        customerLive: camera.customerLive,
        employeeLive: camera.employeeLive,
        notes: camera.notes,
        method: camera.method,
        streamingEnabled: camera.streamingEnabled,
        sourceConfigured: !!camera.streamRevision,
        lastSuccessfulConnection: camera.lastSuccessfulConnection,
      };
}

export async function getCameraSettings(session?: ClientSession) {
  const settings = await CameraSettings.findById('global')
    .session(session ?? null)
    .lean();
  return {
    launched: settings?.launched ?? false,
    retentionDays: settings?.retentionDays ?? 365,
    providerReady: false,
  };
}

export async function nextNumber(prefix: string, session: ClientSession) {
  const counter = await CameraCounter.findOneAndUpdate(
    { _id: prefix },
    { $inc: { value: 1 } },
    { upsert: true, returnDocument: 'after', session, setDefaultsOnInsert: false },
  );
  return 'VRK-' + prefix + '-' + String(counter.value).padStart(6, '0');
}

type AuditFields = {
  previousCustomerId?: Types.ObjectId | null;
  previousEmployeeId?: Types.ObjectId | null;
  access?: 'GRANTED' | 'DENIED';
  reason?: string;
};
export async function recordEvent(
  auth: AuthContext,
  event: string,
  camera?: CameraDocument | null,
  session?: ClientSession,
  fields: AuditFields = {},
) {
  const settings = await getCameraSettings(session);
  await new CameraAudit({
    event,
    cameraId: camera?._id,
    cameraNumber: camera?.number,
    customerId: camera?.customerId,
    employeeId: camera?.employeeId,
    actorId: auth.userId,
    role: auth.role,
    ...fields,
    expiresAt: new Date(Date.now() + settings.retentionDays * 86400000),
  }).save({ session });
}

export async function validateAssignments(
  customerId: string | null | undefined,
  employeeId: string | null | undefined,
  session: ClientSession,
) {
  if (
    customerId &&
    !(await CustomerModel.exists({ _id: customerId, status: 'ACTIVE', archivedAt: null }).session(
      session,
    ))
  )
    throw new AuthError(400, 'INVALID_CUSTOMER', 'Choose an active customer.');
  if (
    employeeId &&
    !(await EmployeeModel.exists({ _id: employeeId, status: 'ACTIVE' }).session(session))
  )
    throw new AuthError(400, 'INVALID_EMPLOYEE', 'Choose an active employee.');
  if (employeeId && !customerId)
    throw new AuthError(
      400,
      'ASSIGN_CUSTOMER_FIRST',
      'Assign a customer before assigning an employee.',
    );
}

export async function customerCapacity(customerId: string, auth: AuthContext) {
  const customer = await CustomerModel.findById(customerId)
    .select('displayName customerNumber')
    .lean();
  if (!customer) throw missing();
  const now = new Date();
  const [subscription, registered] = await Promise.all([
    SubscriptionModel.findOne({
      customerId,
      status: 'ACTIVE',
      startsAt: { $lte: now },
      endsAt: { $gt: now },
    })
      .sort({ startsAt: -1, _id: -1 })
      .select('cameraCount')
      .lean(),
    Camera.countDocuments({ ...cameraScope(auth), customerId }),
  ]);
  const subscribed = subscription?.cameraCount ?? null;
  return {
    id: customerId,
    name: customer.displayName,
    number: customer.customerNumber,
    subscribed,
    registered,
    remaining: subscribed == null ? null : Math.max(0, subscribed - registered),
    excess: subscribed == null ? null : Math.max(0, registered - subscribed),
  };
}

export async function requestViewing(auth: AuthContext, cameraId: string) {
  const camera = await readCamera(cameraId, auth);
  if (!camera) {
    await recordEvent(auth, 'VIEW_REQUEST', null, undefined, {
      access: 'DENIED',
      reason: 'NOT_FOUND',
    });
    throw missing();
  }
  const permitted =
    auth.role !== 'EMPLOYEE' ||
    (auth.permissions.includes(cameraGrants.view) && auth.permissions.includes(cameraGrants.live));
  const access =
    camera.enabled &&
    camera.configurationStatus !== 'DISABLED' &&
    (auth.role === 'ADMIN' ||
      (auth.role === 'CUSTOMER' ? camera.customerLive : permitted && camera.employeeLive));
  const settings = await getCameraSettings();
  const reason = !access
    ? 'ACCESS_DISABLED'
    : !settings.launched
      ? 'SERVICE_NOT_LAUNCHED'
      : camera.health === 'OFFLINE'
        ? 'CAMERA_OFFLINE'
        : 'PROVIDER_PENDING';
  await recordEvent(auth, 'VIEW_REQUEST', camera, undefined, { access: 'DENIED', reason });
  // Future providers must validate a short-lived, camera-bound grant again at their gateway.
  throw new AuthError(
    access ? 409 : 403,
    reason,
    access
      ? 'A supported streaming provider is not ready for this camera.'
      : 'Live access is disabled for this camera.',
  );
}

export async function saveCamera<T>(operation: (session: ClientSession) => Promise<T>) {
  try {
    return await mongoose.connection.transaction(operation);
  } catch (error) {
    if ((error as { code?: number }).code === 11000)
      throw new AuthError(
        409,
        'DUPLICATE_CAMERA',
        'The hardware serial or asset tag is already registered.',
      );
    throw error;
  }
}

export function searchPattern(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

export function readImage(file?: Express.Multer.File) {
  if (!file) return undefined;
  const png = file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = file.buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (!(png && file.mimetype === 'image/png') && !(jpeg && file.mimetype === 'image/jpeg'))
    throw new AuthError(400, 'INVALID_IMAGE', 'Choose a PNG or JPEG image.');
  return { mime: file.mimetype, data: file.buffer };
}
