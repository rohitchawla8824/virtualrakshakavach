import { useRef } from 'react';
import { Cctv, Ellipsis } from 'lucide-react';
import { NavLink } from 'react-router-dom';

export function CustomerLiveCamMenu() {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);

  function close() {
    if (menu.current) menu.current.open = false;
  }

  return (
    <details
      ref={menu}
      className="relative"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault();
          close();
          trigger.current?.focus();
        }
      }}
    >
      <summary
        ref={trigger}
        className="portal-icon-button cursor-pointer list-none [&::-webkit-details-marker]:hidden"
        aria-label="More options"
        title="More options"
      >
        <Ellipsis size={20} aria-hidden="true" />
      </summary>
      <nav
        aria-label="More customer options"
        className="panel absolute right-0 top-full mt-2 min-w-40 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg"
      >
        <NavLink
          to="/portal/live-cam"
          onClick={close}
          className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold hover:bg-[#B91C1C]/10 focus-visible:outline-2 focus-visible:outline-[#B91C1C]"
        >
          <Cctv size={18} aria-hidden="true" />
          Live Cam
        </NavLink>
      </nav>
    </details>
  );
}
