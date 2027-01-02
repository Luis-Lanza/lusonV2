/**
 * Transport of the branch Compras document. Every answer is admitted only when it is
 * JSON of exactly the contract's shape; money and weight stay exact integer units and
 * no amount is ever coerced to a float.
 */
import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import { centsToMoney, moneyCents } from '../../shared/money';
import { createHttp, csrfTokenIsValid } from '../../shared/http';
import {
  canonicalPurchaseInput, canonicalPurchaseModelCode, canonicalPurchaseReversalInput,
  kgMilliFromWire, purchaseHistoryMaxPage, purchaseMaxBalanceRows, purchaseMaxID, purchaseMaxLines,
  purchaseMaxMoneyCents, purchaseMaxNote, purchaseMaxQuantity, purchaseMaxReason,
  purchaseReversible, purchaseHistoryPageSizes, scrapLineAmountCents,
  type PurchaseHistoryRow, type PurchaseInput, type PurchaseReversalInput,
} from './purchaseModel';

export type { PurchaseHistoryRow } from './purchaseModel';

export type PurchaseErrorCode = 'invalid_request' | 'forbidden' | 'not_found'
  | 'retry_conflict' | 'already_reversed' | 'fund_insufficient' | 'branch_frozen'
  | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

/** One admitted refusal per HTTP status; nothing else may reach the UI. */
export const purchaseAdmittedErrors: ReadonlyMap<number, readonly PurchaseErrorCode[]> = new Map([
  [400, ['invalid_request']],
  [403, ['forbidden']],
  [404, ['not_found']],
  [409, ['retry_conflict', 'already_reversed', 'fund_insufficient', 'branch_frozen']],
  [503, ['service_unavailable']],
]);

/** Spanish message for every failure, including the transport ones. */
export const purchaseErrorMessages: Record<PurchaseErrorCode, string> = {
  invalid_request: 'El servidor rechazó la compra: revisá las líneas, los montos y la nota. Se paga en efectivo del fondo de compras, que no puede gastar más de lo que tiene. No se registró nada.',
  forbidden: 'No tenés permiso para registrar compras en esta sucursal. No se registró nada.',
  not_found: 'La compra ya no existe en esta sucursal. Actualizá el historial.',
  retry_conflict: 'La clave de esta compra ya se usó con otro contenido. No se aplicó ningún cambio: revisá el documento.',
  already_reversed: 'Esta compra ya tiene su contra-documento o es un contra-documento: no se registró otra anulación.',
  fund_insufficient: 'El fondo de compras no alcanza para pagar esta compra: el fondo no puede gastar más de lo que tiene. No se registró nada. El depósito repone el fondo y la rendición lo declara.',
  branch_frozen: 'La sucursal está congelada por una rendición en curso: no se registra nada hasta que la rendición se cierre.',
  service_unavailable: 'El servicio no está disponible. No pudimos confirmar la compra: conservamos el documento para reintentar.',
  invalid_response: 'La respuesta del servidor no es válida. No pudimos confirmar la compra: conservamos el documento.',
  network: 'No se pudo conectar con el servidor. Conservamos el documento para reintentar el mismo registro.',
  aborted: 'La operación se interrumpió. Revisá la conexión e intentá de nuevo.',
};

export const purchaseReceivedUnavailable = 'No se pudo consultar lo recibido. Revisá la conexión e intentá de nuevo.';
export const purchaseHistoryUnavailable = 'No se pudo consultar el historial de compras. Revisá la conexión e intentá de nuevo.';
export const purchaseModelsUnavailable = 'No se pudo consultar el catálogo de modelos. Revisá la conexión e intentá de nuevo.';

/** One used line of a persisted document: the model, the typed price and its amount. */
export interface PurchaseUsedLine {
  readonly model: string;
  readonly quantity: number;
  readonly unit_price_cents: bigint;
  readonly amount_cents: bigint;
}
/** One scrap line of a persisted document, weighed in integer thousandths of a kilogram. */
export interface PurchaseScrapLine {
  readonly material_id: number;
  readonly name: string;
  readonly kg_milli: bigint;
  readonly price_per_kg_cents: bigint;
  readonly amount_cents: bigint;
}
/** The persisted purchase, exactly as the contract answers it. */
export interface PurchaseDocument {
  readonly id: number;
  readonly location_id: number;
  readonly note: string;
  readonly total_cents: bigint;
  readonly paid_cash_cents: bigint;
  readonly paid_transfer_cents: bigint;
  readonly created_by_account_id: number;
  readonly created_at: string;
  readonly reverses_purchase_id: number | null;
  readonly reversed_by: number | null;
  readonly reason: string;
  readonly used_lines: readonly PurchaseUsedLine[];
  readonly scrap_lines: readonly PurchaseScrapLine[];
}
/** One newest-first page of purchase documents. */
export interface PurchasePage {
  readonly page: number;
  readonly page_size: number;
  readonly total_purchases: number;
  readonly purchases: readonly PurchaseHistoryRow[];
}
/**
 * One entry of the period selector: the kind, the settlement it names and the window its
 * documents follow. Pending and the whole history are not stretches of time, so they carry
 * neither a closing id nor a window.
 */
export type PurchasePeriodKind = 'pending' | 'settlement' | 'open' | 'all';
export interface PurchasePeriod {
  readonly kind: PurchasePeriodKind;
  readonly closing_id: number | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly label: string;
}
/** One model of the pending balance, in whole units. */
export interface PurchaseBalanceUsed {
  readonly model: string;
  readonly bought: number;
  readonly delivered: number;
  readonly balance: number;
}
/** One material of the pending balance, in integer thousandths of a kilogram. */
export interface PurchaseBalanceScrap {
  readonly material_id: number;
  readonly bought_milli: bigint;
  readonly delivered_milli: bigint;
  readonly balance_milli: bigint;
}
/** The pending period's own reading: bought minus delivered, per model and per material. */
export interface PurchaseBalance {
  readonly used: readonly PurchaseBalanceUsed[];
  readonly scrap: readonly PurchaseBalanceScrap[];
}
/**
 * The three header numbers of one period: the money it took out of the cash box, the used units and
 * the scrap kilos it received. `money_cents` is null for the pending period, which is a balance of
 * material the branch still holds and not a window of money it spent.
 */
export interface PurchaseTotals {
  readonly money_cents: bigint | null;
  readonly used_units: number;
  readonly scrap_kg_milli: bigint;
}
/** One page of the chosen period plus its period, its totals and the pending balance. */
export interface PurchaseListing extends PurchasePage {
  readonly period: PurchasePeriod;
  readonly totals: PurchaseTotals;
  readonly balance: PurchaseBalance | null;
}
export interface PurchaseMaterial { readonly id: number; readonly name: string }
export interface PurchaseLastPriceModel {
  readonly model: string;
  readonly unit_price_cents: bigint;
  readonly purchased_at: string;
}
export interface PurchaseLastPriceMaterial {
  readonly material_id: number;
  readonly price_per_kg_cents: bigint;
  readonly purchased_at: string;
}
export interface PurchaseLastPrices {
  readonly models: readonly PurchaseLastPriceModel[];
  readonly materials: readonly PurchaseLastPriceMaterial[];
}
export interface PurchaseReceivedUsed {
  readonly model: string;
  readonly quantity: number;
  readonly value_cents: bigint;
}
export interface PurchaseReceivedScrap {
  readonly material_id: number;
  readonly name: string;
  readonly kg_milli: bigint;
  readonly value_cents: bigint;
}
export interface PurchaseReceived {
  readonly used: readonly PurchaseReceivedUsed[];
  readonly scrap: readonly PurchaseReceivedScrap[];
}

// ---------------------------------------------------------------------------------
// Strict decoding
// ---------------------------------------------------------------------------------

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }

function decode(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}

function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key))) {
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

function optionalText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.includes('\0') || !value.isWellFormed()
    || Array.from(value).length > max) {
    return invalidResponse();
  }
  return value;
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

function signedInteger(value: unknown, min: number, max: number): number {
  const raw = numeric(value);
  if (!/^(0|-?[1-9]\d*)$/.test(raw)) return invalidResponse();
  const exact = BigInt(raw);
  if (exact < BigInt(min) || exact > BigInt(max)) return invalidResponse();
  return Number(exact);
}

function timestamp(value: unknown): string {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(raw)) {
    return invalidResponse();
  }
  const seconds = raw.slice(0, 19) + 'Z';
  const date = new Date(seconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== raw.slice(0, 19)) {
    return invalidResponse();
  }
  if (!Number.isFinite(Date.parse(raw))) return invalidResponse();
  return raw;
}

const wireMoneyShape = /^-?(0|[1-9]\d{0,9})\.\d{2}$/;

/** A persisted amount is the canonical two-decimal text the database writes, signed or not. */
function wireMoney(value: unknown): bigint {
  if (typeof value !== 'string' || !wireMoneyShape.test(value)) return invalidResponse();
  const negative = value.startsWith('-');
  const [whole, fraction] = (negative ? value.slice(1) : value).split('.');
  const magnitude = BigInt(whole) * 100n + BigInt(fraction);
  if (magnitude > purchaseMaxMoneyCents || (negative && magnitude === 0n)) return invalidResponse();
  return negative ? -magnitude : magnitude;
}

function positiveMoney(value: unknown): bigint {
  const cents = wireMoney(value);
  if (cents <= 0n) return invalidResponse();
  return cents;
}

/** A persisted weight is the canonical three-decimal text, signed for a counter-document. */
function wireWeight(value: unknown): bigint {
  if (typeof value !== 'string') return invalidResponse();
  try { return kgMilliFromWire(value); } catch { return invalidResponse(); }
}

function modelCode(value: unknown): string {
  const model = text(value);
  try {
    if (canonicalPurchaseModelCode(model) !== model) return invalidResponse();
  } catch { return invalidResponse(); }
  return model;
}

/** A counter-document states its motive; an original never carries one. */
function documentReason(value: unknown, counter: boolean): string {
  const reason = optionalText(value, purchaseMaxReason);
  if (counter) {
    const trimmed = reason.trim();
    if (trimmed === '' || trimmed !== reason) return invalidResponse();
    return reason;
  }
  return reason === '' ? '' : invalidResponse();
}

function usedLine(value: unknown, counter: boolean): PurchaseUsedLine {
  const line = fields(value, ['model', 'quantity', 'unit_price', 'amount']);
  const quantity = counter
    ? signedInteger(line.quantity, -purchaseMaxQuantity, -1)
    : integer(line.quantity, 1, purchaseMaxQuantity);
  const unit_price_cents = positiveMoney(line.unit_price);
  const amount_cents = wireMoney(line.amount);
  if (amount_cents !== unit_price_cents * BigInt(quantity)) return invalidResponse();
  return Object.freeze({ model: modelCode(line.model), quantity, unit_price_cents, amount_cents });
}

function scrapLine(value: unknown, counter: boolean): PurchaseScrapLine {
  const line = fields(value, ['material_id', 'name', 'kg', 'price_per_kg', 'amount']);
  const kg_milli = wireWeight(line.kg);
  if (counter ? kg_milli >= 0n : kg_milli <= 0n) return invalidResponse();
  const price_per_kg_cents = positiveMoney(line.price_per_kg);
  const amount_cents = wireMoney(line.amount);
  if (amount_cents !== scrapLineAmountCents(kg_milli, price_per_kg_cents)) return invalidResponse();
  return Object.freeze({ material_id: integer(line.material_id, 1, purchaseMaxID), name: text(line.name),
    kg_milli, price_per_kg_cents, amount_cents });
}

function ascending<T>(rows: readonly T[], key: (row: T) => number | string): void {
  rows.forEach((row, index) => {
    if (index === 0) return;
    const previous = key(rows[index - 1]);
    const current = key(row);
    if (typeof previous === 'number' && typeof current === 'number') {
      if (current <= previous) invalidResponse();
    } else if (String(current) <= String(previous)) invalidResponse();
  });
}

/** Parses one persisted document: exact keys, exact amounts and the mirror of a reversal. */
export function parsePurchaseDocument(raw: string): PurchaseDocument {
  const record = fields(decode(raw), ['id', 'location_id', 'note', 'total', 'paid_cash', 'paid_transfer',
    'created_by_account_id', 'created_at', 'reverses_purchase_id', 'reversed_by', 'reason',
    'used_lines', 'scrap_lines']);
  const id = integer(record.id, 1, Number.MAX_SAFE_INTEGER);
  const location_id = integer(record.location_id, 2, 32767);
  const reverses_purchase_id = record.reverses_purchase_id === null
    ? null : integer(record.reverses_purchase_id, 1, id - 1);
  const counter = reverses_purchase_id !== null;
  const reversed_by = record.reversed_by === null
    ? null : integer(record.reversed_by, id + 1, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(record.used_lines) || record.used_lines.length > purchaseMaxLines) return invalidResponse();
  if (!Array.isArray(record.scrap_lines) || record.scrap_lines.length > purchaseMaxLines) return invalidResponse();
  if (record.used_lines.length + record.scrap_lines.length === 0) return invalidResponse();
  const used_lines = record.used_lines.map(line => usedLine(line, counter));
  ascending(used_lines, line => line.model);
  const scrap_lines = record.scrap_lines.map(line => scrapLine(line, counter));
  ascending(scrap_lines, line => line.material_id);
  const total_cents = wireMoney(record.total);
  const paid_cash_cents = wireMoney(record.paid_cash);
  const paid_transfer_cents = wireMoney(record.paid_transfer);
  const sum = used_lines.reduce((amount, line) => amount + line.amount_cents, 0n)
    + scrap_lines.reduce((amount, line) => amount + line.amount_cents, 0n);
  if (total_cents !== sum) return invalidResponse();
  if (paid_cash_cents + paid_transfer_cents !== total_cents) return invalidResponse();
  if (counter) {
    if (total_cents >= 0n || paid_cash_cents > 0n || paid_transfer_cents > 0n) return invalidResponse();
  } else if (total_cents <= 0n || paid_cash_cents < 0n || paid_transfer_cents < 0n) {
    return invalidResponse();
  }
  return Object.freeze({
    id, location_id, note: optionalText(record.note, purchaseMaxNote),
    total_cents, paid_cash_cents, paid_transfer_cents,
    created_by_account_id: integer(record.created_by_account_id, 1, Number.MAX_SAFE_INTEGER),
    created_at: timestamp(record.created_at), reverses_purchase_id, reversed_by,
    reason: documentReason(record.reason, counter), used_lines: Object.freeze(used_lines),
    scrap_lines: Object.freeze(scrap_lines),
  });
}

function historyRow(value: unknown): PurchaseHistoryRow {
  const row = fields(value, ['id', 'created_at', 'total', 'reverses_purchase_id', 'reversed_by',
    'used_units', 'scrap_lines']);
  const id = integer(row.id, 1, Number.MAX_SAFE_INTEGER);
  const reverses_purchase_id = row.reverses_purchase_id === null
    ? null : integer(row.reverses_purchase_id, 1, id - 1);
  const counter = reverses_purchase_id !== null;
  const total_cents = wireMoney(row.total);
  if (counter ? total_cents >= 0n : total_cents <= 0n) return invalidResponse();
  const used_units = signedInteger(row.used_units,
    -purchaseMaxLines * purchaseMaxQuantity, purchaseMaxLines * purchaseMaxQuantity);
  const scrap_lines = integer(row.scrap_lines, 0, purchaseMaxLines);
  if (used_units === 0 && scrap_lines === 0) return invalidResponse();
  return Object.freeze({
    id, created_at: timestamp(row.created_at), total_cents, reverses_purchase_id,
    reversed_by: row.reversed_by === null ? null : integer(row.reversed_by, id + 1, Number.MAX_SAFE_INTEGER),
    used_units, scrap_lines,
  });
}

/** Parses one newest-first page with counts that fit the page and the document bounds. */
export function parsePurchasePage(raw: string): PurchasePage {
  return pageOf(fields(decode(raw), ['page', 'page_size', 'total_purchases', 'purchases']));
}

/** The page block is one shape, whether it is answered alone or beside a period. */
function pageOf(record: Record<string, unknown>): PurchasePage {
  const page = integer(record.page, 1, purchaseHistoryMaxPage);
  const page_size = integer(record.page_size, 10, 50);
  if (!purchaseHistoryPageSizes.includes(page_size)) return invalidResponse();
  const total_purchases = integer(record.total_purchases, 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(record.purchases) || record.purchases.length > page_size) return invalidResponse();
  if (record.purchases.length > 0
    && (page - 1) * page_size + record.purchases.length > total_purchases) return invalidResponse();
  let previous = Number.POSITIVE_INFINITY;
  const purchases = record.purchases.map(value => {
    const row = historyRow(value);
    if (row.id >= previous) return invalidResponse();
    previous = row.id;
    return row;
  });
  return Object.freeze({ page, page_size, total_purchases, purchases: Object.freeze(purchases) });
}

// ---------------------------------------------------------------------------------
// The period selector, the chosen period and the pending balance
// ---------------------------------------------------------------------------------

const periodKinds: readonly PurchasePeriodKind[] = ['pending', 'settlement', 'open', 'all'];
/** The server generates the words of a period, so this is its own bound, not a client cap. */
const purchaseMaxPeriodLabel = 200;

/** One period of the selector: the kind decides which fields it is allowed to carry. */
function periodValue(value: unknown): PurchasePeriod {
  const record = fields(value, ['kind', 'closing_id', 'from', 'to', 'label']);
  if (typeof record.kind !== 'string' || !periodKinds.includes(record.kind as PurchasePeriodKind)) {
    return invalidResponse();
  }
  const kind = record.kind as PurchasePeriodKind;
  const label = text(record.label);
  if (Array.from(label).length > purchaseMaxPeriodLabel) return invalidResponse();
  if (kind === 'pending' || kind === 'all') {
    // Neither is a stretch of time: a closing id or a window here is not this server's answer.
    if (record.closing_id !== null || record.from !== null || record.to !== null) return invalidResponse();
    return Object.freeze({ kind, closing_id: null, from: null, to: null, label });
  }
  const closing_id = integer(record.closing_id, 1, Number.MAX_SAFE_INTEGER);
  const from = timestamp(record.from);
  const to = timestamp(record.to);
  if (Date.parse(from) > Date.parse(to)) return invalidResponse();
  return Object.freeze({ kind, closing_id, from, to, label });
}

/** The wire token of a period: the closing id for a settlement, the kind otherwise. */
export function purchasePeriodToken(period: PurchasePeriod): string {
  return period.closing_id === null ? period.kind : String(period.closing_id);
}

/**
 * A balance figure is published as canonical integer text, exactly like a money or weight amount:
 * a JSON number would let a quantity be read as a binary float.
 */
function wireInteger(value: unknown, signed: boolean, min: number, max: number): number {
  if (typeof value !== 'string') return invalidResponse();
  if (!(signed ? /^(0|-?[1-9]\d*)$/ : /^(0|[1-9]\d*)$/).test(value)) return invalidResponse();
  const exact = BigInt(value);
  if (exact < BigInt(min) || exact > BigInt(max)) return invalidResponse();
  return Number(exact);
}

/** One model of the balance: whole units, and the difference is exactly bought minus delivered. */
function balanceUsed(report: unknown): PurchaseBalanceUsed {
  const row = fields(report, ['model', 'bought', 'delivered', 'balance']);
  const bought = wireInteger(row.bought, false, 0, Number.MAX_SAFE_INTEGER);
  const delivered = wireInteger(row.delivered, false, 0, Number.MAX_SAFE_INTEGER);
  const balance = wireInteger(row.balance, true, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  if (bought === 0 && delivered === 0) return invalidResponse();
  if (balance !== bought - delivered) return invalidResponse();
  return Object.freeze({ model: modelCode(row.model), bought, delivered, balance });
}

/** One material of the balance: canonical weights, and a difference that may be negative. */
function balanceScrap(report: unknown): PurchaseBalanceScrap {
  const row = fields(report, ['material_id', 'bought', 'delivered', 'balance']);
  const bought_milli = wireWeight(row.bought);
  const delivered_milli = wireWeight(row.delivered);
  const balance_milli = wireWeight(row.balance);
  if (bought_milli < 0n || delivered_milli < 0n) return invalidResponse();
  if (bought_milli === 0n && delivered_milli === 0n) return invalidResponse();
  if (balance_milli !== bought_milli - delivered_milli) return invalidResponse();
  return Object.freeze({ material_id: integer(row.material_id, 1, purchaseMaxID),
    bought_milli, delivered_milli, balance_milli });
}

/** The balance the pending period publishes, in its frozen per-model and per-material order. */
function balanceValue(value: unknown): PurchaseBalance {
  const record = fields(value, ['used', 'scrap']);
  if (!Array.isArray(record.used) || !Array.isArray(record.scrap)) return invalidResponse();
  // Two different bounds. `purchaseMaxLines` guards what an operator writes: the lines of a document.
  // The balance is not written by anyone: it publishes one row per model of the catalogue and one per
  // material, so its row count grows with the catalogue and is guarded by `purchaseMaxBalanceRows`.
  // Holding the balance to a document's line limit refuses the whole listing as soon as the catalogue
  // outgrows 190 models, which is a fact about the branch, not a lying answer.
  if (record.used.length > purchaseMaxBalanceRows
    || record.scrap.length > purchaseMaxBalanceRows) return invalidResponse();
  const used = record.used.map(balanceUsed);
  ascending(used, row => row.model);
  const scrap = record.scrap.map(balanceScrap);
  ascending(scrap, row => row.material_id);
  return Object.freeze({ used: Object.freeze(used), scrap: Object.freeze(scrap) });
}

/**
 * The header of one period. A window states the money that left the cash box, a non-negative unit
 * count and a non-negative weight; the pending period states no money at all and repeats the balance's
 * own sum, so the numbers on the band and the rows under it can never be two different readings.
 */
function totalsValue(value: unknown, kind: PurchasePeriodKind, balance: PurchaseBalance | null): PurchaseTotals {
  const record = fields(value, ['money', 'used_units', 'scrap_kg']);
  const pending = kind === 'pending';
  const money_cents = record.money === null ? null : wireMoney(record.money);
  // Both the balance and a window may read negative: a window is the net of its documents, so a
  // counter-document reversing a purchase of an earlier period leaves it below zero.
  const used_units = wireInteger(record.used_units, true, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  const scrap_kg_milli = wireWeight(record.scrap_kg);
  if (pending) {
    // A balance is material, never money, and its header is the sum of its own rows.
    if (money_cents !== null || balance === null) return invalidResponse();
    const units = balance.used.reduce((sum, row) => sum + row.balance, 0);
    const milli = balance.scrap.reduce((sum, row) => sum + row.balance_milli, 0n);
    if (used_units !== units || scrap_kg_milli !== milli) return invalidResponse();
  } else if (money_cents === null) {
    // A window always states an amount; its sign is the net of what its documents did.
    return invalidResponse();
  }
  return Object.freeze({ money_cents, used_units, scrap_kg_milli });
}

/**
 * Parses the listing whole: the page, the period that was chosen, the totals of that period and the
 * balance only the pending period publishes. The chosen period is judged by its own kind and the listed
 * documents must fall inside its window, so the numbers on screen and the words that say which period
 * they belong to can never disagree. The listing no longer carries the period roster (S5): the selector
 * is read from `GET /api/metrics/periods`.
 */
export function parsePurchaseListing(raw: string): PurchaseListing {
  const record = fields(decode(raw), ['page', 'page_size', 'total_purchases', 'purchases',
    'period', 'totals', 'balance']);
  const page = pageOf(record);
  const period = periodValue(record.period);
  const balance = record.balance === null ? null : balanceValue(record.balance);
  // The balance is what the branch holds now: a period that is a window publishes null instead.
  if ((period.kind === 'pending') !== (balance !== null)) return invalidResponse();
  const totals = totalsValue(record.totals, period.kind, balance);
  if (period.from !== null && period.to !== null) {
    const from = Date.parse(period.from);
    const to = Date.parse(period.to);
    for (const row of page.purchases) {
      const at = Date.parse(row.created_at);
      // The server lists the window as [from, to): a document outside it is another answer.
      if (!(at >= from && at < to)) return invalidResponse();
    }
  }
  return Object.freeze({ page: page.page, page_size: page.page_size,
    total_purchases: page.total_purchases, purchases: page.purchases, period, totals, balance });
}

export function parsePurchaseModels(raw: string): readonly string[] {
  const record = fields(decode(raw), ['models']);
  if (!Array.isArray(record.models)) return invalidResponse();
  const models = record.models.map(modelCode);
  ascending(models, model => model);
  return Object.freeze(models);
}

export function parsePurchaseMaterials(raw: string): readonly PurchaseMaterial[] {
  const record = fields(decode(raw), ['materials']);
  if (!Array.isArray(record.materials)) return invalidResponse();
  const materials = record.materials.map(value => {
    const row = fields(value, ['id', 'name']);
    return Object.freeze({ id: integer(row.id, 1, purchaseMaxID), name: text(row.name) });
  });
  ascending(materials, row => row.id);
  return Object.freeze(materials);
}

export function parsePurchaseLastPrices(raw: string): PurchaseLastPrices {
  const record = fields(decode(raw), ['models', 'materials']);
  if (!Array.isArray(record.models) || !Array.isArray(record.materials)) return invalidResponse();
  const models = record.models.map(value => {
    const row = fields(value, ['model', 'unit_price', 'purchased_at']);
    return Object.freeze({ model: modelCode(row.model), unit_price_cents: positiveMoney(row.unit_price),
      purchased_at: timestamp(row.purchased_at) });
  });
  ascending(models, row => row.model);
  const materials = record.materials.map(value => {
    const row = fields(value, ['material_id', 'price_per_kg', 'purchased_at']);
    return Object.freeze({ material_id: integer(row.material_id, 1, purchaseMaxID),
      price_per_kg_cents: positiveMoney(row.price_per_kg), purchased_at: timestamp(row.purchased_at) });
  });
  ascending(materials, row => row.material_id);
  return Object.freeze({ models: Object.freeze(models), materials: Object.freeze(materials) });
}

export function parsePurchaseReceived(raw: string): PurchaseReceived {
  const record = fields(decode(raw), ['used', 'scrap']);
  if (!Array.isArray(record.used) || !Array.isArray(record.scrap)) return invalidResponse();
  const used = record.used.map(value => {
    const row = fields(value, ['model', 'quantity', 'value']);
    return Object.freeze({ model: modelCode(row.model),
      quantity: integer(row.quantity, 1, purchaseMaxLines * purchaseMaxQuantity),
      value_cents: positiveMoney(row.value) });
  });
  ascending(used, row => row.model);
  const scrap = record.scrap.map(value => {
    const row = fields(value, ['material_id', 'name', 'kg', 'value']);
    const kg_milli = wireWeight(row.kg);
    if (kg_milli <= 0n) return invalidResponse();
    return Object.freeze({ material_id: integer(row.material_id, 1, purchaseMaxID), name: text(row.name),
      kg_milli, value_cents: positiveMoney(row.value) });
  });
  ascending(scrap, row => row.material_id);
  return Object.freeze({ used: Object.freeze(used), scrap: Object.freeze(scrap) });
}

export function parsePurchaseError(raw: string, status: number): PurchaseErrorCode {
  const admitted = purchaseAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const parsed = decode(raw);
  // The envelope of the purchase fund states two quantities beside its code: what the fund holds and
  // what the document asks. It is admitted with them and only with them, so the refusal reaches the
  // screen as the fact it is instead of as an unreadable response.
  if (statedCode(parsed) === 'fund_insufficient' && admitted.includes('fund_insufficient')) {
    const envelope = fields(parsed, ['error', 'balance', 'requested']);
    if (typeof envelope.balance !== 'string' || !canonicalStatedMoney.test(envelope.balance)
      || typeof envelope.requested !== 'string' || !canonicalStatedMoney.test(envelope.requested)) {
      return invalidResponse();
    }
    return 'fund_insufficient';
  }
  const envelope = fields(parsed, ['error']);
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as PurchaseErrorCode)) return invalidResponse();
  return code as PurchaseErrorCode;
}

/** The code a refusal states, read before its envelope is judged whole: the fund's refusal carries two
 * quantities beside it, and the other refusals carry the code alone. */
function statedCode(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return null;
  }
  const code = (value as Record<string, unknown>).error;
  return typeof code === 'string' ? code : null;
}

/** The canonical two-decimal text an amount of money is stated with, both ways. */
const canonicalStatedMoney = /^-?\d{1,10}\.\d{2}$/;

/** A definite rejection proves nothing was written; every other failure stays uncertain. */
export function purchaseFailureIsDefinite(code: PurchaseErrorCode): boolean {
  return code === 'invalid_request' || code === 'forbidden' || code === 'not_found'
    || code === 'retry_conflict' || code === 'already_reversed'
    || code === 'fund_insufficient' || code === 'branch_frozen';
}

// ---------------------------------------------------------------------------------
// Paths and the evidence a reply must repeat
// ---------------------------------------------------------------------------------

export function validPurchaseHistoryQuery(page: number, pageSize: number): boolean {
  return Number.isInteger(page) && page >= 1 && page <= purchaseHistoryMaxPage
    && Number.isInteger(pageSize) && purchaseHistoryPageSizes.includes(pageSize);
}

export function purchaseHistoryPath(page: number, pageSize: number): string {
  if (!validPurchaseHistoryQuery(page, pageSize)) {
    throw new Error('Consulta de compras inválida.');
  }
  return `/api/purchases?page=${page}&page_size=${pageSize}`;
}

/**
 * The listing path. Without a selection it is exactly the path this screen always asked for, so a
 * client that does not know the selector keeps reading the whole history.
 */
export function purchaseListingPath(page: number, pageSize: number, period?: string): string {
  const path = purchaseHistoryPath(page, pageSize);
  if (period === undefined) return path;
  if (period !== 'pending' && period !== 'all') {
    if (!/^[1-9]\d*$/.test(period) || !Number.isSafeInteger(Number(period))) {
      throw new Error('Consulta de compras inválida.');
    }
  }
  return `${path}&period=${period}`;
}

function purchaseID(id: number): number {
  if (!Number.isSafeInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER) {
    throw new Error('Compra inválida.');
  }
  return id;
}

export function purchaseDetailPath(id: number): string {
  return `/api/purchases/${purchaseID(id)}`;
}

export function purchaseReversePath(id: number): string {
  return `/api/purchases/${purchaseID(id)}/reverse`;
}

/** The reply is evidence only if it repeats the exact document this client sent. */
export function matchesPurchaseInput(input: PurchaseInput, document: PurchaseDocument): boolean {
  let expected: PurchaseInput;
  try { expected = canonicalPurchaseInput(input); } catch { return false; }
  if (document.reverses_purchase_id !== null || document.note !== expected.note) return false;
  if (document.used_lines.length !== expected.used_lines.length) return false;
  if (document.scrap_lines.length !== expected.scrap_lines.length) return false;
  const sameUsed = expected.used_lines.every((line, index) => {
    const written = document.used_lines[index];
    return written.model === line.model && written.quantity === line.quantity
      && written.unit_price_cents === moneyCents(line.unit_price);
  });
  if (!sameUsed) return false;
  const sameScrap = expected.scrap_lines.every((line, index) => {
    const written = document.scrap_lines[index];
    return written.material_id === line.material_id && written.kg_milli === kgMilliFromWire(line.kg)
      && written.price_per_kg_cents === moneyCents(line.price_per_kg);
  });
  if (!sameScrap) return false;
  const expectedTotal = expected.used_lines.reduce((total, line) =>
    total + moneyCents(line.unit_price) * BigInt(line.quantity), 0n)
    + expected.scrap_lines.reduce((total, line) =>
      total + scrapLineAmountCents(kgMilliFromWire(line.kg), moneyCents(line.price_per_kg)), 0n);
  return document.total_cents === expectedTotal
    && document.paid_cash_cents === moneyCents(expected.paid_cash)
    && document.paid_transfer_cents === moneyCents(expected.paid_transfer);
}

/** The counter-document must mirror the listed document exactly, motive included. */
export function matchesPurchaseReversal(row: PurchaseHistoryRow, input: PurchaseReversalInput,
  document: PurchaseDocument): boolean {
  let expected: PurchaseReversalInput;
  try { expected = canonicalPurchaseReversalInput(input); } catch { return false; }
  if (!purchaseReversible(row)) return false;
  if (document.reverses_purchase_id !== row.id || document.reason !== expected.reason) return false;
  if (document.total_cents !== -row.total_cents) return false;
  const units = document.used_lines.reduce((total, line) => total + line.quantity, 0);
  if (units !== -row.used_units) return false;
  if (document.scrap_lines.length !== row.scrap_lines) return false;
  if (document.used_lines.some(line => line.quantity >= 0)) return false;
  if (document.scrap_lines.some(line => line.kg_milli >= 0n)) return false;
  return true;
}

// ---------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------

export class PurchaseAPIError extends Error {
  constructor(public readonly code: PurchaseErrorCode, public readonly status: number | null) {
    super(code); this.name = 'PurchaseAPIError';
  }
}

export function createPurchaseAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  /**
   * One request of this module, judged by this module: the transport's own two failures become its
   * codes, a body that is not this API's JSON is `invalid_response` under the status it came with,
   * and any other status is the purchase's refusal envelope.
   */
  async function request(path: string, method: 'GET' | 'POST', status: number,
    signal?: AbortSignal, body?: string, csrf?: string): Promise<string> {
    const outcome = await http.send({ path, method, signal,
      ...(body === undefined ? {} : { body }), ...(csrf === undefined ? {} : { csrf }) });
    if (outcome.kind === 'refused') throw new PurchaseAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new PurchaseAPIError(outcome.failure, null);
    const malformed = () => new PurchaseAPIError('invalid_response', outcome.status);
    if (!outcome.json) throw malformed();
    if (outcome.status !== status) {
      let code: PurchaseErrorCode;
      try { code = parsePurchaseError(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new PurchaseAPIError(code, outcome.status);
    }
    return outcome.raw;
  }

  async function get<T>(path: string, parse: (raw: string) => T, signal?: AbortSignal): Promise<T> {
    const raw = await request(path, 'GET', 200, signal);
    try { return parse(raw); } catch { throw new PurchaseAPIError('invalid_response', 200); }
  }

  async function post<T>(path: string, body: string, csrf: string,
    parse: (raw: string) => T, signal?: AbortSignal): Promise<T> {
    const raw = await request(path, 'POST', 201, signal, body, csrf);
    try { return parse(raw); } catch { throw new PurchaseAPIError('invalid_response', 201); }
  }

  return {
    /** Registers the purchase; the payload and the token are frozen before any await. */
    async create(input: PurchaseInput, csrf: string, signal?: AbortSignal): Promise<PurchaseDocument> {
      let sent: PurchaseInput;
      let body: string;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalPurchaseInput(input);
        body = JSON.stringify(sent);
      } catch { throw new PurchaseAPIError('invalid_request', null); }
      const document = await post('/api/purchases', body, csrf, parsePurchaseDocument, signal);
      if (!matchesPurchaseInput(sent, document)) throw new PurchaseAPIError('invalid_response', 201);
      return document;
    },

    /**
     * One page of the chosen period. The answer is evidence only when it repeats the page and the
     * period that were asked for, so the selector can never describe another period's documents.
     */
    async listing(page: number, pageSize: number, signal?: AbortSignal,
      period?: string): Promise<PurchaseListing> {
      let path: string;
      try { path = purchaseListingPath(page, pageSize, period); } catch { throw new PurchaseAPIError('invalid_request', null); }
      const parsed = await get(path, parsePurchaseListing, signal);
      if (parsed.page !== page || parsed.page_size !== pageSize) throw new PurchaseAPIError('invalid_response', 200);
      if (period !== undefined && purchasePeriodToken(parsed.period) !== period) {
        throw new PurchaseAPIError('invalid_response', 200);
      }
      return parsed;
    },

    async detail(id: number, signal?: AbortSignal): Promise<PurchaseDocument> {
      let path: string;
      try { path = purchaseDetailPath(id); } catch { throw new PurchaseAPIError('invalid_request', null); }
      const document = await get(path, parsePurchaseDocument, signal);
      if (document.id !== id) throw new PurchaseAPIError('invalid_response', 200);
      return document;
    },

    async reverse(row: PurchaseHistoryRow, input: PurchaseReversalInput, csrf: string,
      signal?: AbortSignal): Promise<PurchaseDocument> {
      let sent: PurchaseReversalInput;
      let body: string;
      let path: string;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        if (!purchaseReversible(row)) throw new Error('Not reversible');
        path = purchaseReversePath(row.id);
        sent = canonicalPurchaseReversalInput(input);
        body = JSON.stringify(sent);
      } catch { throw new PurchaseAPIError('invalid_request', null); }
      const document = await post(path, body, csrf, parsePurchaseDocument, signal);
      if (!matchesPurchaseReversal(row, sent, document)) throw new PurchaseAPIError('invalid_response', 201);
      return document;
    },

    async models(signal?: AbortSignal): Promise<readonly string[]> {
      return get('/api/purchases/models', parsePurchaseModels, signal);
    },

    async materials(signal?: AbortSignal): Promise<readonly PurchaseMaterial[]> {
      return get('/api/purchases/materials', parsePurchaseMaterials, signal);
    },

    async lastPrices(signal?: AbortSignal): Promise<PurchaseLastPrices> {
      return get('/api/purchases/last-prices', parsePurchaseLastPrices, signal);
    },

    async received(signal?: AbortSignal): Promise<PurchaseReceived> {
      return get('/api/purchases/received', parsePurchaseReceived, signal);
    },
  };
}

// ---------------------------------------------------------------------------------
// Purchase fund: the branch's own book of aportes, corrections and the movements of
// purchases and closures (S3–S5, S6–S8). It is a separate transport from the purchase
// documents so its two write routes and its error envelope keep their own codes.
// ---------------------------------------------------------------------------------

/** The five kinds the purchase fund book records, as the server publishes them. */
export type FundKind = 'aporte' | 'compra' | 'reposicion' | 'devolucion' | 'correccion';

/** The words every kind is written with: a badge says the kind, never only its colour. */
export const fundKindLabels: Readonly<Record<FundKind, string>> = Object.freeze({
  aporte: 'Aporte', compra: 'Compra', reposicion: 'Reposición',
  devolucion: 'Devolución', correccion: 'Corrección',
});

const fundKinds: readonly FundKind[] = ['aporte', 'compra', 'reposicion', 'devolucion', 'correccion'];

export type FundErrorCode = 'invalid_request' | 'correction_target_invalid' | 'forbidden'
  | 'branch_frozen' | 'correction_no_change' | 'fund_insufficient' | 'service_unavailable'
  | 'invalid_response' | 'network' | 'aborted';

/** One admitted refusal per HTTP status; nothing else may reach the screen. */
export const fundAdmittedErrors: ReadonlyMap<number, readonly FundErrorCode[]> = new Map([
  [400, ['invalid_request', 'correction_target_invalid']],
  [403, ['forbidden']],
  [409, ['branch_frozen', 'correction_no_change', 'fund_insufficient']],
  [503, ['service_unavailable']],
]);

/** Spanish message for every fund failure, including the transport ones. */
export const fundErrorMessages: Record<FundErrorCode, string> = {
  invalid_request: 'El servidor rechazó el movimiento del fondo: revisá el monto y el motivo. No se registró nada.',
  correction_target_invalid: 'Ese movimiento no se puede corregir: no existe en esta sucursal, es de otra sucursal o ya es una corrección. No se registró nada.',
  forbidden: 'No tenés permiso para mover el fondo de compras de esta sucursal. No se registró nada.',
  branch_frozen: 'La sucursal está congelada por una rendición en curso: el fondo de compras no se mueve hasta que la rendición se cierre. No se registró nada.',
  correction_no_change: 'El monto nuevo ya es el valor actual del movimiento: el libro cambió y no hay nada que corregir. Actualizá el libro e intentá de nuevo. No se registró nada.',
  fund_insufficient: 'El fondo de compras no tiene ese dinero: el movimiento dejaría el fondo por debajo de cero. No se registró nada.',
  service_unavailable: 'El servicio no está disponible. No pudimos confirmar el movimiento del fondo: no sabemos si se registró.',
  invalid_response: 'La respuesta del servidor no es válida. No pudimos confirmar el movimiento del fondo.',
  network: 'No se pudo conectar con el servidor. No pudimos confirmar el movimiento del fondo.',
  aborted: 'La operación se interrumpió. Revisá la conexión e intentá de nuevo.',
};

/** The read of the fund book has its own words: a refused answer is not a refusal of a movement. */
export const fundLedgerUnavailable =
  'No se pudo leer el libro del fondo de compras. Revisá la conexión e intentá de nuevo.';

const fundMaxDescription = 500;
const fundMaxMoneyCents = 999_999_999_999n;
const fundUsernameShape = /^[a-zA-Z0-9_.-]{3,64}$/;

/** One row of the fund book, with the signed effect the ledger view publishes. */
export interface FundLedgerEntry {
  readonly id: number;
  readonly kind: FundKind;
  readonly amount_cents: bigint;
  readonly effect_cents: bigint;
  readonly description: string;
  readonly occurred_at: string;
  readonly created_by_account_id: number;
  readonly created_by_username: string;
  readonly corrects_id: number | null;
}

/** The fund book over one window plus the signed sum of the whole book. */
export interface FundLedger {
  readonly since: string | null;
  readonly until: string | null;
  readonly balance_cents: bigint;
  readonly truncated: boolean;
  readonly movements: readonly FundLedgerEntry[];
}

export type FundCorrectionDirection = 'reduce' | 'increase';

/** One recorded fund movement: an aporte or the correction that answers one row. */
export interface FundMovement {
  readonly id: number;
  readonly branch_location_id: number;
  readonly kind: 'aporte' | 'correccion';
  readonly amount_cents: bigint;
  readonly description: string;
  readonly occurred_at: string;
  readonly created_by_account_id: number;
  readonly corrects_id: number | null;
}

/** One recorded correction: its amount, the direction of its effect and the signed effect. */
export interface FundCorrection extends FundMovement {
  readonly direction: FundCorrectionDirection;
  readonly effect_cents: bigint;
}

/** A movement the branch records: only an aporte is offered (S2). */
export interface FundMovementInput {
  readonly kind: 'aporte';
  readonly amount: string;
  readonly description: string;
}

/** A correction: the movement it answers, its corrected new value and why. */
export interface FundCorrectionInput {
  readonly corrects_id: number;
  readonly new_amount: string;
  readonly description: string;
}

function invalidFundPayload(): never { throw new Error('Movimiento del fondo inválido.'); }

function fundPayloadFields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidFundPayload();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key))) {
    return invalidFundPayload();
  }
  return record;
}

function canonicalFundAmount(value: unknown): string {
  if (typeof value !== 'string') return invalidFundPayload();
  let cents: bigint;
  try { cents = moneyCents(value); } catch { return invalidFundPayload(); }
  if (cents <= 0n || cents > fundMaxMoneyCents) return invalidFundPayload();
  return centsToMoney(cents);
}

/** The corrected value of a movement: canonical two-decimal text >= 0, with no cap of its own. */
function canonicalFundNewAmount(value: unknown): string {
  if (typeof value !== 'string') return invalidFundPayload();
  let cents: bigint;
  try { cents = moneyCents(value); } catch { return invalidFundPayload(); }
  if (cents < 0n || cents > fundMaxMoneyCents) return invalidFundPayload();
  return centsToMoney(cents);
}

function canonicalFundDescription(value: unknown): string {
  if (typeof value !== 'string' || value.includes('\0') || !value.isWellFormed()) {
    return invalidFundPayload();
  }
  const trimmed = value.trim();
  if (trimmed === '' || Array.from(trimmed).length > fundMaxDescription) return invalidFundPayload();
  return trimmed;
}

function canonicalFundID(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1
    || value > Number.MAX_SAFE_INTEGER) {
    return invalidFundPayload();
  }
  return value;
}

/** One aporte this client may send: only the kind the branch writes, canonical amount and text. */
export function canonicalFundMovementInput(input: FundMovementInput): FundMovementInput {
  const record = fundPayloadFields(input, ['kind', 'amount', 'description']);
  if (record.kind !== 'aporte') return invalidFundPayload();
  return Object.freeze({ kind: 'aporte', amount: canonicalFundAmount(record.amount),
    description: canonicalFundDescription(record.description) });
}

/** One correction this client may send: no correction of a correction is even expressible here. */
export function canonicalFundCorrectionInput(input: FundCorrectionInput): FundCorrectionInput {
  const record = fundPayloadFields(input, ['corrects_id', 'new_amount', 'description']);
  return Object.freeze({ corrects_id: canonicalFundID(record.corrects_id),
    new_amount: canonicalFundNewAmount(record.new_amount),
    description: canonicalFundDescription(record.description) });
}

function storedFundDescription(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.includes('\0') || !value.isWellFormed()) {
    return invalidResponse();
  }
  if (Array.from(value).length > fundMaxDescription || value.trim() !== value) return invalidResponse();
  return value;
}

function fundUsername(value: unknown): string {
  if (typeof value !== 'string' || !fundUsernameShape.test(value)) return invalidResponse();
  return value;
}

function fundKind(value: unknown): FundKind {
  if (typeof value !== 'string' || !fundKinds.includes(value as FundKind)) return invalidResponse();
  return value as FundKind;
}

function fundLedgerAmount(value: unknown, kind: FundKind): bigint {
  const cents = wireMoney(value);
  if (cents === 0n) return invalidResponse();
  // A legacy `reposicion` of migration 051 may carry its sign; every other kind states a
  // positive amount and its direction in the effect.
  if (cents < 0n && kind !== 'reposicion') return invalidResponse();
  return cents;
}

function fundLedgerEffect(value: unknown, kind: FundKind, amount: bigint): bigint {
  const effect = wireMoney(value);
  if (effect === 0n) return invalidResponse();
  const magnitude = (number: bigint) => (number < 0n ? -number : number);
  if (magnitude(effect) !== magnitude(amount)) return invalidResponse();
  if (kind !== 'correccion') {
    if (kind === 'aporte' || kind === 'reposicion') {
      if (amount > 0n ? effect <= 0n : effect >= 0n) return invalidResponse();
    } else if (effect >= 0n) {
      return invalidResponse();
    }
  }
  return effect;
}

function fundLedgerEntry(value: unknown): FundLedgerEntry {
  const record = fields(value, ['id', 'kind', 'effect', 'amount', 'description', 'occurred_at',
    'created_by_account_id', 'created_by_username', 'corrects_id']);
  const id = integer(record.id, 1, purchaseMaxID);
  const kind = fundKind(record.kind);
  const amount_cents = fundLedgerAmount(record.amount, kind);
  const effect_cents = fundLedgerEffect(record.effect, kind, amount_cents);
  const corrects_id = record.corrects_id === null ? null : integer(record.corrects_id, 1, id - 1);
  if ((kind === 'correccion') !== (corrects_id !== null)) return invalidResponse();
  return Object.freeze({
    id, kind, amount_cents, effect_cents,
    description: storedFundDescription(record.description),
    occurred_at: timestamp(record.occurred_at),
    created_by_account_id: integer(record.created_by_account_id, 1, purchaseMaxID),
    created_by_username: fundUsername(record.created_by_username),
    corrects_id,
  });
}

/** Parses the fund book of one window whole, oldest first, with the whole-book balance. */
export function parseFundLedger(raw: string): FundLedger {
  const record = fields(decode(raw), ['since', 'until', 'balance', 'truncated', 'movements']);
  const since = record.since === null ? null : timestamp(record.since);
  const until = record.until === null ? null : timestamp(record.until);
  if (since !== null && until !== null && Date.parse(since) > Date.parse(until)) return invalidResponse();
  const balance_cents = wireMoney(record.balance);
  if (typeof record.truncated !== 'boolean') return invalidResponse();
  if (!Array.isArray(record.movements) || record.movements.length > 500) return invalidResponse();
  const movements = record.movements.map(fundLedgerEntry);
  movements.forEach((movement, index) => {
    const at = Date.parse(movement.occurred_at);
    if (since !== null && at < Date.parse(since)) invalidResponse();
    if (until !== null && at >= Date.parse(until)) invalidResponse();
    if (index === 0) return;
    const previous = movements[index - 1];
    const before = Date.parse(previous.occurred_at);
    if (before > at || (before === at && previous.id >= movement.id)) invalidResponse();
  });
  if (record.truncated && movements.length !== 500) return invalidResponse();
  return Object.freeze({ since, until, balance_cents,
    truncated: record.truncated, movements: Object.freeze(movements) });
}

function fundWriteRecord(raw: string): Record<string, unknown> {
  const decoded = decode(raw);
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)
    || decoded instanceof LosslessNumber) return invalidResponse();
  return decoded as Record<string, unknown>;
}

function fundWriteCommon(record: Record<string, unknown>, kind: 'aporte' | 'correccion') {
  const id = integer(record.id, 1, purchaseMaxID);
  const branch_location_id = integer(record.branch_location_id, 2, 32767);
  if (record.kind !== kind) return invalidResponse();
  const amount_cents = positiveMoney(record.amount);
  const description = storedFundDescription(record.description);
  const occurred_at = timestamp(record.occurred_at);
  const created_by_account_id = integer(record.created_by_account_id, 1, purchaseMaxID);
  return { id, branch_location_id, kind, amount_cents, description, occurred_at,
    created_by_account_id };
}

/** Parses one recorded aporte; a correction answer is refused here. */
export function parseFundMovement(raw: string): FundMovement {
  const record = fields(fundWriteRecord(raw), ['id', 'branch_location_id', 'kind', 'amount',
    'description', 'occurred_at', 'created_by_account_id']);
  const movement = fundWriteCommon(record, 'aporte');
  return Object.freeze({ ...movement, corrects_id: null });
}

/** Parses one recorded correction; an aporte answer is refused here. */
export function parseFundCorrection(raw: string): FundCorrection {
  const record = fields(fundWriteRecord(raw), ['id', 'branch_location_id', 'kind', 'amount',
    'direction', 'effect', 'description', 'occurred_at', 'created_by_account_id', 'corrects_id']);
  const movement = fundWriteCommon(record, 'correccion');
  const direction = record.direction;
  if (direction !== 'reduce' && direction !== 'increase') return invalidResponse();
  const effect_cents = wireMoney(record.effect);
  if (effect_cents === 0n) return invalidResponse();
  const magnitude = effect_cents < 0n ? -effect_cents : effect_cents;
  if (magnitude !== movement.amount_cents) return invalidResponse();
  const corrects_id = integer(record.corrects_id, 1, movement.id - 1);
  return Object.freeze({ ...movement, direction,
    effect_cents, corrects_id });
}

/** The refusal detail: the code and, for the fund's bound, both quantities. */
interface FundRefusalDetail {
  readonly code: FundErrorCode;
  readonly balance_cents: bigint | null;
  readonly requested_cents: bigint | null;
}

function parseFundErrorDetail(raw: string, status: number): FundRefusalDetail {
  const admitted = fundAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const parsed = decode(raw);
  if (statedCode(parsed) === 'fund_insufficient' && admitted.includes('fund_insufficient')) {
    const envelope = fields(parsed, ['error', 'balance', 'requested']);
    if (typeof envelope.balance !== 'string' || !canonicalStatedMoney.test(envelope.balance)
      || typeof envelope.requested !== 'string' || !canonicalStatedMoney.test(envelope.requested)) {
      return invalidResponse();
    }
    const balance_cents = wireMoney(envelope.balance);
    const requested_cents = wireMoney(envelope.requested);
    if (requested_cents <= 0n) return invalidResponse();
    return { code: 'fund_insufficient', balance_cents, requested_cents };
  }
  const envelope = fields(parsed, ['error']);
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as FundErrorCode)) return invalidResponse();
  return { code: code as FundErrorCode, balance_cents: null, requested_cents: null };
}

export function parseFundError(raw: string, status: number): FundErrorCode {
  return parseFundErrorDetail(raw, status).code;
}

const fundInstantShape = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function fundLedgerBound(value: string | null, key: 'from' | 'to'): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !fundInstantShape.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error('Ventana del libro inválida.');
  }
  return `${key}=${encodeURIComponent(value)}`;
}

/** The fund book path: without bounds it asks for the whole book; both bounds are optional. */
export function fundLedgerPath(from: string | null = null, to: string | null = null): string {
  const bounds = [fundLedgerBound(from, 'from'), fundLedgerBound(to, 'to')];
  if (from !== null && to !== null && Date.parse(from) > Date.parse(to)) {
    throw new Error('Ventana del libro inválida.');
  }
  const query = bounds.filter(bound => bound !== null).join('&');
  return query === '' ? '/api/closings/fund-ledger' : `/api/closings/fund-ledger?${query}`;
}

export class FundAPIError extends Error {
  constructor(public readonly code: FundErrorCode, public readonly status: number | null,
    public readonly balance_cents: bigint | null = null,
    public readonly requested_cents: bigint | null = null) {
    super(code); this.name = 'FundAPIError';
  }
}

export function createFundAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  async function request(path: string, method: 'GET' | 'POST', status: number,
    signal?: AbortSignal, body?: string, csrf?: string): Promise<string> {
    const outcome = await http.send({ path, method, signal,
      ...(body === undefined ? {} : { body }), ...(csrf === undefined ? {} : { csrf }) });
    if (outcome.kind === 'refused') throw new FundAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new FundAPIError(outcome.failure, null);
    const malformed = () => new FundAPIError('invalid_response', outcome.status);
    if (!outcome.json) throw malformed();
    if (outcome.status !== status) {
      let detail: FundRefusalDetail;
      try { detail = parseFundErrorDetail(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new FundAPIError(detail.code, outcome.status, detail.balance_cents, detail.requested_cents);
    }
    return outcome.raw;
  }

  async function get<T>(path: string, parse: (raw: string) => T, signal?: AbortSignal): Promise<T> {
    const raw = await request(path, 'GET', 200, signal);
    try { return parse(raw); } catch { throw new FundAPIError('invalid_response', 200); }
  }

  async function post<T>(path: string, body: string, csrf: string,
    parse: (raw: string) => T, signal?: AbortSignal): Promise<T> {
    const raw = await request(path, 'POST', 201, signal, body, csrf);
    try { return parse(raw); } catch { throw new FundAPIError('invalid_response', 201); }
  }

  return {
    /** Reads the fund book over one window; the balance always covers the whole book. */
    async ledger(from: string | null = null, to: string | null = null,
      signal?: AbortSignal): Promise<FundLedger> {
      let path: string;
      try { path = fundLedgerPath(from, to); } catch { throw new FundAPIError('invalid_request', null); }
      const book = await get(path, parseFundLedger, signal);
      const malformed = () => new FundAPIError('invalid_response', 200);
      if (from !== null && (book.since === null || Date.parse(book.since) !== Date.parse(from))) {
        throw malformed();
      }
      if (to === null ? book.until !== null : (book.until === null || Date.parse(book.until) !== Date.parse(to))) {
        throw malformed();
      }
      return book;
    },

    /** Registers one aporte; the payload and the token are frozen before any await. */
    async record(input: FundMovementInput, csrf: string,
      signal?: AbortSignal): Promise<FundMovement> {
      let sent: FundMovementInput;
      let body: string;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalFundMovementInput(input);
        body = JSON.stringify(sent);
      } catch { throw new FundAPIError('invalid_request', null); }
      const movement = await post('/api/closings/fund-movements', body, csrf,
        parseFundMovement, signal);
      if (movement.kind !== sent.kind || movement.amount_cents !== moneyCents(sent.amount)
        || movement.description !== sent.description || movement.corrects_id !== null) {
        throw new FundAPIError('invalid_response', 201);
      }
      return movement;
    },

    /** Registers the correction of one fund movement; nothing edits the original row. */
    async correct(input: FundCorrectionInput, csrf: string,
      signal?: AbortSignal): Promise<FundCorrection> {
      let sent: FundCorrectionInput;
      let body: string;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalFundCorrectionInput(input);
        body = JSON.stringify(sent);
      } catch { throw new FundAPIError('invalid_request', null); }
      const movement = await post('/api/closings/fund-corrections', body, csrf,
        parseFundCorrection, signal);
      if (movement.kind !== 'correccion' || movement.corrects_id !== sent.corrects_id
        || movement.description !== sent.description) {
        throw new FundAPIError('invalid_response', 201);
      }
      return movement;
    },
  };
}

export type FundAPI = ReturnType<typeof createFundAPI>;
