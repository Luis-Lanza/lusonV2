import { describe, expect, it, vi } from 'vitest';
import { createTransferAPI } from './transferAPI';
import { createUnifiedReconciliationAPI } from './transferUnifiedReconciliationAPI';
import { unifiedFixture } from './transferUnifiedReconciliationFixtures';
import {
  createWarehouseTransfersAPI, warehouseTransfersPath, type WarehouseTransferQuery,
} from './warehouseTransfersAPI';

/**
 * The answer of the one transport, as the three modules that read it as bytes see it -- and the warehouse audit
 * read, whose only call site is here.
 *
 * These are the probes an independent verifier ran by hand against the part-2b-1 movement, kept so they cannot
 * be lost when the files move: the bytes of an answer reach the module that decodes them unchanged (nothing
 * replaces an invalid byte with `U+FFFD` on the way in), a body that cannot be read is a request without an
 * answer and never an admitted one, and the audit read -- which no test called at all until now -- sends the
 * request the module always sent, maps its refusals with the status it received, and classifies a server it
 * never reached.
 */

const encoder = new TextEncoder();

/**
 * One answer whose body is the exact bytes on the wire, plus the record of what the module read: the buffer the
 * transport was handed, and whether it asked the reply for text instead.
 */
function byteReply(body: Uint8Array<ArrayBuffer>, status = 200) {
  const reply = new Response(body, { status,
    headers: { 'Content-Type': 'application/json' } });
  const original = reply.arrayBuffer.bind(reply);
  const read: { bytes?: Uint8Array } = {};
  const arrayBuffer = vi.spyOn(reply, 'arrayBuffer').mockImplementation(async () => {
    const buffer = await original();
    read.bytes = new Uint8Array(buffer.slice(0));
    return buffer;
  });
  const text = vi.spyOn(reply, 'text');
  return { reply, read, arrayBuffer, text };
}

/**
 * A JSON body with `replacement` spliced over one stretch of text -- the only way to state a byte no UTF-8
 * sequence contains without passing it through a string decoder first. The quotes around it survive, so the body
 * is still JSON: what it stops being is text.
 */
function spliced(body: unknown, marker: string, replacement: readonly number[]) {
  const text = JSON.stringify(body);
  const offset = text.indexOf(marker);
  if (offset < 0) throw new Error(`the marker ${marker} is not in the body`);
  const bytes = new Uint8Array([
    ...encoder.encode(text.slice(0, offset)),
    ...replacement,
    ...encoder.encode(text.slice(offset + marker.length)),
  ]);
  return { bytes, loose: new TextDecoder().decode(bytes) };
}

// ---------------------------------------------------------------------------------
// The restitution history: the free-form reason is the one field a loose read would admit
// ---------------------------------------------------------------------------------

const restitutionId = '9007199254740993';
const recordedAt = '2026-01-02T03:04:05.000000001Z';

/** One restitution history the parser admits, with its one free-form reason stated as the argument. */
const restitutionSnapshot = (proposalReason: string) => ({
  request_id: restitutionId,
  lines: [{ variant_id: 1, expected_quantity: '5', effective_dispatch: '5', reconciliation_revision: '0',
    original_credit: '4', workflow_revision: '1', applied_revision: '0', count_generation: '20',
    count_applied_revision: '3', effective_credit: '4', applied_retained_quantity: '0',
    proposals: [{ revision: '1', operation_key: 'restitution_key_001', initiator_location_id: 1,
      retained_quantity: '1', retained_at_origin: true, base_revision: '0', count_generation: '20',
      count_applied_revision: '3', base_dispatch: '5', base_credit: '4', base_restitution: '0',
      reason: proposalReason, recorded_at: recordedAt, state: 'pending', decision: null,
      application: null }] }],
  operations: [{ variant_id: 1, operation_key: 'restitution_key_001', expected_revision: '0',
    retained_quantity: '1', retained_at_origin: true, reason: '\uFFFD', request_id: restitutionId,
    actor_location_id: 1, action: 'propose', revision: '1', source_existing_before: null,
    source_existing_after: null, recorded_at: recordedAt }],
});

const jsonReply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status,
  headers: { 'Content-Type': 'application/json' } });

describe('the restitution history read as bytes', () => {
  it('hands the module the very bytes on the wire, and refuses the answer it cannot decode', async () => {
    // The control first: the same history whose reason is the replacement character, encoded as the UTF-8 text
    // it is, is an answer this parser admits. So the refusal below cannot be the shape of the body.
    await expect(createTransferAPI(vi.fn().mockResolvedValue(jsonReply(restitutionSnapshot('\uFFFD'))))
      .restitutions(restitutionId)).resolves.toMatchObject({ request_id: BigInt(restitutionId) });

    const wireBytes = spliced(restitutionSnapshot('WIRE_REASON'), 'WIRE_REASON', [0xff]);
    const reply = byteReply(wireBytes.bytes);
    const fetch = vi.fn().mockResolvedValue(reply.reply);
    await expect(createTransferAPI(fetch).restitutions(restitutionId)).rejects.toMatchObject({
      name: 'RestitutionAPIError', code: 'invalid_response', status: 200 });
    expect(fetch).toHaveBeenCalledTimes(1);
    // The decoder was the module's, over the bytes the transport was given: byte for byte the wire.
    expect(reply.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(reply.text).not.toHaveBeenCalled();
    expect([...(reply.read.bytes ?? [])]).toEqual([...wireBytes.bytes]);
    expect([...(reply.read.bytes ?? [])]).toContain(0xff);
    // A loose read would have handed the parser the replacement character and an answer it admits: the very
    // answer the control above resolved with. The module refuses it instead.
    expect(JSON.parse(wireBytes.loose).lines[0].proposals[0].reason).toBe('\uFFFD');
  });

  it.each([
    ['a TypeError', () => new TypeError('terminated'), 'network'],
    ['an AbortError', () => new DOMException('body read aborted', 'AbortError'), 'aborted'],
  ] as const)('classifies a byte answer it could not read, %s, as %s with no status',
    async (_reason, failure, code) => {
      const reply = { status: 200, headers: new Headers({ 'Content-Type': 'application/json' }),
        arrayBuffer: async () => { throw failure(); } } as unknown as Response;
      await expect(createTransferAPI(vi.fn().mockResolvedValue(reply)).restitutions(restitutionId))
        .rejects.toMatchObject({ name: 'RestitutionAPIError', code, status: null });
    });
});

// ---------------------------------------------------------------------------------
// The unified reconciliation answer: it is never decoded loosely either
// ---------------------------------------------------------------------------------

describe('the unified reconciliation answer read as bytes', () => {
  it('refuses an answer that is not UTF-8 instead of decoding it loosely', async () => {
    const f = unifiedFixture();
    // The control: the same body, byte for byte as text, is an answer this module admits.
    await expect(createUnifiedReconciliationAPI(vi.fn().mockResolvedValue(jsonReply(f.raw)))
      .read(f.record)).resolves.toMatchObject({ request_id: BigInt(f.record.id) });

    const wireBytes = spliced(f.raw, 'luson.transfer-reconciliation/v2', [0xff]);
    const reply = byteReply(wireBytes.bytes);
    await expect(createUnifiedReconciliationAPI(vi.fn().mockResolvedValue(reply.reply)).read(f.record))
      .rejects.toMatchObject({ name: 'UnifiedReconciliationAPIError', code: 'invalid_response',
        status: 200 });
    // The bytes reached the module as they were written; the body is JSON once decoded loosely.
    expect(reply.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(reply.text).not.toHaveBeenCalled();
    expect([...(reply.read.bytes ?? [])]).toEqual([...wireBytes.bytes]);
    // The invalid byte is still there, and a loose read would have shown the replacement character instead.
    expect([...(reply.read.bytes ?? [])]).toContain(0xff);
    expect(wireBytes.loose).toContain('\uFFFD');
    expect(() => JSON.parse(wireBytes.loose)).not.toThrow();
  });

  it.each([
    ['a TypeError', () => new TypeError('terminated'), 'network'],
    ['an AbortError', () => new DOMException('body read aborted', 'AbortError'), 'aborted'],
  ] as const)('classifies a byte answer it could not read, %s, as %s with no status',
    async (_reason, failure, code) => {
      const f = unifiedFixture();
      const reply = { status: 200, headers: new Headers({ 'Content-Type': 'application/json' }),
        arrayBuffer: async () => { throw failure(); } } as unknown as Response;
      await expect(createUnifiedReconciliationAPI(vi.fn().mockResolvedValue(reply)).read(f.record))
        .rejects.toMatchObject({ name: 'UnifiedReconciliationAPIError', code, status: null });
    });
});

// ---------------------------------------------------------------------------------
// The warehouse audit read: the one transport no test called at all until here
// ---------------------------------------------------------------------------------

const auditQuery = (overrides: Partial<WarehouseTransferQuery> = {}): WarehouseTransferQuery => ({
  status: 'all', origin: 'all', destination: 'all', created_from: null, created_until: null,
  dispatched_from: null, dispatched_until: null, page: 1, page_size: 25, ...overrides,
});
const auditPath = warehouseTransfersPath(auditQuery());

/** One answer of `GET /api/warehouse/transfers` the audit admits: an empty page of the page it asked for. */
const auditAnswer = () => ({ page: 1, page_size: 25, status: 'all', total_count: '0', records: [] });
const auditReply = (body: unknown = auditAnswer(), status = 200,
  type = 'application/json') => new Response(JSON.stringify(body), { status,
    headers: { 'Content-Type': type } });

describe('the warehouse audit read', () => {
  it('sends the read it always sent, with no header bag at all', async () => {
    const signal = new AbortController().signal;
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(auditReply());
    await expect(createWarehouseTransfersAPI(fetch).read(auditPath, signal))
      .resolves.toMatchObject({ page: 1, page_size: 25, status: 'all', total_count: '0' });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(auditPath,
      { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
    // A read that states no bag states no header set: this module has never sent one.
    expect(fetch.mock.calls[0][1]).not.toHaveProperty('headers');
  });

  it.each([
    [404, '{"error":"not_found"}', 'not_found', 404],
    [500, '{"error":"service_unavailable"}', 'invalid_response', 500],
  ] as const)('maps %s to %s with the status it answered', async (status, body, code, reported) => {
    const reply = new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
    await expect(createWarehouseTransfersAPI(vi.fn().mockResolvedValue(reply)).read(auditPath))
      .rejects.toMatchObject({ name: 'WarehouseTransferAPIError', code, status: reported });
  });

  it('refuses a proxy page that answers 200 with HTML', async () => {
    const reply = new Response('<html>no</html>', { headers: { 'Content-Type': 'text/html' } });
    await expect(createWarehouseTransfersAPI(vi.fn().mockResolvedValue(reply)).read(auditPath))
      .rejects.toMatchObject({ name: 'WarehouseTransferAPIError', code: 'invalid_response',
        status: 200 });
  });

  it('classifies a server it never reached as the network it is', async () => {
    await expect(createWarehouseTransfersAPI(vi.fn().mockRejectedValue(new TypeError('fetch failed')))
      .read(auditPath)).rejects.toMatchObject({ name: 'WarehouseTransferAPIError', code: 'network',
        status: null });
  });

  it('classifies an interruption as aborted, and a failure under an aborted signal as one too', async () => {
    await expect(createWarehouseTransfersAPI(
      vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError'))).read(auditPath))
      .rejects.toMatchObject({ name: 'WarehouseTransferAPIError', code: 'aborted', status: null });
    // A browser reports the same interruption as a TypeError in the runtime that already aborted the read.
    const controller = new AbortController();
    controller.abort();
    await expect(createWarehouseTransfersAPI(vi.fn().mockRejectedValue(new TypeError('fetch failed')))
      .read(auditPath, controller.signal))
      .rejects.toMatchObject({ name: 'WarehouseTransferAPIError', code: 'aborted', status: null });
  });

  it('classifies a body it could not read as a request without an answer', async () => {
    const unreadable = { status: 200, headers: new Headers({ 'Content-Type': 'application/json' }),
      text: async () => { throw new TypeError('terminated'); } } as unknown as Response;
    await expect(createWarehouseTransfersAPI(vi.fn().mockResolvedValue(unreadable)).read(auditPath))
      .rejects.toMatchObject({ name: 'WarehouseTransferAPIError', code: 'network', status: null });
  });
});
