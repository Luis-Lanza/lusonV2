/**
 * Transport of the administrator's consolidated read (`GET /api/closings/branches/metrics`, with a
 * `from`/`to` query for its calendar mode). One answer carries one row per live branch, and every row
 * carries that branch's own metrics answer: this contract adds a branch, a state and the settlement the
 * read came from, and no number of its own (S4, S10). That is why the inner object is decoded by the one
 * parser the branch's screen already uses -- `parseMetricsAnswer` -- instead of a second reading of the
 * same shape: two readers of one answer would eventually publish two numbers for one fact.
 */
import { LosslessNumber, parse as parseJSON, stringify } from 'lossless-json';
import { closingFirstBranch, closingMaxBranch } from './closingModel';
import {
  metricsErrorMessages, metricsInvalidResponseMessage, metricsJSONContentType, metricsInstantIsValid,
  metricsTransportFailure, MetricsAPIError, parseMetricsAnswer, parseMetricsError,
  type MetricsAnswer, type MetricsErrorCode,
} from './metricsAPI';

/** The two states a row publishes: a read, or the honest reason the branch has none (S9). */
export type ConsolidatedMetricsState = 'metrics' | 'no_closing';
const consolidatedStates: readonly ConsolidatedMetricsState[] = ['metrics', 'no_closing'];

/**
 * One row of the consolidated read: which branch it belongs to -- the directory's own name, so the screen
 * never invents one --, whether it publishes a read at all, the settlement that read came from (none in the
 * calendar mode, which names no document) and that branch's own answer.
 */
export interface ConsolidatedBranchMetrics {
  readonly branch_location_id: number;
  readonly branch_name: string;
  readonly state: ConsolidatedMetricsState;
  readonly closing_id: number | null;
  readonly metrics: MetricsAnswer | null;
}

/** The two paths of the route: one literal for the last-closing mode and the same literal with its window. */
export const consolidatedMetricsPath = '/api/closings/branches/metrics';

/** The words of the local refusal of a window the client cannot even express. */
const consolidatedInvalidRequestMessage = 'Consulta de métricas inválida.';

/** The transport failure of this screen, which is not the branch's metrics failing to be read. */
export const consolidatedUnavailable =
  'No se pudieron leer las métricas de las sucursales. Revisá la conexión e intentá de nuevo.';

/** The five keys a row publishes, exactly: a row that grew one is not a row this server wrote. */
const consolidatedRowKeys: readonly string[] = ['branch_location_id', 'branch_name', 'state',
  'closing_id', 'metrics'];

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

/** One row's keys: every published key and nothing beside them. */
function rowFields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const record = value as Record<string, unknown>;
  const published = Object.keys(record);
  if (published.length !== consolidatedRowKeys.length
    || consolidatedRowKeys.some(key => !Object.hasOwn(record, key))) {
    return invalidResponse();
  }
  return record;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.includes('\0') || !value.isWellFormed()) {
    return invalidResponse();
  }
  return value;
}

/**
 * The branch a row belongs to. The directory numbers its branches from the first one above the warehouse,
 * and its column is a smallint, so a row outside that range is not a branch this installation holds -- and
 * the warehouse itself is never a branch: it owns no drawer (S3).
 */
function branchID(value: unknown): number {
  if (!(value instanceof LosslessNumber) || !/^[1-9]\d*$/.test(value.toString())) {
    return invalidResponse();
  }
  const id = BigInt(value.toString());
  if (id < BigInt(closingFirstBranch) || id > BigInt(closingMaxBranch)) return invalidResponse();
  return Number(id);
}

/** The settlement a row names, or null when it names none (the calendar mode). */
function closingID(value: unknown): number | null {
  if (value === null) return null;
  if (!(value instanceof LosslessNumber) || !/^[1-9]\d*$/.test(value.toString())) {
    return invalidResponse();
  }
  const id = BigInt(value.toString());
  if (id > BigInt(Number.MAX_SAFE_INTEGER)) return invalidResponse();
  return Number(id);
}

/**
 * The branch's own metrics answer, decoded by the shared parser. The inner object is published as part of
 * this list, so it is rendered back to text with the same lossless writer and read by the one parser that
 * contract has: a row that fails its own identity is refused here exactly as the branch's screen refuses it
 * (S11), and no number is ever repaired, rounded or defaulted on the way to the screen.
 */
function metricsValue(value: unknown): MetricsAnswer {
  const raw = stringify(value);
  if (typeof raw !== 'string') return invalidResponse();
  try { return parseMetricsAnswer(raw); } catch { return invalidResponse(); }
}

/** One row: the branch, its state, and the read that state promises or denies. */
function rowValue(value: unknown): ConsolidatedBranchMetrics {
  const record = rowFields(value);
  const published = record.state;
  if (typeof published !== 'string'
    || !consolidatedStates.includes(published as ConsolidatedMetricsState)) {
    return invalidResponse();
  }
  const state = published as ConsolidatedMetricsState;
  const branch_location_id = branchID(record.branch_location_id);
  const branch_name = text(record.branch_name);
  const closing_id = closingID(record.closing_id);
  if (state === 'no_closing') {
    // A branch with no closing is that state and nothing else: a read or a document beside it would make
    // the row state two things at once, and a zero would read as a period in which nothing happened (S9).
    if (record.metrics !== null || closing_id !== null) return invalidResponse();
    return Object.freeze({ branch_location_id, branch_name, state, closing_id: null, metrics: null });
  }
  if (record.metrics === null) return invalidResponse();
  const metrics = metricsValue(record.metrics);
  // The closing a row states is the one its read came from: the settlement in the last-closing mode and
  // none in the calendar one, which names no document. A row that named another one would let the screen
  // print a period its numbers do not belong to (S4, S5b).
  if (closing_id !== metrics.period.closing_id) return invalidResponse();
  return Object.freeze({ branch_location_id, branch_name, state, closing_id, metrics });
}

/**
 * Parses one consolidated answer whole. The list is published in the installation's own order -- branch id
 * ascending -- and is never sorted here, so two reads of one installation place the same branches in the
 * same positions and a comparison is never between two different orders (S3, S10). An installation with no
 * live branch answers an empty list, which is a state of the screen and not a malformed answer (S12).
 */
export function parseConsolidatedMetrics(raw: string): readonly ConsolidatedBranchMetrics[] {
  const value = decode(raw);
  if (!Array.isArray(value)) return invalidResponse();
  const rows = value.map(rowValue);
  rows.forEach((row, index) => {
    if (index > 0 && rows[index - 1].branch_location_id >= row.branch_location_id) {
      return invalidResponse();
    }
  });
  return Object.freeze(rows);
}

// ---------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------

/**
 * The window of the calendar mode. Both bounds are mandatory and judged with the very rule the answers are
 * judged with, and the window has to have width, so a range the server would refuse is refused on the
 * screen before it becomes a request (S5b). The instants travel as they are: `encodeURI` is the shell's
 * guard against a separator, and every part of an RFC3339 instant -- `:`, `+`, `-`, `Z` -- is left as it is
 * because the server parses the raw query.
 */
export function consolidatedMetricsRangePath(from: string, to: string): string {
  if (typeof from !== 'string' || typeof to !== 'string'
    || !metricsInstantIsValid(from) || !metricsInstantIsValid(to)
    || Date.parse(from) >= Date.parse(to)) {
    throw new Error(consolidatedInvalidRequestMessage);
  }
  return `${consolidatedMetricsPath}?from=${encodeURI(from)}&to=${encodeURI(to)}`;
}

// ---------------------------------------------------------------------------------
// The words of a failure
// ---------------------------------------------------------------------------------

/**
 * The sentence the screen states for one refusal. Every code keeps the words the rest of the application
 * already uses, except the transport failure: what could not be read here is the metrics of every branch,
 * not those of one.
 */
export function consolidatedProblem(code: MetricsErrorCode): string {
  return code === 'network' ? consolidatedUnavailable : metricsErrorMessages[code];
}

// ---------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------

export function createConsolidatedMetricsAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  /** One read of the consolidated collection: only its own 200 JSON answer is evidence about the branches. */
  async function read(path: string, signal?: AbortSignal):
    Promise<readonly ConsolidatedBranchMetrics[]> {
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store',
        signal });
      raw = await reply.text();
    } catch (error) {
      if (error instanceof MetricsAPIError) throw error;
      throw metricsTransportFailure(error, signal);
    }
    const malformed = () => new MetricsAPIError('invalid_response', reply.status);
    // A proxy page or a non-JSON body is never evidence about the branches.
    if (!metricsJSONContentType.test(reply.headers.get('Content-Type') ?? '')) throw malformed();
    if (reply.status !== 200) {
      let code: MetricsErrorCode;
      try { code = parseMetricsError(raw, reply.status); } catch { throw malformed(); }
      throw new MetricsAPIError(code, reply.status);
    }
    try { return parseConsolidatedMetrics(raw); } catch { throw malformed(); }
  }

  return {
    /** The most recent settlement every live branch signed, each with its own cut. */
    lastClosing(signal?: AbortSignal) { return read(consolidatedMetricsPath, signal); },

    /**
     * What every live branch did inside one calendar window, whether or not it settled in it. A window the
     * client cannot express is refused here, as the same rejected read, and never becomes a request.
     */
    async range(from: string, to: string, signal?: AbortSignal) {
      let path: string;
      try { path = consolidatedMetricsRangePath(from, to); } catch {
        throw new MetricsAPIError('invalid_request', null);
      }
      return read(path, signal);
    },
  };
}

export type ConsolidatedMetricsAPI = ReturnType<typeof createConsolidatedMetricsAPI>;
