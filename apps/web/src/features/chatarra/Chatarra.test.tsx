import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Chatarra from './Chatarra';
const chatarraCss = readFileSync('src/features/chatarra/chatarra.css', 'utf8');
import {
  buyerNameRequiredMessage, chatarraErrorMessages, invalidWeightMessage, motiveRequiredMessage,
  type SaleDocument,
} from './chatarraModel';

const csrf = 'c'.repeat(43);
const json = (body: string | object, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'Content-Type': 'application/json' } });

const scrapBalances = [
  { material_id: 1, material: 'Cobre', delivered: '15.000', sold: '12.500', available: '2.500' },
  { material_id: 2, material: 'Aluminio', delivered: '0.000', sold: '0.000', available: '0.000' },
  { material_id: 3, material: 'Plomo', delivered: '5.000', sold: '3.000', available: '2.000' },
  { material_id: 4, material: 'Bronce', delivered: '0.000', sold: '0.000', available: '0.000' },
];
const usedBalances = [
  { model: 'NS60ZL', delivered: '6', factory_returns: '0', loans_returned: '0', loans_given: '0',
    sold: '4', available: '2' },
];
const balancesFor = (url: string, overrides: { balances?: unknown[]; used?: unknown[] } = {}) => {
  const params = new URL(url, 'http://localhost').searchParams;
  const page = Number(params.get('page') ?? 1);
  const size = Number(params.get('page_size') ?? 25);
  return json({
    scrap: overrides.balances ?? scrapBalances, used: overrides.used ?? usedBalances,
    page, page_size: size, total_used: (overrides.used ?? usedBalances).length,
  });
};
const ingresos = [{
  closing_id: 128, branch_location_id: 2, branch_name: 'Sucursal B',
  cut_at: '2026-12-15T10:00:00Z', closed_at: '2026-12-15T11:00:00Z',
  scrap: [{ material_id: 1, material: 'Cobre', kg: '12.500' }],
  used: [{ model: 'NS60ZL', units: 6 }],
}];
const sale1: SaleDocument = {
  id: 1, number: 'CH-000001', buyer_id: 1, buyer_name: 'Recicladora del Sur',
  issued_at: '2026-02-03T10:00:00Z', issued_by_account_id: 1, total: '17700.00',
  reverses_sale_id: null, corrected_by: null, motive: '',
  scrap_lines: [
    { material_id: 1, material: 'Cobre', kg: '12.500', price_per_kg: '1200.00', amount: '15000.00' },
    { material_id: 3, material: 'Plomo', kg: '3.000', price_per_kg: '900.00', amount: '2700.00' },
  ],
  used_lines: [],
};
const sale3: SaleDocument = {
  ...sale1, id: 3, number: 'CH-000003', buyer_id: 2, buyer_name: 'Metales del Sur',
  issued_at: '2026-12-10T10:00:00Z', total: '6000.00', corrected_by: 5,
  scrap_lines: [{ material_id: 1, material: 'Cobre', kg: '5.000', price_per_kg: '1200.00', amount: '6000.00' }],
};
const sale5: SaleDocument = {
  ...sale1, id: 5, number: 'CH-000003-C', buyer_id: 2, buyer_name: 'Metales del Sur',
  issued_at: '2026-12-11T10:00:00Z', total: '-6000.00', reverses_sale_id: 3, motive: 'se cargó de más',
  scrap_lines: [{ material_id: 1, material: 'Cobre', kg: '-5.000', price_per_kg: '1200.00', amount: '-6000.00' }],
};
const sale2: SaleDocument = {
  ...sale1, id: 2, number: 'CH-000002', buyer_id: 2, buyer_name: 'Metales del Sur',
  issued_at: '2026-12-14T10:00:00Z', total: '32000.00', corrected_by: 4,
  scrap_lines: [], used_lines: [
    { model: 'NS60ZL', units: 4, price_per_unit: '8000.00', amount: '32000.00' },
  ],
};
const sale4: SaleDocument = {
  ...sale2, id: 4, number: 'CH-000002-C', issued_at: '2026-12-15T10:00:00Z',
  total: '-16000.00', reverses_sale_id: 2, corrected_by: null,
  motive: 'se cargaron 2 usadas que no salieron',
  used_lines: [{ model: 'NS60ZL', units: -2, price_per_unit: '8000.00', amount: '-16000.00' }],
};
const summaryOf = (doc: SaleDocument) => ({
  id: doc.id, number: doc.number, buyer_id: doc.buyer_id, buyer_name: doc.buyer_name,
  issued_at: doc.issued_at, total: doc.total, reverses_sale_id: doc.reverses_sale_id,
  corrected_by: doc.corrected_by,
});
const saleDocs = new Map<number, SaleDocument>([
  [1, sale1], [2, sale2], [3, sale3], [4, sale4], [5, sale5],
]);
const allSales = [sale5, sale4, sale2, sale3, sale1];
const buyers = [
  { id: 1, name: 'Recicladora del Sur', contact: 'Marta Quispe · 2 555 0181' },
  { id: 2, name: 'Metales del Sur', contact: '' },
];
const salePage = (url: string) => {
  const params = new URL(url, 'http://localhost').searchParams;
  return json({
    page: Number(params.get('page') ?? 1), page_size: Number(params.get('page_size') ?? 25),
    total_sales: allSales.length, sales: allSales.map(summaryOf),
  });
};
const ingresoPage = (url: string) => {
  const params = new URL(url, 'http://localhost').searchParams;
  return json({
    page: Number(params.get('page') ?? 1), page_size: Number(params.get('page_size') ?? 25),
    total_ingresos: ingresos.length, ingresos,
  });
};
const buyerPage = (url: string) => {
  const params = new URL(url, 'http://localhost').searchParams;
  const term = (params.get('search') ?? '').toLowerCase();
  const rows = buyers.filter(entry => `${entry.name} ${entry.contact}`.toLowerCase().includes(term));
  return json({
    page: Number(params.get('page') ?? 1), page_size: Number(params.get('page_size') ?? 10),
    total_buyers: rows.length, buyers: rows,
  });
};

function harness(options: {
  fail?: () => boolean;
  pending?: () => boolean;
  createSale?: (body: string) => Response | Promise<Response>;
  correctSale?: (id: string, body: string) => Response | Promise<Response>;
  createBuyer?: (body: string) => Response | Promise<Response>;
  updateBuyer?: (id: string, body: string) => Response | Promise<Response>;
  empty?: boolean;
  used?: unknown[];
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  let currentBuyers = [...buyers];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    calls.push({ url, init });
    if (options.pending?.()) return new Promise<Response>(() => {});
    if (options.fail?.()) return json({ error: 'service_unavailable' }, 503);
    if (url.startsWith('/api/chatarra/balances?')) {
      return options.empty
        ? balancesFor(url, { balances: scrapBalances.map(row => ({ ...row, delivered: '0.000', sold: '0.000', available: '0.000' })), used: [] })
        : balancesFor(url, options.used !== undefined ? { used: options.used } : {});
    }
    if (url.startsWith('/api/chatarra/ingresos?')) {
      return options.empty
        ? json({ page: 1, page_size: 50, total_ingresos: 0, ingresos: [] })
        : ingresoPage(url);
    }
    if (url.startsWith('/api/chatarra/sales?')) {
      return options.empty
        ? json({ page: 1, page_size: 50, total_sales: 0, sales: [] })
        : salePage(url);
    }
    const correction = /^\/api\/chatarra\/sales\/(\d+)\/corrections$/.exec(url);
    if (correction && method === 'POST') {
      if (options.correctSale) return options.correctSale(correction[1], String(init.body));
      const target = saleDocs.get(Number(correction[1]))!;
      const body = JSON.parse(String(init.body)) as { motive: string };
      return json({
        ...target, id: 99, number: `${target.number}-C`, reverses_sale_id: target.id,
        corrected_by: null, motive: body.motive, total: `-${target.total}`,
      }, 201);
    }
    const detail = /^\/api\/chatarra\/sales\/(\d+)$/.exec(url);
    if (detail && method === 'GET') {
      const doc = saleDocs.get(Number(detail[1]));
      return doc ? json(doc) : json({ error: 'not_found' }, 404);
    }
    if (url === '/api/chatarra/sales' && method === 'POST') {
      if (options.createSale) return options.createSale(String(init.body));
      const body = JSON.parse(String(init.body)) as {
        buyer_id: number; scrap_lines?: { material_id: number; kg: string; price_per_kg: string }[];
        used_lines?: { model: string; units: number; price_per_unit: string }[];
      };
      const buyer = currentBuyers.find(entry => entry.id === body.buyer_id);
      return json({
        ...sale1, id: 9, number: 'CH-000009', buyer_id: body.buyer_id,
        buyer_name: buyer?.name ?? 'Comprador', total: '20800.00',
        scrap_lines: (body.scrap_lines ?? []).map(line => ({
          material_id: line.material_id, material: line.material_id === 1 ? 'Cobre' : 'Plomo',
          kg: line.kg, price_per_kg: line.price_per_kg,
          amount: line.material_id === 1 ? '3000.00' : '1800.00',
        })),
        used_lines: (body.used_lines ?? []).map(line => ({
          model: line.model, units: line.units, price_per_unit: line.price_per_unit, amount: '16000.00',
        })),
      }, 201);
    }
    if (url.startsWith('/api/chatarra/buyers?')) {
      const copy = buyerPage(url);
      return copy;
    }
    if (url === '/api/chatarra/buyers' && method === 'POST') {
      if (options.createBuyer) return options.createBuyer(String(init.body));
      const body = JSON.parse(String(init.body)) as { name: string; contact: string };
      const record = { id: 7, name: body.name, contact: body.contact };
      currentBuyers = [...currentBuyers, record].sort((a, b) => a.name.localeCompare(b.name));
      return json(record, 201);
    }
    const buyerId = /^\/api\/chatarra\/buyers\/(\d+)$/.exec(url);
    if (buyerId && method === 'PUT') {
      if (options.updateBuyer) return options.updateBuyer(buyerId[1], String(init.body));
      const body = JSON.parse(String(init.body)) as { name: string; contact: string };
      const id = Number(buyerId[1]);
      const record = { id, name: body.name, contact: body.contact };
      currentBuyers = currentBuyers.map(entry => entry.id === id ? record : entry);
      return json(record);
    }
    throw new Error('Unexpected mocked URL: ' + method + ' ' + url);
  });
  return {
    fetcher, calls,
    writes: () => calls.filter(call => (call.init.method ?? 'GET') !== 'GET'),
  };
}

const ready = async (h: ReturnType<typeof harness>) => {
  render(<Chatarra csrf={csrf} fetcher={h.fetcher} />);
  await screen.findByRole('table', { name: 'Movimientos de chatarra' });
};
const movementList = () => within(screen.getByRole('region', { name: 'Ficha del movimiento seleccionado' }));
const dialogOf = (name: string | RegExp) => within(screen.getByRole('dialog', { name }));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('chatarra screen tabs, balances, movements and ficha', () => {
  it('opens on Chatarra with the scrap balance, combined history and selected document ficha', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByRole('tab', { name: 'Chatarra' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Baterías usadas' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('Cobre')).toBeInTheDocument();
    expect(screen.getByText('2,500 kg')).toBeInTheDocument();
    expect(screen.getByText('Plomo')).toBeInTheDocument();
    expect(screen.getByText('2,000 kg')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '#128' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CH-000001' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CH-000003-C' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CH-000002' })).not.toBeInTheDocument();
    expect(movementList().getByText(/Elegí un movimiento/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'CH-000001' }));
    const ficha = movementList();
    expect(ficha.getByText('Recicladora del Sur')).toBeInTheDocument();
    expect(ficha.getByText(/\$ 17\.700/)).toBeInTheDocument();
    expect(ficha.getByText(/12,500 kg × \$ 1\.200/)).toBeInTheDocument();
    expect(ficha.getByRole('button', { name: 'Corregir con contradocumento' })).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('switches to Baterías usadas with the real model balance terms and used movements', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('tab', { name: 'Baterías usadas' }));
    expect(screen.getByRole('tab', { name: 'Baterías usadas' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel', { name: 'Baterías usadas' });
    const scope = within(panel);
    expect(scope.getByText(/Saldo real de usadas/)).toBeInTheDocument();
    expect(scope.getByText(/Rendiciones cerradas \+ devueltas de fábrica/)).toBeInTheDocument();
    expect(scope.getByText(/El mismo saldo que controlan los préstamos/)).toBeInTheDocument();
    const modelTable = scope.getByRole('table', { name: 'Saldo real de usadas por modelo' });
    const modelRow = within(modelTable).getByText('NS60ZL').closest('tr')!;
    expect(within(modelRow).getByText('2 u')).toBeInTheDocument();
    expect(scope.getByRole('button', { name: 'CH-000002' })).toBeInTheDocument();
    expect(scope.getByRole('button', { name: 'CH-000002-C' })).toBeInTheDocument();
    expect(scope.queryByRole('button', { name: 'CH-000001' })).not.toBeInTheDocument();
    expect(scope.getByText('+6 u')).toBeInTheDocument();

    fireEvent.click(scope.getByRole('button', { name: 'CH-000002-C' }));
    const ficha = movementList();
    expect(ficha.getByText(/Motivo: se cargaron 2 usadas/)).toBeInTheDocument();
    expect(ficha.getByText(/Restaura 2 unidades NS60ZL/)).toBeInTheDocument();
    expect(ficha.queryByRole('button', { name: 'Corregir con contradocumento' })).not.toBeInTheDocument();
  });

  it('counts used models in singular and plural across the used tab', async () => {
    const one = harness();
    const first = render(<Chatarra csrf={csrf} fetcher={one.fetcher} />);
    await screen.findByRole('table', { name: 'Movimientos de chatarra' });
    fireEvent.click(screen.getByRole('tab', { name: 'Baterías usadas' }));
    let panel = within(screen.getByRole('tabpanel', { name: 'Baterías usadas' }));
    expect(panel.getByText('1 modelo · unidades enteras')).toBeInTheDocument();
    expect(panel.getByText('Página 1 · 1 modelo')).toBeInTheDocument();
    expect(panel.getByText('Mostrando 1–1 de 1 modelo')).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: '#128' }));
    expect(within(screen.getByRole('region', { name: 'Ficha del movimiento seleccionado' }))
      .getByText(/1 material y 1 modelo/)).toBeInTheDocument();
    first.unmount();

    const two = harness({ used: [...usedBalances, { ...usedBalances[0], model: 'NS40ZL' }] });
    render(<Chatarra csrf={csrf} fetcher={two.fetcher} />);
    await screen.findByRole('table', { name: 'Movimientos de chatarra' });
    fireEvent.click(screen.getByRole('tab', { name: 'Baterías usadas' }));
    panel = within(screen.getByRole('tabpanel', { name: 'Baterías usadas' }));
    expect(panel.getByText('2 modelos · unidades enteras')).toBeInTheDocument();
    expect(panel.getByText('Página 1 · 2 modelos')).toBeInTheDocument();
    expect(panel.getByText('Mostrando 1–2 de 2 modelos')).toBeInTheDocument();
  });

  it('counts zero and two materials and models with the plural forms', async () => {
    const zero = harness({ empty: true });
    const first = render(<Chatarra csrf={csrf} fetcher={zero.fetcher} />);
    await screen.findByText('Todavía no hay movimientos de chatarra.');
    fireEvent.click(screen.getByRole('tab', { name: 'Baterías usadas' }));
    const zpanel = within(screen.getByRole('tabpanel', { name: 'Baterías usadas' }));
    expect(zpanel.getByText('0 modelos · unidades enteras')).toBeInTheDocument();
    expect(zpanel.getByText('0 modelos')).toBeInTheDocument();
    first.unmount();

    const scrap = [...ingresos[0].scrap];
    const used = [...ingresos[0].used];
    ingresos[0].scrap.push({ material_id: 3, material: 'Plomo', kg: '2.000' });
    ingresos[0].used.push({ model: 'NS40ZL', units: 3 });
    try {
      const two = harness({ used: [...usedBalances, { ...usedBalances[0], model: 'NS40ZL' }] });
      render(<Chatarra csrf={csrf} fetcher={two.fetcher} />);
      await screen.findByRole('table', { name: 'Movimientos de chatarra' });
      fireEvent.click(screen.getByRole('button', { name: '#128' }));
      expect(within(screen.getByRole('region', { name: 'Ficha del movimiento seleccionado' }))
        .getByText(/2 materiales y 2 modelos/)).toBeInTheDocument();
    } finally {
      ingresos[0].scrap.splice(0, ingresos[0].scrap.length, ...scrap);
      ingresos[0].used.splice(0, ingresos[0].used.length, ...used);
    }
  });

  it('filters movements by search and clears an empty result', async () => {
    const h = harness();
    await ready(h);
    const search = screen.getByLabelText('Buscar movimientos');
    fireEvent.change(search, { target: { value: 'CH-999999' } });
    expect(screen.getByText(/Ningún movimiento coincide con «CH-999999»/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(screen.getByRole('button', { name: 'CH-000001' })).toBeInTheDocument();
  });

  it('offers the printable paper of a sale and of its counterdocument with its own file name', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'CH-000001' }));
    let ficha = movementList();
    const salePaper = ficha.getByRole('link', { name: 'Descargar el papel de la venta CH-000001' });
    expect(salePaper).toHaveAttribute('href', '/api/chatarra/sales/1/paper');
    expect(salePaper).toHaveAttribute('download', 'venta-chatarra-CH-000001.pdf');

    fireEvent.click(screen.getByRole('button', { name: 'CH-000003' }));
    ficha = movementList();
    const correctedPaper = ficha.getByRole('link', { name: 'Descargar el papel de la venta CH-000003' });
    expect(correctedPaper).toHaveAttribute('href', '/api/chatarra/sales/3/paper');
    expect(correctedPaper).toHaveAttribute('download', 'venta-chatarra-CH-000003.pdf');

    fireEvent.click(screen.getByRole('button', { name: 'CH-000003-C' }));
    ficha = movementList();
    const counterPaper = ficha.getByRole('link', { name: 'Descargar el papel del contradocumento CH-000003-C' });
    expect(counterPaper).toHaveAttribute('href', '/api/chatarra/sales/5/paper');
    expect(counterPaper).toHaveAttribute('download', 'venta-chatarra-CH-000003-C.pdf');
  });
});

describe('sale modal: sell all, editable lines, validation and server refusals', () => {
  it('loads every available balance with sell-all, recalculates, edits and emits one mixed sale', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    const dialog = dialogOf('Registrar venta');
    const buyer = dialog.getByLabelText('Comprador');
    expect(within(buyer).getByRole('option', { name: 'Recicladora del Sur' })).toBeInTheDocument();
    fireEvent.change(buyer, { target: { value: '1' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Vender todo lo disponible' }));
    expect(dialog.getByLabelText('Kilos de la línea 1')).toHaveValue('2,500');
    expect(dialog.getByLabelText('Precio por kg de la línea 1')).toHaveValue('');
    expect(dialog.getByLabelText('Kilos de la línea 2')).toHaveValue('2,000');
    expect(dialog.getByLabelText('Modelo de la línea 1')).toHaveValue('NS60ZL');
    expect(dialog.getByLabelText('Unidades de la línea 1')).toHaveValue('2');
    expect(dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' })).toBeDisabled();

    fireEvent.change(dialog.getByLabelText('Kilos de la línea 1'), { target: { value: '2,000' } });
    fireEvent.change(dialog.getByLabelText('Precio por kg de la línea 1'), { target: { value: '1.200' } });
    fireEvent.change(dialog.getByLabelText('Precio por kg de la línea 2'), { target: { value: '900' } });
    fireEvent.change(dialog.getByLabelText('Precio por unidad de la línea 1'), { target: { value: '8.000' } });
    expect(dialog.getByText('$ 20.200')).toBeInTheDocument();
    const emit = dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' });
    expect(emit).toBeEnabled();
    fireEvent.click(emit);
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/chatarra/sales');
    expect(write.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(write.init.headers).toMatchObject({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf });
    const body = JSON.parse(String(write.init.body));
    expect(body.operation_key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(body.buyer_id).toBe(1);
    expect(body.scrap_lines).toEqual([
      { material_id: 1, kg: '2.000', price_per_kg: '1200.00' },
      { material_id: 3, kg: '2.000', price_per_kg: '900.00' },
    ]);
    expect(body.used_lines).toEqual([{ model: 'NS60ZL', units: 2, price_per_unit: '8000.00' }]);
    expect(await screen.findByText(/Venta CH-000009 emitida/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('clears the server oversell problem when the offending line is removed', async () => {
    const h = harness({ createSale: () => json({ error: 'insufficient_stock', material_id: 1 }, 409) });
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    const dialog = dialogOf('Registrar venta');
    fireEvent.change(dialog.getByLabelText('Comprador'), { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText('Material de la línea 1'), { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText('Kilos de la línea 1'), { target: { value: '99,000' } });
    fireEvent.change(dialog.getByLabelText('Precio por kg de la línea 1'), { target: { value: '1.200' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' }));
    expect(await dialog.findByText(/Saldo insuficiente/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Quitar línea de chatarra 1' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Agregar línea de chatarra' }));
    fireEvent.change(dialog.getByLabelText('Material de la línea 1'), { target: { value: '3' } });
    fireEvent.change(dialog.getByLabelText('Kilos de la línea 1'), { target: { value: '1,000' } });
    fireEvent.change(dialog.getByLabelText('Precio por kg de la línea 1'), { target: { value: '900' } });
    expect(dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' })).toBeEnabled();
  });

  it('refuses sell-all while complete balances are loading or failed instead of using the filtered page', async () => {
    const failedBase = harness();
    const failedFetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = String(input);
      if (url.startsWith('/api/chatarra/balances?')
        && new URL(url, 'http://localhost').searchParams.get('page_size') === '50') {
        return json({ error: 'service_unavailable' }, 503);
      }
      return failedBase.fetcher(input, init);
    });
    const failedView = render(<Chatarra csrf={csrf} fetcher={failedFetcher} />);
    await screen.findByRole('table', { name: 'Movimientos de chatarra' });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    let dialog = dialogOf('Registrar venta');
    const failedSellAll = dialog.getByRole('button', { name: 'Vender todo lo disponible' });
    expect(failedSellAll).toBeDisabled();
    expect(dialog.getByText(/No se pudo cargar el saldo completo/)).toBeInTheDocument();
    fireEvent.click(failedSellAll);
    expect(dialog.getByLabelText('Kilos de la línea 1')).toHaveValue('');
    expect(dialog.getByLabelText('Precio por kg de la línea 1')).toHaveValue('');
    expect(failedBase.writes()).toHaveLength(0);
    failedView.unmount();

    const loadingBase = harness();
    const loadingFetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = String(input);
      if (url.startsWith('/api/chatarra/balances?')
        && new URL(url, 'http://localhost').searchParams.get('page_size') === '50') {
        return new Promise<Response>(() => {});
      }
      return loadingBase.fetcher(input, init);
    });
    render(<Chatarra csrf={csrf} fetcher={loadingFetcher} />);
    await screen.findByRole('table', { name: 'Movimientos de chatarra' });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    dialog = dialogOf('Registrar venta');
    const loadingSellAll = dialog.getByRole('button', { name: 'Vender todo lo disponible' });
    expect(loadingSellAll).toBeDisabled();
    expect(dialog.getByText(/Cargando el saldo completo/)).toBeInTheDocument();
    fireEvent.click(loadingSellAll);
    expect(dialog.getByLabelText('Kilos de la línea 1')).toHaveValue('');
    expect(dialog.getByLabelText('Precio por kg de la línea 1')).toHaveValue('');
    expect(loadingBase.writes()).toHaveLength(0);
  });

  it('blocks an invalid kg scale beside the line without sending anything', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    const dialog = dialogOf('Registrar venta');
    fireEvent.change(dialog.getByLabelText('Comprador'), { target: { value: '1' } });
    const material = dialog.getByLabelText('Material de la línea 1');
    fireEvent.change(material, { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText('Kilos de la línea 1'), { target: { value: '12,5000' } });
    fireEvent.change(dialog.getByLabelText('Precio por kg de la línea 1'), { target: { value: '1.200' } });
    expect(dialog.getByText(invalidWeightMessage)).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' })).toBeDisabled();
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps the modal open and names the line on 409 insufficient_stock and on 400 invalid_request', async () => {
    let mode: 'oversell' | 'invalid' = 'oversell';
    const h = harness({
      createSale: () => mode === 'oversell'
        ? json({ error: 'insufficient_stock', material_id: 1 }, 409)
        : json({ error: 'invalid_request' }, 400),
    });
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    const dialog = dialogOf('Registrar venta');
    fireEvent.change(dialog.getByLabelText('Comprador'), { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText('Material de la línea 1'), { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText('Kilos de la línea 1'), { target: { value: '99,000' } });
    fireEvent.change(dialog.getByLabelText('Precio por kg de la línea 1'), { target: { value: '1.200' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' }));
    expect(await dialog.findByText(/Saldo insuficiente/)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Registrar venta' })).toBeVisible();
    expect(dialog.getByLabelText('Kilos de la línea 1')).toHaveValue('99,000');
    expect(dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' })).toBeDisabled();

    mode = 'invalid';
    fireEvent.change(dialog.getByLabelText('Kilos de la línea 1'), { target: { value: '2,000' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Emitir la venta y descontar stock' }));
    expect(await dialog.findByText(/rechazó|inválidos/i)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Registrar venta' })).toBeVisible();
    expect(h.writes()).toHaveLength(2);
  });
});

describe('buyers registry and buyer picker', () => {
  it('lists, creates with required name and optional contact, and edits a buyer', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Compradores' }));
    const dialog = dialogOf('Compradores');
    expect(await dialog.findByText('Recicladora del Sur')).toBeInTheDocument();
    expect(dialog.getByLabelText('Nombre')).toHaveValue('');
    expect(dialog.getByRole('button', { name: 'Guardar comprador' })).toBeDisabled();
    expect(dialog.getByText(buyerNameRequiredMessage)).toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Baterías Rauch' } });
    expect(dialog.getByRole('button', { name: 'Guardar comprador' })).toBeEnabled();
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar comprador' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/chatarra/buyers');
    expect(h.writes()[0].init).toMatchObject({ method: 'POST', headers: { 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({ name: 'Baterías Rauch', contact: '' });
    expect(await dialog.findByText(/Comprador Baterías Rauch guardado/)).toBeInTheDocument();

    const edit = dialog.getByRole('button', { name: 'Editar Recicladora del Sur' });
    fireEvent.click(edit);
    expect(dialog.getByLabelText('Nombre')).toHaveValue('Recicladora del Sur');
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: '   ' } });
    expect(dialog.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
    expect(dialog.getByText(buyerNameRequiredMessage)).toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Recicladora del Sur SA' } });
    fireEvent.change(dialog.getByLabelText('Contacto (opcional)'), { target: { value: 'Marta' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(h.writes()).toHaveLength(2));
    expect(h.writes()[1].url).toBe('/api/chatarra/buyers/1');
    expect(h.writes()[1].init).toMatchObject({ method: 'PUT' });
    expect(JSON.parse(String(h.writes()[1].init.body)))
      .toEqual({ name: 'Recicladora del Sur SA', contact: 'Marta' });
  });

  it('opens the buyer registry from inside the sale modal and keeps the sale draft', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    const sale = dialogOf('Registrar venta');
    fireEvent.change(sale.getByLabelText('Comprador'), { target: { value: '1' } });
    fireEvent.change(sale.getByLabelText('Kilos de la línea 1'), { target: { value: '1,500' } });
    fireEvent.click(sale.getByRole('button', { name: 'Compradores' }));
    const buyersDialog = dialogOf('Compradores');
    expect(await buyersDialog.findByText('Metales del Sur')).toBeInTheDocument();
    fireEvent.click(buyersDialog.getByRole('button', { name: 'Volver' }));
    const back = dialogOf('Registrar venta');
    expect(back.getByLabelText('Comprador')).toHaveValue('1');
    expect(back.getByLabelText('Kilos de la línea 1')).toHaveValue('1,500');
  });
});

describe('negative counterdocument modal', () => {
  it('requires a motive to enable emit, explains once-only, and leaves corrected sales without action', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'CH-000001' }));
    fireEvent.click(movementList().getByRole('button', { name: 'Corregir con contradocumento' }));
    const dialog = dialogOf(/Contradocumento negativo/);
    expect(dialog.getByText(/Se emite una sola vez por venta/)).toBeInTheDocument();
    expect(dialog.getByText(/Restaura 12,500 kg de Cobre y 3,000 kg de Plomo/)).toBeInTheDocument();
    const emit = dialog.getByRole('button', { name: 'Emitir contradocumento' });
    expect(emit).toBeDisabled();
    expect(dialog.getByText(motiveRequiredMessage)).toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Motivo de la corrección (obligatorio)'),
      { target: { value: '  se cargó de más ' } });
    expect(emit).toBeEnabled();
    fireEvent.click(emit);
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/chatarra/sales/1/corrections');
    expect(h.writes()[0].init).toMatchObject({ method: 'POST', headers: { 'X-CSRF-Token': csrf } });
    const body = JSON.parse(String(h.writes()[0].init.body));
    expect(body.motive).toBe('se cargó de más');
    expect(body.operation_key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(await screen.findByText(/Contradocumento CH-000001-C emitido/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'CH-000003' }));
    expect(movementList().getByText('Ya corregido')).toBeInTheDocument();
    expect(movementList().queryByRole('button', { name: 'Corregir con contradocumento' }))
      .not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CH-000003-C' }));
    expect(movementList().getByText(/Motivo: se cargó de más/)).toBeInTheDocument();
    expect(movementList().queryByRole('button', { name: 'Corregir con contradocumento' }))
      .not.toBeInTheDocument();
  });
});

describe('loading, empty, error and narrow-safe states', () => {
  it('shows a loading state while the first reads are in flight', () => {
    const h = harness({ pending: () => true });
    render(<Chatarra csrf={csrf} fetcher={h.fetcher} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Cargando movimientos y saldo/);
    expect(screen.getByRole('tab', { name: 'Chatarra' })).toBeInTheDocument();
  });

  it('shows the empty screen when there are no balances or movements', async () => {
    const h = harness({ empty: true });
    render(<Chatarra csrf={csrf} fetcher={h.fetcher} />);
    expect(await screen.findByText('Todavía no hay movimientos de chatarra.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Registrar venta' }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Baterías usadas' }));
    expect(screen.getByText('Todavía no hay movimientos de usadas.')).toBeInTheDocument();
  });

  it('reports a read failure and retries without emitting anything', async () => {
    const h = harness({ fail: () => true });
    render(<Chatarra csrf={csrf} fetcher={h.fetcher} />);
    expect(await screen.findByText(/No pudimos cargar los movimientos/)).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
    // Retrying keeps the same failure until the server recovers.
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByText(/No pudimos cargar los movimientos/)).toBeInTheDocument());
  });

  it('retries a failed read and then shows the loaded table', async () => {
    let fail = true;
    const calls: { url: string }[] = [];
    const base = harness();
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      calls.push({ url: String(input) });
      if (fail) return json({ error: 'service_unavailable' }, 503);
      return base.fetcher(input, init);
    });
    render(<Chatarra csrf={csrf} fetcher={fetcher} />);
    expect(await screen.findByText(/No pudimos cargar los movimientos/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('table', { name: 'Movimientos de chatarra' })).toBeInTheDocument();
    expect(calls.length).toBeGreaterThan(1);
  });

  it('publishes narrow-safe semantics and CSS: tabs, labelled cells, 44px targets and full-screen sheets', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByRole('tablist', { name: 'Secciones de chatarra' })).toBeInTheDocument();
    const rows = within(screen.getByRole('table', { name: 'Movimientos de chatarra' }))
      .getAllByRole('row').filter(row => row.hasAttribute('data-movement-key'));
    expect(rows.length).toBeGreaterThan(0);
    for (const cell of rows[0].querySelectorAll('td')) expect(cell).toHaveAttribute('data-label');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar venta' }));
    const dialog = screen.getByRole('dialog', { name: 'Registrar venta' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(chatarraCss).toContain('@media (max-width: 767px)');
    expect(chatarraCss).toContain('min-height: 44px');
    expect(chatarraCss).toMatch(/\.chat-modal\s*\{[^}]*width:\s*100%/s);
  });
});

// One assertion kept near the error copy so a future message edit is visible in this test too.
it('maps the server refusal copy for the sale modal', () => {
  expect(chatarraErrorMessages.invalid_request).toMatch(/rechazó|inválidos/i);
});
