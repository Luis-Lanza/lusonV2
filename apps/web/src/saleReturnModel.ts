/**
 * The return of a sale, decided by the counter: what a row offers, the money that comes back,
 * the motive of the document, the key of one attempt and the words of every refusal.
 *
 * Nothing here talks to the server and nothing here parses a response: the two decisions that
 * belong to the server -- the window of the month (S5) and how much the sale still holds (S15) --
 * are read from the answers the page and the detail publish, never computed twice and never derived
 * from the clock of the machine that draws the screen. Money stays integer cents from end to end, as
 * it does everywhere else in the counter.
 */

import { moneyCents } from './pointOfSaleModel';
import { newTransferRetryKey } from './transferModel';
import type {
  SaleDetail, SaleDetailLine, SalesErrorCode, SaleReturnDocument, SaleReturnErrorCode, SaleReturnKind,
  SaleReturnLineInput, SaleReturnRowState, SaleReturnStatus,
} from './salesAPI';

/** The motive is a document of its own: from one to five hundred characters, trimmed (S16). */
export const saleReturnMaxReason = 500;

/** The exact shape the contract admits for the idempotency key of one return. */
export const saleReturnKeyShape: RegExp = /^[A-Za-z0-9_-]{16,128}$/;

// ---------------------------------------------------------------------------------
// What the row offers
// ---------------------------------------------------------------------------------

/**
 * The offer of one sale: nothing to offer and why, the whole sale coming back or a part of it,
 * or only the part of it, because a cancellation is the only return of its sale (S1).
 */
export type SaleReturnOffer =
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'whole-or-part' }
  | { readonly kind: 'part-only' };

/** A detail published before the returns key existed: no deadline, so the screen does not guess (S5). */
export const saleReturnUnknownReason = 'El servidor no publicó el estado de devoluciones de esta venta: no se ofrece devolverla.';

/** The month of the sale is the server's answer: thirty running days, and then nothing (S5). */
export const saleReturnExpiredReason = 'Pasó el mes desde la venta: la devolución ya no se puede hacer.';

/** Nothing is left of the sale, so there is nothing to offer (S15). */
export const saleReturnCompleteReason = 'La venta ya se devolvió entera: no queda nada por devolver.';

export function saleReturnOffer(status: SaleReturnStatus | null): SaleReturnOffer {
  if (status === null) return { kind: 'none', reason: saleReturnUnknownReason };
  if (status.fully_returned) return { kind: 'none', reason: saleReturnCompleteReason };
  if (status.expired) return { kind: 'none', reason: saleReturnExpiredReason };
  // S1: a cancellation is the only return of its sale, so once a partial one exists the counter
  // states the rest of the sale and never a second total.
  const partial = status.lines.some(line => line.returned > 0);
  return { kind: partial ? 'part-only' : 'whole-or-part' };
}

/**
 * What a row of the history knows about its own return: the state the page publishes and, when the
 * sale was already unfolded, what its detail stated. Both are the server's answer for the same sale
 * and a sale only ever returns more, so the row reads the larger money and the sale that either of
 * them says is whole is whole (S15); the month of the sale is the same direction, because either
 * answer that says it is over is the one the door would act on (S5). Nothing here counts a quantity
 * nor remembers a return.
 */
export function saleReturnRowState(published: SaleReturnRowState | null,
  known: SaleReturnStatus | null): SaleReturnRowState | null {
  if (published === null) return known;
  if (known === null) return published;
  const returned_amount = moneyCents(known.returned_amount) > moneyCents(published.returned_amount)
    ? known.returned_amount : published.returned_amount;
  return Object.freeze({ returned_amount,
    fully_returned: published.fully_returned || known.fully_returned,
    expired: published.expired || known.expired });
}

/**
 * What the row of one sale offers, from the state the page publishes (S13, S15). A sale that came back
 * whole offers nothing; a sale past its month offers the reason instead of the act, because the month is
 * the server's fact and the row decides it before opening anything (S5); and a page published before the
 * key says nothing about the return, so the row keeps offering the modal, which reads the sale and
 * refuses what it no longer holds.
 */
export function saleReturnRowOffer(state: SaleReturnRowState | null): SaleReturnOffer {
  if (state !== null && state.fully_returned) return { kind: 'none', reason: saleReturnCompleteReason };
  if (state !== null && state.expired) return { kind: 'none', reason: saleReturnExpiredReason };
  return { kind: state !== null && moneyCents(state.returned_amount) > 0n ? 'part-only' : 'whole-or-part' };
}

/**
 * How the row of one sale reads: returned whole, out of the month of the sale, a part came back, or
 * nothing at all (S5, S15). A sale that came back whole reads as returned even when its month is over.
 */
export function saleReturnRowPosition(state: SaleReturnRowState | null): string | null {
  if (state !== null && state.fully_returned) return 'Devuelta';
  if (state !== null && state.expired) return 'Fuera de plazo';
  if (state !== null && moneyCents(state.returned_amount) > 0n) return 'Devolución parcial';
  return null;
}

// ---------------------------------------------------------------------------------
// The money of the return
// ---------------------------------------------------------------------------------

/** What the modal needs of the sale to state a return: its frozen prices and its total (S14). */
export type SaleReturnSource = Pick<SaleDetail, 'total' | 'lines'>;

function invalidReturn(): never { throw new Error('Devolución inválida.'); }

/** The money of the whole sale coming back: the total the document froze (S2, S14). */
export function wholeReturnCents(detail: SaleReturnSource): bigint {
  return moneyCents(detail.total);
}

/**
 * The money of the chosen quantities, at the price the sale was sold for (S14): never the price
 * of the catalogue today, and always integer cents of the lines the sale froze (S18).
 */
export function returnAmountCents(detail: SaleReturnSource,
  selection: readonly SaleReturnLineInput[]): bigint {
  if (selection.length < 1 || selection.length > detail.lines.length) return invalidReturn();
  const seen = new Set<number>();
  let cents = 0n;
  for (const chosen of selection) {
    if (!Number.isInteger(chosen.variant_id) || !Number.isInteger(chosen.quantity)) return invalidReturn();
    if (seen.has(chosen.variant_id)) return invalidReturn();
    seen.add(chosen.variant_id);
    const line = detail.lines.find(candidate => candidate.variant_id === chosen.variant_id);
    if (!line) return invalidReturn();
    if (chosen.quantity < 1 || chosen.quantity > line.quantity) return invalidReturn();
    cents += moneyCents(line.unit_price) * BigInt(chosen.quantity);
  }
  return cents;
}

/** The rules the cashier has to satisfy to state a partial return (S15). */
export const saleReturnEmptySelectionMessage = 'Elegí al menos una unidad para devolver.';
export const saleReturnSelectionMessage =
  'Revisá las cantidades: cada línea lleva entre 0 y lo que queda por devolver.';

/**
 * The lines the counter chose, from the quantities on screen and what the sale still holds. A
 * zero is a line that does not come back, and a quantity the sale no longer holds is refused
 * here, before it reaches the server.
 */
export function chosenReturnLines(status: SaleReturnStatus,
  typed: Readonly<Record<number, string>>): readonly SaleReturnLineInput[] {
  const lines: SaleReturnLineInput[] = [];
  for (const line of status.lines) {
    const raw = typed[line.variant_id];
    if (raw === undefined) continue;
    const written = typeof raw === 'string' ? raw.trim() : invalidReturn();
    if (written === '') continue;
    if (!/^(0|[1-9]\d*)$/.test(written)) return invalidReturn();
    const quantity = Number(written);
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > line.remaining) return invalidReturn();
    if (quantity === 0) continue;
    lines.push(Object.freeze({ variant_id: line.variant_id, quantity }));
  }
  return Object.freeze(lines);
}

// ---------------------------------------------------------------------------------
// The motive and the key of one attempt
// ---------------------------------------------------------------------------------

/** A session without its token signs nothing: the mutation guard of the collection refuses it. */
export const saleReturnSessionMessage = 'La sesión no está activa: no se puede firmar la devolución. Volvé a iniciar sesión.';

/** The rules of the motive, in the words the cashier reads (S16). */
export const saleReturnReasonMessage = `El motivo es obligatorio: escribí entre 1 y ${saleReturnMaxReason} caracteres.`;
export const saleReturnKeyMessage = 'No se pudo generar una clave segura para esta devolución. No se envió nada.';

/** The motive exactly as it is sent and persisted: trimmed, and between one and five hundred (S16). */
export function canonicalReturnReason(reason: string): string {
  if (typeof reason !== 'string' || !reason.isWellFormed()) return invalidReturn();
  const trimmed = reason.trim();
  if (trimmed === '' || trimmed.includes('\0') || Array.from(trimmed).length > saleReturnMaxReason) {
    return invalidReturn();
  }
  return trimmed;
}

/** A key of one attempt, minted the way the rest of the branch mints its own (S16). */
export function newSaleReturnKey(source: Pick<Crypto, 'getRandomValues'> | undefined = globalThis.crypto): string {
  return newTransferRetryKey(source);
}

/** One intent of the counter: the sale, the kind, the motive and the lines it states. */
export interface SaleReturnIntent {
  readonly sale_id: number;
  readonly kind: SaleReturnKind;
  readonly reason: string;
  readonly lines: readonly SaleReturnLineInput[];
}

/** One attempt of one intent: the key travels with the intent it was minted for (S16). */
export interface SaleReturnAttempt {
  readonly intent: SaleReturnIntent;
  readonly operation_key: string;
}

/** True when two intents state the same document, so a retry replays instead of duplicating. */
export function sameSaleReturnIntent(left: SaleReturnIntent, right: SaleReturnIntent): boolean {
  if (left.sale_id !== right.sale_id || left.kind !== right.kind || left.reason !== right.reason) return false;
  if (left.lines.length !== right.lines.length) return false;
  return left.lines.every((line, index) => {
    const other = right.lines[index];
    return line.variant_id === other.variant_id && line.quantity === other.quantity;
  });
}

/**
 * The attempt of this intent: the same intent keeps the key it already has, so an uncertain
 * retry answers the document already stated; a fresh intent mints a new one (S16).
 */
export function saleReturnAttempt(previous: SaleReturnAttempt | null, intent: SaleReturnIntent,
  mint: () => string = () => newSaleReturnKey()): SaleReturnAttempt {
  if (previous !== null && sameSaleReturnIntent(previous.intent, intent)) return previous;
  const operation_key = mint();
  if (typeof operation_key !== 'string' || !saleReturnKeyShape.test(operation_key)) return invalidReturn();
  return Object.freeze({ intent: Object.freeze({ sale_id: intent.sale_id, kind: intent.kind,
    reason: intent.reason, lines: Object.freeze([...intent.lines]) }), operation_key });
}

/** True when the refusal wrote nothing, so the next attempt is a fresh intent with its own key. */
export function saleReturnFailureIsFinal(code: SalesErrorCode): boolean {
  return code !== 'network' && code !== 'aborted' && code !== 'service_unavailable' && code !== 'invalid_response';
}

// ---------------------------------------------------------------------------------
// The words of a refusal
// ---------------------------------------------------------------------------------

/**
 * The Spanish sentence of every refusal a return can answer. Each code keeps its own words,
 * because a counter that cannot tell a month that closed from a till that cannot pay can only
 * guess, and every refusal states that nothing was registered.
 */
export const saleReturnMessages: Record<SaleReturnErrorCode, string> = {
  invalid_request: 'El servidor rechazó la devolución: revisá el motivo, las cantidades y la clave. No se registró nada.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se registró nada.',
  forbidden: 'No podés devolver desde esta cuenta: la devolución la hace el cajero de la sucursal. No se registró nada.',
  not_found: 'La venta no existe o no es de esta sucursal.',
  method_not_allowed: 'El servidor no admite esa operación.',
  branch_frozen: 'La sucursal está congelada por una rendición abierta: no se devuelve hasta que la rendición se cierre. No se registró nada.',
  cancellation_only: 'La venta ya tiene una devolución parcial: se devuelve el resto por partes, no se cancela entera. No se registró nada.',
  drawer_insufficient: 'El cajón no tiene la plata de esta devolución: no se puede devolver más de lo que hay. No se registró nada.',
  retry_conflict: 'La clave de esta devolución ya registró otro documento. Revisá la devolución e intentá de nuevo: no se registró nada nuevo.',
  return_exceeds_remaining: 'La venta no tiene más unidades de esa línea: revisá las cantidades. No se registró nada.',
  return_price_mismatch: 'La devolución no cierra con el precio al que se vendió: no se registró nada.',
  return_total_mismatch: 'La plata de la devolución no cierra con sus líneas: no se registró nada.',
  return_units_mismatch: 'Las unidades de la devolución no cierran con sus líneas: no se registró nada.',
  return_window_closed: 'Pasó el mes desde la venta: la devolución ya no se puede hacer. No se registró nada.',
  sale_without_units: 'La venta se emitió antes de que el punto de venta registrara las series: no tiene unidades para devolver. No se registró nada.',
  unit_already_returned: 'Una batería de la venta ya volvió al mostrador: cada unidad se devuelve una sola vez. No se registró nada.',
  unit_under_claim: 'Una batería está retenida por un reclamo de garantía abierto: no se devuelve mientras el reclamo siga abierto. No se registró nada.',
  service_unavailable: 'El servicio no está disponible. No pudimos confirmar la devolución.',
  invalid_response: 'La respuesta del servidor no es válida. No pudimos confirmar la devolución.',
  network: 'No se pudo conectar con el servidor. Revisá la conexión e intentá de nuevo.',
  aborted: 'La operación se interrumpió. Revisá la conexión e intentá de nuevo.',
};

/** The refusals that single out one battery of the sale, named by the serial the seller read (S7). */
const serialRefusalSentences: Partial<Record<SaleReturnErrorCode, (serial: string) => string>> = {
  unit_under_claim: serial =>
    `La batería ${serial} está retenida por un reclamo de garantía abierto: no se devuelve mientras el reclamo siga abierto. No se registró nada.`,
  unit_already_returned: serial =>
    `La batería ${serial} ya volvió al mostrador: cada unidad se devuelve una sola vez. No se registró nada.`,
};

/**
 * The sentence of a refusal, with the battery the server named or the line the cashier has to
 * fix. A refusal that could not name either keeps its own words instead of inventing a value.
 */
export function saleReturnRefusal(code: SalesErrorCode,
  refusal: { readonly serial?: string | null; readonly label?: string | null } = {}): string {
  // A code of another route never reaches a return, but an answer this screen cannot name still
  // says something true instead of rendering an empty sentence.
  if (!Object.hasOwn(saleReturnMessages, code)) return saleReturnMessages.invalid_response;
  const known = code as SaleReturnErrorCode;
  const serial = typeof refusal.serial === 'string' && refusal.serial !== '' ? refusal.serial : null;
  const sentence = serialRefusalSentences[known];
  if (serial !== null && sentence) return sentence(serial);
  const label = typeof refusal.label === 'string' && refusal.label !== '' ? refusal.label : null;
  if (label !== null && known === 'return_exceeds_remaining') {
    return `La venta ya no tiene más unidades de ${label}: revisá las cantidades. No se registró nada.`;
  }
  return saleReturnMessages[known];
}

/** One line of the sale, named the way the counter reads the rest of its catalogue. */
export function saleReturnLineLabel(line: Pick<SaleDetailLine, 'variant_id' | 'brand' | 'model' | 'identity'>): string {
  if (line.identity) return line.identity.name;
  const battery = [line.brand, line.model].filter(part => typeof part === 'string' && part !== '').join(' ');
  return battery === '' ? `variante ${line.variant_id}` : battery;
}
