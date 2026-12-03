import {
  branchA, consolidatedHash, consolidatedMetricsPath, consolidatedTitle, expect, test, watchScreenReads,
} from './harness';

/**
 * S8 · la frontera: el consolidado es del Almacén y de nadie más.
 *
 * La lectura de todas las sucursales es de la administración —cuenta 1 en el local 1— y una sucursal no
 * la alcanza de ninguna manera: no la ve en su navegación, no la abre con el hash tipeado y el servidor le
 * contesta `403` si la pide por la API. Las tres cosas se afirman acá, porque las tres son la misma regla
 * vista desde tres lugares.
 *
 * El hash de otra identidad no abre una pantalla vacía: la aplicación cae al inventario, como con
 * cualquier otra sección que la sesión no alcanza. Y lo que más importa de una pantalla que no debía
 * leerse es lo que no pasó: la página no hizo **ninguna** lectura consolidada.
 *
 * La sesión es la de la sucursal A —la del resto del run, la que el config declara—, y esa misma sesión es
 * la que pide la ruta al servidor: el rechazo de la API es el de la sucursal y no el de un anónimo.
 */

test('la sucursal no ve la sección, su hash cae al inventario y no dispara ninguna lectura',
  async ({ page, api }) => {
    const branch = await api.as(branchA);

    // La captura arranca antes de la navegación: lo que se afirma es que la pantalla que no debía montarse
    // no disparó su lectura ni una vez, ni siquiera mientras se cargaba la página.
    const reads = watchScreenReads(page);
    try {
      await page.goto(`/${consolidatedHash}`);
      // El hash tipeado de una sección ajena cae al inventario: es como la aplicación responde a cualquier
      // sección que la sesión no alcanza, y no una pantalla vacía que finge existir.
      await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Resultados de inventario' })).toBeVisible();
      // El título de la sección no está en la pantalla, y el botón de la navegación no se publica para una
      // sucursal: no es que esté deshabilitado, es que no existe.
      await expect(page.getByRole('heading', { name: consolidatedTitle })).toHaveCount(0);
      await expect(page.getByRole('button', { name: consolidatedTitle })).toHaveCount(0);
      // Y la pantalla sigue siendo la de esa sucursal, no la del Almacén.
      await expect(page.getByText('Ubicación asignada:', { exact: false })).toContainText('Sucursal A');
      await expect(page.getByText('Ubicación asignada:', { exact: false })).not.toContainText('Almacén');
      // La lectura consolidada no salió del navegador ni una vez: la pantalla que la pedía nunca se montó.
      expect(reads.reads()).toEqual([]);
    } finally {
      reads.stop();
    }

    // El servidor es el que decide, no la pantalla: la misma ruta, con la misma sesión de la sucursal,
    // contesta el rechazo del contrato con su código, y no una fila de ninguna sucursal.
    const refusal = await branch.request.get(consolidatedMetricsPath);
    expect(refusal.status()).toBe(403);
    expect(refusal.headers()['content-type']).toContain('application/json');
    expect(await refusal.json()).toEqual({ error: 'forbidden' });

    // Y la sesión sigue viva: el 403 es una respuesta del servidor a una sesión válida, no una sesión
    // ausente que hubiera contestado 401.
    const current = await branch.request.get('/api/auth/session');
    expect(current.status()).toBe(200);
    expect((await current.json() as { authenticated: boolean }).authenticated).toBe(true);
  });
