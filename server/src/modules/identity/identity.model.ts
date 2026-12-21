import { model, Schema } from 'mongoose';

const userSchema = new Schema(
  {
    email: { type: String, trim: true, lowercase: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['ADMIN', 'EMPLOYEE', 'CUSTOMER'], required: true },
    status: {
      type: String,
      enum: ['INVITED', 'ACTIVE', 'SUSPENDED'],
      default: 'INVITED',
      required: true,
    },
    mustChangePassword: { type: Boolean, default: true, required: true },
  },
  { timestamps: true, versionKey: false },
);
userSchema.pre('validate', function () {
  if (this.role !== 'CUSTOMER' && !this.email)
    this.invalidate('email', 'Email is required for staff accounts.');
});
userSchema.index({ email: 1 }, { unique: true, sparse: true, name: 'users_email_unique' });
userSchema.index({ role: 1, status: 1 }, { name: 'users_role_status' });

const employeeSchema = new Schema(
  {
    employeeCode: {
      type: String,
      trim: true,
      immutable: true,
      match: /^VRK-EMP\d{2,}$/,
    },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    displayName: { type: String, required: true, trim: true, maxlength: 160 },
    phone: { type: String, trim: true, maxlength: 32 },
    permissions: { type: [String], default: [] },
    status: { type: String, enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE', required: true },
  },
  { timestamps: true, versionKey: false },
);
employeeSchema.index(
  { employeeCode: 1 },
  { unique: true, sparse: true, name: 'employees_code_unique' },
);
employeeSchema.index({ status: 1, displayName: 1 }, { name: 'employees_status_name' });

const referralSchema = new Schema(
  {
    referrerId: { type: Schema.Types.ObjectId, required: true },
    referrerNumber: { type: String, required: true },
    referrerName: { type: String, required: true },
    customerName: { type: String, required: true },
    phoneKey: { type: String, required: true, select: false },
    emailKey: { type: String, select: false },
    appliedBy: { type: Schema.Types.ObjectId, required: true, select: false },
    appliedAt: { type: Date, required: true },
    rewardRecipient: { type: String, enum: ['REFERRER'] },
    startsAt: Date,
    endsAt: Date,
    nextBillingAt: Date,
    valuePaise: { type: Number, required: true, validate: Number.isSafeInteger },
    sponsoredInstallationPaise: { type: Number, required: true, validate: Number.isSafeInteger },
    installationWaived: { type: Boolean, required: true },
    cancelledAt: Date,
    billedAt: Date,
    complimentarySubscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription' },
  },
  { _id: false },
);

export function referralRewardStatus(referral: {
  cancelledAt?: Date | null;
  startsAt?: Date | null;
  endsAt?: Date | null;
}, now = new Date()) {
  if (referral.cancelledAt) return 'CANCELLED';
  if (!referral.startsAt || !referral.endsAt) return 'PENDING';
  if (referral.startsAt > now) return 'SCHEDULED';
  return referral.endsAt <= now ? 'COMPLETED' : 'ACTIVE';
}
const customerSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', unique: true, sparse: true },
    customerNumber: { type: String, trim: true, immutable: true, match: /^VRK-?\d{6,}$/ },
    sourceEnquiryId: { type: String, select: false },
    enquiryConversionPhone: { type: String, select: false },
    enquiryConversionEmail: { type: String, select: false },
    displayName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
      set: (value: string) => value.toUpperCase(),
    },
    shopName: { type: String, trim: true, maxlength: 160 },
    shopAddress: { type: String, trim: true, maxlength: 1000 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254 },
    phone: { type: String, trim: true, maxlength: 32 },
    cameraCount: { type: Number, min: 1, max: 100000, validate: Number.isSafeInteger },
    referral: { type: referralSchema },
    referralScheduleVersion: { type: Number, select: false },
    installationChargePaise: {
      type: Number,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
      required: true,
    },
    assignedEmployeeIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Employee' }], default: [] },
    primaryEmployeeId: { type: Schema.Types.ObjectId, ref: 'Employee' },
    archivedAt: { type: Date },
    status: { type: String, enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE', required: true },
  },
  { timestamps: true, versionKey: false },
);
export const referralIndexes = [
  ['referral.phoneKey', 'customer_referral_phone_unique'],
  ['referral.emailKey', 'customer_referral_email_unique'],
] as const;
for (const [field, name] of referralIndexes) {
  customerSchema.index({ [field]: 1 }, { unique: true, sparse: true, name });
}
customerSchema.index({ 'referral.appliedAt': -1 }, { sparse: true, name: 'customer_referral_date' });
customerSchema.index({ 'referral.referrerId': 1, 'referral.appliedAt': 1 }, { sparse: true, name: 'customer_referrer_queue' });
const customerCounterSchema = new Schema(
  {
    _id: { type: String, required: true },
    value: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { timestamps: true, versionKey: false },
);
const employeeCounterSchema = new Schema(
  {
    _id: { type: String, required: true },
    value: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { timestamps: true, versionKey: false },
);

const authSessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    familyId: { type: String, required: true, index: true },
    refreshTokenHash: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true },
    familyExpiresAt: { type: Date, required: true },
    revokedAt: { type: Date },
    replacedBySessionId: { type: Schema.Types.ObjectId, ref: 'AuthSession' },
    lastUsedAt: { type: Date },
    userAgent: { type: String, maxlength: 300 },
  },
  { timestamps: true, versionKey: false },
);
authSessionSchema.index(
  { refreshTokenHash: 1 },
  { unique: true, name: 'auth_sessions_refresh_hash_unique' },
);
authSessionSchema.index(
  { userId: 1, revokedAt: 1, expiresAt: 1 },
  { name: 'auth_sessions_user_active' },
);
authSessionSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'auth_sessions_expiry_ttl' },
);

const oneTimeTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true, select: false },
    purpose: {
      type: String,
      enum: ['INVITATION', 'EMAIL_CHANGE'],
      required: true,
    },
    targetEmail: { type: String, trim: true, lowercase: true, maxlength: 254 },
    expiresAt: { type: Date, required: true },
    consumedAt: { type: Date },
  },
  { timestamps: true, versionKey: false },
);
oneTimeTokenSchema.index({ tokenHash: 1 }, { unique: true, name: 'one_time_tokens_hash_unique' });
oneTimeTokenSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'one_time_tokens_expiry_ttl' },
);
oneTimeTokenSchema.index(
  { userId: 1, purpose: 1, consumedAt: 1 },
  { name: 'one_time_tokens_user_purpose' },
);
customerSchema.index({ email: 1 }, { name: 'customers_email' });
export const enquiryCustomerIndexes = ['sourceEnquiryId', 'enquiryConversionPhone', 'enquiryConversionEmail'] as const;
for (const field of enquiryCustomerIndexes) customerSchema.index({ [field]: 1 }, { unique: true, sparse: true });
customerSchema.index(
  { customerNumber: 1 },
  { unique: true, sparse: true, name: 'customers_number_unique' },
);
customerSchema.index(
  { assignedEmployeeIds: 1, status: 1 },
  { name: 'customers_employee_assignment' },
);
customerSchema.index({ primaryEmployeeId: 1 }, { name: 'customers_primary_employee' });

export const UserModel = model('User', userSchema);
export const EmployeeModel = model('Employee', employeeSchema);
export const CustomerModel = model('Customer', customerSchema);
const deletedCustomerReferralSchema = new Schema({
  customerNumber: String,
  referral: { type: referralSchema, required: true },
  deletedAt: { type: Date, required: true },
}, { versionKey: false });
for (const [field, name] of referralIndexes)
  deletedCustomerReferralSchema.index({ [field]: 1 }, { unique: true, sparse: true, name });
deletedCustomerReferralSchema.index({ 'referral.appliedAt': -1 });
deletedCustomerReferralSchema.index({ 'referral.referrerId': 1, 'referral.appliedAt': 1 });
export const DeletedCustomerReferralModel = model('DeletedCustomerReferral', deletedCustomerReferralSchema);
export const CustomerCounterModel = model('CustomerCounter', customerCounterSchema);
export const EmployeeCounterModel = model('EmployeeCounter', employeeCounterSchema);
export const AuthSessionModel = model('AuthSession', authSessionSchema);
export const OneTimeTokenModel = model('OneTimeToken', oneTimeTokenSchema);
