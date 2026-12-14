import {
  arrangeCount, arrangeInventoryBattery, branchA, expect, inventoryPage, lowStockBadge, lowStockCounts,
  lowStockThresholds, openInventory, stockTabs, test,
} from './harness';
import { warehouseRole } from '../warranty/harness';

/**
 * S7 · el contador del panel izquierdo, junto a Inventario; y S8 · cuenta siempre la ubicación asignada
 * a la sesión, nunca la pestaña que la pantalla de inventario está consultando.
 *
 * El número no se escribe a mano: se lee el contrato del contador (`GET /api/inventory/low-stock/counts`,
 * que no nombra ninguna ubicación) y se contrasta con el que el panel imprime. El mismo número se
 * contrasta además con el total del listado angostado de la sucursal, que es el predicado con el que el
 * contrato compone el contador: las dos lecturas son de la MISMA ubicación.
 *
 * S8 se afirma sobre hechos que no pueden cancelarse, nunca sobre un total de otro local —dos agregados
 * de dos locales pueden compensarse y miden el estado que la suite dejó, no la regla—:
 *
 *  1. una variante concreta es fila del listado angostado del Almacén y no del de la sucursal, leída por
 *     variante;
 *  2. el número del panel es el del contrato del contador de la sesión —la ubicación asignada— leído
 *     mientras la pantalla consulta el Almacén, y no cambia al cambiar de pestaña.
 *
 * Para que el hecho (1) signifique algo, la corrida arregla una batería que es stock bajo en el Almacén
 * y no lo es en la sucursal A: nace con saldo cero en todo local y la sucursal A la cuenta por encima
 * del umbral de baterías.
 */

test('el contador de Inventario cuenta la sucursal asignada y no la ubicación consultada',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchA);
    const pair = await lowStockThresholds(branch);
    const battery = await arrangeInventoryBattery(warehouse, 'CONTEO');
    await arrangeCount(branch, battery.variantId, pair.battery_threshold + 5, 'cuenta');

    // El contador del contrato y el total del listado angostado del propio local son el mismo número.
    const counts = await lowStockCounts(branch);
    expect(counts.total_count).toBe(String(Number(counts.battery_count) + Number(counts.other_count)));
    const ownLow = await inventoryPage(branch, {
      locationId: branch.locationId, kind: 'all', stock: 'low',
    });
    expect(Number(counts.total_count)).toBe(ownLow.total_variants);
    // La batería de la corrida es stock bajo en el Almacén y no lo es en la sucursal. Se afirma por
    // variante, en los dos sentidos: es una fila del listado angostado del Almacén con su físico, y no
    // es una fila del listado angostado de la sucursal.
    const warehouseRow = await inventoryPage(branch, {
      locationId: 1, kind: 'all', stock: 'low', search: battery.model,
    });
    const branchRow = await inventoryPage(branch, {
      locationId: branch.locationId, kind: 'all', stock: 'low', search: battery.model,
    });
    expect(warehouseRow.items.map(item => [item.variant_id, item.existing, item.available]))
      .toEqual([[battery.variantId, 0, 0]]);
    expect(branchRow.items).toEqual([]);

    // El panel abre el inventario de la sesión y el contador publica el total del contrato.
    await openInventory(page);
    const badge = lowStockBadge(page);
    await expect(badge).toHaveText(counts.total_count);
    await expect(page.locator('#desktop-inventory-count')).toHaveText(
      `Variantes con stock bajo (físico) en tu ubicación: ${counts.total_count}`);

    // El acto de S8: el operador consulta otra ubicación. La consulta cambia —la tabla es la del
    // Almacén— y el contador no: sigue siendo el de la sucursal asignada, y no el del local consultado.
    await stockTabs(page).getByRole('button', { name: /^Almacén/ }).click();
    await expect(page.locator('table caption')).toHaveText('Inventario de Almacén');
    await expect(stockTabs(page).getByRole('button', { name: /^Almacén/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.app-header')).toContainText('Ubicación asignada: Sucursal A');
    await expect(badge).toHaveText(counts.total_count);
    // El contrato del contador, leído otra vez mientras la pantalla consulta el Almacén, sigue
    // contestando la ubicación asignada de la sesión: el panel publica ese número, no el del local que
    // se está mirando (S8). Ninguna de las dos lecturas nombra una ubicación, así que lo que la prueba
    // afirma es que el panel no siguió a la pestaña.
    const countsWhileConsulting = await lowStockCounts(branch);
    expect(countsWhileConsulting).toEqual(counts);
    await expect(badge).toHaveText(countsWhileConsulting.total_count);

    // Y volver a la propia ubicación tampoco lo mueve: el contador nunca dependió de la pestaña.
    await stockTabs(page).getByRole('button', { name: /^Sucursal A/ }).click();
    await expect(page.locator('table caption')).toHaveText('Inventario de Sucursal A');
    await expect(badge).toHaveText(counts.total_count);
  });
