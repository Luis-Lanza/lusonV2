import { describe, expect, it, vi } from 'vitest';
import { createHttp } from './http';

/**
 * The read gate: the one decision a caller keeps about its own answer.
 *
 * Some callers are handed private failure bodies -- the private detail of a stock refusal, the proxy's
 * HTML -- and must not consume them at all. That promise lived in each module's ordering before the
 * transport was one implementation (refuse on the status, then on the content type, and only then read).
 * The gate states it once, at the transport, and this file pins both directions: an answer the caller
 * refuses is never read, and an answer it admits is read exactly once.
 */

/** One reply whose body read is recorded, so "never read" can be told apart from "read and empty". */
function counted(body = '{"error":"forbidden"}', status = 401,
  type = 'application/json') {
  const reply = new Response(body, { status, headers: { 'Content-Type': type } });
  const text = vi.spyOn(reply, 'text');
  const arrayBuffer = vi.spyOn(reply, 'arrayBuffer');
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply);
  return { reply, text, arrayBuffer, fetcher };
}

describe('the read gate of the transport', () => {
  it('never reads a private failure body the caller refuses', async () => {
    const h = counted('{"error":"private stock detail"}', 401);
    const outcome = await createHttp(h.fetcher).send({ path: '/api/inventory?location_id=1',
      readBody: (status, json) => status === 200 && json });
    // The answer is still published in full -- the status, and the content type's judgement -- because the
    // caller decides what a refusal means; what it never receives is the body it promised not to consume.
    expect(outcome).toEqual({ kind: 'answer', status: 401, json: true, raw: '' });
    expect(h.text).not.toHaveBeenCalled();
    expect(h.arrayBuffer).not.toHaveBeenCalled();
    expect(h.fetcher).toHaveBeenCalledTimes(1);
  });

  it('never reads a proxy page it refuses either, and asks the gate with what the headers said', async () => {
    const h = counted('<html>private SQL detail</html>', 502, 'text/html');
    const gate = vi.fn((status: number, json: boolean) => status === 200 && json);
    const outcome = await createHttp(h.fetcher).send({ path: '/api/inventory?location_id=1', readBody: gate });
    expect(outcome).toEqual({ kind: 'answer', status: 502, json: false, raw: '' });
    // The gate is asked once, with the status and the JSON judgement, and never with the body.
    expect(gate.mock.calls).toEqual([[502, false]]);
    expect(h.text).not.toHaveBeenCalled();
  });

  it('reads an admitted answer exactly once', async () => {
    const h = counted('{"page":1}', 200);
    const outcome = await createHttp(h.fetcher).send({ path: '/api/inventory?location_id=1',
      readBody: (status, json) => status === 200 && json });
    expect(outcome).toEqual({ kind: 'answer', status: 200, json: true, raw: '{"page":1}' });
    expect(h.text).toHaveBeenCalledTimes(1);
  });

  it('keeps the body read when no gate is stated, which is what every other caller asks for', async () => {
    const h = counted('{"error":"forbidden"}', 403);
    expect(await createHttp(h.fetcher).send({ path: '/api/ledger' }))
      .toEqual({ kind: 'answer', status: 403, json: true, raw: '{"error":"forbidden"}' });
    expect(h.text).toHaveBeenCalledTimes(1);
  });

  it('leaves a refused byte answer with no bytes at all, never with an empty buffer', async () => {
    const h = counted('{"page":1}', 200);
    const outcome = await createHttp(h.fetcher).send({ path: '/api/inventory?location_id=1',
      answer: 'bytes', readBody: () => false });
    expect(outcome).toEqual({ kind: 'answer', status: 200, json: true, raw: '' });
    expect(Object.keys(outcome).sort()).toEqual(['json', 'kind', 'raw', 'status']);
    expect(h.arrayBuffer).not.toHaveBeenCalled();
    expect(h.text).not.toHaveBeenCalled();
  });

  it('never throws, even when the gate does', async () => {
    // The transport's own invariant: it hands back a value. A gate that throws is a caller's bug, and it
    // is still not an exception this function publishes.
    const h = counted();
    const outcome = await createHttp(h.fetcher).send({ path: '/api/ledger',
      readBody: () => { throw new Error('gate bug'); } });
    expect(outcome).toEqual({ kind: 'transport', failure: 'network' });
  });
});
