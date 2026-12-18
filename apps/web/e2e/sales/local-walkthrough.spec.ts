import type { Page } from '@playwright/test';
import { join } from 'node:path';
import {
  addBattery, addUnit, arrangeCustomer, arrangeSellableBattery, branchA, chargeButton, confirmCharge, counterCart,
  counterProblem, expect, fillCustomer, historyRow, issuedPanel, lineTotal, money, openCounter,
  openHistory, openReturn, payCash, returnButton, returnChoice, returnConfirm, returnMoney, returnMotive,
  returnNotice, returnQuantity, salesSearch, test, uniqueSerial, warehouseRole, writeSerial,
  writeWarranty,
  type CounterBattery, type CounterCustomer, type Session,
} from './harness';
import { bookOfPeriod, openDrawer } from '../cash/harness';
import { openInventory, rowOf, searchBox } from '../inventory/harness';

/**
 * A walkthrough, not a gate: the two flows of the return vertical walked the way a person walks them,
 * leaving a screenshot at every step so a human can look instead of reading a green exit code.
 *
 * It lives outside the suite's assertions on purpose -- `sale-returns.spec.ts` is the proof, this is the
 * demonstration of the same two flows -- so nothing here may weaken or re-state that proof.
 */
test.describe.configure({ mode: 'serial' });

const shots = join(process.env.TMPDIR ?? '/tmp', 'luson-demo-shots');

/** The screenshot of one step, numbered so the files read as the sequence they are. */
async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

interface SaleRow {
  readonly id: number;
  readonly branch_sequence: number;
  readonly warranty_number: string;
  readonly total: string;
}

/** The sale the counter just registered, read from the history the screen reads. */
async function saleOf(branch: Session, customer: CounterCustomer): Promise<SaleRow> {
  // The customer's name belongs to this run, so exactly one sale can answer for it.
  const page = await salesSearch(branch, customer.name);
  expect(page.total_sales).toBe(1);
  const [found] = page.sales;
  return found as SaleRow;
}

/**
 * What the drawer's book publishes right now, by the number each row declares. The return has to add
 * exactly one movement of its own kind, with the money out and the sale it names.
 */
async function bookIDs(page: Page): Promise<readonly string[]> {
  return bookOfPeriod(page).locator('tr[data-movement-id]')
    .evaluateAll(rows => rows.map(row => row.getAttribute('data-movement-id') ?? ''));
}

/**
 * The shelf's number for this battery, read from a freshly loaded inventory screen.
 *
 * `openInventory` alone is not enough: it navigates to `/#/inventario`, and the app does not re-fetch
 * when the route is already the current one, so a second visit in the same test would read the number
 * of the first and agree with any expectation. The reload is what makes the reading the shelf's, not
 * the screen's memory.
 */
async function shelfStock(page: Page, battery: CounterBattery): Promise<number> {
  await openInventory(page);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Inventario' })).toBeVisible();
  await searchBox(page).fill(battery.model);
  const cell = rowOf(page, battery.variantId).locator('td').nth(2);
  await expect(cell).toHaveText(/^\d+$/);
  return Number(((await cell.textContent()) ?? '').trim());
}

async function expectShelfStock(page: Page, battery: CounterBattery, expected: number): Promise<void> {
  expect(await shelfStock(page, battery)).toBe(expected);
}

async function expectTheMoneyLeft(page: Page, before: readonly string[], amount: string,
  sequence: number): Promise<void> {
  await openDrawer(page);
  const added = (await bookIDs(page)).filter(id => !before.includes(id));
  expect(added).toHaveLength(1);
  const row = bookOfPeriod(page).locator(`tr[data-movement-id="${added[0]}"]`);
  await expect(row.locator('td').nth(1)).toHaveText('Devolución');
  await expect(row.locator('td').nth(4)).toHaveText(`\u2212 ${money(amount)}`);
  await expect(row.locator('td').nth(2)).toHaveText(new RegExp(`venta 0*${sequence}$`));
}

async function sellOne(page: Page, battery: CounterBattery, serial: string,
  customer: CounterCustomer): Promise<void> {
  await openCounter(page);
  await addBattery(page, battery);
  await writeSerial(page, battery, serial);
  await writeWarranty(page, battery, 12);
  await payCash(page, battery.suggestedPrice);
  await fillCustomer(page, customer);
  await expect(chargeButton(page)).toBeEnabled();
  await chargeButton(page).click();
  await confirmCharge(page);
  await expect(issuedPanel(page)).toBeVisible();
  await expect(counterProblem(page)).toHaveCount(0);
}

test('la cancelación: la venta entera vuelve al stock, la plata al cajón y la garantía se anula',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeSellableBattery({ branch, warehouse });
    const customer = arrangeCustomer('cancelacion');
    const serial = uniqueSerial('DEMO');

    // The stock the shelf holds before selling: the number the return has to restore.
    const stockBefore = await shelfStock(page, battery);

    await openCounter(page);
    await shot(page, '01-mostrador-gondola');

    await sellOne(page, battery, serial, customer);
    await shot(page, '02-venta-registrada');
    const sale = await saleOf(branch, customer);
    expect(sale.total).toBe(battery.suggestedPrice);

    // One unit left the branch.
    await expectShelfStock(page, battery, stockBefore - 1);

    // The drawer before returning: the return must add a movement of its own, not change the sale's.
    await openDrawer(page);
    const bookBefore = await bookIDs(page);

    await openHistory(page);
    await page.getByLabel('Buscar venta').fill(sale.warranty_number);
    const row = historyRow(page, sale.branch_sequence);
    await expect(row).toBeVisible();
    await shot(page, '03-historial-fila-vendida');

    const dialog = await openReturn(page, sale.branch_sequence);
    await expect(returnChoice(dialog).getByRole('radio', { name: 'Devolución total (cancelación)' }))
      .toBeChecked();
    await expect(returnMoney(dialog, 'Plata que vuelve')).toHaveText(money(sale.total));
    await shot(page, '04-modal-devolver-total');

    await returnMotive(dialog).fill('El cliente devuelve la batería completa');
    await returnConfirm(dialog, 'cancelacion').click();
    await expect(returnNotice(page)).toContainText('la venta quedó devuelta entera');
    await shot(page, '05-devolucion-registrada');

    await expect(row.getByText('Devuelta', { exact: true })).toBeVisible();
    await expect(returnButton(page, sale.branch_sequence)).toHaveCount(0);
    await shot(page, '06-fila-devuelta-sin-boton');

    // La unidad volvió a la góndola de la sucursal: el inventario publica el número de antes.
    await expectShelfStock(page, battery, stockBefore);
    await shot(page, '07-inventario-con-la-unidad-devuelta');

    // La plata salió del cajón: un movimiento DEVOLUCIÓN, con su signo y la venta que lo originó.
    await expectTheMoneyLeft(page, bookBefore, sale.total, sale.branch_sequence);
    await shot(page, '08-caja-pago-de-devolucion');

    // La garantía murió con la unidad: el PDF ya no se sirve.
    const warranty = await branch.request.get(`/api/sales/${sale.id}/warranty.pdf`);
    expect(warranty.status()).toBe(410);
    expect(((await warranty.json()) as { error?: string }).error).toBe('warranty_cancelled');

    // El serial quedó libre: la misma batería se vende otra vez.
    const again = arrangeCustomer('reventa');
    await sellOne(page, battery, serial, again);
    const resold = await saleOf(branch, again);
    expect(resold.branch_sequence).not.toBe(sale.branch_sequence);
    await shot(page, '09-reventa-del-mismo-serial');
  });

test('la devolución parcial: vuelve una unidad de dos, con la plata de esa unidad',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeSellableBattery({ branch, warehouse });
    const customer = arrangeCustomer('parcial');

    const stockBefore = await shelfStock(page, battery);

    await openCounter(page);
    await addBattery(page, battery);
    await addUnit(page, battery);
    const serials = [uniqueSerial('DEMO'), uniqueSerial('DEMO')];
    for (const [index, serial] of serials.entries()) {
      await writeSerial(page, battery, serial, index + 1);
    }
    for (const index of [1, 2]) await writeWarranty(page, battery, 12, index);
    await payCash(page, lineTotal(battery, 2));
    await fillCustomer(page, customer);
    await expect(counterCart(page).getByLabel(`Cantidad de ${battery.label}`)).toHaveValue('2');
    await chargeButton(page).click();
    await confirmCharge(page);
    await expect(issuedPanel(page)).toBeVisible();
    await shot(page, '10-dos-unidades-vendidas');

    const sale = await saleOf(branch, customer);
    expect(sale.total).toBe(lineTotal(battery, 2));

    // The two units left the branch: the shelf that said 40 now says 38.
    await expectShelfStock(page, battery, stockBefore - 2);

    await openDrawer(page);
    const bookBefore = await bookIDs(page);

    await openHistory(page);
    await page.getByLabel('Buscar venta').fill(sale.warranty_number);
    const row = historyRow(page, sale.branch_sequence);
    await expect(row).toBeVisible();

    const dialog = await openReturn(page, sale.branch_sequence);
    await returnChoice(dialog).getByRole('radio', { name: 'Devolución parcial' }).check();
    await expect(dialog.getByText('2 de 2 por devolver')).toBeVisible();
    await returnQuantity(dialog, `${battery.brand} ${battery.model}`).fill('1');
    // La plata que vuelve es la de una batería, no la de la venta.
    await expect(returnMoney(dialog, 'Plata que vuelve')).toHaveText(money(battery.suggestedPrice));
    await shot(page, '11-modal-devolucion-parcial');

    await returnMotive(dialog).fill('El cliente devuelve una de las dos baterías');
    await returnConfirm(dialog, 'devolucion').click();
    await expect(dialog).toBeHidden();
    await shot(page, '12-devolucion-parcial-registrada');

    await expect(row.getByText('Devolución parcial')).toBeVisible();
    await expect(returnButton(page, sale.branch_sequence)).toBeVisible();

    const remaining = await openReturn(page, sale.branch_sequence);
    await expect(remaining.getByText('1 de 2 por devolver')).toBeVisible();
    await expect(returnMoney(remaining, 'Ya devuelto')).toHaveText(money(battery.suggestedPrice));
    await shot(page, '13-modal-lo-que-queda');
    await remaining.getByRole('button', { name: 'Cancelar' }).click();
    await expect(remaining).toBeHidden();

    // Una de las dos volvió a la góndola: el inventario publica una menos que antes de vender.
    await expectShelfStock(page, battery, stockBefore - 1);

    // Y la plata salió del cajón por una sola unidad, no por la venta entera.
    await expectTheMoneyLeft(page, bookBefore, battery.suggestedPrice, sale.branch_sequence);
    await shot(page, '14-caja-devolucion-parcial');
  });
