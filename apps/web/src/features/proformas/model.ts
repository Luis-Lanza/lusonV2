/**
 * Quote document model: the lines, the client, the validity and the exact body the screen sends.
 *
 * Money is the counter's own contract, reused and never re-implemented: integer cents inside, the
 * canonical two-decimal text on the wire (`"96000.00"`) and `Bs 96.000,00` on the screen. A quote
 * never states its number, its frozen minimum, a subtotal, a total, a status or an actor: those
 * belong to the server, whose address the body never names.
 */

import { validSearch } from '../../domains/model';
import { maxCustomerDocument, maxCustomerName, maxCustomerPhone } from '../../domains/pointOfSaleModel';
import {
  centsToMoney, formatMoney, maxMoneyCents as maxSaleCents, moneyCents, parseTypedMoney,
} from '../../shared/money';

export type QuoteKind = 'battery' | 'other';
/** The polarity filter of the catalogue: empty is «todas» and L/R are the two codes the catalogue stores. */
export type QuotePolarity = '' | 'L' | 'R';
export type QuotePolarityCode = Exclude<QuotePolarity, ''>;

// ---------------------------------------------------------------------------------
// The frozen bounds of the contract
// ---------------------------------------------------------------------------------

/** One document holds 1 to 190 quoted entries, each entry exactly once. */
export const maxQuoteLines = 190;
export const maxQuoteQuantity = 1_000_000;
/** A quote always expires: 15 days by default, adjustable inside 1..365 (S9). */
export const minValidDays = 1;
export const maxValidDays = 365;
export const defaultValidDays = 15;
/** The annulment: a mandatory motive and an optional note, both trimmed. */
export const maxVoidMotive = 200;
export const maxVoidNote = 500;
/** The history search: a literal substring, never a wildcard. */
export const maxQuoteSearch = 128;
/** The history keeps its 10/25/50 pager; the catalogue offers 25/50/100 over the additive 100. */
export const quotePageSizes: readonly number[] = [10, 25, 50];
export const quoteCatalogPageSizes: readonly number[] = [25, 50, 100];
/** The sizes the catalogue contract admits, including the older 10 beside the 25/50/100. */
export const quoteCatalogAdmittedPageSizes: readonly number[] = [10, 25, 50, 100];
export const defaultQuotePageSize = 25;
export const maxQuotePage = 1_000_000;
export const maxQuoteID = 2_147_483_647;

// ---------------------------------------------------------------------------------
// The words the screen shows
// ---------------------------------------------------------------------------------

export const quoteAmountMessage = 'Escribí un monto válido, con hasta dos decimales.';
export const quoteQuantityMessage = `La cantidad debe ser un número entero de 1 a ${maxQuoteQuantity}.`;
export const quoteMinimumQuantityMessage = 'Cada línea lleva al menos una unidad: usá Quitar para sacarla de la cotización.';
export const quoteLineLimitMessage = `Una proforma lleva como máximo ${maxQuoteLines} líneas.`;
export const quoteMissingLineMessage = 'La línea ya no está en la cotización: volvé a agregarla.';
export const quoteEmptyMessage = 'Agregá al menos un producto o una batería para cotizar.';
export const quoteBranchMessage = 'Elegí la sucursal para la que cotizás: de ella salen los precios y los mínimos.';
export const quoteCustomerNameMessage = 'Escribí el nombre del cliente: el papel lo imprime.';
export const quoteCustomerTextMessage = `El teléfono y el documento llevan como máximo ${maxCustomerPhone} caracteres.`;
export const quoteValidityMessage = `La validez debe ser un número entero de días entre ${minValidDays} y ${maxValidDays}.`;
export const quoteTotalMessage = 'El total cotizado supera el máximo que un documento puede guardar: bajá las cantidades o los precios.';
export const quoteVoidMotiveMessage = `Escribí el motivo de la anulación: entre 1 y ${maxVoidMotive} caracteres.`;
export const quoteVoidNoteMessage = `La nota de la anulación lleva como máximo ${maxVoidNote} caracteres.`;
export const quoteVoidMotiveRequired = 'Escribí el motivo de la anulación.';
export const quoteDuplicateEntryMessage = 'Ese producto ya está en la cotización: cambiá su cantidad en la línea.';

/** The floor of one line, named with the money the operator sees. */
export const quotePriceFloorMessage = (minimum: bigint): string =>
  `El precio no puede quedar por debajo del mínimo de la sucursal ${formatMoney(minimum)}.`;

/** A card the branch holds no price for: it is shown, never quoted, exactly like the counter. */
export const quoteNotPricedMessage = (branch: string): string =>
  `Sin precio en ${branch}. No se puede cotizar hasta que el Almacén lo cargue.`;

// ---------------------------------------------------------------------------------
// The catalogue of the quoted branch
// ---------------------------------------------------------------------------------

/**
 * One quotable entry, exactly as `GET /api/proformas/catalog` publishes it: an identity, the
 * branch's pair and whether that branch holds a pair at all. A row without a price is still a
 * row, with both amounts null.
 */
export interface QuotableEntry {
  readonly catalog_entry_id: number;
  readonly kind: QuoteKind;
  readonly name: string;
  readonly detail: string;
  readonly priced: boolean;
  readonly suggested_price: string | null;
  readonly min_price: string | null;
}

/** The fixed polarity options of the catalogue, labelled exactly as Punto de venta labels them. */
export const quotePolarityOptions: readonly { readonly value: QuotePolarityCode; readonly label: string }[] =
  Object.freeze([
    Object.freeze({ value: 'L', label: 'Izquierda [L]' }),
    Object.freeze({ value: 'R', label: 'Derecha [R]' }),
  ]);

/**
 * The capacity options of the current catalogue page: the battery capacities the page holds, sorted
 * numerically, keeping the chosen value even when the new page no longer holds it (like the till).
 */
export function quoteCapacityOptions(
  items: readonly { readonly capacity_ah: string | null }[], selected: string,
): readonly string[] {
  const present = [...new Set(items.flatMap(item => item.capacity_ah === null ? [] : [item.capacity_ah]))];
  if (selected !== '' && !present.includes(selected)) present.push(selected);
  return present.sort((left, right) => Number(left) - Number(right));
}

/** One line of the quotation in progress: the entry, its quantity and the stated price. */
export interface QuoteLine {
  readonly catalog_entry_id: number;
  readonly kind: QuoteKind;
  readonly name: string;
  readonly detail: string;
  readonly quantity: number;
  readonly unit_price_cents: bigint;
  readonly suggested_price_cents: bigint;
  readonly min_price_cents: bigint;
}

export type QuoteCart = readonly QuoteLine[];

export type QuoteEdit =
  | { readonly ok: true; readonly cart: QuoteCart }
  | { readonly ok: false; readonly message: string };

/** The label a card and its line share: the entry's own name and detail. */
export function quoteLabel(value: { readonly name: string; readonly detail: string }): string {
  return value.detail === '' ? value.name : `${value.name} (${value.detail})`;
}

/** True when the stated price sits below the branch's suggested price: a warning, never a refusal. */
export function belowSuggested(line: QuoteLine): boolean {
  return line.unit_price_cents < line.suggested_price_cents;
}

/** How much a line sits under its suggested price, in cents; the screen prints it as a warning. */
export function belowSuggestedAmount(line: QuoteLine): bigint {
  return belowSuggested(line) ? line.suggested_price_cents - line.unit_price_cents : 0n;
}

function quotableLine(entry: QuotableEntry): QuoteLine | null {
  if (!entry.priced || entry.suggested_price === null || entry.min_price === null) return null;
  const suggested = moneyCents(entry.suggested_price);
  const minimum = moneyCents(entry.min_price);
  // The branch's pair is its own statement: a suggested price under the floor is never a card.
  if (suggested < minimum) return null;
  return Object.freeze({
    catalog_entry_id: entry.catalog_entry_id, kind: entry.kind, name: entry.name, detail: entry.detail,
    quantity: 1, unit_price_cents: suggested, suggested_price_cents: suggested, min_price_cents: minimum,
  });
}

function replaceLine(cart: QuoteCart, entryID: number, patch: Partial<QuoteLine>): QuoteCart {
  return cart.map(line => line.catalog_entry_id === entryID ? Object.freeze({ ...line, ...patch }) : line);
}

/** Adds one entry, or raises the quantity of its line: one entry is quoted once. */
export function addQuoted(cart: QuoteCart, entry: QuotableEntry, branch: string): QuoteEdit {
  const existing = cart.find(line => line.catalog_entry_id === entry.catalog_entry_id);
  if (existing) return changeQuotedQuantity(cart, entry.catalog_entry_id, 1);
  const line = quotableLine(entry);
  if (line === null) return { ok: false, message: quoteNotPricedMessage(branch) };
  if (cart.length >= maxQuoteLines) return { ok: false, message: quoteLineLimitMessage };
  return { ok: true, cart: [...cart, line] };
}

export function removeQuoted(cart: QuoteCart, entryID: number): QuoteCart {
  return cart.filter(line => line.catalog_entry_id !== entryID);
}

function validQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxQuoteQuantity;
}

/** Sets the quantity of one line inside the document's bounds. */
export function setQuotedQuantity(cart: QuoteCart, entryID: number, quantity: number): QuoteEdit {
  if (!cart.some(line => line.catalog_entry_id === entryID)) return { ok: false, message: quoteMissingLineMessage };
  if (!validQuantity(quantity)) return { ok: false, message: quoteQuantityMessage };
  return { ok: true, cart: replaceLine(cart, entryID, { quantity }) };
}

/** Moves the quantity by whole units, always leaving at least one. */
export function changeQuotedQuantity(cart: QuoteCart, entryID: number, delta: number): QuoteEdit {
  const line = cart.find(entry => entry.catalog_entry_id === entryID);
  if (!line) return { ok: false, message: quoteMissingLineMessage };
  if (!Number.isInteger(delta) || delta === 0) return { ok: false, message: quoteQuantityMessage };
  const next = line.quantity + delta;
  if (next < 1) return { ok: false, message: quoteMinimumQuantityMessage };
  return setQuotedQuantity(cart, entryID, next);
}

/** Sets the stated unit price from what the operator typed, never under the branch floor. */
export function setQuotedPrice(cart: QuoteCart, entryID: number, typed: string): QuoteEdit {
  const line = cart.find(entry => entry.catalog_entry_id === entryID);
  if (!line) return { ok: false, message: quoteMissingLineMessage };
  let cents: bigint;
  try { cents = parseTypedMoney(typed); } catch { return { ok: false, message: quoteAmountMessage }; }
  if (cents < line.min_price_cents) {
    return { ok: false, message: quotePriceFloorMessage(line.min_price_cents) };
  }
  return { ok: true, cart: replaceLine(cart, entryID, { unit_price_cents: cents }) };
}

export function lineSubtotal(line: QuoteLine): bigint {
  return line.unit_price_cents * BigInt(line.quantity);
}

export function quoteTotal(cart: QuoteCart): bigint {
  return cart.reduce((total, line) => total + lineSubtotal(line), 0n);
}

export function quoteCount(cart: QuoteCart): number {
  return cart.reduce((count, line) => count + line.quantity, 0);
}

// ---------------------------------------------------------------------------------
// The document the screen sends
// ---------------------------------------------------------------------------------

export interface QuoteCustomer {
  readonly name: string;
  readonly phone: string;
  readonly document: string;
}

export const emptyQuoteCustomer: QuoteCustomer = Object.freeze({ name: '', phone: '', document: '' });

/** One line of the body: the entry, its quantity and the canonical stated price, nothing else. */
export interface QuoteLineInput {
  readonly catalog_entry_id: number;
  readonly quantity: number;
  readonly unit_price: string;
}

/**
 * The exact body of `POST /api/proformas`. Four keys at the top and three per line: the number,
 * the origin, the frozen minimum, the subtotal, the total, the status and the actor are the
 * database's and the session's, so this type has no field to name them.
 */
export interface CreateQuoteInput {
  /** The quoted branch: a clerk repeats its own, the warehouse names the one it quotes. */
  readonly branch_id: number;
  readonly valid_days: number;
  readonly customer: QuoteCustomer;
  readonly lines: readonly QuoteLineInput[];
}

export type QuotePreparation =
  | { readonly ok: true; readonly input: CreateQuoteInput; readonly total_cents: bigint }
  | { readonly ok: false; readonly message: string };

/** A whole number of days the quote lives, read from what the operator typed. */
export function parseValidDays(typed: string): number {
  if (typeof typed !== 'string') throw new Error('Validez inválida.');
  const text = typed.trim();
  if (!/^\d+$/.test(text)) throw new Error('Validez inválida.');
  const days = Number(text);
  if (!Number.isInteger(days) || days < minValidDays || days > maxValidDays) throw new Error('Validez inválida.');
  return days;
}

function bounded(value: unknown, max: number): value is string {
  return typeof value === 'string' && !value.includes('\0') && value.isWellFormed() && value.length <= max;
}

function trimmed(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return bounded(text, max) ? text : null;
}

/**
 * Admits the quote the operator is about to issue: a branch, one or more lines with a price at
 * or above each floor, a client the paper can name and a validity inside the contract. It
 * returns the exact payload, or the message that states what has to be fixed first.
 */
export function prepareQuote(cart: QuoteCart, customer: QuoteCustomer, days: number,
  branchID: number): QuotePreparation {
  if (!Number.isInteger(branchID) || branchID < 2 || branchID > 32767) {
    return { ok: false, message: quoteBranchMessage };
  }
  if (cart.length === 0) return { ok: false, message: quoteEmptyMessage };
  if (cart.length > maxQuoteLines) return { ok: false, message: quoteLineLimitMessage };
  if (!Number.isInteger(days) || days < minValidDays || days > maxValidDays) {
    return { ok: false, message: quoteValidityMessage };
  }
  const seen = new Set<number>();
  let total = 0n;
  const lines: QuoteLineInput[] = [];
  for (const line of cart) {
    if (!Number.isInteger(line.catalog_entry_id) || line.catalog_entry_id < 1) {
      return { ok: false, message: quoteMissingLineMessage };
    }
    if (seen.has(line.catalog_entry_id)) return { ok: false, message: quoteDuplicateEntryMessage };
    seen.add(line.catalog_entry_id);
    if (!validQuantity(line.quantity)) return { ok: false, message: quoteQuantityMessage };
    if (line.unit_price_cents < line.min_price_cents) {
      return { ok: false, message: quotePriceFloorMessage(line.min_price_cents) };
    }
    if (line.unit_price_cents < 1n) return { ok: false, message: quoteAmountMessage };
    total += lineSubtotal(line);
    if (total > maxSaleCents) return { ok: false, message: quoteTotalMessage };
    lines.push({ catalog_entry_id: line.catalog_entry_id, quantity: line.quantity,
      unit_price: centsToMoney(line.unit_price_cents) });
  }
  const name = trimmed(customer.name, maxCustomerName);
  if (name === null || name === '') return { ok: false, message: quoteCustomerNameMessage };
  const phone = trimmed(customer.phone, maxCustomerPhone);
  const document = trimmed(customer.document, maxCustomerDocument);
  if (phone === null || document === null) return { ok: false, message: quoteCustomerTextMessage };
  return {
    ok: true, total_cents: total,
    input: Object.freeze({
      branch_id: branchID, valid_days: days,
      customer: Object.freeze({ name, phone, document }),
      lines: Object.freeze(lines),
    }),
  };
}

/** The annulment the operator states: a mandatory motive and an optional note, both trimmed. */
export interface VoidQuoteInput { readonly motive: string; readonly note: string }

export type VoidPreparation =
  | { readonly ok: true; readonly input: VoidQuoteInput }
  | { readonly ok: false; readonly message: string };

export function prepareVoidQuote(motive: string, note: string): VoidPreparation {
  const reason = trimmed(motive, maxVoidMotive);
  if (reason === null) return { ok: false, message: quoteVoidMotiveMessage };
  if (reason === '') return { ok: false, message: quoteVoidMotiveRequired };
  const explanation = trimmed(note, maxVoidNote);
  if (explanation === null) return { ok: false, message: quoteVoidNoteMessage };
  return { ok: true, input: Object.freeze({ motive: reason, note: explanation }) };
}

// ---------------------------------------------------------------------------------
// Calendar days: the expiry the screen previews and the history dates
// ---------------------------------------------------------------------------------

export interface CalendarDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** The counter's own timezone: Bolivia has no DST, so a calendar day is one fact. */
const boliviaDayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** The calendar day of one instant, as the branch reads it. */
export function boliviaDay(moment: Date): CalendarDay {
  if (!(moment instanceof Date) || !Number.isFinite(moment.getTime())) throw new Error('Fecha inválida.');
  const parts = boliviaDayFormat.formatToParts(moment);
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find(entry => entry.type === type)?.value);
  return { year: part('year'), month: part('month'), day: part('day') };
}

/** The calendar day `days` after one day, counted on the calendar and never in milliseconds. */
export function addDays(day: CalendarDay, days: number): CalendarDay {
  if (!Number.isInteger(days) || days < 0) throw new Error('Días inválidos.');
  const moved = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

/** `06/12/2026`: the day as the screen and the paper write it. */
export function dayText(day: CalendarDay): string {
  return `${String(day.day).padStart(2, '0')}/${String(day.month).padStart(2, '0')}/${day.year}`;
}

/** The day of one RFC3339 timestamp, in Bolivia, or the honest absence of a readable date. */
export function proformaDay(iso: string): string {
  if (typeof iso !== 'string') return 'Fecha no disponible';
  const millis = Date.parse(iso);
  if (!Number.isFinite(millis)) return 'Fecha no disponible';
  try { return dayText(boliviaDay(new Date(millis))); } catch { return 'Fecha no disponible'; }
}

/**
 * The life of a quote issued now: the day it is issued and the day it expires, both previews.
 * The document's own expiry is the server's clock, so this window is a preview and never a fact.
 */
export function validityWindow(days: number, now: Date = new Date()): { issued: string; expires: string } {
  if (!Number.isInteger(days) || days < minValidDays || days > maxValidDays) throw new Error('Validez inválida.');
  const issued = boliviaDay(now);
  return { issued: dayText(issued), expires: dayText(addDays(issued, days)) };
}

/** True when the server's own expiry of an issued quote is already behind this instant. */
export function validityPassed(validUntil: string, now: Date = new Date()): boolean {
  const millis = Date.parse(validUntil);
  return Number.isFinite(millis) && millis <= now.getTime();
}

// ---------------------------------------------------------------------------------
// The history query
// ---------------------------------------------------------------------------------

export type QuoteStatus = 'issued' | 'voided';
export type QuoteStatusFilter = '' | QuoteStatus;

/** The frozen filters of `GET /api/proformas`: absent status and branch list everything visible. */
export interface QuoteHistoryQuery {
  readonly status: QuoteStatusFilter;
  /** The quoted branch. Only the warehouse filters with it; a clerk never sends one. */
  readonly branch: number | null;
  readonly search: string;
  readonly page: number;
  readonly page_size: number;
}

/** The search the contract admits: a literal substring, never a wildcard. */
export function validQuoteSearch(text: string): boolean {
  return typeof text === 'string' && validSearch(text);
}

export const quoteStatusLabels: Readonly<Record<QuoteStatus, string>> = Object.freeze({
  issued: 'Vigente', voided: 'Anulada',
});

export function quoteStatusLabel(status: string): string {
  return status === 'voided' ? quoteStatusLabels.voided : quoteStatusLabels.issued;
}

/** The one line of a live or annulled quote the history shows without unfolding it. */
export function voidMotiveLabel(motive: string): string {
  const reason = typeof motive === 'string' ? motive.trim() : '';
  return reason === '' ? '' : `Motivo: ${reason}`;
}
