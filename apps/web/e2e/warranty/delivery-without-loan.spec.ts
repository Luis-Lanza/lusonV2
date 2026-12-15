import {
  advance, arrangeBatterySale, branchA, caseRecord, expect, openBranchTray, openCase, openClaim,
  resolveClaim, test, warehouseRole,
} from './harness';

/**
 * S35 (8) · S3, S4, S7 · "la entrega de un reclamo sin préstamo".
 *
 * A resolved loanless claim is delivered without a fate select: the delivery form states only its note,
 * the server accepts the body with no `loan_fate` key, and the case closes as delivered to the client.
 * Nothing about a used battery is asked because the case never lent one.
 */
test('la entrega de un reclamo sin préstamo no pide desenlace y cierra el caso como entregado',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const sale = await arrangeBatterySale({ branch, warehouse }, 'entregasínprestamo');
    const claim = await openClaim(branch, sale.serial, 'No arranca el motor');
    await advance(branch, claim.id, 'in_transit', 'Sale al Almacén');
    await advance(warehouse, claim.id, 'at_warehouse', 'Recibida en el Almacén');
    await advance(warehouse, claim.id, 'at_factory', 'Enviada a fábrica',
      `LEG-${Date.now().toString(36).toUpperCase()}`);
    const resolved = await resolveClaim(warehouse, claim.id, {
      verdict: 'repaired', reported_destination: 'customer',
      note: 'Reparada por fábrica',
    });
    if (resolved.phase !== 'resolved' || resolved.reported_destination !== 'customer') {
      throw new Error(`el arrange no dejó el caso listo: ${resolved.phase} · ${resolved.reported_destination}`);
    }

    await openBranchTray(page);
    const detail = await openCase(page, claim.case_number);

    // La entrega se ofrece sin desplegable de desenlace: no hay préstamo que resolver.
    await expect(detail.getByRole('heading', { name: 'Entregar el canje' })).toBeVisible();
    await expect(detail.getByLabel('Qué pasó con la usada')).toHaveCount(0);
    await expect(detail.getByText(/Falta registrar la usada/)).toHaveCount(0);
    const submit = detail.getByRole('button', { name: 'Entregar canje' });
    await expect(submit).toBeEnabled();
    await detail.getByLabel('Palabras del mostrador').fill('Entregada la reparada sin préstamo');
    await submit.click();
    await expect(page.getByText(
      `Canje entregado en ${claim.case_number}: el caso queda cerrado.`)).toBeVisible();

    // El caso cerró por la entrega y no por la liberación, y no hay ningún préstamo que liquidar.
    await expect(detail.getByText('Entregada al cliente', { exact: true }).first()).toBeVisible();
    await expect(detail.getByText('Cerrada por liberación')).toHaveCount(0);
    await expect(detail.getByRole('heading', { name: 'Entregar el canje' })).toHaveCount(0);
    await expect(detail.getByText('El caso está cerrado: no admite más acciones de la sucursal.')).toBeVisible();
    const closed = await caseRecord(branch, claim.id);
    expect(closed.phase).toBe('closed');
    expect(closed.closed_by).toBe('delivery');
    expect(closed.loans).toEqual([]);
    expect(closed.events.filter(entry => entry.kind === 'phase').at(-1)?.phase).toBe('closed');
    expect(closed.events.some(entry => entry.kind === 'release')).toBe(false);
  });
