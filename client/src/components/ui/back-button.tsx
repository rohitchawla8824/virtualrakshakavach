import { ArrowLeft } from 'lucide-react';
import { useNavigate, type To } from 'react-router-dom';

type BackButtonProps = {
  fallbackTo: To;
  className?: string;
};

/** Go back within this app when React Router has an in-app entry; otherwise use the role fallback. */
export function BackButton({ fallbackTo, className = '' }: BackButtonProps) {
  const navigate = useNavigate();

  function goBack() {
    const historyIndex = window.history.state?.idx;
    if (typeof historyIndex === 'number' && historyIndex > 0) {
      navigate(-1);
      return;
    }
    navigate(fallbackTo, { replace: true });
  }

  return (
    <button
      type="button"
      onClick={goBack}
      aria-label="Go Back"
      title="Go Back"
      className={`inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors duration-150 hover:border-rose-200 hover:bg-rose-50 hover:text-[#C8102E] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C8102E] active:bg-rose-100 ${className}`}
    >
      <ArrowLeft aria-hidden="true" size={18} strokeWidth={2} />
    </button>
  );
}
