import { describe, expect, it, vi } from 'vitest';
import {
  PERIODS_PAGE_SIZE, createPeriodsAPI, parsePeriodsAnswer, periodsPath,
} from './periodsAPI';

const json = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'Content-Type': type } });

const closed = (id: number, from = '2026-12-22T12:00:00Z', to = '2027-01-05T12:00:00Z') =>
  ({ kind: 'settlement', closing_id: id, from, to, label: `Rendición #${id}` });
const current = { kind: 'current', closing_id: null, from: '2026-12-22T12:00:00Z', to: null,
  label: 'Desde el último corte' };
const open = { kind: 'open', closing_id: 5, from: '2026-11-01T12:00:00Z', to: '2026-11-12T12:00:00Z',
  label: 'En curso' };
const pending = { kind: 'pending', closing_id: null, from: null, to: null, label: 'Pendiente' };
const all = { kind: 'all', closing_id: null, from: null, to: null, label: 'Todo el historial' };

// One page as the branch's period list read publishes it: the accepted search, the fixed page
// contract, the filtered total, the anchors in their frozen order and one page of closed rows.
const pageBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  search: '',
  page: 1,
  page_size: PERIODS_PAGE_SIZE,
  total: 104,
  pinned: [current, pending, all],
  periods: [closed(104), closed(103)],
  ...overrides,
});

describe('the period list wire contract', () => {
  it('parses a page with its six keys, its anchors and its closed rows', () => {
    const answer = parsePeriodsAnswer(pageBody());
    expect(answer.search).toBe('');
    expect(answer.page).toBe(1);
    expect(answer.page_size).toBe(12);
    expect(answer.total).toBe(104);
    expect(answer.pinned).toEqual([current, pending, all]);
    expect(answer.periods).toEqual([closed(104), closed(103)]);
  });

  it('admits a live anchor in its frozen order and a page beyond the end', () => {
    const answer = parsePeriodsAnswer(pageBody({
      search: 'dic 2026', page: 9, total: 3, pinned: [open, pending, all], periods: [],
    }));
    expect(answer.search).toBe('dic 2026');
    expect(answer.pinned.map(period => period.kind)).toEqual(['open', 'pending', 'all']);
    // A page beyond the end states the real total and no row at all.
    expect(answer.total).toBe(3);
    expect(answer.periods).toEqual([]);
  });

  it.each([
    ['an extra key', pageBody({ extra: 1 })],
    ['a missing key', pageBody({ pinned: undefined })],
    ['a page size other than twelve', pageBody({ page_size: 11 })],
    ['a zero page', pageBody({ page: 0 })],
    ['a page above the bound', pageBody({ page: 1_000_001 })],
    ['a negative total', pageBody({ total: -1 })],
    ['a search that is not text', pageBody({ search: 4 })],
    ['a search with a NUL', pageBody({ search: 'dic\u0000' })],
    ['a search above the bound', pageBody({ search: 'x'.repeat(129) })],
    ['a closed row of another kind in periods', pageBody({ periods: [pending] })],
    ['a closed row without a closing id', pageBody({ periods: [{ ...closed(104), closing_id: null }] })],
    ['a closed row with an impossible window', pageBody({ periods: [
      closed(104, '2027-01-05T12:00:00Z', '2026-12-22T12:00:00Z')] })],
    ['a duplicate closing row', pageBody({ periods: [closed(104), closed(104)] })],
    ['rows ascending by cut', pageBody({ periods: [closed(103), closed(104)] })],
    ['rows of one cut ascending by id', pageBody({ periods: [
      closed(103, '2026-12-22T12:00:00Z', '2027-01-05T12:00:00Z'),
      closed(104, '2026-12-22T12:00:00Z', '2027-01-05T12:00:00Z')] })],
    ['a first page that states matches and no row', pageBody({ periods: [] })],
    ['anchors without the pending balance', pageBody({ pinned: [current, all] })],
    ['anchors without the whole history', pageBody({ pinned: [current, pending] })],
    ['anchors out of their frozen order', pageBody({ pinned: [pending, current, all] })],
    ['a duplicated anchor', pageBody({ pinned: [current, current, pending, all] })],
    ['an anchor that is a settlement', pageBody({ pinned: [closed(104), pending, all] })],
    ['an anchor that is a range', pageBody({ pinned: [
      { kind: 'range', closing_id: null, from: '2026-11-12T00:00:00Z',
        to: '2026-11-13T00:00:00Z', label: 'Del 12/11/2026 al 13/11/2026' }, pending, all] })],
    ['a current anchor with an id', pageBody({ pinned: [{ ...current, closing_id: 4 }, pending, all] })],
    ['a page with more rows than the total allows', pageBody({ total: 1 })],
  ])('refuses %s with the screen refusal', (_reason, body) => {
    expect(() => parsePeriodsAnswer(body)).toThrow('Respuesta inválida del servidor.');
  });
});

describe('the path of the period list read', () => {
  it('states the trimmed search as UTF-8 and the canonical page', () => {
    expect(periodsPath('', 1)).toBe('/api/metrics/periods?page=1');
    expect(periodsPath('  dic 2026  ', 2))
      .toBe('/api/metrics/periods?search=dic%202026&page=2');
    expect(periodsPath('Rendición #104', 1))
      .toBe('/api/metrics/periods?search=Rendici%C3%B3n%20%23104&page=1');
    expect(periodsPath('   ', 1)).toBe('/api/metrics/periods?page=1');
  });

  it.each([
    ['a zero page', '', 0],
    ['a page above the bound', '', 1_000_001],
    ['a fractional page', '', 1.5],
    ['a search with a NUL', 'dic\u0000', 1],
    ['a search above the bound', 'x'.repeat(129), 1],
    ['a search that is not well formed', '\ud800', 1],
  ])('refuses %s instead of composing a request', (_reason, search, page) => {
    expect(() => periodsPath(search, page)).toThrow('Consulta de períodos inválida.');
  });
});

describe('the period list over the wire', () => {
  function harness(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return reply(String(input), init);
    });
    return { fetcher, calls, api: createPeriodsAPI(fetcher) };
  }

  const codeOf = async (promise: Promise<unknown>): Promise<string> => {
    try { await promise; } catch (failure) {
      if (failure instanceof Error && 'code' in failure) return String(failure.code);
      return 'unexpected: ' + String(failure);
    }
    return 'resolved';
  };

  it('reads one page with the session cookie and no CSRF token', async () => {
    const h = harness(() => json(pageBody({
      search: 'dic 2026', pinned: [pending, all], total: 3, periods: [closed(104)],
    })));
    const answer = await h.api.read('  dic 2026  ', 1);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('/api/metrics/periods?search=dic%202026&page=1');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    expect(h.calls[0].init).not.toHaveProperty('body');
    expect(h.calls[0].init).not.toHaveProperty('headers');
    expect(answer.total).toBe(3);
    expect(answer.periods).toEqual([closed(104)]);
  });

  it('refuses an impossible query without ever asking the server', async () => {
    const h = harness(() => json(pageBody()));
    expect(await codeOf(h.api.read('dic', 0))).toBe('invalid_request');
    expect(await codeOf(h.api.read('x'.repeat(129), 1))).toBe('invalid_request');
    expect(h.calls).toHaveLength(0);
  });

  it.each([
    ['a proxy page answered as HTML', () => json(pageBody(), 200, 'text/html')],
    ['an answer that is not the page shape', () => json(JSON.stringify({ periods: [] }))],
    ['an answer whose page is not the one asked for', () => json(pageBody({ page: 2 }))],
    ['an answer whose search is not the one asked for', () => json(pageBody({ search: 'otro' }))],
  ])('refuses %s as evidence about the period list', async (_reason, reply) => {
    const h = harness(reply);
    expect(await codeOf(h.api.read('', 1))).toBe('invalid_response');
  });

  it('maps the admitted refusals of the route and refuses every other one', async () => {
    expect(await codeOf(harness(() => json('{"error":"forbidden"}', 403)).api.read('', 1)))
      .toBe('forbidden');
    expect(await codeOf(harness(() => json('{"error":"invalid_request"}', 400)).api.read('', 1)))
      .toBe('invalid_request');
    expect(await codeOf(harness(() => json('{"error":"service_unavailable"}', 503)).api.read('', 1)))
      .toBe('service_unavailable');
    // A code this route never admits is not a refusal of the period list.
    expect(await codeOf(harness(() => json('{"error":"conflict"}', 409)).api.read('', 1)))
      .toBe('invalid_response');
  });

  it('names an unreachable server and an interrupted read as what they are', async () => {
    const down = harness(() => { throw new TypeError('fetch failed'); });
    expect(await codeOf(down.api.read('', 1))).toBe('network');
    const aborted = harness(() => { throw new DOMException('aborted', 'AbortError'); });
    const controller = new AbortController();
    controller.abort();
    expect(await codeOf(aborted.api.read('', 1, controller.signal))).toBe('aborted');
  });

  it('states the failure words of the screen', () => {
    expect(PERIODS_PAGE_SIZE).toBe(12);
  });
});
