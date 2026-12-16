import { stockEntryMaxLines, stockEntryMaxQuantity, validStockQuantity } from './stockEntryModel';
import type { SupplierCatalogRow } from './stockEntryModel';

/** Why a parsed pasted line could not produce a usable item on its own. */
export type StockEntryPasteParseProblem = 'missing-product' | 'invalid-quantity';

/** Why a pasted line will not be added to the document, including parse problems. */
export type StockEntryPasteProblem = StockEntryPasteParseProblem | 'unmatched' | 'duplicate' | 'excess';

/** One non-blank pasted line: its 1-based source line, raw text and parsed quantity. */
export interface StockEntryPasteRow {
  /** 1-based line number over the whole pasted text, blank lines included. */
  readonly line: number;
  /** The original line exactly as pasted, without the line terminator. */
  readonly text: string;
  /** The product query with surrounding whitespace removed. */
  readonly query: string;
  /** The raw quantity token as pasted; empty when the line omitted it. */
  readonly quantityText: string;
  /** Canonical positive integer quantity, or null when the line is rejected. */
  readonly quantity: number | null;
  readonly problem: StockEntryPasteParseProblem | null;
}

/** One pasted line resolved against the supplier catalogue and the current document. */
export interface StockEntryPastePreviewRow {
  readonly source: StockEntryPasteRow;
  /** The matched catalog variant, or null when unmatched or unparsed. */
  readonly variant_id: number | null;
  /** True when the variant is already in the document or earlier in this batch. */
  readonly duplicate: boolean;
  readonly problem: StockEntryPasteProblem | null;
}

/** Counts of rejected rows by reason; excess rows are counted apart. */
export interface StockEntryPasteRejectedByProblem {
  readonly 'missing-product': number;
  readonly 'invalid-quantity': number;
  readonly unmatched: number;
  readonly duplicate: number;
}

/** Totals of the paste preview against the document ceiling. */
export interface StockEntryPastePreviewTotals {
  readonly rows: number;
  /** Rows that fit and will be added to the document. */
  readonly added: number;
  /** Rows rejected for a parse problem, an unmatched query or a duplicate variant. */
  readonly rejected: number;
  readonly rejectedByProblem: StockEntryPasteRejectedByProblem;
  /** Rows that would be valid but exceed `stockEntryMaxLines`. */
  readonly excess: number;
  /** Rows rejected as duplicate variants (also included in `rejectedByProblem.duplicate`). */
  readonly duplicate: number;
  readonly maxLines: number;
}

/** The deterministic result of previewing a pasted batch. */
export interface StockEntryPastePreview {
  readonly rows: readonly StockEntryPastePreviewRow[];
  readonly totals: StockEntryPastePreviewTotals;
}

/** One current document line, as far as the paste preview needs to know it. */
export interface StockEntryPasteDocumentLine {
  readonly variant_id: number;
}

const canonicalQuantity = /^[1-9]\d*$/;
const numericToken = /^[+-]?\d+(?:[.,]\d+)?$/;
const quantitySuffix = /^(.*\S)\s+([+-]?\d+(?:[.,]\d+)?)$/;

// The quantity must be a canonical positive integer: no leading zeros, no decimal
// separator, no sign, and within stockEntryMaxQuantity.
function parseQuantity(quantityText: string): number | null {
  if (!canonicalQuantity.test(quantityText)) return null;
  const quantity = Number(quantityText);
  return validStockQuantity(quantity) ? quantity : null;
}

/**
 * Parses a pasted block into one row per non-blank line. Each line is a product
 * query plus an optional quantity separated by whitespace or a tab; an absent
 * quantity defaults to 1. Blank lines are ignored but still counted for line
 * numbers. A line that is only a number has no product, and a quantity that is
 * not a canonical positive integer within stockEntryMaxQuantity is invalid.
 */
export function parseStockEntryPaste(text: string): readonly StockEntryPasteRow[] {
  const rows: StockEntryPasteRow[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const lineNumber = index + 1;
    if (numericToken.test(trimmed)) {
      rows.push({
        line: lineNumber, text: line, query: '', quantityText: trimmed,
        quantity: null, problem: 'missing-product',
      });
      continue;
    }
    const suffix = quantitySuffix.exec(trimmed);
    if (suffix === null) {
      rows.push({
        line: lineNumber, text: line, query: trimmed, quantityText: '',
        quantity: 1, problem: null,
      });
      continue;
    }
    const query = suffix[1].trim();
    const quantityText = suffix[2];
    const quantity = parseQuantity(quantityText);
    rows.push({
      line: lineNumber, text: line, query, quantityText, quantity,
      problem: quantity === null ? 'invalid-quantity' : null,
    });
  }
  return rows;
}

// Matching rule: case-insensitive and whitespace-tolerant, meaning leading and
// trailing whitespace is trimmed and internal runs of whitespace are collapsed to
// one space. A query matches the variant name, its battery brand plus model, its
// battery model (the variant code), or any whitespace-separated token of its
// detail. Catalog rows are scanned in order, so the first match wins.
function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function matchesQuery(query: string, row: SupplierCatalogRow): boolean {
  const wanted = normalized(query);
  if (wanted === '') return false;
  if (normalized(row.name) === wanted) return true;
  if (row.battery !== null) {
    if (normalized(row.battery.model) === wanted) return true;
    if (normalized(`${row.battery.brand} ${row.battery.model}`) === wanted) return true;
  }
  const detailTokens = normalized(row.detail).split(' ').filter(token => token !== '');
  return detailTokens.includes(wanted);
}

function matchCatalog(query: string, catalog: readonly SupplierCatalogRow[]): SupplierCatalogRow | null {
  for (const row of catalog) {
    if (matchesQuery(query, row)) return row;
  }
  return null;
}

/**
 * Previews parsed rows against the supplier catalogue and current document lines.
 * Pure and deterministic: rows resolve in order. Parse problems reject, unmatched
 * queries have no variant, variants already in the document or accepted earlier
 * are duplicates, and the rest are added while the document has room under
 * stockEntryMaxLines; beyond that they count as excess.
 */
export function previewStockEntryPaste(
  rows: readonly StockEntryPasteRow[],
  catalog: readonly SupplierCatalogRow[],
  documentLines: readonly StockEntryPasteDocumentLine[],
): StockEntryPastePreview {
  const seen = new Set<number>();
  for (const line of documentLines) seen.add(line.variant_id);
  const capacity = Math.max(0, stockEntryMaxLines - documentLines.length);
  const rejectedByProblem: {
    'missing-product': number; 'invalid-quantity': number; unmatched: number; duplicate: number;
  } = { 'missing-product': 0, 'invalid-quantity': 0, unmatched: 0, duplicate: 0 };
  let added = 0;
  let excess = 0;
  const previewRows: StockEntryPastePreviewRow[] = [];
  for (const source of rows) {
    if (source.problem !== null) {
      rejectedByProblem[source.problem] += 1;
      previewRows.push({ source, variant_id: null, duplicate: false, problem: source.problem });
      continue;
    }
    const match = matchCatalog(source.query, catalog);
    if (match === null) {
      rejectedByProblem.unmatched += 1;
      previewRows.push({ source, variant_id: null, duplicate: false, problem: 'unmatched' });
      continue;
    }
    if (seen.has(match.variant_id)) {
      rejectedByProblem.duplicate += 1;
      previewRows.push({ source, variant_id: match.variant_id, duplicate: true, problem: 'duplicate' });
      continue;
    }
    if (added >= capacity) {
      excess += 1;
      previewRows.push({ source, variant_id: match.variant_id, duplicate: false, problem: 'excess' });
      continue;
    }
    seen.add(match.variant_id);
    added += 1;
    previewRows.push({ source, variant_id: match.variant_id, duplicate: false, problem: null });
  }
  const rejected = rejectedByProblem['missing-product'] + rejectedByProblem['invalid-quantity']
    + rejectedByProblem.unmatched + rejectedByProblem.duplicate;
  return {
    rows: previewRows,
    totals: {
      rows: rows.length, added, rejected, rejectedByProblem: { ...rejectedByProblem },
      excess, duplicate: rejectedByProblem.duplicate, maxLines: stockEntryMaxLines,
    },
  };
}
