import { useEffect } from 'react';
import { motion } from 'framer-motion';
import { ShieldCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getCurrentUser, type CurrentUser } from './auth-api';

const destinations: Record<CurrentUser['role'], string> = {
  ADMIN: '/admin',
  EMPLOYEE: '/employee',
  CUSTOMER: '/portal',
};

function displayName(user: CurrentUser) {
  if (user.displayName?.trim()) return user.displayName.trim();
  if (user.role === 'ADMIN') return 'Admin';
  const localPart = user.email
    ?.split('@')[0]
    ?.replace(/[._-]+/g, ' ')
    .trim();
  return localPart
    ? localPart.replace(/\b\w/g, (letter) => letter.toUpperCase())
    : user.role === 'EMPLOYEE'
      ? 'Employee'
      : 'Customer';
}

export function WelcomePage() {
  const navigate = useNavigate();
  const { data: user, isPending } = useQuery({
    queryKey: ['auth', 'session'],
    queryFn: getCurrentUser,
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (isPending) return;
    if (!user) {
      navigate('/login', { replace: true });
      return;
    }
    const timer = window.setTimeout(
      () => navigate(destinations[user.role], { replace: true }),
      2200,
    );
    return () => window.clearTimeout(timer);
  }, [isPending, navigate, user]);

  if (!user) return null;
  return (
    <main className="welcome-screen grid min-h-screen place-items-center overflow-hidden px-6 text-center text-white">
      <motion.section
        initial={{ opacity: 0, y: 22, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10"
      >
        <motion.div
          initial={{ scale: 0.4, rotate: -18 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ delay: 0.18, type: 'spring', stiffness: 180, damping: 14 }}
          className="mx-auto mb-7 grid size-20 place-items-center rounded-3xl border border-rose-400/40 bg-rose-500/10 text-rose-400 shadow-[0_0_70px_rgba(200,16,46,.24)]"
        >
          <ShieldCheck size={42} />
        </motion.div>
        <p className="text-xs font-bold uppercase tracking-[0.28em] text-rose-400">
          Virtual Raksha Kavach
        </p>
        <motion.h1
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.35, duration: 0.5 }}
          className="mt-4 text-4xl font-bold tracking-tight sm:text-6xl"
        >
          Welcome, {displayName(user)}
        </motion.h1>
        <p className="mt-4 text-sm text-white/55">Preparing your secure workspace…</p>
        <motion.div className="mx-auto mt-8 h-1 w-36 overflow-hidden rounded-full bg-white/10">
          <motion.div
            className="h-full rounded-full bg-rose-500"
            initial={{ width: '0%' }}
            animate={{ width: '100%' }}
            transition={{ duration: 2.1, ease: 'linear' }}
          />
        </motion.div>
      </motion.section>
      <div aria-hidden="true" className="welcome-orb" />
    </main>
  );
}
