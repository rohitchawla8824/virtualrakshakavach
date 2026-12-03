import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import {
  customerPaymentInvoicePdf,
  customerPaymentInvoices,
  installmentTotals,
} from '../src/modules/finance/payment-invoices.js';
import {
  InvoiceModel,
  PaymentModel,
  PaymentAllocationModel,
  RefundModel,
} from '../src/modules/finance/finance.model.js';
import { CustomerModel } from '../src/modules/identity/identity.model.js';
import { SubscriptionModel } from '../src/modules/subscriptions/subscription.model.js';
afterEach(() => vi.restoreAllMocks());
describe('payment-linked invoices', () => {
  it('freezes each installment at its posting balance', () => {
    expect(installmentTotals(500000, 500000, 200000)).toMatchObject({
      currentPaise: 300000,
      paidPaise: 300000,
      outstandingPaise: 200000,
      status: 'PARTIALLY_PAID',
    });
    expect(installmentTotals(500000, 200000, 0)).toMatchObject({
      currentPaise: 200000,
      paidPaise: 500000,
      outstandingPaise: 0,
      status: 'PAID',
    });
    expect(installmentTotals(500000, 500000, 0)?.status).toBe('PAID');
    expect(installmentTotals(500000, 500000, 500000)).toBeNull();
  });
  it('limits list and PDF to positive successful payments belonging to the session customer', async () => {
    const customerId = String(new Types.ObjectId());
    const req = {
      auth: { role: 'CUSTOMER', customerId },
      params: { paymentId: String(new Types.ObjectId()), balanceId: String(new Types.ObjectId()) },
      query: { customerId: 'another-customer' },
    } as unknown as Request;
    const query = { sort: () => query, select: () => query, lean: async () => [] };
    const spy = vi.spyOn(PaymentModel, 'find').mockReturnValue(query as never);
    vi.spyOn(PaymentAllocationModel, 'find').mockReturnValue(query as never);
    vi.spyOn(InvoiceModel, 'find').mockReturnValue(query as never);
    vi.spyOn(RefundModel, 'find').mockReturnValue(query as never);
    vi.spyOn(SubscriptionModel, 'find').mockReturnValue(query as never);
    vi.spyOn(CustomerModel, 'find').mockReturnValue(query as never);
    const json = vi.fn();
    const res = { json } as unknown as Response;
    await customerPaymentInvoices(req, res, vi.fn() as NextFunction);
    expect(spy).toHaveBeenCalledWith({ customerId, status: 'SUCCEEDED', amountPaise: { $gt: 0 } });
    expect(json).toHaveBeenCalledWith({ items: [] });
    await expect(customerPaymentInvoicePdf(req, res, vi.fn())).rejects.toMatchObject({
      code: 'INVOICE_NOT_FOUND',
    });
  });
});

it.each([
  ['1', 500000, 'attachment'],
  [undefined, 300000, 'inline'],
])('serves a printable payment PDF for download=%s', async (download, received, disposition) => {
  const customerId = new Types.ObjectId();
  const invoiceId = new Types.ObjectId();
  const paymentId = new Types.ObjectId();
  const createdAt = new Date('2026-12-03T06:00:00Z');
  const amount = Number(received);
  const result = (rows: unknown[]) => {
    const query = { sort: () => query, select: () => query, lean: async () => rows };
    return query as never;
  };
  vi.spyOn(PaymentModel, 'find').mockReturnValue(
    result([{ _id: paymentId, customerId, createdAt, method: 'CASH' }]),
  );
  vi.spyOn(PaymentAllocationModel, 'find').mockReturnValue(
    result([
      new PaymentAllocationModel({
        paymentId,
        invoiceId,
        amountPaise: amount,
        createdAt,
      }).toObject(),
    ]),
  );
  vi.spyOn(InvoiceModel, 'find').mockReturnValue(
    result([
      {
        _id: invoiceId,
        customerId,
        subtotalPaise: 500000,
        totalPaise: 500000,
        discountPaise: 0,
        taxPaise: 0,
        lines: [
          {
            nameSnapshot: 'Monthly plan',
            quantity: 1,
            unitPricePaise: 500000,
            lineTotalPaise: 500000,
          },
        ],
      },
    ]),
  );
  vi.spyOn(CustomerModel, 'find').mockReturnValue(result([]));
  vi.spyOn(SubscriptionModel, 'find').mockReturnValue(result([]));
  vi.spyOn(RefundModel, 'find').mockReturnValue(result([]));
  const response = { type: vi.fn().mockReturnThis(), set: vi.fn().mockReturnThis(), send: vi.fn() };
  await customerPaymentInvoicePdf(
    {
      auth: { role: 'CUSTOMER', customerId: String(customerId) },
      params: { paymentId: String(paymentId), balanceId: String(invoiceId) },
      query: { download },
    } as unknown as Request,
    response as unknown as Response,
    vi.fn(),
  );
  expect(response.type).toHaveBeenCalledWith('application/pdf');
  expect(response.set).toHaveBeenCalledWith(
    'Content-Disposition',
    expect.stringContaining(String(disposition)),
  );
  expect(response.send.mock.calls[0][0].subarray(0, 5).toString()).toBe('%PDF-');
});
