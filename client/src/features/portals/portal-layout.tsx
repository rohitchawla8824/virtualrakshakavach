import { useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bell,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  ShieldCheck,
  Users,
  Wallet,
  X,
  UserRound,
  KeyRound,
  Banknote,
  Landmark,
} from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ActionMenu } from '@/components/ui/action-menu';
import { BrandLogo } from '@/components/brand/brand-logo';
import { Badge, Button, Panel, Skeleton } from '@/components/ui/primitives';
import { signOut, getCurrentUser } from '@/features/auth/auth-api';
import { fetchNotifications } from '@/features/finance/finance-api';
import { useToasts } from '@/components/ui/use-toasts';
import { ThemeToggle } from '@/components/theme/theme-toggle';

export type PortalRole = 'EMPLOYEE' | 'CUSTOMER';
const links = {
  EMPLOYEE: [
    { to: '/employee', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/employee/customers', label: 'Assigned customers', icon: Users },
    { to: '/employee/subscriptions', label: 'Subscriptions', icon: ShieldCheck },
    { to: '/employee/invoices', label: 'Invoices', icon: FileText },
    { to: '/employee/collections', label: 'Collections', icon: Wallet },
    { to: '/employee/payment-verification', label: 'Payment verification', icon: ShieldCheck },
    { to: '/employee/salary', label: 'My Salary', icon: Banknote },
    { to: '/employee/bank-details', label: 'My Bank Details', icon: Landmark },
    { to: '/employee/profile', label: 'Profile & security', icon: KeyRound },
  ],
  CUSTOMER: [
    { to: '/portal', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/portal/subscriptions', label: 'My subscriptions', icon: ShieldCheck },
    { to: '/portal/invoices', label: 'My invoices', icon: FileText },
    { to: '/portal/payments', label: 'Payments', icon: Wallet },
    { to: '/portal/profile', label: 'Personal profile', icon: UserRound },
  ],
} satisfies Record<PortalRole, Array<{ to: string; label: string; icon: typeof Users }>>;

export function PortalLayout({ role }: { role: PortalRole }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { show } = useToasts();
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser });
  const notifications = useQuery({ queryKey: ['notifications'], queryFn: fetchNotifications });
  const employee = role === 'EMPLOYEE';
  const title = employee ? 'Employee workspace' : 'Customer portal';

  async function logout() {
    try {
      await signOut();
      queryClient.clear();
      navigate('/login', { replace: true });
    } catch (error) {
      show(error instanceof Error ? error.message : 'Could not sign out. Try again.', 'error');
    }
  }
  const visibleLinks = employee
    ? links.EMPLOYEE.filter((link) => {
        if (
          link.to === '/employee/profile' ||
          link.to === '/employee/salary' ||
          link.to === '/employee/bank-details' ||
          (link.to === '/employee' && user.data?.permissions?.includes('dashboard:read') === true)
        )
          return true;
        if (link.to === '/employee/customers')
          return user.data?.permissions?.includes('customers:read') === true;
        if (link.to === '/employee/subscriptions')
          return user.data?.permissions?.includes('subscriptions:read') === true;
        if (link.to === '/employee/invoices')
          return (
            user.data?.permissions?.includes('finance:read') === true ||
            user.data?.permissions?.includes('invoices:create') === true
          );
        if (link.to === '/employee/payment-verification')
          return user.data?.permissions?.includes('payments:verify') === true;
        return (
          user.data?.permissions?.includes('finance:read') === true ||
          user.data?.permissions?.includes('payments:record') === true
        );
      })
    : links.CUSTOMER;
  const activeLabel = links[role].find((link) => link.to === location.pathname)?.label ?? title;
  const profilePath = employee ? '/employee/profile' : '/portal/profile';
  const profileLabel = employee ? 'Profile & security' : 'Personal profile';
  const profileIcon = employee ? KeyRound : UserRound;

  return (
    <div
      className={`app-surface min-h-screen text-slate-900 ${employee ? 'bg-[#f4f5f7]' : 'bg-[#f5f5f6]'}`}
    >
      {mobileOpen && (
        <motion.button
          aria-label="Close navigation overlay"
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-sm lg:hidden"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setMobileOpen(false)}
        />
      )}
      <aside
        style={employee ? { backgroundColor: '#121316', color: '#FFFFFF' } : undefined}
        className={`fixed inset-y-0 left-0 z-40 flex ${employee ? 'w-64' : 'w-72'} flex-col border-r transition-transform duration-300 ${employee ? 'border-white/10 bg-[#121316] text-white' : 'border-slate-200 bg-white'} ${mobileOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0`}
      >
        <div
          className={`flex h-20 items-center gap-3 border-b px-5 ${employee ? 'border-white/10' : 'border-slate-100'}`}
        >
          <BrandLogo size="small" />
          <div>
            <p className={`text-sm font-bold ${employee ? 'text-white' : 'text-slate-900'}`}>
              {employee ? 'VIRTUAL RAKSHA' : 'Virtual Raksha Kavach'}
            </p>
            <p
              className={`text-[10px] tracking-[.18em] ${employee ? 'text-slate-400' : 'text-slate-500'}`}
            >
              {employee ? 'KAVACH · EMPLOYEE' : title}
            </p>
          </div>
          <button
            className="ml-auto rounded-lg p-2 lg:hidden"
            aria-label="Close menu"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} />
          </button>
        </div>
        <p className="mb-3 mt-8 px-7 text-[10px] font-bold uppercase tracking-[.18em] text-slate-500">
          Workspace
        </p>
        <nav aria-label={`${title} navigation`} className="space-y-1 px-4">
          {visibleLinks.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              end={to === '/employee' || to === '/portal'}
              to={to}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition duration-200 ${employee ? (isActive ? 'bg-[#C8102E] font-semibold text-white shadow-[0_8px_20px_rgba(200,16,46,.22)]' : 'text-slate-300 hover:bg-white/10 hover:text-white') : isActive ? 'bg-[#111111] font-semibold text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-[#C8102E]'}`
              }
            >
              <Icon size={18} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto p-4">
          {employee ? (
            <div className="mb-4 rounded-2xl border border-white/10 bg-white/[.04] p-4">
              <div className="grid size-9 place-items-center rounded-xl bg-white/10 text-rose-300">
                <ShieldCheck size={18} />
              </div>
              <p className="mt-3 text-sm font-semibold text-white">Secure workspace</p>
              <p className="mt-1 text-xs leading-5 text-slate-400">
                Your access follows assigned work and approved permissions.
              </p>
            </div>
          ) : (
            <Panel className="p-4">
              <div className="flex items-start gap-3">
                <Bell size={17} className="mt-0.5 text-[#C8102E]" />
                <div>
                  <p className="text-sm font-semibold">Notifications</p>
                  {notifications.isLoading ? (
                    <Skeleton className="mt-2 h-4 w-24" />
                  ) : (
                    <p className="mt-1 text-xs text-slate-500">
                      {notifications.data?.items.length ?? 0} recent updates
                    </p>
                  )}
                </div>
              </div>
            </Panel>
          )}
          <div
            className={`mt-4 flex items-center gap-3 border-t pt-4 ${employee ? 'border-white/10' : 'border-slate-100'}`}
          >
            <div
              className={`grid size-9 place-items-center rounded-full text-sm font-bold ${employee ? 'bg-white/10 text-rose-300' : 'bg-red-50 text-[#C8102E]'}`}
            >
              {(user.data?.displayName ?? user.data?.email)?.slice(0, 1).toUpperCase() ?? 'U'}
            </div>
            <div className="min-w-0 flex-1">
              <p className={`truncate text-sm font-semibold ${employee ? 'text-white' : ''}`}>
                {user.data?.displayName ?? user.data?.email ?? 'Account'}
              </p>
              <Badge tone="slate">{employee ? 'Employee' : 'Customer'}</Badge>
            </div>
            <button
              aria-label="Logout"
              title="Logout"
              className={`flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-semibold transition ${employee ? 'border-white/10 text-slate-300 hover:bg-white/10 hover:text-white' : 'border-slate-200 text-slate-600 hover:bg-red-50 hover:text-[#C8102E]'}`}
              onClick={() => void logout()}
            >
              <LogOut size={16} />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </aside>
      <div className={`min-h-screen ${employee ? 'lg:pl-64' : 'lg:pl-72'}`}>
        <header
          className={`sticky top-0 z-20 flex h-[76px] items-center gap-1 border-b px-4 backdrop-blur-xl sm:gap-3 sm:px-7 ${employee ? 'border-slate-200 bg-white/90' : 'border-slate-200 bg-white/95'}`}
        >
          <div className="flex min-w-0 shrink-0 items-center gap-1 lg:hidden">
            <button
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
              className="grid size-10 shrink-0 place-items-center rounded-lg text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
            >
              <Menu size={20} />
            </button>
            <BrandLogo size="small" />
            <span className="max-w-[88px] text-xs font-bold leading-tight sm:hidden">
              Virtual Raksha Kavach
            </span>
          </div>
          <div className="hidden items-center gap-2 text-sm text-slate-400 lg:flex">
            <span>{employee ? 'Workspace' : 'Portal'}</span>
            <span>/</span>
            <span className="font-semibold capitalize text-slate-900">{activeLabel}</span>
          </div>
          <div className="ml-auto hidden items-center gap-2 text-sm text-slate-500 lg:flex">
            <span>{employee ? 'Signed in as' : 'Account'}</span>
            <span className="max-w-48 truncate font-medium text-slate-800">
              {user.data?.displayName ?? user.data?.email ?? 'Loading account…'}
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1 lg:ml-0">
            <ThemeToggle />
            <ActionMenu
              className="lg:hidden"
              label="Open account actions"
              items={[
                { label: profileLabel, icon: profileIcon, to: profilePath },
                {
                  label: 'Logout',
                  icon: LogOut,
                  onSelect: () => void logout(),
                  destructive: true,
                },
              ]}
            />
          </div>
          <div className="hidden lg:inline-flex">
            <Button variant="ghost" onClick={() => navigate(profilePath)}>
              Account
            </Button>
          </div>
        </header>
        <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 sm:px-7 sm:py-8">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
            >
              <Outlet />
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
