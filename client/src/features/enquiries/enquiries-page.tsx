import { Suspense, lazy, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { Badge, Button, Field, Panel } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { authenticatedApiDownload, getCurrentUser } from '@/features/auth/auth-api';
import type { CustomerFormValues } from '@/features/customers/customer-page';
import { EnquiryDashboardCards } from './enquiry-dashboard-cards';
import type { PortalLayoutOutletContext } from '@/features/portals/portal-layout';
import { EnquiryNotificationPanel } from './enquiry-notices';
import {
  enquiryApi,
  enquiryDate,
  enquiryKey,
  enquiryViews,
  priorities,
  statuses,
  type Enquiry,
} from './enquiries-api';

const CustomerEditor = lazy(() =>
  import('@/features/customers/customer-page').then(({ CustomerEditor }) => ({
    default: CustomerEditor,
  })),
);
const control = 'field block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm';
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'The request could not be completed.';
const isAdmin = (role: string) => role === 'ADMIN';
const path = (role: string) => (isAdmin(role) ? '/admin/enquiries' : '/employee/enquiries');
const formatPlan = (id?: string) => (id ? `${id.replaceAll('-', ' ')} plan` : '—');
const tone = (status: string) =>
  status === 'Converted to Customer'
    ? 'green'
    : status === 'Urgent' || status === 'Overdue'
      ? 'red'
      : ['Follow-up Required', 'Site Visit Scheduled', 'High'].includes(status)
        ? 'amber'
        : 'slate';

function Select({
  label,
  name,
  value,
  options,
  onChange,
}: {
  label: string;
  name?: string;
  value?: string;
  options: [string, string][];
  onChange?: (value: string) => void;
}) {
  return (
    <label className="block space-y-1 text-sm font-medium">
      <span>{label}</span>
      <select
        name={name}
        className={control}
        {...(onChange
          ? { value, onChange: (event) => onChange(event.target.value) }
          : { defaultValue: value })}
      >
        {options.map(([key, text]) => (
          <option value={key} key={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

const tableFields: [string, (row: Enquiry) => ReactNode][] = [
  ['Enquiry ID', (row) => row.enquiryId],
  ['Customer', (row) => row.fullName],
  ['Mobile', (row) => row.mobileNumber],
  ['Property', (row) => row.propertyType],
  ['Location', (row) => row.location],
  ['Service', (row) => row.serviceInterest],
  ['Plan', (row) => formatPlan(row.selectedPlan)],
  ['Assigned employee', (row) => row.assignedEmployee?.displayName ?? 'Unassigned'],
  ['Priority', (row) => <Badge tone={tone(row.priority)}>{row.priority}</Badge>],
  ['Status', (row) => <Badge tone={tone(row.status)}>{row.status}</Badge>],
  ['Submitted (IST)', (row) => enquiryDate(row.createdAt)],
];

export function EnquiriesPage({ role }: { role: 'ADMIN' | 'EMPLOYEE' }) {
  const { id } = useParams();
  const { enquiryNotices } = useOutletContext<PortalLayoutOutletContext>();
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  if (role === 'EMPLOYEE') {
    if (user.isPending) return <p role="status">Checking enquiry access…</p>;
    if (
      !user.isSuccess ||
      !user.data.permissions?.includes('enquiries:view') ||
      enquiryNotices.forbidden
    ) {
      return <Navigate to="/employee/notifications" replace />;
    }
  }
  if (id) return <EnquiryDetails key={id} id={id} role={role} />;
  return <EnquiryList role={role} />;
}

function EnquiryList({ role }: { role: 'ADMIN' | 'EMPLOYEE' }) {
  const [params, setParams] = useSearchParams();
  const { enquiryNotices } = useOutletContext<PortalLayoutOutletContext>();
  const { show } = useToasts();
  const [exporting, setExporting] = useState(false);
  const current = params.toString();
  const rows = useQuery({
    queryKey: [...enquiryKey, 'list', current],
    queryFn: ({ signal }) => enquiryApi.list(current, signal),
    retry: false,
    gcTime: 0,
    refetchInterval: 5000,
  });
  const employees = useQuery({
    queryKey: [...enquiryKey, 'employees'],
    queryFn: enquiryApi.employees,
    enabled: isAdmin(role),
  });
  const update = (key: string, value: string) =>
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(key, value);
      else next.delete(key);
      if (key !== 'page') next.delete('page');
      return next;
    });
  async function download() {
    setExporting(true);
    try {
      const file = await authenticatedApiDownload(`/enquiries/export?${current}`);
      const url = URL.createObjectURL(file);
      const link = Object.assign(document.createElement('a'), {
        href: url,
        download: 'vrk-enquiries.csv',
      });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      show(errorText(error), 'error');
    } finally {
      setExporting(false);
    }
  }
  if (enquiryNotices.forbidden || rows.isError)
    return <p role="alert">{errorText(rows.error ?? enquiryNotices.feed.error)}</p>;
  const data = rows.data;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Enquiries</h1>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            onClick={() => void rows.refetch()}
            disabled={rows.isFetching}
          >
            Refresh
          </Button>
          {isAdmin(role) && (
            <Button onClick={() => void download()} disabled={exporting}>
              {exporting ? 'Exporting…' : 'Export CSV'}
            </Button>
          )}
        </div>
      </div>
      <EnquiryDashboardCards role={role} />
      <EnquiryNotificationPanel
        base={path(role)}
        feed={enquiryNotices.feed}
        sound={enquiryNotices.sound}
        toggleSound={() => void enquiryNotices.toggleSound()}
      />
      <Panel className="mb-4 space-y-3 p-4">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            update('q', String(new FormData(event.currentTarget).get('q') ?? '').trim());
          }}
        >
          <Field
            key={params.get('q') ?? ''}
            name="q"
            label="Search by name, mobile or enquiry ID"
            defaultValue={params.get('q') ?? ''}
            maxLength={100}
          />
          <Button type="submit">Search</Button>
        </form>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Select
            label="View"
            value={params.get('view') ?? 'total'}
            onChange={(v) => update('view', v)}
            options={[
              ...enquiryViews.map(([key, name]): [string, string] => [key, name]),
              ...(isAdmin(role) ? [['archived', 'Archived'] as [string, string]] : []),
            ]}
          />
          <Select
            label="Status"
            value={params.get('status') ?? ''}
            onChange={(v) => update('status', v)}
            options={allOptions(statuses)}
          />
          <Select
            label="Priority"
            value={params.get('priority') ?? ''}
            onChange={(v) => update('priority', v)}
            options={allOptions(priorities)}
          />
          <Select
            label="Property"
            value={params.get('property') ?? ''}
            onChange={(v) => update('property', v)}
            options={allOptions(['Home', 'Shop', 'Office', 'Warehouse', 'Other'])}
          />
          {isAdmin(role) && (
            <Select
              label="Employee"
              value={params.get('employee') ?? ''}
              onChange={(v) => update('employee', v)}
              options={[
                ['', 'All employees'],
                ...(employees.data?.items ?? []).map(({ _id, displayName }): [string, string] => [
                  _id,
                  displayName,
                ]),
              ]}
            />
          )}
          <Field
            label="From (IST)"
            type="date"
            value={params.get('from') ?? ''}
            onChange={(e) => update('from', e.target.value)}
          />
          <Field
            label="To (IST)"
            type="date"
            value={params.get('to') ?? ''}
            onChange={(e) => update('to', e.target.value)}
          />
          <Select
            label="Sort"
            value={params.get('sort') ?? 'newest'}
            onChange={(v) => update('sort', v)}
            options={[
              ['newest', 'Newest first'],
              ['oldest', 'Oldest first'],
              ['name', 'Customer name'],
            ]}
          />
        </div>
      </Panel>
      {rows.isPending && <p role="status">Loading enquiries…</p>}
      {data?.items.length === 0 && <Panel className="p-5">No enquiries match these filters.</Panel>}
      {data && data.items.length > 0 && (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-slate-200 lg:block">
            <table className="w-full min-w-[1050px] text-left text-sm">
              <thead className="bg-slate-100">
                <tr>
                  {tableFields.map(([key]) => (
                    <th key={key} scope="col" className="p-2">
                      {key}
                    </th>
                  ))}
                  <th scope="col" className="p-2">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr className="border-t border-slate-200" key={row.enquiryId}>
                    {tableFields.map(([key, render]) => (
                      <td key={key} className="p-2 [overflow-wrap:anywhere]">
                        {render(row)}
                      </td>
                    ))}
                    <td className="p-2">
                      <Link
                        className="font-semibold text-red-700 underline"
                        to={`${path(role)}/${row.enquiryId}`}
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:hidden">
            {data.items.map((row) => (
              <Panel className="min-w-0 p-4" key={row.enquiryId}>
                <h2 className="font-semibold">
                  <Link className="text-red-700 underline" to={`${path(role)}/${row.enquiryId}`}>
                    {row.enquiryId}
                  </Link>
                </h2>
                <dl className="mt-2 space-y-1 text-sm">
                  {tableFields.slice(1).map(([key, render]) => (
                    <div key={key} className="grid grid-cols-2 gap-2 [overflow-wrap:anywhere]">
                      <dt className="font-medium">{key}</dt>
                      <dd>{render(row)}</dd>
                    </div>
                  ))}
                </dl>
              </Panel>
            ))}
          </div>
        </>
      )}
      {data && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="secondary"
            disabled={data.page <= 1}
            onClick={() => update('page', String(data.page - 1))}
          >
            Previous
          </Button>
          <span className="text-sm">
            Page {data.page} · {data.total} enquiries
          </span>
          <Button
            variant="secondary"
            disabled={data.page * data.pageSize >= data.total}
            onClick={() => update('page', String(data.page + 1))}
          >
            Next
          </Button>
        </div>
      )}
    </>
  );
}

const allOptions = (items: string[]): [string, string][] => [
  ['', 'All'],
  ...items.map((value): [string, string] => [value, value]),
];
const toInput = (value?: string) =>
  value ? new Date(new Date(value).getTime() + 330 * 60_000).toISOString().slice(0, 16) : '';
const auditValue = (value: unknown): string => {
  if (value == null) return '—';
  if (typeof value === 'object' && 'date' in value)
    return `${enquiryDate(typeof value.date === 'string' ? value.date : undefined)}${'notes' in value && value.notes ? ` · ${String(value.notes)}` : ''}`;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) return enquiryDate(value);
  return String(value);
};

function EnquiryDetails({ role, id }: { role: 'ADMIN' | 'EMPLOYEE'; id: string }) {
  const client = useQueryClient();
  const { show } = useToasts();
  const { enquiryNotices } = useOutletContext<PortalLayoutOutletContext>();
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const [converting, setConverting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const item = useQuery({
    queryKey: [...enquiryKey, 'detail', id],
    queryFn: ({ signal }) => enquiryApi.details(id, signal),
    retry: false,
    gcTime: 0,
    refetchInterval: 5000,
  });
  const employees = useQuery({
    queryKey: [...enquiryKey, 'employees'],
    queryFn: enquiryApi.employees,
    enabled: isAdmin(role),
  });
  const invalidate = () => client.invalidateQueries({ queryKey: enquiryKey });
  const hasAccess = item.isSuccess && !enquiryNotices.forbidden;
  useEffect(() => {
    if (!hasAccess) return;
    void enquiryApi
      .read(id)
      .then(() => client.invalidateQueries({ queryKey: [...enquiryKey, 'notices'] }))
      .catch(() => undefined);
  }, [client, hasAccess, id]);
  const mutation = useMutation({
    mutationFn: (body: object) => enquiryApi.update(id, body),
    onSuccess: async () => {
      setArchiving(false);
      await invalidate();
      show('Enquiry updated.', 'success');
    },
    onError: (error) => {
      void invalidate();
      show(errorText(error), 'error');
    },
  });
  if (enquiryNotices.forbidden || item.isError)
    return <p role="alert">{errorText(item.error ?? enquiryNotices.feed.error)}</p>;
  if (!item.data) return <p role="status">Loading enquiry…</p>;
  const record = item.data;
  const can = (key: string) =>
    isAdmin(role) ||
    (user.data?.permissions?.includes('enquiries:view') && user.data.permissions.includes(key));
  const canConvert =
    can('enquiries:convert') &&
    (isAdmin(role) ||
      ['customers:create', 'subscriptions:assign'].every((grant) =>
        user.data?.permissions?.includes(grant),
      ));
  const submit = (read: (data: FormData) => object) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mutation.isPending) mutation.mutate(read(new FormData(event.currentTarget)));
  };
  const saveCustomer = async (values: CustomerFormValues) => {
    const { confirmPassword, primaryEmployeeId, subscriptionPlanId, ...rest } = values;
    void confirmPassword;
    const result = await enquiryApi.convert(id, {
      ...rest,
      ...(values.customPlan ? {} : { subscriptionPlanId }),
      ...(primaryEmployeeId ? { primaryEmployeeId } : {}),
    });
    setConverting(false);
    await Promise.all([invalidate(), client.invalidateQueries({ queryKey: ['customers'] })]);
    show(`Converted to customer ${result.customerId}.`, 'success');
  };
  return (
    <div className="space-y-4">
      <Link className="text-sm font-semibold text-red-700 underline" to={path(role)}>
        Back to enquiries
      </Link>
      <Panel className="space-y-3 p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="break-words text-2xl font-bold">{record.fullName}</h1>
          <Badge>{id}</Badge>
          <Badge tone={tone(record.status)}>{record.status}</Badge>
          <Badge tone={tone(record.priority)}>{record.priority}</Badge>
          {record.archivedAt && <Badge>Archived</Badge>}
        </div>
        <div className="flex flex-wrap gap-3 text-sm font-semibold text-red-700 underline">
          <a href={`tel:${record.mobileNumber}`}>Call customer</a>
          <a
            href={`https://wa.me/${record.mobileNumber.replace(/\D/g, '')}`}
            target="_blank"
            rel="noreferrer"
          >
            WhatsApp customer
          </a>
          {record.email && <a href={`mailto:${record.email}`}>Send email</a>}
        </div>
        <dl className="grid gap-2 text-sm sm:grid-cols-2 [overflow-wrap:anywhere]">
          {[
            ...tableFields.slice(2),
            ...([
              ['Email', () => record.email],
              ['Company', () => record.companyName],
              ['Cameras', () => record.numberOfCameras],
              ['Message', () => record.message],
              ['Source', () => record.enquirySource],
              [
                'Consent recorded (IST)',
                () => (record.consent ? enquiryDate(record.consentTimestamp) : 'No'),
              ],
              ['Assigned by', () => record.assignedBy?.displayName],
              ['Assigned at (IST)', () => enquiryDate(record.assignedAt)],
              ['Follow-up (IST)', () => enquiryDate(record.followUpDate)],
              ['Follow-up notes', () => record.followUpNotes],
              ['Site visit (IST)', () => enquiryDate(record.siteVisitDate)],
              ['Linked customer', () => record.convertedCustomerId],
            ] as [string, (row: Enquiry) => ReactNode][]),
          ].map(([label, render]) => (
            <div key={label}>
              <dt className="font-semibold">{label}</dt>
              <dd className="whitespace-pre-wrap">{render(record) || '—'}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      {!record.archivedAt && (
        <Panel className="p-4 sm:p-6">
          <h2 className="mb-3 font-bold">Enquiry actions</h2>
          <fieldset disabled={mutation.isPending} className="grid gap-4 sm:grid-cols-2">
            {isAdmin(role) && (
              <form
                key={record.assignedEmployee?._id ?? 'none'}
                onSubmit={submit((data) => ({
                  action: 'assign',
                  employee: data.get('employee') || null,
                }))}
              >
                <Select
                  label="Assign employee"
                  name="employee"
                  value={record.assignedEmployee?._id ?? ''}
                  options={[
                    ['', 'Unassigned'],
                    ...(employees.data?.items ?? []).map(
                      ({ _id, displayName }): [string, string] => [_id, displayName],
                    ),
                  ]}
                />
                <Button type="submit" className="mt-2">
                  Save assignment
                </Button>
              </form>
            )}
            {can('enquiries:status') && !record.convertedCustomerId && (
              <form
                key={record.status}
                onSubmit={submit((data) => ({ action: 'status', value: data.get('status') }))}
              >
                <Select
                  label="Change status"
                  name="status"
                  value={record.status}
                  options={statuses
                    .filter((status) => status !== 'Converted to Customer')
                    .map((status) => [status, status])}
                />
                <Button type="submit" className="mt-2">
                  Save status
                </Button>
              </form>
            )}
            {isAdmin(role) && (
              <form
                key={record.priority}
                onSubmit={submit((data) => ({ action: 'priority', value: data.get('priority') }))}
              >
                <Select
                  label="Priority"
                  name="priority"
                  value={record.priority}
                  options={priorities.map((priority) => [priority, priority])}
                />
                <Button type="submit" className="mt-2">
                  Save priority
                </Button>
              </form>
            )}
            {(['follow-up', 'site-visit'] as const).map((action) => {
              if (!can(action === 'follow-up' ? 'enquiries:follow-ups' : 'enquiries:site-visits'))
                return null;
              const date = action === 'follow-up' ? record.followUpDate : record.siteVisitDate;
              return (
                <form
                  key={`${action}:${date}`}
                  className="space-y-2"
                  onSubmit={submit((data) => ({
                    action,
                    date: data.get('date') ? `${data.get('date')}:00+05:30` : null,
                    ...(action === 'follow-up' ? { notes: data.get('notes') } : {}),
                  }))}
                >
                  <Field
                    label={
                      action === 'follow-up'
                        ? 'Follow-up date and time (IST)'
                        : 'Site visit date and time (IST)'
                    }
                    name="date"
                    type="datetime-local"
                    defaultValue={toInput(date)}
                  />
                  {action === 'follow-up' && (
                    <Field
                      label="Follow-up notes"
                      name="notes"
                      maxLength={1500}
                      defaultValue={record.followUpNotes ?? ''}
                    />
                  )}
                  <Button type="submit">
                    Save {action === 'follow-up' ? 'follow-up' : 'site visit'}
                  </Button>
                </form>
              );
            })}
            {can('enquiries:notes') && (
              <form
                key={record.internalNotes?.length ?? 0}
                onSubmit={submit((data) => ({ action: 'note', text: data.get('text') }))}
              >
                <label className="space-y-1 text-sm font-medium">
                  Internal note
                  <textarea name="text" rows={3} required maxLength={2000} className={control} />
                </label>
                <Button type="submit" className="mt-2">
                  Add note
                </Button>
              </form>
            )}
            <div className="flex flex-wrap items-start gap-2 sm:col-span-2">
              {canConvert && !record.convertedCustomerId && record.status !== 'Closed' && (
                <Button onClick={() => setConverting(true)}>Convert to customer</Button>
              )}
              {can('enquiries:status') && record.status !== 'Closed' && (
                <Button
                  variant="secondary"
                  onClick={() => mutation.mutate({ action: 'status', value: 'Closed' })}
                >
                  Close enquiry
                </Button>
              )}
              {isAdmin(role) && (
                <Button variant="danger" onClick={() => setArchiving(true)}>
                  Archive enquiry
                </Button>
              )}
              {archiving && (
                <div
                  role="group"
                  aria-label="Confirm archive"
                  className="flex flex-wrap items-center gap-2"
                >
                  <span className="text-sm">Archive this enquiry?</span>
                  <Button variant="danger" onClick={() => mutation.mutate({ action: 'archive' })}>
                    Confirm archive
                  </Button>
                  <Button variant="ghost" onClick={() => setArchiving(false)}>
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          </fieldset>
        </Panel>
      )}
      <Panel className="space-y-3 p-4 sm:p-6">
        <h2 className="font-bold">Activity timeline</h2>
        <ol className="space-y-2 border-l border-slate-200 pl-4 text-sm">
          {record.activityHistory?.map((activity, index) => (
            <li key={`${activity.performedAt}:${index}`} className="break-words">
              <strong>{activity.action}</strong> ·{' '}
              {activity.performedBy?.displayName ?? 'Public website'} ·{' '}
              {enquiryDate(activity.performedAt)}
              <p className="whitespace-pre-wrap text-slate-600">
                Previous {auditValue(activity.previous)} → New {auditValue(activity.next)}
              </p>
            </li>
          ))}
        </ol>
      </Panel>
      {converting && canConvert && (
        <Suspense fallback={<p>Loading customer form…</p>}>
          <CustomerEditor
            role={role}
            prefill={{
              displayName: record.fullName,
              phone: record.mobileNumber,
              email: record.email,
              shopName: record.companyName,
              shopAddress: record.location,
              cameraCount: record.numberOfCameras,
            }}
            installationChargeEditable={isAdmin(role)}
            cameraEditable
            onClose={() => setConverting(false)}
            onSave={saveCustomer}
          />
        </Suspense>
      )}
    </div>
  );
}
