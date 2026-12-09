import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import WholesaleBusinesses from './WholesaleBusinesses';
import {
  wholesaleBusinessNameMessage, wholesaleBusinessUnchangedMessage, wholesaleBusinessesListUnavailable,
} from './wholesaleBusinessesModel';

const csrf = 'c'.repeat(43);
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

function harness(options: {
  page?: (url: string) => Response | Promise<Response>;
  create?: (body: string) => Response | Promise<Response>;
  edit?: (id: string, body: string) => Response | Promise<Response>;
  retire?: (id: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const method = init.method ?? 'GET';
    if (url.startsWith('/api/wholesale/businesses?')) return options.page?.(url) ?? json(listBody());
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
