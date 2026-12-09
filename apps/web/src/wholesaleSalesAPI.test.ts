import { describe, expect, it, vi } from 'vitest';
import { createWholesaleSalesAPI, WholesaleSalesAPIError } from './wholesaleSalesAPI';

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

function harness(options: {
  prices?: (url: string) => Response;
  inventory?: (url: string) => Response;
  issue?: (body: string) => Response;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/catalog/wholesale-prices?')) {
      return options.prices?.(url) ?? json(pricesPage([wholesaleRow(9, '84000.00')]));
    }
    if (url.startsWith('/api/inventory?')) {
      return options.inventory?.(url) ?? json(inventoryPage([stockItem()]));
    }
    if (url === '/api/wholesale/sales' && (init.method ?? 'GET') === 'POST') {
      return options.issue?.(String(init.body)) ?? json(issuedBody('168000.00', '1000.00', '167000.00', 2, '168000.00'), 201);
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls, posts: () => calls.filter(call => call.init.method === 'POST') };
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
