import {
  auditHash, auditPath, auditRoot, auditTitle, branchA, expect, test, watchAuditReads,
} from './harness';

/**
 * S3, S10 · la frontera: la auditoría es del Almacén y de nadie más.
 *
 * El `page` del config arranca con la sesión de la sucursal A, y esa misma sesión —no un anónimo— es la que
 * se prueba en los tres lugares donde la regla se ve: la navegación, el hash tipeado y el servidor.
 *
 * Lo que la aplicación hace con un hash de una sección que la sesión no alcanza no es una pantalla vacía:
 * cae al inventario, que es lo que esta prueba afirma que se ve, en vez de describir lo que la pantalla
 * dibujaría si existiera. Y lo que más importa de una pantalla que no debía leerse es que no leyó nada. Por
 * eso la prueba no afirma que el navegador no hizo ninguna lectura de la ruta: la pantalla de inventario
 * lee su inventario y su sesión mientras carga, y una afirmación sobre «ningún pedido» mediría la pantalla
 * que sí está montada en vez de la que no. Lo que se afirma es que la sección no se monta —su título, su
 * tabla y su marca de solo lectura no existen— y que la tabla de la auditoría no se pide con la sesión de la
 * sucursal.
 */
test('la sucursal no ve la sección, su hash no la abre y su tabla no se lee', async ({ page, api }) => {
  const branch = await api.as(branchA);

  // ---- la navegación: el botón de la sección no se publica para una sucursal -----------------------
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
  // No está deshabilitado: no existe. La navegación de la sucursal no tiene esta entrada.
  await expect(page.getByRole('button', { name: auditTitle, exact: true })).toHaveCount(0);
  // La identidad sigue siendo la de la sucursal A y no la del Almacén.
  await expect(page.getByText('Ubicación asignada:', { exact: false })).toContainText('Sucursal A');
  await expect(page.getByText('Ubicación asignada:', { exact: false })).not.toContainText('Almacén');

  // ---- el hash tipeado: la aplicación cae al inventario --------------------------------------------
  const reads = watchAuditReads(page);
  try {
    await page.goto(`/${auditHash}`);
    // El hash de una sección ajena abre el inventario de esa sucursal, que es como la aplicación responde
    // a toda sección que la sesión no alcanza.
    await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Resultados de inventario' })).toBeVisible();
    // Y la sección no se montó: ni su título, ni su tabla, ni su marca de lectura, ni el botón que la abre.
    await expect(page.getByRole('heading', { name: auditTitle })).toHaveCount(0);
    await expect(auditRoot(page)).toHaveCount(0);
    await expect(page.getByRole('table', { name: /Todas las transferencias/ })).toHaveCount(0);
    await expect(page.getByText('Solo lectura', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: auditTitle })).toHaveCount(0);
    // La sucursal sigue en su propia pantalla después de tipear el hash.
    await expect(page.getByText('Ubicación asignada:', { exact: false })).toContainText('Sucursal A');
  } finally {
    reads.stop();
  }
  // La pantalla de la auditoría nunca pidió su tabla: la sesión del navegador es la de la sucursal y la
  // sección no se montó, así que la lectura de S2 no salió de acá.
  expect(reads.reads()).toEqual([]);

  // ---- el servidor: la misma negativa que el libro de todo da hoy a una sucursal -------------------
  // La negativa es la del contrato — `403 forbidden` — y es la misma que la sucursal ya recibe del libro: un
  // código y un cuerpo propios serían una segunda permisión para la misma autoridad faltante. Los dos cuerpos
  // se comparan entre sí y con el sobre del contrato, sin depender de si el servidor cierra la línea JSON.
  const refused = await branch.request.get(auditPath);
  const ledger = await branch.request.get('/api/ledger');
  expect(refused.status()).toBe(403);
  expect(refused.headers()['content-type']).toContain('application/json');
  expect(await refused.json()).toEqual({ error: 'forbidden' });
  expect(ledger.status()).toBe(403);
  expect(await ledger.json()).toEqual({ error: 'forbidden' });
  expect(await refused.text()).toBe(await ledger.text());
  // Y la sesión sigue viva: el 403 es una respuesta a una sesión válida, no una sesión ausente.
  const current = await branch.request.get('/api/auth/session');
  expect(current.status()).toBe(200);
  expect((await current.json() as { authenticated: boolean }).authenticated).toBe(true);
});
