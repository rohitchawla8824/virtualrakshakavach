import { motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, Cctv } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BackButton } from '@/components/ui/back-button';

export function LiveCamPage() {
  const reduceMotion = useReducedMotion();

  return (
    <section
      aria-labelledby="live-cam-title"
      className="relative grid min-h-[52vh] place-items-center pt-14 sm:min-h-[65vh] sm:pt-0"
    >
      <BackButton fallbackTo="/portal" className="absolute left-0 top-0" />

      <div className="panel w-full max-w-lg rounded-3xl border border-[#e5e5e5] bg-white px-5 py-10 text-center text-[#171717] shadow-[0_12px_32px_rgba(23,23,23,0.08)] sm:px-10 sm:py-14">
        <motion.div
          className="customer-live-cam-icon mx-auto grid size-24 place-items-center rounded-3xl bg-[#B91C1C]/10 text-[#B91C1C]"
          animate={reduceMotion === false ? { y: [0, -4, 0] } : undefined}
          transition={{ duration: 1.6, ease: 'easeInOut', repeat: 1 }}
        >
          <Cctv size={52} strokeWidth={1.6} aria-hidden="true" />
        </motion.div>
        <h1 id="live-cam-title" className="mt-6 text-3xl font-extrabold tracking-tight sm:text-5xl">
          COMING SOON
        </h1>
        <p className="mt-3 text-base">This service has not started yet.</p>
        <Link
          to="/portal"
          className="mt-7 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#B91C1C] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#991B1B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B91C1C]"
        >
          <ArrowLeft size={17} aria-hidden="true" />
          Back to Dashboard
        </Link>
      </div>
    </section>
  );
}
