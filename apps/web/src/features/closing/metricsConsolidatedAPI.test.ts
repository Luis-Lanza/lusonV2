import { describe, expect, it, vi } from 'vitest';
import {
  consolidatedMetricsPath, consolidatedMetricsRangePath, consolidatedProblem,
  createConsolidatedMetricsAPI, parseConsolidatedMetrics,
} from './metricsConsolidatedAPI';
import { metricsInvalidResponseMessage } from '../../shared/metricsAPI';

const json = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'Content-Type': type } });

// One period of one branch, as the branch's own read publishes it: the administrator's consolidated row
// carries that very answer, so the row adds a branch and a state and no arithmetic of its own (S4, S10).
const closedPeriod = { kind: 'settlement', closing_id: 4, from: '2026-10-20T12:00:00Z',
  to: '2026-11-01T12:00:00Z', label: 'Rendición #4' };
const rangePeriod = { kind: 'range', closing_id: null, from: '2026-11-12T00:00:00Z',
  to: '2026-11-13T00:00:00Z', label: 'Del 12/11/2026 al 13/11/2026' };
const sales = { total: '1000.00', batteries: '800.00', cash: '1000.00',
  transfer: '0.00', cheque: '0.00', commission: '36.00', sales: 2, units: 3 };
const cash = { opening: '0.00', sales: '1000.00', expenses: '0.00', expected: '1000.00',
  counted: '1000.00', difference: '0.00' };
// No non-closing fund movements in this fixture: its published expectation still equals opening −
// purchases (500 − 200 = 300). Under S9 the server publishes the expectation including those movements.
const fund = { opening: '500.00', purchases: '200.00', expected: '300.00', counted: null,
  difference: null, replacement: '300.00' };
const materials = { used_units: 3, used_delivered_units: 3, scrap_milli: 1500,
  scrap_delivered_milli: 1500,
  materials: [{ material_id: 1, material: 'Cobre', bought_milli: 1500, delivered_milli: 1500 }] };
const stock = { units: 12 };
const topModels = [{ catalog_entry_id: 1, brand: 'Willard', model: 'UB 12-75', capacity_ah: '75',
  units: 3, money: '800.00' }];
const today = { since: '2026-11-01T12:00:00Z', opening: '0.00', sales: '1000.00', expenses: '0.00',
  effective: '0.00', expected: '1000.00', rate: '4.50', sold: '1000.00',
  commission_base: '800.00', commission: '36.00', movements: [] };
const fundToday = { since: '2026-11-01T12:00:00Z', opening: '0.00', purchases: '200.00',
  effective: '-200.00', balance: '-200.00', documents: 1, used_units: 3, scrap_milli: 1500 };

/** The last settlement a branch signed, as that branch's own read publishes it. */
const settlementAnswer = () => ({ period: closedPeriod,
  source: 'settlement', sales, cash, fund, materials, top_models: topModels, stock, today,
  fund_today: fundToday });
/** The administrator's calendar window: one period, its own origin and no acta at all (S5b, S9). */
const rangeAnswer = () => ({ period: rangePeriod, source: 'range',
  sales: { ...sales, commission: '0.00' }, cash: null, fund: null, materials: null,
  top_models: topModels, stock, today, fund_today: fundToday });

const row = (overrides: Record<string, unknown> = {}) => ({ branch_location_id: 2,
  branch_name: 'Sucursal A', state: 'metrics', closing_id: 4, metrics: settlementAnswer(),
  ...overrides });
const body = (rows: unknown[]) => JSON.stringify(rows);
const noClosing = (id: number) => ({ branch_location_id: id, branch_name: `Sucursal ${id}`,
  state: 'no_closing', closing_id: null, metrics: null });

describe('the consolidated read of every branch', () => {
  it('admits one row per branch and keeps each row the answer the branch itself publishes', () => {
    const second = { ...closedPeriod, closing_id: 7 };
    const rows = parseConsolidatedMetrics(body([row(), { ...row(), branch_location_id: 3,
      branch_name: 'Sucursal B', closing_id: 7,
      metrics: { ...settlementAnswer(), period: second } }]));
    expect(rows).toHaveLength(2);
    expect(rows.map(entry => [entry.branch_location_id, entry.branch_name, entry.state,
      entry.closing_id]))
      .toEqual([[2, 'Sucursal A', 'metrics', 4], [3, 'Sucursal B', 'metrics', 7]]);
    // The numbers of the row are the branch's own answer, decoded by the one parser that contract has.
    expect(rows[0].metrics?.period).toEqual(closedPeriod);
    expect(rows[0].metrics?.sales.total_cents).toBe(100000n);
    expect(rows[0].metrics?.cash?.expected_cents).toBe(100000n);
    expect(rows[0].metrics?.fund?.replacement_cents).toBe(30000n);
    expect(rows[0].metrics?.materials?.scrap_milli).toBe(1500n);
    expect(rows[0].metrics?.stock).toEqual({ units: 12 });
  });

  it('admits a branch that never closed a settlement as that state alone', () => {
    const rows = parseConsolidatedMetrics(body([row(), noClosing(3)]));
    // A branch without a closing publishes no read and no document: a zero would read as a period in
    // which nothing happened, so the state is the whole row (S9).
    expect(rows[1].state).toBe('no_closing');
    expect(rows[1].metrics).toBeNull();
    expect(rows[1].closing_id).toBeNull();
  });

  it('admits the calendar window as a row that names no document', () => {
    const rows = parseConsolidatedMetrics(body([row({ closing_id: null, metrics: rangeAnswer() })]));
    expect(rows[0].closing_id).toBeNull();
    expect(rows[0].metrics?.source).toBe('range');
    expect(rows[0].metrics?.period.kind).toBe('range');
    expect(rows[0].metrics?.cash).toBeNull();
  });

  it('admits an installation with no branch as an empty list', () => {
    // The read enumerates the live branches at read time, so an installation with none answers no
    // rows at all: an empty list is a state of the screen, never a malformed answer (S3, S12).
    expect(parseConsolidatedMetrics(body([]))).toEqual([]);
  });

  it.each([
    ['a body that is not a list', JSON.stringify({ rows: [] })],
    ['a row that grew a field', body([{ ...row(), extra: 1 }])],
    ['a row without its branch name', body([{ branch_location_id: 2, state: 'metrics',
      closing_id: 4, metrics: settlementAnswer() }])],
    ['a duplicated key', '{"branch_location_id":2,"branch_location_id":3,"branch_name":"Sucursal A","state":"no_closing","closing_id":null,"metrics":null}'],
    ['a state this contract never publishes', body([{ ...noClosing(3), state: 'pending' }])],
    ['a branch id of zero', body([{ ...noClosing(3), branch_location_id: 0 }])],
    ['a branch id of the warehouse', body([{ ...noClosing(3), branch_location_id: 1 }])],
    ['a branch id beyond the directory', body([{ ...noClosing(3), branch_location_id: 32768 }])],
    ['a branch id that is not a whole number', body([{ ...noClosing(3), branch_location_id: 2.5 }])],
    ['a branch id published as text', body([{ ...noClosing(3), branch_location_id: '3' }])],
    ['a branch name that says nothing', body([{ ...noClosing(3), branch_name: '' }])],
    ['a branch name with a NUL', body([{ ...noClosing(3), branch_name: 'Sucursal\u0000A' }])],
    ['a branch without a closing that still states a read', body([{ ...noClosing(3),
      metrics: settlementAnswer() }])],
    ['a branch without a closing that still names a document', body([{ ...noClosing(3),
      closing_id: 5 }])],
    ['a branch with metrics and no read', body([{ ...row(), metrics: null }])],
    ['a branch whose closing is another document', body([{ ...row(), closing_id: 9 }])],
    ['a settlement row that names no closing', body([{ ...row(), closing_id: null }])],
    ['a window row that names a closing', body([{ ...row({ metrics: rangeAnswer() }), closing_id: 4 }])],
    ['a read the metrics parser refuses', body([{ ...row(), metrics: { ...settlementAnswer(),
      source: 'range' } }])],
    ['an amount that is not canonical money', body([{ ...row(), metrics: { ...settlementAnswer(),
      sales: { ...sales, total: '1000.0' } } }])],
    ['a read the branch parser refuses whole', body([{ ...row(), metrics: {
      ...settlementAnswer(), extra: 1 } }])],
    ['rows out of the directory order', body([row({ branch_location_id: 3, branch_name: 'Sucursal B' }),
      row()])],
    ['two rows of the same branch', body([row(), row()])],
  ])('refuses %s with the screen refusal', (_reason, raw) => {
    expect(() => parseConsolidatedMetrics(raw)).toThrow(metricsInvalidResponseMessage);
  });
});

describe('the two paths of the consolidated read', () => {
  it('names the last-closing read as the one literal it is', () => {
    expect(consolidatedMetricsPath).toBe('/api/closings/branches/metrics');
  });

  it('states the window of the range read with both of its bounds', () => {
    // The instants travel as they were read: the server parses the raw query, so no separator of an
    // RFC3339 instant is escaped into something it cannot parse.
    expect(consolidatedMetricsRangePath('2026-11-12T00:00:00Z', '2026-11-13T00:00:00Z'))
      .toBe('/api/closings/branches/metrics?from=2026-11-12T00:00:00Z&to=2026-11-13T00:00:00Z');
    expect(consolidatedMetricsRangePath('2026-11-12T00:00:00-04:00', '2026-11-13T00:00:00-04:00'))
      .toBe('/api/closings/branches/metrics?from=2026-11-12T00:00:00-04:00&to=2026-11-13T00:00:00-04:00');
  });

  it.each([
    ['an empty bound', '', '2026-11-13T00:00:00Z'],
    ['a day without an instant', '2026-11-12', '2026-11-13T00:00:00Z'],
    ['an instant without an offset', '2026-11-12T00:00:00', '2026-11-13T00:00:00Z'],
    ['a day the calendar does not have', '2026-02-30T00:00:00Z', '2026-03-02T00:00:00Z'],
    ['a window with no width', '2026-11-12T00:00:00Z', '2026-11-12T00:00:00Z'],
    ['a window that ends before it starts', '2026-11-13T00:00:00Z', '2026-11-12T00:00:00Z'],
    ['a bound that carries another parameter', '2026-11-12T00:00:00Z&to=2026-11-13T00:00:00Z',
      '2026-11-13T00:00:00Z'],
  ])('refuses %s instead of composing a request', (_reason, from, to) => {
    expect(() => consolidatedMetricsRangePath(from, to)).toThrow('Consulta de métricas inválida.');
  });
});

describe('the consolidated read over the wire', () => {
  function harness(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return reply(String(input), init);
    });
    return { fetcher, calls, api: createConsolidatedMetricsAPI(fetcher) };
  }

  const codeOf = async (promise: Promise<unknown>): Promise<string> => {
    try { await promise; } catch (failure) {
      if (failure instanceof Error && 'code' in failure) return String(failure.code);
      return 'unexpected: ' + String(failure);
    }
    return 'resolved';
  };

  it('reads the last closing of every branch with one passive GET', async () => {
    const h = harness(() => json(body([row(), noClosing(3)])));
    const rows = await h.api.lastClosing();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe(consolidatedMetricsPath);
    // A read is a read: the screen never writes, and the answer is never cached by the browser.
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    expect(h.calls[0].init).not.toHaveProperty('body');
    expect(rows.map(entry => entry.state)).toEqual(['metrics', 'no_closing']);
  });

  it('reads the window the caller named with its two bounds in the query', async () => {
    const h = harness(() => json(body([row({ closing_id: null, metrics: rangeAnswer() })])));
    const rows = await h.api.range('2026-11-12T00:00:00Z', '2026-11-13T00:00:00Z');
    expect(h.calls[0].url).toBe(consolidatedMetricsRangePath('2026-11-12T00:00:00Z',
      '2026-11-13T00:00:00Z'));
    expect(rows[0].metrics?.period.from).toBe('2026-11-12T00:00:00Z');
  });

  it('refuses an impossible window without ever asking the server', async () => {
    const h = harness(() => json(body([])));
    expect(await codeOf(h.api.range('2026-11-13T00:00:00Z', '2026-11-12T00:00:00Z')))
      .toBe('invalid_request');
    expect(await codeOf(h.api.range('', ''))).toBe('invalid_request');
    expect(h.calls).toHaveLength(0);
  });

  it.each([
    ['a proxy page answered as HTML', () => json(body([]), 200, 'text/html')],
    ['an answer that is not a list', () => json(JSON.stringify({ rows: [] }))],
    ['a row the contract does not publish', () => json(body([{ ...row(), state: 'open' }]))],
  ])('refuses %s as evidence about the branches', async (_reason, reply) => {
    const h = harness(reply);
    expect(await codeOf(h.api.lastClosing())).toBe('invalid_response');
  });

  it('maps the admitted refusals of the route and refuses every other one', async () => {
    const forbidden = harness(() => json('{"error":"forbidden"}', 403));
    expect(await codeOf(forbidden.api.lastClosing())).toBe('forbidden');
    const invalid = harness(() => json('{"error":"invalid_request"}', 400));
    expect(await codeOf(invalid.api.range('2026-11-12T00:00:00Z', '2026-11-13T00:00:00Z')))
      .toBe('invalid_request');
    // A code this route never admits is not a refusal of the consolidated read.
    const foreign = harness(() => json('{"error":"conflict"}', 409));
    expect(await codeOf(foreign.api.lastClosing())).toBe('invalid_response');
    const down = harness(() => json('{"error":"service_unavailable"}', 503));
    expect(await codeOf(down.api.lastClosing())).toBe('service_unavailable');
  });

  it('names an unreachable server and an interrupted read as what they are', async () => {
    const down = harness(() => { throw new TypeError('fetch failed'); });
    expect(await codeOf(down.api.lastClosing())).toBe('network');
    const aborted = harness(() => { throw new DOMException('aborted', 'AbortError'); });
    const controller = new AbortController();
    controller.abort();
    expect(await codeOf(aborted.api.lastClosing(controller.signal))).toBe('aborted');
  });

  it('states the failures in the words of this screen', () => {
    // The invalid answer is the one message every read of this application shares, and the transport
    // failure is this screen's own: it is not the branch's metrics that could not be read.
    expect(consolidatedProblem('invalid_response')).toBe(metricsInvalidResponseMessage);
    expect(consolidatedProblem('network')).toBe(
      'No se pudieron leer las métricas de las sucursales. Revisá la conexión e intentá de nuevo.');
    expect(consolidatedProblem('forbidden')).toBe('No tenés permiso para ver las métricas de esta sucursal.');
  });
});
