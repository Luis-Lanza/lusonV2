import type { Page } from '@playwright/test';
import {
  arrangeAuditBoard, auditCell, auditFilters, auditRow, boliviaDay, boliviaDayLabel, creationWindow,
  dispatchWindow, dispatchedFromFilter, dispatchedUntilFilter, expect, fromFilter, openAudit, readAudit,
  settledTotal, shownRows, shiftBoliviaDay, squash, test, untilFilter, warehouseRole,
  warehouseSessionState, watchAuditReads,
} from './harness';

// La sección es del Almacén (S1): su sesión abre la pantalla y pide el contrato.
test.use({ storageState: warehouseSessionState });

/** Las celdas de una columna de la tabla, por la etiqueta que cada celda publica (S4). */
async function columnCells(page: Page, label: string): Promise<string[]> {
  const rows = shownRows(page);
  const count = await rows.count();
  const cells: string[] = [];
  for (let index = 0; index < count; index += 1) {
    cells.push(squash(await auditCell(rows.nth(index), label).innerText()));
  }
  return cells;
}

/** El nombre de la ventana en la que se está afirmando: una prueba que falla dice cuál de las dos falló. */
function inWindow(name: string, detail: string): string {
  return `${name}: ${detail}`;
}

/**
 * S12, S7 · el rango de despacho estrecha la lista y lo que nunca salió queda afuera con un solo extremo puesto.
 *
 * Es la regla que ningún test de navegador probaba: `dispatched_at` es `NULL` en una transferencia que nunca
 * se despachó, y `NULL` no está adentro de ninguna ventana semiabierta, así que basta con que el operador
 * escriba UNO de los dos días del despacho para que esos renglones desaparezcan —no hacen falta los dos— y
 * vuelvan cuando el extremo se limpia. Sobre los renglones reales de la corrida: la aprobada sin despachar y
 * la rechazada se van, la despachada se queda, y el total y los renglones cambian juntos.
 *
 * La línea base es la ventana de creación de hoy y no la lista sin filtros: la base es una sola y las otras
 * suites mueven transferencias mientras esta corre, así que la ventana de creación aísla los renglones de la
 * corrida sin congelar ninguna cifra. Y deja afirmada, de paso, la mitad de S7 que importa acá: las dos
 * ventanas viajan en la misma lectura, así que la de despacho no reemplaza a la de creación.
 */
test('el rango de despacho estrecha la lista y lo que nunca salió sale con un solo extremo', async ({ page, api }) => {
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
    // ---- la línea base: la ventana de creación de hoy, sin ningún extremo del despacho ----------------
    await fromFilter(page).fill(today);
    await untilFilter(page).fill(today);
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    const baseline = await settledTotal(page);
    expect(baseline).not.toBeNull();
    const createdToday = await readAudit(warehouse, `?created_from=${today}&created_until=${today}`);
    expect(baseline).toBe(Number(createdToday.total_count));
    // Con la ventana de despacho abierta, los dos renglones sin instante de despacho figuran en la lista.
    for (const reference of [board.dispatched.reference, board.waiting.reference, board.rejected.reference]) {
      await expect(auditRow(page, reference), inWindow('sin rango de despacho', reference)).toBeVisible();
    }

    // ---- un solo extremo puesto: lo que nunca salió se va ---------------------------------------------
    await dispatchedFromFilter(page).fill(today);
    await expect(dispatchedFromFilter(page)).toHaveValue(today);
    // La lectura salió del navegador con el día de despacho y sin instante compuesto por la pantalla: la
    // ventana la compone el servidor (S12).
    await expect.poll(() => reads.reads().some(url => url.includes(`dispatched_from=${today}`))).toBe(true);
    const single = decodeURIComponent(reads.reads()
      .filter(url => url.includes(`dispatched_from=${today}`)).at(-1)!);
    expect(single).not.toMatch(/dispatched_(from|until)=\d{4}-\d{2}-\d{2}T/);
    // Y la ventana de creación sigue en la misma lectura: las dos son términos de un mismo filtro.
    expect(single).toContain(`created_from=${today}`);

    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    const halfOpen = await settledTotal(page);
    expect(halfOpen).not.toBeNull();
    // La aprobada sin despachar y la rechazada no tienen instante de despacho: están afuera de la ventana.
    await expect(auditRow(page, board.waiting.reference)).toHaveCount(0);
    await expect(auditRow(page, board.rejected.reference)).toHaveCount(0);
    // La despachada sí, y su despacho es de hoy.
    await expect(auditRow(page, board.dispatched.reference)).toBeVisible();
    // El total y los renglones cambiaron juntos.
    expect(halfOpen!).toBeLessThan(baseline!);
    expect(await shownRows(page).count()).toBe(Math.min(halfOpen!, 25));

    // ---- los dos extremos: la ventana queda del tamaño del día y coincide con el contrato -------------
    await dispatchedUntilFilter(page).fill(today);
    await expect(dispatchedUntilFilter(page)).toHaveValue(today);
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    const windowed = await settledTotal(page);
    expect(windowed).not.toBeNull();
    const both = await readAudit(warehouse,
      `?created_from=${today}&created_until=${today}&dispatched_from=${today}&dispatched_until=${today}`);
    expect(windowed).toBe(Number(both.total_count));
    expect(windowed!).toBeLessThan(baseline!);
    // Todo renglón que sobrevive está despachado, y despachado hoy: no quedó ninguno «Sin despacho».
    const dispatchedCells = await columnCells(page, 'Despachada');
    expect(dispatchedCells.length).toBeGreaterThan(0);
    for (const when of dispatchedCells) {
      expect(when).not.toContain('Sin despacho');
      expect(when).toContain(boliviaDayLabel(today));
    }

    // ---- limpiar el despacho: los renglones sin instante vuelven --------------------------------------
    await dispatchedFromFilter(page).fill('');
    await dispatchedUntilFilter(page).fill('');
    await expect(dispatchedFromFilter(page)).toHaveValue('');
    await expect(dispatchedUntilFilter(page)).toHaveValue('');
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    expect(await settledTotal(page)).toBe(baseline);
    await expect(auditRow(page, board.waiting.reference)).toBeVisible();
    await expect(auditRow(page, board.rejected.reference)).toBeVisible();
  } finally {
    reads.stop();
  }
});

/**
 * S7, S12 · las dos ventanas se cruzan y no se reemplazan: un renglón que satisface sólo una queda afuera.
 *
 * La misma transferencia despachada hoy se afirma en las tres posiciones que separan «se cruzan» de «una
 * reemplaza a la otra»: con la ventana de creación sola figura; con la de despacho puesta en el día de ayer
 * —y la de creación todavía en hoy— desaparece, porque satisface la creación y no el despacho; y con la
 * creación corrida a ayer y el despacho en hoy también desaparece, porque satisface el despacho y no la
 * creación. La contraprueba cierra el argumento: limpiando la creación y dejando el despacho puesto, el
 * renglón vuelve —no lo escondía el rango de despacho sino el cruce de los dos—.
 */
test('las dos ventanas se cruzan: un renglón que satisface sólo una de las dos queda afuera',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const board = await arrangeAuditBoard({
      branch: await api.as({ username: 'bot_sucursal_a', password: 'Bot.SucursalA.2026',
        locationId: 2, locationName: 'Sucursal A' }),
      other: await api.as({ username: 'bot_sucursal_b', password: 'Bot.SucursalB.2026',
        locationId: 3, locationName: 'Sucursal B' }),
      warehouse,
    });
    const today = boliviaDay(new Date());
    const yesterday = shiftBoliviaDay(today, -1);
    const reference = board.dispatched.reference;

    const settled = async (query: string): Promise<number> => {
      await expect.poll(async () => settledTotal(page)).not.toBeNull();
      return Number((await readAudit(warehouse, query)).total_count);
    };

    await openAudit(page);
    // ---- la creación sola: el renglón satisface la ventana de creación y figura ------------------------
    await fromFilter(page).fill(today);
    await untilFilter(page).fill(today);
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    await expect(auditRow(page, reference), inWindow('creación sola', reference)).toBeVisible();
    expect(await settledTotal(page))
      .toBe(await settled(`?created_from=${today}&created_until=${today}`));

    // ---- creación de hoy + despacho de ayer: satisface sólo la creación → afuera ----------------------
    await dispatchedFromFilter(page).fill(yesterday);
    await dispatchedUntilFilter(page).fill(yesterday);
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    await expect(auditRow(page, reference)).toHaveCount(0);
    expect(await settledTotal(page)).toBe(await settled(
      `?created_from=${today}&created_until=${today}&dispatched_from=${yesterday}&dispatched_until=${yesterday}`));

    // ---- creación de ayer + despacho de hoy: satisface sólo el despacho → afuera ----------------------
    await fromFilter(page).fill(yesterday);
    await untilFilter(page).fill(yesterday);
    await dispatchedFromFilter(page).fill(today);
    await dispatchedUntilFilter(page).fill(today);
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    await expect(auditRow(page, reference)).toHaveCount(0);
    expect(await settledTotal(page)).toBe(await settled(
      `?created_from=${yesterday}&created_until=${yesterday}&dispatched_from=${today}&dispatched_until=${today}`));

    // ---- la contraprueba: sin la creación, el mismo renglón vuelve con el despacho de hoy --------------
    await fromFilter(page).fill('');
    await untilFilter(page).fill('');
    await expect.poll(async () => settledTotal(page)).not.toBeNull();
    await expect(auditRow(page, reference),
      inWindow('despacho solo', reference)).toBeVisible();
    expect(await settledTotal(page)).toBe(await settled(
      `?dispatched_from=${today}&dispatched_until=${today}`));
  });

/**
 * S7, S12 · los dos pares de días se distinguen en el navegador y cada uno alimenta su propia ventana.
 *
 * Es la ambigüedad que este diseño evitó, afirmada como tal: el par de creación sigue siendo alcanzable por
 * sus propias etiquetas —«Desde» y «Hasta» resuelven una sola vez, al control de creación— y ninguno de esos
 * dos nombres aparece dentro del grupo del despacho, que nombra sus extremos «Inicial» y «Final». Cada grupo
 * tiene su propio nombre accesible, así que un control se puede atribuir a una ventana sin mirar etiquetas.
 * Y la mitad que no se ve en un nombre: lo que se escribe en cada par viaja como el parámetro de SU ventana,
 * en la misma lectura, sin instantes compuestos por la pantalla.
 */
test('los dos pares de días se distinguen y cada uno alimenta su propia ventana', async ({ page }) => {
  const today = boliviaDay(new Date());
  const reads = watchAuditReads(page);
  try {
    await openAudit(page);

    // Cada ventana es un grupo con su nombre, una sola vez cada uno.
    await expect(creationWindow(page)).toHaveCount(1);
    await expect(creationWindow(page)).toBeVisible();
    await expect(dispatchWindow(page)).toHaveCount(1);
    await expect(dispatchWindow(page)).toBeVisible();
    await expect(creationWindow(page)).toContainText('Fecha de creación');
    await expect(dispatchWindow(page)).toContainText('Fecha de despacho');

    // «Desde» y «Hasta» resuelven una sola vez y son los controles de la creación: ninguna de las dos
    // consultas quedó ambigua cuando el segundo par apareció.
    const from = auditFilters(page).getByLabel('Desde', { exact: true });
    const until = auditFilters(page).getByLabel('Hasta', { exact: true });
    await expect(from).toHaveCount(1);
    await expect(until).toHaveCount(1);
    await expect(from).toHaveAttribute('id', 'audit-from');
    await expect(until).toHaveAttribute('id', 'audit-until');
    await expect(creationWindow(page).getByLabel('Desde', { exact: true })).toHaveCount(1);
    // Dentro del grupo del despacho no hay ningún «Desde» ni ningún «Hasta»: el par nuevo no los tomó.
    await expect(dispatchWindow(page).getByLabel('Desde', { exact: true })).toHaveCount(0);
    await expect(dispatchWindow(page).getByLabel('Hasta', { exact: true })).toHaveCount(0);
    // Y al revés: «Inicial» y «Final» son del despacho y no de la creación.
    await expect(dispatchedFromFilter(page)).toHaveAttribute('id', 'audit-dispatched-from');
    await expect(dispatchedUntilFilter(page)).toHaveAttribute('id', 'audit-dispatched-until');
    await expect(creationWindow(page).getByLabel('Inicial', { exact: true })).toHaveCount(0);
    await expect(creationWindow(page).getByLabel('Final', { exact: true })).toHaveCount(0);

    // El par de creación viaja como `created_from`/`created_until` y no toca el despacho.
    await fromFilter(page).fill(today);
    await untilFilter(page).fill(today);
    await expect.poll(() => reads.reads().some(url =>
      url.includes(`created_from=${today}`) && url.includes(`created_until=${today}`))).toBe(true);
    const created = decodeURIComponent(reads.reads()
      .filter(url => url.includes(`created_from=${today}`)).at(-1)!);
    expect(created).not.toContain('dispatched_from=');
    expect(created).not.toContain('dispatched_until=');

    // El par de despacho viaja como `dispatched_from`/`dispatched_until` junto al de creación, en una
    // lectura: dos ventanas, un filtro.
    await dispatchedFromFilter(page).fill(today);
    await dispatchedUntilFilter(page).fill(today);
    await expect.poll(() => reads.reads().some(url =>
      url.includes(`dispatched_from=${today}`) && url.includes(`dispatched_until=${today}`))).toBe(true);
    const both = decodeURIComponent(reads.reads()
      .filter(url => url.includes(`dispatched_until=${today}`)).at(-1)!);
    expect(both).toContain(`created_from=${today}`);
    expect(both).toContain(`created_until=${today}`);
    expect(both).not.toMatch(/(created|dispatched)_(from|until)=\d{4}-\d{2}-\d{2}T/);
  } finally {
    reads.stop();
  }
});
