import {
  arrangeCount, arrangeInventoryBattery, branchA, contractRows, expect, inventoryPage, inventoryRows,
  loadedRows, lowStockThresholds, openInventory, pagerRange, rangeLabel, results, rowOf, searchBox,
  shownTotal, stockFilter, test,
} from './harness';
import { warehouseRole } from '../warranty/harness';

/**
 * S5 · el filtro «Stock bajo (físico)» de la pantalla de inventario.
 *
 * El filtro se resuelve en el servidor sobre la ubicación consultada, así que la prueba no cuenta filas
 * por su cuenta: contrasta lo que la tabla muestra contra `GET /api/inventory?location_id=2&stock=low`
 * de la misma sesión —las filas, el rango del paginador y el total—, de modo que una pantalla que
 * filtre en el cliente o que publique otro total queda en rojo.
 *
 * El arreglo es propio de esta corrida: se lee el par de umbrales que la instalación tiene y se crea
 * una batería nueva (marca y modelo con el sello de la corrida) para cada lado de la regla —una queda
 * por encima del umbral de baterías y la otra nace con saldo físico cero, que el contrato cuenta como
 * stock bajo—. Ninguna de las dos la toca otra prueba, así que el umbral y las filas no dependen de qué
 * corrió antes.
 *
 * Cada cambio de filtro se espera por un estado que sólo la lectura nueva produce —el rango del
 * paginador, la variante que aparece o la tabla vacía—: dos listados pueden tener la misma cantidad de
 * filas, así que contar filas no alcanza para saber que la pantalla ya leyó lo que se le pidió.
 */

test('el operador filtra el stock bajo de su sucursal y vuelve al stock completo', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const branch = await api.as(branchA);
  // El umbral es el de la instalación: se lee para arreglar la variante que queda por encima de él.
  const pair = await lowStockThresholds(branch);
  const above = await arrangeInventoryBattery(warehouse, 'FILTRO');
  const below = await arrangeInventoryBattery(warehouse, 'FILTRO');
  await arrangeCount(branch, above.variantId, pair.battery_threshold + 5, 'sobre');

  await openInventory(page);
  await expect(stockFilter(page)).toHaveValue('all');
  // La selección de stock es la lista cerrada de dos estados, junto al filtro de tipo de producto.
  await expect(stockFilter(page).locator('option')).toHaveText(['Todo el stock', 'Stock bajo (físico)']);

  // El acto: el operador elige «Stock bajo (físico)». La tabla queda con las filas de la consulta
  // angostada del contrato y el paginador publica el rango y el total de esa misma consulta.
  await stockFilter(page).selectOption('low');
  await expect(stockFilter(page)).toHaveValue('low');
  const low = await inventoryPage(branch, { locationId: branch.locationId, kind: 'all', stock: 'low' });
  await expect(pagerRange(page)).toHaveText(rangeLabel(1, low.items.length, low.total_variants));
  expect(await loadedRows(page, low.items.length)).toEqual(contractRows(low));
  expect(await shownTotal(page)).toBe(low.total_variants);
  // Ninguna fila del listado angostado está por encima del umbral de su clase: el contrato del mismo
  // local dice lo mismo, con el stock físico que cada fila imprime.
  expect(low.items.every(item => item.existing
    <= (item.kind === 'battery' ? pair.battery_threshold : pair.other_threshold))).toBe(true);

  // La variante de la corrida que quedó por encima del umbral no está en el listado de stock bajo, y
  // como no hay ninguna fila baja para esa búsqueda la pantalla dice eso mismo, no el mensaje genérico.
  const aboveLow = await inventoryPage(branch, {
    locationId: branch.locationId, kind: 'all', stock: 'low', search: above.model,
  });
  expect(aboveLow.total_variants).toBe(0);
  await searchBox(page).fill(above.model);
  await expect(inventoryRows(page)).toHaveCount(0);
  await expect(results(page).getByText('No hay variantes con stock bajo (físico) para esta consulta.'))
    .toBeVisible();
  await expect(page.getByText('No hay variantes para esta consulta.')).toHaveCount(0);
  await expect(rowOf(page, above.variantId)).toHaveCount(0);

  // La variante que nació en cero sí es una fila del listado angostado, con su stock físico.
  const belowLow = await inventoryPage(branch, {
    locationId: branch.locationId, kind: 'all', stock: 'low', search: below.model,
  });
  expect(belowLow.total_variants).toBe(1);
  await searchBox(page).fill(below.model);
  await expect(rowOf(page, below.variantId)).toBeVisible();
  expect(await loadedRows(page, belowLow.items.length)).toEqual(contractRows(belowLow));
  await expect(rowOf(page, below.variantId).locator('td').nth(2)).toHaveText('0');

  // Y volver al stock completo devuelve las otras filas: la misma variante de arriba del umbral vuelve
  // a estar, con el físico que la sucursal contó.
  await searchBox(page).fill(above.model);
  await expect(inventoryRows(page)).toHaveCount(0);
  await stockFilter(page).selectOption('all');
  await expect(stockFilter(page)).toHaveValue('all');
  const aboveAll = await inventoryPage(branch, {
    locationId: branch.locationId, kind: 'all', search: above.model,
  });
  expect(aboveAll.total_variants).toBe(1);
  await expect(rowOf(page, above.variantId)).toBeVisible();
  expect(await loadedRows(page, aboveAll.items.length)).toEqual(contractRows(aboveAll));
  await expect(rowOf(page, above.variantId).locator('td').nth(2))
    .toHaveText(String(pair.battery_threshold + 5));
  await expect(page.getByText('No hay variantes con stock bajo (físico) para esta consulta.'))
    .toHaveCount(0);
});
