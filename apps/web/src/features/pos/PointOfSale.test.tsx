import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PointOfSale, {
  SalesSectionBoundary, pointOfSaleFailureMessage, salesHistoryFailureMessage,
} from './PointOfSale';
import {
  posCustomerDocumentMessage, posCustomerNameMessage, posCustomerPhoneMessage, posEmptyCartMessage,
  posNoCustomerMessage, posNotSellableReason, posPriceFloorMessage, posMissingMessage, posSerialMessage,
  posWarrantyMessage,
} from '../../domains/pointOfSaleModel';
import { salesErrorMessages, sellableUnavailable } from '../../domains/salesAPI';

const csrf = 'c'.repeat(43);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });

const item = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
  sellable: true, existing: 12, reserved: 0, available: 12,
  suggested_price: '96000.00', min_price: '85000.00', ...overrides,
});
const unpriced = {
  variant_id: 5, catalog_entry_id: 4, brand: 'HYBRID', model: 'BT54L', capacity_ah: '54', polarity: 'L',
  sellable: false, existing: 4, reserved: 0, available: 4, suggested_price: null, min_price: null,
};
const sellableBody = (items: readonly unknown[] = [item(), unpriced]) => JSON.stringify({
  page: 1, page_size: 10, total_variants: 190, items,
});
/** The shared identity of one other-product variant, exactly as the catalogue composes it. */
const productIdentity = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 191, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L', battery: null,
  fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }], ...overrides,
});
const productItem = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 191, catalog_entry_id: 96, identity: productIdentity(),
  sellable: true, existing: 6, reserved: 0, available: 6,
  suggested_price: '1900.00', min_price: '1500.00', ...overrides,
});
const productBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 10, total_variants: 1, items: [productItem()], ...overrides,
});
const issuedBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  sale: {
    id: 7, branch_location_id: 2, branch_sequence: 126, warranty_number: '2-000126',
    payment_method: 'mixed',
    payments: [{ method: 'cash', amount: '50000.00' }, { method: 'transfer', amount: '46000.00' }],
    customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '' },
    total: '96000.00', created_by_account_id: 2, created_at: '2026-11-04T17:42:00Z',
    lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00', min_price: '85000.00',
      subtotal: '96000.00', units: [{ serial_number: 'ABC123', warranty_months: 12 }] }],
    ...overrides,
  },
});

const money = (cents: bigint): string => `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
/** What the server echoes back for a cart of one CAR NS40ZL, one unit per battery at 96.000,00. */
function soldBody(units: readonly { serial_number: string; warranty_months: number | null }[],
  customer: Record<string, string> = { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '' }) {
  const total = 9_600_000n * BigInt(units.length);
  return new Response(JSON.stringify({ sale: {
    id: 7, branch_location_id: 2, branch_sequence: 126, warranty_number: '2-000126', payment_method: 'mixed',
    payments: [{ method: 'cash', amount: '50000.00' },
      { method: 'transfer', amount: money(total - 5_000_000n) }],
    customer, total: money(total), created_by_account_id: 2, created_at: '2026-11-04T17:42:00Z',
    lines: [{ variant_id: 1, quantity: units.length, unit_price: '96000.00', min_price: '85000.00',
      subtotal: money(total), units }],
  } }), { status: 201, headers: { 'Content-Type': 'application/json' } });
}

/** The document the server echoes for a product-only sale: quantity and the empty units array. */
function soldProductBody(quantity = 1,
  customer: Record<string, string> = { name: 'Marta Giménez', phone: '', document: '', address: '' }) {
  const total = 190_000n * BigInt(quantity);
  return new Response(JSON.stringify({ sale: {
    id: 8, branch_location_id: 2, branch_sequence: 127, warranty_number: '2-000127', payment_method: 'cash',
    payments: [{ method: 'cash', amount: money(total) }],
    customer,
    total: money(total), created_by_account_id: 2, created_at: '2026-11-04T17:42:00Z',
    lines: [{ variant_id: 191, quantity, unit_price: '1900.00', min_price: '1500.00',
      subtotal: money(total), units: [] }],
  } }), { status: 201, headers: { 'Content-Type': 'application/json' } });
}

/** The document the server echoes for one battery and one product sold together. */
function soldMixedBody() {
  const total = 9_980_000n;
  return new Response(JSON.stringify({ sale: {
    id: 9, branch_location_id: 2, branch_sequence: 128, warranty_number: '2-000128', payment_method: 'cash',
    payments: [{ method: 'cash', amount: money(total) }],
    customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '' },
    total: money(total), created_by_account_id: 2, created_at: '2026-11-04T17:42:00Z',
    lines: [
      { variant_id: 1, quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }] },
      { variant_id: 191, quantity: 2, unit_price: '1900.00', min_price: '1500.00', subtotal: '3800.00', units: [] },
    ],
  } }), { status: 201, headers: { 'Content-Type': 'application/json' } });
}

function harness(options: { page?: (url: string) => Response | Promise<Response>;
  sale?: () => Response | Promise<Response> } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === '/api/sales') return options.sale?.() ?? new Response(issuedBody(), { status: 201, headers: { 'Content-Type': 'application/json' } });
    if (url.startsWith('/api/sales/sellable?')) return options.page?.(url) ?? json(sellableBody());
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/sales/sellable?')),
    writes: () => calls.filter(call => call.url === '/api/sales') };
}

const cardOf = (title: string) => screen.getByRole('heading', { name: title }).closest('article')!;
const cartLine = (label: string) =>
  screen.getByRole('button', { name: `Quitar ${label}` }).closest('.pos-line') as HTMLElement;
const unitTrigger = (label = 'CAR NS40ZL L') =>
  screen.getByRole('button', { name: `Editar la línea ${label}` });
const unitDialog = () => screen.getByRole('dialog', { name: /^Editar (unidad|línea)$/ });
function openLine(label = 'CAR NS40ZL L') {
  const open = screen.queryByRole('dialog');
  if (open !== null) return open;
  fireEvent.click(unitTrigger(label));
  return unitDialog();
}
function closeLine() {
  if (screen.queryByRole('dialog') !== null) fireEvent.keyDown(document, { key: 'Escape' });
}
const serialInput = (unit: number, label = 'CAR NS40ZL L') =>
  screen.getByLabelText(`Número de serie de la unidad ${unit} de ${label}`);
const monthsInput = (unit: number, label = 'CAR NS40ZL L') =>
  screen.getByLabelText(`Garantía en meses de la unidad ${unit} de ${label}`);
function typeSerial(serial = 'ABC123', unit = 1, label = 'CAR NS40ZL L') {
  openLine(label);
  fireEvent.change(serialInput(unit, label), { target: { value: serial } });
}
async function ready(h: ReturnType<typeof harness>) {
  render(<PointOfSale csrf={csrf} branch="Sucursal A" brands={['CAR', 'HYBRID']} fetcher={h.fetcher} />);
  await screen.findByRole('heading', { name: 'CAR NS40ZL' });
}
function addToSale(title: string) {
  fireEvent.click(within(cardOf(title)).getByRole('button', { name: 'Agregar a la venta' }));
}
function nameClient(name = 'Marta Giménez') {
  fireEvent.change(screen.getByLabelText('Cliente'), { target: { value: name } });
}
/** The three data the printed paper carries: a battery sale is not charged without them (S9). */
function completeClient() {
  nameClient();
  fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '381 555 0198' } });
  fireEvent.change(screen.getByLabelText('Documento'), { target: { value: '27.884.310' } });
}
const charge = () => screen.getByRole('button', { name: 'Cobrar y emitir garantía' });
const chargeDialog = () => screen.getByRole('dialog', { name: 'Confirmar el cobro' });
/** Presses the rail action and clicks the confirm action of the opened modal. */
function submitCharge() {
  fireEvent.click(charge());
  const dialog = chargeDialog();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cobrar y emitir garantía' }));
}

describe('the counter catalogue', () => {
  it('shows every variant with its price and availability, and blocks the unpriced one', async () => {
    const h = harness();
    await ready(h);
    const car = cardOf('CAR NS40ZL');
    expect(within(car).getByText('35 Ah')).toBeInTheDocument();
    expect(within(car).getByText('L')).toBeInTheDocument();
    expect(within(car).getByText('Bs 96.000,00')).toBeInTheDocument();
    expect(within(car).getByText('12 disp.')).toBeInTheDocument();
    expect(within(car).getByRole('button', { name: 'Agregar a la venta' })).toBeEnabled();

    const hybrid = cardOf('HYBRID BT54L');
    // S7: the row is shown with its action disabled and the reason spelled out, never a price.
    expect(within(hybrid).getByText('Bs —')).toBeInTheDocument();
    expect(within(hybrid).getByText(posNotSellableReason)).toBeInTheDocument();
    expect(within(hybrid).getByText('No vendible')).toBeInTheDocument();
    const blocked = within(hybrid).getByRole('button', { name: 'Agregar a la venta' });
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAttribute('aria-describedby');
    expect(within(hybrid).getByText('4 disp.')).toBeInTheDocument();
    expect(h.reads()[0].url).toBe('/api/sales/sellable?page=1&page_size=10');
    expect(h.reads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  });

  it('searches and paginates the catalogue with the read contract', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(screen.getByLabelText('Buscar batería'), { target: { value: 'NS40' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales/sellable?search=NS40&page=1&page_size=10'));
    fireEvent.change(screen.getByLabelText('Polaridad'), { target: { value: 'R' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales/sellable?search=NS40&polarity=R&page=1&page_size=10'));
  });

  it('opens with the search-first shell, the quick kind toggle and compact result rows', async () => {
    const h = harness();
    await ready(h);
    const search = screen.getByLabelText('Buscar batería');
    expect(search).toHaveAttribute('type', 'search');
    expect(screen.getByText(/agrega la primera coincidencia/))
      .toHaveTextContent('/ enfoca ↵ agrega la primera coincidencia');
    const kind = screen.getByRole('group', { name: 'Tipo de producto' });
    expect(within(kind).getByRole('button', { name: 'Batería' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(kind).getByRole('button', { name: 'Otro producto' })).toHaveAttribute('aria-pressed', 'false');
    const results = screen.getByRole('list', { name: 'Baterías que coinciden con la búsqueda' });
    const rows = within(results).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-variant-id', '1');
    expect(within(rows[0]).getByText('35 Ah')).toBeInTheDocument();
    expect(within(rows[0]).getByText('L')).toBeInTheDocument();
  });

  it('focuses the search field with / unless a field already holds the focus', async () => {
    const h = harness();
    await ready(h);
    const search = screen.getByLabelText('Buscar batería');
    const other = screen.getByRole('button', { name: 'Otro producto' });
    other.focus();
    fireEvent.keyDown(other, { key: '/' });
    expect(search).toHaveFocus();

    const brand = screen.getByLabelText('Marca');
    brand.focus();
    fireEvent.keyDown(brand, { key: '/' });
    expect(brand).toHaveFocus();
    expect(search).not.toHaveFocus();

    const client = screen.getByLabelText('Cliente');
    client.focus();
    fireEvent.keyDown(client, { key: '/' });
    expect(client).toHaveFocus();
    expect(search).not.toHaveFocus();
  });

  it('adds the first sellable result when Enter is pressed in the search field', async () => {
    const blockedFirst = { ...unpriced, variant_id: 1, catalog_entry_id: 4 };
    const h = harness({ page: () => json(sellableBody([blockedFirst, item({ variant_id: 2, catalog_entry_id: 2 })])) });
    await ready(h);
    const search = screen.getByLabelText('Buscar batería');
    search.focus();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(cartLine('CAR NS40ZL L')).toBeInTheDocument();
  });

  it('keeps today behaviour when Enter in the search finds nothing sellable', async () => {
    const h = harness({ page: () => json(sellableBody([unpriced])) });
    render(<PointOfSale csrf={csrf} branch="Sucursal A" fetcher={h.fetcher} />);
    await screen.findByRole('heading', { name: 'HYBRID BT54L' });
    const search = screen.getByLabelText('Buscar batería');
    search.focus();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByText(posEmptyCartMessage)).toBeInTheDocument();
    expect(screen.queryByLabelText('Cantidad de HYBRID BT54L L')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('offers 100 per page in the pager while keeping the default of 10', async () => {
    const h = harness();
    await ready(h);
    const size = screen.getByLabelText('Baterías por página');
    expect(Array.from(size.querySelectorAll('option')).map(option => option.textContent))
      .toEqual(['10', '25', '50', '100']);
    expect(size).toHaveValue('10');
    fireEvent.change(size, { target: { value: '100' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales/sellable?page=1&page_size=100'));
  });

  it('states what could not be loaded when the catalogue read fails, and retries', async () => {
    let failing = true;
    const h = harness({ page: () => failing ? json('{"error":"service_unavailable"}', 503) : json(sellableBody()) });
    render(<PointOfSale csrf={csrf} branch="Sucursal A" fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(sellableUnavailable);
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar catálogo vendible' }));
    await screen.findByRole('heading', { name: 'CAR NS40ZL' });
    expect(h.reads()).toHaveLength(2);
  });
});

describe('the counter cart', () => {
  it('adds a line from the catalogue, shows its collapsed summary and removes it again', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByText(posEmptyCartMessage)).toBeInTheDocument();
    addToSale('CAR NS40ZL');
    // Collapsed by default: the rail shows the line card with its inline controls and the series control,
    // while the per-unit serial fields stay inside the drawer until it opens.
    const rail = cartLine('CAR NS40ZL L');
    expect(within(rail).getByText(/1 unidad · 12 meses/)).toBeInTheDocument();
    expect(within(rail).getByText(/0 de 1 con serie/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Número de serie de la unidad 1 de CAR NS40ZL L')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Garantía en meses de la unidad 1 de CAR NS40ZL L')).not.toBeInTheDocument();
    expect(within(rail).getByLabelText('Precio unitario de CAR NS40ZL L')).toHaveValue('96.000,00');
    expect(within(rail).getByLabelText('Cantidad de CAR NS40ZL L')).toHaveValue('1');
    expect(within(rail).getByText('Unidad 1')).toBeInTheDocument();
    expect(within(screen.getByRole('heading', { level: 2, name: /Venta en curso/ })).getByText('1 línea')).toBeInTheDocument();
    // The drawer edits the same line with the exact labels of today.
    const dialog = openLine('CAR NS40ZL L');
    expect(within(dialog).getByLabelText('Cantidad de CAR NS40ZL L')).toHaveValue('1');
    // One row per physical battery: the serial the seller reads and the term it carries.
    expect(within(dialog).getByLabelText('Número de serie de la unidad 1 de CAR NS40ZL L')).toHaveValue('');
    expect(within(dialog).getByLabelText('Garantía en meses de la unidad 1 de CAR NS40ZL L')).toHaveValue('12');
    expect(within(dialog).getByText('12 meses')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Precio unitario de CAR NS40ZL L')).toHaveValue('96.000,00');
    expect(within(dialog).getByText(`Mínimo autorizado Bs 85.000,00`)).toBeInTheDocument();
    closeLine();
    // One line per variant: adding again bumps the quantity.
    addToSale('CAR NS40ZL');
    expect(screen.getAllByLabelText(/^Cantidad de /)).toHaveLength(1);
    expect(within(cartLine('CAR NS40ZL L')).getByLabelText('Cantidad de CAR NS40ZL L')).toHaveValue('2');
    fireEvent.click(within(cartLine('CAR NS40ZL L')).getByRole('button', { name: 'Quitar CAR NS40ZL L' }));
    expect(screen.queryByLabelText('Cantidad de CAR NS40ZL L')).not.toBeInTheDocument();
    expect(screen.getByText(posEmptyCartMessage)).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('opens the unit drawer from the collapsed summary, moves focus in, closes with Escape and returns it', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    const trigger = unitTrigger('CAR NS40ZL L');
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = unitDialog();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('heading', { name: 'Editar unidad' })).toBeInTheDocument();
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
    // The close button dismisses it too and gives the focus back to the same trigger.
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const again = unitDialog();
    fireEvent.click(within(again).getByRole('button', { name: 'Cerrar la edición de la unidad' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('edits serial, warranty and price in the drawer and returns the live total and summary to the rail', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    const totalRow = () => screen.getByText('Total').closest('.pos-grand') as HTMLElement;
    expect(totalRow()).toHaveTextContent('Bs 96.000,00');
    openLine('CAR NS40ZL L');
    fireEvent.change(serialInput(1), { target: { value: 'ABC123' } });
    fireEvent.change(monthsInput(1), { target: { value: '24' } });
    fireEvent.change(screen.getByLabelText('Precio unitario de CAR NS40ZL L'),
      { target: { value: '100.000,00' } });
    expect(totalRow()).toHaveTextContent('Bs 100.000,00');
    closeLine();
    const rail = cartLine('CAR NS40ZL L');
    expect(within(rail).getByText(/1 unidad · 24 meses/)).toBeInTheDocument();
    expect(within(rail).getByText(/1 de 1 con serie/)).toBeInTheDocument();
    expect(within(rail).getByText('Bs 100.000,00')).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('draws one row per battery as the quantity of the line grows', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    const dialog = openLine('CAR NS40ZL L');
    const plus = within(dialog).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' });
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(screen.getAllByLabelText(/^Número de serie de la unidad \d de CAR NS40ZL L$/)).toHaveLength(3);
    expect(screen.getAllByLabelText(/^Garantía en meses de la unidad \d de CAR NS40ZL L$/)).toHaveLength(3);
    // Every new battery starts with the same default term, so a bulk sale is not manual work.
    expect(monthsInput(2)).toHaveValue('12');
    expect(monthsInput(3)).toHaveValue('12');
    fireEvent.change(serialInput(2), { target: { value: 'ABC124' } });
    expect(serialInput(2)).toHaveValue('ABC124');
    expect(serialInput(1)).toHaveValue('');
  });

  it('records a sale without warranty when the months field is cleared', async () => {
    const h = harness({ sale: () => soldBody([{ serial_number: 'ABC123', warranty_months: null }]) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    fireEvent.change(monthsInput(1), { target: { value: '' } });
    expect(monthsInput(1)).toHaveValue('');
    // The absence is named, never a zero-month term.
    const unit = monthsInput(1).closest('.pos-unit') as HTMLElement;
    expect(within(unit).getByText('Sin garantía')).toBeInTheDocument();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '50.000,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resto' }));
    submitCharge();
    await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(JSON.parse(String(h.writes()[0].init.body)).lines).toEqual([
      { variant_id: 1, quantity: 1, unit_price: '96000.00',
        units: [{ serial_number: 'ABC123', warranty_months: null }] },
    ]);
  });

  // S4: a multiple sale assigns a different term to each battery.
  it('sends a different term for each battery of the same line', async () => {
    const h = harness({ sale: () => soldBody([
      { serial_number: 'ABC123', warranty_months: 24 }, { serial_number: 'ABC124', warranty_months: null }]) });
    await ready(h);
    addToSale('CAR NS40ZL');
    const dialog = openLine('CAR NS40ZL L');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    fireEvent.change(serialInput(1), { target: { value: 'ABC123' } });
    fireEvent.change(serialInput(2), { target: { value: 'ABC124' } });
    fireEvent.change(monthsInput(1), { target: { value: '24' } });
    fireEvent.change(monthsInput(2), { target: { value: '' } });
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '50.000,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resto' }));
    submitCharge();
    await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(JSON.parse(String(h.writes()[0].init.body)).lines).toEqual([
      { variant_id: 1, quantity: 2, unit_price: '96000.00', units: [
        { serial_number: 'ABC123', warranty_months: 24 },
        { serial_number: 'ABC124', warranty_months: null }] },
    ]);
  });

  it('refuses a term outside its bounds while the battery is still in hand', async () => {    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    fireEvent.change(monthsInput(1), { target: { value: '0' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(posWarrantyMessage);
    expect(monthsInput(1)).toHaveValue('0');
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    expect(charge()).toBeDisabled();
    openLine('CAR NS40ZL L');
    fireEvent.change(monthsInput(1), { target: { value: '24' } });
    await waitFor(() => expect(charge()).toBeEnabled());
    expect(monthsInput(1)).toHaveValue('24');
    closeLine();
    expect(h.writes()).toHaveLength(0);
  });

  // D5: one action per line, so eight batteries are not eight manual entries.
  it('applies one term, or its absence, to every unit of the line at once', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    const dialog = openLine('CAR NS40ZL L');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    const bulk = within(dialog).getByLabelText('Plazo en meses para todas las unidades de CAR NS40ZL L');
    fireEvent.change(bulk, { target: { value: '36' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Aplicar plazo a todas las unidades de CAR NS40ZL L' }));
    expect(monthsInput(1)).toHaveValue('36');
    expect(monthsInput(2)).toHaveValue('36');
    expect(monthsInput(3)).toHaveValue('36');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sin garantía a todas las unidades de CAR NS40ZL L' }));
    expect(monthsInput(1)).toHaveValue('');
    expect(monthsInput(3)).toHaveValue('');
    expect(screen.getAllByText('Sin garantía').length).toBeGreaterThanOrEqual(3);
    // A single action that is refused says why and changes nothing.
    fireEvent.change(bulk, { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Aplicar plazo a todas las unidades de CAR NS40ZL L' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(posWarrantyMessage);
    expect(monthsInput(1)).toHaveValue('');
    expect(h.writes()).toHaveLength(0);
  });

  it('never lets the charged price go under the branch minimum', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    const dialog = openLine('CAR NS40ZL L');
    const price = () => within(dialog).getByLabelText('Precio unitario de CAR NS40ZL L');
    fireEvent.change(price(), { target: { value: '84.000,00' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(posPriceFloorMessage(8_500_000n));
    fireEvent.change(price(), { target: { value: '85.000,00' } });
    await waitFor(() => expect(within(cartLine('CAR NS40ZL L')).getByText('Bs 85.000,00')).toBeInTheDocument());
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '85.000,00' } });
    expect(charge()).toBeEnabled();
    expect(h.writes()).toHaveLength(0);
  });
});

describe('the counter units', () => {
  it('stays unchargeable while a battery has no serial, and says why', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText(posSerialMessage)).toBeInTheDocument();
    typeSerial();
    await waitFor(() => expect(charge()).toBeEnabled());
    expect(screen.queryByText(posSerialMessage)).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('takes an optional address for the sale, up to two hundred characters', async () => {
    const h = harness({ sale: () => soldBody([{ serial_number: 'ABC123', warranty_months: 12 }],
      { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123' }) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    const address = screen.getByLabelText('Dirección o barrio');
    expect(address).toHaveAttribute('maxLength', '200');
    fireEvent.change(address, { target: { value: 'Av. América 123' } });
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '50.000,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resto' }));
    submitCharge();
    await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(JSON.parse(String(h.writes()[0].init.body)).customer).toEqual({
      name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123',
    });
  });

  it('registers a sale whose address the server trims, instead of answering invalid', async () => {
    // D9: the counter sends the trimmed address, so the echoed document is evidence.
    const h = harness({ sale: () => soldBody([{ serial_number: 'ABC123', warranty_months: 12 }],
      { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123' }) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Dirección o barrio'), { target: { value: 'Av. América 123  ' } });
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '50.000,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resto' }));
    submitCharge();
    await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(JSON.parse(String(h.writes()[0].init.body)).customer.address).toBe('Av. América 123');
  });
});

describe('the counter settlement', () => {
  it('offers exactly Efectivo, Transferencia and Cheque with the counter hint', async () => {
    const h = harness();
    await ready(h);
    const group = screen.getByRole('group', { name: /Formas de pago/ });
    expect(within(group).getAllByRole('textbox').map(input => input.id))
      .toEqual(['pos-payment-cash', 'pos-payment-transfer', 'pos-payment-cheque']);
    for (const label of ['Efectivo', 'Transferencia', 'Cheque']) {
      expect(within(group).getByLabelText(label)).toBeInTheDocument();
    }
    expect(screen.queryByLabelText('Tarjeta')).toBeNull();
    expect(screen.queryByLabelText('QR')).toBeNull();
    expect(screen.getByText('Un solo monto es una venta normal; más de uno queda como Mixto. El cheque no es efectivo y no entra en la caja. Si la suma no es exactamente el total, el cobro queda deshabilitado.'))
      .toBeInTheDocument();
  });

  it('keeps the charge disabled until the sum closes exactly, and issues the warranty', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    expect(charge()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '50.000,00' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText('Faltan Bs 46.000,00 para cubrir el total.')).toBeInTheDocument();
    // The Resto shortcut fills the open amount in the method that has none.
    fireEvent.click(screen.getByRole('button', { name: 'Resto' }));
    expect(screen.getByLabelText('Transferencia')).toHaveValue('46.000,00');
    expect(screen.getByText('Suma Bs 96.000,00 · cubre el total')).toBeInTheDocument();
    expect(screen.getByText('Mixto', { exact: true })).toBeInTheDocument();
    expect(charge()).toBeEnabled();

    fireEvent.click(charge());
    const confirm = chargeDialog();
    expect(confirm).toHaveAttribute('aria-modal', 'true');
    expect(confirm.contains(document.activeElement)).toBe(true);
    expect(within(confirm).getByRole('heading', { name: 'Confirmar el cobro' })).toBeInTheDocument();
    expect(within(confirm).getByText(/Total Bs 96\.000,00 · 1 línea · 1 unidad · Cliente Marta Giménez/))
      .toBeInTheDocument();
    expect(within(confirm).getByText('Mixto: Bs 50.000,00 efectivo + Bs 46.000,00 transferencia'))
      .toBeInTheDocument();
    expect(within(confirm).getByText('Al confirmar se descuenta el stock de Sucursal A y se emite la garantía.'))
      .toBeInTheDocument();
    // Opening the confirmation writes nothing: the POST leaves only when the seller confirms.
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cobrar y emitir garantía' }));

    const issued = await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(issued).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Venta emitida' })).toBeInTheDocument();
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      payments: [{ method: 'cash', amount: '50000.00' }, { method: 'transfer', amount: '46000.00' }],
      customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '' },
      lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }] }],
    });
    // The issued sale carries its warranty number and its stable PDF download.
    const issuedRegion = screen.getByRole('region', { name: 'Venta emitida' });
    expect(within(issuedRegion).getByRole('link', { name: 'Descargar PDF' }))
      .toHaveAttribute('href', '/api/sales/7/warranty.pdf');
    expect(screen.getByText(/Mixto: Bs 50.000,00 efectivo \+ Bs 46.000,00 transferencia/)).toBeInTheDocument();
    // A new sale starts from an empty cart.
    expect(screen.getByText(posEmptyCartMessage)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Nueva venta' }));
    expect(screen.queryByRole('region', { name: 'Venta emitida' })).not.toBeInTheDocument();
  });

  it('returns to the rail when the charge confirmation is cancelled, without writing the sale', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    const trigger = charge();
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = chargeDialog();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(cartLine('CAR NS40ZL L')).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('closes the charge confirmation with Escape, traps Tab and returns focus to the rail action', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    const trigger = charge();
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = chargeDialog();
    const cancel = within(dialog).getByRole('button', { name: 'Cancelar' });
    const confirm = within(dialog).getByRole('button', { name: 'Cobrar y emitir garantía' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    cancel.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps the validation in the cart and opens no confirmation while the sale is not chargeable', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText('Escribí el nombre del cliente: la garantía lo exige.')).toBeInTheDocument();
    fireEvent.click(charge());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
    nameClient();
    completeClient();
    expect(charge()).toBeEnabled();
    fireEvent.click(charge());
    expect(chargeDialog()).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  // S1: the counter collects by cheque, alone or mixed with the other methods, and the charge
  // stays disabled until the amounts on the screen sum exactly to the total.
  it('charges a sale by cheque alone, and refuses a sum that does not close', async () => {
    const h = harness({ sale: () => new Response(JSON.stringify({ sale: {
      ...JSON.parse(issuedBody()).sale, payment_method: 'cheque',
      payments: [{ method: 'cheque', amount: '96000.00' }],
    } }), { status: 201, headers: { 'Content-Type': 'application/json' } }) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    // The cheque field carries its own amount: it is not cash and not a transfer.
    fireEvent.change(screen.getByLabelText('Cheque'), { target: { value: '46.000,00' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText('Faltan Bs 50.000,00 para cubrir el total.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cheque'), { target: { value: '96.000,00' } });
    expect(screen.getByText('Suma Bs 96.000,00 · cubre el total')).toBeInTheDocument();
    expect(charge()).toBeEnabled();
    submitCharge();
    await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(JSON.parse(String(h.writes()[0].init.body)).payments).toEqual([{ method: 'cheque', amount: '96000.00' }]);
    expect(screen.getByText(/Cheque: Bs 96\.000,00/)).toBeInTheDocument();
  });

  it('charges a sale partly by cheque and partly in cash', async () => {
    // The answered document repeats the exact settlement the counter sent: cash and cheque.
    const h = harness({ sale: () => new Response(JSON.stringify({ sale: {
      ...JSON.parse(issuedBody()).sale, payment_method: 'mixed',
      payments: [{ method: 'cash', amount: '50000.00' }, { method: 'cheque', amount: '46000.00' }],
    } }), { status: 201, headers: { 'Content-Type': 'application/json' } }) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '50.000,00' } });
    fireEvent.change(screen.getByLabelText('Cheque'), { target: { value: '46.000,00' } });
    expect(screen.getByText('Suma Bs 96.000,00 · cubre el total')).toBeInTheDocument();
    submitCharge();
    await screen.findByText('Venta #126 · Garantía 2-000126');
    // The settlement travels in the frozen order cash, card, transfer, cheque.
    expect(JSON.parse(String(h.writes()[0].init.body)).payments).toEqual([
      { method: 'cash', amount: '50000.00' }, { method: 'cheque', amount: '46000.00' },
    ]);
    expect(screen.getByText(/Mixto: Bs 50\.000,00 efectivo \+ Bs 46\.000,00 cheque/)).toBeInTheDocument();
  });

  it('fills the Resto into cheque when cash and transfer already hold money', async () => {
    const h = harness({ sale: () => new Response(JSON.stringify({ sale: {
      ...JSON.parse(issuedBody()).sale, payment_method: 'mixed',
      payments: [
        { method: 'cash', amount: '30000.00' },
        { method: 'transfer', amount: '20000.00' },
        { method: 'cheque', amount: '46000.00' },
      ],
    } }), { status: 201, headers: { 'Content-Type': 'application/json' } }) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '30.000,00' } });
    fireEvent.change(screen.getByLabelText('Transferencia'), { target: { value: '20.000,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resto' }));
    expect(screen.getByLabelText('Cheque')).toHaveValue('46.000,00');
    expect(screen.getByText('Suma Bs 96.000,00 · cubre el total')).toBeInTheDocument();
    submitCharge();
    await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(JSON.parse(String(h.writes()[0].init.body)).payments).toEqual([
      { method: 'cash', amount: '30000.00' },
      { method: 'transfer', amount: '20000.00' },
      { method: 'cheque', amount: '46000.00' },
    ]);
  });

  it('surfaces the amount the server says is missing', async () => {
    const h = harness({ sale: () => json('{"error":"payments_mismatch","missing":"15000.00"}', 400) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    submitCharge();
    expect(await screen.findByRole('alert')).toHaveTextContent(posMissingMessage(1_500_000n));
    // Nothing is lost: the line, its serial and the settlement stay as the seller wrote them.
    expect(cartLine('CAR NS40ZL L')).toBeInTheDocument();
    openLine('CAR NS40ZL L');
    expect(serialInput(1)).toHaveValue('ABC123');
    closeLine();
    expect(screen.getByLabelText('Efectivo')).toHaveValue('96.000,00');
    expect(screen.queryByText(/Garantía 2-000126/)).not.toBeInTheDocument();
  });

  it('names the battery whose serial was already sold, and keeps the sale in hand', async () => {
    const h = harness({ sale: () => json('{"error":"serial_already_sold","serial_number":"ABC123"}', 409) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    submitCharge();
    // D8: the refusal says which battery, and it never reaches the screen as invalid.
    expect(await screen.findByRole('alert')).toHaveTextContent('El número de serie ABC123 ya se vendió: '
      + 'lo lleva la unidad 1 de CAR NS40ZL L. Corregí ese serial antes de cobrar. No se registró nada.');
    expect(screen.queryByText(salesErrorMessages.invalid_response)).not.toBeInTheDocument();
    expect(cartLine('CAR NS40ZL L')).toBeInTheDocument();
    openLine('CAR NS40ZL L');
    expect(serialInput(1)).toHaveValue('ABC123');
    closeLine();
  });

  it('says the branch is frozen by an open settlement instead of reading as an outage', async () => {
    // El congelamiento de la 035 (LC001): el servidor ahora lo publica como 409 y la
    // pantalla tiene que decir que la sucursal está rindiendo, no que el servicio cayó.
    const h = harness({ sale: () => json('{"error":"branch_frozen"}', 409) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    submitCharge();
    expect(await screen.findByRole('alert')).toHaveTextContent(salesErrorMessages.branch_frozen);
    expect(screen.queryByText(salesErrorMessages.service_unavailable)).not.toBeInTheDocument();
    // Nada se pierde: la venta queda en la mano del que la estaba cobrando.
    expect(cartLine('CAR NS40ZL L')).toBeInTheDocument();
    openLine('CAR NS40ZL L');
    expect(serialInput(1)).toHaveValue('ABC123');
    closeLine();
  });

  it('refuses to charge without a client name, and says why', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText('Escribí el nombre del cliente: la garantía lo exige.')).toBeInTheDocument();
    nameClient();
    expect(charge()).toBeDisabled();
    expect(screen.getByText('Escribí el teléfono del cliente: la garantía lo exige.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '381 555 0198' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText('Escribí el documento del cliente: la garantía lo exige.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Documento'), { target: { value: '27.884.310' } });
    expect(charge()).toBeEnabled();
  });
});

function Boom(): never { throw new Error('el punto de venta arrojó'); }

describe('the counter section boundary', () => {
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});
  afterEach(() => { vi.restoreAllMocks(); });
  const shell = (children: ReactNode) => <div>
    <p>Resto de la aplicación</p>
    <SalesSectionBoundary>{children}</SalesSectionBoundary>
  </div>;

  it('contains a failing section instead of blanking the application', () => {
    quiet();
    expect(() => render(shell(<Boom />))).not.toThrow();
    expect(screen.getByRole('alert')).toHaveTextContent(pointOfSaleFailureMessage);
    expect(screen.getByText('Resto de la aplicación')).toBeInTheDocument();
    expect(screen.queryByText('el punto de venta arrojó')).not.toBeInTheDocument();
  });

  it('names the history screen when the history is what failed', () => {
    quiet();
    render(<div><SalesSectionBoundary message={salesHistoryFailureMessage}><Boom /></SalesSectionBoundary></div>);
    expect(screen.getByRole('alert')).toHaveTextContent(salesHistoryFailureMessage);
  });
});

describe('the counter sells both catalogue kinds', () => {
  const batteryPage = () => json(sellableBody([item()]));
  const kinds = (url: string) => url.includes('kind=other') ? json(productBody()) : batteryPage();
  const chooseKind = (kind: 'battery' | 'other') =>
    fireEvent.click(screen.getByRole('button', { name: kind === 'other' ? 'Otro producto' : 'Batería' }));

  it('offers the product kind and sends a product line with the mandatory empty units array', async () => {
    const h = harness({ page: kinds, sale: () => soldProductBody(3) });
    await ready(h);
    chooseKind('other');
    await screen.findByRole('heading', { name: 'Agua acidulada' });
    // The product listing offers no battery-only filter at all.
    expect(screen.getByLabelText('Buscar producto')).toBeInTheDocument();
    expect(screen.queryByLabelText('Buscar batería')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Marca')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Capacidad')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Polaridad')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Productos' })).toBeInTheDocument();
    // The product card shows its name and detail, never a capacity, a brand or a polarity.
    const card = cardOf('Agua acidulada');
    expect(within(card).getByText('volumen en L: 5 L')).toBeInTheDocument();
    expect(card.textContent).not.toMatch(/Ah/);
    expect(card.textContent).not.toMatch(/Polaridad|Izquierda|Derecha/);
    expect(h.reads().at(-1)?.url).toBe('/api/sales/sellable?kind=other&page=1&page_size=10');

    addToSale('Agua acidulada');
    const line = cartLine('Agua acidulada');
    expect(within(line).getByText('Agua acidulada')).toBeInTheDocument();
    expect(within(line).getByText('volumen en L: 5 L')).toBeInTheDocument();
    expect(within(line).getByLabelText('Cantidad de Agua acidulada')).toHaveValue('1');
    expect(within(line).getByText('Sin unidad ni serie')).toBeInTheDocument();
    expect(within(line).getByText('Se cobra por cantidad')).toBeInTheDocument();
    expect(within(line).queryByText(/Unidad 1/)).not.toBeInTheDocument();
    expect(line.textContent).not.toMatch(/12 meses|Ah/);
    const dialog = openLine('Agua acidulada');
    expect(within(dialog).getByLabelText('Precio unitario de Agua acidulada')).toHaveValue('1.900,00');
    // A product line asks for no serial, no term and no bulk action.
    expect(within(dialog).queryByLabelText(/Número de serie/)).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/Garantía/)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Plazo para todas|Aplicar plazo|Sin garantía a todas/ }))
      .not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sumar una unidad de Agua acidulada' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sumar una unidad de Agua acidulada' }));
    expect(within(dialog).getByLabelText('Cantidad de Agua acidulada')).toHaveValue('3');
    closeLine();
    nameClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '5.700,00' } });
    expect(charge()).toBeEnabled();
    submitCharge();
    await screen.findByText('Venta #127 · Garantía 2-000127');
    // The product travels as quantity plus the empty units array: no serial and no term.
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      payments: [{ method: 'cash', amount: '5700.00' }],
      customer: { name: 'Marta Giménez', phone: '', document: '', address: '' },
      lines: [{ variant_id: 191, quantity: 3, unit_price: '1900.00', units: [] }],
    });
  });

  it('adapts the other-product card with inline controls and the quantity-billed note', async () => {
    const h = harness({ page: kinds });
    await ready(h);
    chooseKind('other');
    await screen.findByRole('heading', { name: 'Agua acidulada' });
    addToSale('Agua acidulada');
    const line = () => cartLine('Agua acidulada');
    expect(within(line()).getByText('Sin unidad ni serie')).toBeInTheDocument();
    expect(within(line()).getByText('Se cobra por cantidad')).toBeInTheDocument();
    expect(within(line()).queryByText(/Unidad 1/)).not.toBeInTheDocument();
    expect(within(line()).getByLabelText('Precio unitario de Agua acidulada')).toHaveValue('1.900,00');
    fireEvent.click(within(line()).getByRole('button', { name: 'Sumar una unidad de Agua acidulada' }));
    expect(within(line()).getByLabelText('Cantidad de Agua acidulada')).toHaveValue('2');
    expect(within(line()).getByText('Bs 3.800,00')).toBeInTheDocument();
    // The editor still opens from the same line control, with the quantity it already carries.
    const dialog = openLine('Agua acidulada');
    expect(within(dialog).getByLabelText('Cantidad de Agua acidulada')).toHaveValue('2');
  });

  it('mixes a battery and a product in one sale, each line by its own identity', async () => {
    const h = harness({ page: kinds, sale: soldMixedBody });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    chooseKind('other');
    await screen.findByRole('heading', { name: 'Agua acidulada' });
    addToSale('Agua acidulada');
    const productDialog = openLine('Agua acidulada');
    fireEvent.click(within(productDialog)
      .getByRole('button', { name: 'Sumar una unidad de Agua acidulada' }));
    closeLine();
    // Both kinds render at once, every line by its own identity.
    const batteryDialog = openLine('CAR NS40ZL L');
    expect(within(batteryDialog).getByLabelText('Número de serie de la unidad 1 de CAR NS40ZL L'))
      .toHaveValue('ABC123');
    expect(within(batteryDialog).getByLabelText('Garantía en meses de la unidad 1 de CAR NS40ZL L'))
      .toHaveValue('12');
    closeLine();
    const product = cartLine('Agua acidulada');
    expect(within(product).getByText('volumen en L: 5 L')).toBeInTheDocument();
    expect(within(product).queryByLabelText(/Número de serie/)).not.toBeInTheDocument();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '99.800,00' } });
    expect(charge()).toBeEnabled();
    submitCharge();
    await screen.findByText('Venta #128 · Garantía 2-000128');
    expect(JSON.parse(String(h.writes()[0].init.body)).lines).toEqual([
      { variant_id: 1, quantity: 1, unit_price: '96000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }] },
      { variant_id: 191, quantity: 2, unit_price: '1900.00', units: [] },
    ]);
  });

  it('refuses a catalogue response whose product identity does not fit instead of inventing a label', async () => {
    const malformed = productBody({ items: [productItem({ identity: productIdentity({ detail: undefined }) })] });
    const h = harness({ page: () => json(malformed) });
    render(<PointOfSale csrf={csrf} branch="Sucursal A" fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(sellableUnavailable);
    expect(screen.queryByRole('heading', { name: 'Agua acidulada' })).not.toBeInTheDocument();
  });
});

// S9: the client belongs to the warranty. A cart of products alone asks for nobody, and one
// battery anywhere in the cart demands the three data the printed paper carries.
describe('the client belongs to the warranty', () => {
  const batteryPage = () => json(sellableBody([item()]));
  const kinds = (url: string) => url.includes('kind=other') ? json(productBody()) : batteryPage();
  const chooseKind = (kind: 'battery' | 'other') =>
    fireEvent.click(screen.getByRole('button', { name: kind === 'other' ? 'Otro producto' : 'Batería' }));
  const nobody = { name: '', phone: '', document: '', address: '' };
  const sentCustomer = (h: ReturnType<typeof harness>) =>
    JSON.parse(String(h.writes()[0].init.body)).customer as Record<string, string>;

  it('charges a product-only cart with no client data at all, and says none is needed', async () => {
    const h = harness({ page: kinds, sale: () => soldProductBody(1, nobody) });
    await ready(h);
    chooseKind('other');
    await screen.findByRole('heading', { name: 'Agua acidulada' });
    addToSale('Agua acidulada');
    // The form states it instead of blocking the sale.
    expect(screen.getByText(posNoCustomerMessage)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '1.900,00' } });
    expect(charge()).toBeEnabled();
    submitCharge();
    await screen.findByText('Venta #127 · Garantía 2-000127');
    // The four keys are written empty: never omitted, never invented.
    expect(sentCustomer(h)).toEqual({ name: '', phone: '', document: '', address: '' });
  });

  it('requires the complete client once a battery joins the cart, naming the datum still missing', async () => {
    const h = harness({ page: kinds, sale: soldMixedBody });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    chooseKind('other');
    await screen.findByRole('heading', { name: 'Agua acidulada' });
    addToSale('Agua acidulada');
    const productDialog = openLine('Agua acidulada');
    fireEvent.click(within(productDialog)
      .getByRole('button', { name: 'Sumar una unidad de Agua acidulada' }));
    closeLine();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '99.800,00' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText(posCustomerNameMessage)).toBeInTheDocument();
    nameClient();
    expect(charge()).toBeDisabled();
    expect(screen.getByText(posCustomerPhoneMessage)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '381 555 0198' } });
    expect(charge()).toBeDisabled();
    expect(screen.getByText(posCustomerDocumentMessage)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Documento'), { target: { value: '27.884.310' } });
    expect(charge()).toBeEnabled();
    submitCharge();
    await screen.findByText('Venta #128 · Garantía 2-000128');
    expect(sentCustomer(h)).toEqual({
      name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '',
    });
  });

  // S9: the refusal is the server's, and it names the data the cashier still has to type.
  it('shows the client the server refused the sale without', async () => {
    const h = harness({ sale: () => json('{"error":"warranty_customer_incomplete","missing":["customer_phone"]}', 400) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    submitCharge();
    expect(await screen.findByRole('alert'))
      .toHaveTextContent(`${posCustomerPhoneMessage} No se registró nada.`);
    // Nothing is lost: the sale stays in hand with its battery and its client.
    expect(cartLine('CAR NS40ZL L')).toBeInTheDocument();
    openLine('CAR NS40ZL L');
    expect(serialInput(1)).toHaveValue('ABC123');
    closeLine();
    expect(screen.getByLabelText('Cliente')).toHaveValue('Marta Giménez');
    expect(screen.queryByText(/Garantía 2-000126/)).not.toBeInTheDocument();
  });

  it('names every datum the server refusal lists, in the paper order', async () => {
    const h = harness({ sale: () => json(
      '{"error":"warranty_customer_incomplete","missing":["customer_phone","customer_document"]}', 400) });
    await ready(h);
    addToSale('CAR NS40ZL');
    typeSerial();
    closeLine();
    completeClient();
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '96.000,00' } });
    submitCharge();
    expect(await screen.findByRole('alert')).toHaveTextContent('La garantía exige el cliente completo: '
      + 'faltan el teléfono y el documento. No se registró nada.');
    expect(h.writes()).toHaveLength(1);
  });

  it('keeps every label of the client form of a battery sale word for word', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    expect(screen.getByLabelText('Cliente')).toBeInTheDocument();
    expect(screen.getByLabelText('Teléfono')).toBeInTheDocument();
    expect(screen.getByLabelText('Documento')).toBeInTheDocument();
    expect(screen.getByLabelText('Dirección o barrio')).toBeInTheDocument();
    // A battery sale does ask for a client, so it never claims the sale needs nobody.
    expect(screen.queryByText(posNoCustomerMessage)).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });
});

// T8 (S2): the narrow 390–767px counter and the accessibility pass. jsdom does not run the media
// query, so the geometry, the 44px touch targets and the focus ring are pinned on the stylesheet
// rules, and the secondary filter disclosure is exercised through the public control.
describe('T8 narrow layout and accessibility (S2)', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/../../shared/point-of-sale.css`, 'utf8');
  const narrowBlock = () => {
    const sheet = styles();
    const start = sheet.lastIndexOf('@media (max-width: 767px)');
    expect(start).toBeGreaterThanOrEqual(0);
    return sheet.slice(start);
  };

  it('collapses the secondary catalogue filters behind a 44px disclosure on narrow widths', async () => {
    const h = harness();
    await ready(h);
    const toggle = screen.getByRole('button', { name: 'Filtros (3)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'pos-secondary-filters');
    const filters = document.getElementById('pos-secondary-filters')!;
    expect(filters).toHaveAttribute('data-open', 'false');
    expect(within(filters).getByLabelText('Marca')).toBeInTheDocument();
    expect(within(filters).getByLabelText('Capacidad')).toBeInTheDocument();
    expect(within(filters).getByLabelText('Polaridad')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(filters).toHaveAttribute('data-open', 'true');
    // The existing filter contract keeps working while the disclosure is open.
    fireEvent.change(within(filters).getByLabelText('Polaridad'), { target: { value: 'R' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales/sellable?polarity=R&page=1&page_size=10'));
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(filters).toHaveAttribute('data-open', 'false');
  });

  it('offers the disclosure only for the battery kind, never for products', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Otro producto' }));
    await screen.findByRole('heading', { name: 'Productos' });
    expect(screen.queryByRole('button', { name: 'Filtros (3)' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Marca')).not.toBeInTheDocument();
  });

  it('stacks the counter in one column, collapses the filters and keeps 44px targets at 390', () => {
    const narrow = narrowBlock();
    expect(narrow).toMatch(/\.pos-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(narrow).toMatch(/\.pos-cart\s*\{[^}]*position:\s*static/);
    expect(narrow).toMatch(/\.pos-secondary-filters\[data-open="false"\]\s*\{[^}]*display:\s*none/);
    expect(narrow).toMatch(/\.pos-filter-toggle\s*\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.pos-result-row\s*\{[^}]*grid-template-areas:[^}]*main/);
    expect(narrow).toMatch(/\.pos-remove\s*\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.pos-qty button\s*\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.pos-qty button\s*\{[^}]*min-width:\s*44px/);
    expect(narrow).toMatch(/\.pos-line-summary[^{]*\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.pos-panel \.pager \.page-controls button[\s\S]*?\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.pos-panel \.pager \.current-page[^{]*\{[^}]*min-height:\s*44px/);
  });

  it('keeps the unit drawer and the charge confirmation full width and touch sized at 390', () => {
    const narrow = narrowBlock();
    expect(narrow).toMatch(/\.pos-unit-drawer[\s\S]*?\{[^}]*width:\s*100%/);
    expect(narrow).toMatch(/\.pos-confirm[\s\S]*?\{[^}]*width:\s*100%/);
    expect(narrow).toMatch(/\.point-of-sale \.ui-(drawer|modal) :is\(button, input, select, textarea\)[^{]*\{[^}]*min-height:\s*44px/);
  });

  it('raises the sticky cart rail above the fixed header while its drawer is open', () => {
    const sheet = styles();
    expect(sheet).toMatch(/\.pos-cart:has\(> \.ui-overlay-backdrop\)\s*\{[^}]*z-index:\s*61/);
  });

  it('keeps a visible focus ring, flips it on wine-filled actions, and honours reduced motion', () => {
    const sheet = styles();
    expect(sheet).toMatch(/\.point-of-sale :is\(button, input, select, textarea, a\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--wine\)/);
    expect(sheet).toMatch(/\.point-of-sale :is\(button, a\)\.primary:focus-visible[\s\S]*?\{[^}]*outline-color:\s*#FFFFFF[^}]*outline-offset:\s*-4px/);
    expect(sheet).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.point-of-sale \*/);
    expect(sheet).toMatch(/\.point-of-sale \.ui-(drawer|modal) :is\(button, input, select, textarea, a\):focus-visible/);
  });
});

// L14 (S2): with many lines in the rail the page must not grow without bound. The sticky rail is
// capped to the viewport below the 56px fixed header and its body scrolls inside, keeping the
// heading and the charge foot reachable; below 1100px the rail stacks static and uncapped, as the
// artboard's `.cart-rail { max-height: none }` specifies.
describe('L14 the cart rail is capped to the viewport (S2)', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/../../shared/point-of-sale.css`, 'utf8');
  const queryBlock = (sheet: string, query: string) => {
    const start = sheet.indexOf(query);
    expect(start).toBeGreaterThanOrEqual(0);
    const end = sheet.indexOf('@media', start + query.length);
    return sheet.slice(start, end === -1 ? undefined : end);
  };

  it('sticks the rail under the 56px header, caps its height and scrolls the rail body inside it', () => {
    const sheet = styles();
    // 56px header + 16px gap clears the fixed header while the page scrolls; the artboard's rail
    // reserves the same 96px the closing rail does (top 72px + 24px bottom).
    expect(sheet).toMatch(/\.pos-cart[^{]*\{[^}]*position:\s*sticky;[^}]*\btop:\s*72px;[^}]*max-height:\s*calc\(100vh - 96px\);[^}]*overflow:\s*hidden/);
    // The inner panel becomes a flex column so the heading and the charge foot stay in view while
    // the rail body takes the remaining height and scrolls vertically with no horizontal overflow.
    expect(sheet).toMatch(/\.pos-cart > \.pos-panel\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*min-height:\s*0;[^}]*max-height:\s*100%;[^}]*overflow:\s*hidden/);
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden/);
    expect(sheet).toMatch(/\.pos-rail-foot\s*\{[^}]*flex:\s*0 0 auto/);
  });

  it('stacks the rail static and uncapped below 1100px', () => {
    const stacked = queryBlock(styles(), '@media (max-width: 1100px)');
    expect(stacked).toMatch(/\.pos-cart\s*\{[^}]*position:\s*static;[^}]*max-height:\s*none;[^}]*overflow:\s*visible/);
    expect(stacked).toMatch(/\.pos-cart > \.pos-panel\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible/);
    expect(stacked).toMatch(/\.pos-rail-body\s*\{[^}]*overflow:\s*visible/);
  });
});

// T4 (S1–S4, S7, S9): direction 01 of the cart rail. The rail scroll lives in its own lane with the
// gutter reserved, the series control reads as a real button with its three states, and the line is
// the proformas card adapted to POS without touching the shared classes other screens consume.
describe('T4 direction 01 cart rail (S1–S4, S7, S9)', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/../../shared/point-of-sale.css`, 'utf8');

  it('shows the series control as a real button with empty, partial and complete states', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    const trigger = () => unitTrigger('CAR NS40ZL L');
    expect(trigger()).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(within(trigger()).getByText('Serie y garantía')).toBeInTheDocument();
    expect(within(trigger()).getByText('Falta serie')).toHaveClass('pos-tag', 'warn');
    expect(within(trigger()).getByText(/1 unidad · 12 meses · 0 de 1 con serie/)).toBeInTheDocument();
    expect(within(trigger()).getByText('▸')).toHaveAttribute('aria-hidden', 'true');

    // Two units and no serial yet: still missing series, never a false complete tag.
    const dialog = openLine('CAR NS40ZL L');
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(trigger()).toHaveTextContent('▾');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    // While the drawer is open the card summary keeps the units and serials, as before.
    expect(within(trigger()).getByText(/2 unidades · 0 de 2 con serie/)).toBeInTheDocument();
    closeLine();
    expect(within(trigger()).getByText(/2 unidades · 12 meses · 0 de 2 con serie/)).toBeInTheDocument();
    expect(within(trigger()).getByText('Falta serie')).toHaveClass('pos-tag', 'warn');

    // One of two serials: the partial state names how many are still missing.
    openLine('CAR NS40ZL L');
    fireEvent.change(serialInput(1), { target: { value: 'ABC123' } });
    closeLine();
    expect(within(trigger()).getByText(/2 unidades · 12 meses · 1 de 2 con serie/)).toBeInTheDocument();
    expect(within(trigger()).getByText('Falta 1 serie')).toHaveClass('pos-tag', 'warn');

    // Both serials written: the control says the line carries its series.
    openLine('CAR NS40ZL L');
    fireEvent.change(serialInput(2), { target: { value: 'ABC124' } });
    closeLine();
    expect(within(trigger()).getByText(/2 unidades · 12 meses · 2 de 2 con serie/)).toBeInTheDocument();
    expect(within(trigger()).getByText('Con serie')).toHaveClass('pos-tag', 'ok');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('adapts the battery line card with inline controls, unit marks and the adjusted floor', async () => {
    const h = harness();
    await ready(h);
    addToSale('CAR NS40ZL');
    const line = () => cartLine('CAR NS40ZL L');
    expect(within(line()).getByText('Unidad 1')).toBeInTheDocument();
    expect(within(line()).getByLabelText('Cantidad de CAR NS40ZL L')).toHaveValue('1');
    expect(within(line()).getByLabelText('Precio unitario de CAR NS40ZL L')).toHaveValue('96.000,00');
    expect(within(line()).getByText(/Mínimo autorizado Bs 85\.000,00/)).toBeInTheDocument();
    expect(within(screen.getByRole('heading', { level: 2, name: /Venta en curso/ })).getByText('1 línea'))
      .toBeInTheDocument();

    // Inline steps keep the same quantity semantics as the drawer and redraw the unit marks.
    fireEvent.click(within(line()).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    expect(within(line()).getByLabelText('Cantidad de CAR NS40ZL L')).toHaveValue('2');
    expect(within(line()).getByText('Unidad 2')).toBeInTheDocument();
    expect(within(line()).getByText('Bs 192.000,00')).toBeInTheDocument();
    fireEvent.click(within(line()).getByRole('button', { name: 'Restar una unidad de CAR NS40ZL L' }));
    expect(within(line()).getByLabelText('Cantidad de CAR NS40ZL L')).toHaveValue('1');
    expect(within(line()).queryByText('Unidad 2')).not.toBeInTheDocument();
    fireEvent.click(within(line()).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));

    // A price under the suggested one names the adjustment; a price under the floor is refused.
    fireEvent.change(within(line()).getByLabelText('Precio unitario de CAR NS40ZL L'),
      { target: { value: '90.000,00' } });
    expect(within(line()).getByText('Bs 180.000,00')).toBeInTheDocument();
    expect(within(line()).getByText(/ajustado Bs 6\.000,00 por debajo del sugerido/)).toBeInTheDocument();
    fireEvent.change(within(line()).getByLabelText('Precio unitario de CAR NS40ZL L'),
      { target: { value: '84.000,00' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(posPriceFloorMessage(8_500_000n));
    expect(within(line()).getByText('Bs 180.000,00')).toBeInTheDocument();
    expect(within(line()).getByLabelText('Precio unitario de CAR NS40ZL L')).toHaveValue('84.000,00');
  });

  it('contains the rail scroll in its lane with the gutter reserved', () => {
    const sheet = styles();
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*scrollbar-gutter:\s*stable/);
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*scrollbar-width:\s*thin/);
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*scrollbar-color:\s*var\(--muted\)\s+var\(--page\)/);
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*padding:\s*8px 12px 8px 8px/);
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*background:\s*var\(--page\)/);
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*border:\s*1px solid var\(--border\)/);
    expect(sheet).toMatch(/\.pos-rail-body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden/);
  });

  it('gives the series control button shape, hover, expanded and state affordances', () => {
    const sheet = styles();
    expect(sheet).toMatch(/\.pos-line-summary\s*\{[^}]*min-height:\s*44px;[^}]*padding:\s*4px 8px 4px 10px;[^}]*border:\s*1px solid var\(--muted\);[^}]*border-radius:\s*4px/);
    expect(sheet).toMatch(/\.pos-line-summary:not\(:disabled\):hover\s*\{[^}]*background:\s*var\(--tint\);[^}]*border-color:\s*var\(--wine\)/);
    expect(sheet).toMatch(/\.pos-line-summary\[aria-expanded="true"\]\s*\{[^}]*background:\s*var\(--tint\);[^}]*border-color:\s*var\(--wine\);[^}]*box-shadow:\s*inset 0 0 0 1px var\(--wine\)/);
    expect(sheet).toMatch(/\.pos-line-chevron\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*border-radius:\s*999px;[^}]*background:\s*var\(--tint\)/);
    expect(sheet).toMatch(/\.pos-line-summary\[aria-expanded="true"\] \.pos-line-chevron\s*\{[^}]*background:\s*var\(--wine\);[^}]*color:\s*#FFFFFF/);
    expect(sheet).toMatch(/\.pos-tag\.warn\s*\{[^}]*background:\s*#FFFBEF;[^}]*border-color:\s*#E8CF86;[^}]*color:\s*#805400/);
  });

  it('draws the proformas line card, its controls, marks and notes', () => {
    const sheet = styles();
    expect(sheet).toMatch(/\.pos-lines\s*\{[^}]*list-style:\s*none;[^}]*gap:\s*8px/);
    expect(sheet).toMatch(/\.pos-line\s*\{[^}]*gap:\s*4px;[^}]*padding:\s*8px;[^}]*background:\s*#FFFFFF;[^}]*border:\s*1px solid var\(--border\);[^}]*border-radius:\s*4px/);
    expect(sheet).toMatch(/\.pos-line > \.pos-line-controls\s*\{[^}]*grid-template-columns:\s*auto minmax\(0,\s*1fr\) auto/);
    expect(sheet).toMatch(/\.pos-line \.pos-remove\s*\{[^}]*min-height:\s*44px;[^}]*border-color:\s*var\(--muted\)/);
    expect(sheet).toMatch(/\.pos-line-unit-mark\s*\{[^}]*padding:\s*2px 6px;[^}]*border-radius:\s*3px/);
    expect(sheet).toMatch(/\.pos-line-floor\s*\{[^}]*font-size:\s*11px;[^}]*line-height:\s*16px/);
    expect(sheet).toMatch(/\.pos-line-adjusted\s*\{[^}]*color:\s*#805400;[^}]*font-weight:\s*600/);
    expect(sheet).toMatch(/\.pos-kind-note\s*\{[^}]*border:\s*1px dashed var\(--border\);[^}]*border-radius:\s*4px/);
  });

  it('keeps the shared qty and remove classes intact for the wholesale desk', () => {
    const sheet = styles();
    expect(sheet).toMatch(/\.pos-qty\s*\{[^}]*display:\s*flex;[^}]*gap:\s*6px/);
    expect(sheet).toMatch(/\.pos-remove\s*\{[^}]*min-height:\s*34px/);
  });
});
