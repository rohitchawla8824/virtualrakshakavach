import { model, Schema } from 'mongoose';

export const cameraTypes = [
  'Indoor',
  'Outdoor',
  'PTZ',
  'Dome',
  'Bullet',
  'Dual Lens',
  'Other',
] as const;
export const connections = ['Wi-Fi', '4G SIM', 'Ethernet', 'DVR', 'NVR', 'Other'] as const;
export const methods = ['RTSP', 'WebRTC', 'HLS', 'Vendor API/SDK', 'DVR/NVR', 'MediaMTX'] as const;
export const issueCategories = [
  'Camera Offline',
  'Video Not Loading',
  'Poor Video Quality',
  'Camera Disconnected',
  'Incorrect Camera View',
  'Audio Problem',
  'Network Problem',
  'Other',
] as const;
export const incidentCategories = [
  'Suspicious Activity',
  'Unauthorized Entry',
  'Camera Tampering',
  'Camera Disconnection',
  'Technical Issue',
  'Other',
] as const;
export const issueStates = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const;
export const healthStates = ['UNKNOWN', 'ONLINE', 'OFFLINE'] as const;
const ref = (name: string) => ({ type: Schema.Types.ObjectId, ref: name });
const timestamps = { timestamps: true, versionKey: false } as const;

const camera = new Schema(
  {
    number: { type: String, required: true, unique: true, immutable: true },
    assetTag: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    brand: { type: String, required: true },
    modelNumber: { type: String, required: true },
    kind: { type: String, enum: cameraTypes, required: true },
    connection: { type: String, enum: connections, required: true },
    customerId: ref('Customer'),
    employeeId: ref('Employee'),
    installationAddress: { type: String, default: '' },
    location: { type: String, required: true },
    installedOn: String,
    enabled: { type: Boolean, default: true },
    customerLive: { type: Boolean, default: false },
    employeeLive: { type: Boolean, default: false },
    notes: { type: String, default: '' },
    removedAt: Date,
    method: { type: String, enum: methods },
    streamingEnabled: { type: Boolean, default: false },
    configurationStatus: {
      type: String,
      enum: ['NOT_CONFIGURED', 'CONFIGURED', 'CONNECTION_FAILED', 'DISABLED'],
      default: 'NOT_CONFIGURED',
    },
    health: { type: String, enum: healthStates, default: 'UNKNOWN' },
    lastHealthCheck: Date,
    lastSuccessfulConnection: Date,
    streamRevision: String,
    streamSource: { type: String, select: false },
    trialVerificationMode: { type: String, enum: ['TEST', 'CAMERA'], select: false },
  },
  timestamps,
);
camera.index({ removedAt: 1, number: 1 });
camera.index({ customerId: 1, removedAt: 1 });
camera.index({ employeeId: 1, removedAt: 1 });

const settings = new Schema(
  {
    _id: String,
    launched: { type: Boolean, default: false },
    trialCustomerId: ref('Customer'),
    trialCameraId: ref('Camera'),
    trialRevision: String,
    trialEnabled: { type: Boolean, default: false },
    retentionDays: { type: Number, default: 365 },
  },
  timestamps,
);
const counter = new Schema(
  { _id: String, value: { type: Number, default: 0 } },
  { versionKey: false },
);

const audit = new Schema(
  {
    cameraId: ref('Camera'),
    cameraNumber: String,
    customerId: ref('Customer'),
    previousCustomerId: ref('Customer'),
    employeeId: ref('Employee'),
    previousEmployeeId: ref('Employee'),
    actorId: ref('User'),
    role: String,
    event: { type: String, required: true },
    access: { type: String, enum: ['GRANTED', 'DENIED'] },
    reason: String,
    endedAt: Date,
    viewExpiresAt: Date,
    expiresAt: { type: Date, required: true },
  },
  timestamps,
);
audit.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
audit.index({ createdAt: -1 });
audit.index({ cameraId: 1, createdAt: -1 });
audit.index({ employeeId: 1, createdAt: -1 });
audit.index({ customerId: 1, createdAt: -1 });
audit.index({ actorId: 1, createdAt: -1 });

const image = new Schema({ data: Buffer, mime: String }, { _id: false });
const ticketFields = {
  number: { type: String, required: true, unique: true },
  cameraId: { ...ref('Camera'), required: true },
  cameraNumber: String,
  location: String,
  customerId: { ...ref('Customer'), required: true },
  reportedBy: { ...ref('User'), required: true },
  description: { type: String, required: true },
  status: { type: String, enum: issueStates, default: 'OPEN' },
  internalNotes: String,
  hasAttachment: { type: Boolean, default: false },
  attachment: { type: image, select: false },
};
const issue = new Schema(
  {
    ...ticketFields,
    category: { type: String, enum: issueCategories, required: true },
    assignedEmployeeId: ref('Employee'),
    resolution: String,
  },
  timestamps,
);
issue.index({ customerId: 1, createdAt: -1 });
issue.index({ cameraId: 1, createdAt: -1 });
issue.index({ status: 1, createdAt: -1 });

const incident = new Schema(
  {
    ...ticketFields,
    category: { type: String, enum: incidentCategories, required: true },
    occurredAt: { type: Date, required: true },
    priority: { type: String, enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'], required: true },
    actionTaken: String,
  },
  timestamps,
);
incident.index({ cameraId: 1, createdAt: -1 });
incident.index({ reportedBy: 1, createdAt: -1 });

export const Camera = model('Camera', camera);
export const CameraSettings = model('CameraSettings', settings);
export const CameraCounter = model('CameraCounter', counter);
export const CameraAudit = model('CameraAudit', audit);
export const CameraIssue = model('CameraIssue', issue);
export const CameraIncident = model('CameraIncident', incident);
export type CameraDocument = InstanceType<typeof Camera>;

export async function ensureCameraIndexes() {
  await Promise.all([
    Camera.createIndexes(),
    CameraAudit.createIndexes(),
    CameraIssue.createIndexes(),
    CameraIncident.createIndexes(),
    CameraViewing.createIndexes(),
  ]);
}

const viewing = new Schema({
  cameraId: { ...ref('Camera'), required: true },
  userId: { ...ref('User'), required: true },
  sessionId: { ...ref('AuthSession'), required: true },
  revision: { type: String, required: true },
  managed: { type: Boolean, default: false },
  cameraVersion: { type: Date, required: true },
  auditId: ref('CameraAudit'),
  gatewaySession: String,
  expiresAt: { type: Date, required: true },
});
viewing.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const CameraViewing = model('CameraViewing', viewing);
