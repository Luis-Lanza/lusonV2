import { describe, expect, it } from 'vitest';
import {
  parseStockEntryPaste, previewStockEntryPaste,
  type StockEntryPasteRow,
} from './stockEntryPaste';
import type { SupplierCatalogRow } from './stockEntryModel';

function batteryRow(
  variant_id: number, name: string, brand: string, model: string,
  detail = '100 Ah · R', stock = 3,
): SupplierCatalogRow {
  return {
    variant_id, kind: 'battery', name, detail,
    battery: { brand, model, capacity_ah: '100', polarity: 'R' },
    fields: null, catalog_entry_id: variant_id, stock,
  };
}

const catalog: readonly SupplierCatalogRow[] = [
  batteryRow(11, 'TOYO NS40ZL', 'TOYO', 'NS40ZL', '35 Ah · L'),
  batteryRow(12, 'Batería VARTA 100 Ah', 'VARTA', 'D59', '100 Ah · R'),
  batteryRow(13, 'Batería WILLARD 75 Ah', 'WILLARD', 'W75', '75 Ah · L'),
  batteryRow(14, 'Batería BOSCH 90 Ah', 'BOSCH', 'B90', '90 Ah · R'),
];

describe('parseStockEntryPaste', () => {
  it('parses one item per non-blank line with space and tab separators', () => {
    const rows = parseStockEntryPaste('TOYO NS40ZL 3\nVARTA D59\t2');
    expect(rows).toEqual([
      { line: 1, text: 'TOYO NS40ZL 3', query: 'TOYO NS40ZL', quantityText: '3', quantity: 3, problem: null },
      { line: 2, text: 'VARTA D59\t2', query: 'VARTA D59', quantityText: '2', quantity: 2, problem: null },
    ]);
  });

  it('defaults the absent quantity to 1 and ignores blank lines while still counting them', () => {
    const rows = parseStockEntryPaste('TOYO NS40ZL\n\n   \t \nVARTA D59 4\n');
    expect(rows).toEqual([
      { line: 1, text: 'TOYO NS40ZL', query: 'TOYO NS40ZL', quantityText: '', quantity: 1, problem: null },
      { line: 4, text: 'VARTA D59 4', query: 'VARTA D59', quantityText: '4', quantity: 4, problem: null },
    ]);
  });

  it('flags a line that is only a number as missing-product', () => {
    const rows = parseStockEntryPaste('12');
    expect(rows).toEqual([
      { line: 1, text: '12', query: '', quantityText: '12', quantity: null, problem: 'missing-product' },
    ]);
  });

  it('rejects non-canonical, negative, zero and above-max quantities', () => {
    const rows = parseStockEntryPaste('TOYO NS40ZL 01\nVARTA D59 1,5\nWILLARD W75 -3\nBOSCH B90 0\nTOYO NS40ZL 1000001');
    expect(rows.map(row => [row.query, row.quantityText, row.quantity, row.problem])).toEqual([
      ['TOYO NS40ZL', '01', null, 'invalid-quantity'],
      ['VARTA D59', '1,5', null, 'invalid-quantity'],
      ['WILLARD W75', '-3', null, 'invalid-quantity'],
      ['BOSCH B90', '0', null, 'invalid-quantity'],
      ['TOYO NS40ZL', '1000001', null, 'invalid-quantity'],
    ]);
  });

  it('accepts the exact ceiling as valid quantity', () => {
    expect(parseStockEntryPaste('TOYO NS40ZL 1000000')).toEqual([
      { line: 1, text: 'TOYO NS40ZL 1000000', query: 'TOYO NS40ZL', quantityText: '1000000',
        quantity: 1000000, problem: null },
    ]);
  });
});

describe('previewStockEntryPaste', () => {
  const validRow = (query: string, quantity: number): StockEntryPasteRow => ({
    line: 1, text: `${query} ${quantity}`, query, quantityText: String(quantity), quantity, problem: null,
  });

  it('matches an exact code and reports the variant id without duplicates', () => {
    const preview = previewStockEntryPaste([validRow('NS40ZL', 2)], catalog, []);
    expect(preview.rows[0]).toMatchObject({ variant_id: 11, duplicate: false, problem: null });
    expect(preview.totals).toMatchObject({ rows: 1, added: 1, rejected: 0, excess: 0, duplicate: 0 });
    expect(preview.totals.rejectedByProblem).toEqual({
      'missing-product': 0, 'invalid-quantity': 0, unmatched: 0, duplicate: 0,
    });
  });

  it('matches a name with spaces tolerating case and repeated whitespace', () => {
    const preview = previewStockEntryPaste([validRow('batería   varta 100 ah', 3)], catalog, []);
    expect(preview.rows[0]).toMatchObject({ variant_id: 12, duplicate: false, problem: null });
    expect(preview.totals.added).toBe(1);
  });

  it('matches a battery brand plus model tolerating case', () => {
    const preview = previewStockEntryPaste([validRow('toyo ns40zl', 1)], catalog, []);
    expect(preview.rows[0]).toMatchObject({ variant_id: 11, duplicate: false, problem: null });
  });

  it('matches a detail token', () => {
    const preview = previewStockEntryPaste([validRow('L', 1)], catalog, []);
    expect(preview.rows[0]).toMatchObject({ variant_id: 11, duplicate: false, problem: null });
  });

  it('rejects an unmatched query with reason unmatched', () => {
    const preview = previewStockEntryPaste([validRow('NO EXISTE', 2)], catalog, []);
    expect(preview.rows[0]).toMatchObject({ variant_id: null, duplicate: false, problem: 'unmatched' });
    expect(preview.totals).toMatchObject({ added: 0, rejected: 1, excess: 0 });
    expect(preview.totals.rejectedByProblem.unmatched).toBe(1);
  });

  it('flags a variant already in the document as a duplicate rejection', () => {
    const preview = previewStockEntryPaste([validRow('NS40ZL', 2)], catalog, [{ variant_id: 11 }]);
    expect(preview.rows[0]).toMatchObject({ variant_id: 11, duplicate: true, problem: 'duplicate' });
    expect(preview.totals).toMatchObject({ added: 0, rejected: 1, duplicate: 1 });
    expect(preview.totals.rejectedByProblem.duplicate).toBe(1);
  });

  it('counts a repeated variant inside the same pasted batch as a duplicate', () => {
    const row = validRow('NS40ZL', 2);
    const second = { ...row, line: 2, text: 'NS40ZL 3', quantityText: '3', quantity: 3 };
    const preview = previewStockEntryPaste([row, second], catalog, []);
    expect(preview.rows.map(item => [item.variant_id, item.duplicate, item.problem])).toEqual([
      [11, false, null],
      [11, true, 'duplicate'],
    ]);
    expect(preview.totals).toMatchObject({ added: 1, rejected: 1, duplicate: 1 });
  });

  it('reports parse problems as rejected with their reason', () => {
    const invalid: StockEntryPasteRow = {
      line: 1, text: 'TOYO NS40ZL 01', query: 'TOYO NS40ZL', quantityText: '01', quantity: null,
      problem: 'invalid-quantity',
    };
    const missing: StockEntryPasteRow = {
      line: 2, text: '12', query: '', quantityText: '12', quantity: null, problem: 'missing-product',
    };
    const preview = previewStockEntryPaste([invalid, missing], catalog, []);
    expect(preview.rows.map(item => [item.variant_id, item.problem])).toEqual([
      [null, 'invalid-quantity'],
      [null, 'missing-product'],
    ]);
    expect(preview.totals).toMatchObject({ rows: 2, added: 0, rejected: 2, excess: 0 });
    expect(preview.totals.rejectedByProblem).toMatchObject({
      'invalid-quantity': 1, 'missing-product': 1, unmatched: 0, duplicate: 0,
    });
  });

  it('caps added rows at the 190-line ceiling and reports the excess count', () => {
    const documentLines = Array.from({ length: 188 }, (_, index) => ({ variant_id: 1000 + index }));
    const preview = previewStockEntryPaste([
      validRow('NS40ZL', 1), validRow('Batería VARTA 100 Ah', 1),
      validRow('Batería WILLARD 75 Ah', 1), validRow('Batería BOSCH 90 Ah', 1),
    ], catalog, documentLines);
    expect(preview.rows.map(item => [item.variant_id, item.duplicate, item.problem])).toEqual([
      [11, false, null],
      [12, false, null],
      [13, false, 'excess'],
      [14, false, 'excess'],
    ]);
    expect(preview.totals).toMatchObject({
      rows: 4, added: 2, rejected: 0, excess: 2, duplicate: 0, maxLines: 190,
    });
  });
});
