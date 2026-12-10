import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import type { Item } from './domains/model';
import type { WholesalePriceRow } from './domains/catalogPricesModel';
import type { Polarity } from './domains/pointOfSaleModel';
import { centsToMoney, formatMoney, moneyCents, parseTypedMoney } from './shared/money';
import { parseWholesaleBusinessValue, type WholesaleBusiness } from './wholesaleBusinessesModel';

// The warehouse's wholesale desk: a sale is a business of the registry, a set of batteries
// with a quantity, and the amount collected on the spot. It has no price field — every line
// carries the amount the wholesale catalogue holds — so the issue body is exactly three keys.
// Money is canonical decimal text end to end and is summed in integer cents, never a float (S16).

export const wholesaleMaxLines = 100;
export const wholesaleMaxQuantity = 1_000_000;
export const wholesaleMaxID = 2_147_483_647;
export const wholesaleCatalogueUnavailable =
  'No se pudo consultar el catálogo mayorista del Almacén. Revisá la conexión e intentá de nuevo.';

/** One sellable battery of the warehouse: its variant, its catalogue amount and its stock. */
export interface WholesaleCatalogueItem {
  readonly variant_id: number;
  readonly catalog_entry_id: number;
  readonly brand: string;
  readonly model: string;
  readonly capacity_ah: string;
  readonly polarity: Polarity;
  /** The warehouse's amount for this battery, read from the catalogue and never edited here. */
  readonly unit_price: string;
  /** What the warehouse can hand over: existing minus reserved, its own location's stock. */
  readonly available: bigint;
}
/** One line of the sale in progress: the catalogue item and the quantity being sold. */
export interface WholesaleLine { readonly item: WholesaleCatalogueItem; readonly quantity: number }
export type WholesaleLinesEdit =
  | { readonly ok: true; readonly lines: readonly WholesaleLine[] }
  | { readonly ok: false; readonly message: string };

/** One line of the issue body: the variant and a quantity, and no price of any kind. */
export interface WholesaleIssueLine { readonly variant_id: number; readonly quantity: number }
/** The frozen issue body: exactly the business, the collected amount and the lines. */
export interface WholesaleIssueInput {
  readonly business_id: number;
  readonly collected_at_issue: string;
  readonly lines: readonly WholesaleIssueLine[];
}
export type WholesaleIssueValidation =
  | { readonly valid: true; readonly input: WholesaleIssueInput }
  | { readonly valid: false; readonly message: string };

export type WholesaleSalesErrorCode = 'invalid_request' | 'retired_business' | 'not_priced'
  | 'insufficient_stock' | 'unauthenticated' | 'forbidden' | 'not_found' | 'conflict'
  | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

export const wholesaleSalesErrorMessages: Record<WholesaleSalesErrorCode, string> = {
  invalid_request: 'El servidor rechazó la venta: revisá el negocio, las cantidades y lo cobrado. No se emitió nada.',
  retired_business: 'El negocio de la venta fue retirado del registro: elegí otro negocio. No se emitió nada.',
  not_priced: 'La batería no tiene precio mayorista: no se puede vender al por mayor. No se emitió nada.',
  insufficient_stock: 'El Almacén no tiene stock suficiente para esta venta. No se emitió nada.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se emitió nada.',
  forbidden: 'No tenés permiso para emitir ventas mayoristas. No se emitió nada.',
  not_found: 'El negocio o el documento ya no existe. Actualizá la lista: no se emitió nada.',
  conflict: 'La venta ya no admite esa operación. Actualizá el mostrador y volvé a intentar. No se emitió nada.',
  service_unavailable: 'El servicio no está disponible. Conservamos tu venta para reintentar.',
  invalid_response: 'La respuesta del servidor no es válida. Conservamos tu venta: no se emitió nada.',
  network: 'No se pudo conectar con el servidor. Conservamos tu venta para reintentar.',
  aborted: 'La operación se interrumpió. Conservamos tu venta para reintentar.',
};

export const wholesaleQuantityMessage = `La cantidad debe ser un número entero de 1 a ${wholesaleMaxQuantity}.`;
export const wholesaleLineLimitMessage = `Una venta lleva como máximo ${wholesaleMaxLines} líneas.`;
export const wholesaleMissingLineMessage = 'Esa batería ya no está en la venta: actualizá el catálogo.';
export const wholesaleNoBusinessMessage = 'Elegí el negocio del registro para confirmar la venta.';
export const wholesaleNoLinesMessage = 'Agregá al menos una batería del catálogo para confirmar la venta.';
export const wholesaleCollectedMessage = 'Escribí un monto válido, con hasta dos decimales.';
export const wholesaleCollectedOverMessage = 'Lo cobrado no puede superar el total de la venta.';
export const wholesaleTotalMessage = 'El total de la venta supera el monto máximo que admite el documento.';

export function wholesaleCatalogueLabel(item: WholesaleCatalogueItem): string {
  return `${item.brand} ${item.model}`;
}
export function wholesaleCatalogueDetail(item: WholesaleCatalogueItem): string {
  return `${item.capacity_ah} Ah · ${item.polarity}`;
}
export function wholesaleStockMessage(item: WholesaleCatalogueItem, quantity: number): string {
  return `No hay stock suficiente en el Almacén para ${wholesaleCatalogueLabel(item)}: `
    + `pediste ${quantity} y hay ${item.available.toString()}. Ajustá la cantidad antes de emitir la venta.`;
}

/**
 * Joins the wholesale catalogue to the warehouse's stock by catalogue entry: a battery with
 * no wholesale amount is not sellable wholesale and never reaches the desk, and what the
 * desk shows as available is the warehouse's own row, never a branch's.
 */
export function buildWholesaleCatalogue(rows: readonly WholesalePriceRow[],
  items: readonly Item[]): readonly WholesaleCatalogueItem[] {
  const priced = new Map<number, string>();
  for (const row of rows) {
    if (row.wholesale_price !== null) priced.set(row.catalog_entry_id, row.wholesale_price.price);
  }
  const catalogue: WholesaleCatalogueItem[] = [];
  for (const item of items) {
    if (item.kind !== 'battery' || item.battery === null) continue;
    const unit_price = priced.get(item.catalog_entry_id);
    if (unit_price === undefined) continue;
    catalogue.push(Object.freeze({
      variant_id: item.variant_id, catalog_entry_id: item.catalog_entry_id,
      brand: item.battery.brand, model: item.battery.model, capacity_ah: item.battery.capacity_ah,
      polarity: item.battery.polarity, unit_price, available: item.available,
    }));
  }
  return Object.freeze(catalogue);
}

/** Exact cents of one line: unit price times quantity, never a floating point product. */
export function wholesaleLineSubtotal(line: WholesaleLine): bigint {
  return moneyCents(line.item.unit_price) * BigInt(line.quantity);
}
/** The total of the sale, in integer cents. */
export function wholesaleTotal(lines: readonly WholesaleLine[]): bigint {
  return lines.reduce((sum, line) => sum + wholesaleLineSubtotal(line), 0n);
}

/** One typed quantity, admitted only when it is a whole number inside the stock the desk sees. */
export function parseWholesaleQuantity(item: WholesaleCatalogueItem, text: string):
  { readonly valid: true; readonly quantity: number } | { readonly valid: false; readonly message: string } {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!/^(0|[1-9]\d*)$/.test(trimmed)) return { valid: false, message: wholesaleQuantityMessage };
  const quantity = Number(trimmed);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > wholesaleMaxQuantity) {
    return { valid: false, message: wholesaleQuantityMessage };
  }
  if (BigInt(quantity) > item.available) return { valid: false, message: wholesaleStockMessage(item, quantity) };
  return { valid: true, quantity };
}

/** Adds one unit of a battery: one line per variant, and never more than the warehouse holds. */
export function addWholesaleLine(lines: readonly WholesaleLine[],
  item: WholesaleCatalogueItem): WholesaleLinesEdit {
  const existing = lines.find(line => line.item.variant_id === item.variant_id);
  if (existing !== undefined) return setWholesaleQuantity(lines, item.variant_id, existing.quantity + 1);
  if (lines.length >= wholesaleMaxLines) return { ok: false, message: wholesaleLineLimitMessage };
  if (item.available < 1n) return { ok: false, message: wholesaleStockMessage(item, 1) };
  return { ok: true, lines: Object.freeze([...lines, Object.freeze({ item, quantity: 1 })]) };
}

/** Sets one line's quantity, refusing a value outside the document or above the warehouse stock. */
export function setWholesaleQuantity(lines: readonly WholesaleLine[], variantID: number,
  quantity: number): WholesaleLinesEdit {
  const line = lines.find(entry => entry.item.variant_id === variantID);
  if (line === undefined) return { ok: false, message: wholesaleMissingLineMessage };
  if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity)
    || quantity < 1 || quantity > wholesaleMaxQuantity) {
    return { ok: false, message: wholesaleQuantityMessage };
  }
  if (BigInt(quantity) > line.item.available) {
    return { ok: false, message: wholesaleStockMessage(line.item, quantity) };
  }
  return { ok: true, lines: Object.freeze(lines.map(entry => entry.item.variant_id === variantID
    ? Object.freeze({ ...entry, quantity }) : entry)) };
}

export function removeWholesaleLine(lines: readonly WholesaleLine[], variantID: number): readonly WholesaleLine[] {
  return Object.freeze(lines.filter(line => line.item.variant_id !== variantID));
}

export type WholesaleSettlement =
  | { readonly valid: true; readonly collectedCents: bigint; readonly debtCents: bigint }
  | { readonly valid: false; readonly message: string };

/**
 * What is collected now and what stays owed. A blank box is the explicit zero, the amount may
 * never pass the total, and `total − collected` is exact integer cents.
 */
export function wholesaleSettlement(totalCents: bigint, typed: string): WholesaleSettlement {
  let collected = 0n;
  if (typeof typed === 'string' && typed.trim() !== '') {
    try { collected = parseTypedMoney(typed); } catch { return { valid: false, message: wholesaleCollectedMessage }; }
  }
  if (collected > totalCents) return { valid: false, message: wholesaleCollectedOverMessage };
  return { valid: true, collectedCents: collected, debtCents: totalCents - collected };
}

const canonicalCollected = /^(0|[1-9]\d{0,9})\.\d{2}$/;

function issueInvalid(message: string): { readonly valid: false; readonly message: string } {
  return { valid: false, message };
}

/**
 * Freezes the issue body: exactly `business_id`, `collected_at_issue` and the lines of one
 * variant and one quantity. Any other key — a price above all — is refused here, so it can
 * never reach the wire.
 */
export function canonicalWholesaleIssueInput(input: WholesaleIssueInput): WholesaleIssueInput {
  const record = input as unknown as Record<string, unknown>;
  if (!record || typeof record !== 'object' || Object.keys(record).some(key =>
    !['business_id', 'collected_at_issue', 'lines'].includes(key))) throw new Error('Invalid issue');
  const business_id = record.business_id;
  if (typeof business_id !== 'number' || !Number.isSafeInteger(business_id)
    || business_id < 1 || business_id > Number.MAX_SAFE_INTEGER) throw new Error('Invalid business');
  const collected_at_issue = record.collected_at_issue;
  if (typeof collected_at_issue !== 'string' || !canonicalCollected.test(collected_at_issue)) {
    throw new Error('Invalid collected amount');
  }
  // The canonical box admits `"0.00"` and every other amount the money type can carry.
  moneyCents(collected_at_issue);
  if (!Array.isArray(record.lines) || record.lines.length < 1 || record.lines.length > wholesaleMaxLines) {
    throw new Error('Invalid lines');
  }
  const seen = new Set<number>();
  const lines = record.lines.map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid line');
    const line = value as Record<string, unknown>;
    if (Object.keys(line).some(key => !['variant_id', 'quantity'].includes(key))) throw new Error('Invalid line');
    const variant_id = line.variant_id;
    const quantity = line.quantity;
    if (typeof variant_id !== 'number' || !Number.isInteger(variant_id)
      || variant_id < 1 || variant_id > wholesaleMaxID) throw new Error('Invalid variant');
    if (typeof quantity !== 'number' || !Number.isInteger(quantity)
      || quantity < 1 || quantity > wholesaleMaxQuantity) throw new Error('Invalid quantity');
    if (seen.has(variant_id)) throw new Error('Duplicate variant');
    seen.add(variant_id);
    return Object.freeze({ variant_id, quantity });
  });
  return Object.freeze({ business_id, collected_at_issue, lines: Object.freeze(lines) });
}

/**
 * Admits one issue of the desk: a registered business, at least one line inside its own stock,
 * and an amount collected that is an amount of the total and not more.
 */
export function wholesaleIssueInput(businessID: number, lines: readonly WholesaleLine[],
  collectedCents: bigint): WholesaleIssueValidation {
  if (typeof businessID !== 'number' || !Number.isSafeInteger(businessID)
    || businessID < 1 || businessID > Number.MAX_SAFE_INTEGER) return issueInvalid(wholesaleNoBusinessMessage);
  if (lines.length === 0) return issueInvalid(wholesaleNoLinesMessage);
  if (lines.length > wholesaleMaxLines) return issueInvalid(wholesaleLineLimitMessage);
  const seen = new Set<number>();
  for (const line of lines) {
    if (seen.has(line.item.variant_id)) return issueInvalid(wholesaleMissingLineMessage);
    seen.add(line.item.variant_id);
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > wholesaleMaxQuantity) {
      return issueInvalid(wholesaleQuantityMessage);
    }
    if (BigInt(line.quantity) > line.item.available) {
      return issueInvalid(wholesaleStockMessage(line.item, line.quantity));
    }
  }
  if (typeof collectedCents !== 'bigint' || collectedCents < 0n) return issueInvalid(wholesaleCollectedMessage);
  const total = wholesaleTotal(lines);
  if (total > 999_999_999_999n) return issueInvalid(wholesaleTotalMessage);
  if (collectedCents > total) return issueInvalid(wholesaleCollectedOverMessage);
  let collected_at_issue: string;
  try { collected_at_issue = centsToMoney(collectedCents); }
  catch { return issueInvalid(wholesaleCollectedMessage); }
  try {
    return { valid: true, input: canonicalWholesaleIssueInput({
      business_id: businessID, collected_at_issue,
      lines: lines.map(line => ({ variant_id: line.item.variant_id, quantity: line.quantity })),
    }) };
  } catch {
    return issueInvalid(wholesaleNoLinesMessage);
  }
}

/** The reply is evidence only when it repeats the exact issue this desk sent. */
export function matchesWholesaleSaleIssue(input: WholesaleIssueInput, sale: WholesaleSale): boolean {
  let expected: WholesaleIssueInput;
  try { expected = canonicalWholesaleIssueInput(input); } catch { return false; }
  if (sale.business.id !== expected.business_id || sale.status !== 'issued') return false;
  if (moneyCents(sale.collected_at_issue) !== moneyCents(expected.collected_at_issue)) return false;
  if (sale.lines.length !== expected.lines.length) return false;
  return expected.lines.every(line => sale.lines.some(seen => seen.variant_id === line.variant_id
    && seen.quantity === line.quantity));
}

// ---------------------------------------------------------------------------------
// The issued document
// ---------------------------------------------------------------------------------

export type WholesaleSaleStatus = 'issued' | 'cancelled';
export type WholesalePaymentMethod = 'cash' | 'card' | 'transfer';

export interface WholesaleSaleLine {
  readonly variant_id: number; readonly catalog_entry_id: number; readonly brand: string;
  readonly model: string; readonly capacity_ah: string; readonly polarity: Polarity;
  readonly quantity: number; readonly unit_price: string; readonly subtotal: string;
}
export interface WholesaleSaleCollection {
  readonly id: number; readonly sale_id: number; readonly amount: string;
  readonly method: WholesalePaymentMethod; readonly collected_at: string;
  readonly registered_by_account_id: number;
}
export interface WholesaleSaleIssuer { readonly account_id: number; readonly display_name: string }
export interface WholesaleSale {
  readonly id: number; readonly number: string; readonly business: WholesaleBusiness;
  readonly status: WholesaleSaleStatus; readonly total: string; readonly collected_at_issue: string;
  readonly collected: string; readonly balance: string; readonly issued_at: string;
  readonly issued_by: WholesaleSaleIssuer; readonly cancelled_at: string | null;
  readonly cancellation_motive: string; readonly lines: readonly WholesaleSaleLine[];
  readonly collections: readonly WholesaleSaleCollection[];
}

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }
function decode(raw: string): unknown {
  try { return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } }); }
  catch { return invalidResponse(); }
}
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) return invalidResponse();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key))) return invalidResponse();
  if (keys.some(key => !Object.hasOwn(record, key))) return invalidResponse();
  return record;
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
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) return invalidResponse();
  return value;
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
function amount(value: unknown): string {
  if (typeof value !== 'string' || !canonicalCollected.test(value)) return invalidResponse();
  return value;
}
function positiveAmount(value: unknown): string {
  const raw = amount(value);
  if (moneyCents(raw) <= 0n) return invalidResponse();
  return raw;
}
function numberText(value: unknown): string {
  const raw = text(value);
  const match = /^VM-([1-9]\d{0,4})-(\d{6})$/.exec(raw);
  if (match === null) return invalidResponse();
  const location = Number(match[1]);
  const sequence = Number(match[2]);
  if (!Number.isSafeInteger(location) || location < 1 || location > 32767) return invalidResponse();
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 999999) return invalidResponse();
  return raw;
}
function motive(value: unknown): string {
  const raw = text(value);
  if (raw !== raw.trim() || [...raw].length < 1 || [...raw].length > 200) return invalidResponse();
  return raw;
}
function polar(value: unknown): Polarity {
  if (value === 'L' || value === 'R') return value;
  return invalidResponse();
}

function saleLine(value: unknown): WholesaleSaleLine {
  const line = fields(value, ['variant_id', 'catalog_entry_id', 'brand', 'model', 'capacity_ah',
    'polarity', 'quantity', 'unit_price', 'subtotal']);
  const quantity = integer(line.quantity, 1, wholesaleMaxQuantity);
  const unit_price = positiveAmount(line.unit_price);
  const subtotal = positiveAmount(line.subtotal);
  if (moneyCents(subtotal) !== moneyCents(unit_price) * BigInt(quantity)) return invalidResponse();
  return Object.freeze({ variant_id: integer(line.variant_id, 1, wholesaleMaxID),
    catalog_entry_id: integer(line.catalog_entry_id, 1, wholesaleMaxID), brand: text(line.brand),
    model: text(line.model), capacity_ah: text(line.capacity_ah), polarity: polar(line.polarity),
    quantity, unit_price, subtotal });
}

function collection(value: unknown): WholesaleSaleCollection {
  const payment = fields(value, ['id', 'sale_id', 'amount', 'method', 'collected_at',
    'registered_by_account_id']);
  if (payment.method !== 'cash' && payment.method !== 'card' && payment.method !== 'transfer') {
    return invalidResponse();
  }
  return Object.freeze({ id: integer(payment.id, 1, Number.MAX_SAFE_INTEGER),
    sale_id: integer(payment.sale_id, 1, Number.MAX_SAFE_INTEGER), amount: positiveAmount(payment.amount),
    method: payment.method, collected_at: timestamp(payment.collected_at),
    registered_by_account_id: integer(payment.registered_by_account_id, 1, Number.MAX_SAFE_INTEGER) });
}

/**
 * Parses one issued document strictly: exact keys, a coherent cancellation fact and money that
 * reconciles — each subtotal, the total, what was collected and what stays owed. A cancelled
 * sale keeps the money it was issued with, so its amounts are read exactly as they were stored.
 */
export function parseWholesaleSale(raw: string): WholesaleSale {
  const record = fields(decode(raw), ['id', 'number', 'business', 'status', 'total',
    'collected_at_issue', 'collected', 'balance', 'issued_at', 'issued_by', 'cancelled_at',
    'cancellation_motive', 'lines', 'collections']);
  if (record.status !== 'issued' && record.status !== 'cancelled') return invalidResponse();
  const cancelled_at = record.cancelled_at === null ? null : timestamp(record.cancelled_at);
  const cancellation_motive = record.cancellation_motive === '' ? '' : motive(record.cancellation_motive);
  // The two states are facts: cancelled has its moment and its motive, issued has neither.
  if (record.status === 'issued' && (cancelled_at !== null || cancellation_motive !== '')) return invalidResponse();
  if (record.status === 'cancelled' && (cancelled_at === null || cancellation_motive === '')) return invalidResponse();
  if (!Array.isArray(record.lines) || record.lines.length < 1 || record.lines.length > wholesaleMaxLines) {
    return invalidResponse();
  }
  const lines = record.lines.map(saleLine);
  if (new Set(lines.map(line => line.variant_id)).size !== lines.length) return invalidResponse();
  if (!Array.isArray(record.collections) || record.collections.length > 10_000) return invalidResponse();
  const collections = record.collections.map(collection);
  if (new Set(collections.map(payment => payment.id)).size !== collections.length) return invalidResponse();
  const totalCents = lines.reduce((sum, line) => sum + moneyCents(line.subtotal), 0n);
  const total = amount(record.total);
  if (moneyCents(total) !== totalCents) return invalidResponse();
  const collectedAtIssue = amount(record.collected_at_issue);
  const collected = amount(record.collected);
  const balance = amount(record.balance);
  const paymentsCents = collections.reduce((sum, payment) => sum + moneyCents(payment.amount), 0n);
  if (moneyCents(collected) !== moneyCents(collectedAtIssue) + paymentsCents) return invalidResponse();
  if (moneyCents(balance) !== totalCents - moneyCents(collected)) return invalidResponse();
  if (moneyCents(collectedAtIssue) > totalCents) return invalidResponse();
  const issuer = fields(record.issued_by, ['account_id', 'display_name']);
  return Object.freeze({ id: integer(record.id, 1, Number.MAX_SAFE_INTEGER),
    number: numberText(record.number), business: parseWholesaleBusinessValue(record.business),
    status: record.status, total, collected_at_issue: collectedAtIssue, collected, balance,
    issued_at: timestamp(record.issued_at), issued_by: Object.freeze({
      account_id: integer(issuer.account_id, 1, Number.MAX_SAFE_INTEGER),
      display_name: text(issuer.display_name) }),
    cancelled_at, cancellation_motive, lines: Object.freeze(lines),
    collections: Object.freeze(collections) });
}

/** The paper of one document: its file name is derived from the number the database allocated. */
export function wholesalePaperPath(id: number): string {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) invalidResponse();
  return `/api/wholesale/sales/${id}/sale.pdf`;
}

// ---------------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------------

export interface WholesaleSaleIssueRefusal {
  readonly code: WholesaleSalesErrorCode;
  readonly variantId: number | null; readonly businessId: number | null;
}

/** The admitted envelope of each status; nothing else may reach the desk. */
export const wholesaleSaleIssueAdmittedErrors: ReadonlyMap<number, readonly WholesaleSalesErrorCode[]> = new Map([
  [400, ['invalid_request', 'retired_business']],
  [401, ['unauthenticated']],
  [403, ['forbidden']],
  [404, ['not_found']],
  [409, ['not_priced', 'insufficient_stock', 'conflict']],
  [503, ['service_unavailable']],
]);

function envelopeCode(raw: string, status: number): WholesaleSalesErrorCode {
  const admitted = wholesaleSaleIssueAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const envelope = fields(decode(raw), ['error']);
  if (typeof envelope.error !== 'string'
    || !admitted.includes(envelope.error as WholesaleSalesErrorCode)) return invalidResponse();
  return envelope.error as WholesaleSalesErrorCode;
}

/** One refused issue: its published cause and the identity that cause names. */
export function parseWholesaleSaleIssueError(raw: string, status: number): WholesaleSaleIssueRefusal {
  if (status === 400) {
    try {
      const refusal = fields(decode(raw), ['error', 'business_id']);
      if (refusal.error === 'retired_business') {
        return { code: 'retired_business', variantId: null,
          businessId: integer(refusal.business_id, 1, Number.MAX_SAFE_INTEGER) };
      }
    } catch { /* The plain envelope below decides what it is. */ }
  }
  if (status === 409) {
    try {
      const refusal = fields(decode(raw), ['error', 'variant_id']);
      if (refusal.error === 'not_priced' || refusal.error === 'insufficient_stock') {
        return { code: refusal.error, variantId: integer(refusal.variant_id, 1, wholesaleMaxID), businessId: null };
      }
    } catch { /* The plain envelope below decides what it is. */ }
  }
  return { code: envelopeCode(raw, status), variantId: null, businessId: null };
}

/** The refusal in the desk's words, naming the product or the business it concerns. */
export function wholesaleIssueRefusalMessage(refusal: WholesaleSaleIssueRefusal, variantLabel: string): string {
  if (refusal.code === 'not_priced') {
    return `La batería ${variantLabel} no tiene precio mayorista: no se puede vender al por mayor. No se emitió nada.`;
  }
  if (refusal.code === 'insufficient_stock') {
    return `No hay stock suficiente en el Almacén para ${variantLabel}: el servidor rechazó la venta. No se emitió nada.`;
  }
  if (refusal.code === 'retired_business') {
    return `El negocio #${refusal.businessId ?? '—'} fue retirado del registro: elegí otro negocio. No se emitió nada.`;
  }
  return wholesaleSalesErrorMessages[refusal.code];
}

// ---------------------------------------------------------------------------------
// The history of one business
// ---------------------------------------------------------------------------------

/**
 * One row of a business's history. It carries the document's own money — frozen — and its
 * state; it is not the document with its lines, which is the detail route's answer.
 */
export interface WholesaleSaleSummary {
  readonly id: number; readonly number: string;
  readonly business_id: number; readonly business_name: string;
  readonly status: WholesaleSaleStatus;
  readonly total: string; readonly collected: string; readonly balance: string;
  readonly issued_at: string; readonly cancelled_at: string | null;
  readonly cancellation_motive: string;
}
export interface WholesaleSalesPage {
  readonly sales: readonly WholesaleSaleSummary[];
  readonly page: number; readonly page_size: number; readonly total: number;
}
/** The frozen read query of a history: one business, one page. */
export interface WholesaleSalesQuery {
  readonly business_id: number; readonly page: number; readonly page_size: number;
}

export const wholesaleSalesPageSizes: readonly number[] = [10, 25, 50];
export const wholesaleSalesDefaultPageSize = 10;
export const wholesaleSalesMaxPage = 1_000_000;
export const wholesaleHistoryUnavailable =
  'No se pudo consultar el historial de ventas del negocio. Revisá la conexión e intentá de nuevo.';

/** One row of the history, read strictly: exact keys and a coherent cancellation fact. */
function saleSummary(value: unknown): WholesaleSaleSummary {
  const row = fields(value, ['id', 'number', 'business_id', 'business_name', 'status', 'total',
    'collected', 'balance', 'issued_at', 'cancelled_at', 'cancellation_motive']);
  if (row.status !== 'issued' && row.status !== 'cancelled') return invalidResponse();
  const cancelled_at = row.cancelled_at === null ? null : timestamp(row.cancelled_at);
  const cancellation_motive = row.cancellation_motive === '' ? '' : motive(row.cancellation_motive);
  // The two states are facts: cancelled has its moment and its motive, issued has neither.
  if (row.status === 'issued' && (cancelled_at !== null || cancellation_motive !== '')) return invalidResponse();
  if (row.status === 'cancelled' && (cancelled_at === null || cancellation_motive === '')) return invalidResponse();
  const total = amount(row.total);
  const collected = amount(row.collected);
  const balance = amount(row.balance);
  // A cancelled sale keeps the money it was issued with: the balance reads total − collected
  // in both states, and it is the business's account — not this row — that drops to zero.
  if (moneyCents(balance) !== moneyCents(total) - moneyCents(collected)) return invalidResponse();
  const business_name = text(row.business_name);
  if (business_name === '' || business_name !== business_name.trim()) return invalidResponse();
  return Object.freeze({ id: integer(row.id, 1, Number.MAX_SAFE_INTEGER), number: numberText(row.number),
    business_id: integer(row.business_id, 1, Number.MAX_SAFE_INTEGER), business_name,
    status: row.status, total, collected, balance, issued_at: timestamp(row.issued_at),
    cancelled_at, cancellation_motive });
}

/**
 * Parses one page of a business's history: newest first, the cancelled documents among the
 * live ones with their motive, and the window inside the total it announces.
 */
export function parseWholesaleSalesPage(raw: string): WholesaleSalesPage {
  const page = fields(decode(raw), ['sales', 'page', 'page_size', 'total']);
  const pageNumber = integer(page.page, 1, wholesaleSalesMaxPage);
  const pageSize = integer(page.page_size, 10, 50);
  if (!wholesaleSalesPageSizes.includes(pageSize)) return invalidResponse();
  const total = integer(page.total, 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(page.sales) || page.sales.length > pageSize) return invalidResponse();
  if (page.sales.length > 0 && (pageNumber - 1) * pageSize + page.sales.length > total) {
    return invalidResponse();
  }
  const ids = new Set<number>();
  let previous = Number.POSITIVE_INFINITY;
  const sales = page.sales.map(value => {
    const sale = saleSummary(value);
    if (ids.has(sale.id)) return invalidResponse();
    ids.add(sale.id);
    // The history is newest first by issue.
    const issued = Date.parse(sale.issued_at);
    if (issued > previous) return invalidResponse();
    previous = issued;
    return sale;
  });
  return Object.freeze({ sales: Object.freeze(sales), page: pageNumber, page_size: pageSize, total });
}

export function validWholesaleSalesQuery(query: WholesaleSalesQuery): boolean {
  return typeof query.business_id === 'number' && Number.isSafeInteger(query.business_id)
    && query.business_id >= 1 && query.business_id <= Number.MAX_SAFE_INTEGER
    && Number.isInteger(query.page) && query.page >= 1 && query.page <= wholesaleSalesMaxPage
    && Number.isInteger(query.page_size) && wholesaleSalesPageSizes.includes(query.page_size);
}

/** The history of one business: the filter always travels, so no other business is read. */
export function wholesaleSalesHistoryPath(query: WholesaleSalesQuery): string {
  if (!validWholesaleSalesQuery(query)) return invalidResponse();
  const params = new URLSearchParams();
  params.set('business_id', String(query.business_id));
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));
  return '/api/wholesale/sales?' + params.toString();
}

/** The three states the history names beside a sale. */
export const wholesaleSaleCancelledLabel = 'Cancelada';
export const wholesaleSaleOwingLabel = 'Deja saldo';
export const wholesaleSalePaidLabel = 'Pagada';

/** The state of a sale, read from its own status first and its money second. */
export function wholesaleSaleStateLabel(sale: { readonly status: WholesaleSaleStatus;
  readonly balance: string }): string {
  if (sale.status === 'cancelled') return wholesaleSaleCancelledLabel;
  return moneyCents(sale.balance) === 0n ? wholesaleSalePaidLabel : wholesaleSaleOwingLabel;
}

/**
 * What a sale contributes to the business's debt, in exact cents. A cancelled sale keeps the
 * money it was issued with on its own document, but its debt left the business's account.
 */
export function wholesaleSaleOwedCents(sale: { readonly status: WholesaleSaleStatus;
  readonly balance: string }): bigint {
  return sale.status === 'cancelled' ? 0n : moneyCents(sale.balance);
}

/** The paper's file name, derived from the number the database allocated (S9). */
export function wholesalePaperFileName(number: string): string {
  return `venta-mayorista-${numberText(number)}.pdf`;
}

// ---------------------------------------------------------------------------------
// A collection against one sale
// ---------------------------------------------------------------------------------

export const wholesaleCollectionMethods: readonly WholesalePaymentMethod[] = ['cash', 'card', 'transfer'];
export const wholesaleCollectionMethodLabels: Record<WholesalePaymentMethod, string> = {
  cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia',
};
/** One payment of a collection: an amount and one method, and nothing else. */
export interface WholesaleCollectionInput {
  readonly amount: string; readonly method: WholesalePaymentMethod;
}
export type WholesaleCollectionValidation =
  | { readonly valid: true; readonly input: WholesaleCollectionInput; readonly cents: bigint }
  | { readonly valid: false; readonly message: string };

export const wholesaleCollectionAmountMessage = 'Escribí el monto del cobro, con hasta dos decimales.';
export const wholesaleCollectionPositiveMessage = 'El cobro debe ser mayor que cero.';
export const wholesaleCollectionMethodMessage =
  'Elegí la forma de pago del cobro: efectivo, tarjeta o transferencia.';
/** The refusal of a collection above the balance, naming the sale and what is left. */
export function wholesaleCollectionOverMessage(saleNumber: string, balanceCents: bigint): string {
  return `El cobro no puede superar el saldo de la venta ${saleNumber}: queda ${formatMoney(balanceCents)}. `
    + 'No se registró nada.';
}

/**
 * Admits one collection against the named sale: a positive amount of the product's money, one
 * payment method of its vocabulary — never `mixed` — and never more than that sale still owes.
 * The balance is compared in integer cents, so an amount above it never reaches the wire.
 */
export function validateWholesaleCollection(target: { readonly number: string; readonly balance: string },
  typed: string, method: string): WholesaleCollectionValidation {
  let cents: bigint;
  try { cents = parseTypedMoney(typed); } catch { return { valid: false, message: wholesaleCollectionAmountMessage }; }
  if (cents <= 0n) return { valid: false, message: wholesaleCollectionPositiveMessage };
  if (method !== 'cash' && method !== 'card' && method !== 'transfer') {
    return { valid: false, message: wholesaleCollectionMethodMessage };
  }
  const balanceCents = moneyCents(target.balance);
  if (cents > balanceCents) {
    return { valid: false, message: wholesaleCollectionOverMessage(target.number, balanceCents) };
  }
  return { valid: true, cents, input: Object.freeze({ amount: centsToMoney(cents), method }) };
}

/** The frozen body of one collection: exactly the amount and the method, and no actor. */
export function canonicalWholesaleCollectionInput(input: WholesaleCollectionInput): WholesaleCollectionInput {
  const record = input as unknown as Record<string, unknown>;
  if (!record || typeof record !== 'object' || Object.keys(record).some(key =>
    !['amount', 'method'].includes(key))) throw new Error('Invalid collection');
  const method = record.method;
  if (method !== 'cash' && method !== 'card' && method !== 'transfer') throw new Error('Invalid method');
  const amountText = record.amount;
  if (typeof amountText !== 'string' || !canonicalCollected.test(amountText)) throw new Error('Invalid amount');
  if (moneyCents(amountText) <= 0n) throw new Error('Invalid amount');
  return Object.freeze({ amount: amountText, method });
}

/** One payment, read strictly from the reply that wrote it. */
export function parseWholesaleCollection(raw: string): WholesaleSaleCollection {
  return collection(decode(raw));
}

/** A collection is evidence only as the payment of that sale, that amount and that method. */
export function matchesWholesaleCollection(saleID: number, input: WholesaleCollectionInput,
  payment: WholesaleSaleCollection): boolean {
  if (typeof saleID !== 'number' || !Number.isSafeInteger(saleID) || saleID < 1) return false;
  let expected: WholesaleCollectionInput;
  try { expected = canonicalWholesaleCollectionInput(input); } catch { return false; }
  return payment.sale_id === saleID && payment.method === expected.method
    && moneyCents(payment.amount) === moneyCents(expected.amount);
}

// ---------------------------------------------------------------------------------
// The cancellation of one sale
// ---------------------------------------------------------------------------------

export const wholesaleCancellationMaxMotive = 200;
export const wholesaleCancellationMotiveMessage =
  'Escribí el motivo de la cancelación: es obligatorio y admite hasta 200 caracteres.';
export type WholesaleCancellationMotiveValidation =
  | { readonly valid: true; readonly motive: string }
  | { readonly valid: false; readonly message: string };

/** A motive is trimmed and `1..200` characters, the bound a quote is voided with (S14). */
export function validateWholesaleCancellationMotive(text: string): WholesaleCancellationMotiveValidation {
  if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) {
    return { valid: false, message: wholesaleCancellationMotiveMessage };
  }
  const trimmed = text.trim();
  if (trimmed === '' || [...trimmed].length > wholesaleCancellationMaxMotive) {
    return { valid: false, message: wholesaleCancellationMotiveMessage };
  }
  return { valid: true, motive: trimmed };
}

/** One sale's identity, admitted before it is written into a path. */
function salePath(id: number, action: 'collections' | 'cancellation'): string {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER) {
    return invalidResponse();
  }
  return `/api/wholesale/sales/${id}/${action}`;
}
export function wholesaleCollectionPath(saleID: number): string {
  return salePath(saleID, 'collections');
}
export function wholesaleCancellationPath(saleID: number): string {
  return salePath(saleID, 'cancellation');
}

/** A cancellation is evidence only as the cancelled document of that sale and that motive. */
export function matchesWholesaleCancellation(saleID: number, motive: string,
  sale: WholesaleSale): boolean {
  if (typeof saleID !== 'number' || !Number.isSafeInteger(saleID) || saleID < 1) return false;
  const validation = validateWholesaleCancellationMotive(motive);
  if (!validation.valid) return false;
  return sale.id === saleID && sale.status === 'cancelled'
    && sale.cancellation_motive === validation.motive;
}

// ---------------------------------------------------------------------------------
// The refusals of these two routes
// ---------------------------------------------------------------------------------

export type WholesaleHistoryErrorCode = 'invalid_request' | 'exceeds_balance' | 'sale_cancelled'
  | 'sale_has_collections' | 'unauthenticated' | 'forbidden' | 'not_found' | 'conflict'
  | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

export const wholesaleHistoryErrorMessages: Record<WholesaleHistoryErrorCode, string> = {
  invalid_request: 'El servidor rechazó la operación: revisá el monto y la forma de pago. No se guardó nada.',
  exceeds_balance: 'El cobro supera el saldo de la venta. No se registró nada.',
  sale_cancelled: 'La venta está cancelada y no admite cobros. No se registró nada.',
  sale_has_collections: 'La venta ya tiene un cobro registrado y no se cancela. No cambió nada.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se guardó nada.',
  forbidden: 'No tenés permiso para administrar los negocios del Almacén. No se guardó nada.',
  not_found: 'La venta o el negocio ya no existe. Actualizá el historial: no se guardó nada.',
  conflict: 'La venta ya no admite esa operación: actualizá el historial y volvé a intentar. No se guardó nada.',
  service_unavailable: 'El servicio no está disponible. Conservamos lo que escribiste para reintentar.',
  invalid_response: 'La respuesta del servidor no es válida. Conservamos lo que escribiste: no se guardó nada.',
  network: 'No se pudo conectar con el servidor. Conservamos lo que escribiste para reintentar.',
  aborted: 'La operación se interrumpió. Conservamos lo que escribiste para reintentar.',
};

/** The admitted envelope of each status, per route; nothing else may reach the screen. */
export const wholesaleCollectionAdmittedErrors: ReadonlyMap<number, readonly WholesaleHistoryErrorCode[]> =
  new Map([
    [400, ['invalid_request', 'exceeds_balance']], [401, ['unauthenticated']], [403, ['forbidden']],
    [404, ['not_found']], [409, ['sale_cancelled', 'conflict']], [503, ['service_unavailable']],
  ]);
export const wholesaleCancellationAdmittedErrors: ReadonlyMap<number, readonly WholesaleHistoryErrorCode[]> =
  new Map([
    [400, ['invalid_request']], [401, ['unauthenticated']], [403, ['forbidden']],
    [404, ['not_found']], [409, ['sale_has_collections', 'conflict']], [503, ['service_unavailable']],
  ]);

/** One refused payment: its published cause, the sale and the balance the cause names. */
export interface WholesaleCollectionRefusal {
  readonly code: WholesaleHistoryErrorCode;
  readonly saleId: number | null; readonly balance: string | null;
}
/** One refused cancellation: its published cause and the sale it names. */
export interface WholesaleCancellationRefusal {
  readonly code: WholesaleHistoryErrorCode; readonly saleId: number | null;
}

function plainHistoryError(raw: string, status: number,
  admitted: ReadonlyMap<number, readonly WholesaleHistoryErrorCode[]>): WholesaleHistoryErrorCode {
  const allowed = admitted.get(status);
  if (allowed === undefined) return invalidResponse();
  const envelope = fields(decode(raw), ['error']);
  const code = envelope.error;
  if (typeof code !== 'string' || !allowed.includes(code as WholesaleHistoryErrorCode)) return invalidResponse();
  return code as WholesaleHistoryErrorCode;
}

export function parseWholesaleCollectionError(raw: string, status: number): WholesaleCollectionRefusal {
  if (status === 400) {
    try {
      const refusal = fields(decode(raw), ['error', 'sale_id', 'balance']);
      if (refusal.error === 'exceeds_balance') {
        return { code: 'exceeds_balance',
          saleId: integer(refusal.sale_id, 1, Number.MAX_SAFE_INTEGER), balance: amount(refusal.balance) };
      }
    } catch { /* The plain envelope below decides what it is. */ }
  }
  if (status === 409) {
    try {
      const refusal = fields(decode(raw), ['error', 'sale_id']);
      if (refusal.error === 'sale_cancelled') {
        return { code: 'sale_cancelled',
          saleId: integer(refusal.sale_id, 1, Number.MAX_SAFE_INTEGER), balance: null };
      }
    } catch { /* The plain envelope below decides what it is. */ }
  }
  const code = plainHistoryError(raw, status, wholesaleCollectionAdmittedErrors);
  // A refusal by balance or by a cancelled sale always names its sale: a bare code is not it.
  if (code === 'exceeds_balance' || code === 'sale_cancelled') return invalidResponse();
  return { code, saleId: null, balance: null };
}

export function parseWholesaleCancellationError(raw: string, status: number): WholesaleCancellationRefusal {
  if (status === 409) {
    try {
      const refusal = fields(decode(raw), ['error', 'sale_id']);
      if (refusal.error === 'sale_has_collections') {
        return { code: 'sale_has_collections', saleId: integer(refusal.sale_id, 1, Number.MAX_SAFE_INTEGER) };
      }
    } catch { /* The plain envelope below decides what it is. */ }
  }
  const code = plainHistoryError(raw, status, wholesaleCancellationAdmittedErrors);
  if (code === 'sale_has_collections') return invalidResponse();
  return { code, saleId: null };
}

/** The refusal of a payment in the screen's words, naming the sale it concerns. */
export function wholesaleCollectionRefusalMessage(refusal: WholesaleCollectionRefusal,
  saleNumber: string): string {
  if (refusal.code === 'exceeds_balance' && refusal.balance !== null) {
    return `El cobro supera el saldo de la venta ${saleNumber}: el servidor informa que quedan `
      + `${formatMoney(moneyCents(refusal.balance))}. No se registró nada.`;
  }
  if (refusal.code === 'sale_cancelled') {
    return `La venta ${saleNumber} está cancelada y no admite cobros: no se registró nada.`;
  }
  return wholesaleHistoryErrorMessages[refusal.code];
}

/**
 * The refusal of a cancellation in the product's words: the v1 limit states its reason — a
 * refund would need a till this vertical does not have — instead of hiding the action.
 */
export function wholesaleCancellationRefusalMessage(refusal: WholesaleCancellationRefusal,
  saleNumber: string): string {
  if (refusal.code === 'sale_has_collections') {
    return `La venta ${saleNumber} no se canceló: ya tiene un cobro registrado. Devolver esa plata necesita `
      + 'una caja, y la venta mayorista no toca la caja de ninguna sucursal: la venta queda como está y '
      + 'no cambió nada.';
  }
  if (refusal.code === 'conflict') {
    return `La venta ${saleNumber} ya no admite la cancelación: actualizá el historial y volvé a intentar. `
      + 'No cambió nada.';
  }
  return wholesaleHistoryErrorMessages[refusal.code];
}
