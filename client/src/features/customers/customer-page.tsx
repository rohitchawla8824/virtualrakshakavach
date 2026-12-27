import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  KeyRound,
  Mail,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  UserX,
} from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Panel,
  Skeleton,
} from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { BackButton } from '@/components/ui/back-button';
import { PasswordManagementPanel } from '@/features/auth/password-management-panel';
import { getCurrentUser } from '@/features/auth/auth-api';
import {
  archiveCustomer,
  unarchiveCustomer,
  permanentlyDeleteCustomer,
  cancelReferral,
  correctReferrer,
  createCustomer,
  createCustomerAccount,
  fetchAssignableEmployees,
  fetchCustomer,
  fetchCustomerRecords,
  fetchCustomers,
  fetchOwnCustomer,
  fetchReferrers,
  setCustomerStatus,
  resetCustomerPassword,
  requestCustomerEmailChange,
  updateCustomer,
  type CustomerRecord,
  type CustomerAccountActivation,
  type EmployeeOption,
} from './customer-api';
import { fetchPlans, type Plan } from '@/features/subscriptions/subscription-api';

type WorkspaceRole = 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER';
export type CustomerFormValues = {
  displayName: string;
  shopName: string;
  shopAddress: string;
  email: string;
  phone: string;
  password?: string;
  confirmPassword?: string;
  subscriptionPlanId: string;
  referredByCustomerId?: string;
  customPlan?: { name: string; durationMonths: number; amountPaise: number };
  durationMonths?: number;
  pricePerCameraPaise?: number;
  cameraCount: number;
  subscriptionStartsAt: string;
  installationChargePaise?: number;
  assignedEmployeeIds: string[];
  primaryEmployeeId: string;
};
type CustomerEditorProps = {
  role: WorkspaceRole;
  customer?: CustomerRecord;
  prefill?: Partial<Pick<CustomerFormValues, 'displayName' | 'shopName' | 'shopAddress' | 'email' | 'phone' | 'cameraCount'>>;
  installationChargeEditable: boolean;
  cameraEditable: boolean;
  onClose: () => void;
  onSave: (values: CustomerFormValues, customer?: CustomerRecord) => Promise<void>;
};

function ReferralDetails({ customer, canCancel }: { customer: CustomerRecord; canCancel: boolean }) {
  const referral = customer.referral!;
  const query = useQueryClient();
  const { show } = useToasts();
  const [action, setAction] = useState<'cancel' | 'correct' | null>(null);
  const [reason, setReason] = useState('');
  const [search, setSearch] = useState('');
  const [referrerId, setReferrerId] = useState('');
  const referrerQuery = useDebouncedValue(search.trim());
  const referrers = useQuery({
    queryKey: ['eligible-referrers', referrerQuery],
    queryFn: ({ signal }) => fetchReferrers(referrerQuery, signal),
    enabled: canCancel && action === 'correct',
  });
  const save = useMutation({
    mutationFn: async () => {
      if (action === 'correct') await correctReferrer(customer.id, referrerId, reason);
      else await cancelReferral(customer.id, reason);
    },
    onSuccess: async () => {
      show(action === 'correct' ? 'Referrer corrected.' : 'Referral benefit cancelled.', 'success');
      setAction(null);
      setReason('');
      await Promise.all([
        query.invalidateQueries({ queryKey: ['customers'] }),
        query.invalidateQueries({ queryKey: ['reports'] }),
        query.invalidateQueries({ queryKey: ['subscriptions'] }),
      ]);
    },
    onError: (error) => show(error instanceof Error ? error.message : 'Referral update failed.', 'error'),
  });
  const date = (value?: string) => value ? new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeZone: 'Asia/Kolkata',
  }).format(new Date(value)) : 'Pending';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const status = referral.rewardStatus?.toLowerCase() ?? (referral.cancelledAt ? 'Cancelled' : referral.billedAt ? 'Completed'
    : Date.parse(referral.startsAt ?? '') > now ? 'Scheduled' : Date.parse(referral.endsAt ?? '') <= now
      ? (referral.complimentaryOnly ? 'Completed' : 'Billing due') : 'Complimentary');
  const details = [
    ['Referred by', referral.referrerName],
    ['Referrer Customer ID', referral.referrerNumber],
    ['Referral date', date(referral.appliedAt)],
    ['Free subscription', referral.rewardRecipient === 'REFERRER' ? '1 month for the referrer' : '1 month'],
    ['Complimentary start', date(referral.startsAt)],
    ['Complimentary end', date(referral.rewardRecipient === 'REFERRER' && referral.endsAt
      ? new Date(Date.parse(referral.endsAt) - 1).toISOString() : referral.endsAt)],
    ...(!referral.rewardRecipient && !referral.complimentaryOnly ? [['First billing date', date(referral.nextBillingAt ?? referral.endsAt)]] : []),
    ['Installation', referral.installationWaived ? 'Free (Company Sponsored)' : 'Standard charge'],
    ...(canCancel && referral.installationWaived
      ? [['Sponsored installation cost', formatRupees(referral.sponsoredInstallationPaise)]]
      : []),
  ];
  return (
    <Panel className="mb-5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Referral Details</h2>
        <Badge tone={referral.cancelledAt ? 'slate' : 'green'}>{status}</Badge>
      </div>
      <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {details.map(([label, value]) => (
          <div key={label}><dt className="font-medium text-slate-500">{label}</dt><dd className="break-words">{value}</dd></div>
        ))}
      </dl>
      {canCancel && !customer.archivedAt && !referral.cancelledAt && !referral.billedAt && (!referral.endsAt || Date.parse(referral.endsAt) > now) &&
        (action ? (
          <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
            {action === 'correct' && (
              <>
                <Field label="Find replacement referrer" value={search} maxLength={100}
                  onChange={(event) => { setSearch(event.target.value); setReferrerId(''); }} />
                <label className="block text-sm font-medium">
                  Referring customer
                  <select className="field mt-1 w-full rounded-xl border p-2.5" value={referrerId}
                    required onChange={(event) => setReferrerId(event.target.value)}>
                    <option value="">Select an eligible customer</option>
                    {referrers.data?.items.filter((item) => item.id !== customer.id && item.customerNumber !== referral.referrerNumber)
                      .map((item) => <option key={item.id} value={item.id}>{item.name} · {item.customerNumber}</option>)}
                  </select>
                </label>
              </>
            )}
            <Field label={action === 'correct' ? 'Reason for correcting the referrer' : 'Reason for cancelling the referral'} value={reason}
              onChange={(event) => setReason(event.target.value)} required minLength={3} maxLength={500} />
            {action === 'cancel' && (
              <p className="text-sm">
                {referral.rewardRecipient === 'REFERRER' ? 'Cancelling removes the referrer’s remaining credit. The sponsored installation stays recorded.'
                  : referral.complimentaryOnly
                  ? 'Cancelling ends the complimentary period.'
                  : 'Cancelling ends the complimentary period and moves normal billing forward.'}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant={action === 'cancel' ? 'danger' : 'primary'} type="submit" disabled={save.isPending}>
                {action === 'cancel' ? 'Confirm cancellation' : 'Save referrer'}
              </Button>
              <Button variant="secondary" type="button" onClick={() => { setAction(null); setReason(''); }}>Keep referral</Button>
            </div>
          </form>
        ) : (
          <div className="mt-4 flex flex-wrap gap-2">
            {!referral.rewardRecipient && <Button variant="secondary" onClick={() => setAction('correct')}>Correct referrer</Button>}
            <Button variant="secondary" onClick={() => setAction('cancel')}>Cancel referral benefit</Button>
          </div>
        ))}
    </Panel>
  );
}

const formatRupees = (paise: unknown) =>
  typeof paise === 'number'
    ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100)
    : '—';

function moneyInput(paise: number) {
  const amount = BigInt(paise);
  return `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;
}

function rupeesToPaise(value: string, field = 'installation charge') {
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(value))
    throw new Error(`Enter a valid ${field} with up to two decimal places.`);
  const [rupees, decimal = ''] = value.split('.');
  const paise = BigInt(rupees) * 100n + BigInt(decimal.padEnd(2, '0'));
  if (paise > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Amount is too large.');
  return Number(paise);
}

function calculatePlanEnd(startDate: string, plan: Plan) {
  const date = new Date(`${startDate}T12:00:00Z`);
  if (plan.duration === 'CUSTOM')
    date.setUTCDate(date.getUTCDate() + (plan.customDurationDays ?? 0));
  else {
    const months = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 }[plan.duration];
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + months);
    const lastDay = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    ).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));
  }
  return date;
}
function calculateMonthsEnd(startDate: string, months: number) {
  const date = new Date(`${startDate}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || !Number.isInteger(months) || months < 1) return '';
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  date.setUTCDate(
    Math.min(
      day,
      new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(),
    ),
  );
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(
    date,
  );
}

const formatDate = (value: unknown) => {
  if (typeof value !== 'string') return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(
        date,
      );
};

function employeeId(employee: EmployeeOption | string) {
  return typeof employee === 'string' ? employee : employee.id;
}

function employeeName(employee: EmployeeOption | string) {
  return typeof employee === 'string' ? 'Assigned employee' : employee.displayName;
}

function requestDiagnostic(error: unknown) {
  if (typeof error !== 'object' || error === null || !('status' in error)) return '';
  return [
    typeof error.status === 'number' ? `HTTP ${error.status}` : undefined,
    'code' in error && (typeof error.code === 'string' || typeof error.code === 'number')
      ? String(error.code)
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function CustomerEditor({
  role,
  customer,
  prefill,
  installationChargeEditable,
  cameraEditable,
  onClose,
  onSave,
}: CustomerEditorProps) {
  const isAdmin = role === 'ADMIN';
  const isCreate = !customer;
  const [referred, setReferred] = useState(false);
  const [referrerSearch, setReferrerSearch] = useState('');
  const [referrerId, setReferrerId] = useState('');
  const referrerQuery = useDebouncedValue(referrerSearch.trim());
  const referrers = useQuery({
    queryKey: ['eligible-referrers', referrerQuery],
    queryFn: ({ signal }) => fetchReferrers(referrerQuery, signal),
    enabled: isCreate && referred,
  });
  const [displayName, setDisplayName] = useState(customer?.displayName ?? prefill?.displayName ?? '');
  const [shopName, setShopName] = useState(customer?.shopName ?? prefill?.shopName ?? '');
  const [shopAddress, setShopAddress] = useState(customer?.shopAddress ?? prefill?.shopAddress ?? '');
  const [email, setEmail] = useState(customer?.email ?? prefill?.email ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? prefill?.phone ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [subscriptionPlanId, setSubscriptionPlanId] = useState('');
  const [customPlanName, setCustomPlanName] = useState('');
  const [durationMonths, setDurationMonths] = useState('');
  const [pricePerCamera, setPricePerCamera] = useState('');
  const [cameraCount, setCameraCount] = useState((customer?.cameraCount ?? prefill?.cameraCount)?.toString() ?? '');
  const [subscriptionStartsAt, setSubscriptionStartsAt] = useState(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
  );
  const [installationCharge, setInstallationCharge] = useState(
    moneyInput(customer?.installationChargePaise ?? 0),
  );
  const [assignedEmployeeIds, setAssignedEmployeeIds] = useState(
    customer?.assignedEmployeeIds?.map(employeeId) ?? [],
  );
  const [primaryEmployeeId, setPrimaryEmployeeId] = useState(
    customer?.primaryEmployeeId ? employeeId(customer.primaryEmployeeId) : '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [duplicateEmail, setDuplicateEmail] = useState(false);
  const employees = useQuery({
    queryKey: ['employees', 'assignable'],
    queryFn: fetchAssignableEmployees,
    enabled: isAdmin,
  });
  const plans = useQuery({
    queryKey: ['subscription-plans'],
    queryFn: fetchPlans,
    enabled: isCreate,
  });
  const selectedPlan = plans.data?.items.find((plan) => plan.id === subscriptionPlanId);
  const isCustomPlan = subscriptionPlanId === 'CUSTOM';
  const legacyDaysPlan = selectedPlan?.duration === 'CUSTOM' && !selectedPlan.customDurationMonths;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isCreate && isAdmin) {
      if (password.length < 6 || password.length > 12) {
        setError('Password must be between 6 and 12 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }
    setSaving(true);
    setError('');
    try {
      if (
        isCreate &&
        (!Number.isInteger(Number(cameraCount)) ||
          Number(cameraCount) < 1 ||
          Number(cameraCount) > 100000 ||
          !subscriptionPlanId)
      )
        throw new Error('Choose a plan and enter a positive whole camera count.');
      if (
        isCreate &&
        (!legacyDaysPlan || durationMonths !== '') &&
        (!Number.isInteger(Number(durationMonths)) ||
          Number(durationMonths) < 1 ||
          Number(durationMonths) > 120)
      )
        throw new Error('Duration must be 1 to 120 whole months.');
      if (isCreate && referred && !referrerId) throw new Error('Select an eligible referring customer.');
      const selectedPrice = isCreate
        ? rupeesToPaise(pricePerCamera, 'subscription amount')
        : undefined;
      await onSave(
        {
          displayName,
          shopName,
          shopAddress,
          email,
          phone,
          ...(isCreate && isAdmin ? { password, confirmPassword } : {}),
          subscriptionPlanId,
          ...(isCreate && referred && referrerId ? { referredByCustomerId: referrerId } : {}),
          ...(isCreate
            ? {
                ...(durationMonths ? { durationMonths: Number(durationMonths) } : {}),
                ...(!isCustomPlan ? { pricePerCameraPaise: selectedPrice } : {}),
              }
            : {}),
          ...(isCreate && isCustomPlan
            ? {
                customPlan: {
                  name: customPlanName.trim() || 'Custom Plan',
                  durationMonths: Number(durationMonths),
                  amountPaise: selectedPrice!,
                },
              }
            : {}),
          cameraCount: cameraCount ? Number(cameraCount) : 0,
          subscriptionStartsAt: new Date(`${subscriptionStartsAt}T12:00:00+05:30`).toISOString(),
          ...(installationChargeEditable
            ? { installationChargePaise: rupeesToPaise(installationCharge) }
            : {}),
          assignedEmployeeIds,
          primaryEmployeeId,
        },
        customer,
      );
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Customer could not be saved.');
      setDuplicateEmail(
        typeof saveError === 'object' &&
          saveError !== null &&
          'code' in saveError &&
          saveError.code === 'ACCOUNT_EXISTS',
      );
    } finally {
      setSaving(false);
    }
  }

  function toggleEmployee(id: string) {
    setAssignedEmployeeIds((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      if (!next.includes(primaryEmployeeId)) setPrimaryEmployeeId(next[0] ?? '');
      return next;
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/50 p-3 sm:p-5"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="customer-editor-title"
        onSubmit={submit}
        className="max-h-full min-h-0 w-full max-w-xl overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-7"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="customer-editor-title" className="text-xl font-bold text-slate-900">
              {isCreate ? 'Add customer' : 'Edit customer'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              {isCreate
                ? isAdmin
                  ? 'Create the customer profile and login with a staff-set password. Email is optional.'
                  : 'Create a customer profile. An Admin can create the customer login separately.'
                : customer?.hasLogin
                  ? 'Login email changes require confirmation at the new address. Email remains optional.'
                  : 'Email is an optional contact address for this customer record.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-slate-500 hover:bg-slate-100"
            aria-label="Close customer form"
          >
            ×
          </button>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field
            label="Customer name"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value.toUpperCase())}
            required
            maxLength={160}
          />
          <Field
            label="Email address"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setError('');
              setDuplicateEmail(false);
            }}
            required={customer?.hasLogin === true && Boolean(customer.email)}
            maxLength={254}
            placeholder="Optional"
            autoComplete="off"
          />
          <Field
            label={referred ? 'Phone' : 'Phone (optional)'}
            required={referred}
            type="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            maxLength={32}
          />
          {isCreate && isAdmin && (
            <>
              <Field
                label="Login password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                minLength={6}
                maxLength={12}
                autoComplete="new-password"
              />
              <Field
                label="Confirm login password"
                type="password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                required
                minLength={6}
                maxLength={12}
                autoComplete="new-password"
              />
            </>
          )}
          {role !== 'CUSTOMER' && (
            <>
              <Field
                label="Shop name (optional)"
                value={shopName}
                onChange={(event) => setShopName(event.target.value)}
                placeholder="Enter shop/business name"
                maxLength={160}
              />
              <label className="block space-y-1.5 text-sm font-medium text-slate-700 sm:col-span-2">
                Shop address (optional)
                <textarea
                  className="field min-h-24 w-full resize-y rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm"
                  value={shopAddress}
                  onChange={(event) => setShopAddress(event.target.value)}
                  placeholder="Enter complete shop address"
                  maxLength={1_000}
                  rows={3}
                />
              </label>
            </>
          )}
          {installationChargeEditable && (
            <Field
              label={referred ? 'Installation cost covered by the company (₹)' : 'Installation charge (₹)'}
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={installationCharge}
              onChange={(event) => setInstallationCharge(event.target.value)}
              placeholder="0.00"
            />
          )}
        </div>
        {isCreate && (
          <section className="my-4 rounded-xl border border-slate-200 p-4">
            <h3 className="font-semibold">Customer Referral</h3>
            <label className="mt-3 block text-sm font-medium">
              Is this customer referred by an existing customer?
              <select className="field mt-1 w-full rounded-xl border p-2.5" value={referred ? 'yes' : 'no'}
                onChange={(event) => {
                  setReferred(event.target.value === 'yes');
                  setReferrerId('');
                  setReferrerSearch('');
                }}>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </select>
            </label>
            {referred && (
              <div className="mt-3 space-y-3">
                <Field label="Search existing customers" placeholder="Customer name or Customer ID"
                  value={referrerSearch} maxLength={100}
                  onChange={(event) => { setReferrerSearch(event.target.value); setReferrerId(''); }} />
                <label className="block text-sm font-medium">
                  Referring customer
                  <select className="field mt-1 w-full rounded-xl border p-2.5" value={referrerId}
                    onChange={(event) => setReferrerId(event.target.value)} required>
                    <option value="">{referrers.isFetching ? 'Searching…' : 'Select an eligible customer'}</option>
                    {referrers.data?.items.map((item) => (
                      <option key={item.id} value={item.id}>{item.name} · {item.customerNumber}</option>
                    ))}
                  </select>
                </label>
                {referrers.isError && <p role="alert" className="text-sm text-red-700">Could not load eligible customers.</p>}
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
                  <p className="font-bold">One complimentary month for the referring customer</p>
                  <p>Installation Charges – Company Sponsored</p>
                </div>
              </div>
            )}
          </section>
        )}
        {!isCreate && cameraEditable && (
          <div className="mt-4">
            <Field
              label="Number of cameras"
              type="number"
              min="1"
              max="100000"
              step="1"
              value={cameraCount}
              onChange={(event) => setCameraCount(event.target.value)}
            />
            <p className="mt-1 text-xs text-slate-500">
              Camera changes apply to the next renewal. Existing subscription and issued invoices
              keep their original pricing.
            </p>
          </div>
        )}
        {isCreate && (
          <section
            className="mt-5 rounded-xl border border-slate-200 p-4"
            aria-labelledby="customer-subscription-title"
          >
            <h3 id="customer-subscription-title" className="text-sm font-semibold text-slate-800">
              Subscription details
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              Select an active plan. An unpaid invoice is generated for the plan amount.
            </p>
            {plans.isLoading ? (
              <Skeleton className="mt-3 h-11" />
            ) : plans.isError ? (
              <div className="mt-3 flex items-center justify-between gap-2 text-sm text-danger">
                <span>Subscription plans could not be loaded.</span>
                <Button type="button" variant="secondary" onClick={() => void plans.refetch()}>
                  Retry
                </Button>
              </div>
            ) : (
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  Subscription plan
                  <select
                    required
                    value={subscriptionPlanId}
                    onChange={(event) => {
                      const id = event.target.value;
                      setSubscriptionPlanId(id);
                      const plan = plans.data?.items.find((item) => item.id === id);
                      setDurationMonths(
                        plan
                          ? String(
                              {
                                MONTHLY: 1,
                                QUARTERLY: 3,
                                HALF_YEARLY: 6,
                                YEARLY: 12,
                                CUSTOM: plan.customDurationMonths ?? '',
                              }[plan.duration],
                            )
                          : '',
                      );
                      setPricePerCamera(plan ? moneyInput(plan.pricePaise) : '');
                    }}
                    className="field w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm"
                  >
                    <option value="">Choose a plan</option>
                    {(plans.data?.items ?? []).map((plan: Plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name} ·{' '}
                        {plan.duration === 'CUSTOM'
                          ? plan.customDurationMonths
                            ? `${plan.customDurationMonths} months`
                            : `${plan.customDurationDays} days`
                          : plan.duration.replaceAll('_', ' ').toLowerCase()}
                      </option>
                    ))}
                    <option value="CUSTOM">Custom Plan</option>
                  </select>
                </label>
                {isCustomPlan && (
                  <Field
                    label="Custom plan name"
                    value={customPlanName}
                    onChange={(event) => setCustomPlanName(event.target.value)}
                    placeholder="Custom Plan"
                  />
                )}
                <Field
                  label="Duration (months)"
                  type="number"
                  min="1"
                  max="120"
                  step="1"
                  required={!legacyDaysPlan}
                  value={durationMonths}
                  onChange={(event) => setDurationMonths(event.target.value)}
                />
                {legacyDaysPlan && (
                  <p className="text-xs text-slate-500">
                    Saved plan duration: {selectedPlan.customDurationDays} days. Leave months blank
                    to keep it.
                  </p>
                )}
                <Field
                  label={isCustomPlan ? 'Subscription Amount (₹)' : 'Base Plan Amount (₹)'}
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={pricePerCamera}
                  onChange={(event) => setPricePerCamera(event.target.value)}
                />
                <Field
                  label="Number of cameras"
                  type="number"
                  min="1"
                  max="100000"
                  step="1"
                  required
                  value={cameraCount}
                  onChange={(event) => setCameraCount(event.target.value)}
                />
                {!isCustomPlan && (
                  <Field
                    label="Subscription Amount (₹)"
                    value={
                      pricePerCamera &&
                      cameraCount &&
                      /^\d+(\.\d{1,2})?$/.test(pricePerCamera) &&
                      /^\d+$/.test(cameraCount)
                        ? formatRupees(rupeesToPaise(pricePerCamera) * Number(cameraCount))
                        : ''
                    }
                    readOnly
                  />
                )}
                <Field
                  label="Subscription start date"
                  type="date"
                  value={subscriptionStartsAt}
                  onChange={(event) => setSubscriptionStartsAt(event.target.value)}
                  required
                />
                <Field
                  label="Subscription end date"
                  value={
                    durationMonths
                      ? calculateMonthsEnd(subscriptionStartsAt, Number(durationMonths))
                      : selectedPlan
                        ? new Intl.DateTimeFormat('en-IN', {
                            dateStyle: 'medium',
                            timeZone: 'Asia/Kolkata',
                          }).format(calculatePlanEnd(subscriptionStartsAt, selectedPlan))
                        : ''
                  }
                  readOnly
                  placeholder="Calculated from plan duration"
                />
                <Field
                  label="Next due date"
                  value={
                    durationMonths
                      ? calculateMonthsEnd(subscriptionStartsAt, Number(durationMonths))
                      : selectedPlan && legacyDaysPlan
                        ? new Intl.DateTimeFormat('en-IN', {
                            dateStyle: 'medium',
                            timeZone: 'Asia/Kolkata',
                          }).format(calculatePlanEnd(subscriptionStartsAt, selectedPlan))
                        : ''
                  }
                  readOnly
                />
                <div className="sm:col-span-2">
                  <p className="text-xs text-slate-500">
                    Initial status:{' '}
                    {subscriptionStartsAt &&
                    new Date(`${subscriptionStartsAt}T23:59:59+05:30`) < new Date()
                      ? 'Expired'
                      : subscriptionStartsAt > new Date().toISOString().slice(0, 10)
                        ? 'Upcoming'
                        : 'Active'}
                    . Payment remains unpaid until recorded through Finance.
                  </p>
                </div>
              </div>
            )}
          </section>
        )}
        {isAdmin && (
          <div className="mt-5 rounded-xl border border-slate-200 p-4">
            <h3 className="text-sm font-semibold text-slate-800">Employee assignments</h3>
            {employees.isLoading ? (
              <Skeleton className="mt-3 h-10" />
            ) : employees.isError ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p role="alert" className="text-sm text-danger">
                  Employee assignments couldn’t load. You can still create the customer account
                  without an assignment and assign an employee later.
                  {requestDiagnostic(employees.error) && (
                    <span className="mt-1 block text-xs text-slate-600">
                      {requestDiagnostic(employees.error)}
                    </span>
                  )}
                </p>
                <Button type="button" variant="secondary" onClick={() => void employees.refetch()}>
                  Retry assignments
                </Button>
              </div>
            ) : employees.data?.items.length ? (
              <>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {employees.data.items.map((employee) => (
                    <label
                      key={employee.id}
                      className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700"
                    >
                      <input
                        type="checkbox"
                        checked={assignedEmployeeIds.includes(employee.id)}
                        onChange={() => toggleEmployee(employee.id)}
                      />
                      {employee.displayName}
                    </label>
                  ))}
                </div>
                {assignedEmployeeIds.length > 0 && (
                  <label className="mt-3 block space-y-1.5 text-sm font-medium text-slate-700">
                    Primary employee
                    <select
                      value={primaryEmployeeId}
                      onChange={(event) => setPrimaryEmployeeId(event.target.value)}
                      className="field w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm"
                    >
                      <option value="">No primary employee</option>
                      {employees.data.items
                        .filter((item) => assignedEmployeeIds.includes(item.id))
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.displayName}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              </>
            ) : (
              <p className="mt-2 text-sm text-slate-500">
                No active employees are available to assign.
              </p>
            )}
          </div>
        )}
        {role === 'EMPLOYEE' && isCreate && (
          <p className="mt-4 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
            You will be assigned as this customer’s primary employee.
          </p>
        )}
        {error && (
          <div role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-danger">
            <p>{duplicateEmail ? 'This email is already in use by another login.' : error}</p>
            {duplicateEmail && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-600">
                  Email is optional. You can create this customer with their Customer ID login.
                </span>
                {!customer && email.trim() && (
                  <button
                    type="button"
                    className="font-semibold underline underline-offset-2"
                    onClick={() => {
                      setEmail('');
                      setError('');
                      setDuplicateEmail(false);
                    }}
                  >
                    Clear email and retry
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={saving || (isCreate && (!subscriptionPlanId || plans.isLoading || plans.isError || (referred && !referrerId)))}
          >
            {saving ? 'Saving…' : isCreate ? 'Create customer' : 'Save changes'}
          </Button>
        </div>
      </form>
    </div>
  );
}

function RecordList({
  records,
  kind,
}: {
  records: Record<string, unknown>[];
  kind: 'subscriptions' | 'invoices' | 'payments';
}) {
  if (!records.length)
    return (
      <EmptyState
        title={`No ${kind} yet`}
        description="Records from this customer’s account will appear here."
      />
    );
  return (
    <div className="overflow-x-auto">
      <table className="block w-full text-left text-sm md:table">
        <thead className="hidden bg-[#171717] text-xs uppercase tracking-wide text-white md:table-header-group">
          <tr>
            <th className="px-4 py-3">
              {kind === 'invoices' ? 'Invoice' : kind === 'payments' ? 'Payment' : 'Subscription'}
            </th>
            <th className="px-4 py-3">Date / period</th>
            <th className="px-4 py-3">Status</th>
            <th className="px-4 py-3 text-right">Amount</th>
          </tr>
        </thead>
        <tbody className="block divide-y divide-slate-100 md:table-row-group">
          {records.map((record, index) => {
            const id = String(record._id ?? record.id ?? index);
            const plan =
              typeof record.planId === 'object' && record.planId !== null
                ? (record.planId as Record<string, unknown>)
                : undefined;
            const title =
              kind === 'invoices'
                ? String(record.invoiceNumber ?? 'Invoice')
                : kind === 'payments'
                  ? String(record.method ?? 'Payment')
                  : String(record.planNameSnapshot ?? plan?.name ?? 'Subscription');
            const date =
              kind === 'subscriptions'
                ? `${formatDate(record.startsAt)} – ${formatDate(record.endsAt)}`
                : formatDate(record.issuedAt ?? record.receivedAt ?? record.createdAt);
            const status = String(record.status ?? '—');
            const amount =
              kind === 'invoices'
                ? record.totalPaise
                : kind === 'payments'
                  ? record.amountPaise
                  : (record.amountPaise ?? plan?.pricePaise);
            return (
              <tr key={id} className="grid grid-cols-2 gap-1 p-3 md:table-row md:p-0">
                <td className="col-span-2 min-w-0 px-2 py-1 font-semibold text-slate-800 [overflow-wrap:anywhere] md:px-4 md:py-3">
                  {title}
                </td>
                <td className="col-span-2 px-2 py-1 text-slate-600 md:px-4 md:py-3">{date}</td>
                <td className="px-2 py-1 md:px-4 md:py-3">
                  <Badge
                    tone={
                      status === 'ACTIVE' || status === 'PAID' || status === 'SUCCEEDED'
                        ? 'green'
                        : status === 'EXPIRED' || status === 'OVERDUE'
                          ? 'amber'
                          : 'slate'
                    }
                  >
                    {status}
                  </Badge>
                </td>
                <td className="min-w-0 px-2 py-1 text-right font-medium text-slate-800 [overflow-wrap:anywhere] md:px-4 md:py-3">
                  {formatRupees(amount)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RemoveCustomerDialog({
  customer,
  step,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  customer: CustomerRecord;
  step: 1 | 2;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const permanent = Boolean(customer.archivedAt);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    cancel.current?.focus();
  }, [step]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="remove-customer-title"
      aria-describedby="remove-customer-prompt remove-customer-identity"
      className="fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-black/60 sm:p-6"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onCancel();
      }}
    >
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-red-50 text-red-700">
          <Trash2 size={20} aria-hidden="true" />
        </span>
        <h2 id="remove-customer-title" className="text-xl font-bold">
          {permanent ? 'Permanently Delete Customer' : 'Remove Customer'}
        </h2>
      </div>
      <p id="remove-customer-prompt" className="mt-4 text-sm text-slate-700">
        {permanent
          ? step === 1
            ? 'Permanently delete this archived customer’s profile and login?'
            : 'Confirm permanent deletion. This action cannot be undone.'
          : step === 1
          ? 'Are you sure you want to remove this customer?'
          : 'Are you absolutely sure? This action will deactivate customer access.'}
      </p>
      <div
        id="remove-customer-identity"
        className="mt-3 rounded-xl bg-slate-100 p-3 text-sm [overflow-wrap:anywhere]"
      >
        <p className="font-semibold">{customer.displayName}</p>
        <p className="mt-1 text-slate-600">Customer ID: {customer.customerNumber || customer.id}</p>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-700">
          {error}
        </p>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button
          ref={cancel}
          type="button"
          disabled={pending}
          onClick={onCancel}
          className="min-h-11 rounded-xl bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50"
        >
          No, Cancel
        </button>
        <Button
          type="button"
          variant="danger"
          disabled={pending}
          onClick={(event) => {
            if (step === 2 && event.detail > 1) return;
            onConfirm();
          }}
        >
          {pending ? 'Removing…' : step === 1 ? 'Yes, Continue'
            : permanent ? 'Yes, Permanently Delete' : 'Yes, Remove Customer'}
        </Button>
      </div>
    </dialog>
  );
}

export function CustomerManagementPage({ role }: { role: WorkspaceRole }) {
  const { customerId } = useParams();
 const intent=new URLSearchParams(role==='ADMIN'?location.search:'');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { show, view } = useToasts();
  const ownPortal = role === 'CUSTOMER';
  const session = useQuery({
    queryKey: ['auth', 'customer-management-session'],
    queryFn: getCurrentUser,
    enabled: role === 'EMPLOYEE',
    staleTime: 30_000,
  });
  const canReadCustomers =
    role === 'ADMIN' ||
    (role === 'EMPLOYEE' && session.data?.permissions?.includes('customers:read') === true);
  const canCreateCustomers =
    role === 'ADMIN' ||
    (role === 'EMPLOYEE' &&
      session.data?.permissions?.includes('customers:create') === true &&
      session.data?.permissions?.includes('subscriptions:assign') === true);
  const canUpdateCustomer =
    role === 'ADMIN' ||
    (role === 'EMPLOYEE' && session.data?.permissions?.includes('customers:update') === true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [page, setPage] = useState(1);
  const [recordPage, setRecordPage] = useState(1);
  const [tab, setTab] = useState<'overview' | 'subscriptions' | 'invoices' | 'payments'>(
    intent.get('tab')==='payments'?'payments':intent.get('tab')==='subscriptions'?'subscriptions':'overview',
  );
  const [editorOpen, setEditorOpen] = useState(!customerId&&intent.has('add'));
  const [activation, setActivation] = useState<CustomerAccountActivation | null>(null);
  const [loginPasswordOpen, setLoginPasswordOpen] = useState(false);
  const [loginPassword, setLoginPassword] = useState('');
  const [loginPasswordConfirmation, setLoginPasswordConfirmation] = useState('');
  const [resetPasswordOpen, setResetPasswordOpen] = useState(false);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirmation, setResetPasswordConfirmation] = useState('');
  const [removal, setRemoval] = useState<{ customer: CustomerRecord; step: 1 | 2 } | null>(null);

  const listStatus = status === 'ALL' ? 'ACTIVE' : status;
  const searchQuery = useDebouncedValue(search.trim());
  const list = useQuery({
    queryKey: ['customers', { search: searchQuery, status: listStatus, page }],
    queryFn: ({ signal }) =>
      fetchCustomers({ q: searchQuery, status: listStatus, page, limit: 20 }, signal),
    enabled: !ownPortal && !customerId && canReadCustomers && search.trim() === searchQuery,
  });
  const detail = useQuery({
    queryKey: ['customers', ownPortal ? 'me' : customerId],
    queryFn: () => (ownPortal ? fetchOwnCustomer() : fetchCustomer(customerId!)),
    enabled: ownPortal || Boolean(customerId),
  });
  const recordQuery = useQuery({
    queryKey: ['customers', ownPortal ? 'me' : customerId, tab, recordPage],
    queryFn: () =>
      fetchCustomerRecords(
        ownPortal ? undefined : customerId,
        tab as 'subscriptions' | 'invoices' | 'payments',
        recordPage,
      ),
    enabled: tab !== 'overview' && (ownPortal || Boolean(customerId)),
  });
  const billing = useQuery({
    queryKey: ['customers', ownPortal ? 'me' : customerId, 'subscription-statement'],
    queryFn: () => fetchCustomerRecords(ownPortal ? undefined : customerId, 'invoices', 1, 1),
    enabled: ownPortal || Boolean(customerId && canReadCustomers),
  });
  const activateMutation = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      createCustomerAccount(id, password),
    onSuccess: (account) => {
      setActivation(account);
      setLoginPasswordOpen(false);
      setLoginPassword('');
      setLoginPasswordConfirmation('');
      show('Customer login created with the staff-set password.', 'success');
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      void detail.refetch();
    },
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Customer login could not be created.',
        'error',
      ),
  });
  const customerStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'ACTIVE' | 'INACTIVE' }) =>
      setCustomerStatus(id, status),
    onSuccess: async (_, variables) => {
      await queryClient.invalidateQueries({ queryKey: ['customers'] });
      await detail.refetch();
      show(
        variables.status === 'INACTIVE'
          ? 'Customer access deactivated and sessions revoked.'
          : 'Customer access activated.',
        'success',
      );
    },
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Customer access could not be changed.',
        'error',
      ),
  });
  const unarchiveMutation = useMutation({
    mutationFn: unarchiveCustomer,
    onSuccess: async () => {
      setPage(1);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['customers'] }),
        queryClient.invalidateQueries({ queryKey: ['subscription-customers'] }),
      ]);
      show('Customer restored to the Active list.', 'success');
    },
    onError: (error) =>
      show(error instanceof Error ? error.message : 'Customer could not be unarchived.', 'error'),
  });

  function confirmUnarchive(customer: CustomerRecord) {
    if (window.confirm(`Unarchive ${customer.displayName} and restore customer access?`)) {
      unarchiveMutation.mutate(customer.id);
    }
  }

  const removeMutation = useMutation({
    mutationFn: async (customer: CustomerRecord) => {
      if (customer.archivedAt) await permanentlyDeleteCustomer(customer.id);
      else await archiveCustomer(customer.id);
    },
    onSuccess: async (_, customer) => {
      setRemoval(null);
      setPage(1);
      if (customer.archivedAt && customerId) navigate('/admin/customers');
      await queryClient.invalidateQueries({ queryKey: ['customers'] });
      void queryClient.invalidateQueries({ queryKey: ['subscription-customers'] });
      if (customer.archivedAt) void queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
      show(customer.archivedAt ? 'Customer permanently deleted.' : 'Customer removed. Account access has been revoked.', 'success');
    },
  });

  function startRemoval(customer: CustomerRecord) {
    removeMutation.reset();
    setRemoval({ customer, step: 1 });
  }
  const passwordResetMutation = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      resetCustomerPassword(id, password),
    onSuccess: (result) => {
      setResetPasswordOpen(false);
      setResetPassword('');
      setResetPasswordConfirmation('');
      show(result.message, 'success');
    },
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Customer password could not be reset.',
        'error',
      ),
  });
  async function saveCustomer(values: CustomerFormValues, customer?: CustomerRecord) {
    if (!customer) {
      const created = await createCustomer({
        displayName: values.displayName,
        ...(values.referredByCustomerId ? { referredByCustomerId: values.referredByCustomerId } : {}),
        ...(values.customPlan
          ? { customPlan: values.customPlan }
          : { subscriptionPlanId: values.subscriptionPlanId }),
        durationMonths: values.durationMonths,
        pricePerCameraPaise: values.pricePerCameraPaise,
        cameraCount: values.cameraCount,
        subscriptionStartsAt: values.subscriptionStartsAt,
        ...(values.password ? { password: values.password } : {}),
        ...(values.email.trim() ? { email: values.email.trim() } : {}),
        ...(values.shopName.trim() ? { shopName: values.shopName.trim() } : {}),
        ...(values.shopAddress.trim() ? { shopAddress: values.shopAddress.trim() } : {}),
        ...(values.phone ? { phone: values.phone } : {}),
        ...(values.installationChargePaise !== undefined
          ? { installationChargePaise: values.installationChargePaise }
          : {}),
        ...(role === 'ADMIN'
          ? {
              assignedEmployeeIds: values.assignedEmployeeIds,
              ...(values.primaryEmployeeId ? { primaryEmployeeId: values.primaryEmployeeId } : {}),
            }
          : {}),
      });
      show(
        values.referredByCustomerId
          ? 'Referral recorded successfully. One complimentary subscription month will be credited to the referring customer after their current subscription period ends.'
          : created.delivery === 'NONE'
          ? `Customer profile ${created.customerId} created. An Admin can add login access later.`
          : `Customer ${created.customerId} created with login access. Share the password securely.`,
        'success',
      );
      setEditorOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      return;
    }

    const changedEmail = values.email.trim().toLowerCase() !== (customer.email ?? '').toLowerCase();
    {
      await updateCustomer(customer.id, {
        ...(values.cameraCount > 0 &&
        (role === 'ADMIN' || session.data?.permissions?.includes('subscriptions:assign'))
          ? { cameraCount: values.cameraCount }
          : {}),
        displayName: values.displayName,
        shopName: values.shopName.trim() || null,
        shopAddress: values.shopAddress.trim() || null,
        ...(!customer.hasLogin ? { email: values.email.trim() || null } : {}),
        phone: values.phone || null,
        ...(values.installationChargePaise !== undefined
          ? { installationChargePaise: values.installationChargePaise }
          : {}),
        ...(role === 'ADMIN'
          ? {
              assignedEmployeeIds: values.assignedEmployeeIds,
              primaryEmployeeId: values.primaryEmployeeId || null,
            }
          : {}),
      });
      if (customer.hasLogin && changedEmail)
        await requestCustomerEmailChange(customer.id, values.email);
    }
    show(
      changedEmail && customer.hasLogin
        ? 'Profile saved. Confirm the email change using the link sent to the new address.'
        : 'Customer profile updated.',
      'success',
    );
    setEditorOpen(false);
    void queryClient.invalidateQueries({ queryKey: ['customers'] });
    void queryClient.invalidateQueries({ queryKey: ['customers', customer.id] });
  }

  const title = ownPortal
    ? 'My account'
    : customerId
      ? 'Customer details'
      : role === 'ADMIN'
        ? 'Customers'
        : 'Assigned customers';
  const currentCustomer = detail.data?.customer;
  const configuredInstallation = currentCustomer?.installationChargePaise ?? 0;
  const invoicedInstallation = currentCustomer?.installationInvoicedPaise;
  const sponsoredInstallation = currentCustomer?.installationSponsored
    ? currentCustomer.referral?.sponsoredInstallationPaise
    : undefined;
  const showInvoicedInstallation =
    !currentCustomer?.installationSponsored && configuredInstallation === 0 && (invoicedInstallation ?? 0) > 0;
  const installationAmount = sponsoredInstallation ?? (showInvoicedInstallation ? invoicedInstallation : configuredInstallation);
  const installationLabel = sponsoredInstallation !== undefined
    ? 'Company installation cost'
    : showInvoicedInstallation ? 'Invoiced installation charge' : 'Installation charge';
  const backPath = ownPortal ? '/portal' : `/${role.toLowerCase()}`;

  return (
    <section aria-labelledby="customers-title" className="min-w-0 space-y-4 sm:space-y-6">
      <header className="flex flex-col gap-4 rounded-2xl border-l-4 border-[#B91C1C] bg-[#171717] p-4 text-white sm:p-6 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <BackButton fallbackTo={backPath} />
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[.2em] text-red-200">
              Customer management
            </p>
            <h1 id="customers-title" className="mt-1 break-words text-xl font-bold sm:text-2xl">
              {title}
            </h1>
          </div>
        </div>
        {!customerId && !ownPortal && canCreateCustomers && (
          <Button
            className="min-h-11 w-full sm:w-auto sm:self-start xl:self-center"
            onClick={() => setEditorOpen(true)}
          >
            <Plus size={16} /> Add customer
          </Button>
        )}
      </header>

      <div className="min-w-0">
        {!customerId && !ownPortal && (
          <>
            {canReadCustomers ? (
              <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="text-sm text-slate-500">
                    Manage customer accounts and assigned relationships.
                  </p>
                </div>
                <div className="grid w-full gap-2 sm:w-auto sm:grid-cols-[minmax(0,1fr)_auto]">
                  <label className="flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 focus-within:border-red-700 focus-within:ring-1 focus-within:ring-red-700">
                    <Search size={16} className="shrink-0 text-slate-400" />
                    <input
                      aria-label="Search customers"
                      value={search}
                      onChange={(event) => {
                        setSearch(event.target.value);
                        setPage(1);
                      }}
                      placeholder="Customer ID, name, shop, address, email or phone"
                      className="w-full min-w-0 bg-transparent text-sm outline-none sm:w-64"
                    />
                  </label>
                  <select
                    aria-label="Filter customer status"
                    value={status}
                    onChange={(event) => {
                      setStatus(event.target.value);
                      setPage(1);
                    }}
                    className="field min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm sm:w-auto"
                  >
                    <option value="ALL">All Customers</option>
                    <option value="INACTIVE">Archived</option>
                  </select>
                </div>
              </div>
            ) : (
              <p className="mb-5 text-sm text-slate-500">
                You can create customer accounts here. Viewing assigned customer records requires
                customer read access.
              </p>
            )}
            <Panel className="overflow-hidden">
              {!canReadCustomers ? (
                <div className="p-5">
                  <EmptyState
                    title="Customer list access is not enabled"
                    description="Use Add customer to create an account. Customer records remain restricted by employee permissions."
                  />
                </div>
              ) : list.isLoading || search.trim() !== searchQuery ? (
                <div className="space-y-3 p-5">
                  <Skeleton className="h-11" />
                  <Skeleton className="h-11" />
                  <Skeleton className="h-11" />
                </div>
              ) : list.isError ? (
                <div className="p-5">
                  <ErrorState error={list.error} retry={() => void list.refetch()} />
                </div>
              ) : list.data?.items.length ? (
                <>
                  <div className="overflow-x-auto">
                    <table className="block w-full text-left text-sm xl:table">
                      <thead className="hidden bg-[#171717] text-xs uppercase tracking-wide text-white xl:table-header-group">
                        <tr>
                          <th className="px-5 py-3">Customer</th>
                          <th className="px-5 py-3">Phone</th>
                          <th className="px-5 py-3">Current subscription</th>
                          <th className="px-5 py-3">Assigned employees</th>
                          <th className="px-5 py-3">Status</th>
                          <th className="px-5 py-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="block divide-y divide-slate-100 xl:table-row-group">
                        {list.data.items.map((customer) => (
                          <tr
                            key={customer.id}
                            className="grid grid-cols-2 gap-1 p-3 hover:bg-slate-50/70 xl:table-row xl:p-0"
                          >
                            <td className="col-span-2 min-w-0 px-2 py-1 [overflow-wrap:anywhere] xl:px-4 xl:py-4">
                              <p className="font-semibold text-slate-900">{customer.displayName}</p>
                              <p className="mt-0.5 text-xs font-medium text-[#C8102E]">
                                ID: {customer.customerNumber ?? 'pending backfill'}
                              </p>
                              <p className="mt-0.5 text-xs text-slate-500">
                                {customer.email ?? 'No email'}
                              </p>
                              {customer.shopName && (
                                <p className="mt-1 text-xs text-slate-600">
                                  Shop: {customer.shopName}
                                </p>
                              )}
                              {customer.shopAddress && (
                                <p className="mt-1 text-xs text-slate-500">
                                  Address: {customer.shopAddress}
                                </p>
                              )}
                            </td>
                            <td className="col-span-2 min-w-0 px-2 py-1 text-slate-600 [overflow-wrap:anywhere] xl:px-4 xl:py-4">
                              <span className="block text-xs font-semibold text-slate-500 xl:hidden">
                                Phone
                              </span>
                              {customer.phone || '—'}
                            </td>
                            <td className="col-span-2 min-w-0 px-2 py-1 text-slate-600 [overflow-wrap:anywhere] xl:px-4 xl:py-4">
                              <span className="block text-xs font-semibold text-slate-500 xl:hidden">
                                Current subscription
                              </span>
                              {customer.currentSubscription ? (
                                <>
                                  <p className="font-medium text-slate-800">
                                    {customer.currentSubscription.planName}
                                  </p>
                                  <p>
                                    {customer.currentSubscription.complimentary ? 'Complimentary' :
                                      formatRupees(customer.currentSubscription.amountPaise)} ·{' '}
                                    {customer.currentSubscription.status} ·{' '}
                                    {customer.cameraCount ?? '—'} cameras
                                  </p>
                                  <p className="text-xs">
                                    Expires {formatDate(customer.currentSubscription.endsAt)}
                                  </p>
                                </>
                              ) : (
                                'No active subscription'
                              )}
                            </td>
                            <td className="min-w-0 px-2 py-1 text-slate-600 [overflow-wrap:anywhere] xl:px-4 xl:py-4">
                              <span className="block text-xs font-semibold text-slate-500 xl:hidden">
                                Assigned employees
                              </span>
                              {customer.assignedEmployeeIds?.length
                                ? customer.assignedEmployeeIds.map(employeeName).join(', ')
                                : 'Unassigned'}
                            </td>
                            <td className="px-2 py-1 xl:px-4 xl:py-4">
                              <span className="mb-1 block text-xs font-semibold text-slate-500 xl:hidden">
                                Status
                              </span>
                              <Badge tone={customer.status === 'ACTIVE' ? 'green' : 'slate'}>
                                {customer.archivedAt ? 'Archived' : customer.status === 'ACTIVE' ? 'Active' : 'Deactivated'}
                              </Badge>
                            </td>
                            <td className="px-2 py-1 xl:px-4 xl:py-4 xl:text-right">
                              <div className="flex flex-col gap-2 xl:items-end">
                                <Button
                                  variant="secondary"
                                  className="min-h-11 w-full px-2 xl:min-h-9 xl:w-auto"
                                  onClick={() =>
                                    navigate(`/${role.toLowerCase()}/customers/${customer.id}`)
                                  }
                                >
                                  View details
                                </Button>
                                {role === 'ADMIN' && customer.archivedAt && (
                                  <Button
                                    variant="secondary"
                                    disabled={unarchiveMutation.isPending}
                                    onClick={() => confirmUnarchive(customer)}
                                  >
                                    Unarchive
                                  </Button>
                                )}
                                {role === 'ADMIN' && (
                                  <Button
                                    variant="danger"
                                    className="px-2"
                                    onClick={() => startRemoval(customer)}
                                  >
                                    <Trash2 size={16} aria-hidden="true" />
                                    {customer.archivedAt ? 'Permanently Delete' : 'Remove Customer'}
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex flex-col gap-2 border-t border-slate-100 px-3 py-3 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <span>
                      {list.data.pagination.total} customer
                      {list.data.pagination.total === 1 ? '' : 's'}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        className="min-h-8 px-2"
                        disabled={page <= 1}
                        onClick={() => setPage((value) => value - 1)}
                      >
                        <ChevronLeft size={16} /> Previous
                      </Button>
                      <span>
                        Page {page} of {Math.max(1, list.data.pagination.pages)}
                      </span>
                      <Button
                        variant="secondary"
                        className="min-h-8 px-2"
                        disabled={page >= list.data.pagination.pages}
                        onClick={() => setPage((value) => value + 1)}
                      >
                        Next <ChevronRight size={16} />
                      </Button>
                    </div>
                  </div>
                </>
              ) : (
                <EmptyState
                  title="No customers found"
                  description={
                    search || status !== 'ALL'
                      ? 'Try changing your search or status filter.'
                      : 'Create a customer record to begin managing customer information.'
                  }
                  action={
                    search || status !== 'ALL' ? (
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setSearch('');
                          setStatus('ALL');
                        }}
                      >
                        Clear filters
                      </Button>
                    ) : canCreateCustomers ? (
                      <Button onClick={() => setEditorOpen(true)}>
                        <Plus size={16} /> Add customer
                      </Button>
                    ) : undefined
                  }
                />
              )}
            </Panel>
          </>
        )}

        {(customerId || ownPortal) &&
          (detail.isLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-28" />
              <Skeleton className="h-56" />
            </div>
          ) : detail.isError || !detail.data ? (
            <ErrorState error={detail.error} retry={() => void detail.refetch()} />
          ) : (
            <>
              <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-red-50 text-[#C8102E]">
                    <ShieldCheck size={22} />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-2xl font-bold text-slate-900">
                        {currentCustomer?.displayName}
                      </h1>
                      <Badge tone={currentCustomer?.status === 'ACTIVE' ? 'green' : 'slate'}>
                        {currentCustomer?.status}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm font-semibold text-[#C8102E]">
                      Customer ID: {currentCustomer?.customerNumber ?? 'Pending backfill'}
                    </p>
                    <p className="mt-1 flex items-center gap-2 text-sm text-slate-500">
                      <Mail size={15} />
                      {currentCustomer?.email}
                    </p>
                    <p className="mt-1 text-sm text-slate-500">
                      {currentCustomer?.phone || 'No phone number'}
                    </p>
                    {currentCustomer?.shopName && (
                      <p className="mt-2 text-sm font-medium text-slate-700">
                        Shop: {currentCustomer.shopName}
                      </p>
                    )}
                    {currentCustomer?.shopAddress && (
                      <p className="mt-1 whitespace-pre-line text-sm text-slate-500">
                        {currentCustomer.shopAddress}
                      </p>
                    )}
                    <p className="mt-2 text-sm text-slate-700">
                      Cameras: {currentCustomer?.cameraCount ?? '—'}
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-slate-700">
                        {installationLabel} {formatRupees(installationAmount)}
                        {sponsoredInstallation !== undefined && <> · Customer payable {formatRupees(0)}</>}
                      </p>
                      <Badge tone={currentCustomer?.installationChargeBilled || currentCustomer?.installationSponsored ? 'green' : 'slate'}>
                        {currentCustomer?.installationSponsored ? 'Company Sponsored' : currentCustomer?.installationChargeBilled ? 'Billed' : 'Not invoiced'}
                      </Badge>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!ownPortal &&
                    role === 'ADMIN' &&
                    canCreateCustomers &&
                    !currentCustomer?.archivedAt &&
                    !currentCustomer?.hasLogin && (
                      <Button
                        variant="secondary"
                        disabled={activateMutation.isPending || !currentCustomer?.customerNumber}
                        title={
                          currentCustomer?.customerNumber
                            ? 'Create a customer login'
                            : 'Run the customer identity migration before enabling login'
                        }
                        onClick={() => {
                          setLoginPassword('');
                          setLoginPasswordConfirmation('');
                          setLoginPasswordOpen(true);
                        }}
                      >
                        <UserPlus size={16} />
                        {activateMutation.isPending ? 'Creating…' : 'Create login'}
                      </Button>
                    )}
                  {!ownPortal && canUpdateCustomer && (
                    <>
                      {role === 'ADMIN' &&
                        currentCustomer?.hasLogin &&
                        !currentCustomer.archivedAt && (
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setResetPassword('');
                              setResetPasswordConfirmation('');
                              setResetPasswordOpen(true);
                            }}
                          >
                            <KeyRound size={16} /> Reset password
                          </Button>
                        )}
                      <Button variant="secondary" onClick={() => setEditorOpen(true)}>
                        <Edit3 size={16} /> Edit profile
                      </Button>
                    </>
                  )}
                  {!ownPortal &&
                    canUpdateCustomer &&
                    customerId &&
                    currentCustomer &&
                    !currentCustomer.archivedAt && (
                      <>
                        <Button
                          variant={currentCustomer.status === 'ACTIVE' ? 'danger' : 'secondary'}
                          disabled={customerStatusMutation.isPending}
                          onClick={() => {
                            const next =
                              currentCustomer.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
                            if (
                              window.confirm(
                                `${next === 'INACTIVE' ? 'Deactivate' : 'Activate'} ${currentCustomer.displayName}'s customer account?`,
                              )
                            )
                              customerStatusMutation.mutate({
                                id: currentCustomer.id,
                                status: next,
                              });
                          }}
                        >
                          <UserX size={16} />{' '}
                          {currentCustomer.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                        </Button>
                      </>
                    )}
                  {role === 'ADMIN' && currentCustomer?.archivedAt && (
                    <Button
                      variant="secondary"
                      disabled={unarchiveMutation.isPending}
                      onClick={() => confirmUnarchive(currentCustomer)}
                    >
                      Unarchive
                    </Button>
                  )}
                  {role === 'ADMIN' && currentCustomer && (
                    <Button variant="danger" onClick={() => startRemoval(currentCustomer)}>
                      <Trash2 size={16} aria-hidden="true" />
                      {currentCustomer.archivedAt ? 'Permanently Delete' : 'Remove Customer'}
                    </Button>
                  )}
                </div>
              </div>
              {role !== 'CUSTOMER' && currentCustomer?.assignedEmployeeIds && (
                <Panel className="mb-5 p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Assigned employees
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {currentCustomer.assignedEmployeeIds.length ? (
                      currentCustomer.assignedEmployeeIds.map((employee) => (
                        <Badge key={employeeId(employee)} tone="slate">
                          {employeeName(employee)}
                          {employeeId(currentCustomer.primaryEmployeeId ?? '') ===
                          employeeId(employee)
                            ? ' · Primary'
                            : ''}
                        </Badge>
                      ))
                    ) : (
                      <span className="text-sm text-slate-500">No employees assigned</span>
                    )}
                  </div>
                </Panel>
              )}
              {billing.data?.statement && (
                <Panel className="mb-5 p-4">
                  <h2 className="font-semibold">Subscription statement</h2>
                  <p className="mt-1 text-sm [overflow-wrap:anywhere]">{billing.data.statement.invoiceNumber}</p>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                    <p>Pending months <strong className="block">{billing.data.statement.pendingMonths}</strong></p>
                    <p>Billed <strong className="block">{formatRupees(billing.data.statement.totalPaise)}</strong></p>
                    <p>Paid <strong className="block">{formatRupees(billing.data.statement.paidPaise)}</strong></p>
                    <p>Outstanding <strong className="block text-red-700">{formatRupees(billing.data.statement.outstandingPaise)}</strong></p>
                  </div>
                  <p className="mt-2 text-sm">{billing.data.statement.paymentStatus.replaceAll('_', ' ')}</p>
                  {(ownPortal || role === 'ADMIN' || session.data?.permissions?.includes('finance:read') ||
                    session.data?.permissions?.includes('invoices:create')) && (
                    <Link className="mt-2 inline-block text-sm font-semibold text-red-700 underline"
                      to={`${ownPortal ? '/portal/payments/dues' : `/${role.toLowerCase()}/invoices`}/sub-${billing.data.statement._id}`}>
                      View statement and payment history
                    </Link>
                  )}
                </Panel>
              )}
              {currentCustomer?.referral && (
                <ReferralDetails customer={currentCustomer} canCancel={role === 'ADMIN'} />
              )}
              {currentCustomer?.referralRewards?.length ? (
                <Panel className="mb-5 p-4">
                  <h2 className="font-semibold">Referral Rewards</h2>
                  {currentCustomer.currentSubscription && (
                    <p className="my-2 text-sm">Current subscription ends {formatDate(currentCustomer.currentSubscription.endsAt)}</p>
                  )}
                  <ul className="divide-y divide-slate-200">
                    {currentCustomer.referralRewards.map((reward, index) => (
                      <li key={reward.customerId ?? `${reward.appliedAt}-${index}`} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                        <div className="min-w-0 break-words">
                          <p className="font-medium">{reward.customerName
                            ? `${reward.customerName} ${reward.customerNumber ?? ''}`
                            : `Referral on ${formatDate(reward.appliedAt)}`}</p>
                          <p>One month free{reward.startsAt && reward.endsAt
                            ? ` · ${formatDate(reward.startsAt)} to ${formatDate(new Date(Date.parse(reward.endsAt) - 1).toISOString())}` : ''}</p>
                        </div>
                        <Badge tone={reward.status === 'ACTIVE' ? 'green' : 'slate'}>{reward.status}</Badge>
                      </li>
                    ))}
                  </ul>
                </Panel>
              ) : null}
              <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  { label: 'Invoiced', value: detail.data.financialSummary.invoicedPaise },
                  { label: 'Payments received', value: detail.data.financialSummary.receivedPaise },
                  { label: 'Outstanding', value: detail.data.financialSummary.outstandingPaise },
                  { label: 'Customer advance', value: detail.data.financialSummary.advancePaise },
                ].map((card) => (
                  <Panel key={card.label} className="p-4">
                    <p className="text-xs font-medium text-slate-500">{card.label}</p>
                    <p className="mt-2 text-xl font-bold text-slate-900">
                      {formatRupees(card.value)}
                    </p>
                  </Panel>
                ))}
              </div>
              {ownPortal && (
                <div className="mb-5">
                  <PasswordManagementPanel />
                </div>
              )}
              <Panel className="overflow-hidden">
                <div className="flex flex-wrap gap-1 border-b border-slate-100 px-4 pt-3">
                  {(['overview', 'subscriptions', 'invoices', 'payments'] as const).map((item) => (
                    <button
                      key={item}
                      onClick={() => {
                        setTab(item);
                        setRecordPage(1);
                      }}
                      className={`rounded-t-lg px-4 py-2 text-sm font-semibold capitalize ${tab === item ? 'border-b-2 border-[#C8102E] text-[#C8102E]' : 'text-slate-500 hover:text-slate-900'}`}
                    >
                      {item}
                    </button>
                  ))}
                </div>
                {tab === 'overview' ? (
                  <div className="grid gap-4 p-5 md:grid-cols-2">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Account created
                      </p>
                      <p className="mt-2 text-sm text-slate-800">
                        {formatDate(currentCustomer?.createdAt)}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Records
                      </p>
                      <p className="mt-2 text-sm text-slate-800">
                        {detail.data.financialSummary.invoiceCount} invoices ·{' '}
                        {detail.data.financialSummary.paymentCount} successful payments
                      </p>
                    </div>
                    <div className="md:col-span-2">
                      <p className="text-xs leading-5 text-slate-500">
                        Financial totals are derived from invoices and successful payment
                        allocations. Tax treatment is not included in this customer summary.
                      </p>
                    </div>
                  </div>
                ) : recordQuery.isLoading ? (
                  <div className="space-y-3 p-5">
                    <Skeleton className="h-12" />
                    <Skeleton className="h-12" />
                  </div>
                ) : recordQuery.isError ? (
                  <div className="p-5">
                    <ErrorState
                      error={recordQuery.error}
                      retry={() => void recordQuery.refetch()}
                    />
                  </div>
                ) : (
                  <>
                    <RecordList records={recordQuery.data?.items ?? []} kind={tab} />
                    {(recordQuery.data?.pagination.pages ?? 0) > 1 && (
                      <div className="flex justify-end gap-2 border-t border-slate-100 p-3">
                        <Button
                          variant="secondary"
                          disabled={recordPage <= 1}
                          onClick={() => setRecordPage((value) => value - 1)}
                        >
                          Previous
                        </Button>
                        <span className="self-center text-sm text-slate-500">
                          Page {recordPage} of {recordQuery.data?.pagination.pages}
                        </span>
                        <Button
                          variant="secondary"
                          disabled={recordPage >= (recordQuery.data?.pagination.pages ?? 1)}
                          onClick={() => setRecordPage((value) => value + 1)}
                        >
                          Next
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </Panel>
            </>
          ))}
      </div>
      {activation?.activationUrl && (
        <div className="fixed inset-0 z-[60] grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/55 p-3 sm:p-5">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="customer-activation-title"
            className="max-h-full min-h-0 w-full max-w-xl overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-7"
          >
            <h2 id="customer-activation-title" className="text-xl font-bold text-slate-900">
              Customer activation link
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              This one-time link expires in 24 hours. Share it directly with the customer and keep
              it private. It will not be shown again after you close this dialog.
            </p>
            <label className="mt-4 block text-sm font-medium text-slate-700">
              Activation URL
              <input
                aria-label="Customer activation URL"
                readOnly
                value={activation.activationUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="field mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(activation.activationUrl!);
                    show('Activation link copied.', 'success');
                  } catch {
                    show('Copy failed. Select the activation URL and copy it manually.', 'error');
                  }
                }}
              >
                <Copy size={16} /> Copy link
              </Button>
              <Button onClick={() => setActivation(null)}>Done</Button>
            </div>
          </section>
        </div>
      )}
      {loginPasswordOpen && currentCustomer && (
        <div className="fixed inset-0 z-[60] grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/55 p-3 sm:p-5">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="customer-login-password-title"
            className="max-h-full min-h-0 w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-7"
            onSubmit={(event) => {
              event.preventDefault();
              if (loginPassword.length < 6 || loginPassword.length > 12) {
                show('Password must be between 6 and 12 characters.', 'error');
                return;
              }
              if (loginPassword !== loginPasswordConfirmation) {
                show('Passwords do not match.', 'error');
                return;
              }
              activateMutation.mutate({ id: currentCustomer.id, password: loginPassword });
            }}
          >
            <h2 id="customer-login-password-title" className="text-xl font-bold text-slate-900">
              Set customer login password
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              Enter an initial password containing 6 to 12 characters.
            </p>
            <div className="mt-5 grid gap-4">
              <Field
                label="Login password"
                type="password"
                value={loginPassword}
                onChange={(event) => setLoginPassword(event.target.value)}
                required
                minLength={6}
                maxLength={12}
                autoComplete="new-password"
              />
              <Field
                label="Confirm login password"
                type="password"
                value={loginPasswordConfirmation}
                onChange={(event) => setLoginPasswordConfirmation(event.target.value)}
                required
                minLength={6}
                maxLength={12}
                autoComplete="new-password"
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setLoginPasswordOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={activateMutation.isPending}>
                {activateMutation.isPending ? 'Creating…' : 'Create login'}
              </Button>
            </div>
          </form>
        </div>
      )}
      {resetPasswordOpen && currentCustomer && (
        <div className="fixed inset-0 z-[60] grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/55 p-3 sm:p-5">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="customer-reset-password-title"
            className="max-h-full min-h-0 w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-7"
            onSubmit={(event) => {
              event.preventDefault();
              if (resetPassword.length < 6 || resetPassword.length > 12) {
                show('Password must be between 6 and 12 characters.', 'error');
                return;
              }
              if (resetPassword !== resetPasswordConfirmation) {
                show('Passwords do not match.', 'error');
                return;
              }
              passwordResetMutation.mutate({
                id: currentCustomer.id,
                password: resetPassword,
              });
            }}
          >
            <h2 id="customer-reset-password-title" className="text-xl font-bold text-slate-900">
              Reset customer password
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              This password change revokes all existing customer sessions.
            </p>
            <div className="mt-5 grid gap-4">
              <Field
                label="New password"
                type="password"
                value={resetPassword}
                onChange={(event) => setResetPassword(event.target.value)}
                required
                minLength={6}
                maxLength={12}
                autoComplete="new-password"
              />
              <Field
                label="Confirm new password"
                type="password"
                value={resetPasswordConfirmation}
                onChange={(event) => setResetPasswordConfirmation(event.target.value)}
                required
                minLength={6}
                maxLength={12}
                autoComplete="new-password"
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setResetPasswordOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={passwordResetMutation.isPending}>
                {passwordResetMutation.isPending ? 'Resetting…' : 'Reset password'}
              </Button>
            </div>
          </form>
        </div>
      )}
      {editorOpen && (
        <CustomerEditor
          key={currentCustomer?.id ?? 'new'}
          role={role}
          customer={currentCustomer}
          installationChargeEditable={
            !currentCustomer?.referral?.installationWaived && (role === 'ADMIN' ||
            (role === 'EMPLOYEE' &&
              (customerId
                ? session.data?.permissions?.includes('customers:update') === true &&
                  session.data?.permissions?.includes('installation-charges:update') === true
                : session.data?.permissions?.includes('customers:create') === true)))
          }
          cameraEditable={
            role === 'ADMIN' || session.data?.permissions?.includes('subscriptions:assign') === true
          }
          onClose={() => setEditorOpen(false)}
          onSave={saveCustomer}
        />
      )}
      {view}
      {role === 'ADMIN' && removal && (
        <RemoveCustomerDialog
          customer={removal.customer}
          step={removal.step}
          pending={removeMutation.isPending}
          error={
            removeMutation.error instanceof Error
              ? removeMutation.error.message
              : removeMutation.isError
                ? 'Customer could not be removed. Try again.'
                : null
          }
          onCancel={() => setRemoval(null)}
          onConfirm={() => {
            if (removeMutation.isPending) return;
            if (removal.step === 1) setRemoval({ ...removal, step: 2 });
            else removeMutation.mutate(removal.customer);
          }}
        />
      )}
    </section>
  );
}
