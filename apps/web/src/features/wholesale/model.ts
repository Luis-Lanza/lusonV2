import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import { catalogPricesMaxPage, catalogPricesPageSizes } from '../../domains/catalogPricesModel';
import { entryMoneyCents, formatPriceMoney } from '../../shared/money';

// The warehouse's customer book: the businesses the warehouse sells to wholesale. A record
// is a name, a phone, a document and an address, it is created, edited and RETIRED — never
// deleted — and it publishes the balance its own sales leave open, which is read from the
// database's own view and never recomputed here. The registry is the warehouse's: no branch
// reaches its route, and no branch navigation entry exists for it (S7, S17).
//
// Money is canonical decimal text end to end (`"0.00"`, `"10000.00"`) and exactly the amount
// the API sends: it is never parsed into a binary float and a JSON number is never admitted
// where an amount belongs. The presentation is the app's own, the one the catalogue screen
// already uses, and the canonical zero is an amount — a settled account is a state (S16).

/** One business of the book: its four fields, its retirement fact and its balance. */
export interface WholesaleBusiness {
  readonly id: number; readonly name: string; readonly phone: string; readonly document: string;
  readonly address: string; readonly retired: boolean; readonly retired_at: string | null;
  /** What the business still owes, as the canonical money text the database's view reports. */
  readonly balance: string;
}
/** One page of the book: active businesses first by name, retired ones last, and the total. */
export interface WholesaleBusinessesPage {
  readonly businesses: readonly WholesaleBusiness[];
  readonly page: number; readonly page_size: number; readonly total_businesses: number;
}
/** The frozen read query: the literal search and the page of the contract. */
export interface WholesaleBusinessQuery { readonly search: string; readonly page: number; readonly page_size: number }
/** The form as the operator fills it: four strings, for a creation and for an edit alike. */
export interface WholesaleBusinessDraft {
  readonly name: string; readonly phone: string; readonly document: string; readonly address: string;
}
/**
 * The exact body of a write. An absent key is a field the operator did not state: on a
 * creation it is the empty value, and on an edit it is untouched — never a silent clear.
 */
export interface WholesaleBusinessFields {
  readonly name?: string; readonly phone?: string; readonly document?: string; readonly address?: string;
}
export type WholesaleBusinessValidation =
  | { readonly valid: true; readonly input: WholesaleBusinessFields }
  | { readonly valid: false; readonly message: string };

/** Every code this contract can answer with, including the transport ones. */
export type WholesaleBusinessesErrorCode = 'invalid_request' | 'outstanding_balance' | 'unauthenticated'
  | 'forbidden' | 'not_found' | 'conflict' | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

export const wholesaleBusinessesMaxID = Number.MAX_SAFE_INTEGER;
export const wholesaleBusinessesDefaultPageSize = 10;
export const wholesaleBusinessesPageSizes: readonly number[] = catalogPricesPageSizes;
/** The search bound is counted in characters, which is the bound the server applies. */
export const wholesaleBusinessesMaxSearch = 128;
/** The bounds of the record are the columns' own, restated so a draft never reaches the API. */
export const wholesaleBusinessMaxName = 120;
export const wholesaleBusinessMaxPhone = 40;
export const wholesaleBusinessMaxDocument = 40;
export const wholesaleBusinessMaxAddress = 200;

export const wholesaleBusinessesListUnavailable =
  'No se pudo consultar el registro de negocios. Revisá la conexión e intentá de nuevo.';

/** Every refusal keeps its own words, never a generic failure. */
export const wholesaleBusinessesErrorMessages: Record<WholesaleBusinessesErrorCode, string> = {
  invalid_request: 'El servidor rechazó los datos del negocio: revisá el nombre, el teléfono, el documento y la dirección. No se guardó nada.',
  outstanding_balance: 'El negocio tiene saldo pendiente: no se retiró.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se guardó nada.',
  forbidden: 'No tenés permiso para administrar los negocios del Almacén. No se guardó nada.',
  not_found: 'El negocio ya no existe en el registro. Actualizá la lista: no se guardó nada.',
  conflict: 'El negocio ya no admite esa operación: actualizá la lista y volvé a intentar. No se guardó nada.',
  service_unavailable: 'El servicio no está disponible. Conservamos lo que escribiste para reintentar.',
  invalid_response: 'La respuesta del servidor no es válida. Conservamos lo que escribiste: no se guardó nada.',
  network: 'No se pudo conectar con el servidor. Conservamos lo que escribiste para reintentar.',
  aborted: 'La operación se interrumpió. Conservamos lo que escribiste para reintentar.',
};

/** The client-side mirror of the server rules, each with its own bound. */
export const wholesaleBusinessNameMessage =
  'Ingresá el nombre del negocio: es obligatorio y admite hasta 120 caracteres.';
export const wholesaleBusinessPhoneMessage = 'El teléfono del negocio admite hasta 40 caracteres.';
export const wholesaleBusinessDocumentMessage = 'El documento del negocio admite hasta 40 caracteres.';
export const wholesaleBusinessAddressMessage = 'La dirección del negocio admite hasta 200 caracteres.';
export const wholesaleBusinessUnchangedMessage =
  'No cambiaste ningún dato del negocio: escribí al menos un campo distinto para guardar.';
/** The three states the registry names beside a balance. */
export const wholesaleBusinessSettledLabel = 'Al día';
export const wholesaleBusinessOwingLabel = 'Con saldo';
export const wholesaleBusinessRetiredLabel = 'Retirado';

/** Admitted error envelope per HTTP status; nothing else may reach the UI. */
export const wholesaleBusinessesAdmittedErrors: ReadonlyMap<number, readonly WholesaleBusinessesErrorCode[]> = new Map([
  [400, ['invalid_request']],
  [401, ['unauthenticated']],
  [403, ['forbidden']],
  [404, ['not_found']],
  [409, ['conflict']],
  [503, ['service_unavailable']],
]);

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }

function decode(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) return invalidResponse();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key))) return invalidResponse();
  if (keys.some(key => !Object.hasOwn(record, key))) return invalidResponse();
  return record;
}
// Default lossless parsing keeps every digit; numbers are never coerced to a float first.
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
  if (typeof value !== 'string') return invalidResponse();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(value)) return invalidResponse();
  // Reject impossible calendar or clock values without rewriting the original text.
  const seconds = value.slice(0, 19) + 'Z';
  const date = new Date(seconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) return invalidResponse();
  if (!Number.isFinite(Date.parse(value))) return invalidResponse();
  return value;
}
/**
 * A persisted balance is the canonical money the database's view reports: at most ten
 * integral digits, exactly two fractions, and the canonical zero is an amount of this
 * vertical. It stays text all the way to the view, so no binary float touches it.
 */
const persistedBalance = /^(0|[1-9]\d{0,9})\.\d{2}$/;
function balance(value: unknown): string {
  if (typeof value !== 'string' || !persistedBalance.test(value)) return invalidResponse();
  return value;
}

function characters(value: string): number { return [...value].length; }
// Control characters never belong to a field of the record.
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * A persisted field is the text the columns hold: trimmed, well-formed, control-free and
 * inside its own bound, counted in characters like the column's check.
 */
function persistedText(value: unknown, max: number, mandatory: boolean): string {
  if (typeof value !== 'string' || !value.isWellFormed() || hasControlCharacter(value)) return invalidResponse();
  if (value !== value.trim() || (mandatory && value === '') || characters(value) > max) return invalidResponse();
  return value;
}

/** One record of the book, read strictly: exact keys and a coherent retirement fact. */
export function parseWholesaleBusinessValue(value: unknown): WholesaleBusiness {
  const business = fields(value, ['id', 'name', 'phone', 'document', 'address', 'retired', 'retired_at', 'balance']);
  if (typeof business.retired !== 'boolean') return invalidResponse();
  const retired_at = business.retired_at === null ? null : timestamp(business.retired_at);
  // A retirement is a fact: the marker and its moment are both there, or neither is.
  if (business.retired !== (retired_at !== null)) return invalidResponse();
  return Object.freeze({
    id: integer(business.id, 1, wholesaleBusinessesMaxID),
    name: persistedText(business.name, wholesaleBusinessMaxName, true),
    phone: persistedText(business.phone, wholesaleBusinessMaxPhone, false),
    document: persistedText(business.document, wholesaleBusinessMaxDocument, false),
    address: persistedText(business.address, wholesaleBusinessMaxAddress, false),
    retired: business.retired, retired_at, balance: balance(business.balance),
  });
}

/** Parses one created, edited or retired business from its own reply. */
export function parseWholesaleBusiness(raw: string): WholesaleBusiness {
  return parseWholesaleBusinessValue(decode(raw));
}

/**
 * Parses one page of the book strictly: exact keys, an admitted page size, unique
 * identities, a window that fits inside the announced total, and the contract's order —
 * the active businesses first and the retired ones last.
 */
export function parseWholesaleBusinessesPage(raw: string): WholesaleBusinessesPage {
  const page = fields(decode(raw), ['businesses', 'page', 'page_size', 'total_businesses']);
  const pageNumber = integer(page.page, 1, catalogPricesMaxPage);
  const pageSize = integer(page.page_size, 10, 50);
  if (!wholesaleBusinessesPageSizes.includes(pageSize)) return invalidResponse();
  const total = integer(page.total_businesses, 0, Number.MAX_SAFE_INTEGER);
  if (!Array.isArray(page.businesses) || page.businesses.length > pageSize) return invalidResponse();
  if (page.businesses.length > 0 && (pageNumber - 1) * pageSize + page.businesses.length > total) {
    return invalidResponse();
  }
  const ids = new Set<number>();
  let retiredSeen = false;
  const businesses = page.businesses.map(value => {
    const business = parseWholesaleBusinessValue(value);
    if (ids.has(business.id)) return invalidResponse();
    ids.add(business.id);
    // The contract's order: the active businesses first and the retired ones last.
    if (retiredSeen && !business.retired) return invalidResponse();
    retiredSeen = retiredSeen || business.retired;
    return business;
  });
  return Object.freeze({ businesses: Object.freeze(businesses), page: pageNumber, page_size: pageSize, total_businesses: total });
}

export function validWholesaleBusinessID(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= wholesaleBusinessesMaxID;
}

/** A search is free text bounded at 128 characters, well formed and NUL-free. */
function validSearch(value: unknown): boolean {
  return typeof value === 'string' && value.isWellFormed() && !value.includes('\0')
    && characters(value) <= wholesaleBusinessesMaxSearch;
}

export function validWholesaleBusinessesQuery(query: WholesaleBusinessQuery): boolean {
  if (!validSearch(query.search)) return false;
  return Number.isInteger(query.page) && query.page >= 1 && query.page <= catalogPricesMaxPage
    && Number.isInteger(query.page_size) && wholesaleBusinessesPageSizes.includes(query.page_size);
}

/**
 * The frozen read path: the page and the page size always travel, and a search the
 * operator left blank is absent instead of sent empty, because the contract refuses an
 * empty value.
 */
export function wholesaleBusinessesPath(query: WholesaleBusinessQuery): string {
  if (!validWholesaleBusinessesQuery(query)) return invalidResponse();
  const params = new URLSearchParams();
  if (query.search !== '') params.set('search', query.search);
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));
  return '/api/wholesale/businesses?' + params.toString();
}

/** One business's path: the identity is admitted before it is written. */
export function wholesaleBusinessPath(id: number): string {
  if (!validWholesaleBusinessID(id)) return invalidResponse();
  return `/api/wholesale/businesses/${id}`;
}

/** The one action of this contract: a business is retired, never deleted. */
export function wholesaleBusinessRetirementPath(id: number): string {
  if (!validWholesaleBusinessID(id)) return invalidResponse();
  return `/api/wholesale/businesses/${id}/retirement`;
}

/** A field of a draft, trimmed and inside its own bound, or the message the operator reads. */
function draftText(value: unknown, max: number, mandatory: boolean, message: string): string {
  if (typeof value !== 'string' || !value.isWellFormed() || hasControlCharacter(value)) throw new Error(message);
  const trimmed = value.trim();
  if ((mandatory && trimmed === '') || characters(trimmed) > max) throw new Error(message);
  return trimmed;
}

/**
 * Admits one creation and freezes its exact body: the mandatory trimmed name and only the
 * optional fields the operator actually typed. An absent optional field is the empty value,
 * so a blank box is left out instead of travelling as text nobody wrote.
 */
export function validateWholesaleBusinessCreate(draft: WholesaleBusinessDraft): WholesaleBusinessValidation {
  let name: string;
  let phone: string;
  let document: string;
  let address: string;
  try {
    name = draftText(draft.name, wholesaleBusinessMaxName, true, wholesaleBusinessNameMessage);
    phone = draftText(draft.phone, wholesaleBusinessMaxPhone, false, wholesaleBusinessPhoneMessage);
    document = draftText(draft.document, wholesaleBusinessMaxDocument, false, wholesaleBusinessDocumentMessage);
    address = draftText(draft.address, wholesaleBusinessMaxAddress, false, wholesaleBusinessAddressMessage);
  } catch (failure) {
    return { valid: false, message: failure instanceof Error ? failure.message : wholesaleBusinessNameMessage };
  }
  return { valid: true, input: { name, ...(phone === '' ? {} : { phone }),
    ...(document === '' ? {} : { document }), ...(address === '' ? {} : { address }) } };
}

/**
 * Admits one edit and freezes its exact body: only the fields whose trimmed value differs
 * from the record the operator opened. An absent field is untouched — never a silent clear —
 * and an optional field is cleared by stating the empty value, which is a change of its own.
 */
export function validateWholesaleBusinessEdit(current: WholesaleBusiness,
  draft: WholesaleBusinessDraft): WholesaleBusinessValidation {
  let name: string;
  let phone: string;
  let document: string;
  let address: string;
  try {
    name = draftText(draft.name, wholesaleBusinessMaxName, true, wholesaleBusinessNameMessage);
    phone = draftText(draft.phone, wholesaleBusinessMaxPhone, false, wholesaleBusinessPhoneMessage);
    document = draftText(draft.document, wholesaleBusinessMaxDocument, false, wholesaleBusinessDocumentMessage);
    address = draftText(draft.address, wholesaleBusinessMaxAddress, false, wholesaleBusinessAddressMessage);
  } catch (failure) {
    return { valid: false, message: failure instanceof Error ? failure.message : wholesaleBusinessNameMessage };
  }
  const input: WholesaleBusinessFields = Object.freeze({
    ...(name === current.name ? {} : { name }),
    ...(phone === current.phone ? {} : { phone }),
    ...(document === current.document ? {} : { document }),
    ...(address === current.address ? {} : { address }),
  });
  if (Object.keys(input).length === 0) return { valid: false, message: wholesaleBusinessUnchangedMessage };
  return { valid: true, input };
}

/** The draft an edit opens with: exactly the record the operator is changing. */
export function wholesaleBusinessDraftOf(current: WholesaleBusiness): WholesaleBusinessDraft {
  return { name: current.name, phone: current.phone, document: current.document, address: current.address };
}

/** Every field the write stated must be the field the record answers with. */
function statedFieldsMatch(input: WholesaleBusinessFields, echoed: WholesaleBusiness): boolean {
  if (input.name !== undefined && input.name !== echoed.name) return false;
  if (input.phone !== undefined && input.phone !== echoed.phone) return false;
  if (input.document !== undefined && input.document !== echoed.document) return false;
  if (input.address !== undefined && input.address !== echoed.address) return false;
  return true;
}

/**
 * A creation is evidence only when the record repeats every field the client sent, is
 * active and its balance is the canonical zero: a business with no sales yet owes nothing.
 */
export function matchesWholesaleBusinessCreate(input: WholesaleBusinessFields, echoed: WholesaleBusiness): boolean {
  return validWholesaleBusinessID(echoed.id) && !echoed.retired && echoed.retired_at === null
    && echoed.balance === '0.00' && statedFieldsMatch(input, echoed);
}

/**
 * An edit is evidence only when the record repeats every field the write stated. A field the
 * write did not state is not evidence about it, so it is never compared.
 */
export function matchesWholesaleBusinessEdit(input: WholesaleBusinessFields, echoed: WholesaleBusiness): boolean {
  return validWholesaleBusinessID(echoed.id) && statedFieldsMatch(input, echoed);
}

/** A retirement is evidence only as the retired record of the very business it named. */
export function matchesWholesaleRetirement(id: number, echoed: WholesaleBusiness): boolean {
  return validWholesaleBusinessID(id) && echoed.id === id && echoed.retired && echoed.retired_at !== null;
}

/** One refusal of the retirement route: by balance, or by any other cause of the contract. */
export interface WholesaleRetirementRefusal {
  readonly code: WholesaleBusinessesErrorCode;
  /** The identity and the balance a refusal by balance names, and null for every other cause. */
  readonly businessId: number | null; readonly balance: string | null;
}

/**
 * The state of the account as the registry names it: retired outranks owing, and a zero
 * balance is a settled account and not a missing amount.
 */
export function wholesaleBusinessBalanceLabel(business: WholesaleBusiness): string {
  if (business.retired) return wholesaleBusinessRetiredLabel;
  return entryMoneyCents(business.balance) === 0n ? wholesaleBusinessSettledLabel : wholesaleBusinessOwingLabel;
}

/** The balance in the app's own money presentation, built by hand and never by a locale. */
export function formatWholesaleBalance(amount: string): string {
  return formatPriceMoney(entryMoneyCents(amount));
}

/** The document and the phone of a record, in the one line the listing reads. */
export function wholesaleBusinessContactLine(business: WholesaleBusiness): string {
  const parts = [business.document, business.phone].filter(part => part !== '');
  return parts.length === 0 ? 'Sin documento ni teléfono' : parts.join(' · ');
}

/** The address of a record, or the absence that is its own fact. */
export function wholesaleBusinessAddressLine(business: WholesaleBusiness): string {
  return business.address === '' ? 'Sin dirección' : business.address;
}

/**
 * The refusal of a retirement that has a balance to settle. It names the business and the
 * amount the API reported, so the operator reads exactly what must be settled first.
 */
export function wholesaleRetirementRefusalMessage(businessId: number, amount: string): string {
  return `El negocio #${businessId} no se retiró: debe ${formatWholesaleBalance(amount)}. `
    + 'Un negocio con saldo pendiente no se retira hasta que su saldo quede en cero.';
}

function admittedError(raw: string, status: number): WholesaleBusinessesErrorCode {
  const admitted = wholesaleBusinessesAdmittedErrors.get(status);
  if (!admitted) return invalidResponse();
  const envelope = fields(decode(raw), ['error']);
  const code = envelope.error;
  if (typeof code !== 'string' || !admitted.includes(code as WholesaleBusinessesErrorCode)) return invalidResponse();
  return code as WholesaleBusinessesErrorCode;
}

/** One rejected read, edit or creation: only the house envelope, and only for its status. */
export function parseWholesaleBusinessesError(raw: string, status: number): WholesaleBusinessesErrorCode {
  return admittedError(raw, status);
}

/**
 * One rejected retirement. A refusal by balance is not the plain envelope: it names the
 * identity and the amount, so the client can state exactly what must be settled. Any other
 * cause keeps the house envelope of its own status.
 */
export function parseWholesaleRetirementError(raw: string, status: number): WholesaleRetirementRefusal {
  if (status === 400) {
    let envelope: Record<string, unknown> | null = null;
    try { envelope = fields(decode(raw), ['error', 'business_id', 'balance']); } catch { envelope = null; }
    if (envelope !== null && envelope.error === 'outstanding_balance') {
      return { code: 'outstanding_balance', businessId: integer(envelope.business_id, 1, wholesaleBusinessesMaxID),
        balance: balance(envelope.balance) };
    }
  }
  return { code: admittedError(raw, status), businessId: null, balance: null };
}
