import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { app } from '../src/app.js';
import {
  InvoiceCounterModel,
  InvoiceModel,
  PaymentModel,
  TaxConfigurationModel,
} from '../src/modules/finance/finance.model.js';
import { CustomerModel } from '../src/modules/identity/identity.model.js';
import { ProductModel } from '../src/modules/catalogue/catalogue.model.js';
import { AuditLogModel } from '../src/modules/operations/operations.model.js';
import {
  allocateFifo,
  calculateInvoiceLines,
  canReserveAllocationRefund,
  calculateInvoiceTotals,
  calculateOutstanding,
  planPaymentAllocation,
} from '../src/modules/finance/finance.calculations.js';
import { paymentFingerprint } from '../src/modules/finance/finance.service.js';
import {
  createInvoice,
  getInvoice,
  issueInvoice,
  listInvoices,
  listPayments,
  recordPayment,
  voidInvoice,
} from '../src/modules/finance/finance.service.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { textPdf } from '../src/modules/finance/finance.pdf.js';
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
        dueAt: '2026-12-10T00:00:00.000Z',
        lines: [{ productId, quantity: 1 }],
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
        }),
      ],
      { session },
    );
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
        nameSnapshot: `Service ${index + 1}`,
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
    expect(pdf).toContain('(Authorized signature)');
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
        action: 'DRAFT',
      }).success,
    ).toBe(true);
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
    expect(customerSnapshot.schema.path('shopName')).toBeDefined();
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
        status: { $ne: 'DRAFT' },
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
