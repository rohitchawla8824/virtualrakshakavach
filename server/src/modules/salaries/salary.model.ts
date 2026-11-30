import { model, Schema } from 'mongoose';

const salaryChangeSchema = new Schema(
  {
    previousSalaryPaise: { type: Number, default: null },
    monthlySalaryPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    effectiveDate: { type: String, required: true },
    changedAt: { type: Date, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, maxlength: 300 },
  },
  { _id: false },
);

const compensationSchema = new Schema(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, unique: true },
    monthlySalaryPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    legacySalary: {
      monthlySalaryPaise: Number,
      effectiveDate: String,
    },
    salaryChanges: { type: [salaryChangeSchema], default: [] },
    paymentRevision: Number,
  },
  { timestamps: true, versionKey: false },
);

const bankDetailsSchema = new Schema(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, unique: true },
    accountHolderName: { type: String, required: true, trim: true, maxlength: 160 },
    bankName: { type: String, required: true, trim: true, maxlength: 120 },
    accountNumberCiphertext: { type: String, required: true, select: false },
    accountNumberIv: { type: String, required: true, select: false },
    accountNumberTag: { type: String, required: true, select: false },
    accountLast4: { type: String, required: true, match: /^\d{4}$/ },
    ifscCode: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      match: /^[A-Z]{4}0[A-Z0-9]{6}$/,
    },
    branchName: { type: String, trim: true, maxlength: 120 },
  },
  { timestamps: true, versionKey: false },
);

const employeeUpiDetailsSchema = new Schema(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, unique: true },
    upiId: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 120,
      match: /^[\w.-]{2,}@[a-z][a-z0-9.-]{1,}$/,
    },
  },
  { timestamps: true, versionKey: false },
);

const salaryPaymentEntrySchema = new Schema(
  {
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    paymentType: { type: String, enum: ['SALARY', 'ADVANCE'], default: 'SALARY', immutable: true },
    salaryAppliedPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
      immutable: true,
    },
    advanceCreditPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
      immutable: true,
    },
    paymentDate: { type: Date, required: true },
    paymentMethod: { type: String, enum: ['BANK_TRANSFER', 'UPI', 'CASH'], required: true },
    upiId: { type: String, trim: true, lowercase: true, maxlength: 120 },
    utrNumber: { type: String, trim: true, uppercase: true, maxlength: 80 },
    receiptNumber: { type: String, required: true, immutable: true },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  },
  { timestamps: true, versionKey: false },
);

const salaryPaymentSchema = new Schema(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    employeeNameSnapshot: { type: String, required: true, maxlength: 160 },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    amountPaise: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isSafeInteger,
      immutable: true,
    },
    salaryEffectiveDate: { type: String, immutable: true },
    paidAmountPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
    },
    advanceAppliedPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
    },
    advanceCreditPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
    },
    paymentEntries: { type: [salaryPaymentEntrySchema], default: [] },
    status: { type: String, enum: ['PENDING', 'PAID'], required: true, default: 'PENDING' },
    paymentMethod: { type: String, enum: ['BANK_TRANSFER', 'UPI', 'CASH'], required: false },
    upiId: { type: String, trim: true, lowercase: true, maxlength: 120 },
    utrNumber: { type: String, trim: true, uppercase: true, maxlength: 80 },
    paymentDate: { type: Date },
    receiptNumber: { type: String, required: true, unique: true, immutable: true },
    preparedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
salaryPaymentSchema.index(
  { employeeId: 1, month: 1 },
  { unique: true, name: 'salary_employee_month_unique' },
);
salaryPaymentSchema.index(
  { status: 1, month: 1, employeeId: 1 },
  { name: 'salary_month_status_employee' },
);
salaryPaymentSchema.index(
  { utrNumber: 1 },
  { unique: true, sparse: true, name: 'salary_utr_unique' },
);
salaryPaymentSchema.index(
  { 'paymentEntries.receiptNumber': 1 },
  { unique: true, sparse: true, name: 'salary_entry_receipt_unique' },
);

export const EmployeeCompensationModel = model('EmployeeCompensation', compensationSchema);
export const EmployeeBankDetailsModel = model('EmployeeBankDetails', bankDetailsSchema);
export const EmployeeUpiDetailsModel = model('EmployeeUpiDetails', employeeUpiDetailsSchema);
export const SalaryPaymentModel = model('SalaryPayment', salaryPaymentSchema);

export async function ensureSalaryIndexes() {
  await Promise.all([
    EmployeeCompensationModel.createIndexes(),
    EmployeeBankDetailsModel.createIndexes(),
    EmployeeUpiDetailsModel.createIndexes(),
    SalaryPaymentModel.createIndexes(),
  ]);
}
