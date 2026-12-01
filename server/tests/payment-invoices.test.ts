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
