import {
  branchA, closePeriodPicker, expect, metricsAnswer, openMetrics, openPeriodPicker, periodToken,
  periodTrigger, test,
} from './harness';

/**
 * S4, S5 · el selector de período de las métricas es un modal con búsqueda.
 *
 * `#/metricas` reemplazó su `<select>` por el mismo modal `PeriodPicker` de la caja: la prueba lo abre,
 * escribe la etiqueta completa de un período publicado y comprueba que queda una sola opción con su
 * token; después busca un término inexistente, lee el estado vacío y limpia la búsqueda. Las opciones y
 * sus tokens son los que `GET /api/metrics` publica en ese momento, en su orden.
 */

test('las métricas buscan en el modal de período y muestran el estado vacío con su limpieza',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const answer = await metricsAnswer(branch, 'all');
    const periods = answer.periods;
    expect(periods.length).toBeGreaterThan(0);
    const first = periods[0];
    const firstToken = periodToken(first);

    await openMetrics(page);
    await expect(periodTrigger(page)).toBeVisible();
    const dialog = await openPeriodPicker(page);
    const options = dialog.locator('[role="option"]');
    const search = dialog.getByLabel('Buscar período');
    await expect(search).toBeVisible();
    await expect(options).toHaveCount(periods.length);
    expect(await options.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-period-token'))))
      .toEqual(periods.map(period => periodToken(period)));

    // La etiqueta completa de un período publicado: la búsqueda deja esa sola opción, con su token.
    await search.fill(first.label);
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveAttribute('data-period-token', firstToken);
    await expect(dialog.getByRole('status'))
      .toHaveText(`Mostrando 1 de ${periods.length} períodos · ↑↓ para mover, Enter para elegir`);

    // Un término sin coincidencias: el estado vacío nombra el término y ofrece limpiar la búsqueda.
    const missing = `sin-coincidencia-${Date.now().toString(36)}`;
    await search.fill(missing);
    await expect(options).toHaveCount(0);
    await expect(dialog.getByRole('status')).toHaveText(`Sin coincidencias para «${missing}»`);
    await expect(dialog).toContainText('Sin coincidencias');
    await expect(dialog).toContainText(`Sin períodos para «${missing}».`);

    await dialog.getByRole('button', { name: 'Limpiar búsqueda' }).click();
    await expect(search).toHaveValue('');
    await expect(options).toHaveCount(periods.length);
    await expect(dialog.getByRole('status')).toContainText(`Mostrando ${periods.length} de ${periods.length} períodos`);

    // Cerrar sin elegir conserva el período elegido por la pantalla.
    await closePeriodPicker(page);
    const chosen = await periodTrigger(page).getAttribute('data-period-token');
    expect(chosen).not.toBe('');
    if (chosen === null) throw new Error('el selector no publicó su token elegido');
    await expect(periodTrigger(page)).toHaveAttribute('data-period-token', chosen);
  });
