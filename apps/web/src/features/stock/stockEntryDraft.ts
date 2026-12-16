import type { Kind } from '../../domains/model';

/** The single versioned localStorage key that holds the browser draft. */
export const stockEntryDraftStorageKey = 'luson.stockEntry.draft.v1';
export const stockEntryDraftVersion = 1;

/** One document line as persisted: only the variant id and the typed quantity. */
export interface StockEntryDraftLine {
  readonly variant_id: number;
  readonly quantity: string;
}

export interface StockEntryDraftInput {
  readonly supplier_id: number;
  readonly kind: Kind;
  readonly note: string;
  readonly lines: readonly StockEntryDraftLine[];
}

export interface StockEntryDraft extends StockEntryDraftInput {
  readonly version: typeof stockEntryDraftVersion;
  readonly saved_at: string;
}

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseDraft(value: unknown): StockEntryDraft | null {
  const record = recordOf(value);
  if (record === null) return null;
  if (record.version !== stockEntryDraftVersion) return null;
  if (!positiveInteger(record.supplier_id)) return null;
  if (record.kind !== 'battery' && record.kind !== 'other') return null;
  if (typeof record.note !== 'string') return null;
  if (typeof record.saved_at !== 'string' || record.saved_at === '') return null;
  if (!Array.isArray(record.lines)) return null;
  const lines: StockEntryDraftLine[] = [];
  for (const candidate of record.lines) {
    const line = recordOf(candidate);
    if (line === null) return null;
    if (!positiveInteger(line.variant_id)) return null;
    if (typeof line.quantity !== 'string') return null;
    lines.push({ variant_id: line.variant_id, quantity: line.quantity });
  }
  return {
    version: stockEntryDraftVersion,
    supplier_id: record.supplier_id,
    kind: record.kind,
    note: record.note,
    lines,
    saved_at: record.saved_at,
  };
}

/**
 * Reads the stored draft. Missing, corrupted, wrongly versioned or malformed data
 * and storage access failures all return null instead of throwing.
 */
export function readStockEntryDraft(storage: Storage | null = defaultStorage()): StockEntryDraft | null {
  if (storage === null) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(stockEntryDraftStorageKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return parseDraft(parsed);
}

/**
 * Writes the draft under the versioned key with a fresh timestamp. Returns true
 * when the write succeeded and false when storage is unavailable or throws.
 */
export function writeStockEntryDraft(draft: StockEntryDraftInput,
  storage: Storage | null = defaultStorage()): boolean {
  if (storage === null) return false;
  const payload: StockEntryDraft = {
    version: stockEntryDraftVersion,
    supplier_id: draft.supplier_id,
    kind: draft.kind,
    note: draft.note,
    lines: draft.lines.map(line => ({ variant_id: line.variant_id, quantity: line.quantity })),
    saved_at: new Date().toISOString(),
  };
  try {
    storage.setItem(stockEntryDraftStorageKey, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/** Removes the stored draft, reporting whether storage access succeeded. */
export function clearStockEntryDraft(storage: Storage | null = defaultStorage()): boolean {
  if (storage === null) return false;
  try {
    storage.removeItem(stockEntryDraftStorageKey);
    return true;
  } catch {
    return false;
  }
}
