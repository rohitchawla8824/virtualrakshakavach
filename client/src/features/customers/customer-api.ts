import { authenticatedApiRequest } from '@/features/auth/auth-api';

export type EmployeeOption = { id: string; displayName: string; status: string };
export type CustomerRecord = {
  id: string;
  customerNumber?: string;
  displayName: string;
  shopName?: string;
  shopAddress?: string;
  email?: string;
  hasLogin?: boolean;
  phone?: string;
  cameraCount?: number;
  installationChargePaise?: number;
  installationInvoicedPaise?: number;
  installationChargeBilled?: boolean;
  installationSponsored?: boolean;
  referral?: {
    rewardRecipient?: 'REFERRER';
    rewardStatus?: string;
    complimentaryOnly?: boolean;
    referrerNumber: string;
    referrerName: string;
    appliedAt: string;
    startsAt?: string;
    endsAt?: string;
    nextBillingAt?: string;
    valuePaise: number;
    sponsoredInstallationPaise?: number;
    installationWaived: boolean;
    cancelledAt?: string;
    billedAt?: string;
  };
  referralRewards?: {
    customerId?: string;
    customerNumber?: string;
    customerName?: string;
    appliedAt: string;
    startsAt?: string;
    endsAt?: string;
    status: string;
  }[];
  status: 'ACTIVE' | 'INACTIVE';
  archivedAt?: string;
  assignedEmployeeIds?: (EmployeeOption | string)[];
  primaryEmployeeId?: EmployeeOption | string | null;
  createdAt?: string;
  currentSubscription?: {
    id: string;
    planName: string;
    amountPaise: number;
    complimentary?: boolean;
    startsAt: string;
    endsAt: string;
    status: 'ACTIVE' | 'UPCOMING' | 'EXPIRED' | 'CANCELLED';
  } | null;
};
export type CustomerPage = {
  items: CustomerRecord[];
  pagination: { page: number; limit: number; total: number; pages: number };
};
export type CustomerDetail = {
  customer: CustomerRecord;
  financialSummary: {
    invoiceCount: number;
    paymentCount: number;
    invoicedPaise: number;
    receivedPaise: number;
    allocatedPaise: number;
    outstandingPaise: number;
    advancePaise: number;
    currency: 'INR';
  };
};
export type CustomerAccountActivation = {
  customerId: string;
  email?: string;
  delivery: 'EMAIL' | 'STAFF_HANDOFF' | 'NONE';
  activationUrl?: string;
};

export async function fetchCustomers(
  params: { q: string; status: string; page: number; limit: number },
  signal?: AbortSignal,
): Promise<CustomerPage> {
  const query = new URLSearchParams();
  if (params.q) query.set('q', params.q);
  if (params.status !== 'ALL') query.set('status', params.status);
  query.set('page', String(params.page));
  query.set('limit', String(params.limit));
  return authenticatedApiRequest<CustomerPage>(`/customers?${query.toString()}`, { signal });
}

export function fetchCustomer(customerId: string): Promise<CustomerDetail> {
  return authenticatedApiRequest<CustomerDetail>(`/customers/${customerId}`);
}

export function fetchOwnCustomer(): Promise<CustomerDetail> {
  return authenticatedApiRequest<CustomerDetail>('/customers/me');
}

export function fetchReferrers(q: string, signal?: AbortSignal) {
  return authenticatedApiRequest<{ items: { id: string; name: string; customerNumber: string }[] }>(
    `/customers/referrers?${new URLSearchParams({ q })}`,
    { signal },
  );
}

export function cancelReferral(customerId: string, reason: string) {
  return authenticatedApiRequest<{ cancelled: boolean }>(`/customers/${customerId}/referral/cancel`, {
    method: 'POST', body: JSON.stringify({ reason }),
  });
}
export function correctReferrer(customerId: string, referrerId: string, reason: string) {
  return authenticatedApiRequest<{ updated: boolean }>(`/customers/${customerId}/referral`, {
    method: 'PATCH', body: JSON.stringify({ referrerId, reason }),
  });
}

export type EmployeeProfile = {
  _id: string;
  employeeCode: string;
  displayName: string;
  phone?: string;
  permissions: string[];
  status: 'ACTIVE' | 'INACTIVE';
  createdAt: string;
};
export const fetchOwnEmployeeProfile = () =>
  authenticatedApiRequest<{ profile: EmployeeProfile }>('/employees/me');
export function fetchCustomerRecords(
  customerId: string | undefined,
  kind: 'subscriptions' | 'invoices' | 'payments',
  page = 1,
  limit = 10,
) {
  const path = customerId ? `/customers/${customerId}/${kind}` : `/customers/me/${kind}`;
  return authenticatedApiRequest<{
    items: Record<string, unknown>[];
    statement?: {
      _id: string; invoiceNumber: string; pendingMonths: number; totalPaise: number;
      paidPaise: number; outstandingPaise: number; paymentStatus: string;
    };
    pagination: { page: number; limit: number; total: number; pages: number };
  }>(`${path}?page=${page}&limit=${limit}`);
}

export function fetchAssignableEmployees() {
  return authenticatedApiRequest<{ items: EmployeeOption[] }>('/employees/assignable?limit=100');
}

export function createCustomer(input: {
  displayName: string;
  shopName?: string;
  shopAddress?: string;
  email?: string;
  phone?: string;
  password?: string;
  subscriptionPlanId?: string;
  referredByCustomerId?: string;
  customPlan?: { name: string; durationMonths: number; amountPaise: number };
  durationMonths?: number;
  pricePerCameraPaise?: number;
  cameraCount?: number;
  subscriptionStartsAt: string;
  installationChargePaise?: number;
  assignedEmployeeIds?: string[];
  primaryEmployeeId?: string;
}) {
  return authenticatedApiRequest<CustomerAccountActivation>('/customers', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createCustomerAccount(customerId: string, password: string) {
  return authenticatedApiRequest<CustomerAccountActivation>(`/customers/${customerId}/activation`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function updateCustomer(
  customerId: string,
  input: {
    cameraCount?: number;
    displayName?: string;
    shopName?: string | null;
    shopAddress?: string | null;
    email?: string | null;
    phone?: string | null;
    installationChargePaise?: number;
    assignedEmployeeIds?: string[];
    primaryEmployeeId?: string | null;
  },
) {
  return authenticatedApiRequest<{ customer: CustomerRecord }>(`/customers/${customerId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function unarchiveCustomer(customerId: string) {
  return authenticatedApiRequest<void>(`/customers/${customerId}/unarchive`, { method: 'POST' });
}

export function permanentlyDeleteCustomer(customerId: string) {
  return authenticatedApiRequest<void>(`/customers/${customerId}/permanent`, { method: 'DELETE' });
}

export function archiveCustomer(customerId: string) {
  return authenticatedApiRequest<{ customer: CustomerRecord }>(`/customers/${customerId}`, {
    method: 'DELETE',
  });
}

export function setCustomerStatus(customerId: string, status: 'ACTIVE' | 'INACTIVE') {
  return authenticatedApiRequest<{ customer: CustomerRecord }>(`/customers/${customerId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export function resetCustomerPassword(customerId: string, password: string) {
  return authenticatedApiRequest<{ message: string }>(`/customers/${customerId}/password-reset`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function requestCustomerEmailChange(customerId: string, email: string) {
  return authenticatedApiRequest<{ result: string; message: string }>(
    `/customers/${customerId}/email-change`,
    { method: 'POST', body: JSON.stringify({ email }) },
  );
}
