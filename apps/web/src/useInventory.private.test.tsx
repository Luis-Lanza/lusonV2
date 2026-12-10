import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useInventory } from './useInventory';
import type { Session } from './domains/model';

/**
 * The private client of the shell hands one answer at a time to a pane, and that answer is evidence only
 * while the session that asked for it is still the session it asked as. The verifier's two strongest
 * probes of that promise are here: a read that comes back after the account and its location changed,
 * and a write that comes back after the token rotated. Both are refused with the message the shell always
 * refused them with, and neither restores anything on the way out.
 */

afterEach(() => vi.unstubAllGlobals());

const adminSession = { authenticated: true, csrf_token: 'a'.repeat(43), expires_at: '2030-01-01T00:00:00Z',
  identity: { account_id: 1, username: 'almacen', display_name: 'Admin', must_change_password: false,
    location: { id: 1, name: 'Almacén' } } };

/** The shell as its tests mount it: one fetcher, one stream stub, and the branch's own bootstrap answers. */
function privateSetup(override?: (url: string, init: RequestInit) => Promise<Response> | undefined) {
  class Events { addEventListener() {} removeEventListener() {} close() {} }
  vi.stubGlobal('EventSource', Events);
  const fetcher = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input); const custom = override?.(url, init); if (custom) return custom;
    const value = url === '/api/auth/session' ? adminSession
      : url === '/api/inventory/metadata'
        ? { locations: [{ id: 1, name: 'Almacén' }, { id: 2, name: 'Sucursal A' }], brands: ['TOYO'] }
        : { location: { id: 1, name: 'Almacén' }, page: 1, page_size: 10, total_variants: 0, items: [] };
    return Promise.resolve(new Response(JSON.stringify(value)));
  });
  vi.stubGlobal('fetch', fetcher); return fetcher;
}

const sessionReads = (fetcher: ReturnType<typeof privateSetup>) =>
  fetcher.mock.calls.filter(([url]) => String(url) === '/api/auth/session');

describe('the private client refuses a reply that outlived the session that asked for it', () => {
  it('refuses a 200 read that comes back after the account and its location changed, and restores nothing',
    async () => {
      let deliver!: (response: Response) => void;
      const held = new Promise<Response>(resolve => { deliver = resolve; });
      const fetcher = privateSetup(url => url === '/api/admin/accounts' ? held : undefined);
      const { result } = renderHook(() => useInventory());
      await waitFor(() => expect(result.current.data).not.toBeNull());
      const owner = result.current.privateOwner('admin')!;
      const session = result.current.session as Extract<Session, { authenticated: true }>;
      const token = session.csrf_token;
      const pending = result.current.privateRequest(owner, 'admin', '/api/admin/accounts',
        new AbortController().signal);
      const refused = expect(pending).rejects.toThrow('La sesión cambió. Cerrá esta pantalla.');
      // The owner moves in place, under the read that is already in flight.
      session.identity.account_id = 4; session.identity.location.id = 4;
      await act(async () => deliver(new Response('[]', { status: 200 })));
      await refused;
      // The read did leave and its answer is the one that was refused; nothing else travelled.
      expect(fetcher.mock.calls.filter(([url]) => String(url) === '/api/admin/accounts')).toHaveLength(1);
      // The answer bought nothing: the session is the very object it was, still signed in with the token
      // it had, and the refusal opened no bootstrap of its own.
      expect(result.current.session).toBe(session);
      expect(result.current.session?.authenticated).toBe(true);
      expect((result.current.session as Extract<Session, { authenticated: true }>).csrf_token).toBe(token);
      expect(sessionReads(fetcher)).toHaveLength(1);
    });

  it('refuses a 204 write that comes back after the token rotated, with the token it was composed with',
    async () => {
      let deliver!: (response: Response) => void;
      const held = new Promise<Response>(resolve => { deliver = resolve; });
      const fetcher = privateSetup(url => url === '/api/admin/branches/4/funds' ? held : undefined);
      const { result } = renderHook(() => useInventory());
      await waitFor(() => expect(result.current.data).not.toBeNull());
      const owner = result.current.privateOwner('admin')!;
      const session = result.current.session as Extract<Session, { authenticated: true }>;
      const token = session.csrf_token;
      const pending = result.current.privateRequest(owner, 'admin', '/api/admin/branches/4/funds',
        new AbortController().signal, 'POST', {}, 204);
      const refused = expect(pending).rejects.toThrow('La sesión cambió. Cerrá esta pantalla.');
      // The session is re-established with another token while the write is already on its way.
      session.csrf_token = 'z'.repeat(43);
      await act(async () => deliver(new Response(null, { status: 204 })));
      await refused;
      // One write left, with the token it captured before the first await, and nothing was re-sent with
      // the new one: a stale answer is refused, never replayed.
      const writes = fetcher.mock.calls.filter(([url]) => String(url) === '/api/admin/branches/4/funds');
      expect(writes).toHaveLength(1);
      expect(new Headers(writes[0][1]?.headers).get('X-CSRF-Token')).toBe(token);
      expect(sessionReads(fetcher)).toHaveLength(1);
    });
});
