import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PeriodPicker, {
  periodDayText, periodOptionFromWire, type PeriodOption, type PeriodSearchPage,
} from './PeriodPicker';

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

// ---------------------------------------------------------------------------------
// Server-driven mode: fixed anchors on top, debounced server search, paged closed rows
// ---------------------------------------------------------------------------------

const anchors: readonly PeriodOption[] = [
  { token: 'current', label: 'Desde el último corte', description: 'Desde el corte del 22 dic 2026',
    tag: 'Actual', kind: 'current' },
  { token: 'pending', label: 'Pendiente', description: 'Saldo abierto, sin corte',
    tag: 'Saldo abierto', kind: 'pending' },
  { token: 'all', label: 'Todo el historial',
    description: 'Todo lo que la sucursal hizo desde el comienzo', tag: 'Historial', kind: 'all' },
];

const closedRow = (id: number, from = '2026-12-22T12:00:00Z', to = '2027-01-05T12:00:00Z'): PeriodOption => ({
  token: String(id), label: `Rendición #${id}`,
  description: `${periodDayText(from)} → ${periodDayText(to)}`,
  tag: 'Cerrada', kind: 'settlement', from, to,
});

const rows = (count: number, start = count): PeriodOption[] =>
  Array.from({ length: count }, (_, index) => closedRow(start - index));

function ServerHarness({ initial = 'current', offered = anchors, selectedOption, onChange, loadPage }: {
  initial?: string;
  offered?: readonly PeriodOption[];
  selectedOption?: PeriodOption;
  onChange?: (token: string) => void;
  loadPage: (search: string, page: number, signal?: AbortSignal) => Promise<PeriodSearchPage>;
}) {
  const [value, setValue] = useState(initial);
  return <PeriodPicker id="server-period" value={value} anchors={offered}
    selectedOption={selectedOption} loadPage={loadPage}
    onChange={next => { onChange?.(next); setValue(next); }} subtitle="Compras · SUC 1" />;
}

async function flush() {
  await act(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });
}

const activeToken = (dialog: HTMLElement): string | null => {
  const search = within(dialog).getByLabelText('Buscar período');
  const id = search.getAttribute('aria-activedescendant');
  return id === null ? null : document.getElementById(id)?.getAttribute('data-period-token') ?? null;
};

describe('shared PeriodPicker server-driven mode', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('renders the fixed anchors on top and fetches page 1 with an empty query on open', async () => {
    const loader = vi.fn(async () => ({ total: 26, options: rows(12, 26) }));
    render(<ServerHarness loadPage={loader} />);
    fireEvent.click(screen.getByRole('button', { name: /Período/ }));
    const dialog = screen.getByRole('dialog', { name: 'Elegir período' });
    const search = within(dialog).getByLabelText('Buscar período') as HTMLInputElement;
    expect(search).toHaveAttribute('type', 'search');
    expect(search).toHaveAttribute('placeholder', 'Número o fecha — p. ej. 104 o dic 2026');
    expect(within(dialog).getByRole('status')).toHaveTextContent('Buscando rendiciones…');
    // The anchors stay visible while the first page is still on its way.
    expect(within(dialog).getByRole('group', { name: 'Anclas fijas' })).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith('', 1, expect.any(AbortSignal));

    await flush();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Mostrando 1–12 de 26');
    const listed = within(dialog).getAllByRole('option');
    expect(listed.map(option => option.getAttribute('data-period-token')).slice(0, 3))
      .toEqual(['current', 'pending', 'all']);
    expect(listed).toHaveLength(15);
    expect(listed[3]).toHaveTextContent('Rendición #26');
    expect(listed[3]).toHaveTextContent('22 dic 2026 → 5 ene 2027');
    expect(listed[3]).toHaveTextContent('Cerrada');
    // Opening resets the search and positions the active row on the chosen option.
    expect(search.value).toBe('');
    expect(activeToken(dialog)).toBe('current');
    expect(within(dialog).getByRole('button', { name: 'Ver período' })).toBeEnabled();
  });

  it('debounces the server search and ignores an out-of-order answer', async () => {
    vi.useFakeTimers();
    const answers: Array<(page: PeriodSearchPage) => void> = [];
    const loader = vi.fn((_search: string, _page: number, _signal?: AbortSignal) =>
      new Promise<PeriodSearchPage>(resolve => { answers.push(resolve); }));
    render(<ServerHarness loadPage={loader} />);
    fireEvent.click(screen.getByRole('button', { name: /Período/ }));
    answers[0]({ total: 26, options: rows(12, 26) });
    await flush();
    const dialog = screen.getByRole('dialog');
    const search = within(dialog).getByLabelText('Buscar período');

    fireEvent.change(search, { target: { value: '  dic  ' } });
    // While the debounce runs the loading line is stated and the anchors are still there.
    expect(within(dialog).getByRole('status')).toHaveTextContent('Buscando rendiciones…');
    expect(within(dialog).getByText('Pendiente')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(249); });
    expect(loader).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(loader).toHaveBeenLastCalledWith('dic', 1, expect.any(AbortSignal));

    fireEvent.change(search, { target: { value: 'dic 2026' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(loader).toHaveBeenCalledTimes(3);
    expect(loader).toHaveBeenLastCalledWith('dic 2026', 1, expect.any(AbortSignal));

    // The answer of the older query arrives late and is ignored.
    answers[1]({ total: 26, options: [closedRow(3)] });
    await flush();
    expect(within(dialog).queryByText('Rendición #3')).not.toBeInTheDocument();
    answers[2]({ total: 5, options: rows(5, 5) });
    await flush();
    expect(within(dialog).getByText('Rendición #5')).toBeInTheDocument();
    expect(within(dialog).getByRole('status')).toHaveTextContent('5 coincidencias de 5');
    expect(within(dialog).getByText('Pendiente')).toBeInTheDocument();
  });

  it('accumulates pages with Ver más rendiciones and dedupes the appended rows', async () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      const loader = vi.fn(async (_search: string, page: number) => {
        if (page === 1) return { total: 26, options: rows(12, 26) };
        // #15 repeats the last row of page 1; the other eleven are new.
        if (page === 2) return { total: 26, options: [closedRow(15), ...rows(11, 14)] };
        return { total: 26, options: rows(3, 3) };
      });
      render(<ServerHarness loadPage={loader} />);
      fireEvent.click(screen.getByRole('button', { name: /Período/ }));
      await flush();
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByRole('status')).toHaveTextContent('Mostrando 1–12 de 26');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Ver más rendiciones (quedan 14)' }));
      expect(loader).toHaveBeenLastCalledWith('', 2, expect.any(AbortSignal));
      expect(within(dialog).getByRole('status')).toHaveTextContent('Cargando más rendiciones…');
      await flush();
      expect(within(dialog).getByRole('status')).toHaveTextContent('Mostrando 1–23 de 26');
      expect(within(dialog).getAllByRole('option')).toHaveLength(3 + 23);
      expect(within(dialog).getAllByRole('option').filter(option =>
        option.getAttribute('data-period-token') === '15')).toHaveLength(1);
      expect(within(dialog).getByRole('button', { name: 'Ver más rendiciones (quedan 3)' }))
        .toBeInTheDocument();
      // Appending a page scrolls the active row into view.
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Ver más rendiciones (quedan 3)' }));
      await flush();
      expect(within(dialog).getByRole('status')).toHaveTextContent('Mostrando 1–26 de 26');
      expect(within(dialog).queryByRole('button', { name: /Ver más rendiciones/ }))
        .not.toBeInTheDocument();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('states matches while searching and recovers from the empty state with Limpiar búsqueda', async () => {
    vi.useFakeTimers();
    const loader = vi.fn(async (search: string) => {
      if (search === '999') return { total: 0, options: [] };
      if (search === 'dic') return { total: 15, options: rows(12, 104) };
      return { total: 104, options: rows(12, 104) };
    });
    render(<ServerHarness loadPage={loader} />);
    fireEvent.click(screen.getByRole('button', { name: /Período/ }));
    await flush();
    const dialog = screen.getByRole('dialog');
    const search = within(dialog).getByLabelText('Buscar período') as HTMLInputElement;

    fireEvent.change(search, { target: { value: 'dic' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    await flush();
    expect(within(dialog).getByRole('status')).toHaveTextContent('12 coincidencias de 15');
    expect(within(dialog).getByRole('button', { name: 'Ver más rendiciones (quedan 3)' }))
      .toBeInTheDocument();

    fireEvent.change(search, { target: { value: '999' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    await flush();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Sin coincidencias para «999»');
    expect(within(dialog).getByText('No hay rendición que coincida con «999»')).toBeInTheDocument();
    // The anchors are never filtered out by the empty search.
    expect(within(dialog).getByText('Pendiente')).toBeInTheDocument();
    expect(within(dialog).getByText('Todo el historial')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Ver período' })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(search.value).toBe('');
    expect(loader).toHaveBeenLastCalledWith('', 1, expect.any(AbortSignal));
    await flush();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Mostrando 1–12 de 104');
  });

  it('moves the active row with the keyboard, confirms it and closes on Escape', async () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      const onChange = vi.fn();
      const loader = vi.fn(async (search: string): Promise<PeriodSearchPage> =>
        search === ''
          ? { total: 1, options: [closedRow(4, '2026-11-01T12:00:00Z', '2026-11-12T12:00:00Z')] }
          : { total: 0, options: [] });
      render(<ServerHarness initial="4" selectedOption={closedRow(4,
        '2026-11-01T12:00:00Z', '2026-11-12T12:00:00Z')} onChange={onChange} loadPage={loader} />);
      const trigger = screen.getByRole('button', { name: /Período/ });
      expect(trigger).toHaveTextContent('Rendición #4');
      fireEvent.click(trigger);
      let dialog = screen.getByRole('dialog');
      // Nothing is selectable yet while the first page is loading, so the confirm stays disabled.
      expect(within(dialog).getByRole('button', { name: 'Ver Rendición #4' })).toBeDisabled();
      await flush();
      // The active row is positioned on the chosen settlement once its page arrives.
      expect(activeToken(dialog)).toBe('4');
      expect(within(dialog).getByRole('button', { name: 'Ver Rendición #4' })).toBeEnabled();

      const search = within(dialog).getByLabelText('Buscar período');
      fireEvent.keyDown(search, { key: 'ArrowUp' });
      expect(activeToken(dialog)).toBe('all');
      fireEvent.keyDown(search, { key: 'Home' });
      expect(activeToken(dialog)).toBe('current');
      fireEvent.keyDown(search, { key: 'End' });
      expect(activeToken(dialog)).toBe('4');
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
      expect(scroll.mock.contexts.at(-1)).toBe(document.getElementById(
        search.getAttribute('aria-activedescendant') ?? '') ?? undefined);

      fireEvent.keyDown(search, { key: 'Enter' });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith('4');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      fireEvent.click(trigger);
      await flush();
      dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Ver Rendición #4' }));
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      fireEvent.click(trigger);
      await flush();
      dialog = screen.getByRole('dialog');
      fireEvent.keyDown(within(dialog).getByLabelText('Buscar período'), { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(onChange).toHaveBeenCalledTimes(2);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('aborts and ignores the page in flight when the picker closes', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const answers: Array<(page: PeriodSearchPage) => void> = [];
    const loader = vi.fn((_search: string, _page: number, signal?: AbortSignal) => {
      signals.push(signal);
      return new Promise<PeriodSearchPage>(resolve => { answers.push(resolve); });
    });
    render(<ServerHarness loadPage={loader} />);
    fireEvent.click(screen.getByRole('button', { name: /Período/ }));
    const dialog = screen.getByRole('dialog');
    expect(signals[0]?.aborted).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    expect(signals[0]?.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The late answer of the closed dialog is ignored and a reopen asks the server afresh.
    answers[0]({ total: 26, options: rows(12, 26) });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /Período/ }));
    expect(loader).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('dialog')).toHaveTextContent('Buscando rendiciones…');
  });

  it('maps one wire period to the row the selector renders', () => {
    const row = periodOptionFromWire({ kind: 'settlement', closing_id: 104,
      from: '2026-12-22T12:00:00Z', to: '2027-01-05T12:00:00Z', label: 'Rendición #104' });
    expect(row).toMatchObject({ token: '104', label: 'Rendición #104',
      description: '22 dic 2026 → 5 ene 2027', tag: 'Cerrada', kind: 'settlement' });
    expect(row.keywords).toContain('22 dic 2026 → 5 ene 2027');
    const pending = periodOptionFromWire({ kind: 'pending', closing_id: null, from: null, to: null,
      label: 'Pendiente' });
    expect(pending).toMatchObject({ token: 'pending', label: 'Pendiente',
      tag: 'Saldo abierto', kind: 'pending' });
    expect(pending.description).toBeUndefined();
  });
});
