import type { Locator, Page } from '@playwright/test';
import {
  addBattery, arrangeCustomer, arrangeSale, arrangeSellableBattery, branchA, chargeButton, chargeDialog,
  closeSaleDetail, closeUnitEditor, counterCart, expect, fillCustomer, findBattery, historyRow,
  openCounter, openHistory, openSaleDetail, openUnitEditor, payCash, test, uniqueSerial, warehouseRole,
  writeSerial, type Session,
} from './harness';

/**
 * La vista angosta de Punto de venta e Historial de ventas (S2, S3, T8), según
 * `design/punto-de-venta-e-historial/06-angosto-390.html`.
 *
 * En los dos anchos de teléfono del pedido —390×844 y 320×640— la prueba mide lo que el rediseño
 * promete: el mostrador queda en una sola columna con el carrito debajo del catálogo y los filtros
 * secundarios plegados, el historial convierte cada fila en tarjeta conservando sus etiquetas, el
 * paginador y las acciones mantienen los 44 px de toque, y el detalle, la edición de unidad, el cobro
 * y la devolución ocupan el ancho de la pantalla sin desbordar de costado.
 */

const sizes = [
  { width: 390, height: 844 },
  { width: 320, height: 640 },
] as const;

interface Box {
  readonly left: number; readonly right: number;
  readonly top: number; readonly bottom: number;
  readonly width: number; readonly height: number;
}

const boxOf = (element: Element): Box => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
    width: rect.width, height: rect.height };
};

/** Waits for the shared overlay's finite entrance animation to finish before measuring geometry. */
async function settled(locator: Locator): Promise<void> {
  await locator.evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished));
    return true;
  });
}

async function documentOverflow(page: Page): Promise<{ htmlClient: number; htmlScroll: number; bodyClient: number; bodyScroll: number }> {
  return page.evaluate(() => ({
    htmlClient: document.documentElement.clientWidth,
    htmlScroll: document.documentElement.scrollWidth,
    bodyClient: document.body.clientWidth,
    bodyScroll: document.body.scrollWidth,
  }));
}

const assertNoOverflow = async (page: Page, width: number): Promise<void> => {
  const metrics = await documentOverflow(page);
  expect(metrics.htmlScroll, `documentElement desborda a ${width} px`).toBeLessThanOrEqual(metrics.htmlClient);
  expect(metrics.bodyScroll, `body desborda a ${width} px`).toBeLessThanOrEqual(metrics.bodyClient);
};

interface Sessions {
  as(role: typeof branchA): Promise<Session>;
}

async function assertPos(page: Page, api: Sessions, width: number, height: number): Promise<void> {
  const branch = await api.as(branchA);
  const warehouse = await api.as(warehouseRole);
  const battery = await arrangeSellableBattery({ branch, warehouse });

  await page.setViewportSize({ width, height });
  await openCounter(page);
  await assertNoOverflow(page, width);

  // El mostrador se apila: catálogo primero, carrito debajo, sin desbordar de costado.
  const layout = await page.evaluate<{ catalogue: Box; cart: Box; filtersOpen: boolean }>(() => {
    const box = (selector: string): Box => {
      const rect = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height };
    };
    const filters = document.getElementById('pos-secondary-filters')!;
    return {
      catalogue: box('.pos-catalogue'),
      cart: box('.pos-cart'),
      filtersOpen: getComputedStyle(filters).display !== 'none',
    };
  });
  expect(layout.catalogue.left).toBeGreaterThanOrEqual(-0.5);
  expect(layout.catalogue.right).toBeLessThanOrEqual(width + 0.5);
  expect(layout.cart.left).toBeGreaterThanOrEqual(-0.5);
  expect(layout.cart.right).toBeLessThanOrEqual(width + 0.5);
  expect(layout.cart.top, 'el carrito no queda debajo del catálogo').toBeGreaterThanOrEqual(
    layout.catalogue.bottom - 1);
  expect(layout.filtersOpen, 'los filtros secundarios no arrancan plegados a 390').toBe(false);

  // El botón de filtros abre el bloque con controles de 44 px y el plegado vuelve a cerrarlo.
  const toggle = page.getByRole('button', { name: 'Filtros (3)', exact: true });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const toggleBox = await toggle.boundingBox();
  expect(toggleBox).not.toBeNull();
  expect(toggleBox!.height).toBeGreaterThanOrEqual(44);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByLabel('Marca')).toBeVisible();
  for (const label of ['Marca', 'Capacidad', 'Polaridad']) {
    const box = await page.getByLabel(label).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height, `${label} queda por debajo de los 44 px`).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
  }
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  // Las filas compactas y el paginador entran en el ancho y mantienen el objetivo táctil.
  const search = page.getByLabel('Buscar batería');
  expect((await search.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const card = await findBattery(page, battery);
  await expect(card).toBeVisible();
  const cardBox = await card.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(cardBox!.x).toBeGreaterThanOrEqual(-0.5);
  expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(width + 0.5);
  const addBox = await card.getByRole('button', { name: 'Agregar a la venta' }).boundingBox();
  expect(addBox!.height).toBeGreaterThanOrEqual(44);
  for (const selector of ['.pos-panel .pager .page-controls button', '.pos-panel .pager .page-controls select',
    '.pos-panel .pager .current-page']) {
    const controls = page.locator(selector);
    const count = await controls.count();
    for (let index = 0; index < count; index += 1) {
      const box = await controls.nth(index).boundingBox();
      expect(box, `${selector} no se midió`).not.toBeNull();
      expect(box!.height, `${selector} baja de 44 px`).toBeGreaterThanOrEqual(44);
    }
  }

  // La edición de la línea abre el drawer a pantalla completa con sus controles de 44 px.
  await addBattery(page, battery);
  const serial = uniqueSerial('ANG');
  await writeSerial(page, battery, serial);
  const drawer = await openUnitEditor(page, battery);
  await settled(drawer);
  const drawerBox = await drawer.boundingBox();
  expect(drawerBox).not.toBeNull();
  expect(drawerBox!.width, 'el drawer de unidad no ocupa el ancho angosto').toBeGreaterThanOrEqual(width - 1);
  expect(drawerBox!.height).toBeGreaterThanOrEqual(height - 1);
  for (const control of [
    drawer.getByRole('button', { name: `Sumar una unidad de ${battery.label}` }),
    drawer.getByRole('button', { name: `Restar una unidad de ${battery.label}` }),
    drawer.getByLabel(`Cantidad de ${battery.label}`),
    drawer.getByLabel(`Número de serie de la unidad 1 de ${battery.label}`),
    drawer.getByLabel(`Garantía en meses de la unidad 1 de ${battery.label}`),
  ]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height, 'un control del drawer baja de 44 px').toBeGreaterThanOrEqual(44);
  }
  await closeUnitEditor(page);

  // El resumen de la línea y su acción de quitar también son de 44 px.
  const summary = counterCart(page).getByRole('button', { name: `Editar la línea ${battery.label}` });
  const summaryBox = await summary.boundingBox();
  expect(summaryBox!.height).toBeGreaterThanOrEqual(44);
  const removeBox = await counterCart(page).getByRole('button', { name: `Quitar ${battery.label}` }).boundingBox();
  expect(removeBox!.height).toBeGreaterThanOrEqual(44);

  // El cobro abre su confirmación como hoja de ancho completo y acciones apiladas de 44 px.
  await payCash(page, battery.suggestedPrice);
  await fillCustomer(page, arrangeCustomer('angosto'));
  const charge = chargeButton(page);
  expect((await charge.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await charge.click();
  const confirm = chargeDialog(page);
  await expect(confirm).toBeVisible();
  await settled(confirm);
  await assertNoOverflow(page, width);
  const confirmBox = await confirm.boundingBox();
  expect(confirmBox).not.toBeNull();
  expect(confirmBox!.width, 'la confirmación de cobro no ocupa el ancho angosto').toBeGreaterThanOrEqual(width - 1);
  for (const button of await confirm.getByRole('button').all()) {
    const box = await button.boundingBox();
    expect(box, 'una acción de la confirmación no se midió').not.toBeNull();
    expect(box!.height, 'una acción de la confirmación baja de 44 px').toBeGreaterThanOrEqual(44);
  }
  await confirm.getByRole('button', { name: 'Cancelar' }).click();
  await expect(confirm).toBeHidden();
}

async function assertHistory(page: Page, api: Sessions, width: number, height: number): Promise<void> {
  const branch = await api.as(branchA);
  const warehouse = await api.as(warehouseRole);
  const battery = await arrangeSellableBattery({ branch, warehouse });
  const sale = await arrangeSale(branch, battery);

  await page.setViewportSize({ width, height });
  await openHistory(page);
  await page.getByLabel('Buscar venta').fill(sale.warrantyNumber);
  await expect(page.getByText('Mostrando 1–1 de 1 ventas')).toBeVisible();
  await assertNoOverflow(page, width);

  // Los filtros se apilan en una columna y el paginador conserva sus controles de 44 px.
  const filters = await page.evaluate<{ search: Box; payment: Box }>(() => {
    const box = (label: HTMLElement): Box => {
      const rect = label.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height };
    };
    const search = document.querySelector<HTMLElement>('#sales-search')!.closest('label')!;
    const payment = document.querySelector<HTMLElement>('#sales-payment')!.closest('label')!;
    return { search: box(search), payment: box(payment) };
  });
  expect(Math.abs(filters.search.left - filters.payment.left), 'los filtros no comparten la columna').toBeLessThanOrEqual(1);
  expect(filters.payment.top, 'la forma de pago no queda debajo de la búsqueda').toBeGreaterThanOrEqual(
    filters.search.bottom - 1);
  for (const selector of ['.pos-panel .pager .page-controls button', '.pos-panel .pager .page-controls select',
    '.pos-panel .pager .current-page']) {
    const controls = page.locator(selector);
    const count = await controls.count();
    for (let index = 0; index < count; index += 1) {
      const box = await controls.nth(index).boundingBox();
      expect(box, `${selector} no se midió`).not.toBeNull();
      expect(box!.height, `${selector} baja de 44 px`).toBeGreaterThanOrEqual(44);
    }
  }

  // La tabla densa se lee como tarjeta: la cabecera queda accesible pero recortada, cada fila es
  // un grid y cada celda conserva su data-label con la acción de 44 px.
  const row = historyRow(page, sale.sequence);
  await expect(row).toBeVisible();
  const tableAudit = await page.evaluate<{
    theadClipped: boolean; rowDisplay: string; rowBox: Box; cells: { label: string | null; display: string }[];
    actions: { height: number; width: number }[];
  }>(() => {
    const table = document.querySelector<HTMLElement>('table.sales-table')!;
    const thead = table.querySelector<HTMLElement>('thead')!;
    const theadStyle = getComputedStyle(thead);
    const tr = document.querySelector<HTMLElement>('table.sales-table tbody tr.sales-row')!;
    const rowRect = tr.getBoundingClientRect();
    return {
      theadClipped: theadStyle.position === 'absolute' && theadStyle.overflow === 'hidden'
        && thead.getBoundingClientRect().width <= 1,
      rowDisplay: getComputedStyle(tr).display,
      rowBox: { left: rowRect.left, right: rowRect.right, top: rowRect.top, bottom: rowRect.bottom,
        width: rowRect.width, height: rowRect.height },
      cells: Array.from(tr.querySelectorAll<HTMLElement>(':scope > td')).map(cell => ({
        label: cell.getAttribute('data-label'), display: getComputedStyle(cell).display,
      })),
      actions: Array.from(tr.querySelectorAll<HTMLElement>('.sales-actions :is(button, a)')).map(action => {
        const rect = action.getBoundingClientRect();
        return { height: rect.height, width: rect.width };
      }),
    };
  });
  expect(tableAudit.theadClipped, 'la cabecera de la tabla no queda recortada para lectores').toBe(true);
  expect(tableAudit.rowDisplay, 'la fila del historial no se muestra como tarjeta').toBe('grid');
  expect(tableAudit.rowBox.left).toBeGreaterThanOrEqual(-0.5);
  expect(tableAudit.rowBox.right).toBeLessThanOrEqual(width + 0.5);
  expect(tableAudit.cells.map(cell => cell.label)).toEqual([
    'Venta', 'Garantía', 'Fecha y hora', 'Cliente', 'Forma de pago',
    'Líneas', 'Garantías', 'Total', 'Acciones',
  ]);
  expect(tableAudit.cells.every(cell => cell.display === 'block')).toBe(true);
  expect(tableAudit.actions.length).toBeGreaterThan(0);
  for (const action of tableAudit.actions) {
    expect(action.height, 'una acción de la tarjeta baja de 44 px').toBeGreaterThanOrEqual(44);
  }

  // El detalle se abre a pantalla completa en el drawer lateral y sus líneas se apilan sin scroll.
  const drawer = await openSaleDetail(page, sale.sequence);
  await settled(drawer);
  const drawerBox = await drawer.boundingBox();
  expect(drawerBox).not.toBeNull();
  expect(drawerBox!.x).toBeGreaterThanOrEqual(-0.5);
  expect(drawerBox!.width, 'el detalle no ocupa el ancho angosto').toBeGreaterThanOrEqual(width - 1);
  expect(drawerBox!.height).toBeGreaterThanOrEqual(height - 1);
  await assertNoOverflow(page, width);
  const detailLines = await page.evaluate<{ display: string; wrap: { client: number; scroll: number } }>(() => {
    const tr = document.querySelector<HTMLElement>('.sales-detail-lines tbody tr')!;
    const wrap = tr.closest<HTMLElement>('.pos-table-wrap')!;
    return { display: getComputedStyle(tr).display,
      wrap: { client: wrap.clientWidth, scroll: wrap.scrollWidth } };
  });
  expect(detailLines.display).toBe('grid');
  expect(detailLines.wrap.scroll, 'el detalle scrollea de costado a 390').toBeLessThanOrEqual(detailLines.wrap.client);
  await closeSaleDetail(page, sale.sequence);

  // El modal de devolución abre como hoja de ancho completo con controles de 44 px.
  const returnButton = row.getByRole('button', { name: `Devolver la venta ${sale.sequence}` });
  await expect(returnButton).toBeVisible();
  await returnButton.click();
  const modal = page.getByRole('dialog', { name: `Devolver la venta #${sale.sequence}` });
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Devolver la venta entera' })).toBeVisible();
  await settled(modal);
  await assertNoOverflow(page, width);
  const modalBox = await modal.boundingBox();
  expect(modalBox).not.toBeNull();
  expect(modalBox!.width, 'el modal de devolución no ocupa el ancho angosto').toBeGreaterThanOrEqual(width - 1);
  for (const control of [
    modal.getByRole('radio', { name: 'Devolución total (cancelación)' }).locator('..'),
    modal.getByRole('radio', { name: 'Devolución parcial' }).locator('..'),
    modal.getByLabel('Motivo de la devolución'),
  ]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height, 'un control de la devolución baja de 44 px').toBeGreaterThanOrEqual(44);
  }
  await modal.getByRole('button', { name: 'Cancelar' }).click();
  await expect(modal).toBeHidden();
}

for (const size of sizes) {
  test(`el punto de venta a ${size.width}×${size.height} se apila sin desbordar y conserva 44 px`,
    async ({ page, api }) => {
      await assertPos(page, api, size.width, size.height);
    });
  test(`el historial a ${size.width}×${size.height} muestra tarjetas y overlays de ancho completo`,
    async ({ page, api }) => {
      await assertHistory(page, api, size.width, size.height);
    });
}
