import {
  addEntry, arrangeQuoted, branchA, branchChooser, chooseBranch, emitQuote, expect, fillQuoteCustomer,
  findQuote, money, openQuoteDetail, openQuoteHistory, openQuoteScreen, quoteCustomer, quoteRail,
  setPrice, test, warehousePage, warehouseRole,
} from './harness';

/**
 * T8 · el Almacén cotiza para una sucursal (odd/tasks/proformas.md, S1, S3, S13, S14).
 *
 * La cuenta 1 no vende nada y no tiene lista de precios propia: para cotizar elige la sucursal y usa la
 * lista de esa sucursal. La prueba camina exactamente eso: la pantalla que antes de elegir no deja trabajar,
 * la elección, una línea cotizada con el precio de la sucursal y el papel que sale con la serie del Almacén
 * y con el nombre de la sucursal a la que se cotizó.
 *
 * La última afirmación es la simétrica y la que el producto promete (S3): una sucursal no ve el selector de
 * sucursal del Almacén, porque cotiza siempre la propia.
 */
test('el Almacén elige la sucursal, cotiza con su lista y la proforma lleva su propia serie',
  async ({ page, browser, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const { battery } = await arrangeQuoted({ branch, warehouse });
    const customer = quoteCustomer('almacen');

    const desk = await warehousePage(browser);

    // Sin sucursal elegida la pantalla no deja cotizar: no hay catálogo, ni líneas, ni emisión. Y el Almacén
    // no se ofrece a sí mismo, porque no tiene precio de venta que cotizar.
    const chooser = branchChooser(desk);
    await expect(chooser).toBeVisible();
    await expect(desk.getByRole('heading', { level: 2, name: '¿Para qué sucursal cotizás?' })).toBeVisible();
    await expect(chooser.getByRole('button', { name: /^Almacén/ })).toHaveCount(0);
    await expect(desk.getByRole('heading', { name: 'Cotización en curso' })).toHaveCount(0);
    await expect(desk.getByLabel('Buscar en el catálogo')).toHaveCount(0);
    await expect(desk.getByRole('button', { name: 'Agregar a la proforma' })).toHaveCount(0);
    await expect(desk.getByRole('button', { name: 'Emitir proforma y descargar PDF' })).toHaveCount(0);

    // Elige la sucursal y el catálogo pasa a ser el de esa sucursal, con sus precios y sus mínimos.
    await chooseBranch(desk, branchA.locationName);
    await expect(quoteRail(desk).getByText(`Cotizando para ${branchA.locationName}`)).toBeVisible();

    await addEntry(desk, battery);
    await setPrice(desk, battery, battery.quotePrice);
    await fillQuoteCustomer(desk, customer);
    const { number, sheet } = await emitQuote(desk);

    // La numeración es la del Almacén —su origen— y nunca la de la sucursal para la que cotiza (S13).
    expect(number).toMatch(new RegExp(`^PF-${warehouseRole.locationId}-\\d{6}$`));
    await expect(sheet).toContainText(money(battery.quotePrice));

    // El historial del Almacén ve todas las sucursales y el detalle dice para cuál se cotizó.
    await openQuoteHistory(desk);
    const row = await findQuote(desk, number);
    await expect(row.getByRole('cell').nth(2)).toContainText(branchA.locationName);
    await expect(row.getByText('Vigente', { exact: true })).toBeVisible();
    const detail = await openQuoteDetail(desk, number);
    await expect(detail.getByText(`Emitida por ${warehouseRole.locationName} para ${branchA.locationName}`))
      .toBeVisible();

    // Y la sucursal no ve el selector de sucursal del Almacén: cotiza siempre la propia (S1, S3).
    await openQuoteScreen(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Nueva proforma' })).toBeVisible();
    await expect(branchChooser(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 2, name: '¿Para qué sucursal cotizás?' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cambiar la sucursal' })).toHaveCount(0);
    // La sucursal cotiza con su propia lista desde el principio: su catálogo ya está cargado.
    await expect(page.getByRole('heading', { level: 2, name: `Qué cotizar` })).toBeVisible();
  });
