import type { Locator, Page, Request } from '@playwright/test';
import { expect, type Session } from '../warranty/harness';

/**
 * El arnés de las métricas consolidadas del Almacén (odd/tasks/metricas-consolidada.md, S1-S12).
 *
 * Reusa el arnés de la vertical de garantías tal cual —la sesión del Almacén que abre el proyecto
 * `sesiones`, el fixture `api` que dispone una sesión por rol y el `test` y el `expect` de Playwright— y
 * le agrega sólo lo que esta pantalla tiene de propio: la lectura del contrato que el servidor ya publica
 * (`GET /api/closings/branches/metrics`, `apps/api/docs/closings.md`), la lectura de la propia sucursal
 * con la que se contrasta cada bloque (`GET /api/closings/branches/{branch}/metrics?period=…`), el formato
 * con el que la pantalla escribe cada cifra, y los localizadores de sus bloques, sus figuras y su barra de
 * período.
 *
 * La pantalla es una lectura de la administración: no escribe nada. Por eso cada prueba ejerce los actos
 * del operador por la interfaz —abrir la sección desde la navegación, elegir un modo del selector,
 * escribir los dos días del rango— y contrasta lo que la pantalla publica con la respuesta de la API
 * pública del mismo período. Nunca con un número congelado: la base es una sola y las otras suites del
 * pedido venden, cierran rendiciones y crean sucursales mientras esta prueba corre, así que toda
 * comparación de cifras se repite hasta que las dos lecturas coinciden (véase `readFigures`).
 */

export { branchA, expect, origin, test, warehouseRole } from '../warranty/harness';
export type { Session } from '../warranty/harness';
export { warehouseSessionState } from '../warranty/sessions';

/** El hash propio de la sección: la pantalla se restaura desde él como toda sección del shell. */
export const consolidatedHash = '#/metricas-sucursales';
/** El nombre exacto de la sección: el del botón de la navegación y el del `h1` de la pantalla. */
export const consolidatedTitle = 'Métricas de sucursales';

/** La ruta de la lectura consolidada. Sin query es el modo «último cierre»; con `from`/`to`, el rango. */
export const consolidatedMetricsPath = '/api/closings/branches/metrics';

/**
 * Los verbos de escritura que el resto de la aplicación usa para sus actos. Esta pantalla no ofrece
 * ninguno: no tiene formulario, no tiene botón de guardar y no tiene forma de proponer ni de decidir
 * nada (S1). La lista es la del pedido y cada spec la afirma contra los nombres accesibles de los
 * controles que encuentra.
 */
export const writeVerbs: readonly string[] = Object.freeze([
  'Guardar', 'Proponer', 'Aceptar', 'Rechazar', 'Cancelar', 'Enviar', 'Recibir', 'Confirmar',
]);

/** Las palabras con las que la pantalla dice que no escribe nada, una sola vez. */
export const readonlyText = 'Solo lectura';

/** El texto sin sus espacios: la comparación no depende de cómo el JSX separe sus líneas. */
function squash(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

async function text(box: Locator): Promise<string> {
  return squash((await box.textContent()) ?? '');
}

// ---------------------------------------------------------------------------------
// Dinero: el contrato publica texto decimal canónico y la pantalla lo escribe
// ---------------------------------------------------------------------------------

/**
 * El menos de la pantalla es el signo menos tipográfico (U+2212), no el guion del teclado, y va seguido
 * de un espacio: `closingSignedText` compone `− Bs 35,00`. Escribirlo una vez acá evita que una prueba
 * compare contra el carácter equivocado y "pase" por no encontrar el monto.
 */
const minusSign = '\u2212';

/** El monto como la pantalla lo imprime: `Bs 1.234,56` y, con signo, `− Bs 35,00`. */
const screenMoneyShape = new RegExp(`^(?:${minusSign} )?Bs (\\d{1,3}(?:\\.\\d{3})*),(\\d{2})$`);

/** Los centavos de un monto del contrato (`"85.00"`, `"-85.00"`): la aritmética se hace con enteros. */
function wireCents(wire: string): number {
  const match = /^(-?)(0|[1-9]\d*)\.(\d{2})$/.exec(wire);
  if (match === null) throw new Error(`el contrato publicó un monto fuera de su forma: ${wire}`);
  const magnitude = Number(match[2]) * 100 + Number(match[3]);
  return match[1] === '-' ? -magnitude : magnitude;
}

function grouped(whole: number): string {
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * El monto como la pantalla lo escribe, derivado de su propio formateador y no supuesto: `closingMoneyText`
 * → `formatMoney`/`closingSignedText`, que compone `Bs 1.234,56` con punto de miles y coma decimal, y
 * `− Bs 35,00` con el menos tipográfico cuando el monto lleva signo. No hay un segundo formato en esta
 * pantalla: el bloque de sucursal usa el mismo `closingMoneyText` que la rendición, así que la forma es
 * una sola, y el contraste se afirma además sobre los casos que el formateador declara en sus propias
 * pruebas (`Bs 7.015,00`, `− Bs 1.205,00`, `Bs 84,50`).
 */
export function moneyText(cents: number): string {
  const sign = cents < 0 ? `${minusSign} ` : '';
  const magnitude = Math.abs(cents);
  return `${sign}Bs ${grouped(Math.trunc(magnitude / 100))},${String(magnitude % 100).padStart(2, '0')}`;
}

/** Los centavos que la pantalla escribió, o `null` cuando la figura es una palabra y no un monto. */
function screenCentsOrNull(shown: string): number | null {
  const match = screenMoneyShape.exec(shown);
  if (match === null) return null;
  const magnitude = Number(match[1].replace(/\./g, '')) * 100 + Number(match[2]);
  return shown.startsWith(minusSign) ? -magnitude : magnitude;
}

/** El día como el operador lo escribe y como la pantalla lo fecha: `2026-11-12` → `12/11/2026`. */
export function dayText(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match === null ? day : `${match[3]}/${match[2]}/${match[1]}`;
}

// ---------------------------------------------------------------------------------
// El contrato: la lectura consolidada y la lectura de la propia sucursal
// ---------------------------------------------------------------------------------

export type ConsolidatedState = 'metrics' | 'no_closing';

/** Un período del selector de la sucursal, tal como la fila lo publica. */
export interface MetricsPeriod {
  readonly kind: string;
  readonly closing_id: number | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly label: string;
}

/**
 * La lectura de una sucursal, con los campos que estas pruebas leen. La fila consolidada la publica tal
 * cual —es la misma respuesta que la pantalla de la sucursal ya sabe leer— y la ruta de una sucursal la
 * publica para el período que se le pide: por eso las dos se contrastan entre sí y no contra un literal.
 */
export interface BranchMetricsAnswer {
  readonly periods: readonly MetricsPeriod[];
  readonly period: MetricsPeriod;
  readonly source: string;
  readonly sales: {
    readonly total: string;
    readonly batteries: string;
    readonly commission: string;
    readonly sales: number;
    readonly units: number;
  };
  readonly cash: {
    readonly expected: string;
    readonly counted: string | null;
    readonly difference: string | null;
  } | null;
  readonly fund: { readonly expected: string; readonly replacement: string | null } | null;
}

/** Una fila de la lectura consolidada: la sucursal, su estado y su propia lectura (o ninguna). */
export interface ConsolidatedRow {
  readonly branch_location_id: number;
  readonly branch_name: string;
  readonly state: ConsolidatedState;
  readonly closing_id: number | null;
  readonly metrics: BranchMetricsAnswer | null;
}

/**
 * La ventana del modo calendario, en los dos días que el operador escribe y en los dos instantes que la
 * pantalla pide. La regla es la de la pantalla (`windowOf`): el día de inicio a las cero horas y el de fin
 * en el **último segundo** de su día, porque el servidor lee la ventana como un intervalo semiabierto y el
 * rótulo que publica tiene que nombrar exactamente los días que el operador eligió. Los días son los de
 * Bolivia, así que el desfase viaja escrito en el texto (`-04:00`, fijo y nunca buscado por nombre): la
 * pantalla y la prueba piden la misma ventana.
 */
export interface RangeWindow {
  readonly desde: string;
  readonly hasta: string;
  readonly from: string;
  readonly to: string;
}

export function rangeWindow(desde: string, hasta: string): RangeWindow {
  return { desde, hasta, from: `${desde}T00:00:00-04:00`, to: `${hasta}T23:59:59-04:00` };
}

/** La ruta de la lectura del rango, con los dos instantes de la ventana ya escritos. */
export function rangePath(window: RangeWindow): string {
  return `${consolidatedMetricsPath}?from=${encodeURI(window.from)}&to=${encodeURI(window.to)}`;
}

async function json<T>(reply: { json(): Promise<unknown> }, where: string): Promise<T> {
  try {
    return (await reply.json()) as T;
  } catch {
    throw new Error(`${where}: la respuesta no es JSON`);
  }
}

async function readRaw<T>(session: Session, path: string): Promise<T> {
  const reply = await session.request.get(path);
  if (reply.status() !== 200) {
    throw new Error(`GET ${path} respondió ${reply.status()}: ${await reply.text()}`);
  }
  return json<T>(reply, `GET ${path}`);
}

/**
 * `GET /api/closings/branches/metrics` de la sesión: una fila por sucursal en pie, en el orden propio de
 * la instalación (id ascendente, que la pantalla no reordena). Con ventana, la misma ruta en su modo
 * calendario.
 */
export async function consolidatedRows(session: Session,
  window?: RangeWindow): Promise<readonly ConsolidatedRow[]> {
  return readRaw<ConsolidatedRow[]>(session, window === undefined
    ? consolidatedMetricsPath : rangePath(window));
}

/**
 * `GET /api/closings/branches/{branch}/metrics?period=<rendición>`: la lectura de la propia sucursal del
 * período que la fila consolidada dice haber leído. Es la lectura contra la que se contrasta cada bloque,
 * y es la que la fila publica, pedida por su ruta de sucursal en vez de por la consolidada.
 */
export async function branchMetrics(session: Session, branchId: number,
  token: string): Promise<BranchMetricsAnswer> {
  const path = `/api/closings/branches/${branchId}/metrics?period=${encodeURIComponent(token)}`;
  return readRaw<BranchMetricsAnswer>(session, path);
}

// ---------------------------------------------------------------------------------
// Las cuatro figuras: la proyección de la pantalla y la del contrato
// ---------------------------------------------------------------------------------

/**
 * Una figura del bloque. `shown` es lo que la pantalla escribió, `cents` lo que eso vale en centavos
 * cuando es un monto, y `note` la línea que la califica: las tres se comparan, así que una figura que
 * cambió de número, de forma o de explicación no pasa.
 */
export interface Figure {
  readonly shown: string;
  readonly cents: number | null;
  readonly note: string;
}

export type Figures = Readonly<Record<string, Figure>>;

/** Los cuatro títulos del bloque, en el orden en que la pantalla los publica (`BranchBlock`). */
export const figureTitles: readonly string[] = Object.freeze([
  'Vendió', 'Comisión devengada', 'Caja contada', 'Fondo que queda',
]);

/** Las palabras con las que la pantalla dice que una sucursal no tiene acta, y su aviso. */
export const noClosingTag = 'Nunca rindió';
export const noClosingNotice = 'Todavía no cerró ninguna rendición: cuando firme la primera, '
  + 'esta comparación va a tener sus cifras.';

/** Los dos rechazos de una ventana, con las palabras exactas de la pantalla (`windowProblem`). */
export const incompleteRangeRefusal = 'Elegí las dos fechas del rango.';
export const invertedRangeRefusal = 'La fecha de inicio tiene que ser anterior a la de fin.';

function moneyFigure(cents: number, note: string): Figure {
  return { shown: moneyText(cents), cents, note };
}

function wordsFigure(shown: string, note: string): Figure {
  return { shown, cents: null, note };
}

function shownFigure(shown: string, note: string): Figure {
  return { shown, cents: screenCentsOrNull(shown), note };
}

/**
 * Las cuatro figuras del bloque de una sucursal, leídas por el título que cada una publica —no por su
 * posición— para que la comparación sea entre figuras y no entre columnas.
 */
export async function shownFigures(block: Locator): Promise<Figures> {
  // La lectura corre en la página: normaliza los espacios ahí mismo, sin depender de una función del
  // módulo de la prueba, que no existe en el contexto del navegador.
  const rows = await block.locator('.consolidated-figure').evaluateAll(nodes => nodes.map(node => {
    const flat = (value: string | null | undefined): string =>
      (value ?? '').replace(/\s+/g, ' ').trim();
    return {
      title: flat(node.querySelector('dt')?.textContent),
      value: flat(node.querySelector('.consolidated-figure-value')?.textContent),
      note: flat(node.querySelector('.consolidated-figure-note')?.textContent),
    };
  }));
  const figures: Record<string, Figure> = {};
  for (const row of rows) figures[row.title] = shownFigure(row.value, row.note);
  return figures;
}

/** El nombre de una diferencia, que la pantalla escribe en minúscula (`closingDifferenceName`). */
function differenceName(cents: number): string {
  if (cents < 0) return 'faltante';
  if (cents > 0) return 'sobrante';
  return 'sin diferencia';
}

/** Lo que el bloque escribe bajo la figura de lo vendido: el volumen del período. */
function soldNote(answer: BranchMetricsAnswer): string {
  const { sales, units } = answer.sales;
  const salesText = sales === 1 ? '1 venta' : `${sales} ventas`;
  const unitsText = units === 1 ? '1 unidad' : `${units} unidades`;
  return `${salesText} · ${unitsText}`;
}

/**
 * Lo que el contrato dice que las cuatro figuras tienen que decir, con las palabras de la pantalla
 * (`cashFigure`, `fundFigure`, `commissionFigure` y la figura de lo vendido de `BranchBlock`). Una fila
 * sin lectura —la sucursal que nunca cerró una rendición— dice las cuatro ausencias en palabras y ninguna
 * como cero: un cero se leería como un período en el que no pasó nada (S9).
 */
export function contractFigures(metrics: BranchMetricsAnswer | null): Figures {
  if (metrics === null) {
    return {
      'Vendió': wordsFigure('sin cierre', 'sin acta de este período'),
      'Comisión devengada': wordsFigure('sin tasa', 'El Almacén no fijó comisión'),
      'Caja contada': wordsFigure('sin cierre', 'nadie contó todavía'),
      'Fondo que queda': wordsFigure('sin cierre', 'Sin acta no hay fondo que leer'),
    };
  }
  const range = metrics.source === 'range';
  const base = wireCents(metrics.sales.batteries);
  const commission = wireCents(metrics.sales.commission);
  const cash = metrics.cash;
  const fund = metrics.fund;
  const counted = cash === null || cash.counted === null ? null : wireCents(cash.counted);
  const difference = cash === null || cash.difference === null ? null : wireCents(cash.difference);
  return {
    'Vendió': moneyFigure(wireCents(metrics.sales.total), soldNote(metrics)),
    // Una comisión se congela al proponer y un rango no propone nada: la figura lo dice y no inventa un cero.
    'Comisión devengada': range
      ? wordsFigure('No se devenga', 'un rango no propone rendición')
      : moneyFigure(commission, base === 0
        ? 'el período no vendió baterías' : `sobre ${moneyText(base)} de baterías`),
    // Un rango no tiene acta: el cajón se dice en palabras, nunca como un cero contado.
    'Caja contada': range ? wordsFigure('Sin caja', 'el rango no tiene acta')
      : cash === null ? wordsFigure('Sin caja', 'este período no tiene caja')
        : counted === null ? moneyFigure(wireCents(cash.expected), 'todavía no se contó')
          : moneyFigure(counted, `contada · ${differenceName(difference ?? 0)}`
            + (difference === null || difference === 0
              ? '' : ` de ${moneyText(Math.abs(difference))}`)),
    'Fondo que queda': range ? wordsFigure('Sin fondo', 'el rango no tiene acta')
      : fund === null ? wordsFigure('Sin fondo', 'este período no tiene fondo')
        : fund.replacement === null
          ? wordsFigure('Sin declarar', 'el Almacén todavía no lo declaró')
          : moneyFigure(wireCents(fund.replacement), 'recambio del Almacén'),
  };
}

/** El bloque de una sucursal, nombrado por el `h3` que la pantalla le pone como etiqueta accesible. */
export function branchBlock(page: Page, branchName: string): Locator {
  return page.getByRole('article', { name: branchName, exact: true });
}

/** Todos los bloques de la pantalla: uno por sucursal en pie, en el orden en que la respuesta los trajo. */
export function branchBlocks(page: Page): Locator {
  return page.locator('article.consolidated-branch');
}

/** Los nombres de las sucursales que la pantalla está publicando ahora, en su orden. */
export async function branchNames(page: Page): Promise<readonly string[]> {
  return (await page.locator('article.consolidated-branch h3').allTextContents()).map(squash);
}

// ---------------------------------------------------------------------------------
// La pantalla: su barra de período, su estado y sus controles
// ---------------------------------------------------------------------------------

/** La raíz de la pantalla: el único `section` que la sección publica dentro del `main` del shell. */
export function screenRoot(page: Page): Locator {
  return page.locator('section.consolidated-workspace');
}

/** Los nombres de los controles de la pantalla, con sus espacios normalizados: el inventario real. */
export async function controlNames(page: Page): Promise<readonly string[]> {
  return page.locator('section.consolidated-workspace').getByRole('button').evaluateAll(nodes =>
    nodes.map(node => (node.textContent ?? '').replace(/\s+/g, ' ').trim()));
}

/** La única región con la que la pantalla habla: lo que está leyendo y por qué no puede. */
export function statusRegion(page: Page): Locator {
  return page.locator('.consolidated-status');
}

/** La alerta de la pantalla: la respuesta que rechazó o la ventana que no puede pedir. */
export function problemAlert(page: Page): Locator {
  return screenRoot(page).locator('[role="alert"]').first();
}

/** El aviso de una instalación sin sucursales, que también es una lectura lista. */
function emptyNotice(page: Page): Locator {
  return page.locator('.consolidated-empty');
}

/** La Marca de la sección: la pantalla solo lee, y lo dice una vez. */
export function readonlyBadge(page: Page): Locator {
  return page.locator('.consolidated-readonly');
}

/** El selector del eje del período: sus dos modos, y nunca un tercero (S5). */
export function modeSelect(page: Page): Locator {
  return page.getByLabel('Período', { exact: true });
}

/** Los dos días del modo calendario, tal como el operador los escribe en un control de fecha. */
export function desdeInput(page: Page): Locator {
  return page.getByLabel('Desde', { exact: true });
}

export function hastaInput(page: Page): Locator {
  return page.getByLabel('Hasta', { exact: true });
}

/** La línea que dice qué modo produjo las figuras que están en pantalla. */
export function provenance(page: Page): Locator {
  return page.locator('.consolidated-provenance');
}

/** La ventana en las palabras de la pantalla: `Del 12/11/2026 al 12/11/2026`. */
export function rangeProvenanceText(window: RangeWindow): string {
  return `Del ${dayText(window.desde)} al ${dayText(window.hasta)}`;
}

/** La región de los bloques: `Las sucursales del período`. */
export function branchesRegion(page: Page): Locator {
  return page.getByRole('region', { name: 'Las sucursales del período' });
}

/** Las lecturas consolidadas que la pantalla está haciendo: su ruta y la query con la que la pidió. */
export interface ScreenReads {
  readonly reads: () => readonly string[];
  readonly stop: () => void;
}

/**
 * Captura las lecturas consolidadas de la pantalla mientras dure el acto del operador. Es lo que permite
 * afirmar cuántas lecturas hizo —una y de qué ventana— sin mirar el código de la pantalla, y también que
 * una ventana imposible no sale del navegador.
 */
export function watchScreenReads(page: Page): ScreenReads {
  const seen: string[] = [];
  const listener = (request: Request): void => {
    if (request.method() !== 'GET') return;
    const url = new URL(request.url());
    if (url.pathname !== consolidatedMetricsPath) return;
    seen.push(url.pathname + url.search);
  };
  page.on('request', listener);
  return {
    reads: () => [...seen],
    stop: () => { page.off('request', listener); },
  };
}

/** La pantalla ya respondió: sus bloques, o el aviso de que no hay sucursales, o su alerta. */
export async function awaitList(page: Page): Promise<void> {
  const articles = branchBlocks(page).first();
  const ready = articles.or(emptyNotice(page)).or(problemAlert(page));
  await expect(ready).toBeVisible();
  if (await problemAlert(page).isVisible()) {
    throw new Error(`la pantalla rechazó la lectura de las sucursales: ${await text(problemAlert(page))}`);
  }
}

/**
 * Abre la sección (o la vuelve a abrir, que es como se reintenta una lectura que llegó tarde) y espera a
 * que haya publicado su lista. Un hash igual no recarga sola la aplicación, así que se pide el reload
 * explícito: la pantalla es un read y volver a abrirla es lo que hace una persona.
 */
export async function openConsolidated(page: Page): Promise<void> {
  if (new URL(page.url()).hash === consolidatedHash) await page.reload();
  else await page.goto(`/${consolidatedHash}`);
  await expect(page.getByRole('heading', { level: 1, name: consolidatedTitle })).toBeVisible();
  await awaitList(page);
}

/**
 * El acto del operador en el modo calendario: elegir el modo y escribir los dos días con los controles de
 * fecha. El modo se elige primero y su lista se vacía —sin ventana no hay números que mostrar—, así que
 * los bloques que aparezcan después de escribir el segundo día son los de esta lectura y no los de la
 * anterior: por eso la espera es del rótulo de la ventana y de los bloques, en ese orden.
 */
export async function chooseRange(page: Page, window: RangeWindow): Promise<void> {
  const select = modeSelect(page);
  if (await select.inputValue() !== 'range') {
    await select.selectOption('range');
  } else {
    // El modo ya estaba elegido: se borra el día de inicio para volver al estado sin ventana antes de
    // escribir la nueva, y así los bloques que se lean sean los de esta ventana.
    await desdeInput(page).fill('');
  }
  await expect(desdeInput(page)).toBeVisible();
  // Sin ventana la pantalla no muestra ninguna sucursal: la lista anterior ya no está en pantalla.
  await expect(branchBlocks(page)).toHaveCount(0);
  await desdeInput(page).fill(window.desde);
  await hastaInput(page).fill(window.hasta);
  await expect(provenance(page)).toHaveText(rangeProvenanceText(window));
  await awaitList(page);
}

// ---------------------------------------------------------------------------------
// El contraste: la pantalla contra la lectura de la misma sesión, repetido hasta coincidir
// ---------------------------------------------------------------------------------

const contrastTimeout = 60_000;

/**
 * Contrasta las cuatro figuras del bloque de una sucursal con la lectura de esa misma sucursal del mismo
 * período, pedida a su propia ruta.
 *
 * Las dos lecturas no son simultáneas: la base es una sola y las otras suites del pedido cierran
 * rendiciones, venden y compran en las mismas sucursales mientras esta prueba corre. Cuando una cifra se
 * mueve entre la pantalla y la API, la prueba vuelve a abrir la pantalla y a leer las dos respuestas
 * —nunca debilita la afirmación— hasta que coinciden.
 *
 * Lo que se compara es el número y no solo su forma: la figura de la pantalla se lee como centavos
 * (`screenCentsOrNull`) cuando es un monto, y las dos proyecciones están compuestas con el formateador de
 * la prueba (`moneyText`, que reproduce `formatMoney`). Una figura con el número equivocado o con la forma
 * equivocada no pasa, y una comparación de texto sola probaría únicamente que la pantalla sabe escribir
 * un peso, no que escribió el de esa sucursal.
 */
export async function readFigures(page: Page, session: Session, branchName: string): Promise<void> {
  await expect(async () => {
    await openConsolidated(page);
    const rows = await consolidatedRows(session);
    const row = rows.find(entry => entry.branch_name === branchName);
    if (row === undefined) {
      throw new Error(`la lectura consolidada no publica la sucursal ${branchName}`);
    }
    if (row.state !== 'metrics' || row.closing_id === null) {
      throw new Error(`la sucursal ${branchName} no tiene una rendición cerrada que contrastar`);
    }
    const answer = await branchMetrics(session, row.branch_location_id, String(row.closing_id));
    expect<unknown>(await shownFigures(branchBlock(page, branchName))).toEqual(contractFigures(answer));
  }).toPass({ timeout: contrastTimeout, intervals: [250, 1_000, 3_000] });
}

/**
 * El mismo contraste en el modo calendario: la pantalla y la respuesta de la misma sesión para la misma
 * ventana. Cada intento vuelve a abrir la pantalla y a escribir los días, porque una rendición que se
 * cierra mientras la ventana está en pantalla no cambia la ventana pero sí puede cambiar la lista.
 */
export async function readRangeFigures(page: Page, session: Session, branchName: string,
  window: RangeWindow): Promise<void> {
  await expect(async () => {
    await openConsolidated(page);
    await chooseRange(page, window);
    const rows = await consolidatedRows(session, window);
    const row = rows.find(entry => entry.branch_name === branchName);
    if (row === undefined || row.metrics === null) {
      throw new Error(`la lectura del rango no publica un bloque para la sucursal ${branchName}`);
    }
    expect<unknown>(await shownFigures(branchBlock(page, branchName)))
      .toEqual(contractFigures(row.metrics));
  }).toPass({ timeout: contrastTimeout, intervals: [250, 1_000, 3_000] });
}
