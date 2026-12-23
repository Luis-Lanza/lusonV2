import {
  arrangePurchase, branchA, cents, expect, formatKg, loadPurchaseFund, milliFromWire, money,
  openPeriodPicker, openPurchases, periodNote, periodTrigger, publishedMaterials, purchaseListing,
  purchasePeriods, purchasesPanel, purchasesTab, receivedTotals,
  stubPurchasePeriods, test, uniqueModel, uniqueNote, warehouseRole, type PurchasePeriod,
} from './harness';

/**
 * S1, S2 · lo que la sucursal recibió y lo que todavía guarda, consultado por sus pestañas (T4).
 *
 * La pantalla abre en el saldo abierto del período: lo comprado menos lo que contaron las rendiciones
 * cerradas, por modelo y por material. Al elegir el historial entero en el selector modal —el mismo
 * `PeriodPicker` de Métricas y Caja, con `GET /api/metrics/periods`— las mismas pestañas publican lo
 * recibido con su valor, que es la suma de las líneas de cada documento. La prueba también recorre una
 * lista controlada de 104 rendiciones: anclas fijas visibles, búsqueda de servidor por número y por
 * `dic 2026`, paginado de a doce con `Ver más rendiciones (quedan N)` y el estado vacío con su limpieza.
 *
 * Las dos pruebas consultan: la compra que cada pestaña publica la registra la API pública de la misma
 * sesión (S3). La usada se busca por su modelo, que es único de esta corrida; la chatarra es una lista de
 * referencia compartida, así que su fila se contrasta con la lectura del contrato en el mismo instante
 * (`apps/api/docs/purchases.md`) en vez de con un número que la prueba recuerde.
 */

const pendingAnchor = { kind: 'pending', closing_id: null, from: null, to: null, label: 'Pendiente' } as const;
const openAnchor = {
  kind: 'open', closing_id: 999, from: '2026-11-12T18:20:00Z', to: '2026-11-20T09:00:00Z', label: 'En curso',
} as const;
const allAnchor = { kind: 'all', closing_id: null, from: null, to: null, label: 'Todo el historial' } as const;

const closedPeriod = (id: number): PurchasePeriod => ({
  kind: 'settlement', closing_id: id,
  from: '2026-12-22T12:00:00Z', to: '2027-01-05T12:00:00Z', label: `Rendición #${id}`,
});

test('la pestaña de usadas publica el saldo pendiente del modelo que la sucursal acaba de comprar',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    await loadPurchaseFund({ branch, warehouse }, cents('1000000.00'));
    const model = uniqueModel('SALDO');
    await arrangePurchase(branch, {
      note: uniqueNote('saldo'), used: [{ model, quantity: 2, priceCents: cents('9000.00') }],
    });

    await openPurchases(page);
    // La pantalla arranca en el saldo abierto y lo dice con sus palabras, sin tooltip.
    const trigger = periodTrigger(page);
    await expect(trigger).toHaveAttribute('data-period-token', 'pending', { timeout: 10_000 });
    await expect(trigger).toContainText('Pendiente');
    await expect(periodNote(page).filter({ hasText: 'saldo abierto' })).toHaveText(
      'Pendiente · saldo abierto, sin corte: lo comprado menos lo que contaron las rendiciones cerradas.');

    // El selector abre con las anclas fijas de Compras y la página de doce del contrato de períodos.
    const selector = await purchasePeriods(branch, { page: 1 });
    expect(selector.page_size).toBe(12);
    const anchors = [pendingAnchor, openAnchor, allAnchor].flatMap(anchor =>
      selector.pinned.filter(period => period.kind === anchor.kind));
    const offered = [...anchors, ...selector.periods];
    const dialog = await openPeriodPicker(page);
    const options = dialog.locator('[role="option"]');
    await expect(dialog.getByLabel('Buscar período')).toHaveAttribute(
      'placeholder', 'Número o fecha — p. ej. 104 o dic 2026');
    await expect(dialog.getByRole('status')).toHaveText(selector.total === 0
      ? 'Sin rendiciones cerradas' : `Mostrando 1–${selector.periods.length} de ${selector.total}`);
    await expect(options).toHaveCount(offered.length);
    expect(await options.evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('data-period-token'))))
      .toEqual(offered.map(period => period.closing_id === null ? period.kind : String(period.closing_id)));
    await expect(dialog.getByRole('option', { name: /Pendiente/ })).toContainText('Saldo abierto');
    await expect(dialog.getByRole('option', { name: /Todo el historial/ })).toContainText('Historial');
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toHaveCount(0);

    await purchasesTab(page, /^Baterías usadas/).click();
    const panel = purchasesPanel(page, /^Baterías usadas/);
    const row = panel.locator(`tr[data-model="${model}"]`);
    await expect(row).toHaveCount(1);
    // Lo comprado, lo entregado y el saldo del modelo, con los préstamos del mostrador en cero.
    await expect(row.locator('td[data-label="Compradas"]')).toHaveText('2');
    await expect(row.locator('td[data-label="Entregadas"]')).toHaveText('0');
    await expect(row.locator('td[data-label="Prestadas"]')).toHaveText('0');
    await expect(row.locator('td[data-label="Devueltas"]')).toHaveText('0');
    await expect(row.locator('td[data-label="Saldo"]')).toHaveText(/^2\s*unidades$/);

    // El saldo es el del contrato: lo comprado menos lo entregado, sin un número que lo repita.
    const listing = await purchaseListing(branch, { pageSize: 25, period: 'pending' });
    expect('periods' in listing).toBe(false);
    expect(listing.balance?.used.find(entry => entry.model === model))
      .toEqual({ model, bought: '2', delivered: '0', balance: '2' });
    expect(listing.period).toMatchObject({ kind: 'pending', label: 'Pendiente' });
    const pinned = await purchasePeriods(branch, { page: 1 });
    expect(pinned.pinned.find(period => period.kind === 'pending'))
      .toMatchObject({ kind: 'pending', label: 'Pendiente' });
  });

test('la pestaña de chatarra publica lo recibido por material cuando el período es todo el historial',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    await loadPurchaseFund({ branch, warehouse }, cents('1000000.00'));
    const materials = await publishedMaterials(branch);
    const copper = materials.find(entry => entry.name === 'Cobre');
    if (copper === undefined) throw new Error('el contrato no publica el material Cobre');

    const kg = milliFromWire('5.000');
    await arrangePurchase(branch, {
      note: uniqueNote('recibido'),
      scrap: [{ materialId: copper.id, kgMilli: kg, pricePerKg: cents('7000.00') }],
    });
    // Lo que el contrato publica como recibido de ese material, leído antes de abrir la pantalla.
    const scrap = (await receivedTotals(branch)).scrap.find(entry => entry.material_id === copper.id);
    if (scrap === undefined) throw new Error('la sucursal no tiene chatarra recibida de este material');

    await openPurchases(page);
    // El operador deja el saldo y elige el historial entero en el selector modal: el ancla no se filtra.
    const dialog = await openPeriodPicker(page);
    await expect(dialog.getByRole('option', { name: /Todo el historial/ })).toBeVisible();
    await dialog.locator('[role="option"][data-period-token="all"]').click();
    await expect(dialog).toHaveCount(0);
    await expect(periodTrigger(page)).toHaveAttribute('data-period-token', 'all');
    await expect(periodTrigger(page)).toContainText('Todo el historial');
    await expect(periodNote(page).filter({ hasText: 'Todo el historial' })).toHaveText(
      'Todo el historial · sin corte: todos los documentos registrados en la sucursal.');

    await purchasesTab(page, /^Chatarra/).click();
    const panel = purchasesPanel(page, /^Chatarra/);
    const row = panel.locator(`tr[data-material-id="${copper.id}"]`);
    await expect(row).toHaveCount(1);
    // El peso y el valor recibidos de ese material son los que la sucursal compró.
    await expect(row.locator('td[data-label="Material"]')).toHaveText(copper.name);
    await expect(row.locator('td[data-label="Peso recibido"]')).toHaveText(formatKg(milliFromWire(scrap.kg)));
    await expect(row.locator('td[data-label="Valor recibido"]')).toHaveText(money(cents(scrap.value)));
    // Y la pestaña de usadas, en el mismo período, sigue publicando lo recibido por modelo.
    await expect(purchasesTab(page, /^Baterías usadas/).locator('.count')).toBeVisible();
  });

test('el selector de Compras recorre 104 rendiciones: anclas fijas, búsqueda por número y fecha y Ver más',
  async ({ page }) => {
    const periods = Array.from({ length: 104 }, (_, index) => closedPeriod(104 - index));
    const stub = await stubPurchasePeriods(page, {
      pinned: [openAnchor, pendingAnchor, allAnchor], periods,
    });

    await openPurchases(page);
    const trigger = periodTrigger(page);
    await expect(trigger).toBeEnabled({ timeout: 10_000 });
    await expect(trigger).toHaveAttribute('data-period-token', 'pending');
    const dialog = await openPeriodPicker(page);
    const options = dialog.locator('[role="option"]');
    const search = dialog.getByLabel('Buscar período');
    const status = dialog.getByRole('status');
    // Las tres anclas fijas de Compras, siempre arriba de la lista.
    for (const label of ['Pendiente', 'En curso', 'Todo el historial']) {
      await expect(dialog.getByRole('option', { name: new RegExp(label) })).toBeVisible();
    }
    await expect(status).toHaveText('Mostrando 1–12 de 104');
    await expect(options).toHaveCount(3 + 12);
    await expect(dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 92)' }))
      .toBeVisible();
    expect(stub.requests).toContainEqual({ search: '', page: 1 });

    await search.fill('104');
    await expect(status).toHaveText('1 coincidencias de 1');
    await expect(dialog.locator('[role="option"][data-period-token="104"]'))
      .toContainText('Rendición #104');
    await expect(options).toHaveCount(3 + 1);
    for (const label of ['Pendiente', 'En curso', 'Todo el historial']) {
      await expect(dialog.getByRole('option', { name: new RegExp(label) })).toBeVisible();
    }
    expect(stub.requests).toContainEqual({ search: '104', page: 1 });

    await search.fill('dic 2026');
    await expect(status).toHaveText('12 coincidencias de 104');
    await expect(options).toHaveCount(3 + 12);
    await expect(dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 92)' }))
      .toBeVisible();
    expect(stub.requests).toContainEqual({ search: 'dic 2026', page: 1 });

    await search.fill('');
    await expect(search).toHaveValue('');
    await expect(status).toHaveText('Mostrando 1–12 de 104');
    await dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 92)' }).click();
    await expect(status).toHaveText('Mostrando 1–24 de 104');
    await expect(options).toHaveCount(3 + 24);
    await expect(dialog.getByRole('button', { name: 'Ver más rendiciones (quedan 80)' }))
      .toBeVisible();
    expect(stub.requests).toContainEqual({ search: '', page: 2 });

    const missing = `sin-coincidencia-${Date.now().toString(36)}`;
    await search.fill(missing);
    await expect(status).toHaveText(`Sin coincidencias para «${missing}»`);
    await expect(dialog).toContainText(`No hay rendición que coincida con «${missing}»`);
    await expect(options).toHaveCount(3);
    for (const label of ['Pendiente', 'En curso', 'Todo el historial']) {
      await expect(dialog.getByRole('option', { name: new RegExp(label) })).toBeVisible();
    }
    await dialog.getByRole('button', { name: 'Limpiar búsqueda' }).click();
    await expect(search).toHaveValue('');
    await expect(status).toHaveText('Mostrando 1–12 de 104');
    await expect(options).toHaveCount(3 + 12);
  });
