import {
  arrangeCount, arrangeInventoryBattery, branchA, expect, inventoryPage, lowStockBadge, lowStockCounts,
  lowStockThresholds, openCatalogThresholds, openInventory, saveLowStockThresholds, test, thresholdsBlock,
} from './harness';
import { origin, warehouseRole } from '../warranty/harness';
import { branchASession, warehouseSessionState } from '../warranty/sessions';

/**
 * S2 · el par de umbrales se edita en el bloque propio de Catálogo, y S10 · el cambio se refleja sin
 * recargar la página, tanto en el bloque como en el contador del operador.
 *
 * El bloque se abre como lo abre el Almacén (`#/catalogo`, la matriz de precios de la sección) y el
 * número que se escribe no es un valor de la prueba: es el que hace cruzar el umbral a la batería que
 * la corrida arregló. La prueba no afirma un total escrito a mano —lo deriva del listado angostado del
 * contrato para la sucursal— y comprueba que el número cambió y que el panel del operador pasó a ese
 * número en vivo. El par vuelve a donde estaba al terminar, porque es el de toda la instalación.
 *
 * Después, el mismo bloque se niega a sí mismo: un número negativo no viaja al servidor.
 */

/** La marca que vive en la ventana de cada navegador: una recarga la borra. */
interface Marker {
  catalogMarker?: number;
  inventoryMarker?: number;
}

test.use({ storageState: warehouseSessionState });

test('el Almacén cambia un umbral y el contador del operador lo refleja sin recargar',
  async ({ page, api, browser }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchA);
    const before = await lowStockThresholds(warehouse);
    // La batería de la corrida queda justo por encima del umbral guardado y el umbral nuevo la cruza:
    // es la fila que el cambio tiene que sumar al contador de la sucursal.
    const crossed = before.battery_threshold + 1;
    const battery = await arrangeInventoryBattery(warehouse, 'UMBRAL');
    await arrangeCount(branch, battery.variantId, crossed, 'cruce');

    // El operador, en su propio navegador, con su contador a la vista antes del cambio.
    const operatorContext = await browser.newContext({ baseURL: origin, storageState: branchASession });
    const operator = await operatorContext.newPage();
    try {
      await openInventory(operator);
      const badge = lowStockBadge(operator);
      const countsBefore = await lowStockCounts(branch);
      const lowBefore = await inventoryPage(branch, {
        locationId: branch.locationId, kind: 'all', stock: 'low',
      });
      expect(Number(countsBefore.total_count)).toBe(lowBefore.total_variants);
      await expect(badge).toHaveText(countsBefore.total_count);
      await operator.evaluate(() => { (window as unknown as Marker).inventoryMarker = Date.now(); });

      // El bloque del catálogo muestra el par guardado, y lo muestra antes de que se escriba nada.
      await openCatalogThresholds(page);
      const block = thresholdsBlock(page);
      const batteryBox = block.getByLabel('Umbral de baterías');
      const otherBox = block.getByLabel('Umbral de otros productos');
      await expect(batteryBox).toHaveValue(String(before.battery_threshold));
      await expect(otherBox).toHaveValue(String(before.other_threshold));
      await page.evaluate(() => { (window as unknown as Marker).catalogMarker = Date.now(); });

      try {
        // El acto: el Almacén cambia uno de los dos números y guarda.
        await batteryBox.fill(String(crossed));
        const save = block.getByRole('button', { name: 'Guardar umbrales' });
        await expect(save).toBeEnabled();
        await save.click();

        // El par guardado, en el mismo bloque y en la misma página: el aviso y las dos casillas.
        await expect(block.locator('.catalog-notice')).toHaveText(
          `Umbrales guardados: baterías ${crossed} · otros productos ${before.other_threshold}.`);
        await expect(batteryBox).toHaveValue(String(crossed));
        await expect(otherBox).toHaveValue(String(before.other_threshold));
        expect(await page.evaluate(() => (window as unknown as Marker).catalogMarker !== undefined)).toBe(true);

        // Lo que el servidor guardó, leído por su contrato: el par que el bloque muestra es el escrito.
        expect(await lowStockThresholds(warehouse)).toEqual({
          battery_threshold: crossed,
          other_threshold: before.other_threshold,
        });

        // El efecto del lado del operador: la fila que cruzó el umbral entra al total del contrato, y
        // el panel del navegador que nunca se recargó pasa a ese número.
        const lowAfter = await inventoryPage(branch, {
          locationId: branch.locationId, kind: 'all', stock: 'low',
        });
        expect(lowAfter.total_variants).toBeGreaterThan(lowBefore.total_variants);
        await expect(badge).toHaveText(String(lowAfter.total_variants));
        expect(Number((await lowStockCounts(branch)).total_count)).toBe(lowAfter.total_variants);
        expect(await operator.evaluate(() => (window as unknown as Marker).inventoryMarker !== undefined)).toBe(true);
      } finally {
        // El par es el de toda la instalación: vuelve a donde estaba.
        await saveLowStockThresholds(warehouse, before);
      }
    } finally {
      await operatorContext.close();
    }
  });

test('el bloque de umbrales rechaza un número negativo y no emite ninguna escritura', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const before = await lowStockThresholds(warehouse);
  await openCatalogThresholds(page);
  const block = thresholdsBlock(page);
  const batteryBox = block.getByLabel('Umbral de baterías');
  const save = block.getByRole('button', { name: 'Guardar umbrales' });
  await expect(batteryBox).toHaveValue(String(before.battery_threshold));

  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && request.url().includes('/api/inventory/thresholds')) writes.push(request.url());
  });

  // Un número válido distinto del guardado habilita el guardado: el control responde al valor escrito.
  await batteryBox.fill(String(before.battery_threshold + 1));
  await expect(save).toBeEnabled();

  // El negativo se rechaza en el cliente: el control queda deshabilitado y el bloque lo dice.
  await batteryBox.fill('-1');
  await expect(batteryBox).toHaveValue('-1');
  await expect(save).toBeDisabled();
  await expect(block.getByRole('alert')).toHaveText(
    'Los dos umbrales son enteros mayores o iguales a cero: no admiten signo, decimales ni campos vacíos.');
  // Ni siquiera un clic forzado sobre el control deshabilitado envía nada.
  await save.click({ force: true });
  expect(writes).toEqual([]);

  // Nada se guardó: el par de la instalación sigue siendo el de antes.
  expect(await lowStockThresholds(warehouse)).toEqual(before);
});
