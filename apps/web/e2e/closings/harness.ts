import type { APIResponse, Locator, Page, Response } from '@playwright/test';
import { seedBranchFunds } from '../fixtures/branch-funds';
import { branchB, expect, test, usedStock, warehouseRole, type Session } from '../warranty/harness';

/**
 * El arnés de las rendiciones (S2, T6): las dos pantallas del cierre —la del Almacén, `#/rendiciones`,
 * y la de la sucursal, `#/rendicion`—, el documento que el servidor publica de cada una y el acto del
 * operador tal como lo hace: elige la sucursal, cuenta, carga la caja, propone, decide y corrige.
 *
 * Reusa el arnés de la vertical de garantías tal cual —las sesiones que abrió el proyecto `sesiones`,
 * el fixture `api` que dispone una sesión por rol, el `test` y el `expect` de Playwright— y le agrega
 * sólo lo que la rendición tiene de propio: las lecturas del contrato que el servidor ya publica
 * (`apps/api/docs/closings.md`: la historia de una sucursal, el documento, la corrección y su
 * decisión), la configuración de la comisión y el arreglo de lo que cada flujo no ejercita.
 *
 * **Una rendición abierta congela su sucursal** (`branch_closure_blocker`): mientras el documento no
 * esté `closed` la sucursal no vende, no carga gastos ni recibe stock ni concilia. Por eso todo cierre
 * que una prueba abre, propone y decide vive sobre la **Sucursal B**, y toda prueba lo deja cerrado
 * antes de terminar: el gancho `freeBranch()` cierra por el contrato lo que una prueba haya dejado
 * abierto, de modo que una falla no deje a la sucursal congelada para las demás suites (S4).
 *
 * **Por qué la B.** Una rendición se abre con una línea de planilla por variante que la sucursal tiene
 * con existencia, y esa planilla se leía cortada en `MaxCountLines` (190) líneas: la lectura respondía
 * `503 service_unavailable` y la sucursal no podía rendir cuentas nunca. El tope sobrevivió al
 * catálogo que lo justificaba —la migración `028_catalog_operational_authority.sql` soltó la cota de
 * 190 variantes de `catalog_variants`— y ya no existe: la planilla no tiene tope propio y la limita el
 * catálogo (S1, S2), y el cliente lee publicada la planilla entera que el servidor escribe. La
 * Sucursal B es la que el tope dejaba sin rendir —la medición del feature dio 235 variantes con
 * existencia, 184 baterías y el resto de las corridas de transferencias, y la base local de hoy pasa de
 * trescientas—, así que es donde esta suite rinde: una sucursal grande es exactamente el caso que el
 * tope rompía, y por eso correr el cierre acá es la prueba de que el defecto está muerto de punta a
 * punta. La Sucursal A (187 variantes, tres líneas de margen sobre el viejo tope) ya no hace falta para
 * nada.
 *
 * Nada de acá importa los módulos de la aplicación: la prueba no puede pasar por coincidir con el
 * código que revisa. Cada arreglo previo va por la API pública de la misma sesión (S3) y lleva el
 * sello de la corrida, porque la base es una sola y los demás grupos corren contra ella al mismo
 * tiempo. La única excepción es la siembra de los dos fondos de una sucursal
 * (`../fixtures/branch-funds`): el producto retiró esa carga, así que el fixture escribe por SQL las
 * mismas filas auditadas que el acto escribía.
 */

export { branchB, expect, origin, test, warehouseRole } from '../warranty/harness';
export type { Session } from '../warranty/harness';
export { arrangeBatterySale } from '../warranty/harness';
export { branchBSession, warehouseSessionState } from '../warranty/sessions';

/**
 * La sucursal de toda rendición de esta suite: la que el tope de la planilla dejaba sin rendir y por eso
 * la que prueba que la planilla ya se lee entera (ver arriba).
 */
export const knownBranchId = 3;
export const knownBranchName = 'Sucursal B';

/**
 * La tasa que esta suite deja configurada en la sucursal cuando el Almacén no fijó ninguna. Sin tasa el
 * servidor rechaza la propuesta (`409 commission_rate_missing`) y la pantalla ni siquiera habilita el
 * botón, así que el arreglo la fija por el contrato, con la ruta que el panel del Almacén usa, y una
 * tasa que ya exista se respeta: la prueba afirma la que el documento congela, no una impuesta por ella.
 */
export const knownCommissionRate = '10.00';

// ---------------------------------------------------------------------------------
// Dinero: el contrato publica texto decimal canónico y la pantalla lo escribe como lo lee
// ---------------------------------------------------------------------------------

/** Los centavos de un monto del contrato (`"85.00"`, `"-85.00"`): la aritmética se hace con enteros. */
export function centsOf(wire: string): number {
  const match = /^(-?)(0|[1-9]\d*)\.(\d{2})$/.exec(wire);
  if (match === null) throw new Error(`el contrato publicó un monto fuera de su forma: ${wire}`);
  const magnitude = Number(match[2]) * 100 + Number(match[3]);
  return match[1] === '-' ? -magnitude : magnitude;
}

function grouped(whole: number): string {
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** El monto como la pantalla lo imprime: `Bs 1.234,56`. */
export function moneyText(cents: number): string {
  const magnitude = Math.abs(cents);
  return `Bs ${grouped(Math.floor(magnitude / 100))},${String(magnitude % 100).padStart(2, '0')}`;
}

/** El monto con su signo, como la pantalla firma una diferencia: `− Bs 85,00`, `+ Bs 12,50`. */
export function signedMoneyText(cents: number): string {
  if (cents === 0) return moneyText(0);
  return `${cents < 0 ? '−' : '+'} ${moneyText(cents)}`;
}

/** El monto como el operador lo escribe en un campo: `1.234,56`, sin moneda. */
export function typedMoney(cents: number): string {
  return `${grouped(Math.floor(cents / 100))},${String(cents % 100).padStart(2, '0')}`;
}

/** El monto como lo publica el contrato: `1234.56`, canónico y sin signo. */
export function wire(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new Error(`monto fuera de rango: ${cents}`);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------------
// Datos únicos: dos corridas nunca chocan en una observación, un motivo ni un modelo
// ---------------------------------------------------------------------------------

let sequence = 0;

/** Un sello en mayúsculas y dígitos, que es lo que el contrato admite en un modelo de usada. */
export function stamp(): string {
  sequence += 1;
  return `${Date.now().toString(36)}${sequence}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
}

/** Un texto propio de esta corrida: la observación, el motivo o el modelo que la prueba afirma. */
export function uniqueText(prefix: string): string {
  return `${prefix} ${stamp()}`;
}

// ---------------------------------------------------------------------------------
// El contrato: el documento de la rendición y las lecturas con las que se contrasta
// ---------------------------------------------------------------------------------

export type ClosingStatus = 'open' | 'proposed' | 'rejected' | 'closed';

export interface ClosingCountLine {
  readonly variant_id: number;
  readonly catalog_entry_id: number;
  readonly expected_quantity: number;
  readonly counted_quantity: number | null;
  readonly held_in_case_quantity: number;
  readonly brand?: string;
  readonly model?: string;
  readonly capacity_ah?: string;
  readonly polarity?: string;
  readonly name?: string;
  readonly detail?: string;
}

export interface ClosingMaterialLine {
  readonly kind: 'used' | 'scrap';
  readonly model: string | null;
  readonly material_id: number | null;
  readonly material: string | null;
  readonly unit: 'unit' | 'kg';
  readonly expected_quantity: string;
  readonly counted_quantity: string | null;
  readonly difference: string | null;
  readonly delivered_quantity: string | null;
}

export interface ClosingOffer {
  readonly period_start: string;
  readonly cut_at: string;
  readonly sales_total: string;
  readonly commission_rate_percent: string;
  readonly commission_amount: string;
  readonly cash_sales: string;
  readonly cash_expenses: string;
  readonly counted_cash: string;
  readonly closing_cash: string;
  readonly observation: string;
}

export interface ClosingRound {
  readonly id: number;
  readonly round: number;
  readonly offer: ClosingOffer;
  readonly decision: '' | 'accepted' | 'rejected';
  readonly decision_reason: string;
}

export interface ClosingExpense {
  readonly id: number;
  readonly kind: 'gasto' | 'correccion';
  readonly amount: string;
  readonly description: string;
  readonly corrects_id: number | null;
  readonly category_id: number | null;
  readonly category_label: string | null;
}

/**
 * Una línea de la planilla de materiales contada o corregida: la forma que el documento ya usa para
 * contarla —el tipo, la única clave que ese tipo nombra y la cantidad en la unidad de la línea—, y la
 * quinta clave del payload de una corrección (S2, S8).
 */
export type ClosingMaterialQuantity =
  | { readonly kind: 'used'; readonly model: string; readonly counted_quantity: string }
  | { readonly kind: 'scrap'; readonly material_id: number; readonly counted_quantity: string };

/**
 * El delta de un efecto de corrección. Una corrección mueve exactamente una unidad: la de stock es su
 * variante y su entero de unidades, la del dinero su monto, y la de materiales el tipo de la línea, su
 * clave y su cantidad en la unidad de la línea, con los otros dos en `null` (S3).
 */
export interface ClosingCorrectionEffect {
  readonly kind: 'stock' | 'counted_cash' | 'commission' | 'fund' | 'materials';
  readonly variant_id: number | null;
  readonly quantity_delta: number | null;
  readonly amount_delta: string | null;
  readonly material_kind: 'used' | 'scrap' | null;
  readonly model: string | null;
  readonly material_id: number | null;
  readonly material_quantity_delta: string | null;
}

export interface ClosingCorrection {
  readonly id: number;
  readonly closing_id: number;
  readonly status: 'proposed' | 'accepted';
  readonly reason: string;
  readonly payload: {
    readonly counted_quantities?: readonly { readonly variant_id: number; readonly counted_quantity: number }[];
    readonly material_quantities?: readonly ClosingMaterialQuantity[];
    readonly counted_cash?: string;
    readonly commission_amount?: string;
    readonly closing_cash?: string;
  };
  readonly effects: readonly ClosingCorrectionEffect[];
}

/** Las siete claves del sobre del fondo de compras, tal como el documento las publica. */
export interface ClosingPurchaseFund {
  readonly opening: string;
  readonly purchases_cash: string;
  readonly expected: string;
  readonly counted: string | null;
  readonly difference: string | null;
  readonly cash: string | null;
}

/** El documento que publica cada ruta del cierre, ya tipado: la prueba lee de acá lo que afirma. */
export interface ClosingDocument {
  readonly id: number;
  readonly branch_location_id: number;
  readonly branch_name: string;
  readonly status: ClosingStatus;
  readonly period_start: string;
  readonly cut_at: string;
  readonly closed_at: string | null;
  readonly commission_rate_percent: string | null;
  readonly opening_cash: string;
  readonly cash_sales: string;
  readonly cash_expenses: string;
  readonly cash_effective: string;
  readonly expected_cash: string;
  readonly counted_cash: string | null;
  readonly cash_difference: string | null;
  readonly contributed_cash: string;
  readonly closing_cash: string | null;
  readonly taken_cash: string | null;
  readonly sales_total: string;
  readonly commission_base: string | null;
  readonly commission_amount: string;
  readonly card_total: string;
  readonly transfer_total: string;
  readonly qr_total: string;
  readonly observation: string;
  readonly count_lines: readonly ClosingCountLine[];
  readonly material_lines: readonly ClosingMaterialLine[];
  readonly rounds: readonly ClosingRound[];
  readonly expenses: readonly ClosingExpense[];
  readonly corrections: readonly ClosingCorrection[];
  readonly purchase_fund: ClosingPurchaseFund | null;
}

interface RawDocument extends Omit<ClosingDocument, 'purchase_fund'> {
  readonly purchase_fund_opening?: string;
  readonly purchases_cash?: string;
  readonly purchase_fund_expected?: string;
  readonly purchase_fund_counted?: string | null;
  readonly purchase_fund_difference?: string | null;
  readonly purchase_fund_cash?: string | null;
}

function withFund(raw: RawDocument): ClosingDocument {
  const fund = raw.purchase_fund_opening === undefined ? null : Object.freeze({
    opening: raw.purchase_fund_opening,
    purchases_cash: raw.purchases_cash ?? '0.00',
    expected: raw.purchase_fund_expected ?? '0.00',
    counted: raw.purchase_fund_counted ?? null,
    difference: raw.purchase_fund_difference ?? null,
    cash: raw.purchase_fund_cash ?? null,
  });
  return { ...raw, purchase_fund: fund };
}

async function json<T>(reply: APIResponse, where: string): Promise<T> {
  try {
    return (await reply.json()) as T;
  } catch {
    throw new Error(`${where}: la respuesta no es JSON`);
  }
}

async function read<T>(session: Session, path: string): Promise<T> {
  const reply = await session.request.get(path);
  if (reply.status() !== 200) {
    throw new Error(`GET ${path} respondió ${reply.status()}: ${await reply.text()}`);
  }
  return json<T>(reply, `GET ${path}`);
}

async function send<T>(session: Session, method: 'post', path: string, body: unknown,
  expected: number): Promise<T> {
  const reply = await session.request[method](path, {
    headers: { 'X-CSRF-Token': session.csrf }, data: body,
  });
  if (reply.status() !== expected) {
    throw new Error(`${method.toUpperCase()} ${path} respondió ${reply.status()} en vez de ${expected}: ${await reply.text()}`);
  }
  if (expected === 204) return undefined as T;
  return json<T>(reply, `${method.toUpperCase()} ${path}`);
}

/**
 * Una escritura sin cuerpo: la propuesta no admite ninguno —un cuerpo, aunque sea `null`, es
 * `400 invalid_request`— así que la petición viaja con su testigo y nada más.
 */
async function sendEmpty<T>(session: Session, path: string, expected: number): Promise<T> {
  const reply = await session.request.post(path, { headers: { 'X-CSRF-Token': session.csrf } });
  if (reply.status() !== expected) {
    throw new Error(`POST ${path} respondió ${reply.status()} en vez de ${expected}: ${await reply.text()}`);
  }
  return json<T>(reply, `POST ${path}`);
}

/** Una escritura que la prueba espera que el servidor rechace: se lee el estado y el código. */
export async function refused(session: Session, path: string, body: unknown,
  expected: number): Promise<{ readonly status: number; readonly error: string }> {
  const reply = await session.request.post(path, {
    headers: { 'X-CSRF-Token': session.csrf }, data: body,
  });
  const answer = await json<{ readonly error?: string }>(reply, `POST ${path}`);
  if (reply.status() !== expected) {
    throw new Error(`POST ${path} respondió ${reply.status()} en vez de ${expected}: ${JSON.stringify(answer)}`);
  }
  return { status: reply.status(), error: answer.error ?? '' };
}

/** Una página de la historia de una sucursal: sus filas, la más nueva primero. */
export async function closingHistory(session: Session, branch: number,
  page = 1, pageSize = 25): Promise<{
    readonly page: number;
    readonly total_closings: number;
    readonly closings: readonly ClosingDocument[];
  }> {
  const answer = await read<{
    page: number; page_size: number; total_closings: number; closings: readonly RawDocument[];
  }>(session, `/api/closings?branch_location_id=${branch}&page=${page}&page_size=${pageSize}`);
  return { page: answer.page, total_closings: answer.total_closings,
    closings: answer.closings.map(withFund) };
}

/** Una fila de la bandeja de la sucursal (`GET /api/closings/branch-history`): su estado y su marca. */
export interface BranchHistoryRow {
  readonly id: number;
  readonly branch_location_id: number;
  readonly branch_name: string;
  readonly status: ClosingStatus;
  readonly period_start: string;
  readonly cut_at: string;
  readonly closed_at: string | null;
  readonly pending_correction: boolean;
}

/** Los totales por estado que la bandeja publica para sus chips, sobre el alcance de la búsqueda. */
export interface BranchHistoryCounts {
  readonly open: number;
  readonly proposed: number;
  readonly rejected: number;
  readonly closed: number;
  readonly correction_pending: number;
}

/** Una página de la bandeja de la sucursal, con el total filtrado y los conteos de los chips. */
export interface BranchHistoryPage {
  readonly page: number;
  readonly page_size: number;
  readonly total_closings: number;
  readonly status_counts: BranchHistoryCounts;
  readonly closings: readonly BranchHistoryRow[];
}

/** Una página de la bandeja de la sucursal, con su filtro de estado y su búsqueda del servidor. */
export async function branchHistory(session: Session, branch: number,
  query: { readonly page?: number; readonly pageSize?: number;
    readonly status?: string; readonly search?: string } = {}): Promise<BranchHistoryPage> {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 25;
  let path = `/api/closings/branch-history?branch_location_id=${branch}&page=${page}&page_size=${pageSize}`;
  if (query.status !== undefined) path += `&status=${encodeURIComponent(query.status)}`;
  if (query.search !== undefined && query.search !== '') {
    path += `&search=${encodeURIComponent(query.search)}`;
  }
  return read<BranchHistoryPage>(session, path);
}

/** El documento entero de una rendición, que es lo que cada operación vuelve a publicar. */
export async function closingDocument(session: Session, id: number): Promise<ClosingDocument> {
  return withFund(await read<RawDocument>(session, `/api/closings/${id}`));
}

/**
 * Una fila de la bandeja entre sucursales (`GET /api/closings/board`): la identidad, sucursal, estado,
 * período, las diferencias de conteo de su planilla y la diferencia de caja que su documento publica.
 * `count_differences` es el campo del contrato (S5, S12), no el viejo `pending_batteries`.
 */
export interface ClosingBoardRow {
  readonly id: number;
  readonly branch_location_id: number;
  readonly branch_name: string;
  readonly status: ClosingStatus;
  readonly period_start: string;
  readonly cut_at: string;
  readonly closed_at: string | null;
  readonly count_differences: number;
  readonly cash_difference: string | null;
}

/** Una página de la bandeja de rendiciones entre sucursales. */
export interface ClosingBoardPage {
  readonly page: number;
  readonly page_size: number;
  readonly total_closings: number;
  readonly closings: readonly ClosingBoardRow[];
}

/** Una página de la bandeja que publica el Almacén, con su filtro opcional de estado (S12). */
export async function closingBoard(session: Session, page = 1, pageSize = 25,
  status?: ClosingStatus): Promise<ClosingBoardPage> {
  const filter = status === undefined ? '' : `&status=${status}`;
  return read<ClosingBoardPage>(session,
    `/api/closings/board?page=${page}&page_size=${pageSize}${filter}`);
}

/** La fila de una rendición en la bandeja, buscando sus páginas hasta encontrarla. */
export async function closingBoardRow(session: Session,
  id: number): Promise<ClosingBoardRow | null> {
  const pageSize = 50;
  for (let page = 1; ; page += 1) {
    const answer = await closingBoard(session, page, pageSize);
    const row = answer.closings.find(entry => entry.id === id);
    if (row !== undefined) return row;
    if (answer.closings.length === 0 || page * pageSize >= answer.total_closings) return null;
  }
}

/** La rendición viva de la sucursal, o `null` cuando está libre: sólo una existe a la vez. */
export async function liveClosing(session: Session, branch: number): Promise<ClosingDocument | null> {
  const page = await closingHistory(session, branch);
  const row = page.closings.find(entry => entry.status !== 'closed');
  return row === undefined ? null : closingDocument(session, row.id);
}

/** La última rendición de la sucursal, cerrada o no: es la que su pantalla describe. */
export async function latestClosing(session: Session, branch: number): Promise<ClosingDocument | null> {
  const page = await closingHistory(session, branch);
  const row = page.closings[0];
  return row === undefined ? null : closingDocument(session, row.id);
}

/** La comisión que la sucursal tiene configurada, o `null` cuando el Almacén no fijó ninguna. */
export async function configuredCommission(session: Session, branch: number): Promise<string | null> {
  const reply = await session.request.get(`/api/closings/branches/${branch}/commission`);
  if (reply.status() === 404) return null;
  if (reply.status() !== 200) {
    throw new Error(`GET /api/closings/branches/${branch}/commission respondió ${reply.status()}: ${await reply.text()}`);
  }
  const answer = await json<{ commission_rate_percent: string }>(reply,
    `GET /api/closings/branches/${branch}/commission`);
  return answer.commission_rate_percent;
}

/**
 * La tasa con la que la sucursal va a rendir: la que el Almacén ya fijó, o la de esta suite cuando no
 * hay ninguna. Sin tasa la propuesta se rechaza con `commission_rate_missing` y la pantalla ni
 * habilita el botón de proponer, así que el arreglo la fija por el contrato —la misma ruta que el
 * panel del Almacén— y devuelve la tasa que el documento va a congelar (S5).
 */
export async function ensureCommission(warehouse: Session, branch: number,
  fallback = knownCommissionRate): Promise<string> {
  const configured = await configuredCommission(warehouse, branch);
  if (configured !== null) return configured;
  await send(warehouse, 'post', `/api/closings/branches/${branch}/commission`,
    { commission_rate_percent: fallback }, 200);
  return fallback;
}

/** Abre la rendición de una sucursal: la sucursal queda congelada desde ese instante. */
export async function openClosing(warehouse: Session, branch: number): Promise<ClosingDocument> {
  return withFund(await send<RawDocument>(warehouse, 'post', '/api/closings',
    { branch_location_id: branch }, 201));
}

export interface CashDraft {
  readonly counted_cash: string | null;
  readonly contributed_cash: string;
  readonly closing_cash: string | null;
  readonly observation: string;
  /** El borrador opcional del sobre: lo contado y lo que queda en el fondo de compras (S5, S6). */
  readonly purchase_fund_counted?: string | null;
  readonly purchase_fund_cash?: string | null;
}

/** El borrador de la caja: lo que el Almacén contó, el aporte, el fondo y la observación. */
export async function saveCashDraft(warehouse: Session, id: number,
  draft: CashDraft): Promise<ClosingDocument> {
  const body = {
    counted_cash: draft.counted_cash,
    contributed_cash: draft.contributed_cash,
    closing_cash: draft.closing_cash,
    observation: draft.observation,
    ...(draft.purchase_fund_counted !== undefined
      ? { purchase_fund_counted: draft.purchase_fund_counted } : {}),
    ...(draft.purchase_fund_cash !== undefined
      ? { purchase_fund_cash: draft.purchase_fund_cash } : {}),
  };
  return withFund(await send<RawDocument>(warehouse, 'post', `/api/closings/${id}/cash`, body, 200));
}

/** Una línea contada de la planilla de stock: la variante y su entero de unidades. */
export interface ClosingStockCount {
  readonly variant_id: number;
  readonly counted_quantity: number;
}

/** El conteo de la planilla de stock: lo contado del corte, línea por línea, y nada más. */
export async function countStock(warehouse: Session, id: number,
  lines: readonly ClosingStockCount[]): Promise<ClosingDocument> {
  return withFund(await send<RawDocument>(warehouse, 'post', `/api/closings/${id}/count`,
    { lines }, 200));
}

/**
 * El conteo de la planilla de materiales, en la ruta que lo escribe: lo contado del corte, línea por
 * línea, y nada más —lo esperado y lo entregado se derivan de la planilla (S8).
 */
export async function countMaterials(warehouse: Session, id: number,
  lines: readonly ClosingMaterialQuantity[]): Promise<ClosingDocument> {
  return withFund(await send<RawDocument>(warehouse, 'post', `/api/closings/${id}/materials`,
    { lines }, 200));
}

/** Propone el cierre a la sucursal: congela la tasa, los totales del período y la oferta. */
export async function proposeClosing(warehouse: Session, id: number): Promise<ClosingDocument> {
  return withFund(await sendEmpty<RawDocument>(warehouse, `/api/closings/${id}/propose`, 200));
}

export type ClosingAnswer =
  | { readonly decision: 'accepted' }
  | { readonly decision: 'rejected'; readonly reason: string };

/** La respuesta de la sucursal: aceptar cierra y aplica el conteo; rechazar no aplica nada. */
export async function decideClosing(branch: Session, id: number,
  answer: ClosingAnswer): Promise<ClosingDocument> {
  return withFund(await send<RawDocument>(branch, 'post', `/api/closings/${id}/decision`, answer, 200));
}

/** La corrección que el Almacén propone sobre un cierre decidido, con su motivo obligatorio. */
export async function proposeCorrection(warehouse: Session, id: number, body: {
  readonly reason: string;
  readonly payload: ClosingCorrection['payload'];
}): Promise<ClosingCorrection> {
  return send<ClosingCorrection>(warehouse, 'post', `/api/closings/${id}/corrections`, body, 201);
}

/** La respuesta de la sucursal a la corrección que espera su decisión. */
export async function decideCorrection(branch: Session, correction: number,
  answer: ClosingAnswer): Promise<ClosingCorrection> {
  return send<ClosingCorrection>(branch, 'post',
    `/api/closings/corrections/${correction}/decision`, answer, 200);
}

// ---------------------------------------------------------------------------------
// El arreglo previo: la rendición que cada prueba necesita, armada por el contrato
// ---------------------------------------------------------------------------------

/**
 * Un borrador que declara todo el cajón contado y lo deja en la sucursal: es la forma más barata de
 * llevar una rendición a `proposed` sin inventar una diferencia ni sacar nada de la caja.
 */
export function plainDraft(document: ClosingDocument, observation = ''): CashDraft {
  const counted = Math.max(centsOf(document.expected_cash), 0);
  // El cajón contado se deja entero en la sucursal: el cierre no le saca plata ni le inventa un
  // aporte, y el período siguiente hereda exactamente lo que había.
  return { counted_cash: wire(counted), contributed_cash: '0.00', closing_cash: wire(counted),
    observation: observation === '' ? document.observation : observation };
}

/** Abre la rendición de la sucursal y la deja en `open`: lo que la pantalla del Almacén edita. */
export async function arrangedOpen(warehouse: Session, branch: Session,
  branchId: number): Promise<ClosingDocument> {
  await closeEverything(warehouse, branch, branchId);
  return openClosing(warehouse, branchId);
}

/** Abre la rendición, declara la caja y la propone: lo que la sucursal ve como su decisión. */
export async function arrangedProposal(warehouse: Session, branch: Session,
  branchId: number, observation = ''): Promise<ClosingDocument> {
  const opened = await arrangedOpen(warehouse, branch, branchId);
  await saveCashDraft(warehouse, opened.id, plainDraft(opened, observation));
  return proposeClosing(warehouse, opened.id);
}

/**
 * Abre, propone y cierra una rendición por el contrato, para las pruebas cuyo acto necesita un cierre
 * ya decidido. La observación sella el documento de esta corrida.
 */
export async function arrangedClosure(warehouse: Session, branch: Session,
  branchId: number, observation = ''): Promise<ClosingDocument> {
  const proposed = await arrangedProposal(warehouse, branch, branchId, observation);
  return decideClosing(branch, proposed.id, { decision: 'accepted' });
}

/**
 * Cierra por el contrato lo que una prueba haya dejado abierto: la sucursal nunca queda congelada
 * para las demás suites. Una rendición `open` recibe el cajón contado que le falta; una `proposed`
 * se acepta tal como está.
 */
export async function settleLiveClosing(warehouse: Session, branch: Session,
  branchId: number): Promise<ClosingDocument | null> {
  let current = await liveClosing(warehouse, branchId);
  if (current === null) return null;
  if (current.status !== 'proposed') {
    await saveCashDraft(warehouse, current.id, plainDraft(current));
    current = await proposeClosing(warehouse, current.id);
  }
  current = await decideClosing(branch, current.id, { decision: 'accepted' });
  if (current.status !== 'closed') {
    throw new Error(`la rendición ${current.id} quedó en ${current.status} en vez de cerrada`);
  }
  return current;
}

/** Rechaza la corrección que haya quedado esperando: un cierre no se queda con una pendiente. */
export async function rejectPendingCorrection(warehouse: Session, branch: Session,
  branchId: number): Promise<void> {
  const document = await latestClosing(warehouse, branchId);
  if (document === null || document.status !== 'closed') return;
  const pending = document.corrections.find(entry => entry.status === 'proposed');
  if (pending === undefined) return;
  await decideCorrection(branch, pending.id,
    { decision: 'rejected', reason: 'La corrida no la decidió: no se aplica nada.' });
}

/** Cierra la rendición y rechaza la corrección pendiente: el estado limpio de la sucursal. */
export async function closeEverything(warehouse: Session, branch: Session,
  branchId: number): Promise<void> {
  await rejectPendingCorrection(warehouse, branch, branchId);
  await settleLiveClosing(warehouse, branch, branchId);
}

/**
 * El gancho que cada spec registra: pase lo que pase en la prueba, la sucursal no queda congelada ni
 * con una corrección esperando. Corre después de la prueba, con las sesiones todavía abiertas.
 */
export function freeBranch(): void {
  test.afterEach(async ({ api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await closeEverything(warehouse, branch, knownBranchId);
  });
}

// ---------------------------------------------------------------------------------
// La estantería de la sucursal: contra esto se contrasta lo que el cierre movió
// ---------------------------------------------------------------------------------

interface InventoryRow {
  readonly variant_id: number;
  readonly existing: number;
  readonly reserved: number;
}

/**
 * Las existencias de **todas** las variantes de una ubicación, leídas por páginas del contrato.
 *
 * La planilla del cierre tiene una línea por variante con existencia, así que la estantería contra la
 * que se la contrasta tiene que estar entera: la lectura camina las páginas hasta cubrir el total que
 * el contrato publica, sin un número fijo de páginas —el inventario de la sucursal crece con cada
 * grupo de la suite y ya pasó de las 500 variantes que dejaba leer un tope de diez páginas—. Si una
 * escritura de otra suite entra entre dos páginas y corre el orden por `variant_id`, la fila del
 * borde se saltea; el total publicado es la cota que se exige cubrir, así que la lectura se repite
 * hasta cubrirlo y, si no lo logra, falla en vez de comparar contra una estantería incompleta.
 */
export async function stockOf(session: Session, location: number): Promise<ReadonlyMap<number, number>> {
  const pageSize = 50;
  let stock = new Map<number, number>();
  let total = 0;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    stock = new Map<number, number>();
    for (let page = 1; ; page += 1) {
      const answer = await read<{ items: readonly InventoryRow[]; total_variants: number }>(
        session, `/api/inventory?location_id=${location}&page=${page}&page_size=${pageSize}&kind=all`);
      for (const row of answer.items) stock.set(row.variant_id, row.existing);
      total = answer.total_variants;
      if (answer.items.length === 0 || page * pageSize >= answer.total_variants) break;
    }
    if (stock.size >= total) return stock;
  }
  throw new Error(`la lectura del inventario de la ubicación ${location} quedó incompleta: `
    + `${stock.size} de ${total} variantes`);
}

/** Los motivos del cajón que el catálogo cerrado ofrece, para registrar un gasto con uno. */
export async function expenseMotive(branch: Session): Promise<{ id: number; label: string }> {
  const answer = await read<{ categories: readonly { id: number; label: string }[] }>(
    branch, '/api/closings/cash-categories');
  const motive = answer.categories[0];
  if (motive === undefined) throw new Error('el catálogo de motivos del cajón está vacío');
  return { id: motive.id, label: motive.label };
}

/** Un gasto del período, registrado por la sucursal como lo registra su pantalla de caja. */
export async function recordExpense(branch: Session, categoryId: number, amount: string,
  description: string): Promise<ClosingExpense> {
  return send<ClosingExpense>(branch, 'post', '/api/closings/expenses',
    { amount, category_id: categoryId, description }, 201);
}

/** Un aporte del período: plata que entra al cajón y mueve el efectivo del cierre. */
export async function recordContribution(branch: Session, amount: string,
  description: string): Promise<void> {
  await send<unknown>(branch, 'post', '/api/closings/cash-movements',
    { kind: 'aporte', amount, description }, 201);
}

interface BalanceRow {
  readonly branch_id: number;
  readonly cash_balance: string;
  readonly fund_balance: string;
  readonly frozen: boolean;
}

/** El saldo del sobre de compras de la sucursal, que es lo que una compra puede gastar. */
export async function fundBalance(warehouse: Session, branch: number): Promise<string> {
  const answer = await read<readonly BalanceRow[]>(warehouse, '/api/admin/branches/balances');
  const row = answer.find(entry => entry.branch_id === branch);
  if (row === undefined) throw new Error(`la sucursal ${branch} no publica su saldo`);
  return row.fund_balance;
}

/**
 * El stock derivado de usadas de una ubicación para un modelo, que es el saldo que una entrega mueve:
 * el Almacén lo recibe y la sucursal lo entrega, y el término que los dos leen es la cantidad
 * entregada de la planilla más los deltas de sus correcciones aceptadas (S4, S8).
 */
export async function usedBatteryStock(session: Session, location: number,
  model: string): Promise<number> {
  const rows = await usedStock(session);
  const row = rows.find(entry => entry.location_id === location && entry.model === model);
  // Una ubicación sin hecho de un modelo no tiene fila: el contrato nunca inventa un cero (S24).
  return row === undefined ? 0 : row.available;
}

/**
 * Compra una batería usada de un modelo propio de esta corrida, después de sembrar en el sobre
 * exactamente lo que la compra cuesta: la estantería de materiales del cierre la publica como su
 * línea, y el modelo único hace que la prueba afirme su propia fila y ninguna otra (S4).
 *
 * El sobre se siembra con el fixture y no con una carga por administración: el producto ya no ofrece
 * ese acto (la carga de fondos de Administración responde `404`), y el fixture escribe el mismo `aporte`
 * firmado por la cuenta del Almacén, en la misma base.
 */
export async function arrangeUsedPurchase(warehouse: Session, branch: Session,
  branchId: number, unitPrice = '25000.00'): Promise<string> {
  const model = `T6${stamp()}`;
  const held = centsOf(await fundBalance(warehouse, branchId));
  const price = centsOf(unitPrice);
  if (held < price) {
    await seedBranchFunds({
      branchId, openingCash: '0.00', purchaseFund: wire(price - held),
      actorAccountId: warehouse.accountId,
    });
  }
  await send<unknown>(branch, 'post', '/api/purchases', {
    operation_key: `t6-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    note: '',
    used_lines: [{ model, quantity: 1, unit_price: unitPrice }],
    scrap_lines: [],
    paid_cash: unitPrice,
    paid_transfer: '0.00',
  }, 201);
  return model;
}

/** Los centavos de una compra de chatarra: kilogramos con tres decimales por precio del kilo, redondeo half up. */
function scrapAmountCents(kg: string, pricePerKg: string): number {
  const match = /^(0|[1-9]\d*)\.(\d{3})$/.exec(kg);
  if (match === null) throw new Error(`kilogramos fuera de su forma canónica: ${kg}`);
  const kgMilli = BigInt(match[1]) * 1000n + BigInt(match[2]);
  const priceCents = BigInt(centsOf(pricePerKg));
  return Number((kgMilli * priceCents + 500n) / 1000n);
}

export interface ArrangedMaterialPurchase {
  readonly model: string;
  readonly materialId: number;
  readonly materialName: string;
  readonly usedUnits: number;
  readonly usedUnitPrice: string;
  readonly scrapKg: string;
  readonly scrapPricePerKg: string;
  readonly total: string;
}

/**
 * Compra en un solo documento una usada de un modelo propio de la corrida y chatarra de un material,
 * sembrando en el sobre del fondo de compras lo que falte para pagarla. Así el período tiene hechos
 * reales de materiales en las dos unidades —unidades y kilogramos— y la planilla del cierre los publica.
 */
export async function arrangeMaterialPurchase(warehouse: Session, branch: Session,
  branchId: number, options: {
    readonly usedUnits?: number;
    readonly usedUnitPrice?: string;
    readonly materialId?: number;
    readonly scrapKg?: string;
    readonly scrapPricePerKg?: string;
  } = {}): Promise<ArrangedMaterialPurchase> {
  const model = `T9${stamp()}`;
  const usedUnits = options.usedUnits ?? 1;
  const usedUnitPrice = options.usedUnitPrice ?? '25000.00';
  const materialId = options.materialId ?? 1;
  const scrapKg = options.scrapKg ?? '12.500';
  const scrapPricePerKg = options.scrapPricePerKg ?? '8000.00';
  const totalCents = usedUnits * centsOf(usedUnitPrice) + scrapAmountCents(scrapKg, scrapPricePerKg);
  const held = centsOf(await fundBalance(warehouse, branchId));
  if (held < totalCents) {
    await seedBranchFunds({
      branchId, openingCash: '0.00', purchaseFund: wire(totalCents - held),
      actorAccountId: warehouse.accountId,
    });
  }
  const created = await send<{
    readonly id: number;
    readonly scrap_lines: readonly { readonly material_id: number; readonly name: string }[];
  }>(branch, 'post', '/api/purchases', {
    operation_key: `t9-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    note: '',
    used_lines: [{ model, quantity: usedUnits, unit_price: usedUnitPrice }],
    scrap_lines: [{ material_id: materialId, kg: scrapKg, price_per_kg: scrapPricePerKg }],
    paid_cash: wire(totalCents),
    paid_transfer: '0.00',
  }, 201);
  const scrap = created.scrap_lines.find(line => line.material_id === materialId);
  if (scrap === undefined) {
    throw new Error(`la compra #${created.id} no publicó la línea de chatarra ${materialId}`);
  }
  return {
    model, materialId, materialName: scrap.name, usedUnits, usedUnitPrice,
    scrapKg, scrapPricePerKg, total: wire(totalCents),
  };
}

// ---------------------------------------------------------------------------------
// El navegador: las dos pantallas del cierre, con sus etiquetas y sus roles
// ---------------------------------------------------------------------------------

/**
 * La pantalla del Almacén: la bandeja de rendiciones entre sucursales, con el control de apertura de
 * una rendición por sucursal. La región de trabajo aparece debajo cuando hay una fila seleccionada.
 */
export async function openWarehouseClosings(page: Page): Promise<void> {
  await page.goto('/#/rendiciones');
  await expect(page.getByRole('heading', { level: 1, name: 'Bandeja de rendiciones', exact: true }))
    .toBeVisible();
  await expect(page.getByText('ALMACÉN / RENDICIONES')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Rendiciones por sucursal' })).toBeVisible();
}

/**
 * Elige la sucursal que se rinde y abre su rendición: el control «Nueva rendición por sucursal» +
 * «Abrir rendición» conserva el flujo de retomar la viva o mostrar la última cerrada (S5).
 */
export async function selectBranch(page: Page, name = knownBranchName): Promise<void> {
  const select = page.locator('#closing-branch');
  await select.selectOption({ label: name });
  const branchId = await select.inputValue();
  // Los eventos de la respuesta se escuchan desde antes del clic: la lectura del historial y la del
  // documento (o el alta cuando la sucursal no tiene ninguna) son la señal de que el flujo terminó.
  const seen: Response[] = [];
  const onResponse = (response: Response) => { seen.push(response); };
  page.on('response', onResponse);
  try {
    const historyRead = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/api/closings'
        && url.searchParams.get('branch_location_id') === branchId;
    });
    await page.getByRole('button', { name: 'Abrir rendición', exact: true }).click();
    const history = await historyRead;
    const page1 = await history.json() as {
      closings: readonly { readonly id: number; readonly status: string }[];
    };
    const target = page1.closings.find(row => row.status !== 'closed') ?? page1.closings[0];
    const pathOf = (response: Response) => new URL(response.url()).pathname;
    const settled = target === undefined
      ? (response: Response) => response.request().method() === 'POST'
        && pathOf(response) === '/api/closings'
      : (response: Response) => response.request().method() === 'GET'
        && pathOf(response) === `/api/closings/${target.id}`;
    await expect.poll(() => seen.some(settled), { timeout: 15_000 }).toBe(true);
    await expect(page.locator('#closing-selected-title')).toContainText(name);
  } finally {
    page.off('response', onResponse);
  }
}

/** Abre la pantalla del Almacén sobre la sucursal de esta suite: el punto de partida de los actos. */
export async function openWarehouseSettlement(page: Page, name = knownBranchName): Promise<void> {
  await openWarehouseClosings(page);
  await selectBranch(page, name);
}

/**
 * La bandeja de la sucursal (S3, S5): `#/rendicion` monta la lista densa de sus rendiciones. Es el
 * punto de partida de la pantalla de sucursal; el detalle se abre al lado, o a pantalla completa en
 * el ancho angosto.
 */
export async function openBranchTray(page: Page): Promise<void> {
  await page.goto('/#/rendicion');
  await expect(page.getByRole('heading', { level: 1, name: 'Rendiciones de la sucursal', exact: true }))
    .toBeVisible();
  await expect(page.getByText('SUCURSAL / RENDICIONES')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: `Bandeja de ${knownBranchName}`, exact: true }))
    .toBeVisible();
}

/**
 * La pantalla de la sucursal: la bandeja y, seleccionada, la rendición que la sucursal decide. Con el
 * id de la rendición la prueba elige su fila como el operador; sin id deja que la bandeja seleccione
 * la más reciente, que es la que trae el documento vivo.
 */
export async function openBranchDecision(page: Page, closingId?: number): Promise<void> {
  await openBranchTray(page);
  if (closingId !== undefined) {
    const row = page.getByRole('button', { name: `Abrir rendición #${closingId}`, exact: true });
    await expect(row).toBeVisible();
    await row.click();
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.branch-detail-loading')).toHaveCount(0);
  }
  await expect(page.getByRole('heading', { level: 2, name: `Rendición de cuentas · ${knownBranchName}` }))
    .toBeVisible();
  await expect(page.getByText('SUCURSAL / RENDICIÓN DE CUENTAS')).toBeVisible();
}

/**
 * La etiqueta de estado que la cabecera publica del documento: en la decisión de la sucursal vive en
 * la cabecera y en la rendición seleccionada del Almacén en su banda de etiquetas.
 */
export function statusTag(page: Page, label: string): Locator {
  return page.locator('.closing-heading .closing-tag, .closing-selected-tags .closing-tag')
    .filter({ hasText: label }).first();
}

/** El panel de la pestaña de la caja, que es donde viven el conteo y los números del cajón. */
export function drawerPanel(page: Page): Locator {
  return page.locator('#closing-panel-caja');
}

/** El panel de la pestaña de los materiales y del sobre de compras. */
export function materialsPanel(page: Page): Locator {
  return page.locator('#closing-panel-materiales');
}

/** Una fila del conteo por la variante que el documento publica: la celda que el acto escribe. */
export function countRow(page: Page, variantId: number): Locator {
  return page.locator(`tr[data-variant-id="${variantId}"]`).first();
}

/** El campo «Contado» de una fila del conteo. */
export function countedField(page: Page, variantId: number): Locator {
  return countRow(page, variantId).locator('input.count');
}

/**
 * El número que el rail publica de un término del resumen (`Caja esperada`, `Comisión`, …): la celda
 * que el término del mismo renglón publica al lado, buscada por su texto exacto.
 */
export function summaryValue(scope: Locator | Page, term: RegExp): Locator {
  return scope.locator('dl.closing-summary dt', { hasText: term })
    .locator('xpath=following-sibling::dd[1]').first();
}

/** El campo «Lo que contaste en la caja» del cajón. */
export function cashCountedField(page: Page): Locator {
  return page.getByLabel('Lo que contaste en la caja', { exact: true });
}

/** El campo «Monto que dejás en la caja (Bs)». */
export function cashFundField(page: Page): Locator {
  return page.getByLabel('Monto que dejás en la caja (Bs)', { exact: true });
}

/** El campo «Aporte del Almacén (Bs)». */
export function cashContributionField(page: Page): Locator {
  return page.getByLabel('Aporte del Almacén (Bs)', { exact: true });
}

/** El campo «Lo que contaste en el fondo» del sobre de compras. */
export function cashPurchaseCountedField(page: Page): Locator {
  return page.getByLabel('Lo que contaste en el fondo', { exact: true });
}

/** El campo «Lo que dejás en el fondo» del sobre de compras. */
export function cashPurchaseFundField(page: Page): Locator {
  return page.getByLabel('Lo que dejás en el fondo', { exact: true });
}

/** La observación del cierre. */
export function cashObservationField(page: Page): Locator {
  return page.getByLabel('Observación del cierre', { exact: true });
}

/** La barra de acciones del cierre, que es donde el Almacén guarda y propone. */
export function actionBar(page: Page): Locator {
  return page.getByRole('region', { name: 'Acciones de la rendición' });
}

/** Lo que la barra dice de por qué la rendición todavía no se puede proponer. */
export function blockReason(page: Page): Locator {
  return page.locator('#closing-block-reason');
}

/** La fila del sobre del fondo de compras y de la estantería de materiales de un modelo. */
export function materialRow(page: Page, model: string): Locator {
  return page.locator(`tr[data-material-key="used:${model}"]`);
}

/** El panel de la corrección pendiente en la pantalla de la sucursal. */
export function pendingCorrectionPanel(page: Page): Locator {
  return page.locator('section[aria-labelledby="closing-correction-pending"]');
}

/** El panel de la caja de la pantalla de la sucursal: sus números, con la oferta de la ronda. */
export function branchCashPanel(page: Page): Locator {
  return page.locator('section[aria-labelledby="closing-decision-cash"]');
}
