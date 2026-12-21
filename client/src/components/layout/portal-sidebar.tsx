import { NavLink } from 'react-router-dom';
import { Badge } from '@/components/ui/primitives';
import type { LucideIcon } from 'lucide-react';
import { LogOut, ShieldCheck, X } from 'lucide-react';
import { BrandLogo } from '@/components/brand/brand-logo';

export type PortalNavItem = { to: string; label: string; icon: LucideIcon; badge?: number };
export type PortalSidebarRole = 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER';

export function PortalNavbar({
  role,
  items,
  onNavigate,
}: {
  role: PortalSidebarRole;
  items: PortalNavItem[];
  onNavigate: () => void;
}) {
  return (
    <nav aria-label="Workspace navigation" className="space-y-1 px-4">
      {items.map(({ to, label, icon: Icon, badge }) => (
        <NavLink
          key={to}
          end={['/admin', '/employee', '/portal'].includes(to)}
          to={to}
          onClick={onNavigate}
          className={({ isActive }) =>
            `flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition duration-200 ${role === 'CUSTOMER' ? (isActive ? 'bg-[#111111] font-semibold text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white') : isActive ? 'bg-[#C8102E] font-semibold text-white shadow-[0_8px_20px_rgba(200,16,46,.22)]' : 'text-slate-300 hover:bg-white/10 hover:text-white'}`
          }
        >
          <Icon size={18} aria-hidden="true" />
          <span>{label}</span>
          {Boolean(badge) && <span className="ml-auto rounded-full bg-red-700 px-2 py-0.5 text-xs text-white" aria-label={`${badge} unread`}>{badge! > 99 ? '99+' : badge}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

export function PortalSidebar({
  role,
  items,
  displayName,
  open,
  onClose,
  onLogout,
  notificationCount,
  notificationLoading = false,
}: {
  role: PortalSidebarRole;
  items: PortalNavItem[];
  displayName: string;
  open: boolean;
  onClose: () => void;
  onLogout: () => void;
  notificationCount?: number;
  notificationLoading?: boolean;
}) {
  const subtitle =
    role === 'ADMIN'
      ? 'Admin workspace'
      : role === 'EMPLOYEE'
        ? 'Employee workspace'
        : 'Customer portal';

  return (
    <aside
      id="portal-navigation"
      aria-label={`${subtitle} sidebar`}
      className={`portal-sidebar portal-sidebar--${role.toLowerCase()} fixed inset-y-0 left-0 z-40 flex flex-col overflow-y-auto overscroll-contain border-r border-white/10 bg-[#121316] text-white transition-transform duration-300 ${open ? 'visible translate-x-0' : 'invisible -translate-x-full'} lg:visible lg:translate-x-0`}
    >
      <div className="flex min-h-20 shrink-0 items-center gap-3 border-b border-white/10 px-5">
        <BrandLogo size="small" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold">Virtual Raksha Kavach</p>
          <p className="truncate text-[10px] uppercase tracking-[.16em] text-slate-400">
            {subtitle}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close navigation"
          onClick={onClose}
          className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-300 hover:bg-white/10 lg:hidden"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <p className="mb-3 mt-7 px-7 text-[10px] font-bold uppercase tracking-[.18em] text-slate-400">
        Workspace
      </p>
      <PortalNavbar role={role} items={items} onNavigate={onClose} />

      <div className="mt-auto p-4">
        {notificationCount !== undefined && (
          <div className="mb-4 hidden rounded-2xl border border-white/10 bg-white/[.04] p-4 lg:block">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 text-rose-300">
                <ShieldCheck size={17} aria-hidden="true" />
              </span>
              <div>
                <p className="text-sm font-semibold">Notifications</p>
                <p className="mt-1 text-xs text-slate-400">
                  {notificationLoading ? 'Loading updates…' : `${notificationCount} recent updates`}
                </p>
              </div>
            </div>
          </div>
        )}
        {role === 'ADMIN' && (
          <div className="mb-4 rounded-2xl border border-white/10 bg-white/[.04] p-4">
            <div className="flex size-9 items-center justify-center rounded-xl bg-white/10 text-rose-300">
              <ShieldCheck size={18} aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-semibold">Secure workspace</p>
            <p className="mt-1 text-xs leading-5 text-slate-400">
              Your access follows your account and approved permissions.
            </p>
          </div>
        )}
        <div className="flex items-center gap-3 border-t border-white/10 pt-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-full bg-white/10 text-sm font-bold text-rose-300">
            {displayName.slice(0, 1).toUpperCase() || 'U'}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{displayName}</p>
            <Badge tone="slate">
              {role === 'ADMIN' ? 'Admin' : role === 'EMPLOYEE' ? 'Employee' : 'Customer'}
            </Badge>
          </div>
          <button
            type="button"
            aria-label="Logout"
            title="Logout"
            onClick={onLogout}
            className="grid size-9 shrink-0 place-items-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            <LogOut size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
  );
}
