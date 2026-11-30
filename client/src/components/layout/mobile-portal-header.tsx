import type { ReactNode } from 'react';
import { LogOut } from 'lucide-react';
import { BrandLogo } from '@/components/brand/brand-logo';
import { Button } from '@/components/ui/primitives';
import { useToasts } from '@/components/ui/use-toasts';
import { useSessionLogout } from '@/features/auth/session-logout';

export function MobilePortalHeader({ controls }: { controls?: ReactNode }) {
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
    <header className="sticky top-0 z-20 flex min-h-14 items-center gap-2 border-b border-slate-200 bg-white/95 px-3 py-1.5 text-slate-900 backdrop-blur-xl sm:px-7 lg:hidden dark:border-slate-800 dark:bg-[#161616] dark:text-slate-100">
      <BrandLogo size="small" />
      <span className="min-w-0 flex-1 break-words text-sm font-bold leading-tight">
        Virtual Raksha Kavach
      </span>
      {controls}
      <Button
        variant="ghost"
        className="shrink-0 gap-1.5 px-2 text-xs sm:px-3 sm:text-sm dark:text-slate-200 dark:hover:bg-slate-800"
        onClick={() => void logout()}
      >
        <LogOut size={16} aria-hidden="true" /> Logout
      </Button>
      {view}
    </header>
  );
}
