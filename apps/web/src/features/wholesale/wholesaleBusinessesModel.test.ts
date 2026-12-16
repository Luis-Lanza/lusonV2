import { describe, expect, it } from 'vitest';
import {
  matchesWholesaleBusinessCreate, matchesWholesaleBusinessEdit, matchesWholesaleRetirement,
  parseWholesaleBusiness,
  parseWholesaleBusinessesPage, parseWholesaleBusinessesError, parseWholesaleRetirementError,
  validWholesaleBusinessesQuery, validateWholesaleBusinessCreate, validateWholesaleBusinessEdit,
  wholesaleBusinessAddressMessage, wholesaleBusinessDocumentMessage, wholesaleBusinessNameMessage,
  wholesaleBusinessPhoneMessage, wholesaleBusinessUnchangedMessage, wholesaleBusinessesPath,
  wholesaleBusinessesPageSizes,
  wholesaleBusinessBalanceLabel, wholesaleBusinessRetirementPath, wholesaleBusinessPath,
  wholesaleRetirementRefusalMessage, type WholesaleBusiness, type WholesaleBusinessDraft,
} from './model';

// The contract's own shape: the record with its four fields, its retirement fact and
// the balance the database's view reports, as canonical money text.
const record = (overrides: Record<string, unknown> = {}) => ({
  id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
  address: 'Av. Principal 100', retired: false, retired_at: null, balance: '0.00', ...overrides,
});
const page = (businesses: readonly unknown[] = [record()], overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ businesses, page: 1, page_size: 10, total_businesses: businesses.length, ...overrides });
const business = (overrides: Partial<WholesaleBusiness> = {}): WholesaleBusiness =>
  Object.freeze({ id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
    address: 'Av. Principal 100', retired: false, retired_at: null, balance: '0.00', ...overrides });
const draft = (overrides: Partial<WholesaleBusinessDraft> = {}): WholesaleBusinessDraft => ({
  name: 'Distribuidora Norte', phone: '', document: '', address: '', ...overrides,
});

describe('the business registry page', () => {
  it('admits the contract shape and freezes it', () => {
    const parsed = parseWholesaleBusinessesPage(page());
    expect(parsed).toEqual({
      businesses: [{ id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
        address: 'Av. Principal 100', retired: false, retired_at: null, balance: '0.00' }],
      page: 1, page_size: 10, total_businesses: 1,
    });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.businesses)).toBe(true);
    expect(Object.isFrozen(parsed.businesses[0])).toBe(true);
  });

  it('keeps the balance exactly as the API sent it, including the canonical zero', () => {
    const parsed = parseWholesaleBusinessesPage(page([
      record({ id: 1, balance: '10000.00' }), record({ id: 2, balance: '0.00' }),
      record({ id: 3, balance: '9999999999.99' }),
    ]));
    expect(parsed.businesses.map(row => row.balance)).toEqual(['10000.00', '0.00', '9999999999.99']);
  });

  it.each([
    ['an empty optional text', { phone: '', document: '', address: '' }],
    ['a retired row with its moment', { retired: true, retired_at: '2026-11-04T10:00:00Z' }],
    ['the smallest identity', { id: 1 }],
  ])('accepts %s', (_name, overrides) => {
    expect(parseWholesaleBusinessesPage(page([record(overrides)])).businesses).toHaveLength(1);
  });

  it('admits an empty page beyond the last one', () => {
    expect(parseWholesaleBusinessesPage(JSON.stringify({ businesses: [], page: 3, page_size: 10, total_businesses: 20 })))
      .toMatchObject({ businesses: [], page: 3, page_size: 10, total_businesses: 20 });
  });

  it.each([
    ['the balance as a JSON number', page([record({ balance: 10000 })]), 'a number is never an amount'],
    ['a balance without cents', page([record({ balance: '10000' })]), 'money is canonical'],
    ['a negative balance', page([record({ balance: '-100.00' })]), 'a balance is never negative'],
    ['a padded balance', page([record({ balance: '0100.00' })]), 'money has no leading zero'],
    ['a retired row without its moment', page([record({ retired: true })]), 'retired_at is the fact'],
    ['a moment on an active row', page([record({ retired_at: '2026-11-04T10:00:00Z' })]), 'an active row has none'],
    ['a truncated moment', page([record({ retired: true, retired_at: '2026-11-04' })]), 'the moment is RFC3339'],
    ['a name with the spaces it was stored with', page([record({ name: ' Norte ' })]), 'stored text is trimmed'],
    ['an empty name', page([record({ name: '' })]), 'the name is mandatory'],
    ['a 121-character name', page([record({ name: 'a'.repeat(121) })]), 'the name is bounded'],
    ['a 41-character phone', page([record({ phone: '1'.repeat(41) })]), 'the phone is bounded'],
    ['a 41-character document', page([record({ document: 'd'.repeat(41) })]), 'the document is bounded'],
    ['a 201-character address', page([record({ address: 'a'.repeat(201) })]), 'the address is bounded'],
    ['a repeated identity', page([record(), record()]), 'an identity is unique in a page'],
    ['an active row after a retired one', page([record({ id: 1, retired: true, retired_at: '2026-11-04T10:00:00Z' }), record({ id: 2 })]), 'active first'],
    ['a page size the contract never serves', page([record()], { page_size: 20 }), 'the sizes are 10, 25 and 50'],
    ['a row of another page', page([record()], { page: 2, total_businesses: 5 }), 'the window is the total'],
    ['an unknown key', page([record({ balance_due: '0.00' })]), 'exact keys'],
    ['a missing total', JSON.stringify({ businesses: [], page: 1, page_size: 10 }), 'the total is stated'],
    ['a page number as text', page([record()], { page: '1' }), 'a page is a number'],
  ])('refuses %s', (_name, raw) => {
    expect(() => parseWholesaleBusinessesPage(raw)).toThrow();
  });
});

describe('one business record', () => {
  it('admits the created record with its zero balance', () => {
    expect(parseWholesaleBusiness(JSON.stringify(record()))).toEqual(record());
  });

  it('admits the retired record with its moment', () => {
    const retired = record({ retired: true, retired_at: '2026-11-04T10:00:00Z' });
    expect(parseWholesaleBusiness(JSON.stringify(retired))).toEqual(retired);
  });

  it('refuses a record that is neither active nor retired', () => {
    expect(() => parseWholesaleBusiness(JSON.stringify(record({ retired: true })))).toThrow();
    expect(() => parseWholesaleBusiness(JSON.stringify(record({ retired_at: '2026-11-04T10:00:00Z' })))).toThrow();
  });
});

describe('the frozen read path', () => {
  it('always states the page and the page size, and omits an empty search', () => {
    expect(wholesaleBusinessesPath({ search: '', page: 1, page_size: 10 }))
      .toBe('/api/wholesale/businesses?page=1&page_size=10');
    expect(wholesaleBusinessesPath({ search: 'Disco Norte', page: 2, page_size: 25 }))
      .toBe('/api/wholesale/businesses?search=Disco+Norte&page=2&page_size=25');
    expect(wholesaleBusinessesPath({ search: 'J-12345678-9', page: 1, page_size: 50 }))
      .toBe('/api/wholesale/businesses?search=J-12345678-9&page=1&page_size=50');
  });

  it.each([
    ['a page of zero', { search: '', page: 0, page_size: 10 }],
    ['a page beyond the maximum', { search: '', page: 1_000_001, page_size: 10 }],
    ['a fractional page', { search: '', page: 1.5, page_size: 10 }],
    ['a page size the contract never serves', { search: '', page: 1, page_size: 20 }],
    ['a search above the bound', { search: 'a'.repeat(129), page: 1, page_size: 10 }],
    ['a search with a NUL', { search: 'a\0b', page: 1, page_size: 10 }],
  ])('refuses %s', (_name, query) => {
    expect(validWholesaleBusinessesQuery(query)).toBe(false);
    expect(() => wholesaleBusinessesPath(query)).toThrow();
  });

  it('stays within its server cap of 50 after the catalogue page sizes widen', () => {
    expect(wholesaleBusinessesPageSizes).toEqual([10, 25, 50]);
    const query = { search: '', page: 1, page_size: 100 };
    expect(validWholesaleBusinessesQuery(query)).toBe(false);
    expect(() => wholesaleBusinessesPath(query)).toThrow();
    expect(() => parseWholesaleBusinessesPage(page([], { page_size: 100 }))).toThrow();
  });

  it('names one business and its retirement action', () => {
    expect(wholesaleBusinessPath(7)).toBe('/api/wholesale/businesses/7');
    expect(wholesaleBusinessRetirementPath(7)).toBe('/api/wholesale/businesses/7/retirement');
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => wholesaleBusinessPath(id)).toThrow();
      expect(() => wholesaleBusinessRetirementPath(id)).toThrow();
    }
  });
});

describe('the creation document', () => {
  it('sends the trimmed name and only the optional fields the operator typed', () => {
    const validation = validateWholesaleBusinessCreate(draft({
      name: '  Distribuidora Norte  ', phone: ' 555-1234 ', document: '', address: ' Av. Principal 100 ',
    }));
    expect(validation).toEqual({ valid: true, input: {
      name: 'Distribuidora Norte', phone: '555-1234', address: 'Av. Principal 100',
    } });
  });

  it('sends the name alone when nothing else was typed', () => {
    expect(validateWholesaleBusinessCreate(draft())).toEqual({ valid: true, input: { name: 'Distribuidora Norte' } });
  });

  it('refuses a missing or blank name with the name message', () => {
    for (const name of ['', '   ']) {
      expect(validateWholesaleBusinessCreate(draft({ name }))).toEqual({ valid: false, message: wholesaleBusinessNameMessage });
    }
  });

  it('refuses each field past its own bound', () => {
    expect(validateWholesaleBusinessCreate(draft({ name: 'a'.repeat(121) })))
      .toEqual({ valid: false, message: wholesaleBusinessNameMessage });
    expect(validateWholesaleBusinessCreate(draft({ phone: '1'.repeat(41) })))
      .toEqual({ valid: false, message: wholesaleBusinessPhoneMessage });
    expect(validateWholesaleBusinessCreate(draft({ document: 'd'.repeat(41) })))
      .toEqual({ valid: false, message: wholesaleBusinessDocumentMessage });
    expect(validateWholesaleBusinessCreate(draft({ address: 'a'.repeat(201) })))
      .toEqual({ valid: false, message: wholesaleBusinessAddressMessage });
  });

  it('refuses a value carrying a NUL', () => {
    expect(validateWholesaleBusinessCreate(draft({ phone: '55\0' }))).toEqual({ valid: false, message: wholesaleBusinessPhoneMessage });
  });
});

describe('the edit document', () => {
  const current = business({ phone: '555-1234', document: 'J-1', address: 'Calle 1' });

  it('states only the fields the operator changed', () => {
    expect(validateWholesaleBusinessEdit(current, draft({ name: current.name, phone: '555-9999',
      document: 'J-1', address: 'Calle 1' }))).toEqual({ valid: true, input: { phone: '555-9999' } });
    expect(validateWholesaleBusinessEdit(current, draft({ name: current.name, phone: '555-1234',
      document: 'J-1', address: 'Calle 2' }))).toEqual({ valid: true, input: { address: 'Calle 2' } });
  });

  it('states the empty value when the operator clears an optional field', () => {
    expect(validateWholesaleBusinessEdit(current, draft({ name: current.name, phone: '',
      document: 'J-1', address: 'Calle 1' }))).toEqual({ valid: true, input: { phone: '' } });
  });

  it('refuses an edit that states nothing', () => {
    expect(validateWholesaleBusinessEdit(current, draft({ name: current.name, phone: '555-1234',
      document: 'J-1', address: 'Calle 1' }))).toEqual({ valid: false, message: wholesaleBusinessUnchangedMessage });
  });

  it('refuses clearing the mandatory name', () => {
    expect(validateWholesaleBusinessEdit(current, draft({ name: ' ', phone: '555-1234',
      document: 'J-1', address: 'Calle 1' }))).toEqual({ valid: false, message: wholesaleBusinessNameMessage });
  });

  it('treats padding around a stored value as no change, because the record stores trimmed text', () => {
    expect(validateWholesaleBusinessEdit(current, draft({ name: current.name, phone: ' 555-1234 ',
      document: 'J-1', address: 'Calle 1' }))).toEqual({ valid: false, message: wholesaleBusinessUnchangedMessage });
  });
});

describe('the replies the screen admits as evidence', () => {
  it('admits a creation only when the record echoes the stated fields at zero balance', () => {
    expect(matchesWholesaleBusinessCreate({ name: 'Distribuidora Norte', phone: '555-1234' },
      business({ name: 'Distribuidora Norte', phone: '555-1234', balance: '0.00' }))).toBe(true);
    // A business that is created cannot owe anything and cannot be retired.
    expect(matchesWholesaleBusinessCreate({ name: 'Distribuidora Norte' }, business({ balance: '10000.00' }))).toBe(false);
    expect(matchesWholesaleBusinessCreate({ name: 'Distribuidora Norte' },
      business({ retired: true, retired_at: '2026-11-04T10:00:00Z' }))).toBe(false);
    expect(matchesWholesaleBusinessCreate({ name: 'Otro' }, business())).toBe(false);
  });

  it('admits an edit only when the record repeats every field the write stated', () => {
    expect(matchesWholesaleBusinessEdit({ phone: '555-1234' }, business({ phone: '555-1234' }))).toBe(true);
    // The client sends what it trimmed, so a padded echo is a different record.
    expect(matchesWholesaleBusinessEdit({ phone: '555-1234' }, business({ phone: ' 555-1234' }))).toBe(false);
    expect(matchesWholesaleBusinessEdit({ phone: '555-1234' }, business({ phone: '555-9999' }))).toBe(false);
    // A field the write did not state is not evidence about it, so it is never compared.
    expect(matchesWholesaleBusinessEdit({ phone: '555-1234' }, business({ phone: '555-1234', document: '' }))).toBe(true);
  });

  it('admits a retirement only as the retired record of the same business', () => {
    expect(matchesWholesaleRetirement(1, business({ retired: true, retired_at: '2026-11-04T10:00:00Z' }))).toBe(true);
    expect(matchesWholesaleRetirement(1, business())).toBe(false);
    expect(matchesWholesaleRetirement(2, business({ retired: true, retired_at: '2026-11-04T10:00:00Z' }))).toBe(false);
  });
});

describe('the refusals of the contract', () => {
  it('reads the house envelope for each admitted status', () => {
    expect(parseWholesaleBusinessesError('{"error":"forbidden"}', 403)).toBe('forbidden');
    expect(parseWholesaleBusinessesError('{"error":"unauthenticated"}', 401)).toBe('unauthenticated');
    expect(parseWholesaleBusinessesError('{"error":"service_unavailable"}', 503)).toBe('service_unavailable');
  });

  it('refuses an envelope outside the admitted statuses or code', () => {
    expect(() => parseWholesaleBusinessesError('{"error":"forbidden"}', 200)).toThrow();
    expect(() => parseWholesaleBusinessesError('{"error":"outstanding_balance"}', 404)).toThrow();
    expect(() => parseWholesaleBusinessesError('{"error":"forbidden","x":1}', 403)).toThrow();
  });

  it('names the balance of a refused retirement', () => {
    expect(parseWholesaleRetirementError('{"error":"outstanding_balance","business_id":3,"balance":"10000.00"}', 400))
      .toEqual({ code: 'outstanding_balance', businessId: 3, balance: '10000.00' });
  });

  it('keeps every other refusal of the retirement route as its own code', () => {
    expect(parseWholesaleRetirementError('{"error":"conflict"}', 409)).toEqual({ code: 'conflict', businessId: null, balance: null });
    expect(parseWholesaleRetirementError('{"error":"not_found"}', 404)).toEqual({ code: 'not_found', businessId: null, balance: null });
    expect(() => parseWholesaleRetirementError('{"error":"outstanding_balance","business_id":3}', 400)).toThrow();
    expect(() => parseWholesaleRetirementError('{"error":"outstanding_balance","business_id":3,"balance":10000}', 400)).toThrow();
  });
});

describe('the balance of a business', () => {
  it('names the state of the account, and never invents a missing amount', () => {
    expect(wholesaleBusinessBalanceLabel(business({ balance: '0.00' }))).toBe('Al día');
    expect(wholesaleBusinessBalanceLabel(business({ balance: '10000.00' }))).toBe('Con saldo');
    expect(wholesaleBusinessBalanceLabel(business({ balance: '0.00', retired: true, retired_at: '2026-11-04T10:00:00Z' })))
      .toBe('Retirado');
  });

  it('states the balance of a refused retirement with the amount it must settle', () => {
    expect(wholesaleRetirementRefusalMessage(3, '10000.00'))
      .toContain('no se retiró: debe $ 10.000');
    expect(wholesaleRetirementRefusalMessage(3, '1234.50'))
      .toContain('debe $ 1.234,50');
  });
});
