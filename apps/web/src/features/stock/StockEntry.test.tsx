import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StockEntry from './StockEntry';

const csrf = 'c'.repeat(43);
const north = { id: 3, name: 'Proveedor del norte' };

const supplierRow = (id: number, name: string, kinds: readonly string[], offers: number, retired = false) =>
  JSON.stringify({ id, name, contact: '', retired, kinds, offers });
const defaultSuppliers = [
  supplierRow(3, 'Proveedor del norte', ['battery', 'other'], 4),
  supplierRow(4, 'Baterías Sur', ['battery'], 2),
  supplierRow(6, 'Proveedor retirado', ['battery'], 1, true),
];
const supplierReply = (rows: readonly string[] = defaultSuppliers) => new Response(
  JSON.stringify({ suppliers: rows.map(row => JSON.parse(row) as unknown), page: 1, page_size: 50,
    total_suppliers: rows.length }),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const errorReply = (code: string, status: number) => new Response(JSON.stringify({ error: code }),
  { status, headers: { 'Content-Type': 'application/json' } });

const historyRow = (id: number, note: string, lines: number, units: number, reversedBy: number | null = null,
  supplier: { id: number; name: string } | null = north, reversesEntryId: number | null = null) =>
  JSON.stringify({ id, note, created_at: '2026-05-01T14:20:00Z', supplier, lines, total_units: units,
    reversed_by: reversedBy, reverses_entry_id: reversesEntryId });
const historyReply = (rows: readonly string[], page = 1, pageSize = 25, total = rows.length) => new Response(
  JSON.stringify({ page, page_size: pageSize, total_entries: total,
    entries: rows.map(row => JSON.parse(row) as unknown) }),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const defaultHistoryRows = [
  historyRow(9, 'Remito 0003', 1, 4),
  historyRow(6, 'Remito 0002', 2, 18),
];

const detailLineOf = (variant_id: number, model: string, quantity: number, capacity = '45') =>
  ({ variant_id, kind: 'battery', name: `TOYO · ${model}`, detail: `${capacity} Ah · L`,
    battery: { brand: 'TOYO', model, capacity_ah: capacity, polarity: 'L' as const }, fields: null, quantity });
const detailReply = (overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({
  id: 6, location_id: 1, note: 'Remito 0002', created_at: '2026-05-01T14:20:00Z',
  created_by_account_id: 1, reverses_entry_id: null, reversed_by: null, reason: '', supplier: north,
  lines: [detailLineOf(4, 'NS40ZL', 3, '35'), detailLineOf(9, 'NS60L', 15)], total_units: 18, ...overrides,
}), { status: 200, headers: { 'Content-Type': 'application/json' } });
const counterReply = (overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({
  id: 10, location_id: 1, note: '', created_by_account_id: 1, created_at: '2026-05-01T14:25:00Z',
  supplier: north, lines: [{ variant_id: 4, quantity: -3 }, { variant_id: 9, quantity: -15 }], total_units: -18, ...overrides,
}), { status: 201, headers: { 'Content-Type': 'application/json' } });

function harness(options: {
  suppliers?: () => Response | Promise<Response>;
  history?: (query: URLSearchParams) => Response | Promise<Response>;
  detail?: (id: string) => Response | Promise<Response>;
  reverse?: (target: string, body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/suppliers?')) return options.suppliers?.() ?? supplierReply();
    if (url.startsWith('/api/stock-entries?')) {
      return options.history?.(new URL(url, 'http://localhost').searchParams) ?? historyReply(defaultHistoryRows);
    }
    const reversal = /^\/api\/stock-entries\/([^/]+)\/reverse$/.exec(url);
    if (reversal) return options.reverse?.(reversal[1], String(init.body)) ?? counterReply();
    const detail = /^\/api\/stock-entries\/([^/?]+)$/.exec(url);
    if (detail) return options.detail?.(detail[1]) ?? detailReply({ id: Number(detail[1]) });
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    supplierList: () => calls.filter(call => call.url.startsWith('/api/suppliers?')),
    histories: () => calls.filter(call => call.url.startsWith('/api/stock-entries?')),
    reversals: () => calls.filter(call => call.url.endsWith('/reverse')),
    details: () => calls.filter(call => /^\/api\/stock-entries\/[^/?]+$/.test(call.url)) };
}

const filterPanel = () => screen.getByRole('region', { name: 'Filtros del historial de ingresos' });
const historyPanel = () => screen.getByRole('region', { name: 'Historial de ingresos' });
const supplierSelect = () => within(filterPanel()).getByLabelText('Proveedor') as HTMLSelectElement;
const cell = (row: HTMLElement, label: string) => row.querySelector(`td[data-label="${label}"]`) as HTMLElement;

describe('stock ingress index', () => {
  it('renders the heading, the primary action, the four filters and the first history page', async () => {
    const onNew = vi.fn();
    const h = harness();
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} onNew={onNew} />);
    await screen.findByRole('heading', { name: 'Ingresos al almacén' });
    expect(screen.getByText('ALMACÉN / INGRESOS')).toBeInTheDocument();
    const newButton = screen.getByRole('button', { name: 'Nuevo ingreso' });
    fireEvent.click(newButton);
    expect(onNew).toHaveBeenCalledTimes(1);

    const filters = filterPanel();
    expect(within(filters).getByLabelText('Proveedor')).toBeInTheDocument();
    expect(within(filters).getByLabelText('Desde')).toBeInTheDocument();
    expect(within(filters).getByLabelText('Hasta')).toBeInTheDocument();
    expect(within(filters).getByRole('group', { name: 'Estado' })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: 'Todos' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(filters).getByRole('button', { name: 'Vigentes' })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: 'Revertidos' })).toBeInTheDocument();
    expect(within(filters).getByLabelText('Buscar por nota')).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: 'Limpiar' })).toBeInTheDocument();
    await waitFor(() => expect(within(supplierSelect()).getByRole('option', { name: /^Proveedor del norte/ })).toBeInTheDocument());
    expect(within(supplierSelect()).getByRole('option', { name: 'Todos los proveedores' })).toBeInTheDocument();
    expect(within(supplierSelect()).getByRole('option', { name: /Proveedor retirado/ })).toBeInTheDocument();
    await within(historyPanel()).findByText('#6');
    expect(h.histories()[0].url).toBe('/api/stock-entries?page=1&page_size=25');
    expect(h.supplierList()[0].url).toBe('/api/suppliers?page=1&page_size=50');
  });

  it('renders the dense columns, the state pills and the row actions', async () => {
    const h = harness({ history: () => historyReply([
      historyRow(9, 'Remito 0003', 1, 4, null, { id: 3, name: 'Importadora Andina de Baterías S.R.L.' }),
      historyRow(8, 'Remito 0002', 2, 18, 10),
      historyRow(7, '', 1, -3),
    ]) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#9');
    expect(within(historial).getAllByRole('columnheader').map(head => head.textContent))
      .toEqual(['Fecha', 'Proveedor', 'Nota', 'Líneas', 'Unidades', 'Estado', 'Acción']);
    const rows = within(historial).getAllByRole('row').slice(1) as HTMLElement[];
    expect(rows).toHaveLength(3);
    expect(cell(rows[0], 'Fecha').textContent).toContain('#9');
    const fecha = cell(rows[0], 'Fecha').querySelector('time');
    expect(fecha?.textContent).toBe('01/05/2026 · 10:20');
    expect(fecha).not.toHaveTextContent('hora Bolivia');
    expect(fecha).toHaveAttribute('datetime', '2026-05-01T14:20:00Z');
    expect(cell(rows[0], 'Proveedor').textContent).toBe('Importadora Andina de Baterías S.R.L.');
    expect(cell(rows[0], 'Nota').textContent).toBe('Remito 0003');
    expect(cell(rows[0], 'Líneas').textContent).toBe('1');
    expect(cell(rows[0], 'Unidades').textContent).toBe('4');
    expect(cell(rows[0], 'Estado').textContent).toBe('Vigente');
    expect(within(rows[0]).getByRole('button', { name: 'Ver detalle del ingreso #9' })).toBeInTheDocument();
    expect(within(rows[0]).getByRole('button', { name: 'Anular ingreso #9' })).toBeInTheDocument();
    // A reversed document is marked Revertido and no longer offers its reversal.
    expect(cell(rows[1], 'Estado').textContent).toBe('Revertido');
    expect(within(rows[1]).queryByRole('button', { name: 'Anular ingreso #8' })).not.toBeInTheDocument();
    expect(within(rows[1]).getByRole('button', { name: 'Ver detalle del ingreso #8' })).toBeInTheDocument();
    // A counter-entry is active (no reversed_by) and is never reversible either.
    expect(cell(rows[2], 'Unidades').textContent).toBe('-3');
    expect(within(rows[2]).queryByRole('button', { name: 'Anular ingreso #7' })).not.toBeInTheDocument();
  });

  it('maps every filter in the request and resets the page to 1 when a filter changes', async () => {
    const h = harness({ history: query => historyReply(defaultHistoryRows, Number(query.get('page') ?? '1'),
      Number(query.get('page_size') ?? '25'), 60) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    fireEvent.click(within(historial).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-entries?page=2&page_size=25'));

    await waitFor(() => expect(within(supplierSelect()).getByRole('option', { name: /^Proveedor del norte/ })).toBeInTheDocument());
    fireEvent.change(supplierSelect(), { target: { value: '3' } });
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-entries?supplier_id=3&page=1&page_size=25'));
    fireEvent.change(within(filterPanel()).getByLabelText('Desde'), { target: { value: '2026-11-01' } });
    fireEvent.change(within(filterPanel()).getByLabelText('Hasta'), { target: { value: '2026-11-30' } });
    fireEvent.click(within(filterPanel()).getByRole('button', { name: 'Vigentes' }));
    fireEvent.change(within(filterPanel()).getByLabelText('Buscar por nota'), { target: { value: 'Remito 0002' } });
    await waitFor(() => expect(h.histories().at(-1)?.url)
      .toBe('/api/stock-entries?supplier_id=3&from=2026-11-01&to=2026-11-30&status=active&q=Remito+0002&page=1&page_size=25'));

    // Changing the state filter again still requests page 1 with its own status.
    fireEvent.click(within(filterPanel()).getByRole('button', { name: 'Revertidos' }));
    await waitFor(() => expect(h.histories().at(-1)?.url)
      .toBe('/api/stock-entries?supplier_id=3&from=2026-11-01&to=2026-11-30&status=reversed&q=Remito+0002&page=1&page_size=25'));
    expect(within(filterPanel()).getByRole('button', { name: 'Revertidos' })).toHaveAttribute('aria-pressed', 'true');

    // Clearing restores the unfiltered query and every control.
    fireEvent.click(within(filterPanel()).getByRole('button', { name: 'Limpiar' }));
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-entries?page=1&page_size=25'));
    expect(supplierSelect().value).toBe('');
    expect(within(filterPanel()).getByLabelText('Desde')).toHaveValue('');
    expect(within(filterPanel()).getByLabelText('Hasta')).toHaveValue('');
    expect(within(filterPanel()).getByLabelText('Buscar por nota')).toHaveValue('');
    expect(within(filterPanel()).getByRole('button', { name: 'Todos' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('paginates 10/25/50 and resets to page 1 on a size change', async () => {
    const h = harness({ history: query => historyReply(defaultHistoryRows, Number(query.get('page') ?? '1'),
      Number(query.get('page_size') ?? '25'), 60) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    expect(h.histories()[0].url).toBe('/api/stock-entries?page=1&page_size=25');
    expect(within(historial).getAllByRole('option').map(option => option.textContent)).toEqual(['10', '25', '50']);
    fireEvent.click(within(historial).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-entries?page=2&page_size=25'));
    fireEvent.change(within(historial).getByLabelText('Ingresos por página'), { target: { value: '50' } });
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-entries?page=1&page_size=50'));
    expect(within(historial).getByText('Página 1')).toBeInTheDocument();
    fireEvent.click(within(historial).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-entries?page=2&page_size=50'));
    fireEvent.change(within(historial).getByLabelText('Ingresos por página'), { target: { value: '10' } });
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-entries?page=1&page_size=10'));
  });

  it('distinguishes a warehouse with no documents from no results for the filters', async () => {
    const h = harness({ history: query => query.get('q') === 'nada'
      ? historyReply([], 1, 25, 0) : historyReply([], 1, 25, 0) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    expect(await within(historial).findByText('Todavía no hay ingresos registrados.')).toBeInTheDocument();
    expect(within(historial).queryByRole('table')).not.toBeInTheDocument();
    fireEvent.change(within(filterPanel()).getByLabelText('Buscar por nota'), { target: { value: 'nada' } });
    expect(await within(historial).findByText('Sin resultados para estos filtros.')).toBeInTheDocument();
    expect(within(historial).queryByText('Todavía no hay ingresos registrados.')).not.toBeInTheDocument();
    fireEvent.click(within(filterPanel()).getByRole('button', { name: 'Limpiar' }));
    expect(await within(historial).findByText('Todavía no hay ingresos registrados.')).toBeInTheDocument();
  });

  it('reports the loading and error states and retries the history', async () => {
    let release!: (value: Response) => void;
    let calls = 0;
    const h = harness({ history: () => {
      calls += 1;
      if (calls === 1) return new Promise<Response>(yes => { release = yes; });
      return historyReply(defaultHistoryRows);
    } });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    expect(within(historial).getByRole('status')).toHaveTextContent('Consultando el historial de ingresos');
    await waitFor(() => expect(release).toBeTypeOf('function'));
    release(errorReply('service_unavailable', 503));
    expect(await within(historial).findByRole('alert')).toHaveTextContent('No se pudo consultar el historial de ingresos');
    expect(within(historial).queryByRole('table')).not.toBeInTheDocument();
    fireEvent.click(within(historial).getByRole('button', { name: 'Reintentar historial' }));
    await within(historial).findByText('#6');
    expect(h.histories()).toHaveLength(2);
  });

  it('shows the supplier read failure in the filter without breaking the history', async () => {
    let failing = true;
    const h = harness({ suppliers: () => failing ? errorReply('service_unavailable', 503) : supplierReply() });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const filters = filterPanel();
    expect(await within(filters).findByRole('alert')).toHaveTextContent('No se pudo consultar la lista de proveedores');
    expect(supplierSelect()).toBeDisabled();
    await within(historyPanel()).findByText('#6');
    failing = false;
    fireEvent.click(within(filters).getByRole('button', { name: 'Reintentar proveedores' }));
    await waitFor(() => expect(within(supplierSelect()).getByRole('option', { name: /^Proveedor del norte/ })).toBeInTheDocument());
    expect(supplierSelect()).toBeEnabled();
  });

  it('opens the document detail modal from a row and returns focus on close', async () => {
    const h = harness({ history: () => historyReply([historyRow(6, 'Remito 0002', 2, 18)]) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    const trigger = within(historial).getByRole('button', { name: 'Ver detalle del ingreso #6' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Detalle del ingreso #6' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('status')).toHaveTextContent('Consultando el detalle del ingreso');
    await within(dialog).findByText('TOYO · NS60L');
    expect(h.details().map(call => call.url)).toEqual(['/api/stock-entries/6']);
    const lines = within(dialog).getAllByRole('row').slice(1)
      .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    expect(lines).toEqual([
      ['TOYO · NS40ZL', '35 Ah', 'L', '3'],
      ['TOYO · NS60L', '45 Ah', 'L', '15'],
    ]);
    expect(within(dialog).getByText('2 líneas · 18 unidades')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('term').map(term => term.textContent))
      .toEqual(['Fecha', 'Proveedor', 'Tipo', 'Nota']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('retries a failed detail read inside the modal', async () => {
    let failing = true;
    const h = harness({ history: () => historyReply([historyRow(6, 'Remito 0002', 2, 18)]),
      detail: id => { if (failing) { failing = false; return errorReply('service_unavailable', 503); } return detailReply({ id: Number(id) }); } });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    fireEvent.click(within(historial).getByRole('button', { name: 'Ver detalle del ingreso #6' }));
    const dialog = screen.getByRole('dialog', { name: 'Detalle del ingreso #6' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No pudimos traer el detalle de este ingreso');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reintentar detalle' }));
    await within(dialog).findByText('2 líneas · 18 unidades');
    expect(h.details()).toHaveLength(2);
  });

  it('keeps the reversal modal reachable from the index and records the counter-entry', async () => {
    let reversed = false;
    const h = harness({
      history: () => historyReply(reversed
        ? [historyRow(10, '', 2, -18, null, north), historyRow(6, 'Remito 0002', 2, 18, 10)]
        : [historyRow(6, 'Remito 0002', 2, 18)]),
      reverse: () => { reversed = true; return counterReply(); },
    });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    fireEvent.click(within(historial).getByRole('button', { name: 'Anular ingreso #6' }));
    const dialog = screen.getByRole('dialog', { name: 'Registrar contra-asiento' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText(/documento nuevo con las mismas líneas en negativo/)).toBeInTheDocument();
    expect(within(dialog).getByText(/hereda el proveedor del original/)).toBeInTheDocument();
    const reason = within(dialog).getByLabelText('Motivo del contra-asiento');
    expect(reason).toHaveFocus();
    fireEvent.change(reason, { target: { value: '  error de carga  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' }));
    await waitFor(() => expect(h.reversals()).toHaveLength(1));
    expect(h.reversals()[0].url).toBe('/api/stock-entries/6/reverse');
    expect(h.reversals()[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(JSON.parse(String(h.reversals()[0].init.body))).toEqual({
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/), reason: 'error de carga',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await within(historial).findByText(/Contra-asiento registrado: documento 10 · -18 unidades/)).toBeInTheDocument();
    expect(h.histories().length).toBeGreaterThan(1);
    await within(historial).findByText('#10');
    expect(cell(within(historial).getAllByRole('row')[2] as HTMLElement, 'Estado').textContent).toBe('Revertido');
  });

  it('refuses a blank reversal reason without sending anything', async () => {
    const h = harness({ history: () => historyReply([historyRow(6, 'Remito 0002', 2, 18)]) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    fireEvent.click(within(historial).getByRole('button', { name: 'Anular ingreso #6' }));
    const dialog = screen.getByRole('dialog', { name: 'Registrar contra-asiento' });
    fireEvent.change(within(dialog).getByLabelText('Motivo del contra-asiento'), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('El motivo es obligatorio');
    expect(h.reversals()).toHaveLength(0);
  });
});
