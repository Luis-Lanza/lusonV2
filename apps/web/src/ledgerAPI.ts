/**
 * Transport of the administrator's ledger (`GET /api/ledger`): one chronological list of what happens in
 * every branch -- documents and money/stock entries -- filtered by branch, by kind and by time, and read
 * only (S1, S3, S4, S6, S7). Every answer is admitted only when it is JSON of exactly the published shape
 * and every identity that makes the list honest holds: an entry states an amount and no code, a document
 * states a code and a state and no amount, a line belongs to the filter and to the window the answer
 * states, and the total is never smaller than the page it covers. An answer that fails one of those is
 * refused whole, because half of it would read as a fact this server never wrote (S3, S4, S8).
 *
 * The vocabulary of the contract -- the endpoint, its parameters and refusals, the window and the six
 * facts of a line -- is `apps/api/docs/ledger.md`; nothing here is guessed from a screen.
 */
import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import {
  metricsErrorMessages, metricsInstantIsValid, metricsInvalidResponseMessage, metricsJSONContentType,
  metricsTransportFailure, type MetricsErrorCode,
} from './metricsAPI';

/** The eight kinds the list mixes and the kind filter names, in the contract's own tokens (S7). */
export type LedgerKind = 'sale' | 'purchase' | 'transfer' | 'settlement' | 'cash' | 'adjustment'
  | 'stock_entry' | 'fund';
const ledgerKinds: readonly LedgerKind[] = ['sale', 'purchase', 'transfer', 'settlement', 'cash',
  'adjustment', 'stock_entry', 'fund'];

/**
 * The two classes one list mixes and keeps distinguishable at a glance (S4): a document has a code, a
 * state and may be cancelled; an entry has no code and states its own effect -- money with its sign, or
 * whole units with their unit. A cancelled document is a document whose state says cancelled -- never a
 * negative entry.
 */
export type LedgerClass = 'document' | 'entry';
const ledgerClasses: readonly LedgerClass[] = ['document', 'entry'];

/** The units a stock entry is counted in: whole units of a variant, the only unit the contract publishes. */
export const ledgerUnitUnit = 'unit';

/** The window the answer was read for, as the server placed it on the Bolivia calendar (S7). */
export interface LedgerWindow {
  readonly from: string;
  readonly to: string;
  readonly label: string;
}

/** The filter the answer applied, so the screen never has to remember what it asked for. */
export interface LedgerFilter {
  readonly branch: number | 'all';
  readonly branch_name: string | null;
  readonly kind: LedgerKind | 'all';
}

/**
 * One line of the ledger: the six facts S3 allows and nothing else. `amount` is the signed money of a
 * money entry, `quantity` and `unit` the signed whole units of a stock entry, and `code` and `state` the
 * document's -- exactly one of those three shapes is stated and the other two are null. A quantity is
 * never published in the money field (T7), which is why it has fields of its own.
 */
export interface LedgerLine {
  readonly id: string;
  readonly at: string;
  readonly branch: { readonly id: number; readonly name: string };
  readonly kind: LedgerKind;
  readonly class: LedgerClass;
  readonly concept: string;
  readonly author: string;
  readonly amount: string | null;
  readonly quantity: string | null;
  readonly unit: string | null;
  readonly code: string | null;
  readonly state: string | null;
}

/**
 * The whole answer of one read: the window, the filter, the page, the total of the WHOLE filtered set --
 * which is why an empty page beyond the last one still states how many lines matched -- and its lines.
 * Beside them the contract publishes no arithmetic at all (S8).
 */
export interface LedgerAnswer {
  readonly window: LedgerWindow;
  readonly filter: LedgerFilter;
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly lines: readonly LedgerLine[];
}

/** The one literal this contract reads. */
export const ledgerPathLiteral = '/api/ledger';

/** The refusal of a window this client cannot even express, before it becomes a request. */
export const ledgerInvalidRequestMessage = 'Consulta del libro inválida.';

/** The transport failure of this screen: the list could not be read, which is not the list being empty. */
export const ledgerUnavailable =
  'No se pudo leer el libro de todo. Revisá la conexión e intentá de nuevo.';

// ---------------------------------------------------------------------------------
// The published bounds
// ---------------------------------------------------------------------------------

/** The frozen page sizes of every history of this installation, and the page's ceiling. */
const ledgerPageSizes: readonly number[] = [10, 25, 50];
const ledgerMaxPage = 1_000_000;

/** The branch ids the directory publishes: the warehouse is location 1 and is never a branch. */
const ledgerFirstBranch = 2;
const ledgerMaxBranch = 32767;

/** Money is canonical text of `numeric(12,2)`: two decimals, never a binary float and never a padded zero. */
const ledgerAmountShape = /^-?(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

/**
 * A quantity is canonical text of a whole number: digits with an optional sign, never a decimal part and
 * never a padded zero. It is what a stock entry moves, and it is never an amount (T7).
 */
const ledgerQuantityShape = /^-?(0|[1-9][0-9]{0,9})$/;

/**
 * Every instant of this contract is published in Bolivia's own offset, written as the fixed `-04:00` and
 * never looked up by name. A `Z` or a device-local spelling would read as another day in another calendar.
 */
const ledgerInstantShape = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?-04:00$/;

/** A canonical count of a JSON body: digits only, no sign, no padding. */
const ledgerCountShape = /^(?:0|[1-9]\d*)$/;

// ---------------------------------------------------------------------------------
// The words of a failure
// ---------------------------------------------------------------------------------

/**
 * One code more than the shared metrics vocabulary: the ledger answers `401 unauthenticated` when the
 * session expired, which is a different state from the branch metrics refusing an actor (`403`). Every
 * other word is the one the rest of the application already uses.
 */
export type LedgerErrorCode = MetricsErrorCode | 'unauthenticated';

/**
 * One admitted refusal per HTTP status, decoded from `{error: "<code>"}` and nothing else. A `405` is
 * absent on purpose: this client only ever reads, so a method refusal is not a state of this screen but an
 * answer this server did not write about this read.
 */
const ledgerAdmittedErrors: ReadonlyMap<number, readonly LedgerErrorCode[]> = new Map([
  [400, ['invalid_request']],
  [401, ['unauthenticated']],
  [403, ['forbidden']],
  [404, ['not_found']],
  [503, ['service_unavailable']],
]);

/** Every failure this screen can surface, in the register of the rest of the product. */
export const ledgerErrorMessages: Record<LedgerErrorCode, string> = {
  invalid_request: 'El servidor no admite esta consulta del libro. Revisá los filtros y volvé a intentar.',
  unauthenticated: 'La sesión venció. Iniciá sesión nuevamente.',
  forbidden: 'No tenés permiso para ver el libro de todo.',
  not_found: 'La sucursal elegida ya no está en esta instalación. Elegí otra.',
  service_unavailable: 'El servicio no está disponible. No pudimos leer el libro de todo.',
  invalid_response: metricsInvalidResponseMessage,
  network: ledgerUnavailable,
  aborted: metricsErrorMessages.aborted,
};

/** The sentence the screen states for one refusal. */
export function ledgerProblem(code: LedgerErrorCode): string { return ledgerErrorMessages[code]; }

/**
 * The failure of one read. It is local because of the one code the shared vocabulary does not carry (the
 * expired session); its messages are the shared ones wherever they exist, so two screens never disagree
 * about what an unreachable server or an untrustworthy answer is called.
 */
export class LedgerAPIError extends Error {
  constructor(public readonly code: LedgerErrorCode, public readonly status: number | null) {
    super(code); this.name = 'LedgerAPIError';
  }
}

// ---------------------------------------------------------------------------------
// Strict decoding
// ---------------------------------------------------------------------------------

function invalidResponse(): never { throw new Error(metricsInvalidResponseMessage); }

/**
 * The answer is decoded with the duplicate-key refusal the metrics contract already applies, so a body
 * that states one key twice is refused before either copy can be read.
 */
function decode(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}

/** One object's keys: every published key and nothing beside them, at every level of the answer. */
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const record = value as Record<string, unknown>;
  const published = Object.keys(record);
  if (published.length !== keys.length || keys.some(key => !Object.hasOwn(record, key))) {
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
  if (!ledgerCountShape.test(published)) return invalidResponse();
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
 * A branch id: a positive integer of the directory's own column. The warehouse owns no drawer and is not a
 * branch, so `1` is never one, and the column is a smallint, so nothing above it is one either.
 */
function branchID(value: unknown): number { return count(value, ledgerFirstBranch, ledgerMaxBranch); }

/**
 * An instant of this contract: RFC3339, a calendar instant that really exists, and carried in the Bolivia
 * offset the server publishes every moment of the ledger in.
 */
function instant(value: unknown): string {
  const published = text(value);
  if (!ledgerInstantShape.test(published) || !metricsInstantIsValid(published)) return invalidResponse();
  return published;
}

/** The signed effect of an entry: two decimals, and never the signed zero a balance would be mistaken for. */
function amount(value: unknown): string {
  const published = text(value);
  if (!ledgerAmountShape.test(published) || published === '-0.00') return invalidResponse();
  return published;
}

/** The signed whole units a stock entry moved, and never the signed zero of a balance. */
function quantity(value: unknown): string {
  const published = text(value);
  if (!ledgerQuantityShape.test(published) || published === '-0') return invalidResponse();
  return published;
}

/** The unit a quantity is counted in: the one token the contract publishes today. */
function unit(value: unknown): string {
  return member(value, [ledgerUnitUnit] as const);
}

function filterBranch(value: unknown): number | 'all' {
  // The server writes "all" as the JSON string it is; anything else has to be a branch of the directory.
  return value === 'all' ? 'all' : branchID(value);
}

/**
 * The branch's name beside the filter. The contract publishes no name for `all` -- a label there would
 * describe a filter the read did not apply -- and a named branch always arrives with the name the location
 * reads today, so the screen never invents one.
 */
function filterBranchName(value: unknown, branch: number | 'all'): string | null {
  if (branch === 'all') {
    if (value !== null) return invalidResponse();
    return null;
  }
  return text(value);
}

function filterKind(value: unknown): LedgerKind | 'all' {
  return value === 'all' ? 'all' : member(value, ledgerKinds);
}

/** One line, judged whole: its class decides which of its facts it may state (S4). */
function lineValue(value: unknown, filter: LedgerFilter, window: LedgerWindow): LedgerLine {
  const record = fields(value, ['id', 'at', 'branch', 'kind', 'class', 'concept', 'author', 'amount',
    'quantity', 'unit', 'code', 'state']);
  const id = text(record.id);
  const at = instant(record.at);
  // The window is half-open: the instant it starts at belongs to it and the one it ends at does not.
  if (Date.parse(at) < Date.parse(window.from) || Date.parse(at) >= Date.parse(window.to)) {
    return invalidResponse();
  }
  const branchRecord = fields(record.branch, ['id', 'name']);
  const branch = Object.freeze({ id: branchID(branchRecord.id), name: text(branchRecord.name) });
  const kind = member(record.kind, ledgerKinds);
  const lineClass = member(record.class, ledgerClasses);
  const concept = text(record.concept);
  const author = text(record.author);
  const stated = record.amount === null ? null : amount(record.amount);
  const units = record.quantity === null ? null : quantity(record.quantity);
  const counted = record.unit === null ? null : unit(record.unit);
  const code = record.code === null ? null : text(record.code);
  const state = record.state === null ? null : text(record.state);
  if (lineClass === 'entry') {
    // An entry happens once and states its effect: money with its sign, or whole units with their unit.
    // A code or a state beside either would be a document this server did not publish, a missing effect
    // would say it moved nothing, and an amount that could be read as a quantity (or the other way
    // round) is exactly the confusion the shape forbids.
    if (code !== null || state !== null) return invalidResponse();
    const moneyShape = stated !== null && units === null && counted === null;
    const quantityShape = stated === null && units !== null && counted !== null;
    if (!moneyShape && !quantityShape) return invalidResponse();
  } else {
    // A document states its code and its state and no amount and no quantity: a cancelled document is a
    // document whose state says cancelled, never a negative entry (S4).
    if (stated !== null || units !== null || counted !== null) return invalidResponse();
    if (code === null || state === null) return invalidResponse();
  }
  // A page the server filtered is the page it publishes: a line of another branch or another kind would
  // read as a line the filter did not apply to.
  if (typeof filter.branch === 'number' && branch.id !== filter.branch) return invalidResponse();
  if (filter.kind !== 'all' && kind !== filter.kind) return invalidResponse();
  return Object.freeze({ id, at, branch, kind, class: lineClass, concept, author, amount: stated,
    quantity: units, unit: counted, code, state });
}

/**
 * Parses one ledger answer whole. Every identity that makes the list honest is judged here, and one
 * violation refuses the answer instead of repairing it: the screen paints the invalid-response message and
 * no rows at all, because a row of an answer this client cannot trust is not a fact it can report.
 */
export function parseLedgerAnswer(raw: string): LedgerAnswer {
  const published = fields(decode(raw), ['window', 'filter', 'page', 'page_size', 'total', 'lines']);
  const windowRecord = fields(published.window, ['from', 'to', 'label']);
  const from = instant(windowRecord.from);
  const to = instant(windowRecord.to);
  // A window has width: an answer whose two bounds are the same instant describes no stretch of time, and
  // one whose upper bound precedes its lower one would place every line outside itself.
  if (!(Date.parse(from) < Date.parse(to))) return invalidResponse();
  const window = Object.freeze({ from, to, label: text(windowRecord.label) });
  const filterRecord = fields(published.filter, ['branch', 'branch_name', 'kind']);
  const branch = filterBranch(filterRecord.branch);
  const filter: LedgerFilter = Object.freeze({ branch,
    branch_name: filterBranchName(filterRecord.branch_name, branch), kind: filterKind(filterRecord.kind) });
  const page = count(published.page, 1, ledgerMaxPage);
  const pageSize = count(published.page_size, 1, ledgerMaxPage);
  if (!ledgerPageSizes.includes(pageSize)) return invalidResponse();
  const total = count(published.total, 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(published.lines)) return invalidResponse();
  const lines: LedgerLine[] = published.lines.map(line => lineValue(line, filter, window));
  // The total is the count of the whole filtered set, so a page can never hold more lines than it.
  if (total < lines.length) return invalidResponse();
  return Object.freeze({ window, filter, page, page_size: pageSize, total,
    lines: Object.freeze(lines) as readonly LedgerLine[] });
}

// ---------------------------------------------------------------------------------
// Path
// ---------------------------------------------------------------------------------

/** One read of the ledger, exactly as the screen's filters state it. */
export interface LedgerQuery {
  readonly branch: number | 'all';
  readonly kind: LedgerKind | 'all';
  readonly window: 'today' | 'yesterday' | 'week' | 'range';
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly page_size: number;
}

/**
 * One value of the query, as the server reads it. The handler parses `r.URL.RawQuery` literally and never
 * percent-decodes a value, so escaping is not a conversion here but a way to be refused: `%3A` would reach
 * the server as `%3A`, `time.Parse` would reject the instant and a range the operator can see on the screen
 * would answer `400 invalid_request`. The value is therefore written exactly as the server has to read it,
 * and refused when it carries anything that would change meaning on the way (`&`, `=`, `#`, a space). Every
 * value of this contract comes from a closed vocabulary or from an instant this module validated, so the
 * guard is the proof that nothing needs escaping -- the same reason `encodeURI` is the shell's guard for
 * the consolidated metrics range and not a decoder.
 */
function ledgerValue(value: string): string {
  return encodeURIComponent(value);
}

/** One bound of an explicit range: the Bolivia instant the request states, and never a recomposed one. */
function ledgerBound(value: string | undefined): string {
  if (typeof value !== 'string' || !ledgerInstantShape.test(value) || !metricsInstantIsValid(value)) {
    throw new Error(ledgerInvalidRequestMessage);
  }
  return encodeURIComponent(value);
}

/**
 * The path of one read. `all` is the absence of a filter -- the server treats an absent key and `all` alike,
 * and omitting the key keeps the URL stating exactly the filter it carries -- so only a named branch and a
 * named kind travel, beside the window, the page and its size.
 */
export function ledgerPath(query: LedgerQuery): string {
  const parts: string[] = [];
  if (query.branch !== 'all') parts.push(`branch=${ledgerValue(String(query.branch))}`);
  if (query.kind !== 'all') parts.push(`kind=${ledgerValue(query.kind)}`);
  parts.push(`window=${ledgerValue(query.window)}`);
  if (query.window === 'range') {
    // The order of the two bounds is judged on the instants themselves and never on their encoded spelling:
    // the encoding happens when the part is written, after the pair has been proven to be a real window.
    if (typeof query.from !== 'string' || typeof query.to !== 'string'
      || !(Date.parse(query.from) < Date.parse(query.to))) {
      throw new Error(ledgerInvalidRequestMessage);
    }
    parts.push(`from=${ledgerBound(query.from)}`, `to=${ledgerBound(query.to)}`);
  }
  if (!Number.isSafeInteger(query.page) || query.page < 1 || query.page > ledgerMaxPage) {
    throw new Error(ledgerInvalidRequestMessage);
  }
  if (!ledgerPageSizes.includes(query.page_size)) throw new Error(ledgerInvalidRequestMessage);
  parts.push(`page=${query.page}`, `page_size=${query.page_size}`);
  return `${ledgerPathLiteral}?${parts.join('&')}`;
}

// ---------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------

/** What one path states: the page it asks for and the filter the answer has to repeat. */
interface LedgerRequest {
  readonly branch: number | 'all';
  readonly kind: LedgerKind | 'all';
  readonly page: number;
  readonly page_size: number;
}

/** One integer of a path this client composed, inside the bound its query publishes. */
function requestedCount(value: string | null, min: number, max: number): number {
  if (value === null || !ledgerCountShape.test(value)) return invalidResponse();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return invalidResponse();
  return parsed;
}

/**
 * The request one path states. It is read back from the path itself so the answer can be held to it: a page
 * of another page, of another size or of another filter is not the read that was asked for (S6).
 */
function ledgerRequest(path: string): LedgerRequest {
  if (typeof path !== 'string' || !path.startsWith(`${ledgerPathLiteral}?`)) return invalidResponse();
  const params = new URL(path, 'http://ledger.invalid').searchParams;
  const branch = params.get('branch');
  const kind = params.get('kind');
  const pageSize = requestedCount(params.get('page_size'), 1, ledgerMaxPage);
  if (!ledgerPageSizes.includes(pageSize)) return invalidResponse();
  return {
    branch: branch === null ? 'all' : requestedCount(branch, ledgerFirstBranch, ledgerMaxBranch),
    kind: kind === null ? 'all' : member(kind, ledgerKinds),
    page: requestedCount(params.get('page'), 1, ledgerMaxPage),
    page_size: pageSize,
  };
}

/** One admitted refusal of `{error: "<code>"}`, decoded strictly and mapped to this screen's vocabulary. */
function parseLedgerError(raw: string, status: number): LedgerErrorCode {
  const admitted = ledgerAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const envelope = fields(decode(raw), ['error']);
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as LedgerErrorCode)) return invalidResponse();
  return code as LedgerErrorCode;
}

export function createLedgerAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  /** One read of the ledger: only its own 200 JSON answer is evidence about the branches. */
  async function read(path: string, signal?: AbortSignal): Promise<LedgerAnswer> {
    let asked: LedgerRequest;
    try { asked = ledgerRequest(path); } catch { throw new LedgerAPIError('invalid_request', null); }
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
      raw = await reply.text();
    } catch (error) {
      if (error instanceof LedgerAPIError) throw error;
      const failure = metricsTransportFailure(error, signal);
      throw new LedgerAPIError(failure.code, failure.status);
    }
    const malformed = () => new LedgerAPIError('invalid_response', reply.status);
    // A proxy page or a non-JSON body is never evidence about the branches.
    if (!metricsJSONContentType.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
    if (reply.status !== 200) {
      let code: LedgerErrorCode;
      try { code = parseLedgerError(raw, reply.status); } catch { throw malformed(); }
      throw new LedgerAPIError(code, reply.status);
    }
    let answer: LedgerAnswer;
    try { answer = parseLedgerAnswer(raw); } catch { throw malformed(); }
    // The answer states the read it answered: a page, a size or a filter that differs is another read, and
    // the screen would print a page it never asked for beside a total it does not describe.
    if (answer.page !== asked.page || answer.page_size !== asked.page_size
      || answer.filter.branch !== asked.branch || answer.filter.kind !== asked.kind) throw malformed();
    return answer;
  }

  return { read };
}

export type LedgerAPI = ReturnType<typeof createLedgerAPI>;
