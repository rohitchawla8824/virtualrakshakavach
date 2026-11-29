import { BackButton } from '@/components/ui/back-button';
import { PasswordManagementPanel } from '@/features/auth/password-management-panel';

export function AdminSecurityPage() {
  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:px-7 lg:px-10">
      <BackButton fallbackTo="/admin" />
      <header>
        <p className="text-xs font-bold uppercase tracking-[.18em] text-[#C8102E]">Admin account</p>
        <h1 className="mt-2 text-3xl font-bold">Profile & security</h1>
        <p className="mt-2 text-sm text-slate-500">
          Change your password after verifying your current password.
        </p>
      </header>
      <PasswordManagementPanel />
    </main>
  );
}
