import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  KeyRound,
  Pencil,
  Plus,
  ShieldCheck,
  UserRoundCheck,
  UserRoundX,
} from 'lucide-react';
import { BackButton } from '@/components/ui/back-button';
import { Badge, Button, EmptyState, Field, Panel, Skeleton } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { authenticatedApiRequest } from '@/features/auth/auth-api';
import { hasValidPasswordLength, PASSWORD_LENGTH_ERROR } from '@/features/auth/password-validation';
import { authenticatedApiDownload } from '@/features/auth/auth-api';
import { SalaryChangeHistory } from '@/features/salaries/salary-change-history';
import { formatSalaryDate, type SalaryCompensation } from '@/features/salaries/salary-compensation';

import { enquiryGrants } from '@/features/enquiries/enquiries-api';

const permissions = [
  ['dashboard:read', 'View dashboard'],
  ['cameras:view', 'View assigned cameras'],
  ['cameras:monitor', 'Live camera monitoring'],
  ['cameras:status', 'View camera connection status'],
  ['cameras:report-issue', 'Report camera issues'],
  ['cameras:incidents', 'Create and view camera incidents'],
  ['cameras:history', 'View own camera access history'],
  ['cameras:reports', 'Export assigned camera reports'],
  ['cameras:notify', 'Send assigned camera customer updates'],
  ['customers:read', 'View assigned customers'],
  ['customers:create', 'Add customers'],
  ['customers:update', 'Edit customer details'],
  ['installation-charges:update', 'Edit installation charges'],
  ['subscriptions:read', 'View subscriptions'],
  ['subscriptions:assign', 'Assign subscriptions'],
  ['finance:read', 'View invoices and payments'],
  ['invoices:create', 'Create invoices'],
  ['payments:record', 'Record payments'],
  ['payments:verify', 'Verify UPI payments'],
  ['notifications:bulk', 'Send notifications to multiple assigned customers'],
  ['refunds:request', 'Request refunds'],
  ['products:read', 'View products'],
] as const;

type Employee = {
  _id: string;
  id: string;
  employeeCode: string;
  email: string;
  displayName: string;
  phone?: string;
  permissions: string[];
  status: 'ACTIVE' | 'INACTIVE';
  accountStatus: 'INVITED' | 'ACTIVE' | 'SUSPENDED';
  mustChangePassword: boolean;
  createdAt: string;
};
type EmployeeDraft = { displayName: string; phone: string; permissions: string[] };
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
  receiptNumber: string;
  paymentDate?: string;
  paymentMethod?: 'BANK_TRANSFER' | 'UPI' | 'CASH';
  upiId?: string;
  utrNumber?: string;
  paymentEntries: Array<{
    id: string;
    amountPaise: number;
    paymentType: 'SALARY' | 'ADVANCE';
    salaryAppliedPaise: number;
    advanceCreditPaise: number;
    paymentDate: string;
    paymentMethod: 'BANK_TRANSFER' | 'UPI' | 'CASH';
    upiId?: string;
    utrNumber?: string;
    receiptNumber: string;
  }>;
};
type SalaryDetails = SalaryCompensation & {
  employee: { id: string; displayName: string };
  applicableSalaryPaise: number | null;
  upiDetails: null | { upiId: string; updatedAt?: string };
  bankDetails: null | {
    accountHolderName: string;
    bankName: string;
    accountNumberMasked: string;
    accountNumber: string;
    ifscCode: string;
    branchName?: string;
  };
  payments: SalaryPayment[];
};

function permissionOptions(value: string[], key: string) {
  return value.includes(key) ? value.filter((permission) => permission !== key) : [...value, key];
}

export function EmployeeManagementPage() {
  const qc = useQueryClient();
  const { show, view } = useToasts();
  const [editing, setEditing] = useState<Employee | null>(null);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [createdEmployeeCode, setCreatedEmployeeCode] = useState('');
  const [salaryEmployee, setSalaryEmployee] = useState<Employee | null>(null);
  const [passwordEmployee, setPasswordEmployee] = useState<Employee | null>(null);
  const employees = useQuery({
    queryKey: ['admin-employees'],
    queryFn: () =>
      authenticatedApiRequest<{ items: Employee[]; pagination: { total: number } }>(
        '/employees?page=1&limit=100',
      ),
  });
  const visible = (employees.data?.items ?? []).filter((employee) =>
    `${employee.employeeCode} ${employee.displayName} ${employee.email} ${employee.phone ?? ''}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin-employees'] });
  const save = useMutation({
    mutationFn: ({ id, draft }: { id: string; draft: EmployeeDraft }) =>
      authenticatedApiRequest(`/employees/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: draft.displayName,
          phone: draft.phone || null,
          permissions: draft.permissions,
        }),
      }),
    onSuccess: async () => {
      await refresh();
      setEditing(null);
      show('Employee details updated.', 'success');
    },
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Employee details could not be saved.',
        'error',
      ),
  });
  const status = useMutation({
    mutationFn: ({ id, next }: { id: string; next: 'ACTIVE' | 'INACTIVE' }) =>
      authenticatedApiRequest(`/employees/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      }),
    onSuccess: async (_, variables) => {
      await refresh();
      show(
        variables.next === 'INACTIVE'
          ? 'Employee access removed and sessions revoked.'
          : 'Employee access activated.',
        'success',
      );
    },
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Employee access could not be changed.',
        'error',
      ),
  });
  const reset = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      authenticatedApiRequest<{ message: string }>(`/employees/${id}/password-reset`, {
        method: 'POST',
        body: JSON.stringify({ password }),
      }),
    onSuccess: ({ message }) => {
      setPasswordEmployee(null);
      show(`${message} Share the new password securely.`, 'success');
    },
    onError: (error) =>
      show(error instanceof Error ? error.message : 'Employee password could not be set.', 'error'),
  });
  const create = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      authenticatedApiRequest<{ employee: { employeeCode: string } }>('/employees', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: async (result) => {
      await refresh();
      setCreating(false);
      setCreatedEmployeeCode(result.employee.employeeCode);
      show(`Employee ${result.employee.employeeCode} created.`, 'success');
    },
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Employee account could not be created.',
        'error',
      ),
  });

  return (
    <section aria-labelledby="employees-title" className="min-w-0 space-y-4 sm:space-y-6">
      {view}
      <header className="flex flex-col gap-4 rounded-2xl border-l-4 border-[#B91C1C] bg-[#171717] p-4 text-white sm:p-6 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex min-w-0 items-start gap-3 sm:items-center">
          <BackButton fallbackTo="/admin" />
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[.2em] text-red-200">
              Admin workspace
            </p>
            <h1 id="employees-title" className="mt-1 text-xl font-bold sm:text-2xl">
              Employee Management
            </h1>
            <p className="mt-1 text-sm text-white/75">
              Manage employee profiles, permissions and account access.
            </p>
          </div>
        </div>
        <Button
          className="min-h-11 w-full shrink-0 sm:w-auto sm:self-start xl:self-center"
          onClick={() => setCreating(true)}
        >
          <Plus size={16} /> Add employee
        </Button>
      </header>
      {createdEmployeeCode && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 border-emerald-200 bg-emerald-50 p-4">
          <p className="text-sm font-semibold text-emerald-900">
            New Employee ID · {createdEmployeeCode}
          </p>
          <Button variant="secondary" onClick={() => setCreatedEmployeeCode('')}>
            Dismiss
          </Button>
        </Panel>
      )}
      <Panel className="flex flex-col gap-3 border-t-2 border-t-[#B91C1C] p-4 sm:flex-row sm:items-end sm:justify-between sm:p-5">
        <p className="text-sm text-slate-600">
          {employees.data?.pagination?.total ?? visible.length} employee records · Deactivated
          records remain for audit history.
        </p>
        <div className="w-full sm:max-w-sm">
          <Field
            label="Search employees"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Employee ID, name, email or phone"
          />
        </div>
      </Panel>
      {employees.isLoading ? (
        <Skeleton className="h-56" />
      ) : employees.isError ? (
        <Panel className="p-5 text-sm text-red-700">
          Employee records could not be loaded. Refresh and try again.
        </Panel>
      ) : visible.length === 0 ? (
        <EmptyState
          title="No employees found"
          description="Add an employee account to grant access to the workspace."
        />
      ) : (
        <div className="grid gap-4">
          {visible.map((employee) => (
            <Panel key={employee.id} className="min-w-0 border-l-4 border-l-[#B91C1C] p-4 sm:p-5">
              <div className="flex flex-col gap-4 xl:flex-row xl:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-rose-50 text-[#C8102E]">
                    <ShieldCheck size={20} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="min-w-0 font-semibold text-navy [overflow-wrap:anywhere]">
                        {employee.displayName}
                      </h2>
                      <Badge
                        tone={
                          employee.status === 'ACTIVE' && employee.accountStatus === 'ACTIVE'
                            ? 'green'
                            : 'amber'
                        }
                      >
                        {employee.accountStatus === 'INVITED'
                          ? 'Invitation pending'
                          : employee.status === 'ACTIVE'
                            ? 'Active'
                            : 'Deactivated'}
                      </Badge>
                    </div>
                    <p className="mt-1 break-all text-sm text-slate-500">
                      {employee.email}
                      {employee.phone ? ` · ${employee.phone}` : ''}
                    </p>
                    <p className="mt-1 text-xs font-semibold tracking-wide text-slate-700">
                      Employee ID · {employee.employeeCode}
                    </p>
                    <p className="mt-2 text-xs text-slate-500">
                      {employee.permissions.length
                        ? `${employee.permissions.length} permissions`
                        : 'No module permissions'}
                      {employee.mustChangePassword ? ' · Password change required' : ''}
                    </p>
                  </div>
                </div>
                <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:flex-wrap xl:w-auto xl:justify-end">
                  <Button
                    className="min-h-11 min-w-0 px-2 sm:px-4"
                    variant="secondary"
                    onClick={() => setSalaryEmployee(employee)}
                  >
                    <Banknote size={15} /> Set salary
                  </Button>
                  <Button
                    className="min-h-11 min-w-0 px-2 sm:px-4"
                    variant="secondary"
                    onClick={() => setEditing(employee)}
                  >
                    <Pencil size={15} /> Edit access
                  </Button>
                  <Button
                    className="min-h-11 min-w-0 px-2 sm:px-4"
                    variant="secondary"
                    disabled={reset.isPending}
                    onClick={() => setPasswordEmployee(employee)}
                  >
                    <KeyRound size={15} /> Set password
                  </Button>
                  {employee.status === 'ACTIVE' ? (
                    <Button
                      className="min-h-11 min-w-0 px-2 sm:px-4"
                      variant="danger"
                      disabled={status.isPending}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Remove ${employee.displayName}'s access? Their account will be deactivated, active sessions revoked and records preserved.`,
                          )
                        )
                          status.mutate({ id: employee.id, next: 'INACTIVE' });
                      }}
                    >
                      <UserRoundX size={15} /> Remove access
                    </Button>
                  ) : (
                    <Button
                      className="min-h-11 min-w-0 px-2 sm:px-4"
                      variant="secondary"
                      disabled={status.isPending || employee.accountStatus === 'INVITED'}
                      onClick={() => status.mutate({ id: employee.id, next: 'ACTIVE' })}
                    >
                      <UserRoundCheck size={15} /> Activate
                    </Button>
                  )}
                </div>
              </div>
            </Panel>
          ))}
        </div>
      )}
      {(editing || creating) && (
        <EmployeeEditor
          employee={editing}
          busy={save.isPending || create.isPending}
          onClose={() => {
            setEditing(null);
            setCreating(false);
          }}
          onSave={(draft, account) =>
            editing
              ? save.mutate({ id: editing.id, draft })
              : create.mutate({ ...account, ...draft })
          }
        />
      )}
      {salaryEmployee && (
        <EmployeeSalaryManager
          key={salaryEmployee.id}
          employee={salaryEmployee}
          onClose={() => setSalaryEmployee(null)}
        />
      )}
      {passwordEmployee && (
        <EmployeePasswordDialog
          employee={passwordEmployee}
          busy={reset.isPending}
          onClose={() => setPasswordEmployee(null)}
          onSave={(password) => reset.mutate({ id: passwordEmployee.id, password })}
        />
      )}
    </section>
  );
}

function EmployeePasswordDialog({
  employee,
  busy,
  onClose,
  onSave,
}: {
  employee: Employee;
  busy: boolean;
  onClose: () => void;
  onSave: (password: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');

  return (
    <div className="fixed inset-0 z-[70] grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/55 p-3 sm:p-5">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="employee-password-title"
        className="max-h-full min-h-0 w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-7"
        onSubmit={(event) => {
          event.preventDefault();
          if (!hasValidPasswordLength(password)) return setError(PASSWORD_LENGTH_ERROR);
          if (password !== confirmation) return setError('Passwords do not match.');
          setError('');
          onSave(password);
        }}
      >
        <h2 id="employee-password-title" className="text-xl font-bold text-slate-900">
          Set employee password
        </h2>
        <p className="mt-2 text-sm text-slate-500">
          Set a 6 to 12 character password for {employee.displayName}. Existing sessions will be
          signed out. Share the new password with the employee securely.
        </p>
        <div className="mt-5 grid gap-4">
          <Field
            label="New password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={6}
            maxLength={12}
          />
          <Field
            label="Confirm new password"
            type="password"
            autoComplete="new-password"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            required
            minLength={6}
            maxLength={12}
          />
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-danger">
              {error}
            </p>
          )}
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Set password'}
          </Button>
        </div>
      </form>
    </div>
  );
}

function rupeesToPaise(value: string) {
  const match = value.trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const paise = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}
function paiseToRupees(paise: number | null) {
  return paise === null ? '' : (paise / 100).toFixed(2);
}
function formatPaise(paise: number) {
  const rupees = Math.floor(paise / 100);
  const paisePart = paise % 100;
  const formattedRupees = new Intl.NumberFormat('en-IN').format(rupees);
  return paisePart
    ? `₹${formattedRupees}.${String(paisePart).padStart(2, '0')}`
    : `₹${formattedRupees}`;
}
function EmployeeSalaryManager({ employee, onClose }: { employee: Employee; onClose: () => void }) {
  const qc = useQueryClient();
  const { show } = useToasts();
  const now = new Date();
  const monthNow = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).format(now);
  const [salaryText, setSalaryText] = useState<string | null>(null);
  const [month, setMonth] = useState(monthNow);
  const [paidNow, setPaidNow] = useState('');
  const [paymentType, setPaymentType] = useState<'SALARY' | 'ADVANCE'>('SALARY');
  const [paymentDate, setPaymentDate] = useState(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now),
  );
  const [effectiveDate, setEffectiveDate] = useState(paymentDate);
  const [salaryReason, setSalaryReason] = useState('');
  const [utr, setUtr] = useState('');
  const [upiId, setUpiId] = useState('');
  const [adminUpiId, setAdminUpiId] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'BANK_TRANSFER' | 'UPI' | 'CASH'>(
    'BANK_TRANSFER',
  );
  const [bank, setBank] = useState('');
  const [account, setAccount] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [holder, setHolder] = useState('');
  const [branch, setBranch] = useState('');
  const [error, setError] = useState('');
  const detail = useQuery({
    queryKey: ['admin-employee-salary', employee.id, month],
    queryFn: () =>
      authenticatedApiRequest<SalaryDetails>(`/salary/employees/${employee.id}?month=${month}`),
    placeholderData: (previous) => previous,
  });
  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['admin-employee-salary', employee.id] }),
      qc.invalidateQueries({ queryKey: ['salary-overview'] }),
    ]);
  };
  const saveSalary = useMutation({
    mutationFn: () => {
      const amountPaise = rupeesToPaise(
        salaryText ?? paiseToRupees(detail.data?.monthlySalaryPaise ?? null),
      );
      if (!amountPaise) throw new Error('Enter a valid positive salary amount.');
      return authenticatedApiRequest(`/salary/employees/${employee.id}/monthly-salary`, {
        method: 'PUT',
        body: JSON.stringify({
          monthlySalaryPaise: amountPaise,
          effectiveDate,
          reason: salaryReason.trim() || undefined,
        }),
      });
    },
    onSuccess: async () => {
      setSalaryText(null);
      setSalaryReason('');
      await refresh();
      show('Monthly salary saved.', 'success');
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Salary could not be saved.'),
  });
  const prepare = useMutation({
    mutationFn: () => {
      return authenticatedApiRequest(`/salary/employees/${employee.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ month }),
      });
    },
    onSuccess: async () => {
      setError('');
      await refresh();
      show('Monthly salary record created.', 'success');
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : 'Payment record could not be created.'),
  });
  const saveBank = useMutation({
    mutationFn: () =>
      authenticatedApiRequest(`/salary/employees/${employee.id}/bank-details`, {
        method: 'PUT',
        body: JSON.stringify({
          accountHolderName: holder,
          bankName: bank,
          accountNumber: account,
          confirmAccountNumber: account,
          ifscCode: ifsc,
          branchName: branch || undefined,
        }),
      }),
    onSuccess: async () => {
      setError('');
      await refresh();
      show('Employee bank details updated.', 'success');
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Bank details could not be saved.'),
  });
  const saveEmployeeUpi = useMutation({
    mutationFn: () => {
      const value = adminUpiId ?? detail.data?.upiDetails?.upiId ?? '';
      if (!/^[\w.-]{2,}@[a-z][a-z0-9.-]{1,}$/.test(value))
        throw new Error('Enter a valid employee UPI ID.');
      return authenticatedApiRequest(`/salary/employees/${employee.id}/upi-id`, {
        method: 'PUT',
        body: JSON.stringify({ upiId: value }),
      });
    },
    onSuccess: async () => {
      setAdminUpiId(null);
      setError('');
      await refresh();
      show('Employee UPI ID saved.', 'success');
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'UPI ID could not be saved.'),
  });
  const pending = detail.data?.payments.find(
    (payment) => payment.month === month && payment.status === 'PENDING',
  );
  const currentMonthRecord = detail.data?.payments.find((payment) => payment.month === month);
  const paidForMonth = currentMonthRecord?.paidAmountPaise ?? 0;
  const remainingForMonth = currentMonthRecord?.remainingPaise ?? 0;
  const pendingBalance = pending?.remainingPaise ?? 0;
  const confirmPayment = useMutation({
    mutationFn: (input: { id: string; amountPaise: number; paymentType: 'SALARY' | 'ADVANCE' }) =>
      authenticatedApiRequest<{ payment: SalaryPayment }>(`/salary/payments/${input.id}/confirm`, {
        method: 'PATCH',
        body: JSON.stringify({
          amountPaise: input.amountPaise,
          paymentType: input.paymentType,
          paymentDate,
          paymentMethod,
          ...(paymentMethod === 'UPI' ? { upiId } : {}),
          utrNumber: utr,
        }),
      }),
    onSuccess: async ({ payment }) => {
      setUtr('');
      setUpiId('');
      setPaidNow('');
      setPaymentType('SALARY');
      await refresh();
      show(
        payment.paymentType === 'ADVANCE'
          ? `Advance recorded. ${formatPaise(payment.advanceCreditPaise)} will be adjusted against the next salary settlement.`
          : payment.remainingPaise > 0
            ? `Partial payment recorded. ${formatPaise(payment.remainingPaise)} remains.`
            : 'Salary paid in full and employee notified.',
        'success',
      );
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : 'Salary payment could not be confirmed.'),
  });
  const bankDetails = detail.data?.bankDetails;
  return (
    <div
      className="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/60 p-3 sm:p-5"
      onMouseDown={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="salary-manager-title"
        className="max-h-full min-h-0 w-full max-w-3xl space-y-5 overflow-y-auto overscroll-contain rounded-3xl bg-white p-4 shadow-2xl sm:p-7"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.18em] text-cyan-700">
              Salary management
            </p>
            <h2 id="salary-manager-title" className="mt-1 text-2xl font-bold">
              {employee.displayName}
            </h2>
          </div>
          <button
            aria-label="Close salary management"
            title="Close"
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-slate-500 hover:bg-slate-100"
          >
            ×
          </button>
        </div>
        {detail.isLoading ? (
          <Skeleton className="h-40" />
        ) : detail.isError || !detail.data ? (
          <Panel className="p-4 text-red-700">Salary details could not be loaded.</Panel>
        ) : (
          <>
            <Panel className="p-4">
              <h3 className="font-semibold">Current monthly salary</h3>
              <p className="mt-1 text-sm">
                {detail.data.monthlySalaryPaise === null
                  ? 'Not set'
                  : formatPaise(detail.data.monthlySalaryPaise)}
                {detail.data.effectiveDate &&
                  ` · Effective ${formatSalaryDate(detail.data.effectiveDate)}`}
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field
                  label="New monthly salary (₹)"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={salaryText ?? paiseToRupees(detail.data.monthlySalaryPaise)}
                  onChange={(e) => setSalaryText(e.target.value)}
                />
                <Field
                  label="Effective date"
                  type="date"
                  value={effectiveDate}
                  onChange={(e) => setEffectiveDate(e.target.value)}
                  required
                />
                <Field
                  label="Change reason (optional)"
                  value={salaryReason}
                  onChange={(e) => setSalaryReason(e.target.value)}
                  maxLength={300}
                />
                <Button
                  className="self-end justify-self-start"
                  disabled={saveSalary.isPending || !effectiveDate}
                  onClick={() => {
                    setError('');
                    saveSalary.mutate();
                  }}
                >
                  {detail.data.salaryChanges.length || detail.data.monthlySalaryPaise !== null
                    ? 'Save salary change'
                    : 'Create salary'}
                </Button>
              </div>
            </Panel>
            <SalaryChangeHistory changes={detail.data.salaryChanges} money={formatPaise} />
            <Panel className="p-4">
              <h3 className="font-semibold">
                Bank details <span className="font-normal text-slate-500">(Admin only)</span>
              </h3>
              {bankDetails ? (
                <p className="mt-2 text-sm text-slate-600">
                  {bankDetails.accountHolderName} · {bankDetails.bankName} ·{' '}
                  {bankDetails.accountNumber} · {bankDetails.ifscCode}
                </p>
              ) : (
                <p className="mt-2 text-sm text-amber-700">
                  Employee has not added bank details yet.
                </p>
              )}
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field
                  label="Account holder"
                  value={holder}
                  onChange={(e) => setHolder(e.target.value)}
                  placeholder={bankDetails?.accountHolderName ?? ''}
                />
                <Field
                  label="Bank name"
                  value={bank}
                  onChange={(e) => setBank(e.target.value)}
                  placeholder={bankDetails?.bankName ?? ''}
                />
                <Field
                  label="Account number"
                  inputMode="numeric"
                  value={account}
                  onChange={(e) => setAccount(e.target.value.replace(/\D/g, ''))}
                  placeholder="Enter to add or replace"
                />
                <Field
                  label="IFSC"
                  value={ifsc}
                  onChange={(e) => setIfsc(e.target.value.toUpperCase())}
                  placeholder={bankDetails?.ifscCode ?? ''}
                />
                <Field
                  label="Branch (optional)"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder={bankDetails?.branchName ?? ''}
                />
                <div className="flex items-end">
                  <Button
                    variant="secondary"
                    disabled={saveBank.isPending || !account || !holder || !bank || !ifsc}
                    onClick={() => saveBank.mutate()}
                  >
                    Update bank details
                  </Button>
                </div>
              </div>
            </Panel>
            <Panel className="p-4">
              <h3 className="font-semibold">Employee UPI ID</h3>
              <p className="mt-1 text-xs text-slate-500">
                The saved ID is shown to the employee and used as the recipient for UPI salary
                payments.
              </p>
              <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <Field
                    label="UPI ID"
                    value={adminUpiId ?? detail.data.upiDetails?.upiId ?? ''}
                    onChange={(e) => setAdminUpiId(e.target.value.trim().toLowerCase())}
                    placeholder="name@bank"
                    maxLength={120}
                  />
                </div>
                <Button
                  variant="secondary"
                  disabled={
                    saveEmployeeUpi.isPending ||
                    !/^[\w.-]{2,}@[a-z][a-z0-9.-]{1,}$/.test(
                      adminUpiId ?? detail.data.upiDetails?.upiId ?? '',
                    ) ||
                    (adminUpiId ?? detail.data.upiDetails?.upiId) === undefined
                  }
                  onClick={() => saveEmployeeUpi.mutate()}
                >
                  {saveEmployeeUpi.isPending ? 'Saving…' : 'Save UPI ID'}
                </Button>
              </div>
            </Panel>
            <Panel className="p-4">
              <h3 className="font-semibold">Prepare salary payment</h3>
              <p className="mt-1 text-xs text-slate-500">
                Salary accrues from the 1st through the month end and is settled by the 1st of the
                next month. Record advances during the cycle; they are adjusted against the next
                salary settlement.
              </p>
              {currentMonthRecord && (
                <p className="mt-2 text-sm font-medium text-slate-700">
                  Settlement due by{' '}
                  {new Date(
                    `${currentMonthRecord.settlementDueDate}T12:00:00+05:30`,
                  ).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                    timeZone: 'Asia/Kolkata',
                  })}{' '}
                  · Paid so far: {formatPaise(paidForMonth)} · Remaining:{' '}
                  {formatPaise(remainingForMonth)} · Advance credit:{' '}
                  {formatPaise(currentMonthRecord.advanceCreditPaise)}
                  {currentMonthRecord.advanceAppliedPaise > 0 && (
                    <>
                      {' '}
                      · Previous advance adjusted:{' '}
                      {formatPaise(currentMonthRecord.advanceAppliedPaise)}
                    </>
                  )}
                </p>
              )}
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <Field
                  label="Salary month"
                  type="month"
                  value={month}
                  onChange={(e) => {
                    if (e.target.value) setMonth(e.target.value);
                  }}
                />
                <div className="self-center text-sm">
                  <p className="font-medium">Salary for selected month</p>
                  <p>
                    {detail.isPlaceholderData
                      ? 'Loading…'
                      : detail.data.applicableSalaryPaise === null
                        ? 'No effective salary'
                        : formatPaise(detail.data.applicableSalaryPaise)}
                  </p>
                </div>
                <div className="flex items-end">
                  <Button
                    disabled={
                      prepare.isPending ||
                      detail.isPlaceholderData ||
                      detail.data.applicableSalaryPaise === null ||
                      Boolean(currentMonthRecord)
                    }
                    onClick={() => {
                      setError('');
                      prepare.mutate();
                    }}
                  >
                    {currentMonthRecord ? 'Monthly record exists' : 'Create monthly record'}
                  </Button>
                </div>
              </div>
            </Panel>
            {pending && !detail.isPlaceholderData && (
              <Panel className="border-amber-200 bg-amber-50/50 p-4">
                <h3 className="font-semibold">Record a payment or advance</h3>
                <p className="mt-1 text-sm text-slate-600">
                  {paymentType === 'ADVANCE'
                    ? 'Only record an advance after it has actually been transferred. It will reduce the next salary settlement.'
                    : `Settlement due by the 1st of next month. Remaining salary: ${formatPaise(pendingBalance)}.`}
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                    <span>Record type</span>
                    <select
                      className="field w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-normal text-slate-900"
                      value={paymentType}
                      onChange={(e) => setPaymentType(e.target.value as 'SALARY' | 'ADVANCE')}
                    >
                      <option value="SALARY">Salary payment / settlement</option>
                      <option value="ADVANCE">Advance for next settlement</option>
                    </select>
                  </label>
                  <Field
                    label={
                      paymentType === 'ADVANCE' ? 'Advance paid now (₹)' : 'Salary paid now (₹)'
                    }
                    type="number"
                    min="0.01"
                    step="0.01"
                    inputMode="decimal"
                    value={paidNow}
                    onChange={(e) => setPaidNow(e.target.value)}
                    placeholder={
                      paymentType === 'SALARY'
                        ? paiseToRupees(pendingBalance)
                        : 'Enter advance amount'
                    }
                  />
                  <Field
                    label="Payment date"
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                  />
                  <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                    <span>Payment method</span>
                    <select
                      className="field w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-normal text-slate-900"
                      value={paymentMethod}
                      onChange={(e) => {
                        const nextMethod = e.target.value as 'BANK_TRANSFER' | 'UPI' | 'CASH';
                        setPaymentMethod(nextMethod);
                        if (nextMethod === 'UPI') setUpiId(detail.data?.upiDetails?.upiId ?? '');
                        else setUpiId('');
                        if (nextMethod === 'CASH') setUtr('');
                      }}
                    >
                      <option value="BANK_TRANSFER">Bank transfer</option>
                      <option value="UPI">UPI</option>
                      <option value="CASH">Cash (manual)</option>
                    </select>
                  </label>
                  {paymentMethod === 'UPI' && (
                    <Field
                      label="Employee UPI ID"
                      value={upiId}
                      readOnly={Boolean(detail.data.upiDetails?.upiId)}
                      onChange={(e) => setUpiId(e.target.value.trim().toLowerCase())}
                      placeholder={
                        detail.data.upiDetails?.upiId ?? 'Save employee UPI ID above first'
                      }
                      maxLength={120}
                    />
                  )}
                  <Field
                    label={paymentMethod === 'CASH' ? 'Cash payment reference' : 'UTR number'}
                    value={utr}
                    onChange={(e) => setUtr(e.target.value.toUpperCase())}
                    maxLength={80}
                    minLength={6}
                    required
                  />
                  <div className="flex items-end">
                    <Button
                      disabled={
                        confirmPayment.isPending ||
                        !paymentDate ||
                        (paymentType === 'SALARY' && !pendingBalance) ||
                        (paymentType === 'ADVANCE' && !paidNow.trim()) ||
                        !/^[A-Z0-9-]{6,80}$/.test(utr.trim()) ||
                        (paymentMethod === 'UPI' &&
                          (!detail.data.upiDetails?.upiId ||
                            upiId !== detail.data.upiDetails.upiId ||
                            !/^[\w.-]{2,}@[a-z][a-z0-9.-]{1,}$/.test(upiId)))
                      }
                      onClick={() => {
                        setError('');
                        const amountPaise = paidNow.trim()
                          ? rupeesToPaise(paidNow)
                          : pendingBalance;
                        if (
                          !amountPaise ||
                          (paymentType === 'SALARY' && amountPaise > pendingBalance)
                        ) {
                          setError(
                            paymentType === 'SALARY'
                              ? `Enter a valid amount up to ${formatPaise(pendingBalance)}.`
                              : 'Enter a valid advance amount.',
                          );
                          return;
                        }
                        if (
                          window.confirm(
                            `Confirm that ${formatPaise(amountPaise)} was paid to ${employee.displayName} by ${paymentMethod === 'CASH' ? 'cash' : paymentMethod === 'UPI' ? `UPI to ${upiId}` : 'bank transfer'}?`,
                          )
                        )
                          confirmPayment.mutate({
                            id: pending.id,
                            amountPaise,
                            paymentType,
                          });
                      }}
                    >
                      {paymentType === 'ADVANCE' ? 'Record advance' : 'Record salary payment'} ·{' '}
                      {formatPaise(
                        paidNow
                          ? (rupeesToPaise(paidNow) ?? 0)
                          : paymentType === 'SALARY'
                            ? pendingBalance
                            : 0,
                      )}
                    </Button>
                  </div>
                </div>
              </Panel>
            )}
            <Panel className="overflow-hidden">
              <div className="border-b p-4">
                <h3 className="font-semibold">Payment history</h3>
              </div>
              {detail.data.payments.length ? (
                <div className="divide-y">
                  {detail.data.payments.map((p) => (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-3 p-4"
                    >
                      <div>
                        <p className="font-medium">
                          {p.month} · Salary {formatPaise(p.amountPaise)}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          {p.status === 'PAID'
                            ? 'PAID'
                            : p.paidAmountPaise > 0
                              ? `PARTIALLY PAID · ${formatPaise(p.remainingPaise)} remaining`
                              : 'PENDING'}
                          {p.utrNumber ? ` · UTR ${p.utrNumber}` : ''}
                        </p>
                        {(p.advanceAppliedPaise > 0 || p.advanceCreditPaise > 0) && (
                          <p className="mt-1 text-xs text-slate-600">
                            {p.advanceAppliedPaise > 0
                              ? `Previous advance adjusted: ${formatPaise(p.advanceAppliedPaise)} · `
                              : ''}
                            {p.advanceCreditPaise > 0
                              ? `Advance to adjust next month: ${formatPaise(p.advanceCreditPaise)}`
                              : ''}
                          </p>
                        )}
                        {p.paymentEntries.map((entry) => (
                          <div
                            key={entry.id}
                            className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600"
                          >
                            <span>
                              {entry.paymentType === 'ADVANCE' ? 'Advance' : 'Salary'}{' '}
                              {formatPaise(entry.amountPaise)} ·{' '}
                              {entry.paymentMethod.replaceAll('_', ' ')}
                              {entry.upiId ? ` · ${entry.upiId}` : ''}
                              {entry.utrNumber ? ` · Ref ${entry.utrNumber}` : ''}
                            </span>
                            <Button
                              variant="secondary"
                              onClick={async () => {
                                try {
                                  const blob = await authenticatedApiDownload(
                                    `/salary/payments/${p.id}/receipt.pdf?entryId=${entry.id}`,
                                  );
                                  const url = URL.createObjectURL(blob);
                                  const a = document.createElement('a');
                                  a.href = url;
                                  a.download = `${entry.receiptNumber}.pdf`;
                                  a.click();
                                  URL.revokeObjectURL(url);
                                } catch (e) {
                                  show(
                                    e instanceof Error ? e.message : 'Receipt download failed.',
                                    'error',
                                  );
                                }
                              }}
                            >
                              Receipt
                            </Button>
                          </div>
                        ))}
                      </div>
                      {p.status === 'PAID' && p.paymentEntries.length === 0 && (
                        <Button
                          variant="secondary"
                          onClick={async () => {
                            try {
                              const blob = await authenticatedApiDownload(
                                `/salary/payments/${p.id}/receipt.pdf`,
                              );
                              const url = URL.createObjectURL(blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = `${p.receiptNumber}.pdf`;
                              a.click();
                              URL.revokeObjectURL(url);
                            } catch (e) {
                              show(
                                e instanceof Error ? e.message : 'Receipt download failed.',
                                'error',
                              );
                            }
                          }}
                        >
                          Download receipt
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="p-4 text-sm text-slate-500">No salary payments recorded.</p>
              )}
            </Panel>
          </>
        )}
        {error && (
          <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </section>
    </div>
  );
}

function EmployeeEditor({
  employee,
  busy,
  onClose,
  onSave,
}: {
  employee: Employee | null;
  busy: boolean;
  onClose: () => void;
  onSave: (draft: EmployeeDraft, account?: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState(employee?.displayName ?? '');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState(employee?.phone ?? '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [grants, setGrants] = useState<string[]>(employee?.permissions ?? []);
  const [error, setError] = useState('');
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!employee && !hasValidPasswordLength(password)) {
      setError(PASSWORD_LENGTH_ERROR);
      return;
    }
    if (!employee && password !== confirm) {
      setError('Temporary passwords do not match.');
      return;
    }
    onSave(
      { displayName: name, phone, permissions: grants },
      employee ? undefined : { email, temporaryPassword: password },
    );
  }
  return (
    <div
      className="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-slate-950/55 p-3 sm:p-5"
      onMouseDown={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="employee-edit-title"
        className="max-h-full min-h-0 w-full max-w-2xl overflow-y-auto overscroll-contain rounded-3xl bg-white p-4 shadow-2xl sm:p-7"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="employee-edit-title" className="text-xl font-bold">
          {employee ? 'Edit employee access' : 'Add employee'}
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Employee permissions are empty unless you grant them here.
        </p>
        <form className="mt-5 space-y-4" onSubmit={submit}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Employee name"
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={160}
            />
            {!employee && (
              <Field
                label="Login email"
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={254}
              />
            )}
          </div>
          <Field
            label="Phone"
            type="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            maxLength={32}
          />
          {!employee && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Temporary password"
                type="password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <Field
                label="Confirm temporary password"
                type="password"
                required
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
              />
            </div>
          )}
          <fieldset className="rounded-2xl border border-slate-200 p-4">
            <legend className="px-1 text-sm font-semibold">Module permissions</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {permissions.map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center gap-2 rounded-lg bg-slate-50 p-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={grants.includes(key)}
                    onChange={() => setGrants((current) => permissionOptions(current, key))}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="rounded-2xl border border-slate-200 p-4">
            <legend className="px-1 text-sm font-semibold">ENQUIRY MANAGEMENT PERMISSIONS</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {enquiryGrants.map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 rounded-lg bg-slate-50 p-2 text-sm">
                  <input type="checkbox" checked={grants.includes(key)} disabled={key !== 'enquiries:view' && !grants.includes('enquiries:view')}
                    onChange={() => setGrants((current) => key === 'enquiries:view' && current.includes(key)
                      ? current.filter((grant) => !grant.startsWith('enquiries:')) : permissionOptions(current, key))} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          {error && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : employee ? 'Save changes' : 'Create employee'}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
