import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera as CameraIcon } from 'lucide-react';
import {
  cameraApi,
  cameraDate,
  type CameraRow,
  type CameraSettings,
  type Capacity,
  type DirectoryEntry,
  type List,
  type Ticket,
} from './camera-api';

export const input =
  'field block w-full min-w-0 rounded-xl border border-slate-200 px-3 py-2.5 text-sm';
export const primary =
  'inline-flex min-h-10 items-center justify-center rounded-xl bg-[#B91C1C] px-3 py-2 text-sm font-semibold text-white hover:bg-[#991B1B] disabled:cursor-not-allowed disabled:opacity-60';
export const secondary =
  'inline-flex min-h-10 items-center justify-center rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold hover:border-[#B91C1C] disabled:cursor-not-allowed disabled:opacity-60';
export const panel = 'panel rounded-2xl border border-slate-200 bg-white p-4 sm:p-5';
const types = ['Indoor', 'Outdoor', 'PTZ', 'Dome', 'Bullet', 'Dual Lens', 'Other'];
const connections = ['Wi-Fi', '4G SIM', 'Ethernet', 'DVR', 'NVR', 'Other'];
const methods = ['RTSP', 'WebRTC', 'HLS', 'Vendor API/SDK', 'DVR/NVR', 'MediaMTX'];
const issueCategories = [
  'Camera Offline',
  'Video Not Loading',
  'Poor Video Quality',
  'Camera Disconnected',
  'Incorrect Camera View',
  'Audio Problem',
  'Network Problem',
  'Other',
];
const incidentCategories = [
  'Suspicious Activity',
  'Unauthorized Entry',
  'Camera Tampering',
  'Camera Disconnection',
  'Technical Issue',
  'Other',
];

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-sm font-medium">
      {label}
      {children}
    </label>
  );
}
export function Feedback({ error, message }: { error?: string; message?: string }) {
  return (
    <>
      {error && (
        <p role="alert" className="rounded-xl bg-red-100 p-3 text-sm text-red-950">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-xl bg-green-100 p-3 text-sm text-green-950">
          {message}
        </p>
      )}
    </>
  );
}
export function Picker({
  type,
  label,
  value,
  onChange,
  initial,
}: {
  type: 'customers' | 'employees' | 'monitoring';
  label: string;
  value: string;
  onChange: (id: string, entry?: DirectoryEntry) => void;
  initial?: string;
}) {
  const [q, setQ] = useState('');
  const search = useDebouncedValue(q.trim());
  const { data, isFetching, error } = useQuery({
    queryKey: ['camera', 'directory', type, search],
    queryFn: ({ signal }) =>
      cameraApi.get<List<DirectoryEntry>>(
        '/directory?' + new URLSearchParams({ type, q: search }),
        signal,
      ),
    placeholderData: (previous) => previous,
  });
  const items = data?.items ?? [];
  return (
    <div className="min-w-0 space-y-2">
      <Field label={'Search ' + label.toLowerCase()}>
        <input
          className={input}
          value={q}
          maxLength={100}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Name or ID"
        />
      </Field>
      <Field label={label}>
        <select
          className={input}
          value={value}
          onChange={(e) =>
            onChange(
              e.target.value,
              items.find((row) => row.id === e.target.value),
            )
          }
        >
          <option value="">None</option>
          {value && !items.some((row) => row.id === value) && (
            <option value={value}>{initial || 'Selected record'}</option>
          )}
          {items.map((row) => (
            <option key={row.id} value={row.id}>
              {[row.name, row.number, row.shop].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      </Field>
      {isFetching && <small role="status">Searching…</small>}
      {error && <small role="alert">{error.message}</small>}
    </div>
  );
}
export function CameraCapacity({ customerId }: { customerId: string }) {
  const { data, error, isPending } = useQuery({
    queryKey: ['camera', 'capacity', customerId],
    queryFn: () => cameraApi.get<Capacity>('/capacity/' + customerId),
    enabled: !!customerId,
  });
  if (!customerId) return null;
  if (error)
    return (
      <p role="alert" className="text-sm">
        {error.message}
      </p>
    );
  if (isPending || !data)
    return (
      <p role="status" className="text-sm">
        Loading camera allocation…
      </p>
    );
  return (
    <div className="rounded-xl border border-slate-200 p-3 text-sm">
      <p>
        Subscribed <b>{data.subscribed ?? 'Unavailable'}</b> · Registered <b>{data.registered}</b> ·
        Remaining <b>{data.remaining ?? '—'}</b>
      </p>
      {!!data.excess && (
        <p className="mt-2 font-semibold text-amber-700">
          Registered devices exceed subscription by {data.excess}.
        </p>
      )}
    </div>
  );
}
function useCameraSubmit() {
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  async function submit(work: () => Promise<void>, success: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
      await cache.invalidateQueries({ queryKey: ['camera'] });
      setMessage(success);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not complete the request.');
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, message, submit };
}
export function CameraEditor({ camera, onDone }: { camera?: CameraRow; onDone: () => void }) {
  const [customerId, setCustomer] = useState(camera?.customerId ?? ''),
    [employeeId, setEmployee] = useState(camera?.employeeId ?? '');
  const [address, setAddress] = useState(camera?.installationAddress ?? '');
  const request = useCameraSubmit();
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (field: string) => String(form.get(field) ?? '');
    const data = {
      assetTag: text('assetTag'),
      name: text('name'),
      brand: text('brand'),
      modelNumber: text('modelNumber'),
      kind: text('kind'),
      connection: text('connection'),
      location: text('location'),
      installationAddress: address,
      installedOn: text('installedOn') || null,
      notes: text('notes'),
      enabled: form.has('enabled'),
      customerLive: form.has('customerLive'),
      employeeLive: form.has('employeeLive'),
    };
    void request.submit(
      async () => {
        if (camera) await cameraApi.send('/' + camera.id, 'PATCH', data);
        else
          await cameraApi.send('', 'POST', {
            ...data,
            customerId: customerId || null,
            employeeId: employeeId || null,
          });
        onDone();
      },
      camera ? 'Camera saved.' : 'Camera registered.',
    );
  }
  return (
    <form className={panel + ' grid gap-4'} onSubmit={save}>
      <div className="flex items-center gap-2">
        <CameraIcon size={20} aria-hidden="true" />
        <h2 className="text-lg font-bold">
          {camera ? 'Edit ' + camera.number : 'Register camera'}
        </h2>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Camera ID">
          <input className={input} readOnly value={camera?.number ?? 'Assigned on save'} />
        </Field>
        {(
          [
            ['assetTag', 'Hardware serial or unique asset tag', camera?.assetTag, 100],
            ['name', 'Camera name', camera?.name, 120],
            ['brand', 'Brand', camera?.brand ?? 'ThinkWill', 80],
            ['modelNumber', 'Model number', camera?.modelNumber, 100],
            ['location', 'Camera location', camera?.location, 150],
          ] as const
        ).map(([key, label, value, max]) => (
          <Field key={key} label={label}>
            <input className={input} name={key} defaultValue={value} required maxLength={max} />
          </Field>
        ))}
        <Field label="Camera type">
          <select className={input} name="kind" defaultValue={camera?.kind}>
            {types.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </Field>
        <Field label="Connection">
          <select className={input} name="connection" defaultValue={camera?.connection}>
            {connections.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </Field>
        <Field label="Installation address">
          <input
            className={input}
            value={address}
            maxLength={500}
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
        <Field label="Installation date">
          <input
            className={input}
            type="date"
            name="installedOn"
            defaultValue={camera?.installedOn}
          />
        </Field>
        {!camera && (
          <>
            <Picker
              type="customers"
              label="Customer"
              value={customerId}
              onChange={(id, entry) => {
                setCustomer(id);
                setEmployee('');
                if (entry?.address) setAddress(entry.address);
              }}
            />
            {customerId && (
              <Picker
                type="employees"
                label="Assigned employee"
                value={employeeId}
                onChange={setEmployee}
              />
            )}
          </>
        )}
      </div>
      {!camera && <CameraCapacity customerId={customerId} />}
      <Field label="Internal notes">
        <textarea
          className={input}
          name="notes"
          rows={3}
          maxLength={1500}
          defaultValue={camera?.notes}
        />
      </Field>
      <div className="flex flex-wrap gap-4 text-sm">
        <label>
          <input name="enabled" type="checkbox" defaultChecked={camera?.enabled ?? true} /> Camera
          enabled
        </label>
        <label>
          <input name="customerLive" type="checkbox" defaultChecked={camera?.customerLive} />{' '}
          Customer live access
        </label>
        <label>
          <input name="employeeLive" type="checkbox" defaultChecked={camera?.employeeLive} />{' '}
          Employee monitoring access
        </label>
      </div>
      <Feedback error={request.error} message={request.message} />
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={request.busy}>
          {request.busy ? 'Saving…' : 'Save camera'}
        </button>
        <button className={secondary} type="button" disabled={request.busy} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function AssignmentEditor({ camera, onDone }: { camera: CameraRow; onDone: () => void }) {
  const [customer, setCustomer] = useState(camera.customerId ?? ''),
    [employee, setEmployee] = useState(camera.employeeId ?? '');
  const request = useCameraSubmit();
  return (
    <form
      className={panel + ' grid gap-4'}
      onSubmit={(e) => {
        e.preventDefault();
        const reassign = Boolean(
          (camera.customerId && camera.customerId !== customer) ||
          (camera.employeeId && camera.employeeId !== employee),
        );
        if (
          reassign &&
          !window.confirm('Reassign ' + camera.number + '? Previous live access will be revoked.')
        )
          return;
        void request.submit(async () => {
          await cameraApi.send('/' + camera.id + '/assignment', 'POST', {
            customerId: customer || null,
            employeeId: employee || null,
            confirmed: reassign,
          });
          onDone();
        }, 'Assignment saved.');
      }}
    >
      <h2 className="text-lg font-bold">Assign · {camera.name}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <Picker
          type="customers"
          label="Customer"
          value={customer}
          initial={camera.customerName}
          onChange={(id) => {
            setCustomer(id);
            setEmployee('');
          }}
        />
        {customer && (
          <Picker
            type="employees"
            label="Employee"
            value={employee}
            initial={camera.employeeName}
            onChange={setEmployee}
          />
        )}
      </div>
      <CameraCapacity customerId={customer} />
      <Feedback error={request.error} />
      <div className="flex gap-2">
        <button className={primary} disabled={request.busy}>
          Save assignment
        </button>
        <button type="button" className={secondary} disabled={request.busy} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function StreamingSetup({ camera, onDone }: { camera: CameraRow; onDone: () => void }) {
  const request = useCameraSubmit();
  return (
    <form
      className={panel + ' grid gap-4'}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void request.submit(async () => {
          await cameraApi.send('/' + camera.id + '/configuration', 'PATCH', {
            method: form.get('method') || null,
            disabled: form.has('disabled'),
          });
          onDone();
        }, 'Configuration plan saved.');
      }}
    >
      <h2 className="text-lg font-bold">Streaming configuration · {camera.name}</h2>
      <p className="text-sm">
        Choose the intended connection method. Connection tests and stream activation become
        available after a supported provider is connected.
      </p>
      <Field label="Integration method">
        <select className={input} name="method" defaultValue={camera.method ?? ''}>
          <option value="">Choose later</option>
          {methods.map((method) => (
            <option key={method}>{method}</option>
          ))}
        </select>
      </Field>
      <label className="text-sm">
        <input
          type="checkbox"
          name="disabled"
          defaultChecked={camera.configurationStatus === 'DISABLED'}
        />{' '}
        Disable streaming configuration
      </label>
      <p className="text-sm">
        Last health check · {cameraDate(camera.lastHealthCheck)}
        <br />
        Last successful connection · {cameraDate(camera.lastSuccessfulConnection)}
      </p>
      <Feedback error={request.error} />
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={request.busy}>
          Save configuration
        </button>
        <button className={secondary} type="button" disabled>
          Test connection
        </button>
        <button className={secondary} type="button" disabled>
          Enable streaming
        </button>
        <button className={secondary} type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function ServiceSettings({ settings }: { settings: CameraSettings }) {
  const request = useCameraSubmit();
  return (
    <form
      className={panel + ' grid gap-3'}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void request.submit(async () => {
          await cameraApi.send('/settings', 'PATCH', {
            launched: form.has('launched'),
            retentionDays: Number(form.get('retentionDays')),
          });
        }, 'Service settings saved.');
      }}
    >
      <h2 className="text-lg font-bold">Live Cam settings</h2>
      <label>
        <input type="checkbox" name="launched" defaultChecked={settings.launched} /> Open the Live
        Cam section for customers
      </label>
      <small>
        Live video requires a verified provider. Audit retention applies to new entries.
      </small>
      <Field label="Retain new camera audit entries for (days)">
        <input
          className={input}
          type="number"
          name="retentionDays"
          min={30}
          max={3650}
          step={1}
          defaultValue={settings.retentionDays ?? 365}
          required
        />
      </Field>
      <Feedback error={request.error} message={request.message} />
      <button className={primary + ' justify-self-start'} disabled={request.busy}>
        Save settings
      </button>
    </form>
  );
}
export function TicketEditor({
  camera,
  incident,
  onDone,
}: {
  camera: CameraRow;
  incident: boolean;
  onDone: () => void;
}) {
  const request = useCameraSubmit();
  return (
    <form
      className={panel + ' grid gap-3'}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        if (incident)
          form.set('occurredAt', new Date(String(form.get('occurredAt'))).toISOString());
        const file = form.get('attachment');
        if (file instanceof File && file.size === 0) form.delete('attachment');
        void request.submit(async () => {
          await cameraApi.send(
            '/' + camera.id + '/' + (incident ? 'incidents' : 'issues'),
            'POST',
            form,
          );
          onDone();
        }, 'Report submitted.');
      }}
    >
      <h2 className="text-lg font-bold">{incident ? 'New incident' : 'Report camera problem'}</h2>
      <p className="text-sm">
        {camera.number} · {camera.location}
        {camera.customerNumber ? ' · ' + camera.customerNumber : ''}
      </p>
      <Field label="Category">
        <select name="category" className={input}>
          {(incident ? incidentCategories : issueCategories).map((category) => (
            <option key={category}>{category}</option>
          ))}
        </select>
      </Field>
      {incident && (
        <>
          <Field label="Incident date and time (local)">
            <input required type="datetime-local" name="occurredAt" className={input} />
          </Field>
          <Field label="Priority">
            <select name="priority" className={input}>
              {['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </Field>
          <Field label="Action taken">
            <textarea name="actionTaken" className={input} maxLength={1000} />
          </Field>
        </>
      )}
      <Field label="Description">
        <textarea required name="description" rows={4} className={input} maxLength={1800} />
      </Field>
      <Field label="Optional image (PNG or JPEG, up to 2 MB)">
        <input type="file" name="attachment" accept="image/png,image/jpeg" className={input} />
      </Field>
      <Feedback error={request.error} />
      <div className="flex gap-2">
        <button className={primary} disabled={request.busy}>
          Submit report
        </button>
        <button className={secondary} type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function TicketReview({
  ticket,
  incident,
  onDone,
}: {
  ticket: Ticket;
  incident: boolean;
  onDone: () => void;
}) {
  const request = useCameraSubmit();
  const [employee, setEmployee] = useState(ticket.assignedEmployeeId ?? '');
  return (
    <form
      className="grid gap-3 border-t border-slate-200 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const data = {
          status: form.get('status'),
          internalNotes: form.get('internalNotes'),
          ...(!incident
            ? { assignedEmployeeId: employee || null, resolution: form.get('resolution') }
            : {}),
        };
        void request.submit(async () => {
          await cameraApi.send(
            '/' + (incident ? 'incidents' : 'issues') + '/' + ticket.id,
            'PATCH',
            data,
          );
          onDone();
        }, 'Ticket updated.');
      }}
    >
      <Field label="Status">
        <select name="status" className={input} defaultValue={ticket.status}>
          {['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </Field>
      {!incident && (
        <Picker type="employees" label="Issue owner" value={employee} onChange={setEmployee} />
      )}
      <Field label="Internal notes">
        <textarea
          className={input}
          name="internalNotes"
          maxLength={1500}
          defaultValue={ticket.internalNotes}
        />
      </Field>
      {!incident && (
        <Field label="Customer-visible resolution">
          <textarea
            className={input}
            name="resolution"
            maxLength={300}
            defaultValue={ticket.resolution}
          />
        </Field>
      )}
      <Feedback error={request.error} />
      <div className="flex gap-2">
        <button className={primary} disabled={request.busy}>
          Save review
        </button>
        <button className={secondary} type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function CustomerUpdate({
  cameraId,
  issueId,
  onDone,
}: {
  cameraId: string;
  issueId?: string;
  onDone: () => void;
}) {
  const request = useCameraSubmit();
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const message = new FormData(e.currentTarget).get('message');
        if (!window.confirm('Send this update to the camera’s current customer?')) return;
        void request.submit(async () => {
          await cameraApi.send('/' + cameraId + '/notify-customer', 'POST', { message, issueId });
          onDone();
        }, 'Customer notified.');
      }}
    >
      <Field label="In-app customer update">
        <textarea className={input} required name="message" maxLength={300} />
      </Field>
      <Feedback error={request.error} />
      <div className="flex gap-2">
        <button className={primary} disabled={request.busy}>
          Send update
        </button>
        <button className={secondary} onClick={onDone} type="button">
          Cancel
        </button>
      </div>
    </form>
  );
}
