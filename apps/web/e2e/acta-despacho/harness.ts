import { readFile } from 'node:fs/promises';
import type { APIResponse, Locator, Page } from '@playwright/test';
import {
  approveTransfer, arrangeDirectShipment, arrangeRunStock, cancelTransfer, dispatchTransfer,
  operationKey, receiveTransfer, type RunStock, type Session, type TransferRecord,
} from '../transfers/harness';

/**
 * El arnés del acta de despacho (odd/tasks/acta-de-despacho.md, T6): el papel que se baja, quién lo
 * puede bajar, lo que la transferencia todavía no tiene antes del despacho y el acta larga que pagina.
 *
 * Reusa el arnés de transferencias tal cual —las sesiones que abrió el proyecto `sesiones`, el fixture
 * `api` que dispone una sesión por rol, el `test` y el `expect` de Playwright, el stock de la corrida y
 * los actos de aprobar, despachar, recibir y cancelar— y le agrega sólo lo que el acta tiene de propio:
 * la descarga por la ruta pública (`GET /api/transfers/{id}/dispatch-act.pdf`), los hechos que la
 * transferencia publica de su despacho (`activity`) y la lectura del PDF servido.
 *
 * Nada de acá importa módulos de la aplicación: el papel se lee de los bytes que el servidor devolvió y
 * la pantalla de sus roles accesibles, así que una prueba no puede pasar por coincidir con el código que
 * revisa. El PDF se sirve sin comprimir (S13), así que sus hojas y su texto se leen del propio archivo:
 * `/Type /Page` es una hoja y «Página X de Y» el pie que la numera.
 */

export {
  arrangeRunStock, backToTransfers, branchA, branchB, branchBSession, expect, filterTransfers,
  openTransfer, openTransferList, origin, test, warehouseRole, warehouseSessionState, type RunStock,
  type Session, type TransferKind, type TransferRecord, type TransferStatus,
} from '../transfers/harness';

// ---------------------------------------------------------------------------------
// Datos únicos: dos corridas de la suite nunca chocan en un producto, un proveedor ni una nota
// ---------------------------------------------------------------------------------

let sequence = 0;

function stamp(): string {
  sequence += 1;
  return `${Date.now().toString(36)}${sequence}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
}

// ---------------------------------------------------------------------------------
// El contrato que el servidor publica: la transferencia, su despachante y el acta
// ---------------------------------------------------------------------------------

/**
 * Una entrada de la actividad personal de la transferencia, con los seis campos que el contrato
 * publica (`apps/api/docs/personal-transfer-activity.md`): quién la hizo, desde qué ubicación y
 * cuándo. El despachante del acta es la entrada `dispatch` y ninguna otra cosa.
 */
export interface ActivityEntry {
  readonly category: string;
  readonly action: string;
  readonly actor: { readonly account_id: string; readonly username: string; readonly display_name: string };
  readonly location_id: number;
  readonly location_name: string;
  readonly recorded_at: string;
}

/** El detalle que el servidor publica: el documento más la actividad personal, si la hay. */
export interface ActRecord extends TransferRecord {
  readonly activity?: readonly ActivityEntry[];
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
  if (reply.status() !== 200) throw new Error(`GET ${path} respondió ${reply.status()}: ${await reply.text()}`);
  return json<T>(reply, `GET ${path}`);
}

async function send<T>(session: Session, method: 'post' | 'put', path: string, body: unknown,
  expected: number): Promise<T> {
  const reply = await session.request[method](path, { headers: { 'X-CSRF-Token': session.csrf }, data: body });
  if (reply.status() !== expected) {
    throw new Error(`${method.toUpperCase()} ${path} respondió ${reply.status()} en vez de ${expected}: ${await reply.text()}`);
  }
  return json<T>(reply, `${method.toUpperCase()} ${path}`);
}

/** La ruta del acta de una transferencia: el cuarto documento de la casa, junto a la proforma. */
export function actaPath(id: string): string {
  return `/api/transfers/${id}/dispatch-act.pdf`;
}

/** Lo que el servidor contestó a una descarga: el sobre JSON de un rechazo o el PDF entero. */
export interface ActAnswer {
  readonly status: number;
  readonly contentType: string;
  readonly disposition: string;
  readonly bytes: Buffer;
  /** Los mismos bytes como texto latino: el PDF se sirve sin comprimir y así se lee su contenido. */
  readonly paper: string;
}

/** Una descarga por la ruta pública, con la sesión del rol y sin seguir ningún atajo de la pantalla. */
export async function downloadAct(session: Session, id: string): Promise<ActAnswer> {
  const reply = await session.request.get(actaPath(id));
  const bytes = await reply.body();
  const headers = reply.headers();
  return {
    status: reply.status(),
    contentType: (headers['content-type'] ?? '').split(';')[0]?.trim() ?? '',
    disposition: headers['content-disposition'] ?? '',
    bytes,
    paper: bytes.toString('latin1'),
  };
}

/** El sobre de un rechazo, normalizado: el cuerpo JSON que la casa publica para todo error. */
export function refusalBody(answer: ActAnswer): string {
  try {
    return JSON.stringify(JSON.parse(answer.paper) as unknown);
  } catch {
    throw new Error(`la respuesta ${answer.status} no es el sobre JSON de la casa: ${answer.paper.slice(0, 120)}`);
  }
}

/**
 * El rechazo del acta: `404 not_found`, el mismo que una transferencia inexistente (S5). Nunca un
 * 403, que confirmaría a un tercero que la transferencia existe.
 */
export function expectActRefused(answer: ActAnswer, reason = ''): void {
  const why = reason === '' ? '' : ` (${reason})`;
  if (answer.status !== 404) {
    throw new Error(`el acta respondió ${answer.status} en vez de 404${why}: ${answer.paper.slice(0, 200)}`);
  }
  if (answer.contentType !== 'application/json') {
    throw new Error(`el rechazo del acta se sirvió como «${answer.contentType}» y no como JSON${why}`);
  }
  if (refusalBody(answer) !== '{"error":"not_found"}') {
    throw new Error(`el rechazo del acta no es not_found${why}: ${refusalBody(answer)}`);
  }
}

/** El número de hojas del PDF: cada hoja es un objeto `/Type /Page` del documento. */
export function paperSheets(bytes: Buffer): number {
  return (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
}

/** El pie de cada hoja: el «Página X de Y» que la numera. */
export function paperCounters(bytes: Buffer): readonly { readonly page: number; readonly total: number }[] {
  return [...bytes.toString('latin1').matchAll(/Página (\d+) de (\d+)/g)]
    .map(match => ({ page: Number(match[1]), total: Number(match[2]) }));
}

/** El detalle leído por el contrato, con la actividad que dice quién despachó. */
export async function actRecord(session: Session, id: string): Promise<ActRecord> {
  return read<ActRecord>(session, `/api/transfers/${id}`);
}

/** El despachante que la transferencia publica: la única entrada `dispatch` de su actividad. */
export function dispatcherOf(record: ActRecord): ActivityEntry {
  const entry = (record.activity ?? []).find(item => item.action === 'dispatch');
  if (entry === undefined) {
    throw new Error(`la transferencia ${record.reference} no publica quién la despachó`);
  }
  return entry;
}

/**
 * El nombre con el que el acta firma la línea del despachante: el nombre visible de la cuenta o, si no
 * tiene, su usuario (`apps/api/docs/acta-de-despacho.md`, «Who dispatched»). Las cuentas que crea la
 * instalación nacen sin nombre visible, así que lo normal en esta suite es el usuario, y una prueba
 * puede afirmar cuál de los dos imprimió el papel en vez de suponerlo.
 */
export function dispatchedBy(entry: ActivityEntry): string {
  const name = entry.actor.display_name.trim();
  return name === '' ? entry.actor.username.trim() : name;
}

// ---------------------------------------------------------------------------------
// El arreglo: la transferencia en cada estado que el acta distingue
// ---------------------------------------------------------------------------------

export interface ActSessions { readonly branch: Session; readonly warehouse: Session }

/** Una transferencia de la sucursal al Almacén, aprobada y todavía sin despachar (S1). */
export interface ArrangedShipment {
  readonly product: RunStock;
  readonly units: number;
  readonly pending: TransferRecord;
  readonly approved: TransferRecord;
}

/**
 * El envío que la sucursal propone al Almacén y que el Almacén aprueba: la sucursal es el origen físico
 * y el despacho es suyo. Las unidades llegan a la sucursal con el envío directo del Almacén, que es el
 * mismo camino con el que la suite de transferencias le da stock propio a una sucursal.
 */
export async function arrangeApprovedShipment(sessions: ActSessions, units: number): Promise<ArrangedShipment> {
  const product = await arrangeRunStock(sessions.warehouse, units + 2);
  await arrangeDirectShipment({ variantId: product.variantId }, sessions, units);
  const pending = await send<TransferRecord>(sessions.branch, 'post', '/api/transfers', {
    kind: 'send_to_warehouse', counterparty_location_id: sessions.warehouse.locationId,
    retry_key: operationKey('acta-envio'),
    items: [{ variant_id: product.variantId, quantity: String(units) }],
  }, 201);
  const approved = await approveTransfer(sessions.warehouse, pending.id);
  return { product, units, pending, approved };
}

/** La misma transferencia ya despachada por su origen: el acta existe desde acá (S1). */
export async function arrangeDispatchedShipment(sessions: ActSessions, units: number): Promise<ArrangedShipment & {
  readonly dispatched: TransferRecord;
}> {
  const arrangement = await arrangeApprovedShipment(sessions, units);
  const dispatched = await dispatchTransfer(sessions.branch, arrangement.approved.id);
  return { ...arrangement, dispatched };
}

/**
 * Una solicitud entre dos sucursales: el destino pide y el origen aprueba y despacha. Es la única
 * configuración en la que el Almacén no es parte y sin embargo audita el despacho (S5), así que es la
 * que prueba las tres audiencias del acta.
 */
export interface ArrangedBetweenBranches {
  readonly product: RunStock;
  readonly units: number;
  readonly dispatched: TransferRecord;
}

export async function arrangeDispatchedBetweenBranches(
  sessions: { readonly origin: Session; readonly destination: Session; readonly warehouse: Session },
  units: number,
): Promise<ArrangedBetweenBranches> {
  const product = await arrangeRunStock(sessions.warehouse, units + 2);
  await arrangeDirectShipment({ variantId: product.variantId },
    { branch: sessions.origin, warehouse: sessions.warehouse }, units);
  const pending = await send<TransferRecord>(sessions.destination, 'post', '/api/transfers', {
    kind: 'request_stock', counterparty_location_id: sessions.origin.locationId,
    retry_key: operationKey('acta-entre-sucursales'),
    items: [{ variant_id: product.variantId, quantity: String(units) }],
  }, 201);
  const approved = await approveTransfer(sessions.origin, pending.id);
  const dispatched = await dispatchTransfer(sessions.origin, approved.id);
  return { product, units, dispatched };
}

/** Una solicitud de stock, sobre una variante que la corrida ya tiene en su origen. */
export async function requestStockFor(branch: Session, counterparty: number, variantId: number,
  units: number): Promise<TransferRecord> {
  return send<TransferRecord>(branch, 'post', '/api/transfers', {
    kind: 'request_stock', counterparty_location_id: counterparty,
    retry_key: operationKey('acta-solicitud'),
    items: [{ variant_id: variantId, quantity: String(units) }],
  }, 201);
}

export { approveTransfer, cancelTransfer, dispatchTransfer };

/**
 * El rechazo del Almacén, con el mismo cuerpo vacío que la aprobación: la decisión cubre el documento
 * completo y el rechazo no lleva motivo en el contrato.
 */
export async function rejectTransfer(warehouse: Session, id: string): Promise<TransferRecord> {
  return send<TransferRecord>(warehouse, 'post', `/api/transfers/${id}/reject`, {}, 200);
}

// ---------------------------------------------------------------------------------
// El acta larga: muchos productos de la corrida, su ingreso y el envío directo
// ---------------------------------------------------------------------------------

/** Las líneas y los nombres de una transferencia larga: lo que el papel tiene que imprimir entero. */
export interface LongAct {
  readonly names: readonly string[];
  readonly lines: readonly { readonly variantId: number; readonly quantity: number }[];
}

/**
 * Una corrida de productos propios con su stock en Almacén: el mismo camino de las pantallas de
 * catálogo, proveedores e ingresos, sin ningún atajo por la base. El nombre de cada producto lleva el
 * sello de la corrida, así que ninguna otra prueba los mueve ni los puede confundir.
 */
export async function arrangeManyProducts(warehouse: Session, count: number): Promise<LongAct> {
  const mark = stamp();
  const supplier = await send<{ readonly id: number }>(warehouse, 'post', '/api/suppliers', {
    name: `Proveedor acta ${mark}`, contact: '',
  }, 201);
  const names: string[] = [];
  const entryIDs: number[] = [];
  for (let index = 1; index <= count; index += 1) {
    const name = `Acta ${mark} ${String(index).padStart(3, '0')}`;
    const created = await send<{ readonly id: number }>(warehouse, 'post', '/api/catalog/other-products', {
      name, fields: [{ name: 'contenido', kind: 'number', unit: 'L', number: '1' }],
    }, 201);
    names.push(name);
    entryIDs.push(created.id);
  }
  await send<unknown>(warehouse, 'put', `/api/suppliers/${String(supplier.id)}/offers`,
    { catalog_entry_ids: entryIDs }, 200);
  const offered = await read<{ readonly items: readonly { readonly variant_id: number; readonly name: string }[] }>(
    warehouse, `/api/suppliers/${String(supplier.id)}/catalog?kind=other`);
  const lines = names.map(name => {
    const item = offered.items.find(row => row.name === name);
    if (item === undefined) throw new Error(`el producto «${name}» no figura en la oferta del proveedor`);
    return { variantId: item.variant_id, quantity: 1 };
  });
  await send<unknown>(warehouse, 'post', '/api/stock-entries', {
    operation_key: operationKey('acta-ingreso'), supplier_id: supplier.id,
    note: `Ingreso del acta larga ${mark}`,
    lines: lines.map(line => ({ variant_id: line.variantId, quantity: line.quantity })),
  }, 201);
  return { names, lines };
}

/** El envío directo del Almacén a una sucursal, creado y despachado: el acta de N líneas más corta. */
export async function dispatchDirectShipment(warehouse: Session, destination: number,
  lines: LongAct['lines']): Promise<ActRecord> {
  const created = await send<TransferRecord>(warehouse, 'post', '/api/transfers', {
    kind: 'direct_shipment', counterparty_location_id: destination,
    retry_key: operationKey('acta-directo'),
    items: lines.map(line => ({ variant_id: line.variantId, quantity: String(line.quantity) })),
  }, 201);
  const dispatched = await dispatchTransfer(warehouse, created.id);
  return read<ActRecord>(warehouse, `/api/transfers/${dispatched.id}`);
}

// ---------------------------------------------------------------------------------
// La pantalla: el bloque del acta en el detalle y la descarga desde su enlace
// ---------------------------------------------------------------------------------

export const actHeading = 'Acta de despacho';
export const actDownload = 'Descargar el acta (PDF)';
export const actBeforeDispatch = 'Antes de despachar la transferencia no hay papel que firmar: el acta se genera cuando la mercadería sale de la sucursal.';

/** El bloque del acta, por el nombre con el que la pantalla lo titula. */
export function actPanel(page: Page): Locator {
  return page.getByRole('region', { name: actHeading });
}

/** Uno de los cuatro hechos del bloque, por la etiqueta que el papel también imprime. */
export function actFact(panel: Locator, label: string): Locator {
  return panel.locator('dl > div').filter({ hasText: label });
}

/** El acta descargada por el botón: el archivo que el navegador guardó y la respuesta que lo sirvió. */
export interface DownloadedAct {
  readonly name: string;
  readonly contentType: string;
  readonly disposition: string;
  readonly bytes: Buffer;
}

/**
 * El acto de descargar: el enlace que la pantalla publica, el archivo que el navegador guarda y la
 * respuesta del servidor para esa misma ruta. La descarga vive en el directorio de artefactos de
 * Playwright, fuera del árbol de trabajo.
 */
export async function downloadActFromScreen(page: Page, link: Locator): Promise<DownloadedAct> {
  const href = await link.getAttribute('href');
  if (href === null) throw new Error('el enlace del acta no publica la ruta de su PDF');
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const path = await download.path();
  if (path === null) throw new Error('la descarga no dejó ningún archivo que leer');
  const served = await page.request.get(href);
  if (served.status() !== 200) {
    throw new Error(`GET ${href} respondió ${served.status()}: ${await served.text()}`);
  }
  const headers = served.headers();
  return {
    name: download.suggestedFilename(),
    contentType: (headers['content-type'] ?? '').split(';')[0]?.trim() ?? '',
    disposition: headers['content-disposition'] ?? '',
    bytes: await readFile(path),
  };
}
