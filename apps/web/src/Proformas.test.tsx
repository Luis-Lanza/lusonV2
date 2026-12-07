import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import Proformas, { pricedLabel } from './Proformas';
import { quotePriceFloorMessage, quoteValidityMessage } from './proformasModel';

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const item = (overrides: Record<string, unknown> = {}) => ({
  catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
  priced: true, suggested_price: '96000.00', min_price: '85000.00', available: 12, ...overrides,
});
const unpriced = {
  catalog_entry_id: 5, kind: 'battery', name: 'HYBRID · BT54L', detail: '54 Ah',
  priced: false, suggested_price: null, min_price: null, available: 4,
};
const product = {
  catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada', detail: 'Envase 1 L',
  priced: true, suggested_price: '1500.00', min_price: '1200.00', available: 24,
};
const catalogBody = (items: readonly unknown[] = [item(), unpriced, product], total = 3) => JSON.stringify({
  page: 1, page_size: 25, total, items,
});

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

const cardOf = (title: string) => screen.getByRole('heading', { name: title }).closest('article') as HTMLElement;
const lineOf = (name: string) => screen.getByLabelText(`Cantidad de ${name}`).closest('.proformas-line') as HTMLElement;
function type(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}
function completeClient() {
  type(screen.getByLabelText('Cliente'), 'Marta Giménez');
  type(screen.getByLabelText('Teléfono'), '381 555 0198');
  type(screen.getByLabelText('Documento'), '27.884.310');
}
const emit = () => screen.getByRole('button', { name: 'Emitir proforma y descargar PDF' });
const add = (title: string) =>
  fireEvent.click(within(cardOf(title)).getByRole('button', { name: 'Agregar a la proforma' }));

async function branchScreen(h: ReturnType<typeof harness>) {
  render(<Proformas csrf={csrf} location={{ id: 2, name: 'Sucursal A' }} fetcher={h.fetcher} />);
  await screen.findByRole('heading', { name: 'CAR · NS40ZL' });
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
    const h = harness({ catalog: () => json(catalogBody([item(), product], 3)) });
    await branchScreen(h);
    expect(within(cardOf('CAR · NS40ZL')).getByText('12 disp.')).toBeInTheDocument();
    expect(within(cardOf('Agua acidulada')).getByText('24 disp.')).toBeInTheDocument();
  });

  it('prints a three-digit free quantity without grouping it as money', async () => {
    const h = harness({ catalog: () => json(catalogBody([item({ available: 120 })], 1)) });
    await branchScreen(h);
    expect(within(cardOf('CAR · NS40ZL')).getByText('120 disp.')).toBeInTheDocument();
  });

  it('still quotes an entry the branch has none of today, and says so without a hold', async () => {
    const h = harness({ catalog: () => json(catalogBody([item({ available: 0 })], 1)) });
    await branchScreen(h);
    const card = cardOf('CAR · NS40ZL');
    expect(within(card).getByText('0 disp.')).toBeInTheDocument();
    expect(within(card).getByText('Hoy no hay disponibles en Sucursal A. Igual se puede cotizar.')).toBeInTheDocument();
    // The free quantity is information, never a reservation of the goods.
    expect(within(card).queryByText(/reserv|apart|guard/i)).not.toBeInTheDocument();
    const addButton = within(card).getByRole('button', { name: 'Agregar a la proforma' });
    expect(addButton).toBeEnabled();
    fireEvent.click(addButton);
    expect((screen.getByLabelText('Cantidad de CAR · NS40ZL') as HTMLInputElement).value).toBe('1');
    completeClient();
    fireEvent.click(emit());
    expect(await screen.findByText('PF-2-000012')).toBeInTheDocument();
    expect(sentBody(h.writes()[0].init).lines).toEqual([
      { catalog_entry_id: 1, quantity: 1, unit_price: '96000.00' }]);
  });

  it('refuses an entry the branch holds no price for, in words instead of a zero', async () => {
    const h = harness();
    await branchScreen(h);
    const card = cardOf('HYBRID · BT54L');
    expect(within(card).getByText('Sin precio en Sucursal A. No se puede cotizar hasta que el Almacén lo cargue.'))
      .toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Agregar a la proforma' })).toBeDisabled();
    expect(within(card).getByText('Bs —')).toBeInTheDocument();
  });

  it('issues once and replaces the working state with the number and its download', async () => {
    const h = harness();
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    expect(screen.getByText('Se emite hoy').closest('.proformas-dates')).toHaveTextContent(/Vence/);
    fireEvent.click(emit());
    const issued = await screen.findByText('PF-2-000012');
    expect(issued).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Descargar PDF' });
    expect(link).toHaveAttribute('href', '/api/proformas/12/proforma.pdf');
    expect(link).toHaveAttribute('download');
    // The working state is replaced, not duplicated, and the body carries nothing the server decides.
    expect(screen.queryByRole('button', { name: 'Emitir proforma y descargar PDF' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Cantidad de CAR · NS40ZL')).not.toBeInTheDocument();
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
    expect(emit()).toBeDisabled();
    expect(h.writes()).toHaveLength(0);
  });

  it('confirms exactly once and names the floor the server refused', async () => {
    const h = harness({
      create: () => json({ error: 'below_minimum', catalog_entry_id: 1, minimum: '85000.00' }, 409),
    });
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    fireEvent.click(emit());
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('CAR · NS40ZL: El precio no puede quedar por debajo del mínimo de la sucursal Bs 85.000,00. No se registró nada.');
    expect(h.writes()).toHaveLength(1);
    // The screen is still working: the cart and the client are the operator's.
    expect(screen.getByLabelText('Cliente')).toHaveValue('Marta Giménez');
  });

  it('never confirms twice while one quotation is in flight', async () => {
    let release: (() => void) | null = null;
    const held = new Promise<void>(resolve => { release = resolve; });
    const h = harness({ create: async () => { await held; return json(issuedBody(), 201); } });
    await branchScreen(h);
    add('CAR · NS40ZL');
    completeClient();
    fireEvent.click(emit());
    fireEvent.click(emit());
    await waitFor(() => expect(h.writes()).toHaveLength(1));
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
    fireEvent.click(emit());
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
    expect(emit()).toBeDisabled();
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
    fireEvent.click(emit());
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
  it('maps both kinds into one page of cards and keeps the page count honest', async () => {
    const h = harness({ catalog: () => json(catalogBody([item(), product], 60)) });
    await branchScreen(h);
    expect(screen.getByRole('button', { name: 'Todas · 2' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Otros productos · 1' }));
    expect(screen.getByRole('heading', { name: 'Agua acidulada' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'CAR · NS40ZL' })).not.toBeInTheDocument();
    expect(screen.getByText(/60 productos en la lista/)).toBeInTheDocument();
    // A kind this page does not carry states it instead of showing an empty wall.
    const h2 = harness({ catalog: () => json(catalogBody([item()], 1)) });
    render(<Proformas csrf={csrf} location={{ id: 2, name: 'Sucursal A' }} fetcher={h2.fetcher} />);
    await screen.findByRole('heading', { name: 'CAR · NS40ZL' });
    fireEvent.click(screen.getByRole('button', { name: 'Otros productos · 0' }));
    expect(screen.getByText('Esta página no trae otros productos: cambiá de página o buscá otro término.'))
      .toBeInTheDocument();
  });

  it('states a catalogue it could not read and offers the retry', async () => {
    const h = harness({ catalog: () => json({ error: 'service_unavailable' }, 503) });
    render(<Proformas csrf={csrf} location={{ id: 2, name: 'Sucursal A' }} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo consultar el catálogo de la sucursal. Revisá la conexión e intentá de nuevo.');
    expect(screen.getByRole('button', { name: 'Reintentar catálogo' })).toBeInTheDocument();
  });
});
