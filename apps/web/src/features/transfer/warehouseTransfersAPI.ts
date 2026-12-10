/**
 * Transport of the warehouse's dispatch audit (`GET /api/warehouse/transfers`): one page of every transfer
 * of every branch, in every state, and the count of the whole filtered set -- read only (S1, S2, S4, S6).
 * Every answer is admitted only when it is JSON of exactly the published shape and every identity that
 * makes the list honest holds: a page of the size that was asked for, a state the filter repeated, a
 * count never smaller than the page it covers, a row whose reference is the identity it carries and whose
 * branches and counts describe a transfer this domain writes. An answer that fails one of those is refused
 * whole, because half of it would read as a fact this server never wrote.
 *
 * The vocabulary of the contract -- the endpoint, its parameters and refusals, the filter, the window and
 * the facts of a row -- is `apps/api/docs/warehouse-transfer-audit.md`; nothing here is guessed from a
 * screen. The module knows nothing about whether an acta can be downloaded: the contract publishes no such
 * flag on purpose (S5), so that decision is the screen's and the paper stays the acta route's own authority.
 */
import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import { createHttp } from '../../shared/http';
import {
  metricsErrorMessages, metricsInstantIsValid, metricsInvalidResponseMessage, type MetricsErrorCode,
} from '../../shared/metricsAPI';

/**
 * The six states a transfer can be in, and the token that names none of them (S2, S6). The list offers
 * every one, because the audit is the complement of the participant listing: a rejected or cancelled
 * transfer is still a transfer that was created, and it is exactly the row nobody else publishes.
 */
export type WarehouseTransferStatus = 'pending' | 'approved' | 'rejected' | 'in_transit' | 'received'
  | 'cancelled';
export const warehouseTransferStatuses: readonly WarehouseTransferStatus[] = ['pending', 'approved',
  'rejected', 'in_transit', 'received', 'cancelled'];

/**
 * The three kinds the transfer domain writes: a request to the warehouse, a shipment back to it and a
 * direct shipment between two branches. They are the contract's own tokens, published with the same names
 * the participant DTOs use (S4).
 */
export type WarehouseTransferKind = 'request_stock' | 'send_to_warehouse' | 'direct_shipment';
const warehouseTransferKinds: readonly WarehouseTransferKind[] = ['request_stock', 'send_to_warehouse',
  'direct_shipment'];

/**
 * The page sizes every history of this installation publishes, and the page's ceiling -- the participant
 * list's own bounds, so the two lists page alike (S8).
 */
export const warehouseTransferPageSizes: readonly number[] = [10, 25, 50];
const warehouseMaxPage = 1_000_000;

/** The location columns are a smallint: the warehouse is location 1 and is a location like any other (S2). */
const warehouseFirstLocation = 1;
const warehouseMaxLocation = 32767;

/** A canonical count of a JSON body: digits only, no sign, no padding. */
const warehouseCountShape = /^(?:0|[1-9]\d*)$/;

/** The transfer's identity as decimal text, and the reference derived from it. */
const warehouseIDShape = /^[1-9]\d{0,17}$/;
/** The reference the store composes: `TR-` and the id padded to three digits, so `TR-037` and `TR-1234`. */
const warehouseReferenceShape = /^TR-\d{3,20}$/;

/**
 * Every instant of the transfer DTOs is an RFC3339 `Z` instant with optional nanoseconds -- the format
 * `created_at` and `dispatched_at` are published in. A local or offset spelling would be a different
 * contract, so it is refused here instead of being read by the device's own calendar.
 */
const warehouseInstantShape =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/** A calendar day an operator types: `YYYY-MM-DD` and nothing else, as the server reads it (S6). */
const warehouseDayShape = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------------
// The words of a failure
// ---------------------------------------------------------------------------------

/**
 * The ledger's vocabulary: the audit is refused exactly what the ledger is refused (S3), so the two
 * screens never disagree about the name of a missing session or of a vanished branch.
 */
export type WarehouseTransferErrorCode = MetricsErrorCode | 'unauthenticated';

/**
 * One admitted refusal per HTTP status, decoded from `{error: "<code>"}` and nothing else. This client only
 * ever reads, so a `405` is not a state of this screen but an answer this server did not write about it.
 */
const warehouseAdmittedErrors: ReadonlyMap<number, readonly WarehouseTransferErrorCode[]> = new Map([
  [400, ['invalid_request']],
  [401, ['unauthenticated']],
  [403, ['forbidden']],
  [404, ['not_found']],
  [503, ['service_unavailable']],
]);

/** Every failure this screen can surface, in the register of the rest of the product. */
export const warehouseTransferErrorMessages: Record<WarehouseTransferErrorCode, string> = {
  invalid_request:
    'El servidor no admite esta consulta de la auditoría. Revisá los filtros y volvé a intentar.',
  unauthenticated: 'La sesión venció. Iniciá sesión nuevamente.',
  forbidden: 'No tenés permiso para auditar los despachos de todas las sucursales.',
  not_found: 'La sucursal elegida ya no está en esta instalación. Elegí otra.',
  service_unavailable:
    'El servicio no está disponible. No pudimos leer las transferencias de las sucursales.',
  invalid_response: metricsInvalidResponseMessage,
  network: 'No se pudo leer la auditoría de despachos. Revisá la conexión e intentá de nuevo.',
  aborted: metricsErrorMessages.aborted,
};

/** The sentence the screen states for one refusal. */
export function warehouseTransferProblem(code: WarehouseTransferErrorCode): string {
  return warehouseTransferErrorMessages[code];
}

/**
 * The failure of one read. It is local for the one code the shared vocabulary does not carry (the expired
 * session); its messages are the shared ones wherever they exist, so two screens never disagree about what
 * an unreachable server or an untrustworthy answer is called.
 */
export class WarehouseTransferAPIError extends Error {
  constructor(public readonly code: WarehouseTransferErrorCode, public readonly status: number | null) {
    super(code); this.name = 'WarehouseTransferAPIError';
  }
}

// ---------------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------------

/** One transfer of the audit: the facts of S4 and nothing this contract does not publish. */
export interface WarehouseTransferRecord {
  readonly id: string;
  readonly reference: string;
  readonly kind: WarehouseTransferKind;
  readonly status: WarehouseTransferStatus;
  readonly origin_location_id: number;
  readonly origin_location_name: string;
  readonly destination_location_id: number;
  readonly destination_location_name: string;
  readonly created_at: string;
  /**
   * When it was dispatched, and `null` when it never was: the contract omits the key instead of publishing
   * a null, exactly like the participant DTO, and both readings mean the same transfer (S5).
   */
  readonly dispatched_at: string | null;
  readonly line_count: string;
  readonly units: string;
}

/**
 * The whole answer of one read: the page, its size, the state the filter applied, the count of the WHOLE
 * filtered set -- which is why an empty page beyond the last one still states how many transfers matched --
 * and its rows.
 */
export interface WarehouseTransferAnswer {
  readonly page: number;
  readonly page_size: number;
  readonly status: WarehouseTransferStatus | 'all';
  readonly total_count: string;
  readonly records: readonly WarehouseTransferRecord[];
}

/** The one literal this contract reads. */
export const warehouseTransfersPathLiteral = '/api/warehouse/transfers';

/** The refusal of a query this client cannot even express, before it becomes a request. */
export const warehouseInvalidRequestMessage = 'Consulta de la auditoría de despachos inválida.';

// ---------------------------------------------------------------------------------
// Strict decoding
// ---------------------------------------------------------------------------------

function invalidResponse(): never { throw new Error(metricsInvalidResponseMessage); }

/**
 * The answer is decoded with the duplicate-key refusal the metrics contract already applies, so a body that
 * states one key twice is refused before either copy can be read.
 */
function decode(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}

/**
 * The keys of one object: every required key, and nothing outside required plus optional. The two optional
 * keys are the ones this contract may omit -- `dispatched_at` of a transfer that never left, and the branch
 * filters of a query -- so an unknown key is never tolerated.
 */
function fields(value: unknown, keys: readonly string[], optional: readonly string[] = [],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const record = value as Record<string, unknown>;
  const published = Object.keys(record);
  if (keys.some(key => !Object.hasOwn(record, key))
    || published.some(key => !keys.includes(key) && !optional.includes(key))) {
    return invalidResponse();
  }
  return record;
}

/** Text of the contract: a string, never empty, with no NUL and no lone surrogate. */
function text(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.includes('\0') || !value.isWellFormed()) {
    return invalidResponse();
  }
  return value;
}

/** One canonical count of the body, inside the bound the contract publishes for it. */
function count(value: unknown, min: number, max: number): number {
  if (!(value instanceof LosslessNumber)) return invalidResponse();
  const published = value.toString();
  if (!warehouseCountShape.test(published)) return invalidResponse();
  const parsed = Number(published);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return invalidResponse();
  return parsed;
}

/** One token of a closed vocabulary. */
function member<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) return invalidResponse();
  return value as T;
}

/**
 * One count the contract publishes as DECIMAL TEXT -- `total_count`, `line_count` and `units` are the
 * API's bigints, written as strings like every other bigint of it -- read as an exact integer, never as a
 * binary float and never padded or signed.
 */
function decimalText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !warehouseCountShape.test(value)) return invalidResponse();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > max) return invalidResponse();
  return value;
}

/** A location id: a positive integer of the directory's own smallint column, the warehouse included. */
function locationID(value: unknown): number {
  return count(value, warehouseFirstLocation, warehouseMaxLocation);
}

/**
 * An instant of this contract: the `Z` RFC3339 text with optional nanoseconds the transfer DTOs publish,
 * and a moment that really exists.
 */
function instant(value: unknown): string {
  const published = text(value);
  if (!warehouseInstantShape.test(published) || !metricsInstantIsValid(published)) return invalidResponse();
  return published;
}

/**
 * The transfer's identity and the reference derived from it. The store composes the reference as `TR-` and
 * the id padded to three digits (`TR-037`, `TR-431`), so a row whose two facts disagree is not a row this
 * server wrote: it is refused instead of printed as a code nobody can search for.
 */
function identity(record: Record<string, unknown>): { id: string; reference: string } {
  const id = text(record.id);
  if (!warehouseIDShape.test(id)) return invalidResponse();
  const reference = text(record.reference);
  if (!warehouseReferenceShape.test(reference) || reference !== `TR-${id.padStart(3, '0')}`) {
    return invalidResponse();
  }
  return { id, reference };
}

/**
 * One row, judged whole: a state of the closed vocabulary (never the filter's `all`, which is not a state a
 * transfer can be in), the two branches with their names, the creation instant, the dispatch instant when
 * there is one, and the two aggregates as canonical decimal text.
 */
function recordValue(value: unknown): WarehouseTransferRecord {
  const record = fields(value, ['id', 'reference', 'kind', 'status', 'origin_location_id',
    'origin_location_name', 'destination_location_id', 'destination_location_name', 'created_at',
    'line_count', 'units'], ['dispatched_at']);
  const { id, reference } = identity(record);
  const kind = member(record.kind, warehouseTransferKinds);
  const status = member(record.status, warehouseTransferStatuses);
  const origin_location_id = locationID(record.origin_location_id);
  const destination_location_id = locationID(record.destination_location_id);
  // A transfer travels from one location to another: one that states the same location twice is not a
  // journey this domain writes, and printing it would read as a branch shipping to itself.
  if (origin_location_id === destination_location_id) return invalidResponse();
  const dispatched_at = Object.hasOwn(record, 'dispatched_at') ? instant(record.dispatched_at) : null;
  return Object.freeze({
    id, reference, kind, status,
    origin_location_id, origin_location_name: text(record.origin_location_name),
    destination_location_id, destination_location_name: text(record.destination_location_name),
    created_at: instant(record.created_at), dispatched_at,
    line_count: decimalText(record.line_count, Number.MAX_SAFE_INTEGER),
    units: decimalText(record.units, Number.MAX_SAFE_INTEGER),
  });
}

/**
 * Parses one audit answer whole. Every identity that makes the list honest is judged here, and one
 * violation refuses the answer instead of repairing it: the screen paints the invalid-response message and
 * no rows at all, because a row of an answer this client cannot trust is not a fact it can report.
 */
export function parseWarehouseTransferAnswer(raw: string): WarehouseTransferAnswer {
  const published = fields(decode(raw), ['page', 'page_size', 'status', 'total_count', 'records']);
  const page = count(published.page, 1, warehouseMaxPage);
  const pageSize = count(published.page_size, 1, warehouseMaxPage);
  if (!warehouseTransferPageSizes.includes(pageSize)) return invalidResponse();
  const status = published.status === 'all' ? 'all'
    : member(published.status, warehouseTransferStatuses);
  const total = decimalText(published.total_count, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(published.records)) return invalidResponse();
  const records = published.records.map(recordValue);
  // The total is the count of the whole filtered set, so a page can never hold more rows than it.
  if (Number(total) < records.length) return invalidResponse();
  // A page of the contract carries no row twice: the identity is the row's, and one page is one read.
  if (new Set(records.map(record => record.id)).size !== records.length) return invalidResponse();
  return Object.freeze({ page, page_size: pageSize, status, total_count: total,
    records: Object.freeze(records) as readonly WarehouseTransferRecord[] });
}

// ---------------------------------------------------------------------------------
// Path
// ---------------------------------------------------------------------------------

/**
 * One read of the audit, exactly as the screen's filters state it. `all` is the absence of a filter for the
 * state, the origin and the destination, and each of the two windows -- creation and dispatch -- is a pair of
 * calendar days; an absent day leaves that end open, which is the contract's own reading (S6, S7, S12).
 */
export interface WarehouseTransferQuery {
  readonly status: WarehouseTransferStatus | 'all';
  readonly origin: number | 'all';
  readonly destination: number | 'all';
  readonly created_from: string | null;
  readonly created_until: string | null;
  readonly dispatched_from: string | null;
  readonly dispatched_until: string | null;
  readonly page: number;
  readonly page_size: number;
}

/** Whether a typed day is a calendar day this contract can state, and not a rolled-over date. */
function isDay(value: string): boolean {
  if (!warehouseDayShape.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}

/**
 * One window of the path, judged by the ONE rule both pairs follow (S7, S12): each end is a whole calendar day
 * spelled `YYYY-MM-DD` and nothing else -- an instant is refused here, never composed -- an inverted pair is
 * refused, and the two ends may name the same day because both typed days are inclusive. The days are stated
 * in the contract's own parameter names, so the creation pair and the dispatch pair are written the same way.
 */
function windowParts(from: string | null, until: string | null,
  keys: readonly [string, string]): readonly string[] {
  if (from !== null && !isDay(from)) throw new Error(warehouseInvalidRequestMessage);
  if (until !== null && !isDay(until)) throw new Error(warehouseInvalidRequestMessage);
  if (from !== null && until !== null && from > until) throw new Error(warehouseInvalidRequestMessage);
  const parts: string[] = [];
  if (from !== null) parts.push(`${keys[0]}=${from}`);
  if (until !== null) parts.push(`${keys[1]}=${until}`);
  return parts;
}

/**
 * The path of one read. Every value of this contract comes from a closed vocabulary, from an id this module
 * validated or from a calendar day, so the guard is the proof that nothing needs escaping -- and a value the
 * guard refuses is refused here, before it becomes a request, instead of reaching a server that would
 * answer `400` for a filter the operator can see on the screen.
 */
export function warehouseTransfersPath(query: WarehouseTransferQuery): string {
  const parts: string[] = [];
  if (query.status !== 'all') parts.push(`status=${member(query.status, warehouseTransferStatuses)}`);
  for (const [key, value] of [['origin', query.origin], ['destination', query.destination]] as const) {
    if (value === 'all') continue;
    if (!Number.isSafeInteger(value) || value < warehouseFirstLocation || value > warehouseMaxLocation) {
      throw new Error(warehouseInvalidRequestMessage);
    }
    parts.push(`${key}=${value}`);
  }
  parts.push(...windowParts(query.created_from, query.created_until,
    ['created_from', 'created_until']));
  parts.push(...windowParts(query.dispatched_from, query.dispatched_until,
    ['dispatched_from', 'dispatched_until']));
  if (!Number.isSafeInteger(query.page) || query.page < 1 || query.page > warehouseMaxPage) {
    throw new Error(warehouseInvalidRequestMessage);
  }
  if (!warehouseTransferPageSizes.includes(query.page_size)) throw new Error(warehouseInvalidRequestMessage);
  parts.push(`page=${query.page}`, `page_size=${query.page_size}`);
  return `${warehouseTransfersPathLiteral}?${parts.join('&')}`;
}

// ---------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------

/** What one path states: the page, its size and the filter the answer has to repeat. */
interface WarehouseRequest {
  readonly status: WarehouseTransferStatus | 'all';
  readonly origin: number | 'all';
  readonly destination: number | 'all';
  readonly created_from: string | null;
  readonly created_until: string | null;
  readonly dispatched_from: string | null;
  readonly dispatched_until: string | null;
  readonly page: number;
  readonly page_size: number;
}

/** One integer of a path this client composed, inside the bound its query publishes. */
function requestedCount(value: string | null, min: number, max: number): number | null {
  if (value === null) return null;
  if (!warehouseCountShape.test(value)) return invalidResponse();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return invalidResponse();
  return parsed;
}

/**
 * The request one path states. It is read back from the path itself so the answer can be held to it: a page
 * of another page, of another size or of another filter is not the read that was asked for (S6).
 */
function warehouseRequest(path: string): WarehouseRequest {
  if (typeof path !== 'string' || !path.startsWith(`${warehouseTransfersPathLiteral}?`)) {
    return invalidResponse();
  }
  const params = new URL(path, 'http://audit.invalid').searchParams;
  const pageSize = requestedCount(params.get('page_size'), 1, warehouseMaxPage);
  if (pageSize === null || !warehouseTransferPageSizes.includes(pageSize)) return invalidResponse();
  const page = requestedCount(params.get('page'), 1, warehouseMaxPage);
  if (page === null) return invalidResponse();
  const status = params.get('status');
  const day = (key: string): string | null => {
    const value = params.get(key);
    if (value === null) return null;
    if (!isDay(value)) return invalidResponse();
    return value;
  };
  return {
    status: status === null ? 'all' : member(status, warehouseTransferStatuses),
    origin: requestedCount(params.get('origin'), warehouseFirstLocation, warehouseMaxLocation) ?? 'all',
    destination: requestedCount(params.get('destination'), warehouseFirstLocation, warehouseMaxLocation)
      ?? 'all',
    created_from: day('created_from'),
    created_until: day('created_until'),
    // The dispatch pair is read back by the same day reader, so an answer to a path that stated an instant
    // instead of a day is refused here like any other read this client cannot trust (S12).
    dispatched_from: day('dispatched_from'),
    dispatched_until: day('dispatched_until'),
    page, page_size: pageSize,
  };
}

/** One admitted refusal of `{error: "<code>"}`, decoded strictly and mapped to this screen's vocabulary. */
function parseWarehouseError(raw: string, status: number): WarehouseTransferErrorCode {
  const admitted = warehouseAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const envelope = fields(decode(raw), ['error']);
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as WarehouseTransferErrorCode)) {
    return invalidResponse();
  }
  return code as WarehouseTransferErrorCode;
}

/**
 * The one read of this contract. It is a GET with no body and no cache, and it keeps no state: the module
 * exports a factory and the read, so the screen decides when a read happens and the module never remembers
 * one.
 */
export function createWarehouseTransfersAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  /** One read of the audit: only its own 200 JSON answer is evidence about the branches. */
  async function read(path: string, signal?: AbortSignal): Promise<WarehouseTransferAnswer> {
    let asked: WarehouseRequest;
    try { asked = warehouseRequest(path); } catch { throw new WarehouseTransferAPIError('invalid_request', null); }
    const outcome = await http.send({ path, signal });
    // This read states no token, so the transport has nothing to refuse here; a refusal is still the
    // invalid request it is, and never a request this screen silently swallowed.
    if (outcome.kind === 'refused') throw new WarehouseTransferAPIError('invalid_request', null);
    if (outcome.kind === 'transport') {
      throw new WarehouseTransferAPIError(outcome.failure, null);
    }
    const malformed = () => new WarehouseTransferAPIError('invalid_response', outcome.status);
    // A proxy page or a non-JSON body is never evidence about the branches.
    if (!outcome.json) throw malformed();
    if (outcome.status !== 200) {
      let code: WarehouseTransferErrorCode;
      try { code = parseWarehouseError(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new WarehouseTransferAPIError(code, outcome.status);
    }
    let answer: WarehouseTransferAnswer;
    try { answer = parseWarehouseTransferAnswer(outcome.raw); } catch { throw malformed(); }
    // The answer states the read it answered: the page, its size and the state the filter applied. A page
    // or a size that differs is another read, and the screen would print a page it never asked for beside a
    // total it does not describe.
    if (answer.page !== asked.page || answer.page_size !== asked.page_size
      || answer.status !== asked.status) throw malformed();
    return answer;
  }

  return { read };
}

export type WarehouseTransfersAPI = ReturnType<typeof createWarehouseTransfersAPI>;
