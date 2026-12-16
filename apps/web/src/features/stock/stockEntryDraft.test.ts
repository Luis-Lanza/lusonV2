import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearStockEntryDraft, readStockEntryDraft, stockEntryDraftStorageKey, stockEntryDraftVersion,
  writeStockEntryDraft, type StockEntryDraftInput,
} from './stockEntryDraft';

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

const input: StockEntryDraftInput = {
  supplier_id: 3,
  kind: 'battery',
  note: 'Remito 0002-00045871',
  lines: [{ variant_id: 4, quantity: '2' }, { variant_id: 8, quantity: '10' }],
};

function faultyStorage(overrides: { getItem?: () => string | null; setItem?: () => void; removeItem?: () => void }): Storage {
  return {
    length: 0,
    clear: () => {},
    key: () => null,
    getItem: overrides.getItem ?? (() => null),
    removeItem: overrides.removeItem ?? (() => {}),
    setItem: overrides.setItem ?? (() => {}),
  } as Storage;
}

describe('stock entry draft storage', () => {
  it('writes and reads a draft under the versioned key with a timestamp', () => {
    expect(stockEntryDraftStorageKey).toBe('luson.stockEntry.draft.v1');
    expect(writeStockEntryDraft(input)).toBe(true);
    const raw = localStorage.getItem(stockEntryDraftStorageKey);
    expect(raw).not.toBeNull();
    const stored = JSON.parse(raw ?? '') as Record<string, unknown>;
    expect(stored.version).toBe(stockEntryDraftVersion);
    expect(typeof stored.saved_at).toBe('string');
    expect(Number.isFinite(Date.parse(stored.saved_at as string))).toBe(true);
    expect(readStockEntryDraft()).toEqual({
      ...input,
      version: stockEntryDraftVersion,
      saved_at: stored.saved_at,
    });
  });

  it('clears the stored draft', () => {
    expect(writeStockEntryDraft(input)).toBe(true);
    expect(clearStockEntryDraft()).toBe(true);
    expect(localStorage.getItem(stockEntryDraftStorageKey)).toBeNull();
    expect(readStockEntryDraft()).toBeNull();
    expect(clearStockEntryDraft()).toBe(true);
  });

  it('ignores corrupted JSON and unknown versions', () => {
    localStorage.setItem(stockEntryDraftStorageKey, '{"version":1,oops');
    expect(readStockEntryDraft()).toBeNull();
    localStorage.setItem(stockEntryDraftStorageKey, JSON.stringify({
      ...input, version: 2, saved_at: '2026-12-16T10:00:00.000Z',
    }));
    expect(readStockEntryDraft()).toBeNull();
    localStorage.setItem(stockEntryDraftStorageKey, JSON.stringify({
      supplier_id: 3, kind: 'battery', note: '', lines: [], saved_at: '2026-12-16T10:00:00.000Z',
    }));
    expect(readStockEntryDraft()).toBeNull();
  });

  it('rejects invalid draft shapes without throwing', () => {
    const invalid = [
      'null',
      '[]',
      JSON.stringify({ ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z', supplier_id: '3' }),
      JSON.stringify({ ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z', supplier_id: 0 }),
      JSON.stringify({ ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z', supplier_id: 1.5 }),
      JSON.stringify({ ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z', kind: 'fuel' }),
      JSON.stringify({ ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z', note: 42 }),
      JSON.stringify({ ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z', lines: 'nope' }),
      JSON.stringify({
        ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z',
        lines: [{ variant_id: -1, quantity: '1' }],
      }),
      JSON.stringify({
        ...input, version: 1, saved_at: '2026-12-16T10:00:00.000Z',
        lines: [{ variant_id: 4, quantity: 1 }],
      }),
      JSON.stringify({ ...input, version: 1 }),
      JSON.stringify({ ...input, version: 1, saved_at: '' }),
    ];
    for (const raw of invalid) {
      localStorage.setItem(stockEntryDraftStorageKey, raw);
      expect(readStockEntryDraft()).toBeNull();
    }
  });

  it('reports storage failures as boolean results instead of throwing', () => {
    const deniedRead = faultyStorage({ getItem: () => { throw new Error('denied'); } });
    expect(readStockEntryDraft(deniedRead)).toBeNull();
    const deniedWrite = faultyStorage({ setItem: () => {
      throw new DOMException('quota', 'QuotaExceededError');
    } });
    expect(() => writeStockEntryDraft(input, deniedWrite)).not.toThrow();
    expect(writeStockEntryDraft(input, deniedWrite)).toBe(false);
    const deniedRemove = faultyStorage({ removeItem: () => { throw new Error('denied'); } });
    expect(clearStockEntryDraft(deniedRemove)).toBe(false);
    expect(readStockEntryDraft(null)).toBeNull();
    expect(writeStockEntryDraft(input, null)).toBe(false);
    expect(clearStockEntryDraft(null)).toBe(false);
  });
});
