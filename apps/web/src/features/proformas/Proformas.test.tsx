import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import Proformas, { pricedLabel } from './ui';
import { quotePriceFloorMessage, quoteValidityMessage } from './model';

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const item = (overrides: Record<string, unknown> = {}) => ({
  catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
  brand: 'CAR', capacity_ah: '35',
  priced: true, suggested_price: '96000.00', min_price: '85000.00', available: 12, ...overrides,
});
const unpriced = {
  catalog_entry_id: 5, kind: 'battery', name: 'HYBRID · BT54L', detail: '54 Ah',
  brand: 'HYBRID', capacity_ah: '54',
  priced: false, suggested_price: null, min_price: null, available: 4,
};
const product = {
  catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada', detail: 'Envase 1 L',
  brand: '', capacity_ah: null,
  priced: true, suggested_price: '1500.00', min_price: '1200.00', available: 24,
};
const countsOf = (items: readonly Record<string, unknown>[]) => ({
  battery: items.filter(entry => entry.kind === 'battery').length,
  other: items.filter(entry => entry.kind === 'other').length,
});
const catalogBody = (items: readonly unknown[] = [item(), unpriced, product], total = items.length,
  counts = countsOf(items as readonly Record<string, unknown>[]), page = 1, pageSize = 25) => JSON.stringify({
  page, page_size: pageSize, total, counts, items,
});
/** One catalogue answer matching the page and page size the screen actually asked for. */
const catalogReply = (url: string, items: readonly unknown[], total: number,
  counts: { readonly battery: number; readonly other: number }) => {
  const query = new URL(url, 'http://localhost').searchParams;
  return json(catalogBody(items, total, counts, Number(query.get('page') ?? '1'),
    Number(query.get('page_size') ?? '25')));
};

/** The document the server echoes for the quotation the screen sent. */
const issuedBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({ proforma: {
  id: 12, number: 'PF-2-000012', origin_location_id: 2, origin_name: 'Sucursal A',
  quoted_branch_location_id: 2, quoted_branch_name: 'Sucursal A',
  issued_at: '2026-12-06T10:00:00Z', valid_days: 15, valid_until: '2026-12-21T10:00:00Z',
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310' },
  total: '96000.00', status: 'issued', void_motive: '', void_note: '',
  voided_at: null, voided_by_account_id: null, created_by_account_id: 2,
  created_at: '2026-12-06T10:00:00Z',
  lines: [{ ordinal: 1, catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
    quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00' }],
  ...overrides,
} });

const branches = [{ id: 1, name: 'Almacén Central' }, { id: 2, name: 'Sucursal A' },
  { id: 3, name: 'Sucursal B' }, { id: 4, name: 'Sucursal C' }];
const pair = (branch: number, updated: string) => ({ branch_location_id: branch, min_price: '85000.00',
  suggested_price: '96000.00', updated_at: updated, updated_by_account_id: 1, updated_by_display_name: '' });
/** The price matrix: branch A prices two entries, B one and C none. */
const pricesBody = (url: string) => {
  const kind = new URL(url, 'http://localhost').searchParams.get('kind');
  return JSON.stringify({
    branches: branches.slice(1),
    rows: kind === 'battery'
      ? [{ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
        polarities: ['L', 'R'], cells: ['B5'], prices: [pair(2, '2026-12-04T10:00:00Z'), pair(3, '2026-11-02T10:00:00Z')] }]
      : [{ kind: 'other', catalog_entry_id: 9, name: 'Agua acidulada', detail: 'Envase 1 L',
        prices: [pair(2, '2026-11-04T10:00:00Z')] }],
    page: 1, page_size: 50, total: 1,
  });
};

function harness(options: { catalog?: (url: string) => Response | Promise<Response>;
  create?: (init: RequestInit) => Response | Promise<Response>;
  prices?: (url: string) => Response | Promise<Response> } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/proformas/catalog?')) return options.catalog?.(url) ?? json(catalogBody());
    if (url === '/api/proformas' && init.method === 'POST') {
      return options.create?.(init) ?? json(issuedBody(), 201);
    }
    if (url.startsWith('/api/catalog/prices?')) return options.prices?.(url) ?? json(pricesBody(url));
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/proformas/catalog?')),
    writes: () => calls.filter(call => call.url === '/api/proformas') };
}

const rowOf = (title: string) => {
  const catalog = document.querySelector('.proformas-catalog-wrap') as HTMLElement;
  return within(catalog).getByText(title, { exact: true }).closest('tr') as HTMLElement;
};
const lineOf = (name: string) => screen.getByLabelText(`Cantidad de ${name}`).closest('.proformas-line') as HTMLElement;
function type(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}
function completeClient() {
  type(screen.getByLabelText('Cliente'), 'Marta Giménez');
  type(screen.getByLabelText('Teléfono'), '381 555 0198');
  type(screen.getByLabelText('Documento'), '27.884.310');
}
const emitButton = () => screen.getByRole('button', { name: 'Emitir proforma y descargar PDF' });
const emitDialog = () => screen.getByRole('dialog', { name: 'Emitir proforma' });
const add = (title: string) =>
  fireEvent.click(within(rowOf(title)).getByRole('button', { name: 'Agregar a la proforma' }));
function confirmEmit() {
  fireEvent.click(within(emitDialog()).getByRole('button', { name: 'Emitir proforma y descargar PDF' }));
}

async function branchScreen(h: ReturnType<typeof harness>, brands: readonly string[] = []) {
  render(<Proformas csrf={csrf} location={{ id: 2, name: 'Sucursal A' }} brands={brands}
    fetcher={h.fetcher} />);
  await screen.findByText('CAR · NS40ZL');
}
async function warehouseScreen(h: ReturnType<typeof harness>) {
  render(<Proformas csrf={csrf} location={{ id: 1, name: 'Almacén Central' }} warehouse branches={branches}
    fetcher={h.fetcher} />);
  await screen.findByRole('heading', { name: '¿Para qué sucursal cotizás?' });
}

/** The exact keys of the body the screen sent: the server's facts are never among them. */
function sentBody(init: RequestInit): Record<string, unknown> {
  const body = JSON.parse(String(init.body)) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(['branch_id', 'customer', 'lines', 'valid_days']);
  const raw = String(init.body);
  for (const forbidden of ['number', 'min_price', 'minimum', 'subtotal', '"total"', 'status',
    'created_by_account_id', 'origin_location_id']) {
    expect(raw).not.toContain(forbidden);
  }
  for (const line of body.lines as Record<string, unknown>[]) {
    expect(Object.keys(line).sort()).toEqual(['catalog_entry_id', 'quantity', 'unit_price']);
  }
  return body;
}

describe('the branch quotation screen', () => {
  it('adds an entry once, raises its quantity and reads the catalogue of its own branch', async () => {
    const h = harness();
    await branchScreen(h);
    expect(h.reads()[0].url).toBe('/api/proformas/catalog?page=1&page_size=25');
    add('CAR · NS40ZL');
    expect(lineOf('CAR · NS40ZL')).toBeInTheDocument();
    expect((screen.getByLabelText('Cantidad de CAR · NS40ZL') as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText('Precio unitario de CAR · NS40ZL') as HTMLInputElement).value).toBe('96.000,00');
    add('CAR · NS40ZL');
    expect((screen.getByLabelText('Cantidad de CAR · NS40ZL') as HTMLInputElement).value).toBe('2');
    expect(within(lineOf('CAR · NS40ZL')).getByText('Bs 192.000,00')).toBeInTheDocument();
    expect(screen.getByText('Total cotizado').closest('.proformas-row')).toHaveTextContent('Bs 192.000,00');
  });

  it('renders the catalogue as a dense table instead of cards and gives every row its add action', async () => {
    const h = harness();
    await branchScreen(h);
    expect(screen.getByRole('table', { name: /Catálogo de Sucursal A/ })).toBeInTheDocument();
    expect(document.querySelector('.proformas-cards')).toBeNull();
    expect(document.querySelectorAll('.proformas-catalog-table tbody tr')).toHaveLength(3);
    for (const name of ['CAR · NS40ZL', 'HYBRID · BT54L', 'Agua acidulada']) {
      expect(within(rowOf(name)).getByRole('button', { name: 'Agregar a la proforma' })).toBeInTheDocument();
    }
    const styles = readFileSync(`${import.meta.dirname}/proformas.css`, 'utf8');
    expect(styles).toMatch(/\.proformas-catalog-table\s+td\s*\{[^}]*height:\s*44px/);
  });

  it('keeps the quote rail labelled, sticky and 400px wide with the lines in their own scroll region', async () => {
    const h = harness();
    await branchScreen(h);
    const rail = screen.getByRole('complementary', { name: 'Cotización en curso' });
    expect(rail).toHaveClass('proformas-rail');
    add('CAR · NS40ZL');
    const region = screen.getByRole('region', { name: 'Líneas de la cotización, 1 en total' });
    expect(region).toHaveClass('proformas-lines-wrap');
    expect(within(region).getByText('CAR · NS40ZL')).toBeInTheDocument();
    const styles = readFileSync(`${import.meta.dirname}/proformas.css`, 'utf8');
    expect(styles).toMatch(/\.proformas-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+400px/);
    expect(styles).toMatch(/\.proformas-rail\s*\{[^}]*position:\s*sticky/);
    expect(styles).toMatch(/\.proformas-lines-wrap\s*\{[^}]*overflow:\s*auto/);
  });

  it('keeps the branch floor: a lower price is refused and the line keeps its own', async () => {
    const h = harness();
    await branchScreen(h);
    add('CAR · NS40ZL');
    const price = screen.getByLabelText('Precio unitario de CAR · NS40ZL');
    type(price, '84.000,00');
    expect(screen.getByRole('alert')).toHaveTextContent(quotePriceFloorMessage(8_500_000n));
    expect(screen.getByRole('alert')).toHaveTextContent('Bs 85.000,00');
    // The typed value stays on screen, but the document still holds the admitted price.
    type(price, '90.000,00');
    expect(within(lineOf('CAR · NS40ZL')).getByText(/Bs 6.000,00 por debajo del sugerido/)).toBeInTheDocument();
    expect(within(lineOf('CAR · NS40ZL')).getByText(/Mínimo autorizado Bs 85.000,00/)).toBeInTheDocument();
  });

  it('never offers the warehouse chooser to a branch session', async () => {
    const h = harness();
    await branchScreen(h);
    expect(screen.queryByRole('group', { name: 'Elegir la sucursal para la que se cotiza' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cambiar la sucursal' })).not.toBeInTheDocument();
    // The quote catalogue of a clerk is its own branch: the read names no branch at all.
    expect(h.reads().every(call => !call.url.includes('branch='))).toBe(true);
    expect(h.calls.some(call => call.url.startsWith('/api/catalog/prices'))).toBe(false);
  });

  it('shows the free quantity beside the price, and a three-digit one as it comes', async () => {
    const h = harness({ catalog: () => json(catalogBody([item(), product], 2)) });
    await branchScreen(h);
    expect(within(rowOf('CAR · NS40ZL')).getByText('12 disp.')).toBeInTheDocument();
    expect(within(rowOf('Agua acidulada')).getByText('24 disp.')).toBeInTheDocument();
  });

  it('prints a three-digit free quantity without grouping it as money', async () => {
    const h = harness({ catalog: () => json(catalogBody([item({ available: 120 })], 1)) });
    await branchScreen(h);
    expect(within(rowOf('CAR · NS40ZL')).getByText('120 disp.')).toBeInTheDocument();
  });

  it('still quotes an entry the branch has none of today, and says so without a hold', async () => {
    const h = harness({ catalog: () => json(catalogBody([item({ available: 0 })], 1)) });
    await branchScreen(h);
    const row = rowOf('CAR · NS40ZL');
    expect(within(row).getByText('0 disp.')).toBeInTheDocument();
    expect(within(row).getByText('Hoy no hay disponibles en Sucursal A. Igual se puede cotizar.')).toBeInTheDocument();
    // The free quantity is information, never a reservation of the goods.
    expect(within(row).queryByText(/reserv|apart|guard/i)).not.toBeInTheDocument();
    const addButton = within(row).getByRole('button', { name: 'Agregar a la proforma' });
    expect(addButton).toBeEnabled();
    fireEvent.click(addButton);
    expect((screen.getByLabelText('Cantidad de CAR · NS40ZL') as HTMLInputElement).value).toBe('1');
    completeClient();
    fireEvent.click(emitButton());
    confirmEmit();
    expect(await screen.findByText('PF-2-000012')).toBeInTheDocument();
    expect(sentBody(h.writes()[0].init).lines).toEqual([
      { catalog_entry_id: 1, quantity: 1, unit_price: '96000.00' }]);
  });

  it('refuses an entry the branch holds no price for, in words instead of a zero', async () => {
    const h = harness();
    await branchScreen(h);
    const row = rowOf('HYBRID · BT54L');
    expect(within(row).getByText('Sin precio en Sucursal A. No se puede cotizar hasta que el Almacén lo cargue.'))
      .toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Agregar a la proforma' })).toBeDisabled();
    expect(within(row).getByText('Bs —')).toBeInTheDocument();
  });

  it('asks confirmation before emitting and cancels without sending', async () => {
    const h = harness();
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    fireEvent.click(emitButton());
    const dialog = emitDialog();
    expect(dialog).toBeVisible();
    expect(within(dialog).getByText(/Marta Giménez/)).toBeInTheDocument();
    expect(within(dialog).getByText(/27\.884\.310/)).toBeInTheDocument();
    expect(within(dialog).getByText(/15 días/)).toBeInTheDocument();
    expect(within(dialog).getByText(/1 línea|1 \(máximo 190\)/)).toBeInTheDocument();
    expect(within(dialog).getByText('Bs 96.000,00')).toBeInTheDocument();
    expect(within(dialog).getByText(/Al confirmar se emite la proforma y queda listo el enlace «Descargar PDF»/))
      .toBeInTheDocument();
    expect(within(dialog).queryByText(/La descarga del PDF se inicia al confirmar/)).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog', { name: 'Emitir proforma' })).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
    expect(screen.getByLabelText('Cliente')).toHaveValue('Marta Giménez');
  });

  it('issues once after confirmation and replaces the working state with the number and its download', async () => {
    const h = harness();
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    expect(screen.getByText('Se emite hoy').closest('.proformas-dates')).toHaveTextContent(/Vence/);
    fireEvent.click(emitButton());
    expect(emitDialog()).toBeVisible();
    expect(h.writes()).toHaveLength(0);
    confirmEmit();
    const issued = await screen.findByText('PF-2-000012');
    expect(issued).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Descargar PDF' });
    expect(link).toHaveAttribute('href', '/api/proformas/12/proforma.pdf');
    expect(link).toHaveAttribute('download');
    // The working state is replaced, not duplicated, and the body carries nothing the server decides.
    expect(screen.queryByRole('button', { name: 'Emitir proforma y descargar PDF' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Cantidad de CAR · NS40ZL')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Emitir proforma' })).not.toBeInTheDocument();
    const body = sentBody(h.writes()[0].init);
    expect(body).toEqual({
      branch_id: 2, valid_days: 15,
      customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310' },
      lines: [{ catalog_entry_id: 1, quantity: 1, unit_price: '96000.00' }],
    });
    expect(new Headers(h.writes()[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
  });

  it('states the validity it was given and refuses one outside the contract', async () => {
    const h = harness();
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    type(screen.getByLabelText('Válida por (días)'), '30');
    expect(screen.getByText('Vence').closest('.proformas-dates')).not.toHaveTextContent('—');
    type(screen.getByLabelText('Válida por (días)'), '0');
    expect(screen.getByText(quoteValidityMessage)).toBeInTheDocument();
    expect(emitButton()).toBeDisabled();
    expect(h.writes()).toHaveLength(0);
  });

  it('confirms exactly once and names the floor the server refused', async () => {
    const h = harness({
      create: () => json({ error: 'below_minimum', catalog_entry_id: 1, minimum: '85000.00' }, 409),
    });
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    fireEvent.click(emitButton());
    confirmEmit();
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('CAR · NS40ZL: El precio no puede quedar por debajo del mínimo de la sucursal Bs 85.000,00. No se registró nada.');
    expect(h.writes()).toHaveLength(1);
    // The screen is still working: the cart and the client are the operator's.
    expect(screen.getByLabelText('Cliente')).toHaveValue('Marta Giménez');
    expect(screen.queryByRole('dialog', { name: 'Emitir proforma' })).not.toBeInTheDocument();
  });

  it('never confirms twice while one quotation is in flight', async () => {
    let release: (() => void) | null = null;
    const held = new Promise<void>(resolve => { release = resolve; });
    const h = harness({ create: async () => { await held; return json(issuedBody(), 201); } });
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    fireEvent.click(emitButton());
    const confirm = within(emitDialog()).getByRole('button', { name: 'Emitir proforma y descargar PDF' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(emitDialog()).toHaveAttribute('aria-busy', 'true');
    release!();
    await screen.findByText('PF-2-000012');
    expect(h.writes()).toHaveLength(1);
  });

  it('refuses an answered document that does not repeat what was sent', async () => {
    const h = harness({ create: () => json(issuedBody({ customer: {
      name: 'Otra persona', phone: '', document: '' } }), 201) });
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    fireEvent.click(emitButton());
    confirmEmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La respuesta del servidor no es válida. No pudimos confirmar la proforma.');
    expect(screen.queryByText('PF-2-000012')).not.toBeInTheDocument();
  });
});

describe('the warehouse quotation screen', () => {
  it('asks which branch it quotes first: no catalogue and no emit until one is chosen', async () => {
    const h = harness();
    await warehouseScreen(h);
    await waitFor(() => expect(screen.getByRole('button', { name: /Sucursal A/ })).toHaveTextContent('2 productos con precio'));
    expect(h.reads()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Emitir proforma y descargar PDF' })).not.toBeInTheDocument();
    // The cell of a branch that prices nothing says it in words, never as a zero.
    const empty = screen.getByRole('button', { name: /Sucursal C/ });
    expect(empty).toBeDisabled();
    expect(empty).toHaveTextContent('Sin precios cargados: no se puede cotizar todavía');
    expect(empty).not.toHaveTextContent(/\b0 productos/);
    // Choosing a branch reads its list and names it in the rail, with the warehouse's own series.
    fireEvent.click(screen.getByRole('button', { name: /Sucursal A/ }));
    await screen.findByRole('heading', { name: 'Catálogo de Sucursal A' });
    expect(h.reads()[0].url).toBe('/api/proformas/catalog?branch=2&page=1&page_size=25');
    expect(screen.getByText('Cotizando para Sucursal A')).toBeInTheDocument();
    expect(screen.getByText('PF-1-…')).toBeInTheDocument();
    expect(emitButton()).toBeDisabled();
    expect(pricedLabel(0)).toBe('Sin precios cargados: no se puede cotizar todavía');
    expect(pricedLabel(1)).toBe('1 producto con precio');
  });

  it('quotes with the list of the chosen branch and sends that branch and nothing else', async () => {
    const warehouseDocument = { ...JSON.parse(issuedBody()).proforma,
      number: 'PF-1-000007', origin_location_id: 1, origin_name: 'Almacén Central',
      quoted_branch_location_id: 3, quoted_branch_name: 'Sucursal B' };
    const h = harness({ create: () => json(JSON.stringify({ proforma: warehouseDocument }), 201) });
    await warehouseScreen(h);
    await waitFor(() => expect(screen.getByRole('button', { name: /Sucursal B/ })).toHaveTextContent('1 producto con precio'));
    fireEvent.click(screen.getByRole('button', { name: /Sucursal B/ }));
    await screen.findByRole('heading', { name: 'Catálogo de Sucursal B' });
    add('CAR · NS40ZL');
    completeClient();
    fireEvent.click(emitButton());
    confirmEmit();
    // The document is the warehouse's own series, and it names the branch whose prices it prints.
    expect(await screen.findByText('PF-1-000007')).toBeInTheDocument();
    expect(screen.getByText('Emitida por Almacén Central')).toBeInTheDocument();
    const body = sentBody(h.writes()[0].init);
    expect(body.branch_id).toBe(3);
    expect(body.lines).toEqual([{ catalog_entry_id: 1, quantity: 1, unit_price: '96000.00' }]);
    expect(h.reads()[0].url).toBe('/api/proformas/catalog?branch=3&page=1&page_size=25');
  });

  it('starts the quotation over when the warehouse changes the quoted branch', async () => {
    const h = harness();
    await warehouseScreen(h);
    await waitFor(() => expect(screen.getByRole('button', { name: /Sucursal A/ })).toHaveTextContent('productos con precio'));
    fireEvent.click(screen.getByRole('button', { name: /Sucursal A/ }));
    await screen.findByRole('heading', { name: 'Catálogo de Sucursal A' });
    add('CAR · NS40ZL');
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar la sucursal' }));
    await screen.findByRole('heading', { name: '¿Para qué sucursal cotizás?' });
    expect(screen.queryByLabelText('Cantidad de CAR · NS40ZL')).not.toBeInTheDocument();
  });

  it('states a price list it could not read instead of inventing the branch counts', async () => {
    const h = harness({ prices: () => json({ error: 'service_unavailable' }, 503) });
    await warehouseScreen(h);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo consultar la lista de precios de las sucursales. Revisá la conexión e intentá de nuevo.');
    expect(screen.getByRole('button', { name: /Sucursal C/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Sucursal C/ })).toHaveTextContent('No pudimos leer su lista de precios');
  });
});

describe('the shelf of the quotation screen', () => {
  it('filters by kind on the server and counts the whole catalogue under the current search', async () => {
    const h = harness({ catalog: url => {
      const kind = new URL(url, 'http://localhost').searchParams.get('kind');
      const items = kind === 'battery' ? [item()] : kind === 'other' ? [product] : [item(), product];
      return catalogReply(url, items, kind === 'battery' ? 84 : kind === 'other' ? 44 : 128,
        { battery: 84, other: 44 });
    } });
    await branchScreen(h);
    // The tabs count the whole catalogue, not the two rows of this page.
    expect(screen.getByRole('button', { name: 'Todas · 128' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Baterías · 84' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Otros productos · 44' })).toBeInTheDocument();
    expect(h.reads()[0].url).toBe('/api/proformas/catalog?page=1&page_size=25');

    fireEvent.click(screen.getByRole('button', { name: 'Baterías · 84' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?kind=battery&page=1&page_size=25'));
    await waitFor(() => expect(screen.queryByText('Agua acidulada')).not.toBeInTheDocument());
    expect(rowOf('CAR · NS40ZL')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Baterías · 84' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Otros productos · 44' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?kind=other&page=1&page_size=25'));
    await waitFor(() => expect(rowOf('Agua acidulada')).toBeInTheDocument());
    expect(screen.queryByText('CAR · NS40ZL')).not.toBeInTheDocument();

    // A search keeps the chosen kind and asks the server for the new counters.
    fireEvent.change(screen.getByLabelText('Buscar en el catálogo'), { target: { value: 'agua' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?search=agua&kind=other&page=1&page_size=25'));
  });

  it('offers MARCA and CAPACIDAD on both and battery tabs, hidden and cleared for other products', async () => {
    const h = harness({ catalog: url => {
      const query = new URL(url, 'http://localhost').searchParams;
      const kind = query.get('kind');
      const battery = ['brand', 'capacity'].some(key => query.get(key));
      if (kind === 'other') return catalogReply(url, battery ? [] : [product], battery ? 0 : 1,
        battery ? { battery: 1, other: 0 } : { battery: 0, other: 1 });
      if (battery) return catalogReply(url, [item()], 1, { battery: 1, other: 0 });
      return catalogReply(url, [item(), unpriced, product], 3, { battery: 2, other: 1 });
    } });
    await branchScreen(h, ['CAR', 'HYBRID', 'LUSON']);
    const brand = screen.getByLabelText('Marca') as HTMLSelectElement;
    const capacity = screen.getByLabelText('Capacidad') as HTMLSelectElement;
    expect(Array.from(brand.options).map(option => option.value))
      .toEqual(['', 'CAR', 'HYBRID', 'LUSON']);
    expect(Array.from(capacity.options).map(option => option.textContent))
      .toEqual(['Todas', '35 Ah', '54 Ah']);
    expect(screen.queryByLabelText('Polaridad')).not.toBeInTheDocument();

    fireEvent.change(brand, { target: { value: 'CAR' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&page=1&page_size=25'));
    fireEvent.change(screen.getByLabelText('Capacidad'), { target: { value: '35' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&capacity=35&page=1&page_size=25'));
    expect(h.reads().at(-1)?.url).not.toContain('polarity');

    // Switching to batteries keeps the battery filters.
    fireEvent.click(screen.getByRole('button', { name: 'Baterías · 1' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?kind=battery&brand=CAR&capacity=35&page=1&page_size=25'));
    expect(screen.getByLabelText('Marca')).toBeInTheDocument();

    // Switching to other products hides them and clears the stale battery filters from the request.
    fireEvent.click(screen.getByRole('button', { name: /Otros productos/ }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?kind=other&page=1&page_size=25'));
    await waitFor(() => expect(screen.queryByLabelText('Marca')).not.toBeInTheDocument());
    expect(screen.queryByLabelText('Capacidad')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filtros (2)' })).not.toBeInTheDocument();

    // Going back starts the battery filters empty instead of restoring the stale ones.
    fireEvent.click(screen.getByRole('button', { name: /^Todas · / }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?page=1&page_size=25'));
    await waitFor(() => expect(screen.getByLabelText('Marca')).toHaveValue(''));
    expect(screen.getByLabelText('Capacidad')).toHaveValue('');
  });

  it('renders no scope claim under Qué cotizar', async () => {
    const h = harness();
    await branchScreen(h);
    expect(screen.getByRole('heading', { name: 'Qué cotizar' })).toBeInTheDocument();
    expect(screen.queryByText(/El filtro por tipo/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('no sólo la página visible');
    expect(document.body.textContent).not.toContain('cubren todo el catálogo');
  });

  it('words the empty state truthfully for battery-filter-only results while keeping the search wording', async () => {
    const h = harness({ catalog: url => {
      const query = new URL(url, 'http://localhost').searchParams;
      if (query.get('brand') || query.get('search')) {
        return catalogReply(url, [], 0, { battery: 0, other: 0 });
      }
      return catalogReply(url, [item()], 1, { battery: 1, other: 0 });
    } });
    await branchScreen(h, ['CAR']);
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'CAR' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&page=1&page_size=25'));
    expect(await screen.findByText('Sin resultados para los filtros de batería (marca y capacidad). '
      + 'Probá ampliar la marca o la capacidad.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Limpiar filtros' })).toBeInTheDocument();
    expect(screen.queryByText(/Sin resultados para esta búsqueda/)).not.toBeInTheDocument();

    // The Baterías tab keeps its suffix on the filter-only empty state.
    fireEvent.click(screen.getByRole('button', { name: /^Baterías · / }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?kind=battery&brand=CAR&page=1&page_size=25'));
    expect(await screen.findByText('Sin resultados para los filtros de batería (marca y capacidad) en Baterías. '
      + 'Probá ampliar la marca o la capacidad.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?kind=battery&page=1&page_size=25'));

    fireEvent.click(screen.getByRole('button', { name: /^Todas · / }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?page=1&page_size=25'));
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'CAR' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&page=1&page_size=25'));
    fireEvent.change(screen.getByLabelText('Buscar en el catálogo'), { target: { value: 'zzz' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?search=zzz&brand=CAR&page=1&page_size=25'));
    expect(await screen.findByText('Sin resultados para esta búsqueda.')).toBeInTheDocument();
    const empty = document.querySelector('.proformas-empty') as HTMLElement;
    expect(within(empty).queryByText(/filtros de batería/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Limpiar búsqueda' })).toBeInTheDocument();
  });

  it('keeps the chosen capacity selectable when the new page no longer holds it', async () => {
    const h = harness({ catalog: url => {
      const query = new URL(url, 'http://localhost').searchParams;
      const capacity = query.get('capacity');
      if (capacity !== null) return catalogReply(url, [item({ catalog_entry_id: 7, name: 'TOYO · NS60',
        brand: 'TOYO', capacity_ah: '60' })], 1, { battery: 1, other: 0 });
      return catalogReply(url, [item(), unpriced], 30, { battery: 30, other: 0 });
    } });
    await branchScreen(h);
    const capacity = screen.getByLabelText('Capacidad') as HTMLSelectElement;
    expect(Array.from(capacity.options).map(option => option.value)).toEqual(['', '35', '54']);
    fireEvent.change(capacity, { target: { value: '35' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?capacity=35&page=1&page_size=25'));
    // The page now carries only 60 Ah, but the selected 35 Ah stays in the control.
    await waitFor(() => expect(Array.from((screen.getByLabelText('Capacidad') as HTMLSelectElement).options)
      .map(option => option.value)).toEqual(['', '35', '60']));
    expect(screen.getByLabelText('Capacidad')).toHaveValue('35');
  });

  it('returns to page 1 whenever a battery filter changes and carries every filter in the read', async () => {
    const h = harness({ catalog: url => {
      const query = new URL(url, 'http://localhost').searchParams;
      const battery = ['brand', 'capacity'].some(key => query.get(key));
      if (battery) return catalogReply(url, [item()], 84, { battery: 84, other: 0 });
      return catalogReply(url, [item(), product], 128, { battery: 84, other: 44 });
    } });
    await branchScreen(h, ['CAR']);
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?page=2&page_size=25'));

    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'CAR' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&page=1&page_size=25'));
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&page=2&page_size=25'));

    fireEvent.change(screen.getByLabelText('Capacidad'), { target: { value: '35' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&capacity=35&page=1&page_size=25'));
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?brand=CAR&capacity=35&page=2&page_size=25'));
  });

  it('folds the battery filters behind the Filtros (2) disclosure on narrow widths', async () => {
    const h = harness();
    await branchScreen(h, ['CAR']);
    const toggle = screen.getByRole('button', { name: 'Filtros (2)' });
    expect(screen.queryByRole('button', { name: 'Filtros (3)' })).not.toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'proformas-secondary-filters');
    const filters = document.getElementById('proformas-secondary-filters')!;
    expect(filters).toHaveAttribute('data-open', 'false');
    expect(within(filters).getByLabelText('Marca')).toBeInTheDocument();
    expect(within(filters).getByLabelText('Capacidad')).toBeInTheDocument();
    expect(within(filters).queryByLabelText('Polaridad')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(filters).toHaveAttribute('data-open', 'true');
    fireEvent.change(within(filters).getByLabelText('Capacidad'), { target: { value: '35' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?capacity=35&page=1&page_size=25'));
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(filters).toHaveAttribute('data-open', 'false');
  });

  it('pages 25/50/100 with the filtered total of the server', async () => {
    const h = harness({ catalog: url => {
      const kind = new URL(url, 'http://localhost').searchParams.get('kind');
      return catalogReply(url, [item()], kind === 'battery' ? 84 : 128, { battery: 84, other: 44 });
    } });
    await branchScreen(h);
    const select = screen.getByLabelText('Productos por página') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toEqual(['25', '50', '100']);
    expect(select).toHaveValue('25');
    expect(screen.getByRole('navigation', { name: 'Paginación del catálogo de la cotización' }))
      .toHaveTextContent('Mostrando 1–1 de 128');

    fireEvent.change(select, { target: { value: '100' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?page=1&page_size=100'));
    expect(screen.getByLabelText('Productos por página')).toHaveValue('100');

    fireEvent.click(screen.getByRole('button', { name: 'Baterías · 84' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas/catalog?kind=battery&page=1&page_size=100'));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Paginación del catálogo de la cotización' }))
      .toHaveTextContent('Mostrando 1–1 de 84'));
  });

  it('states a catalogue it could not read and offers the retry', async () => {
    const h = harness({ catalog: () => json({ error: 'service_unavailable' }, 503) });
    render(<Proformas csrf={csrf} location={{ id: 2, name: 'Sucursal A' }} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo consultar el catálogo de la sucursal. Revisá la conexión e intentá de nuevo.');
    expect(screen.getByRole('button', { name: 'Reintentar catálogo' })).toBeInTheDocument();
  });

  it('stacks the desk to one column and keeps 44px targets at 1100 and 767', () => {
    const styles = readFileSync(`${import.meta.dirname}/proformas.css`, 'utf8');
    expect(styles).toMatch(/@media\s*\(max-width:\s*1100px\)[\s\S]*?\.proformas-layout[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*1100px\)[\s\S]*?\.proformas-rail\s*\{[^}]*position:\s*static/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-client\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-catalog-table/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?min-height:\s*44px/);
    expect(styles).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(styles).toMatch(/\.proformas-filter-toggle\s*\{[^}]*display:\s*none/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-filter-toggle\s*\{[^}]*display:\s*inline-flex/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-filter-toggle\s*\{[^}]*min-height:\s*44px/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-secondary-filters\[data-open="false"\]\s*\{[^}]*display:\s*none/);
  });
});
