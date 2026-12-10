import { describe, expect, it, vi } from 'vitest';
import { loadSourceInventory, SourceInventoryError } from './sourceInventory';

/**
 * The origin reader's transport, pinned so its move onto `shared/http.ts` cannot change a request or a
 * refusal.
 *
 * `sourceInventory.ts` hand-rolled the three rules the shared transport now owns -- the JSON content-type
 * check, the abort/network classifier and the body read -- and the two things it sends on top of them: a
 * page URL derived from the published total, and the passive badge. Its `fetcher` parameter stays the
 * seam these tests inject through; what is asserted here is only what a caller can observe: the exact
 * request, the exact error, and the status the error carries.
 */

/** One wire row and one wire page, byte for byte what this endpoint publishes. */
function row(id: number): string {
  return `{"variant_id":${id},"catalog_entry_id":${id},"kind":"battery","name":"TOYO","detail":"5 Ah · L","battery":{"brand":"TOYO","model":"M","capacity_ah":"5","polarity":"L"},"fields":null,"existing":1,"reserved":0,"available":1}`;
}
function page(ids: number[], total = ids.length, current = 1): string {
  return `{"location":{"id":1,"name":"Almacén"},"items":[${ids.map(row).join(',')}],"page":${current},"page_size":50,"total_variants":${total}}`;
}
const range = (first: number, count: number) => Array.from({ length: count }, (_, i) => first + i);
const json = (raw: string, status = 200) => new Response(raw, { status, headers: { 'Content-Type': 'application/json' } });
const replies = (...raws: string[]) => vi.fn<typeof fetch>().mockImplementation(async () => json(raws.shift()!));

describe('the source catalogue read', () => {
  it('sends the read it always sent, one page at a time, with no header bag it never sent', async () => {
    const signal = new AbortController().signal;
    const fetcher = replies(page(range(1, 50), 51), page([51], 51, 2));
    await loadSourceInventory(1, { signal }, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]).toEqual(['/api/inventory?location_id=1&page=1&page_size=50',
      { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal, headers: {} }]);
    expect(fetcher.mock.calls[1]).toEqual(['/api/inventory?location_id=1&page=2&page_size=50',
      { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal, headers: {} }]);
  });

  it('carries the passive badge when the read is passive and nothing else', async () => {
    const fetcher = replies(page([1]));
    await loadSourceInventory(1, { reason: 'passive' }, fetcher);
    expect(fetcher.mock.calls[0][1]).toEqual({ method: 'GET', credentials: 'same-origin', cache: 'no-store',
      signal: undefined, headers: { 'X-Luson-Passive': '1' } });
  });

  it.each([
    [401, 'unauthenticated', 401],
    [503, 'unavailable', 503],
    [500, 'unavailable', 500],
  ] as const)('refuses HTTP%s as %s with the status it answered', async (status, code, reported) => {
    const reply = new Response('<html>private SQL detail</html>', { status });
    await expect(loadSourceInventory(1, {}, vi.fn<typeof fetch>().mockResolvedValue(reply)))
      .rejects.toMatchObject({ name: 'SourceInventoryError', code, status: reported });
  });

  it('refuses a 200 that is not this API\'s JSON', async () => {
    const reply = new Response('<html>private</html>', { headers: { 'Content-Type': 'text/html' } });
    await expect(loadSourceInventory(1, {}, vi.fn<typeof fetch>().mockResolvedValue(reply)))
      .rejects.toMatchObject({ name: 'SourceInventoryError', code: 'malformed', status: 200 });
  });

  it('refuses unparseable JSON as malformed without exposing the wire', async () => {
    const reply = new Response('{', { headers: { 'Content-Type': 'application/json' } });
    await expect(loadSourceInventory(1, {}, vi.fn<typeof fetch>().mockResolvedValue(reply)))
      .rejects.toMatchObject({ name: 'SourceInventoryError', code: 'malformed', status: 200 });
  });

  it('classifies a server it never reached as unavailable, and an interruption as canceled', async () => {
    await expect(loadSourceInventory(1, {}, vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'))))
      .rejects.toMatchObject({ name: 'SourceInventoryError', code: 'unavailable', status: null });
    await expect(loadSourceInventory(1, {}, vi.fn<typeof fetch>().mockRejectedValue(
      new DOMException('aborted', 'AbortError'))))
      .rejects.toMatchObject({ name: 'SourceInventoryError', code: 'canceled', status: null });
  });

  it('reads the interruption from the signal itself, not only from the error\'s name', async () => {
    // A runtime reports the same interruption as an `AbortError` in one browser and as a `TypeError` in
    // another, so the aborted signal wins. The abort happens during the request, which is the only window
    // in which the classifier -- and not the reader's own pre-request check -- is the one deciding.
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
      controller.abort();
      throw new TypeError('fetch failed');
    });
    await expect(loadSourceInventory(1, { signal: controller.signal }, fetcher))
      .rejects.toMatchObject({ name: 'SourceInventoryError', code: 'canceled', status: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('refuses a body it could not read as unavailable, with no status to report', async () => {
    // The request reached an answer and the answer could not be read: it is a request without an answer,
    // which is what the shared transport calls a transport failure, and a transport failure carries no
    // status. The reader's read gate does not change this case -- it admits a `200` that is this API's JSON,
    // so that body *is* read, and the read is what fails. Before the movement this case reported the status
    // it had already seen (`200`); the difference is reachable only with a hand-built reply whose `text()`
    // rejects, never with a real `Response`, and it is the same family the byte-answer modules already
    // declare (a reply that cannot be read is not evidence about any status). No pre-existing test states
    // this case, and no screen reads the status except to test it against `401` -- which this case never is.
    const unreadable = { status: 200, headers: new Headers({ 'Content-Type': 'application/json' }),
      text: async () => { throw new TypeError('terminated'); } } as unknown as Response;
    await expect(loadSourceInventory(1, {}, vi.fn<typeof fetch>().mockResolvedValue(unreadable)))
      .rejects.toMatchObject({ name: 'SourceInventoryError', code: 'unavailable', status: null });
  });

  it('keeps the reader\'s own refusals ahead of the transport', async () => {
    const fetcher = replies(page([1]));
    await expect(loadSourceInventory(32768, {}, fetcher)).rejects.toBeInstanceOf(SourceInventoryError);
    await expect(loadSourceInventory(32768, {}, fetcher)).rejects.toMatchObject({ code: 'invalid_source' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
