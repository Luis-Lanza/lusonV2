import {
  canonicalStockAdjustmentInput, canonicalStockAdjustmentReversalInput, matchesStockAdjustmentInput,
  matchesStockAdjustmentReversal, parseStockAdjustmentApplyError, parseStockAdjustmentCatalog,
  parseStockAdjustmentCatalogError, parseStockAdjustmentDetail, parseStockAdjustmentDetailError,
  parseStockAdjustmentHistory, parseStockAdjustmentHistoryError, parseStockAdjustmentRecord, parseStockAdjustmentReversalError, parseStockAdjustmentReversalRecord,
  stockAdjustmentBelongsToLocation, stockAdjustmentCatalogPageSize, stockAdjustmentCatalogPath, stockAdjustmentDetailPath,
  stockAdjustmentHistoryPath, stockAdjustmentReversible,
  stockAdjustmentReversalPath, validStockAdjustmentHistoryQuery, validStockAdjustmentLocation,
  type StockAdjustmentCatalogPage, type StockAdjustmentDetail, type StockAdjustmentErrorCode,
  type StockAdjustmentInput, type StockAdjustmentPage, type StockAdjustmentRecord,
  type StockAdjustmentReversalInput, type StockAdjustmentSummary,
} from './stockAdjustmentModel';
import type { Kind } from '../../domains/model';
import { createHttp, csrfTokenIsValid } from '../../shared/http';

export class StockAdjustmentAPIError extends Error {
  constructor(public readonly code: StockAdjustmentErrorCode, public readonly status: number | null) {
    super(code); this.name = 'StockAdjustmentAPIError';
  }
}
export interface StockAdjustmentApplyResult { readonly record: StockAdjustmentRecord; readonly replayed: boolean }
export interface StockAdjustmentReversalResult { readonly record: StockAdjustmentRecord; readonly replayed: boolean }

/**
 * One transport per section, of the location the session counts for (S36): the document
 * belongs to that location and the server never publishes another one for this session, so
 * a reply from anywhere else is not evidence. The location is never sent — the body of
 * every write is the key, the motive and the counted lines, and nothing else.
 */
export function createStockAdjustmentAPI(locationID: number, fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  return {
    async create(input: StockAdjustmentInput, csrf: string, signal?: AbortSignal): Promise<StockAdjustmentApplyResult> {
      // Capture the exact payload and the token before any await: callers cannot
      // reclassify an in-flight write by mutating their draft object.
      let body: string;
      let sent: StockAdjustmentInput;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        if (!validStockAdjustmentLocation(locationID)) throw new Error('Missing session location');
        sent = canonicalStockAdjustmentInput(input);
        body = JSON.stringify(sent);
      } catch { throw new StockAdjustmentAPIError('invalid_request', null); }
      const outcome = await http.send({ path: '/api/stock-adjustments', method: 'POST', body, csrf, signal });
      if (outcome.kind === 'refused') throw new StockAdjustmentAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockAdjustmentAPIError(outcome.failure, null);
      const malformed = () => new StockAdjustmentAPIError('invalid_response', outcome.status);
      // Never interpret a proxy page or a non-JSON body as evidence of a document.
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200 && outcome.status !== 201) {
        let code: StockAdjustmentErrorCode;
        try { code = parseStockAdjustmentApplyError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockAdjustmentAPIError(code, outcome.status);
      }
      let record: StockAdjustmentRecord;
      try { record = parseStockAdjustmentRecord(outcome.raw); } catch { throw malformed(); }
      // The reply must repeat the exact counted document this client sent, in its location.
      if (!matchesStockAdjustmentInput(sent, record, locationID)) throw malformed();
      return { record, replayed: outcome.status === 200 };
    },

    async reverse(row: StockAdjustmentSummary, input: StockAdjustmentReversalInput, csrf: string,
      signal?: AbortSignal): Promise<StockAdjustmentReversalResult> {
      // The payload, the frozen path and the token are captured before any await,
      // so an in-flight counter-entry cannot be reclassified by the caller.
      let body: string;
      let sent: StockAdjustmentReversalInput;
      let path: string;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        if (!validStockAdjustmentLocation(locationID)) throw new Error('Missing session location');
        if (!stockAdjustmentReversible(row)) throw new Error('Not reversible');
        path = stockAdjustmentReversalPath(row.id);
        sent = canonicalStockAdjustmentReversalInput(input);
        body = JSON.stringify(sent);
      } catch { throw new StockAdjustmentAPIError('invalid_request', null); }
      const outcome = await http.send({ path, method: 'POST', body, csrf, signal });
      if (outcome.kind === 'refused') throw new StockAdjustmentAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockAdjustmentAPIError(outcome.failure, null);
      const malformed = () => new StockAdjustmentAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200 && outcome.status !== 201) {
        let code: StockAdjustmentErrorCode;
        try { code = parseStockAdjustmentReversalError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockAdjustmentAPIError(code, outcome.status);
      }
      let record: StockAdjustmentRecord;
      try { record = parseStockAdjustmentReversalRecord(outcome.raw); } catch { throw malformed(); }
      // The counter-entry must mirror the listed document and repeat this motive, in its location.
      if (record.reason !== sent.reason) throw malformed();
      if (!matchesStockAdjustmentReversal(row, record, locationID)) throw malformed();
      return { record, replayed: outcome.status === 200 };
    },

    async history(page: number, pageSize: number, signal?: AbortSignal): Promise<StockAdjustmentPage> {
      // The page and size are the frozen read contract: a bad one never leaves here.
      if (!validStockAdjustmentHistoryQuery(page, pageSize)) throw new StockAdjustmentAPIError('invalid_request', null);
      const outcome = await http.send({ path: stockAdjustmentHistoryPath(page, pageSize), signal });
      if (outcome.kind === 'refused') throw new StockAdjustmentAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockAdjustmentAPIError(outcome.failure, null);
      const malformed = () => new StockAdjustmentAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: StockAdjustmentErrorCode;
        try { code = parseStockAdjustmentHistoryError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockAdjustmentAPIError(code, outcome.status);
      }
      let result: StockAdjustmentPage;
      try { result = parseStockAdjustmentHistory(outcome.raw); } catch { throw malformed(); }
      // A page that does not answer the exact query is not evidence about it.
      if (result.page !== page || result.page_size !== pageSize) throw malformed();
      return result;
    },

    async detail(id: number, signal?: AbortSignal): Promise<StockAdjustmentDetail> {
      // The path is the frozen detail contract: a non-canonical id never leaves here.
      let path: string;
      try {
        if (!validStockAdjustmentLocation(locationID)) throw new Error('Missing session location');
        path = stockAdjustmentDetailPath(id);
      } catch { throw new StockAdjustmentAPIError('invalid_request', null); }
      const outcome = await http.send({ path, signal });
      if (outcome.kind === 'refused') throw new StockAdjustmentAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockAdjustmentAPIError(outcome.failure, null);
      const malformed = () => new StockAdjustmentAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: StockAdjustmentErrorCode;
        try { code = parseStockAdjustmentDetailError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockAdjustmentAPIError(code, outcome.status);
      }
      let detail: StockAdjustmentDetail;
      try { detail = parseStockAdjustmentDetail(outcome.raw); } catch { throw malformed(); }
      // A reply for another document, or for another location, is never evidence about the row that asked.
      if (detail.id !== id || !stockAdjustmentBelongsToLocation(detail, locationID)) throw malformed();
      return detail;
    },

    async catalog(search: string, kind: Kind, pageNumber = 1, signal?: AbortSignal): Promise<StockAdjustmentCatalogPage> {
      // The capture catalogue is its own quantity-free read of the kind the
      // document declares; an inadmissible search or page never leaves here, and an
      // empty search is simply absent from the query.
      let path: string;
      try { path = stockAdjustmentCatalogPath(search, kind, pageNumber); } catch { throw new StockAdjustmentAPIError('invalid_request', null); }
      const outcome = await http.send({ path, signal });
      if (outcome.kind === 'refused') throw new StockAdjustmentAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockAdjustmentAPIError(outcome.failure, null);
      const malformed = () => new StockAdjustmentAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: StockAdjustmentErrorCode;
        try { code = parseStockAdjustmentCatalogError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockAdjustmentAPIError(code, outcome.status);
      }
      let page: StockAdjustmentCatalogPage;
      try { page = parseStockAdjustmentCatalog(outcome.raw, kind); } catch { throw malformed(); }
      if (page.page !== pageNumber || page.page_size !== stockAdjustmentCatalogPageSize) throw malformed();
      return page;
    },
  };
}
