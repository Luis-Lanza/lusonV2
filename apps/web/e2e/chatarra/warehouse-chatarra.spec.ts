import type { Page } from '@playwright/test';
import {
  allChatarraBalances, arrangeClosedDelivery, branchB, branchBSession, chatarraBuyersSearch,
  chatarraSale, chatarraSales, expect, formatKg, formatKgPlain, formatMoney, formatUnits, freeBranch,
  kgMilli, openChatarraFromMenu, origin, scrapFigure, test, uniqueBuyerName, uniqueMotive, usedModelRow,
  warehouseRole, warehouseSessionState, type ChatarraSaleDocument,
} from './harness';

/**
 * T6 · la vertical de chatarra y usadas del almacén (`#/chatarra`) de punta a punta en un navegador
 * real: el menú del administrador del almacén, las dos pestañas, el saldo que entrega una rendición
 * cerrada real, el alta de un comprador, la venta multilínea con «Vender todo lo disponible», el
 * rechazo de una sobreventa conservando el modal, el contradocumento negativo con motivo obligatorio
 * que restaura el saldo, el papel imprimible de la venta y del contradocumento, y el ancho de 390 px.
 *
 * Sigue las convenciones de `e2e/closings/`: reusa el arnés de rendiciones para armar una entrega
 * real de chatarra y usadas, y ejercita cada acto por la pantalla; lo que la prueba afirma del
 * servidor lo lee del contrato (`apps/api/docs/chatarra.md`) en la misma sesión.
 */

freeBranch();

test.use({ storageState: warehouseSessionState });

/** Optional visual-check artifacts: only writes when CHATARRA_VISUAL_DIR names a directory. */
async function snap(page: Page, name: string): Promise<void> {
  const directory = process.env.CHATARRA_VISUAL_DIR?.trim();
  if (!directory) return;
  await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true });
}

test('el almacén vive la vertical de chatarra: saldos, comprador, venta, sobreventa, contradocumento, papel y 390 px',
  async ({ page, api }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);

    // Una rendición cerrada real de Sucursal B entrega chatarra (Cobre, kg) y usadas (un modelo único).
    const arranged = await arrangeClosedDelivery({ warehouse, branch });
    const { purchase, closing } = arranged;
    const afterClose = await allChatarraBalances(warehouse);
    const beforeScrap = arranged.before.scrap.find(row => row.material_id === purchase.materialId);
    const afterScrap = afterClose.scrap.find(row => row.material_id === purchase.materialId);
    if (beforeScrap === undefined || afterScrap === undefined) {
      throw new Error(`el saldo de chatarra no publicó el material ${purchase.materialId}`);
    }
    expect(kgMilli(afterScrap.delivered) - kgMilli(beforeScrap.delivered))
      .toBe(kgMilli(purchase.scrapKg));
    expect(kgMilli(afterScrap.available) - kgMilli(beforeScrap.available))
      .toBe(kgMilli(purchase.scrapKg));
    expect(arranged.before.used.find(row => row.model === purchase.model)).toBeUndefined();
    const usedAfterClose = afterClose.used.find(row => row.model === purchase.model);
    expect(usedAfterClose).toBeDefined();
    expect(usedAfterClose?.delivered).toBe(String(purchase.usedUnits));
    expect(usedAfterClose?.available).toBe(String(purchase.usedUnits));

    // S1: el administrador ve Chatarra en el menú del almacén y la abre.
    await openChatarraFromMenu(page);
    await expect(page.getByRole('tablist', { name: 'Secciones de chatarra' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Chatarra' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: 'Baterías usadas' }))
      .toHaveAttribute('aria-selected', 'false');

    // S2/S3: el saldo de chatarra y la historia de ingresos reflejan la rendición cerrada.
    await expect(scrapFigure(page, purchase.materialName).locator('dd'))
      .toHaveText(formatKg(afterScrap.available));
    await expect(scrapFigure(page, purchase.materialName).locator('small')).toContainText(
      `Entregado ${formatKgPlain(afterScrap.delivered)} · Vendido ${formatKgPlain(afterScrap.sold)}`);
    await expect(page.getByRole('table', { name: 'Movimientos de chatarra' })).toBeVisible();
    const ingresoRowButton = page.getByRole('button', { name: new RegExp(`^#${closing.id}\\s*›?$`) });
    await expect(ingresoRowButton).toBeVisible();
    await snap(page, '01-1440-chatarra');

    // S11/S14: la pestaña Baterías usadas publica el saldo real del modelo entregado y su total.
    await page.getByRole('tab', { name: 'Baterías usadas' }).click();
    await expect(page.getByRole('tab', { name: 'Baterías usadas' }))
      .toHaveAttribute('aria-selected', 'true');
    const usedTotal = afterClose.used.reduce((sum, row) => sum + BigInt(row.available), 0n);
    await expect(page.locator('.chat-figure-total dd')).toHaveText(formatUnits(usedTotal.toString()));
    const modelRow = usedModelRow(page, purchase.model);
    await expect(modelRow).toBeVisible();
    await expect(modelRow).toContainText(purchase.model);
    await expect(modelRow).toContainText(formatUnits(String(purchase.usedUnits)));
    await expect(page.getByRole('button', { name: new RegExp(`^#${closing.id}\\s*›?$`) })).toBeVisible();
    await snap(page, '02-1440-usadas');

    await page.getByRole('tab', { name: 'Chatarra' }).click();

    // S5: alta de un comprador en el registro de la sección desde su modal.
    const buyerName = uniqueBuyerName('venta');
    const buyerContact = 'Marta Quispe · 2 555 0181';
    await page.getByRole('button', { name: 'Compradores', exact: true }).click();
    const buyersDialog = page.getByRole('dialog', { name: 'Compradores' });
    await expect(buyersDialog).toBeVisible();
    await buyersDialog.getByLabel('Nombre', { exact: true }).fill(buyerName);
    await buyersDialog.getByLabel('Contacto (opcional)', { exact: true }).fill(buyerContact);
    await snap(page, '03-1440-compradores');
    await buyersDialog.getByRole('button', { name: 'Guardar comprador', exact: true }).click();
    await expect(buyersDialog.locator('.chat-status')).toHaveText(`Comprador ${buyerName} guardado.`);
    const savedBuyers = await chatarraBuyersSearch(warehouse, buyerName);
    expect(savedBuyers.buyers.some(entry => entry.name === buyerName && entry.contact === buyerContact))
      .toBe(true);
    await buyersDialog.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(buyersDialog).toHaveCount(0);

    // S4/S6/S9: venta multilínea con comprador del registro y «Vender todo lo disponible».
    await page.getByRole('button', { name: 'Registrar venta', exact: true }).click();
    const saleDialog = page.getByRole('dialog', { name: 'Registrar venta' });
    await expect(saleDialog).toBeVisible();
    const buyerSelect = saleDialog.getByRole('combobox', { name: 'Comprador', exact: true });
    await expect.poll(async () => buyerSelect.evaluate((select: HTMLSelectElement, name: string) =>
      [...select.options].some(option => option.textContent === name), buyerName)).toBe(true);
    await buyerSelect.selectOption({ label: buyerName });
    const totalSalesBefore = (await chatarraSales(warehouse)).total_sales;

    await saleDialog.getByRole('button', { name: 'Vender todo lo disponible', exact: true }).click();
    await expect(saleDialog.getByRole('status')).toContainText('líneas cargadas con todo el saldo');
    await expect(saleDialog.getByLabel('Kilos de la línea 1', { exact: true })).toBeVisible();

    const scrapTable = saleDialog.locator('table[aria-label="Líneas de chatarra de la venta"]');
    const usedTable = saleDialog.locator('table[aria-label="Líneas de usadas de la venta"]');
    const scrapRows = scrapTable.locator('tbody tr');
    const usedRows = usedTable.locator('tbody tr');
    let cobreLine = 0;
    for (let index = 0; index < await scrapRows.count(); index += 1) {
      const selected = await scrapRows.nth(index).locator('select option:checked').textContent();
      if (selected?.trim() === purchase.materialName) { cobreLine = index + 1; break; }
    }
    expect(cobreLine).toBeGreaterThan(0);
    let usedLine = 0;
    for (let index = 0; index < await usedRows.count(); index += 1) {
      const model = await saleDialog.getByLabel(`Modelo de la línea ${index + 1}`, { exact: true }).inputValue();
      if (model.trim().toUpperCase() === purchase.model) { usedLine = index + 1; break; }
    }
    expect(usedLine).toBeGreaterThan(0);

    const fillPrices = async () => {
      const scrapPrices = saleDialog.getByLabel(/^Precio por kg de la línea \d+$/);
      for (let index = 0; index < await scrapPrices.count(); index += 1) {
        await scrapPrices.nth(index).fill('1.200');
      }
      const usedPrices = saleDialog.getByLabel(/^Precio por unidad de la línea \d+$/);
      for (let index = 0; index < await usedPrices.count(); index += 1) {
        await usedPrices.nth(index).fill('8.000');
      }
      await expect(saleDialog.locator('dl.chat-total-line dd')).not.toHaveText('$ 0');
    };
    await fillPrices();
    const kgField = saleDialog.getByLabel(`Kilos de la línea ${cobreLine}`, { exact: true });
    const originalKg = await kgField.inputValue();
    expect(originalKg).not.toBe('');
    await snap(page, '04-1440-modal-venta');
    const expectedTotalText = (await saleDialog.locator('dl.chat-total-line dd').textContent())?.trim() ?? '';

    // S3/S11: sobreventa de chatarra rechazada por el servidor; el modal sigue abierto con el borrador.
    await kgField.fill('999,000');
    const emitSale = saleDialog.getByRole('button', { name: 'Emitir la venta y descontar stock', exact: true });
    await expect(emitSale).toBeEnabled();
    await emitSale.click();
    await expect(saleDialog.getByText(
      new RegExp(`Saldo insuficiente para ${purchase.materialName}`))).toBeVisible();
    await expect(saleDialog).toBeVisible();
    await expect(kgField).toHaveValue('999,000');
    expect((await chatarraSales(warehouse)).total_sales).toBe(totalSalesBefore);

    // El borrador vuelve al saldo disponible y se emite la venta real con su número CH-….
    await saleDialog.getByRole('button', { name: 'Vender todo lo disponible', exact: true }).click();
    await expect(kgField).toHaveValue(originalKg);
    await fillPrices();
    await expect(emitSale).toBeEnabled();
    await emitSale.click();
    const saleNotice = page.getByText(/^Venta CH-\d{6} emitida\.$/);
    await expect(saleNotice).toBeVisible();
    const saleNoticeText = (await saleNotice.textContent())?.trim() ?? '';
    const saleNumber = /^Venta (CH-\d{6}) emitida\.$/.exec(saleNoticeText)?.[1];
    expect(saleNumber).toBeDefined();
    await expect(page.getByRole('dialog', { name: 'Registrar venta' })).toHaveCount(0);

    const saleSummary = (await chatarraSales(warehouse)).sales.find(row => row.number === saleNumber);
    expect(saleSummary).toBeDefined();
    const saleDoc: ChatarraSaleDocument = await chatarraSale(warehouse, saleSummary!.id);
    expect(saleDoc.buyer_name).toBe(buyerName);
    expect(saleDoc.reverses_sale_id).toBeNull();
    const cobreSaleLine = saleDoc.scrap_lines.find(line => line.material_id === purchase.materialId);
    const usedSaleLine = saleDoc.used_lines.find(line => line.model === purchase.model);
    expect(cobreSaleLine?.kg).toBe(afterScrap.available);
    expect(usedSaleLine?.units).toBe(Number(usedAfterClose?.available));
    expect(formatMoney(saleDoc.total)).toBe(expectedTotalText);

    const ficha = page.locator('section.chat-detail');
    await expect(ficha.locator('.chat-doc').filter({ hasText: saleNumber! })).toBeVisible();
    await expect(ficha).toContainText(buyerName);
    await expect(ficha).toContainText(expectedTotalText);
    await snap(page, '05-1440-ficha-venta');

    // El papel imprimible de la venta es alcanzable desde la ficha y responde el PDF de su número.
    const salePaperLink = ficha.getByRole('link',
      { name: `Descargar el papel de la venta ${saleNumber}` });
    await expect(salePaperLink).toHaveAttribute('href', `/api/chatarra/sales/${saleDoc.id}/paper`);
    await expect(salePaperLink).toHaveAttribute('download', `venta-chatarra-${saleNumber}.pdf`);
    const salePaper = await warehouse.request.get(`/api/chatarra/sales/${saleDoc.id}/paper`);
    expect(salePaper.status()).toBe(200);
    expect(salePaper.headers()['content-type']).toBe('application/pdf');
    expect(salePaper.headers()['content-disposition'])
      .toBe(`attachment; filename="venta-chatarra-${saleNumber}.pdf"`);
    const salePdf = (await salePaper.body()).toString('latin1');
    expect(salePdf.startsWith('%PDF-')).toBe(true);
    for (const want of [saleNumber!, buyerName, formatKg(cobreSaleLine!.kg),
      formatMoney(saleDoc.total)]) {
      expect(salePdf).toContain(want);
    }

    // S8: contradocumento negativo con motivo obligatorio, emitido una sola vez, que restaura el saldo.
    await ficha.getByRole('button', { name: 'Corregir con contradocumento', exact: true }).click();
    const corrDialog = page.getByRole('dialog',
      { name: new RegExp(`Contradocumento negativo · ${saleNumber}`) });
    await expect(corrDialog).toBeVisible();
    const corrSubmit = corrDialog.getByRole('button', { name: 'Emitir contradocumento', exact: true });
    await expect(corrSubmit).toBeDisabled();
    const motive = uniqueMotive('restaura');
    await corrDialog.getByLabel('Motivo de la corrección (obligatorio)', { exact: true }).fill(motive);
    await expect(corrSubmit).toBeEnabled();
    await snap(page, '06-1440-contradocumento');
    await corrSubmit.click();
    await expect(corrDialog).toHaveCount(0);
    const corrNotice = page.getByText(/^Contradocumento CH-\d{6}-C emitido\.$/);
    await expect(corrNotice).toBeVisible();
    const corrNumber = /^Contradocumento (CH-\d{6}-C) emitido\.$/
      .exec((await corrNotice.textContent())?.trim() ?? '')?.[1];
    expect(corrNumber).toBe(`${saleNumber}-C`);
    await expect(ficha.locator('.chat-doc').filter({ hasText: corrNumber! })).toBeVisible();
    await expect(ficha).toContainText(`Motivo: ${motive}`);
    await snap(page, '07-1440-ficha-contradocumento');

    const correctionSummary = (await chatarraSales(warehouse)).sales
      .find(row => row.number === corrNumber);
    expect(correctionSummary?.reverses_sale_id).toBe(saleDoc.id);
    const correctionDoc = await chatarraSale(warehouse, correctionSummary!.id);
    expect(correctionDoc.motive).toBe(motive);
    expect(correctionDoc.total.startsWith('-')).toBe(true);
    expect((await chatarraSale(warehouse, saleDoc.id)).corrected_by).toBe(correctionDoc.id);

    // El saldo quedó restaurado al de la rendición cerrada, en la pantalla y en el contrato.
    const restored = await allChatarraBalances(warehouse);
    const restoredScrap = restored.scrap.find(row => row.material_id === purchase.materialId);
    const restoredUsed = restored.used.find(row => row.model === purchase.model);
    expect(restoredScrap?.available).toBe(afterScrap.available);
    expect(restoredScrap?.sold).toBe(afterScrap.sold);
    expect(restoredUsed?.available).toBe(String(purchase.usedUnits));
    await expect(scrapFigure(page, purchase.materialName).locator('dd'))
      .toHaveText(formatKg(afterScrap.available));

    // El papel del contradocumento también es alcanzable desde su ficha.
    const counterPaperLink = ficha.getByRole('link',
      { name: `Descargar el papel del contradocumento ${corrNumber}` });
    await expect(counterPaperLink).toHaveAttribute('href', `/api/chatarra/sales/${correctionDoc.id}/paper`);
    await expect(counterPaperLink).toHaveAttribute('download', `venta-chatarra-${corrNumber}.pdf`);
    const counterPaper = await warehouse.request.get(`/api/chatarra/sales/${correctionDoc.id}/paper`);
    expect(counterPaper.status()).toBe(200);
    expect(counterPaper.headers()['content-type']).toBe('application/pdf');
    expect(counterPaper.headers()['content-disposition'])
      .toBe(`attachment; filename="venta-chatarra-${corrNumber}.pdf"`);
    const counterPdf = (await counterPaper.body()).toString('latin1');
    const counterPaperTotal = formatMoney(correctionDoc.total).replace('−$', '-$');
    for (const want of [corrNumber!, motive, counterPaperTotal]) {
      expect(counterPdf).toContain(want);
    }

    // S14/angosto: a 390 px la sección no se mueve de costado en ninguna de sus pestañas.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('navigation', { name: 'Navegación móvil' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Chatarra y usadas' })).toBeVisible();
    const noSideways = async () => {
      const audit = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        htmlClientWidth: document.documentElement.clientWidth,
        htmlScrollWidth: document.documentElement.scrollWidth,
        bodyClientWidth: document.body.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
      }));
      expect(audit.innerWidth).toBe(390);
      expect(audit.htmlScrollWidth, 'documentElement desborda a 390 px')
        .toBeLessThanOrEqual(audit.htmlClientWidth);
      expect(audit.bodyScrollWidth, 'body desborda a 390 px')
        .toBeLessThanOrEqual(audit.bodyClientWidth);
    };
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => resolve()))));
    const narrowMetrics = await page.evaluate(() => {
      const box = (element: Element): { top: number; bottom: number; height: number; left: number; right: number; width: number } => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: rect.height,
          left: rect.left, right: rect.right, width: rect.width };
      };
      const nav = document.querySelector<HTMLElement>('.bottom-nav')!;
      const tabs = document.querySelector<HTMLElement>('.chat-tabs')!;
      const balances = Array.from(document.querySelectorAll<HTMLElement>('.chat-bal .chat-figure'));
      const navItems = Array.from(nav.querySelectorAll<HTMLElement>('a, button'));
      return {
        innerWidth: window.innerWidth, innerHeight: window.innerHeight, scrollY: window.scrollY,
        nav: box(nav), navScrollWidth: nav.scrollWidth, navClientWidth: nav.clientWidth,
        navItems: navItems.map(box), tabs: box(tabs), balances: balances.map(box),
        section: box(document.querySelector<HTMLElement>('.chat-section')!),
        htmlClientWidth: document.documentElement.clientWidth,
        htmlScrollWidth: document.documentElement.scrollWidth,
      };
    });
    expect(narrowMetrics.nav.height).toBeLessThanOrEqual(96);
    expect(narrowMetrics.nav.top).toBeGreaterThanOrEqual(narrowMetrics.tabs.bottom - 0.5);
    expect(narrowMetrics.navScrollWidth).toBeGreaterThan(narrowMetrics.navClientWidth);
    expect(narrowMetrics.navItems.length).toBeGreaterThan(1);
    for (const item of narrowMetrics.navItems) {
      expect(item.height).toBeGreaterThanOrEqual(44);
      expect(item.width).toBeGreaterThanOrEqual(44);
    }
    expect(narrowMetrics.balances.length).toBeGreaterThan(0);
    for (const balance of narrowMetrics.balances) {
      expect(balance.bottom, 'un saldo de chatarra queda tapado por la navegación al inicio')
        .toBeLessThanOrEqual(narrowMetrics.nav.top + 0.5);
    }
    expect(narrowMetrics.scrollY).toBe(0);
    expect(narrowMetrics.htmlScrollWidth).toBeLessThanOrEqual(narrowMetrics.htmlClientWidth);
    await noSideways();
    await snap(page, '08-390-chatarra');

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => resolve()))));
    const bottomMetrics = await page.evaluate(() => {
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: rect.height };
      };
      return {
        scrollY: window.scrollY, innerHeight: window.innerHeight,
        nav: box(document.querySelector<HTMLElement>('.bottom-nav')!),
        section: box(document.querySelector<HTMLElement>('.chat-section')!),
      };
    });
    expect(bottomMetrics.section.bottom, 'el final de la sección queda tapado por la navegación')
      .toBeLessThanOrEqual(bottomMetrics.nav.top + 0.5);
    await page.evaluate(() => window.scrollTo(0, 0));

    await page.getByRole('tab', { name: 'Baterías usadas' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Baterías usadas' })
      .getByText('1 modelo · unidades enteras')).toBeVisible();
    await expect(usedModelRow(page, purchase.model)).toBeVisible();
    await noSideways();
    await snap(page, '09-390-usadas');
    await page.getByRole('button', { name: 'Registrar venta', exact: true }).click();
    const narrowDialog = page.getByRole('dialog', { name: 'Registrar venta' });
    await expect(narrowDialog).toBeVisible();
    await noSideways();
    const narrowBodyOverflow = await narrowDialog.locator('.chat-modal-body').evaluate((element) => ({
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
    }));
    expect(narrowBodyOverflow.scrollWidth).toBeLessThanOrEqual(narrowBodyOverflow.clientWidth + 1);
    await snap(page, '10-390-modal-venta');
    await narrowDialog.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(narrowDialog).toHaveCount(0);
  });


test('una sucursal no ve Chatarra en su menú ni alcanza #/chatarra ni la API de chatarra',
  async ({ browser, api }) => {
    const context = await browser.newContext({ baseURL: origin, storageState: branchBSession });
    const page = await context.newPage();
    await page.goto('/#/inventario');
    await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Navegación principal' });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Chatarra', exact: true })).toHaveCount(0);
    await expect(nav.getByText('Chatarra', { exact: true })).toHaveCount(0);

    await page.goto('/#/chatarra');
    await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Chatarra y usadas' })).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: 'Secciones de chatarra' })).toHaveCount(0);

    const branch = await api.as(branchB);
    const refused = await branch.request.get('/api/chatarra/balances?page=1&page_size=25');
    expect(refused.status()).toBe(403);
    expect(await refused.json()).toEqual({ error: 'forbidden' });
    const paperRefused = await branch.request.get('/api/chatarra/sales/1/paper');
    expect(paperRefused.status()).toBe(403);
    expect(await paperRefused.json()).toEqual({ error: 'forbidden' });
    await context.close();
  });
