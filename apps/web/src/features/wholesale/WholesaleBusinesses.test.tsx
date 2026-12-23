import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import WholesaleBusinesses from './ui';
import {
  wholesaleBusinessNameMessage, wholesaleBusinessUnchangedMessage, wholesaleBusinessesListUnavailable,
} from './model';

const csrf = 'c'.repeat(43);
const at = '2026-11-04T10:00:00Z';
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const businessRow = (overrides: Record<string, unknown> = {}) => ({
  id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
  address: 'Av. Principal 100', retired: false, retired_at: null, balance: '0.00', ...overrides,
});
const listBody = (businesses: readonly unknown[] = [businessRow()], total = businesses.length,
  page = 1, pageSize = 10) => JSON.stringify({ businesses, page, page_size: pageSize, total_businesses: total });
// The reply of a write echoes exactly the record the client sent.
const created = JSON.stringify(businessRow({ id: 8 }));
const edited = JSON.stringify(businessRow({ phone: '555-9999' }));
const retiredRecord = JSON.stringify(businessRow({ retired: true, retired_at: '2026-11-04T10:00:00Z' }));
const refusedRetirement = JSON.stringify({ error: 'outstanding_balance', business_id: 1, balance: '10000.00' });

/** One row of a business's sales history: the sale's own money and its state, never its lines. */
const saleSummary = (overrides: Record<string, unknown> = {}) => ({
  id: 2, number: 'VM-1-000002', business_id: 1, business_name: 'Distribuidora Norte',
  status: 'issued', total: '388000.00', collected: '156000.00', balance: '232000.00',
  issued_at: '2026-12-02T15:05:00Z', cancelled_at: null, cancellation_motive: '', ...overrides,
});
const cancelledSummary = (overrides: Record<string, unknown> = {}) => saleSummary({
  id: 6, number: 'VM-1-000006', status: 'cancelled', total: '84000.00', collected: '0.00',
  balance: '84000.00', issued_at: '2026-10-21T16:07:00Z', cancelled_at: '2026-10-21T16:31:00Z',
  cancellation_motive: 'se cargó la batería equivocada', ...overrides,
});
const historyBody = (sales: readonly unknown[], total = sales.length, page = 1, pageSize = 10) =>
  JSON.stringify({ sales, page, page_size: pageSize, total });
const paymentBody = (overrides: Record<string, unknown> = {}) => ({
  id: 1, sale_id: 2, amount: '100000.00', method: 'cash', collected_at: at,
  registered_by_account_id: 1, ...overrides,
});
/** The whole document the cancellation answers with. */
const saleDocument = (overrides: Record<string, unknown> = {}) => ({
  id: 2, number: 'VM-1-000002',
  business: { id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
    address: 'Av. Principal 100', retired: false, retired_at: null, balance: '232000.00' },
  status: 'issued', total: '388000.00', collected_at_issue: '156000.00', collected: '156000.00',
  balance: '232000.00', issued_at: '2026-12-02T15:05:00Z',
  issued_by: { account_id: 1, display_name: 'Almacén' },
  cancelled_at: null, cancellation_motive: '',
  lines: [{ variant_id: 18, catalog_entry_id: 9, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
    polarity: 'L', quantity: 4, unit_price: '97000.00', subtotal: '388000.00' }],
  collections: [], ...overrides,
});

function harness(options: {
  page?: (url: string) => Response | Promise<Response>;
  create?: (body: string) => Response | Promise<Response>;
  edit?: (id: string, body: string) => Response | Promise<Response>;
  retire?: (id: string) => Response | Promise<Response>;
  history?: (url: string) => Response | Promise<Response>;
  collect?: (body: string) => Response | Promise<Response>;
  cancel?: (body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const method = init.method ?? 'GET';
    if (url.startsWith('/api/wholesale/businesses?')) return options.page?.(url) ?? json(listBody());
    const collection = /^\/api\/wholesale\/sales\/(\d+)\/collections$/.exec(url);
    if (collection && method === 'POST') {
      return options.collect?.(String(init.body)) ?? json(JSON.stringify(paymentBody()), 201);
    }
    const cancellation = /^\/api\/wholesale\/sales\/(\d+)\/cancellation$/.exec(url);
    if (cancellation && method === 'POST') {
      return options.cancel?.(String(init.body)) ?? json(JSON.stringify(saleDocument({
        status: 'cancelled', cancelled_at: at, cancellation_motive: 'error de carga' })), 200);
    }
    if (url.startsWith('/api/wholesale/sales?')) return options.history?.(url) ?? json(historyBody([saleSummary()]));
    if (url === '/api/wholesale/businesses' && method === 'POST') {
      return options.create?.(String(init.body)) ?? json(created, 201);
    }
    const retirement = /^\/api\/wholesale\/businesses\/(\d+)\/retirement$/.exec(url);
    if (retirement && method === 'POST') return options.retire?.(retirement[1]) ?? json(retiredRecord);
    const identity = /^\/api\/wholesale\/businesses\/(\d+)$/.exec(url);
    if (identity && method === 'PATCH') return options.edit?.(identity[1], String(init.body)) ?? json(edited);
    throw new Error('Unexpected mocked URL: ' + method + ' ' + url);
  });
  return {
    fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/wholesale/businesses?')),
    historyReads: () => calls.filter(call => call.url.startsWith('/api/wholesale/sales?')),
    writes: () => calls.filter(call => (call.init.method ?? 'GET') !== 'GET'),
  };
}
// A page that answers the exact query it was asked for, so the read contract holds.
const echoPage = (businesses: () => readonly unknown[], total: () => number) => (url: string) => {
  const params = new URL(url, 'http://localhost').searchParams;
  return json(listBody(businesses(), total(), Number(params.get('page') ?? '1'),
    Number(params.get('page_size') ?? '10')));
};

const rows = () => screen.getAllByRole('row').filter(row => row.hasAttribute('data-business-id'));
const rowOf = (name: string) => rows().find(row => (row.textContent ?? '').startsWith(name))!;
const createForm = () => within(screen.getByRole('form', { name: 'Nuevo negocio' }));
const editForm = (name: string) => within(screen.getByRole('form', { name: `Editar ${name}` }));
const listing = () => within(screen.getByRole('region', { name: 'Registro de negocios' }));
async function ready(h: ReturnType<typeof harness>) {
  render(<WholesaleBusinesses csrf={csrf} fetcher={h.fetcher} />);
  await screen.findByRole('table');
}

describe('the warehouse business registry', () => {
  it('lists every business with its document, phone, address and the exact balance the API sends', async () => {
    const h = harness({ page: () => json(listBody([
      businessRow({ balance: '10000.00' }),
      businessRow({ id: 2, name: 'Taller El Rayo', phone: '', document: '', address: '', balance: '0.00' }),
      businessRow({ id: 9, name: 'Zeta Repuestos', retired: true, retired_at: '2026-11-04T10:00:00Z', balance: '0.00' }),
    ], 3)) });
    await ready(h);
    // The frozen read: page and page size always travel, and an empty search is absent.
    expect(h.reads()[0].url).toBe('/api/wholesale/businesses?page=1&page_size=10');
    expect(h.reads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });

    const owing = rowOf('Distribuidora Norte');
    expect(owing).toHaveTextContent('J-12345678-9 · 555-1234');
    expect(owing).toHaveTextContent('Av. Principal 100');
    expect(within(owing).getByText('$ 10.000')).toBeInTheDocument();
    expect(owing).toHaveAttribute('data-balance', '10000.00');
    expect(within(owing).getByText('Con saldo')).toBeInTheDocument();

    // A business with no sales shows an exact zero, never a blank.
    const settled = rowOf('Taller El Rayo');
    expect(within(settled).getByText('$ 0')).toBeInTheDocument();
    expect(settled).toHaveAttribute('data-balance', '0.00');
    expect(settled).toHaveTextContent('Sin documento ni teléfono');
    expect(settled).toHaveTextContent('Sin dirección');
    expect(within(settled).getByText('Al día')).toBeInTheDocument();

    // A retired business stays in the book, visibly retired and with no action of its own.
    const retired = rowOf('Zeta Repuestos');
    expect(within(retired).getByText('Retirado')).toBeInTheDocument();
    expect(within(retired).queryByRole('button', { name: 'Editar Zeta Repuestos' })).not.toBeInTheDocument();
    expect(within(retired).queryByRole('button', { name: 'Retirar Zeta Repuestos' })).not.toBeInTheDocument();
    expect(listing().getByText('Mostrando 1–3 de 3 negocios')).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('reads the list again with the search and the page the operator asked for', async () => {
    const h = harness({ page: echoPage(() => [businessRow()], () => 30) });
    await ready(h);
    // The page size and the page travel every time, and the search is the operator's own words.
    fireEvent.change(listing().getByLabelText('Buscar por nombre, documento, teléfono o dirección'),
      { target: { value: 'Norte' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/wholesale/businesses?search=Norte&page=1&page_size=10'));
    fireEvent.change(listing().getByLabelText('Negocios por página'), { target: { value: '25' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/wholesale/businesses?search=Norte&page=1&page_size=25'));
    fireEvent.click(listing().getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/wholesale/businesses?search=Norte&page=2&page_size=25'));
    expect(h.writes()).toHaveLength(0);
  });

  it('creates a business with only the fields the operator typed, then reads the list again', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(createForm().getByLabelText('Nombre'), { target: { value: '  Distribuidora Norte  ' } });
    fireEvent.change(createForm().getByLabelText('Teléfono'), { target: { value: '555-1234' } });
    fireEvent.click(createForm().getByRole('button', { name: 'Crear negocio' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/wholesale/businesses');
    expect(write.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(write.init.body))).toEqual({ name: 'Distribuidora Norte', phone: '555-1234' });
    // The allocated identity comes from the server and the list is read again.
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    expect(screen.getByText('Negocio #8 creado: Distribuidora Norte.')).toBeInTheDocument();
  });

  it('refuses a creation without a name and writes nothing', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(createForm().getByLabelText('Teléfono'), { target: { value: '555-1234' } });
    fireEvent.click(createForm().getByRole('button', { name: 'Crear negocio' }));
    expect(createForm().getByRole('alert')).toHaveTextContent(wholesaleBusinessNameMessage);
    expect(h.writes()).toHaveLength(0);
  });

  it('edits only the field the operator changed, and refuses an edit that states nothing', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(rowOf('Distribuidora Norte')).getByRole('button', { name: 'Editar Distribuidora Norte' }));
    fireEvent.change(editForm('Distribuidora Norte').getByLabelText('Teléfono'), { target: { value: '555-9999' } });
    fireEvent.click(editForm('Distribuidora Norte').getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/wholesale/businesses/1');
    expect(write.init).toMatchObject({ method: 'PATCH', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    // The untouched document and address never travel: an absent field is untouched.
    expect(JSON.parse(String(write.init.body))).toEqual({ phone: '555-9999' });
    await waitFor(() => expect(h.reads()).toHaveLength(2));

    // The same form, opened again without changing anything, states nothing and sends nothing.
    fireEvent.click(within(rowOf('Distribuidora Norte')).getByRole('button', { name: 'Editar Distribuidora Norte' }));
    fireEvent.click(editForm('Distribuidora Norte').getByRole('button', { name: 'Guardar cambios' }));
    expect(editForm('Distribuidora Norte').getByRole('alert')).toHaveTextContent(wholesaleBusinessUnchangedMessage);
    expect(h.writes()).toHaveLength(1);
  });

  it('shows the balance of a refused retirement and never pretends the business was retired', async () => {
    const h = harness({ page: () => json(listBody([businessRow({ balance: '10000.00' })])),
      retire: () => json(refusedRetirement, 400) });
    await ready(h);
    fireEvent.click(within(rowOf('Distribuidora Norte')).getByRole('button', { name: 'Retirar Distribuidora Norte' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar retiro' }));
    const refusal = await screen.findByRole('alert');
    // The refusal names the business and the balance it must settle.
    expect(refusal).toHaveTextContent('#1');
    expect(refusal).toHaveTextContent('$ 10.000');
    expect(refusal).toHaveTextContent('no se retiró');
    // The row is still there, still active, still owing: nothing was retired locally.
    const row = rowOf('Distribuidora Norte');
    expect(row).toHaveAttribute('data-retired', 'false');
    expect(row).toHaveAttribute('data-balance', '10000.00');
    expect(within(row).getByText('Con saldo')).toBeInTheDocument();
    expect(within(row).queryByText('Retirado')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Retirar Distribuidora Norte' })).toBeInTheDocument();
    expect(screen.queryByText(/retirado\./)).not.toBeInTheDocument();
    // Only the retirement was attempted: no edit, no creation.
    expect(h.writes().map(call => call.init.method)).toEqual(['POST']);
  });

  it('keeps a retired business in the list, visibly retired, after it is retired', async () => {
    let retired = false;
    const h = harness({
      page: () => json(retired
        ? listBody([businessRow({ retired: true, retired_at: '2026-11-04T10:00:00Z' })])
        : listBody([businessRow()])),
      retire: () => { retired = true; return json(retiredRecord); },
    });
    await ready(h);
    fireEvent.click(within(rowOf('Distribuidora Norte')).getByRole('button', { name: 'Retirar Distribuidora Norte' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar retiro' }));
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    // Retiring is not deleting: the row stays and states the retirement.
    const row = rowOf('Distribuidora Norte');
    expect(row).toHaveAttribute('data-retired', 'true');
    expect(within(row).getByText('Retirado')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Retirar Distribuidora Norte' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Editar Distribuidora Norte' })).not.toBeInTheDocument();
    const retirementWrite = h.writes()[0];
    expect(retirementWrite.url).toBe('/api/wholesale/businesses/1/retirement');
    expect(retirementWrite.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(String(retirementWrite.init.body ?? '')).toBe('');
    expect(screen.getByText(/Negocio #1 retirado/)).toBeInTheDocument();
  });

  it('keeps the list honest when the read fails, and offers a retry', async () => {
    let failing = true;
    const h = harness({ page: () => failing
      ? json(JSON.stringify({ error: 'service_unavailable' }), 503)
      : json(listBody([businessRow()])) });
    render(<WholesaleBusinesses csrf={csrf} fetcher={h.fetcher} />);
    expect(await listing().findByRole('alert')).toHaveTextContent(wholesaleBusinessesListUnavailable);
    failing = false;
    fireEvent.click(listing().getByRole('button', { name: 'Reintentar negocios' }));
    await screen.findByRole('table');
    expect(rowOf('Distribuidora Norte')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------
// The history of a business, the collections against one sale and its cancellation
// ---------------------------------------------------------------------------------

const historyTable = (name = 'Distribuidora Norte') =>
  within(screen.getByRole('table', { name: `Ventas de ${name}` }));
const saleRow = (number: string) => historyTable().getByText(number).closest('tr')!;
const collectionForm = (number: string) =>
  within(screen.getByRole('group', { name: `Cobro de la venta ${number}` }));
const cancellationForm = (number: string) =>
  within(screen.getByRole('group', { name: `Cancelar la venta ${number}` }));
async function openHistory(h: ReturnType<typeof harness>, name = 'Distribuidora Norte') {
  await ready(h);
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: `Ver las ventas de ${name}` }));
  await screen.findByRole('table', { name: `Ventas de ${name}` });
}

describe('the sales history of a business', () => {
  it('reads the sales of that business and keeps a cancelled one with its motive and its paper', async () => {
    const h = harness({ history: () => json(historyBody([saleSummary(), cancelledSummary()], 2)) });
    await openHistory(h);
    // The history of one business, newest first, read from its own filter.
    expect(h.historyReads()[0].url).toBe('/api/wholesale/sales?business_id=1&page=1&page_size=10');
    expect(h.historyReads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });

    const issued = saleRow('VM-1-000002');
    expect(issued).toHaveAttribute('data-status', 'issued');
    expect(issued).toHaveAttribute('data-balance', '232000.00');
    expect(issued).toHaveAttribute('data-owed', '232000.00');
    expect(within(issued).getByText('Bs 388.000,00')).toBeInTheDocument();
    expect(within(issued).getByText('Bs 156.000,00')).toBeInTheDocument();
    expect(within(issued).getByText('Bs 232.000,00')).toBeInTheDocument();
    expect(within(issued).getByText('Deja saldo')).toBeInTheDocument();

    // A cancelled sale stays in the list, marked, with its motive visible.
    const cancelled = saleRow('VM-1-000006');
    expect(cancelled).toHaveAttribute('data-status', 'cancelled');
    expect(within(cancelled).getByText('Cancelada')).toBeInTheDocument();
    // Its own money is untouched on the wire, while the business owes nothing for it.
    expect(cancelled).toHaveAttribute('data-balance', '84000.00');
    expect(cancelled).toHaveAttribute('data-owed', '0.00');
    expect(within(cancelled).getAllByText('Bs 0,00')).toHaveLength(2);
    expect(historyTable().getByText(/se cargó la batería equivocada/)).toBeInTheDocument();

    // A collection is never offered on a cancelled sale, and its paper is still downloadable.
    expect(within(cancelled).queryByRole('button', { name: 'Cobrar la venta VM-1-000006' })).toBeNull();
    expect(within(cancelled).queryByRole('button', { name: 'Cancelar la venta VM-1-000006' })).toBeNull();
    expect(within(cancelled).getByRole('link', { name: 'Descargar el papel de la venta VM-1-000006' }))
      .toHaveAttribute('href', '/api/wholesale/sales/6/sale.pdf');
    expect(within(issued).getByRole('button', { name: 'Cobrar la venta VM-1-000002' })).toBeInTheDocument();
    // Every paper points at the published route, with the file name derived from the number.
    const paper = within(issued).getByRole('link', { name: 'Descargar el papel de la venta VM-1-000002' });
    expect(paper).toHaveAttribute('href', '/api/wholesale/sales/2/sale.pdf');
    expect(paper).toHaveAttribute('download', 'venta-mayorista-VM-1-000002.pdf');
    expect(within(issued).getByText('venta-mayorista-VM-1-000002.pdf')).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('registers a collection with exactly the amount and the method, and re-reads the balance', async () => {
    let collected = false;
    const h = harness({
      page: () => json(listBody([businessRow({ balance: collected ? '131000.00' : '232000.00' })])),
      history: () => json(historyBody(collected
        ? [saleSummary({ collected: '256000.00', balance: '132000.00' })]
        : [saleSummary()])),
      collect: () => { collected = true; return json(JSON.stringify(paymentBody()), 201); },
    });
    await openHistory(h);
    expect(rowOf('Distribuidora Norte')).toHaveAttribute('data-balance', '232000.00');

    fireEvent.click(within(saleRow('VM-1-000002')).getByRole('button', { name: 'Cobrar la venta VM-1-000002' }));
    // The form names the sale it pays against and shows the balance it would leave.
    expect(collectionForm('VM-1-000002').getByText(/Esta venta debe Bs 232\.000,00/)).toBeInTheDocument();
    const method = collectionForm('VM-1-000002').getByLabelText('Forma de pago');
    expect(within(method).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Efectivo', 'Transferencia']);
    expect(collectionForm('VM-1-000002').queryByText('Tarjeta')).toBeNull();
    fireEvent.change(collectionForm('VM-1-000002').getByLabelText('Monto que entregó'),
      { target: { value: '100.000,00' } });
    expect(collectionForm('VM-1-000002').getByText('Bs 132.000,00')).toBeInTheDocument();
    fireEvent.click(collectionForm('VM-1-000002').getByRole('button', { name: 'Registrar cobro' }));

    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/wholesale/sales/2/collections');
    expect(write.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    const body = JSON.parse(String(write.init.body));
    expect(Object.keys(body).sort()).toEqual(['amount', 'method']);
    expect(body).toEqual({ amount: '100000.00', method: 'cash' });
    // The balance is not patched in the browser: the book and the history are read again,
    // and the amount shown is the server's, not a subtraction done here.
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    await waitFor(() => expect(h.historyReads()).toHaveLength(2));
    expect(rowOf('Distribuidora Norte')).toHaveAttribute('data-balance', '131000.00');
    expect(within(saleRow('VM-1-000002')).getByText('Bs 256.000,00')).toBeInTheDocument();
    expect(screen.getByText(/Cobro de Bs 100.000,00 registrado/)).toBeInTheDocument();
  });

  it('refuses an amount above the outstanding balance before it travels', async () => {
    const h = harness({ history: () => json(historyBody([saleSummary()])) });
    await openHistory(h);
    fireEvent.click(within(saleRow('VM-1-000002')).getByRole('button', { name: 'Cobrar la venta VM-1-000002' }));
    fireEvent.change(collectionForm('VM-1-000002').getByLabelText('Monto que entregó'),
      { target: { value: '232.000,01' } });
    // The screen refuses it itself, naming the sale and the balance that is left.
    expect(collectionForm('VM-1-000002').getByRole('alert')).toHaveTextContent('VM-1-000002');
    expect(collectionForm('VM-1-000002').getByRole('alert')).toHaveTextContent('Bs 232.000,00');
    expect(collectionForm('VM-1-000002').getByRole('button', { name: 'Registrar cobro' })).toBeDisabled();
    expect(h.writes()).toHaveLength(0);
  });

  it('shows the refusal the API published when the payment travels anyway', async () => {
    const h = harness({
      history: () => json(historyBody([saleSummary()])),
      collect: () => json('{"error":"exceeds_balance","sale_id":2,"balance":"132000.00"}', 400),
    });
    await openHistory(h);
    fireEvent.click(within(saleRow('VM-1-000002')).getByRole('button', { name: 'Cobrar la venta VM-1-000002' }));
    fireEvent.change(collectionForm('VM-1-000002').getByLabelText('Monto que entregó'),
      { target: { value: '200.000,00' } });
    fireEvent.click(collectionForm('VM-1-000002').getByRole('button', { name: 'Registrar cobro' }));
    const refusal = await waitFor(() => collectionForm('VM-1-000002').getByRole('alert'));
    // The API's refusal is stated with the sale and the balance it names, never a generic failure.
    expect(refusal).toHaveTextContent('VM-1-000002');
    expect(refusal).toHaveTextContent('Bs 132.000,00');
    expect(refusal).toHaveTextContent(/no se registró/i);
    // Nothing was re-read as if the payment had been written.
    expect(h.historyReads()).toHaveLength(1);
    expect(h.reads()).toHaveLength(1);
    expect(within(saleRow('VM-1-000002')).getByText('Bs 156.000,00')).toBeInTheDocument();
  });

  it('states the sale_has_collections refusal in the product words and changes nothing', async () => {
    const h = harness({
      history: () => json(historyBody([saleSummary()])),
      cancel: () => json('{"error":"sale_has_collections","sale_id":2}', 409),
    });
    await openHistory(h);
    // The action is offered, never hidden: the sale with a payment is refused, not concealed.
    fireEvent.click(within(saleRow('VM-1-000002')).getByRole('button', { name: 'Cancelar la venta VM-1-000002' }));
    fireEvent.change(cancellationForm('VM-1-000002').getByLabelText('Motivo de la cancelación'),
      { target: { value: 'error de carga' } });
    fireEvent.click(cancellationForm('VM-1-000002').getByRole('button', { name: 'Confirmar cancelación' }));

    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/wholesale/sales/2/cancellation');
    expect(JSON.parse(String(write.init.body))).toEqual({ motive: 'error de carga' });
    const refusal = await waitFor(() => cancellationForm('VM-1-000002').getByRole('alert'));
    expect(refusal).toHaveTextContent('VM-1-000002');
    expect(refusal).toHaveTextContent(/ya tiene un cobro registrado/);
    expect(refusal).toHaveTextContent(/no cambió nada/i);

    // Nothing pretends the sale changed: it is still issued, still owing, still in the list.
    const row = saleRow('VM-1-000002');
    expect(row).toHaveAttribute('data-status', 'issued');
    expect(row).toHaveAttribute('data-owed', '232000.00');
    expect(within(row).getByText('Deja saldo')).toBeInTheDocument();
    expect(within(row).queryByText('Cancelada')).toBeNull();
    expect(h.historyReads()).toHaveLength(1);
    expect(h.reads()).toHaveLength(1);
    expect(screen.queryByText(/Venta VM-1-000002 cancelada/)).toBeNull();
  });

  it('cancels a sale that has no collection and reads its history again', async () => {
    let cancelled = false;
    const h = harness({
      history: () => json(historyBody(cancelled
        ? [cancelledSummary({ id: 2, number: 'VM-1-000002', total: '388000.00', collected: '156000.00',
          balance: '232000.00', issued_at: '2026-12-02T15:05:00Z',
          cancellation_motive: 'error de carga' })]
        : [saleSummary()])),
      cancel: () => { cancelled = true;
        return json(JSON.stringify(saleDocument({ status: 'cancelled', cancelled_at: at,
          cancellation_motive: 'error de carga' })), 200); },
    });
    await openHistory(h);
    fireEvent.click(within(saleRow('VM-1-000002')).getByRole('button', { name: 'Cancelar la venta VM-1-000002' }));
    fireEvent.change(cancellationForm('VM-1-000002').getByLabelText('Motivo de la cancelación'),
      { target: { value: '  error de carga  ' } });
    fireEvent.click(cancellationForm('VM-1-000002').getByRole('button', { name: 'Confirmar cancelación' }));
    await waitFor(() => expect(h.historyReads()).toHaveLength(2));
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    expect(saleRow('VM-1-000002')).toHaveAttribute('data-status', 'cancelled');
    expect(within(saleRow('VM-1-000002')).getByText('Cancelada')).toBeInTheDocument();
    expect(historyTable().getByText(/error de carga/)).toBeInTheDocument();
    // The cancelled sale owes nothing, whatever its own amounts still read.
    expect(saleRow('VM-1-000002')).toHaveAttribute('data-owed', '0.00');
  });
});
