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
  const [editingPrice, setEditingPrice] = useState('');
  const [editingName, setEditingName] = useState('');
  const [editingMonths, setEditingMonths] = useState('');
  const [showAssign, setShowAssign] = useState(false);
  const [duration, setDuration] = useState('MONTHLY');
  const [history, setHistory] = useState<Subscription | null>(null);
  const [renewing, setRenewing] = useState<Subscription | null>(null);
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
  const listQuery = useQuery({
    queryKey: ['subscriptions', status],
    queryFn: () => fetchSubscriptions(status),
  });
  const customersQuery = useQuery({
    queryKey: ['subscription-customers'],
    queryFn: () => fetchCustomers({ q: '', status: 'ACTIVE', page: 1, limit: 100 }),
    enabled: role !== 'CUSTOMER' && showAssign,
  });
  const canManage =
    role === 'ADMIN' || (userQuery.data?.permissions ?? []).includes('subscriptions:manage');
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
      !/^\d{1,12}(\.\d{1,2})?$/.test(pricePerCamera)
    )
      throw new Error('Enter a positive whole camera count, 1 to 120 months and a valid price.');
    const [rupees, fraction = ''] = pricePerCamera.split('.');
    const price = Number(BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0')));
    if (!Number.isSafeInteger(price)) throw new Error('Price is too large.');
    return id === 'CUSTOM'
      ? {
          cameraCount: count,
          customPlan: {
            name: customName.trim() || 'Custom Plan',
            durationMonths: months,
            pricePerCameraPaise: price,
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
    mutationFn: ({
      id,
      pricePaise,
      name,
      customDurationMonths,
    }: {
      id: string;
      pricePaise: number;
      name: string;
      customDurationMonths: number;
    }) => updatePlan(id, { pricePaise, name, customDurationMonths }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscription-plans'] });
      setEditingPlan(null);
      show('Plan price updated.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Could not update plan.', 'error'),
  });
  const archivePlanMutation = useMutation({
    mutationFn: archivePlan,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subscription-plans'] });
      show('Plan deactivated.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Could not deactivate plan.', 'error'),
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
      renewSubscription(id, pricingInput(planId ?? '')),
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
  const pricingFields = (
    <div className="grid gap-3 sm:grid-cols-2">
      {(renewing ? renewPlanId : planId) === 'CUSTOM' && (
        <Field
          label="Custom plan name"
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
          placeholder="Custom Plan"
        />
      )}
      <Field
        label="Duration (months)"
        type="number"
        min="1"
        max="120"
        step="1"
        required={
          !(
            plansQuery.data?.items.find((item) => item.id === (renewing ? renewPlanId : planId))
              ?.duration === 'CUSTOM' &&
            !plansQuery.data?.items.find((item) => item.id === (renewing ? renewPlanId : planId))
              ?.customDurationMonths
          )
        }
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
        label="Price per camera (₹)"
        type="number"
        min="0"
        step="0.01"
        required
        value={pricePerCamera}
        onChange={(e) => setPricePerCamera(e.target.value)}
      />
      <Field
        label="Total subscription (₹)"
        readOnly
        value={
          Number.isFinite(Number(pricePerCamera) * Number(cameraCount))
            ? String(Number(pricePerCamera) * Number(cameraCount))
            : ''
        }
      />
    </div>
  );
  return (
    <main className="space-y-6 p-4 sm:p-7">
      {view}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[.2em] text-red-700">Subscriptions</p>
          <h1 className="mt-1 text-2xl font-bold text-slate-950">Plans & coverage periods</h1>
          <p className="mt-1 text-sm text-slate-500">Dates display in India Standard Time.</p>
        </div>
        <div className="flex gap-2">
          {canManage && (
            <Button variant="secondary" onClick={() => setShowPlan(true)}>
              Create plan
            </Button>
          )}
          {canAssign && role !== 'CUSTOMER' && (
            <Button onClick={() => setShowAssign(true)}>Assign subscription</Button>
          )}
        </div>
      </header>
      {role !== 'CUSTOMER' && (
        <Panel className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Subscription plans</h2>
            <span className="text-xs text-slate-500">
              {plansQuery.data?.pagination.total ?? 0} plans
            </span>
          </div>
          {plansQuery.isLoading ? (
            <Skeleton className="h-16" />
          ) : plansQuery.error ? (
            <ErrorState retry={() => void plansQuery.refetch()} />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              {(plansQuery.data?.items ?? []).map((plan) => (
                <div key={plan.id} className="rounded-xl border border-slate-200 p-4">
                  <p className="font-semibold">{plan.name}</p>
                  <p className="mt-1 text-sm text-slate-500">
                    {plan.duration === 'CUSTOM'
                      ? plan.customDurationMonths
                        ? `${plan.customDurationMonths} months`
                        : `${plan.customDurationDays} days`
                      : plan.duration.replace('_', ' ').toLowerCase()}
                  </p>
                  <p className="mt-2 font-bold">{inr(plan.pricePaise)} per camera</p>
                  {role === 'ADMIN' && plan.duration === 'CUSTOM' && (
                    <div className="mt-3 flex gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setEditingPlan(plan);
                          setEditingPrice(String(plan.pricePaise / 100));
                          setEditingName(plan.name);
                          setEditingMonths(
                            String(
                              plan.customDurationMonths ??
                                Math.ceil((plan.customDurationDays ?? 30) / 30),
                            ),
                          );
                        }}
                      >
                        Edit plan
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          if (
                            window.confirm(
                              'Deactivate this plan template? Existing subscriptions remain unchanged.',
                            )
                          )
                            archivePlanMutation.mutate(plan.id);
                        }}
                      >
                        Deactivate
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-5">
          <h2 className="font-semibold">Customer subscriptions</h2>
          <select
            aria-label="Filter subscriptions"
            className="field rounded-lg border border-slate-200 px-3 py-2"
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
            <table className="w-full min-w-[850px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {[
                    'Plan',
                    'Customer',
                    'Start date',
                    'End date',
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
              <tbody>
                {listQuery.data.items.map((sub) => {
                  const plan = typeof sub.planId === 'object' ? sub.planId : undefined;
                  const invoice = typeof sub.invoiceId === 'object' ? sub.invoiceId : undefined;
                  const customer = typeof sub.customerId === 'object' ? sub.customerId : undefined;
                  return (
                    <tr key={sub.id} className="border-t border-slate-100">
                      <td className="px-4 py-3 font-medium">
                        {sub.planNameSnapshot ?? plan?.name ?? 'Plan'}
                        <p className="text-xs text-slate-500">
                          {sub.cameraCount ?? '—'} cameras ·{' '}
                          {sub.pricePerCameraPaise !== undefined
                            ? inr(sub.pricePerCameraPaise)
                            : '—'}{' '}
                          each · {sub.amountPaise !== undefined ? inr(sub.amountPaise) : '—'} total
                        </p>
                        {(sub.customPrice || sub.customDuration) && (
                          <p className="text-xs text-cyan-700">
                            {sub.customPrice ? 'Custom price' : ''}
                            {sub.customPrice && sub.customDuration ? ' · ' : ''}
                            {sub.customDuration ? 'Custom duration' : ''}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium">{customer?.displayName ?? 'Customer'}</p>
                        {customer?.customerNumber && (
                          <p className="mt-0.5 font-mono text-xs text-slate-500">
                            {customer.customerNumber}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">{indiaDate(sub.startsAt)}</td>
                      <td className="px-4 py-3">{indiaDate(sub.endsAt)}</td>
                      <td className="px-4 py-3">{invoice?.invoiceNumber ?? '—'}</td>
                      <td className="px-4 py-3">
                        <Badge tone={statusTone(sub.status)}>{sub.status}</Badge>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex gap-2">
                          <Button
                            variant="ghost"
                            className="min-h-8 px-2"
                            onClick={() => setHistory(sub)}
                          >
                            History
                          </Button>
                          {canAssign && sub.status !== 'CANCELLED' && (
                            <Button
                              variant="ghost"
                              className="min-h-8 px-2"
                              onClick={() => {
                                setRenewPlanId(
                                  typeof sub.planId === 'object' ? sub.planId.id : 'CUSTOM',
                                );
                                setCameraCount(
                                  String(
                                    (typeof sub.customerId === 'object'
                                      ? sub.customerId.cameraCount
                                      : undefined) ??
                                      sub.cameraCount ??
                                      1,
                                  ),
                                );
                                setDurationMonths(
                                  sub.durationMonths ? String(sub.durationMonths) : '',
                                );
                                setPricePerCamera(
                                  String(
                                    (sub.pricePerCameraPaise ??
                                      (typeof sub.planId === 'object'
                                        ? sub.planId.pricePaise
                                        : 0)) / 100,
                                  ),
                                );
                                setCustomName(sub.planNameSnapshot ?? 'Custom Plan');
                                setRenewing(sub);
                              }}
                            >
                              Renew / change plan
                            </Button>
                          )}
                          {canAssign && ['ACTIVE', 'UPCOMING'].includes(sub.status) && (
                            <Button
                              variant="ghost"
                              className="min-h-8 px-2 text-red-700"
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
      {showPlan && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <Panel className="w-full max-w-lg p-6">
            <h2 className="mb-4 text-xl font-bold">Create subscription plan</h2>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                planMutation.mutate({
                  name: f.get('name'),
                  description: f.get('description'),
                  duration,
                  pricePaise: Math.round(Number(f.get('price')) * 100),
                  ...(duration === 'CUSTOM'
                    ? { customDurationMonths: Number(f.get('months')) }
                    : {}),
                });
              }}
            >
              <Field label="Plan name" name="name" required />
              <Field label="Description" name="description" />
              <label className="block text-sm">
                Duration
                <select
                  className="field mt-1 w-full rounded-xl border p-2.5"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                >
                  {['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'CUSTOM'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              {duration === 'CUSTOM' && (
                <Field
                  label="Months"
                  name="months"
                  type="number"
                  min="1"
                  max="120"
                  step="1"
                  required
                />
              )}
              <Field
                label="Price per camera (₹)"
                name="price"
                type="number"
                min="0"
                step="0.01"
                required
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setShowPlan(false)}>
                  Close
                </Button>
                <Button disabled={planMutation.isPending}>Save plan</Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      {editingPlan && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <Panel className="w-full max-w-md p-6">
            <h2 className="mb-4 text-xl font-bold">Edit {editingPlan.name}</h2>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  !/^\d{1,12}(\.\d{1,2})?$/.test(editingPrice) ||
                  !Number.isInteger(Number(editingMonths)) ||
                  Number(editingMonths) < 1 ||
                  Number(editingMonths) > 120
                ) {
                  show('Enter a valid price and duration.', 'error');
                  return;
                }
                const [rupees, fraction = ''] = editingPrice.split('.');
                editPlanMutation.mutate({
                  id: editingPlan.id,
                  name: editingName.trim(),
                  customDurationMonths: Number(editingMonths),
                  pricePaise: Number(BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0'))),
                });
              }}
            >
              <Field
                label="Plan name"
                required
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
              />
              <Field
                label="Duration (months)"
                type="number"
                min="1"
                max="120"
                step="1"
                required
                value={editingMonths}
                onChange={(e) => setEditingMonths(e.target.value)}
              />
              <Field
                label="Price per camera (₹)"
                type="number"
                min="0"
                step="0.01"
                required
                value={editingPrice}
                onChange={(e) => setEditingPrice(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setEditingPlan(null)}>
                  Cancel
                </Button>
                <Button disabled={editPlanMutation.isPending}>Save</Button>
              </div>
            </form>
          </Panel>
        </div>
      )}
      {renewing && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <Panel className="w-full max-w-lg p-6">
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
                    {plan.name} · {inr(plan.pricePaise)} per camera
                  </option>
                ))}
                <option value="CUSTOM">Custom Plan</option>
              </select>
            </label>
            {pricingFields}
            <div className="mt-5 flex justify-end gap-2">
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
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <Panel className="w-full max-w-lg p-6">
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
                Plan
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
                label="Start date"
                type="date"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                required
              />
              <p className="text-xs text-slate-500">
                An invoice will be created and linked to this period.
              </p>
              <div className="flex justify-end gap-2">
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
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <Panel className="max-h-[80vh] w-full max-w-lg overflow-auto p-6">
            <div className="mb-4 flex justify-between">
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
                          'Price per camera',
                          typeof metadata.pricePerCameraPaise === 'number'
                            ? inr(metadata.pricePerCameraPaise)
                            : undefined,
                        ],
                        [
                          'Previous price per camera',
                          typeof metadata.previousPricePerCameraPaise === 'number'
                            ? inr(metadata.previousPricePerCameraPaise)
                            : undefined,
                        ],
                        [
                          'New price per camera',
                          typeof metadata.newPricePerCameraPaise === 'number'
                            ? inr(metadata.newPricePerCameraPaise)
                            : undefined,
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
                              <dd className="font-medium text-slate-700">{value}</dd>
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
    </main>
  );
}
