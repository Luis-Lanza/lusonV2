import { catalogPricesPath, validCatalogPricesQuery, type CatalogPricesQuery } from '../../domains/catalogPricesModel';
import { createHttp, csrfTokenIsValid } from '../../shared/http';
import {
  canonicalCatalogBatteryCreate, canonicalCatalogBatteryIdentity, catalogBatteriesMaxID,
  matchesCatalogBatteryCreate, matchesCatalogBatteryIdentity, parseCatalogBatteriesError,
  parseCatalogBattery, parseCatalogBatteryPage,
  type CatalogBatteriesErrorCode, type CatalogBatteryDraft, type CatalogBatteryIdentity,
  type CatalogBatteryPage, type CatalogBatteryRecord,
} from './catalogBatteriesModel';

/** One refused battery operation: the code, and the status the server answered. */
export class CatalogBatteriesAPIError extends Error {
  constructor(public readonly code: CatalogBatteriesErrorCode, public readonly status: number | null = null) {
    super(code); this.name = 'CatalogBatteriesAPIError';
  }
}

const batteryPath = (id: number) => `/api/catalog/batteries/${id}`;
const validID = (id: number) => Number.isInteger(id) && id >= 1 && id <= catalogBatteriesMaxID;

export function createCatalogBatteriesAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);
  /** The catalog's only battery read: the frozen price matrix query, decoded strictly. */
  async function list(query: CatalogPricesQuery, signal?: AbortSignal): Promise<CatalogBatteryPage> {
    let path: string;
    try {
      if (!validCatalogPricesQuery(query)) throw new Error('Invalid query');
      path = catalogPricesPath(query);
    } catch { throw new CatalogBatteriesAPIError('invalid_request', null); }
    const outcome = await http.send({ path, signal });
    if (outcome.kind === 'refused') throw new CatalogBatteriesAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new CatalogBatteriesAPIError(outcome.failure, null);
    const malformed = () => new CatalogBatteriesAPIError('invalid_response', outcome.status);
    // A proxy page or a non-JSON body is never evidence about the catalogue.
    if (!outcome.json) throw malformed();
    if (outcome.status !== 200) {
      let code: CatalogBatteriesErrorCode;
      try { code = parseCatalogBatteriesError(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new CatalogBatteriesAPIError(code, outcome.status);
    }
    let page: CatalogBatteryPage;
    try { page = parseCatalogBatteryPage(outcome.raw); } catch { throw malformed(); }
    // A page that does not answer the exact query is not evidence about it.
    if (page.page !== query.page || page.page_size !== query.page_size) throw malformed();
    return page;
  }

  /**
   * Creates one battery with its variants. The payload carries the identity and the
   * polarities only: identifiers are the database's, so the reply is admitted when it
   * repeats exactly that write and its allocated ids are the ones the screen shows.
   */
  async function create(input: CatalogBatteryDraft, csrf: string,
    signal?: AbortSignal): Promise<CatalogBatteryRecord> {
    // Capture the exact payload and the token before any await: callers cannot
    // reclassify an in-flight write by mutating their draft object.
    let body: string;
    let sent: CatalogBatteryDraft;
    try {
      if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
      sent = canonicalCatalogBatteryCreate(input);
      body = JSON.stringify(sent);
    } catch { throw new CatalogBatteriesAPIError('invalid_request', null); }
    const outcome = await http.send({ path: '/api/catalog/batteries', method: 'POST', body, csrf, signal });
    if (outcome.kind === 'refused') throw new CatalogBatteriesAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new CatalogBatteriesAPIError(outcome.failure, null);
    const malformed = () => new CatalogBatteriesAPIError('invalid_response', outcome.status);
    if (!outcome.json) throw malformed();
    if (outcome.status !== 201) {
      let code: CatalogBatteriesErrorCode;
      try { code = parseCatalogBatteriesError(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new CatalogBatteriesAPIError(code, outcome.status);
    }
    let record: CatalogBatteryRecord;
    try { record = parseCatalogBattery(outcome.raw); } catch { throw malformed(); }
    // The reply must repeat the exact battery this client wrote, polarities included.
    if (!matchesCatalogBatteryCreate(sent, record)) throw malformed();
    return record;
  }

  /**
   * Edits the complete identity of an active battery. Ids and variants never travel:
   * a partial edit is refused instead of merged.
   */
  async function edit(id: number, input: CatalogBatteryIdentity, csrf: string,
    signal?: AbortSignal): Promise<CatalogBatteryRecord> {
    let body: string;
    let sent: CatalogBatteryIdentity;
    try {
      if (!validID(id)) throw new Error('Invalid battery');
      if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
      sent = canonicalCatalogBatteryIdentity(input);
      body = JSON.stringify(sent);
    } catch { throw new CatalogBatteriesAPIError('invalid_request', null); }
    const outcome = await http.send({ path: batteryPath(id), method: 'PATCH', body, csrf, signal });
    if (outcome.kind === 'refused') throw new CatalogBatteriesAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new CatalogBatteriesAPIError(outcome.failure, null);
    const malformed = () => new CatalogBatteriesAPIError('invalid_response', outcome.status);
    if (!outcome.json) throw malformed();
    if (outcome.status !== 200) {
      let code: CatalogBatteriesErrorCode;
      try { code = parseCatalogBatteriesError(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new CatalogBatteriesAPIError(code, outcome.status);
    }
    let record: CatalogBatteryRecord;
    try { record = parseCatalogBattery(outcome.raw); } catch { throw malformed(); }
    if (!matchesCatalogBatteryIdentity(sent, record)) throw malformed();
    return record;
  }

  /**
   * Retires one battery. Retirement is one way and it has no body: the only answer
   * that means it happened is the empty 204.
   */
  async function archive(id: number, csrf: string, signal?: AbortSignal): Promise<void> {
    try {
      if (!validID(id)) throw new Error('Invalid battery');
      if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
    } catch { throw new CatalogBatteriesAPIError('invalid_request', null); }
    const outcome = await http.send({ path: batteryPath(id), method: 'DELETE', csrf, signal });
    if (outcome.kind === 'refused') throw new CatalogBatteriesAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new CatalogBatteriesAPIError(outcome.failure, null);
    if (outcome.status === 204) return;
    const malformed = () => new CatalogBatteriesAPIError('invalid_response', outcome.status);
    let code: CatalogBatteriesErrorCode;
    try { code = parseCatalogBatteriesError(outcome.raw, outcome.status); } catch { throw malformed(); }
    throw new CatalogBatteriesAPIError(code, outcome.status);
  }

  return { list, create, edit, archive };
}
