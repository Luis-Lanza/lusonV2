import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import { createHttp } from '../../shared/http';

// The live counter of the stock of the session's own location (S7, S8). It is one aggregate read of
// the inventory contract, and it is the whole low stock of that location: the contract states no
// location, no query and no resource below itself, because the assigned one is the only one it
// answers. Nothing here may depend on the tab the inventory screen is consulting.
//
// The three counters are the decimal text this endpoint already answers with -- the representation the
// transfers counter beside it uses -- exactly as it writes them: a sign, a fraction, an exponent, a padded
// spelling or a value past int64 is never one of them, and a JSON number token is not an alias for the text.

/** The one resource of this contract: the counter has no identity below it. */
export const lowStockCountPath = '/api/inventory/low-stock/counts';
/** The bound of the counter the server writes: an int64, never a float and never a negative. */
const maxInt64 = 9223372036854775807n;

/** The three counters of the location: one per class, and the total beside them. */
export interface LowStockCounts {
  readonly battery: bigint;
  readonly other: bigint;
  readonly total: bigint;
}

/** Every code this contract can answer with, including the transport ones. */
export type LowStockCountErrorCode = 'invalid_request' | 'unauthenticated' | 'forbidden'
  | 'password_change_required' | 'not_found' | 'method_not_allowed' | 'service_unavailable'
  | 'invalid_response' | 'network' | 'aborted';

/** One refused read: the code and the status the server answered, when there was one. */
export class LowStockCountAPIError extends Error {
  constructor(public readonly code: LowStockCountErrorCode, public readonly status: number | null = null) {
    super(code); this.name = 'LowStockCountAPIError';
  }
}

/** Admitted error envelope per HTTP status; nothing else may reach the panel. */
const admittedErrors: ReadonlyMap<number, readonly LowStockCountErrorCode[]> = new Map([
  [400, ['invalid_request']],
  [401, ['unauthenticated']],
  [403, ['forbidden', 'password_change_required']],
  [404, ['not_found']],
  [405, ['method_not_allowed']],
  [503, ['service_unavailable']],
]);

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }

function decode(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}

// The canonical spelling of one counter, which is also the spelling the server writes: no sign, no
// leading zero beyond the zero itself, no fraction and no exponent.
const canonicalCounter = /^(0|[1-9]\d*)$/;

/** One counter of the answer, read exactly as the server writes it: the decimal text of an int64. */
function storedCounter(value: unknown): bigint {
  if (typeof value !== 'string' || value.length > 19 || !canonicalCounter.test(value)) return invalidResponse();
  const exact = BigInt(value);
  if (exact > maxInt64) return invalidResponse();
  return exact;
}

/**
 * Parses the answer strictly: exactly the three counters of the contract, and nothing else. A body
 * that grew a key, drops one or spells a counter another way is not an answer this server wrote, so
 * it is never evidence about the stock of the location.
 */
export function parseLowStockCounts(raw: string): LowStockCounts {
  const value = decode(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 3
    || !Object.hasOwn(record, 'battery_count') || !Object.hasOwn(record, 'other_count')
    || !Object.hasOwn(record, 'total_count')) {
    return invalidResponse();
  }
  const battery = storedCounter(record.battery_count);
  const other = storedCounter(record.other_count);
  const total = storedCounter(record.total_count);
  // The total is the sum of its two classes: a total that disagrees is not this server's answer.
  if (total !== battery + other) return invalidResponse();
  return Object.freeze({ battery, other, total });
}

/** One rejected read: only the house envelope, and only for the admitted status. */
export function parseLowStockCountError(raw: string, status: number): LowStockCountErrorCode {
  const admitted = admittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const value = decode(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const envelope = value as Record<string, unknown>;
  if (Object.keys(envelope).length !== 1) return invalidResponse();
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as LowStockCountErrorCode)) return invalidResponse();
  return code as LowStockCountErrorCode;
}

export function createLowStockCountAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);
  return {
    /**
     * Reads the counter of the session's own location. The read carries the passive badge of every
     * background read of this application, so the badge never keeps a session alive on its own, and it
     * names no location: the assigned one is the only one this contract answers.
     */
    async read(signal?: AbortSignal): Promise<LowStockCounts> {
      const outcome = await http.send({ path: lowStockCountPath, signal,
        // The badge reads in the background: a passive read never slides the session, exactly like the
        // counter of the guarantee section beside it.
        headers: { 'X-Luson-Passive': '1' } });
      if (outcome.kind === 'refused') throw new LowStockCountAPIError('invalid_request', null);
      if (outcome.kind === 'transport') throw new LowStockCountAPIError(outcome.failure, null);
      const malformed = () => new LowStockCountAPIError('invalid_response', outcome.status);
      // A proxy page or a non-JSON body is never evidence about the stock.
      if (!outcome.json) throw malformed();
      if (outcome.status !== 200) {
        let code: LowStockCountErrorCode;
        try { code = parseLowStockCountError(outcome.raw, outcome.status); } catch { throw malformed(); }
        throw new LowStockCountAPIError(code, outcome.status);
      }
      try { return parseLowStockCounts(outcome.raw); } catch { throw malformed(); }
    },
  };
}

export type LowStockCountAPI = ReturnType<typeof createLowStockCountAPI>;
