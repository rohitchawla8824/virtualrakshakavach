import { authenticatedApiRequest } from '@/features/auth/auth-api';
export type Invoice = {
  documentKind?: string;
  id: string;
  invoiceNumber: string;
  customerId: string;
  customerSnapshot?: {
    customerNumber?: string;
    displayName?: string;
    shopName?: string;
    email?: string;
    phone?: string;
    address?: string;
  };
  lines: Array<{
    catalogueItemIdSnapshot?: string;
    chargeType?: 'INSTALLATION_CHARGE';
    nameSnapshot: string;
    descriptionSnapshot?: string;
    quantity: number;
    unitPricePaise: number;
    subtotalPaise?: number;
    discountPaise?: number;
    taxLabel?: string;
    taxRateBps?: number;
    taxPaise?: number;
    lineTotalPaise: number;
  }>;
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise?: number;
  taxPaise: number;
  totalPaise: number;
  status: string;
  issuedAt: string;
  canReissue?: boolean;
  cancelledAt?: string;
  cancelledByName?: string;
  cancelledByUserId?: string;
  cancellationReason?: string;
  dueAt: string;
  paidPaise?: number;
  outstandingPaise?: number;
  paymentStatus?: string;
  paymentTerms?: string;
  paymentInstructions?: string;
  upiPaymentLink?: string;
  notes?: string;
  taxConfigurationStatus?: string;
  taxLabel?: string;
  pendingPeriods?: number;
  pendingMonths?: number;
  supersededBy?: string;
  subscriptionPeriods?: Array<{
    invoiceId: string;
    invoiceNumber: string;
    startsAt?: string;
    endsAt?: string;
    planName: string;
    cameraCount?: number;
    durationMonths?: number;
    totalPaise: number;
    paidPaise: number;
    outstandingPaise: number;
    paymentStatus: string;
  }>;
  paymentHistory?: Array<{
    id: string;
    amountPaise: number;
    createdAt: string;
    paymentId: Payment | string;
    invoiceId?: string;
  }>;
};
export type Payment = {
  id: string;
  customerId: string;
  amountPaise: number;
  method: string;
  status: string;
  reference?: string;
  collectionBreakdown?: { subscriptionPaise: number; installationPaise: number; otherPaise: number };
  receivedAt?: string;
  createdAt: string;
};
export type PaymentSubmission = {
  id: string;
  customerId: string | { id: string; customerNumber?: string; displayName?: string };
  invoiceId: string | { id: string; invoiceNumber: string; totalPaise: number };
  subscriptionStatementId?: string;
  paymentId?: string;
  amountPaise: number;
  transactionReference: string;
  receivedAt: string;
  proofContentType?: string;
  status: 'PENDING_VERIFICATION' | 'APPROVED' | 'REJECTED';
  verifiedAmountPaise?: number;
  verifiedAt?: string;
  createdAt: string;
};
export type InvoiceListResponse = {
  items: Invoice[];
  pagination: { page: number; limit: number; total: number; pages: number };
};
export const fetchBillingOverview = () => authenticatedApiRequest<{
  outstandingPaise?: number;
  pendingMonths?: number;
  pendingPeriods?: number;
  approvedPaymentPaise?: number;
  approvedPaymentCount?: number;
  pendingVerification?: number;
}>('/invoices/overview');
export const fetchInvoices = () =>
  authenticatedApiRequest<InvoiceListResponse>('/invoices?limit=100&view=consolidated');
export async function fetchAllInvoices() {
  const first = await authenticatedApiRequest<InvoiceListResponse>('/invoices?page=1&limit=100&view=consolidated');
  const items = [...first.items];
  for (let page = 2; page <= first.pagination.pages; page += 1) {
    const next = await authenticatedApiRequest<InvoiceListResponse>(
      `/invoices?page=${page}&limit=100&view=consolidated`,
    );
    items.push(...next.items);
  }
  return { items, pagination: { ...first.pagination, page: 1, limit: items.length } };
}
export const fetchFilteredInvoices = (params: URLSearchParams) =>
  authenticatedApiRequest<InvoiceListResponse>(`/invoices?${params.toString()}`);
export const invoiceRouteId = (invoice: Invoice) =>
  invoice.documentKind === 'SUBSCRIPTION_STATEMENT' ? `sub-${invoice.id}` : invoice.id;
const invoicePath = (id: string) => id.startsWith('sub-') ? `/invoices/statements/${id.slice(4)}` : `/invoices/${id}`;
export const invoicePdfUrl = (id: string) => `/api/v1${invoicePath(id)}/pdf`;
export const fetchInvoice = (id: string) =>
  authenticatedApiRequest<{ invoice: Invoice }>(invoicePath(id));
export const issueInvoice = (id: string) =>
  authenticatedApiRequest<{ invoice: Invoice }>(`/invoices/${id}/issue`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
export const reissueSubscriptionInvoice = (id: string) =>
  authenticatedApiRequest<{ invoice: Invoice }>(`/invoices/${id}/reissue`, { method: 'POST', body: '{}' });
export const voidInvoice = (id: string, reason: string) =>
  authenticatedApiRequest<{ invoice: Invoice }>(`/invoices/${id}/void`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
export type CollectionPeriod = 'all' | 'today' | 'month' | 'custom';
export type CollectionRange = { period: Exclude<CollectionPeriod, 'custom'> } | {
  period: 'custom';
  from: string;
  to: string;
};
type CollectionTotal = { amountPaise: string; count: number };
export function fetchCollectionOverview(range: CollectionRange, page: number, signal: AbortSignal) {
  const query = new URLSearchParams({ ...range, page: String(page) });
  return authenticatedApiRequest<{
    items: {
      id: string;
      receivedOn: string;
      amountPaise: number;
      method: string;
      customerName?: string;
      customerNumber?: string;
    }[];
    totals: Record<CollectionPeriod, CollectionTotal>;
    pagination: { page: number; count: number; pages: number };
  }>(`/payments/collection-overview?${query}`, { signal });
}
export const fetchCollections = (page: number) =>
  authenticatedApiRequest<{ items: Payment[]; pagination: InvoiceListResponse['pagination'] }>(`/payments?view=collections&page=${page}`);
export const fetchPayments = () =>
  authenticatedApiRequest<{ items: Payment[] }>('/payments?limit=100');
export async function fetchAllPayments() {
  const first = await authenticatedApiRequest<{
    items: Payment[];
    pagination: { page: number; limit: number; total: number; pages: number };
  }>('/payments?page=1&limit=100');
  const items = [...first.items];
  for (let page = 2; page <= first.pagination.pages; page += 1) {
    const next = await authenticatedApiRequest<{
      items: Payment[];
      pagination: { page: number; limit: number; total: number; pages: number };
    }>(`/payments?page=${page}&limit=100`);
    items.push(...next.items);
  }
  return { items, pagination: { ...first.pagination, page: 1, limit: items.length } };
}
export const fetchPaymentDetails = (id: string) =>
  authenticatedApiRequest<{
    allocations: Array<{ invoiceId: { id: string; invoiceNumber: string }; amountPaise: number }>;
  }>(`/payments/${id}`);
export const fetchTaxConfigurations = () =>
  authenticatedApiRequest<{
    items: Array<{ id: string; name: string; rateBps: number; mode: 'EXCLUSIVE' | 'INCLUSIVE' }>;
  }>('/tax-configurations');
export const createTaxConfiguration = (data: unknown) =>
  authenticatedApiRequest('/tax-configurations', { method: 'POST', body: JSON.stringify(data) });
export const createInvoice = (data: unknown) =>
  authenticatedApiRequest<{ invoice: Invoice }>('/invoices', {
    method: 'POST',
    body: JSON.stringify(data),
  });
export const recordPayment = (data: unknown) =>
  authenticatedApiRequest<{ payment: Payment }>('/payments', {
    method: 'POST',
    body: JSON.stringify(data),
  });
export const createRefund = (data: unknown) =>
  authenticatedApiRequest<{ refund: { id: string } }>('/refunds', {
    method: 'POST',
    body: JSON.stringify(data),
  });
export const fetchRefunds = () =>
  authenticatedApiRequest<{
    items: Array<{
      id: string;
      paymentId: string;
      invoiceId?: string;
      amountPaise: number;
      status: string;
      reason: string;
    }>;
  }>('/refunds');
export const decideRefund = (refundId: string, approve: boolean) =>
  authenticatedApiRequest<{ refund: { id: string } }>(`/refunds/${refundId}/decision`, {
    method: 'PATCH',
    body: JSON.stringify({ approve }),
  });
export const fetchPaymentSubmissions = (status?: PaymentSubmission['status']) =>
  authenticatedApiRequest<{ items: PaymentSubmission[] }>(
    `/payments/submissions${status ? `?status=${encodeURIComponent(status)}` : ''}`,
  );
export const submitUpiPayment = (data: {
  invoiceId: string;
  amountPaise: number;
  transactionReference: string;
  receivedAt: string;
  proof?: File;
}) => {
  const body = new FormData();
  body.set('invoiceId', data.invoiceId);
  body.set('amountPaise', String(data.amountPaise));
  body.set('transactionReference', data.transactionReference);
  body.set('receivedAt', data.receivedAt);
  if (data.proof) body.set('proof', data.proof);
  return authenticatedApiRequest<{ submission: PaymentSubmission }>('/payments/submissions', {
    method: 'POST',
    body,
  });
};
export const decidePaymentSubmission = (
  submissionId: string,
  data: { approve: boolean; verifiedAmountPaise?: number; note: string;
    allocations?: Array<{ invoiceId: string; amountPaise: number }> },
) =>
  authenticatedApiRequest(`/payments/submissions/${submissionId}/decision`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
export const fetchNotifications = () =>
  authenticatedApiRequest<{
    items: Array<{ id: string; type: string; message?: string; createdAt: string }>;
  }>('/notifications');
export const fetchLedger = (customerId: string) =>
  authenticatedApiRequest<{ summary: Record<string, number | string>; invoices: Invoice[] }>(
    `/ledger/${customerId}`,
  );
