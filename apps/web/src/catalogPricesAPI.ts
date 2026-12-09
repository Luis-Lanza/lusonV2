import {
  canonicalCatalogPriceInput, canonicalWholesalePriceInput, catalogPricesPath, matchesCatalogPriceInput,
  matchesWholesalePriceInput, parseCatalogPriceResult, parseCatalogPrices, parseCatalogPricesError,
  parseCatalogPricesWriteError, parseWholesalePriceResult, parseWholesalePrices, parseWholesalePricesError,
  validCatalogPricesQuery, validWholesalePricesQuery, wholesalePricesPath,
  type CatalogPriceInput, type CatalogPriceResult, type CatalogPricesErrorCode,
  type CatalogPricesPage, type CatalogPricesQuery, type WholesalePriceInput, type WholesalePriceResult,
  type WholesalePricesPage, type WholesalePricesQuery,
} from './catalogPricesModel';

export class CatalogPricesAPIError extends Error {
  constructor(public readonly code: CatalogPricesErrorCode, public readonly status: number | null,
    // The branch the server named as retired, when it named one.
    public readonly branchId: number | null = null) {
    super(code); this.name = 'CatalogPricesAPIError';
  }
}

// Every answer is admitted only when it is JSON of exactly the contract's shape.
const jsonHeader = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;

export function createCatalogPricesAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  return {
    async list(query: CatalogPricesQuery, signal?: AbortSignal): Promise<CatalogPricesPage> {
      // The query is the frozen read contract: an inadmissible one never leaves here.
      // The kind is part of it, so the page a caller asked for is the page it reads.
      let path: string;
      try {
        if (!validCatalogPricesQuery(query)) throw new Error('Invalid query');
        path = catalogPricesPath(query);
      } catch { throw new CatalogPricesAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
        raw = await reply.text();
      } catch (error) {
        const aborted = signal?.aborted === true
          || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
        throw new CatalogPricesAPIError(aborted ? 'aborted' : 'network', null);
      }
      const malformed = () => new CatalogPricesAPIError('invalid_response', reply.status);
      // A proxy page or a non-JSON body is never evidence about the catalogue.
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 200) {
        let code: CatalogPricesErrorCode;
        try { code = parseCatalogPricesError(raw, reply.status); } catch { throw malformed(); }
        throw new CatalogPricesAPIError(code, reply.status);
      }
      let page: CatalogPricesPage;
      try { page = parseCatalogPrices(raw); } catch { throw malformed(); }
      // A page that does not answer the exact query is not evidence about it: neither
      // another page or size, nor a row of the kind the caller did not ask for.
      if (page.page !== query.page || page.page_size !== query.page_size) throw malformed();
      if (page.rows.some(row => row.kind !== query.kind)) throw malformed();
      return page;
    },

    /**
     * Writes one block. The payload carries the catalogue entry, the prices and the
     * branches only: the reply is admitted when it repeats exactly that write. A
     * product is priced with this same body, because the write never carried a kind.
     */
    async apply(input: CatalogPriceInput, csrf: string,
      signal?: AbortSignal): Promise<CatalogPriceResult> {
      // Capture the exact payload and the token before any await: callers cannot
      // reclassify an in-flight write by mutating their draft object.
      let body: string;
      let sent: CatalogPriceInput;
      try {
        if (typeof csrf !== 'string' || !/^[A-Za-z0-9_-]+$/.test(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalCatalogPriceInput(input);
        body = JSON.stringify(sent);
      } catch { throw new CatalogPricesAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch('/api/catalog/prices', { method: 'PUT', credentials: 'same-origin', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
        raw = await reply.text();
      } catch (error) {
        const aborted = signal?.aborted === true
          || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
        throw new CatalogPricesAPIError(aborted ? 'aborted' : 'network', null);
      }
      const malformed = () => new CatalogPricesAPIError('invalid_response', reply.status);
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 200) {
        let failure_: { code: CatalogPricesErrorCode; branch_id: number | null };
        try { failure_ = parseCatalogPricesWriteError(raw, reply.status); } catch { throw malformed(); }
        throw new CatalogPricesAPIError(failure_.code, reply.status, failure_.branch_id);
      }
      let result: CatalogPriceResult;
      try { result = parseCatalogPriceResult(raw); } catch { throw malformed(); }
      // The reply must repeat the exact write this client sent.
      if (!matchesCatalogPriceInput(sent, result)) throw malformed();
      return result;
    },

    /**
     * Reads the wholesale collection: one page of batteries and their own amount, on
     * its own warehouse-only route. It is never part of the branch matrix payload.
     */
    async wholesale(query: WholesalePricesQuery, signal?: AbortSignal): Promise<WholesalePricesPage> {
      let path: string;
      try {
        if (!validWholesalePricesQuery(query)) throw new Error('Invalid query');
        path = wholesalePricesPath(query);
      } catch { throw new CatalogPricesAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
        raw = await reply.text();
      } catch (error) {
        const aborted = signal?.aborted === true
          || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
        throw new CatalogPricesAPIError(aborted ? 'aborted' : 'network', null);
      }
      const malformed = () => new CatalogPricesAPIError('invalid_response', reply.status);
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 200) {
        let code: CatalogPricesErrorCode;
        try { code = parseWholesalePricesError(raw, reply.status); } catch { throw malformed(); }
        throw new CatalogPricesAPIError(code, reply.status);
      }
      let page: WholesalePricesPage;
      try { page = parseWholesalePrices(raw); } catch { throw malformed(); }
      // A page that does not answer the exact query is not evidence about it.
      if (page.page !== query.page || page.page_size !== query.page_size) throw malformed();
      return page;
    },

    /**
     * Writes one wholesale amount: one battery and one amount, with its own CSRF
     * header. There is no delete path — an unticked box simply never calls this.
     */
    async setWholesale(input: WholesalePriceInput, csrf: string,
      signal?: AbortSignal): Promise<WholesalePriceResult> {
      let body: string;
      let sent: WholesalePriceInput;
      try {
        if (typeof csrf !== 'string' || !/^[A-Za-z0-9_-]+$/.test(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalWholesalePriceInput(input);
        body = JSON.stringify(sent);
      } catch { throw new CatalogPricesAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch('/api/catalog/wholesale-prices', { method: 'PUT', credentials: 'same-origin',
          cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
        raw = await reply.text();
      } catch (error) {
        const aborted = signal?.aborted === true
          || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
        throw new CatalogPricesAPIError(aborted ? 'aborted' : 'network', null);
      }
      const malformed = () => new CatalogPricesAPIError('invalid_response', reply.status);
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 200) {
        let code: CatalogPricesErrorCode;
        try { code = parseWholesalePricesError(raw, reply.status); } catch { throw malformed(); }
        throw new CatalogPricesAPIError(code, reply.status);
      }
      let result: WholesalePriceResult;
      try { result = parseWholesalePriceResult(raw); } catch { throw malformed(); }
      if (!matchesWholesalePriceInput(sent, result)) throw malformed();
      return result;
    },
  };
}
