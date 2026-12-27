import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Cctv, Maximize, Plus, RefreshCw } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { CameraStreamSetup } from './camera-stream-setup';
import { AdminCameraTrial, CustomerCameraTrial } from './camera-trial';
import { BackButton } from '@/components/ui/back-button';
import { getCurrentUser, type AccountRole } from '@/features/auth/auth-api';
import {
  cameraApi,
  cameraDate,
  statusLabel,
  type CameraList,
  type CameraRow,
  type CameraSettings,
  type DirectoryEntry,
  type List,
} from './camera-api';
import {
  AssignmentEditor,
  CameraCapacity,
  CameraEditor,
  CustomerUpdate,
  Feedback,
  Field,
  Picker,
  ServiceSettings,
  TicketEditor,
  input,
  panel,
  primary,
  secondary,
} from './camera-forms';
import { CameraRecords, ExportButtons, Pagination, pageSize } from './camera-records';

const adminTabs = [
  ['dashboard', 'Camera Dashboard'],
  ['inventory', 'All Cameras'],
  ['register', 'Add Camera'],
  ['customers', 'Customer Cameras'],
  ['employees', 'Employee Assignment'],
  ['monitor', 'Live Monitoring'],
  ['issues', 'Camera Issues'],
  ['incidents', 'Incident Reports'],
  ['history', 'Access History'],
  ['reports', 'Camera Reports'],
  ['settings', 'Service Settings'],
  ['trial', 'Live Cam Trial'],
];
const employeeTabs = [
  ['inventory', 'Assigned Cameras', 'cameras:view'],
  ['customers', 'Customer-wise Cameras', 'cameras:view'],
  ['monitor', 'Live Camera Grid', 'cameras:monitor'],
  ['issues', 'Camera Issues', 'cameras:report-issue'],
  ['incidents', 'Incident Reports', 'cameras:incidents'],
  ['history', 'Monitoring History', 'cameras:history'],
  ['reports', 'Camera Reports', 'cameras:reports'],
];
const customerTabs = [
  ['inventory', 'My Cameras'],
  ['issues', 'My Camera Issues'],
];
const dashboardCards = [
  ['total', 'Total cameras', 'inventory', ''],
  ['assigned', 'Assigned cameras', 'inventory', 'ASSIGNED'],
  ['unassigned', 'Unassigned cameras', 'inventory', 'UNASSIGNED'],
  ['online', 'Online cameras', 'inventory', 'ONLINE'],
  ['offline', 'Offline cameras', 'inventory', 'OFFLINE'],
  ['unknown', 'Unknown status', 'inventory', 'UNKNOWN'],
  ['disabled', 'Disabled cameras', 'inventory', 'DISABLED'],
  ['staff', 'Monitoring employees', 'staff', ''],
  ['issues', 'Open camera issues', 'issues', 'OPEN_ISSUES'],
  ['unconfigured', 'Awaiting configuration', 'inventory', 'UNCONFIGURED'],
];
const layoutClasses: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4',
};
type CameraAction = 'edit' | 'assign' | 'settings' | 'issue' | 'incident' | 'notify';
const locationFor = (role: AccountRole) =>
  role === 'ADMIN'
    ? '/admin/cameras'
    : role === 'EMPLOYEE'
      ? '/employee/cameras'
      : '/portal/live-cam';

function CameraDashboard() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['camera', 'summary'],
    queryFn: () => cameraApi.get<Record<string, number>>('/summary'),
  });
  if (isPending) return <p role="status">Loading camera dashboard…</p>;
  if (error || !data)
    return (
      <div className={panel}>
        <Feedback error={error?.message} />
        <button className={secondary} onClick={() => void refetch()}>
          Retry
        </button>
      </div>
    );
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {dashboardCards.map(([key, title, tab, status]) => (
        <Link
          key={key}
          className={panel + ' grid content-between gap-3 hover:border-[#B91C1C]'}
          to={'/admin/cameras?' + new URLSearchParams({ tab, ...(status ? { status } : {}) })}
        >
          <span className="text-sm font-semibold">{title}</span>
          <span className="text-3xl font-bold tabular-nums">{data[key] ?? 0}</span>
        </Link>
      ))}
    </div>
  );
}
function MonitoringStaff() {
  const [q, setQ] = useState('');
  const search = useDebouncedValue(q.trim());
  const staff = useQuery({
    queryKey: ['camera', 'monitoring-staff', search],
    queryFn: ({ signal }) =>
      cameraApi.get<List<DirectoryEntry>>(
        '/directory?' + new URLSearchParams({ type: 'monitoring', q: search }),
        signal,
      ),
  });
  return (
    <section className={panel + ' grid gap-4'}>
      <h2 className="font-bold">Employees with monitoring permission</h2>
      <Field label="Search employees">
        <input value={q} maxLength={100} className={input} onChange={(e) => setQ(e.target.value)} />
      </Field>
      <Feedback error={staff.error?.message} />
      {staff.isPending ? (
        <p role="status">Loading employees…</p>
      ) : staff.data?.items.length ? (
        <ul className="grid gap-2">
          {staff.data.items.map((row) => (
            <li key={row.id}>
              <Link
                className={secondary}
                to={
                  '/admin/cameras?' + new URLSearchParams({ tab: 'employees', employeeId: row.id })
                }
              >
                {row.name} · {row.number ?? 'Employee'}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>No employees match.</p>
      )}
      <Link className={secondary + ' justify-self-start'} to="/admin/employees">
        Manage employee permissions
      </Link>
    </section>
  );
}

export function CameraWorkspace({ role }: { role: AccountRole }) {
  return role === 'CUSTOMER' ? <CustomerCameraTrial /> : <StaffCameraWorkspace role={role} />;
}

function StaffCameraWorkspace({ role }: { role: AccountRole }) {
  const [params, setParams] = useSearchParams();
  const user = useQuery({
    queryKey: ['current-user'],
    queryFn: getCurrentUser,
    enabled: role === 'EMPLOYEE',
  });
  const permissions = user.data?.permissions ?? [];
  const can = (key: string) =>
    role === 'ADMIN' || (role === 'EMPLOYEE' && permissions.includes(key));
  const tabs =
    role === 'ADMIN'
      ? adminTabs
      : role === 'CUSTOMER'
        ? customerTabs
        : employeeTabs.filter(
            ([key, , grant]) =>
              can(grant) && (!['monitor', 'reports'].includes(key) || can('cameras:view')),
          );
  const requested = params.get('tab');
  const tab = tabs.some(([key]) => key === requested) ? requested : tabs[0]?.[0];
  const active = role === 'ADMIN' && requested === 'staff' ? 'staff' : tab;
  const settings = useQuery({
    queryKey: ['camera', 'settings'],
    queryFn: () => cameraApi.get<CameraSettings>('/settings'),
  });
  return (
    <section className="grid min-w-0 gap-5" aria-label="Camera workspace">
      <header className="flex flex-wrap items-center gap-3">
        <BackButton
          fallbackTo={role === 'ADMIN' ? '/admin' : role === 'EMPLOYEE' ? '/employee' : '/portal'}
        />
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-[#B91C1C]">
            Virtual Raksha Kavach
          </p>
          <h1 className="text-2xl font-bold sm:text-3xl">
            {role === 'ADMIN'
              ? 'Camera Management'
              : role === 'EMPLOYEE'
                ? 'Live Monitoring'
                : 'Live Cam'}
          </h1>
        </div>
      </header>

      <nav className="flex flex-wrap gap-2" aria-label="Camera sections">
        {tabs.map(([key, label]) => (
          <Link
            key={key}
            to={locationFor(role) + '?tab=' + key}
            aria-current={active === key ? 'page' : undefined}
            className={active === key ? primary : secondary}
          >
            {label}
          </Link>
        ))}
      </nav>
      <Feedback error={settings.error?.message || user.error?.message} />
      {role === 'EMPLOYEE' && user.isPending && <p role="status">Loading camera permissions…</p>}
      {!active && role === 'EMPLOYEE' && !user.isPending && (
        <p className={panel}>Your account has no camera permissions. Contact an administrator.</p>
      )}
      {active === 'dashboard' && <CameraDashboard />}
      {role === 'ADMIN' && active === 'trial' && <AdminCameraTrial />}
      {active === 'staff' && <MonitoringStaff />}
      {active === 'register' && <CameraEditor onDone={() => setParams({ tab: 'inventory' })} />}
      {active === 'settings' && settings.data && <ServiceSettings settings={settings.data} />}
      {(active === 'issues' || active === 'incidents' || active === 'history') && (
        <CameraRecords
          key={active + params.get('status')}
          kind={active}
          admin={role === 'ADMIN'}
          canExport={can('cameras:reports')}
          defaultStatus={params.get('status') ?? undefined}
        />
      )}
      {active && ['inventory', 'customers', 'employees', 'monitor', 'reports'].includes(active) && (
        <CameraInventory
          key={active + params.toString()}
          role={role}
          permissions={permissions}
          section={active}
          initialStatus={params.get('status') ?? ''}
          initialEmployee={params.get('employeeId') ?? ''}
        />
      )}
    </section>
  );
}

function CameraInventory({
  role,
  permissions,
  section,
  initialStatus,
  initialEmployee,
}: {
  role: AccountRole;
  permissions: string[];
  section: string;
  initialStatus: string;
  initialEmployee: string;
}) {
  const admin = role === 'ADMIN';
  const has = (grant: string) => admin || (role === 'EMPLOYEE' && permissions.includes(grant));
  const [filters, setFilters] = useState<Record<string, string>>(() => ({
    ...(initialStatus ? { status: initialStatus } : {}),
    ...(section === 'customers' ? { sort: 'CUSTOMER' } : {}),
    ...(initialEmployee ? { employeeId: initialEmployee } : {}),
  }));
  const [customer, setCustomer] = useState(''),
    [employee, setEmployee] = useState(initialEmployee);
  const [layout, setLayout] = useState(2),
    [page, setPage] = useState(1);
  const [action, setAction] = useState<{ type: CameraAction; camera: CameraRow } | null>(null);
  const [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const cache = useQueryClient();
  const monitor = role === 'CUSTOMER' || section === 'monitor';
  const limit = monitor ? layout * layout : pageSize;
  const path = '?' + new URLSearchParams({ ...filters, page: String(page), limit: String(limit) });
  const query = useQuery({
    queryKey: ['camera', 'inventory', path],
    queryFn: () => cameraApi.get<CameraList>(path),
  });
  const publicTotals = useQuery({
    queryKey: ['camera', 'customer-totals'],
    queryFn: () => cameraApi.get<CameraList>('?limit=1'),
    enabled: role === 'CUSTOMER',
  });
  const focus = useRef<HTMLDivElement>(null);
  function choose(type: CameraAction, camera: CameraRow) {
    setAction({ type, camera });
    requestAnimationFrame(() => focus.current?.scrollIntoView({ block: 'nearest' }));
  }
  function done() {
    setAction(null);
  }
  async function remove(camera: CameraRow) {
    if (
      !window.confirm(
        'Remove ' + camera.number + '? Camera access will be revoked and its history kept.',
      )
    )
      return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await cameraApi.send('/' + camera.id, 'DELETE');
      await cache.invalidateQueries({ queryKey: ['camera'] });
      setMessage(camera.number + ' removed.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Removal failed.');
    } finally {
      setBusy(false);
    }
  }
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const values = Object.fromEntries(
      [...form].filter(([, value]) => value).map(([key, value]) => [key, String(value)]),
    );
    if (customer) values.customerId = customer;
    if (employee) values.employeeId = employee;
    setFilters(values);
    setPage(1);
  }
  const records = query.data?.items ?? [];
  const groups =
    section === 'customers'
      ? [...new Set(records.map((camera) => camera.customerId))].map((customerId) => ({
          id: customerId,
          items: records.filter((camera) => camera.customerId === customerId),
        }))
      : [{ id: null, items: records }];
  return (
    <section className="grid min-w-0 gap-4">
      {role === 'CUSTOMER' && publicTotals.data && (
        <div className={panel + ' flex flex-wrap gap-x-8 gap-y-2 text-sm'}>
          <span>
            Total assigned cameras <b>{publicTotals.data.total}</b>
          </span>
          <span>
            Available cameras <b>0</b>
          </span>
        </div>
      )}
      <form className={panel + ' grid gap-3'} onSubmit={apply} aria-label="Camera filters">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Search cameras">
            <input
              className={input}
              name="q"
              maxLength={100}
              placeholder={
                role === 'CUSTOMER' ? 'Camera ID, name or location' : 'Camera, location or customer'
              }
            />
          </Field>
          {(role !== 'EMPLOYEE' || has('cameras:status')) && (
            <Field label="Camera status">
              <select className={input} name="status" defaultValue={initialStatus}>
                <option value="">Any</option>
                {[
                  'ONLINE',
                  'OFFLINE',
                  'UNKNOWN',
                  'DISABLED',
                  'UNCONFIGURED',
                  ...(admin ? ['ASSIGNED', 'UNASSIGNED'] : []),
                ].map((x) => (
                  <option key={x} value={x}>
                    {statusLabel(x)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Sort">
            <select
              className={input}
              name="sort"
              defaultValue={section === 'customers' ? 'CUSTOMER' : 'NEWEST'}
            >
              <option value="NEWEST">Newest first</option>
              <option value="OLDEST">Oldest first</option>
              <option value="NUMBER">Camera ID</option>
              <option value="CUSTOMER">Customer group</option>
            </select>
          </Field>
          {monitor && (
            <Field label="Camera layout">
              <select
                className={input}
                value={layout}
                onChange={(e) => {
                  setLayout(Number(e.target.value));
                  setPage(1);
                }}
              >
                <option value="1">Single camera</option>
                <option value="2">2 × 2 grid</option>
                <option value="3">3 × 3 grid</option>
                <option value="4">4 × 4 grid</option>
              </select>
            </Field>
          )}
          {section === 'reports' && (
            <>
              <Field label="From (IST)">
                <input className={input} type="date" name="from" />
              </Field>
              <Field label="Through (IST)">
                <input className={input} type="date" name="to" />
              </Field>
            </>
          )}
          {admin && (
            <>
              <Picker type="customers" label="Customer" value={customer} onChange={setCustomer} />
              <Picker type="employees" label="Employee" value={employee} onChange={setEmployee} />
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={primary}>Apply filters</button>
          <button
            className={secondary + ' gap-2'}
            type="button"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw size={15} aria-hidden="true" />
            Refresh status
          </button>
          {admin && (
            <Link className={secondary + ' gap-2'} to="/admin/cameras?tab=register">
              <Plus size={16} aria-hidden="true" />
              Add camera
            </Link>
          )}
        </div>
      </form>
      {admin && section === 'customers' && <CameraCapacity customerId={filters.customerId ?? ''} />}
      {section === 'reports' && has('cameras:reports') && (
        <ExportButtons path={path} disabled={!query.data?.total} />
      )}
      <Feedback error={error || query.error?.message} message={message} />
      <div ref={focus} className="scroll-mt-32">
        {action?.type === 'edit' && (
          <CameraEditor key={action.camera.id} camera={action.camera} onDone={done} />
        )}
        {action?.type === 'assign' && (
          <AssignmentEditor key={action.camera.id} camera={action.camera} onDone={done} />
        )}
        {action?.type === 'settings' && (
          <CameraStreamSetup key={action.camera.id} camera={action.camera} onDone={done} />
        )}
        {(action?.type === 'issue' || action?.type === 'incident') && (
          <TicketEditor
            key={action.type + action.camera.id}
            camera={action.camera}
            incident={action.type === 'incident'}
            onDone={() => {
              setAction(null);
              setMessage(
                'Report submitted. Open the camera issues or incidents section to follow its status.',
              );
            }}
          />
        )}
        {action?.type === 'notify' && (
          <div className={panel}>
            <CustomerUpdate cameraId={action.camera.id} onDone={done} />
          </div>
        )}
      </div>
      {query.isPending && <p role="status">Loading cameras…</p>}
      {query.data && !records.length && (
        <div className={panel}>
          <h2 className="font-bold">
            {role === 'CUSTOMER' && publicTotals.data?.total === 0
              ? 'No Cameras Assigned'
              : 'No matching cameras'}
          </h2>
          {role === 'CUSTOMER' && publicTotals.data?.total === 0 && (
            <p>Please contact Virtual Raksha Kavach support.</p>
          )}
        </div>
      )}
      {groups.map(
        (group) =>
          group.items.length > 0 && (
            <div key={group.id ?? 'all'} className="grid gap-2">
              {section === 'customers' && (
                <h2 className="font-bold">
                  {[group.items[0].customerName, group.items[0].customerNumber]
                    .filter(Boolean)
                    .join(' · ') || 'Unassigned cameras'}
                </h2>
              )}
              <div
                className={
                  'grid min-w-0 gap-4 ' +
                  (monitor ? layoutClasses[layout] : 'sm:grid-cols-2 xl:grid-cols-3')
                }
              >
                {group.items.map((camera) => (
                  <CameraTile
                    key={camera.id}
                    camera={camera}
                    monitor={monitor}
                    admin={admin}
                    reportIssue={role === 'CUSTOMER' || has('cameras:report-issue')}
                    reportIncident={has('cameras:incidents')}
                    notify={has('cameras:notify')}
                    busy={busy}
                    choose={choose}
                    remove={() => void remove(camera)}
                    serviceLaunched={query.data?.launched === true}
                  />
                ))}
              </div>
            </div>
          ),
      )}
      {query.data &&
        query.data.total > 0 &&
        (monitor ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <button className={secondary} disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous cameras
            </button>
            <span>
              Page {page} of {Math.ceil(query.data.total / limit)}
            </span>
            <button
              className={secondary}
              disabled={page * limit >= query.data.total}
              onClick={() => setPage(page + 1)}
            >
              Next cameras
            </button>
          </div>
        ) : (
          <Pagination page={page} total={query.data.total} setPage={setPage} />
        ))}
    </section>
  );
}

function CameraTile({
  camera,
  monitor,
  admin,
  reportIssue,
  reportIncident,
  notify,
  busy,
  choose,
  remove,
  serviceLaunched,
}: {
  camera: CameraRow;
  monitor: boolean;
  admin: boolean;
  reportIssue: boolean;
  reportIncident: boolean;
  notify: boolean;
  busy: boolean;
  choose: (action: CameraAction, camera: CameraRow) => void;
  remove: () => void;
  serviceLaunched: boolean;
}) {
  const fullscreen = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const condition = !serviceLaunched
    ? 'Service not launched'
    : !camera.liveAccess || camera.configurationStatus === 'DISABLED'
      ? 'Live Access Disabled'
      : camera.health === 'OFFLINE'
        ? 'Camera Offline'
        : 'Camera Setup in Progress';
  const hint =
    condition === 'Live Access Disabled'
      ? 'Please contact support for assistance.'
      : condition === 'Camera Offline'
        ? 'The camera is currently unavailable.'
        : condition === 'Camera Setup in Progress'
          ? 'Your camera connection is being configured.'
          : 'This service has not started yet.';
  async function toggleFullscreen() {
    setError('');
    try {
      if (document.fullscreenElement === fullscreen.current) await document.exitFullscreen();
      else if (fullscreen.current?.requestFullscreen) await fullscreen.current.requestFullscreen();
      else setError('Full screen is unavailable on this device.');
    } catch {
      setError('Full screen is unavailable in this browser.');
    }
  }
  return (
    <article className={panel + ' flex min-w-0 flex-col gap-3 break-words'}>
      <header>
        <div className="flex flex-wrap justify-between gap-1 text-xs">
          <span>{camera.number}</span>
          {camera.health && (
            <span className="rounded-full border border-slate-300 px-2 py-0.5">
              {statusLabel(camera.health)}
            </span>
          )}
        </div>
        <h3 className="mt-1 text-lg font-bold">{camera.name}</h3>
        <p className="text-sm">{camera.location}</p>
        <p className="text-xs">
          {[camera.customerName, camera.customerNumber, camera.shopName]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {admin && (
          <p className="mt-1 text-xs">
            {camera.employeeName ?? 'No monitoring employee'} ·{' '}
            {statusLabel(camera.configurationStatus)} · {camera.enabled ? 'Enabled' : 'Disabled'}
          </p>
        )}
      </header>
      {monitor && (
        <div
          ref={fullscreen}
          className="grid min-h-44 place-items-center rounded-xl bg-[#0A0A0A] p-4 text-center text-white"
        >
          <div className="grid justify-items-center gap-2">
            <Cctv className="text-red-300" size={32} aria-hidden="true" />
            <b>{condition}</b>
            <span className="text-xs text-neutral-300">{hint}</span>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                className={primary}
                type="button"
                disabled
                aria-describedby={'stream-state-' + camera.id}
              >
                Watch live
              </button>
              <button
                className={secondary + ' gap-2'}
                type="button"
                onClick={() => void toggleFullscreen()}
              >
                <Maximize size={14} aria-hidden="true" />
                Full screen
              </button>
            </div>
            <span id={'stream-state-' + camera.id} className="sr-only">
              {condition}
            </span>
            <Feedback error={error} />
          </div>
        </div>
      )}
      {!!camera.lastHealthCheck && (
        <p className="text-xs">Checked {cameraDate(camera.lastHealthCheck)}</p>
      )}
      <div className="mt-auto flex flex-wrap gap-2">
        {admin && (
          <>
            <button className={secondary} onClick={() => choose('edit', camera)}>
              Edit
            </button>
            <button className={secondary} onClick={() => choose('assign', camera)}>
              Assign
            </button>
            <button className={secondary} onClick={() => choose('settings', camera)}>
              Stream URL settings
            </button>
            <button className={secondary} disabled={busy} onClick={remove}>
              Remove
            </button>
          </>
        )}
        {camera.customerId && reportIssue && (
          <button className={secondary} onClick={() => choose('issue', camera)}>
            Report problem
          </button>
        )}
        {camera.customerId && reportIncident && (
          <button className={secondary} onClick={() => choose('incident', camera)}>
            Report incident
          </button>
        )}
        {camera.customerId && notify && (
          <button className={secondary} onClick={() => choose('notify', camera)}>
            Customer update
          </button>
        )}
      </div>
    </article>
  );
}
