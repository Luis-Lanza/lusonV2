import { describe, expect, it, vi } from 'vitest';
import { createClosingAPI } from './features/closing/api';
import { createProformasAPI } from './features/proformas/api';
import { createPurchaseAPI } from './features/stock/purchasesAPI';
import { createSalesAPI } from './domains/salesAPI';

/**
 * The four modules that decode the answer themselves still send through the one transport of
 * `shared/http.ts`, and the shape of the request they send is the shape they sent before it was
 * shared. These are not the modules' contract tests -- each module pins its own wire in its own
 * file -- but the wire that the movement made a *rule of the transport*: a read carries no header
 * set at all, and a settlement's token travels on POST only, body or no body (S3, S5).
 */

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

function harness(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : String(input);
    calls.push({ url, init });
    return handler(url, init);
  });
  return { calls, fetch: fetcher };
}

/**
 * One read of each module that decodes its own answer, and the request each one sends. The three
 * that compose their own requests state no header set on a read; the settlement framed one on every
 * request it sent and still does, empty on a read -- which is the same request on the wire.
 */
const reads = [
  ['salesAPI', (f: typeof globalThis.fetch) => createSalesAPI(f).detail(1), 'none'],
  ['purchasesAPI', (f: typeof globalThis.fetch) => createPurchaseAPI(f).detail(1), 'none'],
  ['proformasAPI', (f: typeof globalThis.fetch) => createProformasAPI(f).detail(1), 'none'],
  ['closingsAPI', (f: typeof globalThis.fetch) => createClosingAPI(f).detail(1), 'empty'],
] as const;

describe('the reads of the modules that decode their own answer', () => {
  it.each(reads)('%s sends no header', async (_name, read, stated) => {
    const h = harness(() => json({}));
    await expect(read(h.fetch)).rejects.toThrow();
    expect(h.calls).toHaveLength(1);
    // A read states no content type and no token, so it sends no header at all: the transport must
    // not send an empty set under another name either.
    expect([...new Headers(h.calls[0].init.headers).keys()]).toEqual([]);
    if (stated === 'none') expect(h.calls[0].init.headers).toBeUndefined();
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    expect(h.calls[0].init.body).toBeUndefined();
  });
});

describe('the settlement writes its token on POST and nowhere else', () => {
  it('sends no token on the history read, even though the module has one to give', async () => {
    const h = harness(() => json({ page: 1, page_size: 25, total_closings: 0, closings: [] }));
    await createClosingAPI(h.fetch).history(3, 1, 25);
    expect(new Headers(h.calls[0].init.headers).has('X-CSRF-Token')).toBe(false);
  });

  it('sends the token on a write that carries no body, and no content type with it', async () => {
    const h = harness(() => json({}));
    await expect(createClosingAPI(h.fetch).propose(1, csrf)).rejects.toThrow();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('/api/closings/1/propose');
    expect(h.calls[0].init.body).toBeUndefined();
    // The token of this module travels on POST, not on "a request with a body": offering a
    // settlement takes no body at all and still proves the write.
    expect(new Headers(h.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
    expect(new Headers(h.calls[0].init.headers).has('Content-Type')).toBe(false);
  });

  it('sends the token and the content type on a write that carries a body', async () => {
    const h = harness(() => json({}));
    await expect(createClosingAPI(h.fetch).count(1, [{ variant_id: 2, counted_quantity: 8 }], csrf))
      .rejects.toThrow();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].init.body).toBe('{"lines":[{"variant_id":2,"counted_quantity":8}]}');
    expect(new Headers(h.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
    expect(new Headers(h.calls[0].init.headers).get('Content-Type')).toBe('application/json');
  });
});
