import { Types } from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSubscriptionStatement, statementId, type StatementSource,
} from '../src/modules/finance/subscription-statement.js';
import { InvoiceModel, PaymentAllocationModel, RefundModel, SubscriptionStatementModel } from '../src/modules/finance/finance.model.js';
import { invoicePdf } from '../src/modules/finance/invoice.pdf.js';
import { getSubscriptionStatement, listInvoices } from '../src/modules/finance/finance.service.js';
import { CustomerModel } from '../src/modules/identity/identity.model.js';
import { SubscriptionModel } from '../src/modules/subscriptions/subscription.model.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';

const customerId = new Types.ObjectId();
const input = [
  { start: '2028-01-01', end: '2028-01-31', cameras: 1, taxable: 300000, gst: 0 },
  { start: '2028-02-01', end: '2028-02-29', cameras: 2, taxable: 600000, gst: 108000 },
  { start: '2028-03-01', end: '2028-03-31', cameras: 3, taxable: 800000, gst: 144000 },
];
const invoices: StatementSource[] = input.map((item, index) => new InvoiceModel({
  customerId, invoiceNumber: `DUE-TEST-${index + 1}`, subscriptionId: new Types.ObjectId(),
  serviceStartsAt: new Date(item.start), serviceEndsAt: new Date(item.end),
  issuedAt: new Date(item.start), dueAt: new Date(item.start),
  lines: [{ nameSnapshot: 'Monthly Plan', descriptionSnapshot: `${item.cameras} cameras`,
    quantity: 1, unitPricePaise: item.taxable, taxPaise: item.gst, lineTotalPaise: item.taxable + item.gst }],
  subtotalPaise: item.taxable, taxablePaise: item.taxable,
  taxPaise: item.gst, totalPaise: item.taxable + item.gst, status: 'ISSUED',
}).toObject());
const plans = new Map(invoices.map((invoice, index) => [String(invoice.subscriptionId), {
  cameraCount: input[index].cameras, durationMonths: 1,
}]));
const record = (sources: StatementSource[]) => ({
  _id: statementId(customerId, sources.map((invoice) => invoice._id)),
  issuedAt: new Date('2028-03-01'),
});
const admin: AuthContext = { userId: String(new Types.ObjectId()), sessionId: 'test', role: 'ADMIN', permissions: [] };

function query(value: unknown) {
  const result = { select: vi.fn(), sort: vi.fn(), limit: vi.fn(), lean: vi.fn().mockResolvedValue(value),
    distinct: vi.fn().mockResolvedValue(value) };
  result.select.mockReturnValue(result);
  result.sort.mockReturnValue(result);
  result.limit.mockReturnValue(result);
  return result as never;
}

afterEach(() => vi.restoreAllMocks());

describe('consolidated subscription statement', () => {
  it('keeps the cancelled source reference and reports zero balance when its last invoice is voided', () => {
    const source = { ...invoices[0], status: 'VOID' as const };
    const summary = buildSubscriptionStatement(record([source]), [source], new Map(), plans);
    expect(summary).toMatchObject({
      status: 'VOID', pendingPeriods: 0, outstandingPaise: 0, paymentStatus: 'VOID',
      subscriptionPeriods: [expect.objectContaining({ invoiceId: source._id, paymentStatus: 'VOID', totalPaise: source.totalPaise })],
    });
  });
  it.each([1, 2, 3])('keeps %s periods in one statement with exact source dates and totals', (count) => {
    const sources = invoices.slice(0, count);
    const result = buildSubscriptionStatement(record(sources), [...sources].reverse(), new Map(), plans);
    expect(result.pendingMonths).toBe(count);
    expect(result.subscriptionPeriods.map((period) => period.invoiceNumber)).toEqual(sources.map((invoice) => invoice.invoiceNumber));
    expect(result.subscriptionPeriods.map((period) => period.endsAt?.toISOString().slice(0, 10)))
      .toEqual(input.slice(0, count).map((item) => item.end));
    expect(result.subscriptionPeriods.map((period) => period.cameraCount)).toEqual(input.slice(0, count).map((item) => item.cameras));
    expect(result.outstandingPaise).toBe(sources.reduce((total, source) => total + source.totalPaise, 0));
  });

  it('preserves source GST and paid amounts, and retains a stable identifier across payments', () => {
    const original = structuredClone(invoices);
    const amounts = new Map([[String(invoices[0]._id), 300000], [String(invoices[1]._id), 200000]]);
    const result = buildSubscriptionStatement(record(invoices), invoices, amounts, plans);
    expect(result).toMatchObject({ pendingMonths: 2, paidPaise: 500000, totalPaise: 1952000,
      outstandingPaise: 1452000, taxPaise: 252000, taxablePaise: 1700000, paymentStatus: 'PARTIALLY_PAID' });
    expect(result.subscriptionPeriods.map((row) => row.paymentStatus)).toEqual(['PAID', 'PARTIALLY_PAID', 'UNPAID']);
    expect(String(record(invoices)._id)).toBe(String(record([...invoices].reverse())._id));
    expect(invoices.map((invoice) => [invoice.totalPaise, invoice.status]))
      .toEqual(original.map((invoice) => [invoice.totalPaise, invoice.status]));
    const pdf = invoicePdf({ ...result, documentTitle: 'SUBSCRIPTION STATEMENT' }).toString();
    expect(pdf).toContain('SUBSCRIPTION STATEMENT');
    expect(pdf).toContain('29-Feb-2028');
    expect(pdf).not.toContain('TAX INVOICE');
    const settled = buildSubscriptionStatement(record(invoices), invoices,
      new Map(invoices.map((invoice) => [String(invoice._id), invoice.totalPaise])), plans);
    expect(settled).toMatchObject({ pendingMonths: 0, outstandingPaise: 0, paymentStatus: 'PAID' });
  });

  it('presents the same statement across roles and retains a separate installation charge', async () => {
    const installation = new InvoiceModel({
      customerId, invoiceNumber: 'INSTALL-TEST', totalPaise: 50000,
      issuedAt: new Date('2028-03-01'), dueAt: new Date('2028-03-01'), status: 'ISSUED',
    }).toObject();
    const find = vi.spyOn(InvoiceModel, 'find').mockImplementation((filter) =>
      query(filter && 'subscriptionId' in filter ? invoices : [installation]));
    vi.spyOn(InvoiceModel, 'countDocuments').mockResolvedValue(1 as never);
    vi.spyOn(SubscriptionStatementModel, 'aggregate').mockResolvedValue([] as never);
    const saveReference = vi.spyOn(SubscriptionStatementModel, 'bulkWrite').mockResolvedValue({} as never);
    vi.spyOn(PaymentAllocationModel, 'aggregate').mockReturnValue({ session: vi.fn().mockResolvedValue([]) } as never);
    vi.spyOn(RefundModel, 'aggregate').mockReturnValue({ session: vi.fn().mockResolvedValue([]) } as never);
    vi.spyOn(SubscriptionModel, 'find').mockReturnValue(query(invoices.map((invoice, index) => ({
      _id: invoice.subscriptionId, cameraCount: index + 1, durationMonths: 1,
    }))));
    vi.spyOn(CustomerModel, 'find').mockReturnValue(query([customerId]));
    const createInvoice = vi.spyOn(InvoiceModel, 'create');
    const number = `SUB-${String(record(invoices)._id).toUpperCase()}`;
    const roles: AuthContext[] = [
      admin,
      { ...admin, role: 'CUSTOMER', customerId: String(customerId) },
      { ...admin, role: 'EMPLOYEE', employeeId: String(new Types.ObjectId()), permissions: ['finance:read'] },
    ];
    for (const auth of roles) {
      const listing = await listInvoices(auth, { page: 1, limit: 10, view: 'consolidated' });
      expect(listing.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ invoiceNumber: number, pendingMonths: 3, outstandingPaise: 1952000 }),
        expect.objectContaining({ invoiceNumber: 'INSTALL-TEST' }),
      ]));
      expect(listing.pagination.total).toBe(2);
    }
    expect(find).toHaveBeenCalledWith(expect.objectContaining({
      customerId: { $in: [customerId] }, subscriptionId: { $type: 'objectId' },
    }));
    for (const [batch] of saveReference.mock.calls) {
      expect(batch).toEqual([expect.objectContaining({ updateOne: expect.objectContaining({
        filter: { _id: record(invoices)._id }, upsert: true,
      }) })]);
    }
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it('rejects statement access for another customer and for unassigned employees', async () => {
    const id = record(invoices)._id;
    vi.spyOn(SubscriptionStatementModel, 'findById').mockReturnValue(query({
      _id: id, customerId, invoiceIds: invoices.map((invoice) => invoice._id),
    }));
    const sourceAccess = vi.spyOn(InvoiceModel, 'find');
    vi.spyOn(CustomerModel, 'exists').mockResolvedValue(null as never);
    await expect(getSubscriptionStatement(String(id), { ...admin, role: 'CUSTOMER', customerId: String(new Types.ObjectId()) }))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(getSubscriptionStatement(String(id), {
      ...admin, role: 'EMPLOYEE', employeeId: String(new Types.ObjectId()), permissions: ['finance:read'],
    })).rejects.toMatchObject({ statusCode: 404 });
    expect(sourceAccess).not.toHaveBeenCalled();
  });
});
