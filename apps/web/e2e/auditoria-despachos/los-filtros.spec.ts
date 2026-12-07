import {
  arrangeAuditBoard, auditCell, boliviaDay, boliviaDayLabel, destinationFilter, expect, fromFilter, openAudit,
  originFilter, readAudit, resetFilters, settledTotal, shiftBoliviaDay, shownRows, shownTotal, squash,
  statusFilter, test, untilFilter, warehouseRole, warehouseSessionState, watchAuditReads,
} from './harness';

// La sección es del Almacén (S1): su sesión abre la pantalla y pide el contrato.
test.use({ storageState: warehouseSessionState });

/** Las celdas de una columna de la tabla, por la etiqueta que cada celda publica (S4). */
async function columnCells(page: import('@playwright/test').Page, label: string): Promise<string[]> {
  const rows = shownRows(page);
  const count = await rows.count();
  const cells: string[] = [];
  for (let index = 0; index < count; index += 1) {
    cells.push(squash(await auditCell(rows.nth(index), label).innerText()));
  }
  return cells;
}

/**
 * S6, S2 · el estado y las dos sucursales estrechan la lista, y el renglón de la otra mitad sale.
 *
 * La pantalla no filtra de este lado: cada selector produce otra lectura. Lo que se prueba es la regla
 * visible —después de filtrar por estado, todos los renglones que quedan dicen ese estado; después de
 * filtrar por una sucursal, todos los renglones que quedan la tienen de origen o de destino— y que el
 * renglón que la corrida armó para el caso contrario desapareció de la tabla. El total que la pantalla
 * publica se contrasta con el del contrato para el mismo filtro, nunca con un número congelado.
 */
test('el estado y las dos sucursales estrechan la lista y el renglón ajeno sale al filtrar',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    // La corrida arma sus cinco renglones con los actos de siempre: la ajena, las tres del acta y el envío
    // directo a la otra sucursal, que es el único renglón con ese destino.
    const board = await arrangeAuditBoard({
      branch: await api.as({ username: 'bot_sucursal_a', password: 'Bot.SucursalA.2026',
        locationId: 2, locationName: 'Sucursal A' }),
      other: await api.as({ username: 'bot_sucursal_b', password: 'Bot.SucursalB.2026',
        locationId: 3, locationName: 'Sucursal B' }),
      warehouse,
    });

    await openAudit(page);
    const unfiltered = await shownTotal(page);
    expect(unfiltered).not.toBeNull();
    // Los renglones con los que se prueba cada mitad están en la lista sin filtros.
    for (const reference of [board.foreign.reference, board.waiting.reference, board.arrival.reference]) {
      await expect(page.getByRole('row').filter({ hasText: reference })).toBeVisible();
    }

    // ---- el estado ------------------------------------------------------------------------------
    await statusFilter(page).selectOption('approved');
    await expect(statusFilter(page)).toHaveValue('approved');
    // La lectura del estado salió del navegador: el filtro no lo aplicó la tabla.
    await expect.poll(async () => (await columnCells(page, 'Estado')).length).toBeGreaterThan(0);
    const states = await columnCells(page, 'Estado');
    for (const state of states) expect(state).toBe('Aprobada');
    await expect(page.getByRole('row').filter({ hasText: board.waiting.reference })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: board.foreign.reference })).toHaveCount(0);
    expect(await shownTotal(page))
      .toBe(Number((await readAudit(warehouse, '?status=approved')).total_count));

    // ---- la sucursal de origen ------------------------------------------------------------------
    // La ajena sale de la otra sucursal y la solicitud de la corrida sale del Almacén: filtrar por la otra
    // sucursal deja la ajena y saca la propia.
    await statusFilter(page).selectOption('all');
    await expect(statusFilter(page)).toHaveValue('all');
    const departing = board.foreign.origin_location_name;
    await originFilter(page).selectOption({ label: departing });
    await expect(originFilter(page)).toHaveValue(String(board.foreign.origin_location_id));
    await expect.poll(async () => (await columnCells(page, 'Origen')).length).toBeGreaterThan(0);
    for (const origin of await columnCells(page, 'Origen')) expect(origin).toBe(departing);
    await expect(page.getByRole('row').filter({ hasText: board.foreign.reference })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: board.waiting.reference })).toHaveCount(0);
    expect(await shownTotal(page)).toBe(Number((await readAudit(warehouse,
      `?origin=${board.foreign.origin_location_id}`)).total_count));

    // ---- la sucursal de destino -----------------------------------------------------------------
    // El sentido inverso: el envío directo de la corrida llega a la otra sucursal y la ajena llega a la
    // propia, así que filtrar por el destino del envío lo deja a él y saca a la ajena.
    await resetFilters(page).click();
    await expect(statusFilter(page)).toHaveValue('all');
    await expect(originFilter(page)).toHaveValue('all');
    await expect.poll(async () => (await columnCells(page, 'Destino')).length).toBeGreaterThan(0);
    const arrival = board.arrival.destination_location_name;
    await destinationFilter(page).selectOption({ label: arrival });
    await expect(destinationFilter(page)).toHaveValue(String(board.arrival.destination_location_id));
    await expect.poll(async () => (await columnCells(page, 'Destino')).length).toBeGreaterThan(0);
    for (const destination of await columnCells(page, 'Destino')) expect(destination).toBe(arrival);
    await expect(page.getByRole('row').filter({ hasText: board.arrival.reference })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: board.foreign.reference })).toHaveCount(0);
    expect(await shownTotal(page)).toBe(Number((await readAudit(warehouse,
      `?destination=${board.arrival.destination_location_id}`)).total_count));

    // ---- limpiar ---------------------------------------------------------------------------------
    // El botón de limpiar devuelve la lista sin filtros: los renglones vuelven y el total es el de antes.
    await resetFilters(page).click();
    await expect(statusFilter(page)).toHaveValue('all');
    await expect(originFilter(page)).toHaveValue('all');
    await expect(destinationFilter(page)).toHaveValue('all');
    await expect(fromFilter(page)).toHaveValue('');
    await expect(untilFilter(page)).toHaveValue('');
    await expect(page.getByRole('row').filter({ hasText: board.foreign.reference })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: board.waiting.reference })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: board.arrival.reference })).toBeVisible();
    expect(await shownTotal(page)).toBe(unfiltered);
  });

/**
 * S7 · el rango filtra la fecha de creación: el día elegido entra y el día de al lado queda afuera.
 *
 * La corrida crea sus transferencias en el instante en que corre, así que su fecha de creación es hoy en el
 * calendario boliviano. Lo que se afirma es la regla del día entero: con el día de hoy elegido, todos los
 * renglones que la pantalla publica —los de la corrida y los que la base ya tenía— imprimen la fecha de hoy
 * en su columna «Creada», y con el día de ayer ninguno de la corrida aparece. El borde del día se prueba así:
 * el instante exacto de creación no lo elige la prueba —`created_at` es el reloj del servidor—, pero el día
 * entero de Bolivia entra sin importar la hora, que es justo lo que un rango compuesto en UTC no haría.
 */
test('el rango de fechas se aplica al día de creación y no a un instante', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const board = await arrangeAuditBoard({
    branch: await api.as({ username: 'bot_sucursal_a', password: 'Bot.SucursalA.2026',
      locationId: 2, locationName: 'Sucursal A' }),
    other: await api.as({ username: 'bot_sucursal_b', password: 'Bot.SucursalB.2026',
      locationId: 3, locationName: 'Sucursal B' }),
    warehouse,
  });
  const today = boliviaDay(new Date());

  const reads = watchAuditReads(page);
  try {
    await openAudit(page);
    await fromFilter(page).fill(today);
    await untilFilter(page).fill(today);
    // La lectura salió del navegador con los dos días del calendario y no con instantes compuestos por la
    // pantalla: la ventana la compone el servidor (S7).
    await expect.poll(() => reads.reads().some(url =>
      url.includes(`created_from=${today}`) && url.includes(`created_until=${today}`))).toBe(true);
    const range = decodeURIComponent(reads.reads().find(url => url.includes(`created_from=${today}`))!);
    expect(range).not.toMatch(/created_(from|until)=\d{4}-\d{2}-\d{2}T/);
    await expect.poll(async () => (await columnCells(page, 'Creada')).length).toBeGreaterThan(0);

    // El renglón de la corrida, creado hoy, entra en el día de hoy, y todo lo que la pantalla publica para
    // ese día es de ese día: ningún renglón de otro día se coló en la ventana.
    await expect(page.getByRole('row').filter({ hasText: board.waiting.reference })).toBeVisible();
    for (const when of await columnCells(page, 'Creada')) {
      expect(when).toContain(boliviaDayLabel(today));
    }
    expect(await shownTotal(page)).toBe(Number((await readAudit(warehouse,
      `?created_from=${today}&created_until=${today}`)).total_count));

    // El día de ayer no la trae: el día corrido uno atrás deja afuera los cinco renglones de la corrida.
    const yesterday = shiftBoliviaDay(today, -1);
    await fromFilter(page).fill(yesterday);
    await untilFilter(page).fill(yesterday);
    // La lectura del día vecino terminó: la pantalla publica su aviso de lista vacía o su tabla, y nunca el
    // estado en vuelo, antes de afirmar qué renglones quedan.
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    for (const reference of [board.foreign.reference, board.dispatched.reference, board.waiting.reference,
      board.rejected.reference, board.arrival.reference]) {
      await expect(page.getByRole('row').filter({ hasText: reference })).toHaveCount(0);
    }
    for (const when of await columnCells(page, 'Creada')) {
      expect(when).toContain(boliviaDayLabel(yesterday));
    }
    expect(await settledTotal(page)).toBe(Number((await readAudit(warehouse,
      `?created_from=${yesterday}&created_until=${yesterday}`)).total_count));

    // Y el rango se limpia como los otros tres: el botón devuelve la lista sin filtros y el renglón vuelve.
    await resetFilters(page).click();
    await expect(fromFilter(page)).toHaveValue('');
    await expect(untilFilter(page)).toHaveValue('');
    await expect(page.getByRole('row').filter({ hasText: board.waiting.reference })).toBeVisible();
  } finally {
    reads.stop();
  }
});
