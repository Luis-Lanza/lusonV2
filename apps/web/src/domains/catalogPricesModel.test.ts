import { describe, expect, it } from 'vitest';
import {
  branchTag, canonicalWholesalePriceInput, catalogAmountCents, catalogAmountEntry, catalogKindColumns, catalogKindLabels,
  catalogKinds, catalogPriceAmountMessage, catalogPriceBatteryMessage, catalogPriceBranchMessage,
  catalogPriceDestinationMessage, catalogPriceOrderMessage, catalogPriceWholesaleMessage,
  catalogPricesDefaultPageSize, catalogPricesPageSizes, catalogPricesPath,
  formatCatalogMoney, matchesCatalogPriceInput, matchesWholesalePriceInput, parseCatalogPriceResult, parseCatalogPrices,
  parseCatalogPricesError, parseCatalogPricesWriteError, parseWholesalePriceResult, parseWholesalePrices,
  parseWholesalePricesError, polaritiesLabel, sharedPriceLabel, validCatalogPricesQuery, validWholesalePricesQuery,
  validateCatalogDestinations, validateCatalogPriceDraft, wholesaleFailureMessage, wholesalePricesPath,
  type CatalogPriceInput, type WholesalePriceInput,
} from './catalogPricesModel';

const branch = (id: number, name: string) => ({ id, name });
const price = (overrides: Record<string, unknown> = {}) => ({
  branch_location_id: 2, min_price: '85000.00', suggested_price: '96000.00',
  updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1, updated_by_display_name: 'Almacén', ...overrides,
});
// One row per catalogue entry: the price belongs to the entry, so a battery carries
// both of its polarities in one row and a product carries none.
const battery = (overrides: Record<string, unknown> = {}) => ({
  kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarities: ['L', 'R'],
  cells: ['B5', 'C5', 'D5'], prices: [price()], ...overrides,
});
// A product row is the identity the rest of the application already publishes: the
// free name and the summary of its typed fields, and no battery attribute at all.
const product = (overrides: Record<string, unknown> = {}) => ({
  kind: 'other', catalog_entry_id: 2, name: 'Agua acidulada', detail: 'volumen en L: 5 L', prices: [price()],
  ...overrides,
});
const page = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  branches: [branch(2, 'Sucursal A'), branch(3, 'Sucursal B')],
  rows: [battery()], page: 1, page_size: 10, total: 95, ...overrides,
});

describe('catalog prices read path', () => {
  it('sends the kind of the page and omits the filters the operator left blank', () => {
    const query = { kind: 'battery', search: '', brand: '', capacity: '', page: 1, page_size: 10 } as const;
    expect(catalogPricesPath(query)).toBe('/api/catalog/prices?kind=battery&page=1&page_size=10');
    expect(catalogPricesPath({ ...query, brand: 'CAR' }))
      .toBe('/api/catalog/prices?kind=battery&brand=CAR&page=1&page_size=10');
    expect(catalogPricesPath({ ...query, search: 'NS40ZL', brand: 'CAR', capacity: '35', page: 2, page_size: 25 }))
      .toBe('/api/catalog/prices?kind=battery&search=NS40ZL&brand=CAR&capacity=35&page=2&page_size=25');
  });

  it('sends only the search on a product page, because brand and capacity are battery filters', () => {
    expect(catalogPricesPath({ kind: 'other', search: 'Agua', brand: '', capacity: '', page: 1, page_size: 10 }))
      .toBe('/api/catalog/prices?kind=other&search=Agua&page=1&page_size=10');
    expect(catalogPricesPath({ kind: 'other', search: '', brand: '', capacity: '', page: 1, page_size: 10 }))
      .toBe('/api/catalog/prices?kind=other&page=1&page_size=10');
  });

  it('never sends a polarity filter, because a price no longer depends on one', () => {
    const path = catalogPricesPath({ kind: 'battery', search: '', brand: 'CAR', capacity: '35', page: 1, page_size: 10 });
    expect(path).not.toContain('polarity');
  });

  it.each([
    ['a page below one', { page: 0, page_size: 10 }],
    ['a page above the limit', { page: 1_000_001, page_size: 10 }],
    ['a page size outside the matrix', { page: 1, page_size: 15 }],
    ['a fractional page', { page: 1.5, page_size: 10 }],
    ['an oversized search', { search: 'x'.repeat(129) }],
    ['a search with NUL', { search: 'a\0b' }],
    ['a capacity that is not a decimal', { capacity: '35 Ah' }],
    ['a brand with NUL', { brand: 'C\0R' }],
    // One page is one kind: `all` is refused instead of merging two orderings, and a
    // battery filter named with the product kind is refused instead of ignored.
    ['the all kind', { kind: 'all' }],
    ['a missing kind', { kind: undefined }],
    ['a brand filter on the product kind', { kind: 'other', brand: 'CAR' }],
    ['a capacity filter on the product kind', { kind: 'other', capacity: '35' }],
  ])('refuses %s', (_, overrides) => {
    expect(validCatalogPricesQuery({ kind: 'battery', search: '', brand: '', capacity: '', page: 1, page_size: 10, ...overrides } as never))
      .toBe(false);
  });

  it('admits the contract query of both kinds', () => {
    expect(validCatalogPricesQuery({ kind: 'battery', search: 'NS40ZL', brand: 'CAR', capacity: '35', page: 1, page_size: 10 })).toBe(true);
    expect(validCatalogPricesQuery({ kind: 'battery', search: '', brand: '', capacity: '', page: 1, page_size: 50 })).toBe(true);
    expect(validCatalogPricesQuery({ kind: 'other', search: 'Agua acidulada', brand: '', capacity: '', page: 1, page_size: 25 })).toBe(true);
  });

  it('extends the page sizes up to 100 while keeping 10, 25 and 50 and the default of 10', () => {
    expect(catalogPricesPageSizes).toEqual([10, 25, 50, 100]);
    expect(catalogPricesDefaultPageSize).toBe(10);
    expect(validCatalogPricesQuery({ kind: 'battery', search: '', brand: '', capacity: '', page: 2, page_size: 100 })).toBe(true);
    expect(catalogPricesPath({ kind: 'battery', search: '', brand: '', capacity: '', page: 2, page_size: 100 }))
      .toBe('/api/catalog/prices?kind=battery&page=2&page_size=100');
  });

  it.each([101, 51, 15])('refuses the page size %s beyond the admitted options', page_size => {
    expect(validCatalogPricesQuery({ kind: 'battery', search: '', brand: '', capacity: '', page: 1, page_size } as never))
      .toBe(false);
  });
});

describe('catalog prices read mapping', () => {
  it('maps one row per battery with both of its polarities and every branch chip', () => {
    const parsed = parseCatalogPrices(page());
    expect(parsed.page).toBe(1);
    expect(parsed.total).toBe(95);
    expect(parsed.branches.map(b => b.name)).toEqual(['Sucursal A', 'Sucursal B']);
    const row = parsed.rows[0];
    expect(row.kind).toBe('battery');
    expect(row).toMatchObject({ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35' });
    expect(row.kind === 'battery' && row.polarities).toEqual(['L', 'R']);
    expect(row.kind === 'battery' && row.cells).toEqual(['B5', 'C5', 'D5']);
    expect(row.prices[0].min_price).toBe('85000.00');
    expect(row.prices[0].suggested_price).toBe('96000.00');
    expect(typeof row.prices[0].min_price).toBe('string');
    expect(row).not.toHaveProperty('variant_id');
    expect(row).not.toHaveProperty('warranty_months');
    expect(row).not.toHaveProperty('name');
  });

  it('maps a product row with its published name and detail and no battery attribute', () => {
    const parsed = parseCatalogPrices(page({ rows: [product()] }));
    const row = parsed.rows[0];
    expect(row).toMatchObject({
      kind: 'other', catalog_entry_id: 2, name: 'Agua acidulada', detail: 'volumen en L: 5 L',
    });
    // The pairs are the same shape for both kinds: that is what "igual que en las baterías" means.
    expect(row.prices[0]).toMatchObject({ branch_location_id: 2, min_price: '85000.00', suggested_price: '96000.00' });
    expect(row.prices[0].updated_by_display_name).toBe('Almacén');
    expect(row).not.toHaveProperty('brand');
    expect(row).not.toHaveProperty('capacity_ah');
    expect(row).not.toHaveProperty('polarities');
    expect(row).not.toHaveProperty('cells');
  });

  it('admits a battery with a single polarity, listed once', () => {
    const parsed = parseCatalogPrices(page({ rows: [battery({ polarities: ['R'] })] }));
    const row = parsed.rows[0];
    expect(row.kind === 'battery' && row.polarities).toEqual(['R']);
  });

  it('admits a battery with no price in any branch, and a product with none either', () => {
    const batteries = parseCatalogPrices(page({ rows: [battery({ prices: [], cells: [] })] }));
    expect(batteries.rows[0].prices).toEqual([]);
    expect(batteries.rows[0].kind === 'battery' && batteries.rows[0].cells).toEqual([]);
    const products = parseCatalogPrices(page({ rows: [product({ prices: [] })] }));
    expect(products.rows[0].prices).toEqual([]);
  });

  it('admits a persisted writer whose account has no display name', () => {
    // The preview database holds writers without a display name: the row they wrote
    // is still evidence about the catalogue and must render.
    const parsed = parseCatalogPrices(page({
      branches: Array.from({ length: 5 }, (_, index) => branch(index + 2, `Sucursal ${index + 1}`)),
      rows: [battery({ prices: [
        price({ branch_location_id: 2, updated_by_display_name: '' }),
        price({ branch_location_id: 3, updated_by_display_name: '', updated_at: '2026-11-04T23:14:07.123456Z' }),
      ] })],
    }));
    expect(parsed.branches).toHaveLength(5);
    expect(parsed.rows[0].prices.map(entry => entry.updated_by_display_name)).toEqual(['', '']);
    expect(parsed.rows[0].prices[1].updated_at).toBe('2026-11-04T23:14:07.123456Z');
  });

  it('admits a JSON number capacity, which the inventory read already serves', () => {
    const wide = parseCatalogPrices(page({ rows: [battery({ capacity_ah: 54 })] }));
    expect(wide.rows[0].kind === 'battery' && wide.rows[0].capacity_ah).toBe('54');
    const half = parseCatalogPrices(page({ rows: [battery({ capacity_ah: 6.5 })] }));
    expect(half.rows[0].kind === 'battery' && half.rows[0].capacity_ah).toBe('6.5');
  });

  it.each([
    ['an unknown top-level key', page({ extra: 1 })],
    ['the battery-shaped envelope key of the previous contract', page({ rows: undefined, batteries: [battery()] })],
    ['the battery-shaped total of the previous contract', page({ total: undefined, total_batteries: 95 })],
    ['an unknown row key', page({ rows: [battery({ existing: 3 })] })],
    ['the variant-shaped row of the previous contract', page({ rows: [battery({ variant_id: 1, polarity: 'L' })] })],
    ['an unknown price key', page({ rows: [battery({ prices: [price({ note: 'x' })] })] })],
    // The union is discriminated, so a row of one kind never carries a field of the other.
    ['a battery row that carries a name', page({ rows: [battery({ name: 'Agua acidulada' })] })],
    ['a battery row that carries a detail', page({ rows: [battery({ detail: 'volumen en L: 5 L' })] })],
    ['a product row that carries a brand', page({ rows: [product({ brand: 'CAR' })] })],
    ['a product row that carries a model', page({ rows: [product({ model: 'NS40ZL' })] })],
    ['a product row that carries a capacity', page({ rows: [product({ capacity_ah: '35' })] })],
    ['a product row that carries a null capacity', page({ rows: [product({ capacity_ah: null })] })],
    ['a product row that carries polarities', page({ rows: [product({ polarities: ['L'] })] })],
    ['a product row that carries cells', page({ rows: [product({ cells: [] })] })],
    ['an unknown kind', page({ rows: [{ catalog_entry_id: 9, name: 'Agua acidulada', detail: 'volumen en L: 5 L', prices: [], kind: 'all' }] })],
    ['a row without a kind', page({ rows: [{ catalog_entry_id: 9, name: 'Agua acidulada', detail: 'volumen en L: 5 L', prices: [] }] })],
    ['a row whose kind is not a string', page({ rows: [{ ...product(), kind: 3 }] })],
    ['a product row without a name', page({ rows: [product({ name: '' })] })],
    ['a product row without a detail', page({ rows: [product({ detail: '' })] })],
    ['a product detail with NUL', page({ rows: [product({ detail: 'volumen\0 5 L' })] })],
    ['a page size outside the matrix', page({ page_size: 15 })],
    ['a page size beyond the extended matrix', page({ page_size: 101 })],
    ['more rows than the announced page', page({ page_size: 10, rows: Array.from({ length: 11 }, (_, index) => battery({ catalog_entry_id: index + 1 })), total: 95 })],
    ['a page past the announced total', page({ page: 2, rows: [battery({ catalog_entry_id: 95 })], total: 1 })],
    ['an empty polarity list', page({ rows: [battery({ polarities: [] })] })],
    ['a polarity list that is not an array', page({ rows: [battery({ polarities: 'L' })] })],
    ['a polarity that is not L or R', page({ rows: [battery({ polarities: ['L', 'X'] })] })],
    ['the same polarity twice', page({ rows: [battery({ polarities: ['L', 'L'] })] })],
    ['a third polarity', page({ rows: [battery({ polarities: ['L', 'R', 'L'] })] })],
    ['a capacity that is not canonical', page({ rows: [battery({ capacity_ah: '035' })] })],
    ['a zero capacity', page({ rows: [battery({ capacity_ah: '0' })] })],
    ['a duplicated battery', page({ rows: [battery(), battery()] })],
    ['a duplicated entry across the two kinds', page({ rows: [battery({ catalog_entry_id: 2 }), product()] })],
    ['a duplicated branch', page({ branches: [branch(2, 'Sucursal A'), branch(2, 'Sucursal A')] })],
    ['a duplicated price for the same branch', page({ rows: [battery({ prices: [price(), price()] })] })],
    ['a price for a branch outside the matrix', page({ rows: [battery({ prices: [price({ branch_location_id: 9 })] })] })],
    ['money with one decimal', page({ rows: [battery({ prices: [price({ min_price: '85000.0' })] })] })],
    ['money with three decimals', page({ rows: [battery({ prices: [price({ min_price: '85000.000' })] })] })],
    ['negative money', page({ rows: [battery({ prices: [price({ min_price: '-1.00' })] })] })],
    ['a JSON number as money', page({ rows: [battery({ prices: [price({ min_price: 85000 })] })] })],
    ['a suggested price below the minimum', page({ rows: [battery({ prices: [price({ suggested_price: '80000.00' })] })] })],
    ['a duplicated JSON key', '{"branches":[],"branches":[{"id":2,"name":"Sucursal A"}],"rows":[],"page":1,"page_size":10,"total":0}'],
  ])('refuses %s', (_, body) => {
    expect(() => parseCatalogPrices(body)).toThrow();
  });

  it('admits a suggested price equal to the minimum', () => {
    const parsed = parseCatalogPrices(page({ rows: [battery({ prices: [price({ suggested_price: '85000.00' })] })] }));
    expect(parsed.rows[0].prices[0].suggested_price).toBe('85000.00');
  });

  it('admits an announced page of 100 rows', () => {
    const rows = Array.from({ length: 100 }, (_, index) => battery({ catalog_entry_id: index + 1, prices: [] }));
    const parsed = parseCatalogPrices(page({ rows, page_size: 100, total: 250 }));
    expect(parsed.page_size).toBe(100);
    expect(parsed.rows).toHaveLength(100);
  });
});

describe('catalog prices tabs', () => {
  it('offers the same two kinds the stock screens offer, in the same order', () => {
    expect(catalogKinds).toEqual(['battery', 'other']);
    expect(catalogKindLabels).toEqual({ battery: 'Baterías', other: 'Otros productos' });
    expect(catalogKindColumns).toEqual({ battery: 'Batería', other: 'Producto' });
  });
});

describe('catalog prices polarity wording', () => {
  it('names both polarities of the battery when the row covers two', () => {
    expect(polaritiesLabel(['L', 'R'])).toBe('Polaridades L y R');
    expect(sharedPriceLabel(['L', 'R'])).toBe('Un mismo precio para las polaridades L y R de esta batería.');
  });

  it('says it correctly when only one polarity exists', () => {
    expect(polaritiesLabel(['L'])).toBe('Polaridad L');
    expect(polaritiesLabel(['R'])).toBe('Polaridad R');
    expect(sharedPriceLabel(['R'])).toBe('Un mismo precio para la polaridad R de esta batería.');
  });
});

describe('catalog prices errors', () => {
  it.each([[400, 'invalid_request'], [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not_found'], [503, 'service_unavailable']])(
    'admits the house envelope %s %s', (status, code) => {
      expect(parseCatalogPricesError(`{"error":"${code}"}`, status)).toBe(code);
    });

  it.each([
    ['an unadmitted status', '{"error":"forbidden"}', 409],
    ['an unexpected code for the status', '{"error":"retry_conflict"}', 400],
    ['a message beside the code', '{"error":"forbidden","message":"no"}', 403],
    ['a non-JSON body', 'forbidden', 403],
  ])('refuses %s', (_, body, status) => {
    expect(() => parseCatalogPricesError(body, status)).toThrow();
  });
});

describe('catalog price write errors', () => {
  it('names the retired branch the server reports', () => {
    expect(parseCatalogPricesWriteError('{"error":"retired_branch","branch_id":4}', 400))
      .toEqual({ code: 'retired_branch', branch_id: 4 });
  });

  it('reads the plain house envelope for every other failure', () => {
    expect(parseCatalogPricesWriteError('{"error":"invalid_request"}', 400)).toEqual({ code: 'invalid_request', branch_id: null });
    expect(parseCatalogPricesWriteError('{"error":"forbidden"}', 403)).toEqual({ code: 'forbidden', branch_id: null });
    expect(parseCatalogPricesError('{"error":"retired_branch"}', 400)).toBe('retired_branch');
  });

  it.each([
    ['a retired branch without a body id', '{"error":"retired_branch"}', 400],
    ['a retired branch with a warehouse id', '{"error":"retired_branch","branch_id":1}', 400],
    ['an unadmitted status', '{"error":"retired_branch","branch_id":4}', 409],
  ])('falls back on %s', (_, body, status) => {
    if (status === 400) {
      expect(parseCatalogPricesWriteError(body, status)).toEqual({ code: 'retired_branch', branch_id: null });
      return;
    }
    expect(() => parseCatalogPricesWriteError(body, status)).toThrow();
  });
});

describe('catalog price amounts', () => {
  it('formats a persisted amount with bolivian grouping', () => {
    expect(formatCatalogMoney('85000.00')).toBe('$ 85.000');
    expect(formatCatalogMoney('96000.50')).toBe('$ 96.000,50');
    expect(formatCatalogMoney('1234567.05')).toBe('$ 1.234.567,05');
  });

  it('shows the entry field without the persisted trailing zeros', () => {
    expect(catalogAmountEntry('85000.00')).toBe('85000');
    expect(catalogAmountEntry('96000.50')).toBe('96000.5');
  });

  it('compares amounts as exact cents', () => {
    expect(catalogAmountCents('85000')).toBe(8500000n);
    expect(catalogAmountCents('85000.00')).toBe(8500000n);
    expect(() => catalogAmountCents('85000.000')).toThrow();
  });

  it('labels a branch with its own tag', () => {
    expect(branchTag('Sucursal A')).toBe('A');
    expect(branchTag('Sucursal Norte')).toBe('S');
  });
});

describe('catalog price draft validation', () => {
  const draft = (overrides: Record<string, unknown> = {}) => ({
    min_price: '85000', suggested_price: '96000', branch_ids: [3, 2], ...overrides,
  });

  it('produces the exact block payload of the battery with sorted, unique branches', () => {
    const validation = validateCatalogPriceDraft(1, draft());
    expect(validation).toEqual({ valid: true, input: {
      catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3],
    } });
  });

  it('produces the same payload for a product, whose write never carried a kind', () => {
    // The product tab writes with the unchanged body: entry, pair and branches.
    const validation = validateCatalogPriceDraft(2, draft());
    expect(validation).toEqual({ valid: true, input: {
      catalog_entry_id: 2, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3],
    } });
  });

  it('sends no product term, whatever the draft carried', () => {
    // The catalogue manages prices only: a draft that still holds a product term
    // fails closed instead of leaking it into the payload.
    expect(validateCatalogPriceDraft(1, draft({ warranty_months: 6 } as never)).valid).toBe(false);
    expect(validateCatalogPriceDraft(1, draft({ kind: 'other' } as never)).valid).toBe(false);
    const clean = validateCatalogPriceDraft(1, draft());
    expect(clean.valid && Object.keys(clean.input).sort())
      .toEqual(['branch_ids', 'catalog_entry_id', 'min_price', 'suggested_price']);
  });

  it.each([
    ['an empty minimum', { min_price: '' }],
    ['a zero minimum', { min_price: '0' }],
    ['a negative minimum', { min_price: '-85000' }],
    ['three decimals', { min_price: '85000.123' }],
    ['a non-numeric minimum', { min_price: 'ochenta' }],
    ['an empty suggested price', { suggested_price: '  ' }],
    ['a decimal comma', { suggested_price: '96000,5' }],
  ])('rejects %s', (_, overrides) => {
    expect(validateCatalogPriceDraft(1, draft(overrides))).toEqual({ valid: false, message: catalogPriceAmountMessage });
  });

  it('rejects a suggested price below the minimum, and admits equality', () => {
    expect(validateCatalogPriceDraft(1, draft({ suggested_price: '80000' })))
      .toEqual({ valid: false, message: catalogPriceOrderMessage });
    expect(validateCatalogPriceDraft(1, draft({ suggested_price: '85000.00' })).valid).toBe(true);
    expect(validateCatalogPriceDraft(1, draft({ min_price: '85000.00', suggested_price: '85000' })).valid).toBe(true);
  });

  it.each([
    ['no branch', []],
    ['a duplicated branch', [2, 2]],
    ['a zero branch', [0]],
    ['a fractional branch', [2.5]],
    ['the warehouse as a destination', [1]],
    ['too many branches', Array.from({ length: 65 }, (_, index) => index + 2)],
  ])('rejects %s', (_, branch_ids) => {
    expect(validateCatalogPriceDraft(1, draft({ branch_ids })))
      .toEqual({ valid: false, message: catalogPriceBranchMessage });
  });

  it.each([[0], [-1], [1.5], [Number.NaN], ['1']])('rejects the entry %s', catalog_entry_id => {
    expect(validateCatalogPriceDraft(catalog_entry_id as number, draft()))
      .toEqual({ valid: false, message: catalogPriceBatteryMessage });
  });
});

describe('catalog price write evidence', () => {
  const input: CatalogPriceInput = { catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3] };
  const response = (overrides: Record<string, unknown> = {}) => ({
    catalog_entry_id: 1, written: 2, branch_ids: [2, 3], min_price: '85000.00', suggested_price: '96000.00',
    ...overrides,
  });

  it('accepts a reply that repeats the exact payload', () => {
    expect(matchesCatalogPriceInput(input, response())).toBe(true);
  });

  it('refuses a variant-shaped reply of the previous contract', () => {
    expect(matchesCatalogPriceInput(input, { variant_id: 1, written: 2, branch_ids: [2, 3],
      min_price: '85000.00', suggested_price: '96000.00' } as never)).toBe(false);
  });

  it.each([
    ['another battery', response({ catalog_entry_id: 2 })],
    ['another branch set', response({ branch_ids: [2, 4] })],
    ['another written count', response({ written: 1 })],
    ['another minimum', response({ min_price: '86000.00' })],
    ['another suggested price', response({ suggested_price: '97000.00' })],
    ['a suggested price below the minimum', response({ suggested_price: '80000.00' })],
  ])('refuses a reply that reports %s', (_, reply) => {
    expect(matchesCatalogPriceInput(input, reply)).toBe(false);
  });
});

describe('catalog price reply parsing', () => {
  const reply = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    catalog_entry_id: 1, written: 2, branch_ids: [2, 3], min_price: '85000.00', suggested_price: '96000.00',
    ...overrides,
  });

  it('admits the exact contract reply with its persisted canonical amounts', () => {
    expect(parseCatalogPriceResult(reply())).toEqual({
      catalog_entry_id: 1, written: 2, branch_ids: [2, 3], min_price: '85000.00', suggested_price: '96000.00',
    });
  });

  it.each([
    ['a warranty term, which the contract no longer carries', reply({ warranty_months: 6 })],
    ['the variant-shaped id of the previous contract', reply({ variant_id: 1 })],
    ['an unknown key', reply({ note: 'x' })],
    ['money with three decimals', reply({ min_price: '85000.000' })],
    ['a suggested price below the minimum', reply({ suggested_price: '80000.00' })],
  ])('refuses %s', (_, body) => {
    expect(() => parseCatalogPriceResult(body)).toThrow();
  });
});

describe('wholesale price read path', () => {
  const query = { search: '', brand: '', capacity: '', page: 1, page_size: 10 } as const;

  it('reads its own collection, and names no kind, no polarity and no branch', () => {
    expect(wholesalePricesPath(query)).toBe('/api/catalog/wholesale-prices?page=1&page_size=10');
    expect(wholesalePricesPath({ ...query, search: 'NS40ZL', brand: 'CAR', capacity: '35', page: 2, page_size: 25 }))
      .toBe('/api/catalog/wholesale-prices?search=NS40ZL&brand=CAR&capacity=35&page=2&page_size=25');
    const path = wholesalePricesPath(query);
    expect(path).not.toContain('kind');
    expect(path).not.toContain('polarity');
    expect(path).not.toContain('branch');
  });

  it.each([
    ['a page below one', { page: 0 }],
    ['a page above the limit', { page: 1_000_001 }],
    ['a page size outside the contract', { page_size: 15 }],
    ['a page size beyond the extended contract', { page_size: 101 }],
    ['an oversized search', { search: 'x'.repeat(129) }],
    ['a capacity that is not a catalogue decimal', { capacity: '35 Ah' }],
    ['a brand with NUL', { brand: 'C\0R' }],
  ])('refuses %s', (_, overrides) => {
    expect(validWholesalePricesQuery({ ...query, ...overrides } as never)).toBe(false);
    expect(validWholesalePricesQuery({ ...query, ...overrides } as never)).toBe(false);
  });

  it('admits the contract query', () => {
    expect(validWholesalePricesQuery(query)).toBe(true);
    expect(validWholesalePricesQuery({ search: 'NS40', brand: 'CAR', capacity: '6.5', page: 3, page_size: 50 }))
      .toBe(true);
    expect(validWholesalePricesQuery({ ...query, page: 2, page_size: 100 })).toBe(true);
    expect(wholesalePricesPath({ ...query, page: 2, page_size: 100 }))
      .toBe('/api/catalog/wholesale-prices?page=2&page_size=100');
  });

  it.each([101, 15])('refuses the page size %s', page_size => {
    expect(validWholesalePricesQuery({ ...query, page_size } as never)).toBe(false);
  });
});

describe('wholesale price read mapping', () => {
  const amount = (overrides: Record<string, unknown> = {}) => ({
    price: '84000.00', updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1,
    updated_by_display_name: 'Almacén', ...overrides,
  });
  const row = (overrides: Record<string, unknown> = {}) => ({
    kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
    polarities: ['L', 'R'], cells: ['B5', 'C5', 'D5'], wholesale_price: amount(), ...overrides,
  });
  const page = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    rows: [row()], page: 1, page_size: 10, total: 95, ...overrides,
  });

  it("maps one battery with its own amount, and the battery the warehouse hasn't priced as null", () => {
    const parsed = parseWholesalePrices(JSON.stringify({
      rows: [row(), row({ catalog_entry_id: 2, wholesale_price: null })], page: 1, page_size: 10, total: 95,
    }));
    expect(parsed.rows[0].wholesale_price).toEqual({
      price: '84000.00', updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1, updated_by_display_name: 'Almacén',
    });
    // The absence is a fact, never a zero and never an omitted key.
    expect(parsed.rows[1].wholesale_price).toBeNull();
    expect(parsed.rows[1]).toHaveProperty('wholesale_price');
    expect(Object.keys(parsed).sort()).toEqual(['page', 'page_size', 'rows', 'total']);
  });

  it('admits a persisted writer whose account has no display name', () => {
    const parsed = parseWholesalePrices(page({ rows: [row({ wholesale_price: amount({ updated_by_display_name: '' }) })] }));
    expect(parsed.rows[0].wholesale_price?.updated_by_display_name).toBe('');
  });

  it('admits an announced wholesale page of 100 rows', () => {
    const rows = Array.from({ length: 100 }, (_, index) => row({ catalog_entry_id: index + 1 }));
    const parsed = parseWholesalePrices(JSON.stringify({ rows, page: 1, page_size: 100, total: 250 }));
    expect(parsed.page_size).toBe(100);
    expect(parsed.rows).toHaveLength(100);
  });

  it.each([
    ['a zero amount', () => row({ wholesale_price: amount({ price: '0.00' }) })],
    ['an unpadded amount', () => row({ wholesale_price: amount({ price: '84000' }) })],
    ['a JSON number amount', () => row({ wholesale_price: { ...amount(), price: 84000 } })],
    ['the branch pair riding along', () => row({ prices: [price()] })],
    ['a minimum inside the amount', () => row({ wholesale_price: amount({ min_price: '85000.00' }) })],
    ['a branch inside the amount', () => row({ wholesale_price: amount({ branch_location_id: 2 }) })],
    ['an omitted amount', () => {
      const entry = row() as unknown as Record<string, unknown>;
      delete entry.wholesale_price;
      return entry;
    }],
    ['an amount without its writer', () => row({ wholesale_price: { price: '84000.00',
      updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1 } })],
    ['another kind', () => row({ kind: 'other' })],
    ['an impossible timestamp', () => row({ wholesale_price: amount({ updated_at: '2026-02-31T10:00:00Z' }) })],
  ])('refuses %s', (_, entry) => {
    expect(() => parseWholesalePrices(page({ rows: [entry()] }))).toThrow();
  });

  it.each([
    ['a duplicated battery', { rows: [row(), row()] }],
    ['more rows than the page size', { rows: Array.from({ length: 11 }, (_, index) => row({ catalog_entry_id: index + 1 })) }],
    ['a page size outside the contract', { page_size: 15 }],
    ['a page size beyond the extended contract', { page_size: 101 }],
    ['a branches list it never had', { branches: [] }],
    ['more rows than the total', { total: 0 }],
    ['a missing amount key', { rows: [{ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL',
      capacity_ah: '35', polarities: ['L'], cells: [] }] }],
  ])('refuses a page with %s', (_, overrides) => {
    expect(() => parseWholesalePrices(page(overrides))).toThrow();
  });
});

describe('wholesale price write', () => {
  it('canonicalizes the exact payload of one battery', () => {
    expect(canonicalWholesalePriceInput({ catalog_entry_id: 1, price: ' 84000.5 ' }))
      .toEqual({ catalog_entry_id: 1, price: '84000.5' });
    expect(Object.keys(canonicalWholesalePriceInput({ catalog_entry_id: 1, price: '84000' })).sort())
      .toEqual(['catalog_entry_id', 'price']);
  });

  it.each([
    ['a zero amount', { price: '0' }],
    ['a negative amount', { price: '-84000' }],
    ['more than two decimals', { price: '84000.123' }],
    ['a grouped amount', { price: '84.000' }],
    ['a decimal comma', { price: '84000,5' }],
    ['a JSON number', { price: 84000 }],
    ['a missing amount', { price: undefined }],
    ['a branch list riding along', { branch_ids: [2] }],
    ['a floor riding along', { min_price: '80000' }],
    ['an invalid battery', { catalog_entry_id: 0 }],
  ])('refuses %s', (_, overrides) => {
    expect(() => canonicalWholesalePriceInput({ catalog_entry_id: 1, price: '84000', ...overrides } as never)).toThrow();
  });

  it('admits only a reply that repeats the exact write', () => {
    const input: WholesalePriceInput = { catalog_entry_id: 1, price: '84000' };
    expect(matchesWholesalePriceInput(input, { catalog_entry_id: 1, price: '84000.00' })).toBe(true);
    expect(matchesWholesalePriceInput(input, { catalog_entry_id: 2, price: '84000.00' })).toBe(false);
    expect(matchesWholesalePriceInput(input, { catalog_entry_id: 1, price: '85000.00' })).toBe(false);
  });

  it('parses the exact reply of the write', () => {
    expect(parseWholesalePriceResult('{"catalog_entry_id":1,"price":"84000.00"}'))
      .toEqual({ catalog_entry_id: 1, price: '84000.00' });
    expect(() => parseWholesalePriceResult('{"catalog_entry_id":1,"price":"84000.00","written":2}')).toThrow();
    expect(() => parseWholesalePriceResult('{"catalog_entry_id":1,"price":"0.00"}')).toThrow();
  });

  it.each([[400, 'invalid_request'], [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not_found'], [503, 'service_unavailable']])(
    'reads the admitted %s %s', (status, code) => {
      expect(parseWholesalePricesError(`{"error":"${code}"}`, status)).toBe(code);
    });

  it.each([[409, 'forbidden'], [400, 'retired_branch'], [500, 'invalid_request']])(
    'refuses the unadmitted %s %s', (status, code) => {
      expect(() => parseWholesalePricesError(`{"error":"${code}"}`, status)).toThrow();
    });

  it('words the refusal so the branch prices it did write are not denied', () => {
    expect(wholesaleFailureMessage('forbidden', true)).toContain('Los precios de las sucursales se aplicaron');
    expect(wholesaleFailureMessage('forbidden', true)).not.toContain('No se escribió ningún precio');
    expect(wholesaleFailureMessage('forbidden', false)).toContain('No se guardó el precio mayorista');
  });
});

describe('catalog destination validation', () => {
  const draft = (overrides: Record<string, unknown> = {}) => ({
    min_price: '85000', suggested_price: '96000', branch_ids: [3, 2],
    wholesale_price: '', wholesale: false, ...overrides,
  });

  it('writes the pair of the ticked branches and no wholesale amount when its box is unticked', () => {
    expect(validateCatalogDestinations(1, draft())).toEqual({ valid: true, input: {
      branches: { catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3] },
      wholesale: null,
    } });
  });

  it('writes the wholesale amount alone when no branch is ticked', () => {
    expect(validateCatalogDestinations(1, draft({ branch_ids: [], wholesale_price: '84000', wholesale: true })))
      .toEqual({ valid: true, input: {
        branches: null, wholesale: { catalog_entry_id: 1, price: '84000' },
      } });
  });

  it('writes both destinations in one click', () => {
    expect(validateCatalogDestinations(1, draft({ wholesale_price: '84000', wholesale: true }))).toEqual({
      valid: true,
      input: {
        branches: { catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3] },
        wholesale: { catalog_entry_id: 1, price: '84000' },
      },
    });
  });

  it('never puts the wholesale amount inside the branch payload', () => {
    const validation = validateCatalogDestinations(1, draft({ wholesale_price: '84000', wholesale: true }));
    expect(validation.valid && Object.keys(validation.input.branches ?? {}).sort())
      .toEqual(['branch_ids', 'catalog_entry_id', 'min_price', 'suggested_price']);
  });

  it('ignores a typed wholesale amount while its box is unticked, because unticked is untouched', () => {
    expect(validateCatalogDestinations(1, draft({ wholesale_price: 'ochenta', wholesale: false })))
      .toEqual({ valid: true, input: {
        branches: { catalog_entry_id: 1, min_price: '85000', suggested_price: '96000', branch_ids: [2, 3] },
        wholesale: null,
      } });
  });

  it.each([['a zero amount', '0'], ['three decimals', '84000.123'], ['a grouped amount', '84.000,00'],
    ['an empty amount', ''], ['a text amount', 'ochenta']])(
    'refuses %s while the wholesale box is ticked', (_, wholesale_price) => {
      expect(validateCatalogDestinations(1, draft({ wholesale_price, wholesale: true })))
        .toEqual({ valid: false, message: catalogPriceWholesaleMessage });
    });

  it('refuses a click with no destination at all', () => {
    expect(validateCatalogDestinations(1, draft({ branch_ids: [], wholesale_price: '84000' })))
      .toEqual({ valid: false, message: catalogPriceDestinationMessage });
  });

  it('still mirrors the branch pair rules when a branch is a destination', () => {
    expect(validateCatalogDestinations(1, draft({ suggested_price: '80000' })))
      .toEqual({ valid: false, message: catalogPriceOrderMessage });
    expect(validateCatalogDestinations(1, draft({ min_price: '85000.123' })))
      .toEqual({ valid: false, message: catalogPriceAmountMessage });
    expect(validateCatalogDestinations(1, draft({ branch_ids: [2, 2] })))
      .toEqual({ valid: false, message: catalogPriceBranchMessage });
    expect(validateCatalogDestinations(0, draft({ wholesale_price: '84000', wholesale: true })))
      .toEqual({ valid: false, message: catalogPriceBatteryMessage });
  });
});
