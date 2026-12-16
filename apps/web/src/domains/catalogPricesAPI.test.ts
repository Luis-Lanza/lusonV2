import { describe, expect, it, vi } from 'vitest';
import { CatalogPricesAPIError, createCatalogPricesAPI } from './catalogPricesAPI';
import type { CatalogPriceInput, CatalogPricesQuery, WholesalePriceInput, WholesalePricesQuery } from './catalogPricesModel';

const csrf = 'c'.repeat(43);
const query: CatalogPricesQuery = { kind: 'battery', search: 'NS40ZL', brand: 'CAR', capacity: '35', page: 1, page_size: 10 };
const productQuery: CatalogPricesQuery = { kind: 'other', search: 'Agua', brand: '', capacity: '', page: 1, page_size: 10 };
const draft = (): CatalogPriceInput => ({
  catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3],
});
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const mockFetch = () => vi.fn<typeof fetch>();

const pageBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
  rows: [{ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarities: ['L', 'R'],
    cells: ['B5', 'C5', 'D5'],
    prices: [{ branch_location_id: 2, min_price: '85000.00', suggested_price: '96000.00',
      updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1, updated_by_display_name: 'Almacén' }] }],
  page: 1, page_size: 10, total: 95, ...overrides,
});
// The product page of the same contract: the same envelope and the same pairs.
const productPageBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
  rows: [{ kind: 'other', catalog_entry_id: 11, name: 'Agua acidulada', detail: 'volumen en L: 5 L',
    prices: [{ branch_location_id: 2, min_price: '1500.00', suggested_price: '1800.00',
      updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1, updated_by_display_name: 'Almacén' }] }],
  page: 1, page_size: 10, total: 4, ...overrides,
});
const resultBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  catalog_entry_id: 1, written: 2, branch_ids: [2, 3], min_price: '85000.00', suggested_price: '96000.00',
  ...overrides,
});

describe('catalog prices read transport', () => {
  it('reads one matrix page with the exact query and the session cookie', async () => {
    const fetch = mockFetch().mockResolvedValue(json(pageBody()));
    const page = await createCatalogPricesAPI(fetch).list(query);
    expect(page.total).toBe(95);
    const row = page.rows[0];
    expect(row.kind).toBe('battery');
    expect(row.kind === 'battery' && row.polarities).toEqual(['L', 'R']);
    expect(row.prices[0].min_price).toBe('85000.00');
    expect(fetch.mock.calls[0]).toEqual([
      '/api/catalog/prices?kind=battery&search=NS40ZL&brand=CAR&capacity=35&page=1&page_size=10',
      { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: undefined },
    ]);
  });

  it('reads the product page with only the search, and decodes its own row shape', async () => {
    const fetch = mockFetch().mockResolvedValue(json(productPageBody()));
    const page = await createCatalogPricesAPI(fetch).list(productQuery);
    expect(page.total).toBe(4);
    expect(page.rows[0]).toMatchObject({ kind: 'other', catalog_entry_id: 11, name: 'Agua acidulada', detail: 'volumen en L: 5 L' });
    expect(page.rows[0].prices[0].suggested_price).toBe('1800.00');
    expect(fetch.mock.calls[0][0]).toBe('/api/catalog/prices?kind=other&search=Agua&page=1&page_size=10');
  });

  it('leaves out the filters the operator left blank and always sends kind, page and size', async () => {
    const fetch = mockFetch().mockResolvedValue(json(pageBody()));
    await createCatalogPricesAPI(fetch).list({ ...query, search: '', brand: '', capacity: '' });
    expect(fetch.mock.calls[0][0]).toBe('/api/catalog/prices?kind=battery&page=1&page_size=10');
  });

  it('reads a page of up to 100 with the exact query', async () => {
    const fetch = mockFetch().mockResolvedValue(json(pageBody({ page: 2, page_size: 100, total: 250 })));
    const page = await createCatalogPricesAPI(fetch).list({ ...query, page: 2, page_size: 100 });
    expect(page.page_size).toBe(100);
    expect(fetch.mock.calls[0][0])
      .toBe('/api/catalog/prices?kind=battery&search=NS40ZL&brand=CAR&capacity=35&page=2&page_size=100');
  });

  it('forwards the abort signal of the read', async () => {
    const controller = new AbortController();
    const fetch = mockFetch().mockResolvedValue(json(pageBody()));
    await createCatalogPricesAPI(fetch).list(query, controller.signal);
    expect(fetch.mock.calls[0][1]?.signal).toBe(controller.signal);
  });

  it.each([[400, 'invalid_request'], [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not_found'], [503, 'service_unavailable']])(
    'reports the admitted %s %s with its status', async (status, code) => {
      const fetch = mockFetch().mockResolvedValue(json(`{"error":"${code}"}`, status));
      const failure = await createCatalogPricesAPI(fetch).list(query).catch(error => error);
      expect(failure).toBeInstanceOf(CatalogPricesAPIError);
      expect(failure).toMatchObject({ code, status });
    });

  it.each([
    ['a text/html body', new Response(pageBody(), { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ['a page that reports another size', json(pageBody({ page_size: 25 }))],
    ['an uninterpretable error code', json('{"error":"unauthenticated"}', 400)],
    ['the battery-shaped envelope of the previous contract', json(pageBody({ rows: undefined, batteries: [] }))],
    ['a product row on the battery page read', json(pageBody({ rows: [{ kind: 'other', catalog_entry_id: 1,
      name: 'Agua acidulada', detail: 'volumen en L: 5 L', prices: [] }] }))],
  ])('refuses to interpret %s', async (_, reply) => {
    const fetch = mockFetch().mockResolvedValue(reply);
    await expect(createCatalogPricesAPI(fetch).list(query)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('fails closed on an inadmissible query without any call', async () => {
    const fetch = mockFetch();
    await expect(createCatalogPricesAPI(fetch).list({ ...query, page_size: 15 }))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    await expect(createCatalogPricesAPI(fetch).list({ ...query, page_size: 101 }))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    await expect(createCatalogPricesAPI(fetch).list({ ...query, search: 'x'.repeat(129) }))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    // One page is one kind, and the battery filters are refused with the product kind.
    await expect(createCatalogPricesAPI(fetch).list({ ...query, kind: 'all' } as never))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    await expect(createCatalogPricesAPI(fetch).list({ ...query, kind: 'other' }))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('distinguishes a lost connection from an aborted read', async () => {
    const network = mockFetch().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(createCatalogPricesAPI(network).list(query)).rejects.toMatchObject({ code: 'network', status: null });
    const controller = new AbortController();
    controller.abort();
    const aborted = mockFetch().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(createCatalogPricesAPI(aborted).list(query, controller.signal))
      .rejects.toMatchObject({ code: 'aborted', status: null });
  });
});

describe('catalog prices write transport', () => {
  it('puts the exact block payload to the frozen path with the session CSRF header', async () => {
    const fetch = mockFetch().mockResolvedValue(json(resultBody()));
    const result = await createCatalogPricesAPI(fetch).apply(draft(), csrf);
    expect(result).toMatchObject({ catalog_entry_id: 1, written: 2, branch_ids: [2, 3], min_price: '85000.00' });
    expect(Object.keys(result).sort())
      .toEqual(['branch_ids', 'catalog_entry_id', 'min_price', 'suggested_price', 'written']);
    expect(fetch.mock.calls[0]).toEqual(['/api/catalog/prices', {
      method: 'PUT', credentials: 'same-origin', cache: 'no-store', signal: undefined,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: '{"catalog_entry_id":1,"min_price":"85000","suggested_price":"96000","branch_ids":[2,3]}',
    }]);
  });

  it('captures the exact payload before awaiting and sends the abort signal', async () => {
    let resolve!: (value: Response) => void;
    const fetch = mockFetch().mockReturnValue(new Promise<Response>(yes => { resolve = yes; }));
    const input = draft() as { catalog_entry_id: number; min_price: string; suggested_price: string;
      branch_ids: number[] };
    const controller = new AbortController();
    const job = createCatalogPricesAPI(fetch).apply(input, csrf, controller.signal);
    input.min_price = '1';
    input.branch_ids.pop();
    resolve(json(resultBody()));
    await job;
    expect(fetch.mock.calls[0][1]?.signal).toBe(controller.signal);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3],
    });
  });

  it.each([[400, 'invalid_request'], [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not_found'], [503, 'service_unavailable']])(
    'reports the admitted %s %s with its status', async (status, code) => {
      const fetch = mockFetch().mockResolvedValue(json(`{"error":"${code}"}`, status));
      await expect(createCatalogPricesAPI(fetch).apply(draft(), csrf)).rejects.toMatchObject({ code, status, branchId: null });
    });

  it('carries the id of a retired branch so the caller can name it', async () => {
    const fetch = mockFetch().mockResolvedValue(json('{"error":"retired_branch","branch_id":4}', 400));
    await expect(createCatalogPricesAPI(fetch).apply(draft(), csrf))
      .rejects.toMatchObject({ code: 'retired_branch', status: 400, branchId: 4 });
  });

  it.each([
    ['a text/html body', new Response(resultBody(), { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ['another battery', json(resultBody({ catalog_entry_id: 2 }))],
    ['the variant-shaped echo of the previous contract', json(resultBody({ variant_id: 1 }))],
    ['a warranty term the contract no longer carries', json(resultBody({ warranty_months: 6 }))],
    ['another branch set', json(resultBody({ branch_ids: [2, 4] }))],
    ['another written count', json(resultBody({ written: 1 }))],
    ['another minimum', json(resultBody({ min_price: '86000.00' }))],
    ['an unadmitted success status', json(resultBody(), 201)],
    ['an uninterpretable error code', json('{"error":"forbidden"}', 409)],
  ])('refuses to interpret %s', async (_, reply) => {
    const fetch = mockFetch().mockResolvedValue(reply);
    await expect(createCatalogPricesAPI(fetch).apply(draft(), csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it.each([
    ['a suggested price below the minimum', { ...draft(), suggested_price: '80000' }, csrf],
    ['no branch', { ...draft(), branch_ids: [] }, csrf],
    ['a minimum with three decimals', { ...draft(), min_price: '85000.123' }, csrf],
    ['an invalid battery id', { ...draft(), catalog_entry_id: 0 }, csrf],
    ['a missing CSRF token', draft(), ''],
    ['a CSRF token with forbidden characters', draft(), 'not a token'],
  ])('fails closed on %s without any network call', async (_, input, token) => {
    const fetch = mockFetch();
    await expect(createCatalogPricesAPI(fetch).apply(input as CatalogPriceInput, token as string))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('distinguishes a lost connection from an aborted write', async () => {
    const network = mockFetch().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(createCatalogPricesAPI(network).apply(draft(), csrf)).rejects.toMatchObject({ code: 'network', status: null });
    const controller = new AbortController();
    controller.abort();
    const aborted = mockFetch().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(createCatalogPricesAPI(aborted).apply(draft(), csrf, controller.signal))
      .rejects.toMatchObject({ code: 'aborted', status: null });
  });
});

describe('wholesale price transport', () => {
  const wholesaleQuery: WholesalePricesQuery = { search: '', brand: '', capacity: '', page: 1, page_size: 10 };
  const wholesalePageBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    rows: [{ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
      polarities: ['L', 'R'], cells: ['B5'],
      wholesale_price: { price: '84000.00', updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1,
        updated_by_display_name: 'Almacén' } }],
    page: 1, page_size: 10, total: 95, ...overrides,
  });
  const wholesaleResultBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    catalog_entry_id: 1, price: '84000.00', ...overrides,
  });
  const input = (): WholesalePriceInput => ({ catalog_entry_id: 1, price: '84000' });

  it('reads the wholesale collection with its own path and the session cookie', async () => {
    const fetch = mockFetch().mockResolvedValue(json(wholesalePageBody()));
    const page = await createCatalogPricesAPI(fetch).wholesale(wholesaleQuery);
    expect(page.total).toBe(95);
    expect(page.rows[0].wholesale_price?.price).toBe('84000.00');
    expect(fetch.mock.calls[0]).toEqual(['/api/catalog/wholesale-prices?page=1&page_size=10',
      { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: undefined }]);
  });

  it('reads and writes the wholesale amount on its own route, never on the branch matrix', async () => {
    const fetch = mockFetch()
      .mockResolvedValueOnce(json(wholesalePageBody()))
      .mockResolvedValueOnce(json(wholesaleResultBody()));
    const api = createCatalogPricesAPI(fetch);
    await api.wholesale({ ...wholesaleQuery, search: 'NS40', brand: 'CAR', capacity: '35' });
    await api.setWholesale(input(), csrf);
    expect(fetch.mock.calls.map(call => call[0]))
      .toEqual(['/api/catalog/wholesale-prices?search=NS40&brand=CAR&capacity=35&page=1&page_size=10',
        '/api/catalog/wholesale-prices']);
  });

  it('reads an extended wholesale page of up to 100', async () => {
    const fetch = mockFetch().mockResolvedValue(json(wholesalePageBody({ page: 2, page_size: 100, total: 250 })));
    const page = await createCatalogPricesAPI(fetch).wholesale({ ...wholesaleQuery, page: 2, page_size: 100 });
    expect(page.page_size).toBe(100);
    expect(fetch.mock.calls[0][0]).toBe('/api/catalog/wholesale-prices?page=2&page_size=100');
  });

  it('puts the exact write with the session CSRF header', async () => {
    const fetch = mockFetch().mockResolvedValue(json(wholesaleResultBody()));
    const result = await createCatalogPricesAPI(fetch).setWholesale(input(), csrf);
    expect(result).toEqual({ catalog_entry_id: 1, price: '84000.00' });
    expect(fetch.mock.calls[0]).toEqual(['/api/catalog/wholesale-prices', {
      method: 'PUT', credentials: 'same-origin', cache: 'no-store', signal: undefined,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: '{"catalog_entry_id":1,"price":"84000"}',
    }]);
  });

  it.each([[400, 'invalid_request'], [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not_found'], [503, 'service_unavailable']])(
    'reports the admitted %s %s of the write with its status', async (status, code) => {
      const fetch = mockFetch().mockResolvedValue(json(`{"error":"${code}"}`, status));
      await expect(createCatalogPricesAPI(fetch).setWholesale(input(), csrf))
        .rejects.toMatchObject({ code, status, branchId: null });
    });

  it.each([
    ['a text/html body', new Response(wholesaleResultBody(), { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ['another battery', json(wholesaleResultBody({ catalog_entry_id: 2 }))],
    ['another amount', json(wholesaleResultBody({ price: '85000.00' }))],
    ['the branch reply shape', json(resultBody())],
    ['an unadmitted success status', json(wholesaleResultBody(), 201)],
  ])('refuses to interpret %s', async (_, reply) => {
    const fetch = mockFetch().mockResolvedValue(reply);
    await expect(createCatalogPricesAPI(fetch).setWholesale(input(), csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('refuses a page that does not answer the exact query', async () => {
    const fetch = mockFetch().mockResolvedValue(json(wholesalePageBody({ page: 2 })));
    await expect(createCatalogPricesAPI(fetch).wholesale(wholesaleQuery))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it.each([
    ['a zero amount', { catalog_entry_id: 1, price: '0' }],
    ['an amount with three decimals', { catalog_entry_id: 1, price: '84000.123' }],
    ['a branch list riding along', { catalog_entry_id: 1, price: '84000', branch_ids: [2] }],
    ['an invalid battery', { catalog_entry_id: 0, price: '84000' }],
  ])('fails closed on %s without any network call', async (_, payload) => {
    const fetch = mockFetch();
    await expect(createCatalogPricesAPI(fetch).setWholesale(payload as unknown as WholesalePriceInput, csrf))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed on a missing CSRF token without any network call', async () => {
    const fetch = mockFetch();
    await expect(createCatalogPricesAPI(fetch).setWholesale(input(), ''))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed on an inadmissible wholesale query without any call', async () => {
    const fetch = mockFetch();
    await expect(createCatalogPricesAPI(fetch).wholesale({ ...wholesaleQuery, page_size: 15 } as never))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    await expect(createCatalogPricesAPI(fetch).wholesale({ ...wholesaleQuery, page_size: 101 } as never))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });
});
