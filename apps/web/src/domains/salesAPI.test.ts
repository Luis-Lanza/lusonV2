import { describe, expect, it, vi } from 'vitest';
import {
  SalesAPIError, canonicalReturnInput, createSalesAPI, matchesCreateSale, matchesReturn, parseCreatedSale,
  parseSaleDetail, parseSalePage, parseSaleReturnDocument, parseSalesError, parseSellablePage, saleDetailPath,
  saleReturnPath, salesErrorMessages, salesDefaultPageSize, salesHistoryPath, salesPageSizes,
  sellablePath, validSalesQuery, validSellableQuery, warrantyPath, type SaleReturnInput,
} from './salesAPI';
import { moneyCents, type CreateSaleInput } from './pointOfSaleModel';

const csrf = 'c'.repeat(43);

const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const mockFetch = () => vi.fn<typeof fetch>();

const sellableItem = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
  sellable: true, existing: 12, reserved: 0, available: 12,
  suggested_price: '96000.00', min_price: '85000.00', ...overrides,
});
/** The shared identity of one other-product variant, exactly as the catalogue composes it. */
const productIdentity = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 191, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L', battery: null,
  fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }], ...overrides,
});
const sellableProduct = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 191, catalog_entry_id: 96, identity: productIdentity(),
  sellable: true, existing: 6, reserved: 0, available: 6,
  suggested_price: '1900.00', min_price: '1500.00', ...overrides,
});
const sellableBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 25, total_variants: 190, items: [sellableItem()], ...overrides,
});
const saleBody = (overrides: Record<string, unknown> = {}) => ({
  id: 1, branch_location_id: 2, branch_sequence: 126, warranty_number: '2-000126',
  payment_method: 'mixed',
  payments: [{ method: 'cash', amount: '200000.00' }, { method: 'transfer', amount: '104000.00' }],
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123' },
  total: '304000.00', created_by_account_id: 2, created_at: '2026-11-04T17:42:00Z',
  lines: [
    { variant_id: 1, quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null }] },
    { variant_id: 3, quantity: 1, unit_price: '112000.00', min_price: '100000.00', subtotal: '112000.00',
      units: [{ serial_number: 'TOYO-9', warranty_months: 12 }] },
  ],
  ...overrides,
});
const createdBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({ sale: saleBody(overrides) });
const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 1, branch_sequence: 126, warranty_number: '2-000126', payment_method: 'mixed',
  customer_name: 'Marta Giménez', total: '304000.00', created_at: '2026-11-04T17:42:00Z', lines: 2,
  units_total: 3, units_with_warranty: 2,
  returns: { returned_amount: '0.00', fully_returned: false }, ...overrides,
});
/** One row as a page published before the additive key of the returns answered it. */
const olderSummary = () => {
  const row: Record<string, unknown> = summary();
  delete row.returns;
  return row;
};
const pageBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 10, total_sales: 87, sales: [summary()], ...overrides,
});
const detailBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 1, branch_sequence: 126, warranty_number: '2-000126', payment_method: 'cash',
  payments: [{ method: 'cash', amount: '192000.00' }],
  customer_name: 'Marta Giménez',
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123' },
  total: '192000.00', created_at: '2026-11-04T17:42:00Z',
  lines: [{
    variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
    quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
    units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null }],
  }],
  ...overrides,
});
/** One detail body with a `returns` block, the additive key of the same document (T3, S15). */
const withReturns = (body: string, returns: unknown): string => {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  parsed.returns = returns;
  return JSON.stringify(parsed);
};
/** The returns of the detail fixture: nothing came back yet and the month is open. */
const openReturns = (overrides: Record<string, unknown> = {}) => ({
  returned_amount: '0.00', fully_returned: false, deadline: '2026-12-04T23:35:02Z', expired: false,
  lines: [{ variant_id: 1, sold: 2, returned: 0, remaining: 2 }],
  units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: false },
    { variant_id: 1, ordinal: 2, serial_number: 'ABC124', returned: false }],
  ...overrides,
});
const detailWithReturns = (overrides: Record<string, unknown> = {}, returns: unknown = openReturns()): string =>
  withReturns(detailBody(overrides), returns);
/** One persisted return document, under the `return` key the route answers (T3, S16). */
const returnDocument = (overrides: Record<string, unknown> = {}) => ({
  id: 4, sale_id: 1, branch_location_id: 2, kind: 'devolucion', amount: '96000.00',
  reason: 'Cliente devuelve una batería', created_by_account_id: 2, created_at: '2026-11-05T15:10:00Z',
  lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00', subtotal: '96000.00',
    units: [{ ordinal: 1, serial_number: 'ABC123' }] }],
  ...overrides,
});
const returnReply = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ return: returnDocument(overrides) });
const returnKey = 'c'.repeat(32);
const returnInput = (overrides: Partial<SaleReturnInput> = {}): SaleReturnInput => ({
  kind: 'devolucion', operation_key: returnKey, reason: 'Cliente devuelve una batería',
  lines: [{ variant_id: 1, quantity: 1 }], ...overrides,
});
const input = (): CreateSaleInput => ({
  payments: [{ method: 'cash', amount: '200000.00' }, { method: 'transfer', amount: '104000.00' }],
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123' },
  lines: [
    { variant_id: 1, quantity: 2, unit_price: '96000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null }] },
    { variant_id: 3, quantity: 1, unit_price: '112000.00', units: [{ serial_number: 'TOYO-9', warranty_months: 12 }] },
  ],
});

describe('the read paths of the counter', () => {
  it('omits the filters the operator left blank and always sends page and size', () => {
    expect(sellablePath({ search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 25 }))
      .toBe('/api/sales/sellable?page=1&page_size=25');
    expect(sellablePath({ search: 'NS40', brand: 'CAR', capacity: '35', polarity: 'L', page: 2, page_size: 10 }))
      .toBe('/api/sales/sellable?search=NS40&brand=CAR&capacity=35&polarity=L&page=2&page_size=10');
  });

  it('keeps the history filters and the mixed label in the query', () => {
    expect(salesHistoryPath({ search: '', payment_method: '', page: 1, page_size: 10 }))
      .toBe('/api/sales?page=1&page_size=10');
    expect(salesHistoryPath({ search: '2-00012', payment_method: 'mixed', page: 3, page_size: 50 }))
      .toBe('/api/sales?search=2-00012&payment_method=mixed&page=3&page_size=50');
  });

  // S4: the history filter admits cheque and refuses card and the retired qr payment.
  it('filters the history by cheque and refuses card and qr', () => {
    expect(salesHistoryPath({ search: '', payment_method: 'cheque', page: 1, page_size: 10 }))
      .toBe('/api/sales?payment_method=cheque&page=1&page_size=10');
    expect(validSalesQuery({ search: '', payment_method: 'cheque', page: 1, page_size: 25 })).toBe(true);
    expect(validSalesQuery({ search: '', payment_method: 'card' as never, page: 1, page_size: 25 })).toBe(false);
    expect(validSalesQuery({ search: '', payment_method: 'qr' as never, page: 1, page_size: 25 })).toBe(false);
  });

  it('addresses one document and its warranty', () => {
    expect(saleDetailPath(7)).toBe('/api/sales/7');
    expect(warrantyPath(7)).toBe('/api/sales/7/warranty.pdf');
    expect(() => saleDetailPath(0)).toThrow();
    expect(() => warrantyPath(1.5)).toThrow();
  });

  it.each([
    ['a page below one', { page: 0, page_size: 10 }],
    ['a page past the limit', { page: 1_000_001, page_size: 10 }],
    ['a page size outside the contract', { page: 1, page_size: 20 }],
    ['a page size past the contract', { page: 1, page_size: 101 }],
    ['a zero page size', { page: 1, page_size: 0 }],
    ['a search with NUL', { search: 'a\0b' }],
    ['an oversized search', { search: 'x'.repeat(129) }],
    ['a capacity that is not a decimal', { capacity: '35 Ah' }],
    ['a polarity outside L and R', { polarity: 'X' }],
    ['an unrecorded payment label', { payment_method: 'bitcoin' }],
  ])('refuses %s', (_, overrides) => {
    const sellable = { search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 10, ...overrides };
    const history = { search: '', payment_method: '', page: 1, page_size: 10, ...overrides };
    const sellableOk = validSellableQuery(sellable as never);
    const historyOk = validSalesQuery(history as never);
    expect(sellableOk && historyOk).toBe(false);
  });

  it('admits the contract queries, including the mixed filter of the history', () => {
    expect(validSellableQuery({ search: 'NS40', brand: 'CAR', capacity: '35', polarity: 'L', page: 1, page_size: 10 })).toBe(true);
    expect(validSellableQuery({ search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 50 })).toBe(true);
    expect(validSalesQuery({ search: '', payment_method: 'mixed', page: 1, page_size: 25 })).toBe(true);
    expect(validSalesQuery({ search: 'Marta', payment_method: '', page: 2, page_size: 50 })).toBe(true);
  });

  // S4: 100 is an additive page size of both reads while the existing sizes and default stay.
  it('offers 100 for both reads without changing the default or the existing sizes', () => {
    expect(salesPageSizes).toEqual([10, 25, 50, 100]);
    expect(salesDefaultPageSize).toBe(10);
    expect(validSellableQuery({ search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 100 })).toBe(true);
    expect(validSalesQuery({ search: '', payment_method: '', page: 1, page_size: 100 })).toBe(true);
    expect(sellablePath({ search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 100 }))
      .toBe('/api/sales/sellable?page=1&page_size=100');
    expect(salesHistoryPath({ search: '', payment_method: '', page: 1, page_size: 100 }))
      .toBe('/api/sales?page=1&page_size=100');
  });
});

describe('the sellable catalogue read', () => {
  it('maps the variants with their pair, their polarities and their availability', () => {
    const page = parseSellablePage(sellableBody({
      items: [sellableItem(), sellableItem({ variant_id: 2, polarity: 'R' }),
        sellableItem({ variant_id: 5, catalog_entry_id: 4, brand: 'HYBRID', model: 'BT54L', capacity_ah: '54',
          sellable: false, suggested_price: null, min_price: null, existing: 4, available: 4 })],
    }));
    expect(page.total_variants).toBe(190);
    expect(page.items.map(item => item.polarity)).toEqual(['L', 'R', 'L']);
    expect(page.items[0]).toMatchObject({ variant_id: 1, suggested_price: '96000.00', min_price: '85000.00', sellable: true });
    // Availability stays exact text, never a float.
    expect(page.items[0].existing).toBe(12n);
    expect(page.items[0].available).toBe(12n);
    // The unpriced battery is a row with no pair at all.
    expect(page.items[2]).toMatchObject({ sellable: false, suggested_price: null, min_price: null });
  });

  it.each([
    ['an unknown top-level key', sellableBody({ extra: 1 })],
    ['an unknown item key', sellableBody({ items: [sellableItem({ warranty_months: 12 })] })],
    ['a sellable row without prices', sellableBody({ items: [sellableItem({ suggested_price: null, min_price: null })] })],
    ['an unpriced row that still carries a price', sellableBody({ items: [sellableItem({ sellable: false })] })],
    ['a suggested price under the minimum', sellableBody({ items: [sellableItem({ suggested_price: '80000.00' })] })],
    ['money with three decimals', sellableBody({ items: [sellableItem({ min_price: '85000.000' })] })],
    ['a polarity that is not L or R', sellableBody({ items: [sellableItem({ polarity: 'X' })] })],
    ['a capacity that is not canonical', sellableBody({ items: [sellableItem({ capacity_ah: '035' })] })],
    ['a reserved balance above the existing one', sellableBody({ items: [sellableItem({ reserved: 99 })] })],
    ['more items than the announced page', sellableBody({ page_size: 10, items: Array.from({ length: 11 }, (_, index) => sellableItem({ variant_id: index + 1 })) })],
    ['a duplicated variant', sellableBody({ items: [sellableItem(), sellableItem()] })],
    ['a page past the announced total', sellableBody({ page: 2, items: [sellableItem()], total_variants: 1 })],
    ['a duplicated JSON key', '{"page":1,"page":2,"page_size":25,"total_variants":0,"items":[]}'],
    ['a page size past the contract', sellableBody({ page_size: 101 })],
  ])('refuses %s', (_, body) => {
    expect(() => parseSellablePage(body)).toThrow();
  });
});

describe('the sale document read', () => {
  // S4: a sale collected by cheque is a legible document, and the label is derived from its own
  // amounts: cheque alone reports 'cheque', cheque mixed with cash reports 'mixed'.
  it('reads a sale collected by cheque, alone and mixed', () => {
    const only = parseCreatedSale(JSON.stringify({ sale: saleBody({
      payment_method: 'cheque', payments: [{ method: 'cheque', amount: '304000.00' }],
    }) }));
    expect(only.payment_method).toBe('cheque');
    expect(only.payments).toEqual([{ method: 'cheque', amount: '304000.00' }]);
    const mixed = parseCreatedSale(JSON.stringify({ sale: saleBody({
      payment_method: 'mixed', payments: [{ method: 'cash', amount: '200000.00' }, { method: 'cheque', amount: '104000.00' }],
    }) }));
    expect(mixed.payments.map(payment => payment.method)).toEqual(['cash', 'cheque']);
    // A label that contradicts the amounts is still refused.
    expect(() => parseCreatedSale(JSON.stringify({ sale: saleBody({
      payment_method: 'cash', payments: [{ method: 'cheque', amount: '304000.00' }],
    }) }))).toThrow();
  });

  it('reads a history row and a detail that were paid by cheque', () => {
    const page = parseSalePage(pageBody({ sales: [summary({ payment_method: 'cheque' })] }));
    expect(page.sales[0].payment_method).toBe('cheque');
    const detail = parseSaleDetail(detailBody({
      payment_method: 'cheque', payments: [{ method: 'cheque', amount: '192000.00' }],
    }));
    expect(detail.payments).toEqual([{ method: 'cheque', amount: '192000.00' }]);
  });

  it('refuses card and the retired qr payment in every sale parser', () => {
    for (const retired of ['card', 'qr']) {
      expect(() => parseCreatedSale(JSON.stringify({ sale: saleBody({
        payment_method: retired, payments: [{ method: retired, amount: '304000.00' }],
      }) }))).toThrow();
      expect(() => parseSalePage(pageBody({ sales: [summary({ payment_method: retired })] }))).toThrow();
      expect(() => parseSaleDetail(detailBody({
        payment_method: retired, payments: [{ method: retired, amount: '192000.00' }],
      }))).toThrow();
    }
  });
  it('reads the created document with its settlement and its frozen units', () => {
    const sale = parseCreatedSale(createdBody());
    expect(sale).toMatchObject({
      id: 1, branch_location_id: 2, branch_sequence: 126, warranty_number: '2-000126',
      payment_method: 'mixed', total: '304000.00', created_by_account_id: 2,
      customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123' },
    });
    expect(sale.payments).toEqual([
      { method: 'cash', amount: '200000.00' }, { method: 'transfer', amount: '104000.00' },
    ]);
    expect(sale.lines[1]).toMatchObject({ variant_id: 3, quantity: 1, unit_price: '112000.00' });
    // One row per physical battery, its serial and its term or its explicit absence.
    expect(sale.lines[0].units).toEqual([
      { serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null },
    ]);
  });

  it('reads the history page of the branch with its warranty position', () => {
    const page = parseSalePage(pageBody());
    expect(page.total_sales).toBe(87);
    expect(page.sales[0]).toMatchObject({ id: 1, warranty_number: '2-000126', payment_method: 'mixed', lines: 2 });
    expect(page.sales[0].total).toBe('304000.00');
    expect(page.sales[0].units_total).toBe(3);
    expect(page.sales[0].units_with_warranty).toBe(2);
  });

  it('reads a page of 100 rows for both reads', () => {
    expect(parseSalePage(pageBody({ page_size: 100 })).page_size).toBe(100);
    expect(parseSellablePage(sellableBody({ page_size: 100 })).page_size).toBe(100);
  });

  it('reads what each row of the history already returned', () => {
    // T4/S15: the row renders itself from the page, so the money that came back and whether
    // nothing is left are part of the row. A sale that returned nothing states the zero.
    expect(parseSalePage(pageBody()).sales[0].returns)
      .toEqual({ returned_amount: '0.00', fully_returned: false, expired: false });
    const partly = parseSalePage(pageBody({ sales: [summary({
      returns: { returned_amount: '96000.00', fully_returned: false } })] }));
    expect(partly.sales[0].returns)
      .toEqual({ returned_amount: '96000.00', fully_returned: false, expired: false });
    const whole = parseSalePage(pageBody({ sales: [summary({
      returns: { returned_amount: '304000.00', fully_returned: true } })] }));
    expect(whole.sales[0].returns)
      .toEqual({ returned_amount: '304000.00', fully_returned: true, expired: false });
    // The key is additive: an older page says nothing about the return of a row and the row is
    // still legible, so the screen keeps the offer that reads the sale before refusing (S13).
    expect(parseSalePage(pageBody({ sales: [olderSummary()] })).sales[0].returns).toBeNull();
  });

  it('reads whether the month of each row is over, so the row never offers what the door refuses', () => {
    // S5: the deadline is the page's own fact and the screen never computes it. A row past its month
    // says so, a row inside it says the opposite, and a page published before the fact answers the
    // block it always did: the row then keeps offering the modal, which reads the sale (S13).
    const timed = (expired: boolean) => parseSalePage(pageBody({ sales: [summary({
      returns: { returned_amount: '0.00', fully_returned: false, expired } })] }));
    expect(timed(true).sales[0].returns)
      .toEqual({ returned_amount: '0.00', fully_returned: false, expired: true });
    expect(timed(false).sales[0].returns)
      .toEqual({ returned_amount: '0.00', fully_returned: false, expired: false });
    // An older page never promised the fact, so it is not invented from the row's date.
    expect(parseSalePage(pageBody()).sales[0].returns?.expired).toBe(false);
  });

  it('reads a sale issued before the sold unit existed as a document with no units', () => {
    // T12/S7: the sale carries lines and not one unit, because it was stored by the
    // contract that had no units. It is recoverable history: zero units, nothing warranted
    // and an empty units array per line, never a "Sin garantía" claim.
    const page = parseSalePage(pageBody({ sales: [summary({ units_total: 0, units_with_warranty: 0 })] }));
    expect(page.sales[0].units_total).toBe(0);
    expect(page.sales[0].units_with_warranty).toBe(0);
    expect(page.sales[0].lines).toBe(2);
    const detail = parseSaleDetail(detailBody({ lines: [{
      variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
      quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00', units: [],
    }] }));
    expect(detail.lines[0].quantity).toBe(2);
    expect(detail.lines[0].units).toEqual([]);
  });

  it('reads a product-only document that names nobody', () => {
    // S9: a sale of products alone issues no warranty, so its client is empty in all four
    // values and its customer_name is the empty string, never an invented name.
    const nobody = { name: '', phone: '', document: '', address: '' };
    const createdLine = { variant_id: 191, quantity: 3, unit_price: '1900.00', min_price: '1500.00',
      units: [], subtotal: '5700.00' };
    const detailLine = { variant_id: 191, catalog_entry_id: 96, identity: productIdentity(), quantity: 3,
      unit_price: '1900.00', min_price: '1500.00', units: [], subtotal: '5700.00' };
    const sale = parseCreatedSale(createdBody({ customer: nobody, total: '5700.00', payment_method: 'cash',
      payments: [{ method: 'cash', amount: '5700.00' }], lines: [createdLine] }));
    expect(sale.customer).toEqual(nobody);
    const page = parseSalePage(pageBody({ sales: [summary({ customer_name: '', lines: 1,
      units_total: 0, units_with_warranty: 0 })] }));
    expect(page.sales[0].customer_name).toBe('');
    const detail = parseSaleDetail(detailBody({ customer_name: '', customer: nobody, total: '5700.00',
      payments: [{ method: 'cash', amount: '5700.00' }], lines: [detailLine] }));
    expect(detail.customer_name).toBe('');
    expect(detail.customer).toEqual(nobody);
    // A document that carries a battery is a warranty, and a warranty names its client.
    expect(() => parseCreatedSale(createdBody({ customer: nobody }))).toThrow();
  });

  it('reads one document with the catalogue identity and the units of every line', () => {
    const detail = parseSaleDetail(detailBody());
    expect(detail.customer_name).toBe('Marta Giménez');
    expect(detail.customer.address).toBe('Av. América 123');
    expect(detail.lines[0]).toMatchObject({
      variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
      quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
    });
    expect(detail.lines[0].units.map(unit => unit.warranty_months)).toEqual([12, null]);
  });

  it.each([
    ['a document with no settlement', createdBody({ payments: [] })],
    ['a label that contradicts its own payments', createdBody({ payment_method: 'cash' })],
    ['a warranty number under another branch', createdBody({ warranty_number: '3-000126' })],
    ['a warranty number with a shorter correlative', createdBody({ warranty_number: '2-126' })],
    ['an unadmitted payment method', createdBody({ payment_method: 'bitcoin' })],
    ['a payment with a zero amount', createdBody({ payments: [{ method: 'cash', amount: '0.00' }], payment_method: 'cash' })],
    ['a duplicated payment method', createdBody({ payments: [{ method: 'cash', amount: '1.00' }, { method: 'cash', amount: '2.00' }] })],
    ['a document without lines', createdBody({ lines: [] })],
    ['a line without its frozen minimum', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00', subtotal: '96000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }] }] })],
    ['a line without its units', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00', min_price: '85000.00',
      subtotal: '96000.00' }] })],
    ['a line with more units than its quantity', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00', units: [{ serial_number: 'A', warranty_months: 1 },
        { serial_number: 'B', warranty_months: 1 }] }] })],
    ['a unit with an unknown key', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00',
      units: [{ serial_number: 'A', warranty_months: 1, serial: 'A' }] }] })],
    ['a unit without its term key', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00', units: [{ serial_number: 'A' }] }] })],
    ['a unit whose term is zero', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00', units: [{ serial_number: 'A', warranty_months: 0 }] }] })],
    ['a unit whose term is past 120', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00', units: [{ serial_number: 'A', warranty_months: 121 }] }] })],
    ['a unit with an empty serial', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00', units: [{ serial_number: '', warranty_months: 1 }] }] })],
    ['a unit with a serial over 64 characters', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00', units: [{ serial_number: 'x'.repeat(65), warranty_months: 1 }] }] })],
    ['the same serial twice in one sale', createdBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      min_price: '85000.00', subtotal: '96000.00', units: [{ serial_number: 'ABC123', warranty_months: 1 }] },
    { variant_id: 3, quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00',
      units: [{ serial_number: 'abc123', warranty_months: 1 }] }], total: '192000.00',
    payments: [{ method: 'cash', amount: '192000.00' }], payment_method: 'cash' })],
    ['a client without a name', createdBody({ customer: { name: '', phone: '', document: '', address: '' } })],
    ['a client without its address key', createdBody({ customer: { name: 'Marta Giménez', phone: '', document: '' } })],
    ['a client address over 200 characters', createdBody({ customer: { name: 'Marta Giménez', phone: '', document: '', address: 'x'.repeat(201) } })],
    ['a total that is not canonical', createdBody({ total: '304000' })],
    ['a creation reply without the sale key', JSON.stringify(saleBody())],
  ])('refuses %s', (_, body) => {
    expect(() => parseCreatedSale(body)).toThrow();
  });

  it.each([
    ['an unknown history key', pageBody({ extra: true })],
    ['a row without its line count', pageBody({ sales: [{ ...summary(), lines: undefined }] })],
    ['a zero line count', pageBody({ sales: [summary({ lines: 0 })] })],
    ['a row without its unit count', pageBody({ sales: [{ ...summary(), units_total: undefined }] })],
    ['a row without its warranty count', pageBody({ sales: [{ ...summary(), units_with_warranty: undefined }] })],
    ['a row whose warranties exceed its units', pageBody({ sales: [summary({ units_with_warranty: 4 })] })],
    ['a row with unit counts past the sale bound', pageBody({ sales: [summary({ units_total: 1001, units_with_warranty: 0 })] })],
    ['more rows than the announced page', pageBody({ page_size: 10, sales: Array.from({ length: 11 }, (_, index) => summary({ id: index + 1 })) })],
    ['a page size past the contract', pageBody({ page_size: 101 })],
    ['a page past the announced total', pageBody({ page: 2, sales: [summary()], total_sales: 1 })],
    ['a detail without the catalogue identity', detailBody({ lines: [{ variant_id: 1, quantity: 1, unit_price: '1.00', min_price: '1.00', subtotal: '1.00',
      units: [{ serial_number: 'A', warranty_months: 1 }] }] })],
    ['a detail whose line has no units', detailBody({ lines: [{ variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL',
      capacity_ah: '35', polarity: 'L', quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00' }],
    total: '96000.00', payments: [{ method: 'cash', amount: '96000.00' }] })],
    ['a detail without its payments', detailBody({ payments: [] })],
    ['a detail whose line has an empty units list beside a united one', detailBody({
    payments: [{ method: 'cash', amount: '288000.00' }], total: '288000.00',
    lines: [
      { variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
        quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }] },
      { variant_id: 3, catalog_entry_id: 3, brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'R',
        quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00', units: [] },
    ] })],
    ['a detail whose only line carries more units than pieces', detailBody({ lines: [{
      variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
      quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }] }] })],
    // T4/S15: what a row says it returned closes against its own total and with itself, so a page
    // that contradicts itself is refused instead of drawn.
    ['a row whose returned money is above its total', pageBody({ sales: [summary({
      returns: { returned_amount: '304000.01', fully_returned: false } })] })],
    ['a row that says nothing is left and states a part of the money', pageBody({ sales: [summary({
      returns: { returned_amount: '100000.00', fully_returned: true } })] })],
    ['a row whose returned money is not canonical', pageBody({ sales: [summary({
      returns: { returned_amount: '304000', fully_returned: false } })] })],
    ['a row whose return state lacks its money', pageBody({ sales: [summary({
      returns: { fully_returned: false } })] })],
    ['a row whose return state says nothing about what is left', pageBody({ sales: [summary({
      returns: { returned_amount: '0.00' } })] })],
    ['a row whose fully_returned is not a boolean', pageBody({ sales: [summary({
      returns: { returned_amount: '0.00', fully_returned: 'no' } })] })],
    ['a row whose expired is not a boolean', pageBody({ sales: [summary({
      returns: { returned_amount: '0.00', fully_returned: false, expired: 'si' } })] })],
    ['a row whose expired is a number', pageBody({ sales: [summary({
      returns: { returned_amount: '0.00', fully_returned: false, expired: 1 } })] })],
    ['a row whose return state carries another key', pageBody({ sales: [summary({
      returns: { returned_amount: '0.00', fully_returned: false, kind: 'devolucion' } })] })],
    ['a row whose returns block is not an object', pageBody({ sales: [summary({ returns: 'nada' })] })],
  ])('refuses %s', (_, body) => {
    expect(() => (body.includes('"sales"') ? parseSalePage(body) : parseSaleDetail(body))).toThrow();
  });
});

describe('the sale evidence', () => {
  it('accepts the created document that repeats the exact payload', () => {
    expect(matchesCreateSale(input(), parseCreatedSale(createdBody()))).toBe(true);
  });

  it.each([
    ['another total', createdBody({ total: '400000.00', payment_method: 'cash',
      payments: [{ method: 'cash', amount: '400000.00' }], lines: [
      { variant_id: 1, quantity: 3, unit_price: '96000.00', min_price: '85000.00', subtotal: '288000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null },
          { serial_number: 'ABC125', warranty_months: 12 }] },
      { variant_id: 3, quantity: 1, unit_price: '112000.00', min_price: '100000.00', subtotal: '112000.00',
        units: [{ serial_number: 'TOYO-9', warranty_months: 12 }] },
    ] })],
    ['another settlement', createdBody({ payments: [{ method: 'cash', amount: '304000.00' }], payment_method: 'cash' })],
    ['another line price', createdBody({ total: '302000.00',
      payments: [{ method: 'cash', amount: '190000.00' }, { method: 'transfer', amount: '112000.00' }], lines: [
      { variant_id: 1, quantity: 2, unit_price: '95000.00', min_price: '85000.00', subtotal: '190000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null }] },
      { variant_id: 3, quantity: 1, unit_price: '112000.00', min_price: '100000.00', subtotal: '112000.00',
        units: [{ serial_number: 'TOYO-9', warranty_months: 12 }] },
    ] })],
    ['another term on one unit', createdBody({ lines: [
      { variant_id: 1, quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 6 }, { serial_number: 'ABC124', warranty_months: null }] },
      { variant_id: 3, quantity: 1, unit_price: '112000.00', min_price: '100000.00', subtotal: '112000.00',
        units: [{ serial_number: 'TOYO-9', warranty_months: 12 }] },
    ] })],
    ['a warranty where the seller registered none', createdBody({ lines: [
      { variant_id: 1, quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: 12 }] },
      { variant_id: 3, quantity: 1, unit_price: '112000.00', min_price: '100000.00', subtotal: '112000.00',
        units: [{ serial_number: 'TOYO-9', warranty_months: 12 }] },
    ] })],
    ['another serial on one unit', createdBody({ lines: [
      { variant_id: 1, quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
        units: [{ serial_number: 'ZZZ999', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null }] },
      { variant_id: 3, quantity: 1, unit_price: '112000.00', min_price: '100000.00', subtotal: '112000.00',
        units: [{ serial_number: 'TOYO-9', warranty_months: 12 }] },
    ] })],
    ['another client', createdBody({ customer: { name: 'Otra Persona', phone: '381 555 0199',
      document: '27.884.311', address: 'Av. América 123' } })],
    ['another address', createdBody({ customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '' } })],
    ['a missing line', createdBody({ total: '192000.00', payment_method: 'cash',
      payments: [{ method: 'cash', amount: '192000.00' }],
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
        units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null }] }] })],
  ])('refuses a reply that reports %s', (_, body) => {
    expect(matchesCreateSale(input(), parseCreatedSale(body))).toBe(false);
  });
});

describe('the sale failures', () => {
  it.each([
    [400, '{"error":"invalid_request"}', 'invalid_request'],
    [401, '{"error":"unauthenticated"}', 'unauthenticated'],
    [403, '{"error":"forbidden"}', 'forbidden'],
    [404, '{"error":"not_found"}', 'not_found'],
    [405, '{"error":"method_not_allowed"}', 'method_not_allowed'],
    [409, '{"error":"variant_not_sellable","variant_id":3}', 'variant_not_sellable'],
    [409, '{"error":"below_minimum","variant_id":1}', 'below_minimum'],
    [409, '{"error":"insufficient_stock","variant_id":19}', 'insufficient_stock'],
    [409, '{"error":"serial_already_sold","serial_number":"ABC123"}', 'serial_already_sold'],
    [409, '{"error":"branch_frozen"}', 'branch_frozen'],
    [503, '{"error":"service_unavailable"}', 'service_unavailable'],
  ])('admits the %s %s envelope', (status, body, code) => {
    expect(parseSalesError(body, status)).toMatchObject({ code });
  });

  it('never admits the freeze on another status, and never as a service failure', () => {
    // The freeze of 035 is a 409 the operator acts on: closing the settlement. Any other
    // status is not the house envelope of that refusal, and 503 must keep meaning outage
    // so the counter never reads a frozen branch as a dead server.
    expect(() => parseSalesError('{"error":"branch_frozen"}', 503)).toThrow();
    expect(() => parseSalesError('{"error":"service_unavailable"}', 409)).toThrow();
    expect(salesErrorMessages.branch_frozen).toContain('rendición');
  });

  it('names the variant a line refusal points at', () => {
    expect(parseSalesError('{"error":"below_minimum","variant_id":1}', 409))
      .toEqual({ code: 'below_minimum', variant_id: 1, serial_number: null, mismatch: null, customer_fields: [] });
  });

  it('names the serial a repeated-serial refusal points at', () => {
    expect(parseSalesError('{"error":"serial_already_sold","serial_number":"ABC123"}', 409))
      .toEqual({ code: 'serial_already_sold', variant_id: null, serial_number: 'ABC123', mismatch: null,
        customer_fields: [] });
  });

  it('names the client data the warranty is missing, in the paper order', () => {
    expect(parseSalesError('{"error":"warranty_customer_incomplete","missing":["customer_name","customer_document"]}', 400))
      .toEqual({ code: 'warranty_customer_incomplete', variant_id: null, serial_number: null, mismatch: null,
        customer_fields: ['customer_name', 'customer_document'] });
    // The house envelope of the database trigger names no field at all.
    expect(parseSalesError('{"error":"warranty_customer_incomplete"}', 400))
      .toEqual({ code: 'warranty_customer_incomplete', variant_id: null, serial_number: null, mismatch: null,
        customer_fields: [] });
  });

  it('tells the seller the serial was already sold and that nothing was registered', () => {
    expect(salesErrorMessages.serial_already_sold).toContain('ya se vendió');
    expect(salesErrorMessages.serial_already_sold).toContain('No se registró nada.');
  });

  it('names the side that does not close, with its amount', () => {
    expect(parseSalesError('{"error":"payments_mismatch","missing":"104000.00"}', 400)).toEqual({
      code: 'payments_mismatch', variant_id: null, serial_number: null,
      mismatch: { side: 'missing', amount: '104000.00' }, customer_fields: [],
    });
    expect(parseSalesError('{"error":"payments_mismatch","excess":"6000.00"}', 400)).toEqual({
      code: 'payments_mismatch', variant_id: null, serial_number: null,
      mismatch: { side: 'excess', amount: '6000.00' }, customer_fields: [],
    });
  });

  it.each([
    ['an unadmitted status', '{"error":"forbidden"}', 409],
    ['an unexpected code for the status', '{"error":"retry_conflict"}', 400],
    ['a mismatch without a side', '{"error":"payments_mismatch"}', 400],
    ['a mismatch with both sides', '{"error":"payments_mismatch","missing":"1.00","excess":"2.00"}', 400],
    ['a mismatch with money that is not canonical', '{"error":"payments_mismatch","missing":"1000"}', 400],
    ['a variant refusal without its id', '{"error":"below_minimum"}', 409],
    ['a serial refusal without its serial', '{"error":"serial_already_sold"}', 409],
    ['a serial refusal beside a variant id', '{"error":"serial_already_sold","serial_number":"ABC123","variant_id":1}', 409],
    ['a serial refusal with an empty serial', '{"error":"serial_already_sold","serial_number":""}', 409],
    ['a serial refusal with a padded serial', '{"error":"serial_already_sold","serial_number":" ABC123 "}', 409],
    ['a serial refusal with a serial over 64 characters', `{"error":"serial_already_sold","serial_number":"${'x'.repeat(65)}"}`, 409],
    ['a serial beside another code', '{"error":"forbidden","serial_number":"ABC123"}', 403],
    ['a message beside the code', '{"error":"forbidden","message":"no"}', 403],
    ['a missing-field list out of the paper order', '{"error":"warranty_customer_incomplete","missing":["customer_phone","customer_name"]}', 400],
    ['a repeated missing field', '{"error":"warranty_customer_incomplete","missing":["customer_name","customer_name"]}', 400],
    ['a missing field the paper does not print', '{"error":"warranty_customer_incomplete","missing":["customer_address"]}', 400],
    ['an empty missing-field list', '{"error":"warranty_customer_incomplete","missing":[]}', 400],
    ['a missing-field list that is not a list', '{"error":"warranty_customer_incomplete","missing":"customer_name"}', 400],
    ['a missing-field list beside another key', '{"error":"warranty_customer_incomplete","missing":["customer_name"],"variant_id":1}', 400],
    ['a non-JSON body', 'forbidden', 403],
  ])('refuses %s', (_, body, status) => {
    expect(() => parseSalesError(body, status)).toThrow();
  });
});

describe('the counter transport', () => {
  it('reads one sellable page with the exact query and the session cookie', async () => {
    const fetch = mockFetch().mockResolvedValue(json(sellableBody()));
    const page = await createSalesAPI(fetch).sellable({ search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 25 });
    expect(page.items[0].min_price).toBe('85000.00');
    expect(fetch.mock.calls[0]).toEqual([
      '/api/sales/sellable?page=1&page_size=25',
      { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: undefined },
    ]);
  });

  it('reads the history and one document of it', async () => {
    const fetch = mockFetch()
      .mockResolvedValueOnce(json(pageBody()))
      .mockResolvedValueOnce(json(detailBody()));
    const api = createSalesAPI(fetch);
    expect((await api.history({ search: '', payment_method: '', page: 1, page_size: 10 })).total_sales).toBe(87);
    expect((await api.detail(1)).lines[0].brand).toBe('CAR');
    expect(fetch.mock.calls[1][0]).toBe('/api/sales/1');
  });

  it('trims the address it sends and compares the replied one the way the server does', async () => {
    const asked = input();
    const spaced = { ...asked, customer: { ...asked.customer, address: '  Av. América 123  ' } };
    const fetch = mockFetch().mockResolvedValue(json(createdBody({
      customer: { ...asked.customer, address: 'Av. América 123' },
    }), 201));
    const sale = await createSalesAPI(fetch).create(spaced, csrf);
    expect(sale.customer.address).toBe('Av. América 123');
    // D9: the body carries the trimmed address the server echoes back.
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).customer.address).toBe('Av. América 123');
  });

  it('posts the exact document payload with the session CSRF header', async () => {
    const fetch = mockFetch().mockResolvedValue(new Response(createdBody(), {
      status: 201, headers: { 'Content-Type': 'application/json' },
    }));
    const sale = await createSalesAPI(fetch).create(input(), csrf);
    expect(sale.warranty_number).toBe('2-000126');
    expect(fetch.mock.calls[0]).toEqual(['/api/sales', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: undefined,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(input()),
    }]);
  });

  // S4: cheque travels as the fourth amount of the settlement, alone or mixed, in the frozen order.
  it('posts a settlement collected by cheque and refuses card and qr', async () => {
    const onlyCheque: CreateSaleInput = { ...input(),
      payments: [{ method: 'cheque', amount: '304000.00' }] };
    const fetch = mockFetch().mockResolvedValue(new Response(
      createdBody({ payment_method: 'cheque', payments: [{ method: 'cheque', amount: '304000.00' }] }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }));
    const sale = await createSalesAPI(fetch).create(onlyCheque, csrf);
    expect(sale.payment_method).toBe('cheque');
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).payments).toEqual([{ method: 'cheque', amount: '304000.00' }]);
    // Mixed with transfer, cheque keeps its place in the frozen order cash, transfer, cheque.
    const mixed: CreateSaleInput = { ...input(),
      payments: [{ method: 'transfer', amount: '104000.00' }, { method: 'cheque', amount: '200000.00' }] };
    const mixedFetch = mockFetch().mockResolvedValue(new Response(createdBody({
      payment_method: 'mixed',
      payments: [{ method: 'transfer', amount: '104000.00' }, { method: 'cheque', amount: '200000.00' }],
    }), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    expect((await createSalesAPI(mixedFetch).create(mixed, csrf)).payment_method).toBe('mixed');
    // A settlement out of the frozen order is still refused before it leaves the counter.
    const unordered: CreateSaleInput = { ...input(),
      payments: [{ method: 'cheque', amount: '200000.00' }, { method: 'cash', amount: '104000.00' }] };
    await expect(createSalesAPI(mockFetch()).create(unordered, csrf)).rejects.toMatchObject({ code: 'invalid_request' });
    // Card and the retired qr method are refused before the payload leaves the counter too.
    for (const method of ['card', 'qr']) {
      const retired: CreateSaleInput = { ...input(),
        payments: [{ method, amount: '200000.00' }] };
      await expect(createSalesAPI(mockFetch()).create(retired, csrf)).rejects.toMatchObject({ code: 'invalid_request' });
    }
  });

  it('captures the exact payload before awaiting', async () => {
    let resolve!: (value: Response) => void;
    const fetch = mockFetch().mockReturnValue(new Promise<Response>(yes => { resolve = yes; }));
    const sent = input() as unknown as { lines: { variant_id: number }[]; customer: { name: string } };
    const job = createSalesAPI(fetch).create(sent as unknown as CreateSaleInput, csrf);
    sent.lines[0].variant_id = 99;
    sent.customer.name = 'Otra';
    resolve(new Response(createdBody(), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    await job;
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(input());
  });

  it('reports a settlement that does not close with the side and its amount', async () => {
    const fetch = mockFetch().mockResolvedValue(json('{"error":"payments_mismatch","missing":"104000.00"}', 400));
    const failure = await createSalesAPI(fetch).create(input(), csrf).catch(error => error);
    expect(failure).toBeInstanceOf(SalesAPIError);
    expect(failure).toMatchObject({ code: 'payments_mismatch', status: 400 });
    expect((failure as SalesAPIError).mismatch).toEqual({ side: 'missing', amount: '104000.00' });
    expect(moneyCents((failure as SalesAPIError).mismatch!.amount)).toBe(10_400_000n);
  });

  it('carries the variant a line refusal names', async () => {
    const fetch = mockFetch().mockResolvedValue(json('{"error":"below_minimum","variant_id":3}', 409));
    await expect(createSalesAPI(fetch).create(input(), csrf)).rejects.toMatchObject({
      code: 'below_minimum', status: 409, variantId: 3,
    });
  });

  it('carries the serial a repeated-serial refusal names, so the counter can point at it', async () => {
    const fetch = mockFetch().mockResolvedValue(json('{"error":"serial_already_sold","serial_number":"ABC123"}', 409));
    await expect(createSalesAPI(fetch).create(input(), csrf)).rejects.toMatchObject({
      code: 'serial_already_sold', status: 409, serialNumber: 'ABC123',
    });
  });

  it('carries the client data a warranty refusal names, so the counter can ask for it', async () => {
    const fetch = mockFetch().mockResolvedValue(json(
      '{"error":"warranty_customer_incomplete","missing":["customer_phone","customer_document"]}', 400));
    await expect(createSalesAPI(fetch).create(input(), csrf)).rejects.toMatchObject({
      code: 'warranty_customer_incomplete', status: 400, customerFields: ['customer_phone', 'customer_document'],
    });
    // The house envelope of the database trigger names none: the counter never invents one.
    const bare = mockFetch().mockResolvedValue(json('{"error":"warranty_customer_incomplete"}', 400));
    await expect(createSalesAPI(bare).create(input(), csrf)).rejects.toMatchObject({
      code: 'warranty_customer_incomplete', status: 400, customerFields: [],
    });
  });

  it.each([
    ['a reply under another status', new Response(createdBody(), { status: 200, headers: { 'Content-Type': 'application/json' } })],
    ['a reply that reports another total', new Response(createdBody({ total: '1.00' }), { status: 201, headers: { 'Content-Type': 'application/json' } })],
  ])('refuses to interpret %s', async (_, reply) => {
    const fetch = mockFetch().mockResolvedValue(reply);
    await expect(createSalesAPI(fetch).create(input(), csrf)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('refuses to interpret a page that is not the one asked for', async () => {
    const fetch = mockFetch().mockResolvedValue(json(pageBody({ page_size: 25 })));
    await expect(createSalesAPI(fetch).history({ search: '', payment_method: '', page: 1, page_size: 10 }))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it.each([
    ['a missing CSRF token', input(), ''],
    ['a CSRF token with forbidden characters', input(), 'not a token'],
    ['a document with no payments', { ...input(), payments: [] }, csrf],
    ['a document with no lines', { ...input(), lines: [] }, csrf],
    ['a price with three decimals', { ...input(), lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.000',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }] }] }, csrf],
    ['a term outside its bounds', { ...input(), lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 0 }] }] }, csrf],
    ['a unit without its term key', { ...input(), lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      units: [{ serial_number: 'ABC123' }] }] }, csrf],
    ['a unit count that is not the quantity', { ...input(), lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }] }] }, csrf],
    ['a unit without a serial', { ...input(), lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      units: [{ serial_number: '  ', warranty_months: 12 }] }] }, csrf],
    ['a serial over 64 characters', { ...input(), lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      units: [{ serial_number: 'x'.repeat(65), warranty_months: 12 }] }] }, csrf],
    ['the same serial twice', { ...input(), lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'abc123', warranty_months: 12 }] }] }, csrf],
    ['a line with a warranty term outside the units', { ...input(), lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00',
      warranty_months: 12, units: [{ serial_number: 'ABC123', warranty_months: 12 }] }] }, csrf],
    ['a client without a name', { ...input(), customer: { name: '  ', phone: '', document: '', address: '' } }, csrf],
    ['a battery sale with an empty phone', { ...input(),
      customer: { name: 'Marta', phone: '', document: '27.884.310', address: '' } }, csrf],
    ['a battery sale with a blank document', { ...input(),
      customer: { name: 'Marta', phone: '381 555 0198', document: '  ', address: '' } }, csrf],
    ['a client without its address key', { ...input(), customer: { name: 'Marta', phone: '', document: '' } }, csrf],
    ['a client address over 200 characters', { ...input(),
      customer: { name: 'Marta', phone: '', document: '', address: 'x'.repeat(201) } }, csrf],
  ])('fails closed on %s without any network call', async (_, body, token) => {
    const fetch = mockFetch();
    await expect(createSalesAPI(fetch).create(body as CreateSaleInput, token)).rejects.toMatchObject({
      code: 'invalid_request', status: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the four client keys empty for a sale that names nobody', async () => {
    // S9: a product-only sale carries no client, and the keys are still written.
    const anonymous: CreateSaleInput = {
      payments: [{ method: 'cash', amount: '5700.00' }],
      customer: { name: '', phone: '', document: '', address: '' },
      lines: [{ variant_id: 191, quantity: 3, unit_price: '1900.00', units: [] }],
    };
    const fetch = mockFetch().mockResolvedValue(new Response(createdBody({
      customer: { name: '', phone: '', document: '', address: '' }, total: '5700.00', payment_method: 'cash',
      payments: [{ method: 'cash', amount: '5700.00' }],
      lines: [{ variant_id: 191, quantity: 3, unit_price: '1900.00', min_price: '1500.00', units: [],
        subtotal: '5700.00' }],
    }), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    await createSalesAPI(fetch).create(anonymous, csrf);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).customer).toEqual({
      name: '', phone: '', document: '', address: '',
    });
  });

  it('distinguishes a lost connection from an aborted read', async () => {
    const network = mockFetch().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(createSalesAPI(network).sellable({ search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 25 }))
      .rejects.toMatchObject({ code: 'network', status: null });
    const controller = new AbortController();
    controller.abort();
    const aborted = mockFetch().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(createSalesAPI(aborted).sellable({ search: '', brand: '', capacity: '', polarity: '', page: 1, page_size: 25 }, controller.signal))
      .rejects.toMatchObject({ code: 'aborted', status: null });
  });
});

describe('the two kinds of the sales wire', () => {
  it('asks for the product kind and keeps the battery default untouched', () => {
    expect(sellablePath({ search: '', brand: '', capacity: '', polarity: '', kind: 'other', page: 1, page_size: 25 }))
      .toBe('/api/sales/sellable?kind=other&page=1&page_size=25');
    expect(sellablePath({ search: '', brand: '', capacity: '', polarity: '', kind: 'battery', page: 1, page_size: 25 }))
      .toBe('/api/sales/sellable?page=1&page_size=25');
    // No stale battery filter travels with a product listing.
    expect(sellablePath({ search: 'agua', brand: 'CAR', capacity: '35', polarity: 'L', kind: 'other',
      page: 1, page_size: 10 })).toBe('/api/sales/sellable?search=agua&kind=other&page=1&page_size=10');
    expect(validSellableQuery({ search: '', brand: '', capacity: '', polarity: '', kind: 'other',
      page: 1, page_size: 25 })).toBe(true);
    expect(validSellableQuery({ search: '', brand: '', capacity: '', polarity: '', kind: 'all' as never,
      page: 1, page_size: 25 })).toBe(false);
  });

  it('reads a product item by its shared identity and a battery item by its battery columns', () => {
    const page = parseSellablePage(sellableBody({
      total_variants: 2, items: [sellableItem(), sellableProduct()],
    }));
    expect(page.items[0]).toMatchObject({ variant_id: 1, polarity: 'L', suggested_price: '96000.00' });
    expect(page.items[0].identity).toMatchObject({ kind: 'battery', battery: { brand: 'CAR', model: 'NS40ZL' } });
    expect(page.items[1]).toMatchObject({ variant_id: 191, catalog_entry_id: 96, suggested_price: '1900.00' });
    expect(page.items[1].identity).toEqual({
      variant_id: 191, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L', battery: null,
      fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
    });
    // A product row publishes no battery column at all.
    expect(page.items[1]).not.toHaveProperty('brand');
    expect(page.items[1]).not.toHaveProperty('polarity');
    expect(page.items[1]).not.toHaveProperty('capacity_ah');
  });

  it.each([
    ['a product item carrying a battery column', sellableBody({ total_variants: 1,
      items: [sellableProduct({ brand: 'CAR' })] })],
    ['a battery item carrying an identity', sellableBody({ total_variants: 1,
      items: [sellableItem({ identity: productIdentity() })] })],
    ['a product identity that is a battery', sellableBody({ total_variants: 1,
      items: [sellableProduct({ identity: productIdentity({ kind: 'battery' }) })] })],
    ['a product identity carrying a battery object', sellableBody({ total_variants: 1,
      items: [sellableProduct({ identity: productIdentity({ battery: { brand: 'CAR', model: 'NS40ZL',
        capacity_ah: '35', polarity: 'L' } }) })] })],
    ['a product identity under another variant', sellableBody({ total_variants: 1,
      items: [sellableProduct({ identity: productIdentity({ variant_id: 192 }) })] })],
    ['a product identity without its detail', sellableBody({ total_variants: 1,
      items: [sellableProduct({ identity: { ...productIdentity(), detail: undefined } })] })],
    ['a product identity with an unknown key', sellableBody({ total_variants: 1,
      items: [sellableProduct({ identity: productIdentity({ label: 'Agua' }) })] })],
  ])('refuses %s', (_, body) => {
    expect(() => parseSellablePage(body)).toThrow();
  });

  it('reads a mixed history row whose product line carries no unit', () => {
    // A product is counted and carries no piece, so a sale with two lines may carry one unit.
    const page = parseSalePage(pageBody({ sales: [summary({ lines: 2, units_total: 1, units_with_warranty: 1 })] }));
    expect(page.sales[0]).toMatchObject({ lines: 2, units_total: 1, units_with_warranty: 1 });
  });

  it('reads a product line of a detail by its identity and no battery column', () => {
    const detail = parseSaleDetail(detailBody({
      total: '197700.00', payments: [{ method: 'cash', amount: '197700.00' }],
      lines: [
        { variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
          quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00',
          units: [{ serial_number: 'ABC123', warranty_months: 12 }, { serial_number: 'ABC124', warranty_months: null }] },
        { variant_id: 191, catalog_entry_id: 96, identity: productIdentity(),
          quantity: 3, unit_price: '1900.00', min_price: '1500.00', units: [], subtotal: '5700.00' },
      ],
    }));
    expect(detail.lines[1]).toMatchObject({ variant_id: 191, catalog_entry_id: 96, quantity: 3, units: [] });
    expect(detail.lines[1].identity).toMatchObject({ kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L' });
    expect(detail.lines[1]).not.toHaveProperty('brand');
    expect(detail.lines[1]).not.toHaveProperty('polarity');
    // The battery line still reads its own battery columns.
    expect(detail.lines[0]).toMatchObject({ brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' });
  });

  it('reads a created product line as quantity plus an empty units array', () => {
    const sale = parseCreatedSale(createdBody({
      total: '5700.00', payment_method: 'cash', payments: [{ method: 'cash', amount: '5700.00' }],
      lines: [{ variant_id: 191, quantity: 3, unit_price: '1900.00', min_price: '1500.00',
        units: [], subtotal: '5700.00' }],
    }));
    expect(sale.lines[0]).toMatchObject({ variant_id: 191, quantity: 3, units: [] });
  });

  it.each([
    ['a product line carrying a battery column', detailBody({ total: '57600.00',
      payments: [{ method: 'cash', amount: '57600.00' }], lines: [
        { variant_id: 191, catalog_entry_id: 96, identity: productIdentity(), brand: 'CAR',
          quantity: 3, unit_price: '1900.00', min_price: '1500.00', units: [], subtotal: '5700.00' }] })],
    ['a battery line carrying an identity', detailBody({ lines: [
      { variant_id: 1, catalog_entry_id: 1, identity: productIdentity({ variant_id: 1 }), brand: 'CAR',
        model: 'NS40ZL', capacity_ah: '35', polarity: 'L', quantity: 2, unit_price: '96000.00',
        min_price: '85000.00', subtotal: '192000.00', units: [{ serial_number: 'ABC123', warranty_months: 12 },
          { serial_number: 'ABC124', warranty_months: null }] }] })],
    ['a product line carrying a unit', detailBody({ total: '5700.00',
      payments: [{ method: 'cash', amount: '5700.00' }], lines: [
        { variant_id: 191, catalog_entry_id: 96, identity: productIdentity(), quantity: 1,
          unit_price: '1900.00', min_price: '1500.00', subtotal: '1900.00',
          units: [{ serial_number: 'ABC123', warranty_months: 12 }] }] })],
    ['a product identity that does not fit its line', detailBody({ total: '5700.00',
      payments: [{ method: 'cash', amount: '5700.00' }], lines: [
        { variant_id: 191, catalog_entry_id: 96, identity: productIdentity({ kind: 'battery' }), quantity: 3,
          unit_price: '1900.00', min_price: '1500.00', units: [], subtotal: '5700.00' }] })],
  ])('refuses %s', (_, body) => {
    expect(() => parseSaleDetail(body)).toThrow();
  });
});

// T4: the detail publishes what the sale already returned and what is left, and one route
// states the return. The block is additive: a document stored before it keeps reading as a
// sale with nothing returned, and every refusal of the return keeps its own code (S15, S16).
describe('the returns of a sale', () => {
  it('reads what the sale already returned, line by line and unit by unit', () => {
    const detail = parseSaleDetail(detailWithReturns({}, openReturns({
      returned_amount: '96000.00',
      lines: [{ variant_id: 1, sold: 2, returned: 1, remaining: 1 }],
      units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: true },
        { variant_id: 1, ordinal: 2, serial_number: 'ABC124', returned: false }],
    })));
    expect(detail.returns).toEqual({
      returned_amount: '96000.00', fully_returned: false, deadline: '2026-12-04T23:35:02Z', expired: false,
      lines: [{ variant_id: 1, sold: 2, returned: 1, remaining: 1 }],
      units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: true },
        { variant_id: 1, ordinal: 2, serial_number: 'ABC124', returned: false }],
    });
  });

  it('reads a detail published before the returns key as a sale with nothing returned', () => {
    // The key is additive, so a read that predates it publishes the document it always did. It
    // is recoverable history and never a refusal: the block is absent, which is not the same as
    // an empty one, and the screen decides its offer from the server's answer alone (S5).
    const detail = parseSaleDetail(detailBody());
    expect(detail.returns).toBeNull();
    expect(detail.total).toBe('192000.00');
    expect(detail.lines[0].quantity).toBe(2);
  });

  it.each([
    ['an unknown key', openReturns({ extra: true })],
    ['a block without its money', openReturns({ returned_amount: undefined })],
    ['a block without its deadline', openReturns({ deadline: undefined })],
    ['a money that is not canonical', openReturns({ returned_amount: '0' })],
    ['a money with three decimals', openReturns({ returned_amount: '0.000' })],
    ['a deadline that is not a timestamp', openReturns({ deadline: '2026-12-04' })],
    ['a flag that is not a boolean', openReturns({ expired: 'no' })],
    ['a block with no line at all', openReturns({ lines: [] })],
    ['a line the sale does not have', openReturns({
      lines: [{ variant_id: 9, sold: 1, returned: 0, remaining: 1 }], units: [] })],
    ['a sold count that contradicts the line', openReturns({
      lines: [{ variant_id: 1, sold: 3, returned: 0, remaining: 3 }] })],
    ['a returned count above the sold one', openReturns({
      lines: [{ variant_id: 1, sold: 2, returned: 3, remaining: 0 }] })],
    ['a remaining that is not sold minus returned', openReturns({
      lines: [{ variant_id: 1, sold: 2, returned: 1, remaining: 2 }] })],
    ['a fully-returned flag that contradicts the lines', openReturns({ fully_returned: true })],
    ['a returned money that is not the money of the returned lines', openReturns({
      returned_amount: '96000.00' })],
    ['units of a line the sale does not have', openReturns({
      units: [{ variant_id: 9, ordinal: 1, serial_number: 'ABC123', returned: false }] })],
    ['a unit without its ordinal', openReturns({
      units: [{ variant_id: 1, serial_number: 'ABC123', returned: false }] })],
    ['a unit under ordinal zero', openReturns({
      units: [{ variant_id: 1, ordinal: 0, serial_number: 'ABC123', returned: false }] })],
    ['units out of their ordinal order', openReturns({
      units: [{ variant_id: 1, ordinal: 2, serial_number: 'ABC124', returned: false },
        { variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: false }] })],
    ['a unit past the sold units of its line', openReturns({
      units: [{ variant_id: 1, ordinal: 3, serial_number: 'ABC123', returned: false }] })],
    ['a padded serial', openReturns({
      units: [{ variant_id: 1, ordinal: 1, serial_number: ' ABC123 ', returned: false }] })],
    ['the same serial twice', openReturns({
      units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: false },
        { variant_id: 1, ordinal: 2, serial_number: 'abc123', returned: false }] })],
    ['a unit of another shape', openReturns({
      units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: false, serial: 'ABC123' }] })],
  ])('refuses a returns block with %s', (_, returns) => {
    expect(() => parseSaleDetail(detailWithReturns({}, returns))).toThrow();
  });

  it.each([
    ['a list', []],
    ['the JSON null', null],
    ['a text', 'nada'],
  ])('refuses a returns block that is %s', (_, returns) => {
    expect(() => parseSaleDetail(detailWithReturns({}, returns))).toThrow();
  });

  it('addresses the return of one sale, apart from its detail', () => {
    expect(saleReturnPath(7)).toBe('/api/sales/7/returns');
    expect(saleReturnPath(7)).not.toBe(saleDetailPath(7));
    expect(() => saleReturnPath(0)).toThrow();
    expect(() => saleReturnPath(1.5)).toThrow();
  });
});

describe('the return payload the counter freezes', () => {
  it('sends a cancellation with no lines at all and the canonical motive', () => {
    const input = canonicalReturnInput({ kind: 'cancelacion', operation_key: returnKey,
      reason: '  Cliente cambió de opinión  ' });
    expect(input).toEqual({ kind: 'cancelacion', operation_key: returnKey, reason: 'Cliente cambió de opinión' });
    expect(input).not.toHaveProperty('lines');
  });

  it('sends a partial return with one entry per chosen line, ascending by variant', () => {
    const input = canonicalReturnInput({
      kind: 'devolucion', operation_key: returnKey, reason: 'Cliente devuelve una batería',
      lines: [{ variant_id: 3, quantity: 2 }, { variant_id: 1, quantity: 1 }],
    });
    expect(input.lines).toEqual([{ variant_id: 1, quantity: 1 }, { variant_id: 3, quantity: 2 }]);
  });

  it('refuses a partial return that carries no lines key at all', () => {
    expect(() => canonicalReturnInput({ kind: 'devolucion', operation_key: returnKey,
      reason: 'Cliente devuelve una batería' })).toThrow();
  });

  it.each([
    ['a cancellation that names lines', { kind: 'cancelacion', lines: [{ variant_id: 1, quantity: 1 }] }],
    ['a cancellation with an empty list of lines', { kind: 'cancelacion', lines: [] }],
    ['a partial return whose lines are not a list', { lines: 'una' }],
    ['a partial return with an empty list', { kind: 'devolucion', lines: [] }],
    ['an unadmitted kind', { kind: 'nota_credito' }],
    ['a blank motive', { reason: '   ' }],
    ['a motive past five hundred characters', { reason: 'x'.repeat(501) }],
    ['a key that is too short', { operation_key: 'corta' }],
    ['a key with a forbidden character', { operation_key: 'c'.repeat(15) + '!' }],
    ['a key past a hundred and twenty-eight characters', { operation_key: 'c'.repeat(129) }],
    ['a repeated variant', { lines: [{ variant_id: 1, quantity: 1 }, { variant_id: 1, quantity: 2 }] }],
    ['a zero quantity', { lines: [{ variant_id: 1, quantity: 0 }] }],
    ['a quantity past its bound', { lines: [{ variant_id: 1, quantity: 1_000_001 }] }],
    ['a line with an unknown key', { lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00' }] }],
    ['a line that is not a variant', { lines: [{ variant_id: 0, quantity: 1 }] }],
    ['an unknown top-level key', { total: '96000.00' }],
  ])('refuses %s before a single byte is sent', (_, overrides) => {
    expect(() => canonicalReturnInput({ ...returnInput(), ...overrides } as never)).toThrow();
  });
});

describe('the returned document read', () => {
  it('reads the document with its lines, its money and the units that came back', () => {
    const document = parseSaleReturnDocument(returnReply());
    expect(document).toMatchObject({
      id: 4, sale_id: 1, branch_location_id: 2, kind: 'devolucion', amount: '96000.00',
      reason: 'Cliente devuelve una batería', created_by_account_id: 2, created_at: '2026-11-05T15:10:00Z',
    });
    expect(document.lines[0].units).toEqual([{ ordinal: 1, serial_number: 'ABC123' }]);
  });

  it('reads a cancellation that brings back every line of the sale', () => {
    const document = parseSaleReturnDocument(returnReply({
      kind: 'cancelacion', amount: '192000.00', reason: 'Cliente devuelve todo',
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', subtotal: '192000.00',
        units: [{ ordinal: 1, serial_number: 'ABC123' }, { ordinal: 2, serial_number: 'ABC124' }] }],
    }));
    expect(document.kind).toBe('cancelacion');
    expect(document.lines[0].quantity).toBe(2);
  });

  it.each([
    ['another key of the envelope', JSON.stringify({ sale: returnDocument() })],
    ['an unknown document key', JSON.stringify({ return: { ...returnDocument(), total: '96000.00' } })],
    ['an unadmitted kind', returnReply({ kind: 'nota_credito' })],
    ['a money that is not canonical', returnReply({ amount: '96000' })],
    ['a reason that is not trimmed', returnReply({ reason: ' Cliente  ' })],
    ['a blank reason', returnReply({ reason: '   ' })],
    ['a created_at that is not a timestamp', returnReply({ created_at: '2026-11-05' })],
    ['a document without lines', returnReply({ lines: [] })],
    ['lines out of their variant order', returnReply({
      amount: '192000.00',
      lines: [{ variant_id: 3, quantity: 1, unit_price: '96000.00', subtotal: '96000.00', units: [] },
        { variant_id: 1, quantity: 1, unit_price: '96000.00', subtotal: '96000.00', units: [] }] })],
    ['a money that is not the money of the lines', returnReply({ amount: '98000.00' })],
    ['a subtotal that is not quantity times price', returnReply({ amount: '96000.00',
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', subtotal: '96000.00',
        units: [{ ordinal: 1, serial_number: 'ABC123' }, { ordinal: 2, serial_number: 'ABC124' }] }] })],
    ['more units than the returned quantity', returnReply({
      lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00', subtotal: '96000.00',
        units: [{ ordinal: 1, serial_number: 'ABC123' }, { ordinal: 2, serial_number: 'ABC124' }] }] })],
    ['units out of their ordinal order', returnReply({
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', subtotal: '192000.00',
        units: [{ ordinal: 2, serial_number: 'ABC124' }, { ordinal: 1, serial_number: 'ABC123' }] }],
      amount: '192000.00' })],
    ['the same serial twice', returnReply({
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', subtotal: '192000.00',
        units: [{ ordinal: 1, serial_number: 'ABC123' }, { ordinal: 2, serial_number: 'abc123' }] }],
      amount: '192000.00' })],
  ])('refuses a document that reports %s', (_, body) => {
    expect(() => parseSaleReturnDocument(body)).toThrow();
  });

  it('accepts the document only when it repeats the intent that was sent', () => {
    const sent = canonicalReturnInput(returnInput());
    expect(matchesReturn(sent, parseSaleReturnDocument(returnReply()))).toBe(true);
    // Another kind, another motive or another set of lines is another document.
    expect(matchesReturn(sent, parseSaleReturnDocument(returnReply({ kind: 'cancelacion' })))).toBe(false);
    expect(matchesReturn(sent, parseSaleReturnDocument(returnReply({ reason: 'Otro motivo' })))).toBe(false);
    expect(matchesReturn(sent, parseSaleReturnDocument(returnReply({
      amount: '192000.00',
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', subtotal: '192000.00',
        units: [{ ordinal: 1, serial_number: 'ABC123' }, { ordinal: 2, serial_number: 'ABC124' }] }],
    })))).toBe(false);
  });
});

describe('the return transport', () => {
  it('states the return of the sale with the session CSRF header', async () => {
    const fetch = mockFetch().mockResolvedValue(json(returnReply(), 201));
    const document = await createSalesAPI(fetch).returnSale(1, returnInput(), csrf);
    expect(document.id).toBe(4);
    expect(fetch.mock.calls[0]).toEqual(['/api/sales/1/returns', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: undefined,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ kind: 'devolucion', operation_key: returnKey,
        reason: 'Cliente devuelve una batería', lines: [{ variant_id: 1, quantity: 1 }] }),
    }]);
  });

  it('states a cancellation with no lines key at all', async () => {
    const fetch = mockFetch().mockResolvedValue(json(returnReply({
      kind: 'cancelacion', amount: '192000.00', reason: 'Cliente devuelve todo',
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', subtotal: '192000.00',
        units: [{ ordinal: 1, serial_number: 'ABC123' }, { ordinal: 2, serial_number: 'ABC124' }] }],
    }), 201));
    await createSalesAPI(fetch).returnSale(1, { kind: 'cancelacion', operation_key: returnKey,
      reason: '  Cliente devuelve todo  ' }, csrf);
    const body = String(fetch.mock.calls[0][1]?.body);
    expect(JSON.parse(body)).toEqual({ kind: 'cancelacion', operation_key: returnKey,
      reason: 'Cliente devuelve todo' });
    expect(body).not.toContain('"lines"');
  });

  it('carries the refusal of a return with its own code and the battery it names', async () => {
    const claimed = mockFetch().mockResolvedValue(
      json('{"error":"unit_under_claim","serial_number":"ABC123"}', 409));
    await expect(createSalesAPI(claimed).returnSale(1, returnInput(), csrf)).rejects.toMatchObject({
      code: 'unit_under_claim', status: 409, serialNumber: 'ABC123',
    });
    const returned = mockFetch().mockResolvedValue(
      json('{"error":"unit_already_returned","serial_number":"ABC124"}', 409));
    await expect(createSalesAPI(returned).returnSale(1, returnInput(), csrf)).rejects.toMatchObject({
      code: 'unit_already_returned', status: 409, serialNumber: 'ABC124',
    });
    const exceeds = mockFetch().mockResolvedValue(
      json('{"error":"return_exceeds_remaining","variant_id":3}', 409));
    await expect(createSalesAPI(exceeds).returnSale(1, returnInput(), csrf)).rejects.toMatchObject({
      code: 'return_exceeds_remaining', status: 409, variantId: 3,
    });
    const closed = mockFetch().mockResolvedValue(json('{"error":"return_window_closed"}', 409));
    await expect(createSalesAPI(closed).returnSale(1, returnInput(), csrf)).rejects.toMatchObject({
      code: 'return_window_closed', status: 409,
    });
  });

  it.each([
    ['another status', new Response(returnReply(), { status: 200, headers: { 'Content-Type': 'application/json' } })],
    ['another document of another sale', json(returnReply({ sale_id: 2 }), 201)],
    ['another kind', json(returnReply({ kind: 'cancelacion' }), 201)],
    ['another motive', json(returnReply({ reason: 'Otro motivo' }), 201)],
    ['a document that does not repeat the lines', json(returnReply({ amount: '192000.00',
      lines: [{ variant_id: 1, quantity: 2, unit_price: '96000.00', subtotal: '192000.00',
        units: [{ ordinal: 1, serial_number: 'ABC123' }, { ordinal: 2, serial_number: 'ABC124' }] }] }), 201)],
  ])('refuses to interpret a reply with %s', async (_, reply) => {
    const fetch = mockFetch().mockResolvedValue(reply);
    await expect(createSalesAPI(fetch).returnSale(1, returnInput(), csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('fails closed on a payload it cannot send, without any network call', async () => {
    const fetch = mockFetch();
    await expect(createSalesAPI(fetch).returnSale(1, { ...returnInput(), reason: ' ' }, csrf))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    await expect(createSalesAPI(fetch).returnSale(1, returnInput(), 'not a token'))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    await expect(createSalesAPI(fetch).returnSale(0, returnInput(), csrf))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });
});
