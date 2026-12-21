import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  cameraApi,
  cameraDate,
  statusLabel,
  type Event,
  type List,
  type Ticket,
} from './camera-api';
import {
  CustomerUpdate,
  Feedback,
  Field,
  Picker,
  TicketReview,
  input,
  panel,
  primary,
  secondary,
} from './camera-forms';

export const pageSize = 24;
export function Pagination({
  page,
  total,
  setPage,
}: {
  page: number;
  total: number;
  setPage: (page: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button className={secondary} disabled={page <= 1} onClick={() => setPage(page - 1)}>
        Previous
      </button>
      <span>
        Page {page} of {Math.max(1, Math.ceil(total / pageSize))}
      </span>
      <button
        className={secondary}
        disabled={page * pageSize >= total}
        onClick={() => setPage(page + 1)}
      >
        Next
      </button>
    </div>
  );
}
export function ExportButtons({ path, disabled }: { path: string; disabled?: boolean }) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function download(format: string) {
    setBusy(true);
    setError('');
    try {
      await cameraApi.download(
        path + (path.includes('?') ? '&' : '?') + 'format=' + format,
        'VRK-cameras.' + format,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Camera report exports">
      {['csv', 'xlsx', 'pdf'].map((format) => (
        <button
          key={format}
          className={secondary}
          disabled={disabled || busy}
          onClick={() => void download(format)}
        >
          {format.toUpperCase()}
        </button>
      ))}
      <Feedback error={error} />
    </div>
  );
}

export function CameraRecords({
  kind,
  admin,
  canExport,
  defaultStatus,
}: {
  kind: 'issues' | 'incidents' | 'history';
  admin: boolean;
  canExport: boolean;
  defaultStatus?: string;
}) {
  const [filters, setFilters] = useState<Record<string, string>>(
      defaultStatus ? { status: defaultStatus } : {},
    ),
    [page, setPage] = useState(1);
  const [customer, setCustomer] = useState(''),
    [employee, setEmployee] = useState('');
  const [review, setReview] = useState(''),
    [notify, setNotify] = useState(''),
    [attachmentError, setAttachmentError] = useState('');
  const path =
    '/' +
    kind +
    '?' +
    new URLSearchParams({ ...filters, page: String(page), limit: String(pageSize) });
  const query = useQuery({
    queryKey: ['camera', 'records', path],
    queryFn: () => cameraApi.get<List<Ticket | Event>>(path),
  });
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const result = Object.fromEntries(
      [...form].filter(([, value]) => value).map(([key, value]) => [key, String(value)]),
    );
    if (customer) result.customerId = customer;
    if (employee) result.employeeId = employee;
    setFilters(result);
    setPage(1);
  }
  async function attachment(ticket: Ticket) {
    setAttachmentError('');
    try {
      await cameraApi.download('/' + kind + '/' + ticket.id + '/attachment', ticket.number);
    } catch (e) {
      setAttachmentError(e instanceof Error ? e.message : 'Attachment unavailable.');
    }
  }
  return (
    <section className="grid gap-4">
      <form className={panel + ' grid gap-3'} onSubmit={apply} aria-label="Filter camera records">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Search">
            <input
              className={input}
              name="q"
              maxLength={100}
              placeholder="Camera, ticket or event"
            />
          </Field>
          <Field label="From (IST)">
            <input className={input} name="from" type="date" />
          </Field>
          <Field label="Through (IST)">
            <input className={input} name="to" type="date" />
          </Field>
          <Field label="Sort">
            <select className={input} name="sort">
              <option value="NEWEST">Newest first</option>
              <option value="OLDEST">Oldest first</option>
              <option value="NUMBER">Reference number</option>
            </select>
          </Field>
          <Field label={kind === 'history' ? 'Access result' : 'Status'}>
            <select className={input} name="status" defaultValue={defaultStatus ?? ''}>
              <option value="">Any</option>
              {(kind === 'history'
                ? ['GRANTED', 'DENIED']
                : ['OPEN_ISSUES', 'OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']
              ).map((x) => (
                <option value={x} key={x}>
                  {statusLabel(x)}
                </option>
              ))}
            </select>
          </Field>
          {admin && (
            <Picker type="customers" label="Customer" value={customer} onChange={setCustomer} />
          )}
          {admin && kind !== 'incidents' && (
            <Picker type="employees" label="Employee" value={employee} onChange={setEmployee} />
          )}
        </div>
        <button className={primary + ' justify-self-start'}>Apply filters</button>
      </form>
      {canExport && <ExportButtons path={path} disabled={!query.data?.total} />}
      <Feedback error={query.error?.message || attachmentError} />
      {query.isPending && <p role="status">Loading camera records…</p>}
      {query.data && !query.data.items.length && (
        <p className={panel}>No matching {kind === 'history' ? 'camera events' : kind}.</p>
      )}
      <div className="grid gap-3">
        {query.data?.items.map((row) => {
          if ('_id' in row)
            return (
              <article key={row._id} className={panel}>
                <h3 className="font-bold">
                  {statusLabel(row.event)} {row.cameraNumber ? '· ' + row.cameraNumber : ''}
                </h3>
                <p className="text-sm">
                  {cameraDate(row.createdAt)} · {row.role}
                  {row.access ? ' · ' + statusLabel(row.access) : ''}
                </p>
                {row.reason && <p className="text-sm">{statusLabel(row.reason)}</p>}
                {admin && (
                  <dl className="mt-2 grid gap-1 break-all text-xs sm:grid-cols-2">
                    {row.actorId && <div>Actor ID · {row.actorId}</div>}
                    {row.customerId && <div>Customer ID · {row.customerId}</div>}
                    {row.employeeId && <div>Employee ID · {row.employeeId}</div>}
                    {row.previousCustomerId && (
                      <div>Previous customer · {row.previousCustomerId}</div>
                    )}
                    {row.previousEmployeeId && (
                      <div>Previous employee · {row.previousEmployeeId}</div>
                    )}
                    {row.endedAt && <div>Ended · {cameraDate(row.endedAt)}</div>}
                  </dl>
                )}
              </article>
            );
          return (
            <article key={row.id} className={panel + ' space-y-3'}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-bold">{row.category}</h3>
                  <p className="text-sm">
                    {row.number} · {row.cameraNumber} · {row.location}
                  </p>
                </div>
                <span className="rounded-full border border-slate-200 px-3 py-1 text-sm">
                  {statusLabel(row.status)}
                </span>
              </div>
              <p className="text-xs">
                {cameraDate(row.createdAt)}
                {row.priority ? ' · ' + statusLabel(row.priority) : ''}
              </p>
              {row.occurredAt && <p className="text-sm">Occurred · {cameraDate(row.occurredAt)}</p>}
              <p className="whitespace-pre-wrap break-words text-sm">{row.description}</p>
              {row.actionTaken && (
                <p className="whitespace-pre-wrap break-words text-sm">
                  Action taken · {row.actionTaken}
                </p>
              )}
              {row.resolution && (
                <p className="whitespace-pre-wrap break-words text-sm">
                  Resolution · {row.resolution}
                </p>
              )}
              {admin && row.internalNotes && (
                <p className="whitespace-pre-wrap break-words text-sm">
                  Internal notes · {row.internalNotes}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {row.hasAttachment && (
                  <button className={secondary} onClick={() => void attachment(row)}>
                    Download image
                  </button>
                )}
                {admin && (
                  <button className={secondary} onClick={() => setReview(row.id)}>
                    Review
                  </button>
                )}
                {admin && kind === 'issues' && row.resolution && (
                  <button className={secondary} onClick={() => setNotify(row.id)}>
                    Notify customer
                  </button>
                )}
              </div>
              {review === row.id && (
                <TicketReview
                  ticket={row}
                  incident={kind === 'incidents'}
                  onDone={() => setReview('')}
                />
              )}
              {notify === row.id && (
                <CustomerUpdate
                  cameraId={row.cameraId}
                  issueId={row.id}
                  onDone={() => setNotify('')}
                />
              )}
            </article>
          );
        })}
      </div>
      {!!query.data?.total && <Pagination page={page} total={query.data.total} setPage={setPage} />}
    </section>
  );
}
