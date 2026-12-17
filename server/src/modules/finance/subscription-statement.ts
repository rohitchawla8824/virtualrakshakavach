import { createHash } from 'node:crypto';
import { Types, type InferSchemaType } from 'mongoose';
import type { InvoiceModel } from './finance.model.js';
import { calculateOutstanding, invoicePaymentStatus } from './finance.calculations.js';

export type StatementSource = InferSchemaType<typeof InvoiceModel.schema> & { _id: Types.ObjectId };

export function statementId(customerId: Types.ObjectId, invoices: Types.ObjectId[]) {
  return new Types.ObjectId(createHash('sha256')
    .update([String(customerId), ...invoices.map(String).sort()].join(':')).digest('hex').slice(0, 24));
}

export const statementNumber = (id: Types.ObjectId) => `SUB-${String(id).toUpperCase()}`;
const formatDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
const dateLabel = (date: Date) => formatDate.format(date).replaceAll(' ', '-');

export function sumPaise(values: number[]) {
  const total = Number(values.reduce((sum, value) => sum + BigInt(value), 0n));
  if (!Number.isSafeInteger(total)) throw new RangeError('Statement exceeds supported amount.');
  return total;
}

export function orderStatementSources(invoices: StatementSource[]) {
  return invoices.sort((a, b) =>
    +(a.serviceStartsAt ?? a.issuedAt) - +(b.serviceStartsAt ?? b.issuedAt) ||
    String(a._id).localeCompare(String(b._id)),
  );
}

export function buildSubscriptionStatement(
  statement: { _id: Types.ObjectId; issuedAt: Date },
  sources: StatementSource[],
  amounts: Map<string, number>,
  plans: Map<string, { cameraCount?: number | null; durationMonths?: number | null }>,
) {
  const periods = orderStatementSources([...sources]).map((invoice) => {
    const voided = invoice.status === 'VOID';
    const paidPaise = voided ? 0 : Math.min(invoice.totalPaise, Math.max(0, amounts.get(String(invoice._id)) ?? 0));
    const outstandingPaise = voided ? 0 : calculateOutstanding(invoice.totalPaise, [paidPaise]);
    const plan = plans.get(String(invoice.subscriptionId));
    return {
      invoiceId: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      startsAt: invoice.serviceStartsAt,
      endsAt: invoice.serviceEndsAt,
      planName: invoice.lines[0]?.nameSnapshot ?? 'Subscription',
      cameraCount: plan?.cameraCount,
      durationMonths: plan?.durationMonths,
      totalPaise: invoice.totalPaise,
      paidPaise,
      outstandingPaise,
      paymentStatus: voided ? 'VOID' : invoicePaymentStatus(paidPaise, outstandingPaise),
    };
  });
  const current = sources.filter((invoice) => invoice.status !== 'VOID');
  const paidPaise = sumPaise(periods.map((period) => period.paidPaise));
  const outstandingPaise = sumPaise(periods.map((period) => period.outstandingPaise));
  const outstandingPeriods = periods.filter((period) => period.outstandingPaise > 0);
  const dueAt = outstandingPeriods.length
    ? sources.find((invoice) => invoice._id.equals(outstandingPeriods[0].invoiceId))!.dueAt
    : sources[0].dueAt;
  const paymentStatus = current.length ? invoicePaymentStatus(paidPaise, outstandingPaise) : 'VOID';
  const first = current[0] ?? sources[0];
  return {
    _id: statement._id,
    customerId: first.customerId,
    customerSnapshot: first.customerSnapshot,
    invoiceBusiness: first.invoiceBusiness,
    invoiceNumber: statementNumber(statement._id),
    documentKind: 'SUBSCRIPTION_STATEMENT' as const,
    issuedAt: statement.issuedAt,
    dueAt,
    status: !current.length ? 'VOID'
      : outstandingPaise === 0 ? 'PAID' : paidPaise > 0 ? 'PARTIALLY_PAID' : dueAt < new Date() ? 'OVERDUE' : 'ISSUED',
    paymentStatus,
    subscriptionPeriods: periods,
    pendingPeriods: outstandingPeriods.length,
    pendingMonths: outstandingPeriods.reduce((sum, period) => sum + (period.durationMonths ?? 0), 0),
    lines: periods.flatMap((period) => {
      if (period.paymentStatus === 'VOID') return [];
      const source = sources.find((entry) => entry._id.equals(period.invoiceId))!;
      return source.lines.map((line) => ({
        ...line,
        descriptionSnapshot: [
          period.startsAt && period.endsAt
            ? `${dateLabel(period.startsAt)} to ${dateLabel(period.endsAt)}` : undefined,
          period.invoiceNumber,
          line.descriptionSnapshot,
        ].filter(Boolean).join(' | '),
      }));
    }),
    subtotalPaise: sumPaise(current.map((invoice) => invoice.subtotalPaise)),
    discountPaise: sumPaise(current.map((invoice) => invoice.discountPaise ?? 0)),
    taxablePaise: sumPaise(current.map((invoice) => invoice.taxablePaise ?? invoice.subtotalPaise - (invoice.discountPaise ?? 0))),
    taxPaise: sumPaise(current.map((invoice) => invoice.taxPaise)),
    totalPaise: sumPaise(current.map((invoice) => invoice.totalPaise)),
    paidPaise,
    outstandingPaise,
  };
}
