import { parseInventory, queryURL, type Inventory } from './model';
import {
  parseWholesalePrices, wholesalePricesPath,
  type WholesalePriceRow, type WholesalePricesPage,
} from './catalogPricesModel';
import { createWholesaleBusinessesAPI } from './wholesaleBusinessesAPI';
import type { WholesaleBusinessQuery, WholesaleBusinessesPage } from './wholesaleBusinessesModel';
import {
  buildWholesaleCatalogue, canonicalWholesaleCollectionInput, canonicalWholesaleIssueInput,
  matchesWholesaleCancellation,
  matchesWholesaleCollection, matchesWholesaleSaleIssue, parseWholesaleCancellationError,
  parseWholesaleCollection, parseWholesaleCollectionError, parseWholesaleSale,
  parseWholesaleSaleIssueError, parseWholesaleSalesPage, validWholesaleSalesQuery,
  validateWholesaleCancellationMotive, wholesaleCancellationPath, wholesaleCollectionPath,
  wholesaleSalesHistoryPath,
  type WholesaleCatalogueItem, type WholesaleCollectionInput,
  type WholesaleHistoryErrorCode, type WholesaleIssueInput, type WholesaleSale,
  type WholesaleSaleCollection, type WholesaleSalesErrorCode, type WholesaleSalesPage,
  type WholesaleSalesQuery,
} from './wholesaleSalesModel';

/** One refused read or issue of the wholesale desk, with the identity a refusal names. */
export class WholesaleSalesAPIError extends Error {
  constructor(public readonly code: WholesaleSalesErrorCode, public readonly status: number | null = null,
    public readonly variantId: number | null = null, public readonly businessId: number | null = null) {
    super(code); this.name = 'WholesaleSalesAPIError';
  }
}

/**
 * One refused history read, payment or cancellation, with the sale — and, for a payment above
 * the balance, the amount — the refusal names, so the screen states exactly why.
 */
export class WholesaleHistoryAPIError extends Error {
  constructor(public readonly code: WholesaleHistoryErrorCode, public readonly status: number | null = null,
    public readonly saleId: number | null = null, public readonly balance: string | null = null) {
    super(code); this.name = 'WholesaleHistoryAPIError';
  }
}

const jsonHeader = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const csrfToken = /^[A-Za-z0-9_-]+$/;
const pageSize = 50;
// A bounded walk: a total the pages never reach is a malformed answer, not a reason to loop.
const maxPages = 200;

function transportError(signal: AbortSignal | undefined, error: unknown): WholesaleSalesAPIError {
  const aborted = signal?.aborted === true
    || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
  return new WholesaleSalesAPIError(aborted ? 'aborted' : 'network', null);
}

function historyTransportError(signal: AbortSignal | undefined, error: unknown): WholesaleHistoryAPIError {
  const aborted = signal?.aborted === true
    || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
  return new WholesaleHistoryAPIError(aborted ? 'aborted' : 'network', null);
}

/** The admitted envelope of a history read; nothing else may reach the screen. */
const historyReadAdmitted: ReadonlyMap<number, readonly WholesaleHistoryErrorCode[]> = new Map([
  [400, ['invalid_request']], [401, ['unauthenticated']], [403, ['forbidden']],
  [404, ['not_found']], [503, ['service_unavailable']],
]);

/** A refused history read: only the house envelope, and only for its own status. */
function historyReadError(raw: string, status: number): WholesaleHistoryErrorCode {
  const admittedCodes = historyReadAdmitted.get(status);
  if (admittedCodes === undefined) return 'invalid_response';
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value) && 'error' in value
      && typeof (value as { error: unknown }).error === 'string') {
      const code = (value as { error: string }).error as WholesaleHistoryErrorCode;
      if (admittedCodes.includes(code)) return code;
    }
  } catch { /* A body that is not the envelope is a malformed answer. */ }
  return status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden'
    : status === 503 ? 'service_unavailable' : 'invalid_response';
}

function admitted(code: string): WholesaleSalesErrorCode {
  switch (code) {
    case 'invalid_request': case 'retired_business': case 'not_priced': case 'insufficient_stock':
    case 'unauthenticated': case 'forbidden': case 'not_found': case 'conflict':
    case 'service_unavailable': return code;
    default: return 'invalid_response';
  }
}

/** A refused read: only the house envelope, and only a cause this desk can name. */
function houseError(raw: string, status: number): WholesaleSalesErrorCode {
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value) && 'error' in value
      && typeof (value as { error: unknown }).error === 'string') {
      return admitted((value as { error: string }).error);
    }
  } catch { /* A body that is not the envelope is a malformed answer. */ }
  return status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden'
    : status === 503 ? 'service_unavailable' : 'invalid_response';
}

export function createWholesaleSalesAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const businesses = createWholesaleBusinessesAPI(fetch);

  async function read(path: string, signal: AbortSignal | undefined): Promise<string> {
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
      raw = await reply.text();
    } catch (error) { throw transportError(signal, error); }
    if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) {
      throw new WholesaleSalesAPIError('invalid_response', reply.status);
    }
    if (reply.status !== 200) throw new WholesaleSalesAPIError(houseError(raw, reply.status), reply.status);
    return raw;
  }

  /** Every page of the wholesale amount of one search, so no priced battery hides behind a page. */
  async function readWholesaleTotals(search: string, signal: AbortSignal | undefined): Promise<WholesalePriceRow[]> {
    const rows: WholesalePriceRow[] = [];
    let total = 0;
    for (let page = 1; page <= maxPages; page += 1) {
      const raw = await read(wholesalePricesPath({ search, brand: '', capacity: '', page, page_size: pageSize }), signal);
      let parsed: WholesalePricesPage;
      try { parsed = parseWholesalePrices(raw); }
      catch { throw new WholesaleSalesAPIError('invalid_response', 200); }
      if (parsed.page !== page || parsed.page_size !== pageSize) {
        throw new WholesaleSalesAPIError('invalid_response', 200);
      }
      rows.push(...parsed.rows);
      total = parsed.total;
      if (rows.length >= total) return rows;
    }
    throw new WholesaleSalesAPIError('invalid_response', 200);
  }

  /** Every page of the warehouse's battery stock for the same search. */
  async function readWarehouseStock(search: string, signal: AbortSignal | undefined) {
    const items = [];
    let total = 0;
    for (let page = 1; page <= maxPages; page += 1) {
      const raw = await read(queryURL({ location: 1, kind: 'battery', search, brand: '', polarity: '',
        page, size: pageSize }), signal);
      let parsed: Inventory;
      try { parsed = parseInventory(raw); }
      catch { throw new WholesaleSalesAPIError('invalid_response', 200); }
      if (parsed.location.id !== 1 || parsed.page !== page || parsed.page_size !== pageSize) {
        throw new WholesaleSalesAPIError('invalid_response', 200);
      }
      items.push(...parsed.items);
      total = parsed.total_variants;
      if (items.length >= total) return items;
    }
    throw new WholesaleSalesAPIError('invalid_response', 200);
  }

  return {
    /** The registry of businesses the warehouse sells to, with each one's live balance. */
    async listBusinesses(query: WholesaleBusinessQuery,
      signal?: AbortSignal): Promise<WholesaleBusinessesPage> {
      return businesses.list(query, signal);
    },

    /**
     * The sellable catalogue of the desk: only batteries with a wholesale amount, joined to
     * the warehouse's own stock. A branch price never travels here and no amount is editable.
     */
    async catalogue(search: string, signal?: AbortSignal): Promise<readonly WholesaleCatalogueItem[]> {
      const [rows, items] = await Promise.all([
        readWholesaleTotals(search, signal),
        readWarehouseStock(search, signal),
      ]);
      return buildWholesaleCatalogue(rows, items);
    },

    /**
     * Issues one sale. The body is exactly the business, the collected amount and the lines —
     * no price, no total and no actor — and the reply must repeat that exact issue.
     */
    async issue(input: WholesaleIssueInput, csrf: string, signal?: AbortSignal): Promise<WholesaleSale> {
      let body: string;
      let sent: WholesaleIssueInput;
      try {
        if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalWholesaleIssueInput(input);
        body = JSON.stringify(sent);
      } catch { throw new WholesaleSalesAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch('/api/wholesale/sales', { method: 'POST', credentials: 'same-origin',
          cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
        raw = await reply.text();
      } catch (error) { throw transportError(signal, error); }
      const malformed = () => new WholesaleSalesAPIError('invalid_response', reply.status);
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 201) {
        let refusal: ReturnType<typeof parseWholesaleSaleIssueError>;
        try { refusal = parseWholesaleSaleIssueError(raw, reply.status); }
        catch { throw malformed(); }
        throw new WholesaleSalesAPIError(refusal.code, reply.status, refusal.variantId, refusal.businessId);
      }
      let sale: WholesaleSale;
      try { sale = parseWholesaleSale(raw); } catch { throw malformed(); }
      if (!matchesWholesaleSaleIssue(sent, sale)) throw malformed();
      return sale;
    },

    /**
     * One page of a business's sales history, newest first, with the cancelled documents among
     * the live ones. A page that answers another page or another business is not evidence.
     */
    async history(query: WholesaleSalesQuery, signal?: AbortSignal): Promise<WholesaleSalesPage> {
      let path: string;
      try {
        if (!validWholesaleSalesQuery(query)) throw new Error('Invalid query');
        path = wholesaleSalesHistoryPath(query);
      } catch { throw new WholesaleHistoryAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
        raw = await reply.text();
      } catch (error) { throw historyTransportError(signal, error); }
      const malformed = () => new WholesaleHistoryAPIError('invalid_response', reply.status);
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 200) {
        throw new WholesaleHistoryAPIError(historyReadError(raw, reply.status), reply.status);
      }
      let page: WholesaleSalesPage;
      try { page = parseWholesaleSalesPage(raw); } catch { throw malformed(); }
      if (page.page !== query.page || page.page_size !== query.page_size) throw malformed();
      // The history of one business is never another business's.
      if (page.sales.some(sale => sale.business_id !== query.business_id)) throw malformed();
      return page;
    },

    /**
     * Registers one payment against one sale. The body is exactly the amount and the method:
     * the moment is the database's, the account the session's and the sale the path.
     */
    async collect(saleID: number, input: WholesaleCollectionInput, csrf: string,
      signal?: AbortSignal): Promise<WholesaleSaleCollection> {
      let path: string;
      let body: string;
      let sent: WholesaleCollectionInput;
      try {
        path = wholesaleCollectionPath(saleID);
        sent = canonicalWholesaleCollectionInput(input);
        if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
        body = JSON.stringify(sent);
      } catch { throw new WholesaleHistoryAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
        raw = await reply.text();
      } catch (error) { throw historyTransportError(signal, error); }
      const malformed = () => new WholesaleHistoryAPIError('invalid_response', reply.status);
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 201) {
        let refusal: ReturnType<typeof parseWholesaleCollectionError>;
        try { refusal = parseWholesaleCollectionError(raw, reply.status); } catch { throw malformed(); }
        throw new WholesaleHistoryAPIError(refusal.code, reply.status, refusal.saleId, refusal.balance);
      }
      let payment: WholesaleSaleCollection;
      try { payment = parseWholesaleCollection(raw); } catch { throw malformed(); }
      if (!matchesWholesaleCollection(saleID, sent, payment)) throw malformed();
      return payment;
    },

    /**
     * Cancels one sale with its motive. The answer is the whole cancelled document, and it is
     * admitted only as the cancellation of that sale and that motive.
     */
    async cancel(saleID: number, motive: string, csrf: string, signal?: AbortSignal): Promise<WholesaleSale> {
      let path: string;
      let body: string;
      let trimmed: string;
      try {
        path = wholesaleCancellationPath(saleID);
        const validation = validateWholesaleCancellationMotive(motive);
        if (!validation.valid) throw new Error('Invalid motive');
        trimmed = validation.motive;
        if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
        body = JSON.stringify({ motive: trimmed });
      } catch { throw new WholesaleHistoryAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
        raw = await reply.text();
      } catch (error) { throw historyTransportError(signal, error); }
      const malformed = () => new WholesaleHistoryAPIError('invalid_response', reply.status);
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
      if (reply.status !== 200) {
        let refusal: ReturnType<typeof parseWholesaleCancellationError>;
        try { refusal = parseWholesaleCancellationError(raw, reply.status); } catch { throw malformed(); }
        throw new WholesaleHistoryAPIError(refusal.code, reply.status, refusal.saleId, null);
      }
      let sale: WholesaleSale;
      try { sale = parseWholesaleSale(raw); } catch { throw malformed(); }
      if (!matchesWholesaleCancellation(saleID, trimmed, sale)) throw malformed();
      return sale;
    },
  };
}
