import { fetchPaymentInvoices } from '@/features/finance/paid-invoices-page';
import { motion, useReducedMotion } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CalendarClock,
  CreditCard,
  FileText,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { Badge, EmptyState, ErrorState, Panel, Skeleton } from '@/components/ui/primitives';
import { getCurrentUser } from '@/features/auth/auth-api';
import {
  fetchCustomers,
  fetchOwnCustomer,
  fetchOwnEmployeeProfile,
} from '@/features/customers/customer-api';
import { fetchBillingOverview, fetchInvoices, fetchNotifications, fetchPayments, invoiceRouteId } from '@/features/finance/finance-api';
import { fetchSubscriptions } from '@/features/subscriptions/subscription-api';
import { PasswordManagementPanel } from '@/features/auth/password-management-panel';
import type { PortalRole } from './portal-layout';

const money = (paise: number) => {
  const amount = BigInt(Math.max(0, Math.trunc(paise || 0)));
  return `₹${new Intl.NumberFormat('en-IN').format(amount / 100n)}.${String(amount % 100n).padStart(2, '0')}`;
};
const date = (value?: string) =>
  value
    ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(
        new Date(value),
      )
    : '—';

function Stat({
  label,
  value,
  icon: Icon,
  note,
}: {
  label: string;
  value: string;
  icon: typeof Users;
  note?: string;
}) {
  return (
    <Panel className="p-5">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-bold text-slate-900">{value}</p>
          {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
        </div>
        <span className="grid size-10 place-items-center rounded-xl bg-red-50 text-[#C8102E]">
          <Icon size={19} />
        </span>
      </div>
    </Panel>
  );
}

export function PortalDashboard({ role }: { role: PortalRole }) {
  const reduceMotion = useReducedMotion();
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const own = useQuery({
    queryKey: ['own-customer'],
    queryFn: fetchOwnCustomer,
    enabled: role === 'CUSTOMER',
  });
  const ownEmployee = useQuery({
    queryKey: ['own-employee-profile'],
    queryFn: fetchOwnEmployeeProfile,
    enabled: role === 'EMPLOYEE',
  });
  const canCustomerRead =
    role === 'CUSTOMER' || user.data?.permissions?.includes('customers:read') === true;
  const canSubsRead =
    role === 'CUSTOMER' || user.data?.permissions?.includes('subscriptions:read') === true;
  const canFinanceRead =
    role === 'CUSTOMER' || user.data?.permissions?.includes('finance:read') === true;
  const canVerify = user.data?.permissions?.includes('payments:verify') === true;
  const billing = useQuery({
    queryKey: ['billing-overview'],
    queryFn: fetchBillingOverview,
    enabled: canFinanceRead || canVerify,
  });
  const customers = useQuery({
    queryKey: ['portal-assigned-customers'],
    queryFn: () => fetchCustomers({ q: '', status: 'ACTIVE', page: 1, limit: 6 }),
    enabled: role === 'EMPLOYEE' && canCustomerRead,
  });
  const subscriptions = useQuery({
    queryKey: ['portal-subscriptions'],
    queryFn: () => fetchSubscriptions(),
    enabled: canSubsRead,
  });
  const invoices = useQuery({
    queryKey: ['portal-invoices'],
    queryFn: fetchInvoices,
    enabled: canFinanceRead,
  });
  const issued = useQuery({
    queryKey: ['issued-invoices', 'customer'],
    queryFn: fetchPaymentInvoices,
    enabled: role === 'CUSTOMER',
  });
  const payments = useQuery({
    queryKey: ['portal-payments'],
    queryFn: fetchPayments,
    enabled: canFinanceRead,
  });
  const notices = useQuery({
    queryKey: ['notifications'],
    queryFn: fetchNotifications,
    enabled: role === 'CUSTOMER',
  });
  const activeSubs = subscriptions.data?.items.filter((item) => item.status === 'ACTIVE') ?? [];
  const upcomingSubs = subscriptions.data?.items.filter((item) => item.status === 'UPCOMING') ?? [];
  const paidPaise =
    payments.data?.items
      .filter((item) => item.status === 'SUCCEEDED')
      .reduce((sum, item) => sum + item.amountPaise, 0) ?? 0;
  const statement = invoices.data?.items.find((invoice) => invoice.subscriptionPeriods);
  const outstanding = billing.data?.outstandingPaise;
  const loading =
    user.isLoading ||
    (role === 'CUSTOMER' && own.isLoading) ||
    (role === 'EMPLOYEE' && ownEmployee.isLoading) ||
    (canSubsRead && subscriptions.isLoading) ||
    (canFinanceRead && (invoices.isLoading || payments.isLoading)) ||
    (role === 'EMPLOYEE' && canCustomerRead && customers.isLoading);
  const failed =
    user.isError ||
    (role === 'CUSTOMER' && own.isError) ||
    (role === 'EMPLOYEE' && ownEmployee.isError) ||
    (canSubsRead && subscriptions.isError) ||
    (canFinanceRead && (invoices.isError || payments.isError)) ||
    (role === 'EMPLOYEE' && canCustomerRead && customers.isError);
  const retry = () => {
    void own.refetch();
    void ownEmployee.refetch();
    void subscriptions.refetch();
    void invoices.refetch();
    if (canFinanceRead || canVerify) void billing.refetch();
    void payments.refetch();
    void customers.refetch();
  };
  if (loading)
    return (
      <div className="space-y-6" aria-label="Loading portal dashboard">
        <Skeleton className="h-12 w-64" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[1, 2, 3, 4].map((item) => (
            <Skeleton key={item} className="h-32" />
          ))}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  if (failed) return <ErrorState retry={retry} />;

  return (
    <main className="space-y-6">
      {role === 'EMPLOYEE' && <EnquiryDashboardCards role="EMPLOYEE" />}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[.18em] text-[#C8102E]">
            {role === 'EMPLOYEE' ? 'Employee workspace' : 'Customer portal'}
          </p>
          <h1 className="mt-2 text-3xl font-bold">
            {role === 'EMPLOYEE'
              ? 'Overview'
              : `Welcome, ${own.data?.customer.displayName ?? 'back'}`}
          </h1>
          <p className="mt-2 text-sm text-slate-500">
            Your portal data is loaded from your authorized account records.
          </p>
          {role === 'EMPLOYEE' && ownEmployee.data && (
            <p className="mt-2 text-sm font-semibold text-slate-700">
              Employee ID · {ownEmployee.data.profile.employeeCode}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          {role === 'CUSTOMER' && (
            <Link
              to="/portal/payments"
              className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-action px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
            >
              <CreditCard size={16} /> Payments <ArrowRight size={16} />
            </Link>
          )}
          <Badge tone="green">Live account data</Badge>
        </div>
      </header>
      {role === 'EMPLOYEE' ? (
        <>
          <motion.section
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
            className="relative overflow-hidden rounded-3xl bg-[#17181C] px-6 py-7 text-white shadow-lg sm:px-9 sm:py-9"
          >
            <motion.div
              aria-hidden="true"
              className="absolute -right-16 -top-28 size-80 rounded-full bg-[#C8102E]/25 blur-3xl"
              animate={
                reduceMotion
                  ? { opacity: 0.65 }
                  : { scale: [0.92, 1.08, 0.92], opacity: [0.55, 0.9, 0.55] }
              }
              transition={
                reduceMotion ? undefined : { duration: 8, repeat: Infinity, ease: 'easeInOut' }
              }
            />
            <div className="relative flex flex-wrap items-end justify-between gap-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[.18em] text-rose-300">
                  Business at a glance
                </p>
                <h2 className="mt-2 text-2xl font-bold sm:text-3xl">
                  Good to see you, {user.data?.displayName ?? 'Team member'}
                </h2>
                <p className="mt-2 max-w-xl text-sm text-slate-300">
                  Your assigned work, customer activity and approved workspace updates in one place.
                </p>
              </div>
              {canCustomerRead && (
                <Link
                  to="/employee/customers"
                  className="inline-flex items-center gap-2 rounded-xl border border-white/20 px-4 py-2.5 text-sm font-semibold transition hover:bg-white/10"
                >
                  View customers <ArrowRight size={16} />
                </Link>
              )}
            </div>
          </motion.section>
          <motion.div
            initial="hidden"
            animate="show"
            variants={{ hidden: {}, show: { transition: { staggerChildren: 0.08 } } }}
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
          >
            {canCustomerRead && (
              <motion.div
                variants={{ hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } }}
                whileHover={{ y: -3 }}
                transition={{ duration: 0.2 }}
              >
                <Stat
                  label="Assigned active customers"
                  value={String(customers.data?.pagination.total ?? 0)}
                  icon={Users}
                />
              </motion.div>
            )}
            {canSubsRead && (
              <motion.div
                variants={{ hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } }}
                whileHover={{ y: -3 }}
                transition={{ duration: 0.2 }}
              >
                <Stat
                  label="Active subscriptions"
                  value={String(activeSubs.length)}
                  icon={ShieldCheck}
                  note={`${upcomingSubs.length} upcoming`}
                />
              </motion.div>
            )}
            {canFinanceRead && (
              <motion.div
                variants={{ hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } }}
                whileHover={{ y: -3 }}
                transition={{ duration: 0.2 }}
              >
                <Stat
                  label="Payments collected"
                  value={money(paidPaise)}
                  icon={Wallet}
                  note="Successful records only"
                />
              </motion.div>
            )}
            {canFinanceRead && (
              <motion.div
                variants={{ hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } }}
                whileHover={{ y: -3 }}
                transition={{ duration: 0.2 }}
              >
                <Stat label="Outstanding balance" value={outstanding === undefined ? '—' : money(outstanding)}
                  note={`${billing.data?.pendingMonths ?? '—'} pending subscription months`} icon={CreditCard} />
              </motion.div>
            )}
          </motion.div>
          {canVerify && (
            <Link to="/employee/payment-verification">
              <Stat label="Pending payment verifications" value={String(billing.data?.pendingVerification ?? '—')} icon={CreditCard} />
            </Link>
          )}
          {canCustomerRead && (
            <Panel className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-100 p-5">
                <div>
                  <h2 className="font-semibold">Assigned customers</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Active customer records assigned to your account.
                  </p>
                </div>
                <Link
                  className="inline-flex items-center gap-2 text-sm font-semibold text-[#C8102E]"
                  to="/employee/customers"
                >
                  View all <ArrowRight size={16} />
                </Link>
              </div>
              {customers.data?.items.length ? (
                <div className="divide-y divide-slate-100">
                  {customers.data.items.map((customer) => (
                    <Link
                      key={customer.id}
                      to={`/employee/customers/${customer.id}`}
                      className="flex items-center justify-between gap-3 px-5 py-4 hover:bg-slate-50"
                    >
                      <div>
                        <p className="font-semibold">{customer.displayName}</p>
                        <p className="mt-1 text-sm text-slate-500">
                          {customer.email ?? customer.phone ?? 'Contact details unavailable'}
                        </p>
                      </div>
                      <Badge tone="green">{customer.status}</Badge>
                    </Link>
                  ))}
                </div>
              ) : (
                <EmptyState
                  title="No assigned customers"
                  description="Customers assigned to your employee account will appear here."
                />
              )}
            </Panel>
          )}
          {canFinanceRead && (
            <Panel className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-100 p-5">
                <div>
                  <h2 className="font-semibold">Collection history</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Recent successful and failed payment records.
                  </p>
                </div>
                <Link className="text-sm font-semibold text-[#C8102E]" to="/employee/collections">
                  Open collections
                </Link>
              </div>
              {payments.data?.items.length ? (
                <div className="divide-y divide-slate-100">
                  {payments.data.items.slice(0, 5).map((payment) => (
                    <div key={payment.id} className="flex justify-between gap-3 px-5 py-4">
                      <div>
                        <p className="font-semibold">{money(payment.amountPaise)}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          {payment.method.replaceAll('_', ' ')} · {date(payment.createdAt)}
                        </p>
                      </div>
                      <Badge tone={payment.status === 'SUCCEEDED' ? 'green' : 'amber'}>
                        {payment.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState
                  title="No collection records"
                  description="Authorized payment records will show here."
                />
              )}
            </Panel>
          )}
        </>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat
              label="Outstanding balance"
              value={outstanding === undefined ? '—' : money(outstanding)}
              icon={Wallet}
              note={`${billing.data?.pendingMonths ?? '—'} pending subscription months`}
            />
            <Stat
              label="Active subscriptions"
              value={String(activeSubs.length)}
              icon={ShieldCheck}
              note={`${upcomingSubs.length} upcoming`}
            />
            <Stat label="Invoices" value={String(issued.data?.items.length ?? 0)} icon={FileText} />
            <Stat
              label="Total approved payments"
              value={billing.data?.approvedPaymentPaise === undefined ? '—' : money(billing.data.approvedPaymentPaise)}
              icon={CreditCard}
            />
          </div>
          {statement && (
            <Link to={`/portal/payments/dues/${invoiceRouteId(statement)}`}>
              <Stat label="Subscription statement" value={money(statement.outstandingPaise ?? 0)}
                note={statement.invoiceNumber} icon={FileText} />
            </Link>
          )}
          <Panel className="grid gap-4 p-5 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Customer ID
              </p>
              <p className="mt-1 font-mono font-semibold text-[#C8102E]">
                {own.data?.customer.customerNumber ?? 'Pending backfill'}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Shop name
              </p>
              <p className="mt-1 font-medium">{own.data?.customer.shopName ?? 'Not provided'}</p>
            </div>
            <div className="sm:col-span-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Shop address
              </p>
              <p className="mt-1 whitespace-pre-line text-sm text-slate-700">
                {own.data?.customer.shopAddress ?? 'Not provided'}
              </p>
            </div>
          </Panel>
          {activeSubs.length > 0 && (
            <Panel className="p-5">
              <div className="flex items-start gap-3">
                <CalendarClock className="mt-0.5 text-[#C8102E]" />
                <div>
                  <h2 className="font-semibold">Subscription expiry</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    {activeSubs
                      .map(
                        (sub) =>
                          `${typeof sub.planId === 'object' ? sub.planId.name : 'Subscription'} expires ${date(sub.endsAt)}`,
                      )
                      .join(' · ')}
                  </p>
                </div>
              </div>
            </Panel>
          )}
          <div className="grid gap-6 xl:grid-cols-2">
            <Panel className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-100 p-5">
                <h2 className="font-semibold">Recent invoices</h2>
                <Link className="text-sm font-semibold text-[#C8102E]" to="/portal/invoices">
                  View all
                </Link>
              </div>
              {issued.data?.items.length ? (
                <div className="divide-y divide-slate-100">
                  {issued.data.items.slice(0, 5).map((invoice) => (
                    <div
                      key={invoice.invoiceNumber}
                      className="flex items-center justify-between gap-3 px-5 py-4"
                    >
                      <div>
                        <p className="font-semibold">{invoice.invoiceNumber}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          Issued {date(invoice.issuedAt)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">{money(invoice.totalPaise)}</p>
                        <Badge tone={invoice.status === 'PAID' ? 'green' : 'amber'}>
                          {invoice.status}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState
                  title="No invoices yet"
                  description="Invoices issued to your account will appear here."
                />
              )}
            </Panel>
          </div>
          <Panel className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 p-5">
              <h2 className="font-semibold">Notifications</h2>
              <span className="text-xs text-slate-500">Recent account updates</span>
            </div>
            {notices.data?.items.length ? (
              <div className="divide-y divide-slate-100">
                {notices.data.items.slice(0, 5).map((notice) => (
                  <div key={notice.id} className="px-5 py-4">
                    <p className="text-sm">{notice.message ?? notice.type.replaceAll('_', ' ')}</p>
                    <p className="mt-1 text-xs text-slate-500">{date(notice.createdAt)}</p>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                title="No notifications"
                description="Payment and subscription updates will appear here."
              />
            )}
          </Panel>
        </>
      )}
    </main>
  );
}

export function EmployeeProfilePage() {
  const profile = useQuery({ queryKey: ['employee-profile'], queryFn: fetchOwnEmployeeProfile });
  if (profile.isLoading) return <Skeleton className="h-80" />;
  if (profile.isError || !profile.data) return <ErrorState retry={() => void profile.refetch()} />;
  const employee = profile.data.profile;
  return (
    <main className="space-y-6">
      <header>
        <p className="text-xs font-bold uppercase tracking-[.18em] text-[#C8102E]">
          Employee account
        </p>
        <h1 className="mt-2 text-3xl font-bold">Profile & security</h1>
        <p className="mt-2 text-sm text-slate-500">Your profile is managed by an administrator.</p>
      </header>
      <Panel className="p-5">
        <h2 className="text-lg font-semibold">Personal details</h2>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-slate-500">Name</dt>
            <dd className="mt-1 font-medium">{employee.displayName}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Employee ID</dt>
            <dd className="mt-1 font-semibold">{employee.employeeCode}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Phone</dt>
            <dd className="mt-1 font-medium">{employee.phone || 'Not provided'}</dd>
          </div>
        </dl>
      </Panel>
      <PasswordManagementPanel />
      <Panel className="p-5">
        <h2 className="font-semibold">Your permissions</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {employee.permissions.length ? (
            employee.permissions.map((permission) => (
              <Badge key={permission} tone="slate">
                {permission}
              </Badge>
            ))
          ) : (
            <p className="text-sm text-slate-500">
              No additional employee permissions are enabled.
            </p>
          )}
        </div>
      </Panel>
    </main>
  );
}
import { EnquiryDashboardCards } from '@/features/enquiries/enquiry-dashboard-cards';
