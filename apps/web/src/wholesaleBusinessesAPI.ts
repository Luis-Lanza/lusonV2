import {
  matchesWholesaleBusinessCreate, matchesWholesaleBusinessEdit, matchesWholesaleRetirement,
  parseWholesaleBusiness, parseWholesaleBusinessesError, parseWholesaleBusinessesPage,
  parseWholesaleRetirementError, validWholesaleBusinessID, validWholesaleBusinessesQuery,
  wholesaleBusinessPath, wholesaleBusinessRetirementPath, wholesaleBusinessesPath,
  type WholesaleBusiness, type WholesaleBusinessesErrorCode, type WholesaleBusinessesPage,
  type WholesaleBusinessFields, type WholesaleBusinessQuery,
} from './wholesaleBusinessesModel';

/**
 * One refused operation of the business registry: the code the contract published, the
 * status the server answered, and — for a retirement refused by the balance — the identity
 * and the amount the refusal names, so the screen states what must be settled first.
 */
export class WholesaleBusinessesAPIError extends Error {
  constructor(public readonly code: WholesaleBusinessesErrorCode, public readonly status: number | null = null,
    public readonly businessId: number | null = null, public readonly balance: string | null = null) {
    super(code); this.name = 'WholesaleBusinessesAPIError';
  }
}

// Every answer is admitted only when it is JSON of exactly the contract's shape.
const jsonHeader = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const csrfToken = /^[A-Za-z0-9_-]+$/;

function transportError(signal: AbortSignal | undefined, error: unknown): WholesaleBusinessesAPIError {
  const aborted = signal?.aborted === true
    || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
  return new WholesaleBusinessesAPIError(aborted ? 'aborted' : 'network', null);
}

export function createWholesaleBusinessesAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  /** One read that admits only its own 200 answer and decodes it strictly. */
  async function read(path: string, signal: AbortSignal | undefined): Promise<WholesaleBusinessesPage> {
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
      raw = await reply.text();
    } catch (error) { throw transportError(signal, error); }
    const malformed = () => new WholesaleBusinessesAPIError('invalid_response', reply.status);
    // A proxy page or a non-JSON body is never evidence about the book.
    if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
    if (reply.status !== 200) {
      let code: WholesaleBusinessesErrorCode;
      try { code = parseWholesaleBusinessesError(raw, reply.status); } catch { throw malformed(); }
      throw new WholesaleBusinessesAPIError(code, reply.status);
    }
    try { return parseWholesaleBusinessesPage(raw); } catch { throw malformed(); }
  }

  /** One page of the book, decoded strictly against the frozen query it answers. */
  async function list(query: WholesaleBusinessQuery, signal?: AbortSignal): Promise<WholesaleBusinessesPage> {
    let path: string;
    try {
      if (!validWholesaleBusinessesQuery(query)) throw new Error('Invalid query');
      path = wholesaleBusinessesPath(query);
    } catch { throw new WholesaleBusinessesAPIError('invalid_request', null); }
    const page = await read(path, signal);
    // A page that does not answer the exact query is not evidence about it.
    if (page.page !== query.page || page.page_size !== query.page_size) {
      throw new WholesaleBusinessesAPIError('invalid_response', null);
    }
    return page;
  }

  /**
   * Creates one business. The payload carries only the fields the operator typed: the
   * identity is the database's and the balance is the view's, so neither travels. The reply
   * is admitted only when it repeats the exact creation this client sent.
   */
  async function create(input: WholesaleBusinessFields, csrf: string,
    signal?: AbortSignal): Promise<WholesaleBusiness> {
    let body: string;
    let sent: WholesaleBusinessFields;
    try {
      if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
      sent = toBody(input);
      body = JSON.stringify(sent);
    } catch { throw new WholesaleBusinessesAPIError('invalid_request', null); }
    const business = await write('POST', '/api/wholesale/businesses', body, csrf, signal, 201);
    if (!matchesWholesaleBusinessCreate(sent, business)) {
      throw new WholesaleBusinessesAPIError('invalid_response', 201);
    }
    return business;
  }

  /**
   * Edits one active business. Only the fields the operator changed travel: an absent field
   * is untouched, so the reply is judged on the fields the write stated.
   */
  async function edit(id: number, input: WholesaleBusinessFields, csrf: string,
    signal?: AbortSignal): Promise<WholesaleBusiness> {
    let body: string;
    let sent: WholesaleBusinessFields;
    let path: string;
    try {
      if (!validWholesaleBusinessID(id)) throw new Error('Invalid business');
      if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
      sent = toBody(input);
      path = wholesaleBusinessPath(id);
      body = JSON.stringify(sent);
    } catch { throw new WholesaleBusinessesAPIError('invalid_request', null); }
    const business = await write('PATCH', path, body, csrf, signal, 200);
    if (!matchesWholesaleBusinessEdit(sent, business)) {
      throw new WholesaleBusinessesAPIError('invalid_response', 200);
    }
    return business;
  }

  /** The exact body of a write: the stated keys and nothing else, amount-free by construction. */
  function toBody(input: WholesaleBusinessFields): WholesaleBusinessFields {
    const body: Record<string, string> = {};
    if (input.name !== undefined) body.name = input.name;
    if (input.phone !== undefined) body.phone = input.phone;
    if (input.document !== undefined) body.document = input.document;
    if (input.address !== undefined) body.address = input.address;
    return body;
  }

  async function write(method: 'POST' | 'PATCH', path: string, body: string, csrf: string,
    signal: AbortSignal | undefined, status: 200 | 201): Promise<WholesaleBusiness> {
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method, credentials: 'same-origin', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
      raw = await reply.text();
    } catch (error) { throw transportError(signal, error); }
    const malformed = () => new WholesaleBusinessesAPIError('invalid_response', reply.status);
    if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
    if (reply.status !== status) {
      let code: WholesaleBusinessesErrorCode;
      try { code = parseWholesaleBusinessesError(raw, reply.status); } catch { throw malformed(); }
      throw new WholesaleBusinessesAPIError(code, reply.status);
    }
    try { return parseWholesaleBusiness(raw); } catch { throw malformed(); }
  }

  /**
   * Retires one business. The retirement states no body: the moment is the database's clock
   * and the account is the session's. A refusal by balance names the identity and the amount,
   * and the row is not retired — retiring is a one-way decision, and this call either takes
   * it or reports why it did not.
   */
  async function retire(id: number, csrf: string, signal?: AbortSignal): Promise<WholesaleBusiness> {
    let path: string;
    try {
      path = wholesaleBusinessRetirementPath(id);
      if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
    } catch { throw new WholesaleBusinessesAPIError('invalid_request', null); }
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
        headers: { 'X-CSRF-Token': csrf } });
      raw = await reply.text();
    } catch (error) { throw transportError(signal, error); }
    const malformed = () => new WholesaleBusinessesAPIError('invalid_response', reply.status);
    if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
    if (reply.status !== 200) {
      let refusal: ReturnType<typeof parseWholesaleRetirementError>;
      try { refusal = parseWholesaleRetirementError(raw, reply.status); } catch { throw malformed(); }
      throw new WholesaleBusinessesAPIError(refusal.code, reply.status, refusal.businessId, refusal.balance);
    }
    let business: WholesaleBusiness;
    try { business = parseWholesaleBusiness(raw); } catch { throw malformed(); }
    // The answer must be the retired record of the very business this call named.
    if (!matchesWholesaleRetirement(id, business)) throw malformed();
    return business;
  }

  return { list, create, edit, retire };
}
