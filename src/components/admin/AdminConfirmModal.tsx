import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export interface AdminConfirmModalProps {
  isOpen: boolean;
  title: string;
  icon?: React.ReactNode;
  tone?: 'danger' | 'warning' | 'info';
  busy?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
  maxWidthPx?: number;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Reusable Admin Confirmation Modal rendered via React Portal into `document.body`.
 * Guarantees viewport-centered positioning above all dashboard stacking contexts
 * (immune to parent `backdrop-filter`, `transform`, `filter`, or `overflow` clipping),
 * with sticky header/footer, internal vertical scrolling (max-height: 85vh),
 * body scroll lock, Escape-to-close, and keyboard focus trapping.
 */
export const AdminConfirmModal: React.FC<AdminConfirmModalProps> = ({
  isOpen,
  title,
  icon,
  tone = 'danger',
  busy = false,
  onClose,
  children,
  footer,
  maxWidthPx = 560,
}) => {
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // Lock background page scroll while open and restore on close/unmount
  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    const prevPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    // Move focus into modal on open
    const focusTimer = window.setTimeout(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const autoFocusEl = dialog.querySelector<HTMLElement>('[data-modal-autofocus="true"]');
      if (autoFocusEl) {
        autoFocusEl.focus();
      } else {
        const firstFocusable = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        if (firstFocusable) firstFocusable.focus();
        else dialog.focus();
      }
    }, 10);

    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPaddingRight;
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen]);

  // Escape key & focus trap
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!busy) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
        return;
      }

      if (e.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !dialog.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || active === last || !dialog.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, busy, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <div
        className="arm-portal-backdrop"
        aria-hidden="true"
        onClick={() => {
          if (!busy) onClose();
        }}
      />
      <div
        ref={dialogRef}
        className={`arm-portal-dialog tone-${tone}`}
        style={{ maxWidth: `${maxWidthPx}px` }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="arm-portal-header">
          <div id={titleId} className={`arm-modal-title ${tone}`}>
            {icon}
            <span>{title}</span>
          </div>
          <button
            type="button"
            className="arm-modal-close"
            aria-label="Close confirmation dialog"
            onClick={() => {
              if (!busy) onClose();
            }}
            disabled={busy}
          >
            <X size={18} />
          </button>
        </div>

        <div id={bodyId} className="arm-portal-body">
          {children}
        </div>

        <div className="arm-portal-footer">{footer}</div>
      </div>
    </>,
    document.body
  );
};
