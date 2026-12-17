import type { Page } from '@playwright/test';
import {
  arrangedOpen, branchB, ensureCommission, expect, freeBranch, knownBranchId,
  openWarehouseSettlement, test, warehouseRole, warehouseSessionState,
} from './harness';

/**
 * La vista angosta de `#/rendiciones` (S11, T11), según `design/rendiciones-almacen/05-angosto-390.html`.
 *
 * En los dos anchos de teléfono del pedido —390×844 y 320×640— la prueba mide lo que el rediseño
 * promete antes de tocar nada: la página no se mueve de costado, la bandeja y las solapas scrollean
 * dentro de su propio contenedor, la planilla de conteo se lee como tarjetas con campos de 44 px, la
 * barra fija no tapa el contenido ni la navegación inferior, y caja y fondo se apilan. Las cotas son
 * las del viewport real, no una aproximación: cualquier desborde o solapamiento se reporta como fallo.
 */

freeBranch();

test.use({ storageState: warehouseSessionState });

const sizes = [
  { width: 390, height: 844 },
  { width: 320, height: 640 },
] as const;

interface Box {
  readonly left: number; readonly right: number;
  readonly top: number; readonly bottom: number;
  readonly width: number; readonly height: number;
}

interface CellAudit {
  readonly box: Box;
  readonly display: string;
}

interface InputAudit {
  readonly box: Box;
  readonly value: string;
}

interface RowAudit {
  readonly box: Box;
  readonly display: string;
  readonly cells: readonly CellAudit[];
  readonly inputs: readonly InputAudit[];
}

interface PageAudit {
  readonly innerWidth: number; readonly innerHeight: number;
  readonly htmlClientWidth: number; readonly htmlScrollWidth: number;
  readonly bodyClientWidth: number; readonly bodyScrollWidth: number;
  readonly bandeja: {
    readonly box: Box; readonly clientWidth: number; readonly scrollWidth: number;
    readonly overflowX: string;
  };
  readonly tabs: {
    readonly box: Box; readonly clientWidth: number; readonly scrollWidth: number;
    readonly overflowX: string;
    readonly buttons: readonly Box[];
  };
  readonly band: readonly Box[];
  readonly countWrap: Box;
  readonly rows: readonly RowAudit[];
  readonly bar: Box;
  readonly nav: Box;
  readonly landmarks: {
    readonly h1s: readonly string[];
    readonly mainId: string | null;
    readonly navLabel: string | null;
  };
}

interface StackAudit {
  readonly innerWidth: number;
  readonly htmlClientWidth: number; readonly htmlScrollWidth: number;
  readonly bodyClientWidth: number; readonly bodyScrollWidth: number;
  readonly cash: Box;
  readonly fund: Box;
  readonly bar: Box;
  readonly nav: Box;
}

interface ScrollAudit {
  readonly innerHeight: number;
  readonly bar: Box;
  readonly nav: Box;
  readonly lastContent: Box;
}

interface FocusAudit {
  readonly matched: boolean;
  readonly id: string;
  readonly outlineStyle: string;
  readonly outlineWidth: number;
  readonly visible: boolean;
}

function overlaps(left: Box, right: Box): boolean {
  const width = Math.min(left.right, right.right) - Math.max(left.left, right.left);
  const height = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
  return width > 0.5 && height > 0.5;
}

async function assertNarrow(page: Page, width: number,
  height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await openWarehouseSettlement(page);
  await expect(page.getByRole('tab', { name: /^Conteo de baterías/ })).toHaveAttribute(
    'aria-selected', 'true');
  await expect(page.locator('#closing-panel-conteo tbody tr').first()).toBeVisible();
  // La barra de acciones pertenece a la región seleccionada, que vive debajo de la bandeja: se
  // lleva la región a la vista como hace el operador para medir la barra ya fija sobre la nav.
  await page.locator('.closing-selected').evaluate((element: HTMLElement) => {
    element.scrollIntoView({ block: 'start' });
  });

  const audit = await page.evaluate<PageAudit>(() => {
    const boxOf = (element: Element): Box => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height };
    };
    const style = (element: Element) => getComputedStyle(element);
    const documentElement = document.documentElement;
    const body = document.body;
    const bandejaElement = document.querySelector<HTMLElement>(
      '.closing-bandeja .closing-table-wrap')!;
    const tabsElement = document.querySelector<HTMLElement>('.closing-tabs')!;
    const bandCells = Array.from(document.querySelectorAll<HTMLElement>('.closing-band-cell'));
    const countWrap = document.querySelector<HTMLElement>('.closing-count-wrap')!;
    const table = document.querySelector<HTMLElement>('table.closing-count-table')!;
    const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr')).map(row => ({
      box: boxOf(row),
      display: style(row).display,
      cells: Array.from(row.children).map(cell => ({ box: boxOf(cell),
        display: style(cell).display })),
      inputs: Array.from(row.querySelectorAll<HTMLInputElement>('input.count')).map(input => ({
        box: boxOf(input), value: input.value })),
    }));
    const nav = document.querySelector<HTMLElement>('.bottom-nav')!;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      htmlClientWidth: documentElement.clientWidth,
      htmlScrollWidth: documentElement.scrollWidth,
      bodyClientWidth: body.clientWidth,
      bodyScrollWidth: body.scrollWidth,
      bandeja: {
        box: boxOf(bandejaElement),
        clientWidth: bandejaElement.clientWidth,
        scrollWidth: bandejaElement.scrollWidth,
        overflowX: style(bandejaElement).overflowX,
      },
      tabs: {
        box: boxOf(tabsElement),
        clientWidth: tabsElement.clientWidth,
        scrollWidth: tabsElement.scrollWidth,
        overflowX: style(tabsElement).overflowX,
        buttons: Array.from(tabsElement.querySelectorAll<HTMLElement>('button'))
          .map(button => boxOf(button)),
      },
      band: bandCells.map(cell => boxOf(cell)),
      countWrap: boxOf(countWrap),
      rows,
      bar: boxOf(document.querySelector<HTMLElement>('.closing-bar')!),
      nav: boxOf(nav),
      landmarks: {
        h1s: Array.from(document.querySelectorAll('h1')).map(h1 => (h1.textContent ?? '').trim()),
        mainId: document.querySelector('main')?.id ?? null,
        navLabel: nav.getAttribute('aria-label'),
      },
    };
  });

  // Ninguno de los dos contenedores de la página se mueve de costado.
  expect(audit.innerWidth).toBe(width);
  expect(audit.innerHeight).toBe(height);
  expect(audit.htmlScrollWidth,
    `documentElement desborda a ${width} px: scrollWidth=${audit.htmlScrollWidth} `
    + `clientWidth=${audit.htmlClientWidth}`).toBeLessThanOrEqual(audit.htmlClientWidth);
  expect(audit.bodyScrollWidth,
    `body desborda a ${width} px: scrollWidth=${audit.bodyScrollWidth} `
    + `clientWidth=${audit.bodyClientWidth}`).toBeLessThanOrEqual(audit.bodyClientWidth);

  // Un solo h1 y el contenido dentro del landmark main de la ruta.
  expect(audit.landmarks.h1s).toEqual(['Bandeja de rendiciones']);
  expect(audit.landmarks.mainId).toBe('rendiciones');
  expect(audit.landmarks.navLabel).toBe('Navegación móvil');

  // La bandeja se lee en su scroll horizontal acotado, sin sacar la tabla del viewport.
  expect(audit.bandeja.box.left).toBeGreaterThanOrEqual(-0.5);
  expect(audit.bandeja.box.right).toBeLessThanOrEqual(width + 0.5);
  expect(audit.bandeja.overflowX).toMatch(/^(auto|scroll)$/);
  expect(audit.bandeja.scrollWidth).toBeGreaterThan(audit.bandeja.clientWidth);
  const bandejaScroll = await page.locator('.closing-bandeja .closing-table-wrap').evaluate(
    (element: HTMLElement) => { element.scrollLeft = element.scrollWidth; return element.scrollLeft; });
  expect(bandejaScroll, 'la bandeja no scrollea de costado').toBeGreaterThan(0);

  // Las solapas se desplazan dentro de su tira sin cortarse ni desbordar la página.
  expect(audit.tabs.box.left).toBeGreaterThanOrEqual(-0.5);
  expect(audit.tabs.box.right).toBeLessThanOrEqual(width + 0.5);
  expect(audit.tabs.overflowX).toMatch(/^(auto|scroll)$/);
  expect(audit.tabs.scrollWidth).toBeGreaterThan(audit.tabs.clientWidth);
  for (const button of audit.tabs.buttons) {
    expect(button.height, 'una solapa queda por debajo de los 44 px de toque')
      .toBeGreaterThanOrEqual(44);
  }
  const tabsScroll = await page.locator('.closing-tabs').evaluate(
    (element: HTMLElement) => { element.scrollLeft = element.scrollWidth; return element.scrollLeft; });
  expect(tabsScroll, 'la tira de solapas no scrollea de costado').toBeGreaterThan(0);
  const lastTab = await page.locator('.closing-tabs button').last().boundingBox();
  expect(lastTab).not.toBeNull();
  expect(lastTab!.x + lastTab!.width).toBeLessThanOrEqual(audit.tabs.box.right + 0.5);
  expect(lastTab!.x).toBeGreaterThanOrEqual(audit.tabs.box.left - 0.5);
  await page.locator('.closing-tabs').evaluate(
    (element: HTMLElement) => { element.scrollLeft = 0; });

  // La banda de cuatro cifras se apila en una columna, con sus cuatro celdas dentro del viewport.
  expect(audit.band).toHaveLength(4);
  for (const [index, cell] of audit.band.entries()) {
    expect(cell.left, `la celda ${index + 1} de la banda se sale por la izquierda`)
      .toBeGreaterThanOrEqual(-0.5);
    expect(cell.right, `la celda ${index + 1} de la banda se sale por la derecha`)
      .toBeLessThanOrEqual(width + 0.5);
    expect(cell.height, `la celda ${index + 1} de la banda queda por debajo de 44 px`)
      .toBeGreaterThanOrEqual(44);
    if (index > 0) {
      expect(cell.top, `las celdas ${index} y ${index + 1} de la banda se solapan`)
        .toBeGreaterThanOrEqual(audit.band[index - 1].bottom - 0.5);
    }
  }

  // La planilla de conteo se lee como tarjetas: cada fila es un grid sin solaparse con la siguiente,
  // sus celdas caben en la tarjeta y cada campo de conteo conserva el objetivo de 44 px.
  expect(audit.countWrap.left).toBeGreaterThanOrEqual(-0.5);
  expect(audit.countWrap.right).toBeLessThanOrEqual(width + 0.5);
  expect(audit.rows.length).toBeGreaterThan(0);
  for (const [index, row] of audit.rows.entries()) {
    expect(row.display, `la fila ${index + 1} del conteo no se muestra como tarjeta`)
      .toBe('grid');
    expect(row.box.left, `la tarjeta ${index + 1} del conteo se sale por la izquierda`)
      .toBeGreaterThanOrEqual(-0.5);
    expect(row.box.right, `la tarjeta ${index + 1} del conteo se sale por la derecha`)
      .toBeLessThanOrEqual(width + 0.5);
    expect(row.inputs.length, `la tarjeta ${index + 1} del conteo no tiene su campo contado`)
      .toBeGreaterThanOrEqual(1);
    for (const input of row.inputs) {
      expect(input.box.height, `el campo contado de la tarjeta ${index + 1} baja de 44 px`)
        .toBeGreaterThanOrEqual(44);
      expect(input.box.width, `el campo contado de la tarjeta ${index + 1} baja de 44 px de ancho`)
        .toBeGreaterThanOrEqual(44);
      expect(input.box.left).toBeGreaterThanOrEqual(row.box.left - 0.5);
      expect(input.box.right).toBeLessThanOrEqual(row.box.right + 0.5);
      expect(input.box.top).toBeGreaterThanOrEqual(row.box.top - 0.5);
      expect(input.box.bottom).toBeLessThanOrEqual(row.box.bottom + 0.5);
    }
    for (const cell of row.cells) {
      expect(cell.display, `una celda de la tarjeta ${index + 1} no participa del grid`)
        .toBe('grid');
      expect(cell.box.left).toBeGreaterThanOrEqual(row.box.left - 0.5);
      expect(cell.box.right).toBeLessThanOrEqual(row.box.right + 0.5);
      expect(cell.box.top).toBeGreaterThanOrEqual(row.box.top - 0.5);
      expect(cell.box.bottom).toBeLessThanOrEqual(row.box.bottom + 0.5);
    }
    for (let left = 0; left < row.cells.length; left += 1) {
      for (let right = left + 1; right < row.cells.length; right += 1) {
        expect(overlaps(row.cells[left].box, row.cells[right].box),
          `las celdas ${left + 1} y ${right + 1} de la tarjeta ${index + 1} se solapan`).toBe(false);
      }
    }
    if (index > 0) {
      expect(row.box.top, `las tarjetas ${index} y ${index + 1} del conteo se solapan`)
        .toBeGreaterThanOrEqual(audit.rows[index - 1].box.bottom - 0.5);
    }
  }

  // La barra de acciones queda pegada sobre la navegación inferior, sin taparla ni salirse.
  expect(audit.bar.left).toBeGreaterThanOrEqual(-0.5);
  expect(audit.bar.right).toBeLessThanOrEqual(width + 0.5);
  expect(audit.bar.top).toBeGreaterThanOrEqual(-0.5);
  expect(audit.bar.bottom).toBeLessThanOrEqual(audit.nav.top + 0.5);
  expect(overlaps(audit.bar, audit.nav), 'la barra de acciones tapa la navegación inferior').toBe(false);
  expect(audit.nav.top - audit.bar.bottom,
    'la barra de acciones no queda apoyada sobre la navegación inferior').toBeLessThanOrEqual(2);

  // Al pie del documento la barra sigue sin tapar la navegación ni la última fila contenida.
  await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); });
  const bottomAudit = await page.evaluate<ScrollAudit>(() => {
    const boxOf = (element: Element): Box => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height };
    };
    const help = document.querySelector<HTMLElement>(
      '#closing-panel-conteo .closing-count-panel > .closing-help')!;
    return {
      innerHeight: window.innerHeight,
      bar: boxOf(document.querySelector<HTMLElement>('.closing-bar')!),
      nav: boxOf(document.querySelector<HTMLElement>('.bottom-nav')!),
      lastContent: boxOf(help),
    };
  });
  expect(bottomAudit.bar.bottom).toBeLessThanOrEqual(bottomAudit.nav.top + 0.5);
  expect(bottomAudit.bar.bottom).toBeLessThanOrEqual(bottomAudit.innerHeight + 0.5);
  expect(bottomAudit.lastContent.bottom,
    'la barra fija tapa la última línea de la planilla al pie').toBeLessThanOrEqual(
    bottomAudit.bar.top + 0.5);
  expect(overlaps(bottomAudit.bar, bottomAudit.nav)).toBe(false);
  await page.evaluate(() => { window.scrollTo(0, 0); });

  // Caja y fondo se apilan en una sola columna, cada panel entero dentro del viewport.
  await page.getByRole('tab', { name: /^Caja y fondo/ }).click();
  await expect(page.locator('#closing-caja-title')).toBeVisible();
  await expect(page.getByLabel('Lo que contaste en la caja', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Lo que contaste en el fondo', { exact: true })).toBeVisible();
  const stack = await page.evaluate<StackAudit>(() => {
    const boxOf = (element: Element): Box => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height };
    };
    const documentElement = document.documentElement;
    const body = document.body;
    return {
      innerWidth: window.innerWidth,
      htmlClientWidth: documentElement.clientWidth,
      htmlScrollWidth: documentElement.scrollWidth,
      bodyClientWidth: body.clientWidth,
      bodyScrollWidth: body.scrollWidth,
      cash: boxOf(document.querySelector<HTMLElement>(
        'section[aria-labelledby="closing-caja-title"]')!),
      fund: boxOf(document.querySelector<HTMLElement>(
        'section[aria-labelledby="closing-fondo-title"]')!),
      bar: boxOf(document.querySelector<HTMLElement>('.closing-bar')!),
      nav: boxOf(document.querySelector<HTMLElement>('.bottom-nav')!),
    };
  });
  expect(stack.htmlScrollWidth).toBeLessThanOrEqual(stack.htmlClientWidth);
  expect(stack.bodyScrollWidth).toBeLessThanOrEqual(stack.bodyClientWidth);
  for (const [name, panel] of [['Caja del período', stack.cash],
    ['Fondo de compras', stack.fund]] as const) {
    expect(panel.left, `${name} se sale por la izquierda`).toBeGreaterThanOrEqual(-0.5);
    expect(panel.right, `${name} se sale por la derecha`).toBeLessThanOrEqual(width + 0.5);
    expect(panel.height, `${name} no tiene alto`).toBeGreaterThan(0);
  }
  expect(Math.abs(stack.cash.left - stack.fund.left),
    'Caja y fondo no comparten la misma columna apilada').toBeLessThanOrEqual(1);
  expect(stack.fund.top, 'el fondo de compras no queda debajo de la caja')
    .toBeGreaterThanOrEqual(stack.cash.bottom - 0.5);
  expect(overlaps(stack.cash, stack.fund), 'la caja y el fondo se solapan').toBe(false);
  expect(stack.bar.bottom).toBeLessThanOrEqual(stack.nav.top + 0.5);
  expect(overlaps(stack.bar, stack.nav)).toBe(false);

  // Foco básico: el primer control del contenido es el enlace de salto del artboard, que se ve y
  // muestra su anillo al enfocarse y lleva el foco a la rendición seleccionada sin tocar la ruta.
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    const header = document.querySelector<HTMLElement>('header.mobile-header button');
    header?.focus();
  });
  await page.keyboard.press('Tab');
  const focus = await page.evaluate<FocusAudit>(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      return { matched: false, id: '', outlineStyle: '', outlineWidth: 0, visible: false };
    }
    const style = getComputedStyle(active);
    const rect = active.getBoundingClientRect();
    return {
      matched: active.classList.contains('closing-skip'),
      id: active.id,
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
      visible: rect.top >= -0.5 && rect.bottom <= window.innerHeight + 0.5 && rect.height > 0,
    };
  });
  expect(focus.matched, 'el primer control del contenido no es el enlace de salto').toBe(true);
  expect(focus.visible, 'el enlace de salto no se ve al enfocarse').toBe(true);
  expect(focus.outlineStyle, 'el enlace de salto no muestra anillo de foco').not.toBe('none');
  expect(focus.outlineWidth, 'el anillo de foco del enlace de salto mide menos de 2 px')
    .toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.activeElement?.id))
    .toBe('closing-selected-title');
  expect(await page.evaluate(() => window.location.hash)).toBe('#/rendiciones');
}

// La rendición viva de la sucursal B se arma por el contrato antes de abrir la pantalla angosta.
function liveBranchFixture(): void {
  test.beforeEach(async ({ api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    await arrangedOpen(warehouse, branch, knownBranchId);
  });
}

liveBranchFixture();

for (const size of sizes) {
  test(`la pantalla de Rendiciones a ${size.width}×${size.height} no desborda y conserva tarjetas, solapas y barra`,
    async ({ page }) => {
      await assertNarrow(page, size.width, size.height);
    });
}
