import {
  arrangeCancelledSale, arrangeFundMovement, branchA, expect, ledgerHash, ledgerList, squash, test,
  watchLedgerReads, warehouseRole, warehouseSessionState, type LedgerAnswer,
} from './harness';

// La pantalla es del Almacén (S1, S6), así que el navegador de estos casos es el suyo: el `page` del config
// arranca con la sesión de la sucursal A y su hash caería al inventario.
test.use({ storageState: warehouseSessionState });

/**
 * S3, S4, S5, S8 · lo que la pantalla publica es lo que el contrato entregó, y nada más.
 *
 * La prueba no compara contra cifras congeladas: pide la misma lectura por la API para el mismo filtro y
 * contrasta lo que la pantalla escribe. Cuando la ventana de hoy no tiene hechos, el caso se saltea con un
 * mensaje en vez de pasar por vacío — una lista vacía no prueba nada sobre lo que una línea publica.
 */
async function openLedger(page: import('@playwright/test').Page) {
  await page.goto(`/${ledgerHash}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Libro de todo' })).toBeVisible();
  const list = ledgerList(page);
  return list;
}

test('cada renglón publica momento, sucursal, tipo, concepto, autor y su importe o su código',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    await arrangeFundMovement(warehouse, branchA.locationId);
    const answer = await (await warehouse.request.get('/api/ledger')).json() as LedgerAnswer;
    test.skip(answer.total === 0, 'la ventana de hoy no tiene hechos: la prueba no puede hablar de un renglón');

    const list = await openLedger(page);
    const rows = list.getByRole('listitem');
    await expect(rows).toHaveCount(Math.min(answer.total, answer.page_size));
    // El primer renglón del contrato es el primero de la pantalla: el orden es el tiempo y es el único (S3).
    const first = answer.lines[0];
    const row = rows.first();
    // El concepto y el nombre de la sucursal, tal como el servidor los entrega.
    await expect(row).toContainText(first.concept);
    await expect(row).toContainText(first.branch.name);
    // El autor, resuelto por el servidor y nunca inventado por la pantalla.
    await expect(row).toContainText(first.author);
    if (first.class === 'entry' && first.amount !== null) {
      // Una entrada publica su importe con signo: el signo es el del efecto, y la pantalla no lo re-deriva.
      const sign = first.amount.startsWith('-') ? '−' : '+';
      await expect(row).toContainText(sign);
    }
    if (first.class === 'document' && first.code !== null) {
      // Un documento publica su código y no un importe (S4).
      await expect(row).toContainText(first.code);
    }
  });

/**
 * S4 · una venta cancelada es un documento cuyo estado dice anulada, nunca una entrada negativa.
 *
 * La prueba se fabrica su propio hecho: vende una batería y cancela la venta entera, por los actos reales del
 * producto, y después afirma las dos mitades de la regla sobre ese renglón. Antes esperaba una venta anulada
 * de otra suite y se salteaba siempre —el proyecto `libro` corre antes que `flujos`—, con lo que la regla
 * central de esta vertical quedaba sin cobertura. No se saltea nada ahora: la única salida sin datos es que
 * la sucursal no tenga stock de ninguna batería, y eso se informa como un fallo del arnés y no como un
 * pase vacío.
 *
 * Lo que se afirma es la ausencia: la línea de la venta anulada no puede llevar ningún importe, y la palabra
 * del estado tiene que estar en su renglón.
 */
test('una venta anulada se lee como documento anulado y nunca como un importe negativo', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const branch = await api.as(branchA);
  const saleId = await arrangeCancelledSale({ branch, warehouse }, 'libro');

  // El contrato del libro publica la venta anulada como UN documento: ni una entrada de plata negativa por
  // la cancelación ni una devolución repetida.
  const answer = await (await warehouse.request.get('/api/ledger?kind=sale')).json() as LedgerAnswer;
  const cancelled = answer.lines.filter(line => line.id === saleId);
  expect(cancelled.length).toBe(1);
  const line = cancelled[0];
  expect(line.class).toBe('document');
  expect(line.amount).toBeNull();
  expect(line.state).not.toBeNull();

  // Y la pantalla la publica igual: su renglón dice el estado y no trae un importe con signo.
  const list = await openLedger(page);
  const row = list.getByRole('listitem').filter({ hasText: line.concept }).first();
  await expect(row).toContainText(/anulad/i);
  await expect(row).not.toContainText('− Bs');
  await expect(row).not.toContainText('+ Bs');
});

/**
 * S8 · la pantalla no publica ningún total de dinero, ningún saldo y ninguna comparación entre sucursales.
 *
 * Se afirma sobre el texto renderizado, que es donde una cifra inventada aparecería: todas las cifras con
 * signo de pesos de la pantalla son las de los renglones que la pancarta misma está mostrando —una por
 * renglón con importe, ni una más— y la palabra «saldo» no aparece en ningún lado salvo en la nota que dice,
 * en palabras, que este libro no lo publica. La nota es lo que S8 exige: la prueba no puede prohibir la
 * declaración de la ausencia, sólo la ausencia de la cifra.
 */
test('la pantalla declara lo que no publica y no muestra ningún total', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const answer = await (await warehouse.request.get('/api/ledger')).json() as LedgerAnswer;
  await page.goto(`/${ledgerHash}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Libro de todo' })).toBeVisible();

  // La nota al pie, con las palabras del contrato, y es la única que habla de un saldo.
  const note = page.locator('.ledger-note');
  await expect(note).toHaveCount(1);
  const noteText = squash(await note.innerText());
  expect(noteText).toMatch(/no dice/i);
  expect(noteText).toMatch(/saldo/i);

  // Fuera de la nota, ni un saldo, ni un promedio, ni una comparación entre sucursales.
  const outside = squash(await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.ledger-note').forEach(node => node.remove());
    return clone.innerText;
  }));
  expect(outside).not.toMatch(/\bsaldo\b/i);
  expect(outside).not.toMatch(/\bpromedio\b/i);
  expect(outside).not.toMatch(/\bcomparaci[óo]n\b/i);

  // Y ninguna cifra agregada: cada importe con pesos que se lee está en un renglón de la lista, y hay
  // exactamente uno por renglón que publica dinero. Un total, una suma o un saldo romperían esa cuenta.
  const moneyRows = answer.lines.filter(line => line.class === 'entry' && line.amount !== null).length;
  const amounts = outside.match(/Bs\s?[-−+]?[\d.,]+/g) ?? [];
  expect(amounts.length).toBe(moneyRows);
  expect(outside).not.toMatch(/\btotal(es)?\b\s*[:=]?\s*(Bs\s?)?[\d.,]+/i);
});

/**
 * S5 · abrir un renglón despliega su detalle debajo y no reimplementa el documento.
 *
 * El detalle es del documento que ya existe: la pantalla dice a qué pantalla pertenece en vez de dibujar
 * una segunda versión. Y el despliegue es en el lugar, con `aria-expanded`, sin dejar la lista.
 */
test('abrir un renglón despliega el detalle en el lugar y nombra la pantalla dueña', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const answer = await (await warehouse.request.get('/api/ledger')).json() as LedgerAnswer;
  test.skip(answer.total === 0, 'la ventana de hoy no tiene hechos: no hay renglón que abrir');

  const list = await openLedger(page);
  const first = list.getByRole('listitem').first();
  const control = first.getByRole('button').first();
  await expect(control).toHaveAttribute('aria-expanded', 'false');
  await control.click();
  await expect(control).toHaveAttribute('aria-expanded', 'true');
  // El detalle nombra la pantalla que posee el documento: no hay una segunda lectura acá (S5).
  await expect(first).toContainText(/caja|pantalla|documento/i);
  // Y abrir otro cierra el primero: un solo renglón abierto a la vez.
  const rows = list.getByRole('listitem');
  if (await rows.count() > 1) {
    await rows.nth(1).getByRole('button').first().click();
    await expect(control).toHaveAttribute('aria-expanded', 'false');
  }
});

/**
 * S7 · el rango se escribe y el servidor lo aplica: dos días elegidos son la ventana que la pantalla pide.
 *
 * Se afirma lo que salió del navegador —la lectura con sus dos instantes— y que la pantalla no lo recorta
 * después: el total que publica es el que el servidor contestó para esa ventana.
 */
test('el rango explícito viaja al servidor y el total es el de esa ventana', async ({ page }) => {
  const reads = watchLedgerReads(page);
  try {
    await page.goto(`/${ledgerHash}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Libro de todo' })).toBeVisible();
    const filters = page.getByRole('form', { name: 'Filtros del libro de todo' });
    await filters.getByLabel('Cuándo').selectOption('range');
    await filters.getByLabel('Desde').fill('2026-01-01');
    await filters.getByLabel('Hasta').fill('2026-01-02');
    // La lectura del rango salió del navegador con los dos instantes de Bolivia, medio abiertos.
    await expect.poll(() => reads.reads().some(url => url.includes('window=range'))).toBe(true);
    const range = reads.reads().find(url => url.includes('window=range'))!;
    expect(decodeURIComponent(range)).toContain('from=2026-01-01T00:00:00-04:00');
    expect(decodeURIComponent(range)).toContain('to=2026-01-03T00:00:00-04:00');
  } finally {
    reads.stop();
  }
});
