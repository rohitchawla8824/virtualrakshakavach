import { authenticatedApiRequest } from '@/features/auth/auth-api';
export type Invoice = {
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
  dueAt: string;
  paidPaise?: number;
  outstandingPaise?: number;
  paymentStatus?: string;
  paymentTerms?: string;
  paymentInstructions?: string;
  notes?: string;
  taxConfigurationStatus?: string;
  taxLabel?: string;
  paymentHistory?: Array<{
    id: string;
    amountPaise: number;
    createdAt: string;
    paymentId: Payment | string;
  }>;
};
export type Payment = {
  id: string;
  customerId: string;
  amountPaise: number;
  method: string;
  status: string;
  reference?: string;
  receivedAt?: string;
  createdAt: string;
};
export type PaymentSubmission = {
  id: string;
  customerId: string | { id: string; customerNumber?: string; displayName?: string };
  invoiceId: string | { id: string; invoiceNumber: string; totalPaise: number };
  amountPaise: number;
  transactionReference: string;
  receivedAt: string;
  proofContentType?: string;
  status: 'PENDING_VERIFICATION' | 'APPROVED' | 'REJECTED';
  verifiedAmountPaise?: number;
  verifiedAt?: string;
  createdAt: string;
};
type InvoiceListResponse = {
  items: Invoice[];
  pagination: { page: number; limit: number; total: number; pages: number };
};
export const fetchInvoices = () =>
  authenticatedApiRequest<InvoiceListResponse>('/invoices?limit=100');
export const fetchFilteredInvoices = (params: URLSearchParams) =>
  authenticatedApiRequest<InvoiceListResponse>(`/invoices?${params.toString()}`);
export const fetchInvoice = (id: string) =>
  authenticatedApiRequest<{ invoice: Invoice }>(`/invoices/${id}`);
export const issueInvoice = (id: string) =>
  authenticatedApiRequest<{ invoice: Invoice }>(`/invoices/${id}/issue`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
export const voidInvoice = (id: string, reason: string) =>
  authenticatedApiRequest<{ invoice: Invoice }>(`/invoices/${id}/void`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
export const fetchPayments = () =>
  authenticatedApiRequest<{ items: Payment[] }>('/payments?limit=100');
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
  data: { approve: boolean; verifiedAmountPaise?: number; note: string },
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
