/**
 * The model of the warehouse's dispatch audit: the filter the screen holds, the read that filter names, and
 * the two words the row decides for itself -- the state and the acta (S4, S5, S6, S7, S12).
 *
 * The filter is the whole state of the screen and it is the only thing that produces a read: the state, the
 * two branches, the two independent date windows -- creation and dispatch, stated together or apart -- the
 * page and its size. Every change of a filter goes back to the first page, because a page two of another
 * filter is a page nobody asked for.
 *
 * The acta is decided here and nowhere else, from the two facts the contract publishes -- the state and the
 * dispatch instant -- because the server deliberately publishes no "acta available" flag (S5). The rule is
 * the one the participant screen already states: there is paper only when the merchandise left, so only an
 * `in_transit` or `received` transfer WITH a dispatch instant has one; everything else keeps the button
 * disabled with its reason written beside it.
 */
import {
  warehouseTransferPageSizes, warehouseTransferStatuses,
  type WarehouseTransferKind, type WarehouseTransferQuery, type WarehouseTransferRecord,
  type WarehouseTransferStatus,
} from './warehouseTransfersAPI';

/**
 * The state filter's options: the six states of the contract in the product's own words, plus the one
 * option that names none of them (S6). «Anulada» is the word the ledger and the transfer screens already
 * use for a cancelled document.
 */
export const warehouseStatusOptions: readonly (readonly [WarehouseTransferStatus | 'all', string])[] = [
  ['all', 'Todos'],
  ['pending', 'Pendiente'],
  ['approved', 'Aprobada'],
  ['rejected', 'Rechazada'],
  ['in_transit', 'En tránsito'],
  ['received', 'Recibida'],
  ['cancelled', 'Anulada'],
];

/** One state in words, in the same register the selector offers it. */
const warehouseStatusNames: Readonly<Record<WarehouseTransferStatus, string>> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  rejected: 'Rechazada',
  in_transit: 'En tránsito',
  received: 'Recibida',
  cancelled: 'Anulada',
};

export const warehouseStatusName = (status: WarehouseTransferStatus): string => warehouseStatusNames[status];

/**
 * The kind of one transfer in the words the dispatch acta and the detail already print
 * (`TransferDispatchAct.kindLabels`), so one screen does not invent a second name for the same token. It is
 * not a filter of this screen -- S6 names four and the kind is not one of them -- so it is a column and
 * nothing else.
 */
const warehouseKindNames: Readonly<Record<WarehouseTransferKind, string>> = {
  request_stock: 'Pedido de stock',
  send_to_warehouse: 'Envío al almacén',
  direct_shipment: 'Envío directo',
};

/**
 * The state class of a row: the pair of colours the rest of the shell already states for the same words, so
 * a received transfer reads green here exactly as it does on the branch's own screen, and the colour is
 * never the only mark -- the state is always written beside it.
 */
export type WarehouseStatusMark = 'ok' | 'approved' | 'transit' | 'rejected' | 'quiet';

const warehouseStatusMarks: Readonly<Record<WarehouseTransferStatus, WarehouseStatusMark>> = {
  received: 'ok', approved: 'approved', in_transit: 'transit', rejected: 'rejected',
  pending: 'quiet', cancelled: 'quiet',
};

export const warehouseStatusMark = (status: WarehouseTransferStatus): WarehouseStatusMark =>
  warehouseStatusMarks[status];

/**
 * The kind column: the transfer domain's three tokens, in the words the acta already prints, and never a
 * product family the contract does not publish.
 */
export const warehouseKindName = (kind: WarehouseTransferKind): string => warehouseKindNames[kind];

/** The page size every read of this screen starts with: the contract's own default (S8). */
export const warehouseAuditDefaultPageSize = 25;

/** The page sizes the selector offers, the three the contract admits. */
export const warehouseAuditPageSizes: readonly number[] = warehouseTransferPageSizes;

/**
 * One selection of the whole filter: the state, both branches, the two days of each of the two date windows --
 * creation and dispatch, independent of each other and intersecting (S7, S12) -- the page and its size. It is
 * frozen and replaced whole, so a read is always asked for one consistent selection.
 */
export interface WarehouseAuditSelection {
  readonly status: WarehouseTransferStatus | 'all';
  readonly origin: number | 'all';
  readonly destination: number | 'all';
  readonly desde: string;
  readonly hasta: string;
  /** The dispatch window: the same two days, in the same shape, and independent of the creation pair. */
  readonly desdeDespacho: string;
  readonly hastaDespacho: string;
  readonly page: number;
  readonly page_size: number;
}

/** The default of the screen and of the endpoint: every state, every branch, no range, the first page. */
export const defaultWarehouseAuditSelection: WarehouseAuditSelection = Object.freeze({
  status: 'all', origin: 'all', destination: 'all', desde: '', hasta: '',
  desdeDespacho: '', hastaDespacho: '',
  page: 1, page_size: warehouseAuditDefaultPageSize,
});

/** The day an operator types in the browser's own date control. */
const warehouseDayShape = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether a typed day is a day the calendar really has, and never a rolled-over 30 February. */
export function warehouseDayIsValid(day: string): boolean {
  const match = warehouseDayShape.exec(day);
  if (!match) return false;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(at)) return false;
  return new Date(at).toISOString().slice(0, 10) === day;
}

/**
 * One pair of typed days as the window it states, or null while the pair cannot be read: a day the calendar
 * does not hold, a pair that is inverted, or two ends that do not describe a stretch of time. It is the ONE
 * rule of the two windows (S7, S12): an absent pair is no window at all, and each end alone leaves the other
 * side open. An instant where a day was expected is refused by the day check itself, so the screen never has
 * to know how the server composes the window.
 */
function warehouseWindow(pair: { readonly from: string; readonly until: string }):
  { readonly from: string | null; readonly until: string | null } | null {
  if (pair.from !== '' && !warehouseDayIsValid(pair.from)) return null;
  if (pair.until !== '' && !warehouseDayIsValid(pair.until)) return null;
  if (pair.from !== '' && pair.until !== '' && pair.from > pair.until) return null;
  return { from: pair.from === '' ? null : pair.from, until: pair.until === '' ? null : pair.until };
}

/**
 * The read one selection names, or null while either date window cannot be read: a read is only ever asked for
 * windows with width, and the builder refuses the rest before it becomes a request (S6, S7, S12). The days
 * travel as the calendar days the server reads; it is the server that places them on the Bolivia calendar, so
 * the screen never composes an instant of its own -- the dispatch pair obeys the creation pair's rule instead
 * of a second one.
 */
export function warehouseAuditQuery(
  selection: WarehouseAuditSelection,
): WarehouseTransferQuery | null {
  const created = warehouseWindow({ from: selection.desde, until: selection.hasta });
  if (created === null) return null;
  const dispatched = warehouseWindow({
    from: selection.desdeDespacho, until: selection.hastaDespacho,
  });
  if (dispatched === null) return null;
  return {
    status: selection.status,
    origin: selection.origin,
    destination: selection.destination,
    created_from: created.from,
    created_until: created.until,
    dispatched_from: dispatched.from,
    dispatched_until: dispatched.until,
    page: selection.page,
    page_size: selection.page_size,
  };
}

/**
 * The refusal of a creation range the operator has not finished typing, or of one that has no width. It is the
 * only thing the screen has to say until that range can be read.
 */
export function warehouseRangeProblem(selection: WarehouseAuditSelection): string {
  const pair = { from: selection.desde, until: selection.hasta };
  if (pair.from === '' && pair.until === '') return '';
  if (pair.from !== '' && !warehouseDayIsValid(pair.from)) {
    return 'La fecha «desde» no es un día del calendario.';
  }
  if (pair.until !== '' && !warehouseDayIsValid(pair.until)) {
    return 'La fecha «hasta» no es un día del calendario.';
  }
  if (warehouseWindow(pair) === null) return 'La fecha de inicio no puede ser posterior a la de fin.';
  return '';
}

/**
 * The refusal of the dispatch window, in the creation window's own shape and with its own words: the two
 * refusals are never the same sentence, so a reader -- and the screen -- can tell which window is refused.
 */
export function warehouseDispatchRangeProblem(selection: WarehouseAuditSelection): string {
  const pair = { from: selection.desdeDespacho, until: selection.hastaDespacho };
  if (pair.from === '' && pair.until === '') return '';
  if (pair.from !== '' && !warehouseDayIsValid(pair.from)) {
    return 'La fecha «desde» del despacho no es un día del calendario.';
  }
  if (pair.until !== '' && !warehouseDayIsValid(pair.until)) {
    return 'La fecha «hasta» del despacho no es un día del calendario.';
  }
  if (warehouseWindow(pair) === null) {
    return 'La fecha de inicio del despacho no puede ser posterior a la de fin.';
  }
  return '';
}

/** Every refusal on screen at once, so an unreadable window never hides the other one (S7, S12). */
export function warehouseProblems(selection: WarehouseAuditSelection): readonly string[] {
  return [warehouseRangeProblem(selection), warehouseDispatchRangeProblem(selection)]
    .filter(problem => problem !== '');
}

/** A day of the contract as the screen prints it: `DD/MM/YYYY`. */
export function warehouseDayLabel(day: string): string {
  const match = warehouseDayShape.exec(day);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : day;
}

/**
 * A pair of typed days as the screen prints it: the two days, one of them alone when only one was typed, and
 * nothing at all when the pair is open. It describes the filter that was applied, never a window the client
 * recomposed (S7, S12).
 */
function warehouseWindowLabel(from: string, until: string): string {
  const start = from === '' ? null : warehouseDayLabel(from);
  const end = until === '' ? null : warehouseDayLabel(until);
  if (start !== null && end !== null) return `${start} – ${end}`;
  if (start !== null) return `Desde el ${start}`;
  if (end !== null) return `Hasta el ${end}`;
  return '';
}

/** The creation range in words, as the artboard writes it under the list. */
export function warehouseRangeLabel(selection: WarehouseAuditSelection): string {
  return warehouseWindowLabel(selection.desde, selection.hasta);
}

/** The dispatch range in words, written apart so the two windows are never confused with each other. */
export function warehouseDispatchRangeLabel(selection: WarehouseAuditSelection): string {
  return warehouseWindowLabel(selection.desdeDespacho, selection.hastaDespacho);
}

/**
 * The head of the list: what universe is on screen and, when the windows are stated, the days they cover. The
 * words are the artboard's, so the list names itself instead of leaving the reader to infer it -- and the
 * dispatch window is named as such, because a list of what was dispatched is not a list of what was created
 * (S7, S12).
 */
export function warehouseListTitle(selection: WarehouseAuditSelection): string {
  const parts = ['Todas las transferencias'];
  const range = warehouseRangeLabel(selection);
  if (range !== '') parts.push(range);
  const dispatched = warehouseDispatchRangeLabel(selection);
  if (dispatched !== '') {
    // «despachadas 05/12/2026 – 06/12/2026», read as one phrase with the dash the range already uses.
    parts.push(`despachadas ${dispatched.charAt(0).toLowerCase()}${dispatched.slice(1)}`);
  }
  return parts.join(' · ');
}

/**
 * Whether any filter is on. The empty state states the filters that are set and offers the way back only
 * when there is something to clear, so the two can never disagree.
 */
export function warehouseAuditFiltering(selection: WarehouseAuditSelection): boolean {
  return selection.status !== 'all' || selection.origin !== 'all' || selection.destination !== 'all'
    || selection.desde !== '' || selection.hasta !== ''
    || selection.desdeDespacho !== '' || selection.hastaDespacho !== '';
}

/**
 * The acta of one row, which is the ONE action this screen has (S1). The rule is the one the participant
 * screen already applies: the paper exists from the dispatch onward, so it exists only when the transfer is
 * `in_transit` or `received` AND states the instant it left. Every other row keeps the button disabled and
 * says why underneath, in the artboard's words.
 *
 * A row that states a dispatch instant in another state is not a shape this domain writes, so it is treated
 * as unusable rather than as a paper: `dispatched_at` on a `pending` transfer would mean the screen is
 * reading a state that contradicts the dispatch, and printing a download there would offer a document the
 * server may not have.
 */
export type WarehouseActaState =
  | { readonly available: true }
  | { readonly available: false; readonly reason: string };

export function warehouseActaState(record: WarehouseTransferRecord): WarehouseActaState {
  const left = record.dispatched_at !== null
    && (record.status === 'in_transit' || record.status === 'received');
  if (left) return { available: true };
  switch (record.status) {
    case 'cancelled': return { available: false, reason: 'Se anuló sin despachar' };
    case 'rejected': return { available: false, reason: 'Rechazada: nunca salió' };
    case 'approved': return { available: false, reason: 'Aprobada, sin despachar' };
    case 'pending': return { available: false, reason: 'Pendiente de aprobación' };
    // A row that states a dispatch in `in_transit` or `received` and publishes no instant is a row this
    // contract's own rule cannot read: the words never invent a paper, and they never call it dispatched.
    default: return { available: false, reason: 'Sin la fecha de despacho registrada' };
  }
}

/** Whether a state is one the contract lists, and a word the selector can offer. */
export const warehouseStatusIsPublished = (status: string): status is WarehouseTransferStatus =>
  (warehouseTransferStatuses as readonly string[]).includes(status);

/**
 * The filters on screen, in the words the empty state repeats: the ones that are set, and never the ones
 * that are not. The order is the selector's own, so a reader can find each one where it lives, and a branch
 * is named with the name the answer published -- the id is only the fallback of a filter no row resolved.
 */
export function warehouseFilterSummary(
  selection: WarehouseAuditSelection,
  nameOf: (id: number) => string | null,
): readonly string[] {
  const parts: string[] = [];
  if (selection.status !== 'all') parts.push(`Estado: ${warehouseStatusName(selection.status)}`);
  if (selection.origin !== 'all') {
    parts.push(`Origen: ${nameOf(selection.origin) ?? `la sucursal ${selection.origin}`}`);
  }
  if (selection.destination !== 'all') {
    parts.push(`Destino: ${nameOf(selection.destination) ?? `la sucursal ${selection.destination}`}`);
  }
  const range = warehouseRangeLabel(selection);
  if (range !== '') parts.push(`Fechas: ${range}`);
  // The dispatch window is named apart from the creation one: the two are independent filters of the same read
  // and they intersect, so a reader has to be able to tell which of the two narrowed the list (S7, S12). A
  // window that only states its own last day reads as the range it filters, never as the list's only date.
  const dispatched = warehouseDispatchRangeLabel(selection);
  if (dispatched !== '') parts.push(`Despacho: ${dispatched}`);
  return parts;
}
