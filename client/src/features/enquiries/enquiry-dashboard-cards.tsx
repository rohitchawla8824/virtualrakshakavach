import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getCurrentUser } from '@/features/auth/auth-api';
import { enquiryApi, enquiryKey, enquiryViews } from './enquiries-api';

export function EnquiryDashboardCards({ role }: { role: 'ADMIN' | 'EMPLOYEE' }) {
  const auth = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const allowed = role === 'ADMIN' || auth.data?.permissions?.includes('enquiries:view') === true;
  const stats = useQuery({
    queryKey: [...enquiryKey, 'stats'],
    queryFn: ({ signal }) => enquiryApi.stats(signal),
    enabled: allowed,
    retry: false,
    gcTime: 0,
    refetchInterval: 5000,
  });
  if (!allowed || !stats.isSuccess) return null;
  return (
    <section aria-label="Enquiry statistics" className="my-4 grid grid-cols-2 gap-3 md:grid-cols-4">
      {enquiryViews.map(([key, label]) => (
        <Link
          key={key}
          to={`${role === 'ADMIN' ? '/admin/enquiries' : '/employee/enquiries'}?view=${key}`}
          className="panel rounded-xl border border-slate-200 bg-white p-3 hover:border-red-500"
        >
          <span className="block text-xs font-medium">{label}</span>
          <strong className="mt-1 block text-2xl">{stats.data[key] ?? 0}</strong>
        </Link>
      ))}
    </section>
  );
}
