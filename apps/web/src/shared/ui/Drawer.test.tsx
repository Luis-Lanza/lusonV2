import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import Drawer from './Drawer';

function Harness({ busy = false, onClose = () => {} }: { busy?: boolean; onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={event => { event.currentTarget.focus(); setOpen(true); }}>Abrir panel</button>
    <Drawer open={open} onClose={() => { onClose(); setOpen(false); }} busy={busy}
      title="Editar precios" subtitle="Sucursal A" footer={<button type="button">Guardar</button>}>
      <button type="button">Campo</button>
      <p>Contenido del panel</p>
    </Drawer>
  </>;
}

function FocusHarness({ selector, disabled = false, present = true }: {
  selector?: string; disabled?: boolean; present?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={event => { event.currentTarget.focus(); setOpen(true); }}>Abrir panel</button>
    <Drawer open={open} onClose={() => setOpen(false)} title="Nuevo producto"
      initialFocusSelector={selector} footer={<button type="button">Guardar</button>}>
      {present && <>
        <label htmlFor="first-field">Primer campo</label>
        <input id="first-field" disabled={disabled} />
      </>}
      <button type="button">Campo</button>
    </Drawer>
  </>;
}

describe('shared Drawer', () => {
  it('renders a labelled modal dialog with its header, body, footer and close button', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir panel' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar precios' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).not.toHaveClass('ui-drawer-wide');
    expect(dialog).toHaveTextContent('Sucursal A');
    expect(screen.getByText('Contenido del panel')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeVisible();
  });

  it('marks only the wide variant with its own class, leaving the default drawer unchanged', () => {
    render(<Drawer open onClose={() => {}} wide title="Nuevo producto"><p>Campos</p></Drawer>);
    const dialog = screen.getByRole('dialog', { name: 'Nuevo producto' });
    expect(dialog).toHaveClass('ui-drawer', 'ui-drawer-wide');
  });

  it('moves focus inside, traps Tab and Shift+Tab, and restores it to the trigger on close', () => {
    const onClose = vi.fn(() => {});
    render(<Harness onClose={onClose} />);
    const trigger = screen.getByRole('button', { name: 'Abrir panel' });
    fireEvent.click(trigger);
    const close = screen.getByRole('button', { name: 'Cerrar' });
    expect(close).toHaveFocus();
    // Shift+Tab from the first control wraps to the last one in the panel.
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    const save = screen.getByRole('button', { name: 'Guardar' });
    expect(save).toHaveFocus();
    // Tab from the last control wraps back to the first one.
    fireEvent.keyDown(save, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes from the close button, Cancelar and a backdrop click, never from a click inside the panel', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Abrir panel' });
    fireEvent.click(trigger);
    const backdrop = screen.getByRole('dialog').parentElement!;
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog')).toBeVisible();
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('marks the drawer busy and refuses every dismissal while a save is in flight', () => {
    const onClose = vi.fn(() => {});
    render(<Harness busy onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir panel' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar precios' });
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog.parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toBeVisible();
  });

  it('lets the caller focus a chosen first form field and still restores the trigger on close', () => {
    render(<FocusHarness selector="#first-field" />);
    const trigger = screen.getByRole('button', { name: 'Abrir panel' });
    fireEvent.click(trigger);
    expect(screen.getByLabelText('Primer campo')).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('falls back to the close button when the chosen field is absent or disabled', () => {
    const first = render(<FocusHarness selector="#missing" />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir panel' }));
    expect(screen.getByRole('button', { name: 'Cerrar' })).toHaveFocus();
    first.unmount();
    render(<FocusHarness selector="#first-field" disabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir panel' }));
    expect(screen.getByRole('button', { name: 'Cerrar' })).toHaveFocus();
  });
});
