import { describe, expect, it } from 'vitest';
import type { Item } from '../../domains/model';
import type { WholesalePriceRow } from '../../domains/catalogPricesModel';
import { formatMoney, moneyCents } from '../../domains/pointOfSaleModel';
import {
  addWholesaleLine, buildWholesaleCatalogue, matchesWholesaleCancellation, parseWholesaleCancellationError,
  parseWholesaleCollectionError,
  parseWholesaleSale, parseWholesaleSaleIssueError, parseWholesaleSalesPage,
  removeWholesaleLine, setWholesaleQuantity, validateWholesaleCancellationMotive,
  validateWholesaleCollection, wholesaleCancellationPath, wholesaleCancellationRefusalMessage,
  wholesaleCancellationMotiveMessage, wholesaleCatalogueDetail, wholesaleCatalogueLabel,
  wholesaleCollectionAmountMessage, wholesaleCollectionMethodLabels, wholesaleCollectionMethodMessage,
  wholesaleCollectionMethods, wholesaleCollectionOverMessage,
  wholesaleCollectionPath, wholesaleCollectionPositiveMessage, wholesaleCollectionRefusalMessage,
  wholesaleIssueInput, wholesaleIssueRefusalMessage, wholesaleLineSubtotal, wholesalePaperFileName,
  wholesalePaperPath, wholesaleSaleOwedCents, wholesaleSaleStateLabel, wholesaleSalesHistoryPath,
  wholesaleSettlement, wholesaleTotal,
  type WholesaleLine,
} from './wholesaleSalesModel';

const at = '2026-11-04T10:00:00Z';
const price = (amount: string) => ({ price: amount, updated_at: at, updated_by_account_id: 1,
  updated_by_display_name: 'Almacén' });

function row(overrides: Partial<WholesalePriceRow> = {}): WholesalePriceRow {
  return { kind: 'battery', catalog_entry_id: 9, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
    polarities: ['L', 'R'], cells: ['B5'], wholesale_price: price('84000.00'), ...overrides };
}

function item(overrides: Partial<Item> = {}): Item {
  return { variant_id: 18, catalog_entry_id: 9, kind: 'battery', name: 'CAR · NS40ZL',
    detail: '35 Ah · L', battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' },
    fields: null, existing: 42n, reserved: 0n, available: 42n, ...overrides };
}

function lineOf(items: readonly Item[], rows: readonly WholesalePriceRow[], variant = 18): WholesaleLine {
  const catalogue = buildWholesaleCatalogue(rows, items);
  const found = catalogue.find(entry => entry.variant_id === variant);
  if (found === undefined) throw new Error('fixture variant is not in the catalogue');
  const edit = addWholesaleLine([], found);
  if (!edit.ok) throw new Error(edit.message);
  return edit.lines[0];
}

describe('the wholesale catalogue and its lines', () => {
  it('keeps only batteries that have a wholesale price, joined to the warehouse stock by catalogue entry', () => {
    const catalogue = buildWholesaleCatalogue(
      [row(), row({ catalog_entry_id: 10, brand: 'VOLTA', model: 'N120', wholesale_price: null })],
      [item(),
        item({ variant_id: 19, catalog_entry_id: 9, name: 'CAR · NS40ZL', detail: '35 Ah · R',
          battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'R' }, existing: 5n, available: 5n }),
        item({ variant_id: 20, catalog_entry_id: 10, name: 'VOLTA · N120', detail: '120 Ah · L',
          battery: { brand: 'VOLTA', model: 'N120', capacity_ah: '120', polarity: 'L' } }),
        item({ variant_id: 21, catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada', detail: '',
          battery: null, fields: [] })]);
    expect(catalogue.map(entry => entry.variant_id)).toEqual([18, 19]);
    expect(catalogue[0]).toMatchObject({ variant_id: 18, catalog_entry_id: 9, unit_price: '84000.00' });
    expect(wholesaleCatalogueLabel(catalogue[0])).toBe('CAR NS40ZL');
    expect(wholesaleCatalogueDetail(catalogue[0])).toBe('35 Ah · L');
    expect(catalogue[0].available).toBe(42n);
  });

  it('adds one line per battery, and refuses a quantity above the warehouse stock naming the product', () => {
    const limited = item({ available: 3n, existing: 3n });
    const first = lineOf([limited], [row()]);
    expect(first.quantity).toBe(1);
    const grown = setWholesaleQuantity([first], 18, 3);
    expect(grown.ok).toBe(true);
    if (!grown.ok) return;
    const tooMany = setWholesaleQuantity(grown.lines, 18, 4);
    expect(tooMany.ok).toBe(false);
    if (tooMany.ok) return;
    expect(tooMany.message).toContain('CAR NS40ZL');
    expect(tooMany.message).toContain('3');
    expect(tooMany.message).toContain('stock');
    // A refused quantity leaves the previous line untouched.
    expect(grown.lines[0].quantity).toBe(3);
  });

  it('removes a line and computes its subtotal exactly in integer cents', () => {
    const first = lineOf([item()], [row()]);
    const cart = setWholesaleQuantity([first], 18, 2);
    if (!cart.ok) throw new Error(cart.message);
    expect(wholesaleLineSubtotal(cart.lines[0])).toBe(16800000n);
    expect(wholesaleTotal(cart.lines)).toBe(16800000n);
    expect(formatMoney(wholesaleTotal(cart.lines))).toBe('Bs 168.000,00');
    expect(removeWholesaleLine(cart.lines, 18)).toEqual([]);
  });
});

describe('the money step', () => {
  it('computes what is owed as total minus collected without floating point', () => {
    const first = lineOf([item({ available: 10n })], [row({ wholesale_price: price('0.10') })]);
    const cart = setWholesaleQuantity([first], 18, 3);
    if (!cart.ok) throw new Error(cart.message);
    const total = wholesaleTotal(cart.lines);
    expect(total).toBe(30n);
    const settlement = wholesaleSettlement(total, '0,20');
    expect(settlement).toEqual({ valid: true, collectedCents: 20n, debtCents: 10n });
    if (!settlement.valid) return;
    expect(formatMoney(total)).toBe('Bs 0,30');
    expect(formatMoney(settlement.debtCents)).toBe('Bs 0,10');
    // A zero collected amount is an amount, not a missing one.
    expect(wholesaleSettlement(total, '')).toEqual({ valid: true, collectedCents: 0n, debtCents: 30n });
    // More than the total is refused by the desk before the API can refuse it.
    const over = wholesaleSettlement(total, '0,31');
    expect(over.valid).toBe(false);
    if (over.valid) return;
    expect(over.message).toContain('superar el total');
  });
});

describe('the issue body', () => {
  it('carries exactly the business, the collected amount and the lines — and no price anywhere', () => {
    const first = lineOf([item()], [row()]);
    const cart = setWholesaleQuantity([first], 18, 2);
    if (!cart.ok) throw new Error(cart.message);
    const issue = wholesaleIssueInput(1, cart.lines, 100000n);
    expect(issue.valid).toBe(true);
    if (!issue.valid) return;
    expect(Object.keys(issue.input).sort()).toEqual(['business_id', 'collected_at_issue', 'lines']);
    expect(Object.keys(issue.input.lines[0]).sort()).toEqual(['quantity', 'variant_id']);
    expect(issue.input).toEqual({ business_id: 1, collected_at_issue: '1000.00',
      lines: [{ variant_id: 18, quantity: 2 }] });
    expect(JSON.stringify(issue.input)).not.toMatch(/price|subtotal|total|min_price|suggested_price/);
    // Without a business there is nothing to issue.
    expect(wholesaleIssueInput(0, cart.lines, 0n).valid).toBe(false);
    // Without lines there is nothing to issue either.
    expect(wholesaleIssueInput(1, [], 0n).valid).toBe(false);
  });

  it('parses a not_priced and an insufficient_stock refusal by the variant they name', () => {
    expect(parseWholesaleSaleIssueError('{"error":"not_priced","variant_id":18}', 409))
      .toEqual({ code: 'not_priced', variantId: 18, businessId: null });
    expect(parseWholesaleSaleIssueError('{"error":"insufficient_stock","variant_id":19}', 409))
      .toEqual({ code: 'insufficient_stock', variantId: 19, businessId: null });
    expect(parseWholesaleSaleIssueError('{"error":"retired_business","business_id":3}', 400))
      .toEqual({ code: 'retired_business', variantId: null, businessId: 3 });
    expect(wholesaleIssueRefusalMessage({ code: 'not_priced', variantId: 18, businessId: null }, 'CAR NS40ZL'))
      .toContain('CAR NS40ZL');
    expect(wholesaleIssueRefusalMessage({ code: 'insufficient_stock', variantId: 19, businessId: null }, 'CAR NS40ZL'))
      .toContain('CAR NS40ZL');
  });
});

describe('the issued document', () => {
  const issued = JSON.stringify({
    id: 1, number: 'VM-1-000001',
    business: { id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
      address: 'Av. Principal 100', retired: false, retired_at: null, balance: '83000.00' },
    status: 'issued', total: '84000.00', collected_at_issue: '1000.00', collected: '1000.00',
    balance: '83000.00', issued_at: at, issued_by: { account_id: 1, display_name: 'Almacén' },
    cancelled_at: null, cancellation_motive: '',
    lines: [{ variant_id: 18, catalog_entry_id: 9, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
      polarity: 'L', quantity: 1, unit_price: '84000.00', subtotal: '84000.00' }],
    collections: [],
  });

  it('admits only cash and transfer collections and refuses card in the document', () => {
    const withCollection = (method: string) => JSON.stringify({
      ...JSON.parse(issued), collected_at_issue: '0.00', collected: '1000.00', balance: '83000.00',
      collections: [{ id: 1, sale_id: 1, amount: '1000.00', method,
        collected_at: at, registered_by_account_id: 1 }],
    });
    expect(parseWholesaleSale(withCollection('cash')).collections[0].method).toBe('cash');
    expect(parseWholesaleSale(withCollection('transfer')).collections[0].method).toBe('transfer');
    expect(() => parseWholesaleSale(withCollection('card'))).toThrow();
  });

  it('reads the assigned number, the money and the status of the document', () => {
    const sale = parseWholesaleSale(issued);
    expect(sale.number).toBe('VM-1-000001');
    expect(sale.status).toBe('issued');
    expect(sale.total).toBe('84000.00');
    expect(sale.collected).toBe('1000.00');
    expect(sale.balance).toBe('83000.00');
    expect(sale.business.balance).toBe('83000.00');
    expect(sale.lines[0]).toMatchObject({ variant_id: 18, quantity: 1, unit_price: '84000.00' });
    expect(wholesalePaperPath(sale.id)).toBe('/api/wholesale/sales/1/sale.pdf');
  });

  it('refuses a document whose money does not reconcile with its status', () => {
    const broken = issued.replace('"status":"issued"', '"status":"cancelled"');
    expect(() => parseWholesaleSale(broken)).toThrow();
    const wrongMoney = issued.replace('"balance":"83000.00","issued_at"', '"balance":"84000.00","issued_at"');
    expect(() => parseWholesaleSale(wrongMoney)).toThrow();
  });

  it('admits a cancellation only as the cancelled document of that sale and that motive', () => {
    const cancelled = parseWholesaleSale(JSON.stringify({
      ...JSON.parse(issued), status: 'cancelled', cancelled_at: '2026-11-04T12:00:00Z',
      cancellation_motive: 'error de carga',
    }));
    expect(cancelled.status).toBe('cancelled');
    expect(matchesWholesaleCancellation(1, '  error de carga  ', cancelled)).toBe(true);
    // Another motive, another sale or a document that is still issued is not evidence.
    expect(matchesWholesaleCancellation(1, 'otro motivo', cancelled)).toBe(false);
    expect(matchesWholesaleCancellation(2, 'error de carga', cancelled)).toBe(false);
    expect(matchesWholesaleCancellation(1, 'error de carga', parseWholesaleSale(issued))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------
// The history of one business, the collections against a sale and its cancellation
// ---------------------------------------------------------------------------------

const summaryOf = (overrides: Record<string, unknown> = {}) => ({
  id: 2, number: 'VM-1-000002', business_id: 1, business_name: 'Distribuidora Norte',
  status: 'issued', total: '96000.00', collected: '0.00', balance: '96000.00',
  issued_at: '2026-11-04T10:00:00Z', cancelled_at: null, cancellation_motive: '', ...overrides,
});
const cancelledSummary = (overrides: Record<string, unknown> = {}) => summaryOf({
  id: 1, number: 'VM-1-000001', status: 'cancelled', total: '5000.00', collected: '0.00',
  balance: '5000.00', issued_at: '2026-11-03T09:00:00Z', cancelled_at: '2026-11-03T12:00:00Z',
  cancellation_motive: 'error de carga', ...overrides,
});
const historyPage = (sales: readonly unknown[], total = sales.length, page = 1, pageSize = 10) =>
  JSON.stringify({ sales, page, page_size: pageSize, total });

describe('the sales history of one business', () => {
  it('reads a page newest first and keeps a cancelled sale with its motive and its own money', () => {
    const page = parseWholesaleSalesPage(historyPage([summaryOf(), cancelledSummary()], 2));
    expect(page.sales.map(sale => sale.number)).toEqual(['VM-1-000002', 'VM-1-000001']);
    expect(page.total).toBe(2);
    // The cancelled sale stays in the history, marked, with the motive it was cancelled with.
    expect(page.sales[1]).toMatchObject({ status: 'cancelled', cancellation_motive: 'error de carga',
      cancelled_at: '2026-11-03T12:00:00Z' });
    // Its own money is untouched by the cancellation: the wire still reads total − collected.
    expect(page.sales[1].balance).toBe('5000.00');
    // While the business's debt for it is zero: the status decides, never the amount alone.
    expect(wholesaleSaleOwedCents(page.sales[1])).toBe(0n);
    expect(wholesaleSaleStateLabel(page.sales[1])).toBe('Cancelada');
    expect(wholesaleSaleOwedCents(page.sales[0])).toBe(9600000n);
    expect(wholesaleSaleStateLabel(page.sales[0])).toBe('Deja saldo');
    expect(wholesaleSaleStateLabel({ status: 'issued', balance: '0.00' })).toBe('Pagada');
  });

  it('refuses a page whose rows contradict the contract', () => {
    // The documented page is admitted, so the refusals below are about the rows.
    expect(parseWholesaleSalesPage(historyPage([summaryOf()])).sales).toHaveLength(1);
    // A cancelled sale without its motive is not a cancelled sale.
    expect(() => parseWholesaleSalesPage(historyPage([summaryOf({ status: 'cancelled' })]))).toThrow();
    // The wire balance of a sale is total − collected, whatever its status.
    expect(() => parseWholesaleSalesPage(historyPage([summaryOf({ balance: '95000.00' })]))).toThrow();
    // Money is canonical text: a JSON number where an amount belongs is never money.
    expect(() => parseWholesaleSalesPage(historyPage([summaryOf({ total: 96000 })]))).toThrow();
    // One sale appears once.
    expect(() => parseWholesaleSalesPage(historyPage([summaryOf(), summaryOf()]))).toThrow();
    // The page is newest first.
    expect(() => parseWholesaleSalesPage(historyPage([cancelledSummary(), summaryOf()]))).toThrow();
    // A row beyond the announced total is not a window of it.
    expect(() => parseWholesaleSalesPage(historyPage([summaryOf(), cancelledSummary()], 1))).toThrow();
  });

  it('names the history path of one business and the paper of each sale', () => {
    expect(wholesaleSalesHistoryPath({ business_id: 1, page: 2, page_size: 25 }))
      .toBe('/api/wholesale/sales?business_id=1&page=2&page_size=25');
    // A business is identified by its own id: there is no unfiltered history on this screen.
    expect(() => wholesaleSalesHistoryPath({ business_id: 0, page: 1, page_size: 10 })).toThrow();
    expect(() => wholesaleSalesHistoryPath({ business_id: 1, page: 1, page_size: 33 })).toThrow();
    expect(wholesalePaperPath(2)).toBe('/api/wholesale/sales/2/sale.pdf');
    expect(wholesalePaperFileName('VM-1-000001')).toBe('venta-mayorista-VM-1-000001.pdf');
    // A file name is derived from this vertical's own series and from nothing else.
    expect(() => wholesalePaperFileName('PF-1-000001')).toThrow();
  });
});

const target = { number: 'VM-1-000014', balance: '232000.00' };

describe('a collection against one sale', () => {
  it('offers only cash and transfer with their labels', () => {
    expect(wholesaleCollectionMethods).toEqual(['cash', 'transfer']);
    expect(wholesaleCollectionMethodLabels).toEqual({ cash: 'Efectivo', transfer: 'Transferencia' });
  });

  it('carries the amount as canonical money and the method, and nothing else', () => {
    const validation = validateWholesaleCollection(target, '100.000,00', 'cash');
    expect(validation.valid).toBe(true);
    if (!validation.valid) return;
    expect(validation.input).toEqual({ amount: '100000.00', method: 'cash' });
    expect(Object.keys(validation.input).sort()).toEqual(['amount', 'method']);
    expect(validation.cents).toBe(10000000n);
    // Integer cents end to end: the balance left is exact and never a float.
    expect(moneyCents(target.balance) - validation.cents).toBe(13200000n);
    expect(formatMoney(moneyCents(target.balance) - validation.cents)).toBe('Bs 132.000,00');
    // A collection is one payment of the product's vocabulary: cash or transfer, never card or `mixed`.
    expect(validateWholesaleCollection(target, '1,00', 'transfer').valid).toBe(true);
    expect(validateWholesaleCollection(target, '1,00', 'card'))
      .toEqual({ valid: false, message: wholesaleCollectionMethodMessage });
    expect(validateWholesaleCollection(target, '1,00', 'mixed'))
      .toEqual({ valid: false, message: wholesaleCollectionMethodMessage });
    // An amount must be greater than zero and must be an amount at all.
    expect(validateWholesaleCollection(target, '0,00', 'cash'))
      .toEqual({ valid: false, message: wholesaleCollectionPositiveMessage });
    expect(validateWholesaleCollection(target, '', 'cash'))
      .toEqual({ valid: false, message: wholesaleCollectionAmountMessage });
    expect(validateWholesaleCollection(target, 'cien', 'cash'))
      .toEqual({ valid: false, message: wholesaleCollectionAmountMessage });
  });

  it('refuses an amount above the outstanding balance before it travels, naming the sale', () => {
    const over = validateWholesaleCollection(target, '232.000,01', 'transfer');
    expect(over.valid).toBe(false);
    if (over.valid) return;
    expect(over.message).toBe(wholesaleCollectionOverMessage('VM-1-000014', 23200000n));
    expect(over.message).toContain('VM-1-000014');
    expect(over.message).toContain('Bs 232.000,00');
    // Exactly the outstanding balance is a payment the sale admits.
    expect(validateWholesaleCollection(target, '232.000,00', 'transfer').valid).toBe(true);
    expect(wholesaleCollectionPath(2)).toBe('/api/wholesale/sales/2/collections');
  });

  it('reports the exceeds_balance and sale_cancelled refusals the API published', () => {
    const refused = parseWholesaleCollectionError('{"error":"exceeds_balance","sale_id":1,"balance":"6000.00"}', 400);
    expect(refused).toEqual({ code: 'exceeds_balance', saleId: 1, balance: '6000.00' });
    const message = wholesaleCollectionRefusalMessage(refused, 'VM-1-000014');
    expect(message).toContain('VM-1-000014');
    expect(message).toContain('Bs 6.000,00');
    expect(message).toMatch(/no se registró/i);
    expect(parseWholesaleCollectionError('{"error":"sale_cancelled","sale_id":1}', 409))
      .toEqual({ code: 'sale_cancelled', saleId: 1, balance: null });
    // A refusal by balance without its amount is not a refusal this screen can state.
    expect(() => parseWholesaleCollectionError('{"error":"exceeds_balance"}', 400)).toThrow();
    // A cause of another status is never an alias.
    expect(() => parseWholesaleCollectionError('{"error":"sale_has_collections","sale_id":1}', 409)).toThrow();
  });
});

describe('the cancellation of a sale', () => {
  it('admits a motive of 1..200 characters and sends it trimmed', () => {
    expect(validateWholesaleCancellationMotive('  error de carga  '))
      .toEqual({ valid: true, motive: 'error de carga' });
    expect(validateWholesaleCancellationMotive('   '))
      .toEqual({ valid: false, message: wholesaleCancellationMotiveMessage });
    expect(validateWholesaleCancellationMotive('x'.repeat(200)).valid).toBe(true);
    expect(validateWholesaleCancellationMotive('x'.repeat(201)).valid).toBe(false);
    expect(wholesaleCancellationPath(2)).toBe('/api/wholesale/sales/2/cancellation');
  });

  it('states the sale_has_collections refusal in the product words and names the sale', () => {
    const refusal = parseWholesaleCancellationError('{"error":"sale_has_collections","sale_id":1}', 409);
    expect(refusal).toEqual({ code: 'sale_has_collections', saleId: 1 });
    const message = wholesaleCancellationRefusalMessage(refusal, 'VM-1-000014');
    expect(message).toContain('VM-1-000014');
    // The exact reason, never a hidden action nor a generic failure.
    expect(message).toContain('ya tiene un cobro registrado');
    expect(message).toContain('no cambió nada');
    expect(parseWholesaleCancellationError('{"error":"conflict"}', 409)).toEqual({ code: 'conflict', saleId: null });
    // A cause of another route or another status is never an alias.
    expect(() => parseWholesaleCancellationError('{"error":"exceeds_balance","sale_id":1,"balance":"6000.00"}', 400)).toThrow();
  });
});
