import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { getCurrentUser } from '@/features/auth/auth-api';
import { fetchCustomers } from '@/features/customers/customer-api';
import {
  assignSubscription,
  archivePlan,
  cancelSubscription,
  createPlan,
  fetchInactivePlans,
  fetchPlans,
  fetchSubscriptions,
  fetchSubscriptionHistory,
  renewSubscription,
  updatePlan,
  type Plan,
  type Subscription,
  type SubscriptionPricing,
} from './subscription-api';

const indiaDate = (value: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(
    new Date(value),
  );
const inr = (paise: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);
const modalOverlay =
  'fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-black/60 p-3 sm:p-6';
const modalPanel =
  'max-h-full min-h-0 w-full max-w-lg overflow-y-auto overscroll-contain p-4 sm:p-6';
const modalActions = 'grid grid-cols-2 gap-2 sm:flex sm:justify-end';
const amountPattern = /^\d{1,12}(\.\d{1,2})?$/;
function parseAmount(value: string) {
  const [rupees, fraction = ''] = value.split('.');
  return BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0'));
}
const statusTone = (status: string) =>
  status === 'ACTIVE'
    ? 'green'
    : status === 'UPCOMING'
      ? 'cyan'
      : status === 'EXPIRED'
        ? 'amber'
        : 'red';

export function SubscriptionsPage({ role }: { role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER' }) {
  const [status, setStatus] = useState('');
  const [showPlan, setShowPlan] = useState(false);
  const [editingPlan, setEditingPlan] = useState<Plan | null>(null);
  const [durationUnit, setDurationUnit] = useState<'days' | 'months'>('months');
  const [showAssign, setShowAssign] = useState(role==="ADMIN"&&new URLSearchParams(location.search).has("assign"));
  const [duration, setDuration] = useState<Plan['duration']>('MONTHLY');
  const [history, setHistory] = useState<Subscription | null>(null);
  const [renewing, setRenewing] = useState<Subscription | null>(null);
  const [renewalStartsAt, setRenewalStartsAt] = useState('');
  const [renewPlanId, setRenewPlanId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [planId, setPlanId] = useState('');
  const [startsAt, setStartsAt] = useState(new Date().toISOString().slice(0, 10));
  const [cameraCount, setCameraCount] = useState('1');
  const [durationMonths, setDurationMonths] = useState('1');
  const [pricePerCamera, setPricePerCamera] = useState('0');
  const [customName, setCustomName] = useState('');
  const queryClient = useQueryClient();
  const { show, view } = useToasts();
  const userQuery = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const plansQuery = useQuery({
    queryKey: ['subscription-plans'],
    queryFn: fetchPlans,
    enabled: role !== 'CUSTOMER',
  });
  const inactivePlansQuery = useQuery({
    queryKey: ['subscription-plans', 'inactive'],
    queryFn: fetchInactivePlans,
    enabled: role === 'ADMIN',
  });
  const focusCustomer=role==="ADMIN"?new URLSearchParams(location.search).get("customer")??"":"";
  const listQuery = useQuery({
    queryKey: ['subscriptions', status,focusCustomer],
    queryFn: () => fetchSubscriptions(status,focusCustomer),
  });
  const customersQuery = useQuery({
    queryKey: ['subscription-customers'],
    queryFn: () => fetchCustomers({ q: '', status: 'ACTIVE', page: 1, limit: 100 }),
    enabled: role !== 'CUSTOMER' && showAssign,
  });
  const canManage = role === 'ADMIN';
  const canAssign =
    role === 'ADMIN' || (userQuery.data?.permissions ?? []).includes('subscriptions:assign');
  const selectPricingPlan = (id: string, renewal = false) => {
    if (renewal) setRenewPlanId(id);
    else setPlanId(id);
    const plan = plansQuery.data?.items.find((item) => item.id === id);
    if (plan) {
      setDurationMonths(
        String(
          {
            MONTHLY: 1,
            QUARTERLY: 3,
            HALF_YEARLY: 6,
            YEARLY: 12,
            CUSTOM: plan.customDurationMonths ?? '',
          }[plan.duration],
        ),
      );
      setPricePerCamera(String(plan.pricePaise / 100));
    } else {
      setDurationMonths('');
      setPricePerCamera('');
    }
  };
  const pricingInput = (id: string): SubscriptionPricing & { planId?: string } => {
    const count = Number(cameraCount);
    const months = Number(durationMonths);
    const plan = plansQuery.data?.items.find((item) => item.id === id);
    const legacyDaysPlan = plan?.duration === 'CUSTOM' && !plan.customDurationMonths;
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      ((!legacyDaysPlan || durationMonths !== '') &&
        (!Number.isInteger(months) || months < 1 || months > 120)) ||
      !amountPattern.test(pricePerCamera)
    )
      throw new Error('Enter a positive whole camera count, 1 to 120 months and a valid price.');
    const price = Number(parseAmount(pricePerCamera));
    if (!Number.isSafeInteger(price)) throw new Error('Price is too large.');
    return id === 'CUSTOM'
      ? {
          cameraCount: count,
          customPlan: {
            name: customName.trim() || 'Custom Plan',
            durationMonths: months,
            amountPaise: price,
          },
        }
      : {
          planId: id,
          cameraCount: count,
          ...(durationMonths ? { durationMonths: months } : {}),
          pricePerCameraPaise: price,
        };
  };
  const planMutation = useMutation({
    mutationFn: (input: Record<string, unknown>) => createPlan(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscription-plans'] });
      setShowPlan(false);
      show('Plan created.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Could not create plan.', 'error'),
  });
  const editPlanMutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<Plan> }) => updatePlan(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscription-plans'] });
      setEditingPlan(null);
      setShowPlan(false);
      show('Plan updated.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Could not update plan.', 'error'),
  });
  const archivePlanMutation = useMutation({
    mutationFn: archivePlan,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscription-plans'] });
      show('Plan removed.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Could not remove plan.', 'error'),
  });
  const assignMutation = useMutation({
    mutationFn: () => assignSubscription({ customerId, startsAt, ...pricingInput(planId) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
      setShowAssign(false);
      show('Subscription assigned and invoice created.', 'success');
    },
    onError: (e) =>
      show(e instanceof Error ? e.message : 'Could not assign subscription.', 'error'),
  });
  const cancelMutation = useMutation({
    mutationFn: cancelSubscription,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
      show('Subscription cancelled.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Could not cancel.', 'error'),
  });
  const renewMutation = useMutation({
    mutationFn: ({ id, planId }: { id: string; planId?: string }) =>
      renewSubscription(id, { ...pricingInput(planId ?? ''), startsAt: renewalStartsAt }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
      setRenewing(null);
      show('Next subscription period and unpaid invoice created.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Could not renew.', 'error'),
  });
  const historyQuery = useQuery({
    queryKey: ['subscription-history', history?.id],
    queryFn: () => fetchSubscriptionHistory(history!.id),
    enabled: Boolean(history),
  });
  const statusOptions = ['', 'UPCOMING', 'ACTIVE', 'EXPIRED', 'CANCELLED'];
  const activePlanId = renewing ? renewPlanId : planId;
  const selectedPlan = plansQuery.data?.items.find((item) => item.id === activePlanId);
  const isCustomPlan = activePlanId === 'CUSTOM';
  const previewTotal =
    amountPattern.test(pricePerCamera) && /^\d{1,6}$/.test(cameraCount)
      ? parseAmount(pricePerCamera) * BigInt(cameraCount)
      : undefined;
  const renewalStart = renewing ? new Date(renewalStartsAt) : undefined;
  const previewStart = renewalStart ?? new Date(`${startsAt}T12:00:00+05:30`);
  const previewEnd = new Date(previewStart);
  const months = Number(durationMonths);
  if (Number.isInteger(months) && months >= 1 && months <= 120) {
    const day = previewEnd.getUTCDate();
    previewEnd.setUTCDate(1);
    previewEnd.setUTCMonth(previewEnd.getUTCMonth() + months);
    const lastDay = new Date(
      Date.UTC(previewEnd.getUTCFullYear(), previewEnd.getUTCMonth() + 1, 0),
    ).getUTCDate();
    previewEnd.setUTCDate(Math.min(day, lastDay));
  } else if (!durationMonths && selectedPlan?.customDurationDays) {
    previewEnd.setUTCDate(previewEnd.getUTCDate() + selectedPlan.customDurationDays);
  }
  const planCards = [...(plansQuery.data?.items ?? []), ...(inactivePlansQuery.data?.items ?? [])];
  const openPlanEditor = (plan: Plan | null) => {
    setEditingPlan(plan);
    setDuration(plan?.duration ?? 'MONTHLY');
    setDurationUnit(plan?.customDurationDays ? 'days' : 'months');
    setShowPlan(true);
  };
  const pricingFields = (
    <div className="grid gap-3 sm:grid-cols-2">
      {isCustomPlan && (
        <Field
          label="Custom plan name"
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
          placeholder="Custom Plan"
        />
      )}
      <Field
        label="Subscription Duration (months)"
        type="number"
        min="1"
        max="120"
        step="1"
        required={!(selectedPlan?.duration === 'CUSTOM' && !selectedPlan.customDurationMonths)}
        value={durationMonths}
        onChange={(e) => setDurationMonths(e.target.value)}
      />
      <Field
        label="Number of cameras"
        type="number"
        min="1"
        step="1"
        required
        value={cameraCount}
        onChange={(e) => setCameraCount(e.target.value)}
      />
      <Field
        label={isCustomPlan ? 'Subscription Amount (₹)' : 'Base Plan Amount (₹)'}
        type="number"
        min="0"
        step="0.01"
        required
        value={pricePerCamera}
        onChange={(e) => setPricePerCamera(e.target.value)}
      />
      {!isCustomPlan && (
        <Field
          label="Subscription Amount (₹)"
          readOnly
          value={
            previewTotal !== undefined && previewTotal <= BigInt(Number.MAX_SAFE_INTEGER)
              ? inr(Number(previewTotal))
              : ''
          }
        />
      )}
      {renewalStart && (
        <Field
          label="Subscription Start Date"
          readOnly
          value={indiaDate(renewalStart.toISOString())}
        />
      )}
      <Field
        label="Subscription End Date / Next Due Date"
        readOnly
        value={
          previewEnd.getTime() > previewStart.getTime() ? indiaDate(previewEnd.toISOString()) : ''
        }
      />
    </div>
  );
  return (
    <section aria-labelledby="subscriptions-title" className="min-w-0 space-y-4 sm:space-y-6">
      {view}
      <header className="flex flex-col gap-4 rounded-2xl border-l-4 border-[#B91C1C] bg-[#171717] p-4 text-white sm:p-6 xl:flex-row xl:items-center xl:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-[.2em] text-red-200">Subscriptions</p>
          <h1 id="subscriptions-title" className="mt-1 text-xl font-bold sm:text-2xl">
            Plans & coverage periods
          </h1>
          <p className="mt-1 text-sm text-white/75">Dates display in India Standard Time.</p>
        </div>
        {canAssign && role !== 'CUSTOMER' && (
          <div className="flex flex-wrap gap-2">
            {canManage && (
              <Button
                variant="secondary"
                className="min-h-11 grow sm:grow-0"
                onClick={() => openPlanEditor(null)}
              >
                Create plan
              </Button>
            )}
            <Button className="min-h-11 grow sm:grow-0" onClick={() => setShowAssign(true)}>
              Assign subscription
            </Button>
          </div>
        )}
      </header>
      {role !== 'CUSTOMER' && (
        <Panel className="p-3.5 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-navy font-semibold">Subscription plans</h2>
            <span className="text-xs text-slate-500">{planCards.length} plans</span>
          </div>
          {plansQuery.isLoading ? (
            <Skeleton className="h-16" />
          ) : plansQuery.error || inactivePlansQuery.error ? (
            <ErrorState
              retry={() => {
                void plansQuery.refetch();
                if (canManage) void inactivePlansQuery.refetch();
              }}
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {planCards.map((plan) => (
                <article
                  key={plan.id}
                  className="flex min-w-0 flex-col rounded-xl border border-slate-200 border-t-2 border-t-[#B91C1C] p-3 sm:p-4"
                >
                  <p className="break-words font-semibold text-navy">{plan.name}</p>
                  <p className="mt-1 text-sm text-slate-500">
                    {plan.duration === 'CUSTOM'
                      ? plan.customDurationMonths
                        ? `${plan.customDurationMonths} months`
                        : `${plan.customDurationDays} days`
                      : plan.duration.replace('_', ' ').toLowerCase()}
                  </p>
                  <p className="mt-2 font-bold tabular-nums text-navy">{inr(plan.pricePaise)}</p>
                  {plan.status === 'INACTIVE' && <Badge tone="amber">Inactive</Badge>}
                  {canManage && (
                    <div className="mt-auto grid grid-cols-2 gap-2 pt-3 sm:flex sm:flex-wrap">
                      <Button
                        variant="secondary"
                        className="min-h-11 px-2"
                        onClick={() => openPlanEditor(plan)}
                      >
                        Edit plan
                      </Button>
                      <Button
                        variant="ghost"
                        className="min-h-11 px-2"
                        disabled={editPlanMutation.isPending}
                        onClick={() =>
                          editPlanMutation.mutate({
                            id: plan.id,
                            input: { status: plan.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
                          })
                        }
                      >
                        {plan.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                      </Button>
                      <Button
                        variant="ghost"
                        className="col-span-2 min-h-11 px-2 text-[#B91C1C]!"
                        disabled={archivePlanMutation.isPending}
                        onClick={() => {
                          if (
                            window.confirm(
                              'Remove this plan from the catalogue? Existing subscriptions and invoices will be kept.',
                            )
                          )
                            archivePlanMutation.mutate(plan.id);
                        }}
                      >
                        Remove plan
                      </Button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </Panel>
      )}
      <Panel className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-100 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <h2 className="font-semibold">Customer subscriptions</h2>{focusCustomer&&<a href="/admin/subscriptions" className="text-red-700">Show all customers</a>}
          <select
            aria-label="Filter subscriptions"
            className="field min-h-11 w-full rounded-lg border border-slate-200 px-3 py-2 sm:w-auto"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            {statusOptions.map((v) => (
              <option key={v} value={v}>
                {v || 'All statuses'}
              </option>
            ))}
          </select>
        </div>
        {listQuery.isLoading ? (
          <div className="space-y-3 p-5">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : listQuery.error ? (
          <div className="p-5">
            <ErrorState retry={() => void listQuery.refetch()} />
          </div>
        ) : !listQuery.data?.items.length ? (
          <EmptyState
            title="No subscriptions found"
            description="Assigned plans and coverage periods will appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="block w-full text-left text-sm xl:table">
              <thead className="hidden bg-[#171717] text-xs uppercase text-white xl:table-header-group">
                <tr>
                  {[
                    'Plan',
                    'Customer',
                    'Start date',
                    'End date / next due',
                    'Invoice',
                    'Status',
                    'Actions',
                  ].map((x) => (
                    <th key={x} className="px-4 py-3">
                      {x}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="block xl:table-row-group">
                {listQuery.data.items.map((sub) => {
                  const plan = typeof sub.planId === 'object' ? sub.planId : undefined;
                  const invoice = typeof sub.invoiceId === 'object' ? sub.invoiceId : undefined;
                  const customer = typeof sub.customerId === 'object' ? sub.customerId : undefined;
                  return (
                    <tr
                      key={sub.id}
 ref={el=>{if(el&&role==="ADMIN"&&new URLSearchParams(location.search).get("renew")===sub.id&&!el.dataset.focused){el.dataset.focused="1";el.scrollIntoView({block:"center"});el.classList.add("bg-red-50")}}}
                      className="grid grid-cols-2 gap-1 border-t border-slate-100 p-2.5 xl:table-row xl:p-0"
                    >
                      <td className="col-span-2 min-w-0 break-words px-2 py-1 font-medium xl:px-4 xl:py-3">
                        {sub.planNameSnapshot ??
                          invoice?.lines?.[0]?.nameSnapshot ??
                          plan?.name ??
                          'Plan'}
                        <p className="text-xs text-slate-500">
                          {sub.cameraCount ?? '—'} cameras ·{' '}
                          {sub.durationMonths ? `${sub.durationMonths} months · ` : ''}
                          {sub.amountPaise !== undefined || invoice?.totalPaise !== undefined
                            ? inr(sub.amountPaise ?? invoice!.totalPaise)
                            : '—'}{' '}
                          total
                        </p>
                        {(sub.customPrice || sub.customDuration) && (
                          <p className="text-xs text-action">
                            {sub.customPrice ? 'Custom price' : ''}
                            {sub.customPrice && sub.customDuration ? ' · ' : ''}
                            {sub.customDuration ? 'Custom duration' : ''}
                          </p>
                        )}
                      </td>
                      <td className="col-span-2 min-w-0 break-words px-2 py-1 xl:px-4 xl:py-3">
                        <p className="font-medium">{customer?.displayName ?? 'Customer'}</p>
                        {customer?.customerNumber && (
                          <p className="mt-0.5 font-mono text-xs text-slate-500">
                            {customer.customerNumber}
                          </p>
                        )}
                      </td>
                      <td className="px-2 py-1 xl:px-4 xl:py-3">
                        <span className="block text-xs text-slate-500 xl:hidden">Start date</span>
                        {indiaDate(sub.startsAt)}
                      </td>
                      <td className="px-2 py-1 xl:px-4 xl:py-3">
                        <span className="block text-xs text-slate-500 xl:hidden">
                          End date / next due
                        </span>
                        {indiaDate(sub.endsAt)}
                      </td>
                      <td className="min-w-0 px-2 py-1 [overflow-wrap:anywhere] xl:px-4 xl:py-3">
                        <span className="block text-xs text-slate-500 xl:hidden">Invoice</span>
                        {sub.complimentary ? 'Complimentary' : sub.referralBillingPending
                          ? `Billing starts ${indiaDate(sub.startsAt)}` : invoice?.invoiceNumber ?? '—'}
                      </td>
                      <td className="min-w-0 px-2 py-1 xl:px-4 xl:py-3">
                        <span className="mb-1 block text-xs text-slate-500 xl:hidden">Status</span>
                        <Badge tone={statusTone(sub.status)}>{sub.status}</Badge>
                      </td>
                      <td className="col-span-2 min-w-0 px-2 py-1 xl:px-4 xl:py-3">
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="ghost"
                            className="min-h-11 px-2 xl:min-h-8"
                            onClick={() => setHistory(sub)}
                          >
                            History
                          </Button>
                          {canAssign && !sub.complimentary && !sub.referralBillingPending && sub.status !== 'CANCELLED' && (
                            <Button
                              variant="ghost"
                              className="min-h-11 px-2 xl:min-h-8"
                              onClick={() => {
                                const count = customer?.cameraCount ?? sub.cameraCount ?? 1;
                                setCameraCount(String(count));
                                if (!sub.planId) {
                                  selectPricingPlan('CUSTOM', true);
                                  setDurationMonths(String(sub.durationMonths ?? 1));
                                  const total = sub.fixedAmount
                                    ? (sub.amountPaise ?? 0)
                                    : (sub.pricePerCameraPaise ?? 0) * count;
                                  setPricePerCamera((total / 100).toFixed(2));
                                } else {
                                  const currentPlanId = plan?.id ?? String(sub.planId);
                                  const active = plansQuery.data?.items.some(
                                    (item) => item.id === currentPlanId,
                                  );
                                  selectPricingPlan(active ? currentPlanId : '', true);
                                  if (active && sub.customDuration && sub.durationMonths)
                                    setDurationMonths(String(sub.durationMonths));
                                  if (
                                    active &&
                                    sub.customPrice &&
                                    sub.pricePerCameraPaise !== undefined
                                  )
                                    setPricePerCamera((sub.pricePerCameraPaise / 100).toFixed(2));
                                }
                                setCustomName(sub.planNameSnapshot ?? 'Custom Plan');
                                setRenewalStartsAt(
                                  new Date(
                                    Math.max(new Date(sub.endsAt).getTime(), Date.now()),
                                  ).toISOString(),
                                );
                                setRenewing(sub);
                              }}
                            >
                              Renew / change plan
                            </Button>
                          )}
                          {canAssign && !sub.complimentary && !sub.referralBillingPending && ['ACTIVE', 'UPCOMING'].includes(sub.status) && (
                            <Button
                              variant="ghost"
                              className="min-h-11 px-2 text-red-700 xl:min-h-8"
                              onClick={() => {
                                if (window.confirm('Cancel this subscription?'))
                                  cancelMutation.mutate(sub.id);
                              }}
                            >
                              Cancel
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {canManage && showPlan && (
        <div className={modalOverlay}>
          <Panel className={modalPanel}>
            <h2 className="mb-4 text-xl font-bold text-navy">
              {editingPlan ? 'Edit subscription plan' : 'Create subscription plan'}
            </h2>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const amount = String(f.get('price') ?? '');
                if (!amountPattern.test(amount)) {
                  show('Enter a valid subscription amount.', 'error');
                  return;
                }
                const input = {
                  name: String(f.get('name')).trim(),
                  description: String(f.get('description')),
                  duration,
                  pricePaise: Number(parseAmount(amount)),
                  ...(duration === 'CUSTOM' &&
                    (durationUnit === 'days'
                      ? { customDurationDays: Number(f.get('customDuration')) }
                      : { customDurationMonths: Number(f.get('customDuration')) })),
                };
                if (editingPlan) editPlanMutation.mutate({ id: editingPlan.id, input });
                else planMutation.mutate(input);
              }}
            >
              <Field label="Plan name" name="name" defaultValue={editingPlan?.name} required />
              <Field
                label="Description"
                name="description"
                defaultValue={editingPlan?.description}
              />
              <label className="block text-sm">
                Subscription Duration
                <select
                  className="field mt-1 w-full rounded-xl border p-2.5"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value as Plan['duration'])}
                >
                  <option value="MONTHLY">1 month</option>
                  <option value="QUARTERLY">3 months</option>
                  <option value="HALF_YEARLY">6 months</option>
                  <option value="YEARLY">12 months</option>
                  <option value="CUSTOM">Custom</option>
                </select>
              </label>
              {duration === 'CUSTOM' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm">
                    Duration unit
                    <select
                      className="field mt-1 w-full rounded-xl border p-2.5"
                      value={durationUnit}
                      onChange={(e) =>
                        setDurationUnit(e.target.value === 'days' ? 'days' : 'months')
                      }
                    >
                      <option value="months">Months</option>
                      <option value="days">Days</option>
                    </select>
                  </label>
                  <Field
                    key={durationUnit}
                    label={durationUnit === 'days' ? 'Days' : 'Months'}
                    name="customDuration"
                    defaultValue={
                      durationUnit === 'days'
                        ? editingPlan?.customDurationDays
                        : editingPlan?.customDurationMonths
                    }
                    type="number"
                    min="1"
                    max={durationUnit === 'days' ? '3650' : '120'}
                    step="1"
                    required
                  />
                </div>
              )}
              <Field
                label="Subscription Amount (₹)"
                name="price"
                defaultValue={editingPlan ? (editingPlan.pricePaise / 100).toFixed(2) : undefined}
                type="number"
                min="0"
                step="0.01"
                required
              />
              <div className={modalActions}>
                <Button type="button" variant="secondary" onClick={() => setShowPlan(false)}>
                  Close
                </Button>
                <Button disabled={planMutation.isPending || editPlanMutation.isPending}>
                  Save plan
                </Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      {renewing && (
        <div className={modalOverlay}>
          <Panel className={modalPanel}>
            <h2 className="text-xl font-bold">Renew or change plan</h2>
            <p className="mt-2 text-sm text-slate-500">
              The new period starts when the current period ends (or today if it has expired). A new
              unpaid invoice will be generated; no payment is marked successful.
            </p>
            <label className="mt-4 block text-sm font-medium">
              Next subscription plan
              <select
                className="field mt-1 w-full rounded-xl border p-2.5"
                value={renewPlanId}
                onChange={(event) => selectPricingPlan(event.target.value, true)}
              >
                <option value="">Select a plan</option>
                {(plansQuery.data?.items ?? []).map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name} · {inr(plan.pricePaise)}
                  </option>
                ))}
                <option value="CUSTOM">Custom Plan</option>
              </select>
            </label>
            {pricingFields}
            <div className={`mt-5 ${modalActions}`}>
              <Button variant="secondary" onClick={() => setRenewing(null)}>
                Cancel
              </Button>
              <Button
                disabled={!renewPlanId || renewMutation.isPending}
                onClick={() => renewMutation.mutate({ id: renewing.id, planId: renewPlanId })}
              >
                {renewMutation.isPending ? 'Saving…' : 'Save next period'}
              </Button>
            </div>
          </Panel>
        </div>
      )}
      {showAssign && (
        <div className={modalOverlay}>
          <Panel className={modalPanel}>
            <h2 className="mb-4 text-xl font-bold">Assign subscription</h2>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                assignMutation.mutate();
              }}
            >
              <label className="block text-sm">
                Customer
                <select
                  required
                  className="field mt-1 w-full rounded-xl border p-2.5"
                  value={customerId}
                  onChange={(e) => {
                    setCustomerId(e.target.value);
                    setCameraCount(
                      String(
                        customersQuery.data?.items.find((item) => item.id === e.target.value)
                          ?.cameraCount ?? 1,
                      ),
                    );
                  }}
                >
                  <option value="">Select a customer</option>
                  {customersQuery.data?.items.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Subscription Plan
                <select
                  required
                  className="field mt-1 w-full rounded-xl border p-2.5"
                  value={planId}
                  onChange={(e) => selectPricingPlan(e.target.value)}
                >
                  <option value="">Select a plan</option>
                  {plansQuery.data?.items.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  <option value="CUSTOM">Custom Plan</option>
                </select>
              </label>
              {pricingFields}
              <Field
                label="Subscription Start Date"
                type="date"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                required
              />
              <p className="text-xs text-slate-500">
                An invoice will be created and linked to this period.
              </p>
              <div className={modalActions}>
                <Button type="button" variant="secondary" onClick={() => setShowAssign(false)}>
                  Close
                </Button>
                <Button disabled={assignMutation.isPending}>Assign</Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      {history && (
        <div className={modalOverlay}>
          <Panel className={modalPanel}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-bold">Subscription history</h2>
              <button aria-label="Close history" onClick={() => setHistory(null)}>
                ×
              </button>
            </div>
            {historyQuery.isLoading ? (
              <Skeleton className="h-16" />
            ) : historyQuery.error ? (
              <ErrorState retry={() => void historyQuery.refetch()} />
            ) : (
              historyQuery.data?.items.map((event, i) => (
                <div key={String(event.id ?? i)} className="border-t py-3">
                  <p className="font-medium">{String(event.type)}</p>
                  <p className="text-xs text-slate-500">
                    {event.occurredAt ? indiaDate(String(event.occurredAt)) : ''}
                  </p>
                  {typeof event.metadata === 'object' &&
                    event.metadata !== null &&
                    (() => {
                      const metadata = event.metadata as Record<string, unknown>;
                      const rows = [
                        ['Previous plan', metadata.previousPlanName],
                        ['New plan', metadata.newPlanName],
                        [
                          'Previous cameras',
                          metadata.previousCameraCount === undefined
                            ? undefined
                            : String(metadata.previousCameraCount),
                        ],
                        [
                          'New cameras',
                          metadata.newCameraCount === undefined
                            ? metadata.cameraCount === undefined
                              ? undefined
                              : String(metadata.cameraCount)
                            : String(metadata.newCameraCount),
                        ],
                        [
                          'Duration',
                          typeof metadata.durationMonths === 'number'
                            ? `${metadata.durationMonths} months`
                            : undefined,
                        ],
                        [
                          'Applies from',
                          metadata.appliesFrom === 'NEXT_RENEWAL' ? 'Next renewal' : undefined,
                        ],
                        [
                          'Previous amount',
                          typeof metadata.previousAmountPaise === 'number'
                            ? inr(metadata.previousAmountPaise)
                            : undefined,
                        ],
                        [
                          'New amount',
                          typeof metadata.newAmountPaise === 'number'
                            ? inr(metadata.newAmountPaise)
                            : undefined,
                        ],
                        [
                          'Period start',
                          metadata.startsAt ? indiaDate(String(metadata.startsAt)) : undefined,
                        ],
                        [
                          'Period end',
                          metadata.endsAt ? indiaDate(String(metadata.endsAt)) : undefined,
                        ],
                        [
                          'Changed by',
                          metadata.changedByRole === 'EMPLOYEE'
                            ? `Employee${metadata.changedByEmployeeId ? ` · ${String(metadata.changedByEmployeeId)}` : ''}`
                            : metadata.changedByRole === 'ADMIN'
                              ? 'Admin'
                              : undefined,
                        ],
                      ].filter((row): row is [string, string] => typeof row[1] === 'string');
                      return rows.length ? (
                        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                          {rows.map(([label, value]) => (
                            <div key={label}>
                              <dt className="text-slate-500">{label}</dt>
                              <dd className="break-words font-medium text-slate-700">{value}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : null;
                    })()}
                </div>
              ))
            )}
          </Panel>
        </div>
      )}
    </section>
  );
}
