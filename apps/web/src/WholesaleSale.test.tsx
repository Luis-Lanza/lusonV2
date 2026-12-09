import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import WholesaleSale from './WholesaleSale';

const csrf = 'c'.repeat(43);
const at = '2026-11-04T10:00:00Z';
const json = (body: string, status = 200) => new Response(body,
  { status, headers: { 'Content-Type': 'application/json' } });
const price = (amount: string) => ({ price: amount, updated_at: at, updated_by_account_id: 1,
  updated_by_display_name: 'Almacén' });
const businessRow = (overrides: Record<string, unknown> = {}) => ({
  id: 1, name: 'Ferretería San Jorge', phone: '3 344 1120', document: '1842905011',
  address: 'Av. Grigotá 780', retired: false, retired_at: null, balance: '232000.00', ...overrides });
const businessesPage = (businesses = [businessRow(), businessRow({ id: 2, name: 'Taller El Rayo',
  document: '', phone: '', address: '', balance: '0.00' })]) => JSON.stringify({
  businesses, page: 1, page_size: 10, total_businesses: businesses.length });
const wholesaleRow = (entry: number, amount: string | null, brand = 'CAR', model = 'NS40ZL') => ({
  kind: 'battery', catalog_entry_id: entry, brand, model, capacity_ah: '35',
  polarities: ['L'], cells: ['B5'], wholesale_price: amount === null ? null : price(amount),
});
const pricesPage = (rows: readonly unknown[], total = rows.length) => JSON.stringify({
  rows, page: 1, page_size: 50, total });
const stockItem = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 18, catalog_entry_id: 9, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah · L',
  battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' }, fields: null,
  existing: 42, reserved: 0, available: 42, ...overrides });
const inventoryPage = (items: readonly unknown[], total = items.length) => JSON.stringify({
  location: { id: 1, name: 'Almacén' }, items, page: 1, page_size: 50, total_variants: total });
const issuedBody = (quantity = 1, total = '84000.00', collected = '1000.00', balance = '83000.00') => JSON.stringify({
  id: 1, number: 'VM-1-000001',
  business: { id: 1, name: 'Ferretería San Jorge', phone: '3 344 1120', document: '1842905011',
    address: 'Av. Grigotá 780', retired: false, retired_at: null, balance },
  status: 'issued', total, collected_at_issue: collected, collected, balance,
  issued_at: at, issued_by: { account_id: 1, display_name: 'Almacén' },
  cancelled_at: null, cancellation_motive: '',
  lines: [{ variant_id: 18, catalog_entry_id: 9, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
    polarity: 'L', quantity, unit_price: '84000.00', subtotal: total }],
  collections: [],
});

function harness(options: {
  prices?: readonly unknown[];
  inventory?: readonly unknown[];
  issue?: (body: string) => Response;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/wholesale/businesses?')) return json(businessesPage());
    if (url.startsWith('/api/catalog/wholesale-prices?')) {
      return json(pricesPage(options.prices ?? [wholesaleRow(9, '84000.00')]));
    }
    if (url.startsWith('/api/inventory?')) return json(inventoryPage(options.inventory ?? [stockItem()]));
    if (url === '/api/wholesale/sales' && (init.method ?? 'GET') === 'POST') {
      return options.issue?.(String(init.body)) ?? json(issuedBody(), 201);
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls, posts: () => calls.filter(call => call.init.method === 'POST') };
}

async function ready(h: ReturnType<typeof harness>) {
  render(<WholesaleSale csrf={csrf} fetcher={h.fetcher} />);
  await screen.findByRole('heading', { name: 'Nueva venta mayorista' });
  await screen.findByText('CAR NS40ZL');
}

const businessButton = (name: string) => screen.getByRole('button', { name: new RegExp(name) });
const catalogueRow = (name: string) => screen.getByText(name).closest('tr')!;
const rail = () => within(screen.getByRole('region', { name: 'Cobro de hoy' }));

describe('the wholesale sale desk', () => {
  it('sends nothing until a business is chosen, and shows the balance that business carries', async () => {
    const h = harness();
    await ready(h);
    // The registry is read and no sale is attempted: choosing the business is the first act.
    expect(h.calls.some(call => call.url.startsWith('/api/wholesale/businesses?'))).toBe(true);
    expect(h.posts()).toHaveLength(0);
    expect(screen.getByText(/Debe Bs 232\.000,00/)).toBeInTheDocument();
    expect(screen.getByText(/no bloquea la venta/)).toBeInTheDocument();

    const chosen = businessButton('Ferretería San Jorge');
    expect(chosen).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(chosen);
    expect(chosen).toHaveAttribute('aria-pressed', 'true');
    // The balance is still visible after choosing, and it is stated as a debt that never blocks.
    const note = screen.getByText(/Vendés a/).closest('.wholesale-note');
    expect(note).toHaveTextContent('arrastra Bs 232.000,00');
    expect(note).toHaveTextContent('no impide la venta');
    expect(h.posts()).toHaveLength(0);
  });

  it('offers only batteries with a wholesale price, with the unit price read-only from the catalogue', async () => {
    const h = harness({
      prices: [wholesaleRow(9, '84000.00'), wholesaleRow(10, null, 'VOLTA', 'N120')],
      inventory: [stockItem(), stockItem({ variant_id: 20, catalog_entry_id: 10, name: 'VOLTA · N120',
        detail: '120 Ah · L', battery: { brand: 'VOLTA', model: 'N120', capacity_ah: '120', polarity: 'L' } })],
    });
    await ready(h);
    const row = catalogueRow('CAR NS40ZL');
    expect(within(row).getByText('Bs 84.000,00')).toBeInTheDocument();
    // The amount is a fact of the catalogue, never a field of the sale.
    expect(within(row).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(row).queryByRole('spinbutton')).not.toBeInTheDocument();
    // A battery without a wholesale price is not sellable wholesale and never appears.
    expect(screen.queryByText('VOLTA N120')).not.toBeInTheDocument();
    expect(screen.getByText(/no tienen precio mayorista/)).toBeInTheDocument();
  });

  it('refuses a quantity above the warehouse stock visibly, before the API is asked', async () => {
    const h = harness({ inventory: [stockItem({ existing: 3, available: 3 })] });
    await ready(h);
    fireEvent.click(within(catalogueRow('CAR NS40ZL')).getByRole('button', { name: 'Agregar CAR NS40ZL' }));
    fireEvent.change(screen.getByLabelText('Cantidad de CAR NS40ZL'), { target: { value: '4' } });
    const refusal = await screen.findByRole('alert');
    expect(refusal).toHaveTextContent('CAR NS40ZL');
    expect(refusal).toHaveTextContent('3');
    expect(refusal).toHaveTextContent('stock');
    expect(rail().getByRole('button', { name: 'Confirmar la venta y sacar el papel' })).toBeDisabled();
    expect(h.posts()).toHaveLength(0);
  });

  it('issues with exactly the three keys, then shows the assigned number and the paper download', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(businessButton('Ferretería San Jorge'));
    fireEvent.click(within(catalogueRow('CAR NS40ZL')).getByRole('button', { name: 'Agregar CAR NS40ZL' }));
    fireEvent.change(screen.getByLabelText('Cobrado ahora en Bs'), { target: { value: '1.000,00' } });
    fireEvent.click(rail().getByRole('button', { name: 'Confirmar la venta y sacar el papel' }));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    const body = JSON.parse(String(h.posts()[0].init.body));
    expect(Object.keys(body).sort()).toEqual(['business_id', 'collected_at_issue', 'lines']);
    expect(Object.keys(body.lines[0]).sort()).toEqual(['quantity', 'variant_id']);
    expect(body).toEqual({ business_id: 1, collected_at_issue: '1000.00',
      lines: [{ variant_id: 18, quantity: 1 }] });
    expect(JSON.stringify(body)).not.toMatch(/price|subtotal|total/);

    expect(await screen.findByText('VM-1-000001')).toBeInTheDocument();
    const paper = screen.getByRole('link', { name: /Descargar el papel/ });
    expect(paper).toHaveAttribute('href', '/api/wholesale/sales/1/sale.pdf');
    expect(paper).toHaveAttribute('download');
    // The screen keeps what was issued in front of the operator.
    expect(screen.getByLabelText('Cantidad de CAR NS40ZL')).toHaveValue('1');
  });

  it('shows a not_priced refusal naming the product and leaves the draft intact', async () => {
    const h = harness({ issue: () => json('{"error":"not_priced","variant_id":18}', 409) });
    await ready(h);
    fireEvent.click(businessButton('Ferretería San Jorge'));
    fireEvent.click(within(catalogueRow('CAR NS40ZL')).getByRole('button', { name: 'Agregar CAR NS40ZL' }));
    fireEvent.change(screen.getByLabelText('Cobrado ahora en Bs'), { target: { value: '1.000,00' } });
    fireEvent.click(rail().getByRole('button', { name: 'Confirmar la venta y sacar el papel' }));
    const refusal = await screen.findByRole('alert');
    expect(refusal).toHaveTextContent('CAR NS40ZL');
    expect(refusal).toHaveTextContent('precio mayorista');
    // The draft survives a refusal: the business, the line and the collected amount stay.
    expect(businessButton('Ferretería San Jorge')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Cantidad de CAR NS40ZL')).toHaveValue('1');
    expect(screen.getByLabelText('Cobrado ahora en Bs')).toHaveValue('1.000,00');
    expect(screen.queryByText('VM-1-000001')).not.toBeInTheDocument();
  });

  it('shows an insufficient_stock refusal by name and keeps the desk usable', async () => {
    const h = harness({ issue: () => json('{"error":"insufficient_stock","variant_id":18}', 409) });
    await ready(h);
    fireEvent.click(businessButton('Ferretería San Jorge'));
    fireEvent.click(within(catalogueRow('CAR NS40ZL')).getByRole('button', { name: 'Agregar CAR NS40ZL' }));
    fireEvent.click(rail().getByRole('button', { name: 'Confirmar la venta y sacar el papel' }));
    const refusal = await screen.findByRole('alert');
    expect(refusal).toHaveTextContent('CAR NS40ZL');
    expect(refusal).toHaveTextContent('stock');
    expect(businessButton('Ferretería San Jorge')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Cantidad de CAR NS40ZL')).toHaveValue('1');
    expect(rail().getByRole('button', { name: 'Confirmar la venta y sacar el papel' })).toBeEnabled();
  });

  it('computes what is owed as total minus collected, exactly to the cent', async () => {
    const h = harness({ prices: [wholesaleRow(9, '0.10')], inventory: [stockItem({ existing: 10, available: 10 })] });
    await ready(h);
    fireEvent.click(businessButton('Ferretería San Jorge'));
    fireEvent.click(within(catalogueRow('CAR NS40ZL')).getByRole('button', { name: 'Agregar CAR NS40ZL' }));
    fireEvent.change(screen.getByLabelText('Cantidad de CAR NS40ZL'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Cobrado ahora en Bs'), { target: { value: '0,20' } });
    expect(rail().getByText('Bs 0,30')).toBeInTheDocument();
    expect(rail().getByText('Bs 0,10')).toBeInTheDocument();
    // The business already owed 232.000,00 and the new sale leaves 0,10 more.
    expect(rail().getByText('Bs 232.000,10')).toBeInTheDocument();
  });
});
