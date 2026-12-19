import {
  addBattery, arrangeCustomer, arrangeSellableBattery, branchA, chargeButton, confirmCharge, counterProblem, expect,
  fillCustomer,
  openCounter, payCash, salesSearch, test, uniqueSerial, warehouseRole, writeSerial, writeWarranty,
} from './harness';
import { closeEverything, ensureCommission, openClosing } from '../closings/harness';

/**
 * Una sucursal que está rindiendo no vende, y el mostrador lo dice: el congelamiento de la 035 (LC001)
 * es una negativa que el operador resuelve cerrando la rendición, no una caída del servicio.
 *
 * El defecto que esta prueba pina: el servidor publicaba ese rechazo como `503 service_unavailable`,
 * que en pantalla se lee «el servicio no está disponible». El mostrador no podía saber que la venta
 * estaba bloqueada por su propia rendición abierta, ni qué hacer al respecto. La negativa no escribe
 * nada: el historial de la sucursal no gana una venta con el cliente que la prueba tipeó.
 */

const branchLocationId = branchA.locationId;

test.afterEach(async ({ api }) => {
  // Pase lo que pase, la sucursal no queda congelada para el resto de la suite. Proponer el cierre
  // exige la tasa configurada en la sucursal (`409 commission_rate_missing` sin ella), y esta suite
  // no es la que la fija: se configura con la ruta del Almacén, como el resto de los cierres.
  const warehouse = await api.as(warehouseRole);
  const branch = await api.as(branchA);
  await ensureCommission(warehouse, branchLocationId);
  await closeEverything(warehouse, branch, branchLocationId);
});

test('la sucursal congelada por su rendición no vende, y lo dice sin culpar al servicio',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    // La góndola se arregla antes del congelamiento: la batería con precio y el cliente con el que
    // la prueba intenta cobrar no dependen del acto que se está probando.
    const battery = await arrangeSellableBattery({ branch, warehouse });
    const customer = arrangeCustomer('congelada');
    const serial = uniqueSerial('FRZ');

    // El Almacén abre la rendición: desde este instante la sucursal no opera.
    const document = await openClosing(warehouse, branchLocationId);
    expect(document.status).toBe('open');

    await openCounter(page);
    await addBattery(page, battery);
    await writeSerial(page, battery, serial);
    await writeWarranty(page, battery, 24);
    await payCash(page, battery.suggestedPrice);
    await fillCustomer(page, customer);
    await expect(chargeButton(page)).toBeEnabled();
    await chargeButton(page).click();
    await confirmCharge(page);

    // La pantalla nombra la causa y lo que la resuelve.
    const refusal = counterProblem(page);
    await expect(refusal).toContainText('La sucursal está congelada por una rendición abierta: '
      + 'no se vende hasta que la rendición se cierre. No se registró nada.');
    // El congelamiento nunca se lee como una caída del servicio.
    await expect(refusal).not.toContainText('El servicio no está disponible');

    // La negativa no escribió nada: ninguna venta de este cliente existe en el historial.
    expect((await salesSearch(branch, customer.name)).total_sales).toBe(0);
  });
