import { LosslessNumber, parse as parseJSON } from 'lossless-json';
import { signedMoneyCents } from '../../shared/money';

/** The two halves of the section (S14): scrap by weight and used batteries by unit. */
export type ChatarraTab = 'scrap' | 'used';

export const chatarraPageSizes: readonly number[] = [10, 25, 50];
export const chatarraDefaultPageSize = 25;
export const chatarraBuyersDefaultPageSize = 10;
export const chatarraMaxSearch = 128;
export const chatarraMaxMotive = 500;
export const chatarraBuyerNameMax = 120;
export const chatarraBuyerContactMax = 200;
export const chatarraMaxLines = 190;

export type ChatarraErrorCode = 'invalid_request' | 'unauthenticated' | 'forbidden' | 'not_found'
  | 'method_not_allowed' | 'conflict' | 'insufficient_stock' | 'retry_conflict' | 'already_corrected'
  | 'service_unavailable' | 'invalid_response' | 'network' | 'aborted';

export const chatarraErrorMessages: Record<ChatarraErrorCode, string> = {
  invalid_request: 'El servidor rechazó los datos: revisá las cantidades, precios y el motivo. No se guardó nada.',
  unauthenticated: 'La sesión no está activa. Volvé a iniciar sesión: no se guardó nada.',
  forbidden: 'No tenés permiso para administrar chatarra. No se guardó nada.',
  not_found: 'El documento o comprador ya no existe en el almacén. Actualizá la lista.',
  method_not_allowed: 'La operación no está permitida en esta ruta.',
  conflict: 'El documento no se puede modificar en su estado actual. No se guardó nada.',
  insufficient_stock: 'Saldo insuficiente: una línea pide más de lo disponible. No se guardó nada.',
  retry_conflict: 'La clave de esta operación ya se usó con otros datos. No se guardó nada.',
  already_corrected: 'Esta venta ya tiene contradocumento: no admite otro. No se guardó nada.',
  service_unavailable: 'El servicio de chatarra no está disponible. Conservamos lo que escribiste para reintentar.',
  invalid_response: 'La respuesta del servidor no es válida. Conservamos lo que escribiste: no se guardó nada.',
  network: 'No se pudo conectar con el servidor. Conservamos lo que escribiste para reintentar.',
  aborted: 'La operación se interrumpió. Conservamos lo que escribiste para reintentar.',
};

export const invalidWeightMessage = 'Los kg admiten hasta 3 decimales y deben ser mayores a cero.';
export const invalidPriceMessage = 'El precio debe ser un monto mayor a cero con hasta 2 decimales.';
export const invalidUnitsMessage = 'Las unidades deben ser un entero mayor a cero.';
export const buyerRequiredMessage = 'Comprador requerido: elegí uno del registro o creá uno en Compradores.';
export const noLinesMessage = 'Agregá al menos una línea para emitir la venta.';
export const materialRequiredMessage = 'Elegí un material para la línea.';
export const modelRequiredMessage = 'Escribí el modelo de la usada.';
export const motiveRequiredMessage = 'Escribí el motivo para habilitar la emisión.';
export const motiveTooLongMessage = 'El motivo admite hasta 500 caracteres.';
export const buyerNameRequiredMessage = 'Nombre requerido: escribí el nombre para guardar.';
export const buyerNameTooLongMessage = 'El nombre admite hasta 120 caracteres.';
export const buyerContactTooLongMessage = 'El contacto admite hasta 200 caracteres.';
export const buyerDraftMessage = 'Los datos del comprador son su nombre y su contacto.';
export const operationKeyMessage = 'La clave de operación no es válida.';
export const saleDraftMessage = 'Los datos de la venta no son válidos.';

export interface ScrapBalance {
  readonly material_id: number; readonly material: string;
  readonly delivered: string; readonly sold: string; readonly available: string;
}
export interface UsedBalance {
  readonly model: string; readonly delivered: string; readonly factory_returns: string;
  readonly loans_returned: string; readonly loans_given: string; readonly sold: string;
  readonly available: string;
}
export interface BalancesPage {
  readonly scrap: readonly ScrapBalance[]; readonly used: readonly UsedBalance[];
  readonly page: number; readonly page_size: number; readonly total_used: number;
}
export interface IngresoScrapLine { readonly material_id: number; readonly material: string; readonly kg: string }
export interface IngresoUsedLine { readonly model: string; readonly units: number }
export interface Ingreso {
  readonly closing_id: number; readonly branch_location_id: number; readonly branch_name: string;
  readonly cut_at: string; readonly closed_at: string;
  readonly scrap: readonly IngresoScrapLine[]; readonly used: readonly IngresoUsedLine[];
}
export interface IngresosPage {
  readonly page: number; readonly page_size: number; readonly total_ingresos: number;
  readonly ingresos: readonly Ingreso[];
}
export interface SaleSummary {
  readonly id: number; readonly number: string; readonly buyer_id: number; readonly buyer_name: string;
  readonly issued_at: string; readonly total: string;
  readonly reverses_sale_id: number | null; readonly corrected_by: number | null;
}
export interface SalesPage {
  readonly page: number; readonly page_size: number; readonly total_sales: number;
  readonly sales: readonly SaleSummary[];
}
export interface SaleScrapLine {
  readonly material_id: number; readonly material: string; readonly kg: string;
  readonly price_per_kg: string; readonly amount: string;
}
export interface SaleUsedLine {
  readonly model: string; readonly units: number; readonly price_per_unit: string; readonly amount: string;
}
export interface SaleDocument {
  readonly id: number; readonly number: string; readonly buyer_id: number; readonly buyer_name: string;
  readonly issued_at: string; readonly issued_by_account_id: number; readonly total: string;
  readonly reverses_sale_id: number | null; readonly corrected_by: number | null; readonly motive: string;
  readonly scrap_lines: readonly SaleScrapLine[]; readonly used_lines: readonly SaleUsedLine[];
}
export interface Buyer { readonly id: number; readonly name: string; readonly contact: string }
export interface BuyersPage {
  readonly buyers: readonly Buyer[]; readonly page: number; readonly page_size: number;
  readonly total_buyers: number;
}
export interface ScrapLineInput { readonly material_id: number; readonly kg: string; readonly price_per_kg: string }
export interface UsedLineInput { readonly model: string; readonly units: number; readonly price_per_unit: string }
export interface SaleInput {
  readonly operation_key: string; readonly buyer_id: number;
  readonly scrap_lines?: readonly ScrapLineInput[]; readonly used_lines?: readonly UsedLineInput[];
}
export interface CorrectionInput { readonly operation_key: string; readonly motive: string }
export interface ChatarraListQuery { readonly search?: string; readonly page: number; readonly page_size: number }
export interface ChatarraSalesQuery { readonly page: number; readonly page_size: number }
export interface ChatarraBuyersQuery { readonly search?: string; readonly page: number; readonly page_size: number }
export interface BuyerDraft { readonly name: string; readonly contact?: string }

export type ChatarraValidation<T> =
  | { readonly valid: true; readonly value: T }
  | { readonly valid: false; readonly message: string };

export interface SellAllScrapLine { readonly material_id: number; readonly material: string; readonly kg: string; readonly price: string }
export interface SellAllUsedLine { readonly model: string; readonly units: string; readonly price: string }

export interface ScrapDraft { readonly material_id: number; readonly kg: string; readonly price: string }
export interface UsedDraft { readonly model: string; readonly units: string; readonly price: string }
export interface SaleDraft {
  readonly buyer_id: number | null;
  readonly scrap: readonly ScrapDraft[];
  readonly used: readonly UsedDraft[];
}
export interface ScrapLineCheck {
  readonly materialProblem: string; readonly kgProblem: string; readonly priceProblem: string;
  readonly keyProblem: string; readonly amountCents: bigint | null;
}
export interface UsedLineCheck {
  readonly modelProblem: string; readonly unitsProblem: string; readonly priceProblem: string;
  readonly keyProblem: string; readonly amountCents: bigint | null;
}
export interface SaleDraftValidation {
  readonly valid: boolean; readonly buyerProblem: string; readonly operationKeyProblem: string;
  readonly scrap: readonly ScrapLineCheck[]; readonly used: readonly UsedLineCheck[];
  readonly totalCents: bigint; readonly message: string; readonly input: SaleInput | null;
}

export interface ChatarraIngresoMovement {
  readonly kind: 'ingreso'; readonly key: string; readonly sortAt: string; readonly ingreso: Ingreso;
}
export interface ChatarraSaleMovement {
  readonly kind: 'venta' | 'contradoc'; readonly key: string; readonly sortAt: string;
  readonly sale: SaleSummary; readonly document: SaleDocument | undefined;
}
export type ChatarraMovement = ChatarraIngresoMovement | ChatarraSaleMovement;

export interface MovementPage {
  readonly items: readonly ChatarraMovement[]; readonly total: number; readonly page: number;
  readonly pageSize: number; readonly pages: number; readonly first: number; readonly last: number;
}

export interface ErrorEnvelope { readonly code: ChatarraErrorCode; readonly materialId: number | null; readonly model: string | null }

const moneyString = /^-?(?:0|[1-9]\d{0,9})\.\d{2}$/;
const kgString = /^-?(?:0|[1-9]\d{0,8})\.\d{3}$/;
const unsignedMoneyString = /^(?:0|[1-9]\d{0,9})\.\d{2}$/;
const unsignedKgString = /^(?:0|[1-9]\d{0,8})\.\d{3}$/;
const integerString = /^-?(?:0|[1-9]\d*)$/;
const unsignedIntegerString = /^(?:0|[1-9]\d*)$/;
const operationKeyShape = /^[A-Za-z0-9_-]{16,128}$/;
const documentNumberShape = /^CH-[0-9]{6}(?:-C)?$/;

function invalidResponse(): never { throw new Error('Respuesta inválida del servidor.'); }
function invalidInput(message = saleDraftMessage): never { throw new Error(message); }

function decodeRaw(raw: string): unknown {
  try {
    return parseJSON(raw, null, { onDuplicateKey: () => { throw new Error('duplicate key'); } });
  } catch { return invalidResponse(); }
}

function shape(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof LosslessNumber) {
    return invalidResponse();
  }
  const record = value as Record<string, unknown>;
  const allowed = [...required, ...optional];
  if (Object.keys(record).some(key => !allowed.includes(key))) return invalidResponse();
  if (required.some(key => !Object.hasOwn(record, key))) return invalidResponse();
  return record;
}

function wireText(value: unknown): string {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) return invalidResponse();
  return value;
}
function wireNonEmpty(value: unknown): string {
  const text = wireText(value);
  if (text === '') return invalidResponse();
  return text;
}
function wireInteger(value: unknown, min: number, max: number = Number.MAX_SAFE_INTEGER): number {
  const raw = value instanceof LosslessNumber ? value.toString()
    : typeof value === 'number' && Number.isInteger(value) ? String(value) : null;
  if (raw === null || !integerString.test(raw) || raw === '-0') return invalidResponse();
  const exact = BigInt(raw);
  if (exact < BigInt(min) || exact > BigInt(max)) return invalidResponse();
  return Number(exact);
}
function wireNullableInteger(value: unknown, min: number): number | null {
  if (value === null) return null;
  return wireInteger(value, min);
}
function wireMoney(value: unknown): string {
  if (typeof value !== 'string' || !moneyString.test(value)) return invalidResponse();
  return value;
}
function wireKg(value: unknown): string {
  if (typeof value !== 'string' || !kgString.test(value)) return invalidResponse();
  return value;
}
function wireUnsignedMoney(value: unknown): string {
  if (typeof value !== 'string' || !unsignedMoneyString.test(value)) return invalidResponse();
  return value;
}
function wireUnsignedKg(value: unknown): string {
  if (typeof value !== 'string' || !unsignedKgString.test(value)) return invalidResponse();
  return value;
}
function wireIntegerText(value: unknown, signed = true): string {
  if (typeof value !== 'string') return invalidResponse();
  const pattern = signed ? integerString : unsignedIntegerString;
  if (!pattern.test(value)) return invalidResponse();
  if (signed && value === '-0') return invalidResponse();
  return value;
}
function wirePageSize(value: unknown): number {
  const size = wireInteger(value, 1, 100);
  if (!chatarraPageSizes.includes(size)) return invalidResponse();
  return size;
}
function wirePage(value: unknown): number {
  return wireInteger(value, 1, 1_000_000);
}
function wireArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return invalidResponse();
  return value;
}

// Formatting: the operator reads Argentine separators; the wire keeps canonical decimals.

function signPrefix(negative: boolean): string { return negative ? '−' : ''; }

function groupedDigits(digits: string): string { return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }

function splitSignedDecimal(canonical: string, pattern: RegExp): { negative: boolean; whole: string; fraction: string } {
  if (!pattern.test(canonical)) return invalidResponse();
  const negative = canonical.startsWith('-');
  const unsigned = negative ? canonical.slice(1) : canonical;
  const [whole, fraction] = unsigned.split('.');
  return { negative: negative && !(whole === '0' && fraction === '0'), whole, fraction };
}

/** A canonical weight (`"12.500"`) as the operator reads it: `12,500 kg`. */
export function formatKg(canonical: string): string {
  const parts = splitSignedDecimal(canonical, kgString);
  return `${signPrefix(parts.negative)}${groupedDigits(parts.whole)},${parts.fraction} kg`;
}
/** The number of a canonical weight, without the unit: `12,500`. */
export function formatKgPlain(canonical: string): string {
  const parts = splitSignedDecimal(canonical, kgString);
  return `${signPrefix(parts.negative)}${groupedDigits(parts.whole)},${parts.fraction}`;
}
export function formatMoneyCents(cents: bigint): string {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = groupedDigits((absolute / 100n).toString());
  const fraction = absolute % 100n;
  const body = fraction === 0n ? whole : `${whole},${fraction.toString().padStart(2, '0')}`;
  return `${signPrefix(negative)}$ ${body}`;
}
/** A canonical signed amount (`"-4800.00"`) as the board writes it: `−$ 4.800`. */
export function formatMoney(amount: string): string {
  return formatMoneyCents(signedMoneyCents(amount));
}
/** Whole units with dot thousands and the unit suffix: `1.181 u`. */
export function formatUnits(value: number | string): string {
  const raw = typeof value === 'number' ? String(value) : value;
  if (!integerString.test(raw)) return invalidResponse();
  const negative = raw.startsWith('-') && raw !== '-0';
  const digits = negative ? raw.slice(1) : raw;
  return `${signPrefix(negative)}${groupedDigits(digits)} u`;
}
export function formatUnitsPlain(value: number | string): string {
  const raw = typeof value === 'number' ? String(value) : value;
  if (!integerString.test(raw)) return invalidResponse();
  const negative = raw.startsWith('-') && raw !== '-0';
  const digits = negative ? raw.slice(1) : raw;
  return `${signPrefix(negative)}${groupedDigits(digits)}`;
}
export function formatUnitsUnprefixed(value: number | string): string {
  const raw = typeof value === 'number' ? String(value) : value;
  if (!integerString.test(raw)) return invalidResponse();
  return raw.startsWith('-') && raw !== '-0' ? `−${groupedDigits(raw.slice(1))}` : groupedDigits(raw);
}
export function formatDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const month = months[Number(match[2]) - 1];
  if (month === undefined) return iso;
  return `${Number(match[3])} ${month} ${match[1]}`;
}
/** A canonical weight prepared for an editable entry field (`"12.500"` → `"12,500"`). */
export function kgInputValue(canonical: string): string {
  const parts = splitSignedDecimal(canonical, kgString);
  return `${parts.negative ? '−' : ''}${parts.whole},${parts.fraction}`;
}
/** A canonical price prepared for an editable entry field (`"1200.00"` → `"1.200"`). */
export function priceInputValue(canonical: string): string {
  const parts = splitSignedDecimal(canonical, moneyString);
  const whole = groupedDigits(parts.whole);
  const fraction = parts.fraction === '00' ? '' : `,${parts.fraction}`;
  return `${parts.negative ? '−' : ''}${whole}${fraction}`;
}

// Typed entry parsing: dot thousands and comma decimal, as the rest of the app.

export function parseWeightInput(text: string): ChatarraValidation<string> {
  const raw = String(text ?? '').replace(/\s/g, '');
  const match = /^(0|[1-9]\d{0,8}|[1-9]\d{0,2}(?:\.\d{3})+)(?:,(\d{1,3}))?$/.exec(raw);
  if (!match) return { valid: false, message: invalidWeightMessage };
  const whole = BigInt(match[1].replace(/\./g, ''));
  const fraction = (match[2] ?? '').padEnd(3, '0');
  const milli = whole * 1000n + BigInt(fraction);
  if (milli <= 0n || milli > 999_999_999_999n) return { valid: false, message: invalidWeightMessage };
  return { valid: true, value: `${whole.toString()}.${fraction}` };
}

export function parsePriceInput(text: string): ChatarraValidation<string> {
  const raw = String(text ?? '').replace(/\s/g, '');
  const match = /^(0|[1-9]\d{0,9}|[1-9]\d{0,2}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(raw);
  if (!match) return { valid: false, message: invalidPriceMessage };
  const whole = BigInt(match[1].replace(/\./g, ''));
  const fraction = (match[2] ?? '').padEnd(2, '0');
  const cents = whole * 100n + BigInt(fraction);
  if (cents <= 0n || cents > 999_999_999_999n) return { valid: false, message: invalidPriceMessage };
  return { valid: true, value: `${whole.toString()}.${fraction}` };
}

export function parseUnitsInput(text: string): ChatarraValidation<number> {
  const raw = String(text ?? '').replace(/\s/g, '');
  const match = /^(0|[1-9]\d*|[1-9]\d{0,2}(?:\.\d{3})+)$/.exec(raw);
  if (!match) return { valid: false, message: invalidUnitsMessage };
  const units = BigInt(raw.replace(/\./g, ''));
  if (units <= 0n || units > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { valid: false, message: invalidUnitsMessage };
  }
  return { valid: true, value: Number(units) };
}

function canonicalModelText(value: unknown): string | null {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')) return null;
  const model = value.trim().toUpperCase();
  return model === '' ? null : model;
}

/** Canonical used-battery model key: trimmed and upper-cased. */
export function canonicalUsedModel(value: unknown): string {
  const model = canonicalModelText(value);
  if (model === null) invalidInput('Modelo de usada inválido.');
  return model;
}

function decimalToCents(value: string): bigint {
  const [whole, fraction] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction);
}
function weightToMilli(value: string): bigint {
  const [whole, fraction] = value.split('.');
  return BigInt(whole) * 1000n + BigInt(fraction);
}
/** Half-up rounded amount cents of a positive kg × price, matching the server's numeric round. */
export function scrapAmountCents(kg: string, pricePerKg: string): bigint {
  const numerator = weightToMilli(kg) * decimalToCents(pricePerKg);
  const quotient = numerator / 1000n;
  const remainder = numerator % 1000n;
  return remainder >= 500n ? quotient + 1n : quotient;
}
export function usedAmountCents(units: number, pricePerUnit: string): bigint {
  return BigInt(units) * decimalToCents(pricePerUnit);
}
/** The draft seeds of «Vender todo lo disponible»: every positive balance, prices blank. */
export function availableScrapLines(source: BalancesPage | readonly ScrapBalance[]): readonly SellAllScrapLine[] {
  const rows = Array.isArray(source) ? source : (source as BalancesPage).scrap;
  return Object.freeze(rows.filter(row => weightToMilli(row.available.replace('-', '')) > 0n
    && !row.available.startsWith('-')).map(row => Object.freeze({
    material_id: row.material_id, material: row.material, kg: kgInputValue(row.available).replace('−', ''), price: '',
  })));
}
export function availableUsedLines(source: BalancesPage | readonly UsedBalance[]): readonly SellAllUsedLine[] {
  const rows = Array.isArray(source) ? source : (source as BalancesPage).used;
  return Object.freeze(rows.filter(row => /^[1-9]\d*$/.test(row.available)).map(row => Object.freeze({
    model: row.model, units: row.available, price: '',
  })));
}

export function validateSaleDraft(draft: SaleDraft, operationKey: string): SaleDraftValidation {
  const buyerProblem = typeof draft.buyer_id === 'number' && Number.isSafeInteger(draft.buyer_id)
    && draft.buyer_id >= 1 ? '' : buyerRequiredMessage;
  const operationKeyProblem = operationKeyShape.test(operationKey) ? '' : operationKeyMessage;
  let totalCents = 0n;
  const seenMaterials = new Set<number>();
  const scrap: ScrapLineCheck[] = draft.scrap.map(line => {
    const materialProblem = typeof line.material_id === 'number' && Number.isSafeInteger(line.material_id)
      && line.material_id >= 1 ? '' : materialRequiredMessage;
    const kg = parseWeightInput(line.kg);
    const price = parsePriceInput(line.price);
    const keyProblem = seenMaterials.has(line.material_id)
      ? 'Dos líneas de chatarra para el mismo material.' : '';
    if (typeof line.material_id === 'number') seenMaterials.add(line.material_id);
    const amountCents = kg.valid && price.valid ? scrapAmountCents(kg.value, price.value) : null;
    if (amountCents !== null) totalCents += amountCents;
    return Object.freeze({
      materialProblem, kgProblem: kg.valid ? '' : kg.message,
      priceProblem: price.valid ? '' : price.message, keyProblem, amountCents,
    });
  });
  const seenModels = new Set<string>();
  const used: UsedLineCheck[] = draft.used.map(line => {
    const model = canonicalModelText(line.model);
    const units = parseUnitsInput(line.units);
    const price = parsePriceInput(line.price);
    const keyProblem = model !== null && seenModels.has(model)
      ? 'Dos líneas de usadas para el mismo modelo.' : '';
    if (model !== null) seenModels.add(model);
    const amountCents = units.valid && price.valid ? usedAmountCents(units.value, price.value) : null;
    if (amountCents !== null) totalCents += amountCents;
    return Object.freeze({
      modelProblem: model === null ? modelRequiredMessage : '',
      unitsProblem: units.valid ? '' : units.message,
      priceProblem: price.valid ? '' : price.message, keyProblem, amountCents,
    });
  });
  const firstProblem = (): string => {
    if (buyerProblem !== '') return buyerProblem;
    if (operationKeyProblem !== '') return operationKeyProblem;
    if (draft.scrap.length + draft.used.length === 0) return noLinesMessage;
    if (draft.scrap.length > chatarraMaxLines || draft.used.length > chatarraMaxLines) {
      return `La venta admite hasta ${chatarraMaxLines} líneas de cada tipo.`;
    }
    for (const check of scrap) {
      const problem = check.materialProblem || check.kgProblem || check.priceProblem || check.keyProblem;
      if (problem !== '') return problem;
    }
    for (const check of used) {
      const problem = check.modelProblem || check.unitsProblem || check.priceProblem || check.keyProblem;
      if (problem !== '') return problem;
    }
    return '';
  };
  const message = firstProblem();
  const valid = message === '';
  let input: SaleInput | null = null;
  if (valid) {
    try {
      input = canonicalSaleInput({
        operation_key: operationKey, buyer_id: draft.buyer_id as number,
        ...(draft.scrap.length > 0 ? { scrap_lines: draft.scrap.map(line => ({
          material_id: line.material_id,
          kg: (parseWeightInput(line.kg) as { valid: true; value: string }).value,
          price_per_kg: (parsePriceInput(line.price) as { valid: true; value: string }).value,
        })) } : {}),
        ...(draft.used.length > 0 ? { used_lines: draft.used.map(line => ({
          model: canonicalModelText(line.model) as string,
          units: (parseUnitsInput(line.units) as { valid: true; value: number }).value,
          price_per_unit: (parsePriceInput(line.price) as { valid: true; value: string }).value,
        })) } : {}),
      });
    } catch { input = null; }
  }
  return Object.freeze({
    valid: valid && input !== null, buyerProblem, operationKeyProblem,
    scrap: Object.freeze(scrap), used: Object.freeze(used), totalCents,
    message: valid && input === null ? operationKeyMessage : message, input,
  });
}

export function canonicalSaleInput(input: SaleInput): SaleInput {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) invalidInput();
  if (!operationKeyShape.test(input.operation_key)) invalidInput(operationKeyMessage);
  if (!Number.isSafeInteger(input.buyer_id) || input.buyer_id < 1) invalidInput(buyerRequiredMessage);
  const scrapSource = input.scrap_lines ?? [];
  const usedSource = input.used_lines ?? [];
  if (!Array.isArray(scrapSource) || !Array.isArray(usedSource)) invalidInput();
  const scrapLines = scrapSource.map(line => {
    if (!Number.isSafeInteger(line.material_id) || line.material_id < 1) invalidInput(materialRequiredMessage);
    if (typeof line.kg !== 'string' || !unsignedKgString.test(line.kg)) invalidInput(invalidWeightMessage);
    const kg = parseWeightInput(kgInputValue(line.kg));
    if (!kg.valid) invalidInput(invalidWeightMessage);
    if (typeof line.price_per_kg !== 'string' || !unsignedMoneyString.test(line.price_per_kg)
      || line.price_per_kg === '0.00') invalidInput(invalidPriceMessage);
    return Object.freeze({ material_id: line.material_id, kg: line.kg, price_per_kg: line.price_per_kg });
  });
  const usedLines = usedSource.map(line => {
    const model = canonicalUsedModel(line.model);
    if (!Number.isSafeInteger(line.units) || line.units <= 0) invalidInput(invalidUnitsMessage);
    if (typeof line.price_per_unit !== 'string' || !unsignedMoneyString.test(line.price_per_unit)
      || line.price_per_unit === '0.00') invalidInput(invalidPriceMessage);
    return Object.freeze({ model, units: line.units, price_per_unit: line.price_per_unit });
  });
  if (scrapLines.length === 0 && usedLines.length === 0) invalidInput(noLinesMessage);
  if (scrapLines.length > chatarraMaxLines || usedLines.length > chatarraMaxLines) {
    invalidInput(`La venta admite hasta ${chatarraMaxLines} líneas de cada tipo.`);
  }
  const seenMaterials = new Set<number>();
  for (const line of scrapLines) {
    if (seenMaterials.has(line.material_id)) invalidInput('Dos líneas de chatarra para el mismo material.');
    seenMaterials.add(line.material_id);
  }
  const seenModels = new Set<string>();
  for (const line of usedLines) {
    if (seenModels.has(line.model)) invalidInput('Dos líneas de usadas para el mismo modelo.');
    seenModels.add(line.model);
  }
  scrapLines.sort((left, right) => left.material_id - right.material_id);
  usedLines.sort((left, right) => left.model.localeCompare(right.model));
  return Object.freeze({
    operation_key: input.operation_key, buyer_id: input.buyer_id,
    ...(scrapLines.length > 0 ? { scrap_lines: Object.freeze(scrapLines) } : {}),
    ...(usedLines.length > 0 ? { used_lines: Object.freeze(usedLines) } : {}),
  });
}

export function validateCorrectionMotive(text: string): ChatarraValidation<string> {
  if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) {
    return { valid: false, message: motiveRequiredMessage };
  }
  const motive = text.trim();
  if (motive === '') return { valid: false, message: motiveRequiredMessage };
  if ([...motive].length > chatarraMaxMotive) return { valid: false, message: motiveTooLongMessage };
  return { valid: true, value: motive };
}

export function canonicalCorrectionInput(input: CorrectionInput): CorrectionInput {
  if (input === null || typeof input !== 'object') invalidInput();
  if (!operationKeyShape.test(input.operation_key)) invalidInput(operationKeyMessage);
  const motive = validateCorrectionMotive(input.motive);
  if (!motive.valid) invalidInput(motive.message);
  return Object.freeze({ operation_key: input.operation_key, motive: motive.value });
}

function buyerCharacters(value: string): number { return [...value].length; }
export function validateBuyerDraft(input: BuyerDraft): ChatarraValidation<{ name: string; contact: string }> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, message: buyerDraftMessage };
  }
  if (typeof input.name !== 'string' || !input.name.isWellFormed() || input.name.includes('\0')) {
    return { valid: false, message: buyerNameRequiredMessage };
  }
  const name = input.name.trim();
  if (name === '') return { valid: false, message: buyerNameRequiredMessage };
  if (buyerCharacters(name) > chatarraBuyerNameMax) {
    return { valid: false, message: buyerNameTooLongMessage };
  }
  const contactInput = input.contact ?? '';
  if (typeof contactInput !== 'string' || !contactInput.isWellFormed() || contactInput.includes('\0')) {
    return { valid: false, message: buyerDraftMessage };
  }
  const contact = contactInput.trim();
  if (buyerCharacters(contact) > chatarraBuyerContactMax) {
    return { valid: false, message: buyerContactTooLongMessage };
  }
  return { valid: true, value: { name, contact } };
}
export function canonicalBuyerDraft(input: BuyerDraft): { name: string; contact: string } {
  const check = validateBuyerDraft(input);
  if (!check.valid) invalidInput(check.message);
  return Object.freeze({ name: check.value.name, contact: check.value.contact });
}

export function validChatarraSearch(value: unknown): value is string {
  return typeof value === 'string' && value.isWellFormed() && !value.includes('\0')
    && [...value].length <= chatarraMaxSearch;
}
export function validChatarraListQuery(query: ChatarraListQuery): boolean {
  if (query === null || typeof query !== 'object') return false;
  if (query.search !== undefined && !validChatarraSearch(query.search)) return false;
  return Number.isInteger(query.page) && query.page >= 1 && query.page <= 1_000_000
    && Number.isInteger(query.page_size) && chatarraPageSizes.includes(query.page_size);
}
export function validChatarraSalesQuery(query: ChatarraSalesQuery): boolean {
  if (query === null || typeof query !== 'object') return false;
  return Number.isInteger(query.page) && query.page >= 1 && query.page <= 1_000_000
    && Number.isInteger(query.page_size) && chatarraPageSizes.includes(query.page_size);
}
export function validChatarraBuyerQuery(query: ChatarraBuyersQuery): boolean {
  return validChatarraListQuery(query as ChatarraListQuery);
}
export function validChatarraID(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function listPath(base: string, query: ChatarraListQuery): string {
  if (!validChatarraListQuery(query)) invalidInput();
  const params = new URLSearchParams();
  if (query.search !== undefined && query.search !== '') params.set('search', query.search);
  params.set('page', String(query.page));
  params.set('page_size', String(query.page_size));
  return `${base}?${params.toString()}`;
}
export function chatarraBalancesPath(query: ChatarraListQuery): string {
  return listPath('/api/chatarra/balances', query);
}
export function chatarraIngresosPath(query: ChatarraListQuery): string {
  return listPath('/api/chatarra/ingresos', query);
}
export function chatarraSalesPath(query: ChatarraSalesQuery): string {
  if (!validChatarraSalesQuery(query)) invalidInput();
  return `/api/chatarra/sales?page=${query.page}&page_size=${query.page_size}`;
}
export function chatarraSalePath(id: number): string {
  if (!validChatarraID(id)) invalidInput();
  return `/api/chatarra/sales/${id}`;
}
/** The printable paper of one sale or counter-document. */
export function chatarraPaperPath(id: number): string {
  if (!validChatarraID(id)) invalidInput();
  return `/api/chatarra/sales/${id}/paper`;
}
/** The paper's download file name, derived from the CH number the database allocated. */
export function chatarraPaperFileName(number: string): string {
  if (typeof number !== 'string' || !documentNumberShape.test(number)) {
    invalidInput('Documento fuera de la serie CH.');
  }
  return `venta-chatarra-${number}.pdf`;
}
export function chatarraCorrectionPath(id: number): string {
  if (!validChatarraID(id)) invalidInput();
  return `/api/chatarra/sales/${id}/corrections`;
}
export function chatarraBuyersPath(query: ChatarraBuyersQuery): string {
  return listPath('/api/chatarra/buyers', query as ChatarraListQuery);
}
export function chatarraBuyerPath(id: number): string {
  if (!validChatarraID(id)) invalidInput();
  return `/api/chatarra/buyers/${id}`;
}

export function newChatarraOperationKey(prefix = 'chatarra'): string {
  const random = new Uint8Array(12);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(random);
  } else {
    for (let index = 0; index < random.length; index += 1) random[index] = Math.floor(Math.random() * 256);
  }
  const hex = [...random].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${Date.now().toString(36)}-${hex}`;
}

export function parseChatarraError(raw: string, status: number): ErrorEnvelope {
  const admitted: ReadonlyMap<number, readonly ChatarraErrorCode[]> = new Map([
    [400, ['invalid_request']],
    [401, ['unauthenticated']],
    [403, ['forbidden']],
    [404, ['not_found']],
    [405, ['method_not_allowed']],
    [409, ['conflict', 'insufficient_stock', 'retry_conflict', 'already_corrected']],
    [503, ['service_unavailable']],
  ]);
  const allowed = admitted.get(status);
  if (!allowed) return invalidResponse();
  const decoded = decodeRaw(raw);
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)
    || decoded instanceof LosslessNumber) return invalidResponse();
  const record = decoded as Record<string, unknown>;
  const code = record.error;
  if (typeof code !== 'string' || !allowed.includes(code as ChatarraErrorCode)) return invalidResponse();
  if (code === 'insufficient_stock') {
    const envelope = shape(decoded, ['error'], ['material_id', 'model']);
    const materialId = Object.hasOwn(envelope, 'material_id') ? wireInteger(envelope.material_id, 1) : null;
    const model = Object.hasOwn(envelope, 'model') ? canonicalModelText(wireNonEmpty(envelope.model)) : null;
    if (Object.hasOwn(envelope, 'model') && model === null) return invalidResponse();
    return Object.freeze({ code: 'insufficient_stock', materialId, model });
  }
  shape(decoded, ['error']);
  return Object.freeze({ code: code as ChatarraErrorCode, materialId: null, model: null });
}

export function parseBalancesPage(raw: string): BalancesPage {
  const record = shape(decodeRaw(raw), ['scrap', 'used', 'page', 'page_size', 'total_used']);
  const page = wirePage(record.page);
  const pageSize = wirePageSize(record.page_size);
  const totalUsed = wireInteger(record.total_used, 0);
  const scrap = wireArray(record.scrap).map(value => {
    const row = shape(value, ['material_id', 'material', 'delivered', 'sold', 'available']);
    return Object.freeze({
      material_id: wireInteger(row.material_id, 1), material: wireNonEmpty(row.material),
      delivered: wireUnsignedKg(row.delivered), sold: wireKg(row.sold), available: wireKg(row.available),
    });
  });
  const used = wireArray(record.used).map(value => {
    const row = shape(value, ['model', 'delivered', 'factory_returns', 'loans_returned', 'loans_given',
      'sold', 'available']);
    return Object.freeze({
      model: wireNonEmpty(row.model),
      delivered: wireIntegerText(row.delivered), factory_returns: wireIntegerText(row.factory_returns),
      loans_returned: wireIntegerText(row.loans_returned), loans_given: wireIntegerText(row.loans_given),
      sold: wireIntegerText(row.sold), available: wireIntegerText(row.available),
    });
  });
  if (used.length > pageSize || (used.length > 0 && (page - 1) * pageSize + used.length > totalUsed)
    || (page === 1 && totalUsed > 0 && used.length === 0)) {
    return invalidResponse();
  }
  return Object.freeze({ scrap: Object.freeze(scrap), used: Object.freeze(used), page, page_size: pageSize, total_used: totalUsed });
}

export function parseIngresosPage(raw: string): IngresosPage {
  const record = shape(decodeRaw(raw), ['page', 'page_size', 'total_ingresos', 'ingresos']);
  const page = wirePage(record.page);
  const pageSize = wirePageSize(record.page_size);
  const total = wireInteger(record.total_ingresos, 0);
  const ingresos = wireArray(record.ingresos).map(value => {
    const row = shape(value, ['closing_id', 'branch_location_id', 'branch_name', 'cut_at', 'closed_at', 'scrap', 'used']);
    const scrap = wireArray(row.scrap).map(line => {
      const entry = shape(line, ['material_id', 'material', 'kg']);
      return Object.freeze({ material_id: wireInteger(entry.material_id, 1),
        material: wireNonEmpty(entry.material), kg: wireUnsignedKg(entry.kg) });
    });
    const used = wireArray(row.used).map(line => {
      const entry = shape(line, ['model', 'units']);
      return Object.freeze({ model: wireNonEmpty(entry.model), units: wireInteger(entry.units, 1) });
    });
    return Object.freeze({
      closing_id: wireInteger(row.closing_id, 1), branch_location_id: wireInteger(row.branch_location_id, 1),
      branch_name: wireNonEmpty(row.branch_name), cut_at: wireNonEmpty(row.cut_at),
      closed_at: wireNonEmpty(row.closed_at), scrap: Object.freeze(scrap), used: Object.freeze(used),
    });
  });
  if (ingresos.length > pageSize || (ingresos.length > 0 && (page - 1) * pageSize + ingresos.length > total)) {
    return invalidResponse();
  }
  return Object.freeze({ page, page_size: pageSize, total_ingresos: total, ingresos: Object.freeze(ingresos) });
}

function parseSaleSummary(value: unknown): SaleSummary {
  const row = shape(value, ['id', 'number', 'buyer_id', 'buyer_name', 'issued_at', 'total',
    'reverses_sale_id', 'corrected_by']);
  const number = wireNonEmpty(row.number);
  if (!documentNumberShape.test(number)) return invalidResponse();
  return Object.freeze({
    id: wireInteger(row.id, 1), number, buyer_id: wireInteger(row.buyer_id, 1),
    buyer_name: wireNonEmpty(row.buyer_name), issued_at: wireNonEmpty(row.issued_at),
    total: wireMoney(row.total), reverses_sale_id: wireNullableInteger(row.reverses_sale_id, 1),
    corrected_by: wireNullableInteger(row.corrected_by, 1),
  });
}

export function parseSalesPage(raw: string): SalesPage {
  const record = shape(decodeRaw(raw), ['page', 'page_size', 'total_sales', 'sales']);
  const page = wirePage(record.page);
  const pageSize = wirePageSize(record.page_size);
  const total = wireInteger(record.total_sales, 0);
  const sales = wireArray(record.sales).map(parseSaleSummary);
  if (sales.length > pageSize || (sales.length > 0 && (page - 1) * pageSize + sales.length > total)) {
    return invalidResponse();
  }
  return Object.freeze({ page, page_size: pageSize, total_sales: total, sales: Object.freeze(sales) });
}

export function parseSaleDocument(raw: string): SaleDocument {
  const record = shape(decodeRaw(raw), ['id', 'number', 'buyer_id', 'buyer_name', 'issued_at',
    'issued_by_account_id', 'total', 'reverses_sale_id', 'corrected_by', 'motive', 'scrap_lines', 'used_lines']);
  const number = wireNonEmpty(record.number);
  if (!documentNumberShape.test(number)) return invalidResponse();
  const scrap = wireArray(record.scrap_lines).map(value => {
    const line = shape(value, ['material_id', 'material', 'kg', 'price_per_kg', 'amount']);
    return Object.freeze({
      material_id: wireInteger(line.material_id, 1), material: wireNonEmpty(line.material),
      kg: wireKg(line.kg), price_per_kg: wireUnsignedMoney(line.price_per_kg), amount: wireMoney(line.amount),
    });
  });
  const used = wireArray(record.used_lines).map(value => {
    const line = shape(value, ['model', 'units', 'price_per_unit', 'amount']);
    return Object.freeze({
      model: canonicalModelText(wireNonEmpty(line.model)) ?? invalidResponse(),
      units: wireInteger(line.units, -Number.MAX_SAFE_INTEGER),
      price_per_unit: wireUnsignedMoney(line.price_per_unit), amount: wireMoney(line.amount),
    });
  });
  if (new Set(scrap.map(line => line.material_id)).size !== scrap.length) return invalidResponse();
  if (new Set(used.map(line => line.model)).size !== used.length) return invalidResponse();
  return Object.freeze({
    id: wireInteger(record.id, 1), number, buyer_id: wireInteger(record.buyer_id, 1),
    buyer_name: wireNonEmpty(record.buyer_name), issued_at: wireNonEmpty(record.issued_at),
    issued_by_account_id: wireInteger(record.issued_by_account_id, 1), total: wireMoney(record.total),
    reverses_sale_id: wireNullableInteger(record.reverses_sale_id, 1),
    corrected_by: wireNullableInteger(record.corrected_by, 1), motive: wireText(record.motive),
    scrap_lines: Object.freeze(scrap), used_lines: Object.freeze(used),
  });
}

export function parseBuyerRecord(raw: string): Buyer {
  const record = shape(decodeRaw(raw), ['id', 'name', 'contact']);
  const name = wireNonEmpty(record.name);
  const contact = wireText(record.contact);
  if ([...name].length > chatarraBuyerNameMax || [...contact].length > chatarraBuyerContactMax) {
    return invalidResponse();
  }
  return Object.freeze({ id: wireInteger(record.id, 1), name, contact });
}

export function parseBuyersPage(raw: string): BuyersPage {
  const record = shape(decodeRaw(raw), ['buyers', 'page', 'page_size', 'total_buyers']);
  const page = wirePage(record.page);
  const pageSize = wirePageSize(record.page_size);
  const total = wireInteger(record.total_buyers, 0);
  const buyers = wireArray(record.buyers).map(parseBuyerRecordValue);
  if (buyers.length > pageSize || (buyers.length > 0 && (page - 1) * pageSize + buyers.length > total)) {
    return invalidResponse();
  }
  return Object.freeze({ buyers: Object.freeze(buyers), page, page_size: pageSize, total_buyers: total });
}
function parseBuyerRecordValue(value: unknown): Buyer {
  const record = shape(value, ['id', 'name', 'contact']);
  const name = wireNonEmpty(record.name);
  const contact = wireText(record.contact);
  return Object.freeze({ id: wireInteger(record.id, 1), name, contact });
}

// Movements: both histories share one table and one ficha.

export function ingestMovements(ingresos: readonly Ingreso[], sales: readonly SaleSummary[],
  details: ReadonlyMap<number, SaleDocument>): readonly ChatarraMovement[] {
  const movements: (ChatarraMovement & { readonly order: number })[] = [];
  for (const ingreso of ingresos) {
    movements.push({ kind: 'ingreso', key: `ingreso-${ingreso.closing_id}`,
      sortAt: ingreso.closed_at, ingreso, order: ingreso.closing_id });
  }
  for (const sale of sales) {
    movements.push({
      kind: sale.reverses_sale_id === null ? 'venta' : 'contradoc', key: `sale-${sale.id}`,
      sortAt: sale.issued_at, sale, document: details.get(sale.id), order: sale.id,
    });
  }
  movements.sort((left, right) => {
    const time = Date.parse(right.sortAt) - Date.parse(left.sortAt);
    if (Number.isFinite(time) && time !== 0) return time;
    return left.order - right.order;
  });
  return Object.freeze(movements.map(entry => {
    if (entry.kind === 'ingreso') {
      return Object.freeze({ kind: 'ingreso', key: entry.key, sortAt: entry.sortAt, ingreso: entry.ingreso });
    }
    return Object.freeze({ kind: entry.kind, key: entry.key, sortAt: entry.sortAt,
      sale: entry.sale, document: entry.document });
  }));
}

function searchableText(entry: ChatarraMovement): string {
  if (entry.kind === 'ingreso') {
    const parts = ['ingreso', `#${entry.ingreso.closing_id}`, entry.ingreso.branch_name,
      formatDate(entry.ingreso.closed_at),
      ...entry.ingreso.scrap.map(line => line.material),
      ...entry.ingreso.used.map(line => line.model)];
    return parts.join(' ').toLowerCase();
  }
  const parts = [entry.kind === 'venta' ? 'venta' : 'contradocumento', entry.sale.number,
    entry.sale.buyer_name, formatDate(entry.sale.issued_at), entry.document?.motive ?? ''];
  for (const line of entry.document?.scrap_lines ?? []) parts.push(line.material);
  for (const line of entry.document?.used_lines ?? []) parts.push(line.model);
  return parts.join(' ').toLowerCase();
}

export function movementMatchesTab(entry: ChatarraMovement, tab: ChatarraTab): boolean {
  if (entry.kind === 'ingreso') {
    return tab === 'scrap' ? entry.ingreso.scrap.length > 0 : entry.ingreso.used.length > 0;
  }
  if (entry.document === undefined) return true;
  return tab === 'scrap'
    ? entry.document.scrap_lines.length > 0
    : entry.document.used_lines.length > 0;
}

export function filterMovementsForTab(movements: readonly ChatarraMovement[], tab: ChatarraTab,
  search: string): readonly ChatarraMovement[] {
  const query = search.trim().toLowerCase();
  return Object.freeze(movements.filter(entry => movementMatchesTab(entry, tab)
    && (query === '' || searchableText(entry).includes(query))));
}

export function pageMovements(movements: readonly ChatarraMovement[], page: number, pageSize: number): MovementPage {
  const total = movements.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, Number.isFinite(page) ? Math.trunc(page) : 1), pages);
  const start = (current - 1) * pageSize;
  const items = movements.slice(start, start + pageSize);
  return Object.freeze({
    items: Object.freeze(items), total, page: current, pageSize, pages,
    first: total === 0 ? 0 : start + 1, last: total === 0 ? 0 : start + items.length,
  });
}

export function ingresoScrapTotal(ingreso: Ingreso): string {
  let milli = 0n;
  for (const line of ingreso.scrap) {
    const match = /^(?:0|[1-9]\d{0,8})\.\d{3}$/.test(line.kg);
    if (!match) return '+0,000 kg';
    const [whole, fraction] = line.kg.split('.');
    milli += BigInt(whole) * 1000n + BigInt(fraction);
  }
  const whole = milli / 1000n;
  const fraction = (milli % 1000n).toString().padStart(3, '0');
  return `+${groupedDigits(whole.toString())},${fraction} kg`;
}
export function ingresoUsedTotal(ingreso: Ingreso): string {
  const units = ingreso.used.reduce((sum, line) => sum + BigInt(line.units), 0n);
  return `+${groupedDigits(units.toString())} u`;
}

function absoluteDecimal(value: string): string {
  return value.startsWith('-') ? value.slice(1) : value;
}

export function restoreSummary(document: SaleDocument): string {
  const scrap = document.scrap_lines.map(line =>
    `${formatKgPlain(absoluteDecimal(line.kg)).replace(/^−/, '')} kg de ${line.material}`);
  const used = document.used_lines.map(line => {
    const units = BigInt(line.units < 0 ? -line.units : line.units);
    return `${groupedDigits(units.toString())} ${units === 1n ? 'unidad' : 'unidades'} ${line.model}`;
  });
  const join = (items: readonly string[]): string => items.length === 1 ? items[0]
    : items.length === 2 ? `${items[0]} y ${items[1]}`
      : `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
  const parts: string[] = [];
  if (scrap.length > 0) parts.push(`${join(scrap)} al saldo del almacén`);
  if (used.length > 0) parts.push(`${join(used)} al saldo real de usadas`);
  if (parts.length === 0) return 'No hay líneas que restaurar.';
  return `Restaura ${parts.join(' y ')}.`;
}

/** The negative preview of the unique counterdocument, derived from the persisted original. */
export function correctionPreview(document: SaleDocument): {
  readonly lines: readonly { readonly label: string; readonly detail: string; readonly amountText: string }[];
  readonly totalText: string;
  readonly restoreText: string;
} {
  const lines: { label: string; detail: string; amountText: string }[] = [];
  for (const line of document.scrap_lines) {
    const kg = absoluteDecimal(line.kg);
    const cents = signedMoneyCents(line.amount);
    lines.push({
      label: line.material,
      detail: `−${formatKg(kg)} × ${formatMoney(line.price_per_kg)}`,
      amountText: formatMoneyCents(-cents),
    });
  }
  for (const line of document.used_lines) {
    const units = line.units < 0 ? -line.units : line.units;
    const cents = signedMoneyCents(line.amount);
    lines.push({
      label: line.model,
      detail: `−${formatUnits(units)} × ${formatMoney(line.price_per_unit)}`,
      amountText: formatMoneyCents(-cents),
    });
  }
  return Object.freeze({
    lines: Object.freeze(lines), totalText: formatMoneyCents(-signedMoneyCents(document.total)),
    restoreText: restoreSummary(document),
  });
}

/** The negative amount formatting helper the correction line uses in its detail cell. */
export function negativeLineAmount(amount: string): string {
  return formatMoneyCents(-signedMoneyCents(amount));
}

/** The exact client-side mirror of one used model balance total for the summary figure. */
export function usedBalanceTotal(rows: readonly UsedBalance[]): bigint {
  return rows.reduce((sum, row) => sum + BigInt(row.available), 0n);
}

/** How many pages of a 50-row read remain after the rows already loaded. */
export function hasMorePages(loaded: number, total: number): boolean {
  return loaded < total;
}

/** The candidate line totals from a validated draft, for the preview cells. */
export function draftPreviewTotal(check: SaleDraftValidation): string {
  return formatMoneyCents(check.totalCents);
}
export function draftPreviewAmount(amount: bigint | null): string {
  return amount === null ? '' : formatMoneyCents(amount);
}
