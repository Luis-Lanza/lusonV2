import { describe, expect, it } from 'vitest';
import type { Item } from './model';
import type { WholesalePriceRow } from './catalogPricesModel';
import { formatMoney } from './pointOfSaleModel';
import {
  addWholesaleLine, buildWholesaleCatalogue, parseWholesaleSale, parseWholesaleSaleIssueError,
  removeWholesaleLine, setWholesaleQuantity, wholesaleCatalogueDetail, wholesaleCatalogueLabel,
  wholesaleIssueInput, wholesaleIssueRefusalMessage, wholesaleLineSubtotal, wholesalePaperPath,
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
});
