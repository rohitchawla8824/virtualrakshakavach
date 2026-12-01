import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { authenticatedApiRequest } from '@/features/auth/auth-api';
export type PaymentInvoice = {
  invoiceNumber: string;
  paymentId: string;
  balanceId: string;
  issuedAt: string;
  paymentDate: string;
  method: string;
  transactionId: string;
  customerName: string;
  customerNumber: string;
  plan: string;
  startsAt?: string;
  endsAt?: string;
  totalPaise: number;
  currentPaise: number;
  paidPaise: number;
  outstandingPaise: number;
  status: string;
};
const money = (n: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(n / 100);
const day = (s: string) => new Date(s).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
export const fetchPaymentInvoices = () =>
  authenticatedApiRequest<{ items: PaymentInvoice[] }>('/invoices/received');
export function PaidInvoicesPage({ admin = false }: { admin?: boolean } = {}) {
  const [search, setSearch] = useState(''),
    [status, setStatus] = useState('');
  const query = useQuery({
    queryKey: ['issued-invoices', admin ? 'admin' : 'customer'],
    queryFn: fetchPaymentInvoices,
  });
  const rows =
    query.data?.items.filter(
      (i) =>
        i.invoiceNumber.toLowerCase().includes(search.trim().toLowerCase()) &&
        (!status || status === i.status),
    ) ?? [];
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-bold">{admin ? 'Payment invoices' : 'My invoices'}</h1>
      <div className="flex flex-wrap gap-3">
        <label>
          Search invoice number
          <input
            className="block rounded-lg border p-2"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label>
          Payment status
          <select
            className="block rounded-lg border p-2"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            <option value="PAID">Paid</option>
            <option value="PARTIALLY_PAID">Partially Paid</option>
          </select>
        </label>
      </div>
      {query.isPending ? (
        'Loading invoices…'
      ) : query.isError ? (
        <button onClick={() => void query.refetch()}>Could not load invoices. Retry</button>
      ) : !rows.length ? (
        'No matching payment invoices.'
      ) : (
        rows.map((i) => {
          const pdf = '/api/v1/invoices/received/' + i.paymentId + '/' + i.balanceId + '/pdf';
          return (
            <article key={i.invoiceNumber} className="space-y-3 rounded-xl border bg-white p-4">
              <h2 className="break-all font-semibold">{i.invoiceNumber}</h2>
              <p>
                {i.status === 'PAID' ? 'Paid' : 'Partially Paid'} · {day(i.issuedAt)}
              </p>
              <p>
                {i.customerName} · {i.customerNumber}
              </p>
              <p>
                {i.plan} {i.startsAt && i.endsAt && ' · ' + day(i.startsAt) + ' – ' + day(i.endsAt)}
              </p>
              <dl className="grid grid-cols-2 gap-3">
                {Object.entries({
                  'Total payable': i.totalPaise,
                  'This payment': i.currentPaise,
                  'Total paid': i.paidPaise,
                  'Remaining due': i.outstandingPaise,
                }).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd className="font-semibold">{money(v)}</dd>
                  </div>
                ))}
              </dl>
              <p className="break-all">
                {day(i.paymentDate)} · {i.method} · {i.transactionId}
              </p>
              <div className="flex flex-wrap gap-4 text-red-700">
                <a href={pdf} target="_blank" rel="noreferrer">
                  View
                </a>
                <a href={pdf + '?download=1'}>Download PDF</a>
                <button
                  onClick={(e) => {
                    const frame = document.createElement('iframe');
                    frame.hidden = true;
                    frame.title = 'Print invoice';
                    frame.onload = () => frame.contentWindow?.print();
                    e.currentTarget.parentElement?.appendChild(frame);
                    frame.src = pdf;
                  }}
                >
                  Print
                </button>
              </div>
            </article>
          );
        })
      )}
    </section>
  );
}
