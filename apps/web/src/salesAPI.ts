import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import { parseVariantIdentity, validSearch, type VariantIdentity } from './model';
import { canonicalReturnReason, saleReturnKeyShape } from './saleReturnModel';
import {
  maxCartLines, maxCustomerAddress, maxCustomerDocument, maxCustomerName, maxCustomerPhone,
  maxQuantity, maxSaleUnits, maxSerialLength, maxWarrantyMonths,
  minWarrantyMonths, warrantyCustomerFields,
  type CreateSaleInput, type PaymentWire, type SaleUnitWire, type SellablePage, type SellableVariant,
  type WarrantyCustomerField,
} from './pointOfSaleModel';
import { centsToMoney, moneyCents } from './shared/money';

/**
 * Transport of the branch point of sale and of its history. Every answer is admitted
 * only when it is JSON of exactly the contract's shape; money and capacity stay text and
 * no amount is ever coerced to a float.
 */

export type SalesErrorCode =
  | 'invalid_request' | 'payments_mismatch' | 'warranty_customer_incomplete' | 'variant_not_sellable'
  | 'below_minimum' | 'insufficient_stock' | 'serial_already_sold' | 'branch_frozen' | 'unauthenticated' | 'forbidden'
  | 'not_found' | 'method_not_allowed' | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted'
  // The refusals of a return of a sale (S1-S19). Each one keeps its own code, because a counter
  // that cannot tell a month that closed from a till that cannot pay can only guess.
  | 'cancellation_only' | 'drawer_insufficient' | 'retry_conflict' | 'return_exceeds_remaining'
  | 'return_price_mismatch' | 'return_total_mismatch' | 'return_units_mismatch' | 'return_window_closed'
  | 'sale_without_units' | 'unit_already_returned' | 'unit_under_claim';

/** The side of the total a settlement failed on, with the canonical amount. */
export interface PaymentsMismatch { readonly side: 'missing' | 'excess'; readonly amount: string }

/** The admitted error envelope per HTTP status; nothing else may reach the UI. */
export const salesAdmittedErrors: ReadonlyMap<number, readonly SalesErrorCode[]> = new Map([
  [400, ['invalid_request', 'payments_mismatch', 'warranty_customer_incomplete']],
  [401, ['unauthenticated']],
  [403, ['forbidden']],
  [404, ['not_found']],
  [405, ['method_not_allowed']],
  [409, ['variant_not_sellable', 'below_minimum', 'insufficient_stock', 'serial_already_sold', 'branch_frozen',
    'cancellation_only', 'drawer_insufficient', 'retry_conflict', 'return_exceeds_remaining',
    'return_price_mismatch', 'return_total_mismatch', 'return_units_mismatch', 'return_window_closed',
    'sale_without_units', 'unit_already_returned', 'unit_under_claim']],
  [503, ['service_unavailable']],
]);

/** The refusals that name the exact line the counter has to fix. */
const lineRefusals: readonly SalesErrorCode[] = ['variant_not_sellable', 'below_minimum', 'insufficient_stock',
  'return_exceeds_remaining'];

/** The refusals that name the exact battery the counter has to tell the client about (S7). */
const serialRefusals: readonly SalesErrorCode[] = ['serial_already_sold', 'unit_under_claim', 'unit_already_returned'];

/** Spanish message for every failure, including the transport ones. */
export const salesErrorMessages: Record<SalesErrorCode, string> = {
  invalid_request: 'El servidor rechazó la venta: revisá las líneas, los montos y el plazo. No se registró nada.',
  payments_mismatch: 'Los montos no cierran contra el total: no se registró nada.',
  warranty_customer_incomplete: 'La garantía exige el nombre, el teléfono y el documento del cliente. No se registró nada.',
  variant_not_sellable: 'Una batería no tiene precio en esta sucursal: no es vendible. No se registró nada.',
  below_minimum: 'Una línea cobra menos que el precio mínimo de la sucursal. No se registró nada.',
  insufficient_stock: 'La sucursal no tiene stock suficiente para una línea. No se registró nada.',
  serial_already_sold: 'Ese número de serie ya se vendió: cada batería se vende una sola vez. No se registró nada.',
  branch_frozen: 'La sucursal está congelada por una rendición abierta: no se vende hasta que la rendición se cierre. No se registró nada.',
  cancellation_only: 'La venta ya tiene una devolución parcial: se devuelve el resto por partes, no se cancela entera. No se registró nada.',
  drawer_insufficient: 'El cajón no tiene la plata de esta devolución: no se puede devolver más de lo que hay. No se registró nada.',
  retry_conflict: 'La clave de esta operación ya registró otro documento. No se registró nada nuevo.',
  return_exceeds_remaining: 'La venta no tiene más unidades de esa línea: revisá las cantidades. No se registró nada.',
  return_price_mismatch: 'La devolución no cierra con el precio al que se vendió: no se registró nada.',
  return_total_mismatch: 'La plata de la devolución no cierra con sus líneas: no se registró nada.',
  return_units_mismatch: 'Las unidades de la devolución no cierran con sus líneas: no se registró nada.',
  return_window_closed: 'Pasó el mes desde la venta: la devolución ya no se puede hacer. No se registró nada.',
  sale_without_units: 'La venta se emitió antes de que el punto de venta registrara las series: no tiene unidades para devolver. No se registró nada.',
  unit_already_returned: 'Una batería de la venta ya volvió al mostrador: cada unidad se devuelve una sola vez. No se registró nada.',
  unit_under_claim: 'Una batería está retenida por un reclamo de garantía abierto: no se devuelve mientras el reclamo siga abierto. No se registró nada.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se registró nada.',
  forbidden: 'No podés vender desde esta cuenta: el punto de venta es de la sucursal. No se registró nada.',
  not_found: 'El documento no existe o no es de esta sucursal.',
  method_not_allowed: 'El servidor no admite esa operación.',
  service_unavailable: 'El servicio no está disponible. No pudimos confirmar la venta.',
  invalid_response: 'La respuesta del servidor no es válida. No pudimos confirmar la venta.',
  network: 'No se pudo conectar con el servidor. Revisá la conexión e intentá de nuevo.',
  aborted: 'La operación se interrumpió. Revisá la conexión e intentá de nuevo.',
};

export const sellableUnavailable = 'No se pudo consultar el catálogo vendible. Revisá la conexión e intentá de nuevo.';
export const salesHistoryUnavailable = 'No se pudo consultar el historial de ventas. Revisá la conexión e intentá de nuevo.';
export const saleDetailUnavailable = 'No se pudo consultar la venta. Revisá la conexión e intentá de nuevo.';

/** The rows of the sellable read: one page of the branch catalogue. */
export type { SellablePage, SellableVariant };

export interface SellableQuery {
  readonly search: string;
  readonly brand: string;
  readonly capacity: string;
  readonly polarity: '' | 'L' | 'R';
  /** The catalogue kind: absent is the battery listing the endpoint answers by default. */
  readonly kind?: 'battery' | 'other';
  readonly page: number;
  readonly page_size: number;
}

export interface SalesQuery {
  readonly search: string;
  readonly payment_method: '' | 'cash' | 'card' | 'transfer' | 'qr' | 'mixed';
  readonly page: number;
  readonly page_size: number;
}

/** One amount of a persisted settlement. */
export interface SalePayment { readonly method: string; readonly amount: string }
/** The client the warranty names, exactly as persisted. */
export interface SaleCustomerRecord {
  readonly name: string;
  readonly phone: string;
  readonly document: string;
  readonly address: string;
}
/** One physical battery of a persisted line: the serial it carries and its term or its absence. */
export interface SaleUnitRecord { readonly serial_number: string; readonly warranty_months: number | null }
/** One persisted line of a created document: the price frozen at write time and its units. */
export interface SaleLineRecord {
  readonly variant_id: number;
  readonly quantity: number;
  readonly unit_price: string;
  readonly min_price: string;
  readonly units: readonly SaleUnitRecord[];
  readonly subtotal: string;
}
/** One persisted line with the catalogue identity of its variant. */
export interface SaleDetailLine extends SaleLineRecord {
  readonly catalog_entry_id: number;
  /** The shared identity of a product line; a battery line keeps its battery columns. */
  readonly identity?: VariantIdentity;
  readonly brand?: string;
  readonly model?: string;
  readonly capacity_ah?: string;
  readonly polarity?: 'L' | 'R';
}
/** The created document, under the `sale` key of the creation reply. */
export interface SaleDocument {
  readonly id: number;
  readonly branch_location_id: number;
  readonly branch_sequence: number;
  readonly warranty_number: string;
  readonly payment_method: string;
  readonly payments: readonly SalePayment[];
  readonly customer: SaleCustomerRecord;
  readonly total: string;
  readonly created_by_account_id: number;
  readonly created_at: string;
  readonly lines: readonly SaleLineRecord[];
}
/** One row of the branch history. */
export interface SaleSummary {
  readonly id: number;
  readonly branch_sequence: number;
  readonly warranty_number: string;
  readonly payment_method: string;
  readonly customer_name: string;
  readonly total: string;
  readonly created_at: string;
  readonly lines: number;
  /** The physical batteries of the sale, so the list can state its warranty position. */
  readonly units_total: number;
  readonly units_with_warranty: number;
  /**
   * What the sale already gave back, so the row reads itself as returned without being unfolded
   * (S15). The key is additive: a page published before it answers `null`, and the row then keeps
   * offering the modal, which reads the sale and refuses what it no longer holds.
   */
  readonly returns: SaleReturnRowState | null;
}
export interface SalesPage {
  readonly page: number;
  readonly page_size: number;
  readonly total_sales: number;
  readonly sales: readonly SaleSummary[];
}
/** One document with the catalogue identity of every line. */
export interface SaleDetail {
  readonly id: number;
  readonly branch_sequence: number;
  readonly warranty_number: string;
  readonly payment_method: string;
  readonly payments: readonly SalePayment[];
  readonly customer_name: string;
  readonly customer: SaleCustomerRecord;
  readonly total: string;
  readonly created_at: string;
  readonly lines: readonly SaleDetailLine[];
  /**
   * What the sale already returned and what is left, with the month the server counts (S5, S15).
   * The key is additive, so a document published before it answers `null`: the screen then knows
   * nothing about the window and offers no return instead of guessing one.
   */
  readonly returns: SaleReturnStatus | null;
}

/** The two words of the counter: the whole sale coming back at once, or a part of it (S1). */
export type SaleReturnKind = 'cancelacion' | 'devolucion';

/** The refusals a return of a sale can answer: its own codes and the shared ones of the route. */
export type SaleReturnErrorCode =
  | 'invalid_request' | 'unauthenticated' | 'forbidden' | 'not_found' | 'method_not_allowed' | 'branch_frozen'
  | 'cancellation_only' | 'drawer_insufficient' | 'retry_conflict' | 'return_exceeds_remaining'
  | 'return_price_mismatch' | 'return_total_mismatch' | 'return_units_mismatch' | 'return_window_closed'
  | 'sale_without_units' | 'unit_already_returned' | 'unit_under_claim'
  | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

/** One line of the returns block: what the sale sold, what came back and what is left. */
export interface SaleReturnStatusLine {
  readonly variant_id: number;
  readonly sold: number;
  readonly returned: number;
  readonly remaining: number;
}

/** One sold battery of the sale: the ordinal it carries and whether a return already named it. */
export interface SaleReturnStatusUnit {
  readonly variant_id: number;
  readonly ordinal: number;
  readonly serial_number: string;
  readonly returned: boolean;
}

/**
 * What one sale already gave back, as the history row publishes it: the money that came back at the
 * price of the sale, whether nothing is left to return (S15) and whether the month of the sale is over
 * (S5). It is the least a row needs to read itself, and the facts the detail publishes whole.
 */
export interface SaleReturnRowState {
  /** The money the sale already returned, canonical; the canonical zero while nothing came back. */
  readonly returned_amount: string;
  readonly fully_returned: boolean;
  /**
   * Whether the month of the sale is over, derived by the page's own statement: the row reads it and
   * never computes the deadline, so a branch whose clock is wrong still gets the server's answer. A
   * page published before the fact answers `false` here -- the key is additive and an older server
   * never promised it -- and the row then keeps the offer it always made, which the modal decides.
   */
  readonly expired: boolean;
}

/** What one sale already returned and what is left, with the month the return lives in (S5, S15). */
export interface SaleReturnStatus extends SaleReturnRowState {
  /** Thirty running days from the sale, computed by the server: the screen never decides it. */
  readonly deadline: string;
  readonly expired: boolean;
  readonly lines: readonly SaleReturnStatusLine[];
  readonly units: readonly SaleReturnStatusUnit[];
}

/** One battery of a return document: the ordinal the sale gave it and the serial of the piece. */
export interface SaleReturnedUnit { readonly ordinal: number; readonly serial_number: string }

/** One line of a return document: the price the sale was sold for and its exact subtotal (S14). */
export interface SaleReturnedLine {
  readonly variant_id: number;
  readonly quantity: number;
  readonly unit_price: string;
  readonly subtotal: string;
  readonly units: readonly SaleReturnedUnit[];
}

/** One persisted return document: the sale it answers, its kind, its money and its motive (S16). */
export interface SaleReturnDocument {
  readonly id: number;
  readonly sale_id: number;
  readonly branch_location_id: number;
  readonly kind: SaleReturnKind;
  readonly amount: string;
  readonly reason: string;
  readonly created_by_account_id: number;
  readonly created_at: string;
  readonly lines: readonly SaleReturnedLine[];
}

/** One line the counter states on a return: the variant and how many units of it come back. */
export interface SaleReturnLineInput { readonly variant_id: number; readonly quantity: number }

/** The body of `POST /api/sales/{id}/returns`: a cancellation states no lines at all (S1). */
export interface SaleReturnInput {
  readonly kind: SaleReturnKind;
  readonly operation_key: string;
  readonly reason: string;
  readonly lines?: readonly SaleReturnLineInput[];
}

export const salesPageSizes: readonly number[] = [10, 25, 50];
export const salesDefaultPageSize = 10;
export const salesMaxPage = 1_000_000;
export const maxSaleID = 2_147_483_647;
export const maxSaleText = 128;

/** The labels a row of the history may carry: the four methods that pay plus 'mixed'. */
const recordedMethods: readonly string[] = ['cash', 'card', 'transfer', 'qr', 'mixed'];
/** The methods a client may state as a payment of the sale, in the frozen order. */
const inputMethods: readonly string[] = ['cash', 'card', 'transfer', 'qr'];
const frozenOrder: readonly string[] = ['cash', 'card', 'transfer', 'qr'];

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }
function invalidPayload(): never { throw new Error('Venta inválida.'); }

function decode(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}
function fields(value: unknown, keys: readonly string[], required = true): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) return invalidResponse();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key))) return invalidResponse();
  if (required && keys.some(key => !Object.hasOwn(record, key))) return invalidResponse();
  return record;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || !value.isWellFormed()) return invalidResponse();
  return value;
}
/** A client field may be empty: the warranty has one name and two optional contacts. */
function optionalText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.includes('\0') || !value.isWellFormed() || value.length > max) {
    return invalidResponse();
  }
  return value;
}
/**
 * The client name a document carries. A sale of products alone issues no warranty, so it names
 * nobody and answers the empty name: the paper's own text for it is the server's, not this read's.
 */
function customerName(value: unknown): string {
  return optionalText(value, maxCustomerName);
}
function numeric(value: unknown): string {
  if (!(value instanceof LosslessNumber)) return invalidResponse();
  return value.toString();
}
function integer(value: unknown, min: number, max: number): number {
  const raw = numeric(value);
  if (!/^(0|[1-9]\d*)$/.test(raw)) return invalidResponse();
  const exact = BigInt(raw);
  if (exact < BigInt(min) || exact > BigInt(max)) return invalidResponse();
  return Number(exact);
}
/** The three stock figures of the counter stay exact text, never a float. */
function balance(value: unknown): bigint {
  const raw = numeric(value);
  if (!/^(0|[1-9]\d*)$/.test(raw)) return invalidResponse();
  const exact = BigInt(raw);
  if (exact > 9223372036854775807n) return invalidResponse();
  return exact;
}
function timestamp(value: unknown): string {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(raw)) return invalidResponse();
  const seconds = raw.slice(0, 19) + 'Z';
  const date = new Date(seconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== raw.slice(0, 19)) return invalidResponse();
  if (!Number.isFinite(Date.parse(raw))) return invalidResponse();
  return raw;
}
/** A persisted amount is the canonical two-decimal text the database writes. */
function wireMoney(value: unknown): string {
  if (typeof value !== 'string') return invalidResponse();
  try { return centsToMoney(moneyCents(value)); } catch { return invalidResponse(); }
}
/** An amount that is not zero: a method that did not pay is never a row of a document. */
function paidMoney(value: unknown): string {
  const amount = wireMoney(value);
  if (moneyCents(amount) === 0n) return invalidResponse();
  return amount;
}
function positiveMoney(value: unknown): string {
  const amount = wireMoney(value);
  if (moneyCents(amount) < 0n) return invalidResponse();
  return amount;
}
function capacity(value: unknown): string {
  const raw = typeof value === 'string' ? value : numeric(value);
  if (!/^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(raw) || !/[1-9]/.test(raw)) return invalidResponse();
  return raw;
}
function polarity(value: unknown): 'L' | 'R' {
  if (value !== 'L' && value !== 'R') return invalidResponse();
  return value;
}
function variantID(value: unknown): number {
  return integer(value, 1, maxSaleID);
}
function quantity(value: unknown): number {
  return integer(value, 1, maxQuantity);
}
/** A term of a persisted unit: 1 to 120 months, or the explicit absence `null`. */
function unitWarranty(value: unknown): number | null {
  if (value === null) return null;
  return integer(value, minWarrantyMonths, maxWarrantyMonths);
}
/** The serial of one physical battery: free text, one to 64 characters. */
function serialNumber(value: unknown): string {
  const raw = text(value);
  if (raw.length > maxSerialLength) return invalidResponse();
  return raw;
}
/**
 * A serial as the server canonicalized it: the same trimmed shape it folded and compared, so a
 * padded value never reaches the screen as evidence of which battery was refused (D2, D8).
 */
function canonicalSerial(value: unknown): string {
  const raw = serialNumber(value);
  if (raw !== raw.trim()) return invalidResponse();
  return raw;
}
/**
 * True when no line of the asked document carries a unit: the shape of a sale stored by the
 * contract that had no units. Only a present and empty `units` array counts, because a line
 * whose key is missing is a refused document and never a pre-vertical one.
 */
function carriesNoUnits(lines: unknown): boolean {
  if (!Array.isArray(lines) || lines.length === 0) return false;
  return lines.every(entry => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false;
    if (!Object.hasOwn(entry, 'units')) return false;
    const units = (entry as { units: unknown }).units;
    return Array.isArray(units) && units.length === 0;
  });
}
/** The shape a line's units take: a battery one per piece, a product none, a pre-vertical line none. */
type UnitsShape = 'battery' | 'product' | 'legacy' | 'auto';
/** The units of one line of a sale stored before the sold unit existed: the empty array only. */
function saleNoUnits(value: unknown): readonly SaleUnitRecord[] {
  if (!Array.isArray(value) || value.length !== 0) return invalidResponse();
  return Object.freeze([]);
}
/** The units of a line: exactly as many as its quantity for a battery, and `[]` for a product,
 * each with its serial and a term that is present in the body and is either an integer or
 * `null`, never absent and never zero. A serial repeated inside one document contradicts the
 * physical battery it tracks.
 */
function saleUnits(value: unknown, count: number, shape: UnitsShape): readonly SaleUnitRecord[] {
  // A product is counted, not serialized, so its line carries the mandatory empty array.
  if (shape === 'product' || shape === 'legacy') return saleNoUnits(value);
  if (shape === 'auto' && Array.isArray(value) && value.length === 0) return saleNoUnits(value);
  if (!Array.isArray(value) || value.length !== count) return invalidResponse();
  const serials = new Set<string>();
  const rows = value.map(entry => {
    const record = fields(entry, ['serial_number', 'warranty_months']);
    const serial_number = serialNumber(record.serial_number);
    const key = serial_number.toLowerCase();
    if (serials.has(key)) return invalidResponse();
    serials.add(key);
    return Object.freeze({ serial_number, warranty_months: unitWarranty(record.warranty_months) });
  });
  return Object.freeze(rows);
}
/** The warranty number of a document: the branch, a hyphen and the padded correlative. */
function warrantyNumber(value: unknown): string {
  const raw = text(value);
  const match = /^([1-9]\d{0,4})-(\d{6,9})$/.exec(raw);
  if (!match) return invalidResponse();
  const branch = Number(match[1]);
  const sequence = Number(match[2]);
  if (branch < 2 || branch > 32767 || sequence < 1 || !Number.isSafeInteger(sequence)) return invalidResponse();
  if (match[2].length > 6 && match[2].startsWith('0')) return invalidResponse();
  return raw;
}
/** The label is derived from the amounts; a document that contradicts itself never renders. */
function paymentLabel(payments: readonly SalePayment[]): string {
  if (payments.length === 0) return invalidResponse();
  return payments.length === 1 ? payments[0].method : 'mixed';
}
function payments(value: unknown): readonly SalePayment[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > frozenOrder.length) return invalidResponse();
  let previous = -1;
  const rows = value.map(entry => {
    const record = fields(entry, ['method', 'amount']);
    const method = record.method;
    if (typeof method !== 'string' || !inputMethods.includes(method)) return invalidResponse();
    const rank = frozenOrder.indexOf(method);
    if (rank <= previous) return invalidResponse();
    previous = rank;
    return Object.freeze({ method, amount: paidMoney(record.amount) });
  });
  return Object.freeze(rows);
}
function customer(value: unknown): SaleCustomerRecord {
  const record = fields(value, ['name', 'phone', 'document', 'address']);
  return Object.freeze({ name: customerName(record.name),
    phone: optionalText(record.phone, maxCustomerPhone),
    document: optionalText(record.document, maxCustomerDocument),
    address: optionalText(record.address, maxCustomerAddress) });
}
/**
 * True when a document carries a physical battery, which is what makes it a warranty. A
 * product line carries no unit at all, so a document of products alone names nobody (S9).
 */
function carriesBattery(lines: readonly SaleLineRecord[]): boolean {
  return lines.some(line => line.units.length > 0);
}
/** The three data a warranty prints, all of them: the first one missing makes the client incomplete. */
function completesWarrantyCustomer(client: SaleCustomerRecord): boolean {
  return [client.name, client.phone, client.document].every(value => value.trim() !== '');
}
/** A frozen line: the charged price, the floor, its units and the exact subtotal. */
function saleLine(value: unknown, shape: UnitsShape): SaleLineRecord {
  const record = fields(value, ['variant_id', 'quantity', 'unit_price', 'min_price', 'units', 'subtotal']);
  const count = quantity(record.quantity);
  const line = {
    variant_id: variantID(record.variant_id), quantity: count,
    unit_price: wireMoney(record.unit_price), min_price: wireMoney(record.min_price),
    units: saleUnits(record.units, count, shape), subtotal: wireMoney(record.subtotal),
  };
  if (moneyCents(line.unit_price) < moneyCents(line.min_price)) return invalidResponse();
  if (moneyCents(line.subtotal) !== moneyCents(line.unit_price) * BigInt(line.quantity)) return invalidResponse();
  return Object.freeze(line);
}
const batteryLineKeys = ['variant_id', 'catalog_entry_id', 'brand', 'model', 'capacity_ah', 'polarity',
  'quantity', 'unit_price', 'min_price', 'units', 'subtotal'] as const;
const productLineKeys = ['variant_id', 'catalog_entry_id', 'identity',
  'quantity', 'unit_price', 'min_price', 'units', 'subtotal'] as const;
function detailLine(value: unknown, noUnits: boolean): SaleDetailLine {
  // A product line publishes its shared identity instead of the battery columns, so the
  // line is read by the kind it declares and never against the shape of the other one.
  const candidate = fields(value, [...batteryLineKeys, 'identity'], false);
  if (Object.hasOwn(candidate, 'identity')) {
    const record = fields(value, productLineKeys);
    const line = saleLine({
      variant_id: record.variant_id, quantity: record.quantity, unit_price: record.unit_price,
      min_price: record.min_price, units: record.units, subtotal: record.subtotal,
    }, 'product');
    const identity = parseVariantIdentity(record.identity);
    if (identity.kind !== 'other' || identity.variant_id !== line.variant_id) return invalidResponse();
    return Object.freeze({ ...line, catalog_entry_id: variantID(record.catalog_entry_id), identity });
  }
  const record = fields(value, batteryLineKeys);
  const line = saleLine({
    variant_id: record.variant_id, quantity: record.quantity, unit_price: record.unit_price,
    min_price: record.min_price, units: record.units, subtotal: record.subtotal,
  }, noUnits ? 'legacy' : 'battery');
  return Object.freeze({
    ...line, catalog_entry_id: variantID(record.catalog_entry_id), brand: text(record.brand),
    model: text(record.model), capacity_ah: capacity(record.capacity_ah), polarity: polarity(record.polarity),
  });
}
function lineList<T>(value: unknown, each: (entry: unknown) => T): readonly T[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxCartLines) return invalidResponse();
  const rows = value.map(each);
  const ids = new Set(rows.map(row => (row as { variant_id: number }).variant_id));
  if (ids.size !== rows.length) return invalidResponse();
  return Object.freeze(rows);
}
/** The lines of a document are ascending by variant, the way the store publishes them. */
function ascending(rows: readonly { variant_id: number }[]): void {
  rows.forEach((row, index) => { if (index > 0 && row.variant_id <= rows[index - 1].variant_id) invalidResponse(); });
}
function totalOf(lines: readonly SaleLineRecord[]): bigint {
  return lines.reduce((total, line) => total + moneyCents(line.subtotal), 0n);
}
/**
 * One sale carries at most a thousand physical batteries, and a battery is sold once: a
 * serial that repeats anywhere in the document contradicts the unit it tracks (D2).
 */
function boundedUnits(lines: readonly SaleLineRecord[]): void {
  let total = 0;
  const serials = new Set<string>();
  for (const line of lines) {
    total += line.units.length;
    for (const unit of line.units) {
      const key = unit.serial_number.toLowerCase();
      if (serials.has(key)) invalidResponse();
      serials.add(key);
    }
  }
  if (total > maxSaleUnits) invalidResponse();
}
function pageOf(record: Record<string, unknown>): { page: number; page_size: number } {
  const page = integer(record.page, 1, salesMaxPage);
  const page_size = integer(record.page_size, 10, 50);
  if (!salesPageSizes.includes(page_size)) return invalidResponse();
  return { page, page_size };
}
function fitsPage(rows: number, page: number, page_size: number, total: number): void {
  if (rows > page_size) return invalidResponse();
  if (rows > 0 && (page - 1) * page_size + rows > total) return invalidResponse();
}

// ---------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------

export function validSellableQuery(query: SellableQuery): boolean {
  if (typeof query.search !== 'string' || !validSearch(query.search)) return false;
  if (query.kind !== undefined && query.kind !== 'battery' && query.kind !== 'other') return false;
  if (typeof query.brand !== 'string' || !query.brand.isWellFormed() || query.brand.includes('\0')
    || query.brand.length > maxSaleText) return false;
  if (typeof query.capacity !== 'string'
    || (query.capacity !== '' && !/^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(query.capacity))) return false;
  if (query.polarity !== '' && query.polarity !== 'L' && query.polarity !== 'R') return false;
  return Number.isInteger(query.page) && query.page >= 1 && query.page <= salesMaxPage
    && Number.isInteger(query.page_size) && salesPageSizes.includes(query.page_size);
}

export function validSalesQuery(query: SalesQuery): boolean {
  if (typeof query.search !== 'string' || !validSearch(query.search)) return false;
  if (query.payment_method !== '' && !recordedMethods.includes(query.payment_method)) return false;
  return Number.isInteger(query.page) && query.page >= 1 && query.page <= salesMaxPage
    && Number.isInteger(query.page_size) && salesPageSizes.includes(query.page_size);
}

/** The frozen read path: a blank filter is absent instead of sent empty. */
export function sellablePath(query: SellableQuery): string {
  if (!validSellableQuery(query)) return invalidPayload();
  const params = new URLSearchParams();
  const product = query.kind === 'other';
  if (query.search !== '') params.set('search', query.search);
  // The brand, the capacity and the polarity are battery attributes: a product listing never
  // sends them, so a stale battery filter cannot empty it.
  if (!product) {
    if (query.brand !== '') params.set('brand', query.brand);
    if (query.capacity !== '') params.set('capacity', query.capacity);
    if (query.polarity !== '') params.set('polarity', query.polarity);
  }
  // Battery is the endpoint's own default, so only the product kind is stated.
  if (product) params.set('kind', 'other');
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));
  return '/api/sales/sellable?' + params.toString();
}

export function salesHistoryPath(query: SalesQuery): string {
  if (!validSalesQuery(query)) return invalidPayload();
  const params = new URLSearchParams();
  if (query.search !== '') params.set('search', query.search);
  if (query.payment_method !== '') params.set('payment_method', query.payment_method);
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));
  return '/api/sales?' + params.toString();
}

function documentID(id: number): number {
  if (!Number.isInteger(id) || id < 1 || id > maxSaleID) return invalidPayload();
  return id;
}

export function saleDetailPath(id: number): string {
  return `/api/sales/${documentID(id)}`;
}

/** The door that states the return of one sale, apart from the document it answers (T3). */
export function saleReturnPath(id: number): string {
  return `/api/sales/${documentID(id)}/returns`;
}

/** The stable download of the warranty of one sale. */
export function warrantyPath(id: number): string {
  return `/api/sales/${documentID(id)}/warranty.pdf`;
}

// ---------------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------------

/**
 * The shared identity of a battery row, composed from the battery columns the sellable
 * read publishes exactly as the catalogue composes it, so the counter line reads one
 * identity for both kinds instead of two shapes.
 */
function batteryIdentity(variant_id: number, brand: string, model: string,
  capacity_ah: string, polarity: 'L' | 'R'): VariantIdentity {
  return Object.freeze({ variant_id, kind: 'battery', name: `${brand} · ${model}`,
    detail: `${capacity_ah} Ah · ${polarity}`,
    battery: { brand, model, capacity_ah, polarity }, fields: null });
}

const sellableBatteryKeys = ['variant_id', 'catalog_entry_id', 'brand', 'model', 'capacity_ah', 'polarity',
  'sellable', 'suggested_price', 'min_price', 'existing', 'reserved', 'available'] as const;
const sellableProductKeys = ['variant_id', 'catalog_entry_id', 'identity',
  'sellable', 'suggested_price', 'min_price', 'existing', 'reserved', 'available'] as const;

/** Parses one page of the sellable catalogue: a row per variant, priced or not. */
export function parseSellablePage(raw: string): SellablePage {
  const record = fields(decode(raw), ['page', 'page_size', 'total_variants', 'items']);
  const { page, page_size } = pageOf(record);
  const total_variants = integer(record.total_variants, 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(record.items)) return invalidResponse();
  fitsPage(record.items.length, page, page_size, total_variants);
  let previous = 0;
  const items = record.items.map(value => {
    // Each kind is read by its own exact key set: a product publishes the shared identity
    // and a battery keeps the columns it always had, so neither borrows the other's shape.
    const candidate = fields(value, [...sellableBatteryKeys, 'identity'], false);
    const product = Object.hasOwn(candidate, 'identity');
    const row = product ? fields(value, sellableProductKeys) : fields(value, sellableBatteryKeys);
    const variant_id = variantID(row.variant_id);
    if (variant_id <= previous) return invalidResponse();
    previous = variant_id;
    if (typeof row.sellable !== 'boolean') return invalidResponse();
    const existing = balance(row.existing);
    const reserved = balance(row.reserved);
    const available = balance(row.available);
    if (reserved > existing || available > existing) return invalidResponse();
    let suggested_price: string | null = null;
    let min_price: string | null = null;
    if (row.sellable) {
      suggested_price = wireMoney(row.suggested_price);
      min_price = wireMoney(row.min_price);
      if (moneyCents(suggested_price) < moneyCents(min_price)) return invalidResponse();
    } else if (row.suggested_price !== null || row.min_price !== null) {
      // A variant the branch cannot sell never carries a pair the counter could charge.
      return invalidResponse();
    }
    const catalog_entry_id = variantID(row.catalog_entry_id);
    if (product) {
      const identity = parseVariantIdentity(row.identity);
      if (identity.kind !== 'other' || identity.variant_id !== variant_id) return invalidResponse();
      return Object.freeze({ variant_id, catalog_entry_id, identity,
        sellable: row.sellable, suggested_price, min_price, existing, reserved, available }) as SellableVariant;
    }
    const brand = text(row.brand);
    const model = text(row.model);
    const capacity_ah = capacity(row.capacity_ah);
    const sign = polarity(row.polarity);
    return Object.freeze({ variant_id, catalog_entry_id,
      identity: batteryIdentity(variant_id, brand, model, capacity_ah, sign),
      brand, model, capacity_ah, polarity: sign,
      sellable: row.sellable, suggested_price, min_price, existing, reserved, available,
    }) as SellableVariant;
  });
  return Object.freeze({ page, page_size, total_variants, items: Object.freeze(items) });
}

/** Parses the creation reply: the document under its own key, exactly as written. */
export function parseCreatedSale(raw: string): SaleDocument {
  const record = fields(decode(raw), ['sale']);
  const sale = fields(record.sale, ['id', 'branch_location_id', 'branch_sequence', 'warranty_number',
    'payment_method', 'payments', 'customer', 'total', 'created_by_account_id', 'created_at', 'lines']);
  const id = integer(sale.id, 1, Number.MAX_SAFE_INTEGER);
  const branch_location_id = integer(sale.branch_location_id, 2, 32767);
  const branch_sequence = integer(sale.branch_sequence, 1, 999_999_999);
  const number = warrantyNumber(sale.warranty_number);
  const expected = `${branch_location_id}-${String(branch_sequence).padStart(6, '0')}`;
  if (number !== expected) return invalidResponse();
  const settlement = payments(sale.payments);
  const label = paymentLabel(settlement);
  if (sale.payment_method !== label) return invalidResponse();
  const lines = lineList(sale.lines, entry => saleLine(entry, 'auto'));
  ascending(lines);
  boundedUnits(lines);
  const total = wireMoney(sale.total);
  if (moneyCents(total) !== totalOf(lines) || paymentsTotal(settlement) !== moneyCents(total)) return invalidResponse();
  // A document that carries a battery is a warranty, and a warranty names its client with the
  // three data the paper prints; a document of products alone names nobody (S9).
  const client = customer(sale.customer);
  if (carriesBattery(lines) && !completesWarrantyCustomer(client)) return invalidResponse();
  return Object.freeze({
    id, branch_location_id, branch_sequence, warranty_number: number, payment_method: label,
    payments: settlement, customer: client, total, created_at: timestamp(sale.created_at),
    created_by_account_id: integer(sale.created_by_account_id, 1, Number.MAX_SAFE_INTEGER),
    lines,
  });
}

/** The header of a history row, unchanged by the additive key of its returns (S15). */
const saleSummaryKeys = ['id', 'branch_sequence', 'warranty_number', 'payment_method', 'customer_name',
  'total', 'created_at', 'lines', 'units_total', 'units_with_warranty'] as const;

/**
 * The keys every history row's returns block states. The month of the sale is read beside them and never
 * invented, because an older page never promised it (S5).
 */
const saleReturnHoldKeys = ['returned_amount', 'fully_returned'] as const;

/**
 * What one row of the history already returned, admitted whole or not at all: canonical money, never
 * above the total the sale was charged, a sale with nothing left that returned the whole of it (S15),
 * and whether its month is over (S5). The block is the row's own answer, so it never contradicts its own
 * total. `expired` is the one key an older page does not state: it is then read as the open month the row
 * always assumed, and the modal decides what the sale still holds.
 */
function saleReturnRowState(value: unknown, total: string): SaleReturnRowState {
  const record = fields(value, [...saleReturnHoldKeys, 'expired'], false);
  if (saleReturnHoldKeys.some(key => !Object.hasOwn(record, key))) return invalidResponse();
  const returned_amount = positiveMoney(record.returned_amount);
  if (typeof record.fully_returned !== 'boolean') return invalidResponse();
  const expired = Object.hasOwn(record, 'expired') ? record.expired : false;
  if (typeof expired !== 'boolean') return invalidResponse();
  const back = moneyCents(returned_amount);
  if (back > moneyCents(total) || record.fully_returned !== (back === moneyCents(total))) {
    return invalidResponse();
  }
  return Object.freeze({ returned_amount, fully_returned: record.fully_returned, expired });
}

/** Parses one page of the branch history: the document header, its lines and its units. */
export function parseSalePage(raw: string): SalesPage {
  const record = fields(decode(raw), ['page', 'page_size', 'total_sales', 'sales']);
  const { page, page_size } = pageOf(record);
  const total_sales = integer(record.total_sales, 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(record.sales)) return invalidResponse();
  fitsPage(record.sales.length, page, page_size, total_sales);
  let previous = Number.MAX_SAFE_INTEGER;
  const sales = record.sales.map(value => {
    const row = fields(value, [...saleSummaryKeys, 'returns'], false);
    if (saleSummaryKeys.some(key => !Object.hasOwn(row, key))) return invalidResponse();
    const id = integer(row.id, 1, Number.MAX_SAFE_INTEGER);
    if (id >= previous) return invalidResponse();
    previous = id;
    if (typeof row.payment_method !== 'string' || !recordedMethods.includes(row.payment_method)) return invalidResponse();
    const lines = integer(row.lines, 1, maxCartLines);
    // A sale issued before the sold unit existed carries no unit at all: it is a legible
    // row with zero units and nothing warranted. A product line carries no unit, so a mixed
    // sale may legitimately carry fewer units than lines; the warranty count never exceeds
    // the units that were sold (S3, S5, T12).
    const units_total = integer(row.units_total, 0, maxSaleUnits);
    const units_with_warranty = integer(row.units_with_warranty, 0, maxSaleUnits);
    if (units_with_warranty > units_total) return invalidResponse();
    const total = wireMoney(row.total);
    // The returns key is additive: a page published before it answers the row it always did and
    // nothing about the returns of the sale, so no return is invented here (S15).
    const returns = Object.hasOwn(row, 'returns') ? saleReturnRowState(row.returns, total) : null;
    return Object.freeze({
      id, branch_sequence: integer(row.branch_sequence, 1, 999_999_999),
      warranty_number: warrantyNumber(row.warranty_number), payment_method: row.payment_method,
      customer_name: customerName(row.customer_name), total,
      created_at: timestamp(row.created_at), lines, units_total, units_with_warranty, returns,
    }) as SaleSummary;
  });
  return Object.freeze({ page, page_size, total_sales, sales: Object.freeze(sales) });
}

/** The header of a detail, unchanged by the additive key of the returns (S15). */
const saleDetailKeys = ['id', 'branch_sequence', 'warranty_number', 'payment_method', 'payments',
  'customer_name', 'customer', 'total', 'created_at', 'lines'] as const;

/**
 * Every sold battery of a sale as the returns block publishes it: its line, its ordinal, its
 * serial and whether a return already named it. The ordinals of one line ascend, and the serial
 * of a piece is never named twice in one sale (S6).
 */
function saleReturnUnits(value: unknown, lines: readonly SaleReturnStatusLine[]): readonly SaleReturnStatusUnit[] {
  if (!Array.isArray(value) || value.length > maxSaleUnits) return invalidResponse();
  const serials = new Set<string>();
  let index = 0;
  let ordinal = 0;
  const rows = value.map(entry => {
    const unit = fields(entry, ['variant_id', 'ordinal', 'serial_number', 'returned']);
    const variant_id = variantID(unit.variant_id);
    const position = integer(unit.ordinal, 1, maxQuantity);
    if (typeof unit.returned !== 'boolean') return invalidResponse();
    const serial_number = canonicalSerial(unit.serial_number);
    const key = serial_number.toLowerCase();
    if (serials.has(key)) return invalidResponse();
    serials.add(key);
    while (index < lines.length && lines[index].variant_id < variant_id) { index += 1; ordinal = 0; }
    const line = lines[index];
    if (!line || line.variant_id !== variant_id || position <= ordinal || position > line.sold) return invalidResponse();
    ordinal = position;
    return Object.freeze({ variant_id, ordinal: position, serial_number, returned: unit.returned });
  });
  return Object.freeze(rows);
}

/**
 * What one sale already returned and what is left, admitted whole or not at all. The block is
 * the sale's own answer, so it names every line of the document, in order, with the quantity the
 * sale froze, and it never contradicts itself: `remaining` is `sold` minus `returned`, the
 * returned quantities are the money it already handed back at the price of the sale, and
 * `fully_returned` says exactly what the lines say (S14, S15, S18).
 */
function saleReturnStatus(value: unknown, lines: readonly SaleDetailLine[]): SaleReturnStatus {
  const record = fields(value, ['returned_amount', 'fully_returned', 'deadline', 'expired', 'lines', 'units']);
  const returned_amount = positiveMoney(record.returned_amount);
  if (typeof record.fully_returned !== 'boolean' || typeof record.expired !== 'boolean') return invalidResponse();
  const deadline = timestamp(record.deadline);
  if (!Array.isArray(record.lines) || record.lines.length !== lines.length) return invalidResponse();
  let previous = 0;
  let remaining = 0;
  let cents = 0n;
  const rows = record.lines.map((entry, index) => {
    const line = fields(entry, ['variant_id', 'sold', 'returned', 'remaining']);
    const variant_id = variantID(line.variant_id);
    const sold = integer(line.sold, 1, maxQuantity);
    const returned = integer(line.returned, 0, maxQuantity);
    const left = integer(line.remaining, 0, maxQuantity);
    const detail = lines[index];
    if (detail.variant_id !== variant_id || detail.quantity !== sold) return invalidResponse();
    if (variant_id <= previous || returned > sold || left !== sold - returned) return invalidResponse();
    previous = variant_id;
    remaining += left;
    cents += moneyCents(detail.unit_price) * BigInt(returned);
    return Object.freeze({ variant_id, sold, returned, remaining: left });
  });
  if (record.fully_returned !== (remaining === 0)) return invalidResponse();
  if (moneyCents(returned_amount) !== cents) return invalidResponse();
  return Object.freeze({ returned_amount, fully_returned: record.fully_returned, deadline,
    expired: record.expired, lines: Object.freeze(rows), units: saleReturnUnits(record.units, rows) });
}

/** Parses one document with the catalogue identity of every line and what it already returned. */
export function parseSaleDetail(raw: string): SaleDetail {
  const record = fields(decode(raw), [...saleDetailKeys, 'returns'], false);
  if (saleDetailKeys.some(key => !Object.hasOwn(record, key))) return invalidResponse();
  const settlement = payments(record.payments);
  const label = paymentLabel(settlement);
  if (record.payment_method !== label) return invalidResponse();
  // A document stored before the sold unit existed answers an empty units array in every
  // line. It is recoverable history, so it is read with its lines and its prices and no
  // unit is invented; a document with units in some lines only is refused as corrupt.
  const noUnits = carriesNoUnits(record.lines);
  const lines = lineList(record.lines, entry => detailLine(entry, noUnits));
  ascending(lines);
  boundedUnits(lines);
  const total = wireMoney(record.total);
  if (moneyCents(total) !== totalOf(lines) || paymentsTotal(settlement) !== moneyCents(total)) return invalidResponse();
  const customer_name = customerName(record.customer_name);
  const client = customer(record.customer);
  if (client.name !== customer_name) return invalidResponse();
  const created_at = timestamp(record.created_at);
  // The returns key is additive: a document published before it answers the header, the client,
  // the settlement and the lines it always did, and nothing about the month is invented here (S5).
  const returns = Object.hasOwn(record, 'returns') ? saleReturnStatus(record.returns, lines) : null;
  if (returns !== null && Date.parse(returns.deadline) <= Date.parse(created_at)) return invalidResponse();
  return Object.freeze({
    id: integer(record.id, 1, Number.MAX_SAFE_INTEGER),
    branch_sequence: integer(record.branch_sequence, 1, 999_999_999),
    warranty_number: warrantyNumber(record.warranty_number), payment_method: label, payments: settlement,
    customer_name, customer: client, total, created_at, lines, returns,
  });
}

/** The kind of one return document: exactly one of the two words of the counter. */
function returnKind(value: unknown): SaleReturnKind {
  if (value !== 'cancelacion' && value !== 'devolucion') return invalidResponse();
  return value;
}

/** The batteries one returned line brings back: their ordinals and their serials, once each. */
function returnedUnits(value: unknown, count: number, serials: Set<string>): readonly SaleReturnedUnit[] {
  if (!Array.isArray(value) || value.length > count) return invalidResponse();
  let previous = 0;
  const rows = value.map(entry => {
    const unit = fields(entry, ['ordinal', 'serial_number']);
    const ordinal = integer(unit.ordinal, 1, maxQuantity);
    if (ordinal <= previous) return invalidResponse();
    previous = ordinal;
    const serial_number = canonicalSerial(unit.serial_number);
    const key = serial_number.toLowerCase();
    if (serials.has(key)) return invalidResponse();
    serials.add(key);
    return Object.freeze({ ordinal, serial_number });
  });
  return Object.freeze(rows);
}

/**
 * Parses the answer that states a return: the document under its own key, with the price the
 * sale was sold for, the exact subtotal of every line and the money of the document compared in
 * integer cents, so a response that does not close is rejected whole (S14, S18).
 */
export function parseSaleReturnDocument(raw: string): SaleReturnDocument {
  const record = fields(decode(raw), ['return']);
  const document = fields(record.return, ['id', 'sale_id', 'branch_location_id', 'kind', 'amount', 'reason',
    'created_by_account_id', 'created_at', 'lines']);
  const kind = returnKind(document.kind);
  const reason = canonicalReturnReason(text(document.reason));
  if (reason !== document.reason) return invalidResponse();
  if (!Array.isArray(document.lines) || document.lines.length < 1 || document.lines.length > maxCartLines) {
    return invalidResponse();
  }
  let previous = 0;
  let cents = 0n;
  const serials = new Set<string>();
  const lines = document.lines.map(entry => {
    const line = fields(entry, ['variant_id', 'quantity', 'unit_price', 'subtotal', 'units']);
    const variant_id = variantID(line.variant_id);
    if (variant_id <= previous) return invalidResponse();
    previous = variant_id;
    const count = quantity(line.quantity);
    const unit_price = wireMoney(line.unit_price);
    const subtotal = wireMoney(line.subtotal);
    if (moneyCents(subtotal) !== moneyCents(unit_price) * BigInt(count)) return invalidResponse();
    cents += moneyCents(subtotal);
    return Object.freeze({ variant_id, quantity: count, unit_price, subtotal,
      units: returnedUnits(line.units, count, serials) });
  });
  const amount = wireMoney(document.amount);
  if (moneyCents(amount) !== cents) return invalidResponse();
  return Object.freeze({
    id: integer(document.id, 1, Number.MAX_SAFE_INTEGER),
    sale_id: integer(document.sale_id, 1, Number.MAX_SAFE_INTEGER),
    branch_location_id: integer(document.branch_location_id, 2, 32767),
    kind, amount, reason,
    created_by_account_id: integer(document.created_by_account_id, 1, Number.MAX_SAFE_INTEGER),
    created_at: timestamp(document.created_at),
    lines: Object.freeze(lines),
  });
}

/** One admitted refusal: the code, the line it names, the serial it names, the side of an open
 * settlement and the client data a warranty refusal names. */
export interface SalesErrorDetail {
  readonly code: SalesErrorCode;
  readonly variant_id: number | null;
  readonly serial_number: string | null;
  readonly mismatch: PaymentsMismatch | null;
  readonly customer_fields: readonly WarrantyCustomerField[];
}

/**
 * The client data a warranty refusal names, in the paper's order and never twice: anything else
 * is not evidence of which data are missing, so it fails closed.
 */
function refusedCustomerFields(value: unknown): readonly WarrantyCustomerField[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > warrantyCustomerFields.length) {
    return invalidResponse();
  }
  const ranks = value.map(entry => {
    if (typeof entry !== 'string') return invalidResponse();
    const rank = warrantyCustomerFields.indexOf(entry as WarrantyCustomerField);
    return rank < 0 ? invalidResponse() : rank;
  });
  if (ranks.some((rank, index) => index > 0 && rank <= ranks[index - 1])) return invalidResponse();
  return Object.freeze(ranks.map(rank => warrantyCustomerFields[rank]));
}

export function parseSalesError(raw: string, status: number): SalesErrorDetail {
  const admitted = salesAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const envelope = fields(decode(raw), ['error', 'variant_id', 'serial_number', 'missing', 'excess'], false);
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as SalesErrorCode)) return invalidResponse();
  const keys = Object.keys(envelope).sort();
  const bare = { variant_id: null, serial_number: null, mismatch: null, customer_fields: Object.freeze([]) } as const;
  if (code === 'payments_mismatch') {
    const sides = (['missing', 'excess'] as const).filter(side => Object.hasOwn(envelope, side));
    if (sides.length !== 1 || keys.length !== 2) return invalidResponse();
    const side = sides[0];
    let amount: string;
    try { amount = paidMoney(envelope[side]); } catch { return invalidResponse(); }
    return { code: code as SalesErrorCode, variant_id: null, serial_number: null,
      mismatch: { side, amount }, customer_fields: Object.freeze([]) };
  }
  // The client of the warranty is its own refusal: it names every missing datum in the paper's
  // order, or it is the house envelope of the database trigger and names none.
  if (code === 'warranty_customer_incomplete') {
    if (keys.length === 1) return { code: code as SalesErrorCode, ...bare };
    if (keys.length !== 2 || !Object.hasOwn(envelope, 'missing')) return invalidResponse();
    return { code: code as SalesErrorCode, variant_id: null, serial_number: null, mismatch: null,
      customer_fields: refusedCustomerFields(envelope.missing) };
  }
  if (lineRefusals.includes(code as SalesErrorCode)) {
    if (keys.length !== 2 || !Object.hasOwn(envelope, 'variant_id')) return invalidResponse();
    return { code: code as SalesErrorCode, variant_id: integer(envelope.variant_id, 1, maxSaleID),
      serial_number: null, mismatch: null, customer_fields: Object.freeze([]) };
  }
  // D8: a refusal that names one battery answers with its own envelope, the serial and nothing
  // else; a refusal that could not read it keeps the house envelope, without an invented serial.
  if (serialRefusals.includes(code as SalesErrorCode)) {
    if (keys.length !== 2 || !Object.hasOwn(envelope, 'serial_number')) return invalidResponse();
    return { code: code as SalesErrorCode, variant_id: null,
      serial_number: canonicalSerial(envelope.serial_number), mismatch: null, customer_fields: Object.freeze([]) };
  }
  if (keys.length !== 1) return invalidResponse();
  return { code: code as SalesErrorCode, ...bare };
}

// ---------------------------------------------------------------------------------
// The write payload the counter freezes
// ---------------------------------------------------------------------------------

/** A draft number is a plain integer, not a parsed wire number. */
function draftInteger(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return invalidPayload();
  return value;
}

function paymentsTotal(payments: readonly SalePayment[]): bigint {
  return payments.reduce((total, payment) => total + moneyCents(payment.amount), 0n);
}

function canonicalPayment(value: unknown): PaymentWire {
  const record = fields(value, ['method', 'amount'], false);
  if (Object.keys(record).length !== 2) return invalidPayload();
  const method = record.method;
  if (typeof method !== 'string' || !inputMethods.includes(method)) return invalidPayload();
  const amount = wireMoney(record.amount);
  if (moneyCents(amount) === 0n) return invalidPayload();
  return Object.freeze({ method, amount });
}

/** One written serial of the payload: the seller read it, so it is never empty. */
function draftSerial(value: unknown): string {
  if (typeof value !== 'string') return invalidPayload();
  const serial = value.trim();
  if (serial === '' || serial.length > maxSerialLength) return invalidPayload();
  if (serial.includes('\0') || !serial.isWellFormed()) return invalidPayload();
  return serial;
}

/**
 * The one free field of the client, trimmed before it is bounded the way the server
 * canonicalizes it. The padded draft and the trimmed answered document are the same sale,
 * so D9 holds on both sides of the echo check.
 */
function canonicalAddress(value: unknown): string {
  if (typeof value !== 'string' || value.includes('\0') || !value.isWellFormed()) return invalidPayload();
  const address = value.trim();
  if (address.length > maxCustomerAddress) return invalidPayload();
  return address;
}

/**
 * The units of one payload line: exactly as many as its quantity for a battery, each with a
 * written serial and the term key always present (an integer or `null`), and the empty array
 * for a product, because a product is counted and carries no piece. The key is always sent.
 */
function canonicalUnits(value: unknown, quantity: number, serials: Set<string>): readonly SaleUnitWire[] {
  if (!Array.isArray(value)) return invalidPayload();
  // A product line is the one that says so with the empty array: never a missing key.
  if (value.length === 0) return Object.freeze([]);
  if (value.length !== quantity) return invalidPayload();
  const units = value.map(entry => {
    const unit = fields(entry, ['serial_number', 'warranty_months'], false);
    if (Object.keys(unit).length !== 2) return invalidPayload();
    const serial_number = draftSerial(unit.serial_number);
    const key = serial_number.toLowerCase();
    if (serials.has(key)) return invalidPayload();
    serials.add(key);
    const months = unit.warranty_months === null
      ? null
      : draftInteger(unit.warranty_months, minWarrantyMonths, maxWarrantyMonths);
    return Object.freeze({ serial_number, warranty_months: months });
  });
  return Object.freeze(units);
}

/**
 * Admits the exact body of `POST /api/sales`: only the methods, the lines and the units the
 * contract takes, every amount canonical, one written serial and a valid term per battery
 * and a client the warranty can name. Anything else fails closed before a single byte is
 * sent, including the absent address key and a term key that is missing instead of `null`.
 */
export function canonicalCreateSaleInput(input: CreateSaleInput): CreateSaleInput {
  const record = fields(input, ['payments', 'customer', 'lines'], false);
  if (Object.keys(record).length !== 3) return invalidPayload();
  if (!Array.isArray(record.payments) || record.payments.length < 1 || record.payments.length > inputMethods.length) {
    return invalidPayload();
  }
  let previous = -1;
  const payments = record.payments.map(entry => {
    const payment = canonicalPayment(entry);
    const rank = frozenOrder.indexOf(payment.method);
    if (rank <= previous) return invalidPayload();
    previous = rank;
    return payment;
  });
  const client = fields(record.customer, ['name', 'phone', 'document', 'address'], false);
  if (Object.keys(client).length !== 4) return invalidPayload();
  // The name may be empty: a sale of products alone issues no warranty and names nobody. It is
  // the document's kinds that decide whether the client is required, and that is judged below.
  const name = typeof client.name === 'string' ? client.name.trim() : invalidPayload();
  if (name.length > maxCustomerName || name.includes('\0') || !name.isWellFormed()) return invalidPayload();
  const phone = optionalText(client.phone, maxCustomerPhone);
  const document = optionalText(client.document, maxCustomerDocument);
  const address = canonicalAddress(client.address);
  if (!Array.isArray(record.lines) || record.lines.length < 1 || record.lines.length > maxCartLines) return invalidPayload();
  const variants = new Set<number>();
  const serials = new Set<string>();
  let unitsTotal = 0;
  const lines = record.lines.map(entry => {
    const line = fields(entry, ['variant_id', 'quantity', 'unit_price', 'units'], false);
    if (Object.keys(line).length !== 4) return invalidPayload();
    const variant_id = draftInteger(line.variant_id, 1, maxSaleID);
    if (variants.has(variant_id)) return invalidPayload();
    variants.add(variant_id);
    const count = draftInteger(line.quantity, 1, maxQuantity);
    const units = canonicalUnits(line.units, count, serials);
    unitsTotal += units.length;
    return Object.freeze({
      variant_id, quantity: count, unit_price: wireMoney(line.unit_price), units,
    });
  });
  if (unitsTotal > maxSaleUnits) return invalidPayload();
  // S9: a document carrying a battery issues a warranty, so it names its client with the three
  // data the paper prints; a document of products alone passes with the four keys empty.
  if (unitsTotal > 0 && [name, phone, document].some(value => value.trim() === '')) return invalidPayload();
  return Object.freeze({
    payments: Object.freeze(payments),
    customer: Object.freeze({ name, phone, document, address }),
    lines: Object.freeze(lines),
  });
}

/**
 * Admits the exact body of `POST /api/sales/{id}/returns`: one of the two kinds, the idempotency
 * key the contract admits, the motive trimmed and bounded, and the lines a partial return states
 * -- a cancellation states none at all, because a cancellation is the sale (S1, S16). Anything
 * else fails closed before a single byte is sent.
 */
export function canonicalReturnInput(input: SaleReturnInput): SaleReturnInput {
  const record = fields(input, ['kind', 'operation_key', 'reason', 'lines'], false);
  const kind = returnKind(record.kind);
  const operation_key = record.operation_key;
  if (typeof operation_key !== 'string' || !saleReturnKeyShape.test(operation_key)) return invalidPayload();
  if (typeof record.reason !== 'string') return invalidPayload();
  const reason = canonicalReturnReason(record.reason);
  if (kind === 'cancelacion') {
    if (Object.hasOwn(record, 'lines')) return invalidPayload();
    return Object.freeze({ kind, operation_key, reason });
  }
  if (!Array.isArray(record.lines) || record.lines.length < 1 || record.lines.length > maxCartLines) {
    return invalidPayload();
  }
  const variants = new Set<number>();
  const lines = record.lines.map(entry => {
    const line = fields(entry, ['variant_id', 'quantity'], false);
    if (Object.keys(line).length !== 2) return invalidPayload();
    const variant_id = draftInteger(line.variant_id, 1, maxSaleID);
    if (variants.has(variant_id)) return invalidPayload();
    variants.add(variant_id);
    return Object.freeze({ variant_id, quantity: draftInteger(line.quantity, 1, maxQuantity) });
  }).sort((left, right) => left.variant_id - right.variant_id);
  return Object.freeze({ kind, operation_key, reason, lines: Object.freeze(lines) });
}

/**
 * The answered return is evidence only when it repeats the intent that was sent: its kind, its
 * motive and, for a partial return, the exact lines of the counter. A cancellation states the
 * whole sale, whose lines this body never carries, so its own money is what the parser compared.
 */
export function matchesReturn(input: SaleReturnInput, document: SaleReturnDocument): boolean {
  let expected: SaleReturnInput;
  try { expected = canonicalReturnInput(input); } catch { return false; }
  if (document.kind !== expected.kind || document.reason !== expected.reason) return false;
  if (expected.kind === 'cancelacion') return true;
  const sent = expected.lines ?? [];
  if (document.lines.length !== sent.length) return false;
  return sent.every((line, index) => document.lines[index].variant_id === line.variant_id
    && document.lines[index].quantity === line.quantity);
}

/**
 * The creation reply is evidence only when it repeats the exact sale this counter sent:
 * the same settlement, every line and every one of its batteries, and the same client,
 * address included.
 */
export function matchesCreateSale(input: CreateSaleInput, sale: SaleDocument): boolean {
  let expected: CreateSaleInput;
  try { expected = canonicalCreateSaleInput(input); } catch { return false; }
  if (sale.payments.length !== expected.payments.length) return false;
  const settled = expected.payments.every((payment, index) => {
    const written = sale.payments[index];
    return written.method === payment.method
      && moneyCents(written.amount) === moneyCents(payment.amount);
  });
  if (!settled) return false;
  if (sale.customer.name !== expected.customer.name || sale.customer.phone !== expected.customer.phone
    || sale.customer.document !== expected.customer.document
    || sale.customer.address !== expected.customer.address) return false;
  if (sale.lines.length !== expected.lines.length) return false;
  const sent = new Map(expected.lines.map(line => [line.variant_id, line]));
  for (const line of sale.lines) {
    const asked = sent.get(line.variant_id);
    if (!asked) return false;
    if (line.quantity !== asked.quantity) return false;
    if (moneyCents(line.unit_price) !== moneyCents(asked.unit_price)) return false;
    if (line.units.length !== asked.units.length) return false;
    const sameUnits = asked.units.every((unit, index) => {
      const written = line.units[index];
      return written.serial_number === unit.serial_number
        && written.warranty_months === unit.warranty_months;
    });
    if (!sameUnits) return false;
  }
  const expectedTotal = expected.lines.reduce((total, line) => total + moneyCents(line.unit_price) * BigInt(line.quantity), 0n);
  return moneyCents(sale.total) === expectedTotal;
}

// ---------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------

export class SalesAPIError extends Error {
  constructor(public readonly code: SalesErrorCode, public readonly status: number | null,
    public readonly variantId: number | null = null,
    public readonly mismatch: PaymentsMismatch | null = null,
    public readonly serialNumber: string | null = null,
    public readonly customerFields: readonly WarrantyCustomerField[] = Object.freeze([])) {
    super(code); this.name = 'SalesAPIError';
  }
}

const jsonHeader = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const csrfToken = /^[A-Za-z0-9_-]+$/;

function failure(reply: Response, raw: string, status: number): never {
  const malformed = () => new SalesAPIError('invalid_response', reply.status);
  let detail: SalesErrorDetail;
  try { detail = parseSalesError(raw, status); } catch { throw malformed(); }
  throw new SalesAPIError(detail.code, status, detail.variant_id, detail.mismatch, detail.serial_number,
    detail.customer_fields);
}

async function read(reply: Response, signal?: AbortSignal): Promise<string> {
  try { return await reply.text(); } catch (error) {
    const aborted = signal?.aborted === true
      || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
    throw new SalesAPIError(aborted ? 'aborted' : 'network', null);
  }
}

export function createSalesAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  async function get<T>(path: string, status: number, parse: (raw: string) => T, signal?: AbortSignal): Promise<T> {
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal });
      raw = await read(reply, signal);
    } catch (error) {
      if (error instanceof SalesAPIError) throw error;
      const aborted = signal?.aborted === true
        || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
      throw new SalesAPIError(aborted ? 'aborted' : 'network', null);
    }
    if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw new SalesAPIError('invalid_response', reply.status);
    if (reply.status !== status) failure(reply, raw, reply.status);
    try { return parse(raw); } catch { throw new SalesAPIError('invalid_response', reply.status); }
  }

  return {
    async sellable(query: SellableQuery, signal?: AbortSignal): Promise<SellablePage> {
      let path: string;
      try { path = sellablePath(query); } catch { throw new SalesAPIError('invalid_request', null); }
      const page = await get(path, 200, parseSellablePage, signal);
      // A page that does not answer the exact query is not evidence about it.
      if (page.page !== query.page || page.page_size !== query.page_size) {
        throw new SalesAPIError('invalid_response', 200);
      }
      return page;
    },

    async history(query: SalesQuery, signal?: AbortSignal): Promise<SalesPage> {
      let path: string;
      try { path = salesHistoryPath(query); } catch { throw new SalesAPIError('invalid_request', null); }
      const page = await get(path, 200, parseSalePage, signal);
      if (page.page !== query.page || page.page_size !== query.page_size) {
        throw new SalesAPIError('invalid_response', 200);
      }
      return page;
    },

    async detail(id: number, signal?: AbortSignal): Promise<SaleDetail> {
      let path: string;
      try { path = saleDetailPath(id); } catch { throw new SalesAPIError('invalid_request', null); }
      return get(path, 200, parseSaleDetail, signal);
    },

    /**
     * Registers the sale. The payload and the token are frozen before any await, so a
     * caller cannot reclassify an in-flight write by mutating its draft.
     */
    async create(input: CreateSaleInput, csrf: string, signal?: AbortSignal): Promise<SaleDocument> {
      let body: string;
      let sent: CreateSaleInput;
      try {
        if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalCreateSaleInput(input);
        body = JSON.stringify(sent);
      } catch { throw new SalesAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch('/api/sales', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
        raw = await read(reply, signal);
      } catch (error) {
        if (error instanceof SalesAPIError) throw error;
        const aborted = signal?.aborted === true
          || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
        throw new SalesAPIError(aborted ? 'aborted' : 'network', null);
      }
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw new SalesAPIError('invalid_response', reply.status);
      if (reply.status !== 201) failure(reply, raw, reply.status);
      let sale: SaleDocument;
      try { sale = parseCreatedSale(raw); } catch { throw new SalesAPIError('invalid_response', reply.status); }
      if (!matchesCreateSale(sent, sale)) throw new SalesAPIError('invalid_response', reply.status);
      return sale;
    },

    /**
     * States the return of one sale: the whole document coming back or a part of it. The exact
     * body and the token are frozen before any await, so a caller cannot reclassify an in-flight
     * return by mutating its draft (S16).
     */
    async returnSale(id: number, input: SaleReturnInput, csrf: string,
      signal?: AbortSignal): Promise<SaleReturnDocument> {
      let body: string;
      let sent: SaleReturnInput;
      let path: string;
      try {
        if (typeof csrf !== 'string' || !csrfToken.test(csrf)) throw new Error('Missing CSRF token');
        path = saleReturnPath(id);
        sent = canonicalReturnInput(input);
        body = JSON.stringify(sent);
      } catch { throw new SalesAPIError('invalid_request', null); }
      let reply: Response;
      let raw: string;
      try {
        reply = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body });
        raw = await read(reply, signal);
      } catch (error) {
        if (error instanceof SalesAPIError) throw error;
        const aborted = signal?.aborted === true
          || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
        throw new SalesAPIError(aborted ? 'aborted' : 'network', null);
      }
      if (!jsonHeader.test(reply.headers.get('Content-Type') ?? '')) throw new SalesAPIError('invalid_response', reply.status);
      if (reply.status !== 201) failure(reply, raw, reply.status);
      let document: SaleReturnDocument;
      try { document = parseSaleReturnDocument(raw); } catch { throw new SalesAPIError('invalid_response', reply.status); }
      // The document answers the sale this call named, and it repeats the intent that was sent.
      if (document.sale_id !== id || !matchesReturn(sent, document)) {
        throw new SalesAPIError('invalid_response', reply.status);
      }
      return document;
    },
  };
}
