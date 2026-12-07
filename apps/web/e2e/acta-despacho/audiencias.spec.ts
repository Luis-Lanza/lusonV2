import {
  actRecord, arrangeDispatchedBetweenBranches, arrangeDispatchedShipment, branchA, branchB, dispatchedBy,
  dispatcherOf, downloadAct, expect, expectActRefused, refusalBody, test, warehouseRole,
} from './harness';

/**
 * T6 · quién puede bajar el acta (odd/tasks/acta-de-despacho.md, S5).
 *
 * S5 nombra tres audiencias: la sucursal que entrega, la que recibe y el Almacén, que audita todo
 * despacho. Las tres bajan el acta sin límite de tiempo ni de veces, y bajan el mismo documento: los
 * mismos bytes, porque un acta no tiene una versión por lector.
 *
 * La única configuración en la que las tres son distintas es una solicitud entre dos sucursales: ahí el
 * Almacén no es ni el origen ni el destino y lee el despacho por su propia lectura de auditoría. La
 * prueba arma ese documento, lo despacha desde su origen y pide el acta con las tres sesiones.
 *
 * Después hace la simétrica con un envío de la sucursal al Almacén, donde sí sobra una sucursal: la que
 * no es parte recibe el mismo `404 not_found` que una transferencia que no existe —nunca un 403, que
 * confirmaría que el documento está ahí— y tampoco puede abrir su detalle. El rechazo se compara byte a
 * byte con el de una transferencia inventada.
 */
test('las tres audiencias bajan el mismo acta y una sucursal ajena no ve ni que la transferencia existe',
  async ({ api }) => {
    const origin = await api.as(branchB);
    const destination = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    // Una solicitud entre Sucursal A y Sucursal B: el Almacén no es parte y sin embargo audita el
    // despacho, que es la lectura propia del acta.
    const between = await arrangeDispatchedBetweenBranches({ origin, destination, warehouse }, 2);
    const record = await actRecord(origin, between.dispatched.id);
    // La cuenta que despachó es la del fixture, sin nombre visible: el acta la firma con su usuario (S3).
    const dispatcher = dispatchedBy(dispatcherOf(record));
    expect(dispatcher).toBe(branchB.username);

    const fromOrigin = await downloadAct(origin, record.id);
    expect(fromOrigin.status).toBe(200);
    expect(fromOrigin.contentType).toBe('application/pdf');
    expect(fromOrigin.disposition).toBe(`attachment; filename="acta-${record.reference}.pdf"`);
    expect(fromOrigin.paper).toContain(dispatcher);
    const fromDestination = await downloadAct(destination, record.id);
    expect(fromDestination.status).toBe(200);
    expect(fromDestination.contentType).toBe('application/pdf');
    const fromWarehouse = await downloadAct(warehouse, record.id);
    expect(fromWarehouse.status).toBe(200);
    expect(fromWarehouse.contentType).toBe('application/pdf');
    // Las tres audiencias bajan el mismo documento, no tres versiones del mismo hecho.
    expect(fromDestination.bytes.equals(fromOrigin.bytes)).toBe(true);
    expect(fromWarehouse.bytes.equals(fromOrigin.bytes)).toBe(true);

    // Y la sucursal que no es parte de un envío al Almacén no lo puede bajar.
    const delivery = await arrangeDispatchedShipment({ branch: origin, warehouse }, 2);
    const inside = await downloadAct(origin, delivery.dispatched.id);
    expect(inside.status).toBe(200);
    const outsider = await downloadAct(destination, delivery.dispatched.id);
    expectActRefused(outsider, 'Sucursal A no es parte del envío de Sucursal B al Almacén');

    // El rechazo es idéntico al de una transferencia que no existe: ni el estado, ni el cuerpo, ni el
    // tipo de contenido distinguen una transferencia invisible de una inventada.
    const unknown = await downloadAct(destination, '9223372036854775807');
    expect(unknown.status).toBe(404);
    expect(refusalBody(unknown)).toBe('{"error":"not_found"}');
    expect(outsider.paper).toBe(unknown.paper);
    expect(outsider.contentType).toBe(unknown.contentType);

    // Tampoco puede verla por el detalle de la transferencia: la misma respuesta, el mismo cuerpo.
    const hidden = await destination.request.get(`/api/transfers/${delivery.dispatched.id}`);
    expect(hidden.status()).toBe(404);
    expect(await hidden.text()).toBe(unknown.paper);

    // El almacén, que sí audita ese envío porque es su destino, la baja igual.
    const audited = await downloadAct(warehouse, delivery.dispatched.id);
    expect(audited.status).toBe(200);
    expect(audited.bytes.equals(inside.bytes)).toBe(true);
  });
