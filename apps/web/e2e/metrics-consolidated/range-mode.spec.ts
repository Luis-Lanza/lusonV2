import {
  awaitList, branchBlock, branchBlocks, chooseRange, consolidatedHash, consolidatedRows,
  consolidatedTitle, desdeInput, expect, hastaInput, incompleteRangeRefusal, invertedRangeRefusal,
  modeSelect, openConsolidated, problemAlert, provenance, rangePath, rangeProvenanceText, rangeWindow,
  readRangeFigures, statusRegion, test, warehouseRole, warehouseSessionState, watchScreenReads,
} from './harness';

/**
 * S5 · el modo calendario: una ventana de días, y una sola lectura de esa ventana.
 *
 * Los dos modos del eje del período no son el mismo número: el cierre de cada sucursal es un corte que
 * cada sucursal firmó, y el rango es un tramo del calendario que el operador elige. El rango es el único
 * modo que compara el mismo tiempo entre sucursales, así que se pide tal cual: el día de inicio a las cero
 * horas y el de fin en el último segundo de su día, y el rótulo de la pantalla nombra esos dos días.
 *
 * La prueba ejerce el acto —elegir el modo, escribir los dos días en los controles de fecha— y captura las
 * lecturas que la página hace: tiene que haber **una** lectura del rango, con los dos instantes del
 * operador, y ninguna lectura del último cierre disparada por ese acto. Después contrasta las figuras con
 * la respuesta de la misma sesión para la misma ventana.
 */

// La sección es del Almacén: la sesión de esta prueba es la suya y no la de la sucursal del resto del run.
test.use({ storageState: warehouseSessionState });

test('el operador elige el rango, escribe los dos días y la pantalla pide exactamente esa ventana',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const window = rangeWindow('2026-11-12', '2026-11-12');
    const expectedPath = rangePath(window);

    await openConsolidated(page);
    // La pantalla abre en el otro modo: el de los cierres, que no tiene días que escribir.
    await expect(modeSelect(page)).toHaveValue('last_closing');
    await expect(desdeInput(page)).toHaveCount(0);
    await expect(hastaInput(page)).toHaveCount(0);
    await expect(provenance(page)).toHaveText('El cierre más reciente que firmó cada sucursal.');

    // El acto, capturando lo que la página lee mientras lo hace.
    const reads = watchScreenReads(page);
    try {
      await modeSelect(page).selectOption('range');
      // El modo calendario publica sus dos controles de fecha, que es lo que el operador usa: los días se
      // escriben ahí y no en un campo de texto inventado por la prueba.
      await expect(desdeInput(page)).toBeVisible();
      await expect(hastaInput(page)).toBeVisible();
      await desdeInput(page).fill(window.desde);
      await hastaInput(page).fill(window.hasta);
      await expect(provenance(page)).toHaveText(rangeProvenanceText(window));
      await awaitList(page);
    } finally {
      reads.stop();
    }

    // La llamada al reinicio de la página no cuenta: lo que se afirma es que el acto hizo UNA lectura del
    // rango, con los dos instantes del operador, y ninguna lectura del último cierre. Tampoco el selector
    // dispara una lectura por cada control de fecha: escribir el día de inicio no pide nada, y la lectura
    // que se ve es la de la ventana completa.
    const observed = reads.reads();
    expect(observed.filter(path => path === expectedPath)).toHaveLength(1);
    expect(observed.filter(path => path === '/api/closings/branches/metrics')).toHaveLength(0);
    // Y ninguna otra ventana: la única lectura del rango es la de estos dos días.
    expect(observed.filter(path => path.startsWith('/api/closings/branches/metrics?'))).toEqual([expectedPath]);

    // Los bloques del rango: uno por sucursal en pie, con el rótulo del modo que los produjo.
    const rows = await consolidatedRows(warehouse, window);
    expect(rows.length).toBeGreaterThan(0);
    await expect(branchBlocks(page)).toHaveCount(rows.length);
    for (const row of rows) {
      const block = branchBlock(page, row.branch_name);
      await expect(block.getByText('Rango de fechas', { exact: true })).toBeVisible();
      // Un rango no es un acta: el bloque dice que no tiene caja ni fondo, y no inventa ninguno.
      await expect(block.getByText('Sin caja', { exact: true })).toBeVisible();
      await expect(block.getByText('Sin fondo', { exact: true })).toBeVisible();
    }
    // Las figuras, contra la respuesta de la misma sesión para la misma ventana, repetido hasta coincidir.
    await readRangeFigures(page, warehouse, rows[0].branch_name, window);
    // La ventana de la última lectura sigue siendo la del operador, y sigue sin pedir el último cierre.
    expect(await modeSelect(page).inputValue()).toBe('range');
    await expect(desdeInput(page)).toHaveValue(window.desde);
    await expect(hastaInput(page)).toHaveValue(window.hasta);
    expect(new URL(page.url()).hash).toBe(consolidatedHash);
  });

/**
 * S5b · una ventana sin ancho no es una lectura: la pantalla la rechaza y no pide nada.
 *
 * El servidor lee la ventana como un intervalo semiabierto y la rechaza si no tiene ancho; la pantalla
 * aplica la misma regla antes de que la ventana se vuelva una petición, con las palabras del rechazo. Una
 * ventana a medio escribir tampoco es una lectura: la pantalla lo dice y espera. En los dos casos la
 * página no hace ninguna lectura, que es lo que la prueba espía.
 */
test('una ventana imposible se rechaza en la pantalla con sus palabras y no viaja al servidor',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const window = rangeWindow('2026-11-13', '2026-11-12');

    await openConsolidated(page);
    // La lectura del modo de apertura ya ocurrió; lo que se espía de acá en adelante es el acto del rango.
    const reads = watchScreenReads(page);
    try {
      await modeSelect(page).selectOption('range');
      // Una ventana a medio escribir: el operador todavía no eligió el segundo día y la pantalla lo dice.
      await desdeInput(page).fill(window.desde);
      await expect(problemAlert(page)).toHaveText(incompleteRangeRefusal);
      await expect(branchBlocks(page)).toHaveCount(0);

      // El día de fin anterior al de inicio: una ventana sin ancho, rechazada con la regla de la pantalla.
      await hastaInput(page).fill(window.hasta);
      await expect(problemAlert(page)).toHaveText(invertedRangeRefusal);
      await expect(branchBlocks(page)).toHaveCount(0);
      // Y la pantalla no anuncia ninguna lectura: la ventana rechazada es lo único que tiene para decir.
      await expect(statusRegion(page).getByRole('status')).toHaveCount(0);
    } finally {
      reads.stop();
    }

    // Ninguna lectura del rango salió del navegador: ni la incompleta ni la invertida.
    expect(reads.reads().filter(path => path.startsWith('/api/closings/branches/metrics?'))).toEqual([]);

    // El servidor confirma que esa ventana no es una lectura: la misma ruta, con los dos instantes de la
    // ventana imposible, contesta el rechazo del contrato. La pantalla hizo bien en no pedirla.
    const refusal = await warehouse.request.get(rangePath(window));
    expect(refusal.status()).toBe(400);
    expect(refusal.headers()['content-type']).toContain('application/json');
    expect(await refusal.json()).toEqual({ error: 'invalid_request' });
  });
