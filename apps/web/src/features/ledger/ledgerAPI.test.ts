import { describe, expect, it } from 'vitest';
import { ledgerPath, parseLedgerAnswer } from './api';
import { metricsInvalidResponseMessage } from '../../shared/metricsAPI';

/**
 * One answer of `GET /api/ledger` exactly as the server publishes it (`apps/api/docs/ledger.md`): the
 * window it was read for, the filter it applied, the page and the total of the whole filtered set, and one
 * cash entry -- the only kind T1 wired -- so every refusal below is one field away from a valid answer.
 */
const answer = () => ({
  window: { from: '2026-03-14T00:00:00-04:00', to: '2026-03-15T00:00:00-04:00', label: '14/03/2026' },
  filter: { branch: 2, branch_name: 'Sucursal A', kind: 'cash' },
  page: 1,
  page_size: 25,
  total: 1,
  lines: [{
    id: 'cash-118', at: '2026-03-14T18:42:10-04:00',
    branch: { id: 2, name: 'Sucursal A' },
    kind: 'cash', class: 'entry', concept: 'Gasto: pilas para la radio', author: 'sucursal-a',
    amount: '-25.50', quantity: null, unit: null, code: null, state: null,
  }],
});

/** The one line of the answer, replaced whole. */
const withLine = (line: Record<string, unknown>) => ({ ...answer(), lines: [line] });
const entry = () => answer().lines[0];

/** A document as the contract publishes it: a code, a state and no amount (S4). */
const document = (overrides: Record<string, unknown> = {}) => ({
  id: 'sale-88', at: '2026-03-14T18:04:00-04:00', branch: { id: 2, name: 'Sucursal A' },
  kind: 'sale', class: 'document', concept: 'Venta en efectivo', author: 'sucursal-a',
  amount: null, quantity: null, unit: null, code: 'V-2-000418', state: 'cancelled', ...overrides,
});

/** Every refusal is the same words: an answer this client cannot trust is refused whole (S3, S4). */
const refuse = (body: unknown) => () => parseLedgerAnswer(JSON.stringify(body));

describe('the ledger answer', () => {
  it('parses a well-formed answer and every published field survives unchanged', () => {
    expect(parseLedgerAnswer(JSON.stringify(answer()))).toEqual(answer());
  });

  it('parses a document line with its code and its state', () => {
    const body = { ...answer(), filter: { branch: 2, branch_name: 'Sucursal A', kind: 'all' },
      lines: [document()] };
    expect(parseLedgerAnswer(JSON.stringify(body))).toEqual(body);
  });

  // -------------------------------------------------------------------------------
  // The identities that make the screen honest, each refused whole when violated
  // -------------------------------------------------------------------------------

  it('refuses an entry that carries a code', () => {
    expect(refuse(withLine({ ...entry(), code: 'V-2-000418' }))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a document that carries an amount', () => {
    expect(refuse(withLine(document({ amount: '-25.50' })))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a document with no state', () => {
    expect(refuse(withLine(document({ state: null })))).toThrow(metricsInvalidResponseMessage);
  });

  it('parses a quantity entry and refuses the money shape beside it', () => {
    // T7: a stock entry states whole units with their unit and no amount, and the two shapes are never
    // confused -- an amount beside a quantity, a quantity in the money field, a missing unit and an
    // unknown unit are all refused whole.
    const entryQuantity = { ...entry(), id: 'adjustment-6', kind: 'adjustment',
      concept: 'Ajuste: Conteo del turno', amount: null, quantity: '4', unit: 'unit' };
    const body = { ...answer(), filter: { branch: 2, branch_name: 'Sucursal A', kind: 'all' },
      lines: [entryQuantity] };
    expect(parseLedgerAnswer(JSON.stringify(body))).toEqual(body);
    expect(refuse(withLine({ ...entryQuantity, amount: '4.00' }))).toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entryQuantity, unit: null }))).toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entryQuantity, unit: 'kg' }))).toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entryQuantity, quantity: '4.0' }))).toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entryQuantity, quantity: '-0' }))).toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entryQuantity, code: 'A-1' }))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a money entry that also carries a quantity', () => {
    expect(refuse(withLine({ ...entry(), quantity: '4', unit: 'unit' })))
      .toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entry(), unit: 'unit' }))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses an entry that states neither money nor a quantity, and one that states both', () => {
    // The two halves of the exclusive choice, on the side the server also enforces: an entry that says
    // nothing about what moved is not a fact, and one that claims money AND units would let a screen print
    // either of two numbers for one row.
    expect(refuse(withLine({ ...entry(), amount: null, quantity: null, unit: null })))
      .toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entry(), amount: '4.00', quantity: '4', unit: 'unit' })))
      .toThrow(metricsInvalidResponseMessage);
    // A quantity is not a document: a code beside it would make the line claim both classes at once.
    expect(refuse(withLine({ ...entry(), amount: null, quantity: '4', unit: 'unit', code: 'A-1' })))
      .toThrow(metricsInvalidResponseMessage);
    // The unit travels with the quantity and never alone.
    expect(refuse(withLine({ ...entry(), quantity: '4', unit: null })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses the signed zero amount', () => {
    expect(refuse(withLine({ ...entry(), amount: '-0.00' }))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses an amount that is not two decimals of one thousandth of the register', () => {
    expect(refuse(withLine({ ...entry(), amount: '12.5' }))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a line outside the window it was read for', () => {
    // The window is half-open: the instant it ends at does not belong to it.
    expect(refuse(withLine({ ...entry(), at: '2026-03-15T00:00:00-04:00' })))
      .toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entry(), at: '2026-03-13T23:59:59-04:00' })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses an instant that does not carry the Bolivia offset', () => {
    expect(refuse(withLine({ ...entry(), at: '2026-03-14T22:42:10Z' })))
      .toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entry(), at: '2026-03-14T18:42:10' })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a line whose branch is not the branch the filter names', () => {
    expect(refuse(withLine({ ...entry(), branch: { id: 3, name: 'Sucursal B' } })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a line whose kind is not the kind the filter names', () => {
    expect(refuse(withLine({ ...entry(), kind: 'sale' }))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a total smaller than the page it publishes', () => {
    expect(refuse({ ...answer(), total: 0 })).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a page size the contract does not publish', () => {
    expect(refuse({ ...answer(), page_size: 7 })).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses an extra key on the answer, on a line and on the branch', () => {
    expect(refuse({ ...answer(), balance: '0.00' })).toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entry(), reason: 'pilas' }))).toThrow(metricsInvalidResponseMessage);
    expect(refuse(withLine({ ...entry(), branch: { id: 2, name: 'Sucursal A', deleted_at: null } })))
      .toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a body that states one key twice', () => {
    // The two copies state different pages: the decoder's duplicate-key refusal is what stops the body
    // before either copy can be read.
    const raw = JSON.stringify(answer()).replace('"page":1', '"page":2,"page":1');
    expect(() => parseLedgerAnswer(raw)).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a concept that is not text', () => {
    expect(refuse(withLine({ ...entry(), concept: 42 }))).toThrow(metricsInvalidResponseMessage);
  });

  it('refuses a concept that carries a NUL', () => {
    expect(refuse(withLine({ ...entry(), concept: 'Gasto\u0000: pilas' })))
      .toThrow(metricsInvalidResponseMessage);
  });
});

describe('the ledger path', () => {
  it('round-trips its two instants through the query, percent-encoded as every client encodes them', () => {
    const path = ledgerPath({ branch: 'all', kind: 'all', window: 'range',
      from: '2026-03-14T00:00:00-04:00', to: '2026-03-16T00:00:00-04:00', page: 1, page_size: 25 });
    const params = new URL(path, 'http://localhost').searchParams;
    expect(params.get('from')).toBe('2026-03-14T00:00:00-04:00');
    expect(params.get('to')).toBe('2026-03-16T00:00:00-04:00');
    // The colons travel escaped, which is the spelling `URLSearchParams` and `encodeURIComponent` produce for
    // an RFC3339 instant. The server decodes the query before it judges it, and a test there pins that it
    // reads this spelling; the pair of tests is the contract.
    expect(path).toContain('from=2026-03-14T00%3A00%3A00-04%3A00');
    expect(path).toContain('to=2026-03-16T00%3A00%3A00-04%3A00');
  });

  it('omits the branch and the kind when the filter names every one of them', () => {
    const path = ledgerPath({ branch: 'all', kind: 'all', window: 'today', page: 1, page_size: 25 });
    expect(path).toBe('/api/ledger?window=today&page=1&page_size=25');
  });

  it('states the branch, the kind and the page it was asked for', () => {
    expect(ledgerPath({ branch: 2, kind: 'cash', window: 'week', page: 3, page_size: 25 }))
      .toBe('/api/ledger?branch=2&kind=cash&window=week&page=3&page_size=25');
  });

  it('refuses a range it cannot express instead of composing a request', () => {
    expect(() => ledgerPath({ branch: 'all', kind: 'all', window: 'range', page: 1, page_size: 25 }))
      .toThrow('Consulta del libro inválida.');
    expect(() => ledgerPath({ branch: 'all', kind: 'all', window: 'range',
      from: '2026-03-16T00:00:00-04:00', to: '2026-03-14T00:00:00-04:00', page: 1, page_size: 25 }))
      .toThrow('Consulta del libro inválida.');
    expect(() => ledgerPath({ branch: 'all', kind: 'all', window: 'range',
      from: '2026-03-14T00:00:00Z', to: '2026-03-16T00:00:00-04:00', page: 1, page_size: 25 }))
      .toThrow('Consulta del libro inválida.');
  });
});
