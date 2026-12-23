import {
  addBatteryToCart, arrangeRunBattery, balance, branchA, branchB, branchBSession, chooseBatteryKind, expect,
  filterTransfers, openReview, openTransfer, openTransferList, origin, test, transferByReference, transferRecord,
  warehouseRole, warehouseSessionState, type Session, type TransferRecord,
} from './harness';
import { branchASession } from '../warranty/sessions';

/**
 * S10 · la reserva de una solicitud de sucursal al Almacén, vista por la pantalla y por el saldo.
 *
 * La SUC 1 pide por la pantalla una batería de esta corrida —marca, modelo y stock propios— y la
 * solicitud queda Pending con su stock ya reservado en Almacén: la revisión, el detalle y el saldo
 * lo dicen mientras el Almacén todavía no aprobó ni rechazó. La SUC 2 intenta pedir más de lo que
 * queda disponible y el servidor rechaza la creación completa con el mensaje de stock insuficiente,
 * sin crear una segunda solicitud. El rechazo del Almacén libera la reserva y devuelve el saldo del
 * origen a su línea base.
 */

test.use({ storageState: branchASession });

interface PendingList {
  readonly records: readonly {
    readonly destination_location_id: number;
    readonly items: readonly { readonly variant_id: number }[];
  }[];
  readonly total_count: string;
}

/** Las solicitudes pending que el contrato publica con esta variante y este destino. */
async function pendingForVariant(session: Session, variantId: number, destinationLocationId: number): Promise<number> {
  let count = 0;
  for (let page = 1; page <= 10; page += 1) {
    const reply = await session.request.get(`/api/transfers?page=${page}&page_size=25&status=pending`);
    if (reply.status() !== 200) throw new Error(`GET /api/transfers respondió ${reply.status()}: ${await reply.text()}`);
    const body = (await reply.json()) as PendingList;
    count += body.records.filter(record => record.destination_location_id === destinationLocationId
      && record.items.some(item => item.variant_id === variantId)).length;
    if (body.records.length === 0 || page * 25 >= Number(body.total_count)) break;
  }
  return count;
}

test('warehouse stock hold · la sucursal reserva stock al solicitar al Almacén y el rechazo del Almacén libera la reserva',
  async ({ page, browser, api }) => {
    const branch = await api.as(branchA);
    const otherBranch = await api.as(branchB);
    const warehouse = await api.as(warehouseRole);
    const battery = await arrangeRunBattery(warehouse, 6);
    const shelf = { kind: 'battery' as const, search: battery.model };
    const baseline = await balance(warehouse, warehouse.locationId, battery.line.variantId, shelf);
    const units = 4;
    const remaining = baseline.available - units;
    if (remaining <= 0) throw new Error(`Almacén no tiene ${units} unidades disponibles de ${battery.name}`);
    const overUnits = remaining + 1;
    const held = {
      existing: baseline.existing, reserved: baseline.reserved + units, available: baseline.available - units,
    };
    let reference = '';
    let pending: TransferRecord | undefined;

    // La SUC 2 prepara su revisión con el catálogo completo antes de que la SUC 1 reserve: su
    // carrito acepta una cantidad que, tras la reserva de la SUC 1, ya supera lo disponible.
    expect(await pendingForVariant(otherBranch, battery.line.variantId, branchB.locationId)).toBe(0);
    const otherContext = await browser.newContext({ baseURL: origin, storageState: branchBSession });
    try {
      const otherPage = await otherContext.newPage();
      await openTransferList(otherPage);
      await otherPage.getByRole('button', { name: 'Nueva transferencia' }).click();
      await chooseBatteryKind(otherPage);
      await expect(otherPage.getByLabel('Tipo de transferencia')).toHaveValue('requestWarehouse');
      await addBatteryToCart(otherPage, battery, battery.line, overUnits);
      const otherReview = await openReview(otherPage, false);
      await expect(otherReview.getByRole('row').filter({ hasText: battery.name }).locator('td[data-label="Cantidad a transferir"]'))
        .toHaveText(String(overUnits));

      // 1. La SUC 1 crea por la pantalla la solicitud al Almacén y su stock queda reservado desde ya.
      await openTransferList(page);
      await page.getByRole('button', { name: 'Nueva transferencia' }).click();
      await chooseBatteryKind(page);
      await expect(page.getByLabel('Tipo de transferencia')).toHaveValue('requestWarehouse');
      await expect(page.getByText('Requiere aprobación de Almacén · Reserva stock en Almacén al enviar la solicitud')).toBeVisible();
      await addBatteryToCart(page, battery, battery.line, units);
      const review = await openReview(page, false);
      await expect(review.getByText('Al enviar la solicitud se reserva su stock completo en Almacén. La aprobación solo confirma la solicitud, sin reservar de nuevo.')).toBeVisible();
      await expect(review.getByText('El servidor comprobará la disponibilidad al crear; si falta stock de alguna variante, rechazará la solicitud completa sin crear ni reservar nada. Un reintento con la misma solicitud puede devolver el registro original.')).toBeVisible();
      await expect(review).not.toContainText('Enviar la solicitud no reserva ni mueve stock.');
      await review.getByRole('button', { name: 'Enviar solicitud' }).click();

      const confirmed = page.getByRole('dialog', { name: 'Solicitud Pending confirmada' });
      await expect(confirmed).toBeVisible();
      await expect(confirmed.getByText('El servidor creó la solicitud.')).toBeVisible();
      await expect(confirmed.getByText('Estado: Pending · Pendiente de aprobación')).toBeVisible();
      const foundReference = /TR-[0-9]+/.exec(await confirmed.innerText())?.[0];
      if (foundReference === undefined) throw new Error('la confirmación de la solicitud no publica su referencia');
      reference = foundReference;

      pending = await transferByReference(branch, 'pending', reference);
      await expect(confirmed.getByText(`ID: ${pending.id}`)).toBeVisible();
      expect(pending.kind).toBe('request_stock');
      expect(pending.status).toBe('pending');
      expect(pending.creator_location_id).toBe(branch.locationId);
      expect(pending.origin_location_id).toBe(warehouse.locationId);
      expect(pending.destination_location_id).toBe(branch.locationId);
      expect(pending.approver_location_id).toBe(warehouse.locationId);
      expect(pending.decision_location_id).toBeUndefined();
      expect(pending.items.map(line => [line.variant_id, line.kind, line.quantity]))
        .toEqual([[battery.line.variantId, 'battery', String(units)]]);
      expect(await balance(warehouse, warehouse.locationId, battery.line.variantId, shelf)).toEqual(held);

      await confirmed.getByRole('button', { name: 'Ver detalle' }).click();
      const detail = page.getByRole('region', { name: 'Detalle de transferencia' });
      await expect(detail.getByRole('heading', { level: 1, name: reference })).toBeVisible();
      await expect(detail.getByText('Pendiente de aprobación', { exact: true })).toBeVisible();
      await expect(detail.getByText('Solicitud de stock', { exact: true })).toBeVisible();
      const route = detail.getByRole('note', { name: 'Ruta física' });
      await expect(route).toContainText('Almacén');
      await expect(route).toContainText(pending.destination_location_name);
      const products = detail.getByRole('region', { name: 'Productos solicitados' });
      await expect(products.getByRole('row').filter({ hasText: battery.name }).locator('td[data-label="Solicitadas"]'))
        .toHaveText(String(units));
      await expect(products).toContainText('Disponibilidad orientativa en Almacén. El stock de esta solicitud ya está reservado.');
      await expect(products).toContainText('La solicitud completa ya está reservada en Almacén desde su creación. La aprobación solo confirma la solicitud, sin reservar de nuevo ni mover stock.');
      await expect(products).toContainText('Pendiente de aprobación de Almacén.');
      await expect(products).not.toContainText('Al aprobar se reservan las cantidades');

      // 2. La SUC 2 envía la revisión ya preparada: el servidor ve la reserva de la SUC 1 y
      // rechaza la creación completa por stock insuficiente.
      await otherReview.getByRole('button', { name: 'Enviar solicitud' }).click();
      await expect(otherReview.getByRole('alert')).toHaveText('El servidor rechazó la creación por stock insuficiente. No confirmó una solicitud creada. Revisá la selección o reintentá la misma solicitud.');
      await expect(otherReview.getByRole('region', { name: 'Resultado confirmado' })).toHaveCount(0);
      await expect(otherPage.getByRole('dialog', { name: 'Solicitud Pending confirmada' })).toHaveCount(0);
    } finally {
      await otherContext.close();
    }
    if (pending === undefined) throw new Error('la solicitud pendiente no quedó registrada');
    expect(await pendingForVariant(otherBranch, battery.line.variantId, branchB.locationId)).toBe(0);
    expect(await balance(warehouse, warehouse.locationId, battery.line.variantId, shelf)).toEqual(held);

    // 3. El Almacén rechaza la solicitud pendiente: la reserva se libera y el saldo vuelve a su línea base.
    const warehouseContext = await browser.newContext({ baseURL: origin, storageState: warehouseSessionState });
    try {
      const warehousePage = await warehouseContext.newPage();
      await openTransferList(warehousePage);
      await filterTransfers(warehousePage, 'Pendientes');
      const row = warehousePage.getByRole('row').filter({ hasText: reference });
      await expect(row).toContainText('Pendiente de aprobación');
      await expect(row).toContainText('Aprobar o rechazar');
      await expect(row).toContainText('Requiere aprobación de: Almacén');

      const warehouseDetail = await openTransfer(warehousePage, pending);
      await expect(warehouseDetail.getByText('Pendiente de aprobación', { exact: true })).toBeVisible();
      const warehouseProducts = warehouseDetail.getByRole('region', { name: 'Productos solicitados' });
      await expect(warehouseProducts).toContainText('Disponibilidad orientativa en Almacén. El stock de esta solicitud ya está reservado.');
      await expect(warehouseProducts).toContainText('La solicitud completa ya está reservada en Almacén desde su creación. La aprobación solo confirma la solicitud, sin reservar de nuevo ni mover stock.');
      await warehouseDetail.getByRole('button', { name: 'Rechazar solicitud' }).click();

      const rejectDialog = warehousePage.getByRole('dialog', { name: 'Confirmar rechazo' });
      await expect(rejectDialog).toBeVisible();
      await expect(rejectDialog.getByText('Se rechazará la solicitud completa y se conservará el registro.')).toBeVisible();
      await expect(rejectDialog.getByText('Se liberará la reserva de la solicitud en Almacén. No se moverán existencias ni se modificarán otras reservas.')).toBeVisible();
      await expect(rejectDialog).not.toContainText('No se liberarán reservas ni se moverán existencias.');
      await rejectDialog.getByRole('button', { name: 'Confirmar rechazo' }).click();

      const rejectedDialog = warehousePage.getByRole('dialog', { name: 'Solicitud Rechazada confirmada' });
      await expect(rejectedDialog).toBeVisible();
      await expect(rejectedDialog.getByText('Solicitud rechazada correctamente. Se liberó la reserva de la solicitud en Almacén; no se movieron existencias.')).toBeVisible();
      await expect(rejectedDialog.getByText('Estado confirmado: Rechazada.')).toBeVisible();
      await rejectedDialog.getByRole('button', { name: 'Volver al detalle' }).click();
      const rejectedDetail = warehousePage.getByRole('region', { name: 'Detalle de transferencia' });
      await expect(rejectedDetail.getByText('Rechazada', { exact: true })).toBeVisible();
    } finally {
      await warehouseContext.close();
    }

    const record = await transferRecord(warehouse, pending.id);
    expect(record.status).toBe('rejected');
    expect(record.decision_location_id).toBe(warehouse.locationId);
    expect(record.decided_at).toBeDefined();
    expect(record.dispatched_at).toBeUndefined();
    expect(record.cancellation_location_id).toBeUndefined();
    expect(await balance(warehouse, warehouse.locationId, battery.line.variantId, shelf)).toEqual(baseline);
  });
