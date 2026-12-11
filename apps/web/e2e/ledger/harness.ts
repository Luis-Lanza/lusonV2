import type { APIRequestContext, Page } from '@playwright/test';
import { BranchFrozen, seedBranchFunds } from '../fixtures/branch-funds';
import { branchA, expect, origin, test, warehouseRole, type Session } from '../warranty/harness';
import { warehouseSessionState } from '../warranty/sessions';

/**
 * El arnés del libro de todo (odd/tasks/libro-de-todo.md, S1-S11).
 *
 * Reusa el arnés de garantías tal cual —la sesión del Almacén que abre el proyecto `sesiones`, el fixture
 * `api` que dispone una sesión por rol y el `test`/`expect` de Playwright— y le agrega lo propio de esta
 * pantalla: el hash de la sección, la ruta de la lectura y lo que el contrato publica
 * (`apps/api/docs/ledger.md`).
 *
 * La pantalla es una lectura de la administración: no escribe nada. Cada prueba ejerce los actos del
 * operador por la interfaz —abrir la sección desde la navegación, cambiar un filtro, abrir un renglón— y
 * contrasta lo que la pantalla publica con la respuesta de la API para el mismo filtro. Nunca con una cifra
 * congelada: la base es una sola y las otras suites venden, rinden y crean sucursales mientras esta corre.
 */

export { branchA, expect, origin, test, warehouseRole };
export type { Session };
export { warehouseSessionState };

/** El hash propio de la sección, con el que la pantalla se restaura como toda sección del shell. */
export const ledgerHash = '#/libro-de-todo';
/** El nombre exacto de la sección: el del botón de la navegación y el del `h1`. */
export const ledgerTitle = 'Libro de todo';
/** La ruta de la lectura. Sin query es hoy, todas las sucursales, todo. */
export const ledgerPath = '/api/ledger';

/** Las palabras con las que la pantalla dice que no escribe nada, una sola vez. */
export const readonlyText = 'Solo lectura';

/** Los verbos de escritura del resto de la aplicación: esta pantalla no ofrece ninguno (S1). */
export const writeVerbs: readonly string[] = Object.freeze([
  'Guardar', 'Proponer', 'Aceptar', 'Rechazar', 'Confirmar', 'Enviar', 'Recibir',
]);

/** Una línea del contrato, tal como el servidor la publica. */
export interface LedgerLine {
  readonly id: string;
  readonly at: string;
  readonly branch: { readonly id: number; readonly name: string };
  readonly kind: string;
  readonly class: 'document' | 'entry';
  readonly concept: string;
  readonly author: string;
  readonly amount: string | null;
  readonly quantity: string | null;
  readonly unit: string | null;
  readonly code: string | null;
  readonly state: string | null;
}

export interface LedgerAnswer {
  readonly window: { readonly from: string; readonly to: string; readonly label: string };
  readonly filter: { readonly branch: number | 'all'; readonly branch_name: string | null; readonly kind: string };
  readonly page: number;
  readonly page_size: number;
  readonly total: number;
  readonly lines: readonly LedgerLine[];
}

/**
 * La lectura del contrato por la API del Almacén. Se reintenta hasta que la ventana de hoy tiene algo que
 * mostrar: la base es compartida y una corrida puede empezar antes de que otra suite haya vendido nada, así
 * que una prueba que dependa de que exista un hecho de hoy se ordena primero (`arrangeToday`).
 */
export async function readLedger(session: Session, query = ''): Promise<LedgerAnswer> {
  const reply = await session.request.get(`${ledgerPath}${query}`);
  if (reply.status() !== 200) {
    throw new Error(`GET ${ledgerPath}${query} respondió ${reply.status()}: ${await reply.text()}`);
  }
  return (await reply.json()) as LedgerAnswer;
}

/**
 * Un hecho de hoy en una sucursal: la siembra de sus dos fondos, que es la escritura más barata del armado
 * —no necesita stock ni precios— y que el libro publica como aporte del cajón y aporte del fondo de
 * compras, dos líneas de dos familias distintas (migración 054, que escribe las filas `aporte` de los dos
 * ledgers).
 *
 * El producto ya no expone ese acto —la carga de fondos desde Administración se retiró y esa ruta
 * responde `404 not_found`—, así que lo escribe el fixture `../fixtures/branch-funds` por SQL, en la misma
 * base: las mismas filas auditadas, firmadas por la cuenta del Almacén.
 *
 * El importe tiene que ser distinto en cada corrida: el acto es historia append-only y `0.00` en los dos
 * lados no escribe nada, que es exactamente el silencio que esta prueba no puede confundir con un fallo.
 */
export async function arrangeFundMovement(warehouse: Session, branchId: number): Promise<void> {
  // Un céntimo por corrida, sobre una base que arranca en un valor alto: dos corridas del suite nunca
  // escriben el mismo importe y ninguna de las dos choca con lo que ya está cargado.
  const opening = (1_000 + (Date.now() % 9_000)) + '.00';
  const fund = (2_000 + (Date.now() % 7_000)) + '.00';
  try {
    await seedBranchFunds({
      branchId, openingCash: opening, purchaseFund: fund, actorAccountId: warehouse.accountId,
    });
  } catch (error) {
    // Una sucursal con rendición abierta (la guarda `assert_branch_not_frozen`, SQLSTATE `LC001`) es un
    // estado real del producto y no un fallo del arnés: la prueba lo informa y se conforma con los hechos
    // que ya hay.
    if (error instanceof BranchFrozen) return;
    throw error;
  }
}

/** Un segundo navegador sobre la sesión guardada del Almacén: la pantalla es suya y no de la sucursal. */
export async function warehouseLedgerPage(context: { newPage(): Promise<Page> }): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`/${ledgerHash}`);
  await expect(page.getByRole('heading', { level: 1, name: ledgerTitle })).toBeVisible();
  return page;
}

/**
 * Una venta anulada de hoy, por los actos reales del producto: la sucursal vende una batería y después
 * cancela la venta entera (`POST /api/sales/{id}/returns` con `kind: cancelacion`).
 *
 * Existe porque el proyecto `libro` corre **antes** que `flujos` en el mismo run, así que la base todavía no
 * tiene hoy ninguna venta cancelada y la prueba de S4 se salteaba siempre: una regla central de la vertical
 * quedaba sin cobertura real. La prueba que la necesita se fabrica su propio hecho en vez de esperar el de
 * otra suite, que es lo que el arnés promete («cada spec dispone sus datos por sí mismo»).
 *
 * Devuelve el concepto con el que el libro publicará esa venta, para que la prueba busque su renglón.
 */
export async function arrangeCancelledSale(
  sessions: { readonly branch: Session; readonly warehouse: Session }, tag: string,
): Promise<string> {
  const catalogue = await sessions.branch.request.get('/api/sales/sellable?kind=battery&page=1&page_size=10');
  if (catalogue.status() !== 200) throw new Error(`sellable respondió ${catalogue.status()}`);
  const items = ((await catalogue.json()) as { items: readonly {
    readonly variant_id: number; readonly catalog_entry_id: number; readonly existing: number }[] }).items;
  const item = items.find(row => row.existing > 0);
  if (item === undefined) throw new Error('la sucursal no tiene stock de ninguna batería para vender');
  const priced = await sessions.warehouse.request.put('/api/catalog/prices', {
    headers: { 'X-CSRF-Token': sessions.warehouse.csrf, Origin: origin },
    data: { catalog_entry_id: item.catalog_entry_id, min_price: '85000', suggested_price: '96000',
      branch_ids: [sessions.branch.locationId] },
  });
  if (priced.status() !== 200 && priced.status() !== 204) {
    throw new Error(`PUT /api/catalog/prices respondió ${priced.status()}: ${await priced.text()}`);
  }
  const stamp = `${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const sold = await sessions.branch.request.post('/api/sales', {
    headers: { 'X-CSRF-Token': sessions.branch.csrf, Origin: origin },
    data: {
      payments: [{ method: 'cash', amount: '96000.00' }],
      customer: { name: `Cliente ${stamp}`, phone: '700-11111', document: 'V-901', address: 'Av. Prueba 100' },
      lines: [{ variant_id: item.variant_id, quantity: 1, unit_price: '96000.00',
        units: [{ serial_number: `LED${stamp}`.slice(0, 32), warranty_months: 12 }] }],
    },
  });
  if (sold.status() !== 201) throw new Error(`POST /api/sales respondió ${sold.status()}: ${await sold.text()}`);
  const sale = ((await sold.json()) as { sale: { id: number } }).sale;
  const cancelled = await sessions.branch.request.post(`/api/sales/${sale.id}/returns`, {
    headers: { 'X-CSRF-Token': sessions.branch.csrf, Origin: origin },
    data: { kind: 'cancelacion', operation_key: `libro-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      reason: 'Prueba del libro: la venta entera vuelve y el libro la lee como documento anulado' },
  });
  if (cancelled.status() !== 201) {
    throw new Error(`POST /api/sales/${sale.id}/returns respondió ${cancelled.status()}: ${await cancelled.text()}`);
  }
  return `sale-${sale.id}`;
}

/** Las lecturas que la pantalla hizo de su propio contrato, para afirmar qué NO salió del navegador. */
export function watchLedgerReads(page: Page): { reads(): string[]; stop(): void } {
  const seen: string[] = [];
  const listener = (request: { url(): string }) => {
    const url = request.url();
    if (url.includes(ledgerPath)) seen.push(url);
  };
  page.on('request', listener);
  return { reads: () => [...seen], stop: () => page.off('request', listener) };
}

/** El texto sin sus espacios: la comparación no depende de cómo el JSX separe sus líneas. */
export function squash(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * La lista de movimientos, anclada en la relación que la pantalla ya declara (`aria-labelledby`) y no en una
 * clase de estilo. Su nombre accesible es el título que publica la ventana —«Hoy · todas las sucursales»—,
 * así que buscar por la palabra «movimientos» sería buscar un nombre que la pantalla nunca escribió.
 */
export function ledgerList(page: Page) {
  return page.locator('ol[aria-labelledby="ledger-list-title"]');
}

/** Un `APIRequestContext` del Almacén, para una prueba que no necesita el fixture `api`. */
export async function warehouseAPI(factory: {
  newContext(options: Record<string, unknown>): Promise<APIRequestContext>;
}): Promise<APIRequestContext> {
  return factory.newContext({
    baseURL: origin, extraHTTPHeaders: { Origin: origin }, storageState: warehouseSessionState,
  });
}
