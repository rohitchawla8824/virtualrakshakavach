import { customerInvoiceTerms, invoiceBusiness } from './customer-invoice-terms.js';
import { model, Schema } from 'mongoose';

const invoiceLineSchema = new Schema(
  {
    catalogueItemIdSnapshot: { type: Schema.Types.ObjectId },
    chargeType: { type: String, enum: ['INSTALLATION_CHARGE'] },
    nameSnapshot: { type: String, required: true, maxlength: 160 },
    descriptionSnapshot: { type: String, trim: true, maxlength: 2_000 },
    quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    unitPricePaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    subtotalPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
    },
    discountPaise: { type: Number, min: 0, validate: Number.isSafeInteger, default: 0 },
    taxLabel: { type: String, trim: true, maxlength: 80 },
    taxRateBps: { type: Number, min: 0, max: 10_000, validate: Number.isSafeInteger, default: 0 },
    taxMode: { type: String, enum: ['EXCLUSIVE', 'INCLUSIVE'] },
    taxPaise: { type: Number, min: 0, validate: Number.isSafeInteger, default: 0 },
    lineTotalPaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  { _id: false },
);
const invoiceCustomerSnapshotSchema = new Schema(
  {
    gstin: String,
    state: String,
    stateCode: String,
    customerNumber: { type: String, trim: true, maxlength: 32 },
    displayName: { type: String, required: true, trim: true, maxlength: 160 },
    shopName: { type: String, trim: true, maxlength: 160 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254 },
    phone: { type: String, trim: true, maxlength: 32 },
    address: { type: String, trim: true, maxlength: 1_000 },
  },
  { _id: false },
);
const invoiceBusinessSchema = new Schema(
  {
    gstin: String,
    contact: String,
    helpline: String,
    bank: String,
    branch: String,
    account: String,
    ifsc: String,
  },
  { _id: false },
);
const invoiceSchema = new Schema(
  {
    invoiceNumber: { type: String, required: true, trim: true, maxlength: 64 },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    serviceStartsAt: Date,
    serviceEndsAt: Date,
    documentKind: { type: String, enum: ['BALANCE'] },
    invoiceBusiness: { type: invoiceBusinessSchema, immutable: true },
    invoiceTerms: { type: [String], default: undefined, immutable: true },
    installationChargeCustomerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    customerSnapshot: { type: invoiceCustomerSnapshotSchema },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription' },
    sourceKey: { type: String, trim: true, maxlength: 128 },
    discountPaise: { type: Number, min: 0, validate: Number.isSafeInteger, default: 0 },
    notes: { type: String, trim: true, maxlength: 2_000 },
    paymentTerms: { type: String, trim: true, maxlength: 1_000 },
    paymentInstructions: { type: String, trim: true, maxlength: 1_000 },
    cancelledByName: String,
    cancellationReason: { type: String, trim: true, maxlength: 500 },
    cancelledAt: { type: Date },
    cancelledByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    subtotalPaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    taxablePaise: { type: Number, min: 0, validate: Number.isSafeInteger },
    taxLabel: { type: String, trim: true, maxlength: 80 },
    taxRateBps: { type: Number, min: 0, max: 10_000, validate: Number.isSafeInteger, default: 0 },
    taxMode: { type: String, enum: ['EXCLUSIVE', 'INCLUSIVE'] },
    taxPaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger, default: 0 },
    issuedAt: { type: Date, required: true },
    dueAt: { type: Date, required: true },
    lines: { type: [invoiceLineSchema], required: true },
    totalPaise: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    refundReservedPaise: {
      type: Number,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
      select: false,
    },
    onlineReservedPaise: {
      type: Number,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
      select: false,
    },
    currency: { type: String, enum: ['INR'], default: 'INR', required: true },
    status: {
      type: String,
      enum: ['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID', 'OVERDUE'],
      required: true,
    },
    taxConfigurationStatus: {
      type: String,
      enum: ['NOT_CONFIGURED', 'PENDING_APPROVAL'],
      default: 'PENDING_APPROVAL',
      required: true,
    },
  },
  { timestamps: true, versionKey: false },
);
invoiceSchema.index({ invoiceNumber: 1 }, { unique: true, name: 'invoices_number_unique' });
invoiceSchema.index({ customerId: 1, issuedAt: -1 }, { name: 'invoices_customer_issued' });
invoiceSchema.index({ customerId: 1, status: 1, subscriptionId: 1 }, { name: 'invoices_customer_subscription_status' });
invoiceSchema.index({ status: 1, dueAt: 1 }, { name: 'invoices_status_due' });
invoiceSchema.index({ issuedAt: -1, status: 1 }, { name: 'invoices_issued_status' });
invoiceSchema.index(
  { installationChargeCustomerId: 1 },
  { unique: true, sparse: true, name: 'invoices_installation_charge_customer_unique' },
);
invoiceSchema.index(
  { sourceKey: 1 },
  { unique: true, sparse: true, name: 'invoices_source_key_unique' },
);

const invoiceCounterSchema = new Schema(
  {
    period: { type: String, required: true, unique: true },
    value: { type: Number, required: true, validate: Number.isSafeInteger },
  },
  { timestamps: true, versionKey: false },
);

// A statement references issued charges. It does not post a charge to the ledger.
const subscriptionStatementSchema = new Schema({
  _id: { type: Schema.Types.ObjectId, required: true },
  customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, immutable: true },
  invoiceIds: { type: [Schema.Types.ObjectId], required: true, immutable: true },
  issuedAt: { type: Date, required: true, immutable: true },
  createdAt: { type: Date, required: true, immutable: true },
}, { versionKey: false });
subscriptionStatementSchema.index({ customerId: 1, createdAt: -1, _id: -1 });
export const SubscriptionStatementModel = model('SubscriptionStatement', subscriptionStatementSchema);

const paymentBalanceSnapshotSchema = new Schema(
  {
    totalPayablePaise: { type: Number, min: 0 },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
    invoiceNumber: { type: String, trim: true, maxlength: 64 },
    previousOutstandingPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    remainingOutstandingPaise: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
  },
  { _id: false },
);
const paymentSchema = new Schema(
  {
    subscriptionStatementId: { type: Schema.Types.ObjectId, ref: 'SubscriptionStatement', immutable: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    refundReservedPaise: {
      type: Number,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
      select: false,
    },
    currency: { type: String, enum: ['INR'], default: 'INR', required: true },
    method: {
      type: String,
      enum: ['CASH', 'UPI', 'BANK_TRANSFER', 'RAZORPAY_SANDBOX', 'OTHER'],
      required: true,
    },
    status: { type: String, enum: ['PENDING', 'SUCCEEDED', 'FAILED', 'REVERSED'], required: true },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 128 },
    receivedAt: { type: Date },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reference: { type: String, trim: true, maxlength: 120 },
    referenceKey: { type: String, trim: true, maxlength: 120, select: false },
    submissionId: { type: Schema.Types.ObjectId, ref: 'PaymentSubmission', select: false },
    receiptBalanceSnapshots: { type: [paymentBalanceSnapshotSchema], default: [] },
    providerPaymentId: { type: String, trim: true, maxlength: 80, select: false },
    requestFingerprint: { type: String, select: false },
  },
  { timestamps: true, versionKey: false },
);
paymentSchema.index({ idempotencyKey: 1 }, { unique: true, name: 'payments_idempotency_unique' });
paymentSchema.index({ customerId: 1, createdAt: -1 }, { name: 'payments_customer_date' });
paymentSchema.index({ status: 1, createdAt: -1 }, { name: 'payments_status_date' });
paymentSchema.index(
  { providerPaymentId: 1 },
  { unique: true, sparse: true, name: 'payments_provider_payment_unique' },
);
paymentSchema.index(
  { referenceKey: 1 },
  { unique: true, sparse: true, name: 'payments_reference_key_unique' },
);
paymentSchema.index(
  { submissionId: 1 },
  { unique: true, sparse: true, name: 'payments_submission_unique' },
);

const paymentSubmissionSchema = new Schema(
  {
    subscriptionStatementId: { type: Schema.Types.ObjectId, ref: 'SubscriptionStatement', immutable: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
    submittedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    transactionReference: { type: String, required: true, trim: true, maxlength: 80 },
    referenceKey: { type: String, required: true, trim: true, maxlength: 80 },
    receivedAt: { type: Date, required: true },
    proofData: { type: Buffer, select: false },
    proofContentType: { type: String, enum: ['image/jpeg', 'image/png', 'image/webp'] },
    status: {
      type: String,
      enum: ['PENDING_VERIFICATION', 'APPROVED', 'REJECTED'],
      default: 'PENDING_VERIFICATION',
      required: true,
    },
    verifiedAmountPaise: { type: Number, min: 1, validate: Number.isSafeInteger },
    verificationNote: { type: String, trim: true, maxlength: 500, select: false },
    verifiedAt: { type: Date },
    verifiedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    paymentId: { type: Schema.Types.ObjectId, ref: 'Payment' },
  },
  { timestamps: true, versionKey: false },
);
paymentSubmissionSchema.index(
  { referenceKey: 1 },
  { unique: true, name: 'payment_submissions_reference_unique' },
);
paymentSubmissionSchema.index(
  { status: 1, createdAt: 1 },
  { name: 'payment_submissions_verification_queue' },
);
paymentSubmissionSchema.index(
  { customerId: 1, createdAt: -1 },
  { name: 'payment_submissions_customer_date' },
);

const breakdownSchema = new Schema(Object.fromEntries(["sub","install","tax","other"].map(k=>[k,{type:Number,min:0,required:true,validate:Number.isSafeInteger}])),{_id:false});
const allocationSchema = new Schema(
  {
    breakdownPaise:{type:breakdownSchema,immutable:true},
    invoiceBusiness: {
      type: invoiceBusinessSchema,
      immutable: true,
      default: () => ({ ...invoiceBusiness }),
    },
    invoiceTerms: { type: [String], immutable: true, default: () => [...customerInvoiceTerms] },
    paymentId: { type: Schema.Types.ObjectId, ref: 'Payment', required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    refundReservedPaise: {
      type: Number,
      min: 0,
      validate: Number.isSafeInteger,
      default: 0,
      select: false,
    },
    allocatedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
allocationSchema.index(
  { paymentId: 1, invoiceId: 1 },
  { unique: true, name: 'allocations_payment_invoice_unique' },
);
allocationSchema.index({ invoiceId: 1, createdAt: 1 }, { name: 'allocations_invoice_history' });

const refundSchema = new Schema(
  {
    paymentId: { type: Schema.Types.ObjectId, ref: 'Payment', required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice' },
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    status: {
      type: String,
      enum: ['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PROCESSED'],
      required: true,
    },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    requestedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);
refundSchema.index({ invoiceId: 1, status: 1 }, { name: 'refunds_invoice_status' });
refundSchema.index({ paymentId: 1, createdAt: -1 }, { name: 'refunds_payment_history' });
refundSchema.index({ status: 1, createdAt: 1 }, { name: 'refunds_approval_queue' });

const taxConfigurationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    rateBps: { type: Number, required: true, min: 0, max: 10_000, validate: Number.isSafeInteger },
    mode: { type: String, enum: ['EXCLUSIVE', 'INCLUSIVE'], required: true },
    active: { type: Boolean, default: true, required: true },
  },
  { timestamps: true, versionKey: false },
);
taxConfigurationSchema.index({ active: 1, updatedAt: -1 }, { name: 'tax_config_active' });

export const InvoiceModel = model('Invoice', invoiceSchema);
export const PaymentModel = model('Payment', paymentSchema);
export const PaymentSubmissionModel = model('PaymentSubmission', paymentSubmissionSchema);
export const PaymentAllocationModel = model('PaymentAllocation', allocationSchema);
export const RefundModel = model('Refund', refundSchema);
export const InvoiceCounterModel = model('InvoiceCounter', invoiceCounterSchema);
export const TaxConfigurationModel = model('TaxConfiguration', taxConfigurationSchema);

const razorpayOrderSchema = new Schema(
  {
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
    requestKey: { type: String, required: true, trim: true, maxlength: 128 },
    receipt: { type: String, required: true, trim: true, maxlength: 64 },
    orderId: { type: String, trim: true, maxlength: 80, select: false },
    providerPaymentId: { type: String, trim: true, maxlength: 80, select: false },
    paymentRecordId: { type: Schema.Types.ObjectId, ref: 'Payment' },
    amountPaise: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    currency: { type: String, enum: ['INR'], default: 'INR', required: true },
    status: {
      type: String,
      enum: ['CREATING', 'CREATED', 'PAID', 'FAILED', 'CANCELLED'],
      default: 'CREATING',
      required: true,
    },
    failureCode: { type: String, trim: true, maxlength: 80 },
    createdByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, versionKey: false },
);
razorpayOrderSchema.index(
  { orderId: 1 },
  { unique: true, sparse: true, name: 'razorpay_order_unique' },
);
razorpayOrderSchema.index(
  { customerId: 1, requestKey: 1 },
  { unique: true, name: 'razorpay_request_key_unique' },
);
razorpayOrderSchema.index(
  { providerPaymentId: 1 },
  { unique: true, sparse: true, name: 'razorpay_payment_unique' },
);
razorpayOrderSchema.index({ customerId: 1, createdAt: -1 }, { name: 'razorpay_customer_history' });
export const RazorpayOrderModel = model('RazorpayOrder', razorpayOrderSchema);
