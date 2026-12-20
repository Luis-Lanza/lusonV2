import { readFile } from 'node:fs/promises';
import type { Browser, Locator, Page } from '@playwright/test';
import { amountOf, cents, money, typed } from '../sales/harness';
import { branchA, branchB, expect, origin, test, warehouseRole, type Session } from '../warranty/harness';
import { warehouseSessionState } from '../warranty/sessions';

/**
 * El arnés de la proforma (odd/tasks/proformas.md, T8): el catálogo vendible de la sucursal, el papel que
 * se descarga, el historial que publica la fila y las cuatro lecturas que ninguna proforma puede mover.
 *
 * Reusa el arnés de garantías tal cual —la sesión de la Sucursal A que abrió el proyecto `sesiones`, la del
 * Almacén que el mismo proyecto guardó, el fixture `api` que dispone una sesión por rol y el `test`/`expect`
 * de Playwright— y los formatos de monto del arnés de ventas: la proforma imprime `Bs 96.000,00` con la
 * misma función del cliente, así que la prueba compone el texto con la misma regla en vez de leerlo de la
 * aplicación.
 *
 * El arreglo va por la API pública de la misma sesión y cubre sólo lo que el flujo no ejercita: el producto
 * que el catálogo del ensayo no trae (el Almacén lo crea con el acto de su pantalla de catálogo), el precio de
 * la sucursal para las entradas que se van a cotizar (el acto del Almacén, `apps/api/docs/branch-prices.md`) y
 * la fila del catálogo que no tiene precio. Nada de acá importa módulos de la aplicación, así que una prueba
 * no puede pasar por coincidir con el código que revisa.
 *
 * Las afirmaciones de «una proforma no es una venta» se hacen sobre cuatro contratos que ya existen y que
 * hoy significan plata o stock —el libro del cajón, las métricas de la sucursal, el libro de todo del
 * Almacén y el catálogo vendible de la sucursal— y nunca sobre una forma interna de la base.
 */

export { amountOf, branchA, branchB, cents, money, expect, origin, test, typed, warehouseRole, warehouseSessionState };
export type { Session };

// ---------------------------------------------------------------------------------
// Datos únicos: dos corridas de la suite nunca escriben el mismo cliente ni el mismo motivo
// ---------------------------------------------------------------------------------

let sequence = 0;

function stamp(): string {
  sequence += 1;
  return `${Date.now().toString(36)}${sequence}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
}

export interface QuoteCustomer {
  readonly name: string;
  readonly phone: string;
  readonly document: string;
}

/** El cliente de la proforma: los tres datos que el papel imprime (S6), con el sello del run. */
export function quoteCustomer(tag: string): QuoteCustomer {
  const mark = stamp();
  return {
    name: `Cliente ${tag.toUpperCase()} ${mark}`,
    phone: `7${mark.replace(/\D/g, '').slice(0, 6).padEnd(6, '0')}`,
    document: `CI-${mark}`,
  };
}

/** El motivo de la anulación, único por corrida para que ninguna otra fila lo diga (S14). */
export function quoteMotive(tag: string): string {
  return `Motivo ${tag.toUpperCase()} ${stamp()}`;
}

// ---------------------------------------------------------------------------------
// El catálogo de la sucursal que se cotiza y los precios que la sucursal necesita para cotizar
// ---------------------------------------------------------------------------------

/** Una fila de `GET /api/proformas/catalog`: una entrada de catálogo, con el par de la sucursal o sin él. */
interface CatalogItem {
  readonly catalog_entry_id: number;
  readonly kind: string;
  readonly name: string;
  readonly detail: string;
  readonly priced: boolean;
  readonly suggested_price: string | null;
  readonly min_price: string | null;
  readonly available: number;
}

interface CatalogPage {
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly counts: { readonly battery: number; readonly other: number };
  readonly items: readonly CatalogItem[];
}

/** La entrada que la prueba cotiza: su identidad, el par de la sucursal y el precio que va a escribir. */
export interface QuotedEntry {
  readonly catalogEntryId: number;
  readonly kind: 'battery' | 'other';
  readonly name: string;
  readonly detail: string;
  readonly suggested: string;
  readonly minimum: string;
  /** El precio que el operador escribe: por debajo del sugerido y por encima del mínimo (S8). */
  readonly quotePrice: string;
  /** El término con el que la pantalla encuentra la tarjeta: el modelo de la batería, el nombre del producto. */
  readonly searchTerm: string;
}

/** El punto medio entre el mínimo y el sugerido: nunca el sugerido, nunca por debajo del piso (S8). */
function between(minimum: string, suggested: string): string {
  const floor = cents(minimum);
  const ceiling = cents(suggested);
  if (ceiling - floor < 2n) {
    throw new Error(`el par de la sucursal no deja ningún precio entre ${minimum} y ${suggested}`);
  }
  return amountOf((floor + ceiling) / 2n);
}

/** El nombre que la pantalla titula y con el que nombra los campos de la línea. */
function searchTermOf(item: CatalogItem): string {
  if (item.kind !== 'battery') return item.name;
  const parts = item.name.split(' · ');
  return parts.length > 1 ? parts.slice(1).join(' · ') : item.name;
}

function quoteEntry(item: CatalogItem): QuotedEntry {
  if (!item.priced || item.suggested_price === null || item.min_price === null) {
    throw new Error(`la entrada ${item.catalog_entry_id} quedó sin precio en la sucursal`);
  }
  const price = between(item.min_price, item.suggested_price);
  return {
    catalogEntryId: item.catalog_entry_id,
    kind: item.kind === 'other' ? 'other' : 'battery',
    name: item.name, detail: item.detail,
    suggested: item.suggested_price, minimum: item.min_price, quotePrice: price,
    searchTerm: searchTermOf(item),
  };
}

async function get<T>(session: Session, path: string): Promise<T> {
  const reply = await session.request.get(path);
  if (reply.status() !== 200) {
    throw new Error(`GET ${path} respondió ${reply.status()}: ${await reply.text()}`);
  }
  return (await reply.json()) as T;
}

async function send<T>(session: Session, method: 'post' | 'put', path: string, body: unknown,
  expected: number): Promise<T> {
  const reply = await session.request[method](path, {
    headers: { 'X-CSRF-Token': session.csrf }, data: body,
  });
  if (reply.status() !== expected) {
    throw new Error(`${method.toUpperCase()} ${path} respondió ${reply.status()} en vez de ${expected}: ${await reply.text()}`);
  }
  return (await reply.json()) as T;
}

/** La página del catálogo cotizable que la pantalla pide: la misma ruta y los mismos términos. */
export async function quoteCatalogPage(session: Session,
  query: { readonly page?: number; readonly page_size?: number; readonly branch?: number | null } = {}): Promise<CatalogPage> {
  const params = new URLSearchParams();
  if (query.branch !== undefined && query.branch !== null) params.set('branch', String(query.branch));
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.page_size !== undefined) params.set('page_size', String(query.page_size));
  const suffix = params.toString() === '' ? '' : `?${params.toString()}`;
  return get<CatalogPage>(session, `/api/proformas/catalog${suffix}`);
}

/** Todo el catálogo cotizable de la sesión, para elegir las entradas del arreglo. */
async function wholeCatalog(session: Session): Promise<readonly CatalogItem[]> {
  const items: CatalogItem[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const body = await quoteCatalogPage(session, { page, page_size: 50 });
    items.push(...body.items);
    if (items.length >= body.total || body.items.length === 0) break;
  }
  return items;
}

/**
 * El precio de la sucursal para una entrada: el acto del Almacén que la sucursal necesita antes de poder
 * cotizar (`PUT /api/catalog/prices`), con la misma sesión y el mismo CSRF que usa la pantalla de precios.
 */
async function priceEntry(warehouse: Session, entryID: number,
  prices: { readonly min: string; readonly suggested: string }, branchIDs: readonly number[]): Promise<void> {
  await send(warehouse, 'put', '/api/catalog/prices', {
    catalog_entry_id: entryID, min_price: prices.min, suggested_price: prices.suggested,
    branch_ids: [...branchIDs],
  }, 200);
}

/**
 * Una batería y un producto con precio en la sucursal, tal como la sucursal los va a cotizar: la batería
 * sale del catálogo sembrado y el producto lo crea el Almacén por su ruta pública (el catálogo del ensayo
 * es sólo de baterías), el par de precios se carga con el acto del Almacén y el catálogo se vuelve a leer,
 * así que la prueba afirma el precio que la pantalla muestra y no el que creyó escribir.
 */
export async function arrangeQuoted(
  sessions: { readonly branch: Session; readonly warehouse: Session },
): Promise<{ readonly battery: QuotedEntry; readonly other: QuotedEntry }> {
  const created = await createOtherProduct(sessions.warehouse);
  const catalog = await wholeCatalog(sessions.branch);
  const battery = catalog.find(item => item.kind === 'battery');
  const other = catalog.find(item => item.catalog_entry_id === created);
  if (battery === undefined || other === undefined) {
    throw new Error('el catálogo cotizable no publica una batería y el producto que el arreglo acaba de crear');
  }
  await priceEntry(sessions.warehouse, battery.catalog_entry_id,
    { min: '85000', suggested: '96000' }, [sessions.branch.locationId]);
  await priceEntry(sessions.warehouse, other.catalog_entry_id,
    { min: '1200', suggested: '1500' }, [sessions.branch.locationId]);
  const priced = await wholeCatalog(sessions.branch);
  const batteryNow = priced.find(item => item.catalog_entry_id === battery.catalog_entry_id);
  const otherNow = priced.find(item => item.catalog_entry_id === other.catalog_entry_id);
  if (batteryNow === undefined || otherNow === undefined) {
    throw new Error('el catálogo dejó de publicar las entradas que el arreglo acaba de cargar');
  }
  return { battery: quoteEntry(batteryNow), other: quoteEntry(otherNow) };
}

/**
 * El producto del catálogo que la prueba cotiza, creado por el Almacén con el acto con el que la pantalla de
 * catálogo lo crea: un nombre libre único del run y un campo tipado. El ensayo no trae ninguno, y un
 * producto es la mitad del catálogo que la proforma también sabe cotizar.
 */
async function createOtherProduct(warehouse: Session): Promise<number> {
  const created = await send<{ readonly id: number }>(warehouse, 'post', '/api/catalog/other-products', {
    name: `Producto T8 ${stamp()}`,
    fields: [{ name: 'contenido', kind: 'number', unit: 'L', number: '5' }],
  }, 201);
  return created.id;
}

/**
 * Una entrada del catálogo que la sucursal no tiene precio: la tarjeta que se muestra en la primera página
 * de la pantalla con su acción deshabilitada (S8). Se lee de la misma página que la pantalla carga.
 */
export async function arrangeUnpricedEntry(branch: Session): Promise<{
  readonly catalogEntryId: number; readonly kind: 'battery' | 'other'; readonly name: string;
  readonly searchTerm: string; readonly message: string;
}> {
  const page = await quoteCatalogPage(branch, { page: 1, page_size: quotePageSize });
  const item = page.items.find(candidate => !candidate.priced);
  if (item === undefined) {
    throw new Error('la primera página del catálogo cotizable no tiene ninguna entrada sin precio que probar');
  }
  return {
    catalogEntryId: item.catalog_entry_id,
    kind: item.kind === 'other' ? 'other' : 'battery',
    name: item.name, searchTerm: searchTermOf(item),
    message: `Sin precio en ${branch.locationName}. No se puede cotizar hasta que el Almacén lo cargue.`,
  };
}

// ---------------------------------------------------------------------------------
// Las cuatro lecturas que una proforma no puede mover (S4, S11)
// ---------------------------------------------------------------------------------

/** Una variante del catálogo vendible de la sucursal: el saldo que la venta y el stock comparten. */
interface SellableRow {
  readonly variant_id: number;
  readonly catalog_entry_id: number;
  readonly existing: number;
  readonly reserved: number;
  readonly available: number;
}

interface SellablePage {
  readonly page: number;
  readonly page_size: number;
  readonly total_variants: number;
  readonly items: readonly SellableRow[];
}

/**
 * El saldo de las variantes de las entradas cotizadas, leído del catálogo vendible de la sucursal: el mismo
 * número que el inventario y el mostrador publican de esa variante.
 */
async function stockOfEntries(branch: Session, entryIDs: readonly number[]): Promise<readonly SellableRow[]> {
  const found = new Map<number, SellableRow>();
  for (let page = 1; page <= 20; page += 1) {
    const body = await get<SellablePage>(branch,
      `/api/sales/sellable?kind=all&page=${page}&page_size=50`);
    for (const row of body.items) {
      if (entryIDs.includes(row.catalog_entry_id)) found.set(row.variant_id, row);
    }
    if (body.items.length === 0) break;
    const covered = entryIDs.every(entryID =>
      [...found.values()].some(row => row.catalog_entry_id === entryID));
    if (covered) break;
  }
  const missing = entryIDs.filter(entryID =>
    ![...found.values()].some(row => row.catalog_entry_id === entryID));
  if (missing.length > 0) {
    throw new Error(`el catálogo vendible no publica las variantes de la entrada ${missing.join(', ')}`);
  }
  return [...found.values()].sort((left, right) => left.variant_id - right.variant_id);
}

/** Lo que la proforma no puede tocar: cuatro lecturas que hoy significan plata o stock (S4, S11). */
export interface MoneyReadings {
  /** `GET /api/closings/cash-ledger`: el libro del cajón y sus cuatro números. */
  readonly cash: unknown;
  /** `GET /api/metrics?period=all`: las métricas de la sucursal, ventas incluidas. */
  readonly metrics: unknown;
  /** `GET /api/ledger`: el libro de todo del Almacén. */
  readonly ledger: unknown;
  /** El saldo de las variantes cotizadas, del catálogo vendible de la sucursal. */
  readonly stock: readonly SellableRow[];
}

/**
 * Las cuatro lecturas, tomadas juntas de la base que corre: ninguna de ellas puede cambiar por emitir o
 * anular una proforma, y las cuatro son contratos que el servidor ya publica por sí mismo.
 */
export async function moneyReadings(
  sessions: { readonly branch: Session; readonly warehouse: Session },
  entryIDs: readonly number[],
): Promise<MoneyReadings> {
  const [cash, metrics, ledger, stock] = await Promise.all([
    get<unknown>(sessions.branch, '/api/closings/cash-ledger'),
    get<unknown>(sessions.branch, '/api/metrics?period=all'),
    get<unknown>(sessions.warehouse, '/api/ledger'),
    stockOfEntries(sessions.branch, entryIDs),
  ]);
  return { cash, metrics, ledger, stock };
}

// ---------------------------------------------------------------------------------
// La pantalla de la cotización
// ---------------------------------------------------------------------------------

/** El tamaño de página con el que la prueba trabaja: el que la pantalla ofrece y el que la API admite. */
export const quotePageSize = 50;

/** La columna de la cotización en curso: las líneas, el cliente, la validez y el botón de emitir. */
export function quoteRail(page: Page): Locator {
  return page.getByRole('complementary', { name: 'Cotización en curso' });
}

/** El papel emitido: su número, su cliente, su total y la descarga del A4. */
export function issuedSheet(page: Page): Locator {
  return page.getByRole('region', { name: 'Proforma emitida' });
}

export async function openQuoteScreen(page: Page): Promise<void> {
  await page.goto('/#/proformas');
  await expect(page.getByRole('heading', { level: 1, name: 'Nueva proforma' })).toBeVisible();
  await expect(quoteRail(page)).toBeVisible();
}

/** La fila de la tabla densa del catálogo, por la entrada que publica: nunca por su lugar en la tabla. */
export function entryCard(page: Page, entryID: number): Locator {
  return page.locator(`tr[data-catalog-entry-id="${entryID}"]`);
}

/**
 * El acto de encontrar la entrada: el operador filtra el catálogo por el modelo o el nombre y llega a la
 * tarjeta, con el tamaño de página que la pantalla ofrece.
 */
export async function findEntry(page: Page, entry: { readonly catalogEntryId: number;
  readonly searchTerm: string; readonly name?: string }): Promise<Locator> {
  await page.getByLabel('Productos por página').selectOption(String(quotePageSize));
  await page.getByLabel('Buscar en el catálogo').fill(entry.searchTerm);
  const card = entryCard(page, entry.catalogEntryId);
  await expect(card).toBeVisible();
  if (entry.name !== undefined) {
    await expect(card.getByText(entry.name, { exact: true })).toBeVisible();
  }
  return card;
}

/** Agrega una entrada a la cotización: la línea nace con una unidad al precio sugerido de la sucursal. */
export async function addEntry(page: Page, entry: QuotedEntry): Promise<void> {
  const card = await findEntry(page, entry);
  await card.getByRole('button', { name: 'Agregar a la proforma' }).click();
  await expect(quantityField(page, entry)).toBeVisible();
}

/** La línea de la cotización en curso, por la entrada que publica: nunca por su lugar en el carrito. */
export function entryLine(page: Page, entryID: number): Locator {
  return quoteRail(page).locator(`div[data-catalog-entry-id="${entryID}"]`);
}

/** El campo de cantidad de la línea, tal como el carrito lo nombra. */
export function quantityField(page: Page, entry: QuotedEntry): Locator {
  return quoteRail(page).getByLabel(`Cantidad de ${entry.name}`);
}

/** El campo del precio unitario de la línea, tal como el carrito lo nombra. */
export function priceField(page: Page, entry: QuotedEntry): Locator {
  return quoteRail(page).getByLabel(`Precio unitario de ${entry.name}`);
}

export async function setQuantity(page: Page, entry: QuotedEntry, quantity: number): Promise<void> {
  await quantityField(page, entry).fill(String(quantity));
  await expect(quantityField(page, entry)).toHaveValue(String(quantity));
}

/** El precio que el operador escribe en la línea: el texto con punto de miles y coma decimal. */
export async function setPrice(page: Page, entry: QuotedEntry, amount: string): Promise<void> {
  await priceField(page, entry).fill(typed(amount));
}

/** El total que la cotización en curso publica ahora. */
export function cartTotal(page: Page): Locator {
  return quoteRail(page).getByText('Total cotizado', { exact: true }).locator('..');
}

/** Los datos con los que el papel nombra al cliente (S6). */
export async function fillQuoteCustomer(page: Page, customer: QuoteCustomer): Promise<void> {
  const rail = quoteRail(page);
  await rail.getByLabel('Cliente').fill(customer.name);
  await rail.getByLabel('Teléfono').fill(customer.phone);
  await rail.getByLabel('Documento').fill(customer.document);
}

/** El número que el papel emitido publica, leído de la pantalla y nunca del cuerpo de la respuesta. */
export function issuedNumber(page: Page): Locator {
  return issuedSheet(page).getByText(/^PF-\d{1,5}-\d{6}$/);
}

/**
 * El acto de emitir: el operador aprieta el botón y la pantalla publica el número y la descarga. El número
 * se devuelve ya afirmado, porque es el que el historial va a buscar después.
 */
export async function emitQuote(page: Page): Promise<{ readonly number: string; readonly sheet: Locator }> {
  await quoteRail(page).getByRole('button', { name: 'Emitir proforma y descargar PDF' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Emitir proforma' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Emitir proforma y descargar PDF' }).click();
  const sheet = issuedSheet(page);
  await expect(sheet).toBeVisible();
  const number = issuedNumber(page);
  await expect(number).toHaveText(/^PF-\d{1,5}-\d{6}$/);
  return { number: ((await number.textContent()) ?? '').trim(), sheet };
}

/** El papel descargado: el archivo que el navegador recibió, su nombre y los bytes que el servidor sirvió. */
export interface DownloadedSheet {
  readonly name: string;
  readonly contentType: string;
  readonly bytes: Buffer;
}

/**
 * El acto de descargar el A4: el enlace de la pantalla, el archivo que el navegador guarda y la respuesta con
 * la que el servidor lo sirvió. La descarga vive en el directorio de artefactos de Playwright, fuera del
 * árbol de trabajo; la respuesta se lee por la misma sesión del navegador, del enlace que el operador apretó.
 */
export async function downloadSheet(page: Page, link: Locator): Promise<DownloadedSheet> {
  const href = await link.getAttribute('href');
  if (href === null) throw new Error('el enlace de descarga no publica la ruta de su PDF');
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const path = await download.path();
  if (path === null) throw new Error('la descarga no dejó ningún archivo que leer');
  const served = await page.request.get(href);
  if (served.status() !== 200) {
    throw new Error(`GET ${href} respondió ${served.status()}: ${await served.text()}`);
  }
  const disposition = served.headers()['content-disposition'] ?? '';
  const name = download.suggestedFilename();
  if (!disposition.includes(`filename="${name}"`)) {
    throw new Error(`el servidor sirvió «${disposition}» y el navegador guardó «${name}»`);
  }
  return {
    name,
    contentType: (served.headers()['content-type'] ?? '').split(';')[0]?.trim() ?? '',
    bytes: await readFile(path),
  };
}

// ---------------------------------------------------------------------------------
// El historial: la fila que publica la proforma, su detalle y la anulación con motivo
// ---------------------------------------------------------------------------------

export async function openQuoteHistory(page: Page): Promise<void> {
  await page.goto('/#/proformas/historial');
  await expect(page.getByRole('heading', { level: 1, name: 'Historial de proformas' })).toBeVisible();
}

/** La fila del historial que publica una proforma, por el número que su botón anuncia. */
export function historyRow(page: Page, number: string): Locator {
  return page.getByRole('row').filter({
    has: page.getByRole('button', { name: `Ver la proforma ${number}`, exact: true }),
  });
}

/** El acto de buscar la proforma: el término es el número, así que ninguna otra fila puede confundirla. */
export async function findQuote(page: Page, number: string): Promise<Locator> {
  await page.getByLabel('Buscar proforma').fill(number);
  const row = historyRow(page, number);
  await expect(row).toHaveCount(1);
  return row;
}

/** El detalle en el drawer lateral: el documento, sus líneas, su PDF y su anulación. */
export function quoteDetail(page: Page): Locator {
  return page.locator('#proformas-detail-drawer');
}

export async function openQuoteDetail(page: Page, number: string): Promise<Locator> {
  await page.getByRole('button', { name: `Ver la proforma ${number}`, exact: true }).click();
  const detail = quoteDetail(page);
  await expect(detail.getByRole('heading', { level: 2, name: number })).toBeVisible();
  return detail;
}

/**
 * El acto de anular: el botón del detalle, el motivo obligatorio y la confirmación. El aviso que la pantalla
 * publica después se afirma con las palabras exactas, porque es la evidencia de lo que el servidor guardó.
 */
export async function voidQuote(page: Page, number: string, motive: string, note = ''): Promise<Locator> {
  const detail = await openQuoteDetail(page, number);
  await detail.getByRole('button', { name: 'Anular' }).click();
  const modal = page.getByRole('dialog', { name: 'Anular esta proforma' });
  await expect(modal).toBeVisible();
  const block = modal.getByRole('group', { name: 'Anular esta proforma' });
  await expect(block).toBeVisible();
  await block.getByLabel('Motivo').fill(motive);
  if (note !== '') await block.getByLabel('Nota (opcional)').fill(note);
  await block.getByRole('button', { name: 'Confirmar anulación' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Proforma ${number} anulada` }))
    .toHaveText(`Proforma ${number} anulada: ${motive}. Sigue en el historial y su PDF se descarga igual.`);
  // The annulment modal closed the detail drawer: reopen the same row to read the voided facts (S9).
  await expect(modal).toHaveCount(0);
  await expect(quoteDetail(page)).toHaveCount(0);
  await page.getByRole('button', { name: `Ver la proforma ${number}`, exact: true }).click();
  const reopened = quoteDetail(page);
  await expect(reopened.getByRole('heading', { level: 2, name: number })).toBeVisible();
  return reopened;
}

// ---------------------------------------------------------------------------------
// El Almacén: su propia sesión y el selector de la sucursal para la que cotiza (S1, S3)
// ---------------------------------------------------------------------------------

/** Un segundo navegador sobre la sesión guardada del Almacén: la pantalla es suya y no de la sucursal. */
export async function warehousePage(browser: Browser, hash = '/#/proformas'): Promise<Page> {
  const context = await browser.newContext({ baseURL: origin, storageState: warehouseSessionState });
  const page = await context.newPage();
  await page.goto(hash);
  return page;
}

/** El selector de la sucursal para la que el Almacén cotiza: el único camino a su lista de precios. */
export function branchChooser(page: Page): Locator {
  return page.getByRole('group', { name: 'Elegir la sucursal para la que se cotiza' });
}

/** Elige la sucursal que se cotiza, como el operador: por el nombre que la pantalla publica. */
export async function chooseBranch(page: Page, name: string): Promise<void> {
  const chooser = branchChooser(page);
  await expect(chooser).toBeVisible();
  await chooser.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { level: 2, name: `Catálogo de ${name}` })).toBeVisible();
}
