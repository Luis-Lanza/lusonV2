import {
  actRecord, arrangeManyProducts, branchA, dispatchedBy, dispatcherOf, dispatchDirectShipment, downloadAct,
  expect, paperCounters, paperSheets, test, warehouseRole,
} from './harness';

/**
 * T6 · el acta de una transferencia larga (odd/tasks/acta-de-despacho.md, S11).
 *
 * Una transferencia admite hasta 190 líneas, así que el papel tiene que paginar. La prueba arma una
 * corrida de los 190 productos propios que el contrato admite, con su ingreso —los mismos actos de las
 * pantallas de catálogo, proveedores e ingresos—, el Almacén la envía completa a una sucursal y
 * despacha, y baja el acta.
 *
 * Sobre el PDF servido se afirma lo que el papel promete: está paginado, cada hoja numerada con su
 * «Página X de Y», las Y hojas del documento son exactamente las que el pie declara, cada número aparece
 * una sola vez y en orden, el título y el pie con la referencia se repiten en todas —una hoja suelta
 * sigue diciendo a qué transferencia pertenece— y cada una de las 190 líneas está impresa: ninguna se
 * perdió en un corte de página.
 */
test('una transferencia de muchas líneas produce un acta paginada con todas sus hojas numeradas',
  async ({ api }) => {
    const warehouse = await api.as(warehouseRole);
    const destination = await api.as(branchA);

    const long = await arrangeManyProducts(warehouse, 190);
    expect(long.lines.length).toBe(190);
    const record = await dispatchDirectShipment(warehouse, destination.locationId, long.lines);

    const paper = await downloadAct(warehouse, record.id);
    expect(paper.status).toBe(200);
    expect(paper.contentType).toBe('application/pdf');
    expect(paper.disposition).toBe(`attachment; filename="acta-${record.reference}.pdf"`);
    expect(paper.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    // El envío directo lo despacha el Almacén, cuya cuenta no tiene nombre visible: el acta la firma con
    // su usuario y nunca deja la línea del despachante vacía (S3).
    const dispatcher = dispatchedBy(dispatcherOf(await actRecord(warehouse, record.id)));
    expect(dispatcher).toBe(warehouseRole.username);
    expect(paper.paper).toContain(dispatcher);

    // El acta se paginó: las hojas del documento, el «Y» del pie y los números del pie coinciden.
    const sheets = paperSheets(paper.bytes);
    const counters = paperCounters(paper.bytes);
    expect(sheets).toBeGreaterThan(1);
    expect(counters.length).toBe(sheets);
    expect([...new Set(counters.map(counter => counter.total))]).toEqual([sheets]);
    expect(counters.map(counter => counter.page)).toEqual(
      Array.from({ length: sheets }, (_, index) => index + 1));

    // El título y el pie se repiten en cada hoja: una hoja separada del resto sigue diciendo qué
    // documenta. El pie nombra el acta, la ruta y el instante, así que aparece una vez por hoja.
    expect((paper.paper.match(/ACTA DE DESPACHO/g) ?? []).length).toBe(sheets);
    const footer = new RegExp('Acta de despacho ' + record.reference + ' · '
      + record.origin_location_name + ' a ' + record.destination_location_name, 'g');
    expect((paper.paper.match(footer) ?? []).length).toBe(sheets);
    for (const name of [record.origin_location_name, record.destination_location_name]) {
      expect(paper.paper).toContain(name);
    }

    // Y las 190 líneas están impresas: ninguna se quedó de un lado del corte de página.
    const missing = long.names.filter(name => !paper.paper.includes(name));
    expect(missing).toEqual([]);
  });
