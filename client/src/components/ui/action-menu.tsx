import { useEffect, useId, useRef, useState } from 'react';
import { MoreVertical } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';

type ActionMenuItem =
  | { label: string; icon: LucideIcon; to: string; destructive?: boolean }
  | { label: string; icon: LucideIcon; onSelect: () => void; destructive?: boolean };

export function ActionMenu({
  items,
  label = 'More actions',
  className = '',
}: {
  items: ActionMenuItem[];
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  function itemClass(destructive = false) {
    return `flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action ${
      destructive
        ? 'text-danger hover:bg-red-50 dark:hover:bg-red-950/30'
        : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/5'
    }`;
  }

  return (
    <div ref={containerRef} className={`relative shrink-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        title={label}
        onClick={() => setOpen((current) => !current)}
        className="grid size-10 place-items-center rounded-xl text-slate-600 transition hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action dark:text-slate-300 dark:hover:bg-slate-800"
      >
        <MoreVertical size={20} />
      </button>
      {open && (
        <div
          id={menuId}
          role="group"
          aria-label="Account actions"
          className="absolute right-0 top-full z-[60] mt-2 w-52 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl dark:border-[#303030] dark:bg-[#161616]"
        >
          {items.map((item) => {
            const Icon = item.icon;
            const content = (
              <>
                <Icon size={17} />
                <span>{item.label}</span>
              </>
            );
            if ('to' in item) {
              return (
                <Link
                  key={item.label}
                  to={item.to}
                  onClick={() => setOpen(false)}
                  className={itemClass(item.destructive)}
                >
                  {content}
                </Link>
              );
            }
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
                className={itemClass(item.destructive)}
              >
                {content}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
