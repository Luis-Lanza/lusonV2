import {
  branchAId, branchAName, createBattery, createOtherProduct, expect, openCatalogPrices, priceRow, test,
  uniqueTag, warehouseRole, warehouseSessionState,
} from './harness';

/**
 * S2 · el catálogo de precios, recorrido en el navegador.
 *
 * La primera pantalla de la sección es la matriz: una fila por entrada del catálogo y un drawer lateral
 * con el par mínimo/sugerido y las sucursales a las que se aplica. El acto del Almacén es siempre el
 * mismo para las dos clases de entrada —una batería y un producto—, así que cada clase tiene su prueba y
 * las dos recorren la pantalla: pestaña, búsqueda, edición, montos, sucursal y confirmación.
 *
 * Las entradas que se tasan son propias de esta corrida (marca y modelo, o nombre, con el sello del run):
 * un precio se escribe sobre la entrada y la sucursal, no sobre un identificador compartido, y las demás
 * suites del pedido tasan y venden contra la misma base al mismo tiempo (S4).
 */

test.use({ storageState: warehouseSessionState });

test('el Almacén carga el precio de una batería y la matriz lo publica en la sucursal elegida',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const tag = uniqueTag();
    const battery = await createBattery(warehouse, {
      brand: `PRUEBA${tag}`, model: `MOD${tag}`, capacity_ah: '45', polarities: ['L', 'R'],
    });

    // La pantalla se abre por su hash y arranca en la pestaña de baterías.
    await openCatalogPrices(page);
    await expect(page.getByText('ALMACÉN / CATÁLOGO')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Baterías' })).toHaveAttribute('aria-selected', 'true');
    expect(new URL(page.url()).hash).toBe('#/catalogo');

    await page.getByLabel('Buscar marca o modelo').fill(battery.model);
    const row = page.locator(`#catalog-row-${battery.id}`);
    await expect(row).toBeVisible();
    await expect(row).toContainText(`${battery.brand} ${battery.model}`);
    // Una batería recién creada no tiene precio en ninguna sucursal, y la fila lo dice antes del acto.
    await expect(row.getByTitle(`${branchAName}: sin precio`)).toBeVisible();

    // La edición se abre en un drawer lateral: el mismo precio cubre las dos polaridades de la batería.
    await row.getByRole('button', { name: 'Editar precios' }).click();
    const detail = page.getByRole('dialog', { name: `Precios de ${battery.brand} ${battery.model}` });
    await expect(detail.getByRole('heading', { name: `Precios de ${battery.brand} ${battery.model}` }))
      .toBeVisible();
    await expect(detail.getByText('Un mismo precio para las polaridades L y R de esta batería.')).toBeVisible();
    await expect(detail.getByText('No se reemplaza ningún precio existente.')).toBeVisible();

    await detail.getByLabel('Precio mínimo de venta').fill('137000');
    await detail.getByLabel('Precio sugerido de venta').fill('149500');
    await detail.getByRole('checkbox', { name: `Aplicar a ${branchAName}` }).check();
    const apply = detail.getByRole('button', { name: 'Aplicar a 1 destino' });
    await expect(apply).toBeEnabled();
    await apply.click();

    // La confirmación nombra la entrada, el par aplicado y cuántas sucursales lo recibieron.
    const notice = page.getByRole('status').filter({ hasText: 'Precios aplicados' });
    await expect(notice).toHaveCount(1);
    await expect(notice).toHaveText(
      `Precios aplicados: ${battery.brand} · ${battery.model} · mínimo $ 137.000 · sugerido $ 149.500 en 1 sucursal.`);

    // El drawer se cierra y la fila pasa a publicar el par de la sucursal elegida.
    await expect(detail).toHaveCount(0);
    await expect(row.getByTitle(`${branchAName}: mínimo $ 137.000 · sugerido $ 149.500`)).toBeVisible();

    // Lo persistido, leído por el contrato público de la matriz: una fila por sucursal y entrada.
    const persisted = await priceRow(warehouse, 'battery', battery.model, battery.id);
    expect(persisted.brand).toBe(battery.brand);
    expect(persisted.model).toBe(battery.model);
    expect(persisted.capacity_ah).toBe('45');
    expect(persisted.polarities).toEqual(['L', 'R']);
    expect(persisted.prices.map(price => [price.branch_location_id, price.min_price, price.suggested_price]))
      .toEqual([[branchAId, '137000.00', '149500.00']]);
  });

test('el Almacén carga el precio de un producto en la otra pestaña de la matriz', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const tag = uniqueTag();
  const product = await createOtherProduct(warehouse, {
    name: `Agua de prueba ${tag}`,
    fields: [
      { name: 'volumen en L', kind: 'number', number: '5', unit: 'L' },
      { name: 'origen', kind: 'text', text: 'importado' },
    ],
  });

  await openCatalogPrices(page);
  await page.getByRole('tab', { name: 'Otros productos' }).click();
  await expect(page.getByRole('tab', { name: 'Otros productos' })).toHaveAttribute('aria-selected', 'true');
  // Una página de productos no nombra marca ni capacidad: esos filtros son de la pestaña de baterías.
  await expect(page.getByLabel('Marca')).toHaveCount(0);
  await expect(page.getByLabel('Capacidad')).toHaveCount(0);

  await page.getByLabel('Buscar nombre o dato del producto').fill(product.name);
  const row = page.locator(`#catalog-row-${product.id}`);
  await expect(row).toContainText(product.name);
  await row.getByRole('button', { name: 'Editar precios' }).click();

  const detail = page.getByRole('dialog', { name: `Precios de ${product.name}` });
  await expect(detail.getByRole('heading', { name: `Precios de ${product.name}` })).toBeVisible();
  // Un producto no tiene polaridades, así que la línea del precio compartido no se muestra.
  await expect(detail.getByText('Un mismo precio para')).toHaveCount(0);

  await detail.getByLabel('Precio mínimo de venta').fill('2400');
  await detail.getByLabel('Precio sugerido de venta').fill('3100');
  await detail.getByRole('checkbox', { name: `Aplicar a ${branchAName}` }).check();
  await detail.getByRole('button', { name: 'Aplicar a 1 destino' }).click();

  const notice = page.getByRole('status').filter({ hasText: 'Precios aplicados' });
  await expect(notice).toHaveText(
    `Precios aplicados: ${product.name} · mínimo $ 2.400 · sugerido $ 3.100 en 1 sucursal.`);
  await expect(row.getByTitle(`${branchAName}: mínimo $ 2.400 · sugerido $ 3.100`)).toBeVisible();

  const persisted = await priceRow(warehouse, 'other', product.name, product.id);
  expect(persisted.name).toBe(product.name);
  // El detalle del producto es el resumen de sus campos tipados, compuesto por el servidor.
  expect(persisted.detail).toBe('volumen en L: 5 L · origen: importado');
  expect(persisted.prices.map(price => [price.branch_location_id, price.min_price, price.suggested_price]))
    .toEqual([[branchAId, '2400.00', '3100.00']]);
});

test('el drawer de una batería alinea los tres importes aunque la etiqueta se parta en dos líneas',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const tag = uniqueTag();
    const battery = await createBattery(warehouse, {
      brand: `PRUEBA${tag}`, model: `MOD${tag}`, capacity_ah: '45', polarities: ['L', 'R'],
    });

    await openCatalogPrices(page);
    await page.getByLabel('Buscar marca o modelo').fill(battery.model);
    const row = page.locator(`#catalog-row-${battery.id}`);
    await row.getByRole('button', { name: 'Editar precios' }).click();

    const drawer = page.getByRole('dialog', { name: `Precios de ${battery.brand} ${battery.model}` });
    await expect(drawer).toBeVisible();
    // Cada importe conserva su etiqueta visible como nombre accesible.
    const min = drawer.getByLabel('Precio mínimo de venta');
    const suggested = drawer.getByLabel('Precio sugerido de venta');
    const wholesale = drawer.getByLabel('Precio mayorista');
    await expect(min).toBeVisible();
    await expect(suggested).toBeVisible();
    await expect(wholesale).toBeVisible();
    // La entrada del drawer es una animación de 180 ms: se mide asentada.
    await drawer.evaluate(async element => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
    });

    const audit = async () => page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const panelBody = panel.querySelector<HTMLElement>('.ui-drawer-body')!;
      const inputs = Array.from(panel.querySelectorAll<HTMLElement>('.catalog-pair-three input'));
      const mark = panel.querySelector<HTMLElement>('.catalog-pair-three .catalog-field-mark')!;
      const boxOf = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      };
      const documentElement = document.documentElement;
      const body = document.body;
      return {
        inputs: inputs.map(boxOf), mark: boxOf(mark),
        innerWidth: window.innerWidth,
        htmlClientWidth: documentElement.clientWidth, htmlScrollWidth: documentElement.scrollWidth,
        bodyClientWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
        panelClientWidth: panel.clientWidth, panelScrollWidth: panel.scrollWidth,
        panelBodyClientWidth: panelBody.clientWidth, panelBodyScrollWidth: panelBody.scrollWidth,
      };
    });

    const desktop = await audit();
    expect(desktop.inputs, 'el drawer de baterías no muestra los tres importes').toHaveLength(3);
    const tops = desktop.inputs.map(input => input.top);
    test.info().annotations.push({
      type: 'bordes superiores de los importes (px)',
      description: tops.map(top => top.toFixed(1)).join(', '),
    });
    expect(Math.max(...tops) - Math.min(...tops),
      `los inputs de mínimo, sugerido y mayorista no comparten el borde superior: `
      + `top=${tops.map(top => top.toFixed(1)).join(', ')}`).toBeLessThanOrEqual(2);
    // La marca de «Sólo el Almacén» queda debajo de su propio input, sin invadir otra columna.
    expect(desktop.mark.top, 'la marca mayorista no queda debajo del input mayorista')
      .toBeGreaterThanOrEqual(desktop.inputs[2].bottom - 0.5);
    expect(desktop.mark.left, 'la marca mayorista se sale de su columna')
      .toBeGreaterThanOrEqual(desktop.inputs[2].left - 0.5);
    expect(desktop.mark.right, 'la marca mayorista se sale de su columna')
      .toBeLessThanOrEqual(desktop.inputs[2].right + 0.5);
    expect(desktop.htmlScrollWidth, 'el documento desborda de costado con el drawer abierto')
      .toBeLessThanOrEqual(desktop.htmlClientWidth);
    expect(desktop.bodyScrollWidth, 'el body desborda de costado con el drawer abierto')
      .toBeLessThanOrEqual(desktop.bodyClientWidth);
    expect(desktop.panelScrollWidth, 'el drawer desborda de costado')
      .toBeLessThanOrEqual(desktop.panelClientWidth);
    expect(desktop.panelBodyScrollWidth, 'el cuerpo del drawer desborda de costado')
      .toBeLessThanOrEqual(desktop.panelBodyClientWidth);

    // En el ancho del teléfono los importes se apilan: no hay desborde y la marca sigue debajo.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(wholesale).toBeVisible();
    const narrow = await audit();
    expect(narrow.inputs).toHaveLength(3);
    expect(narrow.mark.top, 'a 390 px la marca mayorista no queda debajo del input mayorista')
      .toBeGreaterThanOrEqual(narrow.inputs[2].bottom - 0.5);
    expect(narrow.htmlScrollWidth, 'el documento desborda a 390 px con el drawer abierto')
      .toBeLessThanOrEqual(narrow.htmlClientWidth);
    expect(narrow.bodyScrollWidth, 'el body desborda a 390 px con el drawer abierto')
      .toBeLessThanOrEqual(narrow.bodyClientWidth);
    expect(narrow.panelScrollWidth, 'el drawer desborda a 390 px')
      .toBeLessThanOrEqual(narrow.panelClientWidth);
    expect(narrow.panelBodyScrollWidth, 'el cuerpo del drawer desborda a 390 px')
      .toBeLessThanOrEqual(narrow.panelBodyClientWidth);
    for (const input of narrow.inputs) {
      expect(input.left, 'un importe se sale por la izquierda a 390 px').toBeGreaterThanOrEqual(-0.5);
      expect(input.right, 'un importe se sale por la derecha a 390 px')
        .toBeLessThanOrEqual(narrow.innerWidth + 0.5);
    }
  });
