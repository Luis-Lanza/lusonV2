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
