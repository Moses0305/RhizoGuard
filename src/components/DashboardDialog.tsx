import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'motion/react';

interface DashboardDialogProps {
  titleId: string;
  onClose: () => void;
  children: ReactNode;
  drawer?: boolean;
  printable?: boolean;
  width?: string;
}

const focusable = 'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

export function DashboardDialog({ titleId, onClose, children, drawer = false, printable = false, width = 'max-w-2xl' }: DashboardDialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const isSheet = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches && !printable;

  useEffect(() => {
    const previous = document.activeElement;
    const dialog = panel.current;
    const first = dialog?.querySelector<HTMLElement>('[data-dialog-focus]');
    (first ?? dialog)?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    }
    if (event.key !== 'Tab') return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(focusable))
      .filter((item) => item.getClientRects().length > 0);
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) {
      event.preventDefault();
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === event.currentTarget)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <motion.div
      className={`dialog-scrim ${drawer ? 'dialog-scrim-drawer' : ''} ${printable ? 'dialog-scrim-print' : 'no-print'}`}
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.18 }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`dialog-panel ${width} ${drawer ? 'dialog-drawer' : ''} ${printable ? 'print-only-container' : ''}`}
        initial={reducedMotion ? false : isSheet ? { y: 24 } : drawer ? { x: 24 } : { y: 10 }}
        animate={{ x: 0, y: 0 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        onKeyDown={handleKey}
      >
        {!printable && <div className="sheet-grip" aria-hidden="true" />}
        {children}
      </motion.div>
    </motion.div>,
    document.body
  );
}
