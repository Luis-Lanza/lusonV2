import { LosslessNumber, parse as parseJSON } from 'lossless-json';

// The global pair of low stock thresholds (S1): one counter for every battery and one
// for every product that is not a battery. It is one pair for the whole installation,
// so this contract knows one path and no location, no branch and no catalogue entry:
// there is no resource below the pair.
//
// Both counters are canonical non-negative decimal integers, exactly the shape the
// server's decoder admits: a sign, a fraction, an exponent, a padded spelling, a text
// value or a boolean is never an alias for one of these integers.

/** The pair as the server answers it and as a write sends it. */
export interface CatalogThresholds {
  /** The battery threshold: 0 admits a battery that is physically out of stock. */
  readonly battery: number;
  /** The threshold of every product whose kind is not a battery. */
  readonly other: number;
}

/** The pair while it is being typed: both boxes are strings, as the operator left them. */
export interface CatalogThresholdsDraft { readonly battery: string; readonly other: string }

/** The one resource of this contract: the pair has no identity below it. */
export const catalogThresholdsPath = '/api/inventory/thresholds';
/** The bound of the `integer` column, so an impossible counter is refused before it travels. */
export const catalogThresholdsMax = 2_147_483_647;

/** Every code this contract can answer with, including the transport ones. */
export type CatalogThresholdsErrorCode = 'invalid_request' | 'unauthenticated' | 'forbidden'
  | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

export const catalogThresholdsLoadUnavailable =
  'No se pudieron consultar los umbrales de stock bajo. Revisá la conexión e intentá de nuevo.';

/** Every refusal keeps its own words, never a generic failure. */
export const catalogThresholdsErrorMessages: Record<CatalogThresholdsErrorCode, string> = {
  invalid_request: 'El servidor rechazó los umbrales: revisá los dos números. No se guardó nada.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se guardó nada.',
  forbidden: 'No tenés permiso para administrar los umbrales del catálogo. No se guardó nada.',
  service_unavailable: 'El servicio del catálogo no está disponible. Conservamos lo que escribiste para reintentar.',
  invalid_response: 'La respuesta del servidor no es válida. Conservamos lo que escribiste: no se guardó nada.',
  network: 'No se pudo conectar con el servidor. Conservamos lo que escribiste para reintentar.',
  aborted: 'La operación se interrumpió. Conservamos lo que escribiste para reintentar.',
};

/** The client-side mirror of the server rule, worded for the person filling the form. */
export const catalogThresholdsIntegerMessage =
  'Los dos umbrales son enteros mayores o iguales a cero: no admiten signo, decimales ni campos vacíos.';

/** Admitted error envelope per HTTP status; nothing else may reach the UI. */
export const catalogThresholdsAdmittedErrors: ReadonlyMap<number, readonly CatalogThresholdsErrorCode[]> = new Map([
  [400, ['invalid_request']],
  [401, ['unauthenticated']],
  [403, ['forbidden']],
  [503, ['service_unavailable']],
]);

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }
function invalidDraft(): never { throw new Error('Umbrales inválidos.'); }

function decode(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}

// The canonical spelling of one counter, which is also the spelling the server writes:
// no sign, no leading zero beyond the zero itself, no fraction and no exponent.
const canonicalCounter = /^(0|[1-9]\d*)$/;

/** One counter of the stored pair, read exactly as the server writes it. */
function storedCounter(value: unknown): number {
  if (!(value instanceof LosslessNumber)) return invalidResponse();
  const raw = value.toString();
  if (!canonicalCounter.test(raw)) return invalidResponse();
  const exact = BigInt(raw);
  if (exact > BigInt(catalogThresholdsMax)) return invalidResponse();
  return Number(exact);
}

/**
 * Parses the pair strictly: exactly the two counters of the contract, and nothing else.
 * A pair that grew a key, drops one or spells it another way is not an answer this
 * server wrote, so it is never evidence about the thresholds.
 */
export function parseCatalogThresholds(raw: string): CatalogThresholds {
  const value = decode(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 2
    || !Object.hasOwn(record, 'battery_threshold') || !Object.hasOwn(record, 'other_threshold')) {
    return invalidResponse();
  }
  return Object.freeze({
    battery: storedCounter(record.battery_threshold),
    other: storedCounter(record.other_threshold),
  });
}

/** One typed counter: the exact integer the operator wrote, or a refusal. */
function typedCounter(text: unknown): number {
  if (typeof text !== 'string' || !canonicalCounter.test(text)) return invalidDraft();
  const exact = BigInt(text);
  if (exact > BigInt(catalogThresholdsMax)) return invalidDraft();
  return Number(exact);
}

/** One counter of a write: an integer of the admitted range, or a refusal. */
function writtenCounter(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > catalogThresholdsMax) {
    return invalidDraft();
  }
  return value;
}

/** Freezes the exact body of the write: both counters, canonical and in the contract's order. */
export function canonicalCatalogThresholds(input: CatalogThresholds): CatalogThresholds {
  return Object.freeze({ battery: writtenCounter(input.battery), other: writtenCounter(input.other) });
}

export type CatalogThresholdsValidation =
  | { readonly valid: true; readonly input: CatalogThresholds }
  | { readonly valid: false; readonly message: string };

/**
 * Validates the typed pair and returns either the exact body or the message to show:
 * a negative value, a fraction and an empty box are refused here, so they never leave
 * the screen and never reach a statement.
 */
export function validateCatalogThresholdsDraft(draft: CatalogThresholdsDraft): CatalogThresholdsValidation {
  try {
    return { valid: true, input: canonicalCatalogThresholds({
      battery: typedCounter(draft.battery), other: typedCounter(draft.other),
    }) };
  } catch {
    return { valid: false, message: catalogThresholdsIntegerMessage };
  }
}

/** The draft the block shows for a pair it has in hand. */
export function catalogThresholdsDraftOf(pair: CatalogThresholds): CatalogThresholdsDraft {
  return { battery: String(pair.battery), other: String(pair.other) };
}

/** Whether a stored pair is exactly the pair this client wrote: nothing else is evidence. */
export function matchesCatalogThresholds(written: CatalogThresholds, stored: CatalogThresholds): boolean {
  return written.battery === stored.battery && written.other === stored.other;
}

/** One rejected write: only the house envelope, and only for the admitted status. */
export function parseCatalogThresholdsError(raw: string, status: number): CatalogThresholdsErrorCode {
  const admitted = catalogThresholdsAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const value = decode(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const envelope = value as Record<string, unknown>;
  if (Object.keys(envelope).length !== 1) return invalidResponse();
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as CatalogThresholdsErrorCode)) return invalidResponse();
  return code as CatalogThresholdsErrorCode;
}
