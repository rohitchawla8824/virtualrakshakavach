import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';
import { finishCustomerInvoice } from '../src/modules/finance/customer-invoice-footer.js';
import { customerInvoiceTerms, invoiceBusiness } from '../src/modules/finance/customer-invoice-terms.js';
import mongoose from 'mongoose';
import { app } from '../src/app.js';
import {
  InvoiceCounterModel,
  InvoiceModel,
  PaymentAllocationModel,
  PaymentModel,
  PaymentSubmissionModel,
  RefundModel,
  SubscriptionStatementModel,
  TaxConfigurationModel,
} from '../src/modules/finance/finance.model.js';
import { CustomerModel, UserModel } from '../src/modules/identity/identity.model.js';
import { ProductModel } from '../src/modules/catalogue/catalogue.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import { SubscriptionModel } from '../src/modules/subscriptions/subscription.model.js';
import {
  allocateFifo,
  calculateInvoiceLines,
  canReserveAllocationRefund,
  calculateInvoiceTotals,
  calculateOutstanding,
  collectionComponents,
  planPaymentAllocation,
} from '../src/modules/finance/finance.calculations.js';
import { paymentFingerprint } from '../src/modules/finance/finance.service.js';
import {
  createInvoice,
  getInvoice,
  getInvoiceSettlement,
  getPaymentReceipt,
  issueInvoice,
  listInvoices,
  listPayments,
  recordPayment,
  reissueSubscriptionInvoice,
  voidInvoice,
} from '../src/modules/finance/finance.service.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { paymentReceiptPdf, textPdf } from '../src/modules/finance/finance.pdf.js';
import { invoicePdf } from '../src/modules/finance/invoice.pdf.js';
import {
  recordPaymentSchema,
  createInvoiceSchema,
} from '../src/modules/finance/finance.schemas.js';

const open = [{ invoiceId: 'a', outstandingPaise: 10_000 }];
const employeeWithoutFinance: AuthContext = {
  userId: '665f00000000000000000010',
  employeeId: '665f00000000000000000011',
  sessionId: 'finance-portal-test',
  role: 'EMPLOYEE',
  permissions: [],
};
const customerProfileId = '665f00000000000000000031';
const customerSession: AuthContext = {
  userId: '665f00000000000000000030',
  customerId: customerProfileId,
  sessionId: 'customer-finance-test',
  role: 'CUSTOMER',
  permissions: [],
};
function queryChain(value: unknown) {
  const query = {
    sort: vi.fn(() => query),
    skip: vi.fn(() => query),
    limit: vi.fn(() => query),
    lean: vi.fn().mockResolvedValue(value),
  };
  return query;
}
describe('financial calculations and safeguards', () => {
  it.each([
    [0, 700000, 300000, 400000],
    [0, 300000, 300000, 0],
    [250000, 150000, 50000, 100000],
    [300000, 400000, 0, 400000],
  ])('allocates installation only after the subscription line (%i already paid, %i received)', (prior, amount, subscription, installation) => {
    const invoice = {
      subscriptionId: 'synthetic',
      lines: [{ lineTotalPaise: 300000 }, { lineTotalPaise: 400000, chargeType: 'INSTALLATION_CHARGE' }],
    };
    expect(collectionComponents(invoice, prior, amount)).toEqual({
      subscriptionPaise: subscription, installationPaise: installation,
    });
  });

  it.each([
    ['ALL', { $in: ['ISSUED', 'OVERDUE', 'PARTIALLY_PAID', 'PAID', 'DRAFT'] }],
    ['PAID', 'PAID'],
    ['UNPAID', { $in: ['ISSUED', 'OVERDUE', 'PARTIALLY_PAID'] }],
    ['VOID', 'VOID'],
  ] as const)('uses the same invoice scope for rows and counts for %s', async (tab, status) => {
    const admin: AuthContext = { ...employeeWithoutFinance, role: 'ADMIN' };
    const rows = queryChain([]);
    const find = vi.spyOn(InvoiceModel, 'find').mockReturnValue(rows as never);
    const count = vi.spyOn(InvoiceModel, 'countDocuments').mockResolvedValue(21);
    const result = await listInvoices(admin, { page: 2, limit: 20, tab });
    expect(find).toHaveBeenCalledWith({ status });
    expect(count).toHaveBeenCalledWith({ status });
    expect(rows.skip).toHaveBeenCalledWith(20);
    expect(result.pagination.pages).toBe(2);
  });

  it('reissues the original installation amount and returns the same replacement on retry', async () => {
    const admin: AuthContext = { ...employeeWithoutFinance, role: 'ADMIN' };
    const customerId = new mongoose.Types.ObjectId();
    const subscription = new SubscriptionModel({ customerId });
    const original = new InvoiceModel({
      customerId,
      subscriptionId: subscription._id,
      sourceKey: 'subscription:original:initial',
      status: 'VOID',
      totalPaise: 700000,
      dueAt: new Date('2026-12-21'),
      cancellationReason: 'Synthetic correction',
      lines: [
        { nameSnapshot: 'Monthly Plan', quantity: 1, unitPricePaise: 300000, lineTotalPaise: 300000 },
        { nameSnapshot: 'Installation Charges', chargeType: 'INSTALLATION_CHARGE', quantity: 1, unitPricePaise: 400000, lineTotalPaise: 400000 },
      ],
    });
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<unknown>) => callback()),
      endSession: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as never);
    const lean = (value: unknown) => ({ session: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue(value) }) as never;
    const result = (value: unknown) => ({ session: vi.fn().mockResolvedValue(value) }) as never;
    vi.spyOn(InvoiceModel, 'findById').mockReturnValue(lean(original.toObject()));
    const existing = vi.spyOn(InvoiceModel, 'findOne').mockReturnValueOnce(result(null));
    vi.spyOn(SubscriptionModel, 'findOne').mockReturnValue(result(subscription));
    vi.spyOn(subscription, 'save').mockResolvedValue(subscription);
    vi.spyOn(CustomerModel, 'exists').mockReturnValue(result({ _id: customerId }));
    vi.spyOn(InvoiceModel, 'exists').mockReturnValue(result(null));
    const create = vi.spyOn(InvoiceModel, 'create')
      .mockImplementation((async (data: object[]) => [new InvoiceModel(data[0])]) as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    const replacement = await reissueSubscriptionInvoice(original.id, admin);
    expect(replacement).toMatchObject({ status: 'ISSUED', totalPaise: 700000, installationChargeCustomerId: customerId });
    expect(replacement.lines[1].lineTotalPaise).toBe(400000);
    expect(replacement.cancellationReason).toBeUndefined();
    expect(original.status).toBe('VOID');
    expect(String(subscription.invoiceId)).toBe(replacement.id);
    existing.mockReturnValueOnce(result(replacement));
    expect(await reissueSubscriptionInvoice(original.id, admin)).toBe(replacement);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('rejects void requests from employees with invoice creation permission and from customers', async () => {
    const id = '665f00000000000000000010';
    await expect(voidInvoice(id, 'Synthetic reason', {
      ...employeeWithoutFinance, permissions: ['invoices:create'],
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(voidInvoice(id, 'Synthetic reason', customerSession)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(listInvoices(customerSession, { page: 1, limit: 20, tab: 'VOID' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it.each([
    { hasPayment: false, pending: false, linked: true, errorCode: undefined },
    { hasPayment: true, pending: false, linked: true, errorCode: 'INVOICE_HAS_PAYMENTS' },
    { hasPayment: false, pending: true, linked: true, errorCode: 'INVOICE_PAYMENT_PENDING' },
    { hasPayment: false, pending: false, linked: false, errorCode: 'INVOICE_ITEMS_NOT_RESTORABLE' },
  ])('voids only a cancellable source invoice from a subscription statement (%j)', async ({
    hasPayment, pending, linked, errorCode,
  }) => {
    const customerId = new mongoose.Types.ObjectId();
    const subscriptionId = new mongoose.Types.ObjectId();
    const statementId = new mongoose.Types.ObjectId();
    const admin: AuthContext = { ...employeeWithoutFinance, role: 'ADMIN' };
    const source = new InvoiceModel({
      customerId, subscriptionId, invoiceNumber: 'DUE-SYNTHETIC',
      status: 'ISSUED', sourceKey: 'subscription:synthetic:initial',
      lines: [{ nameSnapshot: 'Monthly Plan', quantity: 1, unitPricePaise: 300000, lineTotalPaise: 300000 }],
      totalPaise: 300000,
    });
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<unknown>) => callback()),
      endSession: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as never);
    const customerLookup = vi.spyOn(CustomerModel, 'findOne');
    vi.spyOn(InvoiceModel, 'findById').mockReturnValue({
      select: vi.fn().mockReturnThis(), session: vi.fn().mockResolvedValue(source),
    } as never);
    vi.spyOn(SubscriptionModel, 'exists').mockReturnValue({ session: vi.fn().mockResolvedValue(linked ? { _id: subscriptionId } : null) } as never);
    vi.spyOn(PaymentAllocationModel, 'exists').mockReturnValue({ session: vi.fn().mockResolvedValue(hasPayment ? {} : null) } as never);
    vi.spyOn(SubscriptionStatementModel, 'distinct').mockReturnValue({ session: vi.fn().mockResolvedValue([statementId]) } as never);
    const submission = vi.spyOn(PaymentSubmissionModel, 'exists').mockReturnValue({ session: vi.fn().mockResolvedValue(pending ? {} : null) } as never);
    const save = vi.spyOn(source, 'save').mockResolvedValue(source);
    const stock = vi.spyOn(ProductModel, 'updateOne');
    const audit = vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    vi.spyOn(UserModel, 'findById').mockReturnValue({ select: vi.fn().mockReturnThis(), session: vi.fn().mockReturnThis(), lean: vi.fn().mockResolvedValue({ email: 'admin@example.test' }) } as never);
    const cancel = voidInvoice(String(source._id), 'Synthetic cancellation', admin);
    if (errorCode) {
      await expect(cancel).rejects.toMatchObject({ code: errorCode });
      expect(save).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    } else {
      await expect(cancel).resolves.toMatchObject({ status: 'VOID', totalPaise: 300000, subscriptionId });
      expect(save).toHaveBeenCalledWith({ session });
      expect(customerLookup).not.toHaveBeenCalled();
      expect(audit).toHaveBeenCalledWith([expect.objectContaining({
        action: 'INVOICE_VOIDED', entityId: source._id, metadata: {
          invoiceNumber: 'DUE-SYNTHETIC', reason: 'Synthetic cancellation',
        },
      })], { session });
    }
    if (pending) expect(submission).toHaveBeenCalledWith({
      customerId, status: 'PENDING_VERIFICATION',
      $or: [{ invoiceId: source._id }, { subscriptionStatementId: { $in: [statementId] } }],
    });
    expect(stock).not.toHaveBeenCalled();
  });
  it.each([
    { approved: true, refund: 0, expected: true },
    { approved: false, refund: 0, expected: false },
    { approved: true, refund: 100, expected: false },
  ])('requires a matching approved ledger settlement before printing a stamp (%j)', async ({
    approved, refund, expected,
  }) => {
    const invoiceId = new mongoose.Types.ObjectId();
    const customerId = new mongoose.Types.ObjectId();
    const paymentId = new mongoose.Types.ObjectId();
    const submissionId = new mongoose.Types.ObjectId();
    const verifierId = new mongoose.Types.ObjectId();
    const date = new Date('2026-12-01T10:00:00Z');
    const query = (result: unknown) => ({
      select: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(result),
    }) as never;
    vi.spyOn(PaymentAllocationModel, 'find').mockReturnValue(query([{ paymentId, amountPaise: 1000 }]));
    vi.spyOn(RefundModel, 'find').mockReturnValue(query(refund ? [{ paymentId, amountPaise: refund }] : []));
    vi.spyOn(PaymentModel, 'find').mockReturnValue(query([
      { _id: paymentId, submissionId, method: 'UPI', reference: 'SYNTHETIC-UTR', receivedAt: date },
    ]));
    const findApproval = vi.spyOn(PaymentSubmissionModel, 'findOne').mockReturnValue(
      query(approved ? { verifiedByUserId: verifierId, verifiedAt: date } : null),
    );
    vi.spyOn(UserModel, 'findById').mockReturnValue(query({ role: 'ADMIN' }));

    const settlement = await getInvoiceSettlement({
      _id: invoiceId,
      customerId,
      paymentStatus: 'PAID',
      paidPaise: 1000,
    });
    if (refund === 0) {
      expect(findApproval).toHaveBeenCalledWith({
        _id: submissionId, customerId, invoiceId, paymentId, status: 'APPROVED',
      });
    }
    if (expected) expect(settlement).toMatchObject({ reference: 'SYNTHETIC-UTR', verifier: 'ADMIN' });
    else expect(settlement).toBeUndefined();
  });

  it('uses the customer shop address by default in the immutable invoice snapshot', async () => {
    const customerId = '665f00000000000000000021';
    const productId = '665f00000000000000000022';
    const customerSnapshot = {
      displayName: 'Synthetic Customer',
      shopName: 'Synthetic Shop',
      shopAddress: '12 Sample Road',
      email: 'customer@example.test',
      phone: '9000000000',
    };
    const accessQuery = {
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({ _id: customerId }),
    };
    const customerQuery = {
      select: vi.fn().mockReturnThis(),
      session: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(customerSnapshot),
    };
    vi.spyOn(CustomerModel, 'findOne')
      .mockReturnValueOnce(accessQuery as never)
      .mockReturnValueOnce(customerQuery as never);
    const product = {
      _id: new mongoose.Types.ObjectId(productId),
      name: 'Synthetic Service',
      description: 'Test service',
      kind: 'SERVICE',
      sellingPricePaise: 1_000,
    };
    vi.spyOn(ProductModel, 'find').mockReturnValue({
      session: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([product]),
    } as never);
    vi.spyOn(TaxConfigurationModel, 'find').mockReturnValue({
      session: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    } as never);
    vi.spyOn(InvoiceModel, 'exists').mockReturnValue({
      session: vi.fn().mockResolvedValue(null),
    } as never);
    vi.spyOn(InvoiceCounterModel, 'updateOne').mockResolvedValue({} as never);
    vi.spyOn(InvoiceCounterModel, 'findOneAndUpdate').mockResolvedValue({ value: 1 } as never);
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<unknown>) => callback()),
      endSession: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as never);
    const invoice = { _id: '665f00000000000000000023' };
    const createInvoiceRecord = vi
      .spyOn(InvoiceModel, 'create')
      .mockResolvedValue([invoice] as never);
    vi.spyOn(AuditLogModel, 'create').mockResolvedValue([] as never);
    const admin: AuthContext = {
      userId: '665f00000000000000000024',
      sessionId: 'invoice-shop-snapshot-test',
      role: 'ADMIN',
      permissions: [],
    };

    await createInvoice(
      {
        customerId,
        dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        lines: [{ productId, quantity: 1 }],
        installationChargePaise: 0,
        discountPaise: 0,
        action: 'DRAFT',
      },
      admin,
    );

    expect(createInvoiceRecord).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          customerSnapshot: expect.objectContaining({
            displayName: 'SYNTHETIC CUSTOMER',
            shopName: 'Synthetic Shop',
            address: '12 Sample Road',
          }),
          invoiceBusiness: expect.objectContaining({ gstin: '08HZXPS3852M1Z1' }),
        }),
      ],
      { session },
    );
    expect(createInvoiceRecord).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          lines: expect.arrayContaining([
            expect.objectContaining({
              chargeType: 'INSTALLATION_CHARGE',
              nameSnapshot: 'Installation Charge',
              unitPricePaise: 0,
              lineTotalPaise: 0,
            }),
          ]),
        }),
      ],
      { session },
    );
  });
  it('prevents issuing a second installation charge invoice for a customer', async () => {
    const invoiceId = new mongoose.Types.ObjectId('665f00000000000000000023');
    const customerId = new mongoose.Types.ObjectId(customerProfileId);
    const invoice = {
      _id: invoiceId,
      customerId,
      status: 'DRAFT',
      issuedAt: new Date('2026-12-01T00:00:00.000Z'),
      dueAt: new Date('2026-12-10T00:00:00.000Z'),
      lines: [{ chargeType: 'INSTALLATION_CHARGE' }],
      save: vi.fn(),
    };
    vi.spyOn(InvoiceModel, 'findById').mockReturnValue({
      session: vi.fn().mockResolvedValue(invoice),
    } as never);
    vi.spyOn(InvoiceModel, 'exists').mockReturnValue({
      session: vi.fn().mockResolvedValue({ _id: 'already-billed' }),
    } as never);
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: customerId }),
      }),
    } as never);
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<unknown>) => callback()),
      endSession: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(session as never);
    const admin: AuthContext = {
      userId: '665f00000000000000000024',
      sessionId: 'duplicate-installation-charge-test',
      role: 'ADMIN',
      permissions: [],
    };

    await expect(issueInvoice(String(invoiceId), admin)).rejects.toMatchObject({
      statusCode: 409,
      code: 'INSTALLATION_CHARGE_ALREADY_INVOICED',
    });
    expect(invoice.save).not.toHaveBeenCalled();
  });
  it('allocates a full invoice payment exactly', () =>
    expect(planPaymentAllocation('SUCCEEDED', 10_000, open)).toEqual({
      allocations: [{ invoiceId: 'a', amountPaise: 10_000 }],
      advancePaise: 0,
    }));
  it('supports partial payment without rounding', () =>
    expect(planPaymentAllocation('SUCCEEDED', 3_333, open)).toEqual({
      allocations: [{ invoiceId: 'a', amountPaise: 3_333 }],
      advancePaise: 0,
    }));
  it('applies multiple payments to the remaining balance', () => {
    const first = planPaymentAllocation('SUCCEEDED', 4_000, open).allocations[0].amountPaise;
    const next = planPaymentAllocation('SUCCEEDED', 6_000, [
      { invoiceId: 'a', outstandingPaise: calculateOutstanding(10_000, [first]) },
    ]);
    expect(next.allocations[0].amountPaise).toBe(6_000);
    expect(calculateOutstanding(10_000, [first, next.allocations[0].amountPaise])).toBe(0);
  });
  it('calculates item discounts and mixed configurable tax rates with integer paise', () => {
    expect(
      calculateInvoiceLines([
        {
          quantity: 2,
          unitPricePaise: 1_001,
          discountPaise: 1,
          taxRateBps: 1_000,
          taxMode: 'EXCLUSIVE',
        },
        { quantity: 1, unitPricePaise: 1_000 },
      ]),
    ).toMatchObject({
      subtotalPaise: 3_002,
      discountPaise: 1,
      taxablePaise: 3_001,
      taxPaise: 200,
      totalPaise: 3_201,
      lines: [
        { subtotalPaise: 2_002, discountPaise: 1, taxPaise: 200, totalPaise: 2_201 },
        { subtotalPaise: 1_000, taxPaise: 0, totalPaise: 1_000 },
      ],
    });
    expect(() =>
      calculateInvoiceLines([{ quantity: 2, unitPricePaise: Number.MAX_SAFE_INTEGER }]),
    ).toThrow();
  });
  it('keeps excess payment as customer advance', () =>
    expect(allocateFifo(15_000, open)).toEqual({
      allocations: [{ invoiceId: 'a', amountPaise: 10_000 }],
      advancePaise: 5_000,
    }));
  it('records failed payments without allocating money', () =>
    expect(planPaymentAllocation('FAILED', 10_000, open)).toEqual({
      allocations: [],
      advancePaise: 0,
    }));
  it('adds processed refunds back to invoice outstanding', () =>
    expect(calculateOutstanding(10_000, [10_000], [2_500])).toBe(2_500));
  it('limits a refund to the selected payment’s remaining invoice allocation', () => {
    expect(canReserveAllocationRefund(5_000, 1_500, 3_500)).toBe(true);
    expect(canReserveAllocationRefund(5_000, 1_500, 3_501)).toBe(false);
    expect(canReserveAllocationRefund(5_000, 0, 5_001)).toBe(false);
  });
  it.each(['ISSUED', 'VOID'])('renders a one-page subscription invoice with installation and Hindi terms (%s)', async (status) => {
    let top = 0;
    const base = invoicePdf({
      invoiceNumber: 'DUE-SYNTHETIC',
      status,
      paymentStatus: status === 'VOID' ? 'VOID' : 'UNPAID',
      issuedAt: new Date('2026-12-01'),
      dueAt: new Date('2026-12-01'),
      subtotalPaise: 700000,
      discountPaise: 0,
      taxPaise: 0,
      totalPaise: 700000,
      lines: [
        { nameSnapshot: 'Monthly Plan', quantity: 1, unitPricePaise: 300000, lineTotalPaise: 300000 },
        { nameSnapshot: 'Installation Charges', quantity: 1, unitPricePaise: 400000, lineTotalPaise: 400000 },
      ],
    }, undefined, (value) => { top = value; });
    expect(base.toString()).toContain('(Installation Charges)');
    if (status === 'VOID') expect(base.toString()).toContain('(VOID)');
    const output = await finishCustomerInvoice(base, top, customerInvoiceTerms, 'DUE-SYNTHETIC', invoiceBusiness, status === 'VOID');
    const pdf = await PDFDocument.load(output);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getSize()).toEqual({ width: 595, height: 842 });
  });
  it('renders a branded A4 invoice with repeated table headers across pages', () => {
    const pdf = invoicePdf({
      invoiceNumber: 'VRK-202611-000001',
      status: 'ISSUED',
      issuedAt: new Date('2026-11-01T00:00:00.000Z'),
      dueAt: new Date('2026-11-10T00:00:00.000Z'),
      subtotalPaise: 10_000,
      discountPaise: 500,
      taxablePaise: 9_500,
      taxPaise: 0,
      totalPaise: 9_500,
      paidPaise: 2_500,
      outstandingPaise: 7_000,
      paymentStatus: 'PARTIALLY_PAID',
      customerSnapshot: {
        customerNumber: 'VRK-000001',
        displayName: 'Synthetic Invoice Customer',
        shopName: 'Synthetic Safety Shop',
      },
      lines: Array.from({ length: 60 }, (_, index) => ({
        nameSnapshot: index === 0 ? 'Installation Charge' : `Service ${index + 1}`,
        descriptionSnapshot: 'A synthetic item description for invoice pagination testing.',
        quantity: 1,
        unitPricePaise: 1_000,
        lineTotalPaise: 1_000,
      })),
    }).toString();
    expect(pdf).toContain('/MediaBox [0 0 595 842]');
    expect(pdf).toMatch(/\/Count [3-9]/);
    expect(pdf.match(/\(Description\) Tj/g)?.length).toBeGreaterThan(1);
    expect(pdf).toContain('(PAYMENT STATUS: PARTIALLY PAID)');
    expect(pdf).toContain('(Customer ID: VRK-000001)');
    expect(pdf).toContain('(Shop: Synthetic Safety Shop)');
    expect(pdf).toContain('(Installation Charge)');
    expect(pdf).toContain('(Authorized Signature)');
  });
  it('keeps invoice PDFs clearly separate from GST tax invoices', () => {
    const pdf = invoicePdf({
      invoiceNumber: 'VRK-202611-000002',
      status: 'ISSUED',
      issuedAt: new Date('2026-11-01T00:00:00.000Z'),
      dueAt: new Date('2026-11-10T00:00:00.000Z'),
      subtotalPaise: 150_000,
      discountPaise: 0,
      taxPaise: 0,
      totalPaise: 150_000,
      customerSnapshot: { displayName: 'Synthetic Customer' },
      lines: [
        {
          nameSnapshot: 'Service',
          quantity: 1,
          unitPricePaise: 150_000,
          lineTotalPaise: 150_000,
        },
      ],
    }).toString();
    expect(pdf).toContain('(INVOICE)');
    expect(pdf).not.toContain('GST is not configured');
    expect(pdf).toContain('(Amount in words: One Thousand Five Hundred Rupees Only)');
    expect(pdf).not.toContain('(TAX INVOICE)');
  });
  it('creates a separate receipt PDF with verification and historical balance details', () => {
    const pdf = paymentReceiptPdf({
      receiptNumber: 'VRK-RCP-665F00000000000000000040',
      customer: {
        customerNumber: 'VRK-000001',
        displayName: 'Synthetic Customer',
        shopName: 'Synthetic Safety Shop',
        address: '12 Sample Road',
      },
      payment: {
        amountPaise: 2_500,
        method: 'UPI',
        reference: 'TEST-UTR-123',
        receivedAt: new Date('2026-11-01T08:00:00.000Z'),
        status: 'SUCCEEDED',
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date('2026-11-01T08:15:00.000Z'),
        verifiedByName: 'Synthetic Admin',
        verifiedByRole: 'Admin',
      },
      allocations: [
        {
          invoiceNumber: 'VRK-INV-0001',
          amountPaise: 2_500,
          previousOutstandingPaise: 7_000,
          remainingOutstandingPaise: 4_500,
        },
      ],
    }).toString();
    expect(pdf).toContain('(PAYMENT RECEIPT)');
    expect(pdf).toContain('(VRK-INV-0001)');
    expect(pdf).toContain('(Reference: TEST-UTR-123)');
    expect(pdf).toContain('(Verification: VERIFIED)');
    expect(pdf).toContain('(Authorized verification)');
    expect(pdf).toContain('/MediaBox [0 0 595 842]');
    expect(pdf).not.toContain('(Not captured)');
  });
  it('does not provide a receipt for a payment that is not successful', async () => {
    const paymentId = '665f00000000000000000040';
    const paymentQuery = {
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        _id: new mongoose.Types.ObjectId(paymentId),
        customerId: new mongoose.Types.ObjectId(customerProfileId),
        status: 'PENDING',
        method: 'UPI',
      }),
    };
    vi.spyOn(PaymentModel, 'findById').mockReturnValue(paymentQuery as never);
    vi.spyOn(CustomerModel, 'findOne').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: customerProfileId }),
      }),
    } as never);
    await expect(getPaymentReceipt(paymentId, customerSession)).rejects.toMatchObject({
      statusCode: 409,
      code: 'PAYMENT_RECEIPT_NOT_AVAILABLE',
    });
  });
  it('rejects over-allocation and invalid duplicate invoice allocations', () => {
    expect(() =>
      planPaymentAllocation('SUCCEEDED', 9_000, open, [{ invoiceId: 'a', amountPaise: 10_000 }]),
    ).toThrow();
    expect(() =>
      planPaymentAllocation('SUCCEEDED', 10_000, open, [
        { invoiceId: 'a', amountPaise: 1 },
        { invoiceId: 'a', amountPaise: 1 },
      ]),
    ).toThrow();
  });
  it('calculates exclusive and inclusive configured tax with integer paise', () => {
    expect(calculateInvoiceTotals(10_000, 500, 1_800, 'EXCLUSIVE')).toEqual({
      subtotalPaise: 10_000,
      discountPaise: 500,
      taxPaise: 1_710,
      totalPaise: 11_210,
    });
    expect(calculateInvoiceTotals(10_000, 0, 1_800, 'INCLUSIVE')).toEqual({
      subtotalPaise: 10_000,
      discountPaise: 0,
      taxPaise: 1_525,
      totalPaise: 10_000,
    });
  });
  it('rejects discounts beyond subtotal and non-integer prices', () => {
    expect(() => calculateInvoiceTotals(100, 101)).toThrow();
    expect(() => calculateInvoiceTotals(12.5, 0)).toThrow();
  });
  it('requires idempotency keys and server product references for invoices', () => {
    expect(
      recordPaymentSchema.safeParse({
        customerId: '665f00000000000000000001',
        amountPaise: 1,
        method: 'UPI',
        idempotencyKey: 'unique-key-123',
      }).success,
    ).toBe(false);
    expect(
      recordPaymentSchema.safeParse({
        customerId: '665f00000000000000000001',
        amountPaise: 1.5,
        method: 'CASH',
        idempotencyKey: 'unique-key-123',
      }).success,
    ).toBe(false);
    expect(
      createInvoiceSchema.safeParse({
        customerId: '665f00000000000000000001',
        dueAt: '2025-01-01T00:00:00Z',
        lines: [{ productId: '665f00000000000000000002', quantity: 1 }],
        discountPaise: 0,
        unitPricePaise: 1,
      }).success,
    ).toBe(false);
    expect(
      createInvoiceSchema.safeParse({
        customerId: '665f00000000000000000001',
        dueAt: '2025-01-01T00:00:00Z',
        issuedAt: '2024-12-31T00:00:00Z',
        lines: [
          {
            productId: '665f00000000000000000002',
            quantity: 1,
            unitPricePaise: 10_000,
            discountPaise: 200,
          },
        ],
        installationChargePaise: 0,
        action: 'DRAFT',
      }).success,
    ).toBe(true);
    expect(
      createInvoiceSchema.safeParse({
        customerId: '665f00000000000000000001',
        dueAt: '2025-01-01T00:00:00Z',
        lines: [{ productId: '665f00000000000000000002', quantity: 1 }],
        installationChargePaise: -1,
      }).success,
    ).toBe(false);
  });
  it('fingerprints retries consistently and detects changed duplicate request data', () => {
    const input = {
      customerId: 'c',
      amountPaise: 100,
      method: 'CASH',
      idempotencyKey: 'abc-key-123',
    };
    expect(paymentFingerprint(input)).toBe(paymentFingerprint(input));
    expect(paymentFingerprint(input)).not.toBe(paymentFingerprint({ ...input, amountPaise: 101 }));
    const keys = PaymentModel.schema.indexes().find(([fields]) => 'idempotencyKey' in fields);
    expect(keys?.[1].unique).toBe(true);
  });
  it('escapes PDF text and paginates long invoice and receipt documents', () => {
    const pdf = textPdf([
      'Safe (description) \\ line',
      ...Array.from({ length: 49 }, (_, i) => `line ${i}`),
    ]).toString();
    expect(pdf).toContain('/Count 2');
    expect(pdf).toContain('Safe \\(description\\) \\\\ line');
  });
  it('keeps invoice line amounts as immutable snapshots and requires authentication', async () => {
    const lines = InvoiceModel.schema.path('lines') as {
      schema: { path: (key: string) => unknown };
    };
    const customerSnapshot = InvoiceModel.schema.path('customerSnapshot') as {
      schema: { path: (key: string) => unknown };
    };
    expect(lines.schema.path('nameSnapshot')).toBeDefined();
    expect(lines.schema.path('unitPricePaise')).toBeDefined();
    expect(lines.schema.path('chargeType')).toBeDefined();
    expect(customerSnapshot.schema.path('shopName')).toBeDefined();
    expect(
      InvoiceModel.schema
        .indexes()
        .find(([fields]) => 'installationChargeCustomerId' in fields)?.[1],
    ).toMatchObject({
      unique: true,
      sparse: true,
      name: 'invoices_installation_charge_customer_unique',
    });
    const response = await request(app).get('/api/v1/invoices');
    expect(response.status).toBe(401);
  });

  it('denies employee finance history and payment recording without explicit permissions', async () => {
    const invoiceFind = vi.spyOn(InvoiceModel, 'find');
    const invoiceFindById = vi.spyOn(InvoiceModel, 'findById');
    const paymentCreate = vi.spyOn(PaymentModel, 'create');
    await expect(
      listInvoices(employeeWithoutFinance, { page: 1, limit: 20 }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    await expect(
      recordPayment(
        {
          customerId: '665f00000000000000000012',
          amountPaise: 100,
          method: 'CASH',
          status: 'SUCCEEDED',
          idempotencyKey: 'employee-portal-payment-1',
        },
        employeeWithoutFinance,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    await expect(
      createInvoice(
        {
          customerId: '665f00000000000000000012',
          dueAt: '2026-11-28T00:00:00.000Z',
          lines: [{ productId: '665f00000000000000000013', quantity: 1 }],
          discountPaise: 0,
        },
        employeeWithoutFinance,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    await expect(issueInvoice('not-an-id', employeeWithoutFinance)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    await expect(
      voidInvoice('not-an-id', 'Not authorized', employeeWithoutFinance),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(invoiceFind).not.toHaveBeenCalled();
    expect(invoiceFindById).not.toHaveBeenCalled();
    expect(paymentCreate).not.toHaveBeenCalled();
    invoiceFind.mockRestore();
    invoiceFindById.mockRestore();
    paymentCreate.mockRestore();
  });

  it('scopes customer invoice and payment lists to the authenticated customer', async () => {
    const invoiceFind = vi.spyOn(InvoiceModel, 'find').mockReturnValue(queryChain([]) as never);
    vi.spyOn(InvoiceModel, 'countDocuments').mockResolvedValue(0);
    const paymentFind = vi.spyOn(PaymentModel, 'find').mockReturnValue(queryChain([]) as never);
    vi.spyOn(PaymentModel, 'countDocuments').mockResolvedValue(0);

    await listInvoices(customerSession, {
      page: 1,
      limit: 20,
      customerId: '665f00000000000000000099',
    });
    await listPayments(customerSession, {
      page: 1,
      limit: 20,
      customerId: '665f00000000000000000099',
    });

    expect(invoiceFind).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: customerSession.customerId,
        status: { $nin: ['DRAFT', 'VOID'] },
      }),
    );
    expect(paymentFind).toHaveBeenCalledWith({ customerId: customerSession.customerId });
  });

  it('does not resolve another customer invoice by changing its URL identifier', async () => {
    const invoiceId = '665f00000000000000000032';
    const invoiceFind = vi.spyOn(InvoiceModel, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: invoiceId,
        customerId: '665f00000000000000000099',
        status: 'ISSUED',
      }),
    } as never);
    const customerFind = vi.spyOn(CustomerModel, 'findOne');

    await expect(getInvoice(invoiceId, customerSession)).rejects.toMatchObject({
      statusCode: 404,
      code: 'FINANCIAL_RECORD_NOT_FOUND',
    });
    expect(invoiceFind).toHaveBeenCalledWith(invoiceId);
    expect(customerFind).not.toHaveBeenCalled();
  });

  it('denies customer invoice creation and payment recording', async () => {
    await expect(
      createInvoice(
        {
          customerId: customerProfileId,
          dueAt: '2026-12-10T00:00:00.000Z',
          lines: [{ productId: '665f00000000000000000033', quantity: 1 }],
          discountPaise: 0,
          action: 'DRAFT',
        },
        customerSession,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    await expect(
      recordPayment(
        {
          customerId: customerProfileId,
          amountPaise: 100,
          method: 'CASH',
          status: 'SUCCEEDED',
          idempotencyKey: 'customer-cannot-record',
        },
        customerSession,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });
});
