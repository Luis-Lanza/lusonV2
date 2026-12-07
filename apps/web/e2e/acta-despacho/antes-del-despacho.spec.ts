import {
  actBeforeDispatch, actDownload, actHeading, actPanel, approveTransfer, arrangeRunStock, backToTransfers,
  branchB, branchBSession, cancelTransfer, downloadAct, expect, expectActRefused, filterTransfers,
  openTransfer, openTransferList, rejectTransfer, refusalBody, requestStockFor, test, warehouseRole,
} from './harness';

/**
 * T6 · una transferencia que nunca salió de su origen no tiene acta (odd/tasks/acta-de-despacho.md, S1).
 *
 * S1 dice que el acta existe desde el despacho y no antes: una transferencia pendiente, aprobada,
 * rechazada o cancelada no tiene papel. La prueba recorre los cuatro estados con documentos reales de la
 * corrida y pide el acta por la ruta pública en cada uno: las cuatro respuestas son el mismo
 * `404 not_found` de una transferencia inexistente, para el destino y para el origen, sin un estado de
 * error distinto que delate que el documento existe.
 *
 * En la pantalla, la transferencia aprobada —la que el origen todavía tiene que despachar— muestra el
 * bloque con el motivo y el botón deshabilitado, y ninguna ruta de descarga; la rechazada y la cancelada
 * no muestran bloque alguno. Nadie busca el papel en el menú de imprimir de una transferencia que no
 * salió.
 */
test.use({ storageState: branchBSession });

test('los cuatro estados sin despacho no tienen acta ni una descarga que funcione', async ({ page, api }) => {
  const branch = await api.as(branchB);
  const warehouse = await api.as(warehouseRole);
  const product = await arrangeRunStock(warehouse, 4);

  // Cuatro documentos reales, uno por estado: la solicitud de la sucursal al Almacén (el Almacén es el
  // origen que decide y despacha), que se aprueba, se rechaza y se cancela por sus propios actos.
  const pending = await requestStockFor(branch, warehouse.locationId, product.variantId, 1);
  const approved = await requestStockFor(branch, warehouse.locationId, product.variantId, 1);
  const rejected = await requestStockFor(branch, warehouse.locationId, product.variantId, 1);
  const cancelled = await requestStockFor(branch, warehouse.locationId, product.variantId, 1);
  await approveTransfer(warehouse, approved.id);
  await rejectTransfer(warehouse, rejected.id);
  await cancelTransfer(branch, cancelled.id);

  // La ruta del acta responde lo mismo en los cuatro estados, y lo mismo para las dos partes (S1, S5).
  for (const [state, record] of [
    ['pendiente', pending], ['aprobada', approved], ['rechazada', rejected], ['cancelada', cancelled],
  ] as const) {
    expectActRefused(await downloadAct(branch, record.id), `la transferencia ${state} vista por el destino`);
    expectActRefused(await downloadAct(warehouse, record.id), `la transferencia ${state} vista por el origen`);
  }

  // Ese rechazo es, byte por byte, el de una transferencia que no existe: pedir el acta nunca dice si el
  // documento está ahí.
  const unknown = await downloadAct(branch, '9223372036854775807');
  expect(unknown.status).toBe(404);
  expect(refusalBody(unknown)).toBe('{"error":"not_found"}');
  expect((await downloadAct(branch, approved.id)).paper).toBe(unknown.paper);

  // La aprobada, que es la que espera el despacho del origen, publica el bloque con su motivo y un botón
  // que no se puede apretar; no hay enlace de descarga que ofrezca un papel que todavía no existe.
  await openTransferList(page);
  await filterTransfers(page, 'Aprobadas');
  await openTransfer(page, approved);
  const waiting = actPanel(page);
  await expect(waiting.getByRole('heading', { level: 2, name: actHeading })).toBeVisible();
  await expect(waiting.getByText(actBeforeDispatch)).toBeVisible();
  await expect(waiting.getByRole('button', { name: actDownload })).toBeDisabled();
  await expect(waiting.getByRole('link', { name: actDownload })).toHaveCount(0);

  // La pendiente dice lo mismo desde la bandeja de pendientes.
  await backToTransfers(page);
  await filterTransfers(page, 'Pendientes');
  await openTransfer(page, pending);
  await expect(actPanel(page).getByRole('button', { name: actDownload })).toBeDisabled();
  await expect(actPanel(page).getByRole('link', { name: actDownload })).toHaveCount(0);

  // La rechazada y la cancelada ni siquiera anuncian un acta: no hay nada que firmar ni que esperar.
  await backToTransfers(page);
  await filterTransfers(page, 'Rechazadas');
  await openTransfer(page, rejected);
  await expect(actPanel(page)).toHaveCount(0);
  await backToTransfers(page);
  await filterTransfers(page, 'Canceladas');
  await openTransfer(page, cancelled);
  await expect(actPanel(page)).toHaveCount(0);
});
