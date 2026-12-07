import {
  actDownload, actFact, actHeading, actPanel, actRecord, actaPath, arrangeApprovedShipment,
  backToTransfers, branchB, branchBSession, dispatchedBy, dispatcherOf, dispatchTransfer, downloadAct,
  downloadActFromScreen, expect, expectActRefused, filterTransfers, openTransfer, openTransferList,
  test, warehouseRole,
} from './harness';

/**
 * T6 · el acta de una transferencia despachada, de punta a punta (odd/tasks/acta-de-despacho.md, S1, S3,
 * S5, S14).
 *
 * La sucursal propone el envío de su mercadería al Almacén y el Almacén lo aprueba. Antes del despacho la
 * prueba afirma lo que el producto promete: el bloque «Acta de despacho» está en el detalle, el botón no
 * se puede apretar y dice por qué, y la ruta del papel no sirve nada —ni para el origen ni para el
 * destino—. Después del despacho, que es del origen, el detalle vuelve a leer el documento y publica los
 * mismos cuatro hechos del papel, el total de unidades y el enlace de descarga.
 *
 * El papel se baja desde ese enlace, como el operador: el archivo que el navegador guarda, el nombre que
 * el servidor declara y los bytes del PDF. Lo que la prueba lee adentro son las promesas de la vertical:
 * la referencia que la transferencia ya tenía, las dos ubicaciones con su nombre y nada más, el
 * despachante con su nombre (S3), los totales y las dos firmas que se completan a mano —el sistema no
 * captura ninguna—, y la leyenda de que el documento no es un comprobante de venta ni una factura fiscal
 * y que no imprime ningún importe (S14). El destino baja exactamente los mismos bytes: un acta es un
 * documento, no una versión por lector (S5).
 *
 * El despachante se lee de la actividad de la transferencia y nada más: las cuentas que crea la
 * instalación nacen sin nombre visible, y el papel escribe entonces el usuario de la cuenta en vez de
 * dejar la línea del despachante vacía (S3). La prueba usa la cuenta del ensayo tal como el fixture la
 * crea —no le escribe un nombre— y afirma en el papel el usuario que el contrato publica.
 */
test.use({ storageState: branchBSession });

test('la sucursal despacha su envío y el acta se descarga con lo que el papel dice', async ({ page, api }) => {
  const branch = await api.as(branchB);
  const warehouse = await api.as(warehouseRole);
  const sessions = { branch, warehouse };
  const { product, approved, units } = await arrangeApprovedShipment(sessions, 3);

  // Antes del despacho: el bloque existe, el papel no, y la ruta no lo sirve para ninguna de las dos
  // partes de la transferencia (S1). Lo que la pantalla ofrece es el motivo, no un control que falla.
  await openTransferList(page);
  await filterTransfers(page, 'Aprobadas');
  await openTransfer(page, approved);
  const waiting = actPanel(page);
  await expect(waiting.getByRole('heading', { level: 2, name: actHeading })).toBeVisible();
  await expect(waiting.getByText('Antes de despachar la transferencia no hay papel que firmar: el acta se genera cuando la mercadería sale de la sucursal.')).toBeVisible();
  await expect(waiting.getByRole('button', { name: actDownload })).toBeDisabled();
  await expect(waiting.getByRole('link', { name: actDownload })).toHaveCount(0);
  expectActRefused(await downloadAct(branch, approved.id), 'la transferencia aprobada todavía no salió');
  expectActRefused(await downloadAct(warehouse, approved.id), 'el destino tampoco tiene papel antes del despacho');

  // El despacho es del origen y con él nace el acta. El despachante es la persona que la transferencia
  // publica en su actividad, con la sucursal desde la que despachó. La cuenta del ensayo no tiene nombre
  // visible, así que el acta tiene que firmar con su usuario: nunca una línea vacía.
  const dispatched = await dispatchTransfer(branch, approved.id);
  const record = await actRecord(branch, dispatched.id);
  const who = dispatcherOf(record);
  expect(who.actor.display_name,
    'la cuenta del fixture tiene nombre visible: esta corrida ya no prueba el respaldo del usuario')
    .toBe('');
  expect(who.actor.username).toBe(branchB.username);
  const dispatcher = dispatchedBy(who);
  expect(dispatcher).toBe(branchB.username);
  expect(who.location_name).toBe(branch.locationName);

  // El detalle vuelve a leer el documento y publica los cuatro hechos del papel, el total y el enlace.
  await backToTransfers(page);
  await filterTransfers(page, 'En tránsito');
  await openTransfer(page, record);
  const panel = actPanel(page);
  await expect(actFact(panel, 'Entrega')).toContainText(branch.locationName);
  await expect(actFact(panel, 'Entrega')).toContainText('Origen del despacho');
  await expect(actFact(panel, 'Recibe')).toContainText(warehouse.locationName);
  await expect(actFact(panel, 'Recibe')).toContainText('Destino de la mercadería');
  await expect(actFact(panel, 'Despachada')).toContainText(/\d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}/);
  await expect(actFact(panel, 'Despachada')).toContainText('Hora de Bolivia');
  // El bloque publica el hecho del despachante como lo publica el papel: con el usuario de la cuenta,
  // que no tiene nombre visible, y con la sucursal desde la que se despachó y la clase de transferencia
  // en las mismas palabras del acta. El nombre con el que el acta firma se afirma además sobre el PDF,
  // que es el documento que la vertical promete (S3, S6).
  await expect(actFact(panel, 'Despachó')).toContainText(dispatcher);
  await expect(actFact(panel, 'Despachó')).toContainText(`${who.location_name} · Envío al almacén`);
  await expect(panel).toContainText(`el acta cierra con ${units} unidades`);
  await expect(panel.getByRole('link', { name: actDownload })).toBeVisible();

  // La descarga desde el botón: el archivo que el navegador guarda es el PDF que la ruta sirve, con el
  // nombre de la referencia que la transferencia ya tiene (S7).
  const link = panel.getByRole('link', { name: actDownload });
  await expect(link).toHaveAttribute('href', actaPath(record.id));
  await expect(link).toHaveAttribute('download', `acta-${record.reference}.pdf`);
  const paper = await downloadActFromScreen(page, link);
  expect(paper.contentType).toBe('application/pdf');
  expect(paper.name).toBe(`acta-${record.reference}.pdf`);
  expect(paper.disposition).toBe(`attachment; filename="acta-${record.reference}.pdf"`);
  expect(paper.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

  // Lo que el papel dice: el negocio, la ruta, el despachante —su usuario, porque la cuenta no tiene
  // nombre visible—, lo que salió, los totales y las dos firmas que se completan a mano (S2, S3, S8, S14).
  const text = paper.bytes.toString('latin1');
  expect(text).toContain(record.reference);
  expect(text).toContain(branch.locationName);
  expect(text).toContain(warehouse.locationName);
  expect(text).toContain(dispatcher);
  expect(text).toContain(product.name);
  expect(text).toContain('Entregado por');
  expect(text).toContain('Recibido conforme');
  expect(text).toContain('Observaciones');
  expect(text).toContain('Total de unidades');
  expect(text).toContain('No es comprobante de venta ni factura fiscal');
  expect(text).toContain('Página 1 de 1');
  // El espacio de las dos firmas se completa a mano: el papel anuncia la aclaración, el carnet y la
  // hora de quien firma, y el sistema no captura ninguno de los tres (S3).
  expect(text).toContain('Aclaración');
  // Y lo que no dice: una transferencia no registra precios ni costos, así que el acta no imprime
  // ningún importe (S9).
  expect(text).not.toMatch(/Bs\s?\d/);

  // El destino baja el mismo papel, no una segunda versión: los mismos bytes (S5, S13).
  const destination = await downloadAct(warehouse, record.id);
  expect(destination.status).toBe(200);
  expect(destination.contentType).toBe('application/pdf');
  expect(destination.disposition).toBe(`attachment; filename="acta-${record.reference}.pdf"`);
  expect(destination.bytes.equals(paper.bytes)).toBe(true);
});
