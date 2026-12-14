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
 * contrato compone el contador.
 *
 * Para que la prueba de S8 signifique algo, la corrida arregla una batería que es stock bajo en el
 * Almacén y no lo es en la sucursal A: nace con saldo cero en todo local y la sucursal A la cuenta por
 * encima del umbral de baterías. Así el contador del Almacén y el de la sucursal A difieren, y el
 * operador consulta el del Almacén mientras el panel sigue mostrando el suyo.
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
    // La batería de la corrida está por encima del umbral en la sucursal y en cero en el Almacén, así
    // que las dos consultas del mismo predicado, una por local, no coinciden: la variante es una fila
    // baja del Almacén y no lo es de la sucursal.
    const warehouseRow = await inventoryPage(branch, {
      locationId: 1, kind: 'all', stock: 'low', search: battery.model,
    });
    const branchRow = await inventoryPage(branch, {
      locationId: branch.locationId, kind: 'all', stock: 'low', search: battery.model,
    });
    expect(warehouseRow.items.map(item => item.variant_id)).toEqual([battery.variantId]);
    expect(branchRow.total_variants).toBe(0);
    const warehouseLow = await inventoryPage(branch, { locationId: 1, kind: 'all', stock: 'low' });
    expect(warehouseLow.total_variants).toBeGreaterThan(ownLow.total_variants);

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
    expect(counts.total_count).not.toBe(String(warehouseLow.total_variants));

    // Y volver a la propia ubicación tampoco lo mueve: el contador nunca dependió de la pestaña.
    await stockTabs(page).getByRole('button', { name: /^Sucursal A/ }).click();
    await expect(page.locator('table caption')).toHaveText('Inventario de Sucursal A');
    await expect(badge).toHaveText(counts.total_count);
  });
