import type { Locator, Page } from '@playwright/test';
import {
  approveTransfer, arrangeDispatchedBetweenBranches, arrangeRunStock, branchA, branchB, dispatchDirectShipment,
  dispatchTransfer, expect, origin, rejectTransfer, requestStockFor, test, warehouseRole, warehouseSessionState,
  type Session, type TransferRecord,
} from '../acta-despacho/harness';

/**
 * El arnés de la auditoría de despachos del Almacén (odd/tasks/auditoria-despachos.md, S1-S11).
 *
 * Reusa el arnés del acta tal cual —las sesiones que abrió el proyecto `sesiones`, el fixture `api` que
 * dispone una sesión por rol, el `test`/`expect` de Playwright, el stock de la corrida y los actos de
 * solicitar, aprobar, rechazar, despachar y enviar directo— y le agrega sólo lo que esta pantalla tiene de
 * propio: el hash de la sección, la lectura de su contrato (`GET /api/warehouse/transfers`,
 * `apps/api/docs/warehouse-transfer-audit.md`) y los renglones de su tabla.
 *
 * La pantalla es una lectura de la administración: no escribe nada. Cada prueba arma sus propias
 * transferencias con los actos reales del producto y contrasta lo que la tabla publica con la respuesta de
 * la API para el mismo filtro. Nunca contra una cifra congelada: la base es una sola y las otras suites
 * mueven transferencias, sucursales y catálogo mientras esta corre.
 */

export { branchA, branchB, expect, origin, test, warehouseRole, warehouseSessionState, type Session };

/** El hash propio de la sección: la pantalla se restaura desde él como toda sección del shell. */
export const auditHash = '#/auditoria-despachos';
/** El nombre exacto de la sección: el del botón de la navegación y el del `h1` de la pantalla. */
export const auditTitle = 'Auditoría de despachos';
/** La ruta de la lectura: la de todas las sucursales, sin un filtro que la estreche. */
export const auditPath = '/api/warehouse/transfers';

/** Las palabras con las que la pantalla dice que no escribe nada, una sola vez (S1). */
export const readonlyText = 'Solo lectura';

/**
 * Los verbos con los que el ciclo de la transferencia se escribe en el resto del producto (S1): esta
 * pantalla no ofrece ninguno. La lista es la del ciclo —aprobar, despachar, recibir, anular— más los dos
 * nombres con los que la bandeja de la sucursal rechaza y cancela un documento.
 */
export const cycleVerbs: readonly string[] = Object.freeze([
  'Aprobar', 'Despachar', 'Recibir', 'Anular', 'Cancelar', 'Rechazar', 'Guardar', 'Confirmar', 'Enviar',
]);

/** El nombre del único control que escribe algo fuera de la pantalla: la descarga del acta (S5). */
export const actaDownload = 'Descargar el acta (PDF)';

/**
 * La razón que la pantalla escribe al lado del botón deshabilitado, por estado (`warehouseActaState`): la
 * frase es del artefacto y la prueba la nombra una sola vez, así que un cambio de palabra se lee como el
 * cambio de contrato que es y no como una prueba que dejó de coincidir consigo misma.
 */
export const actaReasons: Readonly<Record<string, string>> = Object.freeze({
  pending: 'Pendiente de aprobación',
  approved: 'Aprobada, sin despachar',
  rejected: 'Rechazada: nunca salió',
  cancelled: 'Se anuló sin despachar',
  in_transit: 'Sin la fecha de despacho registrada',
  received: 'Sin la fecha de despacho registrada',
});

/** La razón de un estado, para comparar el texto que la pantalla publicó. */
export function waitingReason(status: string): string {
  const reason = actaReasons[status];
  if (reason === undefined) throw new Error(`el estado «${status}» no es uno que la pantalla nombre`);
  return reason;
}

// ---------------------------------------------------------------------------------
// El contrato: un renglón de la auditoría y la respuesta de una lectura
// ---------------------------------------------------------------------------------

/** Un renglón tal como el contrato lo publica (S4). `dispatched_at` falta cuando nunca se despachó. */
export interface AuditRecord {
  readonly id: string;
  readonly reference: string;
  readonly kind: 'request_stock' | 'send_to_warehouse' | 'direct_shipment';
  readonly status: 'pending' | 'approved' | 'rejected' | 'in_transit' | 'received' | 'cancelled';
  readonly origin_location_id: number;
  readonly origin_location_name: string;
  readonly destination_location_id: number;
  readonly destination_location_name: string;
  readonly created_at: string;
  readonly dispatched_at?: string;
  readonly line_count: string;
  readonly units: string;
}

export interface AuditAnswer {
  readonly page: number;
  readonly page_size: number;
  readonly status: string;
  readonly total_count: string;
  readonly records: readonly AuditRecord[];
}

/** Una lectura del contrato por la API del Almacén, en el filtro que la prueba nombra. */
export async function readAudit(session: Session, query = ''): Promise<AuditAnswer> {
  const reply = await session.request.get(`${auditPath}${query}`);
  if (reply.status() !== 200) {
    throw new Error(`GET ${auditPath}${query} respondió ${reply.status()}: ${await reply.text()}`);
  }
  return (await reply.json()) as AuditAnswer;
}

/**
 * Las referencias que la bandeja de la ubicación le publica al Almacén con ese estado: la lectura de la que
 * la auditoría es el complemento. Sirve para afirmar, sin describirla, que una transferencia entre dos
 * sucursales no figura entre las que el Almacén ve por su bandeja (S2).
 */
export async function participantReferences(session: Session, status: AuditRecord['status'],
): Promise<readonly string[]> {
  const references: string[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const reply = await session.request.get(`/api/transfers?page=${page}&page_size=25&status=${status}`);
    if (reply.status() !== 200) {
      throw new Error(`GET /api/transfers?status=${status} respondió ${reply.status()}: ${await reply.text()}`);
    }
    const body = (await reply.json()) as { records: readonly { reference: string }[] };
    references.push(...body.records.map(record => record.reference));
    if (body.records.length === 0) break;
  }
  return references;
}

// ---------------------------------------------------------------------------------
// El arreglo: las transferencias que la pantalla tiene que publicar
// ---------------------------------------------------------------------------------

export interface AuditSessions {
  readonly branch: Session;
  readonly other: Session;
  readonly warehouse: Session;
}

/** Una transferencia entre dos sucursales: el Almacén no es ni el origen ni el destino (S2). */
export async function arrangeForeignTransfer(sessions: AuditSessions): Promise<TransferRecord> {
  const between = await arrangeDispatchedBetweenBranches(
    { origin: sessions.other, destination: sessions.branch, warehouse: sessions.warehouse }, 2);
  return between.dispatched;
}

/** Los renglones del acta: uno despachado, uno aprobado y todavía sin salir, y uno rechazado (S5). */
export interface ActaRows {
  readonly variantId: number;
  readonly dispatched: TransferRecord;
  readonly waiting: TransferRecord;
  readonly rejected: TransferRecord;
}

/**
 * Las tres transferencias con las que se prueba la columna del acta: la misma ruta —una solicitud de la
 * sucursal al Almacén, que es su origen— en los tres estados que la regla distingue. La despachada tiene
 * papel; la pendiente y la rechazada no salieron nunca y el botón queda deshabilitado con su razón.
 */
export async function arrangeActaRows(sessions: AuditSessions): Promise<ActaRows> {
  const stock = await arrangeRunStock(sessions.warehouse, 25);
  const ask = (units: number) => requestStockFor(sessions.branch, sessions.warehouse.locationId,
    stock.variantId, units);
  const approved = await approveTransfer(sessions.warehouse, (await ask(2)).id);
  const dispatched = await dispatchTransfer(sessions.warehouse, approved.id);
  // La que espera el despacho de su origen: aprobada y todavía no salida. Es la que la pantalla publica con
  // el botón deshabilitado y la razón de su estado, y no la pendiente, que tiene otra razón.
  const waiting = await approveTransfer(sessions.warehouse, (await ask(3)).id);
  const rejected = await rejectTransfer(sessions.warehouse, (await ask(1)).id);
  return { variantId: stock.variantId, dispatched, waiting, rejected };
}

/**
 * La parrilla completa de la corrida: un renglón por caso que la pantalla tiene que distinguir.
 *
 * Engorda la lista porque esta pantalla no filtra por participante: es la única superficie donde un
 * renglón ajeno y uno propio se leen juntos, y por eso cada filtro se prueba estrechando la lista y
 * afirmando qué renglón sobrevive y cuál no.
 */
export interface AuditBoard {
  readonly variantId: number;
  readonly foreign: TransferRecord;
  readonly dispatched: TransferRecord;
  readonly waiting: TransferRecord;
  readonly rejected: TransferRecord;
  /** Un envío directo del Almacén a la otra sucursal, despachado: el único renglón con ese destino. */
  readonly arrival: TransferRecord;
}

export async function arrangeAuditBoard(sessions: AuditSessions): Promise<AuditBoard> {
  const foreign = await arrangeForeignTransfer(sessions);
  const acta = await arrangeActaRows(sessions);
  const arrival = await dispatchDirectShipment(sessions.warehouse, sessions.other.locationId,
    [{ variantId: acta.variantId, quantity: 1 }]);
  return {
    variantId: acta.variantId, foreign, dispatched: acta.dispatched, waiting: acta.waiting,
    rejected: acta.rejected, arrival,
  };
}

// ---------------------------------------------------------------------------------
// El navegador: la sección, sus filtros y sus renglones
// ---------------------------------------------------------------------------------

/** La pantalla entera: la sección que el shell monta cuando la identidad es la del Almacén. */
export function auditRoot(page: Page): Locator {
  return page.locator('section.audit-workspace');
}

/** La tabla de la auditoría, por su nombre accesible (el título que la propia pantalla publica). */
export function auditList(page: Page): Locator {
  return page.getByRole('table', { name: /Todas las transferencias/ });
}

/** El aviso de que ningún renglón coincide con los filtros puestos. */
export function emptyNotice(page: Page): Locator {
  return auditRoot(page).locator('.audit-empty');
}

/** La negativa de la pantalla a la lectura: el único `alert` que publica sin filtros puestos. */
export function problemAlert(page: Page): Locator {
  return auditRoot(page).locator('[role="alert"]').first();
}

/** El texto sin sus espacios: la comparación no depende de cómo el JSX separe sus líneas. */
export function squash(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Espera a que la lectura haya terminado: la tabla, el aviso de lista vacía o la negativa. Es el idioma del
 * libro y del consolidado, y nunca un tiempo fijo: lo que se espera es el estado real de la pantalla.
 */
export async function awaitAudit(page: Page): Promise<void> {
  const ready = auditList(page).or(emptyNotice(page)).or(problemAlert(page));
  await expect(ready).toBeVisible();
  if (await problemAlert(page).isVisible()) {
    throw new Error(`la pantalla rechazó la lectura de la auditoría: ${squash(await problemAlert(page).innerText())}`);
  }
}

/** Abre la sección por su hash, como el operador la restaura, y espera su lista. */
export async function openAudit(page: Page): Promise<void> {
  await page.goto(`/${auditHash}`);
  await expect(page.getByRole('heading', { level: 1, name: auditTitle })).toBeVisible();
  await awaitAudit(page);
}

/** El renglón de una transferencia, nombrado por la referencia que la tabla imprime. */
export function auditRow(page: Page, reference: string): Locator {
  return auditList(page).getByRole('row').filter({ hasText: reference });
}

/** Los renglones de la página, sin el encabezado de la tabla. */
export function shownRows(page: Page): Locator {
  return auditList(page).locator('tbody tr');
}

/** El total que la pantalla publica: el del conjunto filtrado entero, nunca el largo de la página (S8). */
export async function shownTotal(page: Page): Promise<number | null> {
  const count = auditRoot(page).locator('.audit-list-count');
  if (await count.count() === 0) return null;
  const written = /^(\d+)/.exec(squash(await count.first().innerText()));
  return written === null ? null : Number(written[1]);
}

/**
 * El total de una lista que ya terminó de leerse: el de la tabla, o `0` cuando la pantalla publicó su aviso
 * de lista vacía. Mientras la lectura está en vuelo no hay ni tabla ni aviso, y la respuesta es `null`: es el
 * idioma con el que una prueba espera el estado real —`expect.poll` sobre este valor— en vez de un tiempo
 * fijo.
 */
export async function settledTotal(page: Page): Promise<number | null> {
  if (await emptyNotice(page).isVisible()) return 0;
  return shownTotal(page);
}

/** Una celda nombrada de un renglón, por la etiqueta que la columna publica. */
export function auditCell(row: Locator, label: string): Locator {
  return row.locator(`td[data-label="${label}"]`);
}

// ---------------------------------------------------------------------------------
// Los filtros de la pantalla (S6, S7)
// ---------------------------------------------------------------------------------

/** El formulario de filtros, por el nombre con el que la pantalla lo titula. */
export function auditFilters(page: Page): Locator {
  return page.getByRole('form', { name: 'Filtros de la auditoría de despachos' });
}

/** El selector del estado: las seis palabras del contrato y «Todos» (S6). */
export function statusFilter(page: Page): Locator {
  return auditFilters(page).getByLabel('Estado', { exact: true });
}

/** Los dos selectores de sucursal. La pantalla los llama «Sucursal de origen» y «Sucursal de destino». */
export function originFilter(page: Page): Locator {
  return auditFilters(page).getByLabel('Sucursal de origen', { exact: true });
}

export function destinationFilter(page: Page): Locator {
  return auditFilters(page).getByLabel('Sucursal de destino', { exact: true });
}

/**
 * Los dos días del rango de creación, tal como el operador los escribe en un control de fecha (S7).
 *
 * Son las etiquetas que la pantalla ya publicaba, y siguen siendo únicas: el segundo rango —el de despacho—
 * nombra sus extremos «Inicial» y «Final», así que ninguna de estas dos consultas se vuelve ambigua por el
 * par nuevo.
 */
export function fromFilter(page: Page): Locator {
  return auditFilters(page).getByLabel('Desde', { exact: true });
}

export function untilFilter(page: Page): Locator {
  return auditFilters(page).getByLabel('Hasta', { exact: true });
}

/**
 * Los dos días del rango de despacho (S12): el par independiente que filtra por la fecha en que la
 * transferencia salió. Cada rango es además un grupo con su propio nombre accesible, para poder afirmar a
 * cuál de los dos pertenece un control sin depender de las etiquetas.
 */
export function creationWindow(page: Page): Locator {
  return auditFilters(page).getByRole('group', { name: 'Fecha de creación' });
}

export function dispatchWindow(page: Page): Locator {
  return auditFilters(page).getByRole('group', { name: 'Fecha de despacho' });
}

export function dispatchedFromFilter(page: Page): Locator {
  return dispatchWindow(page).getByLabel('Inicial', { exact: true });
}

export function dispatchedUntilFilter(page: Page): Locator {
  return dispatchWindow(page).getByLabel('Final', { exact: true });
}

/** El acto de limpiar: vuelve a la lista sin filtros y a su primera página. */
export function resetFilters(page: Page): Locator {
  return auditFilters(page).getByRole('button', { name: 'Limpiar filtros' });
}

/**
 * El día del calendario boliviano de un instante, con la forma con la que el filtro lo escribe
 * (`YYYY-MM-DD`). El rango de la pantalla son días de Bolivia y no del reloj del servidor (S7), así que la
 * prueba nombra sus días con el mismo calendario que el contrato.
 */
export function boliviaDay(when: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(when);
}

/** El día de la pantalla —`DD/MM/YYYY`— para buscar la fecha que un renglón imprime. */
export function boliviaDayLabel(day: string): string {
  const [year, month, date] = day.split('-');
  return `${date}/${month}/${year}`;
}

/** Un día del calendario boliviano corrido tantos días como se pida, hacia atrás o hacia adelante. */
export function shiftBoliviaDay(day: string, days: number): string {
  const at = Date.parse(`${day}T12:00:00-04:00`);
  return boliviaDay(new Date(at + days * 86_400_000));
}

// ---------------------------------------------------------------------------------
// La descarga del acta y lo que la pantalla NO ofrece
// ---------------------------------------------------------------------------------

/** La celda del acta de un renglón: la única acción de esta pantalla (S1, S5). */
export function actaCell(row: Locator): Locator {
  return row.locator('td[data-label="Acta"]');
}

/** Las lecturas que la pantalla hizo de su propio contrato, para afirmar qué NO salió del navegador. */
export function watchAuditReads(page: Page): { reads(): string[]; stop(): void } {
  const seen: string[] = [];
  const listener = (request: { url(): string }) => {
    const url = request.url();
    if (url.includes(auditPath)) seen.push(url);
  };
  page.on('request', listener);
  return { reads: () => [...seen], stop: () => page.off('request', listener) };
}

/** Los nombres accesibles de los botones de la pantalla, con sus espacios normalizados. */
export async function buttonNames(root: Locator): Promise<readonly string[]> {
  return root.getByRole('button').evaluateAll(nodes => nodes.map(node =>
    (node.getAttribute('aria-label') ?? node.textContent ?? '').replace(/\s+/g, ' ').trim()));
}

/** Los `href` de los enlaces de la pantalla: el acta es el único enlace que la sección publica (S5). */
export async function linkTargets(root: Locator): Promise<readonly string[]> {
  return root.getByRole('link').evaluateAll(nodes => nodes.map(node => node.getAttribute('href') ?? ''));
}

export type { TransferRecord };
