import { PaidInvoicesPage } from './paid-invoices-page';
import { EmployeeCollectionRecords } from './employee-collection-records';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Trash2, X } from 'lucide-react';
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
import { AuthApiError, getCurrentUser } from '@/features/auth/auth-api';
import { fetchCustomers, fetchOwnCustomer } from '@/features/customers/customer-api';
import { fetchProducts } from '@/features/catalogue/catalogue-api';
import {
  createInvoice,
  fetchFilteredInvoices,
  fetchInvoice,
  invoiceRouteId,
  invoicePdfUrl,
  fetchLedger,
  fetchPayments,
  recordPayment,
  fetchTaxConfigurations,
  createTaxConfiguration,
  createRefund,
  fetchRefunds,
  decideRefund,
  fetchPaymentDetails,
  fetchPaymentSubmissions,
  decidePaymentSubmission,
  fetchCollections,
} from './finance-api';

const money = (paise: number) => {
  const value = BigInt(paise);
  const rupees = value / 100n;
  const fraction = String(value % 100n).padStart(2, '0');
  return `₹${new Intl.NumberFormat('en-IN').format(rupees)}.${fraction}`;
};
const moneyInput = (paise: number) => {
  const amount = BigInt(paise);
  return `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;
};
const day = (date: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }).format(
    new Date(date),
  );
function rupeesToPaise(value: string) {
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(value))
    throw new Error('Enter a valid amount with up to two decimal places.');
  const [rupees, decimal = ''] = value.split('.');
  const paise = BigInt(rupees) * 100n + BigInt(decimal.padEnd(2, '0'));
  if (paise > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Amount is too large.');
  return Number(paise);
}
function percentToBps(value: string) {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value))
    throw new Error('Enter a rate from 0 to 100 with up to two decimal places.');
  const [whole, fraction = ''] = value.split('.');
  const bps = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (bps > 10_000n) throw new Error('Rate cannot exceed 100%.');
  return Number(bps);
}
function formatPercent(bps: number) {
  const value = BigInt(bps);
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}%`;
}
const todayInIndia = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
export function FinancePage({
  role,
  collectionsOnly = false,
}: {
  role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER';
  collectionsOnly?: boolean;
}) {
  const intent=new URLSearchParams(role==='ADMIN'?location.search:'');
 const [customerId, setCustomerId] = useState(intent.get('customer')??'');
  const [invoiceCustomerId, setInvoiceCustomerId] = useState('');
  const [invoiceCustomerSearch, setInvoiceCustomerSearch] = useState('');
  const [invoiceBillingAddress, setInvoiceBillingAddress] = useState('');
  const [includeInstallationCharge, setIncludeInstallationCharge] = useState(false);
  const [installationChargeAmount, setInstallationChargeAmount] = useState('0.00');
  const [invoiceOpen, setInvoiceOpen] = useState(intent.has("create"));
  const [paymentOpen, setPaymentOpen] = useState(intent.has("record"));
  const [invoiceLines, setInvoiceLines] = useState([
    {
      key: crypto.randomUUID(),
      productId: '',
      description: '',
      quantity: '1',
      unitPrice: '',
      discount: '0',
      taxConfigurationId: '',
    },
  ]);
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceFrom, setInvoiceFrom] = useState('');
  const [invoiceTo, setInvoiceTo] = useState('');
  const [invoiceTab, setInvoiceTab] = useState('ALL');
  const [invoicePage, setInvoicePage] = useState(1);
  const [collectionPage, setCollectionPage] = useState(1);
  const [showCollections, setShowCollections] = useState(true);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('CASH');
  const [paymentStatus, setPaymentStatus] = useState<'SUCCEEDED' | 'FAILED'>('SUCCEEDED');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [refundTarget, setRefundTarget] = useState<{
    id: string;
    amountPaise: number;
    allocations: Array<{ invoiceId: { id: string; invoiceNumber: string }; amountPaise: number }>;
  } | null>(null);
  const [refundInvoiceId, setRefundInvoiceId] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [verifiedAmounts, setVerifiedAmounts] = useState<Record<string, string>>({});
  const [verificationNotes, setVerificationNotes] = useState<Record<string, string>>({});
  const [adjustment, setAdjustment] = useState<{ submissionId: string; statementId: string }>();
  const [allocationAmounts, setAllocationAmounts] = useState<Record<string, string>>({});
  const adjustmentStatement = useQuery({
    queryKey: ['invoice', `sub-${adjustment?.statementId}`],
    queryFn: () => fetchInvoice(`sub-${adjustment?.statementId}`),
    enabled: role === 'ADMIN' && Boolean(adjustment),
  });
  const [verificationErrors, setVerificationErrors] = useState<Record<string, string>>({});
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { show, view } = useToasts();
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const canReadFinance =
    role !== 'EMPLOYEE' || user.data?.permissions?.includes('finance:read') === true;
  const canInvoice =
    role === 'ADMIN' || user.data?.permissions?.includes('invoices:create') === true;
  const canPay = role === 'ADMIN' || user.data?.permissions?.includes('payments:record') === true;
  const canVerifyPayments =
    role === 'ADMIN' || user.data?.permissions?.includes('payments:verify') === true;
  const customers = useQuery({
    queryKey: ['finance-customers'],
    queryFn: () => fetchCustomers({ q: '', status: 'ACTIVE', page: 1, limit: 100 }),
    enabled: role !== 'CUSTOMER' && (collectionsOnly ? paymentOpen && canPay : canInvoice || canPay),
  });
  const invoiceCustomers = useQuery({
    queryKey: ['invoice-customers', invoiceCustomerSearch],
    queryFn: () =>
      fetchCustomers({
        q: invoiceCustomerSearch,
        status: 'ACTIVE',
        page: 1,
        limit: 100,
      }),
    enabled: invoiceOpen && canInvoice,
  });
  const selectedInvoiceCustomer = invoiceCustomers.data?.items.find(
    (item) => item.id === invoiceCustomerId,
  );
  const ownCustomer = useQuery({
    queryKey: ['own-customer'],
    queryFn: fetchOwnCustomer,
    enabled: role === 'CUSTOMER',
  });
  const products = useQuery({
    queryKey: ['products', { finance: true }],
    queryFn: () =>
      fetchProducts({ q: '', kind: '', status: 'ACTIVE', categoryId: '', page: 1, limit: 100 }),
    enabled: invoiceOpen,
  });
  const invoices = useQuery({
    queryKey: ['invoices', invoiceSearch, invoiceFrom, invoiceTo, invoiceTab, invoicePage],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(invoicePage), view: 'consolidated', tab: invoiceTab });
      if (invoiceSearch.trim()) params.set('q', invoiceSearch.trim());
      if (invoiceFrom) params.set('from', new Date(`${invoiceFrom}T00:00:00+05:30`).toISOString());
      if (invoiceTo) params.set('to', new Date(`${invoiceTo}T23:59:59.999+05:30`).toISOString());
      return fetchFilteredInvoices(params);
    },
    enabled: !collectionsOnly && (canReadFinance || canInvoice),
  });
  const payments = useQuery({
    queryKey: ['payments'],
    queryFn: fetchPayments,
    enabled: !collectionsOnly && canReadFinance,
  });
  const taxes = useQuery({
    queryKey: ['tax-configurations'],
    queryFn: fetchTaxConfigurations,
    enabled: !collectionsOnly && (role === 'ADMIN' || user.data?.permissions?.includes('finance:read') === true),
  });
  const refunds = useQuery({
    queryKey: ['refunds'],
    queryFn: fetchRefunds,
    enabled: role === 'ADMIN',
  });
  const voidCount = useQuery({
    queryKey: ['invoices', 'void-count'],
    queryFn: () => fetchFilteredInvoices(new URLSearchParams({ tab: 'VOID', limit: '1' })),
    enabled: role === 'ADMIN',
  });
  const collections = useQuery({
    queryKey: ['payments', 'collections', collectionPage],
    queryFn: () => fetchCollections(collectionPage),
    enabled: !collectionsOnly && canReadFinance && showCollections,
  });
  const shownPayments = showCollections ? collections : payments;
  const paymentSubmissions = useQuery({
    queryKey: ['payment-submissions', 'PENDING_VERIFICATION'],
    queryFn: () => fetchPaymentSubmissions('PENDING_VERIFICATION'),
    enabled: !collectionsOnly && canVerifyPayments,
  });
  const selected = customerId || (role === 'CUSTOMER' ? ownCustomer.data?.customer.id : '');
  const ledger = useQuery({
    queryKey: ['ledger', selected],
    queryFn: () => fetchLedger(selected!),
    enabled: !collectionsOnly && Boolean(selected) && canReadFinance,
  });
  const canRefund = role === 'ADMIN' || user.data?.permissions?.includes('refunds:request');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['invoices'] });
    void qc.invalidateQueries({ queryKey: ['payments'] });
    void qc.invalidateQueries({ queryKey: ['ledger'] });
    void qc.invalidateQueries({ queryKey: ['billing-overview'] });
    void qc.invalidateQueries({ queryKey: ['invoice'] });
    void qc.invalidateQueries({ queryKey: ['customers'] });
  };
  const invoiceMutation = useMutation({
    mutationFn: (input: unknown) => createInvoice(input),
    onSuccess: ({ invoice }) => {
      refresh();
      void qc.invalidateQueries({ queryKey: ['invoice-customers'] });
      void qc.invalidateQueries({ queryKey: ['customers'] });
      setInvoiceOpen(false);
      show(invoice.status === 'DRAFT' ? 'Invoice draft saved.' : 'Invoice issued.', 'success');
      const prefix =
        role === 'ADMIN'
          ? '/admin/invoices'
          : role === 'EMPLOYEE'
            ? '/employee/invoices'
            : '/portal/invoices';
      navigate(`${prefix}/${invoice.id}`);
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Invoice failed.', 'error'),
  });
  const paymentMutation = useMutation({
    mutationFn: (input: unknown) => recordPayment(input),
    onSuccess: () => {
      refresh();
      setPaymentOpen(false);
      setKey(crypto.randomUUID());
      show('Manual payment recorded.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Payment failed.', 'error'),
  });
  const refundMutation = useMutation({
    mutationFn: (input: unknown) => createRefund(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['refunds'] });
      setRefundTarget(null);
      show('Refund request submitted for approval.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Refund request failed.', 'error'),
  });
  const decisionMutation = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => decideRefund(id, approve),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['refunds'] });
      refresh();
      show('Refund decision saved.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Refund decision failed.', 'error'),
  });
  const taxMutation = useMutation({
    mutationFn: (input: unknown) => createTaxConfiguration(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['tax-configurations'] });
      show('Tax configuration saved.', 'success');
    },
    onError: (e) => show(e instanceof Error ? e.message : 'Tax configuration failed.', 'error'),
  });
  const paymentSubmissionDecisionMutation = useMutation({
    mutationFn: ({
      id,
      approve,
      verifiedAmountPaise,
      note,
      allocations,
    }: {
      id: string;
      approve: boolean;
      verifiedAmountPaise?: number;
      note: string;
      allocations?: Array<{ invoiceId: string; amountPaise: number }>;
    }) => decidePaymentSubmission(id, { approve, verifiedAmountPaise, note, allocations }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['payment-submissions'] });
      refresh();
      setAdjustment(undefined);
      setAllocationAmounts({});
      show('Payment verification decision saved.', 'success');
    },
    onError: (error) => {
      if (error instanceof AuthApiError && error.status >= 500) {
        show(
          `The server could not complete this payment decision. Reference: ${error.requestId ?? 'unavailable'}.`,
          'error',
        );
        return;
      }
      show(error instanceof Error ? error.message : 'Could not save payment decision.', 'error');
    },
  });
  const reviewPaymentSubmission = (id: string, approve: boolean) => {
    const note = verificationNotes[id]?.trim() ?? '';
    if (note.length < 3) {
      setVerificationErrors((current) => ({
        ...current,
        [`${id}:note`]: 'Add an internal note of at least 3 characters.',
      }));
      show('Add an internal verification note of at least 3 characters.', 'error');
      return;
    }
    try {
      const verifiedAmountPaise = approve ? rupeesToPaise(verifiedAmounts[id] ?? '') : undefined;
      let allocations;
      if (approve && adjustment?.submissionId === id) {
        if (!adjustmentStatement.data) throw new Error('Load the statement or switch back to oldest first.');
        allocations = Object.entries(allocationAmounts).flatMap(([invoiceId, value]) =>
          value.trim() ? [{ invoiceId, amountPaise: rupeesToPaise(value) }] : [],
        );
        if (!allocations.length || allocations.reduce((sum, item) => sum + BigInt(item.amountPaise), 0n) !== BigInt(verifiedAmountPaise!))
          throw new Error('The period allocations must add up to the verified amount.');
      }
      if (approve && (!verifiedAmountPaise || verifiedAmountPaise < 1)) {
        setVerificationErrors((current) => ({
          ...current,
          [id]: 'Verified amount must be greater than ₹0.',
        }));
        return;
      }
      setVerificationErrors((current) => {
        const next = { ...current };
        delete next[id];
        delete next[`${id}:note`];
        return next;
      });
      paymentSubmissionDecisionMutation.mutate({
        id,
        approve,
        verifiedAmountPaise,
        note,
        allocations,
      });
    } catch (error) {
      setVerificationErrors((current) => ({
        ...current,
        [id]: error instanceof Error ? error.message : 'Enter a valid verified amount.',
      }));
      show(error instanceof Error ? error.message : 'Enter a valid verified amount.', 'error');
    }
  };
  const paymentDialog = paymentOpen && (
    <div className="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-black/50 p-3 sm:p-5">
      <Panel className="max-h-full min-h-0 w-full max-w-lg space-y-3 overflow-y-auto overscroll-contain p-4 sm:p-6">
        <h2 className="text-xl font-bold">Record manual payment</h2>
        <label className="block text-sm">
          Customer
          <select
            className="field mt-1 w-full rounded-xl border p-2.5"
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">Select customer</option>
            {customers.data?.items.map((c) => (
              <option key={c.id} value={c.id}>
                {c.displayName}
              </option>
            ))}
          </select>
        </label>
        <Field
          label="Amount in rupees"
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <label className="block text-sm">
          Method
          <select
            className="field mt-1 w-full rounded-xl border p-2.5"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            {['CASH', 'BANK_TRANSFER'].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          Result
          <select
            className="field mt-1 w-full rounded-xl border p-2.5"
            value={paymentStatus}
            onChange={(e) => setPaymentStatus(e.target.value as 'SUCCEEDED' | 'FAILED')}
          >
            <option value="SUCCEEDED">Received</option>
            <option value="FAILED">Failed / not received</option>
          </select>
        </label>
        <Field label="Reference (optional)" id="payment-ref" />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setPaymentOpen(false)}>
            Close
          </Button>
          <Button
            disabled={!customerId || !amount || paymentMutation.isPending}
            onClick={() => {
              let paise: number;
              try {
                paise = rupeesToPaise(amount);
              } catch (error) {
                return show(
                  error instanceof Error ? error.message : 'Invalid amount.',
                  'error',
                );
              }
              paymentMutation.mutate({
                customerId,
                amountPaise: paise,
                method,
                status: paymentStatus,
                idempotencyKey: key,
                reference:
                  (document.getElementById('payment-ref') as HTMLInputElement)?.value ||
                  undefined,
              });
            }}
          >
            Save payment record
          </Button>
        </div>
      </Panel>
    </div>
  );
  if (collectionsOnly) {
    return (
      <section aria-labelledby="collections-title" className="min-w-0 space-y-5 sm:space-y-6">
        {view}
        <header className="flex flex-col gap-4 rounded-2xl border-l-4 border-[#B91C1C] bg-[#171717] p-4 text-white sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div>
            <h1 id="collections-title" className="text-xl font-bold sm:text-2xl">Collections</h1>
            <p className="mt-1 text-sm text-white/75">Successful payments for your assigned customers.</p>
          </div>
          {canPay && (
            <Button className="min-h-11" onClick={() => setPaymentOpen(true)}>
              <Plus aria-hidden="true" size={18} />
              Record manual payment
            </Button>
          )}
        </header>
        {user.isPending ? (
          <Skeleton className="h-32" />
        ) : user.isError ? (
          <ErrorState retry={() => void user.refetch()} />
        ) : canReadFinance ? (
          <EmployeeCollectionRecords />
        ) : (
          <EmptyState title="Collection totals unavailable" description="Finance access is required to view collection records." />
        )}
        {paymentDialog}
      </section>
    );
  }
  return (
    <section aria-labelledby="finance-title" className="min-w-0 space-y-4 sm:space-y-6">
      {view}
      <header className="flex flex-col gap-4 rounded-2xl border-l-4 border-[#B91C1C] bg-[#171717] p-4 text-white sm:p-6 xl:flex-row xl:items-center xl:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-[.2em] text-red-200">
            Financial management
          </p>
          <h1 id="finance-title" className="mt-1 text-xl font-bold sm:text-2xl">
            Invoices, payments & ledger
          </h1>
          <p className="mt-1 text-sm text-white/75">
            Amounts use integer paise on the server. Dates display in Asia/Kolkata.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canInvoice && (
            <Button
              variant="secondary"
              className="min-h-11 grow sm:grow-0"
              onClick={() => {
                setInvoiceLines([
                  {
                    key: crypto.randomUUID(),
                    productId: '',
                    description: '',
                    quantity: '1',
                    unitPrice: '',
                    discount: '0',
                    taxConfigurationId: '',
                  },
                ]);
                setInvoiceCustomerId('');
                setInvoiceCustomerSearch('');
                setIncludeInstallationCharge(false);
                setInstallationChargeAmount('0.00');
                setInvoiceOpen(true);
              }}
            >
              Create invoice
            </Button>
          )}
          {canPay && (
            <Button className="min-h-11 grow sm:grow-0" onClick={() => setPaymentOpen(true)}>
              Record manual payment
            </Button>
          )}
        </div>
      </header>
      {role !== 'CUSTOMER' && canReadFinance && (
        <Panel className="border-t-2 border-t-[#B91C1C] p-4 sm:p-5">
          <label className="block w-full max-w-lg text-sm font-semibold text-navy">
            Customer ledger
            <select
              className="field mt-2 min-h-11 w-full rounded-xl border border-slate-200 bg-white p-2.5 font-normal"
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
            >
              <option value="">Choose customer to view ledger</option>
              {customers.data?.items.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName}
                </option>
              ))}
            </select>
          </label>
        </Panel>
      )}
      {ledger.data && (
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            ['Invoiced', ledger.data.summary.invoicedPaise],
            ['Received', ledger.data.summary.receivedPaise],
            ['Outstanding', ledger.data.summary.outstandingPaise],
            ['Advance', ledger.data.summary.advancePaise],
            ['Installation collected', ledger.data.summary.installationCollectedPaise],
            ['Installation outstanding', ledger.data.summary.installationOutstandingPaise],
          ].map(([label, value]) => (
            <Panel key={String(label)} className="min-w-0 border-t-2 border-t-[#B91C1C] p-4">
              <p className="text-sm text-slate-500">{label}</p>
              <p className="mt-1 break-words text-xl font-bold tabular-nums text-navy">
                {money(Number(value))}
              </p>
            </Panel>
          ))}
        </section>
      )}
      {role === 'ADMIN' && (
        <Panel className="space-y-3 p-5">
          <h2 className="font-semibold">Configurable tax rates</h2>
          <p className="text-sm text-slate-500">
            Generic rate configuration only. Confirm applicable tax treatment with your accountant
            before issuing invoices.
          </p>
          <form
            className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              try {
                taxMutation.mutate({
                  name: form.get('name'),
                  rateBps: percentToBps(String(form.get('rate') ?? '')),
                  mode: form.get('mode'),
                  active: true,
                });
                e.currentTarget.reset();
              } catch (error) {
                show(error instanceof Error ? error.message : 'Invalid tax rate.', 'error');
              }
            }}
          >
            <Field label="Name" name="name" required />
            <Field label="Rate (%)" name="rate" inputMode="decimal" placeholder="18.00" required />
            <label className="block text-sm">
              Calculation
              <select className="field mt-1 w-full rounded-xl border p-2.5" name="mode">
                <option value="EXCLUSIVE">Added to subtotal</option>
                <option value="INCLUSIVE">Included in price</option>
              </select>
            </label>
            <Button className="self-end" disabled={taxMutation.isPending}>
              Add rate
            </Button>
          </form>
        </Panel>
      )}
      {(canReadFinance || canInvoice) && (
        <Panel className="overflow-hidden">
          <h2 className="border-b p-5 font-semibold">Invoices</h2>
          <nav aria-label="Invoice status" className="flex flex-wrap gap-2 border-b p-4">
            {[
              ['ALL', 'All Invoices'], ['PAID', 'Paid'], ['UNPAID', 'Unpaid'],
              ...(role === 'ADMIN' ? [['VOID', 'Voided Invoices']] : []),
            ].map(([tab, label]) => (
              <Button key={tab} type="button" aria-pressed={invoiceTab === tab}
                className={tab === 'VOID' ? 'border-red-700' : undefined}
                variant={invoiceTab === tab ? undefined : 'secondary'}
                onClick={() => { setInvoiceTab(tab); setInvoicePage(1); }}>
                {label}{tab === 'VOID' && voidCount.data ? ' (' + voidCount.data.pagination.total + ')' : ''}
              </Button>
            ))}
          </nav>
          <div className="grid gap-3 border-b p-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field
              label="Search invoice or customer"
              value={invoiceSearch}
              onChange={(event) => { setInvoiceSearch(event.target.value); setInvoicePage(1); }}
              placeholder="Invoice number or customer"
            />
            <Field
              label="From date"
              type="date"
              value={invoiceFrom}
              onChange={(event) => { setInvoiceFrom(event.target.value); setInvoicePage(1); }}
            />
            <Field
              label="To date"
              type="date"
              value={invoiceTo}
              onChange={(event) => { setInvoiceTo(event.target.value); setInvoicePage(1); }}
            />
          </div>
          {invoices.isLoading ? (
            <Skeleton className="m-5 h-12" />
          ) : invoices.error ? (
            <div className="p-5">
              <ErrorState retry={() => void invoices.refetch()} />
            </div>
          ) : !invoices.data?.items.length ? (
            <EmptyState title="No invoices" description="Created invoices will appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="block w-full text-left text-sm xl:table">
                <thead className="hidden bg-[#171717] text-xs uppercase text-white xl:table-header-group">
                  <tr>
                    {['Invoice', 'Customer', 'Date', 'Total', 'Status', 'Actions'].map((x) => (
                      <th key={x} className="px-4 py-3">
                        {x}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="block xl:table-row-group">
                  {invoices.data.items
                    .filter(
                      (i) => role !== 'CUSTOMER' || i.customerId === ownCustomer.data?.customer.id,
                    )
                    .map((i) => (
                      <tr
                        key={i.id}
                        className="grid grid-cols-2 gap-1 border-t border-slate-200 p-3 xl:table-row xl:p-0"
                      >
                        <td className="col-span-2 min-w-0 px-2 py-1 font-semibold text-navy [overflow-wrap:anywhere] xl:px-4 xl:py-3">
                          {i.invoiceNumber}
                          {i.subscriptionPeriods && <p className="mt-1 text-xs font-normal text-slate-600">{i.pendingMonths} pending months</p>}
                        </td>
                        <td className="col-span-2 min-w-0 px-2 py-1 [overflow-wrap:anywhere] xl:px-4 xl:py-3">
                          {i.customerSnapshot?.displayName ?? '—'}
                          {i.customerSnapshot?.customerNumber && <p className="text-xs text-slate-600">{i.customerSnapshot.customerNumber}</p>}
                          {i.subscriptionPeriods?.at(-1) && (
                            <p className="mt-1 text-xs text-slate-600">
                              {i.subscriptionPeriods.at(-1)?.planName} · {i.subscriptionPeriods.at(-1)?.cameraCount ?? '—'} cameras
                            </p>
                          )}
                        </td>
                        <td className="px-2 py-1 xl:px-4 xl:py-3">
                          <span className="block text-xs text-slate-500 xl:hidden">Date</span>
                          {day(i.issuedAt)}
                        </td>
                        <td className="min-w-0 px-2 py-1 tabular-nums [overflow-wrap:anywhere] xl:px-4 xl:py-3">
                          <span className="block text-xs text-slate-500 xl:hidden">Total</span>
                          {money(i.totalPaise)}
                          {i.subscriptionPeriods && <>
                            <p className="mt-1 text-xs">Paid {money(i.paidPaise ?? 0)}</p>
                            <p className="text-xs font-semibold text-red-700">Due {money(i.outstandingPaise ?? 0)}</p>
                          </>}
                        </td>
                        <td className="min-w-0 px-2 py-1 xl:px-4 xl:py-3">
                          <Badge
                            tone={
                              i.status === 'PAID'
                                ? 'green'
                                : i.status === 'OVERDUE' || i.status === 'VOID'
                                  ? 'red'
                                  : 'amber'
                            }
                          >
                            {i.status === 'PARTIALLY_PAID'
                              ? 'Partially paid'
                              : i.status === 'ISSUED'
                                ? 'Unpaid'
                                : i.status === 'OVERDUE'
                                  ? 'Overdue · unpaid'
                                  : i.status}
                          </Badge>
                          {i.status === 'VOID' && (
                            <div className="mt-2 space-y-1 text-xs [overflow-wrap:anywhere]">
                              {i.cancelledAt && <p>Voided {day(i.cancelledAt)}</p>}
                              <p>By {i.cancelledByName ?? i.cancelledByUserId ?? 'Unknown'}</p>
                              {i.cancellationReason && <p>{i.cancellationReason}</p>}
                            </div>
                          )}
                        </td>
                        <td className="min-w-0 px-2 py-1 xl:px-4 xl:py-3">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <Link
                              className="inline-flex min-h-10 items-center font-semibold text-red-700 underline xl:min-h-0"
                              to={`${role === 'ADMIN' ? '/admin/invoices' : role === 'EMPLOYEE' ? '/employee/invoices' : '/portal/payments/dues'}/${invoiceRouteId(i)}`}
                            >
                              View
                            </Link>
                            {role === 'CUSTOMER' &&
                              ['ISSUED', 'PARTIALLY_PAID', 'OVERDUE'].includes(i.status) && (
                                <Link
                                  className="inline-flex min-h-10 items-center font-semibold text-red-700 underline xl:min-h-0"
                                  to={`/portal/payments/dues/${invoiceRouteId(i)}#pay-now`}
                                >
                                  Pay Now
                                </Link>
                              )}
                            {i.status !== 'DRAFT' && (i.status !== 'VOID' || role === 'ADMIN') &&
                              (role !== 'CUSTOMER' || i.subscriptionPeriods || (i.documentKind !== 'BALANCE' && Boolean(i.paidPaise))) && (
                              <a
                                className="inline-flex min-h-10 items-center font-semibold text-red-700 underline xl:min-h-0"
                                href={invoicePdfUrl(invoiceRouteId(i))}
                                download={`${i.invoiceNumber}.pdf`}
                              >
                                {i.status === 'VOID' ? 'Download Original PDF' : i.documentKind === 'BALANCE' || i.subscriptionPeriods ? 'Statement PDF' : 'PDF'}
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          {invoices.data && (invoicePage > 1 || invoices.data.pagination.pages > 1) && (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t p-4 text-sm">
              <Button variant="secondary" disabled={invoicePage === 1} onClick={() => setInvoicePage(invoicePage - 1)}>Previous</Button>
              <span>Page {invoicePage} of {Math.max(1, invoices.data.pagination.pages)}</span>
              <Button variant="secondary" disabled={invoicePage >= invoices.data.pagination.pages} onClick={() => setInvoicePage(invoicePage + 1)}>Next</Button>
            </div>
          )}
        </Panel>
      )}
      {role === 'ADMIN' && invoiceTab !== 'VOID' && <PaidInvoicesPage admin />}
      {canVerifyPayments && (
        <Panel className="overflow-hidden">
          <h2 id="verification" ref={el=>{if(el&&location.hash==="#verification"&&!el.dataset.scrolled){el.dataset.scrolled="1";el.scrollIntoView({block:"center"})}}} className="border-b p-5 font-semibold">UPI payment verification</h2>
          {paymentSubmissions.isLoading ? (
            <Skeleton className="m-5 h-12" />
          ) : paymentSubmissions.error ? (
            <div className="p-5">
              <ErrorState retry={() => void paymentSubmissions.refetch()} />
            </div>
          ) : !paymentSubmissions.data?.items.length ? (
            <EmptyState
              title="No pending UPI payments"
              description="Customer payment submissions awaiting review will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1050px] text-left text-sm">
                <thead className="bg-[#171717] text-xs uppercase text-white">
                  <tr>
                    {[
                      'Customer / invoice',
                      'Submitted',
                      'Received',
                      'Proof',
                      'Verified amount',
                      'Internal note',
                      'Decision',
                    ].map((heading) => (
                      <th className="px-4 py-3" key={heading}>
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {paymentSubmissions.data.items.map((submission) => {
                    const customer =
                      typeof submission.customerId === 'string' ? undefined : submission.customerId;
                    const invoice =
                      typeof submission.invoiceId === 'string' ? undefined : submission.invoiceId;
                    return (
                      <tr className="border-t align-top" key={submission.id}>
                        <td className="px-4 py-3">
                          <p className="font-semibold">{customer?.displayName ?? 'Customer'}</p>
                          <p className="text-xs text-slate-500">
                            {customer?.customerNumber ?? '—'} ·{' '}
                            {submission.subscriptionStatementId
                              ? `SUB-${submission.subscriptionStatementId.toUpperCase()}`
                              : invoice?.invoiceNumber ?? 'Invoice'}
                          </p>
                          {role === 'ADMIN' && submission.subscriptionStatementId && (
                            <Button variant="secondary" className="mt-2" onClick={() => {
                              setAllocationAmounts({});
                              setAdjustment(adjustment?.submissionId === submission.id ? undefined : {
                                submissionId: submission.id, statementId: submission.subscriptionStatementId!,
                              });
                            }}>
                              {adjustment?.submissionId === submission.id ? 'Use oldest first' : 'Adjust allocation'}
                            </Button>
                          )}
                          {adjustment?.submissionId === submission.id && (
                            <div className="mt-2 grid gap-2">
                              {adjustmentStatement.isLoading && <p>Loading periods…</p>}
                              {adjustmentStatement.isError && <p role="alert">Could not load subscription periods.</p>}
                              {adjustmentStatement.data?.invoice.subscriptionPeriods?.filter((period) => period.outstandingPaise > 0)
                                .map((period) => (
                                  <Field key={period.invoiceId}
                                    label={`${period.startsAt ? day(period.startsAt) : period.invoiceNumber} · ${money(period.outstandingPaise)} due`}
                                    inputMode="decimal" placeholder="Amount in INR"
                                    value={allocationAmounts[period.invoiceId] ?? ''}
                                    onChange={(event) => setAllocationAmounts((current) => ({
                                      ...current, [period.invoiceId]: event.target.value,
                                    }))} />
                                ))}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-semibold">{money(submission.amountPaise)}</p>
                          <p className="text-xs text-slate-500">
                            UTR {submission.transactionReference}
                          </p>
                        </td>
                        <td className="px-4 py-3">{day(submission.receivedAt)}</td>
                        <td className="px-4 py-3">
                          {submission.proofContentType ? (
                            <a
                              className="font-semibold text-red-700 underline"
                              href={`/api/v1/payments/submissions/${submission.id}/proof`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              View proof
                            </a>
                          ) : (
                            <span className="text-slate-500">Not attached</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <label className="sr-only" htmlFor={`verified-${submission.id}`}>
                            Verified amount in INR
                          </label>
                          <input
                            id={`verified-${submission.id}`}
                            className={`field w-32 rounded-lg border p-2 ${verificationErrors[submission.id] ? 'border-red-600' : ''}`}
                            aria-invalid={Boolean(verificationErrors[submission.id])}
                            aria-describedby={
                              verificationErrors[submission.id]
                                ? `verified-error-${submission.id}`
                                : undefined
                            }
                            inputMode="decimal"
                            value={verifiedAmounts[submission.id] ?? ''}
                            onChange={(event) => {
                              setVerifiedAmounts((current) => ({
                                ...current,
                                [submission.id]: event.target.value,
                              }));
                              setVerificationErrors((current) => {
                                const next = { ...current };
                                delete next[submission.id];
                                return next;
                              });
                            }}
                          />
                          {verificationErrors[submission.id] && (
                            <p
                              className="mt-1 max-w-36 text-xs text-red-700"
                              id={`verified-error-${submission.id}`}
                            >
                              {verificationErrors[submission.id]}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <label className="sr-only" htmlFor={`note-${submission.id}`}>
                            Internal verification note
                          </label>
                          <input
                            id={`note-${submission.id}`}
                            className={`field min-w-48 rounded-lg border p-2 ${verificationErrors[`${submission.id}:note`] ? 'border-red-600' : ''}`}
                            aria-invalid={Boolean(verificationErrors[`${submission.id}:note`])}
                            aria-describedby={
                              verificationErrors[`${submission.id}:note`]
                                ? `note-error-${submission.id}`
                                : undefined
                            }
                            value={verificationNotes[submission.id] ?? ''}
                            onChange={(event) => {
                              setVerificationNotes((current) => ({
                                ...current,
                                [submission.id]: event.target.value,
                              }));
                              setVerificationErrors((current) => {
                                const next = { ...current };
                                delete next[`${submission.id}:note`];
                                return next;
                              });
                            }}
                            placeholder="Verification note"
                          />
                          {verificationErrors[`${submission.id}:note`] && (
                            <p
                              className="mt-1 max-w-48 text-xs text-red-700"
                              id={`note-error-${submission.id}`}
                            >
                              {verificationErrors[`${submission.id}:note`]}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex gap-2">
                            <Button
                              disabled={paymentSubmissionDecisionMutation.isPending}
                              onClick={() => reviewPaymentSubmission(submission.id, true)}
                            >
                              <Check size={15} />
                              {paymentSubmissionDecisionMutation.isPending &&
                              paymentSubmissionDecisionMutation.variables?.id === submission.id &&
                              paymentSubmissionDecisionMutation.variables?.approve
                                ? 'Approving…'
                                : 'Approve'}
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={paymentSubmissionDecisionMutation.isPending}
                              onClick={() => reviewPaymentSubmission(submission.id, false)}
                            >
                              <X size={15} />
                              {paymentSubmissionDecisionMutation.isPending &&
                              paymentSubmissionDecisionMutation.variables?.id === submission.id &&
                              !paymentSubmissionDecisionMutation.variables?.approve
                                ? 'Rejecting…'
                                : 'Reject'}
                            </Button>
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
      )}
      {role === 'ADMIN' && (
        <Panel className="overflow-hidden">
          <h2 className="border-b p-5 font-semibold">Refund approval queue</h2>
          {refunds.isLoading ? (
            <Skeleton className="m-5 h-12" />
          ) : refunds.error ? (
            <div className="p-5">
              <ErrorState retry={() => void refunds.refetch()} />
            </div>
          ) : !refunds.data?.items.length ? (
            <EmptyState
              title="No refund requests"
              description="Submitted refund requests will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[650px] text-left text-sm">
                <thead className="bg-[#171717] text-xs uppercase text-white">
                  <tr>
                    {['Payment', 'Amount', 'Reason', 'Status', 'Action'].map((h) => (
                      <th className="px-4 py-3" key={h}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {refunds.data.items.map((r) => (
                    <tr className="border-t" key={r.id}>
                      <td className="px-4 py-3">{r.paymentId}</td>
                      <td className="px-4 py-3">{money(r.amountPaise)}</td>
                      <td className="px-4 py-3">{r.reason}</td>
                      <td className="px-4 py-3">{r.status}</td>
                      <td className="px-4 py-3">
                        {r.status === 'PENDING_APPROVAL' && (
                          <div className="flex gap-2">
                            <Button
                              disabled={decisionMutation.isPending}
                              onClick={() => decisionMutation.mutate({ id: r.id, approve: true })}
                            >
                              Approve
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={decisionMutation.isPending}
                              onClick={() => decisionMutation.mutate({ id: r.id, approve: false })}
                            >
                              Reject
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
      {canReadFinance && (
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b p-4" aria-label="Payment records">
            <Button aria-pressed={showCollections} variant={showCollections ? undefined : 'secondary'} onClick={() => setShowCollections(true)}>All Collections</Button>
            <Button aria-pressed={!showCollections} variant={showCollections ? 'secondary' : undefined} onClick={() => setShowCollections(false)}>Payment history</Button>
          </div>
          {showCollections && collections.data && (collectionPage > 1 || collections.data.pagination.pages > 1) && (
            <div className="flex flex-wrap items-center justify-end gap-2 border-b p-4 text-sm">
              <Button variant="secondary" disabled={collectionPage === 1} onClick={() => setCollectionPage(collectionPage - 1)}>Previous</Button>
              <span>Page {collectionPage} of {Math.max(1, collections.data.pagination.pages)}</span>
              <Button variant="secondary" disabled={collectionPage >= collections.data.pagination.pages} onClick={() => setCollectionPage(collectionPage + 1)}>Next</Button>
            </div>
          )}
          {shownPayments.isLoading ? (
            <Skeleton className="m-5 h-12" />
          ) : shownPayments.error ? (
            <div className="p-5">
              <ErrorState retry={() => void shownPayments.refetch()} />
            </div>
          ) : !shownPayments.data?.items.length ? (
            <EmptyState
              title="No payments"
              description="Manual payment records will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="block w-full text-left text-sm xl:table">
                <thead className="hidden bg-[#171717] text-xs uppercase text-white xl:table-header-group">
                  <tr>
                    {['Date', 'Amount', 'Method', 'Status', 'Receipt'].map((x) => (
                      <th key={x} className="px-4 py-3">
                        {x}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="block xl:table-row-group">
                  {shownPayments.data.items
                    .filter(
                      (p) => role !== 'CUSTOMER' || p.customerId === ownCustomer.data?.customer.id,
                    )
                    .map((p) => (
                      <tr
                        key={p.id}
                        className="grid grid-cols-2 gap-1 border-t border-slate-200 p-3 xl:table-row xl:p-0"
                      >
                        <td className="px-2 py-1 xl:px-4 xl:py-3">
                          <span className="block text-xs text-slate-500 xl:hidden">Date</span>
                          {day(p.createdAt)}
                        </td>
                        <td className="min-w-0 px-2 py-1 font-semibold tabular-nums [overflow-wrap:anywhere] xl:px-4 xl:py-3">
                          <span className="block text-xs text-slate-500 xl:hidden">Amount</span>
                          {money(p.amountPaise)}
                          {p.collectionBreakdown && (
                            <div className="mt-1 text-xs font-normal">
                              <p>Subscription {money(p.collectionBreakdown.subscriptionPaise)}</p>
                              <p>Installation {money(p.collectionBreakdown.installationPaise)}</p>
                              {p.collectionBreakdown.otherPaise > 0 && <p>Other or advance {money(p.collectionBreakdown.otherPaise)}</p>}
                            </div>
                          )}
                        </td>
                        <td className="min-w-0 px-2 py-1 [overflow-wrap:anywhere] xl:px-4 xl:py-3">
                          <span className="block text-xs text-slate-500 xl:hidden">Method</span>
                          {p.method}
                        </td>
                        <td className="min-w-0 px-2 py-1 [overflow-wrap:anywhere] xl:px-4 xl:py-3">
                          <span className="block text-xs text-slate-500 xl:hidden">Status</span>
                          {p.status}
                        </td>
                        <td className="col-span-2 min-w-0 px-2 py-1 xl:px-4 xl:py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            {p.status === 'SUCCEEDED' && (
                              <a
                                className="inline-flex min-h-10 items-center font-semibold text-red-700 underline xl:min-h-0"
                                href={`/api/v1/payments/${p.id}/receipt.pdf`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Receipt
                              </a>
                            )}
                            {canRefund &&
                              p.status === 'SUCCEEDED' &&
                              p.method !== 'RAZORPAY_SANDBOX' && (
                                <Button
                                  variant="secondary"
                                  onClick={async () => {
                                    try {
                                      const details = await fetchPaymentDetails(p.id);
                                      setRefundTarget({
                                        id: p.id,
                                        amountPaise: p.amountPaise,
                                        allocations: details.allocations,
                                      });
                                      const firstAllocation = details.allocations[0];
                                      setRefundInvoiceId(firstAllocation?.invoiceId.id ?? '');
                                      setRefundAmount(
                                        moneyInput(firstAllocation?.amountPaise ?? p.amountPaise),
                                      );
                                    } catch (e) {
                                      show(
                                        e instanceof Error
                                          ? e.message
                                          : 'Could not load payment details.',
                                        'error',
                                      );
                                    }
                                  }}
                                >
                                  Request refund
                                </Button>
                              )}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
      {invoiceOpen && (
        <div className="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-black/50 p-3 sm:p-5">
          <Panel className="max-h-full min-h-0 w-full max-w-6xl space-y-5 overflow-y-auto overscroll-contain p-4 sm:p-7">
            <header>
              <h2 className="text-xl font-bold">Create invoice</h2>
              <p className="mt-1 text-sm text-slate-500">
                Prices and totals are validated and calculated by the server. Tax is optional and
                uses only a configured rate; confirm tax treatment before issuing.
              </p>
            </header>
            <form
              id="create-invoice-form"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const invoiceDate = String(form.get('invoiceDate') ?? '');
                const dueDate = String(form.get('dueDate') ?? '');
                if (!invoiceCustomerId) return show('Select a customer.', 'error');
                if (!invoiceDate || !dueDate)
                  return show('Select both the invoice date and due date.', 'error');
                try {
                  const lines = invoiceLines.map((line) => {
                    if (!line.productId)
                      throw new Error('Choose a product or service for each row.');
                    const parsedQuantity = Number(line.quantity);
                    if (!Number.isSafeInteger(parsedQuantity) || parsedQuantity < 1)
                      throw new Error('Quantity must be a positive whole number.');
                    if (!line.unitPrice) throw new Error('Enter a unit price for each row.');
                    return {
                      productId: line.productId,
                      quantity: parsedQuantity,
                      unitPricePaise: rupeesToPaise(line.unitPrice),
                      discountPaise: rupeesToPaise(line.discount),
                      ...(line.description.trim() ? { description: line.description.trim() } : {}),
                      ...(line.taxConfigurationId
                        ? { taxConfigurationId: line.taxConfigurationId }
                        : {}),
                    };
                  });
                  const submitter = (event.nativeEvent as SubmitEvent).submitter;
                  const action =
                    submitter instanceof HTMLButtonElement && submitter.value === 'DRAFT'
                      ? 'DRAFT'
                      : 'ISSUE';
                  invoiceMutation.mutate({
                    customerId: invoiceCustomerId,
                    issuedAt: new Date(`${invoiceDate}T00:00:00+05:30`).toISOString(),
                    dueAt: new Date(`${dueDate}T23:59:59.999+05:30`).toISOString(),
                    billingAddress: invoiceBillingAddress.trim(),
                    customerGstin: String(form.get('customerGstin') ?? '').trim() || undefined,
                    customerState: String(form.get('customerState') ?? '').trim() || undefined,
                    customerStateCode:
                      String(form.get('customerStateCode') ?? '').trim() || undefined,
                    notes: String(form.get('notes') ?? '').trim() || undefined,
                    paymentTerms: String(form.get('paymentTerms') ?? '').trim() || undefined,
                    paymentInstructions:
                      String(form.get('paymentInstructions') ?? '').trim() || undefined,
                    lines,
                    discountPaise: 0,
                    ...(includeInstallationCharge
                      ? { installationChargePaise: rupeesToPaise(installationChargeAmount) }
                      : {}),
                    action,
                  });
                } catch (error) {
                  show(error instanceof Error ? error.message : 'Invalid invoice values.', 'error');
                }
              }}
            >
              <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                GST Tax Invoice and Bill of Supply issuance require verified supplier details and an
                approved GST configuration. Use this form to record an amount due.
              </p>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <Field
                  label="Find customer"
                  value={invoiceCustomerSearch}
                  onChange={(event) => {
                    setInvoiceCustomerSearch(event.target.value);
                    setInvoiceCustomerId('');
                    setInvoiceBillingAddress('');
                    setIncludeInstallationCharge(false);
                  }}
                  placeholder="Customer ID, name, shop, address, email or phone"
                />
                <label className="block text-sm">
                  Customer
                  <select
                    className="field mt-1 w-full rounded-xl border p-2.5"
                    value={invoiceCustomerId}
                    onChange={(event) => {
                      setInvoiceCustomerId(event.target.value);
                      const customer = invoiceCustomers.data?.items.find(
                        (item) => item.id === event.target.value,
                      );
                      if (customer) {
                        setInvoiceCustomerSearch(customer.displayName);
                        setInvoiceBillingAddress(customer.shopAddress ?? '');
                        setIncludeInstallationCharge(false);
                        setInstallationChargeAmount(
                          moneyInput(customer.installationChargePaise ?? 0),
                        );
                      } else {
                        setInvoiceBillingAddress('');
                        setIncludeInstallationCharge(false);
                      }
                    }}
                    required
                  >
                    <option value="">Select customer</option>
                    {invoiceCustomers.data?.items.map((customer) => (
                      <option key={customer.id} value={customer.id}>
                        {customer.displayName}
                      </option>
                    ))}
                  </select>
                </label>
                <Field
                  label="Invoice date"
                  name="invoiceDate"
                  type="date"
                  defaultValue={todayInIndia()}
                  required
                />
                <Field
                  label="Due date"
                  name="dueDate"
                  type="date"
                  defaultValue={todayInIndia()}
                  required
                />
                <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                  Billing address (optional)
                  <textarea
                    className="field min-h-24 w-full resize-y rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-normal"
                    name="billingAddress"
                    value={invoiceBillingAddress}
                    onChange={(event) => setInvoiceBillingAddress(event.target.value)}
                    placeholder="Uses the customer's shop address by default"
                    maxLength={1_000}
                    rows={3}
                  />
                </label>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <Field name="customerGstin" label="Customer GSTIN (optional)" />
                <Field name="customerState" label="State (optional)" />
                <Field name="customerStateCode" label="State code (optional)" />
              </div>
              {selectedInvoiceCustomer && (
                <section className="mt-5 rounded-xl border border-slate-200 p-4">
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={includeInstallationCharge}
                      disabled={selectedInvoiceCustomer.installationChargeBilled || selectedInvoiceCustomer.installationSponsored}
                      onChange={(event) => setIncludeInstallationCharge(event.target.checked)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">Add installation charge</span>
                      <span className="mt-1 block text-sm text-slate-500">
                        Suggested amount:{' '}
                        {money(selectedInvoiceCustomer.installationChargePaise ?? 0)}
                        {selectedInvoiceCustomer.installationSponsored ? ' · Free (Company Sponsored)' : selectedInvoiceCustomer.installationChargeBilled
                          ? ' · Already invoiced'
                          : ' · Not added unless selected'}
                      </span>
                    </span>
                  </label>
                  {includeInstallationCharge &&
                    !selectedInvoiceCustomer.installationSponsored &&
                    selectedInvoiceCustomer.installationChargeBilled !== true && (
                      <Field
                        className="mt-3 max-w-xs"
                        label="Installation Charge amount (₹)"
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={installationChargeAmount}
                        onChange={(event) => setInstallationChargeAmount(event.target.value)}
                      />
                    )}
                </section>
              )}

              <section className="mt-6">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">Invoice items</h3>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      setInvoiceLines((current) => [
                        ...current,
                        {
                          key: crypto.randomUUID(),
                          productId: '',
                          description: '',
                          quantity: '1',
                          unitPrice: '',
                          discount: '0',
                          taxConfigurationId: '',
                        },
                      ])
                    }
                  >
                    <Plus size={16} /> Add item
                  </Button>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[1040px] text-left text-sm">
                    <thead className="bg-[#171717] text-xs uppercase text-white">
                      <tr>
                        {[
                          'Item',
                          'Description',
                          'Qty',
                          'Unit price (₹)',
                          'Discount (₹)',
                          'Tax',
                          '',
                        ].map((heading) => (
                          <th className="px-3 py-3" key={heading}>
                            {heading}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {invoiceLines.map((line, index) => {
                        const selectedProduct = products.data?.items.find(
                          (product) => product.id === line.productId,
                        );
                        const update = (changes: Partial<(typeof invoiceLines)[number]>) =>
                          setInvoiceLines((current) =>
                            current.map((item) =>
                              item.key === line.key ? { ...item, ...changes } : item,
                            ),
                          );
                        return (
                          <tr className="border-t align-top" key={line.key}>
                            <td className="min-w-52 p-2">
                              <select
                                aria-label={`Item ${index + 1}`}
                                className="field w-full rounded-lg border p-2"
                                value={line.productId}
                                onChange={(event) => {
                                  const product = products.data?.items.find(
                                    (item) => item.id === event.target.value,
                                  );
                                  update({
                                    productId: event.target.value,
                                    description: product?.description ?? '',
                                    unitPrice: product ? moneyInput(product.sellingPricePaise) : '',
                                  });
                                }}
                                required
                              >
                                <option value="">Select item</option>
                                {products.data?.items.map((product) => (
                                  <option key={product.id} value={product.id}>
                                    {product.name} · {money(product.sellingPricePaise)}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="min-w-44 p-2">
                              <textarea
                                aria-label={`Description for item ${index + 1}`}
                                className="field w-full rounded-lg border p-2 text-xs"
                                rows={2}
                                maxLength={2000}
                                value={line.description}
                                placeholder={selectedProduct?.description || 'Description'}
                                onChange={(event) => update({ description: event.target.value })}
                              />
                            </td>
                            <td className="w-24 p-2">
                              <input
                                aria-label={`Quantity for item ${index + 1}`}
                                className="field w-20 rounded-lg border p-2"
                                inputMode="numeric"
                                type="number"
                                min="1"
                                step="1"
                                value={line.quantity}
                                onChange={(event) => update({ quantity: event.target.value })}
                              />
                            </td>
                            <td className="w-36 p-2">
                              <input
                                aria-label={`Unit price for item ${index + 1}`}
                                className="field w-32 rounded-lg border p-2"
                                inputMode="decimal"
                                value={line.unitPrice}
                                onChange={(event) => update({ unitPrice: event.target.value })}
                                placeholder="0.00"
                              />
                            </td>
                            <td className="w-36 p-2">
                              <input
                                aria-label={`Discount for item ${index + 1}`}
                                className="field w-32 rounded-lg border p-2"
                                inputMode="decimal"
                                value={line.discount}
                                onChange={(event) => update({ discount: event.target.value })}
                              />
                            </td>
                            <td className="min-w-48 p-2">
                              <select
                                aria-label={`Tax for item ${index + 1}`}
                                className="field w-full rounded-lg border p-2"
                                value={line.taxConfigurationId}
                                onChange={(event) =>
                                  update({ taxConfigurationId: event.target.value })
                                }
                              >
                                <option value="">No tax configured</option>
                                {taxes.data?.items.map((tax) => (
                                  <option key={tax.id} value={tax.id}>
                                    {tax.name} · {formatPercent(tax.rateBps)} ·{' '}
                                    {tax.mode.toLowerCase()}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2">
                              <Button
                                type="button"
                                variant="ghost"
                                aria-label={`Remove item ${index + 1}`}
                                disabled={invoiceLines.length === 1}
                                onClick={() =>
                                  setInvoiceLines((current) =>
                                    current.filter((item) => item.key !== line.key),
                                  )
                                }
                              >
                                <Trash2 size={16} />
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              <div className="mt-5 grid gap-4 sm:grid-cols-3">
                <label className="block text-sm">
                  Payment instructions
                  <textarea
                    name="paymentInstructions"
                    maxLength={1000}
                    rows={3}
                    className="field mt-1 w-full rounded-xl border p-2.5"
                  />
                </label>
                <label className="block text-sm">
                  Payment terms
                  <textarea
                    name="paymentTerms"
                    maxLength={1000}
                    rows={3}
                    className="field mt-1 w-full rounded-xl border p-2.5"
                  />
                </label>
                <label className="block text-sm">
                  Notes
                  <textarea
                    name="notes"
                    maxLength={2000}
                    rows={3}
                    className="field mt-1 w-full rounded-xl border p-2.5"
                  />
                </label>
              </div>
            </form>
            <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
              <Button type="button" variant="secondary" onClick={() => setInvoiceOpen(false)}>
                Close
              </Button>
              <Button
                type="submit"
                form="create-invoice-form"
                name="invoiceAction"
                value="DRAFT"
                variant="secondary"
                disabled={!invoiceCustomerId || invoiceMutation.isPending}
              >
                Save draft
              </Button>
              <Button
                type="submit"
                form="create-invoice-form"
                name="invoiceAction"
                value="ISSUE"
                disabled={!invoiceCustomerId || invoiceMutation.isPending}
              >
                {invoiceMutation.isPending ? 'Saving…' : 'Issue invoice'}
              </Button>
            </div>
          </Panel>
        </div>
      )}
      {paymentDialog}
      {refundTarget && (
        <div className="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-black/50 p-3 sm:p-5">
          <Panel className="max-h-full min-h-0 w-full max-w-lg space-y-3 overflow-y-auto overscroll-contain p-4 sm:p-6">
            <h2 className="text-xl font-bold">Request refund</h2>
            <p className="text-sm text-slate-500">
              Maximum payment amount: {money(refundTarget.amountPaise)}. Invoice allocation limits
              are also enforced by the server.
            </p>
            {refundTarget.allocations.length > 0 && (
              <label className="block text-sm">
                Invoice
                <select
                  className="field mt-1 w-full rounded-xl border p-2.5"
                  value={refundInvoiceId}
                  onChange={(e) => {
                    setRefundInvoiceId(e.target.value);
                    const allocation = refundTarget.allocations.find(
                      (item) => item.invoiceId.id === e.target.value,
                    );
                    if (allocation) setRefundAmount(moneyInput(allocation.amountPaise));
                  }}
                >
                  {refundTarget.allocations.map((a) => (
                    <option key={a.invoiceId.id} value={a.invoiceId.id}>
                      {a.invoiceId.invoiceNumber} · {money(a.amountPaise)} allocated
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Field
              label="Refund amount (rupees)"
              type="text"
              inputMode="decimal"
              value={refundAmount}
              onChange={(e) => setRefundAmount(e.target.value)}
            />
            <Field
              label="Reason"
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setRefundTarget(null)}>
                Cancel
              </Button>
              <Button
                disabled={
                  refundMutation.isPending ||
                  (refundTarget.allocations.length > 0 && !refundInvoiceId)
                }
                onClick={() => {
                  try {
                    refundMutation.mutate({
                      paymentId: refundTarget.id,
                      ...(refundInvoiceId ? { invoiceId: refundInvoiceId } : {}),
                      amountPaise: rupeesToPaise(refundAmount),
                      reason: refundReason,
                    });
                  } catch (e) {
                    show(e instanceof Error ? e.message : 'Invalid amount.', 'error');
                  }
                }}
              >
                Submit request
              </Button>
            </div>
          </Panel>
        </div>
      )}
    </section>
  );
}
