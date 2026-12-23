import {
  branchA, expect, openDrawer, settlementWindows, test,
} from './harness';

/**
 * S3, S4, S5 · el selector de período de la caja es el modal compartido con búsqueda y paginado en
 * servidor.
 *
 * `#/caja` lee sus ventanas cerradas de `GET /api/metrics/periods` —no de un padrón dentro de
 * `GET /api/metrics`— y conserva su ancla fija «En curso · desde el último corte» arriba de la lista,
 * nunca filtrada por la búsqueda. La prueba abre el cajón, despliega el selector, afirma la página de
 * doce, busca una rendición concreta si la sucursal tiene alguna, recorre el estado vacío con su
 * limpieza y comprueba que el ancla sigue visible aunque no haya coincidencias.
 */

test('la caja busca en el modal de período y muestra el estado vacío con su limpieza', async ({ page, api }) => {
  const branch = await api.as(branchA);
  const windows = await settlementWindows(branch);
  const firstPage = windows.slice(0, 12);
  const pageText = windows.length === 0
    ? 'Sin rendiciones cerradas' : `Mostrando 1–${firstPage.length} de ${windows.length}`;
  const tokens = ['live', ...firstPage.map(window => String(window.closing_id))];

  await openDrawer(page);
  const trigger = page.locator('#cash-period');
  await expect(trigger).toHaveAttribute('data-period-token', 'live');
  await trigger.click();

  const dialog = page.getByRole('dialog', { name: 'Elegir período' });
  await expect(dialog).toBeVisible();
  const options = dialog.locator('[role="option"]');
  const search = dialog.getByLabel('Buscar período');
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await expect(dialog.getByRole('status')).toHaveText(pageText);
  await expect(options).toHaveCount(tokens.length);
  expect(await options.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-period-token'))))
    .toEqual(tokens);
  await expect(options.first()).toHaveAttribute('data-period-token', 'live');
  await expect(options.first()).toContainText('En curso · desde el último corte');
  await expect(options.first()).toContainText('Actual');
  if (windows.length > 12) {
    await expect(dialog.getByRole('button', { name: `Ver más rendiciones (quedan ${windows.length - 12})` }))
      .toBeVisible();
  }

  // Si la sucursal tiene una rendición cerrada, el buscador del servidor la encuentra por su número.
  if (windows.length > 0) {
    const first = windows[0];
    await search.fill(first.label);
    await expect(dialog.getByRole('status')).toHaveText(/^\d+ coincidencias de \d+$/);
    await expect(dialog.locator(`[role="option"][data-period-token="${String(first.closing_id)}"]`))
      .toBeVisible();
    // El ancla fija sigue arriba aunque la búsqueda esté activa.
    await expect(dialog.locator('[role="option"][data-period-token="live"]')).toBeVisible();
  }

  // Un término sin coincidencias: el estado vacío nombra el término, limpia y deja el ancla visible.
  await search.fill('en curso');
  await expect(dialog.getByRole('status')).toHaveText('Sin coincidencias para «en curso»');
  await expect(dialog).toContainText('No hay rendición que coincida con «en curso»');
  await expect(dialog.getByRole('button', { name: 'Limpiar búsqueda' })).toBeVisible();
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAttribute('data-period-token', 'live');

  await dialog.getByRole('button', { name: 'Limpiar búsqueda' }).click();
  await expect(search).toHaveValue('');
  await expect(dialog.getByRole('status')).toHaveText(pageText);
  await expect(options).toHaveCount(tokens.length);

  // Cerrar sin elegir no mueve la ventana en curso de la pantalla.
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toHaveAttribute('data-period-token', 'live');
  await expect(trigger).toBeFocused();
});
