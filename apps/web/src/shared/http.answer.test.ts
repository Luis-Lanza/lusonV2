import { describe, expect, it, vi } from 'vitest';
import { createHttp } from './http';

/**
 * The answer read as bytes, and the header bag a request states of its own.
 *
 * Two of the modules this transport carries -- the restitution history and the unified reconciliation --
 * decode their answer themselves and strictly: a byte sequence that is not UTF-8 at all is a different
 * answer from one that decodes to replacement characters, and the difference is what tells a refund the
 * server wrote from one a broken writer left behind. They read the answer as bytes, and this is the option
 * that hands them those bytes without a second `fetch`.
 *
 * The last case pins the other rule these two modules forced: a request that states its header bag states
 * it even when it carries no header, exactly as an empty bag and no bag are the same request on the wire.
 */

const bytes = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'Content-Type': type } });

function harness(reply: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return reply();
  });
  return { calls, http: createHttp(fetcher) };
}

describe('the answer read as bytes', () => {
  it('hands back the body as the bytes it is, and no text at all', async () => {
    const h = harness(() => bytes('{"ok":true}'));
    const outcome = await h.http.send({ path: '/api/transfers/1/restitutions', answer: 'bytes' });
    expect(outcome).toMatchObject({ kind: 'answer', status: 200, json: true, raw: '' });
    if (outcome.kind !== 'answer') throw new Error('the answer was not read');
    expect(outcome.bytes).toBeInstanceOf(Uint8Array);
    expect([...(outcome.bytes ?? [])]).toEqual([...new TextEncoder().encode('{"ok":true}')]);
  });

  it('carries a body that is not UTF-8 at all, whole and undecoded', async () => {
    // The transport never decodes what it was asked to hand over as bytes: an answer written with a byte
    // no UTF-8 sequence contains reaches the caller exactly as it arrived, so the caller can refuse it.
    const h = harness(() => new Response(new Uint8Array([0x7b, 0xff, 0x7d]), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    const outcome = await h.http.send({ path: '/api/transfers/1/unified-reconciliations', answer: 'bytes' });
    if (outcome.kind !== 'answer') throw new Error('the answer was not read');
    expect([...(outcome.bytes ?? [])]).toEqual([0x7b, 0xff, 0x7d]);
    expect(outcome.json).toBe(true);
  });

  it('keeps the status and the bytes of a refusal for the module that owns its words', async () => {
    const h = harness(() => bytes('{"error":"service_unavailable"}', 503));
    const outcome = await h.http.send({ path: '/api/transfers/1/unified-reconciliations', answer: 'bytes' });
    if (outcome.kind !== 'answer') throw new Error('the answer was not read');
    expect(outcome.status).toBe(503);
    expect(new TextDecoder().decode(outcome.bytes)).toBe('{"error":"service_unavailable"}');
    expect(outcome.json).toBe(true);
  });

  it('sends the same read a text answer sends, and asks the reply for its bytes', async () => {
    const reply = bytes('{}');
    const text = vi.spyOn(reply, 'text');
    const arrayBuffer = vi.spyOn(reply, 'arrayBuffer');
    const h = harness(() => reply);
    await h.http.send({ path: '/api/transfers/1/restitutions', answer: 'bytes',
      headers: { 'X-Luson-Passive': '1' } });
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(Object.fromEntries(new Headers(h.calls[0].init.headers)))
      .toEqual({ 'x-luson-passive': '1' });
    expect(arrayBuffer).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
  });

  it('classifies a body it could not read as bytes as a transport failure, not as an answer', async () => {
    const unreadable = harness(() => ({
      status: 200, headers: new Headers({ 'Content-Type': 'application/json' }),
      arrayBuffer: async () => { throw new TypeError('terminated'); },
    } as unknown as Response));
    expect(await unreadable.http.send({ path: '/api/ledger', answer: 'bytes' }))
      .toEqual({ kind: 'transport', failure: 'network' });
    const torn = harness(() => ({
      status: 200, headers: new Headers(),
      arrayBuffer: async () => { throw new DOMException('aborted', 'AbortError'); },
    } as unknown as Response));
    expect(await torn.http.send({ path: '/api/ledger', answer: 'bytes' }))
      .toEqual({ kind: 'transport', failure: 'aborted' });
  });

  it('leaves the text read the default and the only read of an answer asked as text', async () => {
    const reply = bytes('{"ok":true}');
    const arrayBuffer = vi.spyOn(reply, 'arrayBuffer');
    const h = harness(() => reply);
    const outcome = await h.http.send({ path: '/api/ledger' });
    expect(outcome).toEqual({ kind: 'answer', status: 200, json: true, raw: '{"ok":true}' });
    // A text answer states no bytes at all: the two reads are one read of one body.
    expect(outcome).not.toHaveProperty('bytes');
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('refuses a malformed token before it reads anything, whichever read was asked for', async () => {
    const h = harness(() => bytes('{}'));
    const outcome = await h.http.send({ path: '/api/closings', method: 'POST', body: '{}',
      csrf: 'not a token', answer: 'bytes' });
    expect(outcome).toEqual({ kind: 'refused', refusal: 'invalid_csrf' });
    expect(h.calls).toHaveLength(0);
  });
});

describe('the header bag a request states of its own', () => {
  it('sends the bag it was given, even when that bag is empty', async () => {
    // Every read of the transfer screens has always stated an empty bag instead of no bag; the two are the
    // same request on the wire, and the transport keeps the shape its callers were pinned on.
    const h = harness(() => bytes('{}'));
    await h.http.send({ path: '/api/transfers/1/restitutions', headers: {} });
    expect(h.calls[0].init).toHaveProperty('headers');
    expect([...new Headers(h.calls[0].init.headers)]).toEqual([]);
  });

  it('sends no header at all when the request states no bag', async () => {
    const h = harness(() => bytes('{}'));
    await h.http.send({ path: '/api/transfers/1/restitutions' });
    expect(h.calls[0].init).not.toHaveProperty('headers');
  });
});
