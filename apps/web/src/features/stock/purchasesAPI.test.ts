import { describe, expect, it, vi } from 'vitest';
import {
  FundAPIError, createFundAPI, fundAdmittedErrors, fundErrorMessages, fundKindLabels, fundLedgerPath,
  fundLedgerUnavailable, parseFundCorrection, parseFundError, parseFundLedger, parseFundMovement,
  PurchaseAPIError, createPurchaseAPI, parsePurchaseDocument, parsePurchaseError, parsePurchaseLastPrices,
  parsePurchaseListing, parsePurchaseMaterials, parsePurchaseModels, parsePurchasePage, parsePurchaseReceived,
  purchaseAdmittedErrors, purchaseDetailPath, purchaseErrorMessages, purchaseFailureIsDefinite,
  purchaseHistoryPath, purchaseListingPath, purchasePeriodToken, purchaseReversePath,
  type FundCorrectionInput, type FundMovementInput, type PurchaseHistoryRow, type PurchasePeriod,
} from './purchasesAPI';
import { purchaseMaxBalanceRows, purchaseMaxLines,
  type PurchaseInput, type PurchaseReversalInput } from './purchaseModel';

const csrf = 'c'.repeat(43);
const key = 'purchase_key_0001';
const input = (patch: Partial<PurchaseInput> = {}): PurchaseInput => ({
  operation_key: key,
  note: 'Remito 0002',
  used_lines: [{ model: 'NS60ZL', quantity: 1, unit_price: '25000.00' }],
  scrap_lines: [{ material_id: 1, kg: '12.400', price_per_kg: '8000.00' }],
  paid_cash: '124200.00',
  paid_transfer: '0.00',
  ...patch,
});
const documentBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 7, location_id: 2, note: 'Remito 0002', total: '124200.00', paid_cash: '124200.00',
  paid_transfer: '0.00', created_by_account_id: 3, created_at: '2026-11-11T18:20:00Z',
  reverses_purchase_id: null, reversed_by: null, reason: '',
  used_lines: [{ model: 'NS60ZL', quantity: 1, unit_price: '25000.00', amount: '25000.00' }],
  scrap_lines: [{ material_id: 1, name: 'Cobre', kg: '12.400', price_per_kg: '8000.00', amount: '99200.00' }],
  ...overrides,
});
const reversalBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 8, location_id: 2, note: '', total: '-124200.00', paid_cash: '-124200.00',
  paid_transfer: '0.00', created_by_account_id: 3, created_at: '2026-11-12T09:00:00Z',
  reverses_purchase_id: 7, reversed_by: null, reason: 'pesaje mal tipeado',
  used_lines: [{ model: 'NS60ZL', quantity: -1, unit_price: '25000.00', amount: '-25000.00' }],
  scrap_lines: [{ material_id: 1, name: 'Cobre', kg: '-12.400', price_per_kg: '8000.00', amount: '-99200.00' }],
  ...overrides,
});
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const mockFetch = () => vi.fn<typeof fetch>();
const historyRow = (overrides: Record<string, unknown> = {}) => ({
  id: 7, created_at: '2026-11-11T18:20:00Z', total: '124200.00',
  reverses_purchase_id: null, reversed_by: null, used_units: 1, scrap_lines: 1, ...overrides,
});
const historyBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 25, total_purchases: 1, purchases: [historyRow()], ...overrides,
});
const reversalInput: PurchaseReversalInput = { operation_key: 'reverse_key_00001', reason: 'pesaje mal tipeado' };
const row = (overrides: Partial<PurchaseHistoryRow> = {}): PurchaseHistoryRow => ({
  id: 7, created_at: '2026-11-11T18:20:00Z', total_cents: 12_420_000n,
  reverses_purchase_id: null, reversed_by: null, used_units: 1, scrap_lines: 1, ...overrides,
});

describe('purchase document decoding', () => {
  it('reads money and weight as integer units, never a float', () => {
    const document = parsePurchaseDocument(documentBody());
    expect(document).toMatchObject({
      id: 7, location_id: 2, note: 'Remito 0002', total_cents: 12_420_000n,
      paid_cash_cents: 12_420_000n, paid_transfer_cents: 0n,
      created_by_account_id: 3, created_at: '2026-11-11T18:20:00Z',
      reverses_purchase_id: null, reversed_by: null, reason: '',
    });
    expect(document.used_lines[0]).toEqual({
      model: 'NS60ZL', quantity: 1, unit_price_cents: 2_500_000n, amount_cents: 2_500_000n,
    });
    expect(document.scrap_lines[0]).toEqual({
      material_id: 1, name: 'Cobre', kg_milli: 12_400n, price_per_kg_cents: 800_000n, amount_cents: 9_920_000n,
    });
    expect(Object.isFrozen(document)).toBe(true);
  });

  it('reads a counter-document with negative quantities, weights and amounts', () => {
    const document = parsePurchaseDocument(reversalBody());
    expect(document.total_cents).toBe(-12_420_000n);
    expect(document.used_lines[0].quantity).toBe(-1);
    expect(document.scrap_lines[0].kg_milli).toBe(-12_400n);
    expect(document.reverses_purchase_id).toBe(7);
    expect(document.reason).toBe('pesaje mal tipeado');
  });

  it.each([
    ['an extra field', documentBody({ extra: 1 })],
    ['a missing field', JSON.stringify({ id: 7, location_id: 2 })],
    ['a duplicated key', '{"id":7,"id":8,"location_id":2,"note":"","total":"1.00","paid_cash":"1.00","paid_transfer":"0.00","created_by_account_id":3,"created_at":"2026-11-11T18:20:00Z","reverses_purchase_id":null,"reversed_by":null,"reason":"","used_lines":[],"scrap_lines":[]}'],
    ['a warehouse location', documentBody({ location_id: 1 })],
    ['a total that does not add up', documentBody({ total: '1.00' })],
    ['a settlement that does not close', documentBody({ paid_transfer: '1.00' })],
    ['a line amount that is not quantity times price', documentBody({
      used_lines: [{ model: 'NS60ZL', quantity: 2, unit_price: '25000.00', amount: '25000.00' }] })],
    ['a scrap amount that is not rounded half up', documentBody({
      scrap_lines: [{ material_id: 1, name: 'Cobre', kg: '12.400', price_per_kg: '8000.00', amount: '99200.01' }] })],
    ['a non canonical weight', documentBody({
      scrap_lines: [{ material_id: 1, name: 'Cobre', kg: '12.4', price_per_kg: '8000.00', amount: '99200.00' }] })],
    ['unordered used lines', documentBody({
      used_lines: [{ model: 'ZZ99', quantity: 1, unit_price: '1.00', amount: '1.00' },
        { model: 'AA11', quantity: 1, unit_price: '1.00', amount: '1.00' }], total: '99202.00',
      paid_cash: '99202.00' })],
    ['unordered scrap lines', documentBody({
      scrap_lines: [{ material_id: 2, name: 'Aluminio', kg: '1.000', price_per_kg: '1.00', amount: '1.00' },
        { material_id: 1, name: 'Cobre', kg: '1.000', price_per_kg: '1.00', amount: '1.00' }],
      used_lines: [], total: '2.00', paid_cash: '2.00' })],
    ['a document with no line', documentBody({ used_lines: [], scrap_lines: [], total: '0.00', paid_cash: '0.00' })],
    ['a positive document that reverses another', documentBody({ reverses_purchase_id: 6 })],
    ['a counter-document without a reason', reversalBody({ reason: '' })],
    ['a counter-document with a positive line', reversalBody({
      used_lines: [{ model: 'NS60ZL', quantity: 1, unit_price: '25000.00', amount: '25000.00' }] })],
    ['an impossible date', documentBody({ created_at: '2026-02-31T00:00:00Z' })],
    ['a note with NUL', documentBody({ note: 'a\u0000b' })],
  ])('rejects %s', (_, raw) => {
    expect(() => parsePurchaseDocument(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('still refuses a document that carries more lines than a document may write', () => {
    // The per-document line limit is a document's own, not the pending balance's: one line over it
    // is a document this server never wrote.
    const used = Array.from({ length: purchaseMaxLines + 1 }, (_, index) => ({
      model: `M${String(index).padStart(3, '0')}`, quantity: 1, unit_price: '1.00', amount: '1.00' }));
    const scrap = Array.from({ length: purchaseMaxLines + 1 }, (_, index) => ({
      material_id: index + 1, name: 'Cobre', kg: '1.000', price_per_kg: '1.00', amount: '1.00' }));
    const total = `${String(used.length + scrap.length)}.00`;
    expect(() => parsePurchaseDocument(documentBody({ used_lines: used, scrap_lines: [],
      total, paid_cash: total }))).toThrow('Respuesta inválida del servidor.');
    expect(() => parsePurchaseDocument(documentBody({ used_lines: [], scrap_lines: scrap,
      total, paid_cash: total }))).toThrow('Respuesta inválida del servidor.');
  });
});

const pendingPeriod = { kind: 'pending', closing_id: null, from: null, to: null, label: 'Pendiente' };
const closedPeriod = (id: number) => ({ kind: 'settlement', closing_id: id,
  from: '2026-10-23T10:00:00Z', to: '2026-11-12T18:20:00Z', label: `Rendición #${id}` });
const openPeriod = { kind: 'open', closing_id: 9, from: '2026-11-12T18:20:00Z',
  to: '2026-11-20T09:00:00Z', label: 'En curso' };
const allPeriod = { kind: 'all', closing_id: null, from: null, to: null, label: 'Todo el historial' };
// A branch that counted everything: both keys are zero, and the rows stay published.
const zeroBalance = {
  used: [{ model: 'NS60ZL', bought: '12', delivered: '12', balance: '0' }],
  scrap: [{ material_id: 1, bought: '120.500', delivered: '120.500', balance: '0.000' }],
};
// The header numbers of the period that was asked for: a window states the money that left the cash
// box, and the pending period states no money at all because a balance is material, not money.
const zeroTotals = { money: null, used_units: '0', scrap_kg: '0.000' };
const windowTotals = { money: '1616600.00', used_units: '17', scrap_kg: '204.700' };
const listingBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 25, total_purchases: 1, purchases: [historyRow()],
  period: pendingPeriod, totals: zeroTotals, balance: zeroBalance, ...overrides,
});

describe('purchase reads', () => {
  it('parses one newest-first history page', () => {
    const page = parsePurchasePage(historyBody());
    expect(page).toEqual({ page: 1, page_size: 25, total_purchases: 1, purchases: [{
      id: 7, created_at: '2026-11-11T18:20:00Z', total_cents: 12_420_000n,
      reverses_purchase_id: null, reversed_by: null, used_units: 1, scrap_lines: 1,
    }] });
  });

  it.each([
    ['a wrong page size', historyBody({ page_size: 15 })],
    ['rows beyond the total', historyBody({ total_purchases: 1, purchases: [historyRow(), historyRow({ id: 6 })] })],
    ['a row without any line', historyBody({ purchases: [historyRow({ used_units: 0, scrap_lines: 0 })] })],
    ['a positive row that reverses another', historyBody({ purchases: [historyRow({ reverses_purchase_id: 6 })] })],
    ['a counter row with a positive total', historyBody({ purchases: [historyRow({ reverses_purchase_id: 6 })] })],

    ['rows out of newest-first order', historyBody({ total_purchases: 2,
      purchases: [historyRow({ id: 6 }), historyRow({ id: 7 })] })],
  ])('rejects %s', (_, raw) => {
    expect(() => parsePurchasePage(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('parses the listing: the selector, the chosen period, the totals and the pending balance', () => {
    const listing = parsePurchaseListing(listingBody({
      balance: {
        used: [{ model: 'NS60ZL', bought: '12', delivered: '2', balance: '10' }],
        scrap: [{ material_id: 1, bought: '120.500', delivered: '4.000', balance: '116.500' }],
      },
      totals: { money: null, used_units: '10', scrap_kg: '116.500' },
    }));
    expect(listing).not.toHaveProperty('periods');
    expect(listing.period).toEqual({ kind: 'pending', closing_id: null, from: null, to: null,
      label: 'Pendiente' });
    expect(listing.balance).toEqual({
      used: [{ model: 'NS60ZL', bought: 12, delivered: 2, balance: 10 }],
      scrap: [{ material_id: 1, bought_milli: 120_500n, delivered_milli: 4_000n,
        balance_milli: 116_500n }],
    });
    // The pending header is the balance's own reading and states no money.
    expect(listing.totals).toEqual({ money_cents: null, used_units: 10, scrap_kg_milli: 116_500n });
    expect(listing.purchases).toHaveLength(1);
    expect(Object.isFrozen(listing)).toBe(true);
  });

  it('reads a pending balance with more rows than a document may carry lines', () => {
    // The balance is one row per model of the catalogue, and the catalogue grows: 240 rows is a fact
    // about the catalogue, not a balance that lied, so the listing is read whole instead of refused.
    const rows = Array.from({ length: purchaseMaxLines + 50 }, (_, index) => ({
      model: `M${String(index).padStart(3, '0')}`, bought: '1', delivered: '0', balance: '1' }));
    const listing = parsePurchaseListing(listingBody({ balance: { used: rows, scrap: [] },
      totals: { money: null, used_units: String(rows.length), scrap_kg: '0.000' } }));
    expect(listing.balance?.used).toHaveLength(purchaseMaxLines + 50);
    expect(listing.balance?.used[0]).toEqual({ model: 'M000', bought: 1, delivered: 0, balance: 1 });
    expect(listing.totals).toEqual({ money_cents: null, used_units: purchaseMaxLines + 50,
      scrap_kg_milli: 0n });
  });

  it('refuses a balance with more rows than one row per model could explain', () => {
    // The balance has its own lie guard: far above any catalogue, so an answer past it is not a
    // balance at all and the listing is refused whole.
    const rows = Array.from({ length: purchaseMaxBalanceRows + 1 }, (_, index) => ({
      model: `M${String(index).padStart(5, '0')}`, bought: '1', delivered: '0', balance: '1' }));
    expect(() => parsePurchaseListing(listingBody({ balance: { used: rows, scrap: [] },
      totals: { money: null, used_units: String(rows.length), scrap_kg: '0.000' } })))
      .toThrow('Respuesta inválida del servidor.');
  });

  it('parses a settlement listing with its window, its own totals and no balance', () => {
    const listing = parsePurchaseListing(listingBody({ period: closedPeriod(7), balance: null,
      totals: windowTotals }));
    expect(listing.period).toEqual(closedPeriod(7));
    expect(listing.balance).toBeNull();
    // A window states the money that left the cash box beside its units and its kilos.
    expect(listing.totals).toEqual({ money_cents: 161_660_000n, used_units: 17,
      scrap_kg_milli: 204_700n });
  });

  it('names every period as the wire names it: the closing id or the kind', () => {
    expect(purchasePeriodToken(pendingPeriod as PurchasePeriod)).toBe('pending');
    expect(purchasePeriodToken(closedPeriod(7) as PurchasePeriod)).toBe('7');
    expect(purchasePeriodToken(openPeriod as PurchasePeriod)).toBe('9');
    expect(purchasePeriodToken(allPeriod as PurchasePeriod)).toBe('all');
  });

  it.each([
    ['an extra key', listingBody({ extra: 1 })],
    ['a missing balance under pending', listingBody({ balance: null })],
    ['a balance under a period that is a window', listingBody({ period: allPeriod, balance: zeroBalance,
      totals: windowTotals })],
    ['the retired period selector the route no longer publishes', listingBody({
      periods: [pendingPeriod, closedPeriod(7), allPeriod] })],
    ['a pending period that carries a window', listingBody({
      period: { ...pendingPeriod, to: '2026-11-12T18:20:00Z' } })],
    ['a settlement period without a window', listingBody({
      period: { ...closedPeriod(7), from: null }, balance: null, totals: windowTotals })],
    ['a window that cuts before it starts', listingBody({
      period: { ...closedPeriod(7), from: '2026-11-12T18:20:00Z',
        to: '2026-10-23T10:00:00Z' }, balance: null, totals: windowTotals })],
    ['an empty label', listingBody({
      period: { ...allPeriod, label: '' }, balance: null, totals: windowTotals })],
    ['a balance row whose difference is not bought minus delivered', listingBody({
      balance: { used: [{ model: 'NS60ZL', bought: '12', delivered: '2', balance: '9' }], scrap: [] } })],
    ['a balance row with neither bought nor delivered', listingBody({
      balance: { used: [{ model: 'NS60ZL', bought: '0', delivered: '0', balance: '0' }], scrap: [] } })],
    ['a balance row with a negative bought quantity', listingBody({
      balance: { used: [{ model: 'NS60ZL', bought: '-1', delivered: '0', balance: '-1' }], scrap: [] } })],
    ['unordered balance models', listingBody({
      balance: { used: [{ model: 'ZZ99', bought: '1', delivered: '0', balance: '1' },
        { model: 'AA11', bought: '1', delivered: '0', balance: '1' }], scrap: [] } })],
    ['a non canonical balance weight', listingBody({
      balance: { used: [], scrap: [{ material_id: 1, bought: '12.4', delivered: '0.000', balance: '12.400' }] } })],
    ['a negative delivered weight', listingBody({
      balance: { used: [], scrap: [{ material_id: 1, bought: '12.400', delivered: '-1.000',
        balance: '13.400' }] } })],
    ['a document outside the chosen window', listingBody({ period: closedPeriod(7), balance: null,
      totals: windowTotals, purchases: [historyRow({ created_at: '2026-11-13T09:00:00Z' })] })],
    // The totals are part of the answer: a listing without them, with a key this server never writes,
    // with money where there is none, without money where there is, or with a number that is not the
    // published format is refused whole instead of being half rendered.
    ['a missing totals block', JSON.stringify({ page: 1, page_size: 25, total_purchases: 1,
      purchases: [historyRow()], period: pendingPeriod, balance: zeroBalance })],
    ['a totals block with an extra key', listingBody({ totals: { ...zeroTotals, received: '0' } })],
    ['an amount under the pending period', listingBody({ totals: { money: '1.00', used_units: '0',
      scrap_kg: '0.000' } })],
    ['no amount under a window', listingBody({ period: allPeriod, balance: null,
      totals: { money: null, used_units: '0', scrap_kg: '0.000' } })],
    ['a pending total that is not the balance', listingBody({ totals: { money: null, used_units: '1',
      scrap_kg: '0.000' } })],
    ['a pending weight that is not the balance', listingBody({ totals: { money: null, used_units: '0',
      scrap_kg: '1.000' } })],
    ['a padded total weight', listingBody({ totals: { money: null, used_units: '0', scrap_kg: '0.00' } })],
  ])('rejects the listing with %s', (_, raw) => {
    expect(() => parsePurchaseListing(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('reads a window as the net of its documents, which may end below zero', () => {
    // A period whose only document is a counter-document reversing an earlier purchase nets a
    // negative reading; refusing it would make that period unlistable.
    const listing = parsePurchaseListing(listingBody({ period: allPeriod, balance: null,
      totals: { money: '-124200.00', used_units: '-1', scrap_kg: '-12.400' } }));
    expect(listing.totals).toEqual({ money_cents: -12420000n, used_units: -1, scrap_kg_milli: -12400n });
  });

  it('builds the listing path with the chosen period and without one', () => {
    expect(purchaseListingPath(1, 25)).toBe(purchaseHistoryPath(1, 25));
    expect(purchaseListingPath(1, 25)).toBe('/api/purchases?page=1&page_size=25');
    expect(purchaseListingPath(2, 10, 'pending')).toBe('/api/purchases?page=2&page_size=10&period=pending');
    expect(purchaseListingPath(1, 25, 'all')).toBe('/api/purchases?page=1&page_size=25&period=all');
    expect(purchaseListingPath(1, 25, '7')).toBe('/api/purchases?page=1&page_size=25&period=7');
    for (const token of ['', '0', '07', '-1', 'settlement', 'open', 'abc', '1.0']) {
      expect(() => purchaseListingPath(1, 25, token)).toThrow('Consulta de compras inválida.');
    }
  });

  it('parses the model list, the materials and the last prices', () => {
    expect(parsePurchaseModels('{"models":["12N5-3B","NS60ZL"]}')).toEqual(['12N5-3B', 'NS60ZL']);
    expect(parsePurchaseMaterials('{"materials":[{"id":1,"name":"Cobre"},{"id":2,"name":"Aluminio"}]}'))
      .toEqual([{ id: 1, name: 'Cobre' }, { id: 2, name: 'Aluminio' }]);
    const last = parsePurchaseLastPrices(JSON.stringify({
      models: [{ model: 'NS60ZL', unit_price: '25000.00', purchased_at: '2026-11-10T14:02:00Z' }],
      materials: [{ material_id: 1, price_per_kg: '8000.00', purchased_at: '2026-11-10T14:02:00Z' }],
    }));
    expect(last.models[0]).toEqual({ model: 'NS60ZL', unit_price_cents: 2_500_000n,
      purchased_at: '2026-11-10T14:02:00Z' });
    expect(last.materials[0]).toEqual({ material_id: 1, price_per_kg_cents: 800_000n,
      purchased_at: '2026-11-10T14:02:00Z' });
  });

  it.each([
    ['a repeated model', '{"models":["NS60ZL","NS60ZL"]}'],
    ['a lower-case model', '{"models":["ns60zl"]}'],
    ['a non ascending model list', '{"models":["NS60ZL","AA11"]}'],
  ])('rejects the model list with %s', (_, raw) => {
    expect(() => parsePurchaseModels(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('parses the received totals with their valuation', () => {
    const received = parsePurchaseReceived(JSON.stringify({
      used: [{ model: 'NS60ZL', quantity: 12, value: '300000.00' }],
      scrap: [{ material_id: 1, name: 'Cobre', kg: '120.500', value: '964000.00' }],
    }));
    expect(received.used[0]).toEqual({ model: 'NS60ZL', quantity: 12, value_cents: 30_000_000n });
    expect(received.scrap[0]).toEqual({ material_id: 1, name: 'Cobre', kg_milli: 120_500n, value_cents: 96_400_000n });
  });

  it.each([
    ['a zero net quantity', JSON.stringify({ used: [{ model: 'NS60ZL', quantity: 0, value: '0.00' }], scrap: [] })],
    ['a negative net value', JSON.stringify({ used: [{ model: 'NS60ZL', quantity: 1, value: '-1.00' }], scrap: [] })],
    ['unordered scrap rows', JSON.stringify({ used: [],
      scrap: [{ material_id: 2, name: 'Aluminio', kg: '1.000', value: '1.00' },
        { material_id: 1, name: 'Cobre', kg: '1.000', value: '1.00' }] })],
  ])('rejects the received totals with %s', (_, raw) => {
    expect(() => parsePurchaseReceived(raw)).toThrow('Respuesta inválida del servidor.');
  });
});

describe('purchase error envelopes', () => {
  it('admits only the exact code for each status', () => {
    expect(parsePurchaseError('{"error":"invalid_request"}', 400)).toBe('invalid_request');
    expect(parsePurchaseError('{"error":"forbidden"}', 403)).toBe('forbidden');
    expect(parsePurchaseError('{"error":"not_found"}', 404)).toBe('not_found');
    expect(parsePurchaseError('{"error":"retry_conflict"}', 409)).toBe('retry_conflict');
    expect(parsePurchaseError('{"error":"already_reversed"}', 409)).toBe('already_reversed');
    expect(parsePurchaseError('{"error":"branch_frozen"}', 409)).toBe('branch_frozen');
    // The fund's refusal states what it holds and what the document asks (S4): it is admitted with
    // exactly those two quantities, so the branch reads the gap instead of an unreadable response.
    expect(parsePurchaseError('{"error":"fund_insufficient","balance":"50.00","requested":"1200.00"}',
      409)).toBe('fund_insufficient');
    expect(parsePurchaseError('{"error":"service_unavailable"}', 503)).toBe('service_unavailable');
  });

  it.each([
    ['a known code on the wrong status', '{"error":"retry_conflict"}', 400],
    ['an unknown code', '{"error":"conflict"}', 409],
    ['an unlisted status', '{"error":"invalid_request"}', 500],
    ['an envelope with more than one key', '{"error":"forbidden","detail":"x"}', 403],
    ['the fund refusal without its quantities', '{"error":"fund_insufficient"}', 409],
    ['the fund refusal with one quantity',
      '{"error":"fund_insufficient","balance":"50.00"}', 409],
    ['the fund refusal with a non canonical amount',
      '{"error":"fund_insufficient","balance":"50","requested":"1200.00"}', 409],
    ['the fund refusal with an extra key',
      '{"error":"fund_insufficient","balance":"50.00","requested":"1200.00","x":"y"}', 409],
    ['a non JSON body', '<html>proxy</html>', 503],
  ])('rejects %s', (_, raw, status) => {
    expect(() => parsePurchaseError(raw, status)).toThrow('Respuesta inválida del servidor.');
  });

  it('maps every admitted code to Spanish and classifies only proven rejections as definite', () => {
    for (const codes of purchaseAdmittedErrors.values()) {
      for (const code of codes) expect(purchaseErrorMessages[code]).toMatch(/[áéíóúñ]/i);
    }
    for (const code of ['invalid_request', 'forbidden', 'not_found', 'retry_conflict', 'already_reversed',
      'fund_insufficient', 'branch_frozen'] as const) {
      expect(purchaseFailureIsDefinite(code)).toBe(true);
    }
    for (const code of ['service_unavailable', 'invalid_response', 'network', 'aborted'] as const) {
      expect(purchaseFailureIsDefinite(code)).toBe(false);
    }
  });
});

describe('purchase API transport', () => {
  it('posts the canonical payload with the session CSRF header', async () => {
    const fetch = mockFetch().mockResolvedValue(json(documentBody({ total: '124201.00', paid_cash: '124201.00',
      used_lines: [{ model: 'NS60ZL', quantity: 1, unit_price: '25000.00', amount: '25000.00' },
        { model: 'ZZ99', quantity: 1, unit_price: '1.00', amount: '1.00' }] }), 201));
    const document = await createPurchaseAPI(fetch).create(input({
      used_lines: [{ model: 'ZZ99', quantity: 1, unit_price: '1.00' }, { model: 'NS60ZL', quantity: 1, unit_price: '25000.00' }],
      paid_cash: '124201.00',
    }), csrf);
    expect(document.id).toBe(7);
    expect(fetch.mock.calls[0][0]).toBe('/api/purchases');
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(input({
      used_lines: [{ model: 'NS60ZL', quantity: 1, unit_price: '25000.00' },
        { model: 'ZZ99', quantity: 1, unit_price: '1.00' }],
      paid_cash: '124201.00',
    }));
  });

  it('captures the exact payload before awaiting', async () => {
    let resolve!: (value: Response) => void;
    const fetch = mockFetch().mockReturnValue(new Promise<Response>(yes => { resolve = yes; }));
    const mutable = input() as unknown as {
      note: string;
      used_lines: { model: string; quantity: number; unit_price: string }[];
    };
    const job = createPurchaseAPI(fetch).create(mutable as unknown as PurchaseInput, csrf);
    mutable.note = 'mutated';
    mutable.used_lines[0].quantity = 500;
    resolve(json(documentBody(), 201));
    await job;
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).note).toBe('Remito 0002');
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).used_lines[0].quantity).toBe(1);
  });

  it('reads one listing page with the frozen path and no period when none is chosen', async () => {
    const fetch = mockFetch().mockResolvedValue(json(listingBody(), 200));
    const page = await createPurchaseAPI(fetch).listing(1, 25);
    expect(fetch.mock.calls[0]).toEqual([purchaseHistoryPath(1, 25), {
      method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: undefined,
    }]);
    expect(page.total_purchases).toBe(1);
    expect(page.period.kind).toBe('pending');
  });

  it('asks for the chosen period and proves the answer repeats it', async () => {
    const fetch = mockFetch().mockResolvedValue(json(listingBody(), 200));
    const listing = await createPurchaseAPI(fetch).listing(1, 25, undefined, 'pending');
    expect(fetch.mock.calls[0][0]).toBe('/api/purchases?page=1&page_size=25&period=pending');
    expect(listing.period.label).toBe('Pendiente');
    // An answer for another period is not the answer this client asked for.
    const all = json(listingBody({ period: allPeriod, balance: null, totals: windowTotals }), 200);
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(all)).listing(1, 25, undefined, 'pending'))
      .rejects.toMatchObject({ code: 'invalid_response', status: 200 });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(json(listingBody(), 200)))
      .listing(1, 25, undefined, '7')).rejects.toMatchObject({ code: 'invalid_response' });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(json(listingBody({ balance: null }), 200)))
      .listing(1, 25, undefined, 'pending')).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('reads a detail, the model list, the materials, the last prices and the received totals', async () => {
    const fetch = mockFetch()
      .mockResolvedValueOnce(json(documentBody(), 200))
      .mockResolvedValueOnce(json('{"models":["NS60ZL"]}', 200))
      .mockResolvedValueOnce(json('{"materials":[{"id":1,"name":"Cobre"}]}', 200))
      .mockResolvedValueOnce(json('{"models":[],"materials":[]}', 200))
      .mockResolvedValueOnce(json('{"used":[],"scrap":[]}', 200));
    const api = createPurchaseAPI(fetch);
    expect((await api.detail(7)).id).toBe(7);
    expect(await api.models()).toEqual(['NS60ZL']);
    expect(await api.materials()).toEqual([{ id: 1, name: 'Cobre' }]);
    expect(await api.lastPrices()).toEqual({ models: [], materials: [] });
    expect(await api.received()).toEqual({ used: [], scrap: [] });
    expect(fetch.mock.calls.map(call => call[0])).toEqual([
      purchaseDetailPath(7), '/api/purchases/models', '/api/purchases/materials',
      '/api/purchases/last-prices', '/api/purchases/received',
    ]);
  });

  it('posts a mandated reversal to the target path and verifies the mirror', async () => {
    const fetch = mockFetch().mockResolvedValue(json(reversalBody(), 201));
    const document = await createPurchaseAPI(fetch).reverse(row(), reversalInput, csrf);
    expect(document.id).toBe(8);
    expect(fetch.mock.calls[0][0]).toBe(purchaseReversePath(7));
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(reversalInput);
  });

  it.each([
    ['a missing reversal reason', (fetch: typeof globalThis.fetch) => createPurchaseAPI(fetch).reverse(row(),
      { operation_key: 'reverse_key_00001', reason: '   ' }, csrf)],
    ['a non reversible target', (fetch: typeof globalThis.fetch) => createPurchaseAPI(fetch).reverse(row({ reversed_by: 8 }),
      reversalInput, csrf)],
    ['a missing CSRF token', (fetch: typeof globalThis.fetch) => createPurchaseAPI(fetch).create(input(), '')],
  ])('fails closed on %s without any network call', async (_, run) => {
    const fetch = mockFetch();
    await expect(run(fetch)).rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a text/html body, an unparseable one and an unadmitted status', async () => {
    const html = new Response(documentBody(), { status: 201, headers: { 'Content-Type': 'text/html' } });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(html)).create(input(), csrf))
      .rejects.toMatchObject({ name: 'PurchaseAPIError', code: 'invalid_response' });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(json('not json', 201))).create(input(), csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(json(documentBody(), 200))).create(input(), csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
    const mismatched = documentBody({ total: '1.00', paid_cash: '1.00' });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(json(mismatched, 201))).create(input(), csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(json(reversalBody(), 200))).reverse(row(), reversalInput, csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
    const foreignMirror = reversalBody({ reason: 'otro motivo' });
    await expect(createPurchaseAPI(mockFetch().mockResolvedValue(json(foreignMirror, 201))).reverse(row(), reversalInput, csrf))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

  it.each([
    [400, 'invalid_request'], [403, 'forbidden'], [404, 'not_found'],
    [409, 'retry_conflict'], [409, 'already_reversed'], [503, 'service_unavailable'],
  ])('reports the admitted %s %s code with its status', async (status, code) => {
    const fetch = mockFetch().mockResolvedValue(json(`{"error":"${code}"}`, status));
    const failure = await createPurchaseAPI(fetch).create(input(), csrf).catch(error => error);
    expect(failure).toBeInstanceOf(PurchaseAPIError);
    expect(failure).toMatchObject({ code, status });
  });

  it('distinguishes a lost connection from an aborted attempt', async () => {
    const network = mockFetch().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(createPurchaseAPI(network).models()).rejects.toMatchObject({ code: 'network', status: null });
    const controller = new AbortController();
    controller.abort();
    const aborted = mockFetch().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(createPurchaseAPI(aborted).models(controller.signal)).rejects.toMatchObject({ code: 'aborted', status: null });
  });

  it.each([[0, 25], [1, 15], [1_000_001, 25], [1.5, 25], [1, 100]])(
    'fails closed on page %s size %s without any network call', async (page, size) => {
      const fetch = mockFetch();
      await expect(createPurchaseAPI(fetch).listing(page, size)).rejects.toMatchObject({ code: 'invalid_request', status: null });
      expect(fetch).not.toHaveBeenCalled();
    });

  it('fails closed on an unwritable period token without any network call', async () => {
    const fetch = mockFetch();
    await expect(createPurchaseAPI(fetch).listing(1, 25, undefined, '09'))
      .rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });
});


const fundMovementRow = (overrides: Record<string, unknown> = {}) => ({
  id: 17, kind: 'aporte', effect: '250.00', amount: '250.00', description: 'Cambio para compras',
  occurred_at: '2026-11-13T09:00:00Z', created_by_account_id: 2,
  created_by_username: 'sucursal_a', corrects_id: null, ...overrides,
});
const fundLedgerAnswer = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  since: null, until: null, balance: '200.00', truncated: false,
  movements: [
    fundMovementRow(),
    fundMovementRow({ id: 18, kind: 'correccion', effect: '-50.00', amount: '50.00',
      description: 'Aporte mal cargado', occurred_at: '2026-11-13T09:05:00Z', corrects_id: 17 }),
  ],
  ...overrides,
});
const fundAporteAnswer = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 17, branch_location_id: 2, kind: 'aporte', amount: '250.00',
  description: 'Cambio para compras', occurred_at: '2026-11-13T09:00:00Z',
  created_by_account_id: 2, ...overrides,
});
const fundCorrectionAnswer = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 18, branch_location_id: 2, kind: 'correccion', amount: '50.00',
  direction: 'reduce', effect: '-50.00',
  description: 'Aporte mal cargado', occurred_at: '2026-11-13T09:05:00Z',
  created_by_account_id: 2, corrects_id: 17, ...overrides,
});

describe('purchase fund movement decoding', () => {
  it('reads the fund book with its signed effect, whole-book balance and author', () => {
    const book = parseFundLedger(fundLedgerAnswer());
    expect(book).toEqual({
      since: null, until: null, balance_cents: 20_000n, truncated: false,
      movements: [
        { id: 17, kind: 'aporte', amount_cents: 25_000n, effect_cents: 25_000n,
          description: 'Cambio para compras', occurred_at: '2026-11-13T09:00:00Z',
          created_by_account_id: 2, created_by_username: 'sucursal_a', corrects_id: null },
        { id: 18, kind: 'correccion', amount_cents: 5_000n, effect_cents: -5_000n,
          description: 'Aporte mal cargado', occurred_at: '2026-11-13T09:05:00Z',
          created_by_account_id: 2, created_by_username: 'sucursal_a', corrects_id: 17 },
      ],
    });
    expect(Object.isFrozen(book)).toBe(true);
  });

  it('reads a window and the newest 500 of a longer book', () => {
    const rows = Array.from({ length: 500 }, (_, index) => fundMovementRow({
      id: index + 1, amount: '1.00', effect: '1.00', description: `Aporte ${index + 1}`,
      occurred_at: `2026-11-13T09:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}Z`,
    }));
    const book = parseFundLedger(fundLedgerAnswer({
      since: '2026-11-13T00:00:00Z', until: '2026-11-14T00:00:00Z',
      balance: '900.00', truncated: true, movements: rows,
    }));
    expect(book.truncated).toBe(true);
    expect(book.movements).toHaveLength(500);
    expect(book.since).toBe('2026-11-13T00:00:00Z');
    expect(book.balance_cents).toBe(90_000n);
  });

  it('labels every kind of the fund book in Spanish', () => {
    expect(fundKindLabels).toEqual({
      aporte: 'Aporte', compra: 'Compra', reposicion: 'Reposición',
      devolucion: 'Devolución', correccion: 'Corrección',
    });
  });

  it.each([
    ['an extra key', fundLedgerAnswer({ extra: 1 })],
    ['a missing key', JSON.stringify({ since: null, until: null, balance: '0.00', truncated: false })],
    ['a repeated key', '{"since":null,"since":"2026-11-13T00:00:00Z","until":null,"balance":"0.00","truncated":false,"movements":[]}'],
    ['a window that ends before it starts', fundLedgerAnswer({
      since: '2026-11-14T00:00:00Z', until: '2026-11-13T00:00:00Z' })],
    ['a non canonical balance', fundLedgerAnswer({ balance: '200' })],
    ['a non canonical amount', fundLedgerAnswer({ movements: [fundMovementRow({ amount: '250' })] })],
    ['an effect that is not the amount with its sign', fundLedgerAnswer({
      movements: [fundMovementRow({ effect: '240.00' })] })],
    ['a zero effect', fundLedgerAnswer({
      movements: [fundMovementRow({ amount: '0.00', effect: '0.00' })] })],
    ['a correction without a target', fundLedgerAnswer({
      movements: [fundMovementRow({ id: 18, kind: 'correccion', effect: '-50.00', amount: '50.00',
        corrects_id: null })] })],
    ['a target on a movement that is not a correction', fundLedgerAnswer({
      movements: [fundMovementRow({ corrects_id: 3 })] })],
    ['a movement out of oldest-first order', fundLedgerAnswer({
      movements: [
        fundMovementRow({ id: 18, occurred_at: '2026-11-13T09:05:00Z' }),
        fundMovementRow({ id: 17, occurred_at: '2026-11-13T09:00:00Z' }),
      ] })],
    ['a movement outside the stated window', fundLedgerAnswer({
      since: '2026-11-14T00:00:00Z', movements: [fundMovementRow()] })],
    ['a truncated book that is not the 500-row list', fundLedgerAnswer({ truncated: true })],
    ['an invalid username', fundLedgerAnswer({
      movements: [fundMovementRow({ created_by_username: 'a b' })] })],
    ['a blank description', fundLedgerAnswer({
      movements: [fundMovementRow({ description: '  ' })] })],
  ])('rejects the fund book with %s', (_, raw) => {
    expect(() => parseFundLedger(raw)).toThrow('Respuesta inválida del servidor.');
  });

  it('reads one recorded aporte and one recorded correction', () => {
    expect(parseFundMovement(fundAporteAnswer())).toEqual({
      id: 17, branch_location_id: 2, kind: 'aporte', amount_cents: 25_000n,
      description: 'Cambio para compras', occurred_at: '2026-11-13T09:00:00Z',
      created_by_account_id: 2, corrects_id: null,
    });
    expect(parseFundCorrection(fundCorrectionAnswer())).toEqual({
      id: 18, branch_location_id: 2, kind: 'correccion', amount_cents: 5_000n,
      direction: 'reduce', effect_cents: -5_000n,
      description: 'Aporte mal cargado', occurred_at: '2026-11-13T09:05:00Z',
      created_by_account_id: 2, corrects_id: 17,
    });
    expect(parseFundCorrection(fundCorrectionAnswer({ direction: 'increase', effect: '50.00' })))
      .toMatchObject({ direction: 'increase', effect_cents: 5_000n });
  });

  it.each([
    ['a correction kind on the aporte route', fundAporteAnswer({ kind: 'correccion' })],
    ['a target on an aporte', fundAporteAnswer({ corrects_id: 3 })],
    ['a missing target on a correction', fundCorrectionAnswer({ corrects_id: undefined })],
    ['a missing direction on a correction', fundCorrectionAnswer({ direction: undefined })],
    ['an unknown direction on a correction', fundCorrectionAnswer({ direction: 'other' })],
    ['a zero effect on a correction', fundCorrectionAnswer({ effect: '0.00' })],
    ['an effect that does not match the amount', fundCorrectionAnswer({ effect: '-40.00' })],
    ['an extra key', fundAporteAnswer({ extra: 1 })],
    ['a zero amount', fundAporteAnswer({ amount: '0.00' })],
    ['a non canonical amount', fundCorrectionAnswer({ amount: '50' })],
    ['a padded description', fundAporteAnswer({ description: ' Cambio ' })],
    ['an unknown branch', fundAporteAnswer({ branch_location_id: 1 })],
  ])('rejects a fund write answer with %s', (_, raw) => {
    const rawText = raw as unknown as string;
    expect(() => parseFundMovement(rawText)).toThrow('Respuesta inválida del servidor.');
    expect(() => parseFundCorrection(rawText)).toThrow('Respuesta inválida del servidor.');
  });
});

describe('purchase fund API transport', () => {
  const aporte: FundMovementInput = { kind: 'aporte', amount: '250.00',
    description: '  Cambio para compras  ' };
  const correction: FundCorrectionInput = { corrects_id: 17, new_amount: '50.00',
    description: '  Aporte mal cargado  ' };

  it('posts the canonical aporte with the session CSRF header', async () => {
    const fetch = mockFetch().mockResolvedValue(json(fundAporteAnswer(), 201));
    const movement = await createFundAPI(fetch).record(aporte, csrf);
    expect(movement.id).toBe(17);
    expect(fetch.mock.calls[0][0]).toBe('/api/closings/fund-movements');
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      kind: 'aporte', amount: '250.00', description: 'Cambio para compras',
    });
  });

  it('posts new_amount as canonical text and proves the answer repeats its target', async () => {
    const fetch = mockFetch().mockResolvedValue(json(fundCorrectionAnswer(), 201));
    const movement = await createFundAPI(fetch).correct(correction, csrf);
    expect(movement).toMatchObject({ corrects_id: 17, direction: 'reduce', effect_cents: -5_000n });
    expect(fetch.mock.calls[0][0]).toBe('/api/closings/fund-corrections');
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toEqual({
      corrects_id: 17, new_amount: '50.00', description: 'Aporte mal cargado',
    });
    expect(body).not.toHaveProperty('amount');
    const foreign = fundCorrectionAnswer({ corrects_id: 16 });
    await expect(createFundAPI(mockFetch().mockResolvedValue(json(foreign, 201)))
      .correct(correction, csrf)).rejects.toMatchObject({ code: 'invalid_response', status: 201 });
  });

  it('accepts a zero new_amount and a new_amount above any original without a cap', async () => {
    const fetch = mockFetch()
      .mockResolvedValueOnce(json(fundCorrectionAnswer(), 201))
      .mockResolvedValueOnce(json(fundCorrectionAnswer(), 201));
    await createFundAPI(fetch).correct({ ...correction, new_amount: '0.00' }, csrf);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).new_amount).toBe('0.00');
    await createFundAPI(fetch).correct({ ...correction, new_amount: '9999999999.99' }, csrf);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).new_amount).toBe('9999999999.99');
  });

  it('reads the whole book and a bounded window with the encoded query', async () => {
    const fetch = mockFetch()
      .mockResolvedValueOnce(json(fundLedgerAnswer(), 200))
      .mockResolvedValueOnce(json(fundLedgerAnswer({
        since: '2026-11-13T00:00:00Z', until: '2026-11-14T00:00:00Z' }), 200));
    const api = createFundAPI(fetch);
    expect((await api.ledger()).balance_cents).toBe(20_000n);
    expect(fetch.mock.calls[0][0]).toBe('/api/closings/fund-ledger');
    await api.ledger('2026-11-13T00:00:00Z', '2026-11-14T00:00:00Z');
    expect(fetch.mock.calls[1][0]).toBe(fundLedgerPath('2026-11-13T00:00:00Z', '2026-11-14T00:00:00Z'));
    expect(fetch.mock.calls[1][0]).toBe(
      '/api/closings/fund-ledger?from=2026-11-13T00%3A00%3A00Z&to=2026-11-14T00%3A00%3A00Z');
    // An answer that describes another window is refused instead of shown as this one.
    await expect(createFundAPI(mockFetch().mockResolvedValue(json(fundLedgerAnswer(), 200)))
      .ledger('2026-11-13T00:00:00Z', null))
      .rejects.toMatchObject({ code: 'invalid_response', status: 200 });
  });

  it.each([
    ['a missing CSRF token', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).record({ ...aporte, amount: '250.00' }, '')],
    ['a zero amount', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).record({ ...aporte, amount: '0.00' }, csrf)],
    ['a negative amount', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).record({ ...aporte, amount: '-10.00' }, csrf)],
    ['a non canonical amount', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).record({ ...aporte, amount: '250' }, csrf)],
    ['a blank description', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).record({ ...aporte, description: '   ' }, csrf)],
    ['an unsupported kind', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).record({ ...aporte, kind: 'devolucion' } as unknown as FundMovementInput, csrf)],
    ['a non positive target', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).correct({ ...correction, corrects_id: 0 }, csrf)],
    ['a negative new amount', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).correct({ ...correction, new_amount: '-10.00' }, csrf)],
    ['a non canonical new amount', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).correct({ ...correction, new_amount: '50' }, csrf)],
    ['a new amount beyond two decimals', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).correct({ ...correction, new_amount: '50.005' }, csrf)],
    ['a correction of a correction kind', (fetch: typeof globalThis.fetch) =>
      createFundAPI(fetch).record({ ...aporte, kind: 'correccion' } as unknown as FundMovementInput, csrf)],
  ])('fails closed on %s without any network call', async (_, run) => {
    const fetch = mockFetch();
    await expect(run(fetch)).rejects.toMatchObject({ code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports each admitted refusal with its status and maps it to Spanish', () => {
    for (const codes of fundAdmittedErrors.values()) {
      for (const code of codes) expect(fundErrorMessages[code]).toMatch(/[áéíóúñ]/i);
    }
    expect(parseFundError('{"error":"invalid_request"}', 400)).toBe('invalid_request');
    expect(parseFundError('{"error":"correction_target_invalid"}', 400)).toBe('correction_target_invalid');
    expect(parseFundError('{"error":"forbidden"}', 403)).toBe('forbidden');
    expect(parseFundError('{"error":"branch_frozen"}', 409)).toBe('branch_frozen');
    expect(parseFundError('{"error":"correction_no_change"}', 409)).toBe('correction_no_change');
    expect(fundAdmittedErrors.get(409)).not.toContain('correction_exceeds');
    expect(fundErrorMessages).not.toHaveProperty('correction_exceeds');
    expect(parseFundError('{"error":"fund_insufficient","balance":"20.00","requested":"50.00"}', 409))
      .toBe('fund_insufficient');
    expect(parseFundError('{"error":"service_unavailable"}', 503)).toBe('service_unavailable');
    expect(fundLedgerUnavailable).toContain('libro del fondo de compras');
  });

  it.each([
    ['the obsolete excess code', '{"error":"correction_exceeds"}', 409],
    ['a known code on the wrong status', '{"error":"correction_no_change"}', 400],
    ['an unknown code', '{"error":"conflict"}', 409],
    ['an unlisted status', '{"error":"invalid_request"}', 500],
    ['an extra key', '{"error":"forbidden","detail":"x"}', 403],
    ['the fund refusal without its quantities', '{"error":"fund_insufficient"}', 409],
    ['the fund refusal with one quantity', '{"error":"fund_insufficient","balance":"20.00"}', 409],
    ['the fund refusal with a non canonical balance',
      '{"error":"fund_insufficient","balance":"20","requested":"50.00"}', 409],
    ['a non JSON body', '<html>proxy</html>', 503],
  ])('rejects %s', (_, raw, status) => {
    expect(() => parseFundError(raw, status)).toThrow('Respuesta inválida del servidor.');
  });

  it('carries both numbers of the fund refusal on the API error', async () => {
    const fetch = mockFetch().mockResolvedValue(json(
      '{"error":"fund_insufficient","balance":"20.00","requested":"50.00"}', 409));
    const failure = await createFundAPI(fetch).correct(correction, csrf).catch(error => error);
    expect(failure).toBeInstanceOf(FundAPIError);
    expect(failure).toMatchObject({ code: 'fund_insufficient', status: 409,
      balance_cents: 2_000n, requested_cents: 5_000n });
    const stale = mockFetch().mockResolvedValue(json('{"error":"correction_no_change"}', 409));
    await expect(createFundAPI(stale).correct(correction, csrf))
      .rejects.toMatchObject({ code: 'correction_no_change', status: 409,
        balance_cents: null, requested_cents: null });
  });
});
