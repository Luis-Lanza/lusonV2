import {
  arrangeUsedPurchase, arrangedOpen, branchB, branchBSession, closingDocument, countMaterials,
  decideClosing, ensureCommission, expect, freeBranch, knownBranchId, openBranchDecision,
  openWarehouseSettlement, origin, pendingCorrectionPanel, plainDraft, proposeClosing,
  saveCashDraft, statusTag, test, uniqueText, usedBatteryStock, warehouseRole,
  warehouseSessionState,
} from './harness';

/**
 * S8 · la planilla de materiales se corrige después del cierre, y el acta firmada no se mueve.
 *
 * El cierre firma cuatro libros y, con esta versión, admite la corrección del quinto: la planilla de
 * materiales que la sucursal entrega al Almacén. La prueba arma un cierre cerrado de la Sucursal B con
 * una usada que esta corrida compró —un modelo propio, así que ninguna otra corrida pisa su fila— y la
 * cuenta desde la pantalla del Almacén antes de proponer, de modo que el acta firme un número conocido.
 *
 * El acto entero es uno: el Almacén abre el cierre, entra a la pestaña de las correcciones, escribe en
 * el campo de la línea el conteo que debió ser y el motivo, y propone; la sucursal lo lee en su propia
 * pantalla, ve la fila `Materiales` con el delta que aplicaría y acepta. Después la prueba lee el
 * contrato: el efecto `materials` que la aceptación publica, el delta que mueve el stock derivado de
 * usadas del Almacén y la planilla que el cierre sigue publicando tal como la firmó.
 */

freeBranch();

test.use({ storageState: warehouseSessionState });

test('el Almacén corrige una línea de materiales y el acta firmada queda intacta',
  async ({ page, browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);

    // El arreglo: el período compró una usada de un modelo propio y el cierre se lleva lo contado.
    const model = await arrangeUsedPurchase(warehouse, branch, knownBranchId);
    const opened = await arrangedOpen(warehouse, branch, knownBranchId);
    const seeded = opened.material_lines.find(row => row.kind === 'used' && row.model === model);
    if (seeded === undefined) {
      throw new Error(`la planilla de materiales no publicó la usada ${model} que el período compró`);
    }
    expect(seeded.expected_quantity).toBe('1');
    const counted = await countMaterials(warehouse, opened.id,
      [{ kind: 'used', model, counted_quantity: '1' }]);
    const countedLine = counted.material_lines.find(row => row.kind === 'used' && row.model === model);
    expect(countedLine?.counted_quantity).toBe('1');
    await saveCashDraft(warehouse, opened.id, plainDraft(opened));
    const proposed = await proposeClosing(warehouse, opened.id);
    const closed = await decideClosing(branch, proposed.id, { decision: 'accepted' });
    expect(closed.status).toBe('closed');

    // El acta que la sucursal firmó: la línea con el conteo que se le dio y su entrega.
    const signed = closed.material_lines.find(row => row.kind === 'used' && row.model === model);
    expect(signed?.counted_quantity).toBe('1');
    expect(signed?.delivered_quantity).toBe('1');

    // El stock de usadas del Almacén para ese modelo, que es el saldo que la entrega mueve (S4).
    const location = warehouseRole.locationId;
    const before = await usedBatteryStock(warehouse, location, model);
    expect(before).toBe(1);

    // El acto del Almacén: la pestaña de las correcciones del cierre.
    await openWarehouseSettlement(page);
    await expect(statusTag(page, 'Cerrada')).toBeVisible();
    await page.getByRole('tab', { name: /^Correcciones/ }).click();
    const corrections = page.locator('section[aria-labelledby="closing-corrections-title"]');
    await expect(corrections).toBeVisible();
    await expect(corrections).toContainText('El cierre no tiene correcciones');

    // El formulario de la planilla vive en el panel lateral ancho que abre «Proponer corrección»
    // (S10, T8): su título, una celda por línea sembrada con el conteo que el cierre firmó (S6).
    await corrections.getByRole('button', { name: 'Proponer corrección' }).click();
    const dialog = page.getByRole('dialog', { name: 'Proponer una corrección' });
    await expect(dialog).toBeVisible();
    const form = dialog.locator('section[aria-labelledby="closing-correction-materials-title"]');
    await expect(form.getByRole('heading', { name: 'Corrección de la planilla de materiales' }))
      .toBeVisible();
    const field = form.getByLabel(model, { exact: true });
    await expect(field).toHaveValue('1');

    const reason = uniqueText('La planilla contó una usada de menos');
    const corrected = 3;
    await field.fill(String(corrected));
    await expect(field).toHaveValue(String(corrected));
    await dialog.getByLabel('Motivo de la corrección', { exact: true }).fill(reason);
    const draftPreview = dialog.locator('table.closing-correction-draft-preview');
    await expect(draftPreview
      .locator(`tbody tr[data-material-key="used:${model}"] td`).nth(2))
      .toHaveText(String(corrected));
    await dialog.getByRole('button', { name: 'Enviar corrección a la sucursal' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('p.closing-status')).toHaveText(
      'Corrección propuesta a la sucursal: espera su aceptación o su rechazo con motivo.');

    // La pantalla publica la corrección que espera, con la fila `Materiales` y el delta que aplicaría.
    await expect(corrections).toContainText('Todavía no aplicada');
    await expect(corrections).toContainText(reason);
    const preview = corrections.locator('table.closing-correction-preview');
    const previewRow = preview.locator(`tbody tr[data-material-key="used:${model}"]`);
    await expect(previewRow).toBeVisible();
    await expect(previewRow.locator('td').nth(0)).toContainText('Materiales');
    await expect(previewRow.locator('td').nth(0)).toContainText(model);
    await expect(previewRow.locator('td').nth(1)).toHaveText('1');
    await expect(previewRow.locator('td').nth(2)).toHaveText(String(corrected));
    await expect(previewRow.locator('td').nth(3)).toHaveText(`+ ${corrected - 1} unidades`);

    // El documento persiste la quinta clave con la cantidad absoluta, y no aplica nada todavía: el
    // acta sigue firmada y el stock del Almacén no se movió (S2).
    const pen = await closingDocument(warehouse, closed.id);
    expect(pen.status).toBe('closed');
    expect(pen.corrections.length).toBe(1);
    const pending = pen.corrections[0];
    expect(pending.status).toBe('proposed');
    expect(pending.reason).toBe(reason);
    expect(pending.payload.material_quantities)
      .toEqual([{ kind: 'used', model, counted_quantity: String(corrected) }]);
    expect(pending.payload.counted_quantities).toBeUndefined();
    expect(pending.effects).toEqual([]);
    expect(pen.material_lines.find(row => row.kind === 'used' && row.model === model)
      ?.counted_quantity).toBe('1');
    expect(await usedBatteryStock(warehouse, location, model)).toBe(before);

    // El acto de la sucursal, desde su propia pantalla: lee la corrección pendiente y acepta.
    const branchContext = await browser.newContext({ baseURL: origin,
      storageState: branchBSession });
    try {
      const branchPage = await branchContext.newPage();
      await openBranchDecision(branchPage, closed.id);
      await expect(statusTag(branchPage, 'Cerrada')).toBeVisible();
      await branchPage.getByRole('tab', { name: /^Correcciones/ }).click();
      const pendingPanel = pendingCorrectionPanel(branchPage);
      await expect(pendingPanel).toBeVisible();
      await expect(pendingPanel).toContainText(reason);
      await expect(pendingPanel.getByText('Nada se aplica hasta que la aceptes.')).toBeVisible();
      const branchRow = pendingPanel.locator(`tbody tr[data-material-key="used:${model}"]`);
      await expect(branchRow).toBeVisible();
      await expect(branchRow.locator('td').nth(0)).toContainText('Materiales');
      await expect(branchRow.locator('td').nth(1)).toHaveText('1');
      await expect(branchRow.locator('td').nth(2)).toHaveText(String(corrected));
      await expect(branchRow.locator('td').nth(3)).toHaveText(`+ ${corrected - 1} unidades`);

      await pendingPanel.getByRole('button', { name: 'Aceptar la corrección' }).click();
      await expect(pendingCorrectionPanel(branchPage)).toHaveCount(0);
      const accepted = branchPage.locator('section[aria-labelledby="closing-correction-accepted"]');
      await expect(accepted).toBeVisible();
      const acceptedRow = accepted.locator(`tr[data-material-key="used:${model}"]`);
      await expect(acceptedRow.locator('td').nth(0)).toHaveText(model);
      await expect(acceptedRow.locator('td').nth(1)).toHaveText('1');
      await expect(acceptedRow.locator('td').nth(2)).toContainText(String(corrected));
      await expect(acceptedRow.locator('td').nth(3)).toHaveText(`+ ${corrected - 1} unidades`);
    } finally {
      await branchContext.close();
    }

    // El efecto que la aceptación publica: la quinta clase, con su tipo de material, su clave y su
    // delta en la unidad de la línea, y los dos campos de la otra unidad en `null` (S3).
    const document = await closingDocument(warehouse, closed.id);
    expect(document.status).toBe('closed');
    const correction = document.corrections.find(entry => entry.id === pending.id);
    expect(correction?.status).toBe('accepted');
    expect(correction?.effects).toEqual([{
      kind: 'materials', variant_id: null, quantity_delta: null, amount_delta: null,
      material_kind: 'used', model, material_id: null,
      material_quantity_delta: String(corrected - 1),
    }]);

    // El stock derivado de usadas del Almacén se movió por exactamente ese delta (S4).
    const after = await usedBatteryStock(warehouse, location, model);
    expect(after - before).toBe(Number(correction?.effects[0].material_quantity_delta));
    expect(after).toBe(corrected);

    // El acta firmada no se movió: el cierre sigue publicando su conteo y su entrega originales, y la
    // entrega corregida vive en los saldos (S1, S4).
    expect(document.material_lines.find(row => row.kind === 'used' && row.model === model)
      ?.counted_quantity).toBe('1');
    expect(document.material_lines.find(row => row.kind === 'used' && row.model === model)
      ?.delivered_quantity).toBe('1');
    // La prueba no deja nada esperando: la única corrección del cierre es la que la sucursal aceptó.
    expect(document.corrections.filter(entry => entry.status === 'proposed')).toEqual([]);
  });
