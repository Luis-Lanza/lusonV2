import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Location } from '../../domains/model';
import StockAdjustment, { type StockAdjustmentRealtime } from './StockAdjustment';
import { stockAdjustmentApplyMessages, stockAdjustmentReversalMessages } from './stockAdjustmentModel';

const csrf = 'c'.repeat(43);
const motive = 'Conteo físico periódico';
// La pantalla del ajuste sirve al Almacén y a cada sucursal (S36): el local es el de la sesión.
const warehouse: Location = { id: 1, name: 'Almacén' };
const branch: Location = { id: 2, name: 'Sucursal A' };
const mount = (fetcher: typeof fetch, options: { location?: Location; realtime?: StockAdjustmentRealtime } = {}) =>
  render(<StockAdjustment csrf={csrf} fetcher={fetcher} location={options.location ?? warehouse}
    realtime={options.realtime} />);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const errorReply = (code: string, status: number) => json(JSON.stringify({ error: code }), status);

const catalogItem = (variant_id: number, model: string, capacity = '35', polarity = 'L', brand = 'TOYO') => ({
  variant_id, catalog_entry_id: 1, kind: 'battery', name: `${brand} · ${model}`, detail: `${capacity} Ah · ${polarity}`,
  battery: { brand, model, capacity_ah: capacity, polarity }, fields: null });
const productItem = (variant_id: number, name: string, detail: string) => ({
  variant_id, catalog_entry_id: 3, kind: 'other', name, detail, battery: null,
  fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }] });
const catalogReply = (items: readonly Record<string, unknown>[], page = 1, total = items.length) =>
  json(JSON.stringify({ page, page_size: 25, total_variants: total, items }));
const defaultCatalog = [
  catalogItem(4, 'NS40ZL', '35', 'L', 'CAR'), catalogItem(7, 'NS60L', '45', 'L'),
];
const defaultProducts = [
  productItem(191, 'Agua acidulada', 'volumen en L: 5 L'),
  productItem(192, 'Electrolito preparado', 'volumen en L: 5 L'),
];
const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 5, reason: 'Merma o rotura', detail: '', created_at: '2026-11-02T09:12:00Z', kind: 'battery',
  lines: 1, total_difference: 0, reverses_adjustment_id: null, reversed_by: null, ...overrides });
const historyReply = (rows: readonly Record<string, unknown>[], page = 1, pageSize = 25, total = rows.length) => json(JSON.stringify({
  page, page_size: pageSize, total_adjustments: total, adjustments: rows }));
const defaultHistory = [
  summary({ id: 8, reason: 'Otro', detail: '', lines: 1, total_difference: 4, reverses_adjustment_id: 7 }),
  summary({ id: 7, reason: motive, detail: 'pasillo 2', lines: 1, total_difference: -4, reversed_by: 8 }),
  summary({ id: 6, reason: motive, detail: '', lines: 1, total_difference: -4 }),
  summary({ id: 5 }),
];
const detailLine = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 7, catalog_entry_id: 2, kind: 'battery', name: 'TOYO · NS60L', detail: '45 Ah · L',
  battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'L' }, fields: null,
  expected_quantity: 18, counted_quantity: 14, difference: -4, ...overrides });
const productDetailLine = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 191, catalog_entry_id: 3, kind: 'other', name: 'Agua acidulada',
  detail: 'volumen en L: 5 L', battery: null,
  fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
  expected_quantity: 4, counted_quantity: 7, difference: 3, ...overrides });
const detailReply = (overrides: Record<string, unknown> = {}) => json(JSON.stringify({
  id: 6, location_id: 1, reason: motive, detail: 'pasillo 2', created_at: '2026-11-02T09:12:00Z',
  created_by_account_id: 1, reverses_adjustment_id: null, reversed_by: null, reversed_by_reason: '',
  lines: [detailLine()], total_difference: -4, ...overrides }));
const detailsFor = (id: number) => id === 8
  ? detailReply({ id: 8, reason: 'Otro', detail: '', created_at: '2026-11-03T10:00:00Z', reverses_adjustment_id: 7,
    lines: [detailLine({ expected_quantity: 14, counted_quantity: 18, difference: 4 })], total_difference: 4 })
  : id === 7
    ? detailReply({ id: 7, detail: 'pasillo 2', reversed_by: 8, reversed_by_reason: 'Otro' })
    : id === 10
      ? detailReply({ id: 10, reason: 'Diferencia detectada en preparación', detail: '',
        reverses_adjustment_id: 6, lines: [detailLine({ expected_quantity: 14, counted_quantity: 18, difference: 4 })],
        total_difference: 4 })
      : id === 9
    ? detailReply({ id: 9, reason: motive, detail: '', created_at: '2026-11-05T14:20:00Z',
      lines: [detailLine({ variant_id: 4, catalog_entry_id: 1, name: 'CAR · NS40ZL', detail: '35 Ah · L',
        battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' },
        expected_quantity: 18, counted_quantity: 12, difference: -6 }),
      detailLine({ variant_id: 7, expected_quantity: 0, counted_quantity: 0, difference: 0 })], total_difference: -6 })
    : id === 11
      ? detailReply({ id: 11, reason: motive, detail: '', created_at: '2026-11-05T14:20:00Z',
        lines: [productDetailLine()], total_difference: 3 })
    : id === 6
      ? detailReply()
      : detailReply({ id, reason: 'Merma o rotura', detail: '',
        lines: [detailLine({ expected_quantity: 6, counted_quantity: 6, difference: 0 })], total_difference: 0 });
const createdReply = (locationID = 1) => json(JSON.stringify({
  id: 9, location_id: locationID, reason: motive, detail: '', created_by_account_id: 1,
  created_at: '2026-11-05T14:20:00Z', reverses_adjustment_id: null,
  lines: [{ variant_id: 4, expected_quantity: 18, counted_quantity: 12, difference: -6 },
    { variant_id: 7, expected_quantity: 0, counted_quantity: 0, difference: 0 }],
  total_difference: -6,
}), 201);
const counterReply = (reason = 'Otro') => json(JSON.stringify({
  id: 10, location_id: 1, reason, detail: '', created_by_account_id: 1,
  created_at: '2026-11-05T14:30:00Z', reverses_adjustment_id: 6,
  lines: [{ variant_id: 7, expected_quantity: 14, counted_quantity: 18, difference: 4 }], total_difference: 4,
}), 201);

function harness(options: {
  catalog?: (search: string, kind: string, page: number) => Response | Promise<Response>;
  history?: (query: URLSearchParams) => Response | Promise<Response>;
  create?: (body: string) => Response | Promise<Response>;
  detail?: (id: string) => Response | Promise<Response>;
  reverse?: (id: string, body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/stock-adjustments/catalog?')) {
      const query = new URL(url, 'http://localhost').searchParams;
      const search = query.get('search') ?? '';
      const kind = query.get('kind') ?? '';
      const page = Number(query.get('page') ?? '1');
      return options.catalog?.(search, kind, page) ?? (kind === 'other'
        ? catalogReply(search === 'nada' ? [] : defaultProducts)
        : catalogReply(search === 'NS60'
          ? [catalogItem(7, 'NS60L', '45')] : search === 'nada' ? [] : defaultCatalog));
    }
    if (url.startsWith('/api/stock-adjustments?')) {
      return options.history?.(new URL(url, 'http://localhost').searchParams) ?? historyReply(defaultHistory);
    }
    if (url === '/api/stock-adjustments') return options.create?.(String(init.body)) ?? createdReply();
    const reversal = /^\/api\/stock-adjustments\/([^/]+)\/reverse$/.exec(url);
    if (reversal) return options.reverse?.(reversal[1], String(init.body)) ?? counterReply();
    const detail = /^\/api\/stock-adjustments\/([^/?]+)$/.exec(url);
    if (detail) return options.detail?.(detail[1]) ?? detailsFor(Number(detail[1]));
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    histories: () => calls.filter(call => call.url.startsWith('/api/stock-adjustments?')),
    catalogs: () => calls.filter(call => call.url.startsWith('/api/stock-adjustments/catalog?')),
    details: () => calls.filter(call => /^\/api\/stock-adjustments\/[^/?]+$/.test(call.url)),
    posts: () => calls.filter(call => call.url === '/api/stock-adjustments'),
    reversals: () => calls.filter(call => call.url.endsWith('/reverse')) };
}
const historial = () => screen.getByRole('region', { name: 'Documentos' });
const rowOf = (id: number) => historial().querySelector<HTMLElement>(`tr[data-adjustment-id="${id}"]`)!;
const cellsOf = (row: HTMLElement) => within(row).getAllByRole('cell').map(cell => cell.textContent);
const disclosure = (id: number) => within(rowOf(id)).getByRole('button', { name: `#${id}` });
async function ready(h: ReturnType<typeof harness>, location: Location = warehouse) {
  mount(h.fetcher, { location });
  await within(historial()).findByText('#6');
}
const openDrawer = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Nuevo ajuste' }));
  return screen.getByRole('dialog', { name: 'Nuevo ajuste' });
};
const countedBox = (drawer: HTMLElement, label: string) => within(drawer).getByLabelText(`Contado de ${label}`);
const reviewButton = (drawer: HTMLElement) => within(drawer).getByRole('button', { name: /Revisar líneas contadas/ });
const applyButton = (drawer: HTMLElement) => within(drawer).getByRole('button', { name: 'Aplicar ajuste' });
const reviewLines = (drawer: HTMLElement) => fireEvent.click(reviewButton(drawer));
const historyStatus = () => within(historial()).getByRole('status');
const documentDialog = (id: number) => screen.getByRole('dialog', { name: `Ajuste #${id}` });

describe('adjustment history', () => {
  it('lists the newest document first with its state, line count and difference', async () => {
    const h = harness();
    await ready(h);
    const rows = within(historial()).getAllByRole('row').slice(1);
    expect(rows.map(row => row.getAttribute('data-adjustment-id'))).toEqual(['8', '7', '6', '5']);
    expect(cellsOf(rowOf(8))).toMatchObject({ 0: '#8', 1: 'Baterías', 3: 'Otro', 4: '1', 5: '+4', 6: 'Contra-asiento' });
    expect(cellsOf(rowOf(7))[6]).toBe('Revertido');
    expect(cellsOf(rowOf(6))[6]).toBe('Aplicado');
    expect(cellsOf(rowOf(5))[6]).toBe('Aplicado');
    expect(cellsOf(rowOf(5))[5]).toBe('0');
    expect(cellsOf(rowOf(6))[2]).toContain('2026');
    expect(h.histories()[0].url).toBe('/api/stock-adjustments?page=1&page_size=25');
    expect(h.histories()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  });

  // The history is one list of both kinds, and the kind of every row is the
  // server's own derivation from that document's lines.
  it('names the kind of every document in the same list', async () => {
    const h = harness({ history: () => historyReply([
      summary({ id: 8, kind: 'other', total_difference: 3 }),
      summary({ id: 7, kind: 'battery', total_difference: -4 }),
      summary({ id: 6, kind: null, total_difference: 0 }),
    ]) });
    await ready(h);
    const rows = within(historial()).getAllByRole('row').slice(1);
    expect(rows.map(row => row.getAttribute('data-adjustment-id'))).toEqual(['8', '7', '6']);
    expect(rows.map(row => cellsOf(row)[1])).toEqual(['Otros productos', 'Baterías', '—']);
    expect(within(historial()).getByRole('columnheader', { name: 'Tipo' })).toBeInTheDocument();
    expect(h.histories()).toHaveLength(1);
  });

  it('keeps the history copy word for word', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByText('Cada ajuste es un documento inmutable con el esperado, lo contado y la diferencia. Las correcciones son contra-asientos.'))
      .toBeInTheDocument();
  });

  // A product document reads back through the identity union: its line shows the
  // product name and detail instead of blank battery cells.
  it('reads a product document through its own identity without battery cells', async () => {
    const h = harness({ history: () => historyReply([summary({ id: 11, kind: 'other', total_difference: 3 })]) });
    mount(h.fetcher);
    await within(historial()).findByText('#11');
    fireEvent.click(disclosure(11));
    const panel = document.getElementById('adjustment-lines-11')!;
    expect(await within(panel).findByText('Agua acidulada')).toBeInTheDocument();
    expect(within(panel).getAllByRole('columnheader').map(cell => cell.textContent))
      .toEqual(['Producto', 'Detalle', 'Esperado', 'Contado', 'Diferencia']);
    const lines = within(panel).getAllByRole('row').slice(1)
      .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    expect(lines).toEqual([['Agua acidulada', 'volumen en L: 5 L', '4', '7', '+3']]);
  });

  // The baseline binary accepted a document whose lines mixed a battery and a
  // product, so such documents exist in a real database and the history honestly
  // publishes no kind for them. Its panel renders every persisted line by its own
  // identity instead of choosing one table shape from the first line: the battery
  // line keeps its battery cells, the product line its name and detail, and no
  // line of the document is dropped.
  it('renders every line of a mixed document by its own identity', async () => {
    const h = harness({
      history: () => historyReply([summary({ id: 12, kind: null, lines: 2, total_difference: 0 })]),
      detail: () => detailReply({ id: 12, created_at: '2026-11-06T10:00:00Z', lines: [
        detailLine({ expected_quantity: 13, counted_quantity: 10, difference: -3 }),
        productDetailLine({ expected_quantity: 4, counted_quantity: 7, difference: 3 })],
      total_difference: 0 }),
    });
    mount(h.fetcher);
    await within(historial()).findByText('#12');
    // The history states that the kind of this document is unknown, never a guess,
    // and it reports both persisted lines.
    expect(cellsOf(rowOf(12))[1]).toBe('—');
    expect(cellsOf(rowOf(12))[4]).toBe('2');
    fireEvent.click(disclosure(12));
    const panel = document.getElementById('adjustment-lines-12')!;
    expect(await within(panel).findByText('TOYO · NS60L')).toBeInTheDocument();
    expect(within(panel).getByText('Agua acidulada')).toBeInTheDocument();
    const batteries = panel.querySelector<HTMLElement>('table[data-kind="battery"]')!;
    const products = panel.querySelector<HTMLElement>('table[data-kind="other"]')!;
    expect(batteries).not.toBeNull();
    expect(products).not.toBeNull();
    expect(within(batteries).getAllByRole('columnheader').map(cell => cell.textContent))
      .toEqual(['Producto', 'Capacidad', 'Polaridad', 'Esperado', 'Contado', 'Diferencia']);
    expect(within(products).getAllByRole('columnheader').map(cell => cell.textContent))
      .toEqual(['Producto', 'Detalle', 'Esperado', 'Contado', 'Diferencia']);
    const linesOf = (table: HTMLElement) => within(table).getAllByRole('row').slice(1)
      .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    expect(linesOf(batteries)).toEqual([['TOYO · NS60L', '45 Ah', 'L', '13', '10', '-3']]);
    expect(linesOf(products)).toEqual([['Agua acidulada', 'volumen en L: 5 L', '4', '7', '+3']]);
    // Two lines were persisted and two are on screen: nothing is hidden and no
    // battery cell is invented for the product.
    expect(within(panel).getAllByRole('row')).toHaveLength(4);
    expect(panel.querySelector('table[data-kind="other"]')!.textContent).not.toContain('45 Ah');
  });

  it('opens a document in a side drawer with expected, counted and difference', async () => {
    const h = harness();
    await ready(h);
    expect(document.getElementById('adjustment-lines-6')).toBeNull();
    fireEvent.click(disclosure(6));
    expect(disclosure(6)).toHaveAttribute('aria-expanded', 'true');
    const dialog = documentDialog(6);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(document.getElementById('adjustment-lines-6')).toBe(dialog);
    expect(await within(dialog).findByText('TOYO · NS60L')).toBeInTheDocument();
    expect(h.details().map(call => call.url)).toEqual(['/api/stock-adjustments/6']);
    const lines = within(dialog).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    expect(lines).toEqual([['TOYO · NS60L', '45 Ah', 'L', '18', '14', '-4']]);
    expect(within(dialog).getByText(/El esperado es la foto del momento del ajuste/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    expect(document.getElementById('adjustment-lines-6')).toBeNull();
    expect(disclosure(6)).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the document drawer by clicking its backdrop, never from inside the drawer', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(disclosure(6));
    const dialog = documentDialog(6);
    expect(await within(dialog).findByText('TOYO · NS60L')).toBeInTheDocument();
    const backdrop = dialog.parentElement as HTMLElement;
    expect(backdrop).toHaveClass('adjustment-drawer-backdrop');
    // A click inside the panel never closes it, not even over the backdrop wrapper.
    fireEvent.click(within(dialog).getByText('TOYO · NS60L'));
    expect(document.getElementById('adjustment-lines-6')).toBe(dialog);
    fireEvent.click(backdrop);
    expect(document.getElementById('adjustment-lines-6')).toBeNull();
    expect(disclosure(6)).toHaveAttribute('aria-expanded', 'false');
    expect(disclosure(6)).toHaveFocus();
  });

  it('searches the lines of the open document and counts them live', async () => {
    const h = harness({
      history: () => historyReply([summary({ id: 9, reason: motive, detail: 'pasillo 2', lines: 2, total_difference: -6 })]),
      detail: () => detailReply({ id: 9, reason: motive, detail: 'pasillo 2', created_at: '2026-11-05T14:20:00Z',
        lines: [
          detailLine({ variant_id: 4, catalog_entry_id: 1, name: 'CAR · NS40ZL', detail: '35 Ah · L',
            battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' },
            expected_quantity: 18, counted_quantity: 12, difference: -6 }),
          detailLine({ variant_id: 7, expected_quantity: 0, counted_quantity: 0, difference: 0 }),
        ], total_difference: -6 }),
    });
    mount(h.fetcher);
    await within(historial()).findByText('#9');
    fireEvent.click(disclosure(9));
    const dialog = documentDialog(9);
    expect(await within(dialog).findByText('CAR · NS40ZL')).toBeInTheDocument();
    // The summary names the document, kind, motive, detail and total difference.
    expect(within(dialog).getByText('Documento')).toBeInTheDocument();
    expect(within(dialog).getByText('Fecha')).toBeInTheDocument();
    expect(within(dialog).getByText('Motivo')).toBeInTheDocument();
    expect(within(dialog).getByText('Detalle')).toBeInTheDocument();
    expect(within(dialog).getByText('Diferencia total')).toBeInTheDocument();
    expect(within(dialog).getByText('pasillo 2')).toBeInTheDocument();
    expect(within(dialog).getByText('2 líneas')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Buscar línea'), { target: { value: 'NS60' } });
    expect(within(dialog).queryByText('CAR · NS40ZL')).not.toBeInTheDocument();
    expect(within(dialog).getByText('TOYO · NS60L')).toBeInTheDocument();
    expect(within(dialog).getByText('1 de 2 líneas')).toBeInTheDocument();
    // Escape closes the drawer and returns focus to the row button that opened it.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(document.getElementById('adjustment-lines-9')).toBeNull();
    expect(disclosure(9)).toHaveAttribute('aria-expanded', 'false');
    expect(disclosure(9)).toHaveFocus();
  });

  it('filters the loaded page by search and kind and says so honestly', async () => {
    const h = harness({ history: () => historyReply([
      summary({ id: 8, reason: 'Otro', detail: '', lines: 1, total_difference: 4, kind: 'other', reverses_adjustment_id: 7 }),
      summary({ id: 7, reason: motive, detail: 'pasillo 2', lines: 1, total_difference: -4, reversed_by: 8 }),
      summary({ id: 6, reason: motive, detail: '', lines: 1, total_difference: -4 }),
      summary({ id: 5, reason: 'Merma o rotura', detail: '', lines: 1, total_difference: 0, kind: 'other' }),
    ]) });
    await ready(h);
    const search_ = within(historial()).getByLabelText('Buscar documento');
    const kind = within(historial()).getByLabelText('Tipo');
    expect(within(historial()).getByText('4 documentos')).toBeInTheDocument();
    fireEvent.change(search_, { target: { value: 'pasillo' } });
    expect(within(historial()).queryByText('#6')).not.toBeInTheDocument();
    expect(within(historial()).getByText('#7')).toBeInTheDocument();
    expect(within(historial()).getByText('1 de 4 documentos en esta página')).toBeInTheDocument();
    fireEvent.change(search_, { target: { value: '' } });
    fireEvent.change(kind, { target: { value: 'other' } });
    expect(within(historial()).getByText('#8')).toBeInTheDocument();
    expect(within(historial()).getByText('#5')).toBeInTheDocument();
    expect(within(historial()).queryByText('#6')).not.toBeInTheDocument();
    expect(within(historial()).getByText('2 de 4 documentos en esta página')).toBeInTheDocument();
    fireEvent.change(kind, { target: { value: 'all' } });
    expect(within(historial()).getByText('4 documentos')).toBeInTheDocument();
    expect(within(historial()).getByText('#6')).toBeInTheDocument();
    expect(h.histories()).toHaveLength(1);
  });

  it('keeps the counter-entry cross-reference in both directions', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(disclosure(7));
    const reversed = document.getElementById('adjustment-lines-7')!;
    expect(await within(reversed).findByText(
      'Revertido por el contra-asiento #8 · motivo: “Otro”.')).toBeInTheDocument();
    fireEvent.click(disclosure(8));
    const counter = document.getElementById('adjustment-lines-8')!;
    expect(await within(counter).findByText('Contra-asiento del documento #7.')).toBeInTheDocument();
    // A counter-entry is never described as reversed, so it reports no counter motive.
    expect(within(counter).queryByText(/Revertido por el contra-asiento/)).not.toBeInTheDocument();
    const lines = within(counter).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[4].textContent);
    expect(lines).toEqual(['18']);
    expect(within(counter).getByText('Otro')).toBeInTheDocument();
  });

  it('opens a document when its row is clicked, not only its disclosure', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(rowOf(5));
    expect(disclosure(5)).toHaveAttribute('aria-expanded', 'true');
    expect(await within(document.getElementById('adjustment-lines-5')!).findByText('TOYO · NS60L')).toBeInTheDocument();
    fireEvent.click(rowOf(5));
    expect(document.getElementById('adjustment-lines-5')).toBeNull();
  });

  it('pages the history and reads another page size', async () => {
    const h = harness({ history: query => historyReply(defaultHistory, Number(query.get('page')),
      Number(query.get('page_size')), 60) });
    await ready(h);
    expect(h.histories()[0].url).toBe('/api/stock-adjustments?page=1&page_size=25');
    fireEvent.click(within(historial()).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-adjustments?page=2&page_size=25'));
    expect(within(historial()).getByText('Página 2')).toBeInTheDocument();
    fireEvent.change(within(historial()).getByLabelText('Ajustes por página'), { target: { value: '50' } });
    await waitFor(() => expect(h.histories().at(-1)?.url).toBe('/api/stock-adjustments?page=1&page_size=50'));
    expect(within(historial()).getByRole('button', { name: 'Anterior página' })).toBeDisabled();
  });

  it('reports a failed document read inside the drawer and retries it', async () => {
    let failing = true;
    const h = harness({ detail: id => { if (failing) { failing = false; return errorReply('service_unavailable', 503); } return detailsFor(Number(id)); } });
    await ready(h);
    fireEvent.click(disclosure(6));
    const panel = document.getElementById('adjustment-lines-6')!;
    expect(await within(panel).findByRole('alert')).toHaveTextContent('No pudimos traer los ajustes');
    fireEvent.click(within(panel).getByRole('button', { name: 'Reintentar detalle' }));
    await within(panel).findByText('TOYO · NS60L');
    expect(h.details()).toHaveLength(2);
  });
});

describe('blind capture', () => {
  it('opens a drawer that shows catalogue identity and no stock figure at all', async () => {
    const h = harness();
    await ready(h);
    const drawer = await openDrawer();
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(within(drawer).getByRole('note')).toHaveTextContent('Conteo ciego.');
    expect(h.catalogs()[0].url).toBe('/api/stock-adjustments/catalog?page=1&page_size=25&kind=battery');
    expect(h.catalogs()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(await within(drawer).findByText('CAR · NS40ZL')).toBeInTheDocument();
    expect(within(drawer).getByText('35 Ah')).toBeInTheDocument();
    // No expected quantity, no stock column and no stock figure is rendered while counting.
    expect(within(drawer).queryByText(/Esperado|Stock actual|Existencias|Disponibles|Reservadas/)).not.toBeInTheDocument();
    expect(within(drawer).queryByText(/^14$/)).not.toBeInTheDocument();
    expect(within(drawer).queryByText(/^18$/)).not.toBeInTheDocument();
  });

  it('closes the capture drawer by clicking its backdrop with the same semantics as the X', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nuevo ajuste' });
    fireEvent.click(trigger);
    const drawer = screen.getByRole('dialog', { name: 'Nuevo ajuste' });
    fireEvent.change(await within(drawer).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    const backdrop = drawer.parentElement as HTMLElement;
    expect(backdrop).toHaveClass('adjustment-drawer-backdrop');
    // A click inside the drawer keeps the counted draft open.
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Baterías' }));
    expect(screen.getByRole('dialog', { name: 'Nuevo ajuste' })).toBeInTheDocument();
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog', { name: 'Nuevo ajuste' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    // Reopening behaves like the X: the abandoned count leaves no draft behind.
    fireEvent.click(trigger);
    const reopened = screen.getByRole('dialog', { name: 'Nuevo ajuste' });
    expect(await within(reopened).findByText('Sin líneas contadas todavía.')).toBeInTheDocument();
  });

  it('keeps the capture catalogue rows rendered in their own scroll region', async () => {
    const many = Array.from({ length: 12 }, (_, index) => catalogItem(300 + index, `M${index + 1}`));
    const h = harness({ catalog: () => catalogReply(many, 1, many.length) });
    await ready(h);
    const drawer = await openDrawer();
    expect(await within(drawer).findByText('TOYO · M12')).toBeInTheDocument();
    const scroll = drawer.querySelector<HTMLElement>('.adjustment-catalog-scroll');
    expect(scroll).not.toBeNull();
    expect(scroll).toHaveClass('stock-table-wrap', 'adjustment-catalog-scroll');
    expect(within(scroll as HTMLElement).getAllByRole('row')).toHaveLength(13);
  });

  // The drawer asks for the kind with two tabs, and only that kind's picker is
  // offered: the battery picker stays exactly as it is today.
  it('offers the kind with two tabs and only that kind\u2019s picker', async () => {
    const h = harness();
    await ready(h);
    const drawer = await openDrawer();
    const tabs = within(drawer).getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent)).toEqual(['Baterías', 'Otros productos']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveAttribute('aria-selected', 'false');
    expect(await within(drawer).findByText('CAR · NS40ZL')).toBeInTheDocument();
    expect(h.catalogs()[0].url).toBe('/api/stock-adjustments/catalog?page=1&page_size=25&kind=battery');
    expect(within(drawer).getAllByRole('columnheader').map(cell => cell.textContent))
      .toEqual(['Producto', 'Capacidad', 'Polaridad', 'Contado']);
    fireEvent.click(tabs[1]);
    expect(await within(drawer).findByText('Agua acidulada')).toBeInTheDocument();
    expect(h.catalogs().at(-1)?.url).toBe('/api/stock-adjustments/catalog?page=1&page_size=25&kind=other');
    // The product picker has no capacity, no polarity and no expected column.
    expect(within(drawer).getAllByRole('columnheader').map(cell => cell.textContent))
      .toEqual(['Producto', 'Detalle', 'Contado']);
    expect(within(drawer).getByLabelText('Buscar producto')).toBeInTheDocument();
    expect(within(drawer).queryByText(/Esperado|Stock actual|Existencias|Disponibles|Reservadas/))
      .not.toBeInTheDocument();
    expect(within(drawer).getByRole('note')).toHaveTextContent(
      'Conteo ciego. No se muestra el stock esperado. Cargá lo que contaste; la diferencia se conoce al aplicar.');
  });

  // A document never mixes kinds, so changing the kind with lines loaded asks first
  // and discards the whole draft, exactly like the ingress.
  it('asks before discarding the counted lines when the kind changes', async () => {
    const h = harness();
    await ready(h);
    const drawer = await openDrawer();
    fireEvent.change(await within(drawer).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Otros productos' }));
    const dialog = screen.getByRole('dialog', { name: 'Cambiar el tipo del ajuste' });
    expect(within(dialog).getByText(/se descarta el borrador completo/)).toBeInTheDocument();
    // Cancelling keeps the counted line and the battery picker.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog', { name: 'Cambiar el tipo del ajuste' })).not.toBeInTheDocument();
    expect(countedBox(drawer, 'CAR · NS40ZL')).toHaveValue(12);
    expect(within(drawer).getByRole('tab', { name: 'Baterías' })).toHaveAttribute('aria-selected', 'true');
    // The confirmation also closes with a backdrop click, keeping the counted line.
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Otros productos' }));
    const kindAgain = screen.getByRole('dialog', { name: 'Cambiar el tipo del ajuste' });
    fireEvent.click(within(kindAgain).getByText(/se descarta el borrador completo/));
    expect(screen.getByRole('dialog', { name: 'Cambiar el tipo del ajuste' })).toBeInTheDocument();
    fireEvent.click(kindAgain.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog', { name: 'Cambiar el tipo del ajuste' })).not.toBeInTheDocument();
    expect(countedBox(drawer, 'CAR · NS40ZL')).toHaveValue(12);
    // Confirming discards the whole draft and reads the other kind's picker.
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Otros productos' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Cambiar el tipo del ajuste' }))
      .getByRole('button', { name: 'Descartar borrador y cambiar tipo' }));
    expect(await within(drawer).findByText('Agua acidulada')).toBeInTheDocument();
    expect(within(drawer).getByRole('tab', { name: 'Otros productos' })).toHaveAttribute('aria-selected', 'true');
    expect(h.catalogs().at(-1)?.url).toBe('/api/stock-adjustments/catalog?page=1&page_size=25&kind=other');
    expect(within(drawer).queryByLabelText('Contado de CAR · NS40ZL')).not.toBeInTheDocument();
    expect(h.posts()).toHaveLength(0);
  });

  it('applies a product count and reads the document back through its identity', async () => {
    const created = json(JSON.stringify({
      id: 11, location_id: 1, reason: motive, detail: '', created_by_account_id: 1,
      created_at: '2026-11-05T14:20:00Z', reverses_adjustment_id: null,
      lines: [{ variant_id: 191, expected_quantity: 4, counted_quantity: 7, difference: 3 }],
      total_difference: 3,
    }), 201);
    const h = harness({
      create: () => created,
      history: () => historyReply([summary({ id: 11, kind: 'other', total_difference: 3 })]),
    });
    mount(h.fetcher);
    await within(historial()).findByText('#11');
    const drawer = await openDrawer();
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Otros productos' }));
    fireEvent.change(await within(drawer).findByLabelText('Contado de Agua acidulada'), { target: { value: '7' } });
    fireEvent.change(within(drawer).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    expect(JSON.parse(String(h.posts()[0].init.body))).toEqual({
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/), reason: motive,
      lines: [{ variant_id: 191, counted_quantity: 7 }],
    });
    await waitFor(() => expect(document.getElementById('adjustment-lines-11')).not.toBeNull());
    const panel = document.getElementById('adjustment-lines-11')!;
    expect(await within(panel).findByText('Agua acidulada')).toBeInTheDocument();
    expect(within(panel).getAllByRole('columnheader').map(cell => cell.textContent))
      .toEqual(['Producto', 'Detalle', 'Esperado', 'Contado', 'Diferencia']);
  });

  it('asks the catalogue for the typed search and shows the matching variants', async () => {
    const h = harness();
    await ready(h);
    const drawer = await openDrawer();
    await within(drawer).findByText('CAR · NS40ZL');
    fireEvent.change(within(drawer).getByLabelText('Buscar variante'), { target: { value: 'NS60' } });
    await within(drawer).findByText('TOYO · NS60L');
    expect(h.catalogs().at(-1)?.url).toBe('/api/stock-adjustments/catalog?page=1&page_size=25&kind=battery&search=NS60');
    expect(within(drawer).queryByText('CAR · NS40ZL')).not.toBeInTheDocument();
    fireEvent.change(within(drawer).getByLabelText('Buscar variante'), { target: { value: 'nada' } });
    expect(await within(drawer).findByText('Sin variantes para esa búsqueda.')).toBeInTheDocument();
  });

  it('keeps a real catalogue pager and a tray across pages with inline edit and remove', async () => {
    const h = harness({
      catalog: (_search, kind, page) => kind === 'other'
        ? catalogReply(Array.from({ length: 2 }, (_, index) => productItem(200 + index, `Producto ${index + 1}`, 'detalle')), page, 2)
        : page === 2
          ? catalogReply([catalogItem(7, 'NS60L', '45')], 2, 30)
          : catalogReply([catalogItem(4, 'NS40ZL', '35', 'L', 'CAR')], 1, 30),
    });
    await ready(h);
    const drawer = await openDrawer();
    await within(drawer).findByText('CAR · NS40ZL');
    expect(within(drawer).getByText('Bandeja de líneas contadas')).toBeInTheDocument();
    expect(within(drawer).getByText('0 / 190 líneas')).toBeInTheDocument();
    fireEvent.change(countedBox(drawer, 'CAR · NS40ZL'), { target: { value: '5' } });
    expect(within(drawer).getByText('1 / 190 líneas')).toBeInTheDocument();

    expect(within(drawer).getByText('1–25 de 30 variantes')).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(h.catalogs().at(-1)?.url)
      .toBe('/api/stock-adjustments/catalog?page=2&page_size=25&kind=battery'));
    expect(await within(drawer).findByText('TOYO · NS60L')).toBeInTheDocument();
    expect(within(drawer).getByText('Página 2 de 2')).toBeInTheDocument();
    fireEvent.change(countedBox(drawer, 'TOYO · NS60L'), { target: { value: '3' } });

    // The tray lists every counted line, including the one from the previous page.
    const tray = within(drawer).getByRole('region', { name: 'Bandeja de líneas contadas' });
    expect(within(tray).getByText('CAR · NS40ZL')).toBeInTheDocument();
    expect(within(tray).getByText('TOYO · NS60L')).toBeInTheDocument();
    expect(within(tray).getByText('2 / 190 líneas')).toBeInTheDocument();
    // Inline quantity edit in the tray updates the same counted line.
    fireEvent.change(within(tray).getByLabelText('Cantidad en bandeja de CAR · NS40ZL'), { target: { value: '7' } });
    expect(within(tray).getByLabelText('Cantidad en bandeja de CAR · NS40ZL')).toHaveValue(7);
    // Removing a line from the tray removes it from the draft.
    fireEvent.click(within(tray).getByRole('button', { name: 'Quitar TOYO · NS60L de la bandeja' }));
    expect(within(tray).queryByText('TOYO · NS60L')).not.toBeInTheDocument();
    expect(within(tray).getByText('1 / 190 líneas')).toBeInTheDocument();
    // Applying from the review step sends the edited tray line only.
    fireEvent.change(within(drawer).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    expect(JSON.parse(String(h.posts()[0].init.body))).toEqual({
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/), reason: motive,
      lines: [{ variant_id: 4, counted_quantity: 7 }],
    });
  });

  it('requires a review step before applying, keeping the count blind', async () => {
    const h = harness();
    await ready(h);
    const drawer = await openDrawer();
    await within(drawer).findByText('CAR · NS40ZL');
    fireEvent.change(countedBox(drawer, 'CAR · NS40ZL'), { target: { value: '12' } });
    expect(within(drawer).queryByRole('button', { name: 'Aplicar ajuste' })).not.toBeInTheDocument();
    const review = reviewButton(drawer);
    expect(review).toBeEnabled();
    expect(review).toHaveTextContent('Revisar líneas contadas (1)');
    fireEvent.click(review);
    const reviewPanel = within(drawer).getByRole('region', { name: 'Revisar líneas contadas' });
    expect(within(reviewPanel).getByText('CAR · NS40ZL')).toBeInTheDocument();
    expect(within(reviewPanel).getByRole('columnheader', { name: 'Contado' })).toBeInTheDocument();
    // The blind count holds in the review step too: no expected or difference column appears.
    expect(within(drawer).queryByText(/Esperado|Stock actual|Existencias|Disponibles|Reservadas/))
      .not.toBeInTheDocument();
    expect(within(drawer).queryByRole('columnheader', { name: 'Diferencia' })).not.toBeInTheDocument();
    expect(h.posts()).toHaveLength(0);
    // Going back keeps the counted line and hides the apply button again.
    fireEvent.click(within(drawer).getByRole('button', { name: 'Volver a contar' }));
    expect(countedBox(drawer, 'CAR · NS40ZL')).toHaveValue(12);
    expect(within(drawer).queryByRole('button', { name: 'Aplicar ajuste' })).not.toBeInTheDocument();
  });

  it('refuses an empty document without sending anything', async () => {
    const h = harness();
    await ready(h);
    const drawer = await openDrawer();
    await within(drawer).findByText('CAR · NS40ZL');
    const review = reviewButton(drawer);
    expect(review).toBeDisabled();
    expect(review).toHaveTextContent('Revisar líneas contadas (0)');
    expect(within(drawer).queryByRole('button', { name: 'Aplicar ajuste' })).not.toBeInTheDocument();
    expect(h.posts()).toHaveLength(0);
  });

  it('refuses a document without a motive without sending anything', async () => {
    const h = harness();
    await ready(h);
    const drawer = await openDrawer();
    fireEvent.change(await within(drawer).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    expect(within(drawer).getByRole('status')).toHaveTextContent('Elegí un motivo del ajuste antes de aplicar.');
    expect(h.posts()).toHaveLength(0);
  });

  it('applies only the counted quantities, then reveals the new document', async () => {
    let applied = false;
    const h = harness({
      create: () => { applied = true; return createdReply(); },
      history: () => historyReply(applied
        ? [summary({ id: 9, reason: motive, detail: '', lines: 2, total_difference: -6 }), ...defaultHistory]
        : defaultHistory),
    });
    await ready(h);
    const drawer = await openDrawer();
    fireEvent.change(await within(drawer).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    fireEvent.change(within(drawer).getByLabelText('Contado de TOYO · NS60L'), { target: { value: '0' } });
    fireEvent.change(within(drawer).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    const post = h.posts()[0];
    expect(post.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(post.init.headers).toMatchObject({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf });
    expect(JSON.parse(String(post.init.body))).toEqual({
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/), reason: motive,
      lines: [{ variant_id: 4, counted_quantity: 12 }, { variant_id: 7, counted_quantity: 0 }],
    });
    // The capture drawer closes, the history is refreshed and the new document opens by itself.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nuevo ajuste' })).not.toBeInTheDocument());
    await waitFor(() => expect(historyStatus()).toHaveTextContent('Ajuste #9 aplicado: diferencia total -6.'));
    await waitFor(() => expect(document.getElementById('adjustment-lines-9')).not.toBeNull());
    expect(documentDialog(9)).toBeInTheDocument();
    const panel = document.getElementById('adjustment-lines-9')!;
    expect(await within(panel).findByText('CAR · NS40ZL')).toBeInTheDocument();
    const lines = within(panel).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    expect(lines).toEqual([
      ['CAR · NS40ZL', '35 Ah', 'L', '18', '12', '-6'],
      ['TOYO · NS60L', '45 Ah', 'L', '0', '0', '0'],
    ]);
  });

  // Una confirmación pertenece al acto que la produjo (S34): la del documento ya aplicado
  // no sobrevive a abrir un conteo nuevo, porque el operador leería la confirmación de un
  // acto que todavía no cometió.
  it('does not keep the applied confirmation on screen when another count starts', async () => {
    let applied = false;
    const h = harness({
      create: () => { applied = true; return createdReply(); },
      history: () => historyReply(applied
        ? [summary({ id: 9, reason: motive, detail: '', lines: 2, total_difference: -6 }), ...defaultHistory]
        : defaultHistory),
    });
    await ready(h);
    const first = await openDrawer();
    fireEvent.change(await within(first).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    fireEvent.change(within(first).getByLabelText('Contado de TOYO · NS60L'), { target: { value: '0' } });
    fireEvent.change(within(first).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(first);
    fireEvent.click(applyButton(first));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    await waitFor(() => expect(historyStatus()).toHaveTextContent('Ajuste #9 aplicado: diferencia total -6.'));

    // El conteo siguiente abre con la bandeja limpia: nada confirma el acto anterior.
    const second = await openDrawer();
    expect(historyStatus()).not.toHaveTextContent(/Ajuste #[0-9]+ aplicado/);
    // Y abandonarlo tampoco deja la confirmación de un acto viejo a la vista.
    fireEvent.click(within(second).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog', { name: 'Nuevo ajuste' })).not.toBeInTheDocument();
    expect(historyStatus()).toBeEmptyDOMElement();
  });

  it.each([
    ['retry_conflict', 409, stockAdjustmentApplyMessages.retry_conflict],
    ['insufficient_stock', 409, stockAdjustmentApplyMessages.insufficient_stock],
    ['invalid_request', 400, stockAdjustmentApplyMessages.invalid_request],
    ['forbidden', 403, stockAdjustmentApplyMessages.forbidden],
    ['service_unavailable', 503, stockAdjustmentApplyMessages.service_unavailable],
  ])('shows the honest message for a %s rejection and never retries silently', async (code, status, message) => {
    const h = harness({ create: () => errorReply(code, status) });
    await ready(h);
    const drawer = await openDrawer();
    fireEvent.change(await within(drawer).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    fireEvent.change(within(drawer).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    await waitFor(() => expect(within(drawer).getByRole('alert')).toHaveTextContent(message));
    // The typed count survives the rejection and no second request leaves on its own.
    expect(countedBox(drawer, 'CAR · NS40ZL')).toHaveValue(12);
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    expect(screen.getByRole('dialog', { name: 'Nuevo ajuste' })).toBeInTheDocument();
  });
});

describe('adjustment counter-entry', () => {
  const openReversal = (id: number) => {
    fireEvent.click(within(historial()).getByRole('button', { name: `Revertir ajuste #${id}` }));
    return screen.getByRole('dialog', { name: 'Registrar contra-asiento' });
  };

  it('offers the correction only on an applied document', async () => {
    const h = harness();
    await ready(h);
    expect(within(historial()).getAllByRole('button', { name: /^Revertir ajuste/ })
      .map(button => button.getAttribute('aria-label'))).toEqual(['Revertir ajuste #6', 'Revertir ajuste #5']);
    expect(within(historial()).queryByRole('button', { name: 'Revertir ajuste #8' })).not.toBeInTheDocument();
    expect(within(historial()).queryByRole('button', { name: 'Revertir ajuste #7' })).not.toBeInTheDocument();
  });

  it('closes the reversal modal by clicking the backdrop, never from inside the modal', async () => {
    const h = harness();
    await ready(h);
    const dialog = openReversal(6);
    fireEvent.click(within(dialog).getByText('Diferencia del original'));
    expect(screen.getByRole('dialog', { name: 'Registrar contra-asiento' })).toBeInTheDocument();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog', { name: 'Registrar contra-asiento' })).not.toBeInTheDocument();
    expect(within(historial()).getByRole('button', { name: 'Revertir ajuste #6' })).toHaveFocus();
  });

  it('offers exactly the four operator motives and refuses a blank reason', async () => {
    const h = harness();
    await ready(h);
    const dialog = openReversal(6);
    const select = within(dialog).getByLabelText('Motivo del contra-asiento');
    expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Elegí un motivo', 'Conteo físico periódico', 'Merma o rotura', 'Diferencia detectada en preparación', 'Otro',
    ]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('El motivo del contra-asiento es obligatorio');
    expect(h.reversals()).toHaveLength(0);
  });

  it('sends only the operation key and the reason, then shows the counter-entry', async () => {
    let reversed = false;
    const h = harness({
      reverse: () => { reversed = true; return counterReply('Diferencia detectada en preparación'); },
      history: () => historyReply(reversed
        ? [summary({ id: 10, reason: 'Diferencia detectada en preparación', lines: 1, total_difference: 4, reverses_adjustment_id: 6 }),
          summary({ id: 6, reason: motive, detail: '', lines: 1, total_difference: -4, reversed_by: 10 }),
          summary({ id: 5 })]
        : defaultHistory),
    });
    await ready(h);
    const dialog = openReversal(6);
    fireEvent.change(within(dialog).getByLabelText('Motivo del contra-asiento'), { target: { value: 'Diferencia detectada en preparación' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' }));
    await waitFor(() => expect(h.reversals()).toHaveLength(1));
    expect(h.reversals()[0].url).toBe('/api/stock-adjustments/6/reverse');
    expect(JSON.parse(String(h.reversals()[0].init.body))).toEqual({
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/),
      reason: 'Diferencia detectada en preparación',
    });
    expect(Object.keys(JSON.parse(String(h.reversals()[0].init.body)))).toEqual(['operation_key', 'reason']);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Registrar contra-asiento' })).not.toBeInTheDocument());
    await waitFor(() => expect(historyStatus()).toHaveTextContent('Contra-asiento registrado: documento #10.'));
    await waitFor(() => expect(document.getElementById('adjustment-lines-10')).not.toBeNull());
    expect(documentDialog(10)).toBeInTheDocument();
    expect(await within(historial()).findByText('Revertido')).toBeInTheDocument();
  });

  it('opens the same centered reversal modal from the document drawer', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(disclosure(6));
    const drawer = documentDialog(6);
    expect(await within(drawer).findByText('TOYO · NS60L')).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Revertir ajuste #6' }));
    const dialog = screen.getByRole('dialog', { name: 'Registrar contra-asiento' });
    expect(within(dialog).getByText('Registrar contra-asiento')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Motivo del contra-asiento')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' })).toBeEnabled();
    expect(documentDialog(6)).toBeInTheDocument();
  });

  it('shows the busy state and disables confirm while registering', async () => {
    let resolve!: (value: Response) => void;
    const h = harness({ reverse: () => new Promise<Response>(yes => { resolve = yes; }) });
    await ready(h);
    const dialog = openReversal(6);
    fireEvent.change(within(dialog).getByLabelText('Motivo del contra-asiento'), { target: { value: 'Otro' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' }));
    await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent('Registrando contra-asiento…'));
    expect(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    // The backdrop is guarded by the same busy rule as the X and Escape: it stays open.
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'Registrar contra-asiento' })).toBeInTheDocument();
    resolve(counterReply());
    await waitFor(() => expect(document.getElementById('adjustment-lines-10')).not.toBeNull());
  });

  it('keeps the dialog and the chosen motive when the server rejects the correction', async () => {
    const h = harness({ reverse: () => errorReply('insufficient_stock', 409) });
    await ready(h);
    const dialog = openReversal(6);
    fireEvent.change(within(dialog).getByLabelText('Motivo del contra-asiento'), { target: { value: 'Merma o rotura' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' }));
    await waitFor(() => expect(within(dialog).getByRole('alert'))
      .toHaveTextContent(stockAdjustmentReversalMessages.insufficient_stock));
    expect(within(dialog).getByLabelText('Motivo del contra-asiento')).toHaveValue('Merma o rotura');
    expect(h.reversals()).toHaveLength(1);
  });
});

/**
 * S36 · el ajuste es de cada local: la sucursal corrige su propio stock vendible con el
 * mismo documento del Almacén. La pantalla dice de qué local es el acto (el que el
 * servidor publicó para esta sesión, nunca uno inventado por el cliente) y la sucursal
 * congelada por su rendición lee el hecho de su sucursal, no una caída del servicio.
 */
describe('the adjustment of a branch', () => {
  const branchDetail = () => detailReply({ location_id: 2, id: 6 });

  it('says whose stock it is and reads the document of the branch', async () => {
    const h = harness({ detail: () => branchDetail() });
    await ready(h, branch);
    // El acto nombra el local: la sucursal ve «Sucursal A» y no un documento anónimo.
    expect(screen.getByText(/El ajuste mueve el stock vendible de/))
      .toHaveTextContent('El ajuste mueve el stock vendible de Sucursal A.');
    expect(screen.queryByText(/almac[eé]n/i)).not.toBeInTheDocument();
    fireEvent.click(disclosure(6));
    const panel = document.getElementById('adjustment-lines-6')!;
    expect(await within(panel).findByText('TOYO · NS60L')).toBeInTheDocument();
    expect(within(panel).getByText(/El esperado es la foto del momento del ajuste/)).toBeInTheDocument();
  });

  it('names the branch in the capture too, without sending any location', async () => {
    const h = harness();
    await ready(h, branch);
    const drawer = await openDrawer();
    expect(within(drawer).getByText('Sucursal A · un documento puntual por conteo')).toBeInTheDocument();
    fireEvent.change(await within(drawer).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    fireEvent.change(within(drawer).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    // El cuerpo sigue siendo la clave, el motivo y las líneas contadas: el local no viaja.
    expect(Object.keys(JSON.parse(String(h.posts()[0].init.body)))).toEqual(['operation_key', 'reason', 'lines']);
  });

  it('applies a branch count and shows the document the server published in its location', async () => {
    let applied = false;
    // El documento que el servidor publicó para la sesión de la sucursal: una sola línea,
    // en el local 2, que es lo que el conteo de esta prueba envió.
    const branchApplied = json(JSON.stringify({
      id: 9, location_id: 2, reason: motive, detail: '', created_by_account_id: 2,
      created_at: '2026-11-05T14:20:00Z', reverses_adjustment_id: null,
      lines: [{ variant_id: 7, expected_quantity: 18, counted_quantity: 12, difference: -6 }],
      total_difference: -6,
    }), 201);
    const h = harness({
      create: () => { applied = true; return branchApplied; },
      history: () => historyReply(applied
        ? [summary({ id: 9, reason: motive, detail: '', lines: 1, total_difference: -6 }), ...defaultHistory]
        : defaultHistory),
      detail: () => detailReply({ id: 9, location_id: 2, reason: motive, detail: '',
        created_at: '2026-11-05T14:20:00Z',
        lines: [detailLine({ expected_quantity: 18, counted_quantity: 12, difference: -6 })], total_difference: -6 }),
    });
    await ready(h, branch);
    const drawer = await openDrawer();
    fireEvent.change(await within(drawer).findByLabelText('Contado de TOYO · NS60L'), { target: { value: '12' } });
    fireEvent.change(within(drawer).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    await waitFor(() => expect(historyStatus()).toHaveTextContent('Ajuste #9 aplicado: diferencia total -6.'));
    await waitFor(() => expect(document.getElementById('adjustment-lines-9')).not.toBeNull());
    const panel = document.getElementById('adjustment-lines-9')!;
    expect(await within(panel).findByText('TOYO · NS60L')).toBeInTheDocument();
    expect(screen.getByText(/El ajuste mueve el stock vendible de/))
      .toHaveTextContent('El ajuste mueve el stock vendible de Sucursal A.');
  });

  // La sucursal congelada es un hecho de la sucursal: la rendición que está contando. No se
  // lee como una caída del servicio y el conteo cargado sigue en pantalla para reintentar.
  it('renders a frozen branch as its own answer, never as a generic failure', async () => {
    const h = harness({ create: () => errorReply('branch_frozen', 409) });
    await ready(h, branch);
    const drawer = await openDrawer();
    fireEvent.change(await within(drawer).findByLabelText('Contado de CAR · NS40ZL'), { target: { value: '12' } });
    fireEvent.change(within(drawer).getByLabelText('Motivo del ajuste'), { target: { value: motive } });
    reviewLines(drawer);
    fireEvent.click(applyButton(drawer));
    await waitFor(() => expect(within(drawer).getByRole('alert'))
      .toHaveTextContent(stockAdjustmentApplyMessages.branch_frozen));
    const alert = within(drawer).getByRole('alert');
    expect(alert).toHaveTextContent('rendición');
    expect(alert).toHaveTextContent('no puede ajustar stock ahora');
    expect(alert).not.toHaveTextContent(stockAdjustmentApplyMessages.service_unavailable);
    expect(countedBox(drawer, 'CAR · NS40ZL')).toHaveValue(12);
    expect(h.posts()).toHaveLength(1);
  });

  // La pantalla del Almacén queda como estaba: el mismo acto, en su propio local.
  it('keeps the warehouse act exactly where it was', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByText(/El ajuste mueve el stock vendible de/))
      .toHaveTextContent('El ajuste mueve el stock vendible de Almacén.');
    expect(within(historial()).getByText('#6')).toBeInTheDocument();
  });
});

describe('adjustment realtime refresh', () => {
  it('re-reads the history and the catalogue when another session changes the stock', async () => {
    const listeners = new Set<() => void>();
    const realtime = {
      subscribeSourceInventoryInvalidation: (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    const h = harness();
    mount(h.fetcher, { realtime });
    await within(historial()).findByText('#6');
    expect(listeners.size).toBe(1);
    const drawer = await openDrawer();
    await within(drawer).findByText('CAR · NS40ZL');
    const historiesBefore = h.histories().length;
    const catalogsBefore = h.catalogs().length;
    listeners.forEach(listener => { listener(); });
    await waitFor(() => expect(h.histories().length).toBeGreaterThan(historiesBefore));
    await waitFor(() => expect(h.catalogs().length).toBeGreaterThan(catalogsBefore));
  });
});
