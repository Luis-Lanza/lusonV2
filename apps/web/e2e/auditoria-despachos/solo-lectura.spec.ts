import {
  arrangeAuditBoard, auditFilters, auditList, auditRoot, auditTitle, awaitAudit, buttonNames, cycleVerbs, expect,
  linkTargets, openAudit, readonlyText, shownRows, test, warehouseRole, warehouseSessionState,
} from './harness';

// La pantalla es del Almacén (S1): su sesión es la que la abre y la que la lee.
test.use({ storageState: warehouseSessionState });

/**
 * S1 · la auditoría no ofrece ningún acto del ciclo: no aprueba, no despacha, no recibe y no anula.
 *
 * Se afirma sobre el inventario real de controles de la sección, con la corrida ya armada para que la tabla
 * tenga renglones y sus controles estén dibujados: ningún botón lleva el nombre de un acto del ciclo, y el
 * único control de un renglón es el del acta. La prueba no prohíbe la palabra —la nota al pie nombra los
 * cuatro actos para decir que no los hace— sino el control: lo que se cuenta son los roles accesibles.
 *
 * La otra mitad, la que no se ve en un nombre, es el enlace: la sección publica exactamente un enlace por
 * renglón despachado, y todos apuntan a la ruta del acta. Ningún renglón ofrece una acción que cambie el
 * estado de una transferencia, porque el servidor tampoco publica una ruta que la acepte.
 */
test('la sección no ofrece ningún control del ciclo y su único enlace es el acta', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  // La corrida completa: los cinco renglones, uno de ellos despachado, para que la columna del acta tenga
  // sus dos formas dibujadas y un acto escondido tendría dónde aparecer.
  const board = await arrangeAuditBoard({
    branch: await api.as({ username: 'bot_sucursal_a', password: 'Bot.SucursalA.2026',
      locationId: 2, locationName: 'Sucursal A' }),
    other: await api.as({ username: 'bot_sucursal_b', password: 'Bot.SucursalB.2026',
      locationId: 3, locationName: 'Sucursal B' }),
    warehouse,
  });
  await openAudit(page);
  await expect(page.getByRole('row').filter({ hasText: board.dispatched.reference })).toBeVisible();

  // La pantalla lo dice una vez: es una lectura.
  await expect(auditRoot(page).locator('.audit-readonly')).toHaveText(readonlyText);

  // Los nombres accesibles de todos los botones de la sección, incluidos los de cada renglón.
  const names = await buttonNames(auditRoot(page));
  expect(names.length).toBeGreaterThan(0);
  for (const verb of cycleVerbs) {
    const offending = names.filter(name => name.toLowerCase().includes(verb.toLowerCase()));
    expect(offending, `la auditoría ofrece el acto «${verb}» en ${offending.join(', ')}`).toEqual([]);
  }

  // Tampoco por el nombre de la ruta: ningún botón de la sección es un formulario que envíe algo, y la
  // barra de filtros no tiene control de envío (el `submit` del formulario está neutralizado y no hay
  // botón de guardar los filtros).
  await expect(auditFilters(page).getByRole('button')).toHaveCount(1);
  await expect(auditFilters(page).getByRole('button')).toHaveAccessibleName('Limpiar filtros');

  // El único enlace de la sección es la descarga del acta, y ninguno apunta a una ruta que escriba.
  const targets = await linkTargets(auditRoot(page));
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) expect(target).toMatch(/^\/api\/transfers\/[1-9]\d*\/dispatch-act\.pdf$/);

  // Un renglón, visto de cerca: su celda del acta tiene el enlace o el botón deshabilitado, y nada más. Ni
  // un botón de aprobar, ni de despachar, ni de recibir, ni de anular.
  const dispatched = auditList(page).getByRole('row').filter({ hasText: board.dispatched.reference });
  await expect(dispatched.getByRole('link')).toHaveCount(1);
  await expect(dispatched.getByRole('button')).toHaveCount(0);
  const waiting = auditList(page).getByRole('row').filter({ hasText: board.waiting.reference });
  await expect(waiting.getByRole('link')).toHaveCount(0);
  await expect(waiting.getByRole('button')).toHaveCount(1);
  await expect(waiting.getByRole('button')).toBeDisabled();

  // Y en toda la tabla: ningún botón habilitado dentro de un renglón. Los únicos botones habilitados de la
  // pantalla son los de la barra de filtros, el paginador y el reintento de una lectura fallida.
  const rowButtons = await shownRows(page).getByRole('button').evaluateAll(nodes =>
    nodes.filter(node => !(node as HTMLButtonElement).disabled).length);
  expect(rowButtons).toBe(0);

  // Los filtros no son un acto sobre una transferencia: cambiar uno produce una lectura y nada más. La
  // prueba no puede ver el servidor desde acá, pero sí que la pantalla siga publicando la misma tabla.
  await awaitAudit(page);
  await expect(auditList(page)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: auditTitle })).toBeVisible();
});
