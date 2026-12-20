import type { Locator, Page } from '@playwright/test';
import {
  addEntry, amountOf, arrangeQuoted, branchA, cents, emitQuote, entryLine, expect, fillQuoteCustomer,
  findQuote, money, openQuoteDetail, openQuoteHistory, openQuoteScreen, quoteCustomer, quoteDetail, quoteRail,
  setPrice, setQuantity, test, warehouseRole,
} from './harness';

/**
 * T8 · la cotización y el historial se leen en el ancho del teléfono (odd/tasks/proformas.md, S15).
 *
 * El tablero elegido (`design/proformas/01-mostrador-con-rail.html`, con `06-historial-y-anulacion.html`)
 * promete que a 390 px el historial conserva cuatro cosas de la fila —el número, el cliente, el total y el
 * estado— y que ninguna de las dos pantallas se arrastra de costado. `design/system.md` pide leer cada
 * tablero a 1440 y 390 px antes de darlo por bueno, y `apps/web/src/features/proformas/proformas.css` ya escribe esa regla:
 * a 767 px la tabla se apila, la fila esconde Emitida, Para y Vence, y la cotización pasa a una sola
 * columna. Nada de eso se probaba en un navegador: los cinco specs de la vertical recorren los flujos
 * completos a 1440 px y el ancho angosto sólo se había mirado a mano.
 *
 * Por eso la prueba se para en los dos anchos que importan —767 px, donde el armazón de la sucursal cambia
 * de escritorio a angosto, y 390 px, el ancho del teléfono que el sistema de diseño manda leer— y afirma,
 * sobre la pantalla real:
 *
 *  1. la cotización: el catálogo se busca y la tarjeta se agrega, los tres campos del cliente y la validez
 *     aceptan lo que el operador escribe y lo conservan, y el botón de emitir emite;
 *  2. el historial: la fila que la proforma recién emitida publica conserva el número, el cliente, el total
 *     y el estado, cada uno dentro de su caja y del ancho visible;
 *  3. ninguno de los dos recorta su acción primaria: el botón de emitir y el de anular entran enteros en el
 *     ancho visible, están a la vista y son lo que hay en su propio centro;
 *  4. `document.scrollingElement.scrollWidth` es igual a su `clientWidth` en las dos pantallas: el documento
 *     no se mueve de costado. Y como la tabla del historial vive dentro de un contenedor con `overflow-x`,
 *     el mismo cero se exige de cada contenedor que la fila atraviesa, porque un contenedor que scrollea
 *     esconde el recorte que el documento ya no muestra.
 *
 * El arreglo va por la API pública de la sesión, como el resto del arnés: cada spec crea su propio cliente
 * y emite su propia proforma, así que ninguna fila de otra corrida ni de otro spec entra en la medición. La
 * prueba no lee una forma interna de la base: mide cajas y lee texto de la pantalla.
 */

/** Una caja medida en la pantalla, en coordenadas del viewport del navegador. */
interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** Lo que mide el documento en un ancho: la hoja entera contra el ancho que el navegador le da. */
interface Paper {
  readonly width: number;
  readonly scrollWidth: number;
  readonly clientWidth: number;
}

/** Los dos anchos que el sistema de diseño manda leer: el corte del armazón y el del teléfono. */
const widths = [767, 390] as const;

/** El alto de la ventana en la medición: alcanza para ver entrar una acción de 44 px. */
const height = 900;

/** Los elementos que se salen del ancho visible, nombrados y medidos, para el mensaje de la falla. */
async function spilledElements(page: Page): Promise<string> {
  return page.evaluate(() => {
    const visible = (document.scrollingElement as HTMLElement).clientWidth;
    const spilled = [...document.querySelectorAll<HTMLElement>('body *')]
      .map(element => ({ element, right: element.getBoundingClientRect().right }))
      .filter(entry => entry.right > visible + 0.5)
      .sort((left, right) => right.right - left.right)
      .slice(0, 3)
      .map(({ element, right }) => {
        const classes = (element.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).join('.');
        const name = `${element.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`}`;
        return `${name} hasta ${Math.round(right)}px`;
      });
    return spilled.length === 0 ? 'ninguno' : spilled.join(' · ');
  });
}

/**
 * La promesa del tablero medida donde se decide: `document.scrollingElement` es la hoja que el operador
 * arrastra, y su `scrollWidth` contra su `clientWidth` dice si se mueve de costado. Cuando no entra, la
 * falla nombra el elemento más ancho que se sale, con el borde que alcanza.
 */
async function expectNoSidewaysScroll(page: Page, where: string, width: number): Promise<Paper> {
  const measured = await page.evaluate(() => {
    const scrolling = document.scrollingElement as HTMLElement;
    return { scrollWidth: scrolling.scrollWidth, clientWidth: scrolling.clientWidth };
  });
  const offender = measured.scrollWidth === measured.clientWidth ? '' : `; se sale ${await spilledElements(page)}`;
  expect({ ...measured, width },
    `${where} a ${width}px: document.scrollingElement mide scrollWidth=${measured.scrollWidth} `
    + `y clientWidth=${measured.clientWidth}${offender}`,
  ).toEqual({ scrollWidth: measured.clientWidth, clientWidth: measured.clientWidth, width });
  return { width, ...measured };
}

/**
 * Ningún contenedor del camino se desplaza de costado: el documento puede quedar quieto porque un
 * `overflow-x` intermedio se tragó el exceso, y entonces el recorte que la promesa prohíbe sigue estando,
 * sólo que escondido detrás de una barra de scroll.
 */
async function expectNothingScrollsSideways(locator: Locator, what: string): Promise<void> {
  const scrollers = await locator.evaluate(element => {
    const found: string[] = [];
    for (let node = element.parentElement; node !== null; node = node.parentElement) {
      if (node.scrollWidth <= node.clientWidth + 1) continue;
      const classes = (node.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).join('.');
      found.push(`${node.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`} `
        + `scrollWidth=${node.scrollWidth} clientWidth=${node.clientWidth}`);
    }
    return found;
  });
  expect(scrollers, `${what}: un contenedor mueve su contenido de costado`).toEqual([]);
}

/** La caja de un elemento, para comparar sus datos contra la fila que los publica. */
async function boxOf(locator: Locator, what: string): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`${what}: la pantalla no lo está dibujando, no hay caja que medir`);
  return {
    left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height,
    width: box.width, height: box.height,
  };
}

/**
 * Una acción primaria: entra entera en el ancho visible, está a la vista después de llevarla al medio de la
 * ventana y es lo que el navegador devuelve en su propio centro, así que ningún contenedor la recorta ni
 * ningún elemento la tapa.
 */
async function expectInsideViewport(locator: Locator, what: string): Promise<Box> {
  const measured = await locator.evaluate(element => {
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      width: rect.width, height: rect.height,
      visibleWidth: (document.scrollingElement as HTMLElement).clientWidth,
      visibleHeight: window.innerHeight,
      label: (element.textContent ?? '').trim().slice(0, 48),
      reachable: hit !== null && (hit === element || element.contains(hit) || hit.contains(element)),
    };
  });
  const named = `${what} («${measured.label}»)`;
  expect(measured.width, `${named} no ocupa ancho`).toBeGreaterThan(0);
  expect(measured.left, `${named} empieza en ${Math.round(measured.left)}px, fuera del borde izquierdo`)
    .toBeGreaterThanOrEqual(-0.5);
  expect(measured.right, `${named} termina en ${Math.round(measured.right)}px y el ancho visible es `
    + `${measured.visibleWidth}px`).toBeLessThanOrEqual(measured.visibleWidth + 0.5);
  expect(measured.top, `${named} quedó arriba de la ventana`).toBeGreaterThanOrEqual(-0.5);
  expect(measured.bottom, `${named} termina en ${Math.round(measured.bottom)}px y la ventana mide `
    + `${measured.visibleHeight}px`).toBeLessThanOrEqual(measured.visibleHeight + 0.5);
  expect(measured.reachable, `${named}: otro elemento lo tapa en su centro`).toBe(true);
  return measured;
}

/** El ancho de un dato de la fila y los contenedores que lo recortarían, medidos en una sola lectura. */
interface Fact {
  readonly text: string;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly visibleWidth: number;
  readonly clippers: readonly string[];
}

async function measureFact(locator: Locator): Promise<Fact> {
  return locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const clippers: string[] = [];
    for (let node = element.parentElement; node !== null; node = node.parentElement) {
      if (getComputedStyle(node).overflowX === 'visible') continue;
      const box = node.getBoundingClientRect();
      if (rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5) continue;
      const classes = (node.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).join('.');
      clippers.push(`${node.tagName.toLowerCase()}${classes === '' ? '' : `.${classes}`} `
        + `(${Math.round(box.left)}..${Math.round(box.right)}px)`);
    }
    return {
      text: (element.textContent ?? '').trim(),
      left: rect.left, right: rect.right, width: rect.width,
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      visibleWidth: (document.scrollingElement as HTMLElement).clientWidth,
      clippers,
    };
  });
}

/**
 * Un dato de la fila que la promesa nombra: tiene texto, entra en la fila que lo publica, entra en el ancho
 * visible y su propio ancho no recorta lo que dice.
 */
async function expectFactReadable(locator: Locator, row: Box, what: string): Promise<Fact> {
  const fact = await measureFact(locator);
  const named = `${what} («${fact.text}»)`;
  expect(fact.text.length, `${named} no publica ningún texto`).toBeGreaterThan(0);
  expect(fact.width, `${named} no ocupa ancho`).toBeGreaterThan(0);
  expect(fact.left, `${named} empieza en ${Math.round(fact.left)}px y la fila empieza en ${Math.round(row.left)}px`)
    .toBeGreaterThanOrEqual(row.left - 0.5);
  expect(fact.right, `${named} termina en ${Math.round(fact.right)}px y la fila termina en ${Math.round(row.right)}px`)
    .toBeLessThanOrEqual(row.right + 0.5);
  expect(fact.right, `${named} termina en ${Math.round(fact.right)}px y el ancho visible es ${fact.visibleWidth}px`)
    .toBeLessThanOrEqual(fact.visibleWidth + 0.5);
  expect(fact.scrollWidth, `${named} mide ${Math.round(fact.width)}px de caja y ${fact.scrollWidth}px de `
    + 'contenido: el texto no entra').toBeLessThanOrEqual(fact.clientWidth + 1);
  expect(fact.clippers, `${named}: un contenedor lo recorta`).toEqual([]);
  return fact;
}

/** El pie de una medición, para que la corrida publique los anchos que observó. */
function note(line: string): void {
  console.log(`layout-767: ${line}`);
}

// ---------------------------------------------------------------------------------

test('la cotización se opera a 767 y a 390 px y el documento no se mueve de costado',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const { battery } = await arrangeQuoted({ branch, warehouse });
    const customer = quoteCustomer('angosto');

    for (const width of widths) {
      // Cada ancho es una pantalla nueva, cargada de cero: emitir deja la cotización en su estado emitido, y
      // ahí el rail ya no publica el nombre «Cotización en curso» con el que el arnés lo busca.
      await page.setViewportSize({ width, height });
      await page.goto('about:blank');
      await openQuoteScreen(page);
      await expect(page.getByRole('heading', { level: 2, name: 'Qué cotizar' })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Filtrar por tipo de producto' })).toBeVisible();
      await expectInsideViewport(page.getByLabel('Buscar en el catálogo'), `el buscador a ${width}px`);
      await expectInsideViewport(page.getByLabel('Productos por página'),
        `el tamaño de página del catálogo a ${width}px`);

      // El catálogo es alcanzable: el operador busca la entrada y la tarjeta se agrega con su acto.
      await addEntry(page, battery);
      await setQuantity(page, battery, 2);
      await setPrice(page, battery, battery.quotePrice);

      // El rail de la cotización: los tres datos del cliente (S6) y la validez (S9) aceptan lo escrito.
      const rail = quoteRail(page);
      const client = rail.getByLabel('Cliente');
      const phone = rail.getByLabel('Teléfono');
      const document = rail.getByLabel('Documento');
      for (const [what, field] of [['Cliente', client], ['Teléfono', phone], ['Documento', document]] as const) {
        await expect(field).toBeVisible();
        await expectInsideViewport(field, `el campo ${what} a ${width}px`);
      }
      await fillQuoteCustomer(page, customer);
      await expect(client).toHaveValue(customer.name);
      await expect(phone).toHaveValue(customer.phone);
      await expect(document).toHaveValue(customer.document);

      const validity = rail.getByLabel('Válida por (días)');
      await expectInsideViewport(validity, `la validez a ${width}px`);
      await expect(validity).toHaveValue('15');
      const dates = rail.getByText(/^\d{2}\/\d{2}\/\d{4}$/);
      await expect(dates).toHaveCount(2);
      const expires = await dates.last().textContent();
      await validity.fill('365');
      await expect(validity).toHaveValue('365');
      await expect(dates.last()).not.toHaveText(expires ?? '');
      await validity.fill('30');
      await expect(validity).toHaveValue('30');

      // El acto primario de la pantalla, medido antes de apretarlo.
      const emit = rail.getByRole('button', { name: 'Emitir proforma y descargar PDF' });
      await expect(emit).toBeEnabled();
      const emitBox = await expectInsideViewport(emit, `el botón de emitir a ${width}px`);

      // La cotización entera —líneas, cliente, validez y total— entra en el ancho del teléfono.
      await expect(entryLine(page, battery.catalogEntryId)).toBeVisible();
      const quoted = await expectNoSidewaysScroll(page, 'la cotización', width);
      await expectNothingScrollsSideways(rail, `la cotización a ${width}px`);

      // Y el acto sigue siendo el acto: emitir produce un número de la serie de la sucursal (S13).
      const { number, sheet } = await emitQuote(page);
      expect(number).toMatch(new RegExp(`^PF-${branchA.locationId}-\\d{6}$`));
      await expect(sheet.getByRole('link', { name: 'Descargar PDF' })).toBeVisible();
      const issued = await expectNoSidewaysScroll(page, 'la cotización emitida', width);
      await expectNothingScrollsSideways(sheet, `la cotización emitida a ${width}px`);

      note(`cotización a ${width}px: scrollingElement scrollWidth=${quoted.scrollWidth} `
        + `clientWidth=${quoted.clientWidth}; emitir ${Math.round(emitBox.width)}x${Math.round(emitBox.height)}px `
        + `en ${Math.round(emitBox.left)}..${Math.round(emitBox.right)}px de ${width}px; `
        + `emitida scrollWidth=${issued.scrollWidth} clientWidth=${issued.clientWidth}; ${number}`);
    }
  });

test('el historial conserva número, cliente, total y estado a 767 y a 390 px, sin scroll lateral',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const { battery } = await arrangeQuoted({ branch, warehouse });
    const customer = quoteCustomer('historial-angosto');
    const total = amountOf(cents(battery.quotePrice) * 2n);

    // La fila que se mide es de esta corrida: el cliente, el número y el total salen de acá.
    await openQuoteScreen(page);
    await addEntry(page, battery);
    await setQuantity(page, battery, 2);
    await setPrice(page, battery, battery.quotePrice);
    await fillQuoteCustomer(page, customer);
    const { number } = await emitQuote(page);

    for (const width of widths) {
      // Cada ancho se mide sobre una pantalla recién cargada: el historial no arrastra la búsqueda ni el
      // detalle de la medición anterior.
      await page.setViewportSize({ width, height });
      await page.goto('about:blank');
      await openQuoteHistory(page);
      const row = await findQuote(page, number);
      await expect(row.getByText('Vigente', { exact: true })).toBeVisible();
      await row.scrollIntoViewIfNeeded();
      const rowBox = await boxOf(row, `la fila de ${number} a ${width}px`);

      // Las cuatro cosas que la fila conserva cuando se apila: número, cliente, total y estado.
      const numberFact = await expectFactReadable(
        row.getByRole('button', { name: `Ver la proforma ${number}`, exact: true }),
        rowBox, `el número a ${width}px`);
      const clientFact = await expectFactReadable(row.getByText(customer.name, { exact: true }),
        rowBox, `el cliente a ${width}px`);
      const totalFact = await expectFactReadable(row.getByText(money(total), { exact: true }),
        rowBox, `el total a ${width}px`);
      const stateFact = await expectFactReadable(row.getByText('Vigente', { exact: true }),
        rowBox, `el estado a ${width}px`);

      const history = await expectNoSidewaysScroll(page, 'el historial', width);
      await expectNothingScrollsSideways(row, `la fila ${number} a ${width}px`);

      // El acto primario del detalle: se abre y anular entra entero en el ancho visible.
      await openQuoteDetail(page, number);
      const annul = quoteDetail(page).getByRole('button', { name: 'Anular' });
      await expect(annul).toBeEnabled();
      const annulBox = await expectInsideViewport(annul, `el botón de anular a ${width}px`);
      await expectNothingScrollsSideways(quoteDetail(page), `el detalle de ${number} a ${width}px`);

      // El bloque de la anulación es un ConfirmModal: el drawer se cierra antes de abrirlo, el
      // modal entra entero y la pantalla sigue sin moverse de costado.
      await annul.click();
      const annulModal = page.getByRole('dialog', { name: 'Anular esta proforma' });
      await expect(annulModal).toBeVisible();
      await expect(quoteDetail(page)).toHaveCount(0);
      await expect(annulModal.getByRole('group', { name: 'Anular esta proforma' })).toBeVisible();
      const opened = await expectNoSidewaysScroll(page, 'el historial con la anulación abierta', width);
      await expectNothingScrollsSideways(annulModal, `el modal de anulación de ${number} a ${width}px`);

      note(`historial a ${width}px: scrollingElement scrollWidth=${history.scrollWidth} `
        + `clientWidth=${history.clientWidth}; fila ${Math.round(rowBox.left)}..${Math.round(rowBox.right)}px de `
        + `${width}px; número ${Math.round(numberFact.width)}px, cliente ${Math.round(clientFact.width)}px, `
        + `total ${Math.round(totalFact.width)}px, estado ${Math.round(stateFact.width)}px; `
        + `anular ${Math.round(annulBox.width)}x${Math.round(annulBox.height)}px en `
        + `${Math.round(annulBox.left)}..${Math.round(annulBox.right)}px; `
        + `anulación abierta scrollWidth=${opened.scrollWidth} clientWidth=${opened.clientWidth}`);
    }
  });
