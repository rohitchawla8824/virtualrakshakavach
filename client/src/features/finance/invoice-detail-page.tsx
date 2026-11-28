import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, Printer } from 'lucide-react';
import { Badge, Button, ErrorState, Panel, Skeleton } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { getCurrentUser } from '@/features/auth/auth-api';
import {
  fetchInvoice,
  issueInvoice,
  recordPayment,
  voidInvoice,
  type Invoice,
} from './finance-api';

const money = (paise: number) => {
  const value = BigInt(paise);
  return `₹${new Intl.NumberFormat('en-IN').format(value / 100n)}.${String(value % 100n).padStart(2, '0')}`;
};
const day = (value: string) =>
  new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(value));
function rupeesToPaise(value: string) {
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(value))
    throw new Error('Enter a valid amount with up to two decimal places.');
  const [rupees, fraction = ''] = value.split('.');
  const amount = BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (amount < 1n || amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error('Enter a positive amount within the supported range.');
  return Number(amount);
}
const statusLabel = (invoice: Invoice) =>
  invoice.paymentStatus ?? (invoice.status === 'DRAFT' ? 'DRAFT' : invoice.status);

export function InvoiceDetailPage({ role }: { role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER' }) {
  const { invoiceId = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { show, view } = useToasts();
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'UPI' | 'BANK_TRANSFER'>('CASH');
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const invoiceQuery = useQuery({
    queryKey: ['invoice', invoiceId],
    queryFn: () => fetchInvoice(invoiceId),
    enabled: Boolean(invoiceId),
  });
  const invoice = invoiceQuery.data?.invoice;
  const canManage =
    role === 'ADMIN' || user.data?.permissions?.includes('invoices:create') === true;
  const canRecordPayment =
    role === 'ADMIN' || user.data?.permissions?.includes('payments:record') === true;
  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['invoice', invoiceId] }),
      qc.invalidateQueries({ queryKey: ['invoices'] }),
      qc.invalidateQueries({ queryKey: ['payments'] }),
      qc.invalidateQueries({ queryKey: ['ledger'] }),
    ]);
  };
  const issueMutation = useMutation({
    mutationFn: () => issueInvoice(invoiceId),
    onSuccess: async () => {
      await refresh();
      show('Invoice issued.', 'success');
    },
    onError: (error) =>
      show(error instanceof Error ? error.message : 'Could not issue invoice.', 'error'),
  });
  const voidMutation = useMutation({
    mutationFn: (reason: string) => voidInvoice(invoiceId, reason),
    onSuccess: async () => {
      await refresh();
      show('Invoice cancelled and recorded in its audit history.', 'success');
    },
    onError: (error) =>
      show(error instanceof Error ? error.message : 'Could not cancel invoice.', 'error'),
  });
  const paymentMutation = useMutation({
    mutationFn: (amountPaise: number) =>
      recordPayment({
        customerId: invoice!.customerId,
        amountPaise,
        method: paymentMethod,
        status: 'SUCCEEDED',
        idempotencyKey: crypto.randomUUID(),
        allocations: [{ invoiceId, amountPaise }],
      }),
    onSuccess: async () => {
      setPaymentAmount('');
      await refresh();
      show('Payment recorded against this invoice.', 'success');
    },
    onError: (error) =>
      show(error instanceof Error ? error.message : 'Could not record payment.', 'error'),
  });
  const backPath =
    role === 'ADMIN'
      ? '/admin/invoices'
      : role === 'EMPLOYEE'
        ? '/employee/invoices'
        : '/portal/invoices';
  const taxNote =
    invoice?.taxConfigurationStatus === 'PENDING_APPROVAL'
      ? 'Tax configuration is pending client/accountant approval. This document is not a GST tax invoice.'
      : undefined;

  if (invoiceQuery.isLoading)
    return (
      <main className="space-y-4 p-4 sm:p-7">
        <Skeleton className="h-10" />
        <Skeleton className="h-96" />
      </main>
    );
  if (invoiceQuery.error || !invoice)
    return (
      <main className="p-4 sm:p-7">
        <ErrorState retry={() => void invoiceQuery.refetch()} error={invoiceQuery.error} />
      </main>
    );

  return (
    <main className="invoice-detail-page space-y-5 p-4 sm:p-7">
      {view}
      <header className="invoice-actions flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to={backPath}
            className="grid size-10 place-items-center rounded-xl border border-slate-200 bg-white"
            aria-label="Back to invoices"
          >
            <ArrowLeft size={18} />
          </Link>
          <div>
            <p className="text-xs font-bold uppercase tracking-[.2em] text-red-700">Invoice</p>
            <h1 className="text-xl font-bold">{invoice.invoiceNumber}</h1>
          </div>
          <Badge
            tone={
              invoice.status === 'PAID'
                ? 'green'
                : invoice.status === 'VOID'
                  ? 'red'
                  : invoice.status === 'DRAFT'
                    ? 'slate'
                    : 'amber'
            }
          >
            {statusLabel(invoice)}
          </Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold"
            href={`/api/v1/invoices/${invoice.id}/pdf`}
            download={`${invoice.invoiceNumber}.pdf`}
          >
            <Download size={16} /> Download PDF
          </a>
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer size={16} /> Print invoice
          </Button>
          {canManage && invoice.status === 'DRAFT' && (
            <Button disabled={issueMutation.isPending} onClick={() => issueMutation.mutate()}>
              {issueMutation.isPending ? 'Issuing…' : 'Issue invoice'}
            </Button>
          )}
          {canManage && ['DRAFT', 'ISSUED', 'OVERDUE'].includes(invoice.status) && (
            <Button
              variant="danger"
              disabled={voidMutation.isPending}
              onClick={() => {
                const reason = window
                  .prompt('Enter the reason for cancelling this invoice:')
                  ?.trim();
                if (reason && reason.length >= 3) voidMutation.mutate(reason);
                else if (reason)
                  show('Cancellation reason must be at least 3 characters.', 'error');
              }}
            >
              Cancel invoice
            </Button>
          )}
        </div>
      </header>

      <article className="invoice-sheet mx-auto max-w-5xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
        <header className="invoice-brand flex items-center justify-between gap-5 border-b-2 border-red-700 pb-5">
          <div className="flex items-center gap-4">
            <img className="h-14 w-14 rounded-lg object-contain" src="/virtuallogo.jpeg" alt="" />
            <div>
              <h2 className="text-lg font-extrabold tracking-wide">VIRTUAL RAKSHA KAVACH</h2>
              <p className="text-xs text-slate-500">
                Business address and contact details are not configured
              </p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-3xl font-bold tracking-wide text-red-700">INVOICE</p>
            <p className="mt-1 text-sm font-semibold">{invoice.invoiceNumber}</p>
            {invoice.status === 'DRAFT' && (
              <p className="mt-1 text-xs font-bold uppercase text-red-700">Draft - Not issued</p>
            )}
          </div>
        </header>

        <section className="invoice-meta grid gap-6 py-7 sm:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-widest text-red-700">
              Invoice details
            </p>
            <p className="text-sm">
              <strong>Invoice date:</strong> {day(invoice.issuedAt)}
            </p>
            <p className="mt-1 text-sm">
              <strong>Due date:</strong> {day(invoice.dueAt)}
            </p>
          </div>
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-widest text-red-700">Bill to</p>
            {invoice.customerSnapshot?.customerNumber && (
              <p className="mb-1 text-xs font-semibold text-[#C8102E]">
                Customer ID: {invoice.customerSnapshot.customerNumber}
              </p>
            )}
            <p className="font-semibold">{invoice.customerSnapshot?.displayName ?? 'Customer'}</p>
            {invoice.customerSnapshot?.shopName && (
              <p className="mt-1 text-sm font-medium text-slate-700">
                Shop: {invoice.customerSnapshot.shopName}
              </p>
            )}
            {invoice.customerSnapshot?.address && (
              <p className="mt-1 whitespace-pre-line text-sm text-slate-600">
                {invoice.customerSnapshot.address}
              </p>
            )}
            {invoice.customerSnapshot?.email && (
              <p className="mt-1 text-sm text-slate-600">{invoice.customerSnapshot.email}</p>
            )}
            {invoice.customerSnapshot?.phone && (
              <p className="mt-1 text-sm text-slate-600">{invoice.customerSnapshot.phone}</p>
            )}
          </div>
        </section>

        <div className="invoice-table-wrap overflow-x-auto">
          <table className="invoice-items w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="bg-[#111111] text-white">
                {['Item', 'Description', 'Qty', 'Unit Price', 'Discount', 'Tax', 'Amount'].map(
                  (title) => (
                    <th key={title} className="px-3 py-3 text-xs font-bold uppercase tracking-wide">
                      {title}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {invoice.lines.map((item, index) => (
                <tr
                  key={`${item.catalogueItemIdSnapshot ?? item.nameSnapshot}-${index}`}
                  className="border-b border-slate-200 align-top"
                >
                  <td className="px-3 py-3 font-semibold">{item.nameSnapshot}</td>
                  <td className="max-w-56 whitespace-pre-wrap px-3 py-3 text-slate-600">
                    {item.descriptionSnapshot || '—'}
                  </td>
                  <td className="px-3 py-3">{item.quantity}</td>
                  <td className="whitespace-nowrap px-3 py-3">{money(item.unitPricePaise)}</td>
                  <td className="whitespace-nowrap px-3 py-3">{money(item.discountPaise ?? 0)}</td>
                  <td className="px-3 py-3">
                    <span className="block whitespace-nowrap">{item.taxLabel ?? '—'}</span>
                    <span className="whitespace-nowrap text-xs text-slate-500">
                      {money(item.taxPaise ?? 0)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 font-semibold">
                    {money(item.lineTotalPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <section className="invoice-summary ml-auto mt-7 w-full max-w-sm">
          <div className="flex justify-between border-b border-slate-200 py-2 text-sm">
            <span>Subtotal</span>
            <strong>{money(invoice.subtotalPaise)}</strong>
          </div>
          <div className="flex justify-between border-b border-slate-200 py-2 text-sm">
            <span>Discount</span>
            <strong>- {money(invoice.discountPaise)}</strong>
          </div>
          <div className="flex justify-between border-b border-slate-200 py-2 text-sm">
            <span>Taxable amount</span>
            <strong>
              {money(invoice.taxablePaise ?? invoice.subtotalPaise - invoice.discountPaise)}
            </strong>
          </div>
          <div className="flex justify-between border-b border-slate-200 py-2 text-sm">
            <span>{invoice.taxLabel ? `Tax (${invoice.taxLabel})` : 'Tax'}</span>
            <strong>{money(invoice.taxPaise)}</strong>
          </div>
          <div className="flex justify-between border-b-2 border-red-700 py-3 text-base">
            <span className="font-bold">Grand total</span>
            <strong>{money(invoice.totalPaise)}</strong>
          </div>
          <div className="flex justify-between py-2 text-sm">
            <span>Amount paid</span>
            <strong>{money(invoice.paidPaise ?? 0)}</strong>
          </div>
          <div className="flex justify-between py-2 text-base font-bold text-red-700">
            <span>Balance due</span>
            <strong>{money(invoice.outstandingPaise ?? invoice.totalPaise)}</strong>
          </div>
        </section>

        <p className="mt-2 text-sm">
          <strong>Payment status:</strong> {statusLabel(invoice).replaceAll('_', ' ')}
        </p>
        {taxNote && (
          <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{taxNote}</p>
        )}

        {(invoice.paymentInstructions || invoice.paymentTerms || invoice.notes) && (
          <section className="invoice-terms mt-7 grid gap-5 border-t border-slate-200 pt-5 sm:grid-cols-2">
            {invoice.paymentInstructions && (
              <div>
                <h3 className="text-xs font-bold uppercase tracking-widest text-red-700">
                  Payment instructions
                </h3>
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">
                  {invoice.paymentInstructions}
                </p>
              </div>
            )}
            {invoice.paymentTerms && (
              <div>
                <h3 className="text-xs font-bold uppercase tracking-widest text-red-700">
                  Terms and conditions
                </h3>
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">
                  {invoice.paymentTerms}
                </p>
              </div>
            )}
            {invoice.notes && (
              <div className="sm:col-span-2">
                <h3 className="text-xs font-bold uppercase tracking-widest text-red-700">Notes</h3>
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{invoice.notes}</p>
              </div>
            )}
          </section>
        )}

        <footer className="invoice-signature mt-12 flex justify-end">
          <div className="min-w-52 border-t border-slate-500 pt-2 text-center">
            <p className="text-sm font-semibold">Authorized signature</p>
            <p className="mt-1 text-xs text-slate-500">Virtual Raksha Kavach</p>
          </div>
        </footer>
      </article>

      {canRecordPayment &&
        invoice.status !== 'DRAFT' &&
        invoice.status !== 'VOID' &&
        (invoice.outstandingPaise ?? 0) > 0 && (
          <Panel className="invoice-actions mx-auto max-w-5xl space-y-4 p-5">
            <h2 className="font-semibold">Record a payment against this invoice</h2>
            <form
              className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  const amount = rupeesToPaise(paymentAmount);
                  if (amount > (invoice.outstandingPaise ?? 0))
                    throw new Error('Payment cannot exceed the outstanding balance.');
                  paymentMutation.mutate(amount);
                } catch (error) {
                  show(error instanceof Error ? error.message : 'Invalid payment amount.', 'error');
                }
              }}
            >
              <label className="block text-sm">
                Amount in INR
                <input
                  className="field mt-1 w-full rounded-xl border p-2.5"
                  inputMode="decimal"
                  value={paymentAmount}
                  onChange={(event) => setPaymentAmount(event.target.value)}
                  required
                />
              </label>
              <label className="block text-sm">
                Payment method
                <select
                  className="field mt-1 w-full rounded-xl border p-2.5"
                  value={paymentMethod}
                  onChange={(event) =>
                    setPaymentMethod(event.target.value as 'CASH' | 'UPI' | 'BANK_TRANSFER')
                  }
                >
                  <option value="CASH">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="BANK_TRANSFER">Bank transfer</option>
                </select>
              </label>
              <Button className="self-end" disabled={paymentMutation.isPending}>
                {paymentMutation.isPending ? 'Saving…' : 'Record payment'}
              </Button>
            </form>
          </Panel>
        )}

      <Panel className="invoice-actions mx-auto max-w-5xl overflow-hidden">
        <h2 className="border-b p-5 font-semibold">Payment history</h2>
        {!invoice.paymentHistory?.length ? (
          <p className="p-5 text-sm text-slate-500">
            No payments have been allocated to this invoice.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {['Date', 'Method', 'Reference', 'Allocated amount', 'Status'].map((heading) => (
                    <th key={heading} className="px-4 py-3">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {invoice.paymentHistory.map((entry) => {
                  const payment = typeof entry.paymentId === 'string' ? undefined : entry.paymentId;
                  return (
                    <tr className="border-t" key={entry.id}>
                      <td className="px-4 py-3">
                        {day(payment?.receivedAt ?? payment?.createdAt ?? entry.createdAt)}
                      </td>
                      <td className="px-4 py-3">{payment?.method ?? 'Payment'}</td>
                      <td className="px-4 py-3">{payment?.reference ?? '—'}</td>
                      <td className="px-4 py-3">{money(entry.amountPaise)}</td>
                      <td className="px-4 py-3">{payment?.status ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Button variant="secondary" className="invoice-actions" onClick={() => navigate(backPath)}>
        Back to invoices
      </Button>
    </main>
  );
}
