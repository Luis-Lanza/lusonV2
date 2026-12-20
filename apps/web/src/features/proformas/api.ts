import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import { createCatalogPricesAPI } from '../../domains/catalogPricesAPI';
import { maxCustomerDocument, maxCustomerName, maxCustomerPhone } from '../../domains/pointOfSaleModel';
import { centsToMoney, moneyCents } from '../../shared/money';
import { createHttp, csrfTokenIsValid } from '../../shared/http';
import {
  defaultQuotePageSize, maxQuoteID, maxQuoteLines, maxQuotePage, maxQuoteQuantity, maxValidDays,
  minValidDays, quoteCatalogAdmittedPageSizes, quotePageSizes, validQuoteSearch,
  type CreateQuoteInput, type QuoteHistoryQuery, type QuoteKind, type QuotePolarity, type QuoteStatus,
  type VoidQuoteInput,
} from './model';

/**
 * Transport of the quote document: its branch catalogue, its creation, its history, its detail
 * and its annulment. Every answer is admitted only when it is JSON of exactly the contract's
 * shape, money stays canonical text and the answered document is evidence only when it repeats
 * what this client sent.
 */

export type ProformasErrorCode =
  | 'invalid_request' | 'forbidden' | 'not_found' | 'not_priced' | 'below_minimum' | 'already_voided'
  | 'unauthenticated' | 'method_not_allowed' | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

/** The admitted error envelope per HTTP status; nothing else may reach the UI. */
export const proformasAdmittedErrors: ReadonlyMap<number, readonly ProformasErrorCode[]> = new Map([
  [400, ['invalid_request']],
  [401, ['unauthenticated']],
  [403, ['forbidden']],
  [404, ['not_found']],
  [405, ['method_not_allowed']],
  [409, ['not_priced', 'below_minimum', 'already_voided']],
  [503, ['service_unavailable']],
]);

/** Spanish message for every refusal of the contract, including the transport ones. */
export const proformasErrorMessages: Record<ProformasErrorCode, string> = {
  invalid_request: 'El servidor rechazó la proforma: revisá las líneas, los precios, la validez y el cliente. No se registró nada.',
  forbidden: 'Esta cuenta no puede cotizar para esa sucursal: la proforma es de la sucursal o del Almacén. No se registró nada.',
  not_found: 'La proforma no existe o no es de esta sucursal.',
  not_priced: 'La sucursal no tiene precio para un producto de la proforma: el Almacén tiene que cargarlo. No se registró nada.',
  below_minimum: 'Una línea quedó por debajo del precio mínimo de la sucursal. No se registró nada.',
  already_voided: 'La proforma ya fue anulada: se anula una sola vez y nunca se borra. No se registró nada.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se registró nada.',
  method_not_allowed: 'El servidor no admite esa operación.',
  service_unavailable: 'El servicio no está disponible. No pudimos confirmar la proforma.',
  invalid_response: 'La respuesta del servidor no es válida. No pudimos confirmar la proforma.',
  network: 'No se pudo conectar con el servidor. Revisá la conexión e intentá de nuevo.',
  aborted: 'La operación se interrumpió. Revisá la conexión e intentá de nuevo.',
};

export const quoteCatalogUnavailable = 'No se pudo consultar el catálogo de la sucursal. Revisá la conexión e intentá de nuevo.';
export const quoteHistoryUnavailable = 'No se pudo consultar el historial de proformas. Revisá la conexión e intentá de nuevo.';
export const quoteDetailUnavailable = 'No se pudo consultar la proforma. Revisá la conexión e intentá de nuevo.';
export const branchPricingUnavailable = 'No se pudo consultar la lista de precios de las sucursales. Revisá la conexión e intentá de nuevo.';

// ---------------------------------------------------------------------------------
// The wire shapes
// ---------------------------------------------------------------------------------

/** One quotable entry of the quoted branch, priced or not. */
export interface QuoteCatalogItem {
  readonly catalog_entry_id: number;
  readonly kind: QuoteKind;
  readonly name: string;
  readonly detail: string;
  /** The exact battery brand; empty for another product. */
  readonly brand: string;
  /** The canonical capacity decimal of a battery; null for another product. */
  readonly capacity_ah: string | null;
  /** The sorted polarity codes the entry holds; empty for another product. */
  readonly polarities: readonly ('L' | 'R')[];
  readonly priced: boolean;
  readonly suggested_price: string | null;
  readonly min_price: string | null;
  /**
   * The free quantity of the branch, informational only: it is shown beside the price and it
   * never decides whether the entry can be quoted, because a quote reserves nothing (S4).
   */
  readonly available: number;
}

/** The per-kind counters of the whole catalogue under the same search, ignoring kind and paging. */
export interface QuoteCatalogCounts {
  readonly battery: number;
  readonly other: number;
}

export interface QuoteCatalogPage {
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly counts: QuoteCatalogCounts;
  readonly items: readonly QuoteCatalogItem[];
}

/** The catalogue read: the branch the warehouse quotes, or nothing for a clerk. */
export interface QuoteCatalogQuery {
  readonly branch: number | null;
  readonly search: string;
  /** The kind filter applied by the server; absent reads both kinds and their whole counters. */
  readonly kind: QuoteKind | null;
  /** Exact battery brand; empty is «todas». Any battery filter narrows the set to batteries. */
  readonly brand: string;
  /** The capacity decimal; empty is «todas». */
  readonly capacity: string;
  /** L or R; empty is «todas». */
  readonly polarity: QuotePolarity;
  readonly page: number;
  readonly page_size: number;
}

export interface QuoteCustomerRecord {
  readonly name: string;
  readonly phone: string;
  readonly document: string;
}

/** One persisted line: the frozen unit price, the frozen floor and the derived subtotal. */
export interface QuoteLineRecord {
  readonly ordinal: number;
  readonly catalog_entry_id: number;
  readonly kind: QuoteKind;
  readonly name: string;
  readonly detail: string;
  readonly quantity: number;
  readonly unit_price: string;
  readonly min_price: string;
  readonly subtotal: string;
}

/** One quote document, exactly as the contract publishes it. */
export interface QuoteDocument {
  readonly id: number;
  readonly number: string;
  readonly origin_location_id: number;
  readonly origin_name: string;
  readonly quoted_branch_location_id: number;
  readonly quoted_branch_name: string;
  readonly issued_at: string;
  readonly valid_days: number;
  readonly valid_until: string;
  readonly customer: QuoteCustomerRecord;
  readonly total: string;
  readonly status: QuoteStatus;
  readonly void_motive: string;
  readonly void_note: string;
  readonly voided_at: string | null;
  readonly voided_by_account_id: number | null;
  readonly created_by_account_id: number;
  readonly created_at: string;
  readonly lines: readonly QuoteLineRecord[];
}

/** One row of the history: the header, the client and the money, never the unfolded document. */
export interface QuoteSummary {
  readonly id: number;
  readonly number: string;
  readonly origin_location_id: number;
  readonly origin_name: string;
  readonly quoted_branch_location_id: number;
  readonly quoted_branch_name: string;
  readonly customer_name: string;
  readonly total: string;
  readonly status: QuoteStatus;
  readonly void_motive: string;
  readonly issued_at: string;
  readonly valid_until: string;
  readonly lines: number;
}

export interface QuotePage {
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly proformas: readonly QuoteSummary[];
}

/** What one branch's price list holds, as the warehouse's chooser states it. */
export interface BranchPricing {
  readonly branch_id: number;
  /** How many catalogue entries the branch holds a pair for. */
  readonly priced: number;
  /** The newest write of any pair of the branch, RFC3339, or null when it holds none. */
  readonly updated_at: string | null;
}

/** The slice of a price-matrix row this summary reads: its pairs and their own timestamps. */
interface PricedRow {
  readonly prices: readonly { readonly branch_location_id: number; readonly updated_at: string }[];
}

// ---------------------------------------------------------------------------------
// Decoding helpers
// ---------------------------------------------------------------------------------

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }
function invalidPayload(): never { throw new Error('Proforma inválida.'); }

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

/** A client datum may be empty; the name is the one the paper always prints. */
function optionalText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.includes('\0') || !value.isWellFormed() || value.length > max) {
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

function quoteKindOf(value: unknown): QuoteKind {
  if (value !== 'battery' && value !== 'other') return invalidResponse();
  return value;
}

function quoteStatusOf(value: unknown): QuoteStatus {
  if (value !== 'issued' && value !== 'voided') return invalidResponse();
  return value;
}

/** The origin's own series, `PF-<origin>-<six digits>`, never a sale number (S13). */
function proformaNumber(value: unknown, origin: number): string {
  const raw = text(value);
  const match = /^PF-([1-9]\d{0,4})-(\d{6,9})$/.exec(raw);
  if (!match) return invalidResponse();
  if (Number(match[1]) !== origin) return invalidResponse();
  const sequence = Number(match[2]);
  if (sequence < 1 || !Number.isSafeInteger(sequence)) return invalidResponse();
  if (match[2].length > 6 && match[2].startsWith('0')) return invalidResponse();
  return raw;
}

function pageOf(record: Record<string, unknown>, pageSizes: readonly number[]): { page: number; page_size: number } {
  const page = integer(record.page, 1, maxQuotePage);
  const page_size = integer(record.page_size, 10, 100);
  if (!pageSizes.includes(page_size)) return invalidResponse();
  return { page, page_size };
}

function fitsPage(rows: number, page: number, page_size: number, total: number): void {
  if (rows > page_size) invalidResponse();
  if (rows > 0 && (page - 1) * page_size + rows > total) invalidResponse();
}

// ---------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------

function quoteBranch(value: number | null): number | null {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < 2 || value > 32767) return invalidPayload();
  return value;
}

const catalogCapacityPattern = /^[0-9]+(\.[0-9]{1,6})?$/;

/** Mirrors the server's ParseDecimal: a positive decimal with at most six integral and six fraction digits. */
function validCatalogCapacity(value: string): boolean {
  if (!catalogCapacityPattern.test(value)) return false;
  const [whole = '', fraction = ''] = value.split('.');
  const normalizedWhole = whole.replace(/^0+/, '') || '0';
  const normalizedFraction = fraction.replace(/0+$/, '');
  if (normalizedWhole.length > 6) return false;
  return !(normalizedWhole === '0' && normalizedFraction === '');
}

/** A battery capacity on the wire is the canonical positive decimal the server publishes. */
function canonicalCapacity(value: unknown): string {
  if (typeof value !== 'string' || !validCatalogCapacity(value)) return invalidResponse();
  const [whole = '', fraction = ''] = value.split('.');
  const normalizedWhole = whole.replace(/^0+/, '') || '0';
  const normalizedFraction = fraction.replace(/0+$/, '');
  const canonical = normalizedFraction === '' ? normalizedWhole : `${normalizedWhole}.${normalizedFraction}`;
  if (canonical !== value) return invalidResponse();
  return value;
}

function catalogPolarities(value: unknown, kind: QuoteKind): readonly ('L' | 'R')[] {
  if (!Array.isArray(value)) return invalidResponse();
  if (kind === 'other') {
    if (value.length !== 0) return invalidResponse();
    return Object.freeze([]);
  }
  if (value.length < 1 || value.length > 2) return invalidResponse();
  const codes: ('L' | 'R')[] = [];
  for (const [index, candidate] of value.entries()) {
    if (candidate !== 'L' && candidate !== 'R') return invalidResponse();
    if (index > 0 && candidate <= codes[index - 1]) return invalidResponse();
    codes.push(candidate);
  }
  return Object.freeze(codes);
}

export function validQuoteCatalogQuery(query: QuoteCatalogQuery): boolean {
  if (typeof query.search !== 'string' || !validQuoteSearch(query.search)) return false;
  if (query.kind !== null && query.kind !== 'battery' && query.kind !== 'other') return false;
  if (typeof query.brand !== 'string' || !validQuoteSearch(query.brand)) return false;
  if (typeof query.capacity !== 'string'
    || (query.capacity !== '' && !validCatalogCapacity(query.capacity))) return false;
  if (query.polarity !== '' && query.polarity !== 'L' && query.polarity !== 'R') return false;
  try { quoteBranch(query.branch); } catch { return false; }
  return Number.isInteger(query.page) && query.page >= 1 && query.page <= maxQuotePage
    && Number.isInteger(query.page_size) && quoteCatalogAdmittedPageSizes.includes(query.page_size);
}

export function validQuoteHistoryQuery(query: QuoteHistoryQuery): boolean {
  if (query.status !== '' && query.status !== 'issued' && query.status !== 'voided') return false;
  if (typeof query.search !== 'string' || !validQuoteSearch(query.search)) return false;
  try { quoteBranch(query.branch); } catch { return false; }
  return Number.isInteger(query.page) && query.page >= 1 && query.page <= maxQuotePage
    && Number.isInteger(query.page_size) && quotePageSizes.includes(query.page_size);
}

/** The catalogue of the quoted branch: the warehouse names it, a clerk never does. */
export function quoteCatalogPath(query: QuoteCatalogQuery): string {
  if (!validQuoteCatalogQuery(query)) return invalidPayload();
  const params = new URLSearchParams();
  if (query.branch !== null) params.set('branch', String(query.branch));
  if (query.search !== '') params.set('search', query.search);
  if (query.kind !== null) params.set('kind', query.kind);
  if (query.brand !== '') params.set('brand', query.brand);
  if (query.capacity !== '') params.set('capacity', query.capacity);
  if (query.polarity !== '') params.set('polarity', query.polarity);
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));
  return '/api/proformas/catalog?' + params.toString();
}

/** The history filter: an absent status and branch list everything the session may read. */
export function quoteHistoryPath(query: QuoteHistoryQuery): string {
  if (!validQuoteHistoryQuery(query)) return invalidPayload();
  const params = new URLSearchParams();
  if (query.status !== '') params.set('status', query.status);
  if (query.branch !== null) params.set('branch', String(query.branch));
  if (query.search !== '') params.set('search', query.search);
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));
  return '/api/proformas?' + params.toString();
}

function documentID(id: number): number {
  if (!Number.isInteger(id) || id < 1 || id > maxQuoteID) return invalidPayload();
  return id;
}

export function quoteDetailPath(id: number): string {
  return `/api/proformas/${documentID(id)}`;
}

export function quoteVoidPath(id: number): string {
  return `/api/proformas/${documentID(id)}/void`;
}

/** The stable download of one quote's paper: the file name is the quote's own number. */
export function quoteSheetPath(id: number): string {
  return `/api/proformas/${documentID(id)}/proforma.pdf`;
}

// ---------------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------------

/** One entry of the branch catalogue: a pair, or the honest absence of both amounts. */
function catalogItem(value: unknown): QuoteCatalogItem {
  const record = fields(value, ['catalog_entry_id', 'kind', 'name', 'detail', 'brand', 'capacity_ah',
    'polarities', 'priced', 'suggested_price', 'min_price', 'available']);
  const catalog_entry_id = integer(record.catalog_entry_id, 1, maxQuoteID);
  const kind = quoteKindOf(record.kind);
  const brand = optionalText(record.brand, 128);
  if (kind === 'battery' ? brand === '' : brand !== '') return invalidResponse();
  const capacity_ah = kind === 'other'
    ? (record.capacity_ah === null ? null : invalidResponse())
    : canonicalCapacity(record.capacity_ah);
  const polarities = catalogPolarities(record.polarities, kind);
  if (typeof record.priced !== 'boolean') return invalidResponse();
  let suggested_price: string | null = null;
  let min_price: string | null = null;
  if (record.priced) {
    suggested_price = wireMoney(record.suggested_price);
    min_price = wireMoney(record.min_price);
    if (moneyCents(suggested_price) < moneyCents(min_price)) return invalidResponse();
  } else if (record.suggested_price !== null || record.min_price !== null) {
    // An unpriced entry never carries a pair the screen could quote.
    return invalidResponse();
  }
  return Object.freeze({
    catalog_entry_id, kind, name: text(record.name), detail: text(record.detail),
    brand, capacity_ah, polarities, priced: record.priced, suggested_price, min_price,
    // A free quantity is a whole number and never a negative one; zero is a real answer.
    available: integer(record.available, 0, Number.MAX_SAFE_INTEGER),
  });
}

/** Parses one page of the quoted branch's catalogue: entries ascending, priced or not. */
export function parseQuoteCatalogPage(raw: string): QuoteCatalogPage {
  const record = fields(decode(raw), ['page', 'page_size', 'total', 'counts', 'items']);
  const { page, page_size } = pageOf(record, quoteCatalogAdmittedPageSizes);
  const total = integer(record.total, 0, Number.MAX_SAFE_INTEGER);
  const rawCounts = fields(record.counts, ['battery', 'other']);
  const battery = integer(rawCounts.battery, 0, Number.MAX_SAFE_INTEGER);
  const other = integer(rawCounts.other, 0, Number.MAX_SAFE_INTEGER);
  if (BigInt(total) > BigInt(battery) + BigInt(other)) return invalidResponse();
  const counts: QuoteCatalogCounts = Object.freeze({ battery, other });
  if (!Array.isArray(record.items)) return invalidResponse();
  fitsPage(record.items.length, page, page_size, total);
  let previous = 0;
  const items = record.items.map(value => {
    const item = catalogItem(value);
    if (item.catalog_entry_id <= previous) return invalidResponse();
    previous = item.catalog_entry_id;
    return item;
  });
  return Object.freeze({ page, page_size, total, counts, items: Object.freeze(items) });
}

function quoteCustomer(value: unknown): QuoteCustomerRecord {
  const record = fields(value, ['name', 'phone', 'document']);
  return Object.freeze({
    name: text(record.name),
    phone: optionalText(record.phone, maxCustomerPhone),
    document: optionalText(record.document, maxCustomerDocument),
  });
}

/** One frozen line: its own ordinal, the floor it was quoted under and the exact arithmetic. */
function quoteLine(value: unknown): QuoteLineRecord {
  const record = fields(value, ['ordinal', 'catalog_entry_id', 'kind', 'name', 'detail', 'quantity',
    'unit_price', 'min_price', 'subtotal']);
  const quantity = integer(record.quantity, 1, maxQuoteQuantity);
  const unit_price = wireMoney(record.unit_price);
  const min_price = wireMoney(record.min_price);
  const subtotal = wireMoney(record.subtotal);
  if (moneyCents(unit_price) < moneyCents(min_price)) return invalidResponse();
  if (moneyCents(subtotal) !== moneyCents(unit_price) * BigInt(quantity)) return invalidResponse();
  return Object.freeze({
    ordinal: integer(record.ordinal, 1, maxQuoteLines), catalog_entry_id: integer(record.catalog_entry_id, 1, maxQuoteID),
    kind: quoteKindOf(record.kind), name: text(record.name), detail: text(record.detail),
    quantity, unit_price, min_price, subtotal,
  });
}

/**
 * Every line of one document: ordinals 1..n in order, one entry each, and the document's total
 * exactly the money of its lines. A quote that does not add up is not what this contract wrote.
 */
function quoteLines(value: unknown): readonly QuoteLineRecord[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxQuoteLines) return invalidResponse();
  const lines = value.map(quoteLine);
  const entries = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (line.ordinal !== index + 1) return invalidResponse();
    if (entries.has(line.catalog_entry_id)) return invalidResponse();
    entries.add(line.catalog_entry_id);
  }
  return Object.freeze(lines);
}

/** The document object the contract publishes, under `proforma` or bare on the detail route. */
function quoteDocument(value: unknown): QuoteDocument {
  const record = fields(value, ['id', 'number', 'origin_location_id', 'origin_name',
    'quoted_branch_location_id', 'quoted_branch_name', 'issued_at', 'valid_days', 'valid_until',
    'customer', 'total', 'status', 'void_motive', 'void_note', 'voided_at', 'voided_by_account_id',
    'created_by_account_id', 'created_at', 'lines']);
  const origin_location_id = integer(record.origin_location_id, 1, 32767);
  const quoted_branch_location_id = integer(record.quoted_branch_location_id, 2, 32767);
  const issued_at = timestamp(record.issued_at);
  const valid_until = timestamp(record.valid_until);
  if (Date.parse(valid_until) <= Date.parse(issued_at)) return invalidResponse();
  const valid_days = integer(record.valid_days, minValidDays, maxValidDays);
  const lines = quoteLines(record.lines);
  const total = wireMoney(record.total);
  const sum = lines.reduce((cents, line) => cents + moneyCents(line.subtotal), 0n);
  if (moneyCents(total) !== sum) return invalidResponse();
  const state = quoteStatusOf(record.status);
  const void_motive = optionalText(record.void_motive, 200);
  const void_note = optionalText(record.void_note, 500);
  const voided_at = record.voided_at === null ? null : timestamp(record.voided_at);
  const voided_by_account_id = record.voided_by_account_id === null
    ? null : integer(record.voided_by_account_id, 1, Number.MAX_SAFE_INTEGER);
  // A live quote carries no annulment at all and an annulled one carries the whole of it (S14).
  if (state === 'issued') {
    if (void_motive !== '' || void_note !== '' || voided_at !== null || voided_by_account_id !== null) {
      return invalidResponse();
    }
  } else if (void_motive === '' || voided_at === null || voided_by_account_id === null) {
    return invalidResponse();
  }
  return Object.freeze({
    id: integer(record.id, 1, Number.MAX_SAFE_INTEGER),
    number: proformaNumber(record.number, origin_location_id),
    origin_location_id, origin_name: text(record.origin_name),
    quoted_branch_location_id, quoted_branch_name: text(record.quoted_branch_name),
    issued_at, valid_days, valid_until,
    customer: quoteCustomer(record.customer), total, status: state,
    void_motive, void_note, voided_at, voided_by_account_id,
    created_by_account_id: integer(record.created_by_account_id, 1, Number.MAX_SAFE_INTEGER),
    created_at: timestamp(record.created_at), lines,
  });
}

/** Parses the answer of a write: the document under its own key. */
export function parseQuoteIssued(raw: string): QuoteDocument {
  const record = fields(decode(raw), ['proforma']);
  return quoteDocument(record.proforma);
}

/** Parses the per-document read: the same document, bare. */
export function parseQuoteDetail(raw: string): QuoteDocument {
  return quoteDocument(decode(raw));
}

/** One row of the history: its own header and never the unfolded document. */
function quoteSummary(value: unknown): QuoteSummary {
  const record = fields(value, ['id', 'number', 'origin_location_id', 'origin_name',
    'quoted_branch_location_id', 'quoted_branch_name', 'customer_name', 'total', 'status',
    'void_motive', 'issued_at', 'valid_until', 'lines']);
  const origin_location_id = integer(record.origin_location_id, 1, 32767);
  const issued_at = timestamp(record.issued_at);
  const valid_until = timestamp(record.valid_until);
  if (Date.parse(valid_until) <= Date.parse(issued_at)) return invalidResponse();
  const state = quoteStatusOf(record.status);
  const void_motive = optionalText(record.void_motive, 200);
  // An annulled row states its motive and a live one states none of it.
  if ((state === 'voided') !== (void_motive !== '')) return invalidResponse();
  return Object.freeze({
    id: integer(record.id, 1, Number.MAX_SAFE_INTEGER),
    number: proformaNumber(record.number, origin_location_id),
    origin_location_id, origin_name: text(record.origin_name),
    quoted_branch_location_id: integer(record.quoted_branch_location_id, 2, 32767),
    quoted_branch_name: text(record.quoted_branch_name),
    customer_name: text(record.customer_name), total: wireMoney(record.total), status: state,
    void_motive, issued_at, valid_until, lines: integer(record.lines, 1, maxQuoteLines),
  });
}

/** Parses one page of the history: newest first, one count and one page. */
export function parseQuotePage(raw: string): QuotePage {
  const record = fields(decode(raw), ['page', 'page_size', 'total', 'proformas']);
  const { page, page_size } = pageOf(record, quotePageSizes);
  const total = integer(record.total, 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(record.proformas)) return invalidResponse();
  fitsPage(record.proformas.length, page, page_size, total);
  let previous = Number.MAX_SAFE_INTEGER;
  const proformas = record.proformas.map(value => {
    const row = quoteSummary(value);
    if (row.id >= previous) return invalidResponse();
    previous = row.id;
    return row;
  });
  return Object.freeze({ page, page_size, total, proformas: Object.freeze(proformas) });
}

// ---------------------------------------------------------------------------------
// The refusal of a write
// ---------------------------------------------------------------------------------

/** One admitted refusal: the code, the entry it names and the floor it names. */
export interface ProformasErrorDetail {
  readonly code: ProformasErrorCode;
  readonly catalog_entry_id: number | null;
  readonly minimum: string | null;
}

export function parseProformasError(raw: string, status: number): ProformasErrorDetail {
  const admitted = proformasAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const envelope = fields(decode(raw), ['error', 'catalog_entry_id', 'minimum'], false);
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as ProformasErrorCode)) return invalidResponse();
  const bare = { code: code as ProformasErrorCode, catalog_entry_id: null, minimum: null } as const;
  const keys = Object.keys(envelope).length;
  if (code === 'not_priced') {
    if (keys !== 2 || !Object.hasOwn(envelope, 'catalog_entry_id')) return invalidResponse();
    return { code: 'not_priced', catalog_entry_id: integer(envelope.catalog_entry_id, 1, maxQuoteID),
      minimum: null };
  }
  if (code === 'below_minimum') {
    if (keys !== 3 || !Object.hasOwn(envelope, 'catalog_entry_id') || !Object.hasOwn(envelope, 'minimum')) {
      return invalidResponse();
    }
    return { code: 'below_minimum', catalog_entry_id: integer(envelope.catalog_entry_id, 1, maxQuoteID),
      minimum: wireMoney(envelope.minimum) };
  }
  if (keys !== 1) return invalidResponse();
  return bare;
}

// ---------------------------------------------------------------------------------
// What the client sends
// ---------------------------------------------------------------------------------

function draftInteger(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return invalidPayload();
  return value;
}

function draftText(value: unknown, max: number): string {
  if (typeof value !== 'string') return invalidPayload();
  const trimmed = value.trim();
  if (trimmed.includes('\0') || !trimmed.isWellFormed() || trimmed.length > max) return invalidPayload();
  return trimmed;
}

function draftMoney(value: unknown): string {
  if (typeof value !== 'string') return invalidPayload();
  try { return centsToMoney(moneyCents(value)); } catch { return invalidPayload(); }
}

/**
 * Admits the exact body of `POST /api/proformas`: the quoted branch, the validity, the three
 * client data and one entry per line with its quantity and its canonical price. Anything else
 * fails closed before a byte leaves the screen, including a number, a minimum, a subtotal, a
 * total, a status or an actor, which no key of this body can carry.
 */
export function canonicalCreateQuoteInput(input: CreateQuoteInput): CreateQuoteInput {
  const record = fields(input, ['branch_id', 'valid_days', 'customer', 'lines'], false);
  if (Object.keys(record).length !== 4) return invalidPayload();
  const branch_id = draftInteger(record.branch_id, 2, 32767);
  const valid_days = draftInteger(record.valid_days, minValidDays, maxValidDays);
  const client = fields(record.customer, ['name', 'phone', 'document'], false);
  if (Object.keys(client).length !== 3) return invalidPayload();
  const name = draftText(client.name, maxCustomerName);
  if (name === '') return invalidPayload();
  const customer = Object.freeze({
    name, phone: draftText(client.phone, maxCustomerPhone), document: draftText(client.document, maxCustomerDocument),
  });
  if (!Array.isArray(record.lines) || record.lines.length < 1 || record.lines.length > maxQuoteLines) {
    return invalidPayload();
  }
  const entries = new Set<number>();
  const lines = record.lines.map(entry => {
    const line = fields(entry, ['catalog_entry_id', 'quantity', 'unit_price'], false);
    if (Object.keys(line).length !== 3) return invalidPayload();
    const catalog_entry_id = draftInteger(line.catalog_entry_id, 1, maxQuoteID);
    if (entries.has(catalog_entry_id)) return invalidPayload();
    entries.add(catalog_entry_id);
    return Object.freeze({
      catalog_entry_id, quantity: draftInteger(line.quantity, 1, maxQuoteQuantity),
      unit_price: draftMoney(line.unit_price),
    });
  });
  return Object.freeze({ branch_id, valid_days, customer, lines: Object.freeze(lines) });
}

/** Admits the exact body of the annulment: the motive and the note, both trimmed. */
export function canonicalVoidQuoteInput(input: VoidQuoteInput): VoidQuoteInput {
  const record = fields(input, ['motive', 'note'], false);
  if (Object.keys(record).length !== 2) return invalidPayload();
  const motive = draftText(record.motive, 200);
  if (motive === '') return invalidPayload();
  return Object.freeze({ motive, note: draftText(record.note, 500) });
}

/** The answered document is evidence only when it repeats the exact document this screen sent. */
export function matchesCreateQuote(input: CreateQuoteInput, document: QuoteDocument): boolean {
  let expected: CreateQuoteInput;
  try { expected = canonicalCreateQuoteInput(input); } catch { return false; }
  if (document.status !== 'issued') return false;
  if (document.quoted_branch_location_id !== expected.branch_id) return false;
  if (document.valid_days !== expected.valid_days) return false;
  if (document.customer.name !== expected.customer.name
    || document.customer.phone !== expected.customer.phone
    || document.customer.document !== expected.customer.document) return false;
  if (document.lines.length !== expected.lines.length) return false;
  const sent = new Map(expected.lines.map(line => [line.catalog_entry_id, line]));
  for (const line of document.lines) {
    const asked = sent.get(line.catalog_entry_id);
    if (!asked) return false;
    if (line.quantity !== asked.quantity) return false;
    if (moneyCents(line.unit_price) !== moneyCents(asked.unit_price)) return false;
  }
  const total = expected.lines.reduce((cents, line) =>
    cents + moneyCents(line.unit_price) * BigInt(line.quantity), 0n);
  return moneyCents(document.total) === total;
}

/** The annulled document repeats the motive and the note this screen sent, or it is not evidence. */
export function matchesVoidQuote(input: VoidQuoteInput, id: number, document: QuoteDocument): boolean {
  let expected: VoidQuoteInput;
  try { expected = canonicalVoidQuoteInput(input); } catch { return false; }
  return document.id === id && document.status === 'voided'
    && document.void_motive === expected.motive && document.void_note === expected.note
    && document.voided_at !== null && document.voided_by_account_id !== null;
}

// ---------------------------------------------------------------------------------
// The price list of every branch the warehouse may quote
// ---------------------------------------------------------------------------------

const maxPricingPages = 40;

/**
 * What each named branch holds, from the price matrix rows this read returned: how many entries
 * it prices and the newest write of any of its pairs. A branch that holds nothing is named with
 * zero and no date, and the screen says it in words instead of printing a zero (S3).
 */
export function summariseBranchPricing(rows: readonly PricedRow[],
  branchIDs: readonly number[]): readonly BranchPricing[] {
  return branchIDs.map(branch_id => {
    let priced = 0;
    let newest: { at: number; text: string } | null = null;
    for (const row of rows) {
      const pair = row.prices.find(price => price.branch_location_id === branch_id);
      if (!pair) continue;
      priced += 1;
      const at = Date.parse(pair.updated_at);
      if (!Number.isFinite(at)) continue;
      if (newest === null || at > newest.at) newest = { at, text: pair.updated_at };
    }
    return Object.freeze({ branch_id, priced, updated_at: newest === null ? null : newest.text });
  });
}

// ---------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------

export class ProformasAPIError extends Error {
  constructor(public readonly code: ProformasErrorCode, public readonly status: number | null,
    public readonly catalogEntryId: number | null = null,
    public readonly minimum: string | null = null) {
    super(code); this.name = 'ProformasAPIError';
  }
}

function failure(raw: string, status: number): never {
  let detail: ProformasErrorDetail;
  try { detail = parseProformasError(raw, status); } catch { throw new ProformasAPIError('invalid_response', status); }
  throw new ProformasAPIError(detail.code, status, detail.catalog_entry_id, detail.minimum);
}

export function createProformasAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const prices = createCatalogPricesAPI(fetch);
  const http = createHttp(fetch);

  /**
   * One request of this module, judged by this module: the transport's own two failures become its
   * codes, a body that is not this API's JSON is `invalid_response` under the status it came with,
   * and any other status is the quote's refusal envelope.
   */
  async function request(path: string, method: 'GET' | 'POST', status: number,
    signal?: AbortSignal, body?: string, csrf?: string): Promise<string> {
    const outcome = await http.send({ path, method, signal,
      ...(body === undefined ? {} : { body }), ...(csrf === undefined ? {} : { csrf }) });
    if (outcome.kind === 'refused') throw new ProformasAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new ProformasAPIError(outcome.failure, null);
    if (!outcome.json) throw new ProformasAPIError('invalid_response', outcome.status);
    if (outcome.status !== status) failure(outcome.raw, outcome.status);
    return outcome.raw;
  }

  async function get<T>(path: string, status: number, parse: (raw: string) => T,
    signal?: AbortSignal): Promise<T> {
    const raw = await request(path, 'GET', status, signal);
    try { return parse(raw); } catch { throw new ProformasAPIError('invalid_response', status); }
  }

  /** One write: the token and the canonical body are frozen before the first await. */
  async function post(path: string, body: string, csrf: string, status: number,
    signal?: AbortSignal): Promise<string> {
    return request(path, 'POST', status, signal, body, csrf);
  }

  return {
    async catalog(query: QuoteCatalogQuery, signal?: AbortSignal): Promise<QuoteCatalogPage> {
      let path: string;
      try { path = quoteCatalogPath(query); } catch { throw new ProformasAPIError('invalid_request', null); }
      const page = await get(path, 200, parseQuoteCatalogPage, signal);
      if (page.page !== query.page || page.page_size !== query.page_size) {
        throw new ProformasAPIError('invalid_response', 200);
      }
      // Any battery filter makes the matched set battery-only: the other counter is zero and
      // no row of another kind can appear, whatever kind the query asked for.
      const batteryOnly = query.brand !== '' || query.capacity !== '' || query.polarity !== '';
      if (batteryOnly && (page.counts.other !== 0
        || page.items.some(item => item.kind !== 'battery'))) {
        throw new ProformasAPIError('invalid_response', 200);
      }
      if (query.kind === null) {
        if (BigInt(page.total) !== BigInt(page.counts.battery) + BigInt(page.counts.other)) {
          throw new ProformasAPIError('invalid_response', 200);
        }
      } else {
        if (page.total !== page.counts[query.kind]
          || page.items.some(item => item.kind !== query.kind)) {
          throw new ProformasAPIError('invalid_response', 200);
        }
      }
      return page;
    },

    async history(query: QuoteHistoryQuery, signal?: AbortSignal): Promise<QuotePage> {
      let path: string;
      try { path = quoteHistoryPath(query); } catch { throw new ProformasAPIError('invalid_request', null); }
      const page = await get(path, 200, parseQuotePage, signal);
      if (page.page !== query.page || page.page_size !== query.page_size) {
        throw new ProformasAPIError('invalid_response', 200);
      }
      return page;
    },

    async detail(id: number, signal?: AbortSignal): Promise<QuoteDocument> {
      let path: string;
      try { path = quoteDetailPath(id); } catch { throw new ProformasAPIError('invalid_request', null); }
      return get(path, 200, parseQuoteDetail, signal);
    },

    /** Issues the quote: the answered document must repeat the body this screen sent. */
    async create(input: CreateQuoteInput, csrf: string, signal?: AbortSignal): Promise<QuoteDocument> {
      let body: string;
      let sent: CreateQuoteInput;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        sent = canonicalCreateQuoteInput(input);
        body = JSON.stringify(sent);
      } catch { throw new ProformasAPIError('invalid_request', null); }
      const raw = await post('/api/proformas', body, csrf, 201, signal);
      let document: QuoteDocument;
      try { document = parseQuoteIssued(raw); } catch { throw new ProformasAPIError('invalid_response', 201); }
      if (!matchesCreateQuote(sent, document)) throw new ProformasAPIError('invalid_response', 201);
      return document;
    },

    /** Annuls the quote once: the answered document must repeat the motive this screen sent. */
    async voidQuote(id: number, input: VoidQuoteInput, csrf: string,
      signal?: AbortSignal): Promise<QuoteDocument> {
      let path: string;
      let body: string;
      let sent: VoidQuoteInput;
      try {
        if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
        path = quoteVoidPath(id);
        sent = canonicalVoidQuoteInput(input);
        body = JSON.stringify(sent);
      } catch { throw new ProformasAPIError('invalid_request', null); }
      const raw = await post(path, body, csrf, 200, signal);
      let document: QuoteDocument;
      try { document = parseQuoteIssued(raw); } catch { throw new ProformasAPIError('invalid_response', 200); }
      if (!matchesVoidQuote(sent, id, document)) throw new ProformasAPIError('invalid_response', 200);
      return document;
    },

    /**
     * Reads the price matrix of the installation and summarises it per branch: how many entries
     * each branch prices and when its list was last touched. It reuses the catalogue's own read,
     * because the quote catalogue publishes no per-branch summary of its own.
     */
    async branchPricing(branchIDs: readonly number[], signal?: AbortSignal): Promise<readonly BranchPricing[]> {
      if (!Array.isArray(branchIDs) || branchIDs.length === 0
        || branchIDs.length > 50 || branchIDs.some(id => !Number.isInteger(id) || id < 2 || id > 32767)) {
        throw new ProformasAPIError('invalid_request', null);
      }
      const rows: PricedRow[] = [];
      try {
        for (const kind of ['battery', 'other'] as const) {
          let page = 1;
          let collected = 0;
          for (;;) {
            const read = await prices.list({ kind, search: '', brand: '', capacity: '', page, page_size: 50 }, signal);
            rows.push(...read.rows);
            collected += read.rows.length;
            if (collected >= read.total || read.rows.length === 0) break;
            page += 1;
            if (page > maxPricingPages) throw new ProformasAPIError('invalid_response', 200);
          }
        }
      } catch (error) {
        if (error instanceof ProformasAPIError) throw error;
        const code = typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code: string }).code : '';
        // The catalogue's own read answers the shared transport refusals: they keep their code so
        // the screen states the same sentence it states everywhere else.
        if (code === 'unauthenticated' || code === 'forbidden' || code === 'not_found'
          || code === 'service_unavailable' || code === 'invalid_response' || code === 'network'
          || code === 'aborted') throw new ProformasAPIError(code as ProformasErrorCode, null);
        throw new ProformasAPIError('invalid_response', null);
      }
      return summariseBranchPricing(rows, branchIDs);
    },
  };
}

/** The page size the catalogue and the history start with: the contract's own default. */
export const quoteDefaultPageSize = defaultQuotePageSize;
