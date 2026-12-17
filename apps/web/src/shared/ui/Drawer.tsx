import { useId, useRef, type ReactNode } from 'react';
import { useDialogFocus } from './useDialogFocus';
import './overlay.css';

export interface DrawerProps {
  /** Whether the drawer is rendered. Closing restores focus to the control that opened it. */
  open: boolean;
  onClose: () => void;
  /** The drawer heading, and the accessible name of its dialog. */
  title: ReactNode;
  subtitle?: ReactNode;
  /** While a write is in flight the drawer is `aria-busy` and refuses every dismissal. */
  busy?: boolean;
  /** Optional selector of the control that receives initial focus; the close button stays the fallback. */
  initialFocusSelector?: string;
  closeLabel?: string;
  panelId?: string;
  className?: string;
  /** Wider panel for forms with multi-column rows; the default stays at 440px. */
  wide?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * The lateral drawer shared by the catalogue: 440px on the right (or the wide
 * variant for multi-column forms), dimmed backdrop, trapped focus,
 * Escape/backdrop close and focus return to the trigger.
 */
export default function Drawer({ open, onClose, title, subtitle, busy = false, initialFocusSelector,
  closeLabel = 'Cerrar', panelId, className, wide = false, footer, children }: DrawerProps) {
  const panelRef = useRef<HTMLElement>(null);
  const titleId = useId();
  useDialogFocus(open, panelRef, busy, onClose, initialFocusSelector);
  if (!open) return null;
  return <div className="ui-overlay-backdrop ui-overlay-backdrop-drawer" data-overlay-backdrop
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={panelRef} id={panelId} tabIndex={-1} role="dialog" aria-modal="true"
      aria-labelledby={titleId} aria-busy={busy}
      className={'ui-drawer' + (wide ? ' ui-drawer-wide' : '') + (className === undefined ? '' : ` ${className}`)}>
      <header className="ui-drawer-head">
        <div>
          <h2 id={titleId}>{title}</h2>
          {subtitle !== undefined && subtitle !== null && <p>{subtitle}</p>}
        </div>
        <button type="button" className="ui-drawer-close" aria-label={closeLabel} disabled={busy}
          onClick={onClose}>×</button>
      </header>
      <div className="ui-drawer-body">{children}</div>
      {footer !== undefined && footer !== null && <footer className="ui-drawer-foot">{footer}</footer>}
    </section>
  </div>;
}
