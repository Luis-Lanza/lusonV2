import { describe, expect, it, vi } from 'vitest';
import {
  ProformasAPIError, canonicalCreateQuoteInput, canonicalVoidQuoteInput, createProformasAPI,
  matchesCreateQuote, matchesVoidQuote, parseProformasError, parseQuoteCatalogPage, parseQuoteDetail,
  parseQuoteIssued, parseQuotePage, proformasErrorMessages, quoteCatalogPath, quoteDetailPath,
  quoteHistoryPath, quoteSheetPath, quoteVoidPath, summariseBranchPricing, validQuoteCatalogQuery,
  validQuoteHistoryQuery,
  type QuoteCatalogPage, type QuotePage,
} from './api';
import type { CreateQuoteInput } from './model';

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const catalogItem = (overrides: Record<string, unknown> = {}) => ({
  catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
  brand: 'CAR', capacity_ah: '35', polarities: ['L', 'R'],
  priced: true, suggested_price: '96000.00', min_price: '85000.00', available: 12, ...overrides,
});
const catalogBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 10, total: 2, counts: { battery: 2, other: 0 }, items: [
    catalogItem(),
    { catalog_entry_id: 3, kind: 'battery', name: 'HYBRID · BT54L', detail: '54 Ah',
      brand: 'HYBRID', capacity_ah: '54', polarities: ['L'],
      priced: false, suggested_price: null, min_price: null, available: 4 },
  ], ...overrides,
});

const line = (overrides: Record<string, unknown> = {}) => ({
  ordinal: 1, catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
  quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00', ...overrides,
});
const documentObject = (overrides: Record<string, unknown> = {}) => ({
  id: 12, number: 'PF-2-000012', origin_location_id: 2, origin_name: 'Sucursal Centro',
  quoted_branch_location_id: 2, quoted_branch_name: 'Sucursal Centro',
  issued_at: '2026-12-01T10:30:00Z', valid_days: 30, valid_until: '2026-12-31T10:30:00Z',
  customer: { name: 'Ana Pérez', phone: '700-00000', document: 'V-123' },
  total: '193500.00', status: 'issued', void_motive: '', void_note: '',
  voided_at: null, voided_by_account_id: null, created_by_account_id: 2,
  created_at: '2026-12-01T10:30:00Z',
  lines: [line(), line({ ordinal: 2, catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada',
    detail: 'Envase 1 L', quantity: 1, unit_price: '1500.00', min_price: '1200.00', subtotal: '1500.00' })],
  ...overrides,
});
const voidedObject = (overrides: Record<string, unknown> = {}) => documentObject({
  status: 'voided', void_motive: 'El cliente no compró', void_note: 'Volvió al día siguiente',
  voided_at: '2026-12-02T09:00:00Z', voided_by_account_id: 2, ...overrides,
});

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 12, number: 'PF-2-000012', origin_location_id: 2, origin_name: 'Sucursal Centro',
  quoted_branch_location_id: 2, quoted_branch_name: 'Sucursal Centro', customer_name: 'Ana Pérez',
  total: '193500.00', status: 'issued', void_motive: '', issued_at: '2026-12-01T10:30:00Z',
  valid_until: '2026-12-31T10:30:00Z', lines: 2, ...overrides,
});
const pageBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 10, total: 1, proformas: [summary()], ...overrides,
});

describe('the paths of the contract', () => {
  it('names the quoted branch only for the warehouse and never for a clerk', () => {
    const blank = { brand: '', capacity: '', polarity: '' } as const;
    expect(quoteCatalogPath({ branch: null, search: '', kind: null, ...blank, page: 1, page_size: 10 }))
      .toBe('/api/proformas/catalog?page=1&page_size=10');
    expect(quoteCatalogPath({ branch: 3, search: 'car', kind: 'battery', ...blank, page: 2, page_size: 100 }))
      .toBe('/api/proformas/catalog?branch=3&search=car&kind=battery&page=2&page_size=100');
    expect(quoteCatalogPath({ branch: null, search: '', kind: 'other', ...blank, page: 1, page_size: 25 }))
      .toBe('/api/proformas/catalog?kind=other&page=1&page_size=25');
    expect(() => quoteCatalogPath({ branch: 1, search: '', kind: null, ...blank, page: 1, page_size: 10 })).toThrow();
    expect(() => quoteCatalogPath({ branch: 2, search: 'x'.repeat(129), kind: null, ...blank, page: 1, page_size: 10 })).toThrow();
    expect(quoteHistoryPath({ status: 'voided', branch: 3, search: '', page: 1, page_size: 25 }))
      .toBe('/api/proformas?status=voided&branch=3&page=1&page_size=25');
    expect(quoteHistoryPath({ status: '', branch: null, search: '', page: 1, page_size: 25 }))
      .toBe('/api/proformas?page=1&page_size=25');
    expect(validQuoteCatalogQuery({ branch: 1, search: '', kind: null, ...blank, page: 1, page_size: 10 })).toBe(false);
    expect(validQuoteCatalogQuery({ branch: null, search: '', kind: 'battery', ...blank, page: 1, page_size: 100 })).toBe(true);
    expect(validQuoteCatalogQuery({ branch: null, search: '', kind: 'other', ...blank, page: 1, page_size: 10 })).toBe(true);
    expect(validQuoteCatalogQuery({ branch: null, search: '', kind: 'other', ...blank, page: 1, page_size: 101 })).toBe(false);
    expect(validQuoteCatalogQuery({ branch: null, search: '', kind: 'bad' as never, ...blank, page: 1, page_size: 25 })).toBe(false);
    expect(validQuoteHistoryQuery({ status: 'expired' as never, branch: null, search: '', page: 1, page_size: 25 }))
      .toBe(false);
    expect(validQuoteHistoryQuery({ status: '', branch: null, search: '', page: 1, page_size: 100 })).toBe(false);
    expect(quoteDetailPath(12)).toBe('/api/proformas/12');
    expect(quoteVoidPath(12)).toBe('/api/proformas/12/void');
    expect(quoteSheetPath(12)).toBe('/api/proformas/12/proforma.pdf');
    expect(() => quoteDetailPath(0)).toThrow();
  });

  it('carries the battery filters brand, capacity and polarity only when they are stated', () => {
    expect(quoteCatalogPath({ branch: null, search: '', kind: null, brand: 'CAR', capacity: '35',
      polarity: 'R', page: 1, page_size: 25 }))
      .toBe('/api/proformas/catalog?brand=CAR&capacity=35&polarity=R&page=1&page_size=25');
    // One filter alone is enough and kind=other still travels as asked: the server decides it matches nothing.
    expect(quoteCatalogPath({ branch: 2, search: '', kind: 'other', brand: '', capacity: '6.5',
      polarity: '', page: 1, page_size: 25 }))
      .toBe('/api/proformas/catalog?branch=2&kind=other&capacity=6.5&page=1&page_size=25');
    // Empty values are absent, exactly like Punto de venta.
    expect(quoteCatalogPath({ branch: null, search: '', kind: null, brand: '', capacity: '', polarity: '',
      page: 1, page_size: 25 }))
      .toBe('/api/proformas/catalog?page=1&page_size=25');
    const base = { branch: null, search: '', kind: null, page: 1, page_size: 25 } as const;
    expect(validQuoteCatalogQuery({ ...base, brand: 'CAR', capacity: '6.5', polarity: 'L' })).toBe(true);
    expect(validQuoteCatalogQuery({ ...base, brand: 'x'.repeat(129), capacity: '', polarity: '' })).toBe(false);
    expect(validQuoteCatalogQuery({ ...base, brand: 'CAR\0', capacity: '', polarity: '' })).toBe(false);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '35', polarity: '' })).toBe(true);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '6.500', polarity: '' })).toBe(true);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '035', polarity: '' })).toBe(true);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '0', polarity: '' })).toBe(false);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '0.000', polarity: '' })).toBe(false);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: 'abc', polarity: '' })).toBe(false);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '35.1234567', polarity: '' })).toBe(false);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '', polarity: 'R' })).toBe(true);
    expect(validQuoteCatalogQuery({ ...base, brand: '', capacity: '', polarity: 'X' as never })).toBe(false);
    expect(() => quoteCatalogPath({ ...base, brand: 'CAR', capacity: '0', polarity: '' })).toThrow();
  });
});

describe('decoding the catalogue of the quoted branch', () => {
  it('admits one page of entries, priced or not, with the per-kind counters of the search', () => {
    const page: QuoteCatalogPage = parseQuoteCatalogPage(catalogBody());
    expect(page.total).toBe(2);
    expect(page.counts).toEqual({ battery: 2, other: 0 });
    expect(page.items[0]).toEqual({ catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL',
      detail: '35 Ah', brand: 'CAR', capacity_ah: '35', polarities: ['L', 'R'],
      priced: true, suggested_price: '96000.00', min_price: '85000.00', available: 12 });
    expect(page.items[1].priced).toBe(false);
    expect(page.items[1].suggested_price).toBeNull();
    expect(page.items[1].min_price).toBeNull();
  });

  it('reads the free quantity as a required whole number, never as a negative one', () => {
    const { available: _dropped, ...withoutStock } = catalogItem();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [withoutStock] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ available: -1 })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ available: '12' })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ available: 1.5 })] }))).toThrow();
    // Zero is a real answer and a three-digit quantity is admitted: the read is information only.
    const page = parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ available: 0 }),
      catalogItem({ catalog_entry_id: 3, name: 'TOYO · NS60L', available: 120 })] }));
    expect(page.items[0].available).toBe(0);
    expect(page.items[1].available).toBe(120);
  });

  it('admits page_size 100 beside the published 10/25/50 and decodes the whole-search counters', () => {
    const page = parseQuoteCatalogPage(catalogBody({
      page: 1, page_size: 100, total: 128, counts: { battery: 84, other: 44 },
      items: [catalogItem()],
    }));
    expect(page.page_size).toBe(100);
    expect(page.counts).toEqual({ battery: 84, other: 44 });
    // The additive contract kept the older page sizes admitted.
    expect(parseQuoteCatalogPage(catalogBody({ page_size: 25, total: 2 })).page_size).toBe(25);
    expect(parseQuoteCatalogPage(catalogBody({ page_size: 50, total: 2 })).page_size).toBe(50);
  });

  it('refuses counters that are absent, malformed or contradict the total', () => {
    const missing = JSON.stringify({ page: 1, page_size: 10, total: 2, items: [catalogItem()] });
    expect(() => parseQuoteCatalogPage(missing)).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ counts: { battery: 2, other: 0, all: 2 } }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ counts: { battery: 2 } }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ counts: { battery: -1, other: 3 } }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ counts: { battery: '2', other: 0 } }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ total: 3, counts: { battery: 2, other: 0 } }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ page_size: 101 }))).toThrow();
  });

  it('decodes the option fields of a battery and the empty ones of another product', () => {
    const product = { catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada', detail: 'Envase 1 L',
      brand: '', capacity_ah: null, polarities: [],
      priced: true, suggested_price: '1500.00', min_price: '1200.00', available: 24 };
    const page = parseQuoteCatalogPage(catalogBody({ total: 2, counts: { battery: 1, other: 1 },
      items: [catalogItem(), product] }));
    expect(page.items[0].brand).toBe('CAR');
    expect(page.items[0].capacity_ah).toBe('35');
    expect(page.items[0].polarities).toEqual(['L', 'R']);
    expect(page.items[1].brand).toBe('');
    expect(page.items[1].capacity_ah).toBeNull();
    expect(page.items[1].polarities).toEqual([]);
    // A battery states its brand, a canonical positive decimal and at least one sorted L/R code.
    const { brand: _noBrand, ...withoutBrand } = catalogItem();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [withoutBrand] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ brand: '' })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ capacity_ah: null })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ capacity_ah: '035' })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ capacity_ah: '35.0' })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ capacity_ah: '0' })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ capacity_ah: 35 })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ polarities: [] })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ polarities: ['R', 'L'] })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ polarities: ['L', 'L'] })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ polarities: ['X'] })] }))).toThrow();
    // An other product carries none of the battery options.
    expect(() => parseQuoteCatalogPage(catalogBody({ total: 1, counts: { battery: 0, other: 1 },
      items: [{ ...product, brand: 'CAR' }] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ total: 1, counts: { battery: 0, other: 1 },
      items: [{ ...product, capacity_ah: '35' }] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ total: 1, counts: { battery: 0, other: 1 },
      items: [{ ...product, polarities: ['L'] }] }))).toThrow();
  });

  it('refuses a page that contradicts itself', () => {
    // An unpriced row never carries a pair the screen could quote.
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ priced: false })] }))).toThrow();
    // A priced row without one of its amounts is not a pair.
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ min_price: null })] }))).toThrow();
    // The rows are the branch's entries in ascending order.
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ catalog_entry_id: 4 }), catalogItem()] }))).toThrow();
    // A suggested price under the floor never renders.
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ suggested_price: '1.00' })] }))).toThrow();
    // An extra key, a JSON number where money text belongs and a page nobody asked for.
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [{ ...catalogItem(), stock: 4 }] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ items: [catalogItem({ suggested_price: 96000 })] }))).toThrow();
    expect(() => parseQuoteCatalogPage(catalogBody({ page_size: 30 }))).toThrow();
  });
});

describe('decoding the quote document', () => {
  it('admits the issued document under its own key', () => {
    const document = parseQuoteIssued(JSON.stringify({ proforma: documentObject() }));
    expect(document.number).toBe('PF-2-000012');
    expect(document.customer.name).toBe('Ana Pérez');
    expect(document.lines).toHaveLength(2);
    expect(document.voided_at).toBeNull();
    expect(parseQuoteDetail(JSON.stringify(documentObject())).id).toBe(12);
  });

  it('admits an annulled document only with the whole annulment', () => {
    const document = parseQuoteIssued(JSON.stringify({ proforma: voidedObject() }));
    expect(document.status).toBe('voided');
    expect(document.void_motive).toBe('El cliente no compró');
    expect(document.voided_by_account_id).toBe(2);
    // A live quote carrying an annulment, and an annulled one missing it, never render.
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({ void_motive: 'algo' })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(voidedObject({ voided_at: null })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(voidedObject({ void_motive: '' })))).toThrow();
  });

  it('refuses a document that does not add up or contradicts its own number', () => {
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({ total: '1.00' })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({
      lines: [line({ subtotal: '1.00' })], total: '1.00' })))).toThrow();
    // A line under the frozen floor, and a number of another origin's series.
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({
      lines: [line({ unit_price: '80000.00', subtotal: '160000.00' }), documentObject().lines[1]],
      total: '161500.00' })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({ number: 'PF-3-000012' })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({ number: '2-000012' })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({ status: 'expired' })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({ valid_days: 0 })))).toThrow();
    expect(() => parseQuoteDetail(JSON.stringify(documentObject({ valid_until: '2026-11-01T10:30:00Z' })))).toThrow();
  });
});

describe('decoding the history', () => {
  it('admits one newest-first page with the state of every row', () => {
    const page: QuotePage = parseQuotePage(pageBody());
    expect(page.total).toBe(1);
    expect(page.proformas[0].customer_name).toBe('Ana Pérez');
    expect(page.proformas[0].status).toBe('issued');
    const annulled = parseQuotePage(pageBody({ proformas: [summary({
      status: 'voided', void_motive: 'El cliente no compró' })] }));
    expect(annulled.proformas[0].void_motive).toBe('El cliente no compró');
  });

  it('refuses a page that is not newest first or states a half annulment', () => {
    expect(() => parseQuotePage(pageBody({ total: 2, proformas: [summary(), summary({ id: 13 })] }))).toThrow();
    expect(() => parseQuotePage(pageBody({ proformas: [summary({ void_motive: 'algo' })] }))).toThrow();
    expect(() => parseQuotePage(pageBody({ proformas: [summary({ status: 'voided' })] }))).toThrow();
  });
});

describe('the refusals of the contract', () => {
  it.each([
    [400, 'invalid_request'], [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not_found'],
    [405, 'method_not_allowed'], [409, 'already_voided'], [503, 'service_unavailable'],
  ] as const)('maps %i %s and words it for a person', (status, code) => {
    const detail = parseProformasError(JSON.stringify({ error: code }), status);
    expect(detail.code).toBe(code);
    expect(proformasErrorMessages[code]).not.toBe('');
  });

  it('names the entry of an unpriced line and the floor of a low one', () => {
    expect(parseProformasError(JSON.stringify({ error: 'not_priced', catalog_entry_id: 3 }), 409))
      .toEqual({ code: 'not_priced', catalog_entry_id: 3, minimum: null });
    expect(parseProformasError(JSON.stringify({ error: 'below_minimum', catalog_entry_id: 1,
      minimum: '85000.00' }), 409)).toEqual({ code: 'below_minimum', catalog_entry_id: 1, minimum: '85000.00' });
    // The floor travels as canonical text and is repeated in the operator's money.
    expect(proformasErrorMessages.below_minimum).toMatch(/mínimo/);
  });

  it('refuses a refusal that is not the house envelope', () => {
    expect(() => parseProformasError(JSON.stringify({ error: 'below_minimum', catalog_entry_id: 1 }), 409)).toThrow();
    expect(() => parseProformasError(JSON.stringify({ error: 'not_priced' }), 409)).toThrow();
    expect(() => parseProformasError(JSON.stringify({ error: 'not_priced', catalog_entry_id: 1, other: 2 }), 409)).toThrow();
    expect(() => parseProformasError(JSON.stringify({ error: 'forbidden' }), 400)).toThrow();
    expect(() => parseProformasError(JSON.stringify({ error: 'unknown' }), 400)).toThrow();
  });
});

const input = (overrides: Partial<CreateQuoteInput> = {}): CreateQuoteInput => ({
  branch_id: 2, valid_days: 30,
  customer: { name: 'Ana Pérez', phone: '700-00000', document: 'V-123' },
  lines: [{ catalog_entry_id: 1, quantity: 2, unit_price: '96000.00' },
    { catalog_entry_id: 9, quantity: 1, unit_price: '1500.00' }],
  ...overrides,
});

function harness(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (fetchInput, init = {}) => {
    const url = String(fetchInput);
    calls.push({ url, init });
    return reply(url, init);
  });
  return { fetcher, calls, api: createProformasAPI(fetcher) };
}

describe('the body a quotation sends', () => {
  it('posts the branch, the validity, the client and the lines, and never a number or a total', async () => {
    const h = harness(() => json({ proforma: documentObject() }, 201));
    await h.api.create(input(), csrf);
    const write = h.calls[0];
    expect(write.url).toBe('/api/proformas');
    expect(write.init.method).toBe('POST');
    expect(new Headers(write.init.headers).get('X-CSRF-Token')).toBe(csrf);
    const body = JSON.parse(String(write.init.body));
    expect(body).toEqual({
      branch_id: 2, valid_days: 30,
      customer: { name: 'Ana Pérez', phone: '700-00000', document: 'V-123' },
      lines: [{ catalog_entry_id: 1, quantity: 2, unit_price: '96000.00' },
        { catalog_entry_id: 9, quantity: 1, unit_price: '1500.00' }],
    });
    // The number, the origin, the frozen minimum, the subtotal, the total, the status and the
    // actor are the database's and the session's (S7, S8, S13): the body has no key for them.
    const raw = String(write.init.body);
    for (const forbidden of ['number', 'min_price', 'minimum', 'subtotal', '"total"', 'status',
      'created_by_account_id', 'origin_location_id']) {
      expect(raw).not.toContain(forbidden);
    }
    expect(Object.keys(body.lines[0]).sort()).toEqual(['catalog_entry_id', 'quantity', 'unit_price']);
  });

  it('refuses a body the screen could not have stated, before a byte leaves it', async () => {
    const h = harness(() => json({ proforma: documentObject() }, 201));
    await expect(h.api.create(input({ valid_days: 0 }), csrf)).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(h.api.create(input({ branch_id: 1 }), csrf)).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(h.api.create(input({ customer: { name: '', phone: '', document: '' } }), csrf))
      .rejects.toMatchObject({ code: 'invalid_request' });
    await expect(h.api.create(input({
      lines: [{ catalog_entry_id: 1, quantity: 1, unit_price: '96000' }] }), csrf))
      .rejects.toMatchObject({ code: 'invalid_request' });
    await expect(h.api.create(input(), '')).rejects.toMatchObject({ code: 'invalid_request' });
    expect(h.calls).toHaveLength(0);
    expect(canonicalCreateQuoteInput(input()).lines[0].unit_price).toBe('96000.00');
  });

  it('admits the reply only when it repeats what was sent', async () => {
    const mismatch = harness(() => json({ proforma: documentObject({ customer: {
      name: 'Otra persona', phone: '', document: '' } }) }, 201));
    await expect(mismatch.api.create(input(), csrf)).rejects.toMatchObject({ code: 'invalid_response' });
    const otherBranch = harness(() => json({ proforma: documentObject({
      quoted_branch_location_id: 3, quoted_branch_name: 'Sucursal Norte' }) }, 201));
    await expect(otherBranch.api.create(input(), csrf)).rejects.toMatchObject({ code: 'invalid_response' });
    expect(matchesCreateQuote(input(), parseQuoteIssued(JSON.stringify({ proforma: documentObject() })))).toBe(true);
  });

  it('maps a refused quotation to its own code and names the floor', async () => {
    const low = harness(() => json({ error: 'below_minimum', catalog_entry_id: 1, minimum: '85000.00' }, 409));
    await expect(low.api.create(input(), csrf))
      .rejects.toMatchObject({ code: 'below_minimum', catalogEntryId: 1, minimum: '85000.00' });
    const unpriced = harness(() => json({ error: 'not_priced', catalog_entry_id: 3 }, 409));
    await expect(unpriced.api.create(input(), csrf))
      .rejects.toMatchObject({ code: 'not_priced', catalogEntryId: 3 });
    const forbidden = harness(() => json({ error: 'forbidden' }, 403));
    await expect(forbidden.api.create(input(), csrf)).rejects.toBeInstanceOf(ProformasAPIError);
  });
});

describe('the annulment', () => {
  it('posts exactly the motive and the note, and admits only the echoed annulment', async () => {
    const h = harness(() => json({ proforma: voidedObject() }, 200));
    const document = await h.api.voidQuote(12, { motive: ' El cliente no compró ', note: ' Volvió al día siguiente ' }, csrf);
    expect(document.status).toBe('voided');
    const body = JSON.parse(String(h.calls[0].init.body));
    expect(body).toEqual({ motive: 'El cliente no compró', note: 'Volvió al día siguiente' });
    expect(Object.keys(body).sort()).toEqual(['motive', 'note']);
    expect(String(h.calls[0].init.body)).not.toContain('total');
    expect(canonicalVoidQuoteInput({ motive: 'x', note: '' })).toEqual({ motive: 'x', note: '' });
    const mismatch = harness(() => json({ proforma: voidedObject({ void_motive: 'otra cosa' }) }, 200));
    await expect(mismatch.api.voidQuote(12, { motive: 'El cliente no compró', note: '' }, csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
    expect(matchesVoidQuote({ motive: 'El cliente no compró', note: '' }, 12,
      parseQuoteDetail(JSON.stringify(voidedObject({ void_note: 'Volvió al día siguiente' }))))).toBe(false);
  });

  it('maps an annulment already stated and refuses an empty motive before sending', async () => {
    const again = harness(() => json({ error: 'already_voided' }, 409));
    await expect(again.api.voidQuote(12, { motive: 'El cliente no compró', note: '' }, csrf))
      .rejects.toMatchObject({ code: 'already_voided' });
    expect(proformasErrorMessages.already_voided).toMatch(/nunca se borra/);
    const never = harness(() => json({ proforma: voidedObject() }));
    await expect(never.api.voidQuote(12, { motive: '   ', note: '' }, csrf))
      .rejects.toMatchObject({ code: 'invalid_request' });
    expect(never.calls).toHaveLength(0);
  });
});

describe('the price list of every branch the warehouse may quote', () => {
  const pair = (branch: number, updated: string) => ({ branch_location_id: branch, min_price: '85000.00',
    suggested_price: '96000.00', updated_at: updated, updated_by_account_id: 1, updated_by_display_name: '' });

  it('counts the priced entries of each branch and its newest write', () => {
    const summaries = summariseBranchPricing([
      { prices: [pair(2, '2026-11-04T10:00:00Z'), pair(3, '2026-10-01T10:00:00Z')] },
      { prices: [pair(2, '2026-12-04T10:00:00Z')] },
      { prices: [] },
    ], [2, 3, 4]);
    expect(summaries).toEqual([
      { branch_id: 2, priced: 2, updated_at: '2026-12-04T10:00:00Z' },
      { branch_id: 3, priced: 1, updated_at: '2026-10-01T10:00:00Z' },
      { branch_id: 4, priced: 0, updated_at: null },
    ]);
  });

  it('reads both catalogue kinds page by page and summarises them', async () => {
    const h = harness(url => {
      const query = new URL(url, 'http://localhost').searchParams;
      const kind = query.get('kind');
      return json({ branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
        rows: kind === 'battery'
          ? [{ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
            polarities: ['L', 'R'], cells: ['B5'], prices: [pair(2, '2026-11-04T10:00:00Z')] }]
          : [{ kind: 'other', catalog_entry_id: 96, name: 'Agua acidulada', detail: 'Envase 1 L',
            prices: [pair(2, '2026-12-04T10:00:00Z'), pair(3, '2026-10-01T10:00:00Z')] }],
        page: 1, page_size: 50, total: 1 });
    });
    const summaries = await h.api.branchPricing([2, 3]);
    expect(summaries).toEqual([
      { branch_id: 2, priced: 2, updated_at: '2026-12-04T10:00:00Z' },
      { branch_id: 3, priced: 1, updated_at: '2026-10-01T10:00:00Z' },
    ]);
    expect(h.calls.map(call => call.url)).toEqual([
      '/api/catalog/prices?kind=battery&page=1&page_size=50',
      '/api/catalog/prices?kind=other&page=1&page_size=50',
    ]);
  });

  it('keeps the shared refusal of the catalogue and refuses an impossible branch list', async () => {
    const forbidden = harness(() => json({ error: 'forbidden' }, 403));
    await expect(forbidden.api.branchPricing([2])).rejects.toMatchObject({ code: 'forbidden' });
    const broken = harness(() => json({ error: 'invalid_response' }, 200));
    await expect(broken.api.branchPricing([2])).rejects.toMatchObject({ code: 'invalid_response' });
    const never = harness(() => json({}));
    await expect(never.api.branchPricing([])).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(never.api.branchPricing([1])).rejects.toMatchObject({ code: 'invalid_request' });
    expect(never.calls).toHaveLength(0);
  });
});

describe('the reads', () => {
  it('refuses a page that does not answer the query it asked for', async () => {
    const h = harness(() => json({ page: 2, page_size: 10, total: 1, counts: { battery: 1, other: 0 }, items: [] }));
    await expect(h.api.catalog({ branch: null, search: '', kind: null, brand: '', capacity: '', polarity: '',
      page: 1, page_size: 10 }))
      .rejects.toMatchObject({ code: 'invalid_response' });
    expect(h.calls[0].url).toBe('/api/proformas/catalog?page=1&page_size=10');
  });

  it('reads a kind-filtered catalogue page and holds its total to the counters', async () => {
    const h = harness(url => {
      const query = new URL(url, 'http://localhost').searchParams;
      return json(catalogBody({
        page: Number(query.get('page') ?? '1'), page_size: Number(query.get('page_size') ?? '10'),
        total: 84, counts: { battery: 84, other: 44 }, items: [catalogItem()],
      }));
    });
    const page = await h.api.catalog({ branch: null, search: 'car', kind: 'battery', brand: '', capacity: '',
      polarity: '', page: 1, page_size: 100 });
    expect(h.calls[0].url).toBe('/api/proformas/catalog?search=car&kind=battery&page=1&page_size=100');
    expect(page.counts).toEqual({ battery: 84, other: 44 });
    // With kind, the total must equal that kind's counter; without kind, it is the sum of both.
    const wrongKind = harness(() => json(catalogBody({
      page: 1, page_size: 25, total: 1, counts: { battery: 0, other: 44 }, items: [catalogItem({ kind: 'other' })] })));
    await expect(wrongKind.api.catalog({ branch: null, search: '', kind: 'battery', brand: '', capacity: '',
      polarity: '', page: 1, page_size: 25 }))
      .rejects.toMatchObject({ code: 'invalid_response' });
    const unbalanced = harness(() => json(catalogBody({
      page: 1, page_size: 25, total: 1, counts: { battery: 84, other: 44 }, items: [catalogItem()] })));
    await expect(unbalanced.api.catalog({ branch: null, search: '', kind: null, brand: '', capacity: '',
      polarity: '', page: 1, page_size: 25 }))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('mirrors the battery-only contract of brand, capacity and polarity filters in counts and total', async () => {
    const h = harness(() => json(catalogBody({
      page: 1, page_size: 25, total: 2, counts: { battery: 2, other: 0 },
      items: [catalogItem(), catalogItem({ catalog_entry_id: 3, name: 'TOYO · NS60', brand: 'TOYO', capacity_ah: '60',
        polarities: ['L'] })],
    })));
    const page = await h.api.catalog({ branch: null, search: '', kind: null, brand: '', capacity: '35',
      polarity: 'R', page: 1, page_size: 25 });
    expect(page.counts).toEqual({ battery: 2, other: 0 });
    expect(page.total).toBe(2);
    expect(h.calls[0].url).toBe('/api/proformas/catalog?capacity=35&polarity=R&page=1&page_size=25');
    // Any battery filter keeps counts.other at zero and the rows battery-only, even with kind absent.
    const otherCount = harness(() => json(catalogBody({
      page: 1, page_size: 25, total: 2, counts: { battery: 2, other: 1 },
      items: [catalogItem(), catalogItem({ catalog_entry_id: 3 })] })));
    await expect(otherCount.api.catalog({ branch: null, search: '', kind: null, brand: 'CAR',
      capacity: '', polarity: '', page: 1, page_size: 25 })).rejects.toMatchObject({ code: 'invalid_response' });
    const otherRow = harness(() => json(catalogBody({
      page: 1, page_size: 25, total: 1, counts: { battery: 1, other: 0 },
      items: [{ catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada', detail: 'Envase 1 L',
        brand: '', capacity_ah: null, polarities: [], priced: true, suggested_price: '1500.00',
        min_price: '1200.00', available: 24 }] })));
    await expect(otherRow.api.catalog({ branch: null, search: '', kind: null, brand: 'CAR',
      capacity: '', polarity: '', page: 1, page_size: 25 })).rejects.toMatchObject({ code: 'invalid_response' });
    // kind=other with a battery filter is a legitimate empty page: the counters still answer batteries.
    const emptyOther = harness(() => json(catalogBody({
      page: 1, page_size: 25, total: 0, counts: { battery: 2, other: 0 }, items: [] })));
    const empty = await emptyOther.api.catalog({ branch: null, search: '', kind: 'other', brand: 'CAR',
      capacity: '', polarity: '', page: 1, page_size: 25 });
    expect(empty.total).toBe(0);
    expect(empty.counts).toEqual({ battery: 2, other: 0 });
    // Without a battery filter the base sum rule still holds: total is the sum of both counters.
    const sum = harness(() => json(catalogBody({
      page: 1, page_size: 25, total: 3, counts: { battery: 2, other: 1 }, items: [catalogItem()] })));
    await expect(sum.api.catalog({ branch: null, search: '', kind: null, brand: '', capacity: '',
      polarity: '', page: 1, page_size: 25 })).resolves.toMatchObject({ total: 3 });
  });

  it('reads one document and one history page with their own messages', async () => {
    const h = harness(url => url === '/api/proformas/12'
      ? json(documentObject())
      : json(pageBody()));
    expect((await h.api.detail(12)).number).toBe('PF-2-000012');
    expect((await h.api.history({ status: '', branch: null, search: '', page: 1, page_size: 10 })).total).toBe(1);
    expect(h.calls[1].url).toBe('/api/proformas?page=1&page_size=10');
  });
});
