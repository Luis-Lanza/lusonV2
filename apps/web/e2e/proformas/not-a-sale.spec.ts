import {
  addEntry, amountOf, arrangeQuoted, branchA, cents, emitQuote, expect, fillQuoteCustomer, findQuote, money,
  moneyReadings, openQuoteHistory, openQuoteScreen, quoteCustomer, quoteMotive, setPrice, setQuantity, test,
  voidQuote, warehouseRole,
} from './harness';

/**
 * T8 · una proforma no es una venta (odd/tasks/proformas.md, S4, S11).
 *
 * Esta es la afirmación por la que existe la vertical. Se emite una proforma y se la anula desde la
 * pantalla, y antes de emitir, después de emitir y después de anular se leen las cuatro cosas que hoy
 * significan plata o stock en el producto:
 *
 *  - **el libro del cajón** de la sucursal (`GET /api/closings/cash-ledger`): sus cuatro números y cada
 *    movimiento del período;
 *  - **las métricas de la sucursal** (`GET /api/metrics?period=all`): lo vendido, la caja, el fondo, el
 *    material y el stock que la pantalla de métricas publica;
 *  - **el libro de todo del Almacén** (`GET /api/ledger`): la historia consolidada de todas las sucursales;
 *  - **el saldo del catálogo vendible** de la sucursal para la variante cotizada: lo que el inventario y el
 *    mostrador comparten.
 *
 * Las cuatro lecturas se comparan enteras, no por campos elegidos: si emitir o anular escribiera una fila,
 * moviera un saldo o contara un documento, la comparación falla en el mismo lugar donde el producto miente.
 * Los precios de la sucursal se cargan por la API antes de la primera lectura, porque cargar un precio sí
 * escribe y no forma parte de lo que se mide.
 */
test('una proforma no es una venta: caja, métricas, libro de todo y stock quedan idénticos',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const { battery } = await arrangeQuoted({ branch, warehouse });
    const customer = quoteCustomer('no-venta');
    const motive = quoteMotive('no-venta');
    const sessions = { branch, warehouse };
    const quoted = [battery.catalogEntryId];

    await openQuoteScreen(page);
    await addEntry(page, battery);
    await setQuantity(page, battery, 3);
    await setPrice(page, battery, battery.quotePrice);
    await fillQuoteCustomer(page, customer);

    // La primera foto: la sucursal tal como está antes de que exista la proforma.
    const before = await moneyReadings(sessions, quoted);
    // La lectura no es vacía: la variante cotizada está publicada con su saldo, y el cajón tiene su libro.
    expect(before.stock.length).toBeGreaterThan(0);
    expect(before.stock[0]?.catalog_entry_id).toBe(battery.catalogEntryId);
    expect((before.cash as { readonly expected: string }).expected).toMatch(/^-?\d+\.\d{2}$/);

    // Se emite desde la pantalla, como el operador: la proforma existe y su papel se puede bajar.
    const { number, sheet } = await emitQuote(page);
    expect(number).toMatch(new RegExp(`^PF-${branchA.locationId}-\\d{6}$`));
    await expect(sheet).toContainText(money(amountOf(cents(battery.quotePrice) * 3n)));

    // Emitir no movió ninguna de las cuatro lecturas (S4, S11).
    expect(await moneyReadings(sessions, quoted)).toEqual(before);

    // Se anula desde el historial, con su motivo: anular tampoco es plata ni stock.
    await openQuoteHistory(page);
    await findQuote(page, number);
    await voidQuote(page, number, motive);

    // Anular no movió ninguna de las cuatro lecturas tampoco.
    expect(await moneyReadings(sessions, quoted)).toEqual(before);
  });
