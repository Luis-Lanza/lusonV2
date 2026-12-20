import { describe, expect, it, vi } from 'vitest';
import {
  closingBranchAwaitsDecision, closingBranchHistoryDefaultPageSize,
  closingBranchHistoryPageSizes, closingBranchHistoryStatusGroups, closingBranchLastActionText,
  closingBranchNoActionMarker, closingBranchWaitingMarker, closingPendingCorrectionMarker,
  type ClosingBranchHistoryRow,
} from './model';
import {
  ClosingAPIError, closingBranchHistoryPath, createClosingAPI, parseClosingBranchHistoryPage,
} from './api';

const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const row = (overrides: Record<string, unknown> = {}): ClosingBranchHistoryRow => ({
  id: 128, branch_location_id: 2, branch_name: 'Sopocachi', status: 'proposed',
  period_start: '2026-11-12T18:00:00Z', cut_at: '2026-12-12T18:30:00Z', closed_at: null,
  pending_correction: false, ...overrides,
} as ClosingBranchHistoryRow);

const counts = (overrides: Record<string, unknown> = {}) => ({
  open: 0, proposed: 1, rejected: 1, closed: 2, correction_pending: 1, ...overrides,
});

const page = (overrides: Record<string, unknown> = {}) => ({
  page: 1, page_size: 25, total_closings: 2, status_counts: counts(),
  closings: [
    row(),
    row({ id: 127, status: 'closed', closed_at: '2026-11-13T18:00:00Z', pending_correction: true }),
  ], ...overrides,
});

function harness(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  });
  return { fetcher, calls, api: createClosingAPI(fetcher) };
}

async function refusalOf(promise: Promise<unknown>): Promise<ClosingAPIError> {
  try { await promise; } catch (error) {
    if (error instanceof ClosingAPIError) return error;
    throw error;
  }
  throw new Error('the call was expected to fail');
}

describe('the branch tray model', () => {
  it('exposes the 25/50/100 page sizes and the six status chips with counts from status_counts', () => {
    expect(closingBranchHistoryDefaultPageSize).toBe(25);
    expect(closingBranchHistoryPageSizes).toEqual([25, 50, 100]);
    const groups = closingBranchHistoryStatusGroups(counts());
    expect(groups.map(group => group.filter)).toEqual([
      'all', 'open', 'proposed', 'rejected', 'closed', 'correction_pending',
    ]);
    expect(groups.map(group => group.count)).toEqual([4, 0, 1, 1, 2, 1]);
    expect(groups.map(group => group.label)).toEqual([
      'Todas', 'Abierta', 'Propuesta a la sucursal', 'Devuelta por la sucursal', 'Cerrada',
      closingPendingCorrectionMarker,
    ]);
    // correction_pending is orthogonal to `closed`: it is counted beside, never added to `Todas`.
    expect(groups[0].count).toBe(4);
    expect(() => closingBranchHistoryStatusGroups(counts({ open: -1 }))).toThrow();
    expect(() => closingBranchHistoryStatusGroups(
      { open: 0, proposed: 0, rejected: 0, closed: 0 } as never)).toThrow();
  });

  it('marks exactly the rows waiting for the branch decision', () => {
    expect(closingBranchWaitingMarker).toBe('Espera tu decisión');
    expect(closingBranchNoActionMarker).toBe('Sin acciones');
    expect(closingBranchAwaitsDecision(row())).toBe(true);
    expect(closingBranchAwaitsDecision(row({
      status: 'closed', closed_at: '2026-11-13T18:00:00Z', pending_correction: true })))
      .toBe(true);
    expect(closingBranchAwaitsDecision(row({
      status: 'closed', closed_at: '2026-11-13T18:00:00Z', pending_correction: false })))
      .toBe(false);
    expect(closingBranchAwaitsDecision(row({
      status: 'open', closed_at: null, pending_correction: false }))).toBe(false);
    expect(closingBranchAwaitsDecision(row({
      status: 'rejected', closed_at: null, pending_correction: false }))).toBe(false);
  });

  it('writes the last action from the closure when there is one, otherwise from the cut', () => {
    expect(closingBranchLastActionText(row({ cut_at: '2026-12-12T18:30:00Z' })))
      .toBe('12 dic · 14:30');
    expect(closingBranchLastActionText(row({
      status: 'closed', closed_at: '2026-11-13T18:00:00Z' }))).toBe('13 nov · 14:00');
    expect(closingBranchLastActionText({ closed_at: null, cut_at: 'not a date' }))
      .toBe('Fecha no disponible');
  });
});

describe('the branch history path', () => {
  it('builds the canonical branch-scoped query with optional status and encoded search', () => {
    expect(closingBranchHistoryPath(2, 1, 25))
      .toBe('/api/closings/branch-history?branch_location_id=2&page=1&page_size=25');
    expect(closingBranchHistoryPath(2, 2, 50, 'closed'))
      .toBe('/api/closings/branch-history?branch_location_id=2&page=2&page_size=50&status=closed');
    expect(closingBranchHistoryPath(2, 1, 100, 'correction_pending'))
      .toBe('/api/closings/branch-history?branch_location_id=2&page=1&page_size=100&status=correction_pending');
    expect(closingBranchHistoryPath(2, 1, 25, undefined, '12 dic 2026'))
      .toBe('/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&search=12%20dic%202026');
    expect(closingBranchHistoryPath(2, 3, 25, 'proposed', 'Sopocachi'))
      .toBe('/api/closings/branch-history?branch_location_id=2&page=3&page_size=25&status=proposed&search=Sopocachi');
    // An empty search is the same as no search at all.
    expect(closingBranchHistoryPath(2, 1, 25, undefined, ''))
      .toBe('/api/closings/branch-history?branch_location_id=2&page=1&page_size=25');
  });

  it('refuses a branch, page, size, status or search outside the contract', () => {
    for (const [branch, pageNumber, size] of [
      [1, 1, 25], [32768, 1, 25], [2, 0, 25], [2, 1_000_001, 25],
      [2, 1, 10], [2, 1, 20], [2, 1, 51], [2, 1, 25.5],
    ] as const) {
      expect(() => closingBranchHistoryPath(branch, pageNumber, size)).toThrow();
    }
    expect(() => closingBranchHistoryPath(2, 1, 25, 'settled' as never)).toThrow();
    expect(() => closingBranchHistoryPath(2, 1, 25, undefined, ' con espacio ')).toThrow();
    expect(() => closingBranchHistoryPath(2, 1, 25, undefined, 'a'.repeat(129))).toThrow();
    expect(() => closingBranchHistoryPath(2, 1, 25, undefined, 'mal\0texto')).toThrow();
  });
});

describe('the branch history response', () => {
  it('reads the rows, the filtered total and every status count', () => {
    const parsed = parseClosingBranchHistoryPage(JSON.stringify(page()));
    expect(parsed.page).toBe(1);
    expect(parsed.page_size).toBe(25);
    expect(parsed.total_closings).toBe(2);
    expect(parsed.status_counts).toEqual(counts());
    expect(parsed.closings).toEqual([
      row(),
      row({ id: 127, status: 'closed', closed_at: '2026-11-13T18:00:00Z',
        pending_correction: true }),
    ]);
    expect(parseClosingBranchHistoryPage(JSON.stringify(page({ page: 3, closings: [] }))).closings)
      .toEqual([]);
  });

  it('refuses malformed rows, counts, keys, markers and order', () => {
    const refuses = (body: unknown) => expect(() =>
      parseClosingBranchHistoryPage(JSON.stringify(body))).toThrow();
    refuses(page({ extra: 1 }));
    refuses(page({ page_size: 10 }));
    refuses(page({ page: 0 }));
    refuses(page({ total_closings: -1 }));
    refuses(page({ total_closings: 1 }));
    refuses(page({ status_counts: { ...counts(), extra: 0 } }));
    refuses(page({ status_counts: { open: 0, proposed: 0, rejected: 0, closed: 0 } }));
    refuses(page({ status_counts: counts({ closed: -1 }) }));
    refuses(page({ status_counts: counts({ correction_pending: '1' }) }));
    const missing = { ...row() } as Record<string, unknown>;
    delete missing.pending_correction;
    refuses(page({ total_closings: 1, closings: [missing] }));
    refuses(page({ total_closings: 1, closings: [row({ branch_name: '' })] }));
    refuses(page({ total_closings: 1, closings: [row({ status: 'settled' })] }));
    refuses(page({ total_closings: 1, closings: [row({ pending_correction: 'false' })] }));
    refuses(page({ total_closings: 1, closings: [row({
      status: 'proposed', pending_correction: true })] }));
    refuses(page({ total_closings: 1, closings: [row({
      status: 'closed', closed_at: null })] }));
    refuses(page({ total_closings: 1, closings: [row({
      status: 'proposed', closed_at: '2026-12-13T00:00:00Z' })] }));
    refuses(page({ total_closings: 1, closings: [row({ cut_at: '2026-11-12T17:59:59Z' })] }));
    // Rows are newest cut first and never repeat or reorder a tie by id.
    refuses(page({ total_closings: 2, closings: [
      row({ id: 1, status: 'closed', closed_at: '2026-11-13T18:00:00Z' }),
      row({ id: 2, cut_at: '2026-12-12T18:30:00Z' }),
    ] }));
    refuses(page({ total_closings: 2, closings: [
      row({ id: 1 }), row({ id: 2 }),
    ] }));
  });

  it('reads one branch-history page with the requested branch, page, status and search', async () => {
    const h = harness(() => json(page()));
    const parsed = await h.api.branchHistory(2, 1, 25, 'closed', 'Sopocachi');
    expect(parsed.closings.map(entry => entry.id)).toEqual([128, 127]);
    expect(h.calls[0].url).toBe('/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&status=closed&search=Sopocachi');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    expect(new Headers(h.calls[0].init.headers).has('X-CSRF-Token')).toBe(false);
  });

  it('refuses an invalid query, a wrong answer page or a malformed response', async () => {
    const h = harness(() => json(page()));
    expect((await refusalOf(h.api.branchHistory(1, 1, 25))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.branchHistory(2, 1, 10))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.branchHistory(2, 1, 25, 'settled' as never))).code)
      .toBe('invalid_request');
    const wrongPage = harness(() => json(page({ page: 2 })));
    expect((await refusalOf(wrongPage.api.branchHistory(2, 1, 25))).code)
      .toBe('invalid_response');
    const wrongBranch = harness(() => json(page({
      total_closings: 1, closings: [row({ branch_location_id: 3 })] })));
    expect((await refusalOf(wrongBranch.api.branchHistory(2, 1, 25))).code)
      .toBe('invalid_response');
    const malformed = harness(() => json('{"page":1}'));
    expect((await refusalOf(malformed.api.branchHistory(2, 1, 25))).code)
      .toBe('invalid_response');
    const forbidden = harness(() => json({ error: 'forbidden' }, 403));
    expect((await refusalOf(forbidden.api.branchHistory(2, 1, 25))).code).toBe('forbidden');
    expect((await refusalOf(forbidden.api.branchHistory(2, 1, 25))).status).toBe(403);
  });
});
