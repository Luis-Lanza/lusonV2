import { describe, expect, it, vi } from 'vitest';
import { CatalogThresholdsAPIError, createCatalogThresholdsAPI } from './catalogThresholdsAPI';

const csrf = 'c'.repeat(43);
const json = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'Content-Type': type } });
const pair = (overrides: Record<string, unknown> = {}) => JSON.stringify({ battery_threshold: 3, other_threshold: 3, ...overrides });

function harness(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return reply(String(input), init);
  });
  return { fetcher, calls, api: createCatalogThresholdsAPI(fetcher) };
}
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; } catch (failure) {
    if (failure instanceof CatalogThresholdsAPIError) return failure.code;
    return 'unexpected: ' + String(failure);
  }
  return 'resolved';
};

describe('the low stock thresholds read', () => {
  it('reads the one path of the contract and decodes the pair', async () => {
    const h = harness(() => json(pair({ battery_threshold: 5, other_threshold: 2 })));
    const read = await h.api.read();
    expect(h.calls[0].url).toBe('/api/inventory/thresholds');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(read).toEqual({ battery: 5, other: 2 });
  });

  it.each([
    ['a pair that grew a key', pair({ branch_location_id: 2 })],
    ['a fractional counter', '{"battery_threshold":1.5,"other_threshold":3}'],
    ['a negative counter', '{"battery_threshold":-1,"other_threshold":3}'],
    ['a padded counter', '{"battery_threshold":03,"other_threshold":3}'],
    ['a duplicated key', '{"battery_threshold":3,"battery_threshold":4,"other_threshold":3}'],
    ['a missing counter', '{"battery_threshold":3}'],
    ['a counter as text', '{"battery_threshold":"3","other_threshold":3}'],
  ])('refuses %s as evidence about the pair', async (_name, body) => {
    const h = harness(() => json(body));
    expect(await codeOf(h.api.read())).toBe('invalid_response');
  });

  it('refuses a non-JSON answer and maps the refusals the contract names', async () => {
    const html = harness(() => json(pair(), 200, 'text/html'));
    expect(await codeOf(html.api.read())).toBe('invalid_response');
    for (const [code, status] of [['unauthenticated', 401], ['forbidden', 403], ['service_unavailable', 503]] as const) {
      const refused = harness(() => json(JSON.stringify({ error: code }), status));
      expect(await codeOf(refused.api.read())).toBe(code);
    }
    // A status this contract never answers is not a refusal it can name.
    const offContract = harness(() => json('{"error":"not_found"}', 404));
    expect(await codeOf(offContract.api.read())).toBe('invalid_response');
  });

  it('keeps a transport failure and an aborted read apart', async () => {
    const network = harness(() => { throw new Error('offline'); });
    expect(await codeOf(network.api.read())).toBe('network');
    const aborted = harness(() => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); });
    expect(await codeOf(aborted.api.read())).toBe('aborted');
  });
});

describe('writing the low stock thresholds pair', () => {
  it('sends exactly one PUT with the pair the server expects and answers the stored pair', async () => {
    const h = harness(() => json(pair({ battery_threshold: 5, other_threshold: 2 })));
    const stored = await h.api.save({ battery: 5, other: 2 }, csrf);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('/api/inventory/thresholds');
    expect(h.calls[0].init).toMatchObject({ method: 'PUT', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.calls[0].init.body))).toEqual({ battery_threshold: 5, other_threshold: 2 });
    expect(stored).toEqual({ battery: 5, other: 2 });
  });

  it('never sends a pair the server would refuse or a missing token', async () => {
    const h = harness(() => json(pair()));
    expect(await codeOf(h.api.save({ battery: -1, other: 3 }, csrf))).toBe('invalid_request');
    expect(await codeOf(h.api.save({ battery: 1.5, other: 3 }, csrf))).toBe('invalid_request');
    expect(await codeOf(h.api.save({ battery: Number.NaN, other: 3 }, csrf))).toBe('invalid_request');
    expect(await codeOf(h.api.save({ battery: 2_147_483_648, other: 3 }, csrf))).toBe('invalid_request');
    expect(await codeOf(h.api.save({ battery: 3, other: 3 }, ''))).toBe('invalid_request');
    expect(await codeOf(h.api.save({ battery: 3, other: 3 }, 'not a token'))).toBe('invalid_request');
    expect(h.calls).toHaveLength(0);
  });

  it.each([
    ['invalid_request', 400], ['unauthenticated', 401], ['forbidden', 403], ['service_unavailable', 503],
  ] as const)('reports %s from the server as its own code', async (code, status) => {
    const h = harness(() => json(JSON.stringify({ error: code }), status));
    expect(await codeOf(h.api.save({ battery: 3, other: 3 }, csrf))).toBe(code);
  });

  it('refuses a reply that does not repeat the pair it wrote or is not a 200', async () => {
    const mismatched = harness(() => json(pair({ other_threshold: 9 })));
    expect(await codeOf(mismatched.api.save({ battery: 3, other: 3 }, csrf))).toBe('invalid_response');
    const wrongStatus = harness(() => json(pair(), 201));
    expect(await codeOf(wrongStatus.api.save({ battery: 3, other: 3 }, csrf))).toBe('invalid_response');
    const offContract = harness(() => json(pair({ updated_by_account_id: 1 })));
    expect(await codeOf(offContract.api.save({ battery: 3, other: 3 }, csrf))).toBe('invalid_response');
  });
});
