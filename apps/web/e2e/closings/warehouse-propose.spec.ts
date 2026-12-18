import {
  actionBar, arrangedOpen, blockReason, branchB, centsOf, closingDocument, ensureCommission,
  expect, freeBranch, knownBranchId, openWarehouseSettlement,
  plainDraft, saveCashDraft, settleLiveClosing, statusTag, test, warehouseRole, warehouseSessionState,
} from './harness';

/**
 * S2 · la propuesta del cierre a la sucursal.
 *
 * Proponer es el acto que congela la tasa, los totales del período y la oferta: desde ese instante la
 * rendición deja de ser un borrador y pasa a esperar la decisión de la sucursal. La prueba declara la
 * caja por el contrato —el acto bajo prueba es la propuesta, no el cajón—, toca el botón de la pantalla
 * y contrasta la ronda que el documento persiste: la única oferta que la sucursal puede aceptar o
 * rechazar.
 */

freeBranch();

test.use({ storageState: warehouseSessionState });

test('el Almacén propone el cierre y la oferta queda esperando a la sucursal', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const branch = await api.as(branchB);
  const rate = await ensureCommission(warehouse, knownBranchId);
  const opened = await arrangedOpen(warehouse, branch, knownBranchId);
  // La caja ya está declarada y guardada: lo único que falta es la propuesta.
  await saveCashDraft(warehouse, opened.id, plainDraft(opened));

  await openWarehouseSettlement(page);
  await expect(actionBar(page).getByRole('button', { name: 'Proponer rendición' })).toBeEnabled();
  await expect(blockReason(page)).toHaveText('La rendición se puede proponer: la caja está declarada.');

  // El acto: el Almacén confirma la propuesta en el modal compartido, que es el que envía el POST (S10).
  await actionBar(page).getByRole('button', { name: 'Proponer rendición' }).click();
  const dialog = page.getByRole('dialog', { name: 'Proponer rendición' });
  await expect(dialog).toBeVisible();
  // El resumen del modal rotula las diferencias de conteo y no habla de pendientes (S6).
  await expect(dialog.locator('dl.closing-confirm-list dt', { hasText: /^Diferencias de conteo$/ })
    .locator('xpath=following-sibling::dd[1]')).toHaveText('0 diferencias');
  await expect(dialog.getByText('Pendientes', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Proponer rendición' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('p.closing-status')).toHaveText(
    'Rendición propuesta a la sucursal: ahora espera su aceptación o su rechazo con motivo.');
  await expect(statusTag(page, 'Propuesta a la sucursal')).toBeVisible();

  // La planilla ya no se edita y la barra explica por qué no se puede proponer otra vez.
  await expect(page.locator('#closing-panel-conteo input.count')).toHaveCount(0);
  await expect(actionBar(page).getByRole('button', { name: 'Guardar borrador' })).toBeDisabled();
  await expect(actionBar(page).getByRole('button', { name: 'Proponer rendición' })).toBeDisabled();
  await expect(blockReason(page)).toHaveText(
    'La propuesta espera la decisión de la sucursal: no se puede proponer otra vez.');

  // El documento persistido: una sola ronda, sin decisión todavía, con la tasa congelada y la oferta
  // que la sucursal va a leer.
  const document = await closingDocument(warehouse, opened.id);
  expect(document.status).toBe('proposed');
  expect(document.commission_rate_percent).toBe(rate);
  expect(document.rounds.length).toBe(1);
  expect(document.rounds[0].round).toBe(1);
  expect(document.rounds[0].decision).toBe('');
  expect(document.rounds[0].decision_reason).toBe('');
  expect(document.rounds[0].offer.commission_amount).toBe(document.commission_amount);
  expect(document.rounds[0].offer.counted_cash).toBe(document.counted_cash);
  expect(document.rounds[0].offer.closing_cash).toBe(document.closing_cash);
  expect(centsOf(document.commission_amount)).toBe(centsOf(document.rounds[0].offer.commission_amount));

  // La prueba cierra la rendición que propuso: la sucursal no queda congelada.
  const closed = await settleLiveClosing(warehouse, branch, knownBranchId);
  expect(closed?.id).toBe(document.id);
  expect(closed?.status).toBe('closed');
});
