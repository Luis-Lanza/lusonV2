import {
  actaDownload, arrangeActaRows, arrangeForeignTransfer, auditCell, auditPath, auditRow, branchA, branchB, expect,
  openAudit, participantReferences, readAudit, shownRows, test, waitingReason, warehouseRole,
  warehouseSessionState, type AuditAnswer,
} from './harness';

// La sección es del Almacén (S1, S2): su sesión es la que abre la pantalla y la que pide el contrato.
test.use({ storageState: warehouseSessionState });

/**
 * S2 · una transferencia entre dos sucursales —el Almacén ni origen ni destino— figura en la auditoría.
 *
 * Es el renglón que esta vertical existe para publicar, y el que ninguna otra pantalla del Almacén muestra:
 * se afirma por su referencia en la tabla, después de que la bandeja propia del Almacén demuestre que no la
 * tiene. No alcanza con que la lista sea larga: lo que importa es que ese documento, con sus dos sucursales,
 * se lea en un renglón.
 */
test('una transferencia entre dos sucursales aparece en la auditoría y no en la bandeja del Almacén',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const other = await api.as(branchB);
    const warehouse = await api.as(warehouseRole);

    const foreign = await arrangeForeignTransfer({ branch, other, warehouse });
    // El contrato la publica con sus dos sucursales: el universo de S2 y no el de la bandeja de participante.
    const answer = await readAudit(warehouse);
    const published = answer.records.filter(record => record.reference === foreign.reference);
    expect(published.length).toBe(1);
    expect(published[0].origin_location_id).toBe(foreign.origin_location_id);
    expect(published[0].destination_location_id).toBe(foreign.destination_location_id);
    // Ni el Almacén es origen ni destino de ese documento: el renglón que se publica es el ajeno de verdad.
    expect(foreign.origin_location_id).not.toBe(warehouse.locationId);
    expect(foreign.destination_location_id).not.toBe(warehouse.locationId);

    // La bandeja del Almacén no la tiene: es una transferencia entre las otras dos sucursales y la lectura
    // de participante no la publica en ningún estado.
    const own = await participantReferences(warehouse, foreign.status as 'in_transit');
    expect(own).not.toContain(foreign.reference);

    // Y la pantalla la imprime, por su referencia, con sus dos sucursales y el estado del documento.
    await openAudit(page);
    const row = auditRow(page, foreign.reference);
    await expect(row).toBeVisible();
    await expect(row).toContainText(foreign.origin_location_name);
    await expect(row).toContainText(foreign.destination_location_name);
    await expect(auditCell(row, 'Estado')).toHaveText('En tránsito');
    // La tabla no lista el estado como si fuera otra pantalla: es la misma palabra que la del documento.
    expect(foreign.status).toBe('in_transit');
    // El renglón es uno solo aunque la lista sea larga: la referencia identifica un documento y no un texto.
    await expect(shownRows(page).filter({ hasText: foreign.reference })).toHaveCount(1);
  });

/**
 * S5 · el acta sigue al despacho: hay enlace cuando la mercadería salió, y botón con su razón cuando no.
 *
 * Una sola corrida arma las tres transferencias de la regla —despachada, aprobada sin despachar y
 * rechazada— y la pantalla las publica en el mismo conjunto, así que las tres se leen juntas. El enlace
 * deshabilitado no es el que la pantalla dibuja: cuando no hay papel el control es un botón deshabilitado,
 * con su razón escrita al lado, y no hay ningún `href` que ofrezca un documento que el servidor no tiene.
 */
test('el acta se ofrece solo en lo despachado y lo demás explica su razón', async ({ page, api }) => {
  const branch = await api.as(branchA);
  const other = await api.as(branchB);
  const warehouse = await api.as(warehouseRole);

  const rows = await arrangeActaRows({ branch, other, warehouse });
  await openAudit(page);

  // La despachada: un enlace habilitado, con la ruta del acta de ESA transferencia y el nombre del archivo
  // que el servidor sirve, que es la referencia que la fila ya publica.
  const dispatched = auditRow(page, rows.dispatched.reference);
  await expect(dispatched).toBeVisible();
  const link = dispatched.getByRole('link');
  await expect(link).toHaveCount(1);
  await expect(link).toBeEnabled();
  await expect(link).toHaveAttribute('href', `/api/transfers/${rows.dispatched.id}/dispatch-act.pdf`);
  await expect(link).toHaveAttribute('download', `acta-${rows.dispatched.reference}.pdf`);
  await expect(dispatched.getByRole('button')).toHaveCount(0);
  // Y el renglón publica la fecha del despacho, que es el otro hecho de S5 del que el papel depende.
  await expect(auditCell(dispatched, 'Despachada')).toContainText('/');

  // La aprobada sin despachar: botón deshabilitado y su razón a la vista, sin ningún enlace.
  const waiting = auditRow(page, rows.waiting.reference);
  await expect(waiting).toBeVisible();
  await expect(waiting.getByRole('link')).toHaveCount(0);
  const disabled = waiting.getByRole('button', { name: actaDownload });
  await expect(disabled).toBeDisabled();
  const reason = waiting.locator('td[data-label=\"Acta\"] .audit-acta-reason');
  await expect(reason).toHaveText(waitingReason('approved'));
  // El botón se anuncia con su razón: el control deshabilitado no queda mudo.
  const described = await disabled.getAttribute('aria-describedby');
  expect(described).not.toBeNull();
  await expect(waiting.locator(`#${described!}`)).toHaveText(waitingReason('approved'));
  // La columna del despacho dice que no salió, y no una fecha inventada.
  await expect(auditCell(waiting, 'Despachada')).toContainText('Sin despacho');

  // La rechazada: la misma forma, con la razón de su estado.
  const rejected = auditRow(page, rows.rejected.reference);
  await expect(rejected).toBeVisible();
  await expect(rejected.getByRole('link')).toHaveCount(0);
  await expect(rejected.locator('td[data-label=\"Acta\"] .audit-acta-reason'))
    .toHaveText(waitingReason('rejected'));
  await expect(auditCell(rejected, 'Estado')).toHaveText('Rechazada');
});

/**
 * S1, S5 · ninguna transferencia sin despacho de la base ofrece un enlace, y cada una dice por qué.
 *
 * La regla no es del renglón que la prueba armó sino de la columna: sobre la tabla entera —la base es una
 * sola y las otras suites crean transferencias mientras esta corre— todo renglón cuyo estado no sea «en
 * tránsito» ni «recibida» publica un botón deshabilitado y ningún `href`. Es la mitad negativa de S5, y la
 * que una prueba que sólo mira sus propios documentos no podría ver.
 */
test('en toda la tabla, lo que no salió no ofrece ningún enlace de descarga', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const answer = await (await warehouse.request.get(`${auditPath}?page=1&page_size=50`)).json() as AuditAnswer;
  test.skip(answer.records.length === 0, 'la base no tiene transferencias en la primera página');

  await openAudit(page);
  for (const record of answer.records) {
    const left = record.dispatched_at !== undefined
      && (record.status === 'in_transit' || record.status === 'received');
    const row = auditRow(page, record.reference);
    if (!await row.isVisible()) continue;
    if (left) {
      await expect(row.getByRole('link')).toHaveAttribute('href', /\/dispatch-act\.pdf$/);
    } else {
      await expect(row.getByRole('link')).toHaveCount(0);
      await expect(row.getByRole('button', { name: actaDownload })).toBeDisabled();
      await expect(row.locator('.audit-acta-reason')).not.toHaveText('');
    }
  }
});
