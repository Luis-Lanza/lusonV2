import {
  addEntry, amountOf, arrangeQuoted, branchA, cartTotal, cents, downloadSheet, emitQuote, entryLine, expect,
  fillQuoteCustomer, findQuote, issuedSheet, money, openQuoteHistory, openQuoteScreen, quoteCustomer,
  setPrice, setQuantity, test, warehouseRole,
} from './harness';

/**
 * T8 · la sucursal cotiza e imprime (odd/tasks/proformas.md, S2, S3, S8, S9, S10, S13, S14).
 *
 * El recorrido entero como lo camina el mostrador con un cliente adelante: elegir dos productos del catálogo
 * —una batería y un producto—, ponerles cantidad y un precio por debajo del sugerido pero por encima del
 * mínimo, cargar el cliente, emitir y bajar el papel. Lo que se afirma después es lo que el operador puede
 * comprobar: la forma del número, el archivo que el navegador recibe y la fila con la que el historial
 * publica la proforma como vigente.
 *
 * El arreglo previo —el precio que la sucursal necesita para cotizar cada entrada— va por la API pública de
 * la misma sesión, que es lo que el flujo no ejercita. Ninguna cifra ni ningún cliente se comparte con otra
 * corrida ni con otro spec.
 */
test('la sucursal cotiza, emite, descarga el A4 y el historial la publica vigente', async ({ page, api }) => {
  const branch = await api.as(branchA);
  const warehouse = await api.as(warehouseRole);
  const { battery, other } = await arrangeQuoted({ branch, warehouse });
  const customer = quoteCustomer('sucursal');

  await openQuoteScreen(page);
  await addEntry(page, battery);
  await setQuantity(page, battery, 2);
  await setPrice(page, battery, battery.quotePrice);
  await addEntry(page, other);
  await setPrice(page, other, other.quotePrice);

  // El precio quedó por debajo del sugerido y por encima del mínimo: la pantalla lo advierte y nombra el piso
  // de la sucursal, porque un precio por debajo del mínimo no se admite (S8).
  const batteryLine = entryLine(page, battery.catalogEntryId);
  await expect(batteryLine.getByText(`Mínimo autorizado ${money(battery.minimum)}`)).toBeVisible();
  await expect(batteryLine.getByText(/por debajo del sugerido/)).toBeVisible();
  await expect(batteryLine.getByText(
    `${money(amountOf(cents(battery.suggested) - cents(battery.quotePrice)))} por debajo del sugerido`))
    .toBeVisible();

  const total = amountOf(cents(battery.quotePrice) * 2n + cents(other.quotePrice));
  await expect(cartTotal(page)).toContainText(money(total));

  await fillQuoteCustomer(page, customer);
  const { number, sheet } = await emitQuote(page);

  // La numeración es propia, separada de la de ventas: `PF-<sucursal>-<seis dígitos>` (S13).
  expect(number).toMatch(new RegExp(`^PF-${branchA.locationId}-\\d{6}$`));
  await expect(sheet).toContainText(customer.name);
  await expect(sheet).toContainText(money(total));

  // El A4: el archivo que el navegador descarga es el PDF de esa proforma y su nombre lleva el número.
  const downloaded = await downloadSheet(page, sheet.getByRole('link', { name: 'Descargar PDF' }));
  expect(downloaded.contentType).toBe('application/pdf');
  expect(downloaded.name).toBe(`proforma-${number}.pdf`);
  expect(downloaded.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

  // El historial de la sucursal publica la proforma: la fila de su número, su total y su estado vigente.
  await openQuoteHistory(page);
  const row = await findQuote(page, number);
  await expect(row.getByText('Vigente', { exact: true })).toBeVisible();
  await expect(row.getByRole('cell').nth(2)).toHaveText(branch.locationName);
  await expect(row.getByRole('cell').nth(3)).toHaveText(customer.name);
  await expect(row.getByRole('cell').nth(4)).toHaveText(money(total));

  // D1: la fila se lee de la página, no de la memoria de la pantalla. Salir de la sección y volver la deja
  // igual —vigente, con su total y con el vencimiento que el papel declara (S9)—, que es lo que el operador
  // encuentra cuando retoma la proforma al día siguiente.
  await openQuoteScreen(page);
  await openQuoteHistory(page);
  const reread = await findQuote(page, number);
  await expect(reread.getByText('Vigente', { exact: true })).toBeVisible();
  await expect(reread.getByRole('cell').nth(4)).toHaveText(money(total));
  await expect(reread.getByRole('cell').nth(5)).toHaveText(/^\d{2}\/\d{2}\/\d{4}$/);
});
