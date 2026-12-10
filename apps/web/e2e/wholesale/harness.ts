import type { Browser, Locator, Page } from '@playwright/test';
import { arrangeEntry, assignOffers, createBattery, createSupplier } from '../entries/harness';
import { amountOf, cents, money, typed } from '../sales/harness';
import { expect, branchA, origin, test, warehouseRole, type Session } from '../warranty/harness';
import { warehouseSessionState } from '../warranty/sessions';

/**
 * El arnés de la venta mayorista (odd/tasks/venta-mayorista.md; S8 de odd/tasks/refactor-frontend.md):
 * el mostrador del Almacén, el registro de negocios con su historial, la cuenta corriente de un negocio
 * y el stock del Almacén que la venta mueve.
 *
 * Reusa lo que el árbol ya tiene en vez de repetirlo: el `test`/`expect`, la sesión del Almacén y el
 * fixture `api` del arnés de garantías (`../warranty/harness`), los formatos de monto del arnés de
 * ventas (`../sales/harness` — la venta mayorista imprime `Bs 96.000,00` con la misma función del
 * cliente) y los actos públicos de ingresos (`../entries/harness`): un proveedor, su producto y el
 * documento que le da stock al Almacén. Nada de acá importa módulos de la aplicación, así que una
 * prueba no puede pasar por coincidir con el código que revisa.
 *
 * El arreglo va por la API pública de la misma sesión (`apps/api/docs/wholesale-sales.md`,
 * `docs/wholesale-prices.md`, `docs/wholesale-businesses.md` y `docs/inventory-api.md`) y cubre sólo lo
 * que el flujo no ejercita: la batería con precio mayorista y stock propio, el negocio del registro y,
 * cuando la prueba no lo emite por la pantalla, el documento que después se cobra o se cancela. Todo
 * dato es único de la corrida, así que ninguna otra suite de la base puede tocar lo que ésta mide.
 */

export { amountOf, branchA, cents, expect, money, origin, test, typed, warehouseRole };
export type { Session };

// ---------------------------------------------------------------------------------
// La presentación del saldo del negocio: la pantalla del registro imprime `$ 96.000`
// ---------------------------------------------------------------------------------

/**
 * `$ 96.000` y `$ 96.000,50`: el formato con el que el registro publica el saldo de un negocio
 * (`formatPriceMoney` del módulo compartido de dinero, con el punto de miles y sin decimales cuando
 * no hay centavos). Vive en el cliente, así que la prueba lo compone acá y no lo lee de la aplicación.
 */
export function price(amount: string): string {
  const value = cents(amount);
  const fraction = value % 100n;
  const whole = (value / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return fraction === 0n ? `$ ${whole}` : `$ ${whole},${fraction.toString().padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------------
// Datos únicos: dos corridas de la suite nunca chocan en una marca, un negocio ni un motivo
// ---------------------------------------------------------------------------------

let sequence = 0;

function stamp(): string {
  sequence += 1;
  return `${Date.now().toString(36)}${sequence}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
}

/** El motivo de la cancelación, único por corrida para que ninguna otra fila lo diga. */
export function cancellationMotive(tag: string): string {
  return `Motivo T7 ${tag.toUpperCase()} ${stamp()}`;
}

// ---------------------------------------------------------------------------------
// La API de la misma sesión: el arreglo previo y la lectura de lo persistido
// ---------------------------------------------------------------------------------

async function read<T>(session: Session, path: string): Promise<T> {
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

/** El stock de una variante en un local, leído por el contrato de inventario que la pantalla lee. */
export interface StockRow {
  readonly variant_id: number;
  readonly existing: number;
  readonly reserved: number;
  readonly available: number;
}

/**
 * `GET /api/inventory`: el saldo que la venta descuenta. El local es un parámetro porque la prueba
 * mide las dos puntas a la vez —el Almacén baja y la sucursal no se mueve—, y las dos son la misma
 * lectura del mismo contrato.
 */
export async function stockAt(session: Session, locationId: number, search: string,
  variantId: number): Promise<StockRow> {
  const params = new URLSearchParams({
    location_id: String(locationId), kind: 'battery', search, page: '1', page_size: '10',
  });
  const page = await read<{ items: readonly StockRow[] }>(session, `/api/inventory?${params.toString()}`);
  const row = page.items.find(item => item.variant_id === variantId);
  if (row === undefined) {
    throw new Error(`la variante ${variantId} no aparece en el inventario del local ${locationId} `
      + `con la búsqueda «${search}»`);
  }
  return row;
}

// ---------------------------------------------------------------------------------
// El registro de negocios y el precio mayorista de la batería que se vende
// ---------------------------------------------------------------------------------

/** Una ficha del registro, con la forma que publica `docs/wholesale-businesses.md`. */
export interface BusinessRecord {
  readonly id: number;
  readonly name: string;
  readonly phone: string;
  readonly document: string;
  readonly address: string;
  readonly retired: boolean;
  readonly retired_at: string | null;
  readonly balance: string;
}

/** Un negocio nuevo del registro, con nombre único: la pantalla lo encuentra por su búsqueda. */
export async function arrangeBusiness(session: Session, tag: string): Promise<BusinessRecord> {
  const mark = stamp();
  return send<BusinessRecord>(session, 'post', '/api/wholesale/businesses', {
    name: `Negocio T7 ${tag.toUpperCase()} ${mark}`,
    phone: `7${mark.replace(/\D/g, '').slice(0, 6).padEnd(6, '0')}`,
    document: `NIT-${mark}`,
    address: `Av. T7 ${mark}`,
  }, 201);
}

/**
 * El negocio guardado, leído por el contrato con el saldo que la vista del servidor deriva. La búsqueda va
 * por el nombre único de la corrida: el registro de una base que ya corrió la suite es más largo que una
 * página, así que leer la primera página y buscar ahí dentro no sería una lectura.
 */
export async function businessRecord(session: Session,
  business: { readonly id: number; readonly name: string }): Promise<BusinessRecord> {
  const params = new URLSearchParams({ search: business.name, page: '1', page_size: '50' });
  const page = await read<{ businesses: readonly BusinessRecord[] }>(session,
    `/api/wholesale/businesses?${params.toString()}`);
  const row = page.businesses.find(candidate => candidate.id === business.id);
  if (row === undefined) {
    throw new Error(`el negocio ${business.id} no aparece en el registro con su propia búsqueda`);
  }
  return row;
}

/** Una fila de `GET /api/catalog/wholesale-prices`: la batería y el monto que el Almacén le fijó. */
interface WholesalePriceRow {
  readonly catalog_entry_id: number;
  readonly brand: string;
  readonly model: string;
  readonly wholesale_price: { readonly price: string } | null;
}

/**
 * El precio mayorista que el Almacén acaba de fijar, releído del listado: la prueba afirma el monto que
 * el servidor guardó y no el que creyó escribir, porque la venta copia ese monto a su línea.
 */
export async function wholesalePriceOf(session: Session, catalogEntryId: number,
  search: string): Promise<string> {
  const params = new URLSearchParams({ search, page: '1', page_size: '50' });
  const page = await read<{ rows: readonly WholesalePriceRow[] }>(session,
    `/api/catalog/wholesale-prices?${params.toString()}`);
  const row = page.rows.find(candidate => candidate.catalog_entry_id === catalogEntryId);
  if (row === undefined) throw new Error(`la batería ${catalogEntryId} no aparece en el listado mayorista`);
  if (row.wholesale_price === null) throw new Error(`la batería ${catalogEntryId} quedó sin precio mayorista`);
  return row.wholesale_price.price;
}

// ---------------------------------------------------------------------------------
// El arreglo del mostrador: una batería con precio mayorista y stock propio, y su negocio
// ---------------------------------------------------------------------------------

/** La batería que la corrida vende: su identidad, su nombre en pantalla y lo que cuesta una unidad. */
export interface DeskBattery {
  readonly variantId: number;
  readonly catalogEntryId: number;
  readonly brand: string;
  readonly model: string;
  readonly capacityAh: string;
  /** `CAR NS40ZL`: el nombre con el que el mostrador titula la fila y nombra sus campos. */
  readonly label: string;
  /** El precio mayorista que el servidor devolvió al guardarlo: el de la línea, congelado al emitir. */
  readonly unitPrice: string;
}

export interface ArrangedDesk {
  readonly business: BusinessRecord;
  readonly battery: DeskBattery;
}

/**
 * La batería y el negocio de la corrida, por los actos públicos que el producto ya publica: el catálogo
 * abre la batería (con una fila de saldo cero en cada local), el ingreso le da stock al Almacén, el
 * precio mayorista se fija con la escritura del Almacén y el negocio nace en el registro. Todo con
 * marca, modelo y nombre únicos, así que el stock que la prueba mide es sólo el de esta corrida y el
 * negocio arranca con saldo cero.
 */
export async function arrangeDesk(session: Session, tag: string, options: {
  readonly stock?: number;
  readonly unitPrice?: string;
} = {}): Promise<ArrangedDesk> {
  const stock = options.stock ?? 5;
  const unitPrice = options.unitPrice ?? '12400.00';
  const mark = stamp();
  const battery = await createBattery(session, {
    brand: `T7B${mark}`, model: `T7M${mark}`, capacityAh: '45', polarities: ['L'],
  });
  const variant = battery.variants[0];
  if (variant === undefined) throw new Error('el catálogo no devolvió la variante de la batería creada');
  const supplier = await createSupplier(session, `ZZZ T7 ${mark}`);
  await assignOffers(session, supplier.id, [battery.id]);
  await arrangeEntry(session, {
    supplierId: supplier.id,
    note: `Stock T7 ${mark}`,
    lines: [{ variantId: variant.id, quantity: stock }],
  });
  await send<{ readonly price: string }>(session, 'put', '/api/catalog/wholesale-prices', {
    catalog_entry_id: battery.id, price: unitPrice,
  }, 200);
  const stored = await wholesalePriceOf(session, battery.id, battery.model);
  const business = await arrangeBusiness(session, tag);
  const row = await stockAt(session, 1, battery.model, variant.id);
  // El ingreso tiene que haber dejado el stock exacto que la prueba pidió: si el número no está, la
  // medición de la caída de stock no probaría nada.
  if (row.available !== stock) {
    throw new Error(`el ingreso dejó ${row.available} unidades de ${battery.model} en el Almacén en vez de ${stock}`);
  }
  return {
    business,
    battery: {
      variantId: variant.id, catalogEntryId: battery.id,
      brand: battery.brand, model: battery.model, capacityAh: battery.capacity_ah,
      label: `${battery.brand} ${battery.model}`,
      unitPrice: stored,
    },
  };
}

/** El stock del Almacén de la batería de la corrida, por el nombre único con el que se la busca. */
export async function warehouseStockOf(session: Session, battery: DeskBattery): Promise<StockRow> {
  return stockAt(session, 1, battery.model, battery.variantId);
}

/**
 * Las dos lecturas de plata de una sucursal que la venta mayorista no puede mover
 * (`docs/wholesale-sales.md`: la plata mayorista no entra en la caja, el cierre ni las métricas de
 * ninguna sucursal). Son contratos que el servidor ya publica, no una forma interna de la base.
 */
export async function branchMoneyReadings(session: Session): Promise<unknown> {
  return {
    cash: await read(session, '/api/closings/cash-ledger'),
    metrics: await read(session, '/api/metrics?period=all'),
  };
}

// ---------------------------------------------------------------------------------
// El documento: la emisión, el cobro y la cancelación, por el contrato que el servidor publica
// ---------------------------------------------------------------------------------

export interface SaleLineRecord {
  readonly variant_id: number;
  readonly catalog_entry_id: number;
  readonly brand: string;
  readonly model: string;
  readonly quantity: number;
  readonly unit_price: string;
  readonly subtotal: string;
}

export interface CollectionRecord {
  readonly id: number;
  readonly sale_id: number;
  readonly amount: string;
  readonly method: 'cash' | 'card' | 'transfer';
  readonly collected_at: string;
  readonly registered_by_account_id: number;
}

/** Un documento mayorista con la forma que publica el contrato de detalle. */
export interface SaleRecord {
  readonly id: number;
  readonly number: string;
  readonly business: BusinessRecord;
  readonly status: 'issued' | 'cancelled';
  readonly total: string;
  readonly collected_at_issue: string;
  readonly collected: string;
  readonly balance: string;
  readonly issued_at: string;
  readonly issued_by: { readonly account_id: number; readonly display_name: string };
  readonly cancelled_at: string | null;
  readonly cancellation_motive: string;
  readonly lines: readonly SaleLineRecord[];
  readonly collections: readonly CollectionRecord[];
}

/** Una fila del historial de un negocio. */
export interface SaleSummaryRecord {
  readonly id: number;
  readonly number: string;
  readonly business_id: number;
  readonly business_name: string;
  readonly status: 'issued' | 'cancelled';
  readonly total: string;
  readonly collected: string;
  readonly balance: string;
  readonly issued_at: string;
  readonly cancelled_at: string | null;
  readonly cancellation_motive: string;
}

export interface SaleIssueDraft {
  readonly businessId: number;
  readonly collected: string;
  readonly lines: readonly { readonly variantId: number; readonly quantity: number }[];
}

/**
 * La venta que la prueba cobra o cancela, emitida por el contrato público: el documento es el arreglo,
 * nunca el acto que se ejerce. Si la prueba emite por la pantalla, el número lo lee de la pantalla y lo
 * busca en este historial.
 */
export async function arrangeSale(session: Session, draft: SaleIssueDraft): Promise<SaleRecord> {
  return send<SaleRecord>(session, 'post', '/api/wholesale/sales', {
    business_id: draft.businessId,
    collected_at_issue: draft.collected,
    lines: draft.lines.map(line => ({ variant_id: line.variantId, quantity: line.quantity })),
  }, 201);
}

/** Una entrega de plata contra una venta nombrada: el arreglo del cobro y de la deuda. */
export async function arrangeCollection(session: Session, saleId: number,
  payment: { readonly amount: string; readonly method: 'cash' | 'card' | 'transfer' }): Promise<CollectionRecord> {
  return send<CollectionRecord>(session, 'post', `/api/wholesale/sales/${saleId}/collections`, payment, 201);
}

/** El documento guardado, leído por el id con el que la pantalla lo publica. */
export async function saleRecord(session: Session, saleId: number): Promise<SaleRecord> {
  return read<SaleRecord>(session, `/api/wholesale/sales/${saleId}`);
}

/** La página del historial de un negocio, con el filtro que la pantalla usa. */
export async function saleHistory(session: Session, businessId: number,
  pageSize: 10 | 25 | 50 = 50): Promise<{ readonly sales: readonly SaleSummaryRecord[]; readonly total: number }> {
  return read(session, `/api/wholesale/sales?business_id=${businessId}&page=1&page_size=${pageSize}`);
}

/** La venta del historial que lleva ese número: el número que la pantalla acaba de publicar. */
export async function saleByNumber(session: Session, businessId: number,
  number: string): Promise<SaleSummaryRecord> {
  const history = await saleHistory(session, businessId);
  const row = history.sales.find(sale => sale.number === number);
  if (row === undefined) {
    throw new Error(`la venta ${number} no aparece en el historial del negocio ${businessId}`);
  }
  return row;
}

// ---------------------------------------------------------------------------------
// El navegador: la sesión del Almacén, su mostrador y su registro de negocios
// ---------------------------------------------------------------------------------

/** Un segundo navegador sobre la sesión guardada del Almacén: las dos pantallas son suyas. */
export async function warehousePage(browser: Browser, hash = '/#/venta-mayorista'): Promise<Page> {
  const context = await browser.newContext({ baseURL: origin, storageState: warehouseSessionState });
  const page = await context.newPage();
  await page.goto(hash);
  return page;
}

export async function openDesk(page: Page): Promise<void> {
  await page.goto('/#/venta-mayorista');
  await expect(page.getByRole('heading', { level: 1, name: 'Nueva venta mayorista' })).toBeVisible();
}

/** El negocio con el que la prueba vende, elegido de la lista que el mostrador publica. */
export function businessPick(page: Page, businessId: number): Locator {
  return page.locator(`button[data-business-id="${businessId}"]`);
}

export async function chooseBusiness(page: Page, business: BusinessRecord): Promise<void> {
  await page.getByLabel('Buscar negocio por nombre, documento o teléfono').fill(business.name);
  const pick = businessPick(page, business.id);
  await expect(pick).toHaveCount(1);
  await expect(pick).toContainText(business.name);
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  // El mostrador repite a quién le vende y cuánto arrastra: el negocio es el de la corrida.
  await expect(page.locator('p.wholesale-note')).toContainText(`Vendés a ${business.name}`);
}

/** El catálogo mayorista del Almacén: sólo las baterías con precio, con su stock propio. */
export function cataloguePanel(page: Page): Locator {
  return page.getByRole('region', { name: 'Baterías con precio mayorista' });
}

/** La fila de la batería en el catálogo, por la variante que la fila declara. */
export function catalogueRow(page: Page, variantId: number): Locator {
  return cataloguePanel(page).locator(`tr[data-variant-id="${variantId}"]`);
}

/** La venta en curso: las líneas del documento que se está armando. */
export function cartPanel(page: Page): Locator {
  return page.getByRole('region', { name: 'Venta en curso' });
}

export function cartRow(page: Page, variantId: number): Locator {
  return cartPanel(page).locator(`tr[data-variant-id="${variantId}"]`);
}

/** El campo de cantidad de la línea, tal como el carrito lo nombra. */
export function quantityField(page: Page, battery: DeskBattery): Locator {
  return cartPanel(page).getByLabel(`Cantidad de ${battery.label}`);
}

/**
 * El acto de agregar la batería: el mostrador filtra el catálogo por el modelo y la fila nace con una
 * unidad al precio mayorista, que no se escribe en la venta.
 */
export async function addToSale(page: Page, battery: DeskBattery): Promise<void> {
  await page.getByLabel('Buscar batería').fill(battery.model);
  const row = catalogueRow(page, battery.variantId);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(battery.label);
  await expect(row).toContainText(`${battery.capacityAh} Ah`);
  await expect(row).toContainText(money(battery.unitPrice));
  await row.getByRole('button', { name: `Agregar ${battery.label}` }).click();
  await expect(quantityField(page, battery)).toHaveValue('1');
  await expect(cartRow(page, battery.variantId)).toContainText('del catálogo');
}

/** La cantidad que la venta lleva de esa batería: el único número que el operador escribe de la línea. */
export async function setQuantity(page: Page, battery: DeskBattery, quantity: number): Promise<void> {
  await quantityField(page, battery).fill(String(quantity));
  await expect(quantityField(page, battery)).toHaveValue(String(quantity));
}

/** El panel del cobro: el total, lo cobrado ahora, lo que queda a deber y la confirmación. */
export function moneyPanel(page: Page): Locator {
  return page.getByRole('region', { name: 'Cobro de hoy' });
}

/** El total de la venta, como el panel del cobro lo imprime. */
export function totalFigure(page: Page): Locator {
  return moneyPanel(page).locator('dl.pos-totals > div').filter({ hasText: 'Total de la venta' })
    .locator('dd');
}

/** Lo que queda a deber, como el panel del cobro lo imprime. */
export function debtFigure(page: Page): Locator {
  return moneyPanel(page).locator('dl.pos-totals > div').filter({ hasText: 'Queda a deber' })
    .locator('dd');
}

/** El saldo del negocio con esta venta: el que el mostrador publica antes de emitir. */
export function resultingBalance(page: Page): Locator {
  return moneyPanel(page).locator('dl.wholesale-balance > div')
    .filter({ hasText: 'Saldo con esta venta' }).locator('dd');
}

/** El monto que el negocio entrega ahora, con el punto de miles y la coma decimal del campo. */
export async function writeCollected(page: Page, amount: string): Promise<void> {
  const field = moneyPanel(page).getByLabel('Cobrado ahora en Bs');
  await field.fill(typed(amount));
  await expect(field).toHaveValue(typed(amount));
}

/** Lo que el mostrador está viendo del acto: el mensaje del panel, no un botón deshabilitado a secas. */
export function deskStatus(page: Page): Locator {
  return moneyPanel(page).getByRole('status');
}

export function issueButton(page: Page): Locator {
  return moneyPanel(page).getByRole('button', { name: 'Confirmar la venta y sacar el papel' });
}

/** El documento emitido: su número, su total, su cobro, su deuda y el papel que se descarga. */
export function issuedPanel(page: Page): Locator {
  return page.getByRole('region', { name: 'Venta emitida' });
}

export function issuedNumber(page: Page): Locator {
  return issuedPanel(page).getByText(/^VM-\d{1,5}-\d{6}$/);
}

/**
 * El acto de emitir: el operador confirma y la pantalla publica el número que el servidor asignó. El
 * número se devuelve ya afirmado, porque es el que el historial va a buscar después.
 */
export async function issueSale(page: Page): Promise<string> {
  await issueButton(page).click();
  const panel = issuedPanel(page);
  await expect(panel).toBeVisible();
  const number = issuedNumber(page);
  await expect(number).toHaveText(/^VM-\d{1,5}-\d{6}$/);
  return ((await number.textContent()) ?? '').trim();
}

// ---------------------------------------------------------------------------------
// El registro de negocios: la cuenta, su historial y las dos acciones sobre una venta
// ---------------------------------------------------------------------------------

export async function openRegistry(page: Page): Promise<void> {
  await page.goto('/#/negocios');
  await expect(page.getByRole('heading', { level: 1, name: 'Negocios y saldos' })).toBeVisible();
}

/** El registro: la búsqueda, la tabla de negocios y el aviso que publica cada acto. */
export function registryPanel(page: Page): Locator {
  return page.getByRole('region', { name: 'Registro de negocios' });
}

/** La fila del negocio de la corrida, por el id que la fila declara. */
export function businessRow(page: Page, businessId: number): Locator {
  return registryPanel(page).locator(`tr[data-business-id="${businessId}"]`);
}

/** El saldo que el registro publica del negocio: la deuda de todas sus ventas vivas. */
export function businessBalance(page: Page, businessId: number): Locator {
  return businessRow(page, businessId).locator('td[data-label="Saldo"] .wholesale-balance-value');
}

/** El aviso con el que el registro publica el acto que acaba de registrar (una sola línea). */
export function registryNotice(page: Page): Locator {
  return registryPanel(page).locator('p.catalog-notice');
}

/**
 * El acto de abrir el historial del negocio: el operador lo busca por su nombre y aprieta «Ventas». La
 * tabla que se abre es la del negocio, y se devuelve ya visible.
 */
export async function openBusinessSales(page: Page, business: BusinessRecord): Promise<Locator> {
  await registryPanel(page).getByLabel('Buscar por nombre, documento, teléfono o dirección')
    .fill(business.name);
  const row = businessRow(page, business.id);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(business.name);
  await row.getByRole('button', { name: `Ver las ventas de ${business.name}` }).click();
  const table = page.getByRole('table', { name: `Ventas de ${business.name}` });
  await expect(table).toBeVisible();
  return table;
}

/** La fila del historial que publica una venta, por el número que el servidor le asignó. */
export function saleRow(page: Page, number: string): Locator {
  return page.locator('tr[data-sale-id]').filter({ hasText: number });
}

/** Una celda de la fila de la venta, por el rótulo que la propia celda publica. */
export function saleCell(page: Page, number: string,
  label: 'Total' | 'Cobrado' | 'Saldo' | 'Estado'): Locator {
  return saleRow(page, number).locator(`td[data-label="${label}"]`);
}

/**
 * El bloque con el que el historial publica el motivo de una venta cancelada: la fila siguiente a la
 * venta, que nombra su motivo y el momento en que se canceló.
 */
export function cancellationNote(page: Page, motive: string): Locator {
  return page.locator('tr.wholesale-void').filter({ hasText: motive });
}

/** El bloque del cobro de una venta: el monto, la forma de pago y la confirmación. */
export function collectionForm(page: Page, number: string): Locator {
  return page.getByRole('group', { name: `Cobro de la venta ${number}` });
}

/** El bloque de la cancelación de una venta: el motivo y la confirmación. */
export function cancellationForm(page: Page, number: string): Locator {
  return page.getByRole('group', { name: `Cancelar la venta ${number}` });
}

/** El saldo que el formulario del cobro publica después de registrar el monto tipeado. */
export function settledPreview(page: Page, number: string): Locator {
  return collectionForm(page, number).locator('p.wholesale-preview b');
}
