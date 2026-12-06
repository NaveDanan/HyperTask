// Ported from bot-hq (web/src/components/modals/Modal.tsx), Copyright (c) 2026 Nick Vasilescu, MIT License. See features/hyper-bots/NOTICE.md.
import { useTr } from '@/i18n';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
let hyperBotModalOrigin: HTMLElement | null = null;
const tabbable = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>(
  'button, input, textarea, select, summary, a[href], [tabindex="0"]',
)].filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && !node.closest('[hidden], [inert]') &&
  (!node.closest('details:not([open])') || node === node.closest('details:not([open])')?.querySelector(':scope > summary')));
export function HyperBotModal({ onClose, children, className, label }: { onClose: () => void; children: ReactNode; className?: string; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Capture before the portal commits: React autoFocus runs before passive effects.
  const [previous] = useState(() => {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement as HTMLElement | null;
    const menuAnchor = active?.closest('.menu')?.parentElement?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    const origin = active?.closest('.modal-root') ? hyperBotModalOrigin : menuAnchor ?? active;
    hyperBotModalOrigin = origin;
    return origin;
  });
  useEffect(() => {
    (ref.current?.querySelector<HTMLElement>('input, textarea') ?? ref.current?.querySelector<HTMLElement>('button'))?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [previous]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // A control disabled while busy drops focus to the page body, outside the dialog's own key handler.
    const lost = (event: KeyboardEvent) => {
      const dialog = ref.current;
      if (!dialog || event.defaultPrevented || document.activeElement !== document.body) return;
      const roots = document.querySelectorAll('.modal-root');
      if (roots[roots.length - 1] !== dialog.parentElement) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current(); }
      else if (event.key === 'Tab') {
        event.preventDefault();
        const controls = tabbable(dialog);
        (controls.at(event.shiftKey ? -1 : 0) ?? dialog).focus();
      }
    };
    document.addEventListener('keydown', lost);
    return () => document.removeEventListener('keydown', lost);
  }, []);
  const content = <div data-hyper-bot className="modal-root">
    <div className="modal-scrim" onMouseDown={onClose} />
    <div ref={ref} className={cn('modal', className)} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
        if (event.key !== 'Tab') return;
        const dialog = event.currentTarget;
        const nodes = tabbable(dialog);
        const first = nodes[0], last = nodes.at(-1);
        if (!first || document.activeElement === dialog) {
          event.preventDefault();
          (nodes.at(event.shiftKey ? -1 : 0) ?? dialog).focus();
        }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>{children}</div>
  </div>;
  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
export function HyperBotModalHeader({ label, onClose }: { label: string; onClose: () => void }) {
  const { tr } = useTr();
  return <div className="modal__header"><h2 className="modal__title">{label}</h2><button type="button" className="modal__close" aria-label={tr('hyperBots.common.close')} onClick={onClose}><X size={14} /></button></div>;
}
