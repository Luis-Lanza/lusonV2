import type { Browser, Locator, Page } from '@playwright/test';
import {
  arrangeMaterialPurchase, arrangedOpen, branchB, closeEverything, countMaterials, decideClosing,
  ensureCommission, expect, freeBranch, knownBranchId, origin, plainDraft, proposeClosing, saveCashDraft, test,
  warehouseRole, warehouseSessionState, type Session,
} from '../closings/harness';
import { branchBSession } from '../warranty/sessions';

export {
  branchB, branchBSession, expect, freeBranch, knownBranchId, origin, test, warehouseRole,
  warehouseSessionState,
};
export type { Session };

/**
 * El arnés de la vertical de chatarra y usadas (`#/chatarra`): el saldo real del almacén, la
 * historia de ingresos de rendiciones cerradas, las ventas `CH-…`, los compradores, el
 * contradocumento negativo y su papel imprimible.
 *
 * Reusa los actos públicos de rendiciones para entregar chatarra y usadas al almacén por una
 * rendición cerrada real, y lee el contrato que el servidor ya publica (`apps/api/docs/chatarra.md`).
 * Nada de acá importa los módulos de la aplicación: la prueba no puede pasar por coincidir con el
 * código que revisa.
 */

export interface ChatarraScrapBalance {
  readonly material_id: number;
  readonly material: string;
  readonly delivered: string;
  readonly sold: string;
  readonly available: string;
}

export interface ChatarraUsedBalance {
  readonly model: string;
  readonly delivered: string;
  readonly factory_returns: string;
  readonly loans_returned: string;
  readonly loans_given: string;
  readonly sold: string;
  readonly available: string;
}

export interface ChatarraBalances {
  readonly scrap: readonly ChatarraScrapBalance[];
  readonly used: readonly ChatarraUsedBalance[];
  readonly page: number;
  readonly page_size: number;
  readonly total_used: number;
}

export interface ChatarraSaleSummary {
  readonly id: number;
  readonly number: string;
  readonly buyer_id: number;
  readonly buyer_name: string;
  readonly issued_at: string;
  readonly total: string;
  readonly reverses_sale_id: number | null;
  readonly corrected_by: number | null;
}

export interface ChatarraSaleDocument extends ChatarraSaleSummary {
  readonly issued_by_account_id: number;
  readonly motive: string;
  readonly scrap_lines: readonly {
    readonly material_id: number;
    readonly material: string;
    readonly kg: string;
    readonly price_per_kg: string;
    readonly amount: string;
  }[];
  readonly used_lines: readonly {
    readonly model: string;
    readonly units: number;
    readonly price_per_unit: string;
    readonly amount: string;
  }[];
}

interface RequestSession {
  readonly request: Session['request'];
}

async function json<T>(reply: { status(): number; json(): Promise<unknown>; text(): Promise<string> },
  where: string, expected = 200): Promise<T> {
  if (reply.status() !== expected) {
    throw new Error(`${where} respondió ${reply.status()}: ${await reply.text()}`);
  }
  return (await reply.json()) as T;
}

export async function chatarraBalances(session: RequestSession, search = '',
  page = 1, pageSize = 50): Promise<ChatarraBalances> {
  const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (search !== '') query.set('search', search);
  return json<ChatarraBalances>(await session.request.get(`/api/chatarra/balances?${query.toString()}`),
    'GET /api/chatarra/balances');
}

/** Every model of the warehouse, walked page by page, and the four scrap balances. */
export async function allChatarraBalances(session: RequestSession): Promise<{
  readonly scrap: readonly ChatarraScrapBalance[];
  readonly used: readonly ChatarraUsedBalance[];
}> {
  const first = await chatarraBalances(session, '', 1, 50);
  const used: ChatarraUsedBalance[] = [...first.used];
  for (let page = 2; used.length < first.total_used; page += 1) {
    const next = await chatarraBalances(session, '', page, 50);
    used.push(...next.used);
    if (next.used.length === 0 || page > 1_000_000) break;
  }
  return { scrap: first.scrap, used };
}

export async function chatarraSales(session: RequestSession, page = 1,
  pageSize = 50): Promise<{
    readonly page: number; readonly page_size: number; readonly total_sales: number;
    readonly sales: readonly ChatarraSaleSummary[];
  }> {
  return json(await session.request.get(`/api/chatarra/sales?page=${page}&page_size=${pageSize}`),
    'GET /api/chatarra/sales');
}

export async function chatarraSale(session: RequestSession, id: number): Promise<ChatarraSaleDocument> {
  return json(await session.request.get(`/api/chatarra/sales/${id}`),
    `GET /api/chatarra/sales/${id}`);
}

export async function chatarraBuyersSearch(session: RequestSession, search: string): Promise<{
  readonly buyers: readonly { readonly id: number; readonly name: string; readonly contact: string }[];
}> {
  const query = new URLSearchParams({ search, page: '1', page_size: '50' });
  return json(await session.request.get(`/api/chatarra/buyers?${query.toString()}`),
    'GET /api/chatarra/buyers');
}

export function kgMilli(value: string): bigint {
  const match = /^(-?)(0|[1-9]\d*)\.(\d{3})$/.exec(value);
  if (match === null) throw new Error(`peso fuera de su forma canónica: ${value}`);
  const magnitude = BigInt(match[2]) * 1000n + BigInt(match[3]);
  return match[1] === '-' ? -magnitude : magnitude;
}

function grouped(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Un peso canónico como lo imprime la pantalla: `12,500 kg`, `1.234,500 kg`. */
export function formatKg(canonical: string): string {
  const match = /^(-?)(0|[1-9]\d*)\.(\d{3})$/.exec(canonical);
  if (match === null) throw new Error(`peso fuera de su forma canónica: ${canonical}`);
  const negative = match[1] === '-' && !(match[2] === '0' && match[3] === '000');
  return `${negative ? '−' : ''}${grouped(match[2])},${match[3]} kg`;
}

export function formatKgPlain(canonical: string): string {
  return formatKg(canonical).replace(/ kg$/, '');
}

/** Un entero de unidades como lo imprime la pantalla: `2 u`, `1.181 u`. */
export function formatUnits(value: number | string): string {
  const raw = String(value);
  const match = /^(-?)(0|[1-9]\d*)$/.exec(raw);
  if (match === null) throw new Error(`unidades fuera de su forma canónica: ${raw}`);
  const negative = match[1] === '-' && match[2] !== '0';
  return `${negative ? '−' : ''}${grouped(match[2])} u`;
}

/** Un monto canónico como lo imprime la pantalla: `$ 15.000`, `$ 32.002,53`. */
export function formatMoney(amount: string): string {
  const match = /^(-?)(0|[1-9]\d*)\.(\d{2})$/.exec(amount);
  if (match === null) throw new Error(`monto fuera de su forma canónica: ${amount}`);
  const whole = grouped(match[2]);
  const fraction = match[3] === '00' ? '' : `,${match[3]}`;
  const negative = match[1] === '-' && !(match[2] === '0' && match[3] === '00');
  return `${negative ? '−' : ''}$ ${whole}${fraction}`;
}

let sequence = 0;
function stamp(): string {
  sequence += 1;
  return `${Date.now().toString(36)}${sequence}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
}

export function uniqueBuyerName(tag: string): string {
  return `Comprador T6 ${tag.toUpperCase()} ${stamp()}`;
}

export function uniqueMotive(tag: string): string {
  return `Motivo T6 ${tag.toUpperCase()} ${stamp()}`;
}

export interface ArrangedMaterialDelivery {
  readonly purchase: Awaited<ReturnType<typeof arrangeMaterialPurchase>>;
  readonly closing: Awaited<ReturnType<typeof decideClosing>>;
  readonly before: { readonly scrap: readonly ChatarraScrapBalance[]; readonly used: readonly ChatarraUsedBalance[] };
}

/**
 * One closed settlement of branch B that really delivered scrap by weight and used batteries by
 * unit to the warehouse: the branch buys them into its purchase fund, the warehouse counts the
 * material sheet, and the branch accepts the proposal so the closing delivers (S3, S11).
 */
export async function arrangeClosedDelivery(sessions: {
  readonly warehouse: Session; readonly branch: Session;
}): Promise<ArrangedMaterialDelivery> {
  const { warehouse, branch } = sessions;
  const before = await allChatarraBalances(warehouse);
  await ensureCommission(warehouse, knownBranchId);
  await closeEverything(warehouse, branch, knownBranchId);
  const purchase = await arrangeMaterialPurchase(warehouse, branch, knownBranchId, {
    usedUnits: 2, usedUnitPrice: '8000.00', materialId: 1, scrapKg: '12.500', scrapPricePerKg: '8000.00',
  });
  const opened = await arrangedOpen(warehouse, branch, knownBranchId);
  const counted = await countMaterials(warehouse, opened.id, [
    { kind: 'used', model: purchase.model, counted_quantity: String(purchase.usedUnits) },
    { kind: 'scrap', material_id: purchase.materialId, counted_quantity: purchase.scrapKg },
  ]);
  const draft = await saveCashDraft(warehouse, counted.id, plainDraft(counted));
  const proposed = await proposeClosing(warehouse, draft.id);
  const closing = await decideClosing(branch, proposed.id, { decision: 'accepted' });
  if (closing.status !== 'closed') {
    throw new Error(`la rendición ${closing.id} quedó en ${closing.status} en vez de cerrada`);
  }
  return { purchase, closing, before };
}

/** Abre la sección desde la barra lateral del almacén, como el administrador la abre (S1). */
export async function openChatarraFromMenu(page: Page): Promise<void> {
  await page.goto('/#/inventario');
  await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Navegación principal' });
  const entry = nav.getByRole('button', { name: 'Chatarra', exact: true });
  await expect(entry).toBeVisible();
  await expect(entry).toBeEnabled();
  await entry.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Chatarra y usadas' })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Chatarra', exact: true }))
    .toHaveAttribute('aria-current', 'page');
  expect(new URL(page.url()).hash).toBe('#/chatarra');
}

export function scrapFigure(page: Page, material: string): Locator {
  return page.locator('.chat-bal .chat-figure').filter({ hasText: material }).first();
}

export function usedModelRow(page: Page, model: string): Locator {
  return page.locator(`tr[data-used-model="${model}"]`);
}

export function saleFicha(page: Page): Locator {
  return page.locator('section.chat-detail');
}

export async function warehouseBrowserPage(browser: Browser, hash = '/#/chatarra'): Promise<Page> {
  const context = await browser.newContext({ baseURL: origin, storageState: warehouseSessionState });
  const page = await context.newPage();
  await page.goto(hash);
  return page;
}
