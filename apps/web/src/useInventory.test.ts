import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeClosingInvalidation, useInventory } from './useInventory';
import type { Session } from './domains/model';

afterEach(() => vi.unstubAllGlobals());
it('does not bootstrap operations or realtime for a mandatory-password session', async () => {
 const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ authenticated: true,
  csrf_token: 'a'.repeat(43), expires_at: '2030-01-01T00:00:00Z', identity: { account_id: 20, username: 'operator_c',
   display_name: 'Operador C', must_change_password: true, location: { id: 4, name: 'Sucursal C' } } }),
  { status: 200, headers: { 'Content-Type': 'application/json' } }));
 const events = vi.fn(); vi.stubGlobal('fetch', fetcher); vi.stubGlobal('EventSource', events);
 const hook = renderHook(() => useInventory());
 await waitFor(() => expect(hook.result.current.authBusy).toBe(false));
 expect(hook.result.current.session).toMatchObject({ authenticated: true, identity: { account_id: 20, must_change_password: true } });
 expect(hook.result.current.getTransferAuthority().ready).toBe(false);
 expect(hook.result.current.metadata).toBeNull();
 expect(hook.result.current.data).toBeNull();
 expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/auth/session']);
 expect(events).not.toHaveBeenCalled();
 expect(hook.result.current.formError).toBe('');
});

const t6Session = { authenticated: true, csrf_token: 'a'.repeat(43), expires_at: '2030-01-01T00:00:00Z', identity: {
 account_id: 1, username: 'almacen', display_name: 'Admin', must_change_password: false, location: { id: 1, name: 'Almacén' } } };
function t6Setup(override?: (url: string, init: RequestInit) => Promise<Response> | undefined) {
 let authenticated = true;
 class Events { addEventListener() {} removeEventListener() {} close() {} }
 vi.stubGlobal('EventSource', Events);
 const fetcher = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input); const custom = override?.(url, init); if (custom) return custom;
  if (url === '/api/auth/password') { authenticated = false; return Promise.resolve(new Response(null, { status: 204 })); }
  const value = url === '/api/auth/session' ? authenticated ? t6Session : { authenticated: false, csrf_token: 'b'.repeat(43) }
   : url === '/api/inventory/metadata' ? { locations: [{ id: 1, name: 'Almacén' }, { id: 2, name: 'A' }, { id: 3, name: 'B' }], brands: ['TOYO'] }
   : { location: { id: 1, name: 'Almacén' }, page: 1, page_size: 10, total_variants: 0, items: [] };
  return Promise.resolve(new Response(JSON.stringify(value)));
 });
 vi.stubGlobal('fetch', fetcher); return fetcher;
}
describe('the stock screen reads both kinds', () => {
 it('asks for both kinds on its own read and refetches the kind selection instead of hiding rows', async () => {
  const fetcher = t6Setup();
  const { result } = renderHook(() => useInventory());
  await waitFor(() => expect(result.current.data).not.toBeNull());
  const reads = () => fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith('/api/inventory?'));
  expect(new URL(reads()[0], 'http://localhost').searchParams.get('kind')).toBe('all');
  act(() => result.current.change({ kind: 'other' }));
  await waitFor(() => expect(reads()).toHaveLength(2));
  expect(new URL(reads()[1], 'http://localhost').searchParams.get('kind')).toBe('other');
 });
 it('reads both kinds of its own stock from a branch, so its products reach its list', async () => {
  const branch = { authenticated: true, csrf_token: 'c'.repeat(43), expires_at: '2030-01-01T00:00:00Z',
   identity: { account_id: 2, username: 'sucursal', display_name: 'Sucursal A', must_change_password: false,
    location: { id: 2, name: 'Sucursal A' } } };
  const reads: string[] = [];
  const fetcher = t6Setup((url) => {
   if (url === '/api/auth/session') return Promise.resolve(new Response(JSON.stringify(branch)));
   if (url === '/api/inventory/metadata') return Promise.resolve(new Response(JSON.stringify({ locations: [{ id: 1, name: 'Almacén' }, { id: 2, name: 'Sucursal A' }], brands: ['TOYO'] })));
   if (url.startsWith('/api/inventory?')) {
    reads.push(url);
    return Promise.resolve(new Response(JSON.stringify({ location: { id: 2, name: 'Sucursal A' }, page: 1, page_size: 10, total_variants: 0, items: [] })));
   }
   return undefined;
  });
  const { result } = renderHook(() => useInventory());
  await waitFor(() => expect(result.current.data).not.toBeNull());
  expect(reads.length).toBe(1);
  expect(new URL(reads[0], 'http://localhost').searchParams.get('kind')).toBe('all');
  expect(result.current.query.kind).toBe('all');
  act(() => result.current.change({ kind: 'other' }));
  await waitFor(() => expect(reads.length).toBe(2));
  expect(new URL(reads[1], 'http://localhost').searchParams.get('kind')).toBe('other');
 });
 it('gates both kinds on the listed location, so the warehouse consulting a branch sees batteries only', async () => {
  const reads: string[] = [];
  const fetcher = t6Setup((url) => {
   if (url.startsWith('/api/inventory?')) {
    const location = Number(new URL(url, 'http://localhost').searchParams.get('location_id'));
    reads.push(url);
    return Promise.resolve(new Response(JSON.stringify({
     location: { id: location, name: location === 1 ? 'Almacén' : 'Sucursal A' },
     page: 1, page_size: 10, total_variants: 0, items: [] })));
   }
   return undefined;
  });
  const { result } = renderHook(() => useInventory());
  await waitFor(() => expect(result.current.data).not.toBeNull());
  expect(new URL(reads[0], 'http://localhost').searchParams.get('kind')).toBe('all');
  // The same warehouse account, listing a branch: the branch listing never asks
  // for both kinds, whoever is consulting it.
  act(() => result.current.change({ location: 2 }));
  await waitFor(() => expect(reads).toHaveLength(2));
  const branch = new URL(reads[1], 'http://localhost').searchParams;
  expect(branch.get('location_id')).toBe('2');
  expect(branch.get('kind')).toBeNull();
  expect(result.current.query.location).toBe(2);
  expect(fetcher.mock.calls.some(([url]) => String(url) === '/api/inventory?location_id=1&page=1&page_size=10&kind=battery')).toBe(false);
 });
});

describe('the low stock filter of one listing', () => {
 it('sends its own low stock selection and drops it, with the kind, when the operator consults another location', async () => {
  const reads: string[] = [];
  t6Setup((url) => {
   if (!url.startsWith('/api/inventory?')) return undefined;
   const params = new URL(url, 'http://localhost').searchParams;
   const location = Number(params.get('location_id'));
   reads.push(url);
   return Promise.resolve(new Response(JSON.stringify({ location: { id: location, name: location === 1 ? 'Almacén' : 'Sucursal A' },
    page: Number(params.get('page')), page_size: 10, total_variants: 0, items: [] })));
  });
  const { result } = renderHook(() => useInventory());
  await waitFor(() => expect(result.current.data).not.toBeNull());
  // The whole stock is the state of every read that predates the filter: it states no parameter at all.
  expect(new URL(reads[0], 'http://localhost').searchParams.get('stock')).toBeNull();
  expect(result.current.query.stock).toBeUndefined();
  act(() => result.current.change({ stock: 'low' }));
  await waitFor(() => expect(reads).toHaveLength(2));
  const own = new URL(reads[1], 'http://localhost').searchParams;
  expect(own.get('stock')).toBe('low');
  expect(own.get('kind')).toBe('all');
  expect(own.get('page')).toBe('1');
  // Consulting a branch is the read-only consultation it always was: it never inherits
  // the stock narrowing of the listing the operator owns, exactly as it never inherits the kind.
  act(() => result.current.change({ location: 2 }));
  await waitFor(() => expect(reads).toHaveLength(3));
  const foreign = new URL(reads[2], 'http://localhost').searchParams;
  expect(foreign.get('location_id')).toBe('2');
  expect(foreign.get('kind')).toBeNull();
  expect(foreign.get('stock')).toBeNull();
  expect(result.current.query.stock).toBe('low');
  // Back on its own listing, the selection the operator made travels again.
  act(() => result.current.change({ location: 1 }));
  await waitFor(() => expect(reads).toHaveLength(4));
  expect(new URL(reads[3], 'http://localhost').searchParams.get('stock')).toBe('low');
 });
});

describe('the settlement rides the branch stream', () => {
  /** The one source of the shell, with the listeners it registered, so a test speaks as the server. */
  class Stream {
    static live: Stream[] = [];
    listeners = new Map<string, Set<EventListener>>();
    close = vi.fn();
    constructor(public url: string) { Stream.live.push(this); }
    addEventListener(kind: string, callback: EventListener) {
      const callbacks = this.listeners.get(kind) ?? new Set<EventListener>();
      callbacks.add(callback); this.listeners.set(kind, callbacks);
    }
    removeEventListener(kind: string, callback: EventListener) { this.listeners.get(kind)?.delete(callback); }
    emit(kind: string, data = '{}') {
      for (const callback of [...(this.listeners.get(kind) ?? [])]) callback(new MessageEvent(kind, { data }));
    }
  }
  afterEach(() => { Stream.live = []; });

  it('notifies the rendición readers from the transfers frame the settlement triggers (S10)', async () => {
    // No Go publish path exists: the settlement's own trigger (058) bumps the branch's counter and
    // notifies `transfers:<branch>`, which the server frames as this very event.
    t6Setup();
    vi.stubGlobal('EventSource', Stream);
    const read = vi.fn();
    const detach = subscribeClosingInvalidation(read);
    const { result } = renderHook(() => useInventory());
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(Stream.live).toHaveLength(1);
    // The transfer readers of the same frame keep receiving it: the settlement's hint is an extra
    // subscriber of one frame, never a replacement of the one it rides.
    const transfer = vi.fn();
    const offTransfer = result.current.subscribeTransferInvalidation(transfer);
    act(() => Stream.live[0].emit('transfers'));
    expect(read).toHaveBeenCalledOnce();
    expect(transfer).toHaveBeenCalledOnce();
    // A frame that is not an empty invalidation is nothing: the payload is never a document.
    act(() => Stream.live[0].emit('transfers', '{"closing_id":1}'));
    expect(read).toHaveBeenCalledOnce();
    detach();
    offTransfer();
    act(() => Stream.live[0].emit('transfers'));
    expect(read).toHaveBeenCalledOnce();
    expect(transfer).toHaveBeenCalledOnce();
    // The readers share the one source of the shell: subscribing opens no second stream.
    expect(Stream.live).toHaveLength(1);
  });

  it('keeps the rendición readers silent while the session is not ready', async () => {
    const fetcher = t6Setup((url) => url === '/api/auth/session' ? Promise.resolve(new Response(JSON.stringify({
      authenticated: true, csrf_token: 'b'.repeat(43), expires_at: '2030-01-01T00:00:00Z',
      identity: { account_id: 2, username: 'sucursal', display_name: 'Sucursal A',
        must_change_password: true, location: { id: 2, name: 'Sucursal A' } } }))) : undefined);
    vi.stubGlobal('EventSource', Stream);
    const read = vi.fn();
    const detach = subscribeClosingInvalidation(read);
    const { result } = renderHook(() => useInventory());
    await waitFor(() => expect(result.current.authBusy).toBe(false));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(Stream.live).toHaveLength(0);
    detach();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('safe retirement private client', () => {
 // Reflect.apply deliberately exercises the public runtime interface before its method union grows.
 const callDelete = (state: ReturnType<typeof useInventory>, path: string, signal = new AbortController().signal) =>
  Reflect.apply(state.privateRequest, state, [state.privateOwner('admin')!, 'admin', path, signal, 'DELETE', undefined, 204]) as Promise<string>;
 it('admits canonical item DELETE only and preserves GET POST PATCH controls', async () => {
  const fetcher = t6Setup((url, init) => url.startsWith('/api/admin/') ? Promise.resolve(init.method === 'GET' ? new Response('[]') : new Response(null, { status: 204 })) : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  const owner = result.current.privateOwner('admin')!;
  for (const path of ['/api/admin/accounts', '/api/admin/branches', '/api/admin/accounts/4/password', '/api/auth/password', '/api/admin/accounts/04', '/api/admin/branches/0', '/api/admin/branches/4?x=1', '/api/admin/branches/4/']) {
   const before = fetcher.mock.calls.length; await expect(callDelete(result.current, path)).rejects.toThrow(); expect(fetcher.mock.calls).toHaveLength(before);
  }
  for (const path of ['/api/admin/accounts/9007199254740993', '/api/admin/branches/4']) {
   await expect(callDelete(result.current, path)).resolves.toBe('');
   expect(fetcher.mock.calls.at(-1)![0]).toBe(path);
   const init = fetcher.mock.calls.at(-1)![1]!; expect(init.method).toBe('DELETE'); expect(init.body).toBeUndefined();
   expect(init).toMatchObject({ credentials: 'same-origin', cache: 'no-store' }); expect(new Headers(init.headers).get('X-CSRF-Token')).toBe(t6Session.csrf_token);
  }
  await expect(result.current.privateRequest(owner, 'admin', '/api/admin/accounts', new AbortController().signal)).resolves.toBe('[]');
  for (const [path, method] of [['/api/admin/branches', 'POST'], ['/api/admin/accounts/4', 'PATCH']] as const)
   await expect(result.current.privateRequest(owner, 'admin', path, new AbortController().signal, method, {}, 204)).resolves.toBe('');
 });
 it('rejects nonempty 204 without retrying DELETE', async () => {
  // A Response-shaped transport is needed: the browser Response constructor forbids a 204 body.
  const fetcher = t6Setup((url, init) => init.method === 'DELETE' ? Promise.resolve({ status: 204, text: async () => 'unexpected' } as Response) : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  await expect(callDelete(result.current, '/api/admin/branches/4')).rejects.toThrow('Respuesta inválida');
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
 });
 it('ignores a stale DELETE 401 without restoring cookies and refuses an already aborted action', async () => {
  let resolve!: (response: Response) => void; const held = new Promise<Response>(yes => { resolve = yes; });
  const fetcher = t6Setup((url, init) => init.method === 'DELETE' ? held : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  const abort = new AbortController(); abort.abort(); const before = fetcher.mock.calls.length;
  await expect(callDelete(result.current, '/api/admin/accounts/4', abort.signal)).rejects.toThrow(); expect(fetcher.mock.calls).toHaveLength(before);
  const pending = callDelete(result.current, '/api/admin/accounts/4'); const rejected = expect(pending).rejects.toThrow('La sesión cambió');
  const session = result.current.session as Extract<Session, { authenticated: true }>; session.csrf_token = 'z'.repeat(43);
  await act(async () => resolve(new Response(JSON.stringify({ error: 'unauthenticated' }), { status: 401 }))); await rejected;
  expect(fetcher.mock.calls.filter(([url]) => url === '/api/auth/session')).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
 });
});

describe('the administration balance read the panel needs', () => {
 it('admits the balances read and refuses every other shape before the wire', async () => {
  const fetcher = t6Setup((url, init) => url.startsWith('/api/admin/') ? Promise.resolve(init.method === 'GET' ? new Response('[]') : new Response(null, { status: 204 })) : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  const owner = result.current.privateOwner('admin')!;
  const call = (path: string, method: 'GET' | 'POST', expected = 200) =>
   result.current.privateRequest(owner, 'admin', path, new AbortController().signal, method, method === 'GET' ? undefined : {}, expected);
  // The read of the two balances is the only shape admitted by name: a read never writes, and
  // everything the panel does not do is refused before any request leaves the browser.
  await expect(call('/api/admin/branches/balances', 'GET')).resolves.toBe('[]');
  for (const [path, method] of [
   ['/api/admin/branches/balances', 'POST'],
   ['/api/admin/branches/balances/2', 'GET'],
  ] as const) {
   const before = fetcher.mock.calls.length;
   await expect(call(path, method, 204), `${method} ${path}`).rejects.toThrow('La sesión cambió');
   expect(fetcher.mock.calls, `${method} ${path}`).toHaveLength(before);
  }
 });
});

describe('T6 shared controller private ownership', () => {
 it.each(['account', 'display', 'csrf', 'forced', 'assignment'])('refuses stale admin action after in-place %s change before render', async kind => {
  const fetcher = t6Setup(); const { result } = renderHook(() => useInventory());
  await waitFor(() => expect(result.current.data).not.toBeNull());
  const owner = result.current.privateOwner('admin')!;
  const session = result.current.session as Extract<Session, { authenticated: true }>;
  if (kind === 'account') session.identity.account_id = 4;
  if (kind === 'display') session.identity.display_name = 'Changed';
  if (kind === 'csrf') session.csrf_token = 'n'.repeat(43);
  if (kind === 'forced') session.identity.must_change_password = true;
  if (kind === 'assignment') session.identity.location.id = 4;
  await expect(result.current.privateRequest(owner, 'admin', '/api/admin/accounts', new AbortController().signal)).rejects.toThrow('La sesión cambió');
  expect(fetcher.mock.calls.some(([url]) => String(url).startsWith('/api/admin/'))).toBe(false);
 });
 it.each([200, 401])('ignores pending private %s after in-place owner change', async status => {
  let resolve!: (response: Response) => void;
  const held = new Promise<Response>(yes => { resolve = yes; });
  const fetcher = t6Setup(url => url === '/api/admin/accounts' ? held : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  const owner = result.current.privateOwner('admin')!;
  const pending = result.current.privateRequest(owner, 'admin', '/api/admin/accounts', new AbortController().signal);
  const rejected = expect(pending).rejects.toThrow('La sesión cambió');
  const session = result.current.session as Extract<Session, { authenticated: true }>;
  session.identity.account_id = 4; session.identity.location.id = 4;
  await act(async () => resolve(new Response(JSON.stringify(status === 200 ? [] : { error: 'unauthenticated' }), { status })));
  await rejected;
  expect(result.current.session).toBe(session); expect(result.current.session?.authenticated).toBe(true);
  expect(fetcher.mock.calls.filter(([url]) => url === '/api/auth/session')).toHaveLength(1);
 });
 it('retires owned inventory requests after own-password success without accepting a late 401', async () => {
  let resolve!: (response: Response) => void;
  const held = new Promise<Response>(yes => { resolve = yes; });
  const fetcher = t6Setup(url => url.startsWith('/api/inventory?') ? held : undefined);
  const { result } = renderHook(() => useInventory());
  await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).startsWith('/api/inventory?'))).toBe(true));
  const owner = result.current.privateOwner('password')!;
  await act(async () => result.current.changePassword(owner, 'current password', 'different password', new AbortController().signal));
  expect(result.current.session?.authenticated).toBe(false); expect(result.current.data).toBeNull(); expect(result.current.getTransferAuthority().ready).toBe(false);
  expect(fetcher.mock.calls.find(([url]) => String(url).startsWith('/api/inventory?'))![1]?.signal?.aborted).toBe(true);
  await act(async () => resolve(new Response(JSON.stringify({ error: 'unauthenticated' }), { status: 401 })));
  expect(fetcher.mock.calls.filter(([url]) => url === '/api/auth/session')).toHaveLength(2);
  expect(result.current.authNotice).toBe('Contraseña actualizada. Iniciá sesión nuevamente.');
 });
});

describe('the consolidated read of the warehouse administrator', () => {
 const metrics = '/api/closings/branches/metrics';
 const metricsRange = '/api/closings/branches/metrics?from=2026-11-01T00:00:00-04:00&to=2026-12-31T23:59:59-04:00';
 it('admits the literal and the two-bound window the screen composes, and nothing else', async () => {
  const fetcher = t6Setup((url) => url.startsWith(metrics) ? Promise.resolve(new Response('{}')) : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  const owner = result.current.privateOwner('admin')!;
  const read = (path: string) => result.current.privateRequest(owner, 'admin', path, new AbortController().signal);
  // The last-closing read states no query; the calendar one states exactly its two bounds (S1, S5b).
  await expect(read(metrics)).resolves.toBe('{}');
  await expect(read(metricsRange)).resolves.toBe('{}');
  // A shape the screen never composes is refused before any read leaves the browser.
  for (const path of [`${metrics}/`, `${metrics}?`, `${metrics}?from=2026-11-01T00:00:00-04:00`,
   `${metrics}?from=2026-11-01T00:00:00-04:00&to=2026-12-31T23:59:59-04:00&extra=1`]) {
   const before = fetcher.mock.calls.length;
   await expect(read(path), path).rejects.toThrow('La sesión cambió');
   expect(fetcher.mock.calls, path).toHaveLength(before);
  }
  expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith(metrics)).map(([url]) => String(url)))
   .toEqual([metrics, metricsRange]);
 });
 it('still refuses the consolidated read for a branch account, which never owns the administrator scope', async () => {
  const branch = { authenticated: true, csrf_token: 'c'.repeat(43), expires_at: '2030-01-01T00:00:00Z',
   identity: { account_id: 2, username: 'sucursal', display_name: 'Sucursal A', must_change_password: false,
    location: { id: 2, name: 'Sucursal A' } } };
  const fetcher = t6Setup((url) => url === '/api/auth/session' ? Promise.resolve(new Response(JSON.stringify(branch)))
   : url.startsWith('/api/inventory?') ? Promise.resolve(new Response(JSON.stringify({ location: { id: 2, name: 'Sucursal A' },
    page: 1, page_size: 10, total_variants: 0, items: [] })))
   : url.startsWith(metrics) ? Promise.resolve(new Response('{}')) : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  expect(result.current.privateOwner('admin')).toBeNull();
  const before = fetcher.mock.calls.length;
  await expect(result.current.privateRequest('owner-of-somebody-else', 'admin', metricsRange, new AbortController().signal))
   .rejects.toThrow('La sesión cambió');
  expect(fetcher.mock.calls).toHaveLength(before);
  expect(fetcher.mock.calls.some(([url]) => String(url).startsWith(metrics))).toBe(false);
 });
});

describe('the ledger read of the warehouse administrator', () => {
 const ledgerRead = '/api/ledger?window=today&page=1&page_size=25';
 const ledgerRange = '/api/ledger?branch=2&kind=cash&window=range&from=2026-03-14T00:00:00-04:00&to=2026-03-15T00:00:00-04:00&page=3&page_size=50';
 // The screen sends the colons escaped, which is what `encodeURIComponent` produces for an instant; the
 // literal spelling is the one the server also reads. Both name the same window and both are admitted.
 const ledgerRangeEncoded = '/api/ledger?branch=2&kind=cash&window=range&from=2026-03-14T00%3A00%3A00-04%3A00&to=2026-03-15T00%3A00%3A00-04%3A00&page=3&page_size=50';
 it('admits the ledger literal and the two query shapes the screen composes', async () => {
  const fetcher = t6Setup((url) => url.startsWith('/api/ledger') ? Promise.resolve(new Response('[]')) : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  const owner = result.current.privateOwner('admin')!;
  const read = (path: string) => result.current.privateRequest(owner, 'admin', path, new AbortController().signal);
  // The screen states three filters, a page and its size; the branch and the kind travel only when they
  // name one (S6, S7). Both shapes and the bare literal are the one passive GET this section reads.
  await expect(read('/api/ledger')).resolves.toBe('[]');
  await expect(read(ledgerRead)).resolves.toBe('[]');
  await expect(read(ledgerRange)).resolves.toBe('[]');
  await expect(read(ledgerRangeEncoded)).resolves.toBe('[]');
  // A shape the screen never composes is refused before any request leaves the browser.
  for (const path of ['/api/ledger/', '/api/ledger?window=hoy', '/api/ledger?window=today&page=1&page_size=7',
   '/api/ledger?window=range&page=1&page_size=25', '/api/ledger?window=today&page=1&page_size=25&extra=1',
    // An instant whose every colon is escaped but whose offset is not a Bolivia one is another window.
    '/api/ledger?window=range&from=2026-03-14T00%3A00%3A00Z&to=2026-03-15T00%3A00%3A00Z&page=1&page_size=25',
    '/api/ledger?window=range&from=2026-03-14T00%3A00%3A00-03%3A00&to=2026-03-15T00%3A00%3A00-03%3A00&page=1&page_size=25',
   '/api/ledger?window=today&from=2026-03-14T00:00:00-04:00&page=1&page_size=25']) {
   const before = fetcher.mock.calls.length;
   await expect(read(path), path).rejects.toThrow('La sesión cambió');
   expect(fetcher.mock.calls, path).toHaveLength(before);
  }
  expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith('/api/ledger')).map(([url]) => String(url)))
   .toEqual(['/api/ledger', ledgerRead, ledgerRange, ledgerRangeEncoded]);
 });
 it('still refuses the ledger for a branch account, which never owns the administrator scope', async () => {
  const branch = { authenticated: true, csrf_token: 'c'.repeat(43), expires_at: '2030-01-01T00:00:00Z',
   identity: { account_id: 2, username: 'sucursal', display_name: 'Sucursal A', must_change_password: false,
    location: { id: 2, name: 'Sucursal A' } } };
  const fetcher = t6Setup((url) => url === '/api/auth/session' ? Promise.resolve(new Response(JSON.stringify(branch)))
   : url.startsWith('/api/inventory?') ? Promise.resolve(new Response(JSON.stringify({ location: { id: 2, name: 'Sucursal A' },
    page: 1, page_size: 10, total_variants: 0, items: [] })))
   : url.startsWith('/api/ledger') ? Promise.resolve(new Response('[]')) : undefined);
  const { result } = renderHook(() => useInventory()); await waitFor(() => expect(result.current.data).not.toBeNull());
  expect(result.current.privateOwner('admin')).toBeNull();
  const before = fetcher.mock.calls.length;
  await expect(result.current.privateRequest('owner-of-somebody-else', 'admin', ledgerRead, new AbortController().signal))
   .rejects.toThrow('La sesión cambió');
  expect(fetcher.mock.calls).toHaveLength(before);
  expect(fetcher.mock.calls.some(([url]) => String(url).startsWith('/api/ledger'))).toBe(false);
 });
});
