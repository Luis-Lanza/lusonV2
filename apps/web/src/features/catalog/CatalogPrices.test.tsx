import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CatalogPrices from './CatalogPrices';
import {
  catalogPriceDestinationMessage, catalogPriceOrderMessage, catalogPriceWholesaleMessage,
  catalogPricesErrorMessages, catalogPricesListUnavailable,
} from '../../domains/catalogPricesModel';

const csrf = 'c'.repeat(43);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const branches = [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }, { id: 4, name: 'Sucursal C' }];
const priceOf = (branch: number, min: string, suggested: string, updatedAt = '2026-11-04T10:00:00Z') => ({
  branch_location_id: branch, min_price: min, suggested_price: suggested, updated_at: updatedAt,
  updated_by_account_id: 1, updated_by_display_name: 'Almacén',
});
// One row per battery: both polarities share the same price.
const batteryOf = (overrides: Record<string, unknown> = {}) => ({
  kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarities: ['L', 'R'],
  cells: ['B5', 'C5', 'D5'],
  prices: [priceOf(2, '85000.00', '96000.00'), priceOf(3, '88000.00', '99000.00', '2026-11-02T10:00:00Z')], ...overrides,
});
const unpriced = {
  kind: 'battery', catalog_entry_id: 3, brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarities: ['R'], cells: ['F5'],
  prices: [],
};
const pageBody = (rows: readonly unknown[] = [batteryOf(), unpriced], total = 95) => JSON.stringify({
  branches, rows, page: 1, page_size: 10, total,
});
// The product tab reads the same envelope with the other row shape: the name the
// catalogue publishes and the summary of its typed fields, and no battery attribute.
const productOf = (overrides: Record<string, unknown> = {}) => ({
  kind: 'other', catalog_entry_id: 11, name: 'Agua acidulada', detail: 'volumen en L: 5 L',
  prices: [priceOf(2, '1500.00', '1800.00'), priceOf(3, '1600.00', '1900.00', '2026-11-02T10:00:00Z')], ...overrides,
});
const unpricedProduct = { kind: 'other', catalog_entry_id: 12, name: 'Alcohol 96', detail: 'volumen en L: 1 L', prices: [] };
const productPageBody = (rows: readonly unknown[] = [productOf(), unpricedProduct], total = 4) => JSON.stringify({
  branches, rows, page: 1, page_size: 10, total,
});
const resultBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  catalog_entry_id: 1, written: 2, branch_ids: [2, 3], min_price: '85000.00', suggested_price: '96000.00',
  ...overrides,
});
// The wholesale amount has a read of its own, warehouse-only, joined to the matrix
// by `catalog_entry_id`: it never travels inside the branch payload.
const wholesalePrice = (overrides: Record<string, unknown> = {}) => ({
  price: '84000.00', updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1,
  updated_by_display_name: 'Almacén', ...overrides,
});
const wholesaleOf = (entryId: number, amount: Record<string, unknown> | null = null) => ({
  kind: 'battery', catalog_entry_id: entryId, brand: 'CAR', model: `NS40ZL-${entryId}`, capacity_ah: '35',
  polarities: ['L', 'R'], cells: [], wholesale_price: amount,
});
const wholesalePageBody = (rows: readonly unknown[] = [wholesaleOf(1), wholesaleOf(3)]) => JSON.stringify({
  rows, page: 1, page_size: 10, total: rows.length,
});
const wholesaleResultBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  catalog_entry_id: 1, price: '84000.00', ...overrides,
});
// El umbral global de stock bajo es su propia lectura dentro de esta sección.
const thresholdsBody = (battery = 3, other = 3) => JSON.stringify({ battery_threshold: battery, other_threshold: other });

function harness(options: {
  page?: (url: string) => Response | Promise<Response>;
  wholesale?: (url: string) => Response | Promise<Response>;
  write?: (body: string) => Response | Promise<Response>;
  wholesaleWrite?: (body: string) => Response | Promise<Response>;
  thresholdsWrite?: (body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === '/api/catalog/wholesale-prices') {
      return options.wholesaleWrite?.(String(init.body)) ?? json(wholesaleResultBody());
    }
    if (url.startsWith('/api/catalog/wholesale-prices?')) {
      return options.wholesale?.(url) ?? json(wholesalePageBody());
    }
    if (url === '/api/inventory/thresholds') {
      return init.method === 'PUT'
        ? options.thresholdsWrite?.(String(init.body)) ?? json(String(init.body))
        : json(thresholdsBody());
    }
    if (url === '/api/catalog/prices') return options.write?.(String(init.body)) ?? json(resultBody());
    // The product tab is the same read with the other kind: the default page follows it.
    if (url.startsWith('/api/catalog/prices?')) {
      return options.page?.(url) ?? json(url.includes('kind=other') ? productPageBody() : pageBody());
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls, reads: () => calls.filter(call => call.url.startsWith('/api/catalog/prices?')),
    writes: () => calls.filter(call => call.url === '/api/catalog/prices'),
    wholesaleReads: () => calls.filter(call => call.url.startsWith('/api/catalog/wholesale-prices?')),
    wholesaleWrites: () => calls.filter(call => call.url === '/api/catalog/wholesale-prices'),
    thresholdReads: () => calls.filter(call => call.url === '/api/inventory/thresholds' && (call.init.method ?? 'GET') === 'GET'),
    thresholdWrites: () => calls.filter(call => call.url === '/api/inventory/thresholds' && call.init.method === 'PUT') };
}

const pickRow = (label: string) => screen.getAllByRole('row')
  .find(row => row.id.startsWith('catalog-row-') && (row.textContent ?? '').startsWith(label))!;
const editButton = (label: string) => within(pickRow(label)).getByRole('button', { name: 'Editar precios' });
const openRow = (label: string) => {
  fireEvent.click(editButton(label));
  return screen.getByRole('dialog');
};
const amount = (detail: HTMLElement, label: string) => within(detail).getByRole('textbox', { name: label });
async function ready(h: ReturnType<typeof harness>) {
  render(<CatalogPrices csrf={csrf} brands={['CAR', 'TOYO']} fetcher={h.fetcher} />);
  await screen.findByRole('table');
}
/** The product tab of the same section: one click away from the battery page. */
async function productTab() {
  fireEvent.click(screen.getByRole('tab', { name: 'Otros productos' }));
  await screen.findByText('Agua acidulada');
}

describe('catalogue matrix', () => {
  it('lists one row per battery with both polarities, its branch chips and its action', async () => {
    const h = harness();
    await ready(h);
    const car = pickRow('CAR NS40ZL');
    expect(within(car).getByText('35 Ah · Polaridades L y R')).toBeInTheDocument();
    expect(within(car).getByText('A')).toBeInTheDocument();
    expect(within(car).getByText('B')).toBeInTheDocument();
    expect(within(car).getByText('C sin precio')).toBeInTheDocument();
    expect(within(car).getByRole('button', { name: 'Editar precios' })).toBeInTheDocument();
    expect(car).not.toHaveAttribute('aria-expanded');
    expect(car).not.toHaveAttribute('tabindex');
    expect(within(car).getByText('Almacén')).toBeInTheDocument();
    // A battery with a single polarity says so, and still gets a single row.
    expect(within(pickRow('TOYO NS60L')).getByText('45 Ah · Polaridad R')).toBeInTheDocument();
    expect(screen.getAllByRole('row').filter(row => row.id.startsWith('catalog-row-'))).toHaveLength(2);
    expect(screen.queryByText(/garantía/i)).not.toBeInTheDocument();
    expect(screen.getByText('95 baterías · abrí la edición en el panel lateral con «Editar precios»')).toBeInTheDocument();
    expect(h.reads()[0].url).toBe('/api/catalog/prices?kind=battery&page=1&page_size=10');
    expect(h.reads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  });

  it('opens the global low stock thresholds in a drawer from the heading, not as another screen', async () => {
    const h = harness();
    await ready(h);
    // The drawer is closed, so the thresholds are neither shown nor read yet.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(h.thresholdReads()).toHaveLength(0);
    const trigger = screen.getByRole('button', { name: 'Umbrales de stock' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Umbrales de stock bajo' });
    const thresholds = within(within(dialog).getByRole('region', { name: 'Umbral de stock bajo' }));
    await waitFor(() => expect(thresholds.getByLabelText('Umbral de baterías')).toHaveValue('3'));
    expect(thresholds.getByLabelText('Umbral de otros productos')).toHaveValue('3');
    // It is a drawer of this screen: the price matrix is still the screen it was opened on.
    expect(screen.getByRole('heading', { name: 'Catálogo de precios' })).toBeInTheDocument();
    expect(h.thresholdReads()).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('saves the thresholds from its drawer with the unchanged API body', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Umbrales de stock' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Umbrales de stock bajo' });
    const thresholds = within(within(dialog).getByRole('region', { name: 'Umbral de stock bajo' }));
    await waitFor(() => expect(thresholds.getByLabelText('Umbral de baterías')).toHaveValue('3'));
    fireEvent.change(thresholds.getByLabelText('Umbral de baterías'), { target: { value: '5' } });
    fireEvent.change(thresholds.getByLabelText('Umbral de otros productos'), { target: { value: '2' } });
    fireEvent.click(thresholds.getByRole('button', { name: 'Guardar umbrales' }));
    await waitFor(() => expect(h.thresholdWrites()).toHaveLength(1));
    expect(JSON.parse(String(h.thresholdWrites()[0].init.body)))
      .toEqual({ battery_threshold: 5, other_threshold: 2 });
    expect(await thresholds.findByText('Umbrales guardados: baterías 5 · otros productos 2.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('marks the thresholds drawer busy during save and refuses dismissal until the write resolves', async () => {
    let resolveWrite!: (response: Response) => void;
    const h = harness({ thresholdsWrite: () => new Promise<Response>(resolve => { resolveWrite = resolve; }) });
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Umbrales de stock' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Umbrales de stock bajo' });
    const thresholds = within(within(dialog).getByRole('region', { name: 'Umbral de stock bajo' }));
    await waitFor(() => expect(thresholds.getByLabelText('Umbral de baterías')).toHaveValue('3'));
    fireEvent.change(thresholds.getByLabelText('Umbral de baterías'), { target: { value: '5' } });
    fireEvent.change(thresholds.getByLabelText('Umbral de otros productos'), { target: { value: '2' } });
    fireEvent.click(thresholds.getByRole('button', { name: 'Guardar umbrales' }));
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).toBeVisible();
    resolveWrite(json(JSON.stringify({ battery_threshold: 5, other_threshold: 2 })));
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'false'));
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeEnabled();
    expect(await thresholds.findByText('Umbrales guardados: baterías 5 · otros productos 2.')).toBeInTheDocument();
  });

  it('offers search, brand and capacity only: the polarity no longer distinguishes a price', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByLabelText('Buscar marca o modelo')).toBeInTheDocument();
    expect(screen.getByLabelText('Marca')).toBeInTheDocument();
    expect(screen.getByLabelText('Capacidad')).toBeInTheDocument();
    expect(screen.queryByLabelText('Polaridad')).not.toBeInTheDocument();
    expect(h.reads().every(call => !call.url.includes('polarity'))).toBe(true);
  });

  it('reports an unavailable matrix and reads it again on demand', async () => {
    let failing = true;
    const h = harness({ page: () => failing ? json('{"error":"service_unavailable"}', 503) : json(pageBody()) });
    render(<CatalogPrices csrf={csrf} brands={['CAR', 'TOYO']} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(catalogPricesListUnavailable);
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar catálogo' }));
    await screen.findByText('CAR NS40ZL');
    expect(h.reads()).toHaveLength(2);
  });

  it('refilters from the panel and keeps the read contract in the query', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'CAR' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/prices?kind=battery&brand=CAR&page=1&page_size=10'));
    fireEvent.change(screen.getByLabelText('Capacidad'), { target: { value: '45' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/prices?kind=battery&brand=CAR&capacity=45&page=1&page_size=10'));
    fireEvent.change(screen.getByLabelText('Buscar marca o modelo'), { target: { value: 'NS40' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/catalog/prices?kind=battery&search=NS40&brand=CAR&capacity=45&page=1&page_size=10'));
  });

  it('offers page sizes up to 100 and re-reads both collections at the chosen size', async () => {
    const pageFor = (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams;
      return json(JSON.stringify({ branches, rows: [batteryOf()], page: Number(params.get('page')),
        page_size: Number(params.get('page_size')), total: 250 }));
    };
    const wholesaleFor = (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams;
      return json(JSON.stringify({ rows: [wholesaleOf(1)], page: Number(params.get('page')),
        page_size: Number(params.get('page_size')), total: 250 }));
    };
    const h = harness({ page: pageFor, wholesale: wholesaleFor });
    await ready(h);
    const select = screen.getByLabelText('Baterías por página');
    expect([...select.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
    fireEvent.change(select, { target: { value: '100' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/prices?kind=battery&page=1&page_size=100'));
    await waitFor(() => expect(h.wholesaleReads().at(-1)?.url)
      .toBe('/api/catalog/wholesale-prices?page=1&page_size=100'));
    expect(screen.getByText('Mostrando 1–1 de 250 baterías')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/prices?kind=battery&page=2&page_size=100'));
    expect(await screen.findByText('Mostrando 101–101 de 250 baterías')).toBeInTheDocument();
  });
});

describe('catalogue tabs', () => {
  it('opens on the battery tab, with the same two tabs the stock screens use', async () => {
    const h = harness();
    await ready(h);
    const tabs = screen.getByRole('tablist', { name: 'Tipo de producto del catálogo de precios' });
    expect(within(tabs).getByRole('tab', { name: 'Baterías' })).toHaveAttribute('aria-selected', 'true');
    expect(within(tabs).getByRole('tab', { name: 'Otros productos' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('columnheader', { name: 'Batería' })).toBeInTheDocument();
    expect(h.reads()[0].url).toContain('kind=battery');
  });

  it('switches the kind of the read, and back, without keeping the battery filters', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'CAR' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toContain('brand=CAR'));
    await productTab();
    // The product page asks for one kind and nothing else: no brand, no capacity.
    expect(h.reads().at(-1)?.url).toBe('/api/catalog/prices?kind=other&page=1&page_size=10');
    expect(screen.getByRole('tab', { name: 'Otros productos' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Baterías' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByLabelText('Buscar nombre o dato del producto')).toBeInTheDocument();
    expect(screen.queryByLabelText('Marca')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Capacidad')).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Producto' })).toBeInTheDocument();
    expect(screen.getByText('4 productos · abrí la edición en el panel lateral con «Editar precios»')).toBeInTheDocument();
    // The battery tab reads the battery page again, with no filter carried over either.
    fireEvent.click(screen.getByRole('tab', { name: 'Baterías' }));
    await screen.findByText('CAR NS40ZL');
    expect(h.reads().at(-1)?.url).toBe('/api/catalog/prices?kind=battery&page=1&page_size=10');
    expect(screen.getByRole('columnheader', { name: 'Batería' })).toBeInTheDocument();
  });

  it('closes the open price drawer of the tab it leaves, so no draft crosses kinds', async () => {
    const h = harness();
    await ready(h);
    openRow('CAR NS40ZL');
    expect(screen.getByRole('dialog')).toBeVisible();
    await productTab();
    // The draft of the battery row is gone whole: no amount field survives the tab.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Precios de CAR NS40ZL' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Precio mínimo de venta' })).toBeNull();
    expect(editButton('Agua acidulada')).toBeInTheDocument();
  });
});

describe('product catalogue', () => {
  it('shows the product name with its detail under it and no capacity at all', async () => {
    const h = harness();
    await ready(h);
    await productTab();
    const row = pickRow('Agua acidulada');
    expect(within(row).getByText('Agua acidulada')).toBeInTheDocument();
    expect(within(row).getByText('volumen en L: 5 L')).toBeInTheDocument();
    // Neither capacity nor polarity exists for a product, so neither is rendered.
    expect(within(row).queryByText(/Ah/)).toBeNull();
    expect(within(row).queryByText(/Polaridad/)).toBeNull();
    expect(within(row).getByText('A')).toBeInTheDocument();
    expect(within(row).getByText('C sin precio')).toBeInTheDocument();
    expect(within(pickRow('Alcohol 96')).getByText('volumen en L: 1 L')).toBeInTheDocument();
  });

  it('unfolds the same two amounts and the per-branch list without the polarity legend', async () => {
    const h = harness();
    await ready(h);
    await productTab();
    const detail = openRow('Agua acidulada');
    expect(within(detail).getByRole('heading', { name: 'Precios de Agua acidulada' })).toBeInTheDocument();
    expect(within(detail).getByText('volumen en L: 5 L')).toBeInTheDocument();
    // The legend names the two polarities of a battery: a product has none.
    expect(within(detail).queryByText(/Un mismo precio para/)).toBeNull();
    expect(amount(detail, 'Precio mínimo de venta')).toHaveValue('1500');
    expect(amount(detail, 'Precio sugerido de venta')).toHaveValue('1800');
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' })).toBeChecked();
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' })).toBeChecked();
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' })).not.toBeChecked();
    expect(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' })).toBeInTheDocument();
  });

  it('writes the product price with the unchanged body of the battery price', async () => {
    const h = harness({
      write: () => json(resultBody({ catalog_entry_id: 11, min_price: '1500.00', suggested_price: '1800.00' })),
    });
    await ready(h);
    await productTab();
    const detail = openRow('Agua acidulada');
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    // Same entry, same pair, same branches: the write never carried a kind.
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      catalog_entry_id: 11, min_price: '1500', suggested_price: '1800', branch_ids: [2, 3],
    });
    expect(await screen.findByText(/Precios aplicados: Agua acidulada · mínimo \$ 1\.500 · sugerido \$ 1\.800 en 2 sucursales\./))
      .toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('mirrors the server rules on a product before sending anything', async () => {
    const h = harness();
    await ready(h);
    await productTab();
    const detail = openRow('Agua acidulada');
    fireEvent.change(amount(detail, 'Precio sugerido de venta'), { target: { value: '1000' } });
    fireEvent.click(within(detail).getByRole('button', { name: /^Aplicar a / }));
    expect(within(detail).getByRole('alert')).toHaveTextContent(catalogPriceOrderMessage);
    fireEvent.change(amount(detail, 'Precio sugerido de venta'), { target: { value: '1800' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' }));
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 0 destinos' }));
    expect(within(detail).getByRole('alert')).toHaveTextContent(catalogPriceDestinationMessage);
    expect(h.writes()).toHaveLength(0);
  });
});

describe('catalogue price drawer', () => {
  it('opens the price editor as a lateral dialog from the row action', async () => {
    const h = harness();
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    expect(detail).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('dialog', { name: 'Precios de CAR NS40ZL' })).toBe(detail);
    expect(within(detail).getByRole('heading', { name: 'Precios de CAR NS40ZL' })).toBeInTheDocument();
    expect(within(detail).getByText('35 Ah · Polaridades L y R · 3 celdas de origen (B5, C5, D5)')).toBeInTheDocument();
    // The whole point of the section: one price covers both polarities.
    expect(within(detail).getByText('Un mismo precio para las polaridades L y R de esta batería.')).toBeInTheDocument();
    // The inline row form is gone: the only way in is the row action.
    expect(document.getElementById('catalog-detail-1')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toHaveFocus();
  });

  it('traps Tab inside the drawer and closes with Escape, backdrop and Cerrar, restoring focus to the row action', async () => {
    const h = harness();
    await ready(h);
    const trigger = editButton('CAR NS40ZL');
    trigger.focus();
    fireEvent.click(trigger);
    let detail = screen.getByRole('dialog');
    const close = within(detail).getByRole('button', { name: 'Cerrar' });
    const apply = within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' });
    apply.focus();
    fireEvent.keyDown(apply, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(apply).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    detail = screen.getByRole('dialog');
    fireEvent.click(detail.parentElement!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes with Cancelar and returns focus to the row action without writing', async () => {
    const h = harness();
    await ready(h);
    const trigger = editButton('CAR NS40ZL');
    trigger.focus();
    fireEvent.click(trigger);
    const detail = screen.getByRole('dialog');
    fireEvent.click(within(detail).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps the drawer in the DOM only while open and closes it on Escape before a write', async () => {
    const h = harness();
    await ready(h);
    const detail = openRow('TOYO NS60L');
    expect(within(detail).getByRole('heading', { name: 'Precios de TOYO NS60L' })).toBeInTheDocument();
    expect(within(detail).getByText('Un mismo precio para la polaridad R de esta batería.')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('marks the drawer aria-busy during save and refuses Escape while the write is in flight', async () => {
    let resolveWrite!: (response: Response) => void;
    const h = harness({ write: () => new Promise<Response>(resolve => { resolveWrite = resolve; }) });
    await ready(h);
    const trigger = editButton('CAR NS40ZL');
    trigger.focus();
    fireEvent.click(trigger);
    const detail = screen.getByRole('dialog');
    expect(detail).toHaveAttribute('aria-busy', 'false');
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' }));
    await waitFor(() => expect(detail).toHaveAttribute('aria-busy', 'true'));
    expect(within(detail).getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    expect(within(detail).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(detail).toBeVisible();
    resolveWrite(json(resultBody()));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(/Precios aplicados: CAR · NS40ZL/)).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe('catalogue detail form', () => {
  it('shows the pair, the per-branch values and the replaced-prices notice, with no product term', async () => {
    const h = harness();
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    expect(amount(detail, 'Precio mínimo de venta')).toHaveValue('85000');
    expect(amount(detail, 'Precio sugerido de venta')).toHaveValue('96000');
    expect(within(detail).queryByRole('textbox', { name: /garantía/i })).toBeNull();
    expect(within(detail).queryByText(/garantía/i)).toBeNull();
    const a = within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' });
    const b = within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' });
    const c = within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' });
    expect(a).toBeChecked(); expect(b).toBeChecked(); expect(c).not.toBeChecked();
    const optionA = a.closest('label')!; const optionB = b.closest('label')!;
    expect(within(optionA).getByText('mín $ 85.000')).toBeInTheDocument();
    expect(within(optionA).getByText('sug $ 96.000')).toBeInTheDocument();
    expect(within(optionB).getByText('mín $ 88.000')).toBeInTheDocument();
    expect(within(c.closest('label')!).getByText('sin precio')).toBeInTheDocument();
    expect(within(detail).getByText('Se van a reemplazar 2 precios existentes.')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' })).toBeInTheDocument();
  });

  it('follows the checked branches in the notice and the action', async () => {
    const h = harness();
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' }));
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' }));
    expect(within(detail).getByText('Se van a reemplazar 1 precio existente.')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' })).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' }));
    expect(within(detail).getByText('No se reemplaza ningún precio existente.')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Aplicar a 1 destino' })).toBeInTheDocument();
  });

  it('mirrors the server rules before sending anything', async () => {
    const h = harness();
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.change(amount(detail, 'Precio sugerido de venta'), { target: { value: '80000' } });
    fireEvent.click(within(detail).getByRole('button', { name: /^Aplicar a / }));
    expect(within(detail).getByRole('alert')).toHaveTextContent(catalogPriceOrderMessage);
    expect(h.writes()).toHaveLength(0);
    fireEvent.change(amount(detail, 'Precio sugerido de venta'), { target: { value: '96000.123' } });
    fireEvent.click(within(detail).getByRole('button', { name: /^Aplicar a / }));
    expect(within(detail).getByRole('alert')).toHaveTextContent('hasta dos decimales');
    expect(h.writes()).toHaveLength(0);
    fireEvent.change(amount(detail, 'Precio sugerido de venta'), { target: { value: '96000' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' }));
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 0 destinos' }));
    expect(within(detail).getByRole('alert')).toHaveTextContent(catalogPriceDestinationMessage);
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps the typed values and shows the server rejection', async () => {
    const h = harness({ write: () => json('{"error":"invalid_request"}', 400) });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.change(amount(detail, 'Precio mínimo de venta'), { target: { value: '86000' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 3 destinos' }));
    await within(detail).findByRole('alert');
    expect(within(detail).getByRole('alert')).toHaveTextContent(catalogPricesErrorMessages.invalid_request);
    expect(amount(detail, 'Precio mínimo de venta')).toHaveValue('86000');
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' })).toBeChecked();
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(h.writes()).toHaveLength(1);
  });

  it('names a retired branch, drops it from the checklist and keeps the typed amounts', async () => {
    const h = harness({ write: () => json('{"error":"retired_branch","branch_id":3}', 400) });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.change(amount(detail, 'Precio mínimo de venta'), { target: { value: '86000' } });
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' }));
    await within(detail).findByRole('alert');
    expect(within(detail).getByRole('alert'))
      .toHaveTextContent('La sucursal Sucursal B fue retirada: quitala de la lista y volvé a intentar. No se escribió ningún precio.');
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' })).not.toBeChecked();
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' })).toBeChecked();
    expect(amount(detail, 'Precio mínimo de venta')).toHaveValue('86000');
  });

  it('writes the price of the battery, and only prices and branches', async () => {
    const h = harness({ write: () => json(resultBody({ catalog_entry_id: 3, written: 1, branch_ids: [2] })) });
    await ready(h);
    const detail = openRow('TOYO NS60L');
    expect(within(detail).queryByRole('textbox', { name: /garantía/i })).toBeNull();
    fireEvent.change(amount(detail, 'Precio mínimo de venta'), { target: { value: '78000' } });
    fireEvent.change(amount(detail, 'Precio sugerido de venta'), { target: { value: '89000' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 1 destino' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      catalog_entry_id: 3, min_price: '78000', suggested_price: '89000', branch_ids: [2],
    });
  });
});

describe('catalogue with the persisted preview shape', () => {
  // Five active branches, as the warehouse really has, and a persisted writer whose
  // account has no display name: the row still has to render.
  const previewBranches = [
    { id: 2, name: 'Sucursal La Paz' }, { id: 3, name: 'Sucursal El Alto' },
    { id: 4, name: 'Sucursal Cochabamba' }, { id: 5, name: 'Sucursal Santa Cruz' }, { id: 6, name: 'Sucursal Oruro' },
  ];
  const persisted = (branch: number, updatedAt = '2026-11-04T23:14:07Z') => ({
    branch_location_id: branch, min_price: '100.00', suggested_price: '120.50',
    updated_at: updatedAt, updated_by_account_id: 1, updated_by_display_name: '',
  });
  const previewBattery = {
    kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarities: ['L', 'R'],
    cells: ['B5'], prices: [persisted(2), persisted(3, '2026-11-04T23:14:07.123456Z')],
  };
  const previewPage = () => json(JSON.stringify({
    branches: previewBranches, rows: [previewBattery], page: 1, page_size: 10, total: 95,
  }));

  it('re-reads and renders the matrix after a write', async () => {
    const h = harness({
      page: previewPage,
      write: () => json(resultBody({ min_price: '100.00', suggested_price: '120.50' })),
    });
    render(<CatalogPrices csrf={csrf} brands={['CAR']} fetcher={h.fetcher} />);
    await screen.findByRole('table');
    const detail = openRow('CAR NS40ZL');
    expect(amount(detail, 'Precio mínimo de venta')).toHaveValue('100');
    expect(within(detail).getByText('Un mismo precio para las polaridades L y R de esta batería.')).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      catalog_entry_id: 1, min_price: '100', suggested_price: '120.5', branch_ids: [2, 3],
    });
    // The section re-reads the matrix after the write, exactly like setRevision does.
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    expect(await screen.findByText(/Precios aplicados: CAR · NS40ZL · mínimo \$ 100 · sugerido \$ 120,50 en 2 sucursales\./))
      .toBeInTheDocument();
    expect(screen.queryByText(catalogPricesListUnavailable)).not.toBeInTheDocument();
    const row = pickRow('CAR NS40ZL');
    const updated = row.querySelector('[data-label="Última actualización"]')!;
    expect(updated.querySelector('time')).not.toBeNull();
    // An account with no display name contributes no line at all.
    expect(updated.querySelector('small')).toBeNull();
    // Five branches, two of them priced: the other three stay visibly unpriced.
    expect(within(row).getAllByText(/ sin precio/)).toHaveLength(3);
    expect(within(row).queryByText(/garantía/i)).toBeNull();
  });
});

describe('catalogue write outcome', () => {
  it('writes the block, collapses the row, refreshes the chips and reports what was written', async () => {
    let written = false;
    const h = harness({
      page: () => json(pageBody([batteryOf(written
        ? { prices: [priceOf(2, '85000.00', '96000.00', '2026-11-05T10:00:00Z'), priceOf(3, '85000.00', '96000.00', '2026-11-05T10:00:00Z'), priceOf(4, '50000.00', '96000.00', '2026-11-05T10:00:00Z')] }
        : {}), unpriced])),
      write: () => { written = true; return json(resultBody({ written: 3, branch_ids: [2, 3, 4] })); },
    });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.change(amount(detail, 'Precio mínimo de venta'), { target: { value: '85000' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 3 destinos' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].init).toMatchObject({ method: 'PUT', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3, 4],
    });
    await screen.findByText('Precios aplicados: CAR · NS40ZL · mínimo $ 85.000 · sugerido $ 96.000 en 3 sucursales.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(within(pickRow('CAR NS40ZL')).getByText('C')).toBeInTheDocument());
    expect(within(pickRow('CAR NS40ZL')).queryByText('C sin precio')).not.toBeInTheDocument();
    expect(h.reads().length).toBeGreaterThan(1);
  });
});

describe('the wholesale destination of the unfolded row', () => {
  const wholesaleEntry = (detail: HTMLElement) =>
    within(detail).getByRole('checkbox', { name: 'Aplicar a ventas por mayor' }).closest('label')!;

  it('adds the wholesale amount beside the pair, marked as the warehouse own', async () => {
    const h = harness({ wholesale: () => json(wholesalePageBody([wholesaleOf(1, wholesalePrice()), wholesaleOf(3)])) });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    // The third amount sits beside the pair, in the same row of fields.
    expect(within(detail).getAllByRole('textbox').map(field => field.getAttribute('id')))
      .toEqual(['catalog-min-1', 'catalog-suggested-1', 'catalog-wholesale-1']);
    expect(amount(detail, 'Precio mayorista')).toHaveValue('84000');
    // The boards mark it as the warehouse's own, quietly.
    expect(within(detail).getByText('Sólo el Almacén')).toBeInTheDocument();
    // And it is one of the destinations, drawn exactly like a branch, first in the list.
    expect(within(detail).getByRole('group', { name: 'Destinos a los que se aplica este precio' })).toBeInTheDocument();
    expect(within(detail).getAllByRole('checkbox').map(box => box.getAttribute('aria-label')))
      .toEqual(['Aplicar a ventas por mayor', 'Aplicar a Sucursal A', 'Aplicar a Sucursal B', 'Aplicar a Sucursal C']);
    const entry = wholesaleEntry(detail);
    expect(within(entry).getByText('Ventas por mayor')).toBeInTheDocument();
    expect(within(entry).getByText('sólo el Almacén')).toBeInTheDocument();
    expect(within(entry).getByText('$ 84.000')).toBeInTheDocument();
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a ventas por mayor' })).toBeChecked();
  });

  it('reads a battery with no wholesale amount as sin precio, never as zero', async () => {
    const h = harness();
    await ready(h);
    const detail = openRow('TOYO NS60L');
    const entry = wholesaleEntry(detail);
    expect(within(entry).getByText('sin precio')).toBeInTheDocument();
    expect(within(entry).queryByText(/0[.,]00/)).toBeNull();
    expect(amount(detail, 'Precio mayorista')).toHaveValue('');
    expect(within(detail).getByRole('checkbox', { name: 'Aplicar a ventas por mayor' })).not.toBeChecked();
    // The read is its own route: the branch payload never carried the amount.
    expect(h.wholesaleReads()[0].url).toBe('/api/catalog/wholesale-prices?page=1&page_size=10');
    expect(h.wholesaleReads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(h.reads().every(call => !call.url.includes('wholesale'))).toBe(true);
  });

  it.each([
    ['no branch at all', []],
    ['several branches', branches],
  ])('lists Ventas por mayor first with %s', async (_, destinations) => {
    const row = { kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
      polarities: ['L'], cells: [], prices: [] };
    const h = harness({
      page: () => json(JSON.stringify({ branches: destinations, rows: [row], page: 1, page_size: 10, total: 1 })),
      wholesale: () => json(wholesalePageBody([wholesaleOf(1)])),
    });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    const labels = within(detail).getAllByRole('checkbox').map(box => box.getAttribute('aria-label'));
    expect(labels[0]).toBe('Aplicar a ventas por mayor');
    expect(labels).toHaveLength(destinations.length + 1);
    expect(within(wholesaleEntry(detail)).getByText('sin precio')).toBeInTheDocument();
  });

  it('joins both reads by catalogue entry, whatever order the wholesale page comes in', async () => {
    const h = harness({
      wholesale: () => json(wholesalePageBody([wholesaleOf(3), wholesaleOf(1, wholesalePrice())])),
    });
    await ready(h);
    // The amount of entry 1 lands on CAR NS40ZL even though it is listed second.
    expect(within(wholesaleEntry(openRow('CAR NS40ZL'))).getByText('$ 84.000')).toBeInTheDocument();
    expect(within(wholesaleEntry(openRow('TOYO NS60L'))).getByText('sin precio')).toBeInTheDocument();
  });

  it('refuses a wholesale amount the product money parsing refuses, writing nothing', async () => {
    const h = harness();
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.change(amount(detail, 'Precio mayorista'), { target: { value: '84.000,00' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a ventas por mayor' }));
    fireEvent.click(within(detail).getByRole('button', { name: /^Aplicar a / }));
    expect(within(detail).getByRole('alert')).toHaveTextContent(catalogPriceWholesaleMessage);
    expect(h.writes()).toHaveLength(0);
    expect(h.wholesaleWrites()).toHaveLength(0);
    // The same parser the pair uses: three decimals are refused too.
    fireEvent.change(amount(detail, 'Precio mayorista'), { target: { value: '84000.123' } });
    fireEvent.click(within(detail).getByRole('button', { name: /^Aplicar a / }));
    expect(within(detail).getByRole('alert')).toHaveTextContent(catalogPriceWholesaleMessage);
    expect(h.wholesaleWrites()).toHaveLength(0);
  });

  it('writes the wholesale amount once when its box is ticked, and no branch at all', async () => {
    const h = harness({ wholesaleWrite: () => json(wholesaleResultBody({ catalog_entry_id: 3 })) });
    await ready(h);
    const detail = openRow('TOYO NS60L');
    fireEvent.change(amount(detail, 'Precio mayorista'), { target: { value: '84000' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a ventas por mayor' }));
    expect(within(detail).getByRole('button', { name: 'Aplicar a 1 destino' })).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 1 destino' }));
    await waitFor(() => expect(h.wholesaleWrites()).toHaveLength(1));
    expect(h.wholesaleWrites()[0].init).toMatchObject({ method: 'PUT', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.wholesaleWrites()[0].init.body)))
      .toEqual({ catalog_entry_id: 3, price: '84000' });
    // A destination that is not ticked is not written, and no branch price travelled.
    expect(h.writes()).toHaveLength(0);
    expect(await screen.findByText('Precios aplicados: TOYO · NS60L · mayorista $ 84.000.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('leaves the wholesale amount untouched when its box is unticked', async () => {
    const h = harness({ write: () => json(resultBody({ written: 3, branch_ids: [2, 3, 4] })) });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.change(amount(detail, 'Precio mayorista'), { target: { value: '84000' } });
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 3 destinos' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    // Byte for byte today's request: the unticked amount never travels and never deletes.
    expect(String(h.writes()[0].init.body))
      .toBe('{"catalog_entry_id":1,"min_price":"85000","suggested_price":"96000","branch_ids":[2,3,4]}');
    expect(h.wholesaleWrites()).toHaveLength(0);
  });

  it('writes both destinations in one click, each through its own collection', async () => {
    const h = harness({
      wholesale: () => json(wholesalePageBody([wholesaleOf(1, wholesalePrice()), wholesaleOf(3)])),
      write: () => json(resultBody({ written: 1, branch_ids: [4] })),
    });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    expect(within(detail).getByText('Se van a reemplazar 3 precios existentes.')).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' }));
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' }));
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' }));
    expect(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' })).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    await waitFor(() => expect(h.wholesaleWrites()).toHaveLength(1));
    // The pair travels in the branch payload and nowhere else.
    expect(Object.keys(JSON.parse(String(h.writes()[0].init.body))).sort())
      .toEqual(['branch_ids', 'catalog_entry_id', 'min_price', 'suggested_price']);
    expect(JSON.parse(String(h.writes()[0].init.body)))
      .toEqual({ catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [4] });
    expect(JSON.parse(String(h.wholesaleWrites()[0].init.body)))
      .toEqual({ catalog_entry_id: 1, price: '84000' });
    expect(await screen.findByText(
      'Precios aplicados: CAR · NS40ZL · mínimo $ 85.000 · sugerido $ 96.000 en 1 sucursal · mayorista $ 84.000.'))
      .toBeInTheDocument();
    // Both lists are re-read, so the chips and the amounts show what was written.
    await waitFor(() => expect(h.wholesaleReads().length).toBeGreaterThan(1));
  });

  it('reports a refused wholesale amount without denying the branch prices it did write', async () => {
    const h = harness({
      wholesale: () => json(wholesalePageBody([wholesaleOf(1, wholesalePrice()), wholesaleOf(3)])),
      write: () => json(resultBody({ written: 1, branch_ids: [4] })),
      wholesaleWrite: () => json('{"error":"forbidden"}', 403),
    });
    await ready(h);
    const detail = openRow('CAR NS40ZL');
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal A' }));
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal B' }));
    fireEvent.click(within(detail).getByRole('checkbox', { name: 'Aplicar a Sucursal C' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' }));
    await within(detail).findByRole('alert');
    const alert = within(detail).getByRole('alert').textContent ?? '';
    expect(alert).toContain('Los precios de las sucursales se aplicaron');
    expect(alert).toContain('el precio mayorista no se guardó');
    expect(alert).not.toContain('No se escribió ningún precio');
    expect(amount(detail, 'Precio mayorista')).toHaveValue('84000');
  });

  it('never shows the wholesale amount in the product catalogue', async () => {
    const h = harness();
    await ready(h);
    const batteryReads = h.wholesaleReads().length;
    await productTab();
    const detail = openRow('Agua acidulada');
    expect(within(detail).queryByRole('textbox', { name: 'Precio mayorista' })).toBeNull();
    expect(within(detail).queryByRole('checkbox', { name: 'Aplicar a ventas por mayor' })).toBeNull();
    expect(within(detail).queryByText('Ventas por mayor')).toBeNull();
    expect(within(detail).queryByText('Sólo el Almacén')).toBeNull();
    // A product is never wholesale: the second collection is not even read.
    expect(h.wholesaleReads()).toHaveLength(batteryReads);
    fireEvent.click(within(detail).getByRole('button', { name: 'Aplicar a 2 destinos' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      catalog_entry_id: 11, min_price: '1500', suggested_price: '1800', branch_ids: [2, 3],
    });
    expect(h.wholesaleWrites()).toHaveLength(0);
  });
});
