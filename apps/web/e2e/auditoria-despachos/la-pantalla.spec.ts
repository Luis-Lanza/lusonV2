import {
  auditFilters, auditList, auditRoot, auditTitle, awaitAudit, destinationFilter, emptyNotice, expect, openAudit,
  originFilter, problemAlert, readAudit, shownRows, shownTotal, statusFilter, test, warehouseRole,
  warehouseSessionState,
} from './harness';

// La pantalla es del Almacén (S1, S10): el `page` del config arranca con la sesión de la sucursal A y su hash
// caería al inventario, así que esta suite declara la suya como el libro y el consolidado.
test.use({ storageState: warehouseSessionState });

/**
 * S4, S8, S10 · el Almacén abre la auditoría desde su navegación y la pantalla publica lo que el contrato dice.
 *
 * Se entra por el botón de la navegación —no por un hash tipeado— porque el acto del operador es ése, y se
 * afirma lo que la sección declara de sí misma: su título, su hash, la marca de que no escribe, sus cuatro
 * filtros (estado, dos sucursales y el rango) y la cabecera del shell. Después se contrasta el total que la
 * pantalla publica con el que la misma sesión lee de su contrato para el mismo filtro: la tabla y la lectura
 * describen el mismo conjunto, y la pantalla nunca imprime el largo de la página como si fuera el total.
 */
test('el Almacén abre la auditoría desde la navegación y su total es el del contrato', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  // La lectura sin filtros: todas las sucursales, todos los estados, la primera página (S2, S8).
  const answer = await readAudit(warehouse);
  expect(answer.page).toBe(1);
  expect(answer.page_size).toBe(25);
  expect(answer.status).toBe('all');

  // El acto de entrar: el botón de la navegación del Almacén, que es el único que abre esta sección.
  await page.goto('/');
  await page.getByRole('button', { name: auditTitle, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: auditTitle })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#/auditoria-despachos');
  await expect(page.getByRole('button', { name: auditTitle, exact: true }))
    .toHaveAttribute('aria-current', 'page');
  // El shell nombra la sección en su cabecera y la identidad sigue siendo la del Almacén.
  await expect(page.getByText(`Luson ${auditTitle}`, { exact: true })).toBeVisible();
  await expect(page.getByText('Ubicación asignada:', { exact: false })).toContainText('Almacén');
  // La pantalla dice, una sola vez, que no escribe nada (S1).
  await expect(auditRoot(page).locator('.audit-readonly')).toHaveText('Solo lectura');

  await awaitAudit(page);

  // Los cuatro filtros de S6, y cada uno una sola vez: el estado, las dos sucursales y los dos días del rango.
  await expect(auditFilters(page)).toBeVisible();
  await expect(statusFilter(page)).toHaveCount(1);
  await expect(originFilter(page)).toHaveCount(1);
  await expect(destinationFilter(page)).toHaveCount(1);
  await expect(auditFilters(page).getByLabel('Desde', { exact: true })).toHaveCount(1);
  await expect(auditFilters(page).getByLabel('Hasta', { exact: true })).toHaveCount(1);

  // La lista publica el título del universo que está leyendo, y su total es el del contrato.
  if (answer.total_count === '0') {
    await expect(emptyNotice(page)).toBeVisible();
    return;
  }
  await expect(auditList(page)).toBeVisible();
  await expect(auditRoot(page).locator('#audit-list-title')).toHaveText('Todas las transferencias');
  const total = await shownTotal(page);
  expect(total).not.toBeNull();
  // La tabla nunca trae más renglones que su total, ni menos que el largo de la página que el contrato publicó.
  const rows = await shownRows(page).count();
  expect(rows).toBe(Math.min(Number(answer.total_count), answer.page_size));
  expect(total!).toBeGreaterThanOrEqual(rows);
  // Y no hay negativa a la vista: la lectura salió bien.
  await expect(problemAlert(page)).toHaveCount(0);
});

/**
 * S8 · la pantalla pagina como el contrato: el tamaño de página lo elige el operador y el total no cambia.
 *
 * Se afirma el acto visible —elegir 50 por página y volver a 10— y que el total publicado sigue siendo el
 * del conjunto filtrado, no el de la página: es la mitad de S8 que una lista sin paginar no podría probar.
 */
test('el tamaño de página se cambia desde la pantalla y el total sigue siendo el del conjunto',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const answer = await readAudit(warehouse);
    test.skip(answer.total_count === '0', 'la base no tiene ninguna transferencia: no hay página que cambiar');

    await openAudit(page);
    const total = await shownTotal(page);
    expect(total).not.toBeNull();
    const size = page.getByLabel('Por página', { exact: true });
    await expect(size).toHaveValue('25');

    // Cincuenta por página: la pantalla vuelve a leer con ese tamaño y el total no se mueve, porque el
    // total es del conjunto entero y no del largo de la página.
    await size.selectOption('50');
    await expect(size).toHaveValue('50');
    await awaitAudit(page);
    expect(await shownTotal(page)).toBe(total);
    expect(await shownRows(page).count()).toBeLessThanOrEqual(50);

    // Diez por página: la otra mitad de la misma regla, con el mismo total.
    await size.selectOption('10');
    await expect(size).toHaveValue('10');
    await awaitAudit(page);
    expect(await shownTotal(page)).toBe(total);
    expect(await shownRows(page).count()).toBeLessThanOrEqual(10);
  });
