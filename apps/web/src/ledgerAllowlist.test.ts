import { describe, expect, it, vi, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useInventory } from './useInventory';
import { ledgerPath, type LedgerKind } from './ledgerAPI';

/**
 * The browser admits the administrator's ledger through a CLOSED allowlist (`privateRequest`), and the
 * screen offers a kind per family the contract publishes. This test is the seam between the two: for every
 * kind the screen's own selector offers, the path the screen composes must be admitted by the allowlist.
 *
 * It exists because the two lists drifted once: `fund` was offered by the screen and refused by the
 * allowlist, so the list was read through a path the shell did not admit. A kind added to the selector
 * without the allowlist now fails here instead of silently refusing a read nobody asked to refuse (S6, S7).
 */
const ledgerKinds: readonly LedgerKind[] = ['sale', 'purchase', 'transfer', 'settlement', 'cash',
  'adjustment', 'stock_entry', 'fund'];

const admin = {
  authenticated: true, csrf_token: 'c'.repeat(43), expires_at: '2030-01-01T00:00:00Z',
  identity: { account_id: 1, username: 'almacen', display_name: 'Almacén', must_change_password: false,
    location: { id: 1, name: 'Almacén' } },
};

function setup() {
  class Events { addEventListener() {} removeEventListener() {} close() {} }
  vi.stubGlobal('EventSource', Events);
  const fetcher = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    const value = url === '/api/auth/session' ? admin
      : url === '/api/inventory/metadata'
        ? { locations: [{ id: 1, name: 'Almacén' }, { id: 2, name: 'Sucursal A' }], brands: ['TOYO'] }
        : { location: { id: 1, name: 'Almacén' }, page: 1, page_size: 10, total_variants: 0, items: [] };
    return Promise.resolve(new Response(JSON.stringify(value)));
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('the ledger allowlist admits every kind the screen offers', () => {
  it('admits the path the screen composes for every one of the eight kinds', async () => {
    setup();
    const { result } = renderHook(() => useInventory());
    await waitFor(() => expect(result.current.data).not.toBeNull());
    const owner = result.current.privateOwner('admin')!;
    for (const kind of ledgerKinds) {
      const path = ledgerPath({ branch: 'all', kind, window: 'today', page: 1, page_size: 25 });
      await expect(result.current.privateRequest(owner, 'admin', path, new AbortController().signal),
        `the allowlist refuses kind=${kind}`).resolves.toBeTypeOf('string');
    }
  });

  it('still refuses a shape the screen never composes', async () => {
    setup();
    const { result } = renderHook(() => useInventory());
    await waitFor(() => expect(result.current.data).not.toBeNull());
    const owner = result.current.privateOwner('admin')!;
    for (const path of [
      ledgerPath({ branch: 'all', kind: 'all', window: 'today', page: 1, page_size: 25 }) + '&page_size=26',
      '/api/ledger?window=today&page=1&page_size=25&kind=nope',
      '/api/ledger?',
    ]) {
      await expect(result.current.privateRequest(owner, 'admin', path, new AbortController().signal))
        .rejects.toThrow('La sesión cambió');
    }
  });
});
