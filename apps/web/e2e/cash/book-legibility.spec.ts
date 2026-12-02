import {
  arrangeAporte, bookOfPeriod, branchA, centsOf, drawerForm, expect, motiveList, openDrawer, readBook,
  recordGasto, signedText, test, uniqueNote, wireMoney,
} from './harness';

/**
 * S8 · el libro del cajón se lee completo en el ancho del mostrador.
 *
 * Un monto de dinero recortado es el peor recorte posible: el libro existe para que alguien lo audite, y
 * `− Bs 96.000,0` no es un número que se pueda sumar. La pantalla del cajón pone el libro al lado de la
 * columna que escribe el movimiento, así que a 1440px la tabla vive en unos 700px y su contenido —el
 * momento, el tipo, el motivo con su nota, el autor, el monto y la acción— no entra en una línea: lo que
 * no entra tiene que envolverse, nunca empujar el monto fuera de la caja visible.
 *
 * La prueba hace el acto como el operador (registra un gasto con una nota larga, que es el contenido más
 * ancho que una fila lleva), abre el cajón y mide la caja de la tabla en el navegador: el libro entero
 * entra en su contenedor, cada monto —el de cada fila y el neto del pie— está adentro de la parte visible,
 * y la columna del monto tiene el ancho del mayor número que esta aplicación produce
 * (`− Bs 9.999.999.999,99`, el techo de `numeric(12,2)`), así que el número más grande tampoco se recorta.
 */

/** El mayor monto que el contrato puede publicar, con el signo con el que una salida lo escribe. */
const largestMoney = '\u2212 Bs 9.999.999.999,99';

test('el libro del cajón muestra cada monto completo a 1440px', async ({ page, api }) => {
  const branch = await api.as(branchA);
  const motives = await motiveList(branch);
  const motive = motives.find(candidate => candidate.label === 'Limpieza') ?? motives[0];
  if (motive === undefined) throw new Error('la lista de motivos no ofrece ninguna opción para un gasto');

  // El cajón tiene que tener el dinero que la fila gasta, y este arreglo deja el saldo del período más alto
  // de lo que la prueba gasta: el libro de la ventana es la suma de sus movimientos, y ninguna otra suite
  // del pedido depende del saldo que esta deja atrás (S4, S13).
  await arrangeAporte(branch, {
    amount: { cents: 90_000, wire: wireMoney(90_000), typed: '900,00' },
    reason: uniqueNote('Fondo para medir el libro del cajón'),
  });

  // El operador entra a su cajón.
  await openDrawer(page);

  // El movimiento más ancho que una fila real lleva: un gasto con su motivo y una nota larga.
  const recorded = await recordGasto(page, {
    amount: { cents: 1_000, wire: wireMoney(1_000), typed: '10,00' },
    note: uniqueNote('Detergente, escobas y trapos para el aseo del mostrador'),
    motive,
  });
  await expect(recorded.row.locator('td.cash-amount')).toBeVisible();

  // Lo que el contrato dice del libro, para contrastar cada monto con el que la pantalla imprime.
  const book = await readBook(branch);
  const ledger = bookOfPeriod(page);
  await expect(ledger.locator('tbody tr[data-movement-id]').first()).toBeVisible();

  // La medición, en el navegador y sobre la pantalla real: la caja visible del libro, el ancho de la tabla
  // y la geometría de cada celda de dinero, más el ancho que el mayor monto del contrato ocupa con la
  // tipografía de la celda.
  const geometry = await ledger.locator('table.cash-table').evaluate((table, largest) => {
    const element = table as HTMLTableElement;
    const wrap = element.closest('.cash-table-wrap') as HTMLElement;
    const wrapBox = wrap.getBoundingClientRect();
    const visible = {
      left: wrapBox.left + wrap.clientLeft,
      right: wrapBox.left + wrap.clientLeft + wrap.clientWidth,
    };
    const moneyCells = [...element.querySelectorAll<HTMLElement>('td.cash-amount')];
    const money = moneyCells.map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const text = range.getBoundingClientRect();
      return {
        text: (cell.textContent ?? '').trim(),
        textLeft: text.left,
        textRight: text.right,
        cellWidth: cell.getBoundingClientRect().width,
        contentWidth: cell.clientWidth,
      };
    });
    // El mayor monto del contrato, medido con la tipografía de la propia celda del libro: la comparación
    // es contra el número que el ancho de la columna tiene que admitir, no contra el que la corrida tenga.
    const sample = document.createElement('span');
    sample.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
    const first = moneyCells[0];
    first.appendChild(sample);
    sample.textContent = largest;
    const largestWidth = sample.getBoundingClientRect().width;
    sample.remove();
    return {
      visible,
      wrapClient: wrap.clientWidth,
      tableWidth: element.getBoundingClientRect().width,
      scrollWidth: wrap.scrollWidth,
      largestWidth,
      money,
      gross: [...element.querySelectorAll<HTMLElement>('tfoot td.cash-amount')].map(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return { text: (cell.textContent ?? '').trim(), textRight: range.getBoundingClientRect().right };
      }),
    };
  }, largestMoney);

  // El libro entero entra en su caja: nada del libro queda escondido a la derecha.
  expect(geometry.scrollWidth).toBe(geometry.wrapClient);
  expect(Math.round(geometry.tableWidth)).toBe(geometry.wrapClient);

  // Y cada monto, el de cada fila y el del pie, está adentro de la parte visible, completo.
  expect(geometry.money.length).toBeGreaterThan(0);
  for (const cell of geometry.money) {
    expect(cell.textRight).toBeLessThanOrEqual(geometry.visible.right + 0.5);
    expect(cell.textLeft).toBeGreaterThanOrEqual(geometry.visible.left - 0.5);
  }
  for (const gross of geometry.gross) {
    expect(gross.textRight).toBeLessThanOrEqual(geometry.visible.right + 0.5);
  }
  // La columna del monto admite el mayor número del contrato: el techo del sistema cabe adentro.
  expect(geometry.money[0].contentWidth).toBeGreaterThanOrEqual(geometry.largestWidth);

  // Y lo que la pantalla imprime es el número del contrato, no un recorte: la fila nueva y el neto del pie.
  const persisted = book.movements.find(movement => movement.id === recorded.id);
  if (persisted === undefined) {
    throw new Error(`el libro del contrato no publica el movimiento #${recorded.id} que la pantalla escribió`);
  }
  await expect(recorded.row.locator('td.cash-amount')).toHaveText(signedText(centsOf(persisted.effective)));
  await expect(ledger.locator('tfoot td.cash-total'))
    .toHaveText(signedText(centsOf(book.effective)));
  // El número completo, con sus dos decimales, es lo que la celda escribe.
  expect(geometry.money.map(cell => cell.text)).toContain(signedText(centsOf(persisted.effective)));

  // El formulario sigue estado ahí: la medición no cambió lo que la pantalla hace.
  await expect(drawerForm(page).getByLabel('Monto en bolivianos')).toBeVisible();
});

/**
 * S8 · el autor de la fila es un nombre, y un nombre se lee de una pieza.
 *
 * El libro existe para auditar, así que el autor de cada movimiento es la cuenta que lo firmó: imprimir
 * «bot_sucur» arriba de «sal_a» es imprimir un nombre que nadie escribió. La columna del autor recibe lo
 * que las otras cinco le dejan, y a 1440px eso eran 74px: el largo de la celda tiene que ser el del
 * nombre, no el del resto de la mitad.
 *
 * Pero un piso que no consulta cuánto mide el libro cambia un defecto por otro: empuja la última columna
 * detrás de un scroll horizontal en las ventanas donde el libro entraba justo antes. Esta prueba mide las
 * dos cosas juntas —el nombre entero y el libro adentro de su caja— en el ancho del mostrador y en los dos
 * anchos en que la caja del libro deja de tener holgura.
 */

/** La pantalla de una fila: en cuántos renglones el navegador dibujó el contenido de la celda. */
async function linesOf(cell: import('@playwright/test').Locator): Promise<number> {
  return cell.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set(Array.from(range.getClientRects()).map(rect => Math.round(rect.top))).size;
  });
}

/** El ancho de la caja del libro y el de la tabla que tiene adentro. */
async function bookBox(page: import('@playwright/test').Page): Promise<{ client: number; scroll: number }> {
  return bookOfPeriod(page).locator('.cash-table-wrap').evaluate(wrap => ({
    client: (wrap as HTMLElement).clientWidth,
    scroll: (wrap as HTMLElement).scrollWidth,
  }));
}

test('el autor de una fila se lee de una pieza y el libro no se sale de su caja', async ({ page, api }) => {
  const branch = await api.as(branchA);
  const motives = await motiveList(branch);
  const motive = motives.find(candidate => candidate.label === 'Limpieza') ?? motives[0];
  if (motive === undefined) throw new Error('la lista de motivos no ofrece ninguna opción para un gasto');

  await arrangeAporte(branch, {
    amount: { cents: 90_000, wire: wireMoney(90_000), typed: '900,00' },
    reason: uniqueNote('Fondo para medir el autor del libro'),
  });
  await openDrawer(page);
  const recorded = await recordGasto(page, {
    amount: { cents: 1_000, wire: wireMoney(1_000), typed: '10,00' },
    note: uniqueNote('Detergente para medir el autor del libro'),
    motive,
  });
  await expect(recorded.row.locator('td.cash-amount')).toBeVisible();

  // El ancho del mostrador, dicho explícitamente y no heredado del viewport del proyecto: el nombre del
  // contrato, en un solo renglón.
  await page.setViewportSize({ width: 1440, height: 960 });
  await expect(recorded.row.locator('td.cash-author')).toHaveText(branchA.username);
  expect(await linesOf(recorded.row.locator('td.cash-author')), 'el autor a 1440px').toBe(1);

  // Dos familias de ancho, y las dos importan. Donde el libro tiene lugar para el nombre —el mostrador, y
  // la laptop común de 1366, que mide doce píxeles más que el umbral— el autor se lee de una pieza. Donde
  // la caja apenas alcanza para la tabla —1280 y 900, los dos anchos donde el libro entraba justo antes de
  // este cambio— el piso no se pide, la celda envuelve como siempre, y lo que se exige es que nada quede
  // escondido detrás de un scroll.
  for (const width of [1440, 1366]) {
    await page.setViewportSize({ width, height: 960 });
    expect(await linesOf(recorded.row.locator('td.cash-author')), `el autor a ${width}px`).toBe(1);
    const box = await bookBox(page);
    expect(box.scroll, `el libro a ${width}px`).toBe(box.client);
  }
  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 960 });
    const box = await bookBox(page);
    expect(box.scroll, `el libro a ${width}px`).toBe(box.client);
  }
  await page.setViewportSize({ width: 1440, height: 960 });
});
