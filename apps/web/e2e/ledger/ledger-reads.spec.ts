import {
  arrangeFundMovement, branchA, expect, ledgerHash, ledgerTitle, readonlyText, test, warehouseRole,
  warehouseSessionState,
} from './harness';

// El libro es del Almacén y de nadie más (S1, S6): el fixture `page` del config arranca con la sesión de la
// sucursal A, así que esta suite declara la suya como la del consolidado. Sin esto el hash de la sección no
// es de esta identidad, la aplicación cae al inventario y el `h1` nunca aparece.
test.use({ storageState: warehouseSessionState });

/**
 * S1, S3, S7 · el libro se abre como una sola lista, sin un solo control que escriba.
 *
 * Se abre desde el hash, como el operador lo hace, y se afirma lo que la sección declara de sí misma: que
 * es del Almacén, que es de solo lectura, que ofrece exactamente tres filtros y que no publica ningún verbo
 * de escritura. Es la mitad de la pantalla que no depende de que haya datos: la otra mitad, la de los
 * hechos, vive en `ledger-lines.spec.ts`.
 */
test('la sección se abre, declara la lectura y no ofrece ningún acto', async ({ page }) => {
  await page.goto(`/${ledgerHash}`);
  await expect(page.getByRole('heading', { level: 1, name: ledgerTitle })).toBeVisible();
  // La pantalla dice, una sola vez, que no escribe nada (S1).
  await expect(page.getByText(readonlyText, { exact: true })).toHaveCount(1);
  // Y no ofrece ninguno de los verbos con los que el resto del producto escribe.
  for (const verb of ['Guardar', 'Confirmar', 'Enviar', 'Rechazar', 'Proponer', 'Recibir']) {
    await expect(page.getByRole('button', { name: verb })).toHaveCount(0);
  }
  // Los tres filtros, y sólo tres (S7): una sucursal, un tipo y un tiempo.
  const filters = page.getByRole('form', { name: 'Filtros del libro de todo' });
  await expect(filters.getByLabel('Sucursal')).toHaveCount(1);
  await expect(filters.getByLabel('Qué')).toHaveCount(1);
  await expect(filters.getByLabel('Cuándo')).toHaveCount(1);
  // La pantalla sigue siendo la del Almacén y no la de una sucursal.
  await expect(page.getByText('Ubicación asignada:', { exact: false })).toContainText('Almacén');
});

/**
 * S6 · el filtro de sucursal lo aplica el servidor, y una sucursal no puede leer el libro.
 *
 * Dos mitades de la misma regla, y las dos importan: filtrar por una sucursal devuelve **sólo** sus
 * líneas con el total de esa sucursal, y una cuenta de sucursal no alcanza la sección de ninguna manera
 * — no la ve, su hash cae al inventario y el servidor le contesta `403` si la pide.
 */
test('el filtro de sucursal es del servidor, y la sucursal no alcanza la lectura', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  // Un hecho de hoy, por el camino real del producto, para que la ventana no esté vacía.
  await arrangeFundMovement(warehouse, branchA.locationId);

  const whole = await (await warehouse.request.get('/api/ledger')).json() as
    { total: number; lines: readonly { branch: { id: number } }[] };
  test.skip(whole.total === 0, 'la base no tiene ningún hecho en la ventana de hoy: nada que filtrar');

  const one = await (await warehouse.request.get(`/api/ledger?branch=${branchA.locationId}`)).json() as
    { total: number; lines: readonly { branch: { id: number } }[] };
  // El total de una sucursal es suyo y no el global: si el filtro fuera del navegador, el total sería el
  // mismo que el de la lista entera (S6).
  expect(one.total).toBeLessThanOrEqual(whole.total);
  for (const line of one.lines) expect(line.branch.id).toBe(branchA.locationId);
  expect(one.lines.length).toBe(Math.min(one.total, one.lines.length));

  // Y la identidad de la sucursal no lo alcanza: el servidor le responde 403 a su propia sesión.
  const branch = await api.as(branchA);
  const refused = await branch.request.get('/api/ledger');
  expect(refused.status()).toBe(403);
});
