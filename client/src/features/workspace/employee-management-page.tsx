import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Pencil, Plus, ShieldCheck, UserRoundCheck, UserRoundX } from 'lucide-react';
import { BackButton } from '@/components/ui/back-button';
import { Badge, Button, EmptyState, Field, Panel, Skeleton } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { authenticatedApiRequest } from '@/features/auth/auth-api';

const permissions = [
  ['dashboard:read', 'View dashboard'],
  ['customers:read', 'View assigned customers'],
  ['customers:create', 'Add customers'],
  ['customers:update', 'Edit customer details'],
  ['installation-charges:update', 'Edit installation charges'],
  ['subscriptions:read', 'View subscriptions'],
  ['subscriptions:assign', 'Assign subscriptions'],
  ['subscriptions:manage', 'Manage subscription plans'],
  ['finance:read', 'View invoices and payments'],
  ['invoices:create', 'Create invoices'],
  ['payments:record', 'Record payments'],
  ['payments:verify', 'Verify UPI payments'],
  ['refunds:request', 'Request refunds'],
  ['products:read', 'View products'],
] as const;

type Employee = {
  _id: string;
  id: string;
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

function permissionOptions(value: string[], key: string) {
  return value.includes(key) ? value.filter((permission) => permission !== key) : [...value, key];
}

export function EmployeeManagementPage() {
  const qc = useQueryClient();
  const { show, view } = useToasts();
  const [editing, setEditing] = useState<Employee | null>(null);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const employees = useQuery({
    queryKey: ['admin-employees'],
    queryFn: () =>
      authenticatedApiRequest<{ items: Employee[]; pagination: { total: number } }>(
        '/employees?page=1&limit=100',
      ),
  });
  const visible = (employees.data?.items ?? []).filter((employee) =>
    `${employee.displayName} ${employee.email} ${employee.phone ?? ''}`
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
    mutationFn: (id: string) =>
      authenticatedApiRequest(`/employees/${id}/password-reset`, { method: 'POST', body: '{}' }),
    onSuccess: () => show('Password reset link sent to the employee email.', 'success'),
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Password reset email could not be sent.',
        'error',
      ),
  });
  const create = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      authenticatedApiRequest('/employees', { method: 'POST', body: JSON.stringify(payload) }),
    onSuccess: async () => {
      await refresh();
      setCreating(false);
      show('Employee account created.', 'success');
    },
    onError: (error) =>
      show(
        error instanceof Error ? error.message : 'Employee account could not be created.',
        'error',
      ),
  });

  return (
    <main className="mx-auto w-full max-w-[1600px] space-y-6 px-4 py-6 sm:px-7 lg:px-10">
      {view}
      <BackButton fallbackTo="/admin" />
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[.18em] text-[#C8102E]">
            Admin workspace
          </p>
          <h1 className="mt-2 text-3xl font-bold">Employee Management</h1>
          <p className="mt-2 text-sm text-slate-500">
            Manage employee profiles, permissions and account access.
          </p>
        </div>
        <Button className="w-full shrink-0 sm:w-auto" onClick={() => setCreating(true)}>
          <Plus size={16} /> Add employee
        </Button>
      </header>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <p className="text-sm text-slate-600">
          {employees.data?.pagination?.total ?? visible.length} employee records · Deactivated
          records remain for audit history.
        </p>
        <div className="w-full sm:max-w-sm">
          <Field
            label="Search employees"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name, email or phone"
          />
        </div>
      </div>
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
            <Panel key={employee.id} className="p-4 sm:p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-rose-50 text-[#C8102E]">
                    <ShieldCheck size={20} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-semibold">{employee.displayName}</h2>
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
                    <p className="mt-2 text-xs text-slate-500">
                      {employee.permissions.length
                        ? `${employee.permissions.length} permissions`
                        : 'No module permissions'}
                      {employee.mustChangePassword ? ' · Password change required' : ''}
                    </p>
                  </div>
                </div>
                <div className="flex w-full flex-wrap gap-2 lg:w-auto lg:justify-end">
                  <Button
                    className="w-full sm:w-auto"
                    variant="secondary"
                    onClick={() => setEditing(employee)}
                  >
                    <Pencil size={15} /> Edit access
                  </Button>
                  <Button
                    className="w-full sm:w-auto"
                    variant="secondary"
                    disabled={employee.status !== 'ACTIVE' || reset.isPending}
                    onClick={() => {
                      if (window.confirm(`Send a secure password reset link to ${employee.email}?`))
                        reset.mutate(employee.id);
                    }}
                  >
                    <KeyRound size={15} /> Reset password
                  </Button>
                  {employee.status === 'ACTIVE' ? (
                    <Button
                      className="w-full sm:w-auto"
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
                      className="w-full sm:w-auto"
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
    </main>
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
    if (!employee && password !== confirm) {
      setError('Temporary passwords do not match.');
      return;
    }
    if (!employee && password.length < 12) {
      setError('Temporary password must contain at least 12 characters.');
      return;
    }
    onSave(
      { displayName: name, phone, permissions: grants },
      employee ? undefined : { email, temporaryPassword: password },
    );
  }
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-slate-950/55 p-4"
      onMouseDown={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="employee-edit-title"
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-7"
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
                minLength={12}
                maxLength={72}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <Field
                label="Confirm temporary password"
                type="password"
                required
                minLength={12}
                maxLength={72}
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
