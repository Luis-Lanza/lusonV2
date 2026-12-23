import {
  branchA, closePeriodPicker, expect, metricsAnswer, openMetrics, openPeriodPicker, periodsAnswer,
  periodToken, periodTrigger, stubBranchPeriods, test, type MetricsPeriod,
} from './harness';

/**
 * S3, S4, S5 · el selector de período de las métricas es el modal compartido con búsqueda y paginado
 * en servidor.
 *
 * `#/metricas` lee su lista de `GET /api/metrics/periods` —las seis claves del contrato, página fija de
 * doce— y ya no espera un padrón dentro de `GET /api/metrics`. La prueba abre el modal, afirma que las
 * anclas fijas quedan arriba y que el servidor busca por número y por fecha, y recorre el estado vacío
 * con su limpieza. El caso de 100+ rendiciones usa el mismo contrato con una lista controlada de 104
 * cierres: la página inicial, la búsqueda por número y por `dic 2026`, el botón de la página siguiente
 * y el estado vacío que nunca filtra las anclas.
 */

const closedPeriod = (id: number): MetricsPeriod => ({
  kind: 'settlement', closing_id: id,
  from: '2026-12-22T12:00:00Z', to: '2027-01-05T12:00:00Z',
  label: `Rendición #${id}`,
});

const currentAnchor: MetricsPeriod = {
  kind: 'current', closing_id: null, from: '2026-12-06T12:00:00Z', to: null,
  label: 'Desde el último corte',
};
const pendingAnchor: MetricsPeriod = {
  kind: 'pending', closing_id: null, from: null, to: null, label: 'Pendiente',
};
const allAnchor: MetricsPeriod = {
  kind: 'all', closing_id: null, from: null, to: null, label: 'Todo el historial',
};

test('las métricas leen el contrato de períodos y buscan por número y por fecha en el servidor',
  async ({ api }) => {
    const branch = await api.as(branchA);
    const page = await periodsAnswer(branch, { page: 1 });
    expect(page.page_size).toBe(12);
    expect(page.pinned.length).toBeGreaterThan(0);
    // La fecha se busca como subcadena literal del texto visible de la fila.
    const byDate = await periodsAnswer(branch, { search: 'dic 2026', page: 1 });
    expect(byDate.search).toBe('dic 2026');
    expect(byDate.page_size).toBe(12);
    if (page.periods.length > 0) {
      const first = page.periods[0];
      const byNumber = await periodsAnswer(branch, { search: `#${String(first.closing_id)}`, page: 1 });
      expect(byNumber.periods.map(entry => entry.closing_id)).toContain(first.closing_id);
    }
    // La respuesta de métricas ya no publica el padrón retirado (`periods`).
    await metricsAnswer(branch, 'all');
  });

test('las métricas abren el selector con anclas fijas y muestran el estado vacío con su limpieza',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const selector = await periodsAnswer(branch, { page: 1 });
    const anchors = selector.pinned
      .filter(period => period.kind !== 'pending' && period.kind !== 'settlement');
    const expected = [...anchors, ...selector.periods];
    const statusText = selector.total === 0
      ? 'Sin rendiciones cerradas'
      : `Mostrando 1–${selector.periods.length} de ${selector.total}`;

    await openMetrics(page);
    await expect(periodTrigger(page)).toBeVisible();
    const dialog = await openPeriodPicker(page);
    const options = dialog.locator('[role="option"]');
    const search = dialog.getByLabel('Buscar período');
    await expect(search).toBeVisible();
    await expect(search).toHaveAttribute('placeholder', 'Número o fecha — p. ej. 104 o dic 2026');
    await expect(dialog.getByRole('status')).toHaveText(statusText);
    await expect(options).toHaveCount(expected.length);
    expect(await options.evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('data-period-token'))))
      .toEqual(expected.map(periodToken));
    for (const anchor of anchors) {
      await expect(dialog.locator(`[role="option"][data-period-token="${periodToken(anchor)}"]`))
        .toBeVisible();
    }

    if (selector.periods.length > 0) {
      const first = selector.periods[0];
      const matched = await periodsAnswer(branch, { search: first.label, page: 1 });
      await search.fill(first.label);
      await expect(dialog.getByRole('status'))
        .toHaveText(`${matched.periods.length} coincidencias de ${matched.total}`);
      await expect(dialog.locator(`[role="option"][data-period-token="${periodToken(first)}"]`))
        .toBeVisible();
      for (const anchor of anchors) {
        await expect(dialog.locator(`[role="option"][data-period-token="${periodToken(anchor)}"]`))
          .toBeVisible();
      }
    }

    // Un término sin coincidencias: el estado vacío nombra el término, limpia y deja las anclas.
    const missing = `sin-coincidencia-${Date.now().toString(36)}`;
    await search.fill(missing);
    await expect(dialog.getByRole('status')).toHaveText(`Sin coincidencias para «${missing}»`);
    await expect(dialog).toContainText(`No hay rendición que coincida con «${missing}»`);
    await expect(dialog.getByRole('button', { name: 'Limpiar búsqueda' })).toBeVisible();
    await expect(options).toHaveCount(anchors.length);
    for (const anchor of anchors) {
      await expect(dialog.locator(`[role="option"][data-period-token="${periodToken(anchor)}"]`))
        .toBeVisible();
    }

    await dialog.getByRole('button', { name: 'Limpiar búsqueda' }).click();
    await expect(search).toHaveValue('');
    await expect(dialog.getByRole('status')).toHaveText(statusText);
    await expect(options).toHaveCount(expected.length);

    // Cerrar sin elegir conserva el período elegido por la pantalla.
    await closePeriodPicker(page);
    const chosen = await periodTrigger(page).getAttribute('data-period-token');
    expect(chosen).not.toBe('');
    if (chosen === null) throw new Error('el selector no publicó su token elegido');
    await expect(periodTrigger(page)).toHaveAttribute('data-period-token', chosen);
  });

test('las métricas recorren 104 rendiciones: página de 12, búsqueda por número y fecha, y Ver más',
  async ({ page }) => {
    const periods = Array.from({ length: 104 }, (_, index) => closedPeriod(104 - index));
    const stub = await stubBranchPeriods(page, {
      pinned: [currentAnchor, pendingAnchor, allAnchor], periods,
    });

    await openMetrics(page);
    await expect(periodTrigger(page)).toBeVisible();
    const dialog = await openPeriodPicker(page);
    const options = dialog.locator('[role="option"]');
    const search = dialog.getByLabel('Buscar período');
    const status = dialog.getByRole('status');
    // Solo las anclas fijas de Métricas: current y all; pending no se ofrece en esta pantalla.
    const anchors = ['current', 'all'];
    await expect(status).toHaveText('Mostrando 1–12 de 104');
    await expect(options).toHaveCount(anchors.length + 12);
    for (const token of anchors) {
      await expect(dialog.locator(`[role="option"][data-period-token="${token}"]`)).toBeVisible();
    }
    await expect(dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 92)' }))
      .toBeVisible();
    expect(stub.requests).toContainEqual({ search: '', page: 1 });

    // Búsqueda por número: una sola rendición, con las anclas fijas todavía arriba.
    await search.fill('104');
    await expect(status).toHaveText('1 coincidencias de 1');
    await expect(dialog.locator('[role="option"][data-period-token="104"]'))
      .toContainText('Rendición #104');
    await expect(options).toHaveCount(anchors.length + 1);
    for (const token of anchors) {
      await expect(dialog.locator(`[role="option"][data-period-token="${token}"]`)).toBeVisible();
    }
    expect(stub.requests).toContainEqual({ search: '104', page: 1 });

    // Búsqueda por fecha (`dic 2026`): coincide con el rango visible de la fila.
    await search.fill('dic 2026');
    await expect(status).toHaveText('12 coincidencias de 104');
    await expect(options).toHaveCount(anchors.length + 12);
    await expect(dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 92)' }))
      .toBeVisible();
    expect(stub.requests).toContainEqual({ search: 'dic 2026', page: 1 });

    // Sin búsqueda, la página siguiente acumula 12 más y la línea dice 1–24 de 104.
    await search.fill('');
    await expect(search).toHaveValue('');
    await expect(status).toHaveText('Mostrando 1–12 de 104');
    await dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 92)' }).click();
    await expect(status).toHaveText('Mostrando 1–24 de 104');
    await expect(options).toHaveCount(anchors.length + 24);
    await expect(dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 80)' }))
      .toBeVisible();
    expect(stub.requests).toContainEqual({ search: '', page: 2 });

    // Búsqueda sin coincidencias: las anclas fijas siguen visibles y Limpiar vuelve a la página 1.
    const missing = `sin-coincidencia-${Date.now().toString(36)}`;
    await search.fill(missing);
    await expect(status).toHaveText(`Sin coincidencias para «${missing}»`);
    await expect(dialog).toContainText(`No hay rendición que coincida con «${missing}»`);
    await expect(options).toHaveCount(anchors.length);
    for (const token of anchors) {
      await expect(dialog.locator(`[role="option"][data-period-token="${token}"]`)).toBeVisible();
    }
    await dialog.getByRole('button', { name: 'Limpiar búsqueda' }).click();
    await expect(search).toHaveValue('');
    await expect(status).toHaveText('Mostrando 1–12 de 104');
    await expect(options).toHaveCount(anchors.length + 12);
    await expect(dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 92)' }))
      .toBeVisible();
  });
