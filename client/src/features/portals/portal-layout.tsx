import { useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  Bell,
  Banknote,
  Cctv,
  CreditCard,
  FileText,
  KeyRound,
  Inbox,
  Landmark,
  LayoutDashboard,
  Plus,
  ReceiptText,
  ShieldCheck,
  UserRound,
  Users,
  Wallet,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { PortalHeader } from '@/components/layout/portal-header';
import {
  PortalSidebar,
  type PortalNavItem,
  type PortalSidebarRole,
} from '@/components/layout/portal-sidebar';
import { Button } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { getCurrentUser } from '@/features/auth/auth-api';
import { useSessionLogout } from '@/features/auth/session-logout';
import { fetchNotifications } from '@/features/finance/finance-api';

import { CustomerLiveCamMenu } from './customer-live-cam-menu';
import { notificationHistory } from './notifications-page';
import { useEnquiryNotices } from '@/features/enquiries/use-enquiry-notices';

export type PortalRole = PortalSidebarRole;
export type PortalQuickAction = { label: string; onClick: () => void };
export type PortalLayoutOutletContext = {
  setQuickAction: (action: PortalQuickAction | null) => void;
  setHeaderActions: (actions: ReactNode | null) => void;
  enquiryNotices: ReturnType<typeof useEnquiryNotices>;
};

const links: Record<PortalRole, PortalNavItem[]> = {
  ADMIN: [
    { to: '/admin/notifications', label: 'Notifications', icon: Bell },
    { to: '/admin', label: 'Overview', icon: LayoutDashboard },
    { to: '/admin/enquiries', label: 'Enquiries', icon: Inbox },
    { to: '/admin/customers', label: 'Customers', icon: Users },
    { to: '/admin/subscriptions', label: 'Subscriptions', icon: ShieldCheck },
    { to: '/admin/invoices', label: 'Invoices', icon: ReceiptText },
    { to: '/admin/payments', label: 'Payments', icon: CreditCard },
    { to: '/admin/reports', label: 'Reports', icon: Activity },
    { to: '/admin/employees', label: 'Employee Management', icon: Users },
    { to: '/admin/cameras', label: 'Camera Management', icon: Cctv },
    { to: '/admin/security', label: 'Account security', icon: KeyRound },
  ],
  EMPLOYEE: [
    { to: '/employee/notifications', label: 'Notifications', icon: Bell },
    { to: '/employee', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/employee/enquiries', label: 'Enquiries', icon: Inbox },
    { to: '/employee/customers', label: 'Assigned customers', icon: Users },
    { to: '/employee/subscriptions', label: 'Subscriptions', icon: ShieldCheck },
    { to: '/employee/invoices', label: 'Invoices', icon: FileText },
    { to: '/employee/collections', label: 'Collections', icon: Wallet },
    { to: '/employee/payment-verification', label: 'Payment verification', icon: ShieldCheck },
    { to: '/employee/salary', label: 'My Salary', icon: Banknote },
    { to: '/employee/bank-details', label: 'My Bank Details', icon: Landmark },
    { to: '/employee/profile', label: 'Profile & security', icon: KeyRound },
    { to: '/employee/cameras', label: 'Live Monitoring', icon: Cctv },
  ],
  CUSTOMER: [
    { to: '/portal/notifications', label: 'Notifications', icon: Bell },
    { to: '/portal', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/portal/subscriptions', label: 'My subscriptions', icon: ShieldCheck },
    { to: '/portal/invoices', label: 'My invoices', icon: FileText },
    { to: '/portal/payments', label: 'Payments', icon: Wallet },
    { to: '/portal/live-cam', label: 'Live Cam', icon: Cctv },
    { to: '/portal/profile', label: 'Personal profile', icon: UserRound },
  ],
};

function employeeLinks(permissions: string[] | undefined) {
  return links.EMPLOYEE.filter(({ to }) => {
    if (to === '/employee/notifications') return true;
    if (to === '/employee/enquiries') return permissions?.includes('enquiries:view') === true;
    if (to === '/employee/profile' || to === '/employee/salary' || to === '/employee/bank-details')
      return true;
    if (to === '/employee/cameras') return permissions?.some((grant) => grant.startsWith('cameras:')) === true;
    if (to === '/employee') return permissions?.includes('dashboard:read') === true;
    if (to === '/employee/customers') return permissions?.includes('customers:read') === true;
    if (to === '/employee/subscriptions')
      return permissions?.includes('subscriptions:read') === true;
    if (to === '/employee/invoices')
      return (
        permissions?.includes('finance:read') === true ||
        permissions?.includes('invoices:create') === true
      );
    if (to === '/employee/payment-verification')
      return permissions?.includes('payments:verify') === true;
    if (to === '/employee/collections')
      return permissions?.includes('finance:read') === true ||
        (permissions?.includes('customers:read') === true && permissions.includes('payments:record'));
    return (
      permissions?.includes('finance:read') === true ||
      permissions?.includes('payments:record') === true
    );
  });
}

export function PortalLayout({ role }: { role: PortalRole }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [quickAction, setQuickAction] = useState<PortalQuickAction | null>(null);
  const [headerActions, setHeaderActions] = useState<ReactNode | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const endSession = useSessionLogout();
  const { show } = useToasts();
  const user = useQuery({ queryKey: ['current-user'], queryFn: getCurrentUser, refetchInterval: role === 'EMPLOYEE' ? 5000 : false });
  const notifications = useQuery({ queryKey: ['notifications'], queryFn: fetchNotifications });
  const employee = role === 'EMPLOYEE';
  const displayName = user.data?.displayName ?? user.data?.email ?? 'Account';
  const shouldSeeEnquiries = role === 'ADMIN' || (employee && user.isSuccess && user.data.permissions?.includes('enquiries:view') === true);
  const enquiryNotices = useEnquiryNotices(shouldSeeEnquiries);
  const enquiryNav = (employee ? employeeLinks(user.data?.permissions) : links[role]);
  const visibleLinks = enquiryNav.flatMap((item) => item.label !== 'Enquiries' ? [item]
    : shouldSeeEnquiries && !enquiryNotices.forbidden ? [{ ...item, badge: enquiryNotices.feed.isSuccess ? enquiryNotices.feed.data.unread : 0 }] : []);
  const activeItem = [...links[role]]
    .sort((left, right) => right.to.length - left.to.length)
    .find(({ to }) => location.pathname === to || location.pathname.startsWith(`${to}/`));
  const title = activeItem?.label ?? (role === 'CUSTOMER' ? 'Customer portal' : 'Workspace');

  async function logout() {
    try {
      await endSession();
    } catch (error) {
      show(error instanceof Error ? error.message : 'Could not sign out. Try again.', 'error');
    }
  }

  const inbox = useQuery({
    queryKey: ['managed-notifications', 'badge'],
    queryFn: ({ signal }) => notificationHistory('', signal),
    refetchInterval: 30000,
  });
  const unread = inbox.data?.unread ?? 0;
  const actions = (
    <>
      {role === 'ADMIN' && quickAction ? (
        <Button
          type="button"
          onClick={quickAction.onClick}
          className="portal-quick-action"
          aria-label={quickAction.label}
          title={quickAction.label}
        >
          <Plus size={17} aria-hidden="true" />
          <span>{quickAction.label}</span>
        </Button>
      ) : null}
      <Link
        className="portal-icon-button relative"
        to={links[role][0].to}
        aria-label={`Notifications, ${unread} unread`}
      >
        <Bell size={18} />
        {unread > 0 && (
          <span className="absolute right-0 top-0 rounded-full bg-cyan-700 px-1 text-xs text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </Link>
      {role === 'CUSTOMER' && <CustomerLiveCamMenu />}
      {headerActions}
    </>
  );

  return (
    <div className="portal-layout app-surface min-h-screen bg-[#f4f5f7] text-slate-900">
      <AnimatePresence>
        {mobileOpen && (
          <motion.button
            aria-label="Close navigation overlay"
            className="fixed inset-0 z-30 bg-black/45 backdrop-blur-[1px] lg:hidden"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setMobileOpen(false)}
          />
        )}
      </AnimatePresence>
      <PortalSidebar
        role={role}
        items={visibleLinks}
        displayName={displayName}
        open={mobileOpen}
        onClose={() => setMobileOpen(false)}
        onLogout={() => void logout()}
        notificationCount={role === 'CUSTOMER' ? notifications.data?.items.length : undefined}
        notificationLoading={role === 'CUSTOMER' && notifications.isLoading}
      />
      <div className={`min-h-screen min-w-0 ${role === 'CUSTOMER' ? 'lg:pl-72' : 'lg:pl-64'}`}>
        <PortalHeader
          pageTitle={title}
          displayName={displayName}
          onOpenMenu={() => setMobileOpen((open) => !open)}
          menuOpen={mobileOpen}
          actions={actions}
          desktopAccountAction={
            role === 'ADMIN' ? undefined : (
              <Button
                variant="ghost"
                onClick={() =>
                  navigate(role === 'EMPLOYEE' ? '/employee/profile' : '/portal/profile')
                }
              >
                Account
              </Button>
            )
          }
          showDesktopLogout={role === 'ADMIN'}
        />
        <main className="mx-auto min-h-[calc(100vh-9rem)] w-full max-w-[1440px] min-w-0 px-4 py-5 sm:px-7 sm:py-7">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -5 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              className="min-w-0"
            >
              <Outlet
                context={{ setQuickAction, setHeaderActions, enquiryNotices } satisfies PortalLayoutOutletContext}
              />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </div>
  );
}
