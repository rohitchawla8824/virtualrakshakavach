import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, Clock3, CreditCard, FileText, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, EmptyState, ErrorState, Panel, Skeleton } from '@/components/ui/primitives';
import { fetchOwnCustomer } from '@/features/customers/customer-api';
import {
  fetchAllInvoices,
  fetchAllPayments,
  fetchPaymentSubmissions,
  invoiceRouteId,
  invoicePdfUrl,
  type Invoice,
} from './finance-api';

const money = (paise: number) => {
  const amount = BigInt(Math.max(0, Math.trunc(paise || 0)));
  return `₹${new Intl.NumberFormat('en-IN').format(amount / 100n)}.${String(amount % 100n).padStart(2, '0')}`;
};
const day = (value: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(
    new Date(value),
  );

function SummaryCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  icon: typeof Wallet;
  tone: 'blue' | 'green' | 'amber' | 'violet';
}) {
  const tones = {
    blue: 'bg-blue-50 text-blue-700',
    green: 'bg-emerald-50 text-emerald-700',
    amber: 'bg-amber-50 text-amber-700',
    violet: 'bg-violet-50 text-violet-700',
  };
  return (
    <Panel className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-bold text-slate-900">{value}</p>
        </div>
        <span className={`grid size-10 place-items-center rounded-xl ${tones[tone]}`}>
          <Icon size={19} />
        </span>
      </div>
    </Panel>
  );
}

function OpenInvoiceRow({ invoice }: { invoice: Invoice }) {
  const routeId = invoiceRouteId(invoice);
  const due =
    invoice.outstandingPaise ?? Math.max(0, invoice.totalPaise - (invoice.paidPaise ?? 0));
  const paid = invoice.paidPaise ?? Math.max(0, invoice.totalPaise - due);
  const status =
    invoice.status === 'PARTIALLY_PAID'
      ? 'Partially paid'
      : invoice.status === 'OVERDUE'
        ? 'Overdue'
        : 'Unpaid';
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 px-5 py-4">
      <div className="min-w-40 flex-1">
        <Link
          to={`/portal/payments/dues/${routeId}`}
          className="font-semibold text-slate-900 hover:text-blue-700"
        >
          {invoice.invoiceNumber}
        </Link>
        <p className="mt-1 text-xs text-slate-500">
          {invoice.subscriptionPeriods
            ? `${invoice.pendingPeriods} pending periods · Issued ${day(invoice.issuedAt)}`
            : `Due ${day(invoice.dueAt)}`} · Total {money(invoice.totalPaise)}
        </p>
        {invoice.subscriptionPeriods && <a href={invoicePdfUrl(routeId)} className="mt-1 inline-block text-sm font-semibold underline">Download statement</a>}
      </div>
      <div className="text-sm">
        <p className="text-slate-500">Paid {money(paid)}</p>
        <p className="mt-1 font-semibold text-slate-900">Balance {money(due)}</p>
      </div>
      <Badge tone={invoice.status === 'PARTIALLY_PAID' ? 'amber' : 'red'}>{status}</Badge>
      <Link
        to={`/portal/payments/dues/${routeId}#pay-now`}
        className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-action px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
      >
        Pay Now <ArrowRight size={16} />
      </Link>
    </div>
  );
}

export function CustomerPaymentsPage() {
  const own = useQuery({ queryKey: ['own-customer'], queryFn: fetchOwnCustomer });
  const invoices = useQuery({ queryKey: ['customer-payment-invoices'], queryFn: fetchAllInvoices });
  const payments = useQuery({ queryKey: ['customer-payment-history'], queryFn: fetchAllPayments });
  const submissions = useQuery({
    queryKey: ['payment-submissions', 'customer'],
    queryFn: () => fetchPaymentSubmissions(),
  });
  const failed = own.isError || invoices.isError || payments.isError || submissions.isError;
  const retry = () => {
    void own.refetch();
    void invoices.refetch();
    void payments.refetch();
    void submissions.refetch();
  };

  if (own.isLoading || invoices.isLoading || payments.isLoading || submissions.isLoading)
    return (
      <div className="space-y-6" aria-label="Loading payments">
        <Skeleton className="h-12 w-64" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[1, 2, 3, 4].map((item) => (
            <Skeleton key={item} className="h-28" />
          ))}
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  if (failed) return <ErrorState retry={retry} />;

  const invoiceRows = invoices.data?.items ?? [];
  const paymentRows = payments.data?.items ?? [];
  const submissionRows = submissions.data?.items ?? [];
  const openInvoices = invoiceRows
    .filter((invoice) => ['ISSUED', 'OVERDUE', 'PARTIALLY_PAID'].includes(invoice.status))
    .sort((left, right) => new Date(left.dueAt).getTime() - new Date(right.dueAt).getTime());
  const statement = openInvoices.find((invoice) => invoice.subscriptionPeriods);
  const paidPaise = own.data?.financialSummary.receivedPaise ?? 0;
  const outstandingPaise = own.data?.financialSummary.outstandingPaise ?? 0;
  const pendingRows = submissionRows.filter((item) => item.status === 'PENDING_VERIFICATION');
  const approvedRows = submissionRows
    .filter((item) => item.status === 'APPROVED')
    .sort(
      (left, right) =>
        new Date(right.verifiedAt ?? right.createdAt).getTime() -
        new Date(left.verifiedAt ?? left.createdAt).getTime(),
    );

  return (
    <main className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[.18em] text-blue-700">
            Account finance
          </p>
          <h1 className="mt-2 text-3xl font-bold text-slate-900">Payments</h1>
          <p className="mt-2 text-sm text-slate-500">
            Review your balance, payment submissions, invoices, and receipts.
          </p>
        </div>
        <Link
          to="#open-invoices"
          onClick={() =>
            document.getElementById('open-invoices')?.scrollIntoView({ behavior: 'smooth' })
          }
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-action px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
        >
          <CreditCard size={17} /> Pay Now <ArrowRight size={16} />
        </Link>
      </header>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5" aria-label="Payment summary">
        <SummaryCard
          label="Total outstanding"
          value={money(outstandingPaise)}
          icon={Wallet}
          tone="amber"
        />
        <SummaryCard
          label="Total amount paid"
          value={money(paidPaise)}
          icon={CheckCircle2}
          tone="green"
        />
        <SummaryCard
          label="Pending submissions"
          value={String(pendingRows.length)}
          icon={Clock3}
          tone="violet"
        />
        <SummaryCard
          label="Pending subscription months"
          value={String(statement?.pendingMonths ?? 0)}
          icon={FileText}
          tone="blue"
        />
        <SummaryCard
          label="Subscription balance"
          value={money(statement?.outstandingPaise ?? 0)}
          icon={FileText}
          tone="violet"
        />
      </section>

      <div id="open-invoices">
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-5">
            <div>
              <h2 className="font-semibold text-slate-900">Outstanding dues</h2>
              <p className="mt-1 text-sm text-slate-500">
                Choose an invoice to pay its current balance.
              </p>
            </div>
            <Badge tone="cyan">{openInvoices.length} due</Badge>
          </div>
          {openInvoices.length ? (
            openInvoices.map((invoice) => <OpenInvoiceRow key={invoice.id} invoice={invoice} />)
          ) : (
            <EmptyState
              title="You’re all caught up"
              description="There are no unpaid invoices on your account."
            />
          )}
        </Panel>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Panel className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-100 p-5">
            <div>
              <h2 className="font-semibold text-slate-900">Pending payment submissions</h2>
              <p className="mt-1 text-sm text-slate-500">
                Submitted UPI payments awaiting staff review.
              </p>
            </div>
            <Badge tone="amber">{pendingRows.length} pending</Badge>
          </div>
          {pendingRows.length ? (
            <div className="divide-y divide-slate-100">
              {pendingRows.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                >
                  <div>
                    <p className="font-semibold text-slate-900">
                      {item.subscriptionStatementId
                        ? <Link className="text-red-700 underline" to={`/portal/payments/dues/sub-${item.subscriptionStatementId}`}>Subscription statement</Link>
                        : typeof item.invoiceId === 'string'
                        ? 'Invoice payment'
                        : item.invoiceId.invoiceNumber}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      UTR {item.transactionReference} · Submitted {day(item.createdAt)}
                    </p>
                  </div>
                  <p className="font-semibold">{money(item.amountPaise)}</p>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No pending submissions"
              description="New UPI payment submissions will appear here while they are reviewed."
            />
          )}
        </Panel>

        <Panel className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-100 p-5">
            <div>
              <h2 className="font-semibold text-slate-900">Recently approved payments</h2>
              <p className="mt-1 text-sm text-slate-500">Submissions confirmed by the team.</p>
            </div>
            <CheckCircle2 className="text-emerald-600" size={19} />
          </div>
          {approvedRows.length ? (
            <div className="divide-y divide-slate-100">
              {approvedRows.slice(0, 5).map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                >
                  <div>
                    <p className="font-semibold text-slate-900">
                      {item.subscriptionStatementId
                        ? <Link className="text-red-700 underline" to={`/portal/payments/dues/sub-${item.subscriptionStatementId}`}>Subscription statement</Link>
                        : typeof item.invoiceId === 'string'
                        ? 'Invoice payment'
                        : item.invoiceId.invoiceNumber}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Approved {day(item.verifiedAt ?? item.createdAt)}
                    </p>
                    {item.paymentId && <a className="mt-1 inline-block text-xs font-semibold text-red-700 underline" href={`/api/v1/payments/${item.paymentId}/receipt.pdf`}>Download receipt</a>}
                  </div>
                  <p className="font-semibold text-emerald-700">
                    {money(item.verifiedAmountPaise ?? item.amountPaise)}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No approved submissions yet"
              description="Recently verified payments will appear here."
            />
          )}
        </Panel>
      </div>

      <Panel className="overflow-hidden">
        <div className="border-b border-slate-100 p-5">
          <h2 className="font-semibold text-slate-900">Payment history</h2>
          <p className="mt-1 text-sm text-slate-500">
            Recorded payments and downloadable receipts.
          </p>
        </div>
        {paymentRows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {['Date', 'Reference', 'Method', 'Amount', 'Status', 'Receipt'].map((label) => (
                    <th key={label} className="px-4 py-3">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {paymentRows.map((payment) => (
                  <tr key={payment.id} className="border-t border-slate-100">
                    <td className="px-4 py-3">{day(payment.receivedAt ?? payment.createdAt)}</td>
                    <td className="px-4 py-3">{payment.reference || '—'}</td>
                    <td className="px-4 py-3">{payment.method.replaceAll('_', ' ')}</td>
                    <td className="px-4 py-3 font-medium">{money(payment.amountPaise)}</td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={
                          payment.status === 'SUCCEEDED'
                            ? 'green'
                            : payment.status === 'FAILED'
                              ? 'red'
                              : 'amber'
                        }
                      >
                        {payment.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      {payment.status === 'SUCCEEDED' ? (
                        <a
                          className="font-semibold text-blue-700 underline"
                          href={`/api/v1/payments/${payment.id}/receipt.pdf`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Receipt
                        </a>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="No payment history"
            description="Your confirmed payment records will appear here."
          />
        )}
      </Panel>
    </main>
  );
}
