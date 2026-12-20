import type { Page, Response } from '@playwright/test';
import {
  arrangedClosure, arrangedProposal, branchB, branchBSession, branchHistory, centsOf, closeEverything,
  closingDocument, decideClosing, ensureCommission, expect, freeBranch, knownBranchId, knownBranchName,
  openBranchTray, openClosing, plainDraft, proposeClosing, proposeCorrection, saveCashDraft,
  statusTag, test, uniqueText, warehouseRole, wire, type BranchHistoryCounts,
} from './harness';

/**
 * S3, S5, S7 · la bandeja de rendiciones de la sucursal rediseñada.
 *
 * `#/rendicion` monta ahora la lista densa de la sucursal: búsqueda en el servidor con su debounce,
 * chips de estado con los conteos de `status_counts`, paginado 25/50/100 y selección de fila que
 * carga el documento en el panel lateral. La prueba afirma cada acto contra
 * `GET /api/closings/branch-history` del servidor real y siembra lo que cada caso necesita por el
 * contrato, nunca por el estado que otra prueba haya dejado.
 */

freeBranch();

test.use({ storageState: branchBSession });

function branchHistoryResponse(response: Response,
  match: (params: URLSearchParams) => boolean): boolean {
  if (response.request().method() !== 'GET') return false;
  const url = new URL(response.url());
  if (url.pathname !== '/api/closings/branch-history') return false;
  if (url.searchParams.get('branch_location_id') !== String(knownBranchId)) return false;
  return match(url.searchParams);
}

function statusChips(counts: BranchHistoryCounts): string[] {
  const total = counts.open + counts.proposed + counts.rejected + counts.closed;
  return [
    `Todas ${total}`,
    `Abierta ${counts.open}`,
    `Propuesta a la sucursal ${counts.proposed}`,
    `Devuelta por la sucursal ${counts.rejected}`,
    `Cerrada ${counts.closed}`,
    `Corrección pendiente ${counts.correction_pending}`,
  ];
}

async function expectStatusChips(page: Page, counts: BranchHistoryCounts): Promise<void> {
  const filters = page.getByRole('group', { name: 'Filtrar por estado' });
  await expect(filters.getByRole('button')).toHaveText(statusChips(counts));
}

test('la bandeja busca en el servidor, muestra la coincidencia y el estado vacío con su limpieza',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    const observation = uniqueText('Cierre buscado en la bandeja');
    const closed = await arrangedClosure(warehouse, branch, knownBranchId, observation);

    await openBranchTray(page);
    const search = page.getByLabel('Buscar en la bandeja');
    await expect(search).toBeVisible();

    // El acto: escribir una observación propia. La espera es del pedido al servidor con `search=`.
    const searched = page.waitForResponse(response =>
      branchHistoryResponse(response, params => params.get('search') === observation
        && params.get('page') === '1' && params.get('page_size') === '25'));
    await search.fill(observation);
    const reply = await searched;
    expect(reply.status()).toBe(200);
    const answer = await reply.json() as {
      closings: readonly { readonly id: number }[];
      total_closings: number;
      status_counts: BranchHistoryCounts;
    };
    expect(answer.closings.map(row => row.id)).toEqual([closed.id]);
    expect(answer.total_closings).toBe(1);
    // La misma búsqueda leída por el contrato: la lista es la del servidor, no un filtro local.
    const contract = await branchHistory(branch, knownBranchId, { search: observation });
    expect(contract.closings.map(row => row.id)).toEqual([closed.id]);
    expect(contract.total_closings).toBe(1);

    await expect(page.locator('table.branch-tray-table tbody tr')).toHaveCount(1);
    await expect(page.locator(`tr[data-closing-id="${closed.id}"]`)).toBeVisible();

    // Una búsqueda sin coincidencias: el estado vacío nombra el término y ofrece limpiar la búsqueda.
    const missing = `sin-coincidencia-${Date.now().toString(36)}`;
    const emptySearch = page.waitForResponse(response =>
      branchHistoryResponse(response, params => params.get('search') === missing));
    await search.fill(missing);
    const emptyReply = await emptySearch;
    expect(emptyReply.status()).toBe(200);
    const emptyAnswer = await emptyReply.json() as {
      closings: readonly unknown[];
      total_closings: number;
    };
    expect(emptyAnswer.closings).toEqual([]);
    expect(emptyAnswer.total_closings).toBe(0);
    await expect(page.getByText(`Sin coincidencias para «${missing}».`, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Limpiar búsqueda' })).toBeVisible();

    const cleared = page.waitForResponse(response =>
      branchHistoryResponse(response, params => !params.has('search') && params.get('page') === '1'));
    await page.getByRole('button', { name: 'Limpiar búsqueda' }).click();
    await cleared;
    await expect(search).toHaveValue('');
    await expect(page.locator(`tr[data-closing-id="${closed.id}"]`)).toBeVisible();
  });

test('la búsqueda encuentra la rendición por su número visible', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const branch = await api.as(branchB);
  await ensureCommission(warehouse, knownBranchId);
  const closed = await arrangedClosure(warehouse, branch, knownBranchId,
    uniqueText('Cierre buscado por su número'));

  await openBranchTray(page);
  const search = page.getByLabel('Buscar en la bandeja');
  await expect(search).toBeVisible();
  const searched = page.waitForResponse(response =>
    branchHistoryResponse(response, params => params.get('search') === `#${closed.id}`
      && params.get('page') === '1' && params.get('page_size') === '25'));
  await search.fill(`#${closed.id}`);
  const reply = await searched;
  expect(reply.status()).toBe(200);
  const answer = await reply.json() as {
    closings: readonly { readonly id: number }[];
    total_closings: number;
  };
  expect(answer.closings.map(row => row.id)).toContain(closed.id);
  await expect(page.locator(`tr[data-closing-id="${closed.id}"]`)).toBeVisible();
});

test('la bandeja pagina 25/50/100 en el servidor y la fila elegida carga su detalle en el panel lateral',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    await closeEverything(warehouse, branch, knownBranchId);

    // La semilla del paginado: más de 50 rendiciones cerradas, armadas por el contrato, para que las
    // tres páginas de 25, 50 y 100 tengan algo que mostrar y recortar de verdad.
    const seeded = 51;
    for (let index = 0; index < seeded; index += 1) {
      const opened = await openClosing(warehouse, knownBranchId);
      await saveCashDraft(warehouse, opened.id, plainDraft(opened));
      const proposed = await proposeClosing(warehouse, opened.id);
      const closed = await decideClosing(branch, proposed.id, { decision: 'accepted' });
      if (closed.status !== 'closed') {
        throw new Error(`la rendición sembrada #${closed.id} quedó en ${closed.status}`);
      }
    }
    const snapshot = await branchHistory(branch, knownBranchId, { pageSize: 25 });
    const total = snapshot.total_closings;
    expect(total).toBeGreaterThan(50);
    expect(snapshot.closings).toHaveLength(25);

    await openBranchTray(page);
    const table = page.locator('table.branch-tray-table');
    const pager = page.getByRole('navigation', { name: 'Paginación de la bandeja' });
    const size = page.locator('#branch-tray-size');
    await expect(size.locator('option')).toHaveText(['25', '50', '100']);
    await expect(table.locator('tbody tr')).toHaveCount(25);
    await expect(pager.locator('.range')).toHaveText(`Mostrando 1–25 de ${total} rendiciones`);

    // Pasar a la página siguiente con 25 filas: el pedido viaja al servidor con page=2.
    const secondPage = page.waitForResponse(response =>
      branchHistoryResponse(response, params => params.get('page') === '2'
        && params.get('page_size') === '25'));
    await pager.getByRole('button', { name: 'Siguiente página' }).click();
    await secondPage;
    await expect(pager.locator('.current-page')).toHaveText('2');
    await expect(table.locator('tbody tr')).toHaveCount(Math.min(25, total - 25));

    // 50 filas por página: vuelve a la primera y trae 50.
    const fifty = page.waitForResponse(response =>
      branchHistoryResponse(response, params => params.get('page') === '1'
        && params.get('page_size') === '50'));
    await size.selectOption('50');
    await fifty;
    await expect(table.locator('tbody tr')).toHaveCount(Math.min(50, total));
    await expect(pager.locator('.range')).toHaveText(
      `Mostrando 1–${Math.min(50, total)} de ${total} rendiciones`);

    // 100 filas por página: la lista entera cuando el total no pasa de cien.
    const hundred = page.waitForResponse(response =>
      branchHistoryResponse(response, params => params.get('page') === '1'
        && params.get('page_size') === '100'));
    await size.selectOption('100');
    await hundred;
    const rows100 = Math.min(100, total);
    await expect(table.locator('tbody tr')).toHaveCount(rows100);
    await expect(pager.locator('.range')).toHaveText(`Mostrando 1–${rows100} de ${total} rendiciones`);

    // La selección de una fila que no es la abierta por defecto lee su documento y lo pinta al lado.
    const chosenRow = table.locator('tbody tr').nth(1);
    const chosenId = Number(await chosenRow.getAttribute('data-closing-id'));
    expect(Number.isInteger(chosenId)).toBe(true);
    const chosenButton = chosenRow.getByRole('button', { name: `Abrir rendición #${chosenId}`, exact: true });
    const detailRead = page.waitForResponse(response => response.request().method() === 'GET'
      && new URL(response.url()).pathname === `/api/closings/${chosenId}`);
    await chosenButton.click();
    const detailReply = await detailRead;
    expect(detailReply.status()).toBe(200);
    await expect(chosenButton).toHaveAttribute('aria-pressed', 'true');
    const detail = page.locator('aside.branch-detail');
    await expect(detail.locator('.branch-detail-loading')).toHaveCount(0);
    await expect(detail.getByRole('heading', {
      level: 2, name: `Rendición de cuentas · ${knownBranchName}`, exact: true,
    })).toBeVisible();
    await expect(statusTag(page, 'Cerrada')).toBeVisible();
    // El documento que la API publica es el de la fila elegida, y es el que el panel muestra.
    const document = await closingDocument(warehouse, chosenId);
    expect(document.id).toBe(chosenId);
    expect(document.branch_location_id).toBe(knownBranchId);
  });

test('la bandeja marca la corrección pendiente en su fila y la filtra con su chip de conteo',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    const closed = await arrangedClosure(warehouse, branch, knownBranchId,
      uniqueText('Cierre con corrección en la bandeja'));
    const reason = uniqueText('Corregir la caja desde la bandeja');
    const corrected = centsOf(closed.counted_cash ?? '0.00') + 100;
    const pending = await proposeCorrection(warehouse, closed.id,
      { reason, payload: { counted_cash: wire(corrected) } });
    expect(pending.status).toBe('proposed');
    const snapshot = await branchHistory(branch, knownBranchId, { pageSize: 25 });
    expect(snapshot.status_counts.correction_pending).toBeGreaterThanOrEqual(1);
    expect(snapshot.total_closings).toBeGreaterThanOrEqual(1);

    await openBranchTray(page);
    await expectStatusChips(page, snapshot.status_counts);
    const row = page.locator(`tr[data-closing-id="${closed.id}"]`);
    await expect(row).toBeVisible();
    await expect(row).toContainText('Cerrada');
    await expect(row).toContainText('Espera tu decisión');
    await expect(row).toContainText('Corrección pendiente');

    const filtered = page.waitForResponse(response =>
      branchHistoryResponse(response, params => params.get('status') === 'correction_pending'
        && params.get('page') === '1'));
    const filters = page.getByRole('group', { name: 'Filtrar por estado' });
    await filters.getByRole('button', { name: /^Corrección pendiente/ }).click();
    const reply = await filtered;
    expect(reply.status()).toBe(200);
    await expect(filters.getByRole('button', { name: /^Corrección pendiente/ }))
      .toHaveAttribute('aria-pressed', 'true');
    const rows = page.locator('table.branch-tray-table tbody tr[data-closing-id]');
    await expect(rows).toHaveCount(snapshot.status_counts.correction_pending);
    await expect(row).toBeVisible();
    await expect(row).toContainText('Espera tu decisión');
    for (let index = 0; index < snapshot.status_counts.correction_pending; index += 1) {
      await expect(rows.nth(index)).toContainText('Espera tu decisión');
    }
  });

test('la bandeja marca la propuesta que espera decisión y su chip la filtra con los conteos del servidor',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    const proposed = await arrangedProposal(warehouse, branch, knownBranchId,
      uniqueText('Propuesta que espera en la bandeja'));
    expect(proposed.status).toBe('proposed');
    const snapshot = await branchHistory(branch, knownBranchId, { pageSize: 25 });
    expect(snapshot.status_counts.proposed).toBeGreaterThanOrEqual(1);

    await openBranchTray(page);
    await expectStatusChips(page, snapshot.status_counts);
    const row = page.locator(`tr[data-closing-id="${proposed.id}"]`);
    await expect(row).toBeVisible();
    await expect(row).toContainText('Propuesta a la sucursal');
    await expect(row).toContainText('Espera tu decisión');
    await expect(row).not.toContainText('Sin acciones');

    const filtered = page.waitForResponse(response =>
      branchHistoryResponse(response, params => params.get('status') === 'proposed'
        && params.get('page') === '1'));
    const filters = page.getByRole('group', { name: 'Filtrar por estado' });
    await filters.getByRole('button', { name: /^Propuesta a la sucursal/ }).click();
    const reply = await filtered;
    expect(reply.status()).toBe(200);
    await expect(filters.getByRole('button', { name: /^Propuesta a la sucursal/ }))
      .toHaveAttribute('aria-pressed', 'true');
    const rows = page.locator('table.branch-tray-table tbody tr[data-closing-id]');
    await expect(rows).toHaveCount(snapshot.status_counts.proposed);
    await expect(row).toBeVisible();
    await expect(row).toContainText('Espera tu decisión');
  });

test('a 390 px la bandeja pliega los filtros, el detalle abre a pantalla completa y el regreso enfoca la fila',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    const proposed = await arrangedProposal(warehouse, branch, knownBranchId,
      uniqueText('Propuesta angosta'));
    await page.setViewportSize({ width: 390, height: 844 });

    await openBranchTray(page);
    const overflow = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      htmlClient: document.documentElement.clientWidth,
      htmlScroll: document.documentElement.scrollWidth,
      bodyClient: document.body.clientWidth,
      bodyScroll: document.body.scrollWidth,
    }));
    expect(overflow.innerWidth).toBe(390);
    expect(overflow.htmlScroll).toBeLessThanOrEqual(overflow.htmlClient);
    expect(overflow.bodyScroll).toBeLessThanOrEqual(overflow.bodyClient);

    // Los chips se pliegan detrás del botón accesible y se abren al tocarlo.
    const toggle = page.locator('button.branch-filter-toggle');
    const filters = page.getByRole('group', { name: 'Filtrar por estado' });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(filters).toBeHidden();
    expect((await toggle.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(filters).toBeVisible();

    const search = page.getByLabel('Buscar en la bandeja');
    expect((await search.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    for (let index = 0; index < 6; index += 1) {
      expect((await filters.getByRole('button').nth(index).boundingBox())?.height ?? 0)
        .toBeGreaterThanOrEqual(44);
    }

    // Elegir la fila abre el detalle a pantalla completa, con su control de regreso de 44 px.
    const rowButton = page.getByRole('button', { name: `Abrir rendición #${proposed.id}`, exact: true });
    await expect(rowButton).toBeVisible();
    await rowButton.click();
    await expect(page.locator('.branch-closings')).toHaveAttribute('data-detail-open', 'true');
    const detail = page.locator('aside.branch-detail');
    await expect(detail).toBeVisible();
    const box = await detail.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeLessThanOrEqual(0.5);
    expect(box!.y).toBeLessThanOrEqual(0.5);
    expect(box!.width).toBeGreaterThanOrEqual(389);
    expect(box!.height).toBeGreaterThanOrEqual(843);
    await expect(detail.getByRole('heading', {
      level: 2, name: `Rendición de cuentas · ${knownBranchName}`, exact: true,
    })).toBeVisible();
    await expect(detail.locator('#closing-decision-answer')).toBeVisible();

    const back = detail.getByRole('button', { name: /Volver a la bandeja/ });
    await expect(back).toBeVisible();
    expect((await back.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    const tabs = detail.getByRole('tab');
    const tabCount = await tabs.count();
    expect(tabCount).toBeGreaterThan(0);
    for (let index = 0; index < tabCount; index += 1) {
      expect((await tabs.nth(index).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    const accept = detail.getByRole('button', { name: 'Aceptar y cerrar la rendición' });
    expect((await accept.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    // El regreso cierra el detalle y devuelve el foco a la fila que lo abrió.
    await back.click();
    await expect(page.locator('.branch-closings')).toHaveAttribute('data-detail-open', 'false');
    await expect(detail).toBeHidden();
    await expect(rowButton).toBeFocused();
  });
