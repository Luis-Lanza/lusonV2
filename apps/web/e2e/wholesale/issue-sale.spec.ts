import {
  addToSale, amountOf, arrangeDesk, branchA, branchMoneyReadings, businessBalance, businessRecord, cents,
  chooseBusiness, debtFigure, deskStatus, expect, issueButton, issueSale, issuedPanel, money,
  openBusinessSales, price, resultingBalance, saleByNumber, saleRecord, setQuantity, stockAt, test,
  totalFigure, warehousePage, warehouseRole, warehouseStockOf, writeCollected,
} from './harness';

/**
 * S8 · el Almacén emite una venta mayorista, recorrida en el navegador (odd/tasks/refactor-frontend.md,
 * `S8. The money paths have browser coverage`; contrato en `apps/api/docs/wholesale-sales.md`).
 *
 * Es la mitad de la prueba que hoy sólo existe en unit y componente: el acto de vender al por mayor es
 * el que **mueve plata y stock**, y acá se ejerce por el mostrador y se contrasta con el documento que
 * el servidor guardó. La prueba camina el acto del operador —elegir el negocio del registro, agregar la
 * batería, poner la cantidad, decir qué se cobra ahora y confirmar— y después afirma cuatro cosas que el
 * producto promete y que ninguna pantalla puede inventar:
 *
 *  - el **total** es el precio mayorista del catálogo por la cantidad, sin precio editable;
 *  - lo **cobrado** y lo que **queda a deber** suman el total, y la deuda pasa a ser el saldo del negocio;
 *  - el **stock que baja es el del Almacén** y sólo el suyo: la sucursal no tenía ninguna unidad de esa
 *    batería y sigue sin tenerla;
 *  - la **plata de la sucursal no se movió**: su libro del cajón y sus métricas quedan idénticos.
 *
 * El arreglo —la batería con precio mayorista y stock del Almacén, y el negocio del registro— va por la
 * API pública de la misma sesión (`docs/wholesale-prices.md`, `docs/stock-entries.md`,
 * `docs/wholesale-businesses.md`), porque lo que la prueba ejerce es la emisión del documento.
 */
test('el Almacén emite una venta mayorista: el total sale del catálogo, la deuda queda y el stock baja',
  async ({ browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchA);
    const { business, battery } = await arrangeDesk(warehouse, 'emision', {
      stock: 5, unitPrice: '12400.00',
    });
    const quantity = 3;
    const total = amountOf(cents(battery.unitPrice) * BigInt(quantity));
    const collected = '20000.00';
    const owed = amountOf(cents(total) - cents(collected));

    // El arreglo, medido antes de vender: el Almacén tiene el stock y la sucursal no tiene nada de esta
    // batería, que es la batería de la corrida y de nadie más.
    const beforeStock = await warehouseStockOf(warehouse, battery);
    expect(beforeStock.available).toBe(5);
    expect((await stockAt(branch, branchA.locationId, battery.model, battery.variantId)).existing).toBe(0);
    const branchMoney = await branchMoneyReadings(branch);

    const page = await warehousePage(browser);
    await expect(page.getByRole('heading', { level: 1, name: 'Nueva venta mayorista' })).toBeVisible();

    // Paso 1: el negocio sale del registro y no se escribe a mano.
    await chooseBusiness(page, business);

    // Paso 2: la batería entra con el precio mayorista del catálogo, que la venta no deja editar.
    await addToSale(page, battery);
    await setQuantity(page, battery, quantity);
    await expect(totalFigure(page)).toHaveText(money(total));
    await expect(debtFigure(page)).toHaveText(money(total));

    // Paso 4: lo que el negocio entrega hoy y lo que queda debiendo. El negocio nace en cero, así que
    // el saldo con esta venta es exactamente la deuda.
    await writeCollected(page, collected);
    await expect(debtFigure(page)).toHaveText(money(owed));
    await expect(resultingBalance(page)).toHaveText(money(owed));
    await expect(deskStatus(page)).toHaveText(
      `Lista para confirmar: 1 línea, ${quantity} unidades. Todavía no se descontó stock.`);
    await expect(issueButton(page)).toBeEnabled();

    // El acto: la pantalla publica el número que la base asignó y el papel que se descarga.
    const number = await issueSale(page);
    const issued = issuedPanel(page);
    await expect(issued).toContainText(
      `Total ${money(total)} · cobrado ${money(collected)} · queda a deber ${money(owed)}.`);
    await expect(issued).toContainText(`${business.name}: su saldo ahora es ${money(owed)}.`);

    // Lo guardado es lo que la pantalla dijo, leído del contrato y no de la pantalla: el total congelado
    // del catálogo, lo cobrado al emitir y la deuda del documento.
    const summary = await saleByNumber(warehouse, business.id, number);
    expect(summary.status).toBe('issued');
    expect([summary.total, summary.collected, summary.balance]).toEqual([total, collected, owed]);
    const document = await saleRecord(warehouse, summary.id);
    expect(document.number).toBe(number);
    expect(document.lines.map(line => [line.variant_id, line.quantity, line.unit_price, line.subtotal]))
      .toEqual([[battery.variantId, quantity, battery.unitPrice, total]]);
    expect(document.collected_at_issue).toBe(collected);
    expect(document.collections).toEqual([]);
    expect(document.issued_by.account_id).toBe(warehouse.accountId);
    await expect(issued.getByRole('link', { name: 'Descargar el papel' }))
      .toHaveAttribute('href', `/api/wholesale/sales/${summary.id}/sale.pdf`);

    // La plata del negocio: su saldo es la deuda de esta venta y nada más, y la pantalla lo publica.
    expect((await businessRecord(warehouse, business)).balance).toBe(owed);
    await page.goto('/#/negocios');
    await expect(page.getByRole('heading', { level: 1, name: 'Negocios y saldos' })).toBeVisible();
    await openBusinessSales(page, business);
    await expect(businessBalance(page, business.id)).toHaveText(price(owed));

    // El stock que baja es el del Almacén, por la cantidad vendida, y sólo el suyo.
    const afterStock = await warehouseStockOf(warehouse, battery);
    expect([afterStock.existing, afterStock.reserved, afterStock.available])
      .toEqual([5 - quantity, 0, 5 - quantity]);
    expect((await stockAt(branch, branchA.locationId, battery.model, battery.variantId)).existing).toBe(0);

    // Y la plata de la sucursal no se movió: la venta mayorista no entra en su caja ni en sus métricas.
    expect(await branchMoneyReadings(branch)).toEqual(branchMoney);
  });

/**
 * La misma venta, con el cobro explícitamente vacío: el producto promete que cobrar cero es una venta a
 * cuenta, no una venta incompleta. La prueba lo afirma sobre el total y sobre la deuda, y después lo
 * contrasta con el documento guardado: la venta se emitió, debe todo y el stock bajó igual.
 */
test('una venta mayorista sin cobro en el mostrador nace debiendo el total y descuenta el stock igual',
  async ({ browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const { business, battery } = await arrangeDesk(warehouse, 'acuento', {
      stock: 2, unitPrice: '9500.00',
    });

    const page = await warehousePage(browser);
    await chooseBusiness(page, business);
    await addToSale(page, battery);

    // El campo del cobro vacío es el cero explícito: el total entero queda a deber.
    await expect(debtFigure(page)).toHaveText(money(battery.unitPrice));
    await expect(deskStatus(page))
      .toHaveText('Lista para confirmar: 1 línea, 1 unidad. Todavía no se descontó stock.');

    const number = await issueSale(page);
    await expect(issuedPanel(page)).toContainText(
      `Total ${money(battery.unitPrice)} · cobrado ${money('0.00')} · `
      + `queda a deber ${money(battery.unitPrice)}.`);

    const summary = await saleByNumber(warehouse, business.id, number);
    const document = await saleRecord(warehouse, summary.id);
    expect([document.total, document.collected_at_issue, document.collected, document.balance])
      .toEqual([battery.unitPrice, '0.00', '0.00', battery.unitPrice]);
    expect((await warehouseStockOf(warehouse, battery)).existing).toBe(1);
    expect((await businessRecord(warehouse, business)).balance).toBe(battery.unitPrice);
  });
