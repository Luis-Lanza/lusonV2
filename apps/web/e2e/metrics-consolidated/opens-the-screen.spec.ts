import {
  awaitList, branchBlock, branchBlocks, branchNames, branchesRegion, consolidatedHash, consolidatedRows,
  consolidatedTitle, controlNames, expect, figureTitles, modeSelect, openConsolidated, problemAlert,
  readonlyBadge, readonlyText, readFigures, screenRoot, shownFigures, statusRegion, test, warehouseRole,
  warehouseSessionState, writeVerbs,
} from './harness';

/**
 * S1 · el operador del Almacén abre la lectura consolidada de las sucursales.
 *
 * La pantalla es de la administración y es una lectura: el Almacén ve en un solo lugar lo que cada
 * sucursal hizo en el período que compara, sin escribir nada (S1, S10). La prueba entra como el operador
 * —por el botón de la navegación, no por un hash tipeado— y afirma lo que la pantalla publica al abrirse:
 * su título y su hash, la marca de que no escribe, un bloque por sucursal en pie con el nombre de cada
 * una, las cuatro figuras de cada bloque y el inventario real de sus controles.
 *
 * Las cifras de un bloque no se contrastan contra un literal: se piden a la ruta de la propia sucursal
 * (`GET /api/closings/branches/{branch}/metrics?period=<su cierre>`), en el período que la fila
 * consolidada dice haber leído, y se comparan con lo que la pantalla escribió. La base es una sola, así
 * que la comparación se repite hasta que las dos lecturas coinciden (véase `readFigures`).
 */

// La sección es del Almacén: la sesión de esta prueba es la suya y no la de la sucursal del resto del run.
test.use({ storageState: warehouseSessionState });

test('el Almacén abre las métricas de las sucursales desde la navegación y la pantalla solo lee',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);

    // El acto de entrar: la sección está en la navegación del Almacén y su hash propio la restaura.
    await page.goto('/');
    await page.getByRole('button', { name: consolidatedTitle, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: consolidatedTitle })).toBeVisible();
    expect(new URL(page.url()).hash).toBe(consolidatedHash);
    await expect(page.getByRole('button', { name: consolidatedTitle, exact: true }))
      .toHaveAttribute('aria-current', 'page');
    // El shell nombra la sección en su cabecera, que es como el operador sabe dónde está.
    await expect(page.getByText(`Luson ${consolidatedTitle}`, { exact: true })).toBeVisible();

    // La pantalla dice, una vez, que nada de lo que muestra se escribe desde acá (S1).
    await expect(readonlyBadge(page)).toHaveText(readonlyText);

    await awaitList(page);

    // Un bloque por sucursal en pie: el número de bloques es el número de filas que la misma sesión lee
    // de la ruta consolidada, en el orden propio de la instalación (id ascendente), y cada sucursal de la
    // respuesta aparece con su nombre en pantalla.
    const rows = await consolidatedRows(warehouse);
    expect(rows.length).toBeGreaterThan(0);
    await expect(branchBlocks(page)).toHaveCount(rows.length);
    expect(await branchNames(page)).toEqual(rows.map(row => row.branch_name));
    for (const row of rows) {
      await expect(branchBlock(page, row.branch_name)).toBeVisible();
    }

    // Las cuatro figuras del período, con los títulos que la pantalla publica en cada bloque, y la región
    // que agrupa los bloques con su nombre propio.
    await expect(branchesRegion(page)).toBeVisible();
    const first = rows[0];
    const block = branchBlock(page, first.branch_name);
    for (const title of figureTitles) {
      await expect(block.getByText(title, { exact: true })).toBeVisible();
    }

    // La pantalla no ofrece ningún control que escriba: ni uno de los verbos de los actos del resto de la
    // aplicación —tampoco con una coletilla: «Guardar cambios» empieza por «Guardar»—, ni un formulario,
    // ni un botón de envío, ni un campo de texto.
    for (const verb of writeVerbs) {
      await expect(screenRoot(page).getByRole('button', { name: new RegExp(`^${verb}`) })).toHaveCount(0);
    }
    await expect(screenRoot(page).getByRole('form')).toHaveCount(0);
    await expect(screenRoot(page).locator('input')).toHaveCount(0);
    await expect(screenRoot(page).locator('textarea')).toHaveCount(0);
    await expect(screenRoot(page).locator('input[type="submit"], button[type="submit"]')).toHaveCount(0);

    // El inventario real de controles, leído de la pantalla y no supuesto: el selector del período —el
    // único control de la barra de período en este modo, y el único `select`— y el enlace que abre el
    // detalle ya leído de cada bloque con acta. Nada más. El de reintentar existe en la alerta, y la
    // alerta es de una lectura que el cliente no pudo creer: acá no hay ninguna.
    await expect(screenRoot(page).locator('select')).toHaveCount(1);
    await expect(modeSelect(page)).toHaveValue('last_closing');
    await expect(screenRoot(page).getByRole('button', { name: 'Reintentar' })).toHaveCount(0);
    const blocksWithDetail = rows.filter(row => row.state === 'metrics').length;
    expect(await controlNames(page)).toEqual(Array(blocksWithDetail).fill('Ver el detalle completo →'));

    // El estado de la pantalla no anuncia una lectura que ya terminó. El contenedor del estado existe
    // siempre pero puede estar vacío, así que lo que se afirma es lo que anuncia, no su caja.
    await expect(statusRegion(page)).toBeAttached();
    await expect(statusRegion(page).getByRole('status')).toHaveCount(0);
    // Ni una alerta: la lectura salió bien y el cliente pudo creer cada fila.
    await expect(problemAlert(page)).toHaveCount(0);

    // Y la cifra de una sucursal con acta es la de su propia lectura del mismo período, las cuatro
    // figuras incluidas, comparadas una y otra vez hasta que las dos lecturas coinciden.
    const closed = rows.find(row => row.state === 'metrics' && row.closing_id !== null);
    if (closed === undefined) {
      // La base sembrada no tiene ninguna sucursal con rendición cerrada. Cerrar una es un acto del
      // Almacén y no de la prueba, así que el contraste de las cifras no tiene caso: se dice la
      // precondición y no se inventa una rendición ni se debilita la afirmación.
      test.skip(true, 'ninguna sucursal tiene una rendición cerrada: no hay cuatro figuras que contrastar');
      return;
    }
    await readFigures(page, warehouse, closed.branch_name);

    // Lo que se contrastó es un objeto de cuatro figuras —una por título, con su valor y la línea que la
    // califica— y no cuatro columnas sueltas leídas por posición.
    const shown = await shownFigures(branchBlock(page, closed.branch_name));
    expect(Object.keys(shown).sort()).toEqual([...figureTitles].sort());
    for (const title of figureTitles) {
      const figure = shown[title];
      if (figure === undefined) throw new Error(`la pantalla no publicó la figura ${title}`);
      expect(figure.shown.length).toBeGreaterThan(0);
      expect(figure.note.length).toBeGreaterThan(0);
    }
    // La pantalla no sumó las sucursales: publica las figuras de cada bloque y ninguna fila de total (S10).
    expect((await consolidatedRows(warehouse)).length).toBe(rows.length);
    await expect(branchBlocks(page).locator('.consolidated-figure')).toHaveCount(rows.length * 4);

    // La sección se restaura desde su hash, que es lo que hace un operador al recargar la página.
    await openConsolidated(page);
    await expect(page.getByRole('button', { name: consolidatedTitle, exact: true }))
      .toHaveAttribute('aria-current', 'page');
  });
