import { authenticatedApiRequest } from '@/features/auth/auth-api';

export type Plan = {
  id: string;
  name: string;
  description?: string;
  duration: 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY' | 'CUSTOM';
  customDurationDays?: number;
  customDurationMonths?: number;
  pricePaise: number;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
};
export type Subscription = {
  id: string;
  customerId: { customerNumber?: string; displayName: string; cameraCount?: number } | string;
  planId?: Plan | string;
  invoiceId?:
    | {
        invoiceNumber: string;
        totalPaise: number;
        status: string;
        lines?: { nameSnapshot?: string }[];
      }
    | string;
  startsAt: string;
  endsAt: string;
  status: 'UPCOMING' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED';
  periodNumber: number;
  cameraCount?: number;
  pricePerCameraPaise?: number;
  fixedAmount?: boolean;
  durationMonths?: number;
  amountPaise?: number;
  planNameSnapshot?: string;
  customPrice?: boolean;
  customDuration?: boolean;
  complimentary?: boolean;
  referralBillingPending?: boolean;
};
export type SubscriptionPricing = {
  cameraCount?: number;
  durationMonths?: number;
  pricePerCameraPaise?: number;
  customPlan?: { name: string; durationMonths: number; amountPaise: number };
};
export type Page<T> = {
  items: T[];
  pagination: { page: number; limit: number; total: number; pages: number };
};
export const fetchPlans = () =>
  authenticatedApiRequest<Page<Plan>>('/subscriptions/plans?limit=100');
export const fetchInactivePlans = () =>
  authenticatedApiRequest<Page<Plan>>('/subscriptions/plans?limit=100&status=INACTIVE');
export const createPlan = (input: Partial<Plan>) =>
  authenticatedApiRequest('/subscriptions/plans', { method: 'POST', body: JSON.stringify(input) });
export const updatePlan = (id: string, input: Partial<Plan>) =>
  authenticatedApiRequest(`/subscriptions/plans/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
export const archivePlan = (id: string) =>
  authenticatedApiRequest(`/subscriptions/plans/${id}`, { method: 'DELETE' });
export const fetchSubscriptions = (status = '', customerId = '') =>
  authenticatedApiRequest<Page<Subscription>>(
    `/subscriptions?limit=100${customerId ? "&customerId="+encodeURIComponent(customerId):""}${status ? `&status=${status}` : ''}`,
  );
export const assignSubscription = (
  input: {
    customerId: string;
    planId?: string;
    startsAt: string;
  } & SubscriptionPricing,
) =>
  authenticatedApiRequest('/subscriptions', {
    method: 'POST',
    body: JSON.stringify({
      ...input,
      startsAt: new Date(`${input.startsAt}T12:00:00+05:30`).toISOString(),
    }),
  });
export const renewSubscription = (
  id: string,
  input: { planId?: string; startsAt?: string } & SubscriptionPricing = {},
) =>
  authenticatedApiRequest(`/subscriptions/${id}/renew`, {
    method: 'POST',
    body: JSON.stringify({ renewalKey: crypto.randomUUID(), ...input }),
  });
export const cancelSubscription = (id: string) =>
  authenticatedApiRequest(`/subscriptions/${id}/cancel`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
export const fetchSubscriptionHistory = (id: string) =>
  authenticatedApiRequest<Page<Record<string, unknown>>>(`/subscriptions/${id}/history`);
