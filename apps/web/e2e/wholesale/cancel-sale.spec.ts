import {
  arrangeCollection, arrangeDesk, arrangeSale, businessBalance, businessRecord, cancellationForm,
  cancellationMotive, cancellationNote, expect, money, openBusinessSales, price, registryNotice, saleCell,
  saleRecord, saleRow, test, warehousePage, warehouseRole, warehouseStockOf,
} from './harness';

/**
 * S8 · el Almacén cancela una venta mayorista (odd/tasks/refactor-frontend.md, `S8. The money paths have
 * browser coverage`; contrato en `apps/api/docs/wholesale-sales.md`, sección «Cancellation»).
 *
 * La tercera mitad de la prueba, y la única que mueve **stock y deuda en el mismo acto**: cancelar
 * devuelve la cantidad al stock del Almacén y saca el documento de la cuenta del negocio, y a la vez el
 * documento **no desaparece** —conserva su número, sus líneas, su papel y el dinero con el que se emitió—
 * y sigue en el historial con su motivo. La prueba lo afirma sobre la pantalla y sobre el contrato, que
 * son dos lecturas distintas del mismo hecho.
 *
 * La venta cancelada la arma el arreglo por la API pública: el acto que se ejerce acá es la cancelación
 * (la emisión la ejerce `issue-sale.spec.ts` por el mostrador y el cobro, `collect-debt.spec.ts`).
 */
test('el Almacén cancela una venta mayorista: el stock vuelve al Almacén, la deuda queda en cero y el papel sigue',
  async ({ browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const { business, battery } = await arrangeDesk(warehouse, 'anulacion', {
      stock: 5, unitPrice: '12400.00',
    });
    // Dos unidades a 12.400, sin cobro: el stock del Almacén cae a tres y la venta debe 24.800.
    const sale = await arrangeSale(warehouse, {
      businessId: business.id, collected: '0.00', lines: [{ variantId: battery.variantId, quantity: 2 }],
    });
    const total = '24800.00';
    const quantity = 2;
    expect(sale.total).toBe(total);
    const sold = await warehouseStockOf(warehouse, battery);
    expect([sold.existing, sold.available]).toEqual([5 - quantity, 5 - quantity]);
    const motive = cancellationMotive('anulacion');

    const page = await warehousePage(browser, '/#/negocios');
    await expect(page.getByRole('heading', { level: 1, name: 'Negocios y saldos' })).toBeVisible();
    await openBusinessSales(page, business);
    await expect(businessBalance(page, business.id)).toHaveText(price(total));
    await expect(saleCell(page, sale.number, 'Estado')).toContainText('Deja saldo');

    // El acto: el operador cancela la venta de su historial y el motivo es obligatorio.
    await saleRow(page, sale.number).getByRole('button', { name: `Cancelar la venta ${sale.number}` }).click();
    const form = cancellationForm(page, sale.number);
    await expect(form).toBeVisible();
    await form.getByLabel('Motivo de la cancelación').fill(motive);
    await form.getByRole('button', { name: 'Confirmar cancelación' }).click();

    // El aviso nombra las dos cosas que la cancelación hizo con la plata y el stock.
    await expect(registryNotice(page)).toHaveText(
      `Venta ${sale.number} cancelada: el stock volvió al Almacén y su deuda quedó en cero. `
      + 'La venta sigue en el historial con su motivo.');
    await expect(cancellationForm(page, sale.number)).toHaveCount(0);

    // La venta sigue publicada: su estado, su deuda en cero, su motivo y su papel descargable.
    await expect(saleCell(page, sale.number, 'Estado')).toContainText('Cancelada');
    await expect(saleCell(page, sale.number, 'Saldo')).toContainText(money('0.00'));
    await expect(saleCell(page, sale.number, 'Saldo')).toContainText('La cancelación dejó la deuda en cero');
    await expect(cancellationNote(page, motive)).toContainText(motive);
    await expect(saleRow(page, sale.number)
      .getByRole('link', { name: `Descargar el papel de la venta ${sale.number}` }))
      .toHaveAttribute('href', `/api/wholesale/sales/${sale.id}/sale.pdf`);
    // Y el negocio ya no debe nada.
    await expect(businessBalance(page, business.id)).toHaveText(price('0.00'));

    // Lo guardado: el documento conserva el dinero con el que se emitió y su estado; su deuda salió de
    // la cuenta del negocio, que es lo que la pantalla acaba de publicar.
    const document = await saleRecord(warehouse, sale.id);
    expect(document.status).toBe('cancelled');
    expect(document.cancellation_motive).toBe(motive);
    expect(document.cancelled_at).not.toBeNull();
    expect([document.total, document.collected, document.balance])
      .toEqual([total, '0.00', total]);
    expect((await businessRecord(warehouse, business)).balance).toBe('0.00');

    // La cantidad volvió al stock del Almacén, que es el único stock que la venta tocó.
    const returned = await warehouseStockOf(warehouse, battery);
    expect([returned.existing, returned.reserved, returned.available]).toEqual([5, 0, 5]);
  });

/**
 * El límite de la v1, ejercido en el navegador: una venta que **ya tiene un cobro** no se cancela, porque
 * devolver esa plata necesita una caja y la venta mayorista no toca la de ninguna sucursal. La pantalla
 * no esconde la acción —esconderla escondería el motivo—: la deja pedir el motivo y publica la negativa
 * que el servidor da. La prueba afirma el mensaje exacto y después mide que no cambió nada: ni el estado,
 * ni la deuda del negocio, ni el stock.
 */
test('no cancela una venta que ya tiene un cobro registrado: la plata entró y nada cambia',
  async ({ browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const { business, battery } = await arrangeDesk(warehouse, 'concobro', {
      stock: 5, unitPrice: '12400.00',
    });
    const sale = await arrangeSale(warehouse, {
      businessId: business.id, collected: '0.00', lines: [{ variantId: battery.variantId, quantity: 3 }],
    });
    await arrangeCollection(warehouse, sale.id, { amount: '5000.00', method: 'cash' });
    const stockBefore = await warehouseStockOf(warehouse, battery);
    const motive = cancellationMotive('concobro');

    const page = await warehousePage(browser, '/#/negocios');
    await openBusinessSales(page, business);
    await expect(businessBalance(page, business.id)).toHaveText(price('32200.00'));

    await saleRow(page, sale.number).getByRole('button', { name: `Cancelar la venta ${sale.number}` }).click();
    const form = cancellationForm(page, sale.number);
    await form.getByLabel('Motivo de la cancelación').fill(motive);
    await form.getByRole('button', { name: 'Confirmar cancelación' }).click();

    // La negativa es del servidor y la pantalla la publica con su motivo, no como un botón que no anda.
    await expect(form.getByRole('alert')).toHaveText(
      `La venta ${sale.number} no se canceló: ya tiene un cobro registrado. Devolver esa plata necesita `
      + 'una caja, y la venta mayorista no toca la caja de ninguna sucursal: la venta queda como está y '
      + 'no cambió nada.');

    // Nada cambió: la venta sigue viva con su cobro, su deuda y su stock.
    const document = await saleRecord(warehouse, sale.id);
    expect(document.status).toBe('issued');
    expect([document.cancelled_at, document.cancellation_motive]).toEqual([null, '']);
    expect([document.collected, document.balance]).toEqual(['5000.00', '32200.00']);
    expect(document.collections.map(paid => paid.amount)).toEqual(['5000.00']);
    expect((await businessRecord(warehouse, business)).balance).toBe('32200.00');
    expect(await warehouseStockOf(warehouse, battery)).toEqual(stockBefore);
    await expect(saleCell(page, sale.number, 'Estado')).toContainText('Deja saldo');
    await expect(registryNotice(page)).toHaveText('');
  });
