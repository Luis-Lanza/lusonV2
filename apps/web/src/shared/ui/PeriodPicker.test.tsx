import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import PeriodPicker, { type PeriodOption } from './PeriodPicker';

const live: PeriodOption = {
  token: 'live',
  label: 'En curso · desde el último corte',
  description: 'En vivo hasta el próximo corte',
  tag: 'Actual',
  keywords: 'en curso actual live',
};

const options: readonly PeriodOption[] = [
  {
    token: '4',
    label: 'Rendición #4',
    description: '1 nov 2026 → 12 nov 2026',
    tag: 'Cerrada',
    keywords: '1 nov 2026 12 nov 2026 2026-11-01 2026-11-12',
  },
  {
    token: '3',
    label: 'Rendición #3',
    description: '1 oct 2026 → 20 oct 2026',
    tag: 'Cerrada',
    keywords: '1 oct 2026 20 oct 2026 2026-10-01 2026-10-20',
  },
];

function Harness({ initial = 'live', offered = options, pinned = live,
  onChange = () => {} }: {
  initial?: string;
  offered?: readonly PeriodOption[];
  pinned?: PeriodOption;
  onChange?: (token: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return <PeriodPicker id="test-period" value={value} pinned={pinned} options={offered}
    onChange={next => { onChange(next); setValue(next); }} />;
}

describe('shared PeriodPicker', () => {
  it('opens from the trigger with focus inside and lists the pinned live entry first', () => {
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: /Período/ });
    expect(trigger).toHaveTextContent('En curso · desde el último corte');
    expect(trigger).toHaveAttribute('data-period-token', 'live');
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Elegir período' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveClass('ui-modal', 'ui-period-modal');
    expect(screen.getByLabelText('Buscar período')).toHaveFocus();
    const list = within(dialog).getByRole('listbox', { name: 'Períodos publicados' });
    expect(list).toHaveClass('ui-period-list');
    const listed = within(dialog).getAllByRole('option');
    expect(listed.map(option => option.getAttribute('data-period-token'))).toEqual(['live', '4', '3']);
    expect(listed[0]).toHaveTextContent('En curso · desde el último corte');
    expect(listed[0]).toHaveAttribute('aria-selected', 'true');
    expect(listed[0]).toHaveAttribute('aria-current', 'true');
    expect(listed[1]).toHaveAttribute('aria-selected', 'false');
    expect(within(dialog).getByText(/Mostrando/)).toHaveTextContent(
      'Mostrando 3 de 3 períodos · ↑↓ para mover, Enter para elegir');
  });

  it('filters the options literally as you type and shows the empty state with a clear button', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /Período/ }));
    const dialog = screen.getByRole('dialog', { name: 'Elegir período' });
    const search = screen.getByLabelText('Buscar período') as HTMLInputElement;

    fireEvent.change(search, { target: { value: 'nov' } });
    expect(within(dialog).getAllByRole('option').map(option => option.getAttribute('data-period-token')))
      .toEqual(['4']);
    expect(within(dialog).queryByText('Rendición #3')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Mostrando/)).toHaveTextContent('Mostrando 1 de 3 períodos');

    // The match is case-insensitive but literal: the whole phrase has to appear in the option.
    fireEvent.change(search, { target: { value: 'RENDICIÓN #3' } });
    expect(within(dialog).getAllByRole('option').map(option => option.getAttribute('data-period-token')))
      .toEqual(['3']);
    fireEvent.change(search, { target: { value: 'diciembre' } });
    expect(within(dialog).queryAllByRole('option')).toHaveLength(0);
    expect(within(dialog).getByText('Sin coincidencias')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(search.value).toBe('');
    expect(search).toHaveFocus();
    expect(within(dialog).getAllByRole('option')).toHaveLength(3);
  });

  it('navigates with arrow keys and picks the active option with Enter, returning focus', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: /Período/ });
    trigger.focus();
    fireEvent.click(trigger);
    const search = screen.getByLabelText('Buscar período');

    fireEvent.keyDown(search, { key: 'ArrowUp' }); // wraps from the first option to the last
    fireEvent.keyDown(search, { key: 'ArrowDown' }); // wraps back to the pinned entry
    fireEvent.keyDown(search, { key: 'ArrowDown' }); // Rendición #4
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('4');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveTextContent('Rendición #4');
    expect(trigger).toHaveFocus();
  });

  it('picks an option with a click and closes the modal', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: /Período/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Elegir período' });
    fireEvent.click(within(dialog).getByRole('option', { name: /Rendición #3/ }));

    expect(onChange).toHaveBeenCalledWith('3');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveTextContent('Rendición #3');
    expect(trigger).toHaveAttribute('data-period-token', '3');
    expect(trigger).toHaveFocus();
  });

  it('closes on Escape, the close button and a backdrop click without choosing, and traps Tab', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: /Período/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Elegir período' });
    const close = within(dialog).getByRole('button', { name: 'Cerrar' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancelar' });
    close.focus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog', { name: 'Elegir período' })).toBeVisible();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not present a selected token it was never offered as chosen', () => {
    const onChange = vi.fn();
    render(<Harness initial="999" onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: /Período/ });
    expect(trigger).toHaveTextContent('Elegí un período');
    expect(trigger).toHaveAttribute('data-period-token', '');
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Elegir período' });
    expect(within(dialog).getAllByRole('option').every(option =>
      option.getAttribute('aria-selected') === 'false')).toBe(true);
    fireEvent.click(within(dialog).getByRole('option', { name: /Rendición #4/ }));
    expect(onChange).toHaveBeenCalledWith('4');
    expect(trigger).toHaveTextContent('Rendición #4');
  });
});
