import { useId, useRef, type ReactNode } from 'react';
import { useDialogFocus } from './useDialogFocus';
import './overlay.css';

export interface ConfirmModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  busy?: boolean;
  panelId?: string;
  className?: string;
  actions: ReactNode;
  children: ReactNode;
}

/**
 * The centred confirmation modal shared by the catalogue: 400px panel, dimmed backdrop,
 * trapped focus, Escape/backdrop close and focus return to the trigger. A busy modal
 * refuses dismissal and disables its action buttons.
 */
export default function ConfirmModal({ open, onClose, title, busy = false, panelId, className,
  actions, children }: ConfirmModalProps) {
  const panelRef = useRef<HTMLElement>(null);
  const titleId = useId();
  useDialogFocus(open, panelRef, busy, onClose);
  if (!open) return null;
  return <div className="ui-overlay-backdrop ui-overlay-backdrop-modal"
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={panelRef} id={panelId} tabIndex={-1} role="dialog" aria-modal="true"
      aria-labelledby={titleId} aria-busy={busy}
      className={'ui-modal' + (className === undefined ? '' : ` ${className}`)}>
      <h2 id={titleId}>{title}</h2>
      <div className="ui-modal-body">{children}</div>
      <fieldset className="ui-modal-actions" disabled={busy}>{actions}</fieldset>
    </section>
  </div>;
}
