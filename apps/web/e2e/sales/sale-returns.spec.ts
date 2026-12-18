import type { Locator, Page } from '@playwright/test';
import {
  addBattery, addUnit, arrangeCustomer, arrangeSellableBattery, branchA, chargeButton, confirmCharge, counterCart,
  counterProblem, expect, fillCustomer, historyRow, issuedPanel, lineTotal, money, openCounter, openHistory,
  openReturn, payCash, returnButton, returnChoice, returnConfirm, returnMoney, returnMotive,
  returnNotice, returnQuantity, saleDetail, salesSearch, test, uniqueSerial, warehouseRole, writeSerial,
  writeWarranty, type CounterBattery, type CounterCustomer, type Session,
} from './harness';
import { openInventory, rowOf, searchBox } from '../inventory/harness';
import { bookOfPeriod, openDrawer } from '../cash/harness';

/**
 * T5 · la devolución de una venta (S2, S3, S6, S12, S17), recorrida en el navegador como la camina un
 * humano: vender en el mostrador, devolver desde el historial y ver los efectos en las otras pantallas.
 *
 * Lo que cada prueba ejerce es el circuito entero y nada de él tiene atajo: la venta se cobra desde
 * `#/ventas`, la devolución se confirma desde el modal de la fila del historial, y lo que se afirma
 * después es lo que el operador puede comprobar en `#/inventario`, en `#/caja` y en el propio historial.
 * El arreglo previo —la góndola con stock y el precio que la sucursal necesita para venderla— va por la
 * API pública de la misma sesión, que es lo que el flujo no ejercita.
 *
 * La única lectura del contrato es la de la garantía anulada (S12): el PDF de una venta devuelta entera
 * deja de servirse con `410 warranty_cancelled`, y eso es un estado del servidor, no un elemento de la
 * pantalla. Todo lo demás se afirma sobre lo que la pantalla muestra, nunca sobre la forma del JSON.
 */

/** El nombre con el que el modal de la devolución nombra la línea vendida: marca y modelo, sin polaridad. */
function returnLine(battery: CounterBattery): string {
  return `${battery.brand} ${battery.model}`;
}

/** El stock que la consulta del inventario publica de una variante en la sucursal de la sesión. */
async function readBranchStock(page: Page, battery: CounterBattery): Promise<number> {
  await openInventory(page);
  await searchBox(page).fill(battery.model);
  const cell = rowOf(page, battery.variantId).locator('td').nth(2);
  await expect(cell).toHaveText(/^\d+$/);
  return Number(((await cell.textContent()) ?? '').trim());
}

/** La misma consulta, afirmando el número: la celda de existencias de esa variante en la sucursal. */
async function expectBranchStock(page: Page, battery: CounterBattery, expected: number): Promise<void> {
  await openInventory(page);
  await searchBox(page).fill(battery.model);
  await expect(rowOf(page, battery.variantId).locator('td').nth(2)).toHaveText(String(expected));
}

// ---------------------------------------------------------------------------------
// El libro del cajón: los movimientos que la pantalla publica ahora
// ---------------------------------------------------------------------------------

/** Los movimientos que el libro de la caja está publicando, por el número que cada fila declara. */
async function bookIDs(page: Page): Promise<readonly string[]> {
  return bookOfPeriod(page).locator('tr[data-movement-id]')
    .evaluateAll(rows => rows.map(row => row.getAttribute('data-movement-id') ?? ''));
}

/** Un movimiento del libro por su número, en la tabla que lo publica. */
function bookRow(page: Page, id: string): Locator {
  return bookOfPeriod(page).locator(`tr[data-movement-id="${id}"]`);
}

/**
 * La devolución como movimiento propio del libro (S3, S17): un egreso con su propio tipo —no un gasto—,
 * la plata afuera con su signo y la venta que lo originó. Lo que el libro publica es la diferencia entre
 * lo que tenía antes de devolver y lo que tiene después, nunca una fila adivinada por su texto.
 */
async function expectReturnsInBook(page: Page, before: readonly string[],
  returns: readonly { readonly amount: string; readonly sequence: number }[]): Promise<void> {
  await openDrawer(page);
  const added = (await bookIDs(page)).filter(id => !before.includes(id));
  expect(added).toHaveLength(returns.length);
  for (const [index, entry] of returns.entries()) {
    const row = bookRow(page, added[index] as string);
    await expect(row.locator('td').nth(1)).toHaveText('Devolución');
    await expect(row.locator('td').nth(4)).toHaveText(`\u2212 ${money(entry.amount)}`);
    // El motivo nombra la venta que volvió, con el número que el historial también imprime.
    await expect(row.locator('td').nth(2)).toHaveText(new RegExp(`venta 0*${entry.sequence}$`));
  }
}

// ---------------------------------------------------------------------------------
// El mostrador: la venta que la prueba cobra y la serie que queda libre al devolverla
// ---------------------------------------------------------------------------------

/**
 * La venta que el mostrador acaba de cobrar, leída por el cliente único que la prueba escribió: el nombre
 * del cliente es del run, así que ninguna otra venta de la base puede confundir la aserción.
 */
async function justSold(session: Session, customer: CounterCustomer): Promise<{
  readonly id: number; readonly sequence: number; readonly warrantyNumber: string; readonly total: string;
}> {
  const listed = await salesSearch(session, customer.name);
  expect(listed.total_sales).toBe(1);
  const [sale] = listed.sales;
  return {
    id: sale.id, sequence: sale.branch_sequence, warrantyNumber: sale.warranty_number, total: sale.total,
  };
}

/**
 * Una venta de una batería con su serie y su plazo, cobrada por el mostrador como la cobra el cajero: la
 * serie se lee de la batería, el plazo se promete y el cliente es el que se lleva la garantía.
 */
async function sellOne(page: Page, battery: CounterBattery, serial: string,
  customer: CounterCustomer, months = 12): Promise<void> {
  await openCounter(page);
  await addBattery(page, battery);
  await writeSerial(page, battery, serial);
  await writeWarranty(page, battery, months);
  await payCash(page, battery.suggestedPrice);
  await fillCustomer(page, customer);
  await expect(chargeButton(page)).toBeEnabled();
  await chargeButton(page).click();
  await confirmCharge(page);
  await expect(issuedPanel(page)).toBeVisible();
  await expect(counterProblem(page)).toHaveCount(0);
}

// ---------------------------------------------------------------------------------
// La cancelación: la venta entera vuelve al stock y la plata al cajón (S1, S2)
// ---------------------------------------------------------------------------------

test('la cancelación devuelve stock, plata y la garantía de la venta, y el serial se revende',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeSellableBattery({ branch, warehouse });
    const customer = arrangeCustomer('cancelacion');
    const serial = uniqueSerial('DEV');

    // El operador cuenta lo que la sucursal tiene en la góndola antes de vender.
    const stockBefore = await readBranchStock(page, battery);
    expect(stockBefore).toBeGreaterThan(0);

    // Vende una batería con su serie y su garantía desde el mostrador.
    await sellOne(page, battery, serial, customer);
    const sale = await justSold(branch, customer);
    expect(sale.total).toBe(battery.suggestedPrice);
    // La unidad salió de la sucursal: el inventario lo publica.
    await expectBranchStock(page, battery, stockBefore - 1);

    // El libro del cajón antes de devolver: la devolución tiene que ser un movimiento propio.
    await openDrawer(page);
    const bookBefore = await bookIDs(page);

    // El cajero abre el historial, busca la venta y aprieta «Devolver» en su fila.
    await openHistory(page);
    await page.getByLabel('Buscar venta').fill(sale.warrantyNumber);
    const row = historyRow(page, sale.sequence);
    await expect(row).toBeVisible();
    const dialog = await openReturn(page, sale.sequence);

    // El modal ofrece la venta entera —la única devolución posible de una venta que no devolvió nada— y
    // publica la plata que vuelve antes de confirmar: el total del documento, no el precio de hoy (S14).
    await expect(returnChoice(dialog).getByRole('radio', { name: 'Devolución total (cancelación)' }))
      .toBeChecked();
    await expect(returnMoney(dialog, 'Plata que vuelve')).toHaveText(money(sale.total));
    await expect(returnMoney(dialog, 'Ya devuelto')).toHaveText(money('0.00'));
    await returnMotive(dialog).fill('El cliente devuelve la batería completa');
    await returnConfirm(dialog, 'cancelacion').click();

    // El historial publica la devolución registrada y la fila deja de ofrecer lo que ya no tiene (S15).
    await expect(returnNotice(page)).toContainText('la venta quedó devuelta entera');
    await expect(dialog).toBeHidden();
    await expect(row.getByText('Devuelta', { exact: true })).toBeVisible();
    await expect(returnButton(page, sale.sequence)).toHaveCount(0);

    // D1: la fila se lee desde la página del historial y no de la memoria de la pantalla, así que el
    // cajero puede irse a otra sección y volver: la venta sigue leyéndose devuelta, ya no ofrece
    // devolverla y —D2— tampoco ofrece la garantía, que murió con sus unidades (S12).
    await openCounter(page);
    await openHistory(page);
    await page.getByLabel('Buscar venta').fill(sale.warrantyNumber);
    const reread = historyRow(page, sale.sequence);
    await expect(reread.getByText('Devuelta', { exact: true })).toBeVisible();
    await expect(returnButton(page, sale.sequence)).toHaveCount(0);
    await expect(reread.getByRole('link', { name: `Descargar la garantía ${sale.warrantyNumber}` }))
      .toHaveCount(0);

    // La unidad volvió a la sucursal: el inventario publica el mismo número que antes de vender (S6).
    await expectBranchStock(page, battery, stockBefore);

    // Y la plata salió del cajón como una devolución: su propio tipo, con su signo, no un gasto (S3, S17).
    await expectReturnsInBook(page, bookBefore, [{ amount: sale.total, sequence: sale.sequence }]);

    // La garantía de la venta devuelta ya no se sirve: el PDF responde que no está (S12).
    const warranty = await branch.request.get(`/api/sales/${sale.id}/warranty.pdf`);
    expect(warranty.status()).toBe(410);
    expect(((await warranty.json()) as { readonly error?: string }).error).toBe('warranty_cancelled');

    // El serial quedó libre: la misma batería se vuelve a vender desde el mostrador (S6).
    const again = arrangeCustomer('reventa');
    await sellOne(page, battery, serial, again);
    const resold = await justSold(branch, again);
    expect(resold.sequence).not.toBe(sale.sequence);
    expect((await saleDetail(branch, resold.id)).lines[0].units)
      .toEqual([{ serial_number: serial, warranty_months: 12 }]);
    // La góndola quedó donde estaba después de la devolución: la reventa volvió a sacar esa unidad.
    await expectBranchStock(page, battery, stockBefore - 1);
  });

// ---------------------------------------------------------------------------------
// La devolución parcial: una unidad por vez, con la plata proporcional (S2, S14, S15)
// ---------------------------------------------------------------------------------

test('la devolución parcial devuelve una unidad por vez con la plata de lo devuelto',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeSellableBattery({ branch, warehouse });
    const customer = arrangeCustomer('parcial');
    const saleTotal = lineTotal(battery, 3);

    const stockBefore = await readBranchStock(page, battery);
    expect(stockBefore).toBeGreaterThanOrEqual(3);

    // Una venta de tres baterías, armada en el mostrador: tres unidades, cada una con su serie.
    await openCounter(page);
    await addBattery(page, battery);
    await addUnit(page, battery);
    await addUnit(page, battery);
    const serials = [uniqueSerial('DEV'), uniqueSerial('DEV'), uniqueSerial('DEV')];
    for (const [index, serial] of serials.entries()) {
      await writeSerial(page, battery, serial, index + 1);
    }
    await payCash(page, saleTotal);
    await fillCustomer(page, customer);
    await expect(counterCart(page).getByLabel(`Cantidad de ${battery.label}`)).toHaveValue('3');
    await expect(counterCart(page).getByText('Unidad 3')).toBeVisible();
    await expect(chargeButton(page)).toBeEnabled();
    await chargeButton(page).click();
    await confirmCharge(page);
    await expect(issuedPanel(page)).toBeVisible();
    const sale = await justSold(branch, customer);
    expect(sale.total).toBe(saleTotal);
    await expectBranchStock(page, battery, stockBefore - 3);

    // El libro del cajón antes de devolver.
    await openDrawer(page);
    const bookBefore = await bookIDs(page);

    // La fila del historial publica el total de las tres baterías: la devolución que viene es una sola.
    await openHistory(page);
    await page.getByLabel('Buscar venta').fill(sale.warrantyNumber);
    const row = historyRow(page, sale.sequence);
    await expect(row.getByRole('cell').nth(7)).toHaveText(money(saleTotal));

    // Primera devolución: una unidad de las tres. El modal ofrece las dos formas porque nada volvió aún.
    let dialog = await openReturn(page, sale.sequence);
    await expect(returnChoice(dialog).getByRole('radio', { name: 'Devolución total (cancelación)' }))
      .toBeVisible();
    await returnChoice(dialog).getByRole('radio', { name: 'Devolución parcial' }).check();
    await expect(returnQuantity(dialog, returnLine(battery))).toHaveValue('');
    await expect(returnQuantity(dialog, returnLine(battery))).toHaveAttribute('max', '3');
    await expect(dialog.getByText('3 de 3 por devolver')).toBeVisible();
    await returnQuantity(dialog, returnLine(battery)).fill('1');
    // La plata que vuelve es la de una batería al precio al que se vendió, no el total de la venta (S14).
    await expect(returnMoney(dialog, 'Plata que vuelve')).toHaveText(money(battery.suggestedPrice));
    await expect(returnMoney(dialog, 'Ya devuelto')).toHaveText(money('0.00'));
    await returnMotive(dialog).fill('El cliente devuelve una de las tres baterías');
    await returnConfirm(dialog, 'devolucion').click();
    await expect(dialog).toBeHidden();
    await expect(returnNotice(page)).toContainText(money(battery.suggestedPrice));

    // La fila se lee como devolución parcial y sigue ofreciendo el resto de lo que quedó (S15).
    await expect(row.getByText('Devolución parcial')).toBeVisible();
    await expect(returnButton(page, sale.sequence)).toBeVisible();

    // D1: la fila se lee desde la página, así que salir del historial y volver la deja igual —parcial,
    // todavía ofreciendo el resto— y D2: la garantía sí se sigue ofreciendo, porque el PDF cubre las
    // unidades que quedaron en la venta (S12).
    await openCounter(page);
    await openHistory(page);
    await page.getByLabel('Buscar venta').fill(sale.warrantyNumber);
    await expect(historyRow(page, sale.sequence).getByText('Devolución parcial')).toBeVisible();
    await expect(returnButton(page, sale.sequence)).toBeVisible();
    await expect(historyRow(page, sale.sequence)
      .getByRole('link', { name: `Descargar la garantía ${sale.warrantyNumber}` })).toBeVisible();

    // El modal, en la misma visita, ofrece las dos que quedan y publica lo ya devuelto.
    dialog = await openReturn(page, sale.sequence);
    await expect(dialog.getByText('Esta venta ya tiene una devolución parcial: se devuelve el resto de lo que quedó.'))
      .toBeVisible();
    await expect(returnQuantity(dialog, returnLine(battery))).toHaveAttribute('max', '2');
    await expect(dialog.getByText('2 de 3 por devolver')).toBeVisible();
    await expect(returnMoney(dialog, 'Ya devuelto')).toHaveText(money(battery.suggestedPrice));

    // Segunda devolución: una más.
    await returnQuantity(dialog, returnLine(battery)).fill('1');
    await expect(returnMoney(dialog, 'Plata que vuelve')).toHaveText(money(battery.suggestedPrice));
    await returnMotive(dialog).fill('El cliente devuelve otra de las baterías');
    await returnConfirm(dialog, 'devolucion').click();
    await expect(dialog).toBeHidden();

    // La cuenta corriente de la venta: dos volvieron, queda una, y la fila sigue siendo parcial.
    await expect(row.getByText('Devolución parcial')).toBeVisible();
    await expect(returnButton(page, sale.sequence)).toBeVisible();
    dialog = await openReturn(page, sale.sequence);
    await expect(dialog.getByText('1 de 3 por devolver')).toBeVisible();
    await expect(returnQuantity(dialog, returnLine(battery))).toHaveAttribute('max', '1');
    await expect(returnMoney(dialog, 'Ya devuelto'))
      .toHaveText(money(lineTotal(battery, 2)));
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toBeHidden();

    // El stock volvió de a una: dos unidades de las tres están de vuelta en la sucursal (S6).
    await expectBranchStock(page, battery, stockBefore - 1);

    // Y el cajón pagó una batería por cada devolución: dos movimientos, ninguno por el total de la venta.
    await expectReturnsInBook(page, bookBefore, [
      { amount: battery.suggestedPrice, sequence: sale.sequence },
      { amount: battery.suggestedPrice, sequence: sale.sequence },
    ]);
  });
