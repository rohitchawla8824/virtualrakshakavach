import { Link } from 'react-router-dom';
import { Button, Panel } from '@/components/ui/primitives';
import { enquiryDate } from './enquiries-api';
import type { useEnquiryNotices } from './use-enquiry-notices';

export function EnquiryNotificationPanel({
  base,
  feed,
  sound,
  toggleSound,
}: {
  base: string;
  feed: ReturnType<typeof useEnquiryNotices>['feed'];
  sound: boolean;
  toggleSound: () => void;
}) {
  if (!feed.isSuccess) return null;
  return (
    <Panel className="mb-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Enquiry notifications</h2>
        <Button variant="secondary" aria-pressed={sound} onClick={toggleSound}>
          {sound ? 'Mute enquiry sound' : 'Enable enquiry sound'}
        </Button>
      </div>
      {feed.data.items
        .filter((item) => !item.readAt)
        .slice(0, 6)
        .map((item) => (
          <Link
            key={item._id}
            className="mt-2 block rounded-lg border border-slate-200 p-3 text-sm hover:underline"
            to={`${base}/${item.enquiryId}`}
          >
            <strong>{item.kind}</strong> · {item.enquiryId} · {enquiryDate(item.dueAt)}
          </Link>
        ))}
      {!feed.data.unread && (
        <p className="mt-2 text-sm text-slate-500">No unread enquiry notifications.</p>
      )}
    </Panel>
  );
}
