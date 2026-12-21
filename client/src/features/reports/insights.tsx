import { fetchCustomerRecords, setCustomerStatus } from '../customers/customer-api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useToasts } from '@/components/ui/use-toasts';
import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Users,
  UserCheck,
  UserX,
  Layers,
  FileText,
  CircleCheck,
  CircleAlert,
  Hourglass,
  Search,
  ArrowRight,
  RefreshCw,
  Plus,
  CalendarDays,
  Activity,
  Wallet,
  UserPlus,
  ChevronDown,
} from 'lucide-react';
import {
  authenticatedApiRequest,
  authenticatedApiDownload,
  getCurrentUser,
} from '../auth/auth-api';
import {
  Bar,
  Line,
  ComposedChart,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import './insights.css';

type Range = { from: string; to: string };
type Row = Record<string, string | number | boolean | undefined>;
type Metrics = Record<string, number>;
type Summary = {
  customers: Metrics;
  asOf: string;
  subscriptions: Metrics;
  recent: Row[];
  expiring: Row[];
  open: Metrics;
  pending: Metrics & { oldest?: string };
  current: Metrics;
  previous: Metrics;
  calendar: Metrics;
  breakdown: Metrics;
  points: Array<Metrics & { date: string }>;
};
const base = '/reports/insights/';
const day = (date = new Date()) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const shift = (d: string, n: number) => day(new Date(+new Date(d) + n * 86400000));
const stamp = (v: unknown) =>
  new Date(String(v)).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
const inr = (n = 0) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: n % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(n / 100);
function ranges(today = day()): Record<string, Range> {
  const month = today.slice(0, 8) + '01',
    week = shift(today, -((new Date(today).getUTCDay() + 6) % 7)),
    fy = Number(today.slice(0, 4)) - (today.slice(5, 7) < '04' ? 1 : 0);
  const r = (from: string, to = today) => ({ from, to });
  return {
    Today: r(today),
    Yesterday: r(shift(today, -1), shift(today, -1)),
    'This week': r(week),
    'Last week': r(shift(week, -7), shift(week, -1)),
    'Last 7 days': r(shift(today, -6)),
    'This month': r(month),
    'Last month': r(shift(month, -1).slice(0, 8) + '01', shift(month, -1)),
    'Last 30 days': r(shift(today, -29)),
    'Last 90 days': r(shift(today, -89)),
    'This financial year': r(fy + '-04-01'),
    'Previous financial year': r(fy - 1 + '-04-01', fy + '-03-31'),
    'Calendar year': r(today.slice(0, 4) + '-01-01'),
  };
}
function Dates({ value, set }: { value: Range; set: (r: Range) => void }) {
  const presets = ranges();
  const [custom, toggle] = useState(
    !Object.values(presets).some((r) => r.from === value.from && r.to === value.to),
  );
  return (
    <div className="bi-tools">
      <CalendarDays size={17} />
      <select
        aria-label="Date range"
        value={
          custom
            ? 'Custom'
            : (Object.keys(presets).find(
                (k) => presets[k].from === value.from && presets[k].to === value.to,
              ) ?? 'Custom')
        }
        onChange={(e) => {
          toggle(e.target.value === 'Custom');
          if (presets[e.target.value]) set(presets[e.target.value]);
        }}
      >
        {[...Object.keys(presets), 'Custom'].map((k) => (
          <option key={k}>{k}</option>
        ))}
      </select>
      {custom &&
        (['from', 'to'] as const).map((k) => (
          <input
            key={k}
            type="date"
            aria-label={k}
            value={value[k]}
            onChange={(e) => set({ ...value, [k]: e.target.value })}
          />
        ))}
    </div>
  );
}
function useDelay(text: string) {
  const [value, set] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => set(text), 300);
    return () => clearTimeout(t);
  }, [text]);
  return value;
}
function Finder() {
  const [text, set] = useState(''),
    q = useDelay(text.trim());
  const result = useQuery({
    queryKey: ['insight-search', q],
    queryFn: () =>
      authenticatedApiRequest<{
        customers: Row[];
        invoices: Row[];
        statement?: string;
        receipt?: Row;
      }>(base + 'search?q=' + encodeURIComponent(q)),
    enabled: q.length >= 2,
  });
  return (
    <div className="relative min-w-0">
      <Search className="absolute left-3 top-3" size={16} />
      <input
        type="search"
        aria-label="Search customers and invoices"
        placeholder="Search customers or invoices…"
        maxLength={80}
        value={text}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') set('');
        }}
        style={{ paddingLeft: 36, width: '100%' }}
      />
      {text.trim().length >= 2 && (
        <div className="bi-panel absolute inset-x-0 top-full z-20 grid gap-2 shadow-lg">
          {result.isError ? (
            'Search unavailable'
          ) : !result.data ? (
            'Searching…'
          ) : (
            <>
              {result.data.customers.map((c) => (
                <Link key={String(c._id)} to={'/admin/customers/' + c._id}>
                  {c.displayName} · {c.customerNumber} {c.shopName}
                </Link>
              ))}
              {result.data.invoices.map((i) => (
                <Link key={String(i._id)} to={'/admin/invoices/' + i._id}>
                  {i.invoiceNumber}
                </Link>
              ))}
              {result.data.statement && (
                <Link to={'/admin/invoices/sub-' + result.data.statement}>Statement {q}</Link>
              )}
              {result.data.receipt && (
                <a
                  href={
                    '/api/v1/invoices/received/' +
                    result.data.receipt.paymentId +
                    '/' +
                    result.data.receipt.invoiceId +
                    '/pdf'
                  }
                >
                  Invoice {q}
                </a>
              )}
              {!result.data.statement &&
                !result.data.receipt &&
                !result.data.customers.length &&
                !result.data.invoices.length &&
                'No matches'}
            </>
          )}
        </div>
      )}
    </div>
  );
}
const categories: Record<string, string> = {
  billing: 'Revenue records',
  'billing:tax': 'Tax breakdown',
  payments: 'All collections · approved',
  'payments:partialPayment': 'Partial payments',
  'payments:net': 'Net collections',
  'pending:submitted': 'Still pending by submission date',
  pending: 'Pending verification',
  rejected: 'Rejected payments',
  'billing:partial': 'Partially paid invoices',
  outstanding: 'Outstanding customers',
  'outstanding:overdue': 'Overdue balances',
  'payments:installation': 'Installation collections',
  'payments:subscription': 'Subscription collections',
  refunds: 'Processed refunds',
  'payments:method': 'Payment methods',
  'payments:employee': 'Employee collections',
  'payments:verification': 'Verified by employee',
  'billing:void': 'Voided invoices',
  customers: 'Existing customers',
  'customers:active': 'Active customers',
  'customers:inactive': 'Inactive customers',
  'customers:new': 'New customers',
  'customers:removed': 'Archived customers',
  subscriptions: 'Subscription records',
  'subscriptions:active': 'Active subscriptions',
  'subscriptions:expired': 'Expired',
  'subscriptions:today': 'Expiring today',
  'subscriptions:week': 'Next 7 days',
  'subscriptions:soon': 'Next 30 days',
  'subscriptions:renewed': 'Renewed',
  'subscriptions:custom': 'Custom plans',
  'subscriptions:complimentary': 'Complimentary',
  'subscriptions:waiting': 'Renewal pending',
  'subscriptions:cameras': 'Active cameras',
  'subscriptions:plan': 'By plan',
  activity: 'All activity',
  'activity:additions': 'Customer additions by staff',
  salaries: 'Salary history',
};
const report = (id: string, r: Range) =>
  '/admin/reports/records?' + new URLSearchParams({ ...r, id });
const label = (key: string) =>
  key
    .replace('Paise', '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (v) => v.toUpperCase())
    .replaceAll('_', ' ');
const change = (v = 0, p = 0) =>
  p ? (((v - p) * 100) / p).toFixed(1) + '% vs prior period' : 'Prior period ' + (p || 0);
const tabs: Record<string, string[]> = {
  Overview: ['billedPaise', 'collectedPaise'],
  Revenue: [
    'subscriptionPaise',
    'installationPaise',
    'otherPaise',
    'discountPaise',
    'taxablePaise',
    'taxPaise',
  ],
  Payments: ['collectedPaise', 'pendingPaise', 'rejectedPaise', 'refundPaise', 'netPaise'],
};
function Chart({
  data,
  r,
  group,
  setGroup,
}: {
  data: Summary;
  r: Range;
  group: string;
  setGroup: (v: string) => void;
}) {
  const [tab, set] = useState('Overview'),
    [line, toggle] = useState(false);
  const fields = tabs[tab],
    main = fields[0],
    points = data.points
      .filter((p) =>
        fields.some((k) => k in p && (k !== 'netPaise' || p.collectedPaise || p.refundPaise)),
      )
      .map((p) => ({
        ...Object.fromEntries(fields.map((k) => [k, p[k] ?? 0])),
        date: day(new Date(p.date)),
      }));
  const link = (date: string, k: string) => {
    const from = date < r.from ? r.from : date,
      end =
        group === 'month'
          ? shift(shift(date, 32).slice(0, 8) + '01', -1)
          : shift(date, group === 'week' ? 6 : 0);
    return report(
      (
        {
          collectedPaise: 'payments',
          pendingPaise: 'pending:submitted',
          rejectedPaise: 'rejected',
          refundPaise: 'refunds',
          netPaise: 'payments:net',
        } as Record<string, string>
      )[k] ?? 'billing',
      { from, to: end > r.to ? r.to : end },
    );
  };
  return (
    <article className="bi-panel">
      <div className="bi-row">
        <h2>Billing and collections</h2>
        <div className="bi-tabs">
          {Object.keys(tabs).map((k) => (
            <button key={k} aria-pressed={tab === k} onClick={() => set(k)}>
              {k}
            </button>
          ))}
        </div>
      </div>
      <div className="bi-row my-4">
        <div>
          <small>{label(main)}</small>
          <strong className="block text-2xl">{inr(data.current[main])}</strong>
          <small>{change(data.current[main], data.previous[main])}</small>
        </div>
        <div className="bi-tools">
          <select aria-label="Grouping" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="day">Daily</option>
            <option value="week">Weekly</option>
            <option value="month">Monthly</option>
          </select>
          <button onClick={() => toggle(!line)}>{line ? 'Bar chart' : 'Line chart'}</button>
        </div>
      </div>
      {!points.length ? (
        <p className="py-16 text-center">No records for this period.</p>
      ) : (
        <>
          <ResponsiveContainer width="100%" height={250} minWidth={0}>
            <ComposedChart data={points} margin={{ right: 12, top: 10 }}>
              <CartesianGrid vertical={false} stroke="var(--bi-border)" />
              <XAxis
                dataKey="date"
                tickFormatter={(d: string) => d.slice(5)}
                fontSize={11}
                tick={{ fill: 'var(--bi-muted)' }}
              />
              <YAxis
                width={60}
                tickFormatter={(n) =>
                  new Intl.NumberFormat('en-IN', { notation: 'compact' }).format(n / 100)
                }
                fontSize={11}
                tick={{ fill: 'var(--bi-muted)' }}
              />
              <Tooltip formatter={(v) => inr(Number(v))} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {fields.map((k, i) => {
                const color = 'var(--bi-series-' + (i + 1) + ')';
                const props = {
                  name: label(k),
                  dataKey: k,
                  stroke: color,
                  fill: color,
                  cursor: 'pointer',
                };
                return line ? (
                  <Line
                    key={k}
                    {...props}
                    strokeWidth={2}
                    activeDot={(p) => (
                      <circle
                        cx={p.cx}
                        cy={p.cy}
                        fill={color}
                        r={6}
                        onClick={() => {
                          window.location.href = link(p.payload.date, k);
                        }}
                      />
                    )}
                    isAnimationActive={false}
                  />
                ) : (
                  <Bar
                    key={k}
                    {...props}
                    maxBarSize={40}
                    radius={[4, 4, 0, 0]}
                    onClick={(p) => {
                      window.location.href = link(p.payload.date, k);
                    }}
                    isAnimationActive={false}
                  />
                );
              })}
            </ComposedChart>
          </ResponsiveContainer>
          <details>
            <summary>Values and source reports</summary>
            {points.map((p) => (
              <div className="bi-tools bi-divider border-b py-2" key={p.date}>
                {p.date}
                {fields.map((k) => (
                  <Link key={k} to={link(p.date, k)}>
                    {label(k)} {inr(Number(p[k as keyof typeof p]))}
                  </Link>
                ))}
              </div>
            ))}
          </details>
        </>
      )}
      <small>
        Current outstanding {inr(data.open.outstandingPaise)} · Tax as recorded on invoices
      </small>
    </article>
  );
}

function Loading({ error, retry }: { error: Error | null; retry: () => void }) {
  return error ? (
    <div role="alert" className="bi-panel">
      {error.message} <button onClick={retry}>Retry</button>
    </div>
  ) : (
    <div aria-label="Loading" className="bi-grid">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="bi-panel h-28 animate-pulse" />
      ))}
    </div>
  );
}
function destination(a: Row) {
  if (a.entityType === 'Invoice') return '/admin/invoices/' + a.entityId;
  if (a.customerId) return '/admin/customers/' + a.customerId;
  if (/Employee|Salary/.test(String(a.entityType))) return '/admin/employees';
  if (a.entityType === 'Subscription') return '/admin/subscriptions?renew=' + a.entityId;
  return '/admin/payments';
}
export function BusinessOverview() {
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const [r, set] = useState(ranges()['This month']),
    [group, setGroup] = useState('day');
  const query = useQuery({
    queryKey: ['insights', r, group],
    queryFn: () =>
      authenticatedApiRequest<Summary>(base + 'summary?' + new URLSearchParams({ ...r, group })),
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
  const data = query.data,
    name = user.data?.displayName || user.data?.email;
  const hour = Number(
    new Date().toLocaleString('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hourCycle: 'h23',
    }),
  );
  return (
    <div className="bi">
      <div className="bi-row">
        <div>
          <p className="bi-kicker">Admin workspace</p>
          <h1>Business overview</h1>
          <small>
            Good {hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}
            {name ? ', ' + name : ''}
          </small>
        </div>
        <div className="bi-tools">
          <Finder />
          <details className="relative">
            <summary className="flex cursor-pointer items-center gap-1">
              Profile <ChevronDown size={14} />
            </summary>
            <Link className="bi-panel absolute right-0 z-10 w-44" to="/admin/security">
              Account security
            </Link>
          </details>
        </div>
      </div>
      <div className="bi-row">
        <div className="bi-tools">
          <Dates value={r} set={set} />
          <button
            disabled={query.isFetching}
            aria-label="Refresh dashboard"
            onClick={() => void query.refetch()}
          >
            <RefreshCw size={16} />
          </button>
          <small>{data && 'Updated ' + stamp(data.asOf) + ' IST'}</small>
        </div>
        <Link className="bi-red" to="/admin/customers?add=1">
          <Plus size={17} />
          Add customer
        </Link>
      </div>
      {!data || query.isError ? (
        <Loading error={query.error} retry={() => void query.refetch()} />
      ) : (
        <MetricsView data={data} r={r} group={group} setGroup={setGroup} />
      )}
    </div>
  );
}
function MetricsView({
  data,
  r,
  group,
  setGroup,
}: {
  data: Summary;
  r: Range;
  group: string;
  setGroup: (v: string) => void;
}) {
  const { customers: c, subscriptions: s, current: m, previous: p, open: o, pending: v } = data;
  const cards = [
    [
      'Total customers',
      c.total ?? 0,
      (c.added ?? 0) + ' new · ' + change(c.added, c.previous),
      'customers',
      Users,
    ],
    [
      'Active customers',
      c.active ?? 0,
      c.total
        ? (((c.active ?? 0) * 100) / c.total).toFixed(1) + '% of customers'
        : 'Current accounts',
      'customers:active',
      UserCheck,
    ],
    ['Inactive customers', c.inactive ?? 0, 'Excludes archived', 'customers:inactive', UserX],
    ['Active subscriptions', s.active, s.cameras + ' cameras', 'subscriptions:active', Layers],
    [
      'Billed',
      inr(m.billedPaise),
      (m.invoiceCount ?? 0) +
        ((m.invoiceCount ?? 0) === 1 ? ' issued invoice' : ' issued invoices'),
      'billing',
      FileText,
    ],
    [
      'Collected',
      inr(m.collectedPaise),
      change(m.collectedPaise, p.collectedPaise),
      'payments',
      CircleCheck,
    ],
    [
      'Outstanding',
      inr(o.outstandingPaise),
      (o.customers ?? 0) + ' customers · ' + (o.invoices ?? 0) + ' open bills',
      'outstanding',
      CircleAlert,
    ],
    [
      'Awaiting verification',
      v.count ?? 0,
      inr(v.amountPaise) + ' · ' + (v.late ?? 0) + ' over 30 min',
      'pending',
      Hourglass,
    ],
  ] as const;
  return (
    <>
      <div className="bi-grid">
        {cards.map(([title, value, sub, id, Icon]) => (
          <Link
            className="bi-panel bi-card"
            to={id === 'pending' ? '/admin/payments#verification' : report(id, r)}
            key={id}
          >
            <span className="bi-icon">
              <Icon size={19} />
            </span>
            <span>{title}</span>
            <strong>{value}</strong>
            <small>{sub}</small>
          </Link>
        ))}
      </div>
      <div className="bi-split">
        <Chart data={data} r={r} group={group} setGroup={setGroup} />
        <article className="bi-panel">
          <div className="bi-row">
            <h2>Recent activity</h2>
            <Link to={report('activity', r)}>View all</Link>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {!data.recent.length && <p className="py-8">No activity in this period.</p>}
            {data.recent.map((a) => (
              <Link
                key={String(a._id)}
                to={destination(a)}
                className="flex items-start gap-3 border-b bi-divider py-3"
              >
                <span className="bi-icon">
                  {String(a.action).includes('PAYMENT') ? (
                    <Wallet size={17} />
                  ) : String(a.action).includes('CUSTOMER') ? (
                    <UserPlus size={17} />
                  ) : (
                    <Activity size={17} />
                  )}
                </span>
                <div>
                  <b className="bi-activity-title">{label(String(a.action).toLowerCase())}</b>{' '}
                  {a.amountPaise != null && inr(Number(a.amountPaise))}
                  <small className="block">
                    {a.customer} {a.employee}
                  </small>
                  <small>{stamp(a.date)}</small>
                </div>
              </Link>
            ))}
          </div>
        </article>
      </div>
      <div className="bi-tools">
        {['billing', 'payments', 'pending', 'outstanding', 'refunds'].map((id) => (
          <Link key={id} to={report(id, r)}>
            {categories[id]} →
          </Link>
        ))}
        <Link to="/admin/reports">All reports →</Link>
      </div>
      <article className="bi-panel">
        <h2>Collections</h2>
        <div className="bi-grid">
          {Object.entries({ today: 'Today', month: 'This month', year: 'Calendar year' }).map(
            ([key, title]) => (
              <Link key={key} to={report('payments', ranges()[title])}>
                {title}
                <strong className="block">{inr(data.calendar[key])}</strong>
              </Link>
            ),
          )}
          <Link to={report('refunds', r)}>
            Refunds · selected period<strong className="block">{inr(m.refundPaise)}</strong>
          </Link>
        </div>
        <div className="bi-tools mt-4">
          {[
            'subscriptionPaise',
            'installationPaise',
            'taxPaise',
            'otherAndAdvancePaise',
            'netPaise',
          ].map((k) => (
            <Link
              key={k}
              to={report(
                (
                  {
                    subscriptionPaise: 'payments:subscription',
                    installationPaise: 'payments:installation',
                    netPaise: 'payments:net',
                  } as Record<string, string>
                )[k] ?? 'payments',
                r,
              )}
            >
              {label(k)} <b>{inr(k === 'netPaise' ? m[k] : data.breakdown[k])}</b>
            </Link>
          ))}
        </div>
        <div className="bi-tools mt-3">
          <Link to={report('outstanding:overdue', r)}>Overdue {inr(o.overduePaise)}</Link>
          <span>{o.pendingMonths ?? 0} pending subscription months</span>
          {v.oldest && <span>Oldest pending submission {stamp(v.oldest)}</span>}
          <Link to="/admin/payments#verification">Verify payments →</Link>
        </div>
      </article>
      <article className="bi-panel">
        <h2>New customers</h2>
        <div className="bi-tools">
          {Object.entries({ today: 'Today', week: 'This week', month: 'This month' }).map(
            ([k, title]) => (
              <Link key={k} to={report('customers:new', ranges()[title])}>
                {title} · {c[k] ?? 0}
              </Link>
            ),
          )}
          <Link to={report('customers:new', r)}>Selected period · {c.added ?? 0}</Link>
          <span>{c.activations ?? 0} account activations recorded</span>
        </div>
      </article>
      <article className="bi-panel">
        <h2>Subscriptions</h2>
        <div className="bi-grid">
          {Object.entries(s).map(([k, n]) => (
            <Link
              key={k}
              className="bi-row rounded-lg bi-subtle p-3"
              to={report('subscriptions:' + k, r)}
            >
              {categories['subscriptions:' + k]} <b>{n}</b>
            </Link>
          ))}
        </div>
        <div className="bi-row my-4">
          <h2>Expiring soon</h2>
          <Link to={report('subscriptions:soon', r)}>View all →</Link>
        </div>
        <Rows rows={data.expiring} source="subscriptions" />
      </article>
      <article className="bi-panel">
        <h2>Quick actions</h2>
        <div className="bi-tools">
          {Object.entries({
            'Add customer': 'customers?add=1',
            'Create invoice': 'invoices?create=1',
            'Record payment': 'payments?record=1',
            'Verify payment': 'payments#verification',
            'Assign subscription': 'subscriptions?assign=1',
            'Renew subscription': report('subscriptions:soon', r).slice(7),
            'View outstanding': report('outstanding', r).slice(7),
            'Send notification': 'notifications',
            'View reports': 'reports',
            'Manage employees': 'employees',
          }).map(([title, path]) => (
            <Link key={title} to={'/admin/' + path}>
              {title} <ArrowRight className="inline" size={14} />
            </Link>
          ))}
        </div>
      </article>
    </>
  );
}
function show(k: string, value: unknown) {
  if (value == null) return '—';
  if (k.endsWith('Paise')) return inr(Number(value));
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) return stamp(value);
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function Restore({ row }: { row: Row }) {
  const cache = useQueryClient(),
    { show } = useToasts();
  const activate = useMutation({
    mutationFn: () => setCustomerStatus(String(row.customerId), 'ACTIVE'),
    onSuccess: () => {
      show('Customer account activated.', 'success');
      for (const key of ['customers', 'insight-records', 'insights'])
        void cache.invalidateQueries({ queryKey: [key] });
    },
    onError: (e) => show(e.message, 'error'),
  });
  return (
    <button
      disabled={activate.isPending}
      onClick={() => {
        if (confirm('Reactivate ' + row.customer + ' (' + row.customerNumber + ')?'))
          activate.mutate();
      }}
    >
      Reactivate
    </button>
  );
}
function Statement({ row }: { row: Row }) {
  const [enabled, set] = useState(false);
  const info = useQuery({
    queryKey: ['customers', row.customerId, 'subscription-statement'],
    queryFn: () => fetchCustomerRecords(String(row.customerId), 'invoices', 1, 1),
    enabled,
  });
  if (!enabled || info.error)
    return (
      <button onClick={() => (enabled ? void info.refetch() : set(true))}>
        {info.error ? 'Retry statement' : 'Consolidated bill'}
      </button>
    );
  const id = info.data?.statement?._id;
  return id ? (
    <>
      <Link to={'/admin/invoices/sub-' + id}>View bill</Link>
      <a href={'/api/v1/invoices/statements/' + id + '/pdf'}>Download statement</a>
    </>
  ) : (
    <small>{info.isFetching ? 'Loading…' : 'No consolidated bill'}</small>
  );
}

function OutstandingCustomers({ rows, totals }: { rows: Row[]; totals: Metrics }) {
  const facts = [
    ['Customers with balance', totals.count ?? 0],
    ['Total outstanding', inr(totals.outstandingPaise)],
    ['Installation due', inr(totals.installationDuePaise)],
    ['Pending subscription months', totals.pendingMonths ?? 0],
  ];
  return (
    <>
      <dl className="bi-outstanding-summary" aria-label="Outstanding totals">
        {facts.map(([title, value]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {rows.length ? (
        <ul className="bi-outstanding-list">
          {rows.map((row) => {
            const customer = '/admin/customers/' + row.customerId;
            const periods = (row.periods as unknown as Row[] | undefined) ?? [];
            const overdue = row.status === 'OVERDUE';
            const details: Array<[string, Row[string]]> = [
              ['Plan', row.plan ?? '—'],
              ['Oldest due date', row.date ? day(new Date(String(row.date))) : '—'],
              ['Pending months', row.pendingMonths ?? 0],
              ['Installation due', inr(Number(row.installationDuePaise ?? 0))],
              [
                'Monthly subscription',
                row.monthlyPaise == null ? '—' : inr(Number(row.monthlyPaise)),
              ],
              ['Last payment', row.lastPayment ? day(new Date(String(row.lastPayment))) : '—'],
            ];
            return (
              <li key={String(row.customerId)} className="bi-outstanding-card">
                <div className="bi-outstanding-heading">
                  <div>
                    <h2>
                      <Link to={customer}>{row.customer}</Link>
                    </h2>
                    <small>
                      {[row.customerNumber, row.shop, row.phone].filter(Boolean).join(' · ')}
                    </small>
                  </div>
                  <div>
                    <small className="block">Balance due</small>
                    <strong className="bi-outstanding-amount">
                      {inr(Number(row.outstandingPaise))}
                    </strong>
                    <span className="bi-status ml-2" data-overdue={overdue}>
                      {overdue
                        ? row.daysOverdue +
                          (Number(row.daysOverdue) === 1 ? ' day overdue' : ' days overdue')
                        : 'Not yet overdue'}
                    </span>
                  </div>
                </div>
                <dl className="bi-outstanding-facts">
                  {details.map(([title, value]) => (
                    <div key={title}>
                      <dt>{title}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <div className="bi-tools print:hidden">
                  <Link
                    className="bi-red"
                    to={'/admin/payments?record=1&customer=' + row.customerId}
                  >
                    Record payment
                  </Link>
                  <Statement row={row} />
                  <Link to={'/admin/payments?customer=' + row.customerId}>Ledger</Link>
                  <Link to={customer + '?tab=payments'}>Payment history</Link>
                  <Link to={'/admin/notifications?remind=' + row.customerId}>Send reminder</Link>
                </div>
                {periods.length > 0 && (
                  <details className="bi-outstanding-details">
                    <summary>Open invoices ({periods.length})</summary>
                    <ul className="bi-periods">
                      {periods.map((period) => (
                        <li key={String(period.invoiceId)}>
                          <Link to={'/admin/invoices/' + period.invoiceId}>
                            {period.invoiceNumber}
                          </Link>
                          <small>Due {day(new Date(String(period.dueAt)))}</small>
                          <strong>{inr(Number(period.outstandingPaise))}</strong>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="py-5">No customers match the outstanding filters.</p>
      )}
    </>
  );
}

function Rows({ rows, source }: { rows: Row[]; source: string }) {
  if (!rows.length) return <p className="py-5">No matching records.</p>;
  const fields = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter(
    (k) => !['_id', 'customerId', 'invoiceId', 'entityId', 'periods'].includes(k),
  );
  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr>
            {!rows.every((r) => r.count != null) && <th>Actions</th>}
            {fields.map((k) => (
              <th key={k}>{label(k)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const path = '/admin/customers/' + row.customerId;
            return (
              <tr key={i}>
                {row.count == null && (
                  <td>
                    <div className="bi-tools min-w-48">
                      {source === 'activity' && row.entityId && (
                        <Link to={destination(row)}>Details</Link>
                      )}
                      {row.customerId && (
                        <>
                          <Link to={path}>Customer</Link>
                          <Link to={'/admin/payments?customer=' + row.customerId}>Ledger</Link>
                        </>
                      )}
                      {source === 'customers' && (
                        <>
                          {row.status === 'INACTIVE' && !row.archivedAt && <Restore row={row} />}
                          <Link
                            to={
                              report('outstanding', ranges().Today) +
                              '&customer=' +
                              encodeURIComponent(String(row.customerNumber ?? row.customer))
                            }
                          >
                            Outstanding
                          </Link>
                          <Link to={path + '?tab=subscriptions'}>Subscriptions</Link>
                          <Link to={path + '?tab=payments'}>Payments</Link>
                        </>
                      )}
                      {source === 'subscriptions' &&
                        !row.complimentary &&
                        !row.referralBillingPending &&
                        row.status !== 'CANCELLED' &&
                        row.customerId && (
                          <Link
                            to={
                              '/admin/subscriptions?renew=' +
                              row._id +
                              '&customer=' +
                              row.customerId
                            }
                          >
                            Renew
                          </Link>
                        )}
                      {source === 'pending' && (
                        <Link to="/admin/payments#verification">Verify</Link>
                      )}
                      {row.invoiceId && (
                        <>
                          <Link to={'/admin/invoices/' + row.invoiceId}>Invoice</Link>
                          <a href={'/api/v1/invoices/' + row.invoiceId + '/pdf?download=1'}>PDF</a>
                        </>
                      )}
                      {row.paymentId && (
                        <a href={'/api/v1/payments/' + row.paymentId + '/receipt.pdf'}>Receipt</a>
                      )}
                    </div>
                  </td>
                )}
                {fields.map((k) => (
                  <td key={k} data-label={label(k)}>
                    {k === 'status' ? (
                      <span
                        className={
                          'inline-block rounded-lg px-2 py-1 text-xs font-semibold ' +
                          (row.status === 'ACTIVE' || row.status === 'SUCCEEDED'
                            ? 'bg-green-50 text-green-800'
                            : 'bg-amber-50 text-amber-900')
                        }
                      >
                        {show(k, row[k])}
                      </span>
                    ) : (
                      show(k, row[k])
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
export function InsightRecords() {
  const [params, update] = useSearchParams();
  const id = params.get('id') ?? 'billing',
    [source, filter = ''] = id.split(':');
  const r = {
    from: params.get('from') ?? ranges()['This month'].from,
    to: params.get('to') ?? day(),
  };
  const [fields, set] = useState<Record<string, string>>(() =>
      params.get('customer')
        ? { customer: params.get('customer')! }
        : ({} as Record<string, string>),
    ),
    [failure, error] = useState('');
  const page = Math.max(1, Number(params.get('page')) || 1);
  function move(n: number) {
    update({ ...r, id, page: String(n) }, { replace: true });
  }
  const delayed = useDelay(JSON.stringify(fields));
  const path =
    base +
    'records?' +
    new URLSearchParams({
      ...r,
      source,
      filter: filter === 'partial' ? '' : filter,
      ...(['method', 'employee', 'plan', 'verification', 'additions'].includes(filter)
        ? { sort: 'count' }
        : {}),
      ...JSON.parse(delayed),
      ...(filter === 'partial' ? { status: 'PARTIALLY_PAID' } : {}),
      page: String(page),
    });
  const result = useQuery({
    queryKey: ['insight-records', path],
    queryFn: () => authenticatedApiRequest<{ rows: Row[]; summary: Metrics }>(path),
    retry: false,
  });
  async function download(format: string) {
    try {
      error('');
      const blob = await authenticatedApiDownload(path + '&format=' + format),
        a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'VRK-' + source + '.' + format;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      error((e as Error).message);
    }
  }
  const grouped = ['method', 'employee', 'plan', 'verification', 'additions'].includes(filter);
  const current =
    source === 'outstanding' ||
    (source === 'pending' && !filter) ||
    (source === 'customers' && filter !== 'new') ||
    (source === 'subscriptions' && filter !== 'renewed');
  return (
    <div className="bi">
      <div className="bi-row">
        <Link to="/admin">← Dashboard</Link>
        <Link to="/admin/reports">All reports</Link>
      </div>
      <h1>{categories[id]}</h1>
      <div className="bi-tools print:hidden">
        <select
          aria-label="Report"
          value={id}
          onChange={(e) => {
            set({});
            error('');
            update({ ...r, id: e.target.value });
          }}
        >
          {Object.entries(categories).map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
        </select>
        {current ? (
          <small>Current records · IST</small>
        ) : (
          <Dates value={r} set={(v) => update({ ...v, id })} />
        )}
      </div>
      <article className="bi-panel">
        <div className="bi-tools print:hidden">
          {[
            'search',
            ...([
              'billing',
              'payments',
              'refunds',
              'pending',
              'rejected',
              'subscriptions',
              'outstanding',
            ].includes(source)
              ? ['customer']
              : []),
            ...(['payments', 'refunds', 'activity', 'salaries'].includes(source)
              ? ['employee']
              : []),
            ...(['billing', 'subscriptions', 'customers', 'outstanding'].includes(source)
              ? ['plan']
              : []),
            ...(['payments', 'refunds'].includes(source) ? ['method'] : []),
            ...(filter === 'partial' || source === 'activity' ? [] : ['status']),
          ].map((k) => (
            <input
              key={k}
              aria-label={label(k)}
              placeholder={
                k === 'search' && source === 'outstanding' ? 'Customer, ID or shop' : label(k)
              }
              value={fields[k] ?? ''}
              maxLength={k === 'status' || k === 'method' ? 32 : 80}
              onChange={(e) => {
                set({
                  ...fields,
                  [k]: ['status', 'method'].includes(k)
                    ? e.target.value.toUpperCase()
                    : e.target.value,
                });
                move(1);
              }}
            />
          ))}
          <select
            aria-label="Sort"
            value={fields.sort ?? (grouped ? 'count' : 'date')}
            onChange={(e) => {
              set({ ...fields, sort: e.target.value });
              move(1);
            }}
          >
            {(grouped
              ? ['count', ...(filter === 'additions' ? [] : ['amountPaise'])]
              : [
                  'date',
                  'customer',
                  ...(['activity', 'customers'].includes(source)
                    ? []
                    : [
                        source === 'billing'
                          ? 'billedPaise'
                          : source === 'outstanding'
                            ? 'outstandingPaise'
                            : 'amountPaise',
                      ]),
                ]
            ).map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              set({ ...fields, order: fields.order === 'asc' ? 'desc' : 'asc' });
              move(1);
            }}
          >
            {fields.order === 'asc' ? 'Ascending' : 'Descending'}
          </button>
          {['xlsx', 'csv', 'pdf'].map((f) => (
            <button
              disabled={!result.data?.rows.length || delayed !== JSON.stringify(fields)}
              key={f}
              onClick={() => void download(f)}
            >
              {f.toUpperCase()}
            </button>
          ))}
          <button onClick={() => window.print()}>Print page</button>
        </div>
        {failure && <p role="alert">{failure}</p>}
        {!result.data || result.error ? (
          <Loading error={result.error} retry={() => void result.refetch()} />
        ) : (
          <>
            {source === 'outstanding' ? (
              <OutstandingCustomers rows={result.data.rows} totals={result.data.summary} />
            ) : (
              <>
                <div className="bi-tools my-5">
                  {Object.entries(result.data.summary)
                    .filter(([k]) => k !== '_id')
                    .map(([k, v]) => (
                      <span key={k}>
                        {label(k)} <b>{show(k, v)}</b>
                      </span>
                    ))}
                </div>
                <Rows rows={result.data.rows} source={source} />
              </>
            )}
            <div className="bi-tools mt-4">
              <button disabled={page <= 1} onClick={() => move(page - 1)}>
                Previous
              </button>
              Page {page}
              <button
                disabled={page * 20 >= result.data.summary.count}
                onClick={() => move(page + 1)}
              >
                Next
              </button>
            </div>
          </>
        )}
      </article>
    </div>
  );
}
