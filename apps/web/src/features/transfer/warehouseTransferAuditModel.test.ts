import { describe, expect, it } from 'vitest';
import type { WarehouseTransferRecord } from './warehouseTransfersAPI';
import {
  defaultWarehouseAuditSelection, warehouseActaState, warehouseAuditFiltering, warehouseAuditQuery,
  warehouseDispatchRangeLabel, warehouseDispatchRangeProblem, warehouseFilterSummary,
  warehouseKindName, warehouseListTitle, warehouseRangeLabel, warehouseRangeProblem,
  warehouseStatusMark, warehouseStatusName, warehouseStatusOptions, type WarehouseAuditSelection,
} from './warehouseTransferAuditModel';

/** One row of the audit, dispatched exactly when the case says so. */
const record = (overrides: Partial<WarehouseTransferRecord> = {}): WarehouseTransferRecord => ({
  id: '37', reference: 'TR-037', kind: 'request_stock', status: 'in_transit',
  origin_location_id: 3, origin_location_name: 'Sucursal B',
  destination_location_id: 2, destination_location_name: 'Sucursal A',
  created_at: '2026-12-07T15:04:05Z', dispatched_at: '2026-12-07T18:12:00Z',
  line_count: '2', units: '3', ...overrides,
});

const selection = (overrides: Partial<WarehouseAuditSelection> = {}): WarehouseAuditSelection =>
  ({ ...defaultWarehouseAuditSelection, ...overrides });

describe('the acta of one row (S5)', () => {
  it('is available for a dispatched transfer, in transit and received alike', () => {
    expect(warehouseActaState(record({ status: 'in_transit' }))).toEqual({ available: true });
    expect(warehouseActaState(record({ status: 'received' }))).toEqual({ available: true });
  });

  it('is unavailable without a dispatch instant, with the reason of its state', () => {
    const never = { dispatched_at: null } as const;
    expect(warehouseActaState(record({ status: 'pending', ...never })))
      .toEqual({ available: false, reason: 'Pendiente de aprobación' });
    expect(warehouseActaState(record({ status: 'approved', ...never })))
      .toEqual({ available: false, reason: 'Aprobada, sin despachar' });
    expect(warehouseActaState(record({ status: 'rejected', ...never })))
      .toEqual({ available: false, reason: 'Rechazada: nunca salió' });
    expect(warehouseActaState(record({ status: 'cancelled', ...never })))
      .toEqual({ available: false, reason: 'Se anuló sin despachar' });
  });

  it('is unavailable when the state contradicts the dispatch, and never prints a paper then', () => {
    for (const status of ['pending', 'approved', 'rejected', 'cancelled'] as const) {
      expect(warehouseActaState(record({ status })).available).toBe(false);
    }
    // In transit or received without the instant: the row cannot say it left, so there is no paper.
    for (const status of ['in_transit', 'received'] as const) {
      expect(warehouseActaState(record({ status, dispatched_at: null })))
        .toEqual({ available: false, reason: 'Sin la fecha de despacho registrada' });
    }
  });
});

describe('the words of the row', () => {
  it('names the six states in the register the selectors offer', () => {
    expect(warehouseStatusOptions.map(([value]) => value))
      .toEqual(['all', 'pending', 'approved', 'rejected', 'in_transit', 'received', 'cancelled']);
    expect(warehouseStatusName('cancelled')).toBe('Anulada');
    expect(warehouseStatusName('in_transit')).toBe('En tránsito');
  });

  it('marks each state with the pair the rest of the shell states for it', () => {
    expect(warehouseStatusMark('received')).toBe('ok');
    expect(warehouseStatusMark('approved')).toBe('approved');
    expect(warehouseStatusMark('in_transit')).toBe('transit');
    expect(warehouseStatusMark('rejected')).toBe('rejected');
    expect(warehouseStatusMark('pending')).toBe('quiet');
    expect(warehouseStatusMark('cancelled')).toBe('quiet');
  });

  it('names the three kinds with the words the acta already prints', () => {
    expect(warehouseKindName('request_stock')).toBe('Pedido de stock');
    expect(warehouseKindName('send_to_warehouse')).toBe('Envío al almacén');
    expect(warehouseKindName('direct_shipment')).toBe('Envío directo');
  });
});

describe('the read one selection names (S6, S7)', () => {
  it('asks for the first page of every branch and state by default', () => {
    expect(warehouseAuditQuery(defaultWarehouseAuditSelection)).toEqual({
      status: 'all', origin: 'all', destination: 'all', created_from: null, created_until: null,
      dispatched_from: null, dispatched_until: null, page: 1, page_size: 25,
    });
  });

  it('carries the typed days as calendar days, and an absent end stays open', () => {
    expect(warehouseAuditQuery(selection({ desde: '2026-12-01', hasta: '2026-12-07' })))
      .toMatchObject({ created_from: '2026-12-01', created_until: '2026-12-07' });
    expect(warehouseAuditQuery(selection({ desde: '2026-12-01' })))
      .toMatchObject({ created_from: '2026-12-01', created_until: null });
    expect(warehouseAuditQuery(selection({ hasta: '2026-12-07' })))
      .toMatchObject({ created_from: null, created_until: '2026-12-07' });
  });

  it('asks for nothing while the range cannot be read, and says why', () => {
    expect(warehouseAuditQuery(selection({ desde: '2026-12-08', hasta: '2026-12-01' }))).toBeNull();
    expect(warehouseAuditQuery(selection({ desde: '2026-02-30' }))).toBeNull();
    expect(warehouseRangeProblem(selection())).toBe('');
    expect(warehouseRangeProblem(selection({ desde: '2026-12-08', hasta: '2026-12-01' })))
      .toBe('La fecha de inicio no puede ser posterior a la de fin.');
    expect(warehouseRangeProblem(selection({ desde: 'ayer' })))
      .toBe('La fecha «desde» no es un día del calendario.');
    expect(warehouseRangeProblem(selection({ hasta: '2026-13-01' })))
      .toBe('La fecha «hasta» no es un día del calendario.');
  });

  it('accepts the same day at both ends, because both typed days are inclusive', () => {
    expect(warehouseAuditQuery(selection({ desde: '2026-12-07', hasta: '2026-12-07' })))
      .toMatchObject({ created_from: '2026-12-07', created_until: '2026-12-07' });
  });
});

describe('the dispatch window beside the creation window (S7, S12)', () => {
  it('carries the typed dispatch days as calendar days, and never an instant', () => {
    // The days travel exactly as typed: the server places them on the Bolivia calendar, so the screen
    // composes no instant of its own -- the same reading the creation pair already states.
    expect(warehouseAuditQuery(selection({ desdeDespacho: '2026-12-01', hastaDespacho: '2026-12-07' })))
      .toEqual({
        status: 'all', origin: 'all', destination: 'all',
        created_from: null, created_until: null,
        dispatched_from: '2026-12-01', dispatched_until: '2026-12-07',
        page: 1, page_size: 25,
      });
  });

  it('lets each end of the dispatch window stand alone, the other one staying open', () => {
    expect(warehouseAuditQuery(selection({ desdeDespacho: '2026-12-01' })))
      .toMatchObject({ dispatched_from: '2026-12-01', dispatched_until: null });
    expect(warehouseAuditQuery(selection({ hastaDespacho: '2026-12-07' })))
      .toMatchObject({ dispatched_from: null, dispatched_until: '2026-12-07' });
  });

  it('accepts the same dispatch day at both ends, because both typed days are inclusive', () => {
    expect(warehouseAuditQuery(selection({ desdeDespacho: '2026-12-07', hastaDespacho: '2026-12-07' })))
      .toMatchObject({ dispatched_from: '2026-12-07', dispatched_until: '2026-12-07' });
  });

  it('asks for nothing when the dispatch pair cannot be read, and says why', () => {
    expect(warehouseAuditQuery(selection({ desdeDespacho: '2026-12-08', hastaDespacho: '2026-12-01' })))
      .toBeNull();
    expect(warehouseAuditQuery(selection({ desdeDespacho: '2026-02-30' }))).toBeNull();
    expect(warehouseDispatchRangeProblem(selection())).toBe('');
    expect(warehouseDispatchRangeProblem(
      selection({ desdeDespacho: '2026-12-08', hastaDespacho: '2026-12-01' })))
      .toBe('La fecha de inicio del despacho no puede ser posterior a la de fin.');
    expect(warehouseDispatchRangeProblem(selection({ desdeDespacho: 'ayer' })))
      .toBe('La fecha «desde» del despacho no es un día del calendario.');
    expect(warehouseDispatchRangeProblem(selection({ hastaDespacho: '2026-13-01' })))
      .toBe('La fecha «hasta» del despacho no es un día del calendario.');
  });

  it('refuses a dispatch pair spelled as instants, even when both ends state the same instant', () => {
    // The contract reads whole Bolivia days; an instant is refused by the same path as a malformed day, and
    // two identical instants are not an empty window this screen could ever express (S12).
    expect(warehouseAuditQuery(selection({ desdeDespacho: '2026-12-07T00:00:00-04:00',
      hastaDespacho: '2026-12-07T00:00:00-04:00' }))).toBeNull();
    expect(warehouseDispatchRangeProblem(selection({ desdeDespacho: '2026-12-07T00:00:00-04:00',
      hastaDespacho: '2026-12-07T00:00:00-04:00' })))
      .toBe('La fecha «desde» del despacho no es un día del calendario.');
  });

  it('states both windows at once without clobbering either of them', () => {
    expect(warehouseAuditQuery(selection({ desde: '2026-12-01', hasta: '2026-12-07',
      desdeDespacho: '2026-12-05', hastaDespacho: '2026-12-06' })))
      .toMatchObject({ created_from: '2026-12-01', created_until: '2026-12-07',
        dispatched_from: '2026-12-05', dispatched_until: '2026-12-06' });
    // One end of one window alone is still one end: the other window stays open, not invented.
    expect(warehouseAuditQuery(selection({ desde: '2026-12-01', hastaDespacho: '2026-12-06' })))
      .toMatchObject({ created_from: '2026-12-01', created_until: null,
        dispatched_from: null, dispatched_until: '2026-12-06' });
    // A creation pair that cannot be read still refuses the whole read, dispatch window or not.
    expect(warehouseAuditQuery(selection({ desde: '2026-12-07', hasta: '2026-12-01',
      desdeDespacho: '2026-12-05' }))).toBeNull();
  });

  it('counts the dispatch window as a filter on and names it beside the creation one', () => {
    const nameOf = () => null;
    expect(warehouseAuditFiltering(selection({ desdeDespacho: '2026-12-05' }))).toBe(true);
    expect(warehouseAuditFiltering(selection({ hastaDespacho: '2026-12-05' }))).toBe(true);
    expect(warehouseFilterSummary(
      selection({ desdeDespacho: '2026-12-05', hastaDespacho: '2026-12-06' }), nameOf))
      .toEqual(['Despacho: 05/12/2026 – 06/12/2026']);
    // The two windows are named apart, so a reader never confuses one with the other.
    expect(warehouseFilterSummary(selection({ desde: '2026-12-01', hasta: '2026-12-07',
      desdeDespacho: '2026-12-05' }), nameOf))
      .toEqual(['Fechas: 01/12/2026 – 07/12/2026', 'Despacho: Desde el 05/12/2026']);
  });
});

describe('the head, the range and the filters in words', () => {
  it('labels the list with the range it was read for', () => {
    expect(warehouseListTitle(selection())).toBe('Todas las transferencias');
    expect(warehouseListTitle(selection({ desde: '2026-12-01', hasta: '2026-12-07' })))
      .toBe('Todas las transferencias · 01/12/2026 – 07/12/2026');
    expect(warehouseRangeLabel(selection({ desde: '2026-12-01' }))).toBe('Desde el 01/12/2026');
    expect(warehouseRangeLabel(selection({ hasta: '2026-12-07' }))).toBe('Hasta el 07/12/2026');
    expect(warehouseRangeLabel(selection())).toBe('');
  });

  it('knows whether any filter is on', () => {
    expect(warehouseAuditFiltering(selection())).toBe(false);
    expect(warehouseAuditFiltering(selection({ status: 'received' }))).toBe(true);
    expect(warehouseAuditFiltering(selection({ origin: 2 }))).toBe(true);
    expect(warehouseAuditFiltering(selection({ hasta: '2026-12-07' }))).toBe(true);
  });

  it('summarises the filters that are set, naming the branches the answer published', () => {
    const nameOf = (id: number) => (id === 1 ? 'Almacén' : id === 2 ? 'Sucursal A' : null);
    expect(warehouseFilterSummary(selection(), nameOf)).toEqual([]);
    expect(warehouseFilterSummary(
      selection({ status: 'in_transit', origin: 1, destination: 2, desde: '2026-12-01',
        hasta: '2026-12-07' }), nameOf))
      .toEqual(['Estado: En tránsito', 'Origen: Almacén', 'Destino: Sucursal A',
        'Fechas: 01/12/2026 – 07/12/2026']);
    // A branch no row of the page resolved is still named honestly, and never invented.
    expect(warehouseFilterSummary(selection({ origin: 9 }), nameOf))
      .toEqual(['Origen: la sucursal 9']);
  });
});

describe('the head of the list when only the dispatch window is stated (S7, S12)', () => {
  it('names the dispatch window it was read for', () => {
    const dispatchOnly = selection({ desdeDespacho: '2026-12-05', hastaDespacho: '2026-12-06' });
    expect(warehouseListTitle(dispatchOnly))
      .toBe('Todas las transferencias · despachadas 05/12/2026 – 06/12/2026');
    expect(warehouseDispatchRangeLabel(selection({ desdeDespacho: '2026-12-05' })))
      .toBe('Desde el 05/12/2026');
    expect(warehouseListTitle(selection({ desde: '2026-12-01', hasta: '2026-12-07',
      desdeDespacho: '2026-12-05' })))
      .toBe('Todas las transferencias · 01/12/2026 – 07/12/2026 · despachadas desde el 05/12/2026');
  });
});
