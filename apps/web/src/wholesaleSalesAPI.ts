import { parseInventory, queryURL, type Inventory } from './model';
import {
  parseWholesalePrices, wholesalePricesPath,
  type WholesalePriceRow, type WholesalePricesPage,
} from './catalogPricesModel';
import { createWholesaleBusinessesAPI } from './wholesaleBusinessesAPI';
import type { WholesaleBusinessQuery, WholesaleBusinessesPage } from './wholesaleBusinessesModel';
import {
  buildWholesaleCatalogue, canonicalWholesaleIssueInput, matchesWholesaleSaleIssue,
  parseWholesaleSale, parseWholesaleSaleIssueError,
  type WholesaleCatalogueItem, type WholesaleIssueInput, type WholesaleSale,
  type WholesaleSalesErrorCode,
} from './wholesaleSalesModel';

/** One refused read or issue of the wholesale desk, with the identity a refusal names. */
export class WholesaleSalesAPIError extends Error {
  constructor(public readonly code: WholesaleSalesErrorCode, public readonly status: number | null = null,
    public readonly variantId: number | null = null, public readonly businessId: number | null = null) {
    super(code); this.name = 'WholesaleSalesAPIError';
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
  };
}
