import { notificationTabs } from './notification-controls';
import { useState, type FormEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { authenticatedApiRequest, getCurrentUser } from '@/features/auth/auth-api';
import { Button, EmptyState, Panel, Skeleton } from '@/components/ui/primitives';

type Role = 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER';
type Item = {
  id: string;
  title?: string;
  message?: string;
  type: string;
  senderName?: string;
  senderRole?: string;
  receiverName?: string;
  receiverRole?: string;
  userId: string;
  status: string;
  createdAt: string;
};
type NotificationHistory = { items: Item[]; total: number; unread: number };
export const notificationHistory = (params = '', signal?: AbortSignal) =>
  authenticatedApiRequest<NotificationHistory>('/notifications/management?' + params, { signal });

export function NotificationsPage({ role }: { role: Role }) {
  const admin = role === 'ADMIN';
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const multiple = admin || user.data?.permissions?.includes('notifications:bulk') === true;
  const reminder=admin?new URLSearchParams(location.search).get('remind'):null;
  const [tab, setTab] = useState('inbox'),
    [page, setPage] = useState(1),
    [target, setTarget] = useState<'CUSTOMER' | 'EMPLOYEE'>('CUSTOMER');
  const [filter, setFilter] = useState(''),
    [receiver, setReceiver] = useState(''),
    [ids, setIds] = useState<string[]>(reminder?[reminder]:[]);
  const [all, setAll] = useState(false),
    [open, setOpen] = useState(''),
    [title, setTitle] = useState(reminder?'Payment reminder':''),
    [message, setMessage] = useState(reminder?'Please review your outstanding balance in the customer portal.':'');
  const [notice, setNotice] = useState(''),
    [failure, setFailure] = useState('');
  const cache = useQueryClient();
  const params = new URLSearchParams({
    tab,
    page: String(page),
    ...(tab !== 'inbox' && admin ? { role: filter, receiver } : {}),
  }).toString();
  const history = useQuery({
    queryKey: ['managed-notifications', params],
    queryFn: ({ signal }) => notificationHistory(params, signal),
    refetchInterval: 30000,
  });
  const recipients = useQuery({
    queryKey: ['notification-recipients', target],
    queryFn: () =>
      authenticatedApiRequest<{ items: { id: string; name: string }[] }>(
        '/notifications/management/recipients?role=' + target,
      ),
    enabled: role !== 'CUSTOMER',
  });
  const refresh = () => void cache.invalidateQueries({ queryKey: ['managed-notifications'] });
  const send = useMutation({
    mutationFn: () =>
      authenticatedApiRequest<{ count: number }>('/notifications/management/send', {
        method: 'POST',
        body: JSON.stringify({ role: target, all, ids: all ? [] : ids, title, message }),
      }),
    onSuccess: ({ count }) => {
      setNotice('Delivered to ' + count + ' recipient(s).');
      setTitle('');
      setMessage('');
      setIds([]);
      setAll(false);
      refresh();
    },
    onError: (e) => setFailure(e.message),
  });
  const mark = useMutation({
    mutationFn: ({ id, read }: { id: string; read: boolean }) =>
      authenticatedApiRequest('/notifications/management/' + id, {
        method: 'PATCH',
        body: JSON.stringify({ read }),
      }),
    onMutate: async ({ id, read }) => {
      setFailure('');
      const filter = { queryKey: ['managed-notifications'] };
      await cache.cancelQueries(filter);
      const previous = cache.getQueriesData<NotificationHistory>(filter);
      const updates = previous.flatMap(([key, data]) => {
        if (!data) return [];
        const optimistic = cache.setQueryData<NotificationHistory>(key, {
          ...data,
          items: data.items.map((item) =>
            item.id === id ? { ...item, status: read ? 'READ' : 'SENT' } : item,
          ),
          unread: Math.max(0, data.unread + (read ? -1 : 1)),
        });
        return [{ key, data, optimistic }];
      });
      return updates;
    },
    onError: (error, _variables, updates) => {
      for (const { key, data, optimistic } of updates ?? []) {
        cache.setQueryData<NotificationHistory>(key, (current) =>
          current === optimistic && current ? data : current,
        );
      }
      setFailure(error.message);
    },
    onSettled: refresh,
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    setFailure('');
    send.mutate();
  }
  const field = 'block w-full rounded-lg border border-slate-300 bg-transparent p-2';
  return (
    <section className="space-y-5">
      <h1 className="text-2xl font-bold">{admin ? 'Notification Management' : 'Notifications'}</h1>
      {role !== 'CUSTOMER' && (
        <Panel className="p-4">
          <form onSubmit={submit} className="grid gap-3">
            <h2 className="font-semibold">Send notification</h2>
            {admin && (
              <label>
                Recipient role
                <select
                  className={field}
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value as typeof target);
                    setIds([]);
                    setAll(false);
                  }}
                >
                  <option value="CUSTOMER">Customers</option>
                  <option value="EMPLOYEE">Employees</option>
                </select>
              </label>
            )}
            {admin && (
              <label>
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />{' '}
                Send to all eligible {target.toLowerCase()}s
              </label>
            )}
            {!all && (
              <label>
                Recipients
                <select
                  multiple={multiple}
                  required
                  className={field}
                  value={multiple ? ids : (ids[0] ?? '')}
                  onChange={(e) => setIds(Array.from(e.target.selectedOptions, (o) => o.value))}
                >
                  {!multiple && <option value="">Choose a customer</option>}
                  {recipients.data?.items.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {recipients.isError && <p role="alert">{recipients.error.message}</p>}
            <label>
              Title
              <input
                className={field}
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              Message
              <textarea
                className={field}
                required
                maxLength={300}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>
            <Button disabled={send.isPending}>
              {send.isPending ? 'Sending…' : 'Send notification'}
            </Button>
          </form>
        </Panel>
      )}
      {notice && <p role="status">{notice}</p>}
      {failure && <p role="alert">{failure}</p>}
      <div className="flex flex-wrap gap-2">
        {notificationTabs(role).map((t) => (
          <Button
            key={t}
            variant={t === tab ? 'primary' : 'secondary'}
            onClick={() => {
              setTab(t);
              setPage(1);
              setOpen('');
            }}
          >
            {t === 'inbox'
              ? 'Inbox (' + (history.data?.unread ?? 0) + ' unread)'
              : t === 'sent'
                ? 'Sent'
                : 'All records'}
          </Button>
        ))}
      </div>
      {admin && tab !== 'inbox' && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label>
            Recipient role
            <select
              className={field}
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setReceiver('');
                setPage(1);
              }}
            >
              <option value="">All roles</option>
              <option value="EMPLOYEE">Employee</option>
              <option value="CUSTOMER">Customer</option>
            </select>
          </label>
          <label>
            Recipient
            <select
              className={field}
              value={receiver}
              onChange={(e) => {
                setReceiver(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All recipients on this page</option>
              {[
                ...new Map(
                  history.data?.items
                    .filter((x) => x.receiverName)
                    .map((x) => [x.userId, x.receiverName]),
                ).entries(),
                ...(receiver && !history.data?.items.some((x) => x.userId === receiver)
                  ? [[receiver, 'Selected recipient']]
                  : []),
              ].map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {history.isPending ? (
        <div aria-label="Loading notifications" role="status" className="space-y-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      ) : history.isLoadingError ? (
        <p role="alert">{history.error.message}</p>
      ) : !history.data.items.length ? (
        <EmptyState
          title={tab === 'inbox' ? 'Your inbox is empty' : 'No notifications match'}
          description={
            tab === 'inbox'
              ? 'Account updates and reminders will appear here.'
              : 'Try a different recipient or tab.'
          }
        />
      ) : (
        history.data.items.map((i) => (
          <Panel key={i.id} className="space-y-2 break-words p-4">
            <button
              className={`text-left font-semibold ${role === 'CUSTOMER' ? 'customer-notification-title' : 'text-cyan-600'}`}
              aria-expanded={open === i.id}
              onClick={() => {
                setOpen(open === i.id ? '' : i.id);
                if (open !== i.id && tab === 'inbox' && i.status === 'SENT' && !mark.isPending) {
                  mark.mutate({ id: i.id, read: true });
                }
              }}
            >
              {i.title ?? i.type.replaceAll('_', ' ')}
            </button>
            <p className="text-sm">
              {i.senderName ?? 'System'} {i.senderRole && '· ' + i.senderRole}{' '}
              {tab !== 'inbox' && i.receiverName && '→ ' + i.receiverName} ·{' '}
              {new Date(i.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} ·{' '}
              {i.status === 'READ'
                ? 'Read'
                : i.status === 'SENT'
                  ? tab === 'inbox'
                    ? 'Unread'
                    : 'Delivered · Unread'
                  : i.status}
            </p>
            {open === i.id && (
              <>
                <p className="whitespace-pre-wrap">{i.message}</p>
                {tab === 'inbox' && i.status === 'READ' && (
                  <Button
                    variant="secondary"
                    disabled={mark.isPending}
                    onClick={() => {
                      setOpen('');
                      mark.mutate({ id: i.id, read: false });
                    }}
                  >
                    Mark unread
                  </Button>
                )}
              </>
            )}
          </Panel>
        ))
      )}
      <div className="flex gap-2">
        <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <Button
          variant="secondary"
          disabled={page * 30 >= (history.data?.total ?? 0)}
          onClick={() => setPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </section>
  );
}
