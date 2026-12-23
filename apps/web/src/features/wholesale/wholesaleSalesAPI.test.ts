import { describe, expect, it, vi } from 'vitest';
import { createWholesaleSalesAPI, type WholesaleSalesAPIError } from './wholesaleSalesAPI';
import type { WholesaleHistoryAPIError } from './wholesaleSalesAPI';

const csrf = 'c'.repeat(43);
const at = '2026-11-04T10:00:00Z';
const json = (body: string, status = 200) => new Response(body,
  { status, headers: { 'Content-Type': 'application/json' } });
const price = (amount: string) => ({ price: amount, updated_at: at, updated_by_account_id: 1,
  updated_by_display_name: 'Almacén' });
const pricesPage = (rows: readonly unknown[], total = rows.length) => JSON.stringify({
  rows, page: 1, page_size: 50, total });
const inventoryPage = (items: readonly unknown[], total = items.length) => JSON.stringify({
  location: { id: 1, name: 'Almacén' }, items, page: 1, page_size: 50, total_variants: total });
const wholesaleRow = (entry: number, amount: string | null) => ({
  kind: 'battery', catalog_entry_id: entry, brand: entry === 9 ? 'CAR' : 'VOLTA',
  model: entry === 9 ? 'NS40ZL' : 'N120', capacity_ah: entry === 9 ? '35' : '120',
  polarities: ['L'], cells: ['B5'], wholesale_price: amount === null ? null : price(amount),
});
const stockItem = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 18, catalog_entry_id: 9, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah · L',
  battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' }, fields: null,
  existing: 42, reserved: 0, available: 42, ...overrides,
});
const issuedBody = (total: string, collected: string, balance: string, quantity: number, subtotal: string) => JSON.stringify({
  id: 1, number: 'VM-1-000001',
  business: { id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
    address: 'Av. Principal 100', retired: false, retired_at: null, balance },
  status: 'issued', total, collected_at_issue: collected, collected, balance,
  issued_at: at, issued_by: { account_id: 1, display_name: 'Almacén' },
  cancelled_at: null, cancellation_motive: '',
  lines: [{ variant_id: 18, catalog_entry_id: 9, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
    polarity: 'L', quantity, unit_price: '84000.00', subtotal }],
  collections: [],
});

/** One row of the business's history: the sale's own money and its state, never its lines. */
const saleSummary = (overrides: Record<string, unknown> = {}) => ({
  id: 2, number: 'VM-1-000002', business_id: 1, business_name: 'Distribuidora Norte',
  status: 'issued', total: '388000.00', collected: '156000.00', balance: '232000.00',
  issued_at: at, cancelled_at: null, cancellation_motive: '', ...overrides,
});
const historyBody = (sales: readonly unknown[], total = sales.length, page = 1, pageSize = 10) =>
  JSON.stringify({ sales, page, page_size: pageSize, total });
const paymentBody = (saleID = 2, overrides: Record<string, unknown> = {}) => ({
  id: 1, sale_id: saleID, amount: '4000.00', method: 'cash', collected_at: at,
  registered_by_account_id: 1, ...overrides,
});
/** The whole document the cancellation answers with, so the reply is judged, not trusted. */
const saleDocument = (overrides: Record<string, unknown> = {}) => ({
  id: 2, number: 'VM-1-000002',
  business: { id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
    address: 'Av. Principal 100', retired: false, retired_at: null, balance: '232000.00' },
  status: 'issued', total: '388000.00', collected_at_issue: '156000.00', collected: '156000.00',
  balance: '232000.00', issued_at: at, issued_by: { account_id: 1, display_name: 'Almacén' },
  cancelled_at: null, cancellation_motive: '',
  lines: [{ variant_id: 18, catalog_entry_id: 9, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
    polarity: 'L', quantity: 4, unit_price: '97000.00', subtotal: '388000.00' }],
  collections: [], ...overrides,
});

function harness(options: {
  prices?: (url: string) => Response;
  inventory?: (url: string) => Response;
  issue?: (body: string) => Response;
  history?: (url: string) => Response;
  collect?: (id: string, body: string) => Response;
  cancel?: (id: string, body: string) => Response;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const method = init.method ?? 'GET';
    if (url.startsWith('/api/catalog/wholesale-prices?')) {
      return options.prices?.(url) ?? json(pricesPage([wholesaleRow(9, '84000.00')]));
    }
    if (url.startsWith('/api/inventory?')) {
      return options.inventory?.(url) ?? json(inventoryPage([stockItem()]));
    }
    if (url.startsWith('/api/wholesale/sales?')) {
      return options.history?.(url) ?? json(historyBody([saleSummary()]));
    }
    const collection = /^\/api\/wholesale\/sales\/(\d+)\/collections$/.exec(url);
    if (collection && method === 'POST') {
      return options.collect?.(collection[1], String(init.body))
        ?? json(JSON.stringify(paymentBody(Number(collection[1]))), 201);
    }
    const cancellation = /^\/api\/wholesale\/sales\/(\d+)\/cancellation$/.exec(url);
    if (cancellation && method === 'POST') {
      return options.cancel?.(cancellation[1], String(init.body))
        ?? json(JSON.stringify(saleDocument({ status: 'cancelled', cancelled_at: at,
          cancellation_motive: 'error de carga' })), 200);
    }
    if (url === '/api/wholesale/sales' && method === 'POST') {
      return options.issue?.(String(init.body)) ?? json(issuedBody('168000.00', '1000.00', '167000.00', 2, '168000.00'), 201);
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls, posts: () => calls.filter(call => call.init.method === 'POST'),
    historyReads: () => calls.filter(call => call.url.startsWith('/api/wholesale/sales?')) };
}

describe('the wholesale sale transport', () => {
  it('joins the wholesale catalogue to the warehouse stock and drops every battery without a price', async () => {
    const h = harness({
      prices: url => {
        const params = new URL(url, 'http://localhost').searchParams;
        expect(params.get('page')).toBe('1');
        expect(params.get('page_size')).toBe('50');
        return json(pricesPage([wholesaleRow(9, '84000.00'), wholesaleRow(10, null)]));
      },
      inventory: url => {
        const params = new URL(url, 'http://localhost').searchParams;
        expect(params.get('location_id')).toBe('1');
        expect(params.get('kind')).toBe('battery');
        expect(params.get('page_size')).toBe('50');
        return json(inventoryPage([stockItem(),
          stockItem({ variant_id: 19, catalog_entry_id: 9, detail: '35 Ah · R',
            battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'R' }, available: 5 }),
          stockItem({ variant_id: 20, catalog_entry_id: 10, name: 'VOLTA · N120', detail: '120 Ah · L',
            battery: { brand: 'VOLTA', model: 'N120', capacity_ah: '120', polarity: 'L' } })]));
      },
    });
    const catalogue = await createWholesaleSalesAPI(h.fetcher).catalogue('');
    expect(catalogue.map(entry => entry.variant_id)).toEqual([18, 19]);
    expect(catalogue[0]).toMatchObject({ unit_price: '84000.00', available: 42n });
    expect(h.posts()).toHaveLength(0);
  });

  it('sends exactly the three keys of the issue and no price, and admits only the document it asked for', async () => {
    let sent = '';
    const h = harness({ issue: body => { sent = body; return json(issuedBody('168000.00', '1000.00', '167000.00', 2, '168000.00'), 201); } });
    const sale = await createWholesaleSalesAPI(h.fetcher).issue({
      business_id: 1, collected_at_issue: '1000.00', lines: [{ variant_id: 18, quantity: 2 }],
    }, csrf);
    const body = JSON.parse(sent);
    expect(Object.keys(body).sort()).toEqual(['business_id', 'collected_at_issue', 'lines']);
    expect(Object.keys(body.lines[0]).sort()).toEqual(['quantity', 'variant_id']);
    expect(body).toEqual({ business_id: 1, collected_at_issue: '1000.00', lines: [{ variant_id: 18, quantity: 2 }] });
    expect(sent).not.toMatch(/price|total|subtotal/);
    expect(h.posts()).toHaveLength(1);
    expect(h.posts()[0].url).toBe('/api/wholesale/sales');
    expect(h.posts()[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(sale.number).toBe('VM-1-000001');
    expect(sale.balance).toBe('167000.00');
  });

  it('reports the variant of a not_priced or insufficient_stock refusal instead of a generic failure', async () => {
    const api = createWholesaleSalesAPI(harness({ issue: () => json('{"error":"not_priced","variant_id":18}', 409) }).fetcher);
    await expect(api.issue({ business_id: 1, collected_at_issue: '0.00',
      lines: [{ variant_id: 18, quantity: 1 }] }, csrf)).rejects.toMatchObject({
      name: 'WholesaleSalesAPIError', code: 'not_priced', status: 409, variantId: 18,
    } satisfies Partial<WholesaleSalesAPIError>);
    const stock = createWholesaleSalesAPI(harness({ issue: () => json('{"error":"insufficient_stock","variant_id":18}', 409) }).fetcher);
    await expect(stock.issue({ business_id: 1, collected_at_issue: '0.00',
      lines: [{ variant_id: 18, quantity: 1 }] }, csrf)).rejects.toMatchObject({
      code: 'insufficient_stock', variantId: 18,
    });
  });

  it('refuses a reply that does not repeat the exact issue this client sent', async () => {
    const api = createWholesaleSalesAPI(harness({ issue: () =>
      json(issuedBody('168000.00', '1000.00', '167000.00', 3, '252000.00'), 201) }).fetcher);
    await expect(api.issue({ business_id: 1, collected_at_issue: '1000.00',
      lines: [{ variant_id: 18, quantity: 2 }] }, csrf)).rejects.toMatchObject({
      code: 'invalid_response', status: 201,
    });
  });
});

describe('the sales history transport of one business', () => {
  it('reads the exact page of one business and refuses a page of another one', async () => {
    const h = harness({ history: () => json(historyBody([saleSummary()])) });
    const page = await createWholesaleSalesAPI(h.fetcher).history({ business_id: 1, page: 1, page_size: 10 });
    expect(h.historyReads()[0].url).toBe('/api/wholesale/sales?business_id=1&page=1&page_size=10');
    expect(h.historyReads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    expect(page.sales[0]).toMatchObject({ number: 'VM-1-000002', balance: '232000.00', status: 'issued' });
    // A different page than the one asked for, or another business's sale, is not evidence.
    const otherPage = harness({ history: () => json(historyBody([saleSummary()], 1, 2)) });
    await expect(createWholesaleSalesAPI(otherPage.fetcher)
      .history({ business_id: 1, page: 1, page_size: 10 })).rejects.toMatchObject({ code: 'invalid_response' });
    const otherBusiness = harness({ history: () => json(historyBody([saleSummary({ business_id: 9 })])) });
    await expect(createWholesaleSalesAPI(otherBusiness.fetcher)
      .history({ business_id: 1, page: 1, page_size: 10 })).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

describe('the collection transport of one sale', () => {
  it('sends exactly the amount and the method, and admits only the payment it asked for', async () => {
    let sent = '';
    const h = harness({ collect: (id, body) => { sent = body;
      return json(JSON.stringify(paymentBody(Number(id), { amount: '4000.00', method: 'transfer' })), 201); } });
    const payment = await createWholesaleSalesAPI(h.fetcher)
      .collect(2, { amount: '4000.00', method: 'transfer' }, csrf);
    expect(h.posts()[0].url).toBe('/api/wholesale/sales/2/collections');
    expect(h.posts()[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    const body = JSON.parse(sent);
    expect(Object.keys(body).sort()).toEqual(['amount', 'method']);
    expect(body).toEqual({ amount: '4000.00', method: 'transfer' });
    // The moment is the database's, the account the session's and the sale the path: none travels.
    expect(sent).not.toMatch(/sale_id|collected_at|account|date/);
    expect(payment).toMatchObject({ sale_id: 2, amount: '4000.00', method: 'transfer' });
    // A payment of another sale or another amount is not the payment this client asked for.
    const mismatched = harness({ collect: () => json(JSON.stringify(paymentBody(2, { amount: '5000.00' })), 201) });
    await expect(createWholesaleSalesAPI(mismatched.fetcher)
      .collect(2, { amount: '4000.00', method: 'cash' }, csrf))
      .rejects.toMatchObject({ code: 'invalid_response', status: 201 });
  });

  it('refuses card before sending anything and refuses a card payment in the reply', async () => {
    let calls = 0;
    const fetcher = vi.fn<typeof fetch>(async () => { calls += 1;
      return json(JSON.stringify(paymentBody(2, { amount: '4000.00', method: 'card' })), 201); });
    const api = createWholesaleSalesAPI(fetcher);
    await expect(api.collect(2, { amount: '4000.00', method: 'card' as never }, csrf))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(calls).toBe(0);
    const h = harness({ collect: () => json(JSON.stringify(paymentBody(2, { amount: '4000.00', method: 'card' })), 201) });
    await expect(createWholesaleSalesAPI(h.fetcher)
      .collect(2, { amount: '4000.00', method: 'cash' }, csrf))
      .rejects.toMatchObject({ code: 'invalid_response', status: 201 });
  });

  it('reports exceeds_balance with the sale and the balance it names', async () => {
    const api = createWholesaleSalesAPI(harness({ collect: () =>
      json('{"error":"exceeds_balance","sale_id":2,"balance":"6000.00"}', 400) }).fetcher);
    await expect(api.collect(2, { amount: '7000.00', method: 'cash' }, csrf)).rejects.toMatchObject({
      name: 'WholesaleHistoryAPIError', code: 'exceeds_balance', status: 400, saleId: 2, balance: '6000.00',
    } satisfies Partial<WholesaleHistoryAPIError>);
    const cancelled = createWholesaleSalesAPI(harness({ collect: () =>
      json('{"error":"sale_cancelled","sale_id":2}', 409) }).fetcher);
    await expect(cancelled.collect(2, { amount: '1.00', method: 'cash' }, csrf))
      .rejects.toMatchObject({ code: 'sale_cancelled', status: 409, saleId: 2, balance: null });
  });
});

describe('the cancellation transport of one sale', () => {
  it('sends the motive trimmed and admits only the cancelled document of that sale', async () => {
    let sent = '';
    const h = harness({ cancel: (_id, body) => { sent = body;
      return json(JSON.stringify(saleDocument({ status: 'cancelled', cancelled_at: at,
        cancellation_motive: 'error de carga' })), 200); } });
    const sale = await createWholesaleSalesAPI(h.fetcher).cancel(2, '  error de carga  ', csrf);
    expect(h.posts()[0].url).toBe('/api/wholesale/sales/2/cancellation');
    expect(h.posts()[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(sent)).toEqual({ motive: 'error de carga' });
    expect(sale).toMatchObject({ status: 'cancelled', cancellation_motive: 'error de carga' });
    // An answer that is still issued, or cancelled with another motive, is not this cancellation.
    const stillIssued = harness({ cancel: () => json(JSON.stringify(saleDocument()), 200) });
    await expect(createWholesaleSalesAPI(stillIssued.fetcher).cancel(2, 'error de carga', csrf))
      .rejects.toMatchObject({ code: 'invalid_response', status: 200 });
  });

  it('reports sale_has_collections with the sale it names, and writes nothing else', async () => {
    const api = createWholesaleSalesAPI(harness({ cancel: () =>
      json('{"error":"sale_has_collections","sale_id":2}', 409) }).fetcher);
    await expect(api.cancel(2, 'error de carga', csrf)).rejects.toMatchObject({
      name: 'WholesaleHistoryAPIError', code: 'sale_has_collections', status: 409, saleId: 2,
    } satisfies Partial<WholesaleHistoryAPIError>);
    // A motive the contract refuses never reaches the wire.
    const nothing = harness();
    await expect(createWholesaleSalesAPI(nothing.fetcher).cancel(2, '   ', csrf))
      .rejects.toMatchObject({ code: 'invalid_request' });
    expect(nothing.posts()).toHaveLength(0);
  });
});
