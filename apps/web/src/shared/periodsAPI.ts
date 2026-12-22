/**
 * Transport of the branch's searchable, paginated period list (`GET /api/metrics/periods`). It is a
 * read-only GET with the same session authorization as `GET /api/metrics` and no CSRF token, and every
 * answer is admitted only when it is JSON of exactly the six published keys: the accepted search, the
 * fixed 12-row page contract, the filtered total, the fixed anchors in their frozen order and one page
 * of closed settlements. The period entries are judged by the same strict parser the metrics contract
 * uses, so the selector can never show a period no server of this contract wrote.
 */
import { createHttp } from './http';
import {
  metricsErrorMessages, metricsInvalidResponseMessage, metricsWire, parseMetricsError,
  type MetricsErrorCode, type MetricsPeriod,
} from './metricsAPI';

/** One page of the period list read: the server fixes the page size at twelve closed rendiciones. */
export const PERIODS_PAGE_SIZE = 12;
/** The longest search the route admits, in Unicode characters after trimming. */
export const periodsMaxSearch = 128;
/** The highest page the route admits. */
export const periodsMaxPage = 1_000_000;

export const periodsInvalidResponseMessage = metricsInvalidResponseMessage;
export const periodsInvalidRequestMessage = 'Consulta de períodos inválida.';
export const periodsUnavailable =
  'No se pudieron leer los períodos de la sucursal. Revisá la conexión e intentá de nuevo.';

/** One admitted refusal per HTTP status, exactly the ones the metrics route publishes. */
export const periodsErrorMessages: Record<MetricsErrorCode, string> = {
  ...metricsErrorMessages,
  network: periodsUnavailable,
};

/** The whole answer of one page of the period list: exactly the six published keys. */
export interface PeriodsAnswer {
  /** The accepted search text, already trimmed by the server. */
  readonly search: string;
  /** The page this answer states. */
  readonly page: number;
  /** The fixed page size of the route: always twelve. */
  readonly page_size: number;
  /** Every closed settlement that matches the search, not the count of this page. */
  readonly total: number;
  /** The fixed anchors applicable to the branch, never filtered by the search. */
  readonly pinned: readonly MetricsPeriod[];
  /** This page of matching closed settlements, newest cut first. */
  readonly periods: readonly MetricsPeriod[];
}

// ---------------------------------------------------------------------------------
// Strict decoding
// ---------------------------------------------------------------------------------

function invalidResponse(): never { throw new Error(metricsInvalidResponseMessage); }

/** The spaces the server trims around a search: Go's `strings.TrimSpace` set, so the accepted text
 * echoes exactly what the client sent and a BOM is never silently dropped on one side only. */
const searchEdgeSpace = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

function trimSearchSpace(search: string): string {
  return search.replace(searchEdgeSpace, '');
}

function trimmedSearchOf(search: string): string {
  if (typeof search !== 'string' || !search.isWellFormed() || search.includes('\0')) {
    throw new Error(periodsInvalidRequestMessage);
  }
  const trimmed = trimSearchSpace(search);
  if (Array.from(trimmed).length > periodsMaxSearch) throw new Error(periodsInvalidRequestMessage);
  return trimmed;
}

function pageOf(page: number): number {
  if (!Number.isSafeInteger(page) || page < 1 || page > periodsMaxPage) {
    throw new Error(periodsInvalidRequestMessage);
  }
  return page;
}

/** The search the answer echoes: text of the bound, without NUL and already trimmed. */
function searchValue(value: unknown): string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) return invalidResponse();
  if (Array.from(value).length > periodsMaxSearch || trimSearchSpace(value) !== value) {
    return invalidResponse();
  }
  return value;
}

function pageValue(value: unknown): number {
  const page = metricsWire.count(value, periodsMaxPage);
  if (page < 1) return invalidResponse();
  return page;
}

/** The frozen order and membership of the fixed anchors: current, open, pending, all; pending and all
 * are always present, each anchor appears at most once. */
const pinnedRank: ReadonlyMap<MetricsPeriod['kind'], number> = new Map([
  ['current', 0], ['open', 1], ['pending', 2], ['all', 3],
]);

function pinnedValue(value: unknown): readonly MetricsPeriod[] {
  if (!Array.isArray(value)) return invalidResponse();
  const pinned = value.map(raw => metricsWire.period(raw));
  let last = -1;
  let pending = false;
  let all = false;
  for (const period of pinned) {
    const rank = pinnedRank.get(period.kind);
    if (rank === undefined || rank <= last) return invalidResponse();
    last = rank;
    if (period.kind === 'pending') pending = true;
    if (period.kind === 'all') all = true;
  }
  if (!pending || !all) return invalidResponse();
  return Object.freeze(pinned);
}

/** One page of closed settlements: only settlements, newest cut and id first, no duplicates, and never
 * more rows than the filtered total allows. */
function periodsValue(value: unknown, total: number, page: number, pageSize: number):
  readonly MetricsPeriod[] {
  if (!Array.isArray(value) || value.length > pageSize) return invalidResponse();
  const offset = (page - 1) * pageSize;
  if (value.length > 0 && (offset >= total || value.length > total - offset)) return invalidResponse();
  const periods = value.map(raw => metricsWire.period(raw));
  if (page === 1 && total > 0 && periods.length === 0) return invalidResponse();
  const seen = new Set<number>();
  let previousCut = 0;
  let previousID = 0;
  for (const period of periods) {
    if (period.kind !== 'settlement' || period.closing_id === null || period.to === null) {
      return invalidResponse();
    }
    if (seen.has(period.closing_id)) return invalidResponse();
    seen.add(period.closing_id);
    const cut = Date.parse(period.to);
    if (previousID > 0 && (cut > previousCut
      || (cut === previousCut && period.closing_id >= previousID))) {
      return invalidResponse();
    }
    previousCut = cut;
    previousID = period.closing_id;
  }
  return Object.freeze(periods);
}

/**
 * Parses one page of the branch's period list whole. The six keys are exactly the contract's shape;
 * `pinned` carries the fixed anchors in their frozen order and `periods` one page of closed settlements.
 * When the caller states the search and page it asked for, an answer that describes another query is
 * refused: the selector can never show a page of a different search.
 */
export function parsePeriodsAnswer(raw: string, expected?: {
  readonly search?: string;
  readonly page?: number;
}): PeriodsAnswer {
  const record = metricsWire.fields(metricsWire.decode(raw),
    ['search', 'page', 'page_size', 'total', 'pinned', 'periods']);
  const search = searchValue(record.search);
  const page = pageValue(record.page);
  const page_size = pageValue(record.page_size);
  if (page_size !== PERIODS_PAGE_SIZE) return invalidResponse();
  const total = metricsWire.count(record.total, Number.MAX_SAFE_INTEGER);
  const pinned = pinnedValue(record.pinned);
  const periods = periodsValue(record.periods, total, page, page_size);
  if (expected?.search !== undefined && search !== expected.search) return invalidResponse();
  if (expected?.page !== undefined && page !== expected.page) return invalidResponse();
  return Object.freeze({ search, page, page_size, total, pinned, periods });
}

// ---------------------------------------------------------------------------------
// Path and transport
// ---------------------------------------------------------------------------------

/** The request path of one page: the trimmed search as UTF-8 when it filters and the canonical page. */
export function periodsPath(search: string, page: number): string {
  const trimmed = trimmedSearchOf(search);
  const checked = pageOf(page);
  const query = trimmed === ''
    ? `page=${checked}`
    : `search=${encodeURIComponent(trimmed)}&page=${checked}`;
  return `/api/metrics/periods?${query}`;
}

export class PeriodsAPIError extends Error {
  constructor(public readonly code: MetricsErrorCode, public readonly status: number | null) {
    super(code); this.name = 'PeriodsAPIError';
  }
}

export function createPeriodsAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  return {
    /**
     * One page of the branch's period list. The search travels trimmed and the answer must repeat both
     * the search and the page that were asked for, so a stale or foreign page is refused whole.
     */
    async read(search: string, page: number, signal?: AbortSignal): Promise<PeriodsAnswer> {
      let path: string;
      let expectedSearch: string;
      try {
        expectedSearch = trimmedSearchOf(search);
        path = periodsPath(search, page);
        pageOf(page);
      } catch { throw new PeriodsAPIError('invalid_request', null); }
      const outcome = await http.send({ path, signal });
      if (outcome.kind === 'refused') throw new PeriodsAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new PeriodsAPIError(outcome.failure, null);
      const malformed = () => new PeriodsAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: MetricsErrorCode;
        try { code = parseMetricsError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new PeriodsAPIError(code, outcome.status);
      }
      try {
        return parsePeriodsAnswer(outcome.raw, { search: expectedSearch, page });
      } catch { throw malformed(); }
    },
  };
}

export type PeriodsAPI = ReturnType<typeof createPeriodsAPI>;
