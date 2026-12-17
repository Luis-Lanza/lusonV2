import type { Locator } from '@playwright/test';
import {
  createOtherProduct, expect, findOtherProduct, openCatalogOtherProducts, otherProductByName, test, uniqueTag,
  warehouseRole, warehouseSessionState,
} from './harness';

/**
 * S2 · los otros productos del catálogo, recorridos en el navegador.
 *
 * Un producto no es una batería: se identifica por un nombre libre y lleva los campos que el Almacén le
 * asigne —un número con su unidad, o un texto—. El alta escribe el nombre y el conjunto de campos, la
 * edición reemplaza ese conjunto y el retiro lo saca del catálogo para siempre, porque retirar reemplaza
 * a eliminar. La pantalla dice las tres cosas antes de cada acto.
 *
 * Cada prueba nombra su producto con el sello del run y contrasta lo guardado con la lista activa del
 * contrato público (`other-products.md`), que es la lectura que la pantalla hace y la que deja de
 * publicar un producto retirado (S3).
 */

test.use({ storageState: warehouseSessionState });

test('el Almacén crea un producto con sus campos y el catálogo lo publica', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const tag = uniqueTag();
  const name = `Agua de prueba ${tag}`;

  await openCatalogOtherProducts(page);
  await expect(page.getByText('ALMACÉN / CATÁLOGO')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Otros productos', exact: true }))
    .toHaveAttribute('aria-pressed', 'true');
  expect(new URL(page.url()).hash).toBe('#/catalogo/otros-productos');
  await expect(page.getByLabel('Productos por página').locator('option')).toHaveText(['10', '25', '50', '100']);

  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  const create = page.getByRole('dialog', { name: 'Nuevo producto' });
  await expect(create).toBeVisible();
  await create.getByLabel('Nombre', { exact: true }).fill(name);

  // El primer campo es un número con su unidad.
  const first = create.getByRole('group', { name: 'Campo 1' });
  await first.getByLabel('Nombre del campo').fill('volumen en L');
  await first.getByLabel('Unidad (opcional)').fill('L');
  await first.getByLabel('Valor').fill('5');

  // El segundo es un texto: al elegir el tipo, la unidad deja de ofrecerse en esa fila.
  await create.getByRole('button', { name: 'Agregar campo' }).click();
  const second = create.getByRole('group', { name: 'Campo 2' });
  await second.getByLabel('Nombre del campo').fill('origen');
  await second.getByLabel('Tipo').selectOption({ label: 'Texto' });
  await expect(second.getByLabel('Unidad (opcional)')).toHaveCount(0);
  await second.getByLabel('Valor').fill('importado');

  await create.getByRole('button', { name: 'Crear producto' }).click();

  // La confirmación nombra el producto, el identificador asignado y cuántos campos quedaron guardados.
  const notice = page.getByRole('status').filter({ hasText: 'creado' });
  await expect(notice).toHaveCount(1);
  const said = (await notice.textContent()) ?? '';
  const created = /Producto #([1-9][0-9]*) creado/.exec(said)?.[1];
  if (created === undefined) throw new Error('la confirmación del producto no nombra el identificador');
  await expect(notice).toHaveText(`Producto #${created} creado: ${name} · 2 campos.`);

  // El drawer se cierra y la lista publica el producto con sus campos.
  await expect(create).toHaveCount(0);
  await page.getByLabel('Buscar producto').fill(name);
  const row = page.locator(`tr[data-product-id="${created}"]`);
  await expect(row).toBeVisible();
  await expect(row.locator('td[data-label="Producto"] strong')).toHaveText(name);
  await expect(row.locator('td[data-label="Producto"] small')).toHaveText('2 campos');
  await expect(row.locator('td[data-label="Campos"] .catalog-chip'))
    .toHaveText(['volumen en L: 5 L', 'origen: importado']);
  await expect(row.getByRole('button', { name: `Editar ${name}` })).toBeVisible();

  // Lo persistido, leído por la lista activa del contrato.
  const persisted = await otherProductByName(warehouse, name);
  expect(persisted.id).toBe(Number(created));
  expect(persisted.fields).toHaveLength(2);
  expect(persisted.fields).toEqual(expect.arrayContaining([
    { name: 'volumen en L', kind: 'number', number: '5', unit: 'L' },
    { name: 'origen', kind: 'text', text: 'importado' },
  ]));
});

test('el Almacén edita un producto y la edición reemplaza sus campos', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const tag = uniqueTag();
  const original = `Agua de prueba ${tag}`;
  const renamed = `Agua de prueba ${tag} II`;
  // El producto que se edita ya está en el catálogo: crearlo es otro acto y tiene su propia prueba.
  const product = await createOtherProduct(warehouse, {
    name: original,
    fields: [
      { name: 'volumen en L', kind: 'number', number: '5', unit: 'L' },
      { name: 'origen', kind: 'text', text: 'importado' },
    ],
  });

  await openCatalogOtherProducts(page);
  await page.getByLabel('Buscar producto').fill(original);
  const row = page.locator(`tr[data-product-id="${product.id}"]`);
  await expect(row.locator('td[data-label="Campos"] .catalog-chip'))
    .toHaveText(['volumen en L: 5 L', 'origen: importado']);

  await row.getByRole('button', { name: `Editar ${original}` }).click();
  const editor = page.getByRole('dialog', { name: `Editar ${original}` });
  await expect(editor).toBeVisible();
  await expect(editor).toContainText('Otros productos · 2 campos');
  await expect(editor.getByText('La edición reemplaza todos los campos del producto: los que quites no se'
    + ' conservan y los nuevos se guardan en su lugar.')).toBeVisible();

  await editor.getByLabel('Nuevo nombre').fill(renamed);
  // El segundo campo se quita y el número cambia de valor: la edición es el conjunto nuevo.
  await editor.getByRole('button', { name: 'Quitar campo 2' }).click();
  await expect(editor.getByRole('group', { name: 'Campo 2' })).toHaveCount(0);
  await editor.getByLabel('Valor').fill('7.5');
  await editor.getByRole('button', { name: 'Guardar cambios' }).click();

  const notice = page.getByRole('status').filter({ hasText: 'actualizado' });
  await expect(notice).toHaveText(`Producto #${product.id} actualizado: ${renamed} · 1 campo.`);
  await expect(editor).toHaveCount(0);
  await expect(row.locator('td[data-label="Producto"] strong')).toHaveText(renamed);
  await expect(row.locator('td[data-label="Producto"] small')).toHaveText('1 campo');
  await expect(row.locator('td[data-label="Campos"] .catalog-chip')).toHaveText(['volumen en L: 7.5 L']);

  // Lo persistido: el nombre nuevo y el conjunto nuevo, sin el campo quitado.
  const persisted = await otherProductByName(warehouse, renamed);
  expect(persisted.id).toBe(product.id);
  expect(persisted.fields).toEqual([{ name: 'volumen en L', kind: 'number', number: '7.5', unit: 'L' }]);
});

const intersects = (a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const horizontalOverflow = async (locator: Locator) => locator.evaluate(element => ({
  clientWidth: element.clientWidth,
  scrollWidth: element.scrollWidth,
}));

const tipoSelectMetrics = async (select: Locator) => select.evaluate(element => {
  const style = getComputedStyle(element);
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const optionText = Math.max(...[...(element as HTMLSelectElement).options]
    .map(option => context.measureText(option.text).width));
  const horizontalChrome = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) + 24;
  return {
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    width: element.getBoundingClientRect().width,
    needed: optionText + horizontalChrome,
  };
});

test('el drawer de «Nuevo producto» es ancho en escritorio, no solapa sus campos y apila en 390px',
  async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 960 });
    await openCatalogOtherProducts(page);
    await page.getByRole('button', { name: 'Nuevo producto' }).click();
    const create = page.getByRole('dialog', { name: 'Nuevo producto' });
    await expect(create).toBeVisible();

    // En escritorio el drawer de otros productos es más ancho que el estándar de 440 px.
    const dialogBox = await create.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.width).toBeGreaterThanOrEqual(600);
    expect(dialogBox!.width).toBeLessThanOrEqual(760);

    const first = create.getByRole('group', { name: 'Campo 1' });
    const fields = create.locator('fieldset.catalog-field-rows');
    const row = first;
    for (const surface of [create, fields, row]) {
      const overflow = await horizontalOverflow(surface);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    }

    // Las etiquetas y los campos de Unidad y Valor no se solapan ni se recortan.
    const unitLabel = first.locator('label').filter({ hasText: 'Unidad (opcional)' });
    const valueLabel = first.locator('label').filter({ hasText: 'Valor' });
    const unitField = first.getByLabel('Unidad (opcional)');
    const valueField = first.getByLabel('Valor');
    const [unitLabelBox, valueLabelBox, unitFieldBox, valueFieldBox] = await Promise.all([
      unitLabel.boundingBox(), valueLabel.boundingBox(), unitField.boundingBox(), valueField.boundingBox(),
    ]);
    expect(unitLabelBox).not.toBeNull();
    expect(valueLabelBox).not.toBeNull();
    expect(unitFieldBox).not.toBeNull();
    expect(valueFieldBox).not.toBeNull();
    expect(intersects(unitLabelBox!, valueLabelBox!)).toBe(false);
    expect(intersects(unitFieldBox!, valueFieldBox!)).toBe(false);
    for (const label of [unitLabel, valueLabel, first.locator('label').filter({ hasText: 'Nombre del campo' }),
      first.locator('label').filter({ hasText: 'Tipo' })]) {
      const overflow = await horizontalOverflow(label);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    }

    // El select Tipo muestra «Número» y «Texto» completos, sin recortar.
    const kind = first.getByLabel('Tipo');
    const metrics = await tipoSelectMetrics(kind);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    expect(metrics.width).toBeGreaterThanOrEqual(metrics.needed);
    await expect(kind).toHaveValue('number');

    // En 390 px el drawer ocupa el ancho, no desborda y los campos se apilan en vertical.
    await page.keyboard.press('Escape');
    await expect(create).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Nuevo producto' }).click();
    const narrow = page.getByRole('dialog', { name: 'Nuevo producto' });
    await expect(narrow).toBeVisible();
    const narrowBox = await narrow.boundingBox();
    expect(narrowBox).not.toBeNull();
    expect(narrowBox!.x).toBe(0);
    expect(narrowBox!.width).toBeCloseTo(390, 0);
    const pageOverflow = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(pageOverflow.scrollWidth).toBeLessThanOrEqual(pageOverflow.clientWidth);
    const narrowRow = narrow.getByRole('group', { name: 'Campo 1' });
    for (const surface of [narrow, narrow.locator('fieldset.catalog-field-rows'), narrowRow]) {
      const overflow = await horizontalOverflow(surface);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    }
    const stackedFields = await Promise.all([
      narrowRow.getByLabel('Nombre del campo').boundingBox(),
      narrowRow.getByLabel('Tipo').boundingBox(),
      narrowRow.getByLabel('Unidad (opcional)').boundingBox(),
      narrowRow.getByLabel('Valor').boundingBox(),
      narrowRow.getByRole('button', { name: 'Quitar campo 1' }).boundingBox(),
    ]);
    stackedFields.forEach(box => expect(box).not.toBeNull());
    for (let index = 1; index < stackedFields.length; index += 1) {
      expect(stackedFields[index]!.y).toBeGreaterThanOrEqual(stackedFields[index - 1]!.y + stackedFields[index - 1]!.height);
    }
    const narrowUnitLabel = narrowRow.locator('label').filter({ hasText: 'Unidad (opcional)' });
    const narrowValueLabel = narrowRow.locator('label').filter({ hasText: 'Valor' });
    expect(intersects((await narrowUnitLabel.boundingBox())!, (await narrowValueLabel.boundingBox())!)).toBe(false);
  });

test('el Almacén retira un producto y el catálogo deja de publicarlo', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const tag = uniqueTag();
  const name = `Agua de prueba ${tag}`;
  // El producto que se retira ya está en el catálogo: crearlo es otro acto y tiene su propia prueba.
  const product = await createOtherProduct(warehouse, {
    name,
    fields: [{ name: 'volumen en L', kind: 'number', number: '5', unit: 'L' }],
  });

  await openCatalogOtherProducts(page);
  await page.getByLabel('Buscar producto').fill(name);
  const row = page.locator(`tr[data-product-id="${product.id}"]`);
  await expect(row.locator('td[data-label="Producto"] strong')).toHaveText(name);

  await row.getByRole('button', { name: `Retirar ${name}` }).click();

  // La confirmación es la que la pantalla publica: el retiro es de una sola vía y tiene su condición.
  const confirmation = page.getByRole('dialog', { name: `Retirar ${name}` });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText('lo saca del catálogo para siempre: no se puede volver a activar');
  await expect(confirmation).toContainText('Sus existencias deben estar en cero y no puede tener transferencias pendientes.');
  await confirmation.getByRole('button', { name: 'Confirmar retiro' }).click();

  // El acto nombra el producto retirado y la fila sale de la lista editable en el acto.
  const notice = page.getByRole('status').filter({ hasText: 'retirado' });
  await expect(notice).toHaveText(
    `Producto #${product.id} retirado. No se puede volver a activar y deja de aparecer en el catálogo.`);
  await expect(row).toHaveCount(0);
  const empty = page.getByRole('region', { name: 'Estado sin resultados' });
  await expect(empty).toBeVisible();
  await expect(empty).toContainText(`Sin productos para «${name}»`);

  // Y lo persistido: el producto ya no está en la lista activa del contrato.
  expect(await findOtherProduct(warehouse, name)).toBeNull();
});
