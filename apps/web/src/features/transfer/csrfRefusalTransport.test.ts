import { describe, expect, it, vi } from 'vitest';
import { identityOf } from '../../domains/model';
import { createTransferAPI } from './transferAPI';
import { parseTransferRecord, type TransferCreateInput } from '../../domains/transferModel';
import { createUnifiedReconciliationAPI } from './transferUnifiedReconciliationAPI';
import { unifiedFixture } from './transferUnifiedReconciliationFixtures';

/**
 * The six write sites that used to spell the CSRF token shape themselves, pinned so that reading it from
 * `shared/http.ts` cannot change which token each of them refuses.
 *
 * The old spelling was `typeof csrf !== 'string' || !/^[A-Za-z0-9_-]+$/.test(csrf)` (plus a redundant
 * `!csrf` at `create`, which the shape already covers, because the empty string is not one or more
 * characters of that alphabet). The shared predicate is the positive half of the same test. What a caller
 * can observe is only this: which tokens are refused before anything is sent, that a refused site sends
 * nothing at all, and that every other local precondition keeps its own refusal -- these sites throw a
 * plain `Error()` and their module wraps it, so the refusal keeps the same code, status and flags.
 */

const wire = {
  id: '1', reference: 'TR-001', kind: 'request_stock', status: 'pending', created_at: '2026-04-02T00:00:00Z',
  creator_location_id: 2, creator_location_name: 'Sucursal A', origin_location_id: 1, origin_location_name: 'Almacén',
  destination_location_id: 2, destination_location_name: 'Sucursal A', approver_location_id: 1, approver_location_name: 'Almacén',
  items: [{ ...identityOf({ variant_id: 201, kind: 'battery', name: 'Brand · Model', detail: '35.5 Ah · R',
    battery: { brand: 'Brand', model: 'Model', capacity_ah: '35.5', polarity: 'R' }, fields: null }),
    quantity: '2' }],
};
const record = (patch: Record<string, unknown> = {}) => parseTransferRecord(JSON.stringify({ ...wire, ...patch }));
const approved = () => record({ status: 'approved', decision_location_id: 1, decided_at: '2026-04-03T00:00:00.000000001Z' });
const inTransit = () => record({ status: 'in_transit', decision_location_id: 1,
  decided_at: '2026-04-03T00:00:00.000000001Z', dispatch_location_id: 1,
  dispatched_at: '2026-04-03T00:00:00.000000002Z' });
const input = (): TransferCreateInput => ({ kind: 'request_stock', counterparty_location_id: 1,
  retry_key: 'stable_key_000001', items: [{ variant_id: 201, quantity: '2' }] });
const receipt = { items: [{ variant_id: 201, actual_quantity: '2' }] };
const mockFetch = () => vi.fn<typeof fetch>();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status,
  headers: { 'Content-Type': 'application/json' } });

/** The tokens the shape refuses: the four ways a token can be outside the server's alphabet. */
const refusedTokens = ['', 'private token', 'x\r\ny', 'ñ', 'a\u0000'] as const;
/** The tokens a caller can pass that are not strings at all -- the type says `string`; the runtime does not. */
const refusedNonStrings = [null, undefined, 42, {}, ['a'], true] as const;

describe('the transfer writes refuse a token the API cannot send', () => {
  const sites = [
    ['cancel', (api: ReturnType<typeof createTransferAPI>, csrf: string) => api.cancel(approved(), csrf)],
    ['receive', (api: ReturnType<typeof createTransferAPI>, csrf: string) => api.receive(inTransit(), receipt, csrf)],
    ['dispatch', (api: ReturnType<typeof createTransferAPI>, csrf: string) => api.dispatch(approved(), csrf)],
    ['decide', (api: ReturnType<typeof createTransferAPI>, csrf: string) => api.decide(approved(), 'approve', csrf)],
    ['create', (api: ReturnType<typeof createTransferAPI>, csrf: string) => api.create(input(), csrf)],
  ] as const;

  it.each(sites)('%s refuses every token outside the alphabet before anything is sent', async (_site, call) => {
    for (const token of refusedTokens) {
      const fetch = mockFetch();
      await expect(call(createTransferAPI(fetch), token)).rejects.toMatchObject({
        name: 'TransferAPIError', code: 'invalid_request', status: null });
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it.each(sites)('%s refuses a token that is not a string at all', async (_site, call) => {
    for (const token of refusedNonStrings) {
      const fetch = mockFetch();
      await expect(call(createTransferAPI(fetch), token as never)).rejects.toMatchObject({
        name: 'TransferAPIError', code: 'invalid_request', status: null });
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it.each(sites)('%s still sends a token of the server\'s own alphabet', async (_site, call) => {
    const fetch = mockFetch().mockResolvedValue(json({}));
    // The answer is refused as malformed -- what matters is that the token was not: the request left.
    await expect(call(createTransferAPI(fetch), 'memory_csrf-01')).rejects.toBeInstanceOf(Error);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses an empty token at create, where the shape never needed the extra empty check', async () => {
    // `create` read `typeof csrf !== 'string' || !csrf || !/^[A-Za-z0-9_-]+$/`: the middle term is the
    // empty string, which the shape already refuses, so the two spellings refuse the same set.
    const fetch = mockFetch();
    await expect(createTransferAPI(fetch).create(input(), '')).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps each site\'s own local precondition refusing ahead of the token', async () => {
    const fetch = mockFetch();
    const api = createTransferAPI(fetch);
    // A valid token does not rescue a refused record or action: these refusals are not about the token.
    await expect(api.cancel(record({ status: 'rejected', decision_location_id: 1,
      decided_at: '2026-04-03T00:00:00.000000001Z' }), 'memory'))
      .rejects.toMatchObject({ code: 'invalid_request' });
    await expect(api.receive(record(), receipt, 'memory')).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(api.dispatch(record(), 'memory')).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(api.decide(approved(), 'other' as never, 'memory')).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the unified reconciliation write refuses the same tokens', () => {
  const payload = { variant_id: 1, operation_key: 'unified-proposal-0001', expected_revision: '0',
    dispatch_quantity: '4', arrival_quantity: '3', retained_quantity: '1', retained_at_origin: true,
    reason: 'verified' };

  it.each([...refusedTokens, ...refusedNonStrings] as unknown[])('refuses %s before anything is sent', async token => {
    const fetch = mockFetch();
    await expect(createUnifiedReconciliationAPI(fetch).propose(unifiedFixture().record, 1, payload, token as never))
      .rejects.toMatchObject({ name: 'UnifiedReconciliationAPIError', code: 'invalid_request', status: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('still sends a token of the server\'s own alphabet', async () => {
    const fetch = mockFetch().mockResolvedValue(json({}));
    await expect(createUnifiedReconciliationAPI(fetch).propose(unifiedFixture().record, 1, payload, 'a-b_C9'))
      .rejects.toMatchObject({ code: 'invalid_response' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('X-CSRF-Token')).toBe('a-b_C9');
  });

  it('keeps the action and context refusals ahead of the token', async () => {
    const fetch = mockFetch();
    await expect(createUnifiedReconciliationAPI(fetch).propose(unifiedFixture().record, 3, payload, 'memory'))
      .rejects.toMatchObject({ code: 'invalid_request', uncertainReconciliation: false });
    expect(fetch).not.toHaveBeenCalled();
  });
});
