import { canonicalStockEntryInput, canonicalStockEntryReversalInput, matchesStockEntryInput, matchesStockEntryReversal,
  parseStockEntryDetail, parseStockEntryDetailError, parseStockEntryError, parseStockEntryHistory, parseStockEntryRecord,
  parseStockEntryReversalError, parseStockEntryReversalRecord, parseStockSupplierError, parseSupplierCatalog,
  parseSupplierList, stockEntryDetailPath, stockEntryHistoryPath,
  stockEntryReversalPath, stockEntryReversible, stockSupplierListPath, supplierCatalogPath,
  validStockEntryHistoryQuery, validStockSupplierQuery,
  type StockEntryDetail, type StockEntryDetailErrorCode, type StockEntryErrorCode, type StockEntryHistoryFilters,
  type StockEntryHistoryPage, type StockEntryHistoryRow, type StockEntryInput, type StockEntryRecord,
  type StockEntryReversalErrorCode, type StockEntryReversalInput, type StockEntrySupplierErrorCode,
  type SupplierCatalogRow, type SupplierListPage } from './stockEntryModel';
import type { Kind } from '../../domains/model';
import { createHttp, csrfTokenIsValid } from '../../shared/http';

export class StockEntryAPIError extends Error {
  constructor(public readonly code: StockEntryErrorCode, public readonly status: number | null) {
    super(code); this.name = 'StockEntryAPIError';
  }
}
// The counter-entry contract adds its own codes, so it carries its own error type
// instead of widening the creation contract's vocabulary.
export class StockEntryReversalAPIError extends Error {
  constructor(public readonly code: StockEntryReversalErrorCode, public readonly status: number | null) {
    super(code); this.name = 'StockEntryReversalAPIError';
  }
}
// The document detail is a read of its own contract: identity and missing-document
// failures are its codes, not the creation vocabulary.
export class StockEntryDetailAPIError extends Error {
  constructor(public readonly code: StockEntryDetailErrorCode, public readonly status: number | null) {
    super(code); this.name = 'StockEntryDetailAPIError';
  }
}
// The supplier list and the catalogue of one supplier are reads of their own
// contract, so they carry their own codes instead of the document vocabulary.
export class StockEntrySupplierAPIError extends Error {
  constructor(public readonly code: StockEntrySupplierErrorCode, public readonly status: number | null) {
    super(code); this.name = 'StockEntrySupplierAPIError';
  }
}
export interface StockEntryCreateResult { readonly record: StockEntryRecord; readonly replayed: boolean }
export interface StockEntryReversalResult { readonly record: StockEntryRecord; readonly replayed: boolean }

export function createStockEntryAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  return {
    async create(input: StockEntryInput, csrf: string, signal?: AbortSignal): Promise<StockEntryCreateResult> {
      // Capture the exact payload and token before any await: callers cannot
      // reclassify an in-flight write by mutating their draft object.
      let body: string;
      let sent: StockEntryInput;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalStockEntryInput(input);
        body = JSON.stringify(sent);
      } catch { throw new StockEntryAPIError('invalid_request', null); }
      const outcome = await http.send({ path: '/api/stock-entries', method: 'POST', body, csrf, signal });
      if (outcome.kind === 'refused') throw new StockEntryAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockEntryAPIError(outcome.failure, null);
      const malformed = () => new StockEntryAPIError('invalid_response', outcome.status);
      // Never interpret a proxy page or a non-JSON body as evidence of a document.
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200 && outcome.status !== 201) {
        let code: StockEntryErrorCode;
        try { code = parseStockEntryError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockEntryAPIError(code, outcome.status);
      }
      let record: StockEntryRecord;
      try { record = parseStockEntryRecord(outcome.raw); } catch { throw malformed(); }
      if (!matchesStockEntryInput(sent, record)) throw malformed();
      return { record, replayed: outcome.status === 200 };
    },

    async reverse(row: StockEntryHistoryRow, input: StockEntryReversalInput, csrf: string,
      signal?: AbortSignal): Promise<StockEntryReversalResult> {
      // The exact payload, the frozen path and the CSRF token are captured before
      // any await, so an in-flight reversal cannot be reclassified by the caller.
      let body: string;
      let sent: StockEntryReversalInput;
      let path: string;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        if (!stockEntryReversible(row)) throw new Error('Not reversible');
        path = stockEntryReversalPath(row.id);
        sent = canonicalStockEntryReversalInput(input);
        body = JSON.stringify(sent);
      } catch { throw new StockEntryReversalAPIError('invalid_request', null); }
      const outcome = await http.send({ path, method: 'POST', body, csrf, signal });
      if (outcome.kind === 'refused') throw new StockEntryReversalAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockEntryReversalAPIError(outcome.failure, null);
      const malformed = () => new StockEntryReversalAPIError('invalid_response', outcome.status);
      // A proxy page, a non-JSON body or an unadmitted status is never evidence.
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200 && outcome.status !== 201) {
        let code: StockEntryReversalErrorCode;
        try { code = parseStockEntryReversalError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockEntryReversalAPIError(code, outcome.status);
      }
      let record: StockEntryRecord;
      try { record = parseStockEntryReversalRecord(outcome.raw); } catch { throw malformed(); }
      // The counter-entry must be the exact negation of the listed document.
      if (!matchesStockEntryReversal(row, record)) throw malformed();
      return { record, replayed: outcome.status === 200 };
    },

    async detail(id: number, signal?: AbortSignal): Promise<StockEntryDetail> {
      // The path is the frozen detail contract: a non-canonical id never leaves here.
      let path: string;
      try { path = stockEntryDetailPath(id); } catch { throw new StockEntryDetailAPIError('invalid_request', null); }
      const outcome = await http.send({ path, signal });
      if (outcome.kind === 'refused') throw new StockEntryDetailAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockEntryDetailAPIError(outcome.failure, null);
      const malformed = () => new StockEntryDetailAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: StockEntryDetailErrorCode;
        try { code = parseStockEntryDetailError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockEntryDetailAPIError(code, outcome.status);
      }
      let detail: StockEntryDetail;
      try { detail = parseStockEntryDetail(outcome.raw); } catch { throw malformed(); }
      // A reply for another document is never evidence about the row that asked.
      if (detail.id !== id) throw malformed();
      return detail;
    },

    async suppliers(page: number, pageSize: number, signal?: AbortSignal): Promise<SupplierListPage> {
      // The page and size are the frozen read contract: a bad one never leaves here.
      if (!validStockSupplierQuery(page, pageSize)) throw new StockEntrySupplierAPIError('invalid_request', null);
      const outcome = await http.send({ path: stockSupplierListPath(page, pageSize), signal });
      if (outcome.kind === 'refused') throw new StockEntrySupplierAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockEntrySupplierAPIError(outcome.failure, null);
      const malformed = () => new StockEntrySupplierAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: StockEntrySupplierErrorCode;
        try { code = parseStockSupplierError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockEntrySupplierAPIError(code, outcome.status);
      }
      try { return parseSupplierList(outcome.raw); } catch { throw malformed(); }
    },

    async supplierCatalog(supplierID: number, kind: Kind, search: string,
      signal?: AbortSignal): Promise<readonly SupplierCatalogRow[]> {
      // The path is the frozen contract of one supplier: a bad id never leaves here.
      let path: string;
      try { path = supplierCatalogPath(supplierID, kind, search); }
      catch { throw new StockEntrySupplierAPIError('invalid_request', null); }
      const outcome = await http.send({ path, signal });
      if (outcome.kind === 'refused') throw new StockEntrySupplierAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockEntrySupplierAPIError(outcome.failure, null);
      const malformed = () => new StockEntrySupplierAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: StockEntrySupplierErrorCode;
        try { code = parseStockSupplierError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockEntrySupplierAPIError(code, outcome.status);
      }
      try { return parseSupplierCatalog(outcome.raw, kind); } catch { throw malformed(); }
    },

    async history(page: number, pageSize: number,
      filtersOrSignal: StockEntryHistoryFilters | AbortSignal = {},
      maybeSignal?: AbortSignal): Promise<StockEntryHistoryPage> {
      // The additive filters are optional; a signal may still arrive in the third
      // position as the unfiltered call always sent it.
      const signalOnly = typeof (filtersOrSignal as AbortSignal | undefined)?.aborted === 'boolean'
        && typeof (filtersOrSignal as AbortSignal).addEventListener === 'function';
      const filters = signalOnly ? {} : filtersOrSignal as StockEntryHistoryFilters;
      const signal = signalOnly ? filtersOrSignal as AbortSignal : maybeSignal;
      // The page, size and filters are the frozen read contract: a bad one never leaves here.
      if (!validStockEntryHistoryQuery(page, pageSize, filters)) throw new StockEntryAPIError('invalid_request', null);
      const outcome = await http.send({ path: stockEntryHistoryPath(page, pageSize, filters), signal });
      if (outcome.kind === 'refused') throw new StockEntryAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new StockEntryAPIError(outcome.failure, null);
      const malformed = () => new StockEntryAPIError('invalid_response', outcome.status);
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: StockEntryErrorCode;
        try { code = parseStockEntryError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new StockEntryAPIError(code, outcome.status);
      }
      try { return parseStockEntryHistory(outcome.raw); } catch { throw malformed(); }
    },
  };
}
