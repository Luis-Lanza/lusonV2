import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StockEntryCreate from './StockEntryCreate';
import { stockEntryErrorMessages, stockEntryMaxLines, stockSupplierNoOffers } from './stockEntryModel';

afterEach(() => { vi.restoreAllMocks(); });

function mockViewportHeight(height: number) {
  return vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
}

const csrf = 'c'.repeat(43);
const north = { id: 3, name: 'Proveedor del norte' };
type Polarity = 'L' | 'R';
// The catalogue of the picker: the identity of the warehouse, the catalogue
// entry it belongs to and the stock the supplier read publishes per variant.
const batteryRow = (variantID: number, entryID: number, brand: string, model: string, capacity: number,
  polarity: Polarity, stock = 0) => JSON.stringify({
  variant_id: variantID, catalog_entry_id: entryID, kind: 'battery', name: `${brand} · ${model}`,
  detail: `${capacity} Ah · ${polarity}`,
  battery: { brand, model, capacity_ah: String(capacity), polarity }, fields: null, stock,
});
const productRow = (variantID: number, entryID: number, name: string, detail: string) => JSON.stringify({
  variant_id: variantID, catalog_entry_id: entryID, kind: 'other', name, detail, battery: null,
  fields: [{ name: detail.slice(0, detail.indexOf(':')), kind: 'text', text: detail.slice(detail.indexOf(': ') + 2) }], stock: 0,
});
const catalogPage = (items: readonly string[]) => `{"items":[${items.join(',')}],"page_size":500}`;
const ns40zl = [batteryRow(4, 11, 'TOYO', 'NS40ZL', 35, 'L'), batteryRow(5, 11, 'TOYO', 'NS40ZL', 35, 'R')];
const ns60l = [batteryRow(8, 12, 'TOYO', 'NS60L', 45, 'L'), batteryRow(9, 12, 'TOYO', 'NS60L', 45, 'R')];
const willard = [batteryRow(21, 21, 'WILLARD', '55D23L', 50, 'L'), batteryRow(22, 21, 'WILLARD', '55D23L', 50, 'R')];
// 22 offered rows of batteries: 3 products under TOYO and 1 under WILLARD.
const batteryItems = [...ns40zl, ...ns60l, ...willard];
// The same product with the stock each polarity publishes in the chosen location.
const stockedItems = [
  batteryRow(4, 11, 'TOYO', 'NS40ZL', 35, 'L', 12),
  batteryRow(5, 11, 'TOYO', 'NS40ZL', 35, 'R', 7),
];
const stockedReply = () => new Response(catalogPage(stockedItems),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const catalogReply = (search: string) => new Response(
  catalogPage(search === 'NS60' ? ns60l : search === 'nada' ? [] : batteryItems),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
// The operator volume of the reported defect: 33 products of batteries, each one
// with its two polarities, for 66 variants and 33 rows.
const volumeItems = Array.from({ length: 33 }, (_, index) => {
  const brand = `MARCA ${Math.floor(index / 3) + 1}`;
  const product = `P${index + 1}`;
  return [batteryRow(1000 + index * 2, 1000 + index, brand, product, 45, 'L'),
    batteryRow(1001 + index * 2, 1000 + index, brand, product, 45, 'R')];
}).flat();
const volumeReply = () => new Response(catalogPage(volumeItems), { status: 200, headers: { 'Content-Type': 'application/json' } });
const entryReply = () => new Response(JSON.stringify({
  id: 7, location_id: 1, note: 'Remito 0002', created_by_account_id: 1, created_at: '2026-05-01T14:20:00Z',
  supplier: north, lines: [{ variant_id: 4, quantity: 3 }], total_units: 3,
}), { status: 201, headers: { 'Content-Type': 'application/json' } });
const errorReply = (code: string, status: number) => new Response(JSON.stringify({ error: code }),
  { status, headers: { 'Content-Type': 'application/json' } });
// The supplier list the screen chooses from: active suppliers first, the retired
// one last and marked, each with the offer count that makes an empty one obvious.
const supplierRow = (id: number, name: string, kinds: readonly string[], offers: number, retired = false) =>
  JSON.stringify({ id, name, contact: '', retired, kinds, offers });
const defaultSuppliers = [
  supplierRow(3, 'Proveedor del norte', ['battery', 'other'], 4),
  supplierRow(4, 'Baterías Sur', ['battery'], 2),
  supplierRow(5, 'Sin productos', [], 0),
  supplierRow(6, 'Proveedor retirado', ['battery'], 1, true),
];
const supplierReply = (rows: readonly string[] = defaultSuppliers) => new Response(
  JSON.stringify({ suppliers: rows.map(supplier => JSON.parse(supplier) as unknown), page: 1, page_size: 50,
    total_suppliers: rows.length }),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
function harness(options: {
  suppliers?: () => Response | Promise<Response>;
  catalog?: (search: string, kind: string, supplierID: string) => Response;
  create?: (body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/suppliers?')) return options.suppliers?.() ?? supplierReply();
    const catalogue = /^\/api\/suppliers\/(\d+)\/catalog\?/.exec(url);
    if (catalogue) {
      const params = new URL(url, 'http://localhost').searchParams;
      const search = params.get('search') ?? '';
      return options.catalog?.(search, params.get('kind') ?? '', catalogue[1]) ?? catalogReply(search);
    }
    if (url === '/api/stock-entries') return options.create?.(String(init.body)) ?? entryReply();
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    supplierList: () => calls.filter(call => call.url.startsWith('/api/suppliers?')),
    catalogs: () => calls.filter(call => /^\/api\/suppliers\/\d+\/catalog\?/.test(call.url)),
    // The ingress screen has no path to the whole inventory catalogue: the picker
    // is the supplier's catalogue or nothing (S5).
    inventory: () => calls.filter(call => call.url.startsWith('/api/inventory')),
    posts: () => calls.filter(call => call.url === '/api/stock-entries') };
}

// The screen is one context strip, two bounded panels and the ledger below.
const contextStrip = () => screen.getByRole('region', { name: 'Contexto del documento' });
const catalogPanel = () => screen.getByRole('region', { name: 'Catálogo' });
const documentPanel = () => screen.getByRole('region', { name: 'Documento' });
const supplierSelect = () => within(contextStrip()).getByLabelText('Proveedor') as HTMLSelectElement;
const kindControl = () => screen.queryByRole('group', { name: 'Tipo de producto del ingreso' });
const supplierOption = (name: string) =>
  within(supplierSelect()).getByRole('option', { name: new RegExp(`^${name}`) }) as HTMLOptionElement;
const groupHead = (label: string) => within(catalogPanel()).getByRole('button', { name: new RegExp(`^${label}`) });
const polarityButton = (brand: string, model: string, polarity: Polarity) =>
  within(catalogPanel()).getByRole('button', { name: `Agregar ${brand} ${model} polaridad ${polarity}` });
const addProduct = (name: string) => within(catalogPanel()).getByRole('button', { name: `Agregar ${name}` });
const totalFor = (label: 'Líneas' | 'Unidades') =>
  within(documentPanel()).getByText(label, { selector: 'dt' }).closest('div') as HTMLElement;
const confirmButton = () => within(documentPanel()).getByRole('button', { name: 'Confirmar ingreso' });
const confirmDialog = () => screen.getByRole('dialog', { name: 'Confirmar ingreso' });
const modalConfirm = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Confirmar ingreso' });
const openConfirm = () => {
  fireEvent.click(confirmButton());
  return confirmDialog();
};
const sendConfirm = () => {
  const dialog = openConfirm();
  fireEvent.click(modalConfirm(dialog));
  return dialog;
};
// The screen asks who brings the merchandise before anything else, so every flow
// starts by choosing the supplier and then the kind of the document.
const chooseSupplier = async (name = north.name) => {
  const select = supplierSelect();
  await waitFor(() => expect(within(select).getByRole('option', { name: new RegExp(`^${name}`) })).toBeInTheDocument());
  fireEvent.change(select, { target: { value: supplierOption(name).value } });
};
const chooseKind = (label: 'Baterías' | 'Otros productos') => {
  const control = kindControl();
  if (control === null) throw new Error('the screen offers no kind control');
  fireEvent.click(within(control).getByRole('button', { name: label }));
};
async function ready(h: ReturnType<typeof harness>) {
  render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
  await chooseSupplier();
  chooseKind('Baterías');
  await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
}
const productRows = () => Array.from(document.querySelectorAll('tr[data-product-id]'));
const variantRows = () => Array.from(document.querySelectorAll('tr[data-variant-id]'));
const mobileSummary = () => document.querySelector('.stock-mobile-summary') as HTMLElement;
const catalogScroll = () => within(catalogPanel()).getByRole('region', { name: 'Productos del catálogo' });
const progressBar = () => within(documentPanel()).getByRole('progressbar');

describe('stock entry supplier first', () => {
  it('asks for the supplier before any kind, catalogue or document exists', async () => {
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    const strip = contextStrip();
    expect(supplierSelect()).toBeDisabled();
    expect(within(strip).getByRole('status')).toHaveTextContent('Consultando proveedores');
    // The offer count makes an empty supplier obvious before choosing it, a retired
    // supplier is listed but never selectable, and the placeholder is not a choice.
    await within(strip).findByRole('option', { name: /^Proveedor del norte · 4 productos/ });
    expect(within(strip).getAllByRole('option')).toHaveLength(5);
    expect(supplierOption('Sin productos')).toHaveTextContent('Sin productos asignados');
    expect(supplierOption('Proveedor retirado')).toBeDisabled();
    // Nothing else exists yet: no kind decision, no picker and no document.
    expect(kindControl()).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Catálogo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Documento' })).not.toBeInTheDocument();
    expect(screen.getByText('Elegí el proveedor para ver los productos que podés ingresar.')).toBeInTheDocument();
    expect(h.supplierList()).toHaveLength(1);
    expect(h.supplierList()[0].url).toBe('/api/suppliers?page=1&page_size=50');
    expect(h.supplierList()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(h.catalogs()).toHaveLength(0);
    // Only after choosing a supplier does the kind decision appear and reading start.
    await chooseSupplier();
    expect(within(kindControl() as HTMLElement).getAllByRole('button').map(choice => choice.textContent))
      .toEqual(['Baterías', 'Otros productos']);
    expect(h.catalogs()).toHaveLength(0);
    chooseKind('Baterías');
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    expect(h.catalogs()[0].url).toBe('/api/suppliers/3/catalog?kind=battery');
    expect(h.inventory()).toHaveLength(0);
  });

  it('offers only the kinds the chosen supplier actually offers', async () => {
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    // A supplier with a single kind needs no control and no sentence: the kind is
    // a chip of its own and it is chosen as soon as the supplier is.
    await chooseSupplier('Baterías Sur');
    expect(kindControl()).not.toBeInTheDocument();
    expect(within(contextStrip()).getByRole('note', { name: 'Tipo del documento' })).toHaveTextContent('Baterías');
    expect(screen.queryByRole('button', { name: 'Otros productos' })).not.toBeInTheDocument();
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    expect(h.catalogs()[0].url).toBe('/api/suppliers/4/catalog?kind=battery');
    // A supplier that offers both kinds asks for the kind, and only those two.
    await chooseSupplier();
    expect(within(kindControl() as HTMLElement).getAllByRole('button').map(choice => choice.getAttribute('aria-pressed')))
      .toEqual(['false', 'false']);
  });

  it('reads the picker of the chosen supplier only, never the whole catalogue', async () => {
    const h = harness({ catalog: (search, _kind, supplierID) => supplierID === '4'
      ? new Response(catalogPage([batteryRow(31, 31, 'WILLARD', '55B24L', 45, 'L')]),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
      : catalogReply(search) });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier('Baterías Sur');
    await within(catalogPanel()).findByRole('button', { name: 'Agregar WILLARD 55B24L polaridad L' });
    expect(within(catalogPanel()).queryByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' })).not.toBeInTheDocument();
    // Choosing another supplier drops every row of the previous one, so a line of
    // a supplier that does not offer it can never be added.
    await chooseSupplier();
    chooseKind('Baterías');
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    expect(within(catalogPanel()).queryByRole('button', { name: 'Agregar WILLARD 55B24L polaridad L' })).not.toBeInTheDocument();
    expect(h.catalogs().map(call => call.url)).toEqual([
      '/api/suppliers/4/catalog?kind=battery', '/api/suppliers/3/catalog?kind=battery',
    ]);
    expect(h.inventory()).toHaveLength(0);
  });

  it('names the chosen supplier and its kind in the request, the strip and the document', async () => {
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    expect(h.catalogs()[0].url).toBe('/api/suppliers/3/catalog?kind=battery');
    expect(within(contextStrip()).getByText('4 productos')).toBeInTheDocument();
    expect(within(catalogPanel()).getByText(new RegExp(`^${north.name} · Baterías`))).toBeInTheDocument();
    const documento = documentPanel();
    expect(within(documento).getByRole('note', { name: 'Proveedor del documento' })).toHaveTextContent(north.name);
    expect(within(documento).getByRole('note', { name: 'Tipo del documento' })).toHaveTextContent('Baterías');
    fireEvent.change(within(catalogPanel()).getByLabelText('Buscar marca, modelo o capacidad'), { target: { value: 'NS60' } });
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS60L polaridad L' });
    expect(h.catalogs().at(-1)?.url).toBe('/api/suppliers/3/catalog?kind=battery&search=NS60');
  });

  it('says a supplier without assigned products can ingress nothing', async () => {
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier('Sin productos');
    expect(screen.getByText(stockSupplierNoOffers)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Proveedor sin productos' })).toBeInTheDocument();
    // No picker, no document and no confirmation: nothing can be sent.
    expect(kindControl()).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Catálogo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Documento' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirmar ingreso' })).not.toBeInTheDocument();
    expect(h.catalogs()).toHaveLength(0);
    expect(h.posts()).toHaveLength(0);
  });

  it('asks for confirmation and only then discards the draft when the supplier changes', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.change(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '3' } });
    fireEvent.change(within(documento).getByLabelText('Nota (opcional)'), { target: { value: 'Remito 0002' } });
    await chooseSupplier('Baterías Sur');
    const dialog = screen.getByRole('dialog', { name: 'Cambiar de proveedor' });
    expect(within(dialog).getByText(/no se convierten ni se migran/)).toBeInTheDocument();
    // Nothing changed while the confirmation is open: the strip still names the
    // supplier of the document and its line keeps its quantity.
    expect(supplierSelect().value).toBe('3');
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(3);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(supplierSelect().value).toBe('3');
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(3);
    expect(within(documento).getByLabelText('Nota (opcional)')).toHaveValue('Remito 0002');
    // The deliberate change discards the whole draft of the other supplier.
    await chooseSupplier('Baterías Sur');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Cambiar de proveedor' }))
      .getByRole('button', { name: 'Descartar borrador y cambiar proveedor' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    expect(within(documento).queryByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).not.toBeInTheDocument();
    expect(within(documento).getByText('Todavía no agregaste líneas.')).toBeInTheDocument();
    expect(within(documento).getByLabelText('Nota (opcional)')).toHaveValue('');
    expect(within(documento).getByRole('note', { name: 'Proveedor del documento' })).toHaveTextContent('Baterías Sur');
    expect(h.catalogs().at(-1)?.url).toBe('/api/suppliers/4/catalog?kind=battery');
  });

  it('reports an unavailable supplier list and reads it again on retry', async () => {
    let failing = true;
    const h = harness({ suppliers: () => failing ? errorReply('service_unavailable', 503) : supplierReply() });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    const strip = contextStrip();
    expect(await within(strip).findByRole('alert')).toHaveTextContent('No se pudo consultar la lista de proveedores');
    expect(screen.queryByRole('region', { name: 'Catálogo' })).not.toBeInTheDocument();
    failing = false;
    fireEvent.click(within(strip).getByRole('button', { name: 'Reintentar proveedores' }));
    await waitFor(() => expect(within(strip).getByRole('option', { name: /^Proveedor del norte/ })).toBeInTheDocument());
    expect(h.supplierList()).toHaveLength(2);
  });
});

describe('stock entry catalogue', () => {
  it('groups the browser catalogue under its brand headers', async () => {
    const restore = mockViewportHeight(10000);
    const h = harness({ catalog: () => volumeReply() });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    await waitFor(() => expect(catalogPanel().querySelectorAll('.stock-group-head')).toHaveLength(11));
    expect(within(catalogPanel()).getAllByText('33 productos').length).toBeGreaterThan(0);
    const heads = Array.from(catalogPanel().querySelectorAll<HTMLButtonElement>('.stock-group-head'));
    expect(heads).toHaveLength(11);
    for (const head of heads) expect(head).toHaveTextContent('3 productos');
    // Default order: the group where the work starts, open; everything else closed.
    expect(heads[0]).toHaveAttribute('aria-expanded', 'true');
    expect(heads.slice(1).every(head => head.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(variantRows()).toHaveLength(6);
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Ver todos los productos (33)' }));
    const rows = variantRows();
    expect(rows).toHaveLength(66);
    expect(productRows()).toHaveLength(66);
    expect(new Set(rows.map(row => row.getAttribute('data-product-id'))).size).toBe(33);
    expect(within(catalogPanel()).getAllByRole('button', { name: /polaridad/ })).toHaveLength(66);
    expect(catalogPanel().querySelector('.stock-catalog-foot')).toHaveTextContent('33 productos');
    restore.mockRestore();
  });

  it('collapses and expands a brand group with aria-expanded', async () => {
    const h = harness();
    await ready(h);
    const toyo = groupHead('TOYO');
    const willardHead = groupHead('WILLARD');
    expect(toyo).toHaveAttribute('aria-expanded', 'true');
    expect(willardHead).toHaveAttribute('aria-expanded', 'false');
    expect(variantRows()).toHaveLength(4);
    fireEvent.click(willardHead);
    expect(willardHead).toHaveAttribute('aria-expanded', 'true');
    expect(variantRows()).toHaveLength(6);
    fireEvent.click(toyo);
    expect(toyo).toHaveAttribute('aria-expanded', 'false');
    expect(within(catalogPanel()).queryByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' })).not.toBeInTheDocument();
    fireEvent.click(toyo);
    expect(toyo).toHaveAttribute('aria-expanded', 'true');
    expect(polarityButton('TOYO', 'NS40ZL', 'L')).toBeInTheDocument();
  });

  it('opens every group with Ver todos los productos (N)', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Ver todos los productos (3)' }));
    expect(groupHead('TOYO')).toHaveAttribute('aria-expanded', 'true');
    expect(groupHead('WILLARD')).toHaveAttribute('aria-expanded', 'true');
    expect(variantRows()).toHaveLength(6);
  });

  it('reads the supplier catalogue once, then again for the typed search', async () => {
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    expect(within(catalogPanel()).getByRole('status')).toHaveTextContent('Consultando el catálogo del proveedor');
    const left = await within(catalogPanel())
      .findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    expect(left.closest('tr')).toHaveTextContent('35 Ah · Polaridad L');
    expect(within(catalogPanel()).getByRole('columnheader', { name: 'Stock' })).toBeInTheDocument();
    expect(h.catalogs()[0].url).toBe('/api/suppliers/3/catalog?kind=battery');
    expect(h.catalogs()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    fireEvent.change(within(catalogPanel()).getByLabelText('Buscar marca, modelo o capacidad'), { target: { value: 'NS60' } });
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS60L polaridad L' });
    expect(h.catalogs().at(-1)?.url).toBe('/api/suppliers/3/catalog?kind=battery&search=NS60');
    expect(within(catalogPanel()).queryByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' })).not.toBeInTheDocument();
    fireEvent.change(within(catalogPanel()).getByLabelText('Buscar marca, modelo o capacidad'), { target: { value: 'nada' } });
    await within(catalogPanel()).findByText('Sin coincidencias en el catálogo.');
    expect(within(catalogPanel()).queryByRole('button', { name: /Ver todos los productos/ })).not.toBeInTheDocument();
  });

  it('reports an unavailable catalogue and reads it again on demand', async () => {
    let failing = true;
    const h = harness({ catalog: search => failing ? errorReply('service_unavailable', 503) : catalogReply(search) });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    const catalogo = catalogPanel();
    expect(await within(catalogo).findByRole('alert')).toHaveTextContent('No se pudo consultar el catálogo del proveedor elegido');
    failing = false;
    fireEvent.click(within(catalogo).getByRole('button', { name: 'Reintentar catálogo' }));
    await within(catalogo).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    expect(h.catalogs()).toHaveLength(2);
  });

  it("shows identity, stock and the add action on each variant row", async () => {
    const h = harness({ catalog: () => stockedReply() });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    const left = await within(catalogPanel())
      .findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    const right = within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad R' });
    expect(within(catalogPanel()).getAllByRole('columnheader').map(head => head.textContent))
      .toEqual(['Producto', 'Stock', 'Agregar']);
    const leftRow = left.closest('tr') as HTMLElement;
    const rightRow = right.closest('tr') as HTMLElement;
    expect(variantRows()).toHaveLength(2);
    expect(leftRow.querySelector('td[data-label="Stock"]')).toHaveTextContent('12');
    expect(rightRow.querySelector('td[data-label="Stock"]')).toHaveTextContent('7');
    expect(leftRow).toHaveTextContent('TOYO NS40ZL');
    expect(leftRow).toHaveTextContent('35 Ah · Polaridad L');
    expect(rightRow).toHaveTextContent('35 Ah · Polaridad R');
  });

  it('windows a long catalogue and follows the scroll while keeping a focused row mounted', async () => {
    const restore = mockViewportHeight(560);
    const h = harness({ catalog: () => volumeReply() });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    await within(catalogPanel()).findByRole('button', { name: 'Agregar MARCA 1 P1 polaridad L' });
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Ver todos los productos (33)' }));
    const renderedRows = () => Array.from(catalogPanel().querySelectorAll('tbody tr:not(.stock-window-spacer)'));
    expect(renderedRows().length).toBeLessThan(77);
    expect(renderedRows()).toHaveLength(15);
    for (const row of renderedRows()) expect(row.getAttribute('data-window-index')).not.toBeNull();
    expect(within(catalogPanel()).queryByRole('button', { name: 'Agregar MARCA 11 P33 polaridad R' })).not.toBeInTheDocument();
    const focused = within(catalogPanel()).getByRole('button', { name: 'Agregar MARCA 1 P1 polaridad L' });
    focused.focus();
    const scroll = catalogScroll();
    scroll.scrollTop = 70 * 56;
    fireEvent.scroll(scroll);
    await waitFor(() => expect(within(catalogPanel())
      .getByRole('button', { name: 'Agregar MARCA 11 P33 polaridad R' })).toBeInTheDocument());
    expect(document.activeElement).toBe(focused);
    expect(focused.isConnected).toBe(true);
    expect(renderedRows().length).toBeLessThanOrEqual(16);
    expect(within(catalogPanel()).queryByRole("button", { name: "Agregar MARCA 5 P15 polaridad L" })).not.toBeInTheDocument();
    restore.mockRestore();
  });
});

describe('stock entry document', () => {
  it('adds a line by polarity to that exact variant and the counters follow', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    expect(within(documento).getByText('Todavía no agregaste líneas.')).toBeInTheDocument();
    expect(totalFor('Líneas')).toHaveTextContent(/Líneas\s*0/);
    expect(totalFor('Unidades')).toHaveTextContent(/Unidades\s*0/);
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    // The same polarity increments its own line instead of adding a second row.
    expect(within(documento).getAllByLabelText(/^Cantidad de /)).toHaveLength(1);
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(2);
    expect(within(documento).getByRole('status'))
      .toHaveTextContent('TOYO · NS40ZL polaridad L ya estaba en el documento: ahora 2 unidades.');
    // The other polarity of the same product is its own line, never another product.
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'R'));
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad R')).toHaveValue(1);
    expect(totalFor('Líneas')).toHaveTextContent(/Líneas\s*2/);
    expect(totalFor('Unidades')).toHaveTextContent(/Unidades\s*3/);
    // The counters of the catalogue footer follow the same draft.
    expect(catalogPanel().querySelector('.stock-catalog-foot'))
      .toHaveTextContent('3 productos · 2 líneas en el documento · 3 u.');
    // The brand header aggregates what the draft already holds from that brand.
    expect(groupHead('TOYO')).toHaveTextContent('3 u.');
    sendConfirm();
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    expect(JSON.parse(String(h.posts()[0].init.body))).toMatchObject({
      supplier_id: 3, lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 5, quantity: 1 }],
    });
  });

  it('zero lines leaves the confirmation disabled with its reason wired by aria-describedby', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    const confirm = confirmButton();
    expect(confirm).toBeDisabled();
    const reason = document.getElementById(confirm.getAttribute('aria-describedby') ?? '');
    expect(reason).toBeInTheDocument();
    expect(reason).toHaveTextContent('Agregá al menos una línea para confirmar. El stock no se toca hasta que confirmes.');
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    expect(confirmButton()).toBeEnabled();
    expect(document.getElementById(confirmButton().getAttribute('aria-describedby') ?? ''))
      .toHaveTextContent('Se aplica todo junto; al confirmar el documento queda fijo y se corrige con un contra-asiento.');
    expect(within(documento).getByText('Sin aplicar')).toBeInTheDocument();
  });

  it('shows the document progress against the 190-line ceiling', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    expect(progressBar()).toHaveAttribute('aria-valuemax', String(stockEntryMaxLines));
    expect(progressBar()).toHaveAttribute('aria-valuenow', '0');
    expect(documento).toHaveTextContent(`0 de ${stockEntryMaxLines} líneas`);
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    expect(progressBar()).toHaveAttribute('aria-valuenow', '1');
    expect(documento).toHaveTextContent(`1 de ${stockEntryMaxLines} líneas`);
  });

  it('mirrors the summary in the mobile bar with its invalid-line state', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.change(within(documentPanel()).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '2' } });
    const summary = mobileSummary();
    expect(summary).toBeInTheDocument();
    expect(summary).toHaveTextContent('1 línea');
    expect(summary).toHaveTextContent('2 unidades');
    expect(summary).toHaveTextContent(`1 de ${stockEntryMaxLines} líneas`);
    expect(summary).toHaveTextContent('Sin duplicados');
    expect(within(summary).getByRole('button', { name: 'Confirmar ingreso' })).toBeEnabled();
    fireEvent.change(within(documentPanel()).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '0' } });
    expect(mobileSummary()).toHaveTextContent('cantidad inválida');
  });

  it('updates the totals when a quantity is edited or a line is removed', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.click(polarityButton('TOYO', 'NS60L', 'L'));
    fireEvent.change(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '5' } });
    expect(totalFor('Líneas')).toHaveTextContent(/Líneas\s*2/);
    expect(totalFor('Unidades')).toHaveTextContent(/Unidades\s*6/);
    fireEvent.click(within(documento).getByRole('button', { name: 'Quitar TOYO · NS60L polaridad L' }));
    expect(within(documento).queryByLabelText('Cantidad de TOYO · NS60L polaridad L')).not.toBeInTheDocument();
    expect(totalFor('Líneas')).toHaveTextContent(/Líneas\s*1/);
    expect(totalFor('Unidades')).toHaveTextContent(/Unidades\s*5/);
  });

  it('refuses an invalid quantity without sending anything', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.change(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '0' } });
    const dialog = openConfirm();
    expect(modalConfirm(dialog)).toBeDisabled();
    expect(within(dialog).getByRole('alert'))
      .toHaveTextContent('Cantidad inválida: ingresá un entero entre 1 y 1.000.000 en cada línea.');
    expect(h.posts()).toHaveLength(0);
  });

  it('confirms the exact payload with its supplier, shows the new document number and clears the draft', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    const before = h.catalogs().length;
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.change(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '3' } });
    fireEvent.change(within(documento).getByLabelText('Nota (opcional)'), { target: { value: 'Remito 0002' } });
    sendConfirm();
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    const post = h.posts()[0];
    expect(post.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(post.init.headers).toMatchObject({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf });
    expect(JSON.parse(String(post.init.body))).toEqual({
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/), supplier_id: 3,
      note: 'Remito 0002', lines: [{ variant_id: 4, quantity: 3 }],
    });
    expect(await within(documento).findByText(/Ingreso confirmado: documento 7/)).toBeInTheDocument();
    expect(within(documento).getByRole('status')).toHaveTextContent('Ingreso confirmado: documento 7 · 3 unidades.');
    expect(within(documento).getByLabelText('Nota (opcional)')).toHaveValue('');
    expect(totalFor('Líneas')).toHaveTextContent(/Líneas\s*0/);
    expect(totalFor('Unidades')).toHaveTextContent(/Unidades\s*0/);
    await waitFor(() => expect(h.catalogs().length).toBeGreaterThan(before));
    expect(h.catalogs().at(-1)?.url).toBe('/api/suppliers/3/catalog?kind=battery');
  });

  it('keeps the typed document and the same operation key when the outcome is uncertain', async () => {
    const h = harness({ create: () => errorReply('service_unavailable', 503) });
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.change(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '3' } });
    fireEvent.change(within(documento).getByLabelText('Nota (opcional)'), { target: { value: 'Remito 0002' } });
    const dialog = sendConfirm();
    await waitFor(() => expect(within(documento).getByRole('status')).toHaveTextContent(stockEntryErrorMessages.service_unavailable));
    expect(within(documento).queryByText(/Ingreso confirmado/)).not.toBeInTheDocument();
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(3);
    expect(within(documento).getByLabelText('Nota (opcional)')).toHaveValue('Remito 0002');
    fireEvent.click(modalConfirm(dialog));
    await waitFor(() => expect(h.posts()).toHaveLength(2));
    // The replay is the same intent: the same key and the same supplier.
    expect(h.posts()[1].init.body).toBe(h.posts()[0].init.body);
    expect(JSON.parse(String(h.posts()[1].init.body))).toMatchObject({ supplier_id: 3 });
  });

  it('reports a supplier that is no longer available without keeping the key', async () => {
    const h = harness({ create: () => errorReply('decision_conflict', 409) });
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    const dialog = sendConfirm();
    await waitFor(() => expect(within(documento).getByRole('status'))
      .toHaveTextContent(stockEntryErrorMessages.decision_conflict));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(stockEntryErrorMessages.decision_conflict);
    expect(h.posts()).toHaveLength(1);
  });

  it('disables the confirmation while the request is in flight', async () => {
    let resolve!: (value: Response) => void;
    const h = harness({ create: () => new Promise<Response>(yes => { resolve = yes; }) });
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.change(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'), { target: { value: '3' } });
    const dialog = openConfirm();
    fireEvent.click(modalConfirm(dialog));
    await waitFor(() => expect(confirmButton()).toBeDisabled());
    expect(modalConfirm(dialog)).toBeDisabled();
    expect(within(documento).getByRole('status')).toHaveTextContent('Confirmando ingreso…');
    fireEvent.click(modalConfirm(dialog));
    expect(h.posts()).toHaveLength(1);
    resolve(entryReply());
    await within(documento).findByText(/Ingreso confirmado: documento 7/);
    // The confirmed draft is empty again, so the same rule that starts the screen
    // disables it: zero lines cannot be confirmed twice.
    expect(confirmButton()).toBeDisabled();
  });
});

describe('stock entry bounded panels', () => {
  it('bounds the catalogue and the document with their own scroll regions and pinned footers', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    const catalogo = catalogPanel();
    const documento = documentPanel();
    // The catalogue: the search above the scroll, the table head inside it and the
    // counters pinned in a footer that is not part of the scrolling region.
    const catalogScroll = within(catalogo).getByRole('region', { name: 'Productos del catálogo' });
    expect(catalogScroll).toHaveClass('stock-catalog-scroll');
    expect(catalogScroll).not.toContainElement(within(catalogo).getByLabelText('Buscar marca, modelo o capacidad'));
    expect(catalogScroll).toContainElement(within(catalogo).getAllByRole('columnheader')[0]);
    const catalogFoot = catalogo.querySelector('.stock-catalog-foot') as HTMLElement;
    expect(catalogFoot).toBeInTheDocument();
    expect(catalogScroll).not.toContainElement(catalogFoot);
    expect(catalogFoot).toHaveTextContent('3 productos · 1 línea en el documento · 1 u.');
    // The document: the context and the note above, the lines in their own region
    // with its column header, and the totals with the confirm in the pinned footer.
    const docScroll = within(documento).getByRole('region', { name: 'Líneas del documento' });
    expect(docScroll).toHaveClass('stock-doc-scroll');
    expect(docScroll).toContainElement(within(documento).getByRole('columnheader', { name: 'Cantidad' }));
    expect(docScroll).not.toContainElement(within(documento).getByLabelText('Nota (opcional)'));
    const docFoot = documento.querySelector('.stock-doc-foot') as HTMLElement;
    expect(docFoot).toBeInTheDocument();
    expect(docScroll).not.toContainElement(docFoot);
    expect(docFoot).toContainElement(confirmButton());
    expect(docFoot).toHaveTextContent('Líneas');
    expect(docFoot).toHaveTextContent('Unidades');
  });

  it('keeps the document rows rendered inside its scroll region with the panel head and footer', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    const documento = documentPanel();
    expect(documento).toHaveClass('stock-document-panel');
    const docScroll = within(documento).getByRole('region', { name: 'Líneas del documento' });
    expect(docScroll).toHaveClass('stock-doc-scroll');
    expect(docScroll).toContainElement(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L'));
    const docHead = documento.querySelector<HTMLElement>('.stock-doc-head');
    expect(docHead).not.toBeNull();
    expect(within(docHead as HTMLElement).getByLabelText('Nota (opcional)')).toBeInTheDocument();
    const docFoot = documento.querySelector<HTMLElement>('.stock-doc-foot');
    expect(docFoot).not.toBeNull();
    expect(docFoot).toHaveTextContent('Líneas');
    expect(docFoot).toHaveTextContent('Unidades');
    expect(docFoot).toHaveTextContent('Progreso del documento');
    expect(docFoot).toHaveTextContent('Sin duplicados');
    expect(within(docFoot as HTMLElement).getByRole('button', { name: 'Confirmar ingreso' })).toBeInTheDocument();
  });

  it('keeps the operator copy free of the removed words and the removed kind step', async () => {
    const h = harness();
    await ready(h);
    expect(document.body.textContent).not.toMatch(/variante/i);
    expect(document.body.textContent).not.toMatch(/borrador local/i);
    expect(within(documentPanel()).getByText('Sin aplicar')).toBeInTheDocument();
    // No sentence explains a kind step that only exists when both kinds are offered.
    expect(screen.queryByText(/Queda elegido automáticamente/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Elegí el tipo de producto/)).not.toBeInTheDocument();
    expect(screen.getByText('Registrá la mercadería que entra al depósito. El stock se aplica recién al confirmar.')).toBeInTheDocument();
  });
});

describe('stock entry other products', () => {
  const productReply = (search: string) => new Response(
    catalogPage(search === 'nada' ? []
      : search === 'x12' ? [productRow(211, 98, 'Guantes de nitrilo', 'presentación: pack x12')]
        : [productRow(210, 97, 'Agua acidulada', 'volumen en L: 5 L'),
          productRow(211, 98, 'Guantes de nitrilo', 'presentación: pack x12')]),
    { status: 200, headers: { 'Content-Type': 'application/json' } });

  it('asks for the kind before reading anything and offers only the two kinds', async () => {
    const h = harness({ catalog: search => productReply(search) });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    const control = kindControl() as HTMLElement;
    expect(within(control).getAllByRole('button').map(button => button.getAttribute('aria-pressed')))
      .toEqual(['false', 'false']);
    // Nothing has been read and no document exists until the kind is chosen.
    expect(screen.queryByRole('region', { name: 'Catálogo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Documento' })).not.toBeInTheDocument();
    expect(h.catalogs()).toHaveLength(0);
    // The chosen kind is what the picker reads and what the document declares.
    chooseKind('Otros productos');
    expect(within(control).getByRole('button', { name: 'Otros productos' })).toHaveAttribute('aria-pressed', 'true');
    expect(await within(catalogPanel()).findByText('Agua acidulada')).toBeInTheDocument();
    expect(h.catalogs()[0].url).toBe('/api/suppliers/3/catalog?kind=other');
    expect(within(documentPanel()).getByRole('note', { name: 'Tipo del documento' })).toHaveTextContent('Otros productos');
  });

  it('collects every other product in the single Otros productos group', async () => {
    const h = harness({ catalog: search => productReply(search) });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Otros productos');
    const catalogo = catalogPanel();
    const head = await within(catalogo).findByRole('button', { name: /^Otros productos/ });
    expect(head).toHaveAttribute('aria-expanded', 'true');
    expect(head).toHaveTextContent('2 productos');
    // A product of another kind is added by its own name, with no polarity at all.
    expect(within(catalogo).getAllByRole('columnheader').map(column => column.textContent))
      .toEqual(['Producto', 'Agregar', 'En el documento']);
    expect(within(catalogo).getByText('volumen en L: 5 L')).toBeInTheDocument();
    expect(within(catalogo).queryByRole('button', { name: /polaridad/ })).not.toBeInTheDocument();
    expect(within(catalogo).getAllByRole('button', { name: /^Agregar / })).toHaveLength(2);
  });

  it('adds a product line with its name and detail and sends only a variant and a quantity', async () => {
    const h = harness({ catalog: search => productReply(search) });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Otros productos');
    const documento = documentPanel();
    await within(catalogPanel()).findByRole('button', { name: 'Agregar Agua acidulada' });
    fireEvent.click(addProduct('Agua acidulada'));
    expect(within(documento).getByLabelText('Cantidad de Agua acidulada')).toHaveValue(1);
    expect(within(documento).getByText('Agua acidulada')).toBeInTheDocument();
    expect(within(documento).getByText('volumen en L: 5 L')).toBeInTheDocument();
    // Nothing battery-specific is invented for a product line.
    expect(within(documento).queryByText(/Ah/)).not.toBeInTheDocument();
    expect(within(documento).queryByText(/Polaridad/)).not.toBeInTheDocument();
    fireEvent.change(within(documento).getByLabelText('Cantidad de Agua acidulada'), { target: { value: '20' } });
    sendConfirm();
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    expect(JSON.parse(String(h.posts()[0].init.body))).toEqual({
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/), supplier_id: 3, lines: [{ variant_id: 210, quantity: 20 }],
    });
  });

  it('asks for confirmation and discards the draft when the kind changes with a line', async () => {
    const h = harness({ catalog: (search, kind) => kind === 'other' ? productReply(search) : catalogReply(search) });
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.change(within(documento).getByLabelText('Nota (opcional)'), { target: { value: 'Remito 0002' } });
    chooseKind('Otros productos');
    const dialog = screen.getByRole('dialog', { name: 'Cambiar el tipo del ingreso' });
    expect(within(dialog).getByText(/nunca mezcla los dos tipos/)).toBeInTheDocument();
    expect(within(dialog).getByText(/no se convierten ni se migran/)).toBeInTheDocument();
    // Nothing changed while the confirmation is open.
    expect(h.catalogs().at(-1)?.url).toContain('kind=battery');
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(1);
    expect(within(documento).getByLabelText('Nota (opcional)')).toHaveValue('Remito 0002');
    // The deliberate change discards the draft of the other kind.
    chooseKind('Otros productos');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Cambiar el tipo del ingreso' }))
      .getByRole('button', { name: 'Descartar borrador y cambiar tipo' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await within(catalogPanel()).findByRole('button', { name: 'Agregar Agua acidulada' });
    expect(h.catalogs().at(-1)?.url).toContain('kind=other');
    expect(within(documento).queryByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).not.toBeInTheDocument();
    expect(within(documento).getByText('Todavía no agregaste líneas.')).toBeInTheDocument();
    expect(within(documento).getByLabelText('Nota (opcional)')).toHaveValue('');
    expect(within(documento).getByRole('note', { name: 'Tipo del documento' })).toHaveTextContent('Otros productos');
  });
});

describe('stock entry dialogs close on backdrop', () => {
  it('closes the confirmation dialog by its backdrop and keeps the draft when clicking inside', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    fireEvent.click(confirmButton());
    const dialog = confirmDialog();
    fireEvent.click(within(dialog).getByRole('heading', { name: 'Confirmar ingreso' }));
    expect(screen.getByRole('dialog', { name: 'Confirmar ingreso' })).toBeInTheDocument();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog', { name: 'Confirmar ingreso' })).not.toBeInTheDocument();
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(1);
    expect(confirmButton()).toHaveFocus();
  });

  it('closes the paste dialog by its backdrop and returns focus to its trigger', async () => {
    const h = harness();
    await ready(h);
    const trigger = within(catalogPanel()).getByRole('button', { name: 'Pegar lote' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Pegar lote' });
    fireEvent.click(within(dialog).getByLabelText('Líneas para pegar'));
    expect(screen.getByRole('dialog', { name: 'Pegar lote' })).toBeInTheDocument();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog', { name: 'Pegar lote' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes the supplier and kind confirmations by backdrop without discarding the draft', async () => {
    const h = harness();
    await ready(h);
    const documento = documentPanel();
    fireEvent.click(polarityButton('TOYO', 'NS40ZL', 'L'));
    await chooseSupplier('Baterías Sur');
    const supplierDialog = screen.getByRole('dialog', { name: 'Cambiar de proveedor' });
    fireEvent.click(within(supplierDialog).getByText(/no se convierten ni se migran/));
    expect(screen.getByRole('dialog', { name: 'Cambiar de proveedor' })).toBeInTheDocument();
    fireEvent.click(supplierDialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(supplierSelect().value).toBe('3');
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(1);

    chooseKind('Otros productos');
    const kind = screen.getByRole('dialog', { name: 'Cambiar el tipo del ingreso' });
    fireEvent.click(within(kind).getByText(/nunca mezcla los dos tipos/));
    expect(screen.getByRole('dialog', { name: 'Cambiar el tipo del ingreso' })).toBeInTheDocument();
    fireEvent.click(kind.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(documento).getByLabelText('Cantidad de TOYO · NS40ZL polaridad L')).toHaveValue(1);
    expect(h.catalogs().at(-1)?.url).toContain('kind=battery');
  });
});

describe('stock entry dedicated view', () => {
  it('leaves the entry view through its back action', async () => {
    const onBack = vi.fn();
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} onBack={onBack} />);
    await screen.findByRole('heading', { name: 'Nuevo ingreso de stock' });
    fireEvent.click(screen.getByRole('button', { name: 'Volver a ingresos' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
