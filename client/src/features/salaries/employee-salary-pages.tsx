import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Landmark, WalletCards } from 'lucide-react';
import { BackButton } from '@/components/ui/back-button';
import { Badge, Button, EmptyState, Field, Panel, Skeleton } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { authenticatedApiDownload, authenticatedApiRequest } from '@/features/auth/auth-api';
import { SalaryChangeHistory } from './salary-change-history';
import { formatSalaryDate, type SalaryCompensation } from './salary-compensation';

type SalaryPayment = {
  id: string;
  month: string;
  settlementDueDate: string;
  paymentType: 'SALARY' | 'ADVANCE';
  amountPaise: number;
  paidAmountPaise: number;
  advanceAppliedPaise: number;
  advanceCreditPaise: number;
  remainingPaise: number;
  status: 'PENDING' | 'PAID';
  paymentDate?: string;
  receiptNumber: string;
  paymentMethod?: string;
  utrNumber?: string;
  paymentEntries: Array<{
    id: string;
    amountPaise: number;
    paymentType: 'SALARY' | 'ADVANCE';
    salaryAppliedPaise: number;
    advanceCreditPaise: number;
    paymentDate: string;
    paymentMethod: string;
    upiId?: string;
    utrNumber?: string;
    receiptNumber: string;
  }>;
};
type SalaryResponse = SalaryCompensation & {
  employeeName: string;
  pendingSalaryPaise: number;
  currentMonth: null | {
    month: string;
    amountPaise: number;
    remainingPaise: number;
    status: 'PAID' | 'PENDING' | 'UNPREPARED';
  };
  upiDetails: null | { upiId: string; updatedAt?: string };
  bankDetails: null | {
    accountHolderName: string;
    bankName: string;
    accountNumberMasked: string;
    ifscCode: string;
    branchName: string;
  };
  payments: SalaryPayment[];
};
const money = (paise: number | null | undefined) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format((paise ?? 0) / 100);
async function downloadReceipt(id: string, entryId?: string) {
  const blob = await authenticatedApiDownload(
    `/salary/me/payments/${id}/receipt.pdf${entryId ? `?entryId=${entryId}` : ''}`,
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `salary-${id}.pdf`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function EmployeeSalaryPage() {
  const { show } = useToasts();
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'paid' | 'pending'>('all');
  const salary = useQuery({
    queryKey: ['employee-salary'],
    queryFn: () => authenticatedApiRequest<SalaryResponse>('/salary/me'),
  });
  if (salary.isLoading) return <Skeleton className="h-80" />;
  if (salary.isError || !salary.data)
    return (
      <Panel className="p-5 text-sm text-red-700">
        Salary details could not be loaded. Refresh and try again.
      </Panel>
    );
  const { currentMonth, payments } = salary.data;
  const visiblePayments = payments.filter((payment) => {
    if (paymentFilter === 'paid')
      return payment.status === 'PAID' || payment.paymentEntries.length > 0;
    if (paymentFilter === 'pending') return payment.status === 'PENDING';
    return true;
  });
  return (
    <main className="space-y-6">
      <BackButton fallbackTo="/employee" />
      <header>
        <p className="text-xs font-bold uppercase tracking-[.18em] text-cyan-700">
          Employee workspace
        </p>
        <h1 className="mt-2 text-3xl font-bold text-slate-900">My Salary</h1>
        <p className="mt-2 text-sm text-slate-500">
          Salary and payment history for {salary.data.employeeName}.
        </p>
      </header>
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Panel className="p-5">
          <p className="text-sm text-slate-500">Current monthly salary</p>
          <p className="mt-2 text-3xl font-bold text-slate-900">
            {salary.data.monthlySalaryPaise === null
              ? 'Not set'
              : money(salary.data.monthlySalaryPaise)}
          </p>
          {salary.data.effectiveDate && (
            <p className="mt-2 text-sm">Effective {formatSalaryDate(salary.data.effectiveDate)}</p>
          )}
          <p className="mt-1 text-sm">
            Previous salary{' '}
            {salary.data.previousSalaryPaise === null
              ? '—'
              : money(salary.data.previousSalaryPaise)}
          </p>
        </Panel>
        <Panel className="p-5">
          <p className="text-sm text-slate-500">Pending salary</p>
          <p className="mt-2 text-3xl font-bold text-slate-900">
            {money(salary.data.pendingSalaryPaise)}
          </p>
        </Panel>
        <Panel className="p-5">
          <p className="text-sm text-slate-500">This month’s payment status</p>
          {currentMonth ? (
            <>
              <p className="mt-2 font-semibold">
                {currentMonth.month} ·{' '}
                {currentMonth.status === 'PAID'
                  ? 'Paid'
                  : currentMonth.status === 'UNPREPARED'
                    ? 'Awaiting preparation'
                    : currentMonth.remainingPaise < currentMonth.amountPaise
                      ? 'Partially paid'
                      : 'Pending'}
              </p>
              <p className="mt-1 text-sm">
                Salary {money(currentMonth.amountPaise)} · Remaining{' '}
                {money(currentMonth.remainingPaise)}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm">No salary for this month.</p>
          )}
        </Panel>
      </section>
      <SalaryChangeHistory changes={salary.data.salaryChanges} money={money} />
      <Panel className="border-cyan-200 bg-cyan-50/60 p-4 text-sm text-cyan-950">
        Salary is earned during each calendar month and normally settled by the 1st of the following
        month. Recorded advances are adjusted against a later salary balance and remain visible in
        your payment history.
      </Panel>
      <Panel className="overflow-hidden">
        <div className="border-b border-slate-100 p-5">
          <h2 className="font-bold">Salary payment history</h2>
          <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            Show payments
            <select
              className="rounded-lg border border-slate-200 bg-white p-2"
              value={paymentFilter}
              onChange={(event) => setPaymentFilter(event.target.value as typeof paymentFilter)}
            >
              <option value="all">All months</option>
              <option value="paid">Paid history</option>
              <option value="pending">Pending months</option>
            </select>
          </label>
        </div>
        {visiblePayments.length ? (
          <div className="divide-y divide-slate-100">
            {visiblePayments.map((payment) => (
              <div
                key={payment.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="font-semibold">
                    {payment.month}{' '}
                    <Badge tone={payment.status === 'PAID' ? 'green' : 'amber'}>
                      {payment.status === 'PAID'
                        ? 'PAID'
                        : payment.paidAmountPaise > 0
                          ? 'PARTIALLY PAID'
                          : 'PENDING'}
                    </Badge>
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Settlement date:{' '}
                    {new Date(`${payment.settlementDueDate}T12:00:00+05:30`).toLocaleDateString(
                      'en-IN',
                      { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' },
                    )}
                  </p>
                  <p className="mt-1 text-sm text-slate-500">
                    Salary {money(payment.amountPaise)} · Paid {money(payment.paidAmountPaise)}
                    {payment.remainingPaise > 0
                      ? ` · Remaining ${money(payment.remainingPaise)}`
                      : ''}
                  </p>
                  {(payment.advanceAppliedPaise > 0 || payment.advanceCreditPaise > 0) && (
                    <p className="mt-1 text-sm text-cyan-800">
                      {payment.advanceAppliedPaise > 0
                        ? `Previous advance adjusted ${money(payment.advanceAppliedPaise)}. `
                        : ''}
                      {payment.advanceCreditPaise > 0
                        ? `Advance credit for next settlement ${money(payment.advanceCreditPaise)}.`
                        : ''}
                    </p>
                  )}
                  {payment.paymentEntries.map((entry) => (
                    <div
                      key={entry.id}
                      className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500"
                    >
                      <span>
                        {entry.paymentType === 'ADVANCE' ? 'Advance' : 'Salary'} ·{' '}
                        {money(entry.amountPaise)} · {entry.paymentMethod.replaceAll('_', ' ')}
                        {entry.paymentDate
                          ? ` · ${new Date(entry.paymentDate).toLocaleDateString('en-IN')}`
                          : ''}
                        {entry.upiId ? ` · ${entry.upiId}` : ''}
                        {entry.utrNumber ? ` · Ref ${entry.utrNumber}` : ''}
                      </span>
                      <Button
                        variant="secondary"
                        onClick={() =>
                          void downloadReceipt(payment.id, entry.id).catch((e) =>
                            show(
                              e instanceof Error ? e.message : 'Receipt download failed.',
                              'error',
                            ),
                          )
                        }
                      >
                        <Download size={16} /> Receipt
                      </Button>
                    </div>
                  ))}
                </div>
                {payment.status === 'PAID' && payment.paymentEntries.length === 0 && (
                  <Button
                    variant="secondary"
                    onClick={() =>
                      void downloadReceipt(payment.id).catch((e) =>
                        show(e instanceof Error ? e.message : 'Receipt download failed.', 'error'),
                      )
                    }
                  >
                    <Download size={16} /> Receipt
                  </Button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title="No matching salary records"
            description="Monthly records appear here after Admin prepares them."
          />
        )}
      </Panel>
    </main>
  );
}

export function EmployeeBankDetailsPage() {
  const qc = useQueryClient();
  const { show } = useToasts();
  const [holder, setHolder] = useState('');
  const [bank, setBank] = useState('');
  const [account, setAccount] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [branch, setBranch] = useState('');
  const [upiId, setUpiId] = useState('');
  const [error, setError] = useState('');
  const salary = useQuery({
    queryKey: ['employee-salary'],
    queryFn: () => authenticatedApiRequest<SalaryResponse>('/salary/me'),
  });
  const save = useMutation({
    mutationFn: () =>
      authenticatedApiRequest('/salary/me/bank-details', {
        method: 'POST',
        body: JSON.stringify({
          accountHolderName: holder,
          bankName: bank,
          accountNumber: account,
          confirmAccountNumber: confirm,
          ifscCode: ifsc,
          branchName: branch || undefined,
        }),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['employee-salary'] });
      show('Bank details saved securely.', 'success');
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Bank details could not be saved.'),
  });
  const saveUpiId = useMutation({
    mutationFn: () =>
      authenticatedApiRequest('/salary/me/upi-id', {
        method: 'POST',
        body: JSON.stringify({ upiId }),
      }),
    onSuccess: async () => {
      setUpiId('');
      await qc.invalidateQueries({ queryKey: ['employee-salary'] });
      show('UPI ID saved. Contact Admin if it needs changing.', 'success');
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'UPI ID could not be saved.'),
  });
  const details = salary.data?.bankDetails;
  const upiPanel = salary.data ? (
    <Panel className="p-6">
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-xl bg-cyan-50 text-cyan-800">
          <WalletCards size={20} />
        </span>
        <div>
          <h2 className="font-bold">My UPI ID</h2>
          <p className="text-sm text-slate-500">
            Admin can use this saved ID when recording your UPI salary payment.
          </p>
        </div>
      </div>
      {salary.data.upiDetails ? (
        <div className="mt-4">
          <p className="font-semibold">{salary.data.upiDetails.upiId}</p>
          <p className="mt-2 rounded-xl bg-cyan-50 p-3 text-sm text-cyan-900">
            This ID is locked after saving. Contact Admin if it needs changing.
          </p>
        </div>
      ) : (
        <form
          className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            setError('');
            saveUpiId.mutate();
          }}
        >
          <div className="flex-1">
            <Field
              label="UPI ID"
              required
              value={upiId}
              onChange={(event) => setUpiId(event.target.value.trim().toLowerCase())}
              placeholder="name@bank"
              maxLength={120}
              pattern="[\\w.-]{2,}@[a-z][a-z0-9.-]{1,}"
            />
          </div>
          <Button disabled={saveUpiId.isPending || !/^[\w.-]{2,}@[a-z][a-z0-9.-]{1,}$/.test(upiId)}>
            {saveUpiId.isPending ? 'Saving…' : 'Save UPI ID'}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
    </Panel>
  ) : null;
  return (
    <main className="mx-auto max-w-3xl space-y-6">
      <BackButton fallbackTo="/employee" />
      <header>
        <p className="text-xs font-bold uppercase tracking-[.18em] text-cyan-700">
          Employee workspace
        </p>
        <h1 className="mt-2 text-3xl font-bold">My Bank Details</h1>
        <p className="mt-2 text-sm text-slate-500">
          Your account number is encrypted before storage. Contact an administrator if it needs
          changing.
        </p>
      </header>
      {salary.isLoading ? (
        <Skeleton className="h-72" />
      ) : salary.isError ? (
        <Panel className="p-5 text-sm text-red-700">Bank details could not be loaded.</Panel>
      ) : details ? (
        <>
          {upiPanel}
          <Panel className="p-6">
            <div className="flex items-center gap-3">
              <span className="grid size-11 place-items-center rounded-xl bg-cyan-50 text-cyan-800">
                <Landmark size={20} />
              </span>
              <div>
                <h2 className="font-bold">Saved bank account</h2>
                <p className="text-sm text-slate-500">
                  Account number {details.accountNumberMasked}
                </p>
              </div>
            </div>
            <dl className="mt-5 grid gap-4 sm:grid-cols-2">
              {[
                ['Account holder', details.accountHolderName],
                ['Bank', details.bankName],
                ['IFSC', details.ifscCode],
                ['Branch', details.branchName || 'Not provided'],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-slate-500">{label}</dt>
                  <dd className="mt-1 font-medium">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-5 rounded-xl bg-cyan-50 p-3 text-sm text-cyan-900">
              Bank details are locked for employee edits. Contact Admin to update them.
            </p>
          </Panel>
        </>
      ) : (
        <>
          {upiPanel}
          <Panel className="p-6">
            <div className="flex items-center gap-3">
              <WalletCards className="text-cyan-700" />
              <div>
                <h2 className="font-bold">Add your bank details</h2>
                <p className="text-sm text-slate-500">
                  You can submit these once. An admin can update them later.
                </p>
              </div>
            </div>
            <form
              className="mt-5 grid gap-4 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                setError('');
                if (account !== confirm) {
                  setError('Account numbers do not match.');
                  return;
                }
                save.mutate();
              }}
            >
              <Field
                label="Account Holder Name"
                required
                value={holder}
                onChange={(e) => setHolder(e.target.value)}
                maxLength={160}
              />
              <Field
                label="Bank Name"
                required
                value={bank}
                onChange={(e) => setBank(e.target.value)}
                maxLength={120}
              />
              <Field
                label="Account Number"
                required
                inputMode="numeric"
                value={account}
                onChange={(e) => setAccount(e.target.value.replace(/\D/g, ''))}
                minLength={8}
                maxLength={20}
              />
              <Field
                label="Confirm Account Number"
                required
                inputMode="numeric"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ''))}
                minLength={8}
                maxLength={20}
              />
              <Field
                label="IFSC Code"
                required
                value={ifsc}
                onChange={(e) => setIfsc(e.target.value.toUpperCase())}
                maxLength={11}
              />
              <Field
                label="Branch Name (optional)"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                maxLength={120}
              />
              {error && (
                <p
                  role="alert"
                  className="sm:col-span-2 rounded-lg bg-red-50 p-3 text-sm text-red-700"
                >
                  {error}
                </p>
              )}
              <div className="sm:col-span-2">
                <Button disabled={save.isPending}>
                  {save.isPending ? 'Saving…' : 'Save bank details'}
                </Button>
              </div>
            </form>
          </Panel>
        </>
      )}
    </main>
  );
}
