import {
  arrangedClosure, branchB, closingBoardRow, closingHistory, ensureCommission, expect, freeBranch,
  knownBranchId, knownBranchName, openWarehouseClosings, selectBranch, statusTag, test, uniqueText,
  warehouseRole, warehouseSessionState,
} from './harness';

/**
 * S2 · la lista de rendiciones de una sucursal, tal como el Almacén la lee.
 *
 * La pantalla `#/rendiciones` no es un listado paginado: es el documento de trabajo de una sucursal,
 * y lo primero que el Almacén hace es elegir cuál. Lo que la pantalla publica de una sucursal sin
 * rendición abierta es su historia —la última rendición cerrada y cuántas hay—, así que la prueba
 * arma un cierre por el contrato y verifica que la pantalla describa ese mismo documento y no otro.
 */

freeBranch();

test.use({ storageState: warehouseSessionState });

test('el Almacén elige la sucursal y lee la última rendición de su historia',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    const observation = uniqueText('Cierre del historial');
    const closed = await arrangedClosure(warehouse, branch, knownBranchId, observation);
    expect(closed.status).toBe('closed');

    await openWarehouseClosings(page);
    // Rendiciones es la sección de la sesión: la navegación del Almacén la marca y su hash la restaura.
    await expect(page.getByRole('button', { name: 'Rendiciones' })).toHaveAttribute('aria-current', 'page');
    expect(new URL(page.url()).hash).toBe('#/rendiciones');
    // La bandeja publica la columna de diferencias de conteo y la celda del contrato (S5, S12).
    const boardTable = page.locator('table.closing-bandeja-table');
    await expect(boardTable).toBeVisible();
    await expect(boardTable.getByRole('columnheader', { name: 'Diferencias de conteo' }))
      .toBeVisible();
    await expect(boardTable.locator(`tr[data-closing-id="${closed.id}"] td`).nth(3))
      .toHaveText('0');
    expect((await closingBoardRow(warehouse, closed.id))?.count_differences).toBe(0);
    // La bandeja arranca sin sucursal elegida en el control de apertura; la lectura pide la
    // sucursal de esta corrida (S5).
    await expect(page.locator('#closing-branch')).toHaveValue('');

    await selectBranch(page);

    // La sucursal no tiene rendición abierta: la pantalla publica el último cierre de su historia.
    await expect(statusTag(page, 'Cerrada')).toBeVisible();
    await expect(page.getByText(`Mostrando la rendición #${closed.id} cerrada: no se reabre, se corrige con aprobación de la sucursal.`))
      .toBeVisible();
    await expect(page.getByRole('button', { name: 'Abrir rendición de cuentas' })).toBeVisible();
    // No está congelada: una rendición cerrada no retiene a la sucursal.
    await expect(page.getByText('Sucursal congelada')).toHaveCount(0);
    // La observación que el operador firmó en ese cierre se lee sobre el documento abierto, en
    // su campo de la solapa Caja y fondo (S8).
    await page.getByRole('tab', { name: /^Caja y fondo/ }).click();
    await expect(page.getByLabel('Observación del cierre', { exact: true }))
      .toHaveValue(observation);

    // Y es la misma fila que la historia de la sucursal publica por el contrato.
    const history = await closingHistory(warehouse, knownBranchId);
    expect(history.total_closings).toBeGreaterThan(0);
    expect(history.closings[0].id).toBe(closed.id);
    expect(history.closings[0].status).toBe('closed');
    expect(history.closings[0].branch_location_id).toBe(knownBranchId);
    expect(history.closings[0].branch_name).toBe(knownBranchName);
    expect(history.closings[0].observation).toBe(observation);
  });
