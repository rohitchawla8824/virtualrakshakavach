import { SubscriptionModel } from '../subscriptions/subscription.model.js';
import { createHash } from 'node:crypto';
import mongoose, { Types, type PipelineStage } from 'mongoose';
import { AuthError } from '../auth/auth.errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import { CustomerModel, EmployeeModel, UserModel } from '../identity/identity.model.js';
import { ProductModel } from '../catalogue/catalogue.model.js';
import { AuditLogModel } from '../operations/operations.model.js';
import { enqueueForCustomer, enqueueForActiveAdmins } from '../operations/notification.service.js';
import {
  calculateInvoiceLines,
  collectionComponents,
  allocationBreakdown,
  calculateOutstanding,
  allocateFifo,
  canReserveAllocationRefund,
  invoicePaymentStatus,
  planPaymentAllocation,
} from './finance.calculations.js';
import { customerInvoiceTerms, invoiceBusiness } from './customer-invoice-terms.js';
import {
  buildSubscriptionStatement,
  orderStatementSources,
  statementId,
  statementNumber,
  sumPaise,
  type StatementSource,
} from './subscription-statement.js';
import {
  InvoiceCounterModel,
  InvoiceModel,
  PaymentAllocationModel,
  PaymentModel,
  PaymentSubmissionModel,
  RefundModel,
  SubscriptionStatementModel,
  TaxConfigurationModel,
} from './finance.model.js';

const denied = () =>
  new AuthError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
const notFound = () =>
  new AuthError(404, 'FINANCIAL_RECORD_NOT_FOUND', 'The requested financial record was not found.');
const UPI_ID = 'virtualrakshakavach@aubank';
const UPI_PAYEE_NAME = 'VIRTUAL RAKSHA KAVACH';
function formatPaise(amountPaise: number) {
  const amount = BigInt(amountPaise);
  return `₹${new Intl.NumberFormat('en-IN').format(amount / 100n)}.${String(amount % 100n).padStart(2, '0')}`;
}
function customerUpiPaymentLink(invoiceNumber: string, outstandingPaise: number) {
  const amount = BigInt(outstandingPaise);
  const query = [
    ['pa', UPI_ID],
    ['pn', UPI_PAYEE_NAME],
    ['am', `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`],
    ['cu', 'INR'],
    ['tn', invoiceNumber],
  ]
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return `upi://pay?${query}`;
}
function permission(auth: AuthContext, key: string) {
  if (auth.role === 'CUSTOMER' || (auth.role === 'EMPLOYEE' && !auth.permissions.includes(key)))
    throw denied();
}
function referenceKey(value: string) {
  return value.trim().toUpperCase();
}
function paymentProofType(data: Buffer) {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)
    return 'image/jpeg';
  if (
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
  return undefined;
}
function isDuplicateKeyError(
  error: unknown,
): error is { code: number; keyPattern?: Record<string, unknown> } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}
function isInstallationChargeDuplicate(error: unknown) {
  return (
    isDuplicateKeyError(error) &&
    (error.keyPattern?.installationChargeCustomerId !== undefined ||
      (typeof error === 'object' &&
        error !== null &&
        'message' in error &&
        typeof error.message === 'string' &&
        error.message.includes('invoices_installation_charge_customer_unique')))
  );
}
function installationChargeAlreadyInvoiced() {
  return new AuthError(
    409,
    'INSTALLATION_CHARGE_ALREADY_INVOICED',
    'This customer’s installation charge has already been invoiced.',
  );
}
async function accessibleCustomer(
  customerId: string,
  auth: AuthContext,
  requiredPermission:
    | 'invoices:create'
    | 'payments:record'
    | 'refunds:request'
    | 'payments:verify'
    | 'finance:read'
    | false = false,
  allowInactive = false,
) {
  if (!Types.ObjectId.isValid(customerId)) throw notFound();
  if (auth.role === 'CUSTOMER') {
    if (auth.customerId !== customerId) throw notFound();
  } else if (auth.role === 'EMPLOYEE') {
    permission(auth, requiredPermission || 'finance:read');
    if (
      !(await CustomerModel.exists({
        _id: customerId,
        assignedEmployeeIds: auth.employeeId,
        ...(!allowInactive ? { status: 'ACTIVE' } : {}),
      }))
    )
      throw notFound();
  }
  const customer = await CustomerModel.findOne({
    _id: customerId,
    ...(!allowInactive ? { status: 'ACTIVE' } : {}),
  })
    .select('_id')
    .lean();
  if (!customer) throw notFound();
}
async function inTransaction<T>(fn: (session: mongoose.ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let output!: T;
    await session.withTransaction(async () => {
      output = await fn(session);
    });
    return output;
  } finally {
    await session.endSession();
  }
}
export function paymentFingerprint(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
function indiaPeriod(date: Date) {
  const values = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  return `${values.find((p) => p.type === 'year')!.value}${values.find((p) => p.type === 'month')!.value}`;
}
async function ensureInvoiceCounter(period: string) {
  try {
    await InvoiceCounterModel.updateOne(
      { period },
      { $setOnInsert: { period, value: 0 } },
      { upsert: true },
    );
  } catch (error) {
    if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000))
      throw error;
    if (!(await InvoiceCounterModel.exists({ period }))) throw error;
  }
}
async function nextInvoiceNumber(session: mongoose.ClientSession, period: string) {
  const counter = await InvoiceCounterModel.findOneAndUpdate(
    { period },
    { $inc: { value: 1 } },
    { returnDocument: 'after', session },
  );
  if (!counter) throw new Error('Invoice sequence is not initialized.');
  return `VRK-${period}-${String(counter!.value).padStart(6, '0')}`;
}
async function amountByInvoice(
  customerId: string | undefined,
  invoiceIds: Types.ObjectId[],
  session?: mongoose.ClientSession,
) {
  if (!invoiceIds.length) return new Map<string, number>();
  const allocationRows = await PaymentAllocationModel.aggregate([
    { $match: { invoiceId: { $in: invoiceIds } } },
    { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id', as: 'payment' } },
    { $unwind: '$payment' },
    {
      $match: {
        ...(customerId ? { 'payment.customerId': new Types.ObjectId(customerId) } : {}),
        'payment.status': 'SUCCEEDED',
      },
    },
    { $group: { _id: '$invoiceId', paise: { $sum: '$amountPaise' } } },
  ]).session(session ?? null);
  const refunds = await RefundModel.aggregate([
    { $match: { invoiceId: { $in: invoiceIds }, status: 'PROCESSED' } },
    { $group: { _id: '$invoiceId', paise: { $sum: '$amountPaise' } } },
  ]).session(session ?? null);
  const map = new Map<string, number>();
  for (const row of allocationRows) map.set(String(row._id), Number(row.paise));
  for (const row of refunds)
    map.set(String(row._id), (map.get(String(row._id)) ?? 0) - Number(row.paise));
  return map;
}
async function recomputeInvoice(invoiceId: Types.ObjectId, session: mongoose.ClientSession) {
  const invoice = await InvoiceModel.findById(invoiceId).session(session);
  if (!invoice || ['VOID', 'DRAFT'].includes(invoice.status)) return;
  const amounts = await amountByInvoice(String(invoice.customerId), [invoiceId], session);
  const paid = amounts.get(String(invoiceId)) ?? 0;
  const due = calculateOutstanding(invoice.totalPaise, [paid]);
  invoice.status =
    paid > 0 && due === 0
      ? 'PAID'
      : paid > 0
        ? 'PARTIALLY_PAID'
        : invoice.dueAt < new Date()
          ? 'OVERDUE'
          : 'ISSUED';
  await invoice.save({ session });
  if (invoice.subscriptionId) {
    const paymentStatus = paid <= 0 ? 'UNPAID' : due === 0 ? 'PAID' : 'PARTIALLY_PAID';
    await SubscriptionModel.updateOne({_id:invoice.subscriptionId, invoiceId:invoice._id}, { $set:{ paymentStatus } }, { session });
  }
}

export async function createInvoice(
  input: {
    customerId: string;
    issuedAt?: string;
    dueAt: string;
    lines: Array<{
      productId: string;
      quantity: number;
      unitPricePaise?: number;
      discountPaise?: number;
      description?: string;
      taxConfigurationId?: string;
    }>;
    installationChargePaise?: number;
    discountPaise: number;
    taxConfigurationId?: string;
    customerGstin?: string;
    customerState?: string;
    customerStateCode?: string;
    billingAddress?: string;
    notes?: string;
    paymentTerms?: string;
    paymentInstructions?: string;
    action?: 'DRAFT' | 'ISSUE';
  },
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw denied();
  permission(auth, 'invoices:create');
  await accessibleCustomer(input.customerId, auth, 'invoices:create');
  const issuedAt = input.issuedAt ? new Date(input.issuedAt) : new Date();
  const dueAt = new Date(input.dueAt);
  if (!Number.isFinite(issuedAt.getTime()) || !Number.isFinite(dueAt.getTime()) || dueAt < issuedAt)
    throw new AuthError(
      400,
      'INVALID_INVOICE_DATES',
      'Invoice due date cannot be before its date.',
    );
  const period = indiaPeriod(issuedAt);
  await ensureInvoiceCounter(period);
  try {
    return await inTransaction(async (session) => {
      const ids = input.lines.map((line) => new Types.ObjectId(line.productId));
      const products = await ProductModel.find({ _id: { $in: ids }, status: 'ACTIVE' })
        .session(session)
        .lean();
      const byId = new Map(products.map((p) => [String(p._id), p]));
      const taxIds = [
        ...new Set(
          input.lines
            .map((line) => line.taxConfigurationId ?? input.taxConfigurationId)
            .filter((taxId): taxId is string => Boolean(taxId)),
        ),
      ];
      const taxes = await TaxConfigurationModel.find({ _id: { $in: taxIds }, active: true })
        .session(session)
        .lean();
      const taxById = new Map(taxes.map((tax) => [String(tax._id), tax]));
      const productsForLines = input.lines.map((item) => {
        const product = byId.get(item.productId);
        if (!product)
          throw new AuthError(
            400,
            'PRODUCT_UNAVAILABLE',
            'Invoice contains an unavailable product or service.',
          );
        return { item, product };
      });
      if (taxes.length !== taxIds.length)
        throw new AuthError(400, 'TAX_CONFIG_UNAVAILABLE', 'Choose an active tax configuration.');
      const sourceLines: Array<{
        item: {
          productId?: string;
          quantity: number;
          unitPricePaise?: number;
          discountPaise?: number;
          description?: string;
          taxConfigurationId?: string;
        };
        product?: (typeof products)[number];
        isInstallationCharge?: boolean;
      }> = productsForLines.map(({ item, product }) => ({ item, product }));
      if (input.installationChargePaise !== undefined)
        sourceLines.push({
          item: {
            quantity: 1,
            unitPricePaise: input.installationChargePaise,
            discountPaise: 0,
            description: 'Installation Charge',
            ...(input.taxConfigurationId ? { taxConfigurationId: input.taxConfigurationId } : {}),
          },
          isInstallationCharge: true,
        });
      const grossAmounts = sourceLines.map(({ item, product, isInstallationCharge }) => {
        const price = item.unitPricePaise ?? product?.sellingPricePaise;
        if (price === undefined)
          throw new AuthError(400, 'PRODUCT_UNAVAILABLE', 'Invoice contains an unavailable item.');
        const gross = BigInt(price) * BigInt(item.quantity);
        if (gross > BigInt(Number.MAX_SAFE_INTEGER))
          throw new AuthError(400, 'TOTAL_TOO_LARGE', 'Invoice line exceeds supported range.');
        return {
          item,
          product,
          grossPaise: Number(gross),
          unitPricePaise: price,
          isInstallationCharge,
        };
      });
      const lineDiscountTotal = grossAmounts.reduce(
        (sum, line) => sum + BigInt(line.item.discountPaise ?? 0),
        0n,
      );
      const grossTotal = grossAmounts.reduce((sum, line) => sum + BigInt(line.grossPaise), 0n);
      const invoiceDiscount = BigInt(input.discountPaise);
      const taxableBeforeInvoiceDiscount = grossTotal - lineDiscountTotal;
      if (
        invoiceDiscount > taxableBeforeInvoiceDiscount ||
        grossTotal > BigInt(Number.MAX_SAFE_INTEGER)
      )
        throw new AuthError(400, 'INVALID_INVOICE_TOTAL', 'Discount or invoice total is invalid.');
      let remainingDiscount = invoiceDiscount;
      let remainingDiscountBase = taxableBeforeInvoiceDiscount;
      const preparedLines = grossAmounts.map(
        ({ item, product, grossPaise, unitPricePaise, isInstallationCharge }, index) => {
          const explicitDiscount = BigInt(item.discountPaise ?? 0);
          if (explicitDiscount > BigInt(grossPaise))
            throw new AuthError(400, 'INVALID_INVOICE_TOTAL', 'Line discount exceeds its amount.');
          const available = BigInt(grossPaise) - explicitDiscount;
          const globalDiscount =
            index === grossAmounts.length - 1
              ? remainingDiscount
              : remainingDiscountBase === 0n
                ? 0n
                : (remainingDiscount * available) / remainingDiscountBase;
          remainingDiscount -= globalDiscount;
          remainingDiscountBase -= available;
          const taxId = item.taxConfigurationId ?? input.taxConfigurationId;
          const tax = taxId ? taxById.get(taxId) : undefined;
          const totalDiscount = explicitDiscount + globalDiscount;
          return {
            item,
            product,
            grossPaise,
            unitPricePaise,
            discountPaise: Number(totalDiscount),
            tax,
            isInstallationCharge,
          };
        },
      );
      let calculated;
      try {
        calculated = calculateInvoiceLines(
          preparedLines.map(({ item, unitPricePaise, discountPaise, tax }) => ({
            quantity: item.quantity,
            unitPricePaise,
            discountPaise,
            taxRateBps: tax?.rateBps ?? 0,
            taxMode: (tax?.mode as 'EXCLUSIVE' | 'INCLUSIVE' | undefined) ?? 'EXCLUSIVE',
          })),
        );
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new AuthError(400, 'INVALID_INVOICE_TOTAL', error.message);
      }
      const customer = await CustomerModel.findOne({ _id: input.customerId, status: 'ACTIVE' })
        .select(
          'customerNumber displayName shopName shopAddress email phone installationChargePaise referral.installationWaived',
        )
        .session(session)
        .lean();
      if (!customer) throw notFound();
      const action = input.action ?? 'ISSUE';
      if (input.installationChargePaise !== undefined) {
        if (customer.referral?.installationWaived)
          throw new AuthError(409, 'INSTALLATION_SPONSORED', 'This customer’s installation is company sponsored.');
        const existingChargeInvoice = await InvoiceModel.exists({
          customerId: customer._id,
          status: { $nin: ['DRAFT', 'VOID'] },
          $or: [
            { installationChargeCustomerId: customer._id },
            { 'lines.chargeType': 'INSTALLATION_CHARGE' },
          ],
        }).session(session);
        if (existingChargeInvoice) throw installationChargeAlreadyInvoiced();
      }
      const number = await nextInvoiceNumber(session, period);
      const invoice = await InvoiceModel.create(
        [
          {
            invoiceNumber: number,
            documentKind: 'BALANCE',
            invoiceBusiness,
            invoiceTerms: customerInvoiceTerms,
            customerId: input.customerId,
            ...(input.installationChargePaise !== undefined && action === 'ISSUE'
              ? { installationChargeCustomerId: customer._id }
              : {}),
            customerSnapshot: {
              gstin: input.customerGstin,
              state: input.customerState,
              stateCode: input.customerStateCode ?? input.customerGstin?.slice(0, 2),
              customerNumber: customer.customerNumber,
              displayName: customer.displayName.toUpperCase(),
              shopName: customer.shopName,
              email: customer.email,
              phone: customer.phone,
              ...((input.billingAddress ?? customer.shopAddress) !== undefined
                ? { address: input.billingAddress ?? customer.shopAddress }
                : {}),
            },
            issuedAt,
            dueAt,
            lines: preparedLines.map(({ item, product, tax, isInstallationCharge }, index) => ({
              ...(product
                ? { catalogueItemIdSnapshot: product._id }
                : isInstallationCharge
                  ? { chargeType: 'INSTALLATION_CHARGE' }
                  : {}),
              nameSnapshot: product?.name ?? (isInstallationCharge ? 'Installation Charge' : ''),
              descriptionSnapshot: item.description ?? product?.description,
              quantity: calculated.lines[index].quantity,
              unitPricePaise: calculated.lines[index].unitPricePaise,
              subtotalPaise: calculated.lines[index].subtotalPaise,
              discountPaise: calculated.lines[index].discountPaise,
              taxLabel: tax?.name,
              taxRateBps: tax?.rateBps ?? 0,
              taxMode: tax?.mode,
              taxPaise: calculated.lines[index].taxPaise,
              lineTotalPaise: calculated.lines[index].totalPaise,
            })),
            subtotalPaise: calculated.subtotalPaise,
            discountPaise: calculated.discountPaise,
            taxablePaise: calculated.taxablePaise,
            taxPaise: calculated.taxPaise,
            totalPaise: calculated.totalPaise,
            notes: input.notes,
            paymentTerms: input.paymentTerms,
            paymentInstructions: input.paymentInstructions,
            taxRateBps: 0,
            taxMode: 'EXCLUSIVE',
            taxLabel: preparedLines.some((line) => line.tax)
              ? [
                  ...new Set(preparedLines.flatMap((line) => (line.tax ? [line.tax.name] : []))),
                ].join(', ')
              : undefined,
            currency: 'INR',
            status: action === 'DRAFT' ? 'DRAFT' : 'ISSUED',
            taxConfigurationStatus: taxIds.length ? 'PENDING_APPROVAL' : 'NOT_CONFIGURED',
          },
        ],
        { session },
      );
      if (action === 'ISSUE') {
        for (const line of preparedLines) {
          if (!line.product || line.product.kind !== 'PHYSICAL') continue;
          const stockQuantity = line.product.stockQuantity ?? 0;
          if (stockQuantity < line.item.quantity)
            throw new AuthError(
              409,
              'INSUFFICIENT_STOCK',
              `Insufficient stock for ${line.product.name}.`,
            );
          const stock = await ProductModel.updateOne(
            { _id: line.product._id, stockQuantity: { $gte: line.item.quantity } },
            { $inc: { stockQuantity: -line.item.quantity } },
            { session },
          );
          if (!stock.modifiedCount)
            throw new AuthError(
              409,
              'INSUFFICIENT_STOCK',
              'Stock changed while creating the invoice. Please retry.',
            );
        }
      }
      await AuditLogModel.create(
        [
          {
            actorUserId: auth.userId,
            action: action === 'DRAFT' ? 'INVOICE_DRAFT_CREATED' : 'INVOICE_CREATED',
            entityType: 'Invoice',
            entityId: invoice[0]._id,
            metadata: { invoiceNumber: number, totalPaise: calculated.totalPaise },
          },
        ],
        { session },
      );
      if (action === 'ISSUE')
        await enqueueForCustomer({
          customerId: input.customerId,
          type: 'INVOICE_GENERATED',
          message: `Invoice ${invoice[0].invoiceNumber} was generated for ${formatPaise(calculated.totalPaise)}.`,
          entityType: 'Invoice',
          entityId: invoice[0]._id,
          deduplicationKey: `invoice-generated:${invoice[0]._id}`,
          session,
        });
      return invoice[0];
    });
  } catch (error) {
    if (isInstallationChargeDuplicate(error)) throw installationChargeAlreadyInvoiced();
    throw error;
  }
}

export async function issueInvoice(invoiceId: string, auth: AuthContext) {
  if (auth.role === 'CUSTOMER') throw denied();
  permission(auth, 'invoices:create');
  if (!Types.ObjectId.isValid(invoiceId)) throw notFound();
  try {
    return await inTransaction(async (session) => {
      const invoice = await InvoiceModel.findById(invoiceId).session(session);
      if (!invoice) throw notFound();
      await accessibleCustomer(String(invoice.customerId), auth, 'invoices:create');
      if (invoice.status !== 'DRAFT')
        throw new AuthError(409, 'INVOICE_NOT_DRAFT', 'Only a draft invoice can be issued.');
      if (invoice.dueAt < invoice.issuedAt)
        throw new AuthError(
          400,
          'INVALID_INVOICE_DATES',
          'Invoice due date cannot be before its date.',
        );
      const hasInstallationCharge = invoice.lines.some(
        (line) => line.chargeType === 'INSTALLATION_CHARGE',
      );
      if (hasInstallationCharge) {
        const existingChargeInvoice = await InvoiceModel.exists({
          customerId: invoice.customerId,
          _id: { $ne: invoice._id },
          status: { $nin: ['DRAFT', 'VOID'] },
          $or: [
            { installationChargeCustomerId: invoice.customerId },
            { 'lines.chargeType': 'INSTALLATION_CHARGE' },
          ],
        }).session(session);
        if (existingChargeInvoice) throw installationChargeAlreadyInvoiced();
        if (await CustomerModel.exists({
          _id: invoice.customerId, 'referral.installationWaived': true,
        }).session(session))
          throw new AuthError(409, 'INSTALLATION_SPONSORED', 'This customer’s installation is company sponsored.');
        invoice.installationChargeCustomerId = invoice.customerId;
      }
      const productIds = invoice.lines.flatMap((line) =>
        line.catalogueItemIdSnapshot ? [line.catalogueItemIdSnapshot] : [],
      );
      const products = await ProductModel.find({ _id: { $in: productIds }, status: 'ACTIVE' })
        .session(session)
        .lean();
      const byId = new Map(products.map((product) => [String(product._id), product]));
      for (const line of invoice.lines) {
        if (line.chargeType === 'INSTALLATION_CHARGE') continue;
        if (!line.catalogueItemIdSnapshot)
          throw new AuthError(
            409,
            'DRAFT_PRODUCT_UNAVAILABLE',
            'A draft item is no longer available.',
          );
        const product = byId.get(String(line.catalogueItemIdSnapshot));
        if (!product)
          throw new AuthError(
            409,
            'DRAFT_PRODUCT_UNAVAILABLE',
            'A draft item is no longer available.',
          );
        if (product.kind !== 'PHYSICAL') continue;
        const stock = await ProductModel.updateOne(
          { _id: product._id, status: 'ACTIVE', stockQuantity: { $gte: line.quantity } },
          { $inc: { stockQuantity: -line.quantity } },
          { session },
        );
        if (!stock.modifiedCount)
          throw new AuthError(409, 'INSUFFICIENT_STOCK', `Insufficient stock for ${product.name}.`);
      }
      invoice.status = 'ISSUED';
      await invoice.save({ session });
      await AuditLogModel.create(
        [
          {
            actorUserId: auth.userId,
            action: 'INVOICE_ISSUED',
            entityType: 'Invoice',
            entityId: invoice._id,
            metadata: { invoiceNumber: invoice.invoiceNumber, totalPaise: invoice.totalPaise },
          },
        ],
        { session },
      );
      await enqueueForCustomer({
        customerId: String(invoice.customerId),
        type: 'INVOICE_GENERATED',
        message: `Invoice ${invoice.invoiceNumber} was issued for ${formatPaise(invoice.totalPaise)}.`,
        entityType: 'Invoice',
        entityId: invoice._id,
        deduplicationKey: `invoice-generated:${invoice._id}`,
        session,
      });
      return invoice;
    });
  } catch (error) {
    if (isInstallationChargeDuplicate(error)) throw installationChargeAlreadyInvoiced();
    throw error;
  }
}

export async function voidInvoice(invoiceId: string, reason: string, auth: AuthContext) {
  if (auth.role !== 'ADMIN') throw denied();
  reason = reason.trim();
  if (reason.length < 3 || reason.length > 500)
    throw new AuthError(400, 'INVALID_VOID_REASON', 'Enter a reason of 3 to 500 characters.');
  if (!Types.ObjectId.isValid(invoiceId)) throw notFound();
  return inTransaction(async (session) => {
    const invoice = await InvoiceModel.findById(invoiceId).select('+onlineReservedPaise').session(session);
    if (!invoice) throw notFound();
    if (['PAID', 'PARTIALLY_PAID'].includes(invoice.status))
      throw new AuthError(409, 'INVOICE_HAS_PAYMENTS', 'Use the approved refund or adjustment workflow for invoices with payments.');
    if (!['DRAFT', 'ISSUED', 'OVERDUE'].includes(invoice.status))
      throw new AuthError(409, 'INVOICE_NOT_CANCELLABLE', 'This invoice cannot be cancelled.');
    const subscriptionInvoice = invoice.subscriptionId && invoice.sourceKey?.startsWith('subscription:') &&
      invoice.lines.filter((line) => line.chargeType !== 'INSTALLATION_CHARGE').length === 1 && await SubscriptionModel.exists({
        _id: invoice.subscriptionId, customerId: invoice.customerId, invoiceId: invoice._id,
      }).session(session);
    if (invoice.status !== 'DRAFT' && !subscriptionInvoice &&
      invoice.lines.some((line) => line.chargeType !== 'INSTALLATION_CHARGE' && !line.catalogueItemIdSnapshot))
      throw new AuthError(409, 'INVOICE_ITEMS_NOT_RESTORABLE',
        'This invoice predates catalogue item references and cannot be cancelled safely.');
    if (await PaymentAllocationModel.exists({ invoiceId: invoice._id }).session(session))
      throw new AuthError(
        409,
        'INVOICE_HAS_PAYMENTS',
        'An invoice with payment history cannot be cancelled; preserve its issued history and use the approved refund workflow.',
      );
    const statementIds = subscriptionInvoice
      ? await SubscriptionStatementModel.distinct('_id', { customerId: invoice.customerId, invoiceIds: invoice._id }).session(session)
      : [];
    if (invoice.onlineReservedPaise || await PaymentSubmissionModel.exists({
      customerId: invoice.customerId, status: 'PENDING_VERIFICATION',
      $or: [{ invoiceId: invoice._id }, { subscriptionStatementId: { $in: statementIds } }],
    }).session(session))
      throw new AuthError(409, 'INVOICE_PAYMENT_PENDING', 'Resolve the pending payment before cancelling this invoice.');
    if (invoice.status !== 'DRAFT') {
      for (const line of invoice.lines) {
        if (!line.catalogueItemIdSnapshot) continue;
        await ProductModel.updateOne(
          { _id: line.catalogueItemIdSnapshot, kind: 'PHYSICAL' },
          { $inc: { stockQuantity: line.quantity } },
          { session },
        );
      }
    }
    const actor = await UserModel.findById(auth.userId).select('email').session(session).lean();
    invoice.cancelledByName = actor?.email ?? undefined;
    invoice.status = 'VOID';
    invoice.set('installationChargeCustomerId', undefined);
    invoice.cancellationReason = reason;
    invoice.cancelledAt = new Date();
    invoice.cancelledByUserId = new Types.ObjectId(auth.userId);
    await invoice.save({ session });
    await AuditLogModel.create(
      [
        {
          actorUserId: auth.userId,
          action: 'INVOICE_VOIDED',
          entityType: 'Invoice',
          entityId: invoice._id,
          metadata: { invoiceNumber: invoice.invoiceNumber, reason },
        },
      ],
      { session },
    );
    return invoice;
  });
}

export async function reissueSubscriptionInvoice(invoiceId: string, auth: AuthContext) {
  if (auth.role !== 'ADMIN') throw denied();
  if (!Types.ObjectId.isValid(invoiceId)) throw notFound();
  return inTransaction(async (session) => {
    const original = await InvoiceModel.findById(invoiceId).session(session).lean();
    if (!original) throw notFound();
    if (!canReissueSubscriptionInvoice(original))
      throw new AuthError(409, 'INVOICE_NOT_REISSUABLE', 'Only an issued subscription invoice with a voided installation charge can be reissued here.');

    const sourceKey = `subscription:reissue:${invoiceId}`;
    const existing = await InvoiceModel.findOne({ sourceKey }).session(session);
    if (existing) return existing;
    const subscription = await SubscriptionModel.findOne({
      _id: original.subscriptionId, customerId: original.customerId, invoiceId: original._id,
    }).session(session);
    const activeCustomer = await CustomerModel.exists({
      _id: original.customerId, status: 'ACTIVE', archivedAt: null,
    }).session(session);
    if (!subscription || !activeCustomer)
      throw new AuthError(409, 'SUBSCRIPTION_NOT_REISSUABLE', 'The original subscription must still be linked to an active customer.');
    if (await InvoiceModel.exists({
      customerId: original.customerId, status: { $nin: ['VOID', 'DRAFT'] },
      $or: [
        { installationChargeCustomerId: original.customerId },
        { 'lines.chargeType': 'INSTALLATION_CHARGE' },
      ],
    }).session(session)) throw installationChargeAlreadyInvoiced();

    const replacementId = new Types.ObjectId();
    const now = new Date();
    const [replacement] = await InvoiceModel.create([{
      ...original,
      _id: replacementId,
      invoiceNumber: `DUE-${replacementId.toString().toUpperCase()}`,
      status: 'ISSUED',
      installationChargeCustomerId: original.customerId,
      sourceKey,
      issuedAt: now,
      dueAt: original.dueAt > now ? original.dueAt : now,
      cancellationReason: undefined,
      cancelledAt: undefined,
      cancelledByUserId: undefined,
      cancelledByName: undefined,
      createdAt: undefined,
      updatedAt: undefined,
    }], { session });
    subscription.invoiceId = replacementId;
    await subscription.save({ session });
    await AuditLogModel.create([{
      actorUserId: auth.userId,
      action: 'SUBSCRIPTION_INVOICE_REISSUED',
      entityType: 'Invoice',
      entityId: replacementId,
      metadata: { originalInvoiceId: original._id, originalInvoiceNumber: original.invoiceNumber },
    }], { session });
    return replacement;
  }).catch((error: unknown) => {
    if (isInstallationChargeDuplicate(error)) throw installationChargeAlreadyInvoiced();
    throw error;
  });
}

function canReissueSubscriptionInvoice(invoice: {
  status: string;
  sourceKey?: string | null;
  subscriptionId?: unknown;
  lines: readonly { chargeType?: string | null }[];
}) {
  return invoice.status === 'VOID' && Boolean(invoice.subscriptionId) &&
    Boolean(invoice.sourceKey?.startsWith('subscription:')) &&
    invoice.lines.some((line) => line.chargeType === 'INSTALLATION_CHARGE');
}

type InvoiceListArgs = {
    page: number;
    limit: number;
    customerId?: string;
    status?: string;
    paymentStatus?: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
    q?: string;
    from?: string;
    to?: string;
    view?: 'consolidated';
    tab?: 'ALL' | 'PAID' | 'UNPAID' | 'VOID';
};

const openInvoiceStatuses = ['ISSUED', 'OVERDUE', 'PARTIALLY_PAID'] as const;

export async function getBillingOverview(auth: AuthContext) {
  const finance = auth.role !== 'EMPLOYEE' || auth.permissions.includes('finance:read');
  const verify = auth.role !== 'EMPLOYEE' || auth.permissions.includes('payments:verify');
  if ((!finance && !verify) || (auth.role === 'CUSTOMER' && !auth.customerId)) throw denied();
  let scope = {};
  if (auth.role === 'CUSTOMER') scope = { customerId: new Types.ObjectId(auth.customerId!) };
  if (auth.role === 'EMPLOYEE') {
    if (!auth.employeeId) throw denied();
    const assigned = await CustomerModel.find({ assignedEmployeeIds: auth.employeeId }).distinct('_id');
    scope = { customerId: { $in: assigned } };
  }
  const open = finance
    ? await InvoiceModel.find({ ...scope, status: { $in: openInvoiceStatuses } }).lean()
    : [];
  const [amounts, plans, payments, pendingVerification] = await Promise.all([
    amountByInvoice(auth.customerId, open.map((invoice) => invoice._id)),
    open.length ? plansForStatements(open) : new Map(),
    finance ? PaymentModel.aggregate<{ _id: null; paise: number; count: number }>([
      { $match: { ...scope, status: 'SUCCEEDED' } },
      { $group: { _id: null, paise: { $sum: '$amountPaise' }, count: { $sum: 1 } } },
    ]) : [],
    verify ? PaymentSubmissionModel.countDocuments({ ...scope, status: 'PENDING_VERIFICATION' }) : undefined,
  ]);
  let pendingMonths = 0;
  let pendingPeriods = 0;
  const outstandingPaise = sumPaise(open.map((invoice) => {
    const outstanding = calculateOutstanding(invoice.totalPaise, [amounts.get(String(invoice._id)) ?? 0]);
    if (outstanding > 0 && invoice.subscriptionId) {
      pendingMonths += plans.get(String(invoice.subscriptionId))?.durationMonths ?? 0;
      pendingPeriods++;
    }
    return outstanding;
  }));
  return {
    ...(finance ? { outstandingPaise, pendingMonths, pendingPeriods,
      approvedPaymentPaise: payments[0]?.paise ?? 0, approvedPaymentCount: payments[0]?.count ?? 0 } : {}),
    pendingVerification,
  };
}

async function plansForStatements(sources: StatementSource[]) {
  const plans = await SubscriptionModel.find({
    _id: { $in: sources.flatMap((source) => source.subscriptionId ? [source.subscriptionId] : []) },
  }).select('cameraCount durationMonths').lean();
  return new Map(plans.map((plan) => [String(plan._id), plan]));
}

async function statementSources(statement: { customerId: Types.ObjectId; invoiceIds: Types.ObjectId[] }, session?: mongoose.ClientSession) {
  return InvoiceModel.find({
    _id: { $in: statement.invoiceIds },
    customerId: statement.customerId,
    status: { $ne: 'DRAFT' },
  }).session(session ?? null).lean();
}

function newerOverlappingStatement(
  statement: { _id: Types.ObjectId; customerId: Types.ObjectId; createdAt: Date; issuedAt: Date; invoiceIds: Types.ObjectId[] },
  session?: mongoose.ClientSession,
) {
  return SubscriptionStatementModel.findOne({
    customerId: statement.customerId,
    invoiceIds: { $in: statement.invoiceIds },
    _id: { $ne: statement._id },
    $or: [
      { issuedAt: { $gt: statement.issuedAt } },
      { issuedAt: statement.issuedAt, createdAt: { $gt: statement.createdAt } },
    ],
  }).select('_id').sort({ issuedAt: -1, createdAt: -1 }).session(session ?? null).lean();
}

async function ensureCurrentStatement(statement: Parameters<typeof newerOverlappingStatement>[0], session: mongoose.ClientSession) {
  if (await newerOverlappingStatement(statement, session))
    throw new AuthError(409, 'STATEMENT_SUPERSEDED', 'Open the latest subscription statement before recording a new payment.');
}

export async function getSubscriptionStatement(id: string, auth: AuthContext) {
  const statement = await SubscriptionStatementModel.findById(id).lean();
  if (!statement) throw notFound();
  await accessibleCustomer(String(statement.customerId), auth,
    auth.role === 'EMPLOYEE' && !auth.permissions.includes('finance:read') ? 'invoices:create' : false, true);
  const sources = await statementSources(statement);
  if (!sources.length) throw notFound();
  const [amounts, plans, paymentHistory, pending, newer] = await Promise.all([
    amountByInvoice(String(statement.customerId), statement.invoiceIds),
    plansForStatements(sources),
    PaymentAllocationModel.find({ invoiceId: { $in: statement.invoiceIds } })
      .populate<{ paymentId: { method: string; status: string } | null }>({
        path: 'paymentId', select: 'amountPaise method status reference receivedAt createdAt',
      }).sort({ createdAt: 1 }).lean(),
    PaymentSubmissionModel.exists({
      customerId: statement.customerId, status: 'PENDING_VERIFICATION',
      $or: [{ subscriptionStatementId: statement._id }, { invoiceId: { $in: statement.invoiceIds } }],
    }),
    newerOverlappingStatement(statement),
  ]);
  const summary = buildSubscriptionStatement(statement, sources, amounts, plans);
  return {
    ...summary,
    paymentHistory,
    ...(newer ? { supersededBy: newer._id } : {}),
    paymentStatus: summary.status === 'VOID' ? 'VOID' :
      invoicePaymentStatus(summary.paidPaise, summary.outstandingPaise, Boolean(pending)),
    ...(auth.role === 'CUSTOMER' && summary.outstandingPaise > 0
      ? { upiPaymentLink: customerUpiPaymentLink(summary.invoiceNumber, summary.outstandingPaise) }
      : {}),
  };
}

async function listSubscriptionStatements(customerScope: unknown) {
  const customerId = typeof customerScope === 'string' ? new Types.ObjectId(customerScope) : customerScope;
  const open = await InvoiceModel.find({
    ...(customerId ? { customerId } : {}),
    subscriptionId: { $type: 'objectId' },
    status: { $in: openInvoiceStatuses },
  }).lean();
  if (!open.length) return [];
  const byCustomer = new Map<string, typeof open>();
  for (const invoice of open) {
    const key = String(invoice.customerId);
    if (!byCustomer.has(key)) byCustomer.set(key, []);
    byCustomer.get(key)!.push(invoice);
  }
  const previous = await SubscriptionStatementModel.aggregate<{
    _id: Types.ObjectId; invoiceIds: Types.ObjectId[];
  }>([
    { $match: { customerId: { $in: [...byCustomer.keys()].map((id) => new Types.ObjectId(id)) },
      invoiceIds: { $in: open.map((invoice) => invoice._id) } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: '$customerId', invoiceIds: { $first: '$invoiceIds' } } },
  ]);
  const openIds = new Set(open.map((invoice) => String(invoice._id)));
  const carry = previous.flatMap(({ invoiceIds }) =>
    invoiceIds.some((id) => openIds.has(String(id))) ? invoiceIds.filter((id) => !openIds.has(String(id))) : [],
  );
  if (carry.length) {
    const paid = await InvoiceModel.find({ _id: { $in: carry }, status: 'PAID' }).lean();
    for (const invoice of paid) byCustomer.get(String(invoice.customerId))?.push(invoice);
  }
  const sources = [...byCustomer.values()].flat();
  const [amounts, plans] = await Promise.all([
    amountByInvoice(undefined, sources.map((invoice) => invoice._id)),
    plansForStatements(sources),
  ]);
  const statements = [...byCustomer.values()].map((invoices) => {
    const customerId = invoices[0].customerId;
    const invoiceIds = invoices.map((invoice) => invoice._id);
    const issuedAt = invoices.reduce((latest, invoice) => invoice.issuedAt > latest ? invoice.issuedAt : latest, invoices[0].issuedAt);
    const record = { _id: statementId(customerId, invoiceIds), customerId, invoiceIds, issuedAt, createdAt: new Date() };
    return { record, statement: buildSubscriptionStatement(record, invoices, amounts, plans) };
  }).filter(({ statement }) => statement.outstandingPaise > 0);
  if (statements.length) {
    try {
      await SubscriptionStatementModel.bulkWrite(statements.map(({ record }) => ({
        updateOne: { filter: { _id: record._id }, update: { $setOnInsert: record }, upsert: true },
      })), { ordered: false });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const count = await SubscriptionStatementModel.countDocuments({ _id: { $in: statements.map(({ record }) => record._id) } });
      if (count !== statements.length) throw error;
    }
  }
  return statements.map(({ statement }) => statement);
}

export async function listInvoices(auth: AuthContext, args: InvoiceListArgs) {
  const voidView = args.tab === 'VOID' || (!args.tab && args.status === 'VOID');
  if (voidView && auth.role !== 'ADMIN') throw denied();
  const filter: Record<string, unknown> = {};
  if (auth.role === 'CUSTOMER') {
    if (!auth.customerId) throw denied();
    filter.customerId = auth.customerId;
    if (args.status === 'DRAFT')
      return {
        items: [],
        pagination: { page: args.page, limit: args.limit, total: 0, pages: 0 },
      };
    filter.status = args.status ?? { $ne: 'DRAFT' };
  } else {
    if (auth.role === 'EMPLOYEE' && !auth.permissions.includes('finance:read'))
      permission(auth, 'invoices:create');
    if (args.customerId) {
      await accessibleCustomer(
        args.customerId,
        auth,
        auth.role === 'EMPLOYEE' && !auth.permissions.includes('finance:read')
          ? 'invoices:create'
          : false,
      );
      filter.customerId = args.customerId;
    }
    if (auth.role === 'EMPLOYEE') {
      if (!auth.employeeId) throw denied();
      const customers = await CustomerModel.find({ assignedEmployeeIds: auth.employeeId }).distinct(
        '_id',
      );
      filter.customerId = args.customerId
        ? new Types.ObjectId(args.customerId)
        : { $in: customers };
    }
  }
  if (voidView) filter.status = 'VOID';
  else if (args.tab === 'PAID' || (!args.tab && args.paymentStatus === 'PAID')) filter.status = 'PAID';
  else if (args.tab === 'UNPAID') filter.status = { $in: openInvoiceStatuses };
  else if (args.tab === 'ALL') filter.status = { $in: [...openInvoiceStatuses, 'PAID', ...(auth.role === 'CUSTOMER' ? [] : ['DRAFT'])] };
  else if (args.status) filter.status = args.status;
  else if (args.paymentStatus === 'PARTIALLY_PAID') filter.status = 'PARTIALLY_PAID';
  else if (args.paymentStatus === 'UNPAID') filter.status = { $in: ['ISSUED', 'OVERDUE'] };
  else filter.status = { $nin: auth.role === 'CUSTOMER' ? ['DRAFT', 'VOID'] : ['VOID'] };
  if (args.from || args.to) {
    filter.issuedAt = {
      ...(args.from ? { $gte: new Date(args.from) } : {}),
      ...(args.to ? { $lte: new Date(args.to) } : {}),
    };
  }
  if (args.q) {
    const escaped = args.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(escaped, 'i');
    const customerMatches = await CustomerModel.find({
      $or: [{ displayName: pattern }, { customerNumber: pattern }],
    }).distinct('_id');
    filter.$or = [
      { invoiceNumber: pattern },
      { 'customerSnapshot.displayName': pattern },
      { 'customerSnapshot.customerNumber': pattern },
      { customerId: { $in: customerMatches } },
    ];
  }
  if (args.view === 'consolidated' && !voidView) {
    const filters = args.tab ? { ...args, status: undefined, paymentStatus: undefined } : args;
    return listConsolidatedInvoices(filter, filters, auth.customerId);
  }
  const [items, total] = await Promise.all([
    InvoiceModel.find(filter)
      .sort({ issuedAt: -1 })
      .skip((args.page - 1) * args.limit)
      .limit(args.limit)
      .lean(),
    InvoiceModel.countDocuments(filter),
  ]);
  const paidByInvoice =
    auth.role === 'CUSTOMER' && auth.customerId
      ? await amountByInvoice(
          auth.customerId,
          items.map((invoice) => invoice._id),
        )
      : new Map<string, number>();
  return {
    items: items.map((invoice) => {
      if (auth.role !== 'CUSTOMER') return invoice;
      const paidPaise = Math.max(0, paidByInvoice.get(String(invoice._id)) ?? 0);
      const outstandingPaise = calculateOutstanding(invoice.totalPaise, [paidPaise]);
      return {
        ...invoice,
        paidPaise,
        outstandingPaise,
        paymentStatus: invoicePaymentStatus(paidPaise, outstandingPaise),
      };
    }),
    pagination: { page: args.page, limit: args.limit, total, pages: Math.ceil(total / args.limit) },
  };
}

// The caller supplies a filter that has already been limited to authorized customers.
export async function listConsolidatedInvoices(filter: Record<string, unknown>, args: InvoiceListArgs, owner?: string) {
  const openStatements = args.tab === 'PAID' || args.paymentStatus === 'PAID' || (args.status && !openInvoiceStatuses.some((status) => status === args.status))
    ? [] : await listSubscriptionStatements(filter.customerId);
  const statements = openStatements.filter((statement) => {
    if (args.status && args.status !== statement.status) return false;
    if (args.paymentStatus && args.paymentStatus !== statement.paymentStatus) return false;
    if (args.from && statement.issuedAt < new Date(args.from)) return false;
    if (args.to && statement.issuedAt > new Date(args.to)) return false;
    const query = args.q?.toLowerCase();
    return !query || [
      statement.invoiceNumber, statement.customerSnapshot?.customerNumber, statement.customerSnapshot?.displayName,
      ...statement.subscriptionPeriods.map((period) => period.invoiceNumber),
    ].some((value) => value?.toLowerCase().includes(query));
  });
  const ordinaryFilter: Record<string, unknown> = {
    ...filter, $nor: [{ subscriptionId: { $type: 'objectId' }, status: { $in: openInvoiceStatuses } }],
  };
  const end = args.page * args.limit;
  const [ordinary, count] = await Promise.all([
    InvoiceModel.find(ordinaryFilter).sort({ issuedAt: -1, _id: -1 }).limit(end).lean(),
    InvoiceModel.countDocuments(ordinaryFilter),
  ]);
  const total = count + statements.length;
  const items = [...ordinary, ...statements]
    .sort((a, b) => +b.issuedAt - +a.issuedAt || String(b._id).localeCompare(String(a._id)))
    .slice(end - args.limit, end);
  const ordinaryItems = items.filter((invoice) => invoice.documentKind !== 'SUBSCRIPTION_STATEMENT');
  const amounts = await amountByInvoice(owner, ordinaryItems.map((invoice) => invoice._id));
  return {
    ...(owner ? { statement: statements[0] } : {}),
    items: items.map((invoice) => {
      if (invoice.documentKind === 'SUBSCRIPTION_STATEMENT') return invoice;
      const paidPaise = Math.max(0, amounts.get(String(invoice._id)) ?? 0);
      const outstandingPaise = calculateOutstanding(invoice.totalPaise, [paidPaise]);
      return { ...invoice, paidPaise, outstandingPaise, paymentStatus: invoicePaymentStatus(paidPaise, outstandingPaise) };
    }),
    pagination: { page: args.page, limit: args.limit, total, pages: Math.ceil(total / args.limit) },
  };
}

export async function recordPayment(
  input: {
    customerId: string;
    amountPaise: number;
    method: 'CASH' | 'BANK_TRANSFER';
    status: 'SUCCEEDED' | 'FAILED';
    idempotencyKey: string;
    reference?: string;
    receivedAt?: string;
    allocations?: Array<{ invoiceId: string; amountPaise: number }>;
    subscriptionStatementId?: string;
  },
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw denied();
  permission(auth, 'payments:record');
  await accessibleCustomer(input.customerId, auth, 'payments:record');
  if (input.subscriptionStatementId && input.allocations && auth.role !== 'ADMIN') throw denied();
  const print = paymentFingerprint({
    ...input,
    allocations: [...(input.allocations ?? [])].sort((a, b) =>
      a.invoiceId.localeCompare(b.invoiceId),
    ),
  });
  const old = await PaymentModel.findOne({ idempotencyKey: input.idempotencyKey }).select(
    '+requestFingerprint',
  );
  if (old) {
    if (old.requestFingerprint !== print)
      throw new AuthError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This request key was already used for different payment details.',
      );
    return old;
  }
  try {
    return await inTransaction(async (session) => {
      const statement = input.subscriptionStatementId
        ? await SubscriptionStatementModel.findOne({ _id: input.subscriptionStatementId, customerId: input.customerId }).session(session).lean()
        : null;
      if (input.subscriptionStatementId && !statement) throw notFound();
      if (statement) await ensureCurrentStatement(statement, session);
      const invoices = await InvoiceModel.find({
        customerId: input.customerId,
        status: { $nin: ['DRAFT', 'VOID', 'PAID'] },
        ...(statement ? { _id: { $in: statement.invoiceIds } } : {}),
      })
        .sort({ issuedAt: 1, _id: 1 })
        .session(session);
      if (statement) orderStatementSources(invoices);
      const map = await amountByInvoice(
        input.customerId,
        invoices.map((i) => i._id),
        session,
      );
      const outstanding = invoices.map((i) => ({
        invoiceId: String(i._id),
        outstandingPaise: calculateOutstanding(i.totalPaise, [map.get(String(i._id)) ?? 0]),
      }));
      const outstandingById = new Map(
        outstanding.map((invoice) => [invoice.invoiceId, invoice.outstandingPaise]),
      );
      const invoiceById = new Map(invoices.map((invoice) => [String(invoice._id), invoice]));
      let allocations: Array<{ invoiceId: string; amountPaise: number }>;
      try {
        const plan = planPaymentAllocation(
          input.status,
          input.amountPaise,
          outstanding,
          input.allocations,
        );
        if (statement && input.status === 'SUCCEEDED' && plan.advancePaise > 0)
          throw new RangeError('Apply the full amount within the remaining statement balance.');
        allocations = plan.allocations;
      } catch (error) {
        throw new AuthError(
          409,
          'INVALID_ALLOCATION',
          error instanceof Error ? error.message : 'Payment allocation is invalid.',
        );
      }
      const receiptBalanceSnapshots =
        input.status === 'SUCCEEDED'
          ? allocations.map((allocation) => {
              const invoice = invoiceById.get(allocation.invoiceId);
              const previousOutstandingPaise = outstandingById.get(allocation.invoiceId);
              if (!invoice || previousOutstandingPaise === undefined)
                throw new AuthError(
                  409,
                  'INVALID_ALLOCATION',
                  'Payment allocation references an unavailable invoice.',
                );
              return {
                invoiceId: invoice._id,
                invoiceNumber: invoice.invoiceNumber,
                totalPayablePaise: invoice.totalPaise,
                previousOutstandingPaise,
                remainingOutstandingPaise: previousOutstandingPaise - allocation.amountPaise,
              };
            })
          : [];
      const created = await PaymentModel.create(
        [
          {
            customerId: input.customerId,
            amountPaise: input.amountPaise,
            currency: 'INR',
            method: input.method,
            status: input.status,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: print,
            reference: input.reference,
            referenceKey:
              input.status === 'SUCCEEDED' && input.reference
                ? referenceKey(input.reference)
                : undefined,
            receivedAt:
              input.status === 'SUCCEEDED'
                ? input.receivedAt
                  ? new Date(input.receivedAt)
                  : new Date()
                : undefined,
            createdByUserId: auth.userId,
            receiptBalanceSnapshots,
            ...(statement ? { subscriptionStatementId: statement._id } : {}),
          },
        ],
        { session },
      );
      if (input.status === 'SUCCEEDED' && allocations.length) {
        await PaymentAllocationModel.insertMany(
          allocations.map((a) => ({
            paymentId: created[0]._id,
            breakdownPaise: allocationBreakdown(invoiceById.get(a.invoiceId)!, invoiceById.get(a.invoiceId)!.totalPaise-outstandingById.get(a.invoiceId)!, a.amountPaise),
            invoiceId: a.invoiceId,
            amountPaise: a.amountPaise,
            allocatedByUserId: auth.userId,
          })),
          { session },
        );
        for (const id of [...new Set(allocations.map((a) => a.invoiceId))])
          await recomputeInvoice(new Types.ObjectId(id), session);
      }
      await AuditLogModel.create(
        [
          {
            actorUserId: auth.userId,
            action: input.status === 'SUCCEEDED' ? 'PAYMENT_RECORDED' : 'PAYMENT_FAILED_RECORDED',
            entityType: 'Payment',
            entityId: created[0]._id,
            metadata: { amountPaise: input.amountPaise, method: input.method,
              ...(statement ? { subscriptionStatementId: statement._id, allocations } : {}) },
          },
        ],
        { session },
      );
      if (input.status === 'SUCCEEDED') {
        const amount = formatPaise(input.amountPaise);
        await enqueueForCustomer({
          customerId: input.customerId,
          type: 'PAYMENT_RECEIVED',
          message: `We received your ${amount} payment by ${input.method.replaceAll('_', ' ').toLowerCase()}.`,
          entityType: 'Payment',
          entityId: created[0]._id,
          deduplicationKey: `manual-payment-received:${created[0]._id}`,
          session,
        });
        await enqueueForActiveAdmins({
          type: 'PAYMENT_RECEIVED',
          message: `A ${amount} payment by ${input.method.replaceAll('_', ' ').toLowerCase()} was recorded for customer ${input.customerId}.`,
          entityType: 'Payment',
          entityId: created[0]._id,
          deduplicationKey: `manual-payment-received:${created[0]._id}`,
          session,
        });
      }
      return created[0];
    });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
      const raced = await PaymentModel.findOne({ idempotencyKey: input.idempotencyKey }).select(
        '+requestFingerprint',
      );
      if (raced?.requestFingerprint === print) return raced;
      throw new AuthError(409, 'IDEMPOTENCY_KEY_REUSED', 'This request key was already used.');
    }
    throw error;
  }
}

export async function createPaymentSubmission(
  input: {
    invoiceId: string;
    amountPaise: number;
    transactionReference: string;
    receivedAt: string;
  },
  proof: Buffer | undefined,
  auth: AuthContext,
) {
  if (auth.role !== 'CUSTOMER' || !auth.customerId) throw denied();
  const isStatement = input.invoiceId.toLowerCase().startsWith('sub-');
  const recordId = isStatement ? input.invoiceId.slice(4) : input.invoiceId;
  if (!Types.ObjectId.isValid(recordId)) throw notFound();
  const receivedAt = new Date(input.receivedAt);
  if (!Number.isFinite(receivedAt.getTime()) || receivedAt.getTime() > Date.now() + 5 * 60_000)
    throw new AuthError(400, 'INVALID_PAYMENT_DATE', 'Enter a valid payment date.');
  const proofContentType = proof ? paymentProofType(proof) : undefined;
  if (proof && !proofContentType)
    throw new AuthError(
      400,
      'INVALID_PAYMENT_PROOF',
      'Upload a valid JPEG, PNG, or WebP payment screenshot.',
    );
  const transactionReference = input.transactionReference.trim();
  const normalizedReference = referenceKey(transactionReference);
  try {
    return await inTransaction(async (session) => {
      const statement = isStatement
        ? await SubscriptionStatementModel.findOne({ _id: recordId, customerId: auth.customerId }).session(session).lean()
        : null;
      if (isStatement && !statement) throw notFound();
      if (statement) await ensureCurrentStatement(statement, session);
      const invoice = statement ? null : await InvoiceModel.findOne({
        _id: recordId, customerId: auth.customerId, status: { $nin: ['DRAFT', 'VOID'] },
      }).session(session);
      const sources = statement
        ? orderStatementSources((await statementSources(statement, session)).filter((entry) => entry.status !== 'VOID'))
        : invoice ? [invoice] : [];
      if (!sources.length) throw notFound();
      const amounts = await amountByInvoice(auth.customerId!, sources.map((source) => source._id), session);
      const balances = sources.map((source) => ({
        id: source._id,
        due: calculateOutstanding(source.totalPaise, [amounts.get(String(source._id)) ?? 0]),
      }));
      const outstanding = sumPaise(balances.map((entry) => entry.due));
      if (outstanding < 1 || input.amountPaise > outstanding)
        throw new AuthError(
          409,
          'PAYMENT_EXCEEDS_BALANCE',
          'Submitted amount cannot exceed the current invoice balance.',
        );
      const invoiceId = balances.find((entry) => entry.due > 0)!.id;
      const escapedReference = normalizedReference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existing = await Promise.all([
        PaymentSubmissionModel.exists({ referenceKey: normalizedReference }).session(session),
        PaymentModel.exists({ referenceKey: normalizedReference }).session(session),
        PaymentModel.exists({
          method: 'UPI',
          reference: new RegExp(`^${escapedReference}$`, 'i'),
        }).session(session),
      ]);
      if (existing.some(Boolean))
        throw new AuthError(
          409,
          'DUPLICATE_TRANSACTION_REFERENCE',
          'This UPI transaction reference has already been submitted or recorded.',
        );
      const [submission] = await PaymentSubmissionModel.create(
        [
          {
            customerId: auth.customerId,
            invoiceId,
            ...(statement ? { subscriptionStatementId: statement._id } : {}),
            submittedByUserId: auth.userId,
            amountPaise: input.amountPaise,
            transactionReference,
            referenceKey: normalizedReference,
            receivedAt,
            ...(proof ? { proofData: proof, proofContentType } : {}),
            status: 'PENDING_VERIFICATION',
          },
        ],
        { session },
      );
      await AuditLogModel.create(
        [
          {
            actorUserId: auth.userId,
            action: 'UPI_PAYMENT_SUBMITTED',
            entityType: 'PaymentSubmission',
            entityId: submission._id,
            metadata: {
              invoiceId,
              ...(statement ? { subscriptionStatementId: statement._id } : {}),
              amountPaise: input.amountPaise,
              proofProvided: Boolean(proof),
            },
          },
        ],
        { session },
      );
      await enqueueForActiveAdmins({
        type: 'UPI_PAYMENT_PENDING_VERIFICATION',
        message: `A UPI payment submission for ${statement ? statementNumber(statement._id) : invoice!.invoiceNumber} needs verification.`,
        entityType: 'PaymentSubmission',
        entityId: submission._id,
        deduplicationKey: `upi-payment-submitted:${submission._id}`,
        session,
      });
      const safeSubmission = submission.toObject();
      delete safeSubmission.proofData;
      return safeSubmission;
    });
  } catch (error) {
    if (isDuplicateKeyError(error))
      throw new AuthError(
        409,
        'DUPLICATE_TRANSACTION_REFERENCE',
        'This UPI transaction reference has already been submitted or recorded.',
      );
    throw error;
  }
}

export async function listPaymentSubmissions(
  auth: AuthContext,
  status?: 'PENDING_VERIFICATION' | 'APPROVED' | 'REJECTED',
) {
  const filter: Record<string, unknown> = {};
  if (auth.role === 'CUSTOMER') {
    filter.customerId = auth.customerId;
  } else {
    permission(auth, 'payments:verify');
    filter.status = status ?? 'PENDING_VERIFICATION';
    if (auth.role === 'EMPLOYEE') {
      const assigned = await CustomerModel.find({
        assignedEmployeeIds: auth.employeeId,
        status: 'ACTIVE',
      }).distinct('_id');
      filter.customerId = { $in: assigned };
    }
  }
  if (status) filter.status = status;
  const items = await PaymentSubmissionModel.find(filter)
    .select('-proofData -verificationNote')
    .populate({ path: 'customerId', select: 'customerNumber displayName' })
    .populate({ path: 'invoiceId', select: 'invoiceNumber totalPaise' })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  return { items };
}

export async function decidePaymentSubmission(
  submissionId: string,
  input: { approve: boolean; verifiedAmountPaise?: number; note: string;
    allocations?: Array<{ invoiceId: string; amountPaise: number }> },
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw denied();
  permission(auth, 'payments:verify');
  if (input.allocations && auth.role !== 'ADMIN') throw denied();
  if (!Types.ObjectId.isValid(submissionId)) throw notFound();
  try {
    return await inTransaction(async (session) => {
      const pending = await PaymentSubmissionModel.findOne({
        _id: submissionId,
        status: 'PENDING_VERIFICATION',
      }).session(session);
      if (!pending)
        throw new AuthError(
          409,
          'PAYMENT_SUBMISSION_ALREADY_REVIEWED',
          'This payment submission has already been reviewed.',
        );
      if (
        auth.role === 'EMPLOYEE' &&
        !(await CustomerModel.exists({
          _id: pending.customerId,
          assignedEmployeeIds: auth.employeeId,
          status: 'ACTIVE',
        }).session(session))
      )
        throw notFound();
      const splits = new Map<string, ReturnType<typeof allocationBreakdown>>();
      let receiptBalanceSnapshots: Array<{
        invoiceId: Types.ObjectId;
        invoiceNumber: string;
        totalPayablePaise: number;
        previousOutstandingPaise: number;
        remainingOutstandingPaise: number;
      }> = [];
      if (input.approve) {
        const verifiedAmountPaise = input.verifiedAmountPaise;
        if (!Number.isSafeInteger(verifiedAmountPaise) || (verifiedAmountPaise ?? 0) < 1)
          throw new AuthError(
            400,
            'INVALID_VERIFIED_AMOUNT',
            'Enter a positive integer-paise verified amount.',
          );
        if (!Number.isSafeInteger(pending.amountPaise) || pending.amountPaise < 1)
          throw new AuthError(
            409,
            'INVALID_SUBMITTED_AMOUNT',
            'The submitted payment amount is invalid. Review the submission before deciding.',
          );
        if (!/^[A-Za-z0-9][A-Za-z0-9./_-]{5,79}$/.test(pending.transactionReference))
          throw new AuthError(
            409,
            'INVALID_PAYMENT_REFERENCE',
            'The submitted UTR or payment reference is invalid. Review the submission before deciding.',
          );
        if (verifiedAmountPaise! > pending.amountPaise)
          throw new AuthError(
            409,
            'VERIFIED_AMOUNT_EXCEEDS_SUBMITTED',
            'Verified amount cannot exceed the amount submitted by the customer.',
          );
        const statement = pending.subscriptionStatementId
          ? await SubscriptionStatementModel.findOne({
              _id: pending.subscriptionStatementId, customerId: pending.customerId,
            }).session(session).lean()
          : null;
        if (pending.subscriptionStatementId && !statement) throw notFound();
        if (input.allocations && !statement)
          throw new AuthError(400, 'INVALID_ALLOCATION', 'Custom allocation requires a subscription statement.');
        const invoice = statement ? null : await InvoiceModel.findOne({
          _id: pending.invoiceId,
          customerId: pending.customerId,
          status: { $nin: ['DRAFT', 'VOID'] },
        }).session(session);
        const sources = statement
          ? orderStatementSources((await statementSources(statement, session)).filter((entry) => entry.status !== 'VOID'))
          : invoice ? [invoice] : [];
        if (!sources.length) throw notFound();
        const amounts = await amountByInvoice(String(pending.customerId), sources.map((source) => source._id), session);
        const balances = sources.map((source) => ({
          invoiceId: String(source._id),
          outstandingPaise: calculateOutstanding(source.totalPaise, [amounts.get(String(source._id)) ?? 0]),
        }));
        if (verifiedAmountPaise! > sumPaise(balances.map((entry) => entry.outstandingPaise)))
          throw new AuthError(
            409,
            'PAYMENT_EXCEEDS_BALANCE',
            'Verified amount cannot exceed the current invoice balance.',
          );
        let plan;
        try {
          plan = input.allocations
            ? planPaymentAllocation('SUCCEEDED', verifiedAmountPaise!, balances, input.allocations)
            : allocateFifo(verifiedAmountPaise!, balances);
          if (plan.advancePaise) throw new RangeError('Allocate the full verified amount.');
        } catch (error) {
          throw new AuthError(409, 'INVALID_ALLOCATION', error instanceof Error ? error.message : 'Invalid allocation.');
        }
        const byId = new Map(sources.map((source) => [String(source._id), source]));
        const dueById = new Map(balances.map((entry) => [entry.invoiceId, entry.outstandingPaise]));
        receiptBalanceSnapshots = plan.allocations.map((allocation) => {
          const source = byId.get(allocation.invoiceId)!;
          const due = dueById.get(allocation.invoiceId)!;
          splits.set(allocation.invoiceId,allocationBreakdown(source,source.totalPaise-due,allocation.amountPaise));
            return { invoiceId: source._id, invoiceNumber: source.invoiceNumber, totalPayablePaise: source.totalPaise,
            previousOutstandingPaise: due, remainingOutstandingPaise: due - allocation.amountPaise };
        });
      }

      const status = input.approve ? 'APPROVED' : 'REJECTED';
      const submission = await PaymentSubmissionModel.findOneAndUpdate(
        { _id: pending._id, status: 'PENDING_VERIFICATION' },
        {
          $set: {
            status,
            verificationNote: input.note.trim(),
            verifiedAt: new Date(),
            verifiedByUserId: auth.userId,
            ...(input.approve ? { verifiedAmountPaise: input.verifiedAmountPaise } : {}),
          },
        },
        { returnDocument: 'after', session },
      );
      if (!submission)
        throw new AuthError(
          409,
          'PAYMENT_SUBMISSION_ALREADY_REVIEWED',
          'This payment submission has already been reviewed.',
        );

      let paymentId: Types.ObjectId | undefined;
      if (input.approve) {
        const verifiedAmountPaise = input.verifiedAmountPaise!;
        const [payment] = await PaymentModel.create(
          [
            {
              customerId: pending.customerId,
              amountPaise: verifiedAmountPaise,
              currency: 'INR',
              method: 'UPI',
              status: 'SUCCEEDED',
              idempotencyKey: `upi-submission:${pending._id}`,
              reference: pending.transactionReference,
              referenceKey: pending.referenceKey,
              submissionId: pending._id,
              ...(pending.subscriptionStatementId ? { subscriptionStatementId: pending.subscriptionStatementId } : {}),
              receivedAt: pending.receivedAt,
              createdByUserId: auth.userId,
              receiptBalanceSnapshots,
            },
          ],
          { session },
        );
        paymentId = payment._id;
        await PaymentAllocationModel.create(
          receiptBalanceSnapshots.map((snapshot) => ({
              paymentId: payment._id,
              breakdownPaise:splits.get(String(snapshot.invoiceId)),
              invoiceId: snapshot.invoiceId,
              amountPaise: snapshot.previousOutstandingPaise - snapshot.remainingOutstandingPaise,
              allocatedByUserId: auth.userId,
          })),
          { session, ...(receiptBalanceSnapshots.length > 1 ? { ordered: true } : {}) },
        );
        for (const snapshot of receiptBalanceSnapshots) await recomputeInvoice(snapshot.invoiceId, session);
        submission.paymentId = payment._id;
        await submission.save({ session });
        await AuditLogModel.create(
          [
            {
              actorUserId: auth.userId,
              action: 'UPI_PAYMENT_APPROVED',
              entityType: 'PaymentSubmission',
              entityId: pending._id,
              metadata: {
                paymentId: payment._id,
                verifiedAmountPaise,
                transactionReference: pending.transactionReference,
                note: input.note.trim(),
                ...(pending.subscriptionStatementId ? { subscriptionStatementId: pending.subscriptionStatementId,
                  allocations: receiptBalanceSnapshots } : {}),
              },
            },
            {
              actorUserId: auth.userId,
              action: 'PAYMENT_RECORDED',
              entityType: 'Payment',
              entityId: payment._id,
              metadata: {
                amountPaise: verifiedAmountPaise,
                method: 'UPI',
                submissionId: pending._id,
              },
            },
          ],
          { session, ordered: true },
        );
        await enqueueForCustomer({
          customerId: pending.customerId,
          type: 'UPI_PAYMENT_APPROVED',
          message: `Your UPI payment of ${formatPaise(verifiedAmountPaise)} has been verified and applied to the invoice.`,
          entityType: 'Payment',
          entityId: payment._id,
          deduplicationKey: `upi-payment-approved:${pending._id}`,
          session,
        });
      } else {
        await AuditLogModel.create(
          [
            {
              actorUserId: auth.userId,
              action: 'UPI_PAYMENT_REJECTED',
              entityType: 'PaymentSubmission',
              entityId: pending._id,
              metadata: { note: input.note.trim() },
            },
          ],
          { session },
        );
        await enqueueForCustomer({
          customerId: pending.customerId,
          type: 'UPI_PAYMENT_REJECTED',
          message: 'Your UPI payment submission was not verified. Please contact support.',
          entityType: 'PaymentSubmission',
          entityId: pending._id,
          deduplicationKey: `upi-payment-rejected:${pending._id}`,
          session,
        });
      }
      const safeSubmission = submission.toObject();
      delete safeSubmission.proofData;
      return { submission: safeSubmission, paymentId };
    });
  } catch (error) {
    if (isDuplicateKeyError(error))
      throw new AuthError(
        409,
        'DUPLICATE_TRANSACTION_REFERENCE',
        'This UPI transaction reference has already been recorded.',
      );
    throw error;
  }
}

export async function getPaymentSubmissionProof(submissionId: string, auth: AuthContext) {
  if (!Types.ObjectId.isValid(submissionId)) throw notFound();
  const submission = await PaymentSubmissionModel.findById(submissionId)
    .select('+proofData')
    .lean();
  if (!submission?.proofData || !submission.proofContentType) throw notFound();
  if (auth.role === 'CUSTOMER') {
    if (String(submission.customerId) !== auth.customerId) throw notFound();
  } else if (auth.role === 'EMPLOYEE') {
    permission(auth, 'payments:verify');
    if (
      !(await CustomerModel.exists({
        _id: submission.customerId,
        assignedEmployeeIds: auth.employeeId,
        status: 'ACTIVE',
      }))
    )
      throw notFound();
  }
  return { data: submission.proofData, contentType: submission.proofContentType };
}

type CollectionTotal = { amountPaise: string; count: number };
type CollectionQuery = {
  page: number;
  limit: number;
  period: 'all' | 'today' | 'month' | 'custom';
  from?: string;
  to?: string;
};

export async function listCollectionOverview(auth: AuthContext, query: CollectionQuery, now = new Date()) {
  permission(auth, 'finance:read');
  const match: Record<string, unknown> = {
    status: 'SUCCEEDED',
    method: { $ne: 'RAZORPAY_SANDBOX' },
  };
  if (auth.role === 'EMPLOYEE') {
    if (!auth.employeeId) throw denied();
    match.customerId = {
      $in: await CustomerModel.distinct('_id', { assignedEmployeeIds: auth.employeeId }),
    };
  }

  const { period, from, to, page, limit } = query;
  const today = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata',
  }).format(now);
  const firstDay = today.slice(0, 7) + '-01';
  const midnight = (date: string) => new Date(date + 'T00:00:00+05:30');
  const range = (start: string, end: string) => ({
    $gte: midnight(start),
    $lt: new Date(midnight(end).getTime() + 86_400_000),
  });
  const dailyRange = range(today, today);
  const monthRange = range(firstDay, today);
  const customRange = from && to ? range(from, to) : undefined;
  const selectedRange =
    period === 'today' ? dailyRange : period === 'month' ? monthRange : customRange;
  const selected: PipelineStage.Match[] = selectedRange
    ? [{ $match: { receivedOn: selectedRange } }]
    : [];
  const total = (dateFilter?: ReturnType<typeof range>): PipelineStage.FacetPipelineStage[] => [
    ...(dateFilter ? [{ $match: { receivedOn: dateFilter } }] : []),
    {
      $group: {
        _id: null,
        amountPaise: { $sum: { $toDecimal: '$amountPaise' } },
        count: { $sum: 1 },
      },
    },
    { $project: { _id: 0, amountPaise: { $toString: '$amountPaise' }, count: 1 } },
  ];
  const [result] = await PaymentModel.aggregate<{
    items: { _id: Types.ObjectId; receivedOn: Date; amountPaise: number; method: string; customerName?: string; customerNumber?: string }[];
    all: CollectionTotal[];
    today: CollectionTotal[];
    month: CollectionTotal[];
    custom?: CollectionTotal[];
  }>([
    { $match: match },
    { $project: {
      receivedOn: { $ifNull: ['$receivedAt', '$createdAt'] },
      amountPaise: 1,
      method: 1,
      customerId: 1,
    } },
    {
      $facet: {
        all: total(),
        today: total(dailyRange),
        month: total(monthRange),
        ...(customRange ? { custom: total(customRange) } : {}),
        items: [
          ...selected,
          { $sort: { receivedOn: -1, _id: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
          { $lookup: {
            from: CustomerModel.collection.name,
            localField: 'customerId',
            foreignField: '_id',
            as: 'customer',
            pipeline: [{ $project: { _id: 0, displayName: 1, customerNumber: 1 } }],
          } },
          { $project: {
            receivedOn: 1,
            amountPaise: 1,
            method: 1,
            customerName: { $first: '$customer.displayName' },
            customerNumber: { $first: '$customer.customerNumber' },
          } },
        ],
      },
    },
  ]);
  const zero: CollectionTotal = { amountPaise: '0', count: 0 };
  const totals = {
    all: result?.all[0] ?? zero,
    today: result?.today[0] ?? zero,
    month: result?.month[0] ?? zero,
    custom: result?.custom?.[0] ?? zero,
  };
  const count = totals[period].count;
  return { items: result?.items ?? [], totals, pagination: { page, count, pages: Math.ceil(count / limit) } };
}

type CollectionPayment = Pick<InstanceType<typeof PaymentModel>, '_id' | 'receiptBalanceSnapshots'>;

async function paymentCollectionComponents(payments: CollectionPayment[]) {
  const paymentById = new Map(payments.map((payment) => [String(payment._id), payment]));
  const relevant = await PaymentAllocationModel.find({ paymentId: { $in: payments.map((payment) => payment._id) } })
    .select('invoiceId').lean();
  const ids = [...new Set(relevant.map((allocation) => String(allocation.invoiceId)))];
  const [invoices, history] = await Promise.all([
    InvoiceModel.find({ _id: { $in: ids }, status: { $nin: ['DRAFT', 'VOID'] } })
      .select('subscriptionId lines totalPaise').lean(),
    PaymentAllocationModel.find({ invoiceId: { $in: ids } })
      .populate<{ paymentId: { _id: Types.ObjectId; status: string; receiptBalanceSnapshots?: CollectionPayment['receiptBalanceSnapshots'] } | null }>('paymentId', 'status receiptBalanceSnapshots')
      .sort({ createdAt: 1, _id: 1 }).lean(),
  ]);
  const invoiceById = new Map(invoices.map((invoice) => [String(invoice._id), invoice]));
  const priorByInvoice = new Map<string, number>();
  const components = new Map<string, { subscriptionPaise: number; installationPaise: number }>();
  for (const allocation of history) {
    const invoiceId = String(allocation.invoiceId);
    const invoice = invoiceById.get(invoiceId);
    if (!invoice || allocation.paymentId?.status !== 'SUCCEEDED') continue;
    const paymentId = String(allocation.paymentId._id);
    const snapshot = allocation.paymentId.receiptBalanceSnapshots?.find((entry) => String(entry.invoiceId) === invoiceId);
    const prior = snapshot
      ? Math.max(0, (snapshot.totalPayablePaise ?? invoice.totalPaise) - snapshot.previousOutstandingPaise)
      : priorByInvoice.get(invoiceId) ?? 0;
    priorByInvoice.set(invoiceId, prior + allocation.amountPaise);
    if (!paymentById.has(paymentId)) continue;
    const split = collectionComponents(invoice, prior, allocation.amountPaise);
    const running = components.get(paymentId) ?? { subscriptionPaise: 0, installationPaise: 0 };
    running.subscriptionPaise += split.subscriptionPaise;
    running.installationPaise += split.installationPaise;
    components.set(paymentId, running);
  }
  return components;
}

export async function listPayments(
  auth: AuthContext,
  args: { page: number; limit: number; customerId?: string; status?: string; view?: 'collections' },
) {
  const filter: Record<string, unknown> = {};
  if (auth.role === 'CUSTOMER') {
    if (!auth.customerId) throw denied();
    filter.customerId = auth.customerId;
  } else {
    permission(auth, 'finance:read');
    if (args.customerId) {
      await accessibleCustomer(args.customerId, auth);
      filter.customerId = args.customerId;
    }
    if (auth.role === 'EMPLOYEE') {
      const assigned = await CustomerModel.find({ assignedEmployeeIds: auth.employeeId }).distinct(
        '_id',
      );
      filter.customerId = args.customerId ? new Types.ObjectId(args.customerId) : { $in: assigned };
    }
  }
  if (args.view === 'collections') {
    filter.status = 'SUCCEEDED';
    filter.method = { $ne: 'RAZORPAY_SANDBOX' };
  }
  else if (args.status) filter.status = args.status;
  const [items, total] = await Promise.all([
    PaymentModel.find(filter)
      .sort({ createdAt: -1 })
      .skip((args.page - 1) * args.limit)
      .limit(args.limit)
      .lean(),
    PaymentModel.countDocuments(filter),
  ]);
  const components = args.view === 'collections' && items.length ? await paymentCollectionComponents(items) : undefined;
  return {
    items: components ? items.map((payment) => {
      const split = components.get(String(payment._id)) ?? { subscriptionPaise: 0, installationPaise: 0 };
      return {
        ...payment,
        collectionBreakdown: {
          ...split,
          otherPaise: payment.amountPaise - split.subscriptionPaise - split.installationPaise,
        },
      };
    }) : items,
    pagination: { page: args.page, limit: args.limit, total, pages: Math.ceil(total / args.limit) },
  };
}

export async function getInvoice(invoiceId: string, auth: AuthContext) {
  if (!Types.ObjectId.isValid(invoiceId)) throw notFound();
  const invoice = await InvoiceModel.findById(invoiceId).lean();
  if (!invoice) throw notFound();
  if ((auth.role === 'CUSTOMER' && invoice.status === 'DRAFT') ||
    (auth.role !== 'ADMIN' && invoice.status === 'VOID')) throw notFound();
  if (auth.role !== 'ADMIN' || invoice.status !== 'VOID') {
    await accessibleCustomer(
      String(invoice.customerId),
      auth,
      auth.role === 'EMPLOYEE' && !auth.permissions.includes('finance:read')
        ? 'invoices:create'
        : false,
      true,
    );
  }
  const [amounts, allocations, pending] = await Promise.all([
    amountByInvoice(String(invoice.customerId), [invoice._id]),
    PaymentAllocationModel.find({ invoiceId: invoice._id })
      .populate<{ paymentId: { method: string; status: string } | null }>({
        path: 'paymentId',
        select: 'amountPaise method status reference receivedAt createdAt',
      })
      .sort({ createdAt: 1 })
      .lean(),
    PaymentSubmissionModel.exists({
      invoiceId: invoice._id,
      customerId: invoice.customerId,
      status: 'PENDING_VERIFICATION',
    }),
  ]);
  const paidPaise = Math.max(0, amounts.get(String(invoice._id)) ?? 0);
  const outstandingPaise = calculateOutstanding(invoice.totalPaise, [paidPaise]);
  const upiPaymentLink =
    auth.role === 'CUSTOMER' && outstandingPaise > 0 && !['DRAFT', 'VOID'].includes(invoice.status)
      ? customerUpiPaymentLink(invoice.invoiceNumber, outstandingPaise)
      : undefined;
  const customerNumber =
    invoice.customerSnapshot?.customerNumber ??
    (await CustomerModel.findById(invoice.customerId).select('customerNumber').lean())
      ?.customerNumber;
  return {
    ...invoice,
    ...(invoice.customerSnapshot && customerNumber
      ? {
          customerSnapshot: {
            ...invoice.customerSnapshot,
            customerNumber: invoice.customerSnapshot.customerNumber ?? customerNumber,
          },
        }
      : {}),
    taxablePaise: invoice.taxablePaise ?? invoice.subtotalPaise - invoice.discountPaise,
    canReissue: auth.role === 'ADMIN' && canReissueSubscriptionInvoice(invoice),
    paidPaise,
    outstandingPaise: invoice.status === 'VOID' ? 0 : outstandingPaise,
    ...(upiPaymentLink ? { upiPaymentLink } : {}),
    paymentStatus: invoice.status === 'VOID' ? 'VOID' : invoicePaymentStatus(paidPaise, outstandingPaise, Boolean(pending)),
    paymentHistory: allocations,
  };
}

export async function getInvoiceSettlement(
  invoice: Pick<Awaited<ReturnType<typeof getInvoice>>, '_id' | 'customerId' | 'paymentStatus' | 'paidPaise'>,
  paymentId?: string,
) {
  if (invoice.paymentStatus !== 'PAID') return undefined;
  const [allocations, refunds] = await Promise.all([
    PaymentAllocationModel.find({ invoiceId: invoice._id, amountPaise: { $gt: 0 } })
      .select('paymentId amountPaise')
      .sort({ createdAt: -1, _id: -1 })
      .lean(),
    RefundModel.find({ invoiceId: invoice._id, status: 'PROCESSED' })
      .select('paymentId amountPaise')
      .lean(),
  ]);
  const payments = await PaymentModel.find({
    _id: { $in: allocations.map((allocation) => allocation.paymentId) },
    customerId: invoice.customerId,
    status: 'SUCCEEDED',
  })
    .select('method receivedAt reference createdAt createdByUserId subscriptionStatementId +submissionId')
    .lean();
  // Test transactions are valid in the sandbox ledger and do not certify real payment.
  if (payments.some((payment) => payment.method === 'RAZORPAY_SANDBOX')) return undefined;
  const byId = new Map(payments.map((payment) => [String(payment._id), payment]));
  const refunded = new Map<string, number>();
  for (const refund of refunds) {
    const id = String(refund.paymentId);
    refunded.set(id, (refunded.get(id) ?? 0) + refund.amountPaise);
  }
  const settled = allocations.filter((allocation) => {
    const id = String(allocation.paymentId);
    return byId.has(id) && allocation.amountPaise > (refunded.get(id) ?? 0);
  });
  const confirmedPaise = settled.reduce(
    (sum, allocation) => sum + allocation.amountPaise - (refunded.get(String(allocation.paymentId)) ?? 0),
    0,
  );
  const closingPaymentId = String(settled[0]?.paymentId);
  const latest = byId.get(closingPaymentId);
  if (!latest || confirmedPaise !== invoice.paidPaise || (paymentId && paymentId !== closingPaymentId))
    return undefined;
  const verification = latest.submissionId
    ? await PaymentSubmissionModel.findOne({
        _id: latest.submissionId,
        customerId: invoice.customerId,
        ...(latest.subscriptionStatementId
          ? { subscriptionStatementId: latest.subscriptionStatementId }
          : { invoiceId: invoice._id }),
        paymentId: latest._id,
        status: 'APPROVED',
      }).select('verifiedByUserId verifiedAt').lean()
    : null;
  if (latest.method === 'UPI' && !verification) return undefined;
  const verifierId = verification?.verifiedByUserId ?? latest.createdByUserId;
  const verifier = verifierId ? await UserModel.findById(verifierId).select('role').lean() : null;
  if (verifier?.role !== 'ADMIN' && verifier?.role !== 'EMPLOYEE') return undefined;
  const employee = verifier.role === 'EMPLOYEE'
    ? await EmployeeModel.findOne({ userId: verifierId }).select('displayName').lean()
    : null;
  return {
    receivedAt: latest.receivedAt ?? latest.createdAt,
    method: latest.method,
    reference: latest.reference,
    verifier: employee?.displayName ? `${employee.displayName} (Employee)` : verifier.role,
    verifiedAt: verification?.verifiedAt ?? latest.createdAt,
  };
}
export async function getPayment(paymentId: string, auth: AuthContext) {
  if (!Types.ObjectId.isValid(paymentId)) throw notFound();
  const payment = await PaymentModel.findById(paymentId).lean();
  if (!payment) throw notFound();
  await accessibleCustomer(String(payment.customerId), auth, false, true);
  return payment;
}

export async function getPaymentReceipt(paymentId: string, auth: AuthContext) {
  if (!Types.ObjectId.isValid(paymentId)) throw notFound();
  const payment = await PaymentModel.findById(paymentId).select('+submissionId').lean();
  if (!payment) throw notFound();
  const employeeReceiptPermission =
    auth.role === 'EMPLOYEE'
      ? auth.permissions.includes('finance:read')
        ? 'finance:read'
        : auth.permissions.includes('payments:verify')
          ? 'payments:verify'
          : undefined
      : false;
  if (employeeReceiptPermission === undefined) throw denied();
  await accessibleCustomer(String(payment.customerId), auth, employeeReceiptPermission, true);
  if (payment.status !== 'SUCCEEDED')
    throw new AuthError(
      409,
      'PAYMENT_RECEIPT_NOT_AVAILABLE',
      'A receipt is available only for a successful payment.',
    );
  const [customer, allocations, submission, verifier] = await Promise.all([
    CustomerModel.findById(payment.customerId)
      .select('customerNumber displayName shopName shopAddress')
      .lean(),
    PaymentAllocationModel.find({ paymentId: payment._id })
      .populate({ path: 'invoiceId', select: 'invoiceNumber customerSnapshot' })
      .lean(),
    payment.submissionId
      ? PaymentSubmissionModel.findById(payment.submissionId)
          .select('status verifiedAt verifiedByUserId')
          .lean()
      : Promise.resolve(null),
    payment.createdByUserId
      ? UserModel.findById(payment.createdByUserId).select('role').lean()
      : Promise.resolve(null),
  ]);
  if (payment.method === 'UPI' && submission?.status !== 'APPROVED')
    throw new AuthError(
      409,
      'PAYMENT_RECEIPT_NOT_AVAILABLE',
      'A UPI receipt is available only after staff verification.',
    );
  const verifierUserId = submission?.verifiedByUserId ?? payment.createdByUserId;
  const employee =
    verifier?.role === 'EMPLOYEE' && verifierUserId
      ? await EmployeeModel.findOne({ userId: verifierUserId }).select('displayName').lean()
      : null;
  const asRecord = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  const field = (record: Record<string, unknown> | undefined, key: string) => record?.[key];
  const customerData = customer as {
    customerNumber?: string;
    displayName?: string;
    shopName?: string;
    shopAddress?: string;
  } | null;
  const firstInvoice = allocations
    .map((allocation) => asRecord(allocation.invoiceId))
    .find((invoice) => asRecord(field(invoice, 'customerSnapshot')) !== undefined);
  const invoiceCustomer = asRecord(field(firstInvoice, 'customerSnapshot'));
  const customerNumber = field(invoiceCustomer, 'customerNumber') ?? customerData?.customerNumber;
  const displayName =
    field(invoiceCustomer, 'displayName') ?? customerData?.displayName ?? 'Customer';
  const shopName = field(invoiceCustomer, 'shopName') ?? customerData?.shopName;
  const address = field(invoiceCustomer, 'address') ?? customerData?.shopAddress;
  const customerSnapshot = {
    ...(typeof customerNumber === 'string' ? { customerNumber } : {}),
    displayName: typeof displayName === 'string' ? displayName.toUpperCase() : 'CUSTOMER',
    ...(typeof shopName === 'string' ? { shopName } : {}),
    ...(typeof address === 'string' ? { address } : {}),
  };
  const balanceByInvoice = new Map(
    (payment.receiptBalanceSnapshots ?? []).map((snapshot) => [
      String(snapshot.invoiceId),
      snapshot,
    ]),
  );
  return {
    receiptNumber: `VRK-RCP-${String(payment._id).toUpperCase()}`,
    ...(payment.subscriptionStatementId ? { subscriptionStatementNumber: statementNumber(payment.subscriptionStatementId) } : {}),
    customer: customerSnapshot,
    payment: {
      amountPaise: payment.amountPaise,
      method: payment.method,
      ...(payment.reference ? { reference: payment.reference } : {}),
      receivedAt: payment.receivedAt ?? payment.createdAt,
      status: payment.status,
      verifiedAt: submission?.verifiedAt ?? undefined,
      verificationStatus: submission ? 'VERIFIED' : 'RECORDED',
      verifiedByName:
        employee?.displayName ??
        (verifier?.role === 'ADMIN' ? 'Authorized Admin' : 'Authorized staff'),
      verifiedByRole:
        verifier?.role === 'ADMIN' ? 'Admin' : verifier?.role === 'EMPLOYEE' ? 'Employee' : 'Staff',
    },
    allocations: allocations.map((allocation) => {
      const invoice = asRecord(allocation.invoiceId);
      const balanceSnapshot = balanceByInvoice.get(
        String(field(invoice, '_id') ?? allocation.invoiceId),
      );
      const invoiceNumber = field(invoice, 'invoiceNumber');
      return {
        ...(typeof invoiceNumber === 'string' ? { invoiceNumber } : {}),
        amountPaise: allocation.amountPaise,
        previousOutstandingPaise: balanceSnapshot?.previousOutstandingPaise,
        remainingOutstandingPaise: balanceSnapshot?.remainingOutstandingPaise,
      };
    }),
  };
}

export async function createRefund(
  input: { paymentId: string; invoiceId?: string; amountPaise: number; reason: string },
  auth: AuthContext,
) {
  if (auth.role === 'CUSTOMER') throw denied();
  permission(auth, 'refunds:request');
  const payment = await PaymentModel.findOne({ _id: input.paymentId, status: 'SUCCEEDED' });
  if (!payment) throw notFound();
  if (payment.method === 'RAZORPAY_SANDBOX')
    throw new AuthError(
      409,
      'GATEWAY_REFUND_NOT_AVAILABLE',
      'This historical payment method is not supported by the current refund workflow.',
    );
  await accessibleCustomer(String(payment.customerId), auth, 'refunds:request');
  return inTransaction(async (session) => {
    const lockedPayment = await PaymentModel.findOneAndUpdate(
      {
        _id: payment._id,
        status: 'SUCCEEDED',
        $expr: {
          $lte: [
            { $add: [{ $ifNull: ['$refundReservedPaise', 0] }, input.amountPaise] },
            '$amountPaise',
          ],
        },
      },
      { $inc: { refundReservedPaise: input.amountPaise } },
      { returnDocument: 'after', session },
    );
    if (!lockedPayment)
      throw new AuthError(409, 'REFUND_EXCEEDS_PAYMENT', 'Refund exceeds the available payment.');
    const allocations = await PaymentAllocationModel.find({ paymentId: payment._id })
      .select('+refundReservedPaise')
      .session(session)
      .lean();
    if (input.invoiceId) {
      const invoiceId = new Types.ObjectId(input.invoiceId);
      const ownAllocation = allocations.find((row) => String(row.invoiceId) === input.invoiceId);
      if (!ownAllocation)
        throw new AuthError(
          400,
          'INVALID_REFUND_INVOICE',
          'The selected invoice is not allocated to this payment.',
        );
      if (
        !canReserveAllocationRefund(
          ownAllocation.amountPaise,
          ownAllocation.refundReservedPaise ?? 0,
          input.amountPaise,
        )
      )
        throw new AuthError(
          409,
          'REFUND_EXCEEDS_ALLOCATION',
          'Refund exceeds this payment’s remaining allocation to the invoice.',
        );
      const reservedAllocation = await PaymentAllocationModel.updateOne(
        {
          _id: ownAllocation._id,
          $expr: {
            $lte: [
              {
                $add: [{ $ifNull: ['$refundReservedPaise', 0] }, input.amountPaise],
              },
              '$amountPaise',
            ],
          },
        },
        { $inc: { refundReservedPaise: input.amountPaise } },
        { session },
      );
      if (!reservedAllocation.modifiedCount)
        throw new AuthError(
          409,
          'REFUND_EXCEEDS_ALLOCATION',
          'Refund exceeds this payment’s remaining allocation to the invoice.',
        );
      const allAllocated = await PaymentAllocationModel.aggregate([
        { $match: { invoiceId } },
        {
          $lookup: {
            from: 'payments',
            localField: 'paymentId',
            foreignField: '_id',
            as: 'payment',
          },
        },
        { $unwind: '$payment' },
        { $match: { 'payment.status': 'SUCCEEDED' } },
        { $group: { _id: null, total: { $sum: '$amountPaise' } } },
      ]).session(session);
      const invoice = await InvoiceModel.findOneAndUpdate(
        {
          _id: invoiceId,
          customerId: payment.customerId,
          $expr: {
            $lte: [
              { $add: [{ $ifNull: ['$refundReservedPaise', 0] }, input.amountPaise] },
              Number(allAllocated[0]?.total ?? 0),
            ],
          },
        },
        { $inc: { refundReservedPaise: input.amountPaise } },
        { returnDocument: 'after', session },
      );
      if (!invoice)
        throw new AuthError(
          409,
          'REFUND_EXCEEDS_ALLOCATION',
          'Refund exceeds the invoice allocation remaining.',
        );
    } else if (allocations.length) {
      throw new AuthError(
        400,
        'REFUND_INVOICE_REQUIRED',
        'Choose an invoice to associate with the refund.',
      );
    }
    const [refund] = await RefundModel.create(
      [{ ...input, status: 'PENDING_APPROVAL', requestedByUserId: auth.userId }],
      { session },
    );
    await AuditLogModel.create(
      [
        {
          actorUserId: auth.userId,
          action: 'REFUND_REQUESTED',
          entityType: 'Refund',
          entityId: refund._id,
          metadata: { paymentId: payment.id, amountPaise: refund.amountPaise },
        },
      ],
      { session },
    );
    return refund;
  });
}

export async function listRefunds(auth: AuthContext) {
  if (auth.role !== 'ADMIN') throw denied();
  permission(auth, 'finance:read');
  return RefundModel.find().sort({ createdAt: -1 }).limit(200).lean();
}

export async function decideRefund(refundId: string, approve: boolean, auth: AuthContext) {
  if (auth.role !== 'ADMIN') throw denied();
  return inTransaction(async (session) => {
    const refund = await RefundModel.findOneAndUpdate(
      { _id: refundId, status: 'PENDING_APPROVAL' },
      {
        $set: {
          status: approve ? 'PROCESSED' : 'REJECTED',
          ...(approve ? { approvedByUserId: new Types.ObjectId(auth.userId) } : {}),
        },
      },
      { returnDocument: 'after', session },
    );
    if (!refund) throw notFound();
    if (!approve) {
      await PaymentModel.updateOne(
        { _id: refund.paymentId },
        [
          {
            $set: {
              refundReservedPaise: {
                $max: [
                  0,
                  {
                    $subtract: [{ $ifNull: ['$refundReservedPaise', 0] }, refund.amountPaise],
                  },
                ],
              },
            },
          },
        ],
        { session },
      );
      if (refund.invoiceId)
        await InvoiceModel.updateOne(
          { _id: refund.invoiceId },
          [
            {
              $set: {
                refundReservedPaise: {
                  $max: [
                    0,
                    {
                      $subtract: [{ $ifNull: ['$refundReservedPaise', 0] }, refund.amountPaise],
                    },
                  ],
                },
              },
            },
          ],
          { session },
        );
      if (refund.invoiceId)
        await PaymentAllocationModel.updateOne(
          { paymentId: refund.paymentId, invoiceId: refund.invoiceId },
          [
            {
              $set: {
                refundReservedPaise: {
                  $max: [
                    0,
                    {
                      $subtract: [{ $ifNull: ['$refundReservedPaise', 0] }, refund.amountPaise],
                    },
                  ],
                },
              },
            },
          ],
          { session },
        );
    } else if (refund.invoiceId) await recomputeInvoice(refund.invoiceId, session);
    await AuditLogModel.create(
      [
        {
          actorUserId: auth.userId,
          action: approve ? 'REFUND_PROCESSED' : 'REFUND_REJECTED',
          entityType: 'Refund',
          entityId: refund._id,
          metadata: { amountPaise: refund.amountPaise },
        },
      ],
      { session },
    );
    return refund;
  });
}

export async function ledger(auth: AuthContext, customerId: string) {
  await accessibleCustomer(customerId, auth);
  const [invoices, payments, refunds] = await Promise.all([
    InvoiceModel.find({ customerId, status: { $nin: ['DRAFT', 'VOID'] } })
      .sort({ issuedAt: 1 })
      .lean(),
    PaymentModel.find({ customerId }).sort({ createdAt: 1 }).lean(),
    RefundModel.find({ status: 'PROCESSED' })
      .populate({ path: 'paymentId', match: { customerId } })
      .sort({ createdAt: 1 })
      .lean(),
  ]);
  const invoiceIds = invoices.map((i) => i._id);
  const amounts = await amountByInvoice(customerId, invoiceIds);
  const invoiceRows = invoices.map((invoice) => ({
    ...invoice,
    paidPaise: Math.max(0, amounts.get(String(invoice._id)) ?? 0),
    outstandingPaise: calculateOutstanding(invoice.totalPaise, [
      amounts.get(String(invoice._id)) ?? 0,
    ]),
  }));
  const received = payments
    .filter((p) => p.status === 'SUCCEEDED')
    .reduce((sum, p) => sum + BigInt(p.amountPaise), 0n);
  const refunded = refunds
    .filter((r) => r.paymentId)
    .reduce((sum, r) => sum + BigInt(r.amountPaise), 0n);
  const allocated = [...amounts.values()].reduce((sum, p) => sum + BigInt(Math.max(0, p)), 0n);
  const invoiced = invoices.reduce((sum, i) => sum + BigInt(i.totalPaise), 0n);
  return {
    customerId,
    invoices: invoiceRows,
    payments,
    refunds: refunds.filter((r) => r.paymentId),
    summary: {
      invoicedPaise: Number(invoiced),
      receivedPaise: Number(received),
      refundedPaise: Number(refunded),
      ...invoices.reduce((summary, invoice) => {
        const collected = collectionComponents(invoice, 0, Math.max(0, amounts.get(String(invoice._id)) ?? 0)).installationPaise;
        const billed = invoice.lines.reduce((sum, line) => sum + (line.chargeType === 'INSTALLATION_CHARGE' ? line.lineTotalPaise : 0), 0);
        return {
          installationCollectedPaise: summary.installationCollectedPaise + collected,
          installationOutstandingPaise: summary.installationOutstandingPaise + billed - collected,
        };
      }, { installationCollectedPaise: 0, installationOutstandingPaise: 0 }),
      allocatedPaise: Number(allocated),
      outstandingPaise: Math.max(0, Number(invoiced - allocated)),
      advancePaise: Math.max(0, Number(received - refunded - allocated)),
      currency: 'INR' as const,
    },
  };
}

export async function setTaxConfiguration(
  input: { name: string; rateBps: number; mode: 'EXCLUSIVE' | 'INCLUSIVE'; active: boolean },
  auth: AuthContext,
) {
  if (auth.role !== 'ADMIN') throw denied();
  const tax = await TaxConfigurationModel.create(input);
  await AuditLogModel.create({
    actorUserId: auth.userId,
    action: 'TAX_CONFIGURATION_CREATED',
    entityType: 'TaxConfiguration',
    entityId: tax._id,
    metadata: { name: tax.name, rateBps: tax.rateBps, mode: tax.mode },
  });
  return tax;
}

export async function listTaxConfigurations(auth: AuthContext) {
  if (auth.role === 'CUSTOMER') throw denied();
  if (
    auth.role === 'EMPLOYEE' &&
    !auth.permissions.includes('finance:read') &&
    !auth.permissions.includes('invoices:create')
  )
    throw denied();
  return TaxConfigurationModel.find({ active: true }).sort({ updatedAt: -1 }).lean();
}

export async function runOverdueInvoiceJob(now = new Date()) {
  const dueInvoices = await InvoiceModel.find({
    status: { $in: ['ISSUED', 'PARTIALLY_PAID'] },
    dueAt: { $lt: now },
  })
    .select('_id customerId invoiceNumber dueAt')
    .lean();
  let updated = 0;
  for (const invoice of dueInvoices) {
    const result = await InvoiceModel.updateOne(
      { _id: invoice._id, status: { $in: ['ISSUED', 'PARTIALLY_PAID'] }, dueAt: { $lt: now } },
      { $set: { status: 'OVERDUE' } },
    );
    if (!result.modifiedCount) continue;
    updated += 1;
    await enqueueForCustomer({
      customerId: invoice.customerId,
      type: 'PAYMENT_OVERDUE',
      message: `Invoice ${invoice.invoiceNumber} was due on ${new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(invoice.dueAt)} and has an outstanding balance.`,
      entityType: 'Invoice',
      entityId: invoice._id,
      deduplicationKey: `payment-overdue:${invoice._id}`,
    });
  }
  return updated;
}
