import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import ConfirmModal from './ConfirmModal';

function Harness({ busy = false, onClose = () => {} }: { busy?: boolean; onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={event => { event.currentTarget.focus(); setOpen(true); }}>Abrir confirmación</button>
    <ConfirmModal open={open} onClose={() => { onClose(); setOpen(false); }} busy={busy}
      title="Retirar CAR NS40ZL"
      actions={<>
        <button type="button" onClick={() => setOpen(false)}>Cancelar</button>
        <button type="button" className="ui-modal-danger">Retirar batería</button>
      </>}>
      <p>La batería sale del catálogo y deja de ofrecerse en el punto de venta.</p>
    </ConfirmModal>
  </>;
}

function CloseHarness() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={event => { event.currentTarget.focus(); setOpen(true); }}>Abrir confirmación</button>
    <ConfirmModal open={open} onClose={() => setOpen(false)} title="Rechazar la propuesta"
      closeLabel="Cerrar la confirmación" initialFocusSelector="#confirm-note"
      actions={<>
        <button type="button" onClick={() => setOpen(false)}>Cancelar</button>
        <button type="button" className="ui-modal-danger">Enviar rechazo</button>
      </>}>
      <label htmlFor="confirm-note">Motivo del rechazo</label>
      <textarea id="confirm-note" />
    </ConfirmModal>
  </>;
}

describe('shared ConfirmModal', () => {
  it('renders a centred labelled dialog with its body and actions', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir confirmación' }));
    const dialog = screen.getByRole('dialog', { name: 'Retirar CAR NS40ZL' });
    expect(dialog.parentElement).toHaveClass('ui-overlay-backdrop', 'ui-modal-backdrop');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent('La batería sale del catálogo');
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retirar batería' })).toBeVisible();
  });

  it('traps focus, closes on Escape and restores focus to the trigger', () => {
    const onClose = vi.fn(() => {});
    render(<Harness onClose={onClose} />);
    const trigger = screen.getByRole('button', { name: 'Abrir confirmación' });
    fireEvent.click(trigger);
    const cancel = screen.getByRole('button', { name: 'Cancelar' });
    const confirm = screen.getByRole('button', { name: 'Retirar batería' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(confirm, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes from a backdrop click and refuses dismissal while busy', () => {
    const onClose = vi.fn(() => {});
    const { rerender } = render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir confirmación' }));
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<Harness busy onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir confirmación' }));
    const dialog = screen.getByRole('dialog', { name: 'Retirar CAR NS40ZL' });
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Retirar batería' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog).toBeVisible();
  });

  it('offers an optional close button and focuses the chosen field, returning focus on close', () => {
    render(<CloseHarness />);
    const trigger = screen.getByRole('button', { name: 'Abrir confirmación' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Rechazar la propuesta' });
    expect(within(dialog).getByLabelText('Motivo del rechazo')).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar la confirmación' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
