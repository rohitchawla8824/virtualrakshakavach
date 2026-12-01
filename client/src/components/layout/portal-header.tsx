import type { ReactNode } from 'react';
import { LogOut, Menu } from 'lucide-react';
import { BrandLogo } from '@/components/brand/brand-logo';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { useSessionLogout } from '@/features/auth/session-logout';
import { useToasts } from '@/components/ui/use-toasts';

export function PortalHeader({
  pageTitle,
  displayName,
  onOpenMenu,
  menuOpen,
  actions,
  desktopAccountAction,
  showDesktopLogout = false,
}: {
  pageTitle: string;
  displayName: string;
  onOpenMenu: () => void;
  menuOpen: boolean;
  actions?: ReactNode;
  desktopAccountAction?: ReactNode;
  showDesktopLogout?: boolean;
}) {
  const endSession = useSessionLogout();
  const { show, view } = useToasts();

  async function logout() {
    try {
      await endSession();
    } catch (error) {
      show(error instanceof Error ? error.message : 'Could not sign out. Try again.', 'error');
    }
  }

  return (
    <>
      <header className="portal-mobile-header sticky top-0 z-20 lg:hidden">
        <div className="portal-mobile-header__brand-row">
          <BrandLogo size="small" />
          <span className="min-w-0 flex-1 truncate text-sm font-bold">Virtual Raksha Kavach</span>
          <button
            type="button"
            aria-label="Logout"
            title="Logout"
            onClick={() => void logout()}
            className="portal-icon-button portal-logout-button"
          >
            <LogOut size={17} aria-hidden="true" />
            <span className="sr-only">Logout</span>
          </button>
        </div>
        <div className="portal-mobile-header__nav-row">
          <button
            type="button"
            aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
            aria-controls="portal-navigation"
            aria-expanded={menuOpen}
            onClick={onOpenMenu}
            className="portal-icon-button"
          >
            <Menu size={20} aria-hidden="true" />
          </button>
          <div className="portal-mobile-header__actions">
            <ThemeToggle />
            {actions}
          </div>
        </div>
        {view}
      </header>

      <header className="portal-desktop-header sticky top-0 z-20 hidden lg:flex">
        <div className="flex min-w-0 items-center gap-2 text-sm text-slate-400">
          <span>Workspace</span>
          <span aria-hidden="true">/</span>
          <span className="truncate font-semibold capitalize text-slate-900">{pageTitle}</span>
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-2 text-sm text-slate-500">
          <span>Signed in as</span>
          <span className="max-w-48 truncate font-medium text-slate-800">{displayName}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          {actions}
          {desktopAccountAction}
          {showDesktopLogout && (
            <button
              type="button"
              aria-label="Logout"
              title="Logout"
              onClick={() => void logout()}
              className="portal-icon-button portal-desktop-logout"
            >
              <LogOut size={17} aria-hidden="true" />
              <span>Logout</span>
            </button>
          )}
        </div>
      </header>
    </>
  );
}
