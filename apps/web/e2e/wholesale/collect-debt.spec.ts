import {
  arrangeCollection, arrangeDesk, arrangeSale, businessBalance, businessRecord, collectionForm, expect,
  money, openBusinessSales, price, registryNotice, saleCell, saleRecord, saleRow, settledPreview, test,
  typed, warehousePage, warehouseRole, warehouseStockOf,
} from './harness';

/**
 * S8 · el Almacén cobra contra una venta mayorista (odd/tasks/refactor-frontend.md, `S8. The money paths
 * have browser coverage`; contrato en `apps/api/docs/wholesale-sales.md`).
 *
 * La segunda mitad de la prueba: la venta ya emitida debe plata, y el operador registra lo que el negocio
 * entregó. El acto mueve **plata y no mercadería**, y eso es lo que la prueba afirma sobre la pantalla y
 * sobre el contrato: el cobro baja el saldo de la venta y el saldo del negocio, y el stock del Almacén
 * queda exactamente donde estaba. La venta que se cobra la arma el arreglo por la API pública, porque el
 * acto que se ejerce acá es el cobro y no la emisión (esa la ejerce `issue-sale.spec.ts` por el mostrador).
 */
test('el Almacén cobra contra una venta mayorista: la deuda baja en la venta y en el negocio, y el stock no se mueve',
  async ({ browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const { business, battery } = await arrangeDesk(warehouse, 'cobro', {
      stock: 5, unitPrice: '12400.00',
    });
    // La venta armada: tres unidades a 12.400, sin cobro en el mostrador, así que debe el total.
    const sale = await arrangeSale(warehouse, {
      businessId: business.id, collected: '0.00', lines: [{ variantId: battery.variantId, quantity: 3 }],
    });
    const total = '37200.00';
    const payment = '30000.00';
    const left = '7200.00';
    expect(sale.total).toBe(total);
    expect(sale.balance).toBe(total);
    const stockBefore = await warehouseStockOf(warehouse, battery);

    const page = await warehousePage(browser, '/#/negocios');
    await expect(page.getByRole('heading', { level: 1, name: 'Negocios y saldos' })).toBeVisible();

    // El negocio arrastra la deuda de la venta antes de que el operador cobre nada.
    await openBusinessSales(page, business);
    await expect(businessBalance(page, business.id)).toHaveText(price(total));
    await expect(saleCell(page, sale.number, 'Total')).toHaveText(money(total));
    await expect(saleCell(page, sale.number, 'Cobrado')).toHaveText(money('0.00'));
    await expect(saleCell(page, sale.number, 'Saldo')).toContainText(money(total));
    await expect(saleCell(page, sale.number, 'Estado')).toContainText('Deja saldo');

    // El cobro: un pago contra esta venta, por lo que el negocio entregó y con su forma de pago.
    await saleRow(page, sale.number).getByRole('button', { name: `Cobrar la venta ${sale.number}` }).click();
    const form = collectionForm(page, sale.number);
    await expect(form).toBeVisible();
    await expect(form).toContainText(`Esta venta debe ${money(total)}`);
    await expect(form.getByLabel('Forma de pago').locator('option')).toHaveText(['Efectivo', 'Transferencia']);
    await form.getByLabel('Monto que entregó').fill(typed(payment));
    await form.getByLabel('Forma de pago').selectOption({ label: 'Transferencia' });
    // El saldo que va a quedar, publicado antes de confirmar: total menos lo entregado, en centavos.
    await expect(settledPreview(page, sale.number)).toHaveText(money(left));
    await form.getByRole('button', { name: 'Registrar cobro' }).click();

    // El aviso nombra el monto y la venta; el formulario se cierra y la pantalla volvió a leer el libro.
    await expect(registryNotice(page)).toHaveText(
      `Cobro de ${money(payment)} registrado en la venta ${sale.number}. `
      + 'El saldo del negocio y el de la venta se volvieron a leer del servidor.');
    await expect(collectionForm(page, sale.number)).toHaveCount(0);
    await expect(saleCell(page, sale.number, 'Cobrado')).toHaveText(money(payment));
    await expect(saleCell(page, sale.number, 'Saldo')).toContainText(money(left));
    await expect(saleCell(page, sale.number, 'Estado')).toContainText('Deja saldo');
    await expect(businessBalance(page, business.id)).toHaveText(price(left));

    // Lo guardado: el pago quedó escrito con su forma y el saldo de la venta es lo que falta.
    const document = await saleRecord(warehouse, sale.id);
    expect([document.collected, document.balance]).toEqual([payment, left]);
    expect(document.collections.map(paid => [paid.amount, paid.method, paid.registered_by_account_id]))
      .toEqual([[payment, 'transfer', warehouse.accountId]]);
    expect((await businessRecord(warehouse, business)).balance).toBe(left);

    // Un cobro mueve plata, no mercadería: el stock del Almacén quedó exactamente como estaba.
    expect(await warehouseStockOf(warehouse, battery)).toEqual(stockBefore);
  });

/**
 * La negativa del cobro, sostenida por la pantalla antes de tocar la red: un pago no puede pasarse de lo
 * que la venta debe. La prueba afirma el mensaje con el saldo que queda y después comprueba que nada se
 * movió —ni un cobro nuevo, ni el saldo, ni el stock—, que es lo que el contrato promete de un rechazo.
 */
test('no registra un cobro por encima del saldo de la venta y el saldo no se mueve',
  async ({ browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const { business, battery } = await arrangeDesk(warehouse, 'exceso', {
      stock: 3, unitPrice: '10000.00',
    });
    const sale = await arrangeSale(warehouse, {
      businessId: business.id, collected: '0.00', lines: [{ variantId: battery.variantId, quantity: 1 }],
    });
    const paid = await arrangeCollection(warehouse, sale.id, { amount: '4000.00', method: 'cash' });
    expect(paid.amount).toBe('4000.00');
    const stockBefore = await warehouseStockOf(warehouse, battery);

    const page = await warehousePage(browser, '/#/negocios');
    await openBusinessSales(page, business);
    await expect(businessBalance(page, business.id)).toHaveText(price('6000.00'));

    await saleRow(page, sale.number).getByRole('button', { name: `Cobrar la venta ${sale.number}` }).click();
    const form = collectionForm(page, sale.number);
    await form.getByLabel('Monto que entregó').fill(typed('7000.00'));

    // El cobro no puede superar el saldo: la pantalla lo dice con el saldo exacto y no deja confirmar.
    await expect(form.getByRole('alert')).toHaveText(
      `El cobro no puede superar el saldo de la venta ${sale.number}: queda ${money('6000.00')}. `
      + 'No se registró nada.');
    await expect(form.getByRole('button', { name: 'Registrar cobro' })).toBeDisabled();
    await expect(settledPreview(page, sale.number)).toHaveText('—');

    // Nada se movió: la venta conserva su único cobro, su saldo y su stock.
    const document = await saleRecord(warehouse, sale.id);
    expect([document.collected, document.balance]).toEqual(['4000.00', '6000.00']);
    expect(document.collections).toHaveLength(1);
    expect((await businessRecord(warehouse, business)).balance).toBe('6000.00');
    expect(await warehouseStockOf(warehouse, battery)).toEqual(stockBefore);
    await expect(registryNotice(page)).toHaveText('');
  });
