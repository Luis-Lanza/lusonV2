import {
  arrangeBatterySale, branchA, casesInPhase, expect, openBranchTray, openCase, openClaim, test,
  warehouseRole,
} from './harness';

/**
 * S35 (2) · S4, S7 · "un reclamo sin préstamo registrado sale de la sucursal y llega al Almacén".
 *
 * The used battery is optional (S1, S4): a claim with no loan is dispatched from the branch's own screen,
 * with no disabled button and no missing-loan warning, and the departure is the persisted tramo the
 * Almacén reads. The branch's receipt is still not offered because there is no handed-over used battery.
 */
test('un reclamo sin préstamo registrado sale de la sucursal y llega al Almacén', async ({ page, api }) => {
  const branch = await api.as(branchA);
  const warehouse = await api.as(warehouseRole);
  const sale = await arrangeBatterySale({ branch, warehouse }, 'salida');
  const claim = await openClaim(branch, sale.serial, 'No retiene carga');

  await openBranchTray(page);
  const detail = await openCase(page, claim.case_number);

  // Sin préstamo el caso sale igual: el botón está habilitado y nada avisa que falte una usada.
  const dispatch = detail.getByRole('button', { name: 'Enviar al Almacén' });
  await expect(dispatch).toBeEnabled();
  await expect(detail.getByText(
    'La usada del cliente todavía no está registrada: el caso no puede salir de la sucursal sin préstamo.')).toHaveCount(0);
  await expect(detail.getByText('Préstamos de usadas (0)')).toBeVisible();
  await expect(detail.getByRole('link', { name: /comprobante de préstamo/ })).toHaveCount(0);

  await detail.getByLabel('Motivo del envío').fill('Sale al Almacén');
  await dispatch.click();
  await expect(page.getByText(`${claim.case_number} sale de la sucursal hacia el Almacén.`)).toBeVisible();

  // La salida es un tramo persistido: el Almacén ya tiene el caso en tránsito, no un clic local.
  expect(await casesInPhase(warehouse, 'in_transit')).toContain(claim.case_number);
});
