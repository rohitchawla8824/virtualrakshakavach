import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { Button, Skeleton } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { getCurrentUser, signOut, type AccountRole } from './auth-api';

const rolePaths: Record<AccountRole, string> = {
  ADMIN: '/admin',
  EMPLOYEE: '/employee',
  CUSTOMER: '/portal',
};

function AdminRouteLogout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { show, view } = useToasts();

  async function logout() {
    try {
      await signOut();
      queryClient.clear();
      navigate('/login', { replace: true });
    } catch (error) {
      show(
        error instanceof Error ? error.message : 'Could not sign out. Please try again.',
        'error',
      );
    }
  }

  return (
    <header className="sticky top-0 z-30 flex justify-end border-b border-slate-200 bg-white/95 px-4 py-2 backdrop-blur sm:px-7">
      <Button variant="ghost" aria-label="Logout" onClick={() => void logout()}>
        <LogOut size={16} /> Logout
      </Button>
      {view}
    </header>
  );
}

export function AuthGuard({ role, children }: { role: AccountRole; children: ReactNode }) {
  const location = useLocation();
  const session = useQuery({
    queryKey: ['auth', 'session'],
    queryFn: getCurrentUser,
    retry: false,
    staleTime: 60_000,
  });
  if (session.isPending)
    return (
      <main className="mx-auto max-w-7xl space-y-4 px-6 py-10">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </main>
    );
  if (session.isError || !session.data)
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (session.data.mustChangePassword && location.pathname !== '/first-login-password')
    return <Navigate to="/first-login-password" replace />;
  if (session.data.role !== role) return <Navigate to={rolePaths[session.data.role]} replace />;
  return (
    <div
      className={`authenticated-layout authenticated-layout--${session.data.role.toLowerCase()} ${location.pathname === '/admin' ? 'authenticated-layout--admin-dashboard' : ''}`}
    >
      {role === 'ADMIN' && location.pathname !== '/admin' && <AdminRouteLogout />}
      {children}
    </div>
  );
}

export function PermissionGuard({
  anyOf,
  allOf = [],
  children,
}: {
  anyOf: string[];
  allOf?: string[];
  children: ReactNode;
}) {
  const session = useQuery({
    queryKey: ['auth', 'session'],
    queryFn: getCurrentUser,
    retry: false,
    staleTime: 60_000,
  });
  if (session.isPending)
    return (
      <main className="mx-auto max-w-7xl space-y-4 px-6 py-10">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-64 w-full" />
      </main>
    );
  if (session.isError || !session.data) return <Navigate to="/login" replace />;
  if (
    session.data.role === 'ADMIN' ||
    anyOf.some((permission) => session.data.permissions?.includes(permission)) ||
    (allOf.length > 0 &&
      allOf.every((permission) => session.data.permissions?.includes(permission)))
  )
    return children;
  return <Navigate to="/employee" replace />;
}
