import type { RequestHandler, Request } from 'express';
import { Types } from 'mongoose';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AuthError } from '../auth/auth.errors.js';
import { CustomerModel } from '../identity/identity.model.js';
import { SubscriptionModel } from '../subscriptions/subscription.model.js';
import {
  InvoiceModel,
  PaymentModel,
  PaymentAllocationModel,
  RefundModel,
} from './finance.model.js';
import { finishCustomerInvoice } from './customer-invoice-footer.js';
import { invoicePdf } from './invoice.pdf.js';
import { getInvoiceSettlement } from './finance.service.js';

function customerScope(req: Request) {
  if (req.auth?.role === 'ADMIN') return undefined;
  if (req.auth?.role !== 'CUSTOMER' || !req.auth.customerId)
    throw new AuthError(403, 'FORBIDDEN', 'Customer login required.');
  return req.auth.customerId;
}

export function installmentTotals(total: number, before: number, after: number) {
  if (
    ![total, before, after].every(Number.isSafeInteger) ||
    after < 0 ||
    before > total ||
    before <= after
  )
    return null;
  return {
    totalPaise: total,
    currentPaise: before - after,
    paidPaise: total - after,
    outstandingPaise: after,
    status: after === 0 ? 'PAID' : 'PARTIALLY_PAID',
  };
}

async function documents(
  customerId: string | undefined,
  pdfFor?: { paymentId: string; balanceId: string },
) {
  const payments = await PaymentModel.find({
    ...(customerId ? { customerId } : {}),
    status: 'SUCCEEDED',
    amountPaise: { $gt: 0 },
  })
    .sort({ createdAt: -1 })
    .lean();
  const allocations = await PaymentAllocationModel.find({
    paymentId: { $in: payments.map((p) => p._id) },
  })
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  const ids = allocations.map((a) => a.invoiceId);
  const refunds = await RefundModel.find({ invoiceId: { $in: ids }, status: 'PROCESSED' })
    .sort({ updatedAt: 1 })
    .lean();
  const charges = await InvoiceModel.find({
    ...(customerId ? { customerId } : {}),
    _id: { $in: ids },
  }).lean();
  const plans = await SubscriptionModel.find({
    ...(customerId ? { customerId } : {}),
    _id: { $in: charges.flatMap((c) => (c.subscriptionId ? [c.subscriptionId] : [])) },
  }).lean();
  const customers = await CustomerModel.find({ _id: { $in: payments.map((p) => p.customerId) } })
    .select('displayName customerNumber')
    .lean();
  const byCustomer = new Map(customers.map((c) => [String(c._id), c]));
  const byCharge = new Map(charges.map((c) => [String(c._id), c]));
  const byPlan = new Map(plans.map((p) => [String(p._id), p]));
  const byPayment = new Map(payments.map((p) => [String(p._id), p]));
  const running = new Map<string, number>();
  let refundIndex = 0;
  return allocations
    .flatMap((a) => {
      const p = byPayment.get(String(a.paymentId));
      if (!p) return [];
      const key = String(a.invoiceId);
      const source = byCharge.get(key);
      if (!source || String(source.customerId) !== String(p.customerId)) return [];
      while (refundIndex < refunds.length && refunds[refundIndex].updatedAt <= a.createdAt) {
        const refund = refunds[refundIndex++];
        const k = String(refund.invoiceId);
        running.set(k, (running.get(k) ?? 0) - refund.amountPaise);
      }
      const previous = source.totalPaise - (running.get(key) ?? 0);
      const s = p.receiptBalanceSnapshots?.find(
        (snapshot) => String(snapshot.invoiceId) === key,
      ) ?? {
        invoiceId: a.invoiceId,
        totalPayablePaise: source.totalPaise,
        previousOutstandingPaise: previous,
        remainingOutstandingPaise: previous - a.amountPaise,
      };
      running.set(key, (s.totalPayablePaise ?? source.totalPaise) - s.remainingOutstandingPaise);
      if (pdfFor && (pdfFor.paymentId !== String(p._id) || pdfFor.balanceId !== key)) return [];
      const charge = byCharge.get(String(s.invoiceId));
      if (!charge || String(charge.customerId) !== String(p.customerId)) return [];
      const customer = byCustomer.get(String(p.customerId));
      const totals = installmentTotals(
        s.totalPayablePaise ?? charge.totalPaise,
        s.previousOutstandingPaise,
        s.remainingOutstandingPaise,
      );
      if (!totals) return [];
      const plan = byPlan.get(String(charge.subscriptionId));
      return [
        {
          ...totals,
          ...(pdfFor
            ? {
                charge,
                invoiceTerms: charge.invoiceTerms ?? a.invoiceTerms,
                business: charge.invoiceBusiness ?? a.invoiceBusiness,
              }
            : {}),
          invoiceNumber: 'VRK-' + String(a._id).toUpperCase(),
          paymentId: String(p._id),
          balanceId: String(charge._id),
          issuedAt: p.createdAt,
          paymentDate: p.receivedAt ?? p.createdAt,
          method: p.method,
          transactionId: p.reference ?? String(p._id),
          customerName: charge.customerSnapshot?.displayName ?? customer?.displayName ?? '',
          customerNumber:
            charge.customerSnapshot?.customerNumber ??
            customer?.customerNumber ??
            String(p.customerId),
          plan: charge.lines.map((l) => l.nameSnapshot).join(', '),
          startsAt: charge.serviceStartsAt ?? plan?.startsAt,
          endsAt: charge.serviceEndsAt ?? plan?.endsAt,
        },
      ];
    })
    .reverse();
}
export const customerPaymentInvoices: RequestHandler = async (req, res) => {
  res.json({ items: await documents(customerScope(req)) });
};
export const customerPaymentInvoicePdf: RequestHandler = async (req, res) => {
  const scope = customerScope(req);
  const { paymentId, balanceId } = req.params;
  const missing = () => new AuthError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
  if (typeof paymentId !== 'string' || !Types.ObjectId.isValid(paymentId)) throw missing();
  if (typeof balanceId !== 'string') throw missing();
  const [d] = await documents(scope, { paymentId, balanceId });
  if (!d?.charge) throw missing();
  const settlement = d.charge.invoiceBusiness
    ? await getInvoiceSettlement(
        { _id: d.charge._id, customerId: d.charge.customerId, paymentStatus: d.status, paidPaise: d.paidPaise },
        d.paymentId,
      )
    : undefined;
  const date = (v: Date) => v.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
  let footerTop = 0;
  const pdf = invoicePdf(
    {
      ...d,
      ...(settlement ? { settlement } : {}),
      businessHeader: d.business
        ? `GSTIN ${d.business.gstin}  |  Contact ${d.business.contact}  |  Helpline ${d.business.helpline}`
        : undefined,
      dueAt: d.endsAt ?? d.issuedAt,
      subtotalPaise: d.charge.subtotalPaise,
      discountPaise: d.charge.discountPaise,
      taxPaise: d.charge.taxPaise,
      taxLabel: d.charge.taxLabel,
      customerSnapshot: {
        ...d.charge.customerSnapshot,
        displayName: d.customerName,
        customerNumber: d.customerNumber,
      },
      lines: d.charge.lines,
      paymentTerms: d.charge.paymentTerms,
      paymentInstructions: d.charge.paymentInstructions,
      notes: `Payment received INR ${(d.currentPaise / 100).toFixed(2)} on ${date(d.paymentDate)} by ${d.method}. Transaction ${d.transactionId}. ${d.startsAt && d.endsAt ? 'Service period ' + date(d.startsAt) + ' to ' + date(d.endsAt) : ''}`,
    },
    await readFile(resolve('client/public/virtuallogo.jpeg')).catch(() => undefined),
    (top) => {
      footerTop = top;
    },
  );
  res
    .type('application/pdf')
    .set('Cache-Control', 'private, no-store')
    .set(
      'Content-Disposition',
      `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${d.invoiceNumber}.pdf"`,
    )
    .send(await finishCustomerInvoice(pdf, footerTop, d.invoiceTerms ?? [], d.invoiceNumber, d.business));
};
