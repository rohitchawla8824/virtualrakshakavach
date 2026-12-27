import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CalendarDays, CalendarRange, Wallet } from 'lucide-react';
import { Button, EmptyState, ErrorState, Field, Panel, Skeleton } from '@/components/ui/primitives';
import { fetchCollectionOverview, type CollectionRange } from './finance-api';

const presets = [
  { period: 'all', label: 'Total collection', icon: Wallet },
  { period: 'today', label: 'Collected today', icon: CalendarDays },
  { period: 'month', label: 'Collected this month', icon: CalendarRange },
] as const;

const calendar = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeZone: 'Asia/Kolkata',
});
const inr = new Intl.NumberFormat('en-IN');
const day = (date: string) => calendar.format(new Date(date));
function money(paise: number | string) {
  const amount = BigInt(paise);
  return `₹${inr.format(amount / 100n)}.${String(amount % 100n).padStart(2, '0')}`;
}
function paymentCount(count: number) {
  return `${count} ${count === 1 ? 'payment' : 'payments'}`;
}
const methods: Record<string, string> = {
  BANK_TRANSFER: 'Bank transfer',
  CASH: 'Cash',
  UPI: 'UPI',
  OTHER: 'Other',
};

export function EmployeeCollectionRecords() {
  const [range, setRange] = useState<CollectionRange>({ period: 'all' });
  const [page, setPage] = useState(1);
  const [showCustom, setShowCustom] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = useQuery({
    queryKey: ['payments', 'collection-overview', range, page],
    queryFn: ({ signal }) => fetchCollectionOverview(range, page, signal),
    placeholderData: keepPreviousData,
  });
  const selected = !query.isPlaceholderData ? query.data?.totals[range.period] : undefined;
  const periodLabel =
    range.period === 'custom'
      ? `${day(range.from)} – ${day(range.to)}`
      : { all: 'All time', today: 'Today', month: 'This month' }[range.period];

  function selectRange(value: CollectionRange) {
    setPage(1);
    setRange(value);
  }

  return (
    <>
      <div aria-label="Collection totals" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {presets.map(({ period, label, icon: Icon }) => {
          const total = query.data?.totals[period];
          const active = range.period === period;
          return (
            <button
              key={period}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setShowCustom(false);
                selectRange({ period });
              }}
              className={`panel min-w-0 rounded-2xl border bg-white p-4 text-left shadow-sm transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 sm:p-5 ${active ? 'border-[#B91C1C] ring-1 ring-[#B91C1C]' : 'border-slate-200 hover:border-[#B91C1C]'}`}
            >
              <span className="flex items-center justify-between gap-2 text-sm font-semibold">
                {label}
                <span className="shrink-0 rounded-xl bg-red-50 p-2 text-[#B91C1C] dark:bg-red-950/40 dark:text-red-300">
                  <Icon aria-hidden="true" size={18} />
                </span>
              </span>
              <span className="mt-2 block min-h-8 break-words text-xl font-bold tabular-nums sm:text-2xl">
                {total ? money(total.amountPaise) : '—'}
              </span>
              {total && (
                <span className="muted mt-1 block text-xs">{paymentCount(total.count)}</span>
              )}
            </button>
          );
        })}
      </div>

      <Panel className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-4 sm:p-5">
          <div>
            <h2 className="text-lg font-semibold">Collection history</h2>
            <p className="muted mt-1 text-sm">{periodLabel} · IST</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            aria-expanded={showCustom}
            onClick={() => setShowCustom((visible) => !visible)}
          >
            <CalendarRange aria-hidden="true" size={17} />
            Custom dates
          </Button>
        </div>
        {showCustom && (
          <form
            className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end sm:p-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (from && to && from <= to) selectRange({ period: 'custom', from, to });
            }}
          >
            <Field
              label="From date"
              type="date"
              value={from}
              max={to || undefined}
              onChange={(event) => setFrom(event.target.value)}
              required
            />
            <Field
              label="To date"
              type="date"
              value={to}
              min={from || undefined}
              onChange={(event) => setTo(event.target.value)}
              required
            />
            <Button type="submit" className="min-h-11" disabled={!from || !to || from > to}>
              Apply dates
            </Button>
          </form>
        )}
        {selected && (
          <div
            className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 px-4 py-3 text-sm sm:px-5"
            aria-live="polite"
          >
            <span>{paymentCount(selected.count)} in this period</span>
            <strong className="break-words tabular-nums">
              {money(selected.amountPaise)} collected
            </strong>
          </div>
        )}

        {query.isError ? (
          <div className="p-4 sm:p-5">
            <ErrorState error={query.error} retry={() => void query.refetch()} />
          </div>
        ) : query.isPending || query.isPlaceholderData ? (
          <div className="space-y-2 p-4 sm:p-5">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : query.data.items.length === 0 ? (
          <EmptyState
            title="No collections in this period"
            description="Try another date range to view more payments."
          />
        ) : (
          <table className="block w-full table-fixed text-left text-sm md:table">
            <thead className="hidden bg-[#171717] text-xs font-semibold uppercase text-white md:table-header-group">
              <tr>
                <th scope="col" className="w-[36%] px-5 py-3">
                  Customer
                </th>
                <th scope="col" className="px-5 py-3">
                  Received on
                </th>
                <th scope="col" className="px-5 py-3">
                  Method
                </th>
                <th scope="col" className="px-5 py-3 text-right">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody className="block md:table-row-group">
              {query.data.items.map((payment) => (
                <tr
                  key={payment.id}
                  className="grid grid-cols-2 items-start gap-x-3 gap-y-2 border-b border-slate-200 p-4 last:border-b-0 md:table-row md:p-0"
                >
                  <td className="col-span-2 min-w-0 break-words md:px-5 md:py-3">
                    <p className="font-semibold">
                      {payment.customerName ?? 'Customer record unavailable'}
                    </p>
                    {payment.customerNumber && (
                      <p className="muted text-xs">{payment.customerNumber}</p>
                    )}
                  </td>
                  <td className="md:px-5 md:py-3">
                    <span className="muted block text-xs md:hidden">Received on</span>
                    {day(payment.receivedOn)}
                  </td>
                  <td className="md:px-5 md:py-3">
                    <span className="muted block text-xs md:hidden">Method</span>
                    {methods[payment.method] ?? payment.method}
                  </td>
                  <td className="col-span-2 min-w-0 break-words font-semibold tabular-nums md:px-5 md:py-3 md:text-right">
                    {money(payment.amountPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {query.data &&
          !query.isPlaceholderData &&
          (page > 1 || query.data.pagination.pages > 1) && (
            <nav
              aria-label="Collection pages"
              className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 p-4 text-xs sm:text-sm"
            >
              <Button
                type="button"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </Button>
              <span>
                Page {page} of {Math.max(page, query.data.pagination.pages)}
              </span>
              <Button
                type="button"
                variant="secondary"
                disabled={page >= query.data.pagination.pages}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </nav>
          )}
      </Panel>
    </>
  );
}
