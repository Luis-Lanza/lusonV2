import { describe, expect, it } from 'vitest';
import { metricsInvalidResponseMessage } from '../../shared/metricsAPI';
import {
  parseWarehouseTransferAnswer, warehouseTransfersPath, type WarehouseTransferQuery,
} from './warehouseTransfersAPI';

/**
 * One answer of `GET /api/warehouse/transfers` exactly as the server publishes it
 * (`apps/api/docs/warehouse-transfer-audit.md`): the page, its size, the state the filter applied, the count
 * of the whole filtered set and one row that states every fact of S4 -- with the two all-branch fields of the
 * contract and no key this server does not write. Every refusal below is one field away from a valid answer.
 */
const answer = () => ({
  page: 1,
  page_size: 25,
  status: 'all',
  total_count: '2',
  records: [
    { id: '37', reference: 'TR-037', kind: 'request_stock', status: 'in_transit',
      origin_location_id: 3, origin_location_name: 'Sucursal B',
      destination_location_id: 2, destination_location_name: 'Sucursal A',
      created_at: '2026-12-07T15:04:05Z', dispatched_at: '2026-12-07T18:12:00Z',
      line_count: '2', units: '3' },
    // A transfer that never left publishes NO `dispatched_at` key at all -- never a null (S5).
    { id: '36', reference: 'TR-036', kind: 'request_stock', status: 'pending',
      origin_location_id: 1, origin_location_name: 'Almacén',
      destination_location_id: 2, destination_location_name: 'Sucursal A',
      created_at: '2026-12-07T14:30:00Z', line_count: '1', units: '1' },
  ],
});

const withRecord = (record: Record<string, unknown>) => ({ ...answer(), records: [record] });
const neverDispatched = () => answer().records[1];

/** Every refusal is the same words: an answer this client cannot trust is refused whole. */
const refuse = (body: unknown) => () => parseWarehouseTransferAnswer(JSON.stringify(body));

describe('the warehouse transfer audit answer', () => {
  it('parses a well-formed answer and every published field survives unchanged', () => {
    const parsed = parseWarehouseTransferAnswer(JSON.stringify(answer()));
    // The only reading this module adds: the omitted dispatch becomes the null the screen decides from, so
    // a row that never left and a row whose instant is stated are the same discriminant (S5).
    expect(parsed).toEqual({ ...answer(),
      records: [answer().records[0], { ...answer().records[1], dispatched_at: null }] });
    // The absent dispatch is read as null, which is the one reading the screen decides the acta from (S5).
    expect(parsed.records[1].dispatched_at).toBeNull();
  });

  it('accepts a page of a filter that applied one state, repeated by the answer', () => {
    const body = { ...answer(), status: 'received' };
    expect(parseWarehouseTransferAnswer(JSON.stringify(body)).status).toBe('received');
  });

  it('refuses an answer whose page repeats a state no transfer can be in', () => {
    expect(refuse({ ...answer(), status: 'all_known' })).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a page size the contract does not publish', () => {
    for (const size of [1, 20, 26, 100]) {
      expect(refuse({ ...answer(), page_size: size })).toThrow(metricsInvalidResponseMessage);
    }
  });

  it('refuses a page whose records are more than the total it states', () => {
    expect(refuse({ ...answer(), total_count: '1' })).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses the same transfer twice in one page', () => {
    const row = answer().records[1];
    expect(refuse({ ...answer(), total_count: '2', records: [row, row] }))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a row whose reference is not the identity it carries', () => {
    expect(refuse(withRecord({ ...neverDispatched(), reference: 'TR-37' })))
      .toThrow(metricsInvalidResponseMessage);
    expect(refuse(withRecord({ ...neverDispatched(), id: '36', reference: 'TR-036 ' })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a state outside the closed vocabulary, including the filter token itself', () => {
    for (const status of ['all', 'in-transit', 'sold', '']) {
      expect(refuse(withRecord({ ...neverDispatched(), status }))).toThrow(metricsInvalidResponseMessage);
    }
  });

  it('refuses a kind this domain does not write', () => {
    expect(refuse(withRecord({ ...neverDispatched(), kind: 'return' })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a transfer that states the same location as origin and destination', () => {
    expect(refuse(withRecord({ ...neverDispatched(), destination_location_id: 1 })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses an instant the transfer DTOs never publish, and a day without an hour', () => {
    for (const created_at of ['2026-12-07T14:30:00-04:00', '2026-12-07', '2026-12-07T14:30:00',
      '2026-02-30T14:30:00Z']) {
      expect(refuse(withRecord({ ...neverDispatched(), created_at }))).toThrow(metricsInvalidResponseMessage);
    }
  });

  it('refuses a dispatch instant that is not an instant', () => {
    expect(refuse(withRecord({ ...neverDispatched(), dispatched_at: 'ayer' })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a count published as a number, padded, signed or fractional', () => {
    for (const [key, value] of [['line_count', 2], ['line_count', '02'], ['units', '-1'],
      ['units', '1.5'], ['units', '']] as const) {
      expect(refuse(withRecord({ ...neverDispatched(), [key]: value })))
        .toThrow(metricsInvalidResponseMessage);
    }
  });

  it('refuses a row that carries a key this contract does not publish', () => {
    expect(refuse(withRecord({ ...neverDispatched(), acta_available: true })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses an answer whose records are not a list, and a body with a duplicated key', () => {
    expect(refuse({ ...answer(), records: 'none' })).toThrow(metricsInvalidResponseMessage);
    expect(() => parseWarehouseTransferAnswer(
      '{"page":1,"page_size":25,"status":"all","total_count":"0","total_count":"1","records":[]}'))
      .toThrow(metricsInvalidResponseMessage);
  });
});

describe('the path of one audit read', () => {
  const query = (overrides: Partial<WarehouseTransferQuery> = {}): WarehouseTransferQuery => ({
    status: 'all', origin: 'all', destination: 'all', created_from: null, created_until: null,
    dispatched_from: null, dispatched_until: null, page: 1, page_size: 25, ...overrides,
  });

  it('states only the page when nothing is filtered', () => {
    expect(warehouseTransfersPath(query())).toBe('/api/warehouse/transfers?page=1&page_size=25');
  });

  it('states every filter the screen offers, in the contract spelling', () => {
    expect(warehouseTransfersPath(query({ status: 'in_transit', origin: 1, destination: 2,
      created_from: '2026-12-01', created_until: '2026-12-07', page: 2, page_size: 50 })))
      .toBe('/api/warehouse/transfers?status=in_transit&origin=1&destination=2'
        + '&created_from=2026-12-01&created_until=2026-12-07&page=2&page_size=50');
  });

  it('states the dispatch window as calendar days and never as an instant (S12)', () => {
    expect(warehouseTransfersPath(query({ dispatched_from: '2026-12-01',
      dispatched_until: '2026-12-07' })))
      .toBe('/api/warehouse/transfers?dispatched_from=2026-12-01&dispatched_until=2026-12-07'
        + '&page=1&page_size=25');
  });

  it('lets either end of the dispatch window stand alone, the other one staying open', () => {
    expect(warehouseTransfersPath(query({ dispatched_from: '2026-12-01' })))
      .toBe('/api/warehouse/transfers?dispatched_from=2026-12-01&page=1&page_size=25');
    expect(warehouseTransfersPath(query({ dispatched_until: '2026-12-01' })))
      .toBe('/api/warehouse/transfers?dispatched_until=2026-12-01&page=1&page_size=25');
  });

  it('accepts the same dispatch day at both ends, because both typed days are inclusive', () => {
    expect(warehouseTransfersPath(query({ dispatched_from: '2026-12-01',
      dispatched_until: '2026-12-01' })))
      .toBe('/api/warehouse/transfers?dispatched_from=2026-12-01&dispatched_until=2026-12-01'
        + '&page=1&page_size=25');
  });

  it('states both windows in one path without dropping either of them', () => {
    expect(warehouseTransfersPath(query({ created_from: '2026-12-01', created_until: '2026-12-07',
      dispatched_from: '2026-12-05', dispatched_until: '2026-12-06' })))
      .toBe('/api/warehouse/transfers?created_from=2026-12-01&created_until=2026-12-07'
        + '&dispatched_from=2026-12-05&dispatched_until=2026-12-06&page=1&page_size=25');
  });

  it('lets a range state one of its two ends alone', () => {
    expect(warehouseTransfersPath(query({ created_from: '2026-12-01' })))
      .toBe('/api/warehouse/transfers?created_from=2026-12-01&page=1&page_size=25');
    expect(warehouseTransfersPath(query({ created_until: '2026-12-01' })))
      .toBe('/api/warehouse/transfers?created_until=2026-12-01&page=1&page_size=25');
  });

  it('accepts the same day at both ends, because both typed days are inclusive', () => {
    expect(warehouseTransfersPath(query({ created_from: '2026-12-01', created_until: '2026-12-01' })))
      .toBe('/api/warehouse/transfers?created_from=2026-12-01&created_until=2026-12-01&page=1&page_size=25');
  });

  it('refuses a query it cannot express before it becomes a request', () => {
    for (const invalid of [query({ page: 0 }), query({ page: 1_000_001 }), query({ page_size: 20 }),
      query({ created_from: '2026-12-08', created_until: '2026-12-01' }),
      query({ created_from: '2026-02-30' }), query({ created_from: '07/12/2026' }),
      query({ created_from: '2026-12-01T00:00:00-04:00' }),
      // The dispatch pair takes the creation pair's own refusals, refusal for refusal (S12).
      query({ dispatched_from: '2026-12-08', dispatched_until: '2026-12-01' }),
      query({ dispatched_from: '2026-02-30' }), query({ dispatched_from: '07/12/2026' }),
      query({ dispatched_from: '2026-12-01T00:00:00-04:00' }),
      query({ dispatched_from: '2026-12-07T00:00:00-04:00',
        dispatched_until: '2026-12-07T00:00:00-04:00' }),
      query({ origin: 0 }),
      query({ origin: 32768 }), query({ destination: 1.5 })]) {
      expect(() => warehouseTransfersPath(invalid)).toThrow('Consulta de la auditoría de despachos inválida.');
    }
  });

  it('never states an instant for either window, whatever the range', () => {
    // The one assertion both pairs are held to: the query a window is written as carries whole calendar days,
    // so no composed instant can ever leave the browser -- the server places the days on the Bolivia calendar.
    for (const path of [
      warehouseTransfersPath(query({ created_from: '2026-12-01', created_until: '2026-12-07' })),
      warehouseTransfersPath(query({ dispatched_from: '2026-12-01', dispatched_until: '2026-12-07' })),
      warehouseTransfersPath(query({ created_from: '2026-12-01', dispatched_from: '2026-12-07' })),
    ]) {
      expect(path).not.toMatch(/(created|dispatched)_(from|until)=\d{4}-\d{2}-\d{2}T/);
      expect(path).toMatch(/\d{4}-\d{2}-\d{2}(?:&|$)/);
    }
  });
});
