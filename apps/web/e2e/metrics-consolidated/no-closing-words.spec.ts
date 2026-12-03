import {
  awaitList, branchBlock, consolidatedHash, consolidatedRows, consolidatedTitle, expect, figureTitles,
  noClosingNotice, noClosingTag, openConsolidated, shownFigures, test, warehouseRole,
  warehouseSessionState,
} from './harness';

/**
 * S9 · la sucursal que no tiene acta se dice en palabras, nunca como un cero.
 *
 * Una sucursal que nunca cerró una rendición no tiene un período: no hay acta, no hay tasa y nadie contó
 * el cajón. La pantalla no puede publicar `Bs 0,00` donde las demás publican su plata, porque un cero se
 * leería como un período en el que no pasó nada; publica las palabras de la ausencia y el aviso que
 * explica por qué. Es la misma regla que la fila del contrato ya cumple: una sucursal sin acta es un
 * estado propio, con `metrics: null` y sin rendición, y no un documento en cero.
 *
 * La base es una sola y las otras suites del pedido cierran rendiciones y crean sucursales mientras esta
 * prueba corre, así que la sucursal sin acta se vuelve a buscar en cada intento: la prueba afirma la regla
 * sobre la respuesta del servidor y no sobre una lista que la prueba eligió de antemano.
 */

// La sección es del Almacén: la sesión de esta prueba es la suya y no la de la sucursal del resto del run.
test.use({ storageState: warehouseSessionState });

test('una sucursal sin rendición cerrada publica las palabras de la ausencia y su aviso, no un cero',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);

    // La precondición, leída del contrato: tiene que haber al menos una sucursal en pie sin acta. Si toda
    // sucursal cerró su rendición, no hay caso que leer y esta prueba no inventa uno —cerrar una rendición
    // es un acto del Almacén y no de la prueba—: se saltea con la precondición dicha, sin debilitar nada.
    const rows = await consolidatedRows(warehouse);
    const idle = rows.find(row => row.state === 'no_closing');
    if (idle === undefined) {
      test.skip(true, 'toda sucursal en pie tiene una rendición cerrada: la base sembrada no da el caso '
        + '«no_closing» que esta prueba necesita, y la prueba no cierra rendiciones');
      return;
    }

    await expect(async () => {
      // La sucursal sin acta se vuelve a buscar en la respuesta de este intento: otra suite puede haber
      // cerrado una rendición o creado una sucursal entre la lectura anterior y ésta.
      await openConsolidated(page);
      const current = (await consolidatedRows(warehouse)).filter(row => row.state === 'no_closing');
      expect(current.length).toBeGreaterThan(0);
      for (const row of current) {
        const block = branchBlock(page, row.branch_name);
        await expect(block).toBeVisible();

        // La etiqueta del estado y el aviso que explica la ausencia: es el bloque el que la dice, no una
        // leyenda al pie de la pantalla (S9).
        await expect(block.getByText(noClosingTag, { exact: true })).toBeVisible();
        await expect(block.locator('.consolidated-idle-note')).toHaveText(noClosingNotice);

        // Las cuatro figuras de esa sucursal dicen la ausencia en palabras: ninguna es un monto, y las
        // palabras son las que el bloque escribe para una fila sin lectura.
        const figures = await shownFigures(block);
        for (const title of figureTitles) {
          const figure = figures[title];
          if (figure === undefined) throw new Error(`la pantalla no publicó la figura ${title}`);
          expect(figure.cents).toBeNull();
        }
        // En particular, la figura de lo vendido no publica un monto: ni cero ni otro.
        expect(figures['Vendió']?.shown).toBe('sin cierre');
        expect(figures['Caja contada']?.shown).toBe('sin cierre');
        expect(figures['Fondo que queda']?.shown).toBe('sin cierre');
        expect(figures['Comisión devengada']?.shown).toBe('sin tasa');

        // Y nada de ese bloque escribe un cero de esta casa: un cero se leería como un período en el que
        // no se vendió, no se contó y no quedó fondo.
        await expect(block).not.toContainText('Bs 0,00');
        await expect(block).not.toContainText('Bs 0.00');
        // Tampoco el resto de las lecturas de esa sucursal: sin acta no hay compras, ni planilla, ni stock
        // que leer, así que el bloque no las publica en absoluto.
        await expect(block).not.toContainText('Stock hoy');
        await expect(block).not.toContainText('Compras desde el corte');
      }
    }).toPass({ timeout: 60_000, intervals: [250, 1_000, 3_000] });

    // La pantalla sigue siendo la misma sección de solo lectura: el bloque sin acta no abre ningún acto.
    expect(new URL(page.url()).hash).toBe(consolidatedHash);
    await expect(page.getByRole('heading', { level: 1, name: consolidatedTitle })).toBeVisible();
    await awaitList(page);
  });
