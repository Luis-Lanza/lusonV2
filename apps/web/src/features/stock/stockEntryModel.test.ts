import { describe, expect, it } from 'vitest';
import {
  canonicalStockEntryInput, canonicalStockEntryReversalInput, canonicalStockEntryReversalReason, matchesStockEntryInput,
  matchesStockEntryReversal, newStockEntryOperationKey, parseStockCatalog, parseStockEntryError, parseStockEntryHistory,
  parseStockEntryDetail, parseStockEntryDetailError, parseStockEntryRecord, parseStockEntryReversalError,
  parseStockEntryReversalRecord, stockCatalogPath, stockEntryAdmittedErrors, stockEntryDetailAdmittedErrors,
  stockEntryDetailErrorMessages, stockEntryDetailPath, stockEntryErrorMessages, stockEntryFailureIsDefinite,
  stockEntryHistoryPath,
  stockEntryHistoryPageSizes, stockEntryReversalAdmittedErrors, stockEntryReversalErrorMessages,
  stockEntryReversalFailureIsDefinite, stockEntryReversalPath, stockEntryReversible, validStockEntryHistoryQuery,
  validStockQuantity, offeredStockEntryVariantIDs, parseStockSupplierError, parseSupplierCatalog, parseSupplierList,
  validStockSupplierQuery,
  stockSupplierAdmittedErrors, stockSupplierChoices, stockSupplierListPath, stockSupplierMaxCatalogPageSize,
  stockSupplierNoOffers, stockSupplierPageCount, stockSupplierPageSize, readStockSupplierChoices, supplierCatalogPath,
  unofferedStockEntryVariantIDs,
  groupSupplierCatalog, supplierCatalogGroupDraftUnits, supplierCatalogGroupKeyOf, supplierCatalogProductCount,
  supplierCatalogProductDraftUnits, stockEntryOtherGroupLabel, stockEntryDocumentSummary, stockEntryMaxLines,
  type StockEntryHistoryRow, type StockEntryInput, type StockEntryReversalInput, type SupplierCatalogRow,
  type SupplierListPage,
} from './stockEntryModel';

const key = 'warehouse_key_0001';
function fixedRandom(): Pick<Crypto, 'getRandomValues'> {
  return { getRandomValues: <T extends ArrayBufferView | null>(array: T): T => {
    if (array !== null) new Uint8Array(array.buffer, array.byteOffset, array.byteLength).fill(7);
    return array;
  } };
}
const supplier = { id: 3, name: 'Proveedor del norte' };
const draft = (patch: Partial<StockEntryInput> = {}): StockEntryInput => ({
  operation_key: key, supplier_id: 3, lines: [{ variant_id: 4, quantity: 2 }], ...patch,
});
const recordJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 7, location_id: 1, note: '', created_by_account_id: 1, created_at: '2026-05-01T14:20:00Z',
  supplier, lines: [{ variant_id: 4, quantity: 2 }], total_units: 2, ...overrides,
});
const catalogJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  location: { id: 1, name: 'Almacén' },
  items: [{ variant_id: 4, catalog_entry_id: 2, kind: 'battery', name: 'TOYO · NS40ZL', detail: '35 Ah · L',
    battery: { brand: 'TOYO', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' }, fields: null,
    existing: 14, reserved: 0, available: 14 }],
  page: 1, page_size: 50, total_variants: 1, ...overrides,
});

describe('stock entry canonical request', () => {
  it('orders lines by variant and freezes the exact payload that will be sent', () => {
    const canonical = canonicalStockEntryInput(draft({
      note: 'Remito 0002-00045871', lines: [{ variant_id: 9, quantity: 1 }, { variant_id: 4, quantity: 2 }],
    }));
    expect(canonical).toEqual({ operation_key: key, supplier_id: 3, note: 'Remito 0002-00045871',
      lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 9, quantity: 1 }] });
    expect(Object.isFrozen(canonical)).toBe(true);
    expect(Object.isFrozen(canonical.lines)).toBe(true);
    expect(Object.isFrozen(canonical.lines[0])).toBe(true);
    expect(JSON.stringify(canonical)).toBe('{"operation_key":"warehouse_key_0001","supplier_id":3,"note":"Remito 0002-00045871","lines":[{"variant_id":4,"quantity":2},{"variant_id":9,"quantity":1}]}');
  });

  it('omits an empty note because it is optional in the contract', () => {
    expect(canonicalStockEntryInput(draft({ note: '' })))
      .toEqual({ operation_key: key, supplier_id: 3, lines: [{ variant_id: 4, quantity: 2 }] });
    expect(JSON.stringify(canonicalStockEntryInput(draft({ note: '' }))))
      .toBe('{"operation_key":"warehouse_key_0001","supplier_id":3,"lines":[{"variant_id":4,"quantity":2}]}');
  });

  it.each([
    ['duplicate variants', draft({ lines: [{ variant_id: 4, quantity: 1 }, { variant_id: 4, quantity: 2 }] })],
    ['no lines', draft({ lines: [] })],
    ['191 lines', draft({ lines: Array.from({ length: 191 }, (_, index) => ({ variant_id: index + 1, quantity: 1 })) })],
    ['zero quantity', draft({ lines: [{ variant_id: 4, quantity: 0 }] })],
    ['quantity above one million', draft({ lines: [{ variant_id: 4, quantity: 1000001 }] })],
    ['fractional quantity', draft({ lines: [{ variant_id: 4, quantity: 1.5 }] })],
    ['variant id out of range', draft({ lines: [{ variant_id: 0, quantity: 1 }] })],
    ['short operation key', draft({ operation_key: 'k'.repeat(15) })],
    ['long operation key', draft({ operation_key: 'k'.repeat(129) })],
    ['operation key with forbidden characters', draft({ operation_key: 'k'.repeat(30) + '.bad' })],
    ['note over 500 characters', draft({ note: 'n'.repeat(501) })],
    ['note with NUL', draft({ note: 'remito\u0000' })],
    ['a zero supplier', draft({ supplier_id: 0 })],
    ['a negative supplier', draft({ supplier_id: -3 })],
    ['a fractional supplier', draft({ supplier_id: 3.5 })],
    ['a supplier above the bound', draft({ supplier_id: 2_147_483_648 })],
    ['a string supplier', draft({ supplier_id: '3' as unknown as number })],
    ['no supplier at all', { operation_key: key, lines: [{ variant_id: 4, quantity: 2 }] } as unknown as StockEntryInput],
    ['unknown field', { ...draft(), extra: true } as unknown as StockEntryInput],
  ])('rejects %s', (_, input) => {
    expect(() => canonicalStockEntryInput(input)).toThrow('Documento de ingreso inválido.');
  });

  it('accepts the 190 line and 500 character boundaries', () => {
    const lines = Array.from({ length: 190 }, (_, index) => ({ variant_id: index + 1, quantity: 1000000 }));
    const canonical = canonicalStockEntryInput(draft({ lines, note: 'n'.repeat(500) }));
    expect(canonical.supplier_id).toBe(3);
    expect(canonical.lines).toHaveLength(190);
    expect(canonical.note).toHaveLength(500);
    expect(validStockQuantity(1)).toBe(true);
    expect(validStockQuantity(1000000)).toBe(true);
    expect(validStockQuantity(0)).toBe(false);
    expect(validStockQuantity(2.5)).toBe(false);
  });
});

describe('stock entry response parsing', () => {
  it('parses lossless numbers into exact safe integers and keeps an empty note', () => {
    const record = parseStockEntryRecord(recordJSON({ id: 9007199254740991, total_units: 2 }));
    expect(record).toEqual({ id: 9007199254740991, location_id: 1, note: '', created_by_account_id: 1,
      created_at: '2026-05-01T14:20:00Z', supplier, lines: [{ variant_id: 4, quantity: 2 }], total_units: 2 });
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.lines)).toBe(true);
    expect(Object.isFrozen(record.supplier)).toBe(true);
  });

  it('reads the supplier of the created document and refuses a document without one', () => {
    expect(parseStockEntryRecord(recordJSON()).supplier).toEqual({ id: 3, name: 'Proveedor del norte' });
    const withoutSupplier = JSON.parse(recordJSON()) as Record<string, unknown>;
    delete withoutSupplier.supplier;
    expect(() => parseStockEntryRecord(JSON.stringify(withoutSupplier))).toThrow('Respuesta inválida del servidor.');
  });

  it.each([
    ['an extra field', recordJSON({ extra: 1 })],
    ['a missing field', JSON.stringify({ id: 7, location_id: 1, note: '', created_at: '2026-05-01T14:20:00Z', lines: [{ variant_id: 4, quantity: 2 }], total_units: 2 })],
    ['an unsafe id', recordJSON({ id: 9007199254740992 })],
    ['a fractional quantity', recordJSON({ lines: [{ variant_id: 4, quantity: 1.5 }] })],
    ['an exponent quantity', '{"id":7,"location_id":1,"note":"","created_by_account_id":1,"created_at":"2026-05-01T14:20:00Z","lines":[{"variant_id":4,"quantity":1e3}],"total_units":1000}'],
    ['duplicate lines', recordJSON({ lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 4, quantity: 1 }], total_units: 3 })],
    ['an impossible date', recordJSON({ created_at: '2026-02-31T00:00:00Z' })],
    ['a date without offset', recordJSON({ created_at: '2026-05-01T14:20:00' })],
    ['a note with NUL', recordJSON({ note: 'a\u0000b' })],
    ['a note over 500 characters', recordJSON({ note: 'n'.repeat(501) })],
    ['a null supplier', recordJSON({ supplier: null })],
    ['a supplier with an extra key', recordJSON({ supplier: { ...supplier, contact: '' } })],
    ['a supplier without a name', recordJSON({ supplier: { id: 3 } })],
    ['a blank supplier name', recordJSON({ supplier: { id: 3, name: '  ' } })],
    ['a supplier name over 64 characters', recordJSON({ supplier: { id: 3, name: 'n'.repeat(65) } })],
    ['a supplier name with NUL', recordJSON({ supplier: { id: 3, name: 'a\u0000b' } })],
    ['a zero supplier id', recordJSON({ supplier: { id: 0, name: 'Proveedor del norte' } })],
  ])('rejects %s', (_, raw) => {
    expect(() => parseStockEntryRecord(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('rejects a duplicated JSON key instead of keeping the last value', () => {
    expect(() => parseStockEntryRecord('{"id":7,"id":8,"location_id":1,"note":"","created_by_account_id":1,"created_at":"2026-05-01T14:20:00Z","lines":[{"variant_id":4,"quantity":2}],"total_units":2}'))
      .toThrow('Respuesta inválida del servidor.');
  });
});

describe('stock entry error envelopes', () => {
  it('admits only the exact code for each status', () => {
    expect(parseStockEntryError('{"error":"invalid_request"}', 400)).toBe('invalid_request');
    expect(parseStockEntryError('{"error":"forbidden"}', 403)).toBe('forbidden');
    expect(parseStockEntryError('{"error":"retry_conflict"}', 409)).toBe('retry_conflict');
    expect(parseStockEntryError('{"error":"insufficient_stock"}', 409)).toBe('insufficient_stock');
    expect(parseStockEntryError('{"error":"decision_conflict"}', 409)).toBe('decision_conflict');
    expect(parseStockEntryError('{"error":"service_unavailable"}', 503)).toBe('service_unavailable');
  });

  it.each([
    ['a known code on the wrong status', '{"error":"retry_conflict"}', 400],
    ['a known code on 409 that is not admitted there', '{"error":"forbidden"}', 409],
    ['an unknown code', '{"error":"conflict"}', 409],
    ['an unlisted status', '{"error":"invalid_request"}', 500],
    ['an envelope with more than one key', '{"error":"forbidden","detail":"x"}', 403],
    ['a non JSON body', '<html>proxy</html>', 503],
    ['a non string code', '{"error":400}', 400],
  ])('rejects %s', (_, raw, status) => {
    expect(() => parseStockEntryError(raw, status)).toThrow('Respuesta inválida del servidor.');
  });

  it('maps every admitted code to a Spanish message and classifies only proven rejections as definite', () => {
    for (const codes of stockEntryAdmittedErrors.values()) {
      for (const code of codes) expect(stockEntryErrorMessages[code]).toMatch(/[áéíóúñ¿]/i);
    }
    expect(stockEntryErrorMessages.network).toContain('No se pudo conectar');
    expect(stockEntryErrorMessages.aborted).toContain('Conservamos el documento');
    expect(stockEntryErrorMessages.decision_conflict).toContain('proveedor');
    for (const code of ['invalid_request', 'forbidden', 'retry_conflict', 'insufficient_stock', 'decision_conflict'] as const) {
      expect(stockEntryFailureIsDefinite(code)).toBe(true);
    }
    for (const code of ['service_unavailable', 'invalid_response', 'network', 'aborted'] as const) {
      expect(stockEntryFailureIsDefinite(code)).toBe(false);
    }
  });
});

describe('stock entry operation key', () => {
  it('uses secure randomness in the accepted alphabet and never Math.random', () => {
    const first = newStockEntryOperationKey();
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(newStockEntryOperationKey()).not.toBe(first);
    expect(newStockEntryOperationKey(fixedRandom())).toBe('07'.repeat(16));
  });

  it('fails closed when secure randomness is unavailable', () => {
    expect(() => newStockEntryOperationKey({} as Pick<Crypto, 'getRandomValues'>)).toThrow('Secure randomness unavailable');
  });
});

describe('stock entry payload evidence', () => {
  const record = parseStockEntryRecord(recordJSON({ lines: [{ variant_id: 9, quantity: 1 }, { variant_id: 4, quantity: 2 }], total_units: 3 }));

  it('accepts a record that repeats the sent lines in any order', () => {
    expect(matchesStockEntryInput(draft({ lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 9, quantity: 1 }] }), record)).toBe(true);
  });

  it.each([
    ['a different quantity', draft({ lines: [{ variant_id: 4, quantity: 3 }, { variant_id: 9, quantity: 1 }] })],
    ['a missing line', draft({ lines: [{ variant_id: 4, quantity: 2 }] })],
    ['a different variant', draft({ lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 5, quantity: 1 }] })],
  ])('rejects %s', (_, input) => {
    expect(matchesStockEntryInput(input, record)).toBe(false);
  });

  it('rejects a total that does not add up or a record outside the warehouse', () => {
    expect(matchesStockEntryInput(draft({ lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 9, quantity: 1 }] }),
      parseStockEntryRecord(recordJSON({ lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 9, quantity: 1 }], total_units: 9 })))).toBe(false);
    expect(matchesStockEntryInput(draft(), parseStockEntryRecord(recordJSON({ location_id: 2 })))).toBe(false);
  });
});

describe('stock ingress history read contract', () => {
  const historyRow = (overrides: Record<string, unknown> = {}) => ({
    id: 7, note: 'Remito 0002', created_at: '2026-11-04T14:20:00Z', supplier: null,
    lines: 2, total_units: 18, reversed_by: null, reverses_entry_id: null, ...overrides });
  const historyJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    page: 1, page_size: 25, total_entries: 1, entries: [historyRow()], ...overrides });

  it('builds the frozen query and admits only canonical pages and sizes', () => {
    expect(stockEntryHistoryPath(1, 25)).toBe('/api/stock-entries?page=1&page_size=25');
    expect(stockEntryHistoryPath(3, 50)).toBe('/api/stock-entries?page=3&page_size=50');
    expect([...stockEntryHistoryPageSizes]).toEqual([10, 25, 50]);
    for (const size of stockEntryHistoryPageSizes) {
      expect(validStockEntryHistoryQuery(1, size)).toBe(true);
    }
    expect(validStockEntryHistoryQuery(1000000, 25)).toBe(true);
    for (const page of [0, -1, 1.5, 1000001, Number.NaN]) {
      expect(validStockEntryHistoryQuery(page, 25)).toBe(false);
    }
    for (const size of [0, 5, 15, 100, 25.5]) {
      expect(validStockEntryHistoryQuery(1, size)).toBe(false);
    }
  });

  it('builds the filtered query with only the filters that are set, before page and size', () => {
    expect(stockEntryHistoryPath(2, 10, { supplier_id: 1, from: '2026-11-01', to: '2026-11-30',
      status: 'active', q: 'remito' }))
      .toBe('/api/stock-entries?supplier_id=1&from=2026-11-01&to=2026-11-30&status=active&q=remito&page=2&page_size=10');
    expect(stockEntryHistoryPath(1, 25, { supplier_id: undefined, from: '', to: undefined, status: undefined, q: '' }))
      .toBe('/api/stock-entries?page=1&page_size=25');
    // The note search is trimmed, literal and URL-encoded as a normal query value.
    expect(stockEntryHistoryPath(1, 25, { from: '2026-11-01', q: '  Remito 50%_a+b  ' }))
      .toBe('/api/stock-entries?from=2026-11-01&q=Remito+50%25_a%2Bb&page=1&page_size=25');
    expect(stockEntryHistoryPath(1, 50, { status: 'reversed' }))
      .toBe('/api/stock-entries?status=reversed&page=1&page_size=50');
    expect(validStockEntryHistoryQuery(1, 25, { supplier_id: 1, from: '2026-11-01', to: '2026-11-01',
      status: 'active', q: 'remito' })).toBe(true);
  });

  it.each([
    ['a zero supplier', { supplier_id: 0 }],
    ['a negative supplier', { supplier_id: -1 }],
    ['a fractional supplier', { supplier_id: 1.5 }],
    ['an unsafe supplier', { supplier_id: Number.MAX_SAFE_INTEGER + 1 }],
    ['a string supplier', { supplier_id: '1' as unknown as number }],
    ['a malformed from date', { from: '2026-2-1' }],
    ['an impossible from date', { from: '2026-02-30' }],
    ['a timestamp instead of a from date', { from: '2026-11-01T00:00:00Z' }],
    ['a malformed to date', { to: '2026-11-31' }],
    ['a range whose from is later than its to', { from: '2026-11-02', to: '2026-11-01' }],
    ['an unknown status', { status: 'vigente' as unknown as 'active' }],
    ['an all status', { status: 'all' as unknown as 'active' }],
    ['a blank note search', { q: '   ' }],
    ['a note search with NUL', { q: 'a\u0000b' }],
    ['a note search over 128 characters', { q: 'ñ'.repeat(129) }],
  ])('rejects %s in the history query', (_, filters) => {
    expect(validStockEntryHistoryQuery(1, 25, filters)).toBe(false);
    expect(() => stockEntryHistoryPath(1, 25, filters)).toThrow('Respuesta inválida del servidor.');
  });

  it('admits the 128 character note search boundary and a one-day range', () => {
    const q = 'ñ'.repeat(128);
    expect(validStockEntryHistoryQuery(1, 25, { q })).toBe(true);
    expect(stockEntryHistoryPath(1, 25, { from: '2026-11-01', to: '2026-11-01', q }))
      .toBe(`/api/stock-entries?from=2026-11-01&to=2026-11-01&q=${encodeURIComponent(q).replace(/%20/g, '+')}&page=1&page_size=25`);
  });

  it('keeps every number lossless and freezes the page and its rows', () => {
    const page = parseStockEntryHistory(JSON.stringify({
      page: 2, page_size: 10, total_entries: 12,
      entries: [historyRow({ id: 9007199254740990, total_units: -3, reversed_by: 9007199254740991, note: '' }),
        historyRow({ id: 8, lines: 1, total_units: 1 })],
    }));
    expect(page).toEqual({ page: 2, page_size: 10, total_entries: 12, entries: [
      { id: 9007199254740990, note: '', created_at: '2026-11-04T14:20:00Z', supplier: null,
        lines: 2, total_units: -3, reversed_by: 9007199254740991, reverses_entry_id: null },
      { id: 8, note: 'Remito 0002', created_at: '2026-11-04T14:20:00Z', supplier: null,
        lines: 1, total_units: 1, reversed_by: null, reverses_entry_id: null },
    ] });
    expect(Object.isFrozen(page)).toBe(true);
    expect(Object.isFrozen(page.entries)).toBe(true);
    expect(Object.isFrozen(page.entries[0])).toBe(true);
  });

  it('parses a counter-entry with its reversal target and keeps an ingress target null', () => {
    const page = parseStockEntryHistory(JSON.stringify({
      page: 1, page_size: 25, total_entries: 2,
      entries: [
        historyRow({ id: 10, note: '', lines: 2, total_units: -18, reverses_entry_id: 7 }),
        historyRow({ id: 7 }),
      ],
    }));
    expect(page.entries[0]).toEqual({ id: 10, note: '', created_at: '2026-11-04T14:20:00Z', supplier: null,
      lines: 2, total_units: -18, reversed_by: null, reverses_entry_id: 7 });
    expect(page.entries[1].reverses_entry_id).toBeNull();
    expect(Object.isFrozen(page)).toBe(true);
    expect(Object.isFrozen(page.entries)).toBe(true);
    expect(Object.isFrozen(page.entries[0])).toBe(true);
  });

  it('keeps the supplier of a new document and the null of a historical one', () => {
    const page = parseStockEntryHistory(historyJSON({ total_entries: 2,
      entries: [historyRow({ id: 8, supplier }), historyRow()] }));
    expect(page.entries[0].supplier).toEqual({ id: 3, name: 'Proveedor del norte' });
    expect(page.entries[1].supplier).toBeNull();
    expect(Object.isFrozen(page.entries[0].supplier)).toBe(true);
  });

  it('parses an empty page beyond the last one', () => {
    const page = parseStockEntryHistory(historyJSON({ page: 1000000, page_size: 50, total_entries: 3, entries: [] }));
    expect(page.entries).toEqual([]);
    expect(page.total_entries).toBe(3);
  });

  it('parses the filtered total of a page with no matching documents', () => {
    const page = parseStockEntryHistory(historyJSON({ page: 1, page_size: 25, total_entries: 0, entries: [] }));
    expect(page).toEqual({ page: 1, page_size: 25, total_entries: 0, entries: [] });
    expect(Object.isFrozen(page)).toBe(true);
    expect(Object.isFrozen(page.entries)).toBe(true);
  });

  it.each([
    ['an extra page field', historyJSON({ extra: 1 })],
    ['a missing page field', JSON.stringify({ page_size: 25, total_entries: 1, entries: [historyRow()] })],
    ['a zero page', historyJSON({ page: 0 })],
    ['a page above the bound', historyJSON({ page: 1000001 })],
    ['a padded page', '{"page":01,"page_size":25,"total_entries":1,"entries":[]}'],
    ['a page size outside the contract', historyJSON({ page_size: 15 })],
    ['a negative total', historyJSON({ total_entries: -1 })],
    ['entries that are not an array', historyJSON({ entries: {} })],
    ['more rows than the page size', historyJSON({ page_size: 10, total_entries: 11,
      entries: [historyRow({ id: 20 }), historyRow({ id: 19 }), historyRow({ id: 18 }), historyRow({ id: 17 }), historyRow({ id: 16 }),
        historyRow({ id: 15 }), historyRow({ id: 14 }), historyRow({ id: 13 }), historyRow({ id: 12 }), historyRow({ id: 11 }),
        historyRow({ id: 10 })] })],
    ['a page whose rows exceed the total', historyJSON({ page: 2, page_size: 10, total_entries: 5, entries: [historyRow({ id: 3 })] })],
    ['an extra row field', historyJSON({ entries: [historyRow({ variant_id: 4 })] })],
    ['a missing row field', historyJSON({ entries: [{ id: 7, note: 'Remito 0002', created_at: '2026-11-04T14:20:00Z', supplier: null, lines: 2, total_units: 18, reversed_by: null }] })],
    ['a row without a supplier key', historyJSON({ entries: [{ id: 7, note: 'Remito 0002', created_at: '2026-11-04T14:20:00Z', lines: 2, total_units: 18, reversed_by: null, reverses_entry_id: null }] })],
    ['a row without a reversal target key', historyJSON({ entries: [{ id: 7, note: 'Remito 0002', created_at: '2026-11-04T14:20:00Z', supplier: null, lines: 2, total_units: 18, reversed_by: null }] })],
    ['a row supplier with an extra key', historyJSON({ entries: [historyRow({ supplier: { ...supplier, retired: false } })] })],
    ['a row supplier without a name', historyJSON({ entries: [historyRow({ supplier: { id: 3 } })] })],
    ['a row supplier with a zero id', historyJSON({ entries: [historyRow({ supplier: { id: 0, name: 'Proveedor del norte' } })] })],
    ['an unsafe id', historyJSON({ entries: [historyRow({ id: 9007199254740992 })] })],
    ['a zero id', historyJSON({ entries: [historyRow({ id: 0 })] })],
    ['rows out of order', historyJSON({ total_entries: 2, entries: [historyRow({ id: 7 }), historyRow({ id: 9 })] })],
    ['a repeated row', historyJSON({ total_entries: 2, entries: [historyRow({ id: 7 }), historyRow({ id: 7 })] })],
    ['zero lines', historyJSON({ entries: [historyRow({ lines: 0 })] })],
    ['more lines than a document admits', historyJSON({ entries: [historyRow({ lines: 191 })] })],
    ['a fractional quantity total', historyJSON({ entries: [historyRow({ total_units: 1.5 })] })],
    ['an exponent total', '{"page":1,"page_size":25,"total_entries":1,"entries":[{"id":7,"note":"","created_at":"2026-11-04T14:20:00Z","lines":1,"total_units":1e3,"reversed_by":null}]}'],
    ['a total above one document', historyJSON({ entries: [historyRow({ total_units: 190000001 })] })],
    ['a total below one document', historyJSON({ entries: [historyRow({ total_units: -190000001 })] })],
    ['a reversal that is not later', historyJSON({ entries: [historyRow({ id: 7, reversed_by: 7 })] })],
    ['a zero reversal id', historyJSON({ entries: [historyRow({ id: 7, reversed_by: 0 })] })],
    ['a string reversal id', historyJSON({ entries: [historyRow({ id: 7, reversed_by: '9' })] })],
    ['a reversal target that is not earlier', historyJSON({ entries: [historyRow({ id: 7, reverses_entry_id: 7 })] })],
    ['a zero reversal target', historyJSON({ entries: [historyRow({ id: 7, reverses_entry_id: 0 })] })],
    ['a string reversal target', historyJSON({ entries: [historyRow({ id: 7, reverses_entry_id: '5' })] })],
    ['an impossible date', historyJSON({ entries: [historyRow({ created_at: '2026-02-31T00:00:00Z' })] })],
    ['a note with NUL', historyJSON({ entries: [historyRow({ note: 'a\u0000b' })] })],
    ['a note over 500 characters', historyJSON({ entries: [historyRow({ note: 'n'.repeat(501) })] })],
    ['a duplicated JSON key', '{"page":1,"page":2,"page_size":25,"total_entries":0,"entries":[]}'],
    ['a non JSON body', '<html>proxy</html>'],
  ])('rejects %s', (_, raw) => {
    expect(() => parseStockEntryHistory(raw)).toThrow('Respuesta inválida del servidor.');
  });
});

const productRowJSON = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 210, catalog_entry_id: 97, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L',
  battery: null, fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
  existing: 8, reserved: 0, available: 8, ...overrides });
const productCatalogJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  location: { id: 1, name: 'Almacén' }, items: [productRowJSON()], page: 1, page_size: 50, total_variants: 1, ...overrides });

describe('stock catalog read contract', () => {
  it('reuses the inventory query with the warehouse, the document kind, first page and fifty rows', () => {
    expect(stockCatalogPath('', 'battery')).toBe('/api/inventory?location_id=1&page=1&page_size=50&kind=battery');
    expect(stockCatalogPath('NS40ZL', 'battery')).toBe('/api/inventory?location_id=1&page=1&page_size=50&kind=battery&search=NS40ZL');
    expect(stockCatalogPath('', 'other')).toBe('/api/inventory?location_id=1&page=1&page_size=50&kind=other');
    expect(stockCatalogPath('Agua acidulada', 'other')).toBe('/api/inventory?location_id=1&page=1&page_size=50&kind=other&search=Agua+acidulada');
  });

  it('parses the existing inventory payload of the document kind and refuses another location, page or size', () => {
    const items = parseStockCatalog(catalogJSON(), 'battery');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ variant_id: 4, catalog_entry_id: 2, existing: 14n,
      battery: { brand: 'TOYO', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' } });
    expect(Object.isFrozen(items)).toBe(true);
    expect(() => parseStockCatalog(catalogJSON({ location: { id: 2, name: 'Sucursal A' } }), 'battery')).toThrow('Respuesta inválida del servidor.');
    expect(() => parseStockCatalog(catalogJSON({ page: 2 }), 'battery')).toThrow('Respuesta inválida del servidor.');
    expect(() => parseStockCatalog(catalogJSON({ page_size: 10 }), 'battery')).toThrow('Respuesta inválida del servidor.');
  });

  it('parses the product catalog with the name, the detail and the typed fields of every row', () => {
    const rows = parseStockCatalog(productCatalogJSON(), 'other');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ variant_id: 210, catalog_entry_id: 97, kind: 'other', name: 'Agua acidulada',
      detail: 'volumen en L: 5 L', battery: null,
      fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
      existing: 8n, reserved: 0n, available: 8n });
    expect(Object.isFrozen(rows[0])).toBe(true);
  });

  it.each([
    ['a battery row in the product catalog', productCatalogJSON({ items: [JSON.parse(catalogJSON()).items[0]] })],
    ['a product row in the battery catalog', catalogJSON({ items: [productRowJSON()] })],
  ])('refuses %s: the catalog answers the document kind only', (_, raw) => {
    expect(() => parseStockCatalog(raw, raw === productCatalogJSON({ items: [JSON.parse(catalogJSON()).items[0]] }) ? 'other' : 'battery'))
      .toThrow('Respuesta inválida del servidor.');
  });
});

describe('supplier read contract of the ingress screen', () => {
  const supplierChoiceJSON = (overrides: Record<string, unknown> = {}) => ({
    id: 3, name: 'Proveedor del norte', contact: '', retired: false,
    kinds: ['battery', 'other'], offers: 4, ...overrides });
  const supplierListJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    suppliers: [supplierChoiceJSON()], page: 1, page_size: 50, total_suppliers: 1, ...overrides });
  const batteryEntry = (overrides: Record<string, unknown> = {}) => ({
    variant_id: 4, catalog_entry_id: 2, kind: 'battery', name: 'TOYO · NS40ZL', detail: '35 Ah · L',
    battery: { brand: 'TOYO', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' }, fields: null, stock: 7, ...overrides });
  const productEntry = (overrides: Record<string, unknown> = {}) => ({
    variant_id: 210, catalog_entry_id: 97, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L',
    battery: null, fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }], stock: 0, ...overrides });
  const supplierCatalogJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    items: [batteryEntry()], page_size: 500, ...overrides });
  // The exact body the API answers for a supplier that offers 33 battery entries,
  // captured from the real handler in internal/httpapi
  // TestSuppliersOfferedVariantsAtOperatorVolume: the envelope, the page size and
  // every row value are the server's own, so the decoder is exercised on the reply
  // the operator's screen actually received.
  const operatorSupplierCatalogJSON = () => JSON.stringify({
    items: Array.from({ length: 66 }, (_, index) => {
      const model = `12N24-${String(Math.floor(index / 2) + 1).padStart(2, '0')}`;
      const polarity = index % 2 === 0 ? 'L' : 'R';
      return { variant_id: 194 + index, catalog_entry_id: 98 + Math.floor(index / 2), kind: 'battery',
        name: `CAR · ${model}`, detail: `35 Ah · ${polarity}`,
        battery: { brand: 'CAR', model, capacity_ah: '35', polarity }, fields: null, stock: index };
    }),
    page_size: 500,
  });

  it('builds the frozen supplier list path and the catalogue path of one supplier', () => {
    expect(stockSupplierPageSize).toBe(50);
    expect(stockSupplierListPath(1, stockSupplierPageSize)).toBe('/api/suppliers?page=1&page_size=50');
    expect(supplierCatalogPath(3, 'battery', '')).toBe('/api/suppliers/3/catalog?kind=battery');
    expect(supplierCatalogPath(3, 'other', 'Agua acidulada'))
      .toBe('/api/suppliers/3/catalog?kind=other&search=Agua+acidulada');
    // The picker is that supplier's catalogue only: a non-canonical supplier never builds a path.
    for (const id of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
      expect(() => supplierCatalogPath(id, 'battery', '')).toThrow('Respuesta inválida del servidor.');
    }
    expect(() => supplierCatalogPath(3, 'battery', 'x'.repeat(129))).toThrow('Respuesta inválida del servidor.');
    expect(() => stockSupplierListPath(0, 50)).toThrow('Respuesta inválida del servidor.');
    expect(() => stockSupplierListPath(1, 51)).toThrow('Respuesta inválida del servidor.');
  });

  it('reads every page the frozen supplier query publishes, never only the first one', () => {
    // page and page_size are the whole query of that read: it has no search, so the
    // only way to reach a supplier that sorts after the first page is to walk them.
    expect(stockSupplierPageCount(0)).toBe(0);
    expect(stockSupplierPageCount(1)).toBe(1);
    expect(stockSupplierPageCount(stockSupplierPageSize)).toBe(1);
    expect(stockSupplierPageCount(stockSupplierPageSize + 1)).toBe(2);
    // The operator's warehouse: 161 suppliers are four pages, the last one holding one row.
    expect(stockSupplierPageCount(161)).toBe(4);
    for (const total of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => stockSupplierPageCount(total)).toThrow('Respuesta inválida del servidor.');
    }
    // Every page of that walk is a page the contract admits.
    for (let page = 1; page <= stockSupplierPageCount(161); page += 1) {
      expect(validStockSupplierQuery(page, stockSupplierPageSize)).toBe(true);
    }
  });

  it('joins every published page of suppliers into the one list the picker shows', () => {
    const rows = (from: number, count: number) => Array.from({ length: count }, (_, index) => supplierChoiceJSON({
      id: from + index, name: `Proveedor ${from + index}` }));
    const page = (number: number, suppliers: readonly Record<string, unknown>[]) => parseSupplierList(JSON.stringify({
      suppliers, page: number, page_size: 50, total_suppliers: 161 }));
    const choices = stockSupplierChoices([
      page(1, rows(100, 50)), page(2, rows(150, 50)), page(3, rows(200, 50)), page(4, rows(250, 11))]);
    // The 161 published suppliers reach the control, in the order the read listed them:
    // the supplier that sorts after the first fifty is selectable like the first one.
    expect(choices).toHaveLength(161);
    expect(choices[0]).toMatchObject({ id: 100, name: 'Proveedor 100' });
    expect(choices[49]).toMatchObject({ id: 149 });
    expect(choices[50]).toMatchObject({ id: 150 });
    expect(choices[160]).toMatchObject({ id: 260 });
    expect(Object.isFrozen(choices)).toBe(true);
    expect(stockSupplierChoices([])).toEqual([]);
    // A supplier created while the pages are being read shifts a row across a page
    // boundary: the read lists it twice and the control carries it exactly once.
    const shifted = stockSupplierChoices([page(1, rows(100, 50)), page(2, [...rows(149, 1), ...rows(151, 1)])]);
    expect(shifted).toHaveLength(51);
    expect(shifted[49]).toMatchObject({ id: 149 });
    expect(shifted[50]).toMatchObject({ id: 151 });
  });

  it('walks every page of the supplier read and stops at the total the server counted', async () => {
    const asked: number[] = [];
    const read = async (page: number, pageSize: number): Promise<SupplierListPage> => {
      asked.push(page);
      const from = 100 + (page - 1) * pageSize;
      const rows = page === 4 ? 11 : pageSize;
      return parseSupplierList(JSON.stringify({ page, page_size: pageSize, total_suppliers: 161,
        suppliers: Array.from({ length: rows }, (_, index) => supplierChoiceJSON({ id: from + index,
          name: `Proveedor ${from + index}` })) }));
    };
    const choices = await readStockSupplierChoices(read);
    // Four requests, each the widest page the contract admits: 161 suppliers are 4 pages.
    expect(asked).toEqual([1, 2, 3, 4]);
    expect(choices).toHaveLength(161);
    expect(choices[0]).toMatchObject({ id: 100 });
    expect(choices[160]).toMatchObject({ id: 260, name: 'Proveedor 260' });
    // A warehouse that fits in one page costs one request, as before.
    const single: number[] = [];
    const onePage = await readStockSupplierChoices(async (page, pageSize) => {
      single.push(page);
      return parseSupplierList(JSON.stringify({ page, page_size: pageSize, total_suppliers: 3,
        suppliers: [1, 2, 3].map(id => supplierChoiceJSON({ id })) }));
    });
    expect(single).toEqual([1]);
    expect(onePage).toHaveLength(3);
  });

  it('follows a total that grows while the list is read and stops on a page that comes back empty', async () => {
    const walk = async (stated: readonly { total: number; rows: number }[]) => {
      const asked: number[] = [];
      const choices = await readStockSupplierChoices(async (page, pageSize): Promise<SupplierListPage> => {
        asked.push(page);
        const current = stated[page - 1];
        if (current === undefined) throw new Error('la pantalla pidió una página que el servidor no publicó');
        const from = 100 + (page - 1) * pageSize;
        return parseSupplierList(JSON.stringify({ page, page_size: pageSize,
          total_suppliers: current.total, suppliers: Array.from({ length: current.rows },
            (_, index) => supplierChoiceJSON({ id: from + index })) }));
      });
      return { asked, choices };
    };
    // A supplier created after the first page was read raises the total: the walk
    // follows the newest one instead of stopping at the total it read first.
    const grown = await walk([{ total: 100, rows: 50 }, { total: 161, rows: 50 },
      { total: 161, rows: 50 }, { total: 161, rows: 11 }]);
    expect(grown.asked).toEqual([1, 2, 3, 4]);
    expect(grown.choices).toHaveLength(161);
    // A total that promises pages the read no longer serves ends the walk on the
    // empty page instead of a request loop.
    const shrunk = await walk([{ total: 161, rows: 50 }, { total: 161, rows: 0 }]);
    expect(shrunk.asked).toEqual([1, 2]);
    expect(shrunk.choices).toHaveLength(50);
  });

  it('fails the whole picker instead of publishing a half read supplier list', async () => {
    await expect(readStockSupplierChoices(async page => {
      if (page === 1) {
        return parseSupplierList(JSON.stringify({ page: 1, page_size: 50, total_suppliers: 161,
          suppliers: Array.from({ length: 50 }, (_, index) => supplierChoiceJSON({ id: 100 + index })) }));
      }
      throw new Error('network');
    })).rejects.toThrow('network');
  });

  it('parses the supplier list with its offer count, its kinds and its retirement', () => {
    const page = parseSupplierList(supplierListJSON({ total_suppliers: 2, suppliers: [
      supplierChoiceJSON({ kinds: ['other', 'battery'] }),
      supplierChoiceJSON({ id: 4, name: 'Baterías Sur', retired: true, kinds: [], offers: 0, contact: 'Interno 42' }),
    ] }));
    expect(page).toMatchObject({ page: 1, page_size: 50, total_suppliers: 2 });
    // The kinds are kept in the order the screen offers them, never the wire order.
    expect(page.suppliers[0]).toEqual({ id: 3, name: 'Proveedor del norte', contact: '', retired: false,
      kinds: ['battery', 'other'], offers: 4 });
    expect(page.suppliers[1]).toMatchObject({ id: 4, retired: true, kinds: [], offers: 0 });
    expect(Object.isFrozen(page)).toBe(true);
    expect(Object.isFrozen(page.suppliers)).toBe(true);
    expect(Object.isFrozen(page.suppliers[0])).toBe(true);
    expect(Object.isFrozen(page.suppliers[0].kinds)).toBe(true);
  });

  it.each([
    ['an extra page field', supplierListJSON({ extra: 1 })],
    ['a missing page field', JSON.stringify({ suppliers: [supplierChoiceJSON()], page: 1, page_size: 50 })],
    ['a zero page', supplierListJSON({ page: 0 })],
    ['a page size outside the contract', supplierListJSON({ page_size: 0 })],
    ['a page size above the requested one', supplierListJSON({ page_size: 51 })],
    ['a negative total', supplierListJSON({ total_suppliers: -1 })],
    ['suppliers that are not an array', supplierListJSON({ suppliers: {} })],
    ['more suppliers than the page size', supplierListJSON({ page_size: 1, total_suppliers: 3,
      suppliers: [supplierChoiceJSON(), supplierChoiceJSON({ id: 4 })] })],
    ['a page whose suppliers exceed the total', supplierListJSON({ page: 2, total_suppliers: 1 })],
    ['an extra supplier field', supplierListJSON({ suppliers: [supplierChoiceJSON({ offers_list: [] })] })],
    ['a missing supplier field', supplierListJSON({ suppliers: [{ id: 3, name: 'Proveedor del norte', contact: '',
      retired: false, kinds: ['battery'] }] })],
    ['a retired supplier listed first', supplierListJSON({ total_suppliers: 2, suppliers: [
      supplierChoiceJSON({ retired: true }), supplierChoiceJSON({ id: 4 })] })],
    ['a repeated supplier', supplierListJSON({ total_suppliers: 2, suppliers: [supplierChoiceJSON(), supplierChoiceJSON()] })],
    ['a non boolean retirement', supplierListJSON({ suppliers: [supplierChoiceJSON({ retired: 'no' })] })],
    ['an unknown kind', supplierListJSON({ suppliers: [supplierChoiceJSON({ kinds: ['battery', 'gift'] })] })],
    ['a repeated kind', supplierListJSON({ suppliers: [supplierChoiceJSON({ kinds: ['battery', 'battery'] })] })],
    ['kinds that are not an array', supplierListJSON({ suppliers: [supplierChoiceJSON({ kinds: 'battery' })] })],
    ['offers without a kind', supplierListJSON({ suppliers: [supplierChoiceJSON({ kinds: [], offers: 2 })] })],
    ['kinds without offers', supplierListJSON({ suppliers: [supplierChoiceJSON({ offers: 0 })] })],
    ['a negative offer count', supplierListJSON({ suppliers: [supplierChoiceJSON({ offers: -1 })] })],
    ['a blank name', supplierListJSON({ suppliers: [supplierChoiceJSON({ name: '  ' })] })],
    ['a name with NUL', supplierListJSON({ suppliers: [supplierChoiceJSON({ name: 'norte\u0000' })] })],
    ['a name over 64 characters', supplierListJSON({ suppliers: [supplierChoiceJSON({ name: 'n'.repeat(65) })] })],
    ['a contact over 200 characters', supplierListJSON({ suppliers: [supplierChoiceJSON({ contact: 'c'.repeat(201) })] })],
    ['a contact with NUL', supplierListJSON({ suppliers: [supplierChoiceJSON({ contact: 'a\u0000b' })] })],
    ['a zero supplier id', supplierListJSON({ suppliers: [supplierChoiceJSON({ id: 0 })] })],
    ['a duplicated JSON key', '{"suppliers":[],"page":1,"page":2,"page_size":50,"total_suppliers":0}'],
    ['a non JSON body', '<html>proxy</html>'],
  ])('rejects a supplier list with %s', (_, raw) => {
    expect(() => parseSupplierList(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('parses the catalogue of one supplier with its typed identity and current stock', () => {
    const items = parseSupplierCatalog(supplierCatalogJSON(), 'battery');
    expect(items).toEqual([{ variant_id: 4, catalog_entry_id: 2, kind: 'battery', name: 'TOYO · NS40ZL',
      detail: '35 Ah · L', battery: { brand: 'TOYO', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' }, fields: null,
      stock: 7 }]);
    expect(Object.isFrozen(items)).toBe(true);
    expect(Object.isFrozen(items[0])).toBe(true);
    const products = parseSupplierCatalog(supplierCatalogJSON({ items: [productEntry()] }), 'other');
    expect(products[0]).toMatchObject({ variant_id: 210, catalog_entry_id: 97, kind: 'other', battery: null, stock: 0 });
    expect(stockSupplierMaxCatalogPageSize).toBe(500);
  });

  it('parses the operator volume: 33 offered entries as one page of 66 variants', () => {
    // The frozen contract binds no page size below the one the server publishes, and
    // this is exactly the reply the reported screen refused.
    const items = parseSupplierCatalog(operatorSupplierCatalogJSON(), 'battery');
    expect(items).toHaveLength(66);
    expect(items[0]).toMatchObject({ variant_id: 194, catalog_entry_id: 98, kind: 'battery',
      name: 'CAR · 12N24-01', detail: '35 Ah · L' });
    expect(items[65]).toMatchObject({ variant_id: 259, catalog_entry_id: 130, detail: '35 Ah · R', stock: 65 });
    // The published bound itself, which is the whole defect: page_size 500 with a
    // single row was refused while the decoder's bound was smaller.
    expect(parseSupplierCatalog(supplierCatalogJSON({ page_size: 500 }), 'battery')).toHaveLength(1);
  });

  it.each([
    ['an extra field', supplierCatalogJSON({ extra: 1 })],
    ['a missing page size', JSON.stringify({ items: [batteryEntry()] })],
    ['a zero page size', supplierCatalogJSON({ page_size: 0 })],
    ['a page size above the published bound', supplierCatalogJSON({ page_size: 501 })],
    ['more items than the page size', supplierCatalogJSON({ page_size: 1, items: [batteryEntry(), batteryEntry({ variant_id: 9 })] })],
    ['items that are not an array', supplierCatalogJSON({ items: {} })],
    ['an extra item field', supplierCatalogJSON({ items: [batteryEntry({ existing: 14 })] })],
    ['a row without stock', supplierCatalogJSON({ items: [{ variant_id: 4, catalog_entry_id: 2, kind: 'battery',
      name: 'TOYO · NS40ZL', detail: '35 Ah · L', battery: { brand: 'TOYO', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' },
      fields: null }] })],
    ['a negative stock', supplierCatalogJSON({ items: [batteryEntry({ stock: -1 })] })],
    ['a fractional stock', supplierCatalogJSON({ items: [batteryEntry({ stock: 1.5 })] })],
    ['a string stock', supplierCatalogJSON({ items: [batteryEntry({ stock: '7' })] })],
    ['a missing catalogue entry', supplierCatalogJSON({ items: [{ variant_id: 4, kind: 'battery', name: 'TOYO · NS40ZL',
      detail: '35 Ah · L', battery: { brand: 'TOYO', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' }, fields: null, stock: 0 }] })],
    ['a zero catalogue entry', supplierCatalogJSON({ items: [batteryEntry({ catalog_entry_id: 0 })] })],
    ['a repeated variant', supplierCatalogJSON({ items: [batteryEntry(), batteryEntry()] })],
    ['a row of the other kind', supplierCatalogJSON({ items: [productEntry()] })],
    ['an unknown kind', supplierCatalogJSON({ items: [batteryEntry({ kind: 'gift' })] })],
    ['a non JSON body', '<html>proxy</html>'],
  ])('rejects a supplier catalogue with %s', (_, raw) => {
    expect(() => parseSupplierCatalog(raw, 'battery')).toThrow('Respuesta inválida del servidor.');
  });

  it('admits only the variants of the chosen supplier catalogue into a draft', () => {
    const items: readonly SupplierCatalogRow[] = parseSupplierCatalog(supplierCatalogJSON(), 'battery');
    const offered = offeredStockEntryVariantIDs(items);
    expect([...offered]).toEqual([4]);
    // A line the supplier does not offer is named, so the screen can refuse it.
    expect(unofferedStockEntryVariantIDs(offered, [4])).toEqual([]);
    expect(unofferedStockEntryVariantIDs(offered, [4, 9])).toEqual([9]);
    expect(stockSupplierNoOffers).toBe('Este proveedor no tiene productos asignados. Asigná sus productos en Catálogo → Proveedores y volvé a intentar.');
  });

  it('admits only the exact supplier read error code for each status', () => {
    expect(parseStockSupplierError('{"error":"invalid_request"}', 400)).toBe('invalid_request');
    expect(parseStockSupplierError('{"error":"unauthenticated"}', 401)).toBe('unauthenticated');
    expect(parseStockSupplierError('{"error":"forbidden"}', 403)).toBe('forbidden');
    expect(parseStockSupplierError('{"error":"service_unavailable"}', 503)).toBe('service_unavailable');
    for (const codes of stockSupplierAdmittedErrors.values()) {
      expect(codes.length).toBeGreaterThan(0);
    }
    for (const [raw, status] of [
      ['{"error":"not_found"}', 404], ['{"error":"retry_conflict"}', 409],
      ['{"error":"forbidden","detail":"x"}', 403], ['<html>proxy</html>', 503],
    ] as const) {
      expect(() => parseStockSupplierError(raw, status)).toThrow('Respuesta inválida del servidor.');
    }
  });
});

describe('stock counter-entry contract', () => {
  const reversible = (overrides: Partial<StockEntryHistoryRow> = {}): StockEntryHistoryRow => ({
    id: 7, note: 'Remito 0002', created_at: '2026-11-04T14:20:00Z', supplier: null, lines: 2, total_units: 18,
    reversed_by: null, reverses_entry_id: null, ...overrides });
  const counterJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    id: 9, location_id: 1, note: '', created_by_account_id: 1, created_at: '2026-11-04T14:21:00Z',
    supplier, lines: [{ variant_id: 1, quantity: -4 }, { variant_id: 2, quantity: -14 }], total_units: -18, ...overrides });

  it('canonicalizes the mandatory reason and keeps the exact payload', () => {
    expect(canonicalStockEntryReversalInput({ operation_key: 'warehouse_key_0001', reason: '  error de carga  ' }))
      .toEqual({ operation_key: 'warehouse_key_0001', reason: 'error de carga' });
    expect(JSON.stringify(canonicalStockEntryReversalInput({ operation_key: 'warehouse_key_0001', reason: ' error de carga ' })))
      .toBe('{"operation_key":"warehouse_key_0001","reason":"error de carga"}');
    expect(canonicalStockEntryReversalReason('ñ'.repeat(500))).toBe('ñ'.repeat(500));
  });

  it.each([
    ['an empty reason', { operation_key: 'warehouse_key_0001', reason: '' }],
    ['a blank reason', { operation_key: 'warehouse_key_0001', reason: '   \n' }],
    ['a reason over 500 characters', { operation_key: 'warehouse_key_0001', reason: 'ñ'.repeat(501) }],
    ['a reason with NUL', { operation_key: 'warehouse_key_0001', reason: 'a\u0000b' }],
    ['a short operation key', { operation_key: 'k'.repeat(15), reason: 'motivo' }],
    ['an operation key outside the alphabet', { operation_key: 'k'.repeat(30) + '.bad', reason: 'motivo' }],
    ['an unknown field', { operation_key: 'warehouse_key_0001', reason: 'motivo', lines: [] }],
  ])('rejects %s', (_, input) => {
    expect(() => canonicalStockEntryReversalInput(input as unknown as StockEntryReversalInput))
      .toThrow('Contra-asiento inválido.');
  });

  it('builds the frozen reversal path and admits only a canonical target id', () => {
    expect(stockEntryReversalPath(7)).toBe('/api/stock-entries/7/reverse');
    expect(stockEntryReversalPath(9007199254740991)).toBe('/api/stock-entries/9007199254740991/reverse');
    for (const id of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => stockEntryReversalPath(id)).toThrow('Contra-asiento inválido.');
    }
  });

  it('parses a counter-entry with negative lines and a negative total', () => {
    const record = parseStockEntryReversalRecord(counterJSON());
    expect(record).toEqual({ id: 9, location_id: 1, note: '', created_by_account_id: 1,
      created_at: '2026-11-04T14:21:00Z', supplier,
      lines: [{ variant_id: 1, quantity: -4 }, { variant_id: 2, quantity: -14 }], total_units: -18 });
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.lines)).toBe(true);
  });

  it.each([
    ['a positive line', counterJSON({ lines: [{ variant_id: 1, quantity: 4 }, { variant_id: 2, quantity: -14 }] })],
    ['a zero line', counterJSON({ lines: [{ variant_id: 1, quantity: 0 }, { variant_id: 2, quantity: -18 }] })],
    ['a positive total', counterJSON({ total_units: 18 })],
    ['a zero total', counterJSON({ total_units: 0 })],
    ['a total that does not add up', counterJSON({ total_units: -9 })],
    ['an extra field', counterJSON({ reason: 'error de carga' })],
    ['a note', counterJSON({ note: 'Remito 0002' })],
    ['a duplicated JSON key', '{"id":9,"id":10,"location_id":1,"note":"","created_by_account_id":1,"created_at":"2026-11-04T14:21:00Z","lines":[{"variant_id":1,"quantity":-1}],"total_units":-1}'],
  ])('rejects a counter-entry with %s', (_, raw) => {
    expect(() => parseStockEntryReversalRecord(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('proves the counter-entry is the exact negation of the listed document', () => {
    const record = parseStockEntryReversalRecord(counterJSON());
    expect(matchesStockEntryReversal(reversible(), record)).toBe(true);
    expect(matchesStockEntryReversal(reversible({ lines: 1 }), record)).toBe(false);
    expect(matchesStockEntryReversal(reversible({ total_units: 9 }), record)).toBe(false);
    expect(matchesStockEntryReversal(reversible({ total_units: -18 }), record)).toBe(false);
    expect(matchesStockEntryReversal(reversible(), parseStockEntryReversalRecord(counterJSON({ location_id: 2 })))).toBe(false);
  });

  it('offers the action only on documents that have no counter-entry yet', () => {
    expect(stockEntryReversible(reversible())).toBe(true);
    expect(stockEntryReversible(reversible({ reversed_by: 9 }))).toBe(false);
    // A counter-entry is never reversible: it reverses another document and its lines are negative.
    expect(stockEntryReversible(reversible({ reverses_entry_id: 5 }))).toBe(false);
    expect(stockEntryReversible(reversible({ total_units: -18 }))).toBe(false);
  });

  it('admits only the exact reversal error code for each status', () => {
    expect(parseStockEntryReversalError('{"error":"invalid_request"}', 400)).toBe('invalid_request');
    expect(parseStockEntryReversalError('{"error":"unauthenticated"}', 401)).toBe('unauthenticated');
    expect(parseStockEntryReversalError('{"error":"forbidden"}', 403)).toBe('forbidden');
    expect(parseStockEntryReversalError('{"error":"not_found"}', 404)).toBe('not_found');
    expect(parseStockEntryReversalError('{"error":"decision_conflict"}', 409)).toBe('decision_conflict');
    expect(parseStockEntryReversalError('{"error":"retry_conflict"}', 409)).toBe('retry_conflict');
    expect(parseStockEntryReversalError('{"error":"insufficient_stock"}', 409)).toBe('insufficient_stock');
    expect(parseStockEntryReversalError('{"error":"service_unavailable"}', 503)).toBe('service_unavailable');
  });

  it.each([
    ['the creation code set on a reversal status', '{"error":"retry_conflict"}', 403],
    ['a reversal code on the creation status', '{"error":"unauthenticated"}', 400],
    ['an unknown code', '{"error":"stale"}', 409],
    ['an unlisted status', '{"error":"not_found"}', 200],
    ['an envelope with more than one key', '{"error":"forbidden","detail":"x"}', 403],
    ['a non JSON body', '<html>proxy</html>', 503],
  ])('rejects %s', (_, raw, status) => {
    expect(() => parseStockEntryReversalError(raw, status)).toThrow('Respuesta inválida del servidor.');
  });

  it('maps every reversal code to a clear Spanish message and names the stock cause', () => {
    for (const codes of stockEntryReversalAdmittedErrors.values()) {
      for (const code of codes) expect(stockEntryReversalErrorMessages[code]).toMatch(/[áéíóúñ¿]/i);
    }
    expect(stockEntryReversalErrorMessages.insufficient_stock).toContain('el stock');
    expect(stockEntryReversalErrorMessages.insufficient_stock).toContain('no alcanza');
    expect(stockEntryReversalErrorMessages.decision_conflict).toContain('contra-asiento');
    expect(stockEntryReversalErrorMessages.not_found).toContain('no existe');
    expect(stockEntryReversalErrorMessages.network).toContain('No se pudo conectar');
    for (const code of ['invalid_request', 'unauthenticated', 'forbidden', 'not_found', 'decision_conflict',
      'retry_conflict', 'insufficient_stock'] as const) {
      expect(stockEntryReversalFailureIsDefinite(code)).toBe(true);
    }
    for (const code of ['service_unavailable', 'invalid_response', 'network', 'aborted'] as const) {
      expect(stockEntryReversalFailureIsDefinite(code)).toBe(false);
    }
  });
});

describe('stock ingress detail contract', () => {
  // One line is the catalogue identity of its own kind plus the document quantity.
  const batteryLine = (overrides: Record<string, unknown> = {}) => ({
    variant_id: 7, kind: 'battery', name: 'TOYO · NS60L', detail: '45 Ah · L',
    battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'L' }, fields: null,
    quantity: 18, ...overrides });
  const productLine = (overrides: Record<string, unknown> = {}) => ({
    variant_id: 7, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L',
    battery: null, fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
    quantity: 18, ...overrides });
  const detailJSON = (overrides: Record<string, unknown> = {}) => JSON.stringify({
    id: 6, location_id: 1, note: 'Remito 0002-00045871', created_at: '2026-11-04T14:20:00Z',
    created_by_account_id: 1, reverses_entry_id: null, reversed_by: null, reason: '',
    supplier, lines: [batteryLine()], total_units: 18, ...overrides });

  it('builds the frozen detail path and admits only a canonical document id', () => {
    expect(stockEntryDetailPath(6)).toBe('/api/stock-entries/6');
    expect(stockEntryDetailPath(9007199254740991)).toBe('/api/stock-entries/9007199254740991');
    for (const id of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => stockEntryDetailPath(id)).toThrow('Detalle de ingreso inválido.');
    }
  });

  it('parses the exact units of one document with the catalogue identity of every line', () => {
    const detail = parseStockEntryDetail(detailJSON({
      lines: [batteryLine({ variant_id: 7, quantity: 3 }), batteryLine({ variant_id: 9, quantity: 15 })],
      total_units: 18,
    }));
    expect(detail).toEqual({ id: 6, location_id: 1, note: 'Remito 0002-00045871',
      created_at: '2026-11-04T14:20:00Z', created_by_account_id: 1, reverses_entry_id: null,
      reversed_by: null, reason: '', supplier,
      lines: [
        { variant_id: 7, kind: 'battery', name: 'TOYO · NS60L', detail: '45 Ah · L',
          battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'L' }, fields: null, quantity: 3 },
        { variant_id: 9, kind: 'battery', name: 'TOYO · NS60L', detail: '45 Ah · L',
          battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'L' }, fields: null, quantity: 15 },
      ], total_units: 18 });
    expect(Object.isFrozen(detail)).toBe(true);
    expect(Object.isFrozen(detail.lines)).toBe(true);
    expect(Object.isFrozen(detail.lines[0])).toBe(true);
  });

  // A document is of one kind, so its lines read the identity union: a product
  // line is labelled without inventing a battery attribute.
  it('parses a product line as its product identity, without a battery', () => {
    const detail = parseStockEntryDetail(detailJSON({ lines: [productLine({ quantity: 5 })], total_units: 5 }));
    expect(detail.lines).toEqual([{ variant_id: 7, kind: 'other', name: 'Agua acidulada',
      detail: 'volumen en L: 5 L', battery: null,
      fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }], quantity: 5 }]);
    expect(Object.isFrozen(detail.lines[0])).toBe(true);
  });

  it('reads the supplier of a document and the null of a historical one', () => {
    expect(parseStockEntryDetail(detailJSON()).supplier).toEqual({ id: 3, name: 'Proveedor del norte' });
    expect(parseStockEntryDetail(detailJSON({ supplier: null })).supplier).toBeNull();
    const counter = parseStockEntryDetail(detailJSON({ id: 10, note: '', reverses_entry_id: 6,
      reason: 'error de carga', lines: [batteryLine({ quantity: -18 })], total_units: -18 }));
    // The counter-entry repeats the supplier of its original, never a new one.
    expect(counter.supplier).toEqual({ id: 3, name: 'Proveedor del norte' });
  });

  it('parses a reversed document and its counter-entry cross-references', () => {
    const reversed = parseStockEntryDetail(detailJSON({ reversed_by: 10 }));
    expect(reversed.reversed_by).toBe(10);
    expect(reversed.reverses_entry_id).toBeNull();
    const counter = parseStockEntryDetail(detailJSON({ id: 10, note: '', reverses_entry_id: 6,
      reason: 'error de carga', lines: [batteryLine({ quantity: -18 })], total_units: -18 }));
    expect(counter).toMatchObject({ id: 10, reverses_entry_id: 6, reversed_by: null,
      reason: 'error de carga', note: '', total_units: -18 });
    expect(counter.lines.map(line => line.quantity)).toEqual([-18]);
  });

  it('keeps a fractional capacity as its exact decimal text', () => {
    const capacity = { brand: 'TOYO', model: 'NS60L', capacity_ah: '6.5', polarity: 'L' };
    expect(parseStockEntryDetail(detailJSON({ lines: [batteryLine({ battery: capacity })] })).lines[0].battery).toEqual(capacity);
  });

  it.each([
    ['an extra header field', detailJSON({ location_name: 'Almacén' })],
    ['a missing header field', JSON.stringify({ id: 6, location_id: 1, note: '', created_at: '2026-11-04T14:20:00Z',
      created_by_account_id: 1, reverses_entry_id: null, reason: '', supplier, lines: [batteryLine()], total_units: 18 })],
    ['a header without a supplier key', JSON.stringify({ id: 6, location_id: 1, note: '', created_at: '2026-11-04T14:20:00Z',
      created_by_account_id: 1, reverses_entry_id: null, reversed_by: null, reason: '', lines: [batteryLine()], total_units: 18 })],
    ['a supplier with an extra key', detailJSON({ supplier: { ...supplier, retired: true } })],
    ['a supplier name over 64 characters', detailJSON({ supplier: { id: 3, name: 'n'.repeat(65) } })],
    ['a zero document id', detailJSON({ id: 0 })],
    ['an unsafe document id', detailJSON({ id: 9007199254740992 })],
    ['a document of another location', detailJSON({ location_id: 2 })],
    ['a note with NUL', detailJSON({ note: 'a\u0000b' })],
    ['a note over 500 characters', detailJSON({ note: 'n'.repeat(501) })],
    ['an impossible date', detailJSON({ created_at: '2026-02-31T00:00:00Z' })],
    ['an unknown actor', detailJSON({ created_by_account_id: 0 })],
    ['an extra line field', detailJSON({ lines: [batteryLine({ catalog_entry_id: 2 })] })],
    ['a missing line field', detailJSON({ lines: [{ variant_id: 7, kind: 'battery', name: 'TOYO · NS60L',
      detail: '45 Ah · L', battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'L' }, quantity: 18 }] })],
    ['an unknown line kind', detailJSON({ lines: [batteryLine({ kind: 'gift' })] })],
    ['an empty line name', detailJSON({ lines: [batteryLine({ name: '' })] })],
    ['an empty line detail', detailJSON({ lines: [productLine({ detail: '' })] })],
    ['a battery line carrying typed fields', detailJSON({ lines: [batteryLine({ fields: [] })] })],
    ['a product line carrying a battery', detailJSON({ lines: [productLine({ battery: { brand: 'TOYO',
      model: 'NS60L', capacity_ah: '45', polarity: 'L' } })] })],
    ['a product line without its field list', detailJSON({ lines: [productLine({ fields: null })] })],
    ['a numeric capacity', detailJSON({ lines: [batteryLine({ battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: 45, polarity: 'L' } })] })],
    ['a padded capacity', detailJSON({ lines: [batteryLine({ battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '045', polarity: 'L' } })] })],
    ['a capacity with trailing zeros', detailJSON({ lines: [batteryLine({ battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '45.000', polarity: 'L' } })] })],
    ['a zero capacity', detailJSON({ lines: [batteryLine({ battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '0', polarity: 'L' } })] })],
    ['an empty brand', detailJSON({ lines: [batteryLine({ battery: { brand: '', model: 'NS60L', capacity_ah: '45', polarity: 'L' } })] })],
    ['an unknown polarity', detailJSON({ lines: [batteryLine({ battery: { brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'X' } })] })],
    ['a zero quantity', detailJSON({ lines: [batteryLine({ quantity: 0 })] })],
    ['a fractional quantity', detailJSON({ lines: [batteryLine({ quantity: 1.5 })] })],
    ['an exponent quantity', '{"id":6,"location_id":1,"note":"","created_at":"2026-11-04T14:20:00Z","created_by_account_id":1,"reverses_entry_id":null,"reversed_by":null,"reason":"","lines":[{"variant_id":7,"kind":"battery","name":"TOYO · NS60L","detail":"45 Ah · L","battery":{"brand":"TOYO","model":"NS60L","capacity_ah":"45","polarity":"L"},"fields":null,"quantity":1e3}],"total_units":1000}'],
    ['a quantity above one document line', detailJSON({ lines: [batteryLine({ quantity: 1000001 })], total_units: 1000001 })],
    ['a negative line on an ingress document', detailJSON({ lines: [batteryLine({ quantity: -18 })], total_units: -18 })],
    ['lines out of order', detailJSON({ lines: [batteryLine({ variant_id: 9 }), batteryLine({ variant_id: 7 })], total_units: 36 })],
    ['a repeated line', detailJSON({ lines: [batteryLine(), batteryLine()], total_units: 36 })],
    ['no lines', detailJSON({ lines: [], total_units: 0 })],
    ['a total that does not add up', detailJSON({ total_units: 19 })],
    ['a counter-entry without a motive', detailJSON({ reverses_entry_id: 5, note: '', lines: [batteryLine({ quantity: -18 })], total_units: -18 })],
    ['an original document with a motive', detailJSON({ reason: 'error de carga' })],
    ['a padded motive', detailJSON({ reverses_entry_id: 5, note: '', reason: ' error de carga ',
      lines: [batteryLine({ quantity: -18 })], total_units: -18 })],
    ['a motive over 500 characters', detailJSON({ reverses_entry_id: 5, note: '', reason: 'ñ'.repeat(501),
      lines: [batteryLine({ quantity: -18 })], total_units: -18 })],
    ['a counter-entry of itself', detailJSON({ id: 6, reverses_entry_id: 6, note: '', lines: [batteryLine({ quantity: -18 })], total_units: -18 })],
    ['a counter-entry of a later document', detailJSON({ reverses_entry_id: 9, note: '', lines: [batteryLine({ quantity: -18 })], total_units: -18 })],
    ['a reverse entry id of zero', detailJSON({ reverses_entry_id: 0 })],
    ['a positive line on a counter-entry', detailJSON({ reverses_entry_id: 5, note: '', reason: 'error de carga', lines: [batteryLine({ quantity: 18 })] })],
    ['a reversal of itself', detailJSON({ reversed_by: 6 })],
    ['a reversal of an earlier document', detailJSON({ reversed_by: 5 })],
    ['a zero reversal id', detailJSON({ reversed_by: 0 })],
    ['a duplicated JSON key', '{"id":6,"id":7,"location_id":1,"note":"","created_at":"2026-11-04T14:20:00Z","created_by_account_id":1,"reverses_entry_id":null,"reversed_by":null,"reason":"","lines":[{"variant_id":7,"kind":"battery","name":"TOYO · NS60L","detail":"45 Ah · L","battery":{"brand":"TOYO","model":"NS60L","capacity_ah":"45","polarity":"L"},"fields":null,"quantity":18}],"total_units":18}'],
    ['a non JSON body', '<html>proxy</html>'],
  ])('rejects %s', (_, raw) => {
    expect(() => parseStockEntryDetail(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('matches the sent payload only when the response repeats its supplier', () => {
    const sent = draft({ supplier_id: 3, lines: [{ variant_id: 4, quantity: 2 }] });
    const record = parseStockEntryRecord(recordJSON());
    expect(matchesStockEntryInput(sent, record)).toBe(true);
    expect(matchesStockEntryInput({ ...sent, supplier_id: 4 }, record)).toBe(false);
  });

  it('admits only the exact detail error code for each status', () => {
    expect(parseStockEntryDetailError('{"error":"invalid_request"}', 400)).toBe('invalid_request');
    expect(parseStockEntryDetailError('{"error":"unauthenticated"}', 401)).toBe('unauthenticated');
    expect(parseStockEntryDetailError('{"error":"forbidden"}', 403)).toBe('forbidden');
    expect(parseStockEntryDetailError('{"error":"not_found"}', 404)).toBe('not_found');
    expect(parseStockEntryDetailError('{"error":"service_unavailable"}', 503)).toBe('service_unavailable');
  });

  it.each([
    ['the reversal code set on a detail status', '{"error":"decision_conflict"}', 409],
    ['a known code on the wrong status', '{"error":"not_found"}', 403],
    ['an unlisted status', '{"error":"not_found"}', 409],
    ['an envelope with more than one key', '{"error":"forbidden","detail":"x"}', 403],
    ['a non JSON body', '<html>proxy</html>', 503],
  ])('rejects %s', (_, raw, status) => {
    expect(() => parseStockEntryDetailError(raw, status)).toThrow('Respuesta inválida del servidor.');
  });

  it('maps every detail failure to a Spanish message', () => {
    for (const codes of stockEntryDetailAdmittedErrors.values()) {
      for (const code of codes) expect(stockEntryDetailErrorMessages[code]).toMatch(/[áéíóúñ¿]/i);
    }
    expect(stockEntryDetailErrorMessages.not_found).toContain('no existe');
    expect(stockEntryDetailErrorMessages.network).toContain('No se pudo conectar');
    expect(stockEntryDetailErrorMessages.aborted).toContain('Se interrumpió');
  });
});

describe('supplier catalogue grouping', () => {
  const battery = (variant: number, entry: number, brand: string, model: string, capacity = '35',
    polarity: 'L' | 'R' = 'L'): SupplierCatalogRow => ({
    variant_id: variant, catalog_entry_id: entry, kind: 'battery', name: `${brand} · ${model}`,
    detail: `${capacity} Ah · ${polarity}`,
    battery: { brand, model, capacity_ah: capacity, polarity }, fields: null, stock: 0 });
  const product = (variant: number, entry: number, name: string, detail: string): SupplierCatalogRow => ({
    variant_id: variant, catalog_entry_id: entry, kind: 'other', name, detail, battery: null, fields: null, stock: 0 });
  const items: readonly SupplierCatalogRow[] = [
    battery(4, 11, 'TOYO', 'NS40ZL'), battery(5, 11, 'TOYO', 'NS40ZL', '35', 'R'),
    battery(8, 12, 'TOYO', 'NS60L', '45'), battery(9, 12, 'TOYO', 'NS60L', '45', 'R'),
    battery(21, 21, 'WILLARD', '55D23L', '50'), battery(22, 21, 'WILLARD', '55D23L', '50', 'R'),
  ];

  it('groups by brand with one product per catalogue entry, not one per polarity', () => {
    const groups = groupSupplierCatalog(items);
    expect(groups.map(group => ({ key: group.key, label: group.label })))
      .toEqual([{ key: 'brand:TOYO', label: 'TOYO' }, { key: 'brand:WILLARD', label: 'WILLARD' }]);
    // 6 variants of 3 products are 3 rows: a product never repeats for its polarity.
    expect(supplierCatalogProductCount(groups)).toBe(3);
    expect(groups[0].products.map(entry => entry.catalog_entry_id)).toEqual([11, 12]);
    expect(groups[0].products[0]).toMatchObject({ name: 'NS40ZL', detail: '35 Ah' });
    expect(groups[0].products[0].variants.map(variant => variant.variant_id)).toEqual([4, 5]);
    expect(groups[0].products[1].variants.map(variant => variant.variant_id)).toEqual([8, 9]);
    expect(Object.isFrozen(groups)).toBe(true);
    expect(Object.isFrozen(groups[0].products)).toBe(true);
    expect(Object.isFrozen(groups[0].products[0].variants)).toBe(true);
  });

  it('collects every other product in the single Otros productos group', () => {
    const groups = groupSupplierCatalog([
      product(210, 97, 'Agua acidulada', 'volumen en L: 5 L'),
      product(211, 98, 'Guantes de nitrilo', 'presentación: pack x12'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: 'other', label: stockEntryOtherGroupLabel });
    expect(groups[0].products.map(entry => entry.name)).toEqual(['Agua acidulada', 'Guantes de nitrilo']);
    // A product of another kind keeps its own name and detail as its row.
    expect(groups[0].products[1]).toMatchObject({ detail: 'presentación: pack x12' });
    expect(supplierCatalogProductCount(groups)).toBe(2);
    expect(groupSupplierCatalog([])).toEqual([]);
  });

  it('adds up the units the draft holds per product and per brand', () => {
    const groups = groupSupplierCatalog(items);
    const units = new Map([[4, 3], [5, 2], [8, 1], [21, 7]]);
    expect(supplierCatalogProductDraftUnits(groups[0].products[0], units)).toBe(5);
    expect(supplierCatalogProductDraftUnits(groups[0].products[1], units)).toBe(1);
    expect(supplierCatalogGroupDraftUnits(groups[0], units)).toBe(6);
    expect(supplierCatalogGroupDraftUnits(groups[1], units)).toBe(7);
    expect(supplierCatalogGroupDraftUnits(groups[1], new Map())).toBe(0);
  });

  it('finds the brand group of a variant so the screen opens where the work is', () => {
    const groups = groupSupplierCatalog(items);
    expect(supplierCatalogGroupKeyOf(groups, 9)).toBe('brand:TOYO');
    expect(supplierCatalogGroupKeyOf(groups, 22)).toBe('brand:WILLARD');
    expect(supplierCatalogGroupKeyOf(groups, 999)).toBeNull();
  });

  it('keeps the copy of the grouping free of the internal word for variants', () => {
    expect(stockEntryOtherGroupLabel).toBe('Otros productos');
    expect(stockEntryOtherGroupLabel).not.toMatch(/variante/i);
  });
});

describe('stock entry document summary', () => {
  it('counts the lines, the valid quantities, the units and the progress against the ceiling', () => {
    expect(stockEntryDocumentSummary([])).toEqual({ lines: 0, maxLines: stockEntryMaxLines, units: 0,
      validLines: 0, invalidLines: 0, duplicateLines: 0, progress: 0 });
    expect(stockEntryDocumentSummary([
      { variant_id: 4, quantity: '5' }, { variant_id: 9, quantity: '2' },
    ])).toEqual({ lines: 2, maxLines: stockEntryMaxLines, units: 7, validLines: 2, invalidLines: 0,
      duplicateLines: 0, progress: 2 / stockEntryMaxLines });
  });

  it('keeps invalid quantities out of the units and reports them separately', () => {
    const summary = stockEntryDocumentSummary([
      { variant_id: 1, quantity: '5' },
      { variant_id: 2, quantity: '0' },
      { variant_id: 3, quantity: '1000000' },
      { variant_id: 4, quantity: '' },
      { variant_id: 5, quantity: '1000001' },
    ]);
    expect(summary).toMatchObject({ lines: 5, units: 1000005, validLines: 2, invalidLines: 3 });
  });

  it('reports repeated lines and clamps the progress when it exceeds the ceiling', () => {
    const repeated = stockEntryDocumentSummary([
      { variant_id: 1, quantity: '2' }, { variant_id: 1, quantity: '3' }, { variant_id: 1, quantity: '4' },
    ]);
    expect(repeated.duplicateLines).toBe(2);
    const overflow = stockEntryDocumentSummary(Array.from({ length: stockEntryMaxLines + 10 },
      (_, index) => ({ variant_id: index + 1, quantity: '1' })));
    expect(overflow.progress).toBe(1);
    expect(overflow.lines).toBe(stockEntryMaxLines + 10);
  });
});
