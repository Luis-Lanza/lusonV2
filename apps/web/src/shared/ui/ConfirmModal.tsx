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
  /** Optional visible close button in the modal head; omitted leaves the modal without one. */
  closeLabel?: string;
  /** Optional selector of the control that receives initial focus; the first control stays the fallback. */
  initialFocusSelector?: string;
  actions: ReactNode;
  children: ReactNode;
}

/**
 * The centred confirmation modal shared by the catalogue: 400px panel, dimmed backdrop,
 * trapped focus, Escape/backdrop close and focus return to the trigger. A busy modal
 * refuses dismissal and disables its action buttons. Callers that need a visible close
 * button pass its label and may point the initial focus at a chosen field.
 */
export default function ConfirmModal({ open, onClose, title, busy = false, panelId, className,
  actions, children, closeLabel, initialFocusSelector }: ConfirmModalProps) {
  const panelRef = useRef<HTMLElement>(null);
  const titleId = useId();
  useDialogFocus(open, panelRef, busy, onClose, initialFocusSelector);
  if (!open) return null;
  return <div className="ui-overlay-backdrop ui-modal-backdrop"
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={panelRef} id={panelId} tabIndex={-1} role="dialog" aria-modal="true"
      aria-labelledby={titleId} aria-busy={busy}
      className={'ui-modal' + (className === undefined ? '' : ` ${className}`)}>
      {closeLabel === undefined
        ? <h2 id={titleId}>{title}</h2>
        : <div className="ui-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="ui-modal-close"
            aria-label={closeLabel} disabled={busy} onClick={onClose}>×</button>
        </div>}
      <div className="ui-modal-body">{children}</div>
      <fieldset className="ui-modal-actions" disabled={busy}>{actions}</fieldset>
    </section>
  </div>;
}
