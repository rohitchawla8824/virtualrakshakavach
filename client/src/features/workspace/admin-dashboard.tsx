import { useEffect, useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, X, LoaderCircle, UserPlus } from 'lucide-react';
import { BusinessOverview } from '../reports/insights';
import { Link } from 'react-router-dom';
import { Button, Field } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import type { PortalLayoutOutletContext } from '@/features/portals/portal-layout';
import { authenticatedApiRequest } from '@/features/auth/auth-api';
import { hasValidPasswordLength, PASSWORD_LENGTH_ERROR } from '@/features/auth/password-validation';
const employeePermissions = [
  ['dashboard:read', 'View employee dashboard'],
  ['cameras:view', 'View assigned cameras'],
  ['cameras:monitor', 'Live camera monitoring'],
  ['cameras:status', 'View camera connection status'],
  ['cameras:report-issue', 'Report camera issues'],
  ['cameras:incidents', 'Create and view camera incidents'],
  ['cameras:history', 'View own camera access history'],
  ['cameras:reports', 'Export assigned camera reports'],
  ['cameras:notify', 'Send assigned camera customer updates'],
  ['customers:read', 'View assigned customers'],
  ['customers:create', 'Create customer records and login accounts'],
  ['customers:update', 'Update customer details'],
  ['installation-charges:update', 'Update installation charges'],
  ['subscriptions:read', 'View subscriptions'],
  ['subscriptions:assign', 'Assign subscriptions'],
  ['finance:read', 'View invoices and collections'],
  ['invoices:create', 'Create and issue invoices for assigned customers'],
  ['payments:record', 'Record payments'],
  ['payments:verify', 'Verify customer UPI payments'],
  ['notifications:bulk', 'Send notifications to multiple assigned customers'],
  ['refunds:request', 'Request refunds'],
  ['products:read', 'Select products for invoices'],
] as const;

function indiaDay(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return `${parts.find((part) => part.type === 'year')?.value}-${parts.find((part) => part.type === 'month')?.value}-${parts.find((part) => part.type === 'day')?.value}`;
}

function money(paise: unknown) {
  try {
    const amount = BigInt(String(paise ?? 0));
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    }).format(Number(amount / 100n));
  } catch {
    return '—';
  }
}

function EmployeeInviteDialog({ onClose }: { onClose: () => void }) {
  const { show } = useToasts();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [permissions, setPermissions] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<{
    employeeId: string;
    employeeCode: string;
    email: string;
  }>();
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasValidPasswordLength(temporaryPassword)) {
      setError(PASSWORD_LENGTH_ERROR);
      return;
    }
    if (temporaryPassword !== passwordConfirmation) {
      setError('Temporary passwords do not match.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const result = await authenticatedApiRequest<{
        employee: { employeeId: string; employeeCode: string; email: string };
      }>('/employees', {
        method: 'POST',
        body: JSON.stringify({
          displayName: name,
          email,
          phone: phone || undefined,
          permissions,
          temporaryPassword,
        }),
      });
      setCreated(result.employee);
      setTemporaryPassword('');
      setPasswordConfirmation('');
      show('Employee account created.', 'success');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the employee account.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-slate-950/55 p-4"
      onMouseDown={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="employee-create-title"
        className="max-h-[calc(100dvh-2rem)] w-full max-w-xl overflow-y-auto overscroll-contain rounded-3xl bg-white p-4 shadow-2xl sm:p-8"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[.16em] text-[#C8102E]">
              Team access
            </p>
            <h2 id="employee-create-title" className="mt-1 text-2xl font-bold">
              Add employee
            </h2>
            <p className="mt-2 text-sm text-slate-500">
              Set the employee’s email login and temporary password. They must change it at first
              sign-in.
            </p>
          </div>
          <button
            aria-label="Close"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
          >
            <X size={18} />
          </button>
        </div>
        {created ? (
          <div
            className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5"
            role="status"
          >
            <div className="flex items-center gap-2 font-semibold text-emerald-800">
              <Check size={18} /> Employee account created
            </div>
            <p className="mt-3 text-sm text-slate-700">Employee ID</p>
            <code className="mt-1 block break-all rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900">
              {created.employeeCode}
            </code>
            <p className="mt-3 text-sm text-slate-700">Email login</p>
            <code className="mt-1 block break-all rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-900">
              {created.email}
            </code>
            <p className="mt-3 text-xs text-slate-600">
              Share the temporary password securely. The employee must change it at first sign-in.
            </p>
            <Button className="mt-5" onClick={onClose}>
              Done
            </Button>
          </div>
        ) : (
          <form className="mt-6 space-y-4" onSubmit={submit}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Employee name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={160}
              />
              <Field
                label="Email address (login ID)"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={254}
              />
            </div>
            <Field
              label="Phone (optional)"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              maxLength={32}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Temporary password"
                type="password"
                autoComplete="new-password"
                value={temporaryPassword}
                onChange={(event) => setTemporaryPassword(event.target.value)}
                required
              />
              <Field
                label="Confirm temporary password"
                type="password"
                autoComplete="new-password"
                value={passwordConfirmation}
                onChange={(event) => setPasswordConfirmation(event.target.value)}
                required
              />
            </div>
            <p className="-mt-2 text-xs text-slate-500">
              Use 6 to 12 characters. The employee will choose a new password after signing in.
            </p>
            <fieldset className="rounded-2xl border border-slate-200 p-4">
              <legend className="px-1 text-sm font-semibold">Employee permissions</legend>
              <p className="mb-3 text-xs text-slate-500">
                Employees start with no module permissions. Grant only the access this account
                needs.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {employeePermissions.map(([permission, label]) => (
                  <label
                    key={permission}
                    className="flex items-center gap-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-700"
                  >
                    <input
                      type="checkbox"
                      checked={permissions.includes(permission)}
                      onChange={() =>
                        setPermissions((current) =>
                          current.includes(permission)
                            ? current.filter((item) => item !== permission)
                            : [...current, permission],
                        )
                      }
                    />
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
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? (
                  <>
                    <LoaderCircle size={16} className="animate-spin" /> Creating…
                  </>
                ) : (
                  <>
                    <UserPlus size={16} /> Create employee account
                  </>
                )}
              </Button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

export function AdminDashboardPage() {
  const [inviteOpen, setInviteOpen] = useState(false);
  const { setQuickAction } = useOutletContext<PortalLayoutOutletContext>();
  const today = useMemo(() => indiaDay(new Date()), []);
  useEffect(() => {
    setQuickAction({ label: 'Add employee', onClick: () => setInviteOpen(true) });
    return () => {
      setQuickAction(null);
    };
  }, [setQuickAction]);
  const salaryOverview = useQuery({
    queryKey: ['salary-overview', today.slice(0, 7)],
    queryFn: () =>
      authenticatedApiRequest<{
        summary: {
          totalMonthlySalaryPaise: number;
          totalPaidPaise: number;
          totalPendingPaise: number;
        };
        items: Array<{
          employeeId: string;
          employeeName: string;
          amountPaise: number;
          status: string;
          advanceAppliedPaise: number;
          advanceCreditPaise: number;
          settlementDueDate: string;
        }>;
      }>(`/salary/overview?month=${today.slice(0, 7)}`),
    retry: false,
  });
  return (
    <div className="min-w-0">
      <BusinessOverview />
      <EnquiryDashboardCards role="ADMIN" />
      <section
        className="mt-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
        aria-label="Salary overview"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold">Salary overview · {today.slice(0, 7)}</h2>
            <p className="mt-1 text-xs text-slate-500">
              Monthly salary is settled by the 1st; recorded advances carry forward and reduce the
              next settlement. Salary stays separate from customer payments.
            </p>
          </div>
          <Link
            to="/admin/employees"
            className="text-sm font-semibold text-red-800 hover:underline"
          >
            Manage salaries <ArrowRight className="ml-1 inline" size={15} />
          </Link>
        </div>
        {salaryOverview.isError ? (
          <p className="mt-4 text-sm text-slate-500">Salary overview is currently unavailable.</p>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {[
              ['Total monthly salary', salaryOverview.data?.summary.totalMonthlySalaryPaise],
              ['Total paid', salaryOverview.data?.summary.totalPaidPaise],
              ['Total pending', salaryOverview.data?.summary.totalPendingPaise],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-500">{label}</p>
                <p className="mt-2 text-xl font-bold">
                  {salaryOverview.isLoading ? '…' : money(value)}
                </p>
              </div>
            ))}
          </div>
        )}
        {salaryOverview.data?.items.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {salaryOverview.data.items.map((item) => (
              <span
                key={item.employeeId}
                className="rounded-full border border-slate-200 px-3 py-1.5 text-xs text-slate-600"
              >
                {item.employeeName}: {money(item.amountPaise)} due · {item.status}
                {item.advanceCreditPaise > 0
                  ? ` · ${money(item.advanceCreditPaise)} advance credit`
                  : ''}
              </span>
            ))}
          </div>
        ) : null}
      </section>
      {inviteOpen && <EmployeeInviteDialog onClose={() => setInviteOpen(false)} />}
    </div>
  );
}
import { EnquiryDashboardCards } from '@/features/enquiries/enquiry-dashboard-cards';
