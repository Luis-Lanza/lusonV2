import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Ledger from './Ledger';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** One Bolivia day, as the server places every window it answers on (S7). */
const windowOf = (overrides: Record<string, unknown> = {}) => ({
  from: '2026-03-14T00:00:00-04:00', to: '2026-03-15T00:00:00-04:00', label: '14/03/2026',
  ...overrides,
});

/** A cash entry: the only kind T1 wired, and the only class with a signed amount (S4). */
const cashEntry = (overrides: Record<string, unknown> = {}) => ({
  id: 'cash-118', at: '2026-03-14T18:42:10-04:00', branch: { id: 2, name: 'Sucursal A' },
  kind: 'cash', class: 'entry', concept: 'Gasto: pilas para la radio', author: 'sucursal-a',
  amount: '-25.50', quantity: null, unit: null, code: null, state: null, ...overrides,
});

/** A document: a code and a state and no amount, which is how a cancellation is published (S4). */
const saleDocument = (overrides: Record<string, unknown> = {}) => ({
  id: 'sale-88', at: '2026-03-14T18:04:00-04:00', branch: { id: 2, name: 'Sucursal A' },
  kind: 'sale', class: 'document', concept: 'Venta en efectivo', author: 'marcela',
  amount: null, quantity: null, unit: null, code: 'V-2-000418', state: 'cancelled', ...overrides,
});

/** A stock entry: a signed quantity and its unit, and no money at all (T7). */
const adjustmentEntry = (overrides: Record<string, unknown> = {}) => ({
  id: 'adjustment-6', at: '2026-03-14T17:20:00-04:00', branch: { id: 2, name: 'Sucursal A' },
  kind: 'adjustment', class: 'entry', concept: 'Ajuste: Conteo del turno', author: 'sucursal-a',
  amount: null, quantity: '4', unit: 'unit', code: null, state: null, ...overrides,
});

const answerOf = (lines: readonly unknown[], overrides: Record<string, unknown> = {}) => ({
  window: windowOf(),
  filter: { branch: 'all', branch_name: null, kind: 'all' },
  page: 1, page_size: 25, total: lines.length, lines,
  ...overrides,
});

/** The answer of a screen whose filters are the ones the path states, which is what a read is held to. */
function echo(url: string, lines: readonly unknown[] = []) {
  const params = new URL(url, 'http://localhost').searchParams;
  const branch = params.get('branch');
  return json(answerOf(lines, {
    // The window of the answer is the one the request placed: a range states its own two instants.
    window: windowOf({
      from: params.get('from') ?? '2026-03-14T00:00:00-04:00',
      to: params.get('to') ?? '2026-03-15T00:00:00-04:00',
    }),
    filter: { branch: branch === null ? 'all' : Number(branch),
      branch_name: branch === null ? null : 'Sucursal A', kind: params.get('kind') ?? 'all' },
    total: lines.length,
  }));
}

function setup(reply: (url: string) => Response = () => json(answerOf([cashEntry()]))) {
  const calls: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    calls.push(String(input));
    return reply(String(input));
  });
  render(<Ledger fetcher={fetcher} />);
  return { calls, fetcher };
}

/** The row of one line: the control that unfolds it, which is the disclosure of that line alone. */
const rows = () => screen.getAllByRole('listitem').map(item => within(item).getByRole('button'));

describe('the ledger screen', () => {
  it('states the six facts of an entry and of a document, each in its own class', async () => {
    setup(() => json(answerOf([cashEntry(), saleDocument()])));
    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(2);
    const [entry, sale] = items;
    // An entry: its moment, its branch, its kind, its concept, its author and its signed amount (S3).
    expect(entry).toHaveTextContent('18:42');
    expect(entry).toHaveTextContent('Sucursal A');
    expect(entry).toHaveTextContent('Caja');
    expect(entry).toHaveTextContent('Gasto: pilas para la radio');
    expect(entry).toHaveTextContent('sucursal-a');
    expect(entry).toHaveTextContent('− Bs 25,50');
    // One day of window: the row states the hour and never repeats the day the list already names.
    expect(entry).not.toHaveTextContent('14/03');
    // A document: its code and its state in the place the entry states its amount, and no amount at all.
    expect(sale).toHaveTextContent('V-2-000418');
    expect(sale).toHaveTextContent('Anulada');
    expect(sale).toHaveTextContent('Venta en efectivo');
    expect(sale).not.toHaveTextContent('Bs');
  });

  it('states the signed units of a stock entry and never reads them as money', async () => {
    // T7: an adjustment moves whole units, so the row states them with their unit, formats no `Bs` and
    // carries no money figure at all -- the two shapes are never confused on this screen either.
    setup(() => json(answerOf([adjustmentEntry()])));
    const row = await screen.findByRole('listitem');
    expect(row).toHaveTextContent('Ajuste');
    expect(row).toHaveTextContent('Ajuste: Conteo del turno');
    expect(row).toHaveTextContent('+ 4 unidades');
    expect(row).not.toHaveTextContent('Bs');
    expect(row.textContent).not.toContain('−');
    fireEvent.click(rows()[0]);
    const detail = rows()[0].nextElementSibling as HTMLElement;
    expect(detail).toHaveTextContent('+ 4 unidades');
  });

  it('reads a cancelled document as a document whose state says cancelled', async () => {
    setup(() => json(answerOf([saleDocument({ state: 'cancelled' })])));
    const row = await screen.findByRole('listitem');
    // S4: the cancellation is a state of a document, never a money movement, so the row carries no amount
    // at all -- no figure cell, no balance, no `Bs` and no minus sign of its own.
    expect(row).toHaveTextContent('Anulada');
    expect(row.textContent).not.toContain('−');
    expect(row.querySelector('.ledger-amount')).toBeNull();
    expect(row).not.toHaveTextContent('Bs');
  });

  it('names every state the contract publishes, and never prints its token', async () => {
    // The contract publishes five states of a transfer (`pending`, `approved`, `in_transit`, `received`,
    // `cancelled`) and four of a settlement. A token the map does not know is printed as it arrived, which
    // is how `in_transit` ended up on screen beside «Anulada» and «Registrada»: two vocabularies in one
    // list. Every state of the contract reads in the product's own words.
    const states = ['pending', 'approved', 'in_transit', 'received', 'cancelled',
      'open', 'proposed', 'rejected', 'closed', 'registered', 'reversed', 'reversal'];
    const named: Record<string, string> = {
      pending: 'Pendiente', approved: 'Aprobada', in_transit: 'En tránsito', received: 'Recibida',
      cancelled: 'Anulada', open: 'Abierta', proposed: 'Propuesta', rejected: 'Rechazada',
      closed: 'Cerrada', registered: 'Registrada', reversed: 'Anulada', reversal: 'Contra-documento',
    };
    for (const state of states) {
      setup(() => json(answerOf([saleDocument({ state })])));
      const row = await screen.findByRole('listitem');
      expect(row).toHaveTextContent(named[state]);
      // And the raw token is not what the reader sees, ever.
      expect(row).not.toHaveTextContent(state);
      cleanup();
    }
  });

  it('states the total of the filtered set and offers the next page instead of implying the page is it', async () => {
    const lines = Array.from({ length: 25 }, (_, index) => cashEntry({
      id: `cash-${index + 1}`, at: `2026-03-14T18:${String(index).padStart(2, '0')}:00-04:00`,
    }));
    setup(() => json(answerOf(lines, { total: 57 })));
    expect(await screen.findAllByRole('listitem')).toHaveLength(25);
    // The count is the whole filtered set, said in words beside the page it is not.
    expect(screen.getByText('57 movimientos')).toBeInTheDocument();
    expect(screen.getByText(/Esta página muestra 25 de 57 movimientos/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Página siguiente' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled();
  });

  it('unfolds the detail under the line it belongs to, one line at a time', async () => {
    setup(() => json(answerOf([
      cashEntry(),
      cashEntry({ id: 'cash-119', at: '2026-03-14T17:10:00-04:00', concept: 'Aporte de fondo',
        amount: '3000.00' }),
    ])));
    await screen.findAllByRole('listitem');
    const [first, second] = rows();
    expect(first).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-expanded', 'true');
    // The detail unfolds under its own line and nowhere else: no modal, no navigation (S5).
    const detail = first.nextElementSibling as HTMLElement;
    expect(detail).toHaveAttribute('id', 'ledger-detail-cash-118');
    expect(detail).toHaveTextContent('− Bs 25,50');
    expect(detail).toHaveTextContent('sucursal-a');
    expect(detail).toHaveTextContent('Sucursal A');
    // S5: the drawer's own detail is not re-implemented here, and the note says where it lives.
    expect(detail).toHaveTextContent(/pantalla Caja de la sucursal/);
    expect(detail).toHaveTextContent(/no lo vuelve a escribir/);
    // Opening another line closes the first: one line at a time.
    fireEvent.click(second);
    expect(second).toHaveAttribute('aria-expanded', 'true');
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(first.nextElementSibling?.className).not.toBe('ledger-detail');
  });

  it('names the screen that owns each document instead of re-implementing its detail', async () => {
    setup(() => json(answerOf([saleDocument()])));
    await screen.findAllByRole('listitem');
    fireEvent.click(rows()[0]);
    const detail = rows()[0].nextElementSibling as HTMLElement;
    // S5: the detail of a document is the document that already exists, so the line names the surface
    // that serves it and states only its code and its state.
    expect(detail).toHaveTextContent(/historial de ventas/);
    expect(detail).toHaveTextContent(/no la vuelve a escribir/);
    // Never an empty table: a document with no source has no table to be empty.
    expect(detail.querySelector('table')).toBeNull();
  });

  it('reads immediately on a filter change and restores the default query with «Limpiar filtros»', async () => {
    const { calls } = setup(url => url.includes('kind=cash')
      ? echo(url, [cashEntry()])
      : echo(url, [saleDocument()]));
    await screen.findAllByRole('listitem');
    expect(calls).toEqual(['/api/ledger?window=today&page=1&page_size=25']);
    fireEvent.change(screen.getByLabelText('Qué'), { target: { value: 'cash' } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toBe('/api/ledger?kind=cash&window=today&page=1&page_size=25');
    // The answer replaces the list: the previous lines are not left beside the new ones.
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(screen.getByRole('listitem')).toHaveTextContent('Gasto: pilas para la radio');
    expect(screen.queryByText('Venta en efectivo')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toBe('/api/ledger?window=today&page=1&page_size=25');
    expect((screen.getByLabelText('Qué') as HTMLSelectElement).value).toBe('all');
    expect((screen.getByLabelText('Cuándo') as HTMLSelectElement).value).toBe('today');
  });

  it('keeps the filters and offers to clear them when nothing matched, which is not a refusal', async () => {
    setup(url => echo(url));
    expect(await screen.findByText(/no hay movimientos en ninguna sucursal/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Qué'), { target: { value: 'cash' } });
    // No results is a state of the list, not an empty catalogue: the chosen filter stays visible.
    await screen.findByText(/Ningún movimiento coincide con estos filtros/);
    expect((screen.getByLabelText('Qué') as HTMLSelectElement).value).toBe('cash');
    // The way back sits with the words that state the emptiness, not only in the bar above.
    expect(within(screen.getByText(/Ningún movimiento coincide/)).getByRole('button',
      { name: 'Limpiar filtros' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads a refused read as an alert with Reintentar, never as an empty window', async () => {
    setup(() => json({ error: 'forbidden' }, 403));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No tenés permiso para ver el libro de todo.');
    expect(within(alert).getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    // A refused answer is not an empty one: the words of a window with nothing in it are not stated.
    expect(screen.queryByText(/no hay movimientos/)).toBeNull();
    expect(screen.queryByText(/Ningún movimiento coincide/)).toBeNull();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('refuses a malformed answer whole and paints no rows at all', async () => {
    setup(() => json(answerOf([cashEntry()], { balance: '0.00' })));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Respuesta inválida del servidor.');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByText(/movimientos/)).toBeNull();
  });

  it('states the screen it is: one heading, the read-only pill and no primary action', async () => {
    setup();
    await screen.findAllByRole('listitem');
    expect(screen.getByRole('heading', { level: 1, name: 'Libro de todo' })).toBeInTheDocument();
    expect(screen.getByText('Almacén · solo lectura')).toBeInTheDocument();
    expect(screen.getByText('Solo lectura')).toBeInTheDocument();
    // S7: three filters and never a fourth, all of them inside the bar's form.
    const form = screen.getByRole('form', { name: 'Filtros del libro de todo' });
    expect(within(form).getAllByRole('combobox')).toHaveLength(3);
    expect(within(form).getByLabelText('Sucursal')).toBeInTheDocument();
    // The branch directory of the selector is the answer's own: the branch of the lines it published.
    const branch = within(form).getByLabelText('Sucursal') as HTMLSelectElement;
    expect(within(branch).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Todas las sucursales', 'Sucursal A']);
    // The eight kinds of the contract, in the product's words, and today as the default window.
    const kind = within(form).getByLabelText('Qué') as HTMLSelectElement;
    expect(within(kind).getAllByRole('option').map(option => option.textContent)).toEqual(['Todo',
      'Ventas', 'Compras', 'Transferencias', 'Rendiciones', 'Caja', 'Ajustes', 'Ingresos',
      'Fondo de compras']);
    const when = within(form).getByLabelText('Cuándo') as HTMLSelectElement;
    expect(within(when).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Hoy', 'Ayer', 'Esta semana', 'Un rango…']);
    expect(when.value).toBe('today');
    // S8: the footnote says what the list does not publish, and nothing here is a primary action.
    expect(screen.getByText(/ningún total, ningún saldo/)).toHaveTextContent(/Qué no dice este libro/);
    expect(document.querySelector('button.primary')).toBeNull();
  });

  it('reveals the two days of a range and asks only for a window that has width', async () => {
    const { calls } = setup(url => new URL(url, 'http://localhost').searchParams.get('window') === 'range'
      ? echo(url, [cashEntry({ id: 'cash-200', at: '2026-03-02T09:15:00-04:00' })])
      : echo(url, [cashEntry()]));
    await screen.findAllByRole('listitem');
    fireEvent.change(screen.getByLabelText('Cuándo'), { target: { value: 'range' } });
    // The window is still being typed: nothing is asked for and the refusal says what is missing.
    expect(await screen.findByRole('alert')).toHaveTextContent('Elegí las dos fechas del rango.');
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-03-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-03-02' } });
    await waitFor(() => expect(calls).toHaveLength(2));
    // The last day typed ends where the NEXT Bolivia midnight starts -- the window is half-open -- and the two
    // instants travel percent-encoded, which is the spelling every standard encoder produces for a colon.
    expect(calls[1]).toBe('/api/ledger?window=range&from=2026-03-01T00%3A00%3A00-04%3A00'
      + '&to=2026-03-03T00%3A00%3A00-04%3A00&page=1&page_size=25');
    // A window of more than one day prints the day of every line beside its hour.
    expect(await screen.findByRole('listitem')).toHaveTextContent('02/03');
  });
});
