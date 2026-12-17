import { useEffect, useRef, type RefObject } from 'react';

/**
 * The shared modal/drawer keyboard contract: focus moves inside the panel when it opens,
 * Tab and Shift+Tab stay trapped in it, Escape asks to close it unless a write is busy,
 * and closing gives focus back to the control that opened it.
 */
const focusable = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialogFocus(open: boolean, panelRef: RefObject<HTMLElement | null>,
  busy: boolean, onClose: () => void, initialFocusSelector?: string) {
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel === null) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const controls = () => [...panel.querySelectorAll<HTMLElement>(focusable)]
      .filter(element => element.getAttribute('aria-hidden') !== 'true' && !element.closest('[hidden]'));

    const items = controls();
    let preferred: HTMLElement | null = null;
    if (initialFocusSelector !== undefined) {
      try { preferred = panel.querySelector<HTMLElement>(initialFocusSelector); } catch { preferred = null; }
    }
    const initial = preferred !== null && items.includes(preferred) ? preferred : items[0] ?? panel;
    initial.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!busyRef.current) closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = controls();
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const active = document.activeElement;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey) {
        if (active === first || active === panel || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || active === panel || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previous !== null && previous.isConnected) previous.focus();
    };
  }, [open, panelRef, initialFocusSelector]);
}
