import {
  branchA, expect, openDrawer, settlementWindows, test,
} from './harness';

/**
 * S4, S5 · el selector de período de la caja es un modal con búsqueda.
 *
 * `#/caja` cambió su `<select>` por el modal compartido `PeriodPicker`: la prueba abre el cajón,
 * despliega el selector, escribe un término que deja una sola ventana, luego uno sin coincidencias y
 * limpia la búsqueda. El total que afirma es el que el contrato publica en ese momento —la ventana en
 * curso más las rendiciones cerradas—, nunca un número supuesto.
 */

test('la caja busca en el modal de período y muestra el estado vacío con su limpieza', async ({ page, api }) => {
  const branch = await api.as(branchA);
  const windows = await settlementWindows(branch);
  const total = 1 + windows.length;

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
  await expect(options).toHaveCount(total);
  await expect(options.first()).toHaveAttribute('data-period-token', 'live');

  // El término de la ventana en curso: la lista se angosta a una sola opción del contrato.
  await search.fill('en curso');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAttribute('data-period-token', 'live');
  await expect(dialog.getByRole('status'))
    .toHaveText(`Mostrando 1 de ${total} períodos · ↑↓ para mover, Enter para elegir`);

  // Un término sin coincidencias: el estado vacío nombra el término y ofrece limpiar la búsqueda.
  const missing = `sin-coincidencia-${Date.now().toString(36)}`;
  await search.fill(missing);
  await expect(options).toHaveCount(0);
  await expect(dialog.getByRole('status')).toHaveText(`Sin coincidencias para «${missing}»`);
  await expect(dialog).toContainText('Sin coincidencias');
  await expect(dialog).toContainText(`Sin períodos para «${missing}».`);

  await dialog.getByRole('button', { name: 'Limpiar búsqueda' }).click();
  await expect(search).toHaveValue('');
  await expect(options).toHaveCount(total);
  await expect(dialog.getByRole('status')).toContainText(`Mostrando ${total} de ${total} períodos`);

  // Cerrar sin elegir no mueve la ventana en curso de la pantalla.
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toHaveAttribute('data-period-token', 'live');
  await expect(trigger).toBeFocused();
});
