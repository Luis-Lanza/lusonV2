import { describe, expect, it } from 'vitest';
import {
  addQuoted, belowSuggested, belowSuggestedAmount, changeQuotedQuantity, defaultValidDays,
  lineSubtotal, prepareQuote, prepareVoidQuote, proformaDay, quoteAmountMessage, quoteBranchMessage,
  quoteEmptyMessage, quoteMinimumQuantityMessage, quoteQuantityMessage, quoteTotal, quoteValidityMessage,
  quoteVoidMotiveMessage, quoteVoidNoteMessage, quoteVoidMotiveRequired, quotePriceFloorMessage, setQuotedPrice,
  setQuotedQuantity, validityPassed, validityWindow, voidMotiveLabel, quoteStatusLabel,
  quoteCatalogAdmittedPageSizes, quoteCatalogPageSizes, quotePageSizes,
  quoteCapacityOptions, quotePolarityOptions,
  type QuotableEntry, type QuoteLine,
} from './model';
import { formatMoney, moneyCents, typedMoney } from '../../domains/pointOfSaleModel';

const entry = (overrides: Partial<QuotableEntry> = {}): QuotableEntry => ({
  catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
  priced: true, suggested_price: '96000.00', min_price: '85000.00', ...overrides,
});
const product = (overrides: Partial<QuotableEntry> = {}): QuotableEntry => ({
  catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada', detail: 'Envase 1 L',
  priced: true, suggested_price: '1500.00', min_price: '1200.00', ...overrides,
});
const add = (cart: readonly QuoteLine[], item: QuotableEntry) => {
  const edit = addQuoted(cart, item, 'Sucursal A');
  if (!edit.ok) throw new Error(edit.message);
  return edit.cart;
};
const lineOf = (cart: readonly QuoteLine[], id: number): QuoteLine => cart.find(line => line.catalog_entry_id === id)!;
const customer = { name: '  Ana Pérez ', phone: ' 700-00000 ', document: ' V-123 ' };

describe('the money of a quotation is the counter money', () => {
  it('shows, types and carries the same canonical amount the counter does', () => {
    const cart = add([], entry());
    expect(lineOf(cart, 1).unit_price_cents).toBe(9_600_000n);
    expect(formatMoney(lineOf(cart, 1).unit_price_cents)).toBe('Bs 96.000,00');
    expect(typedMoney(lineOf(cart, 1).unit_price_cents)).toBe('96.000,00');
    // The typed shape is the counter's: dot thousands, comma decimals, and never a float.
    const priced = setQuotedPrice(cart, 1, '87.500,25');
    expect(priced.ok && lineOf(priced.cart, 1).unit_price_cents).toBe(8_750_025n);
    // The wire is the contract's canonical text, which is what the body carries below.
    const prepared = prepareQuote(priced.ok ? priced.cart : [], customer, defaultValidDays, 2);
    expect(prepared.ok && prepared.input.lines[0].unit_price).toBe('87500.25');
  });

  it('adds an entry once, raises its quantity and counts the exact subtotal', () => {
    const once = add([], entry());
    const twice = add(once, entry());
    expect(twice).toHaveLength(1);
    expect(lineOf(twice, 1).quantity).toBe(2);
    expect(lineSubtotal(lineOf(twice, 1))).toBe(19_200_000n);
    const withProduct = add(twice, product());
    expect(quoteTotal(withProduct)).toBe(19_200_000n + 150_000n);
    expect(formatMoney(quoteTotal(withProduct))).toBe('Bs 193.500,00');
  });

  it('refuses a quantity outside the contract and never drops a line under one unit', () => {
    const cart = add([], entry());
    expect(setQuotedQuantity(cart, 1, 0)).toEqual({ ok: false, message: quoteQuantityMessage });
    expect(setQuotedQuantity(cart, 1, 1_000_001)).toEqual({ ok: false, message: quoteQuantityMessage });
    expect(changeQuotedQuantity(cart, 1, -1)).toEqual({ ok: false, message: quoteMinimumQuantityMessage });
    expect(setQuotedQuantity(cart, 1, 3)).toMatchObject({ ok: true });
  });

  it('refuses a price under the branch floor and keeps the previous one', () => {
    const cart = add([], entry());
    expect(setQuotedPrice(cart, 1, '84.999,99')).toEqual({
      ok: false, message: quotePriceFloorMessage(8_500_000n),
    });
    expect(setQuotedPrice(cart, 1, '84.999,99').ok).toBe(false);
    expect(lineOf(cart, 1).unit_price_cents).toBe(9_600_000n);
    expect(setQuotedPrice(cart, 1, 'no es un monto')).toEqual({ ok: false, message: quoteAmountMessage });
    // At the floor is admitted: the minimum is a floor, never a margin.
    const floor = setQuotedPrice(cart, 1, '85.000,00');
    expect(floor.ok && lineOf(floor.cart, 1).unit_price_cents).toBe(8_500_000n);
  });

  it('warns below the suggested price without refusing the line', () => {
    const cart = add([], entry());
    const lower = setQuotedPrice(cart, 1, '90.000,00');
    const line = lineOf(lower.ok ? lower.cart : cart, 1);
    expect(belowSuggested(line)).toBe(true);
    expect(belowSuggestedAmount(line)).toBe(600_000n);
    expect(belowSuggested(lineOf(add([], entry({ suggested_price: '85000.00', min_price: '85000.00' })), 1))).toBe(false);
  });

  it('refuses an entry the branch holds no price for, and names the branch', () => {
    const edit = addQuoted([], entry({ priced: false, suggested_price: null, min_price: null }), 'Sucursal B');
    expect(edit).toEqual({ ok: false, message: `Sin precio en Sucursal B. No se puede cotizar hasta que el Almacén lo cargue.` });
  });
});

describe('the validity of a quotation always ends', () => {
  it('previews the issue and expiry days in Bolivia', () => {
    expect(validityWindow(15, new Date('2026-12-06T12:00:00Z')))
      .toEqual({ issued: '06/12/2026', expires: '21/12/2026' });
    // 02:00Z is still the previous evening in La Paz: the day is the branch's, not the device's.
    expect(validityWindow(15, new Date('2026-12-07T02:00:00Z')))
      .toEqual({ issued: '06/12/2026', expires: '21/12/2026' });
  });

  it('counts the expiry on the calendar, across months and leap years', () => {
    expect(validityWindow(15, new Date('2026-12-25T12:00:00Z')).expires).toBe('09/01/2027');
    expect(validityWindow(10, new Date('2028-02-20T12:00:00Z')).expires).toBe('01/03/2028');
    expect(validityWindow(1, new Date('2026-12-31T12:00:00Z')).expires).toBe('01/01/2027');
    expect(() => validityWindow(0, new Date('2026-12-06T12:00:00Z'))).toThrow();
    expect(() => validityWindow(366, new Date('2026-12-06T12:00:00Z'))).toThrow();
  });

  it('renders a server timestamp as its day and knows when it passed', () => {
    expect(proformaDay('2026-12-31T10:30:00Z')).toBe('31/12/2026');
    expect(proformaDay('2027-01-01T02:30:00Z')).toBe('31/12/2026');
    expect(proformaDay('no es una fecha')).toBe('Fecha no disponible');
    expect(validityPassed('2026-12-31T10:30:00Z', new Date('2026-12-31T10:30:01Z'))).toBe(true);
    expect(validityPassed('2026-12-31T10:30:00Z', new Date('2026-12-31T10:29:59Z'))).toBe(false);
  });
});

describe('the body the quotation sends', () => {
  it('carries the branch, the validity, the client and the lines and nothing the server decides', () => {
    const cart = add(add([], entry()), product());
    const prepared = prepareQuote(cart, customer, 30, 2);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(Object.keys(prepared.input).sort()).toEqual(['branch_id', 'customer', 'lines', 'valid_days']);
    expect(prepared.input).toEqual({
      branch_id: 2, valid_days: 30,
      customer: { name: 'Ana Pérez', phone: '700-00000', document: 'V-123' },
      lines: [{ catalog_entry_id: 1, quantity: 1, unit_price: '96000.00' },
        { catalog_entry_id: 9, quantity: 1, unit_price: '1500.00' }],
    });
    // The number, the frozen minimum, the subtotal, the total, the status and the actor are the
    // server's, so no key of the body can name them (S7, S8, S13).
    for (const forbidden of ['number', 'min_price', 'minimum', 'subtotal', 'total', 'status', 'actor',
      'created_by_account_id', 'origin_location_id']) {
      expect(Object.hasOwn(prepared.input, forbidden)).toBe(false);
    }
    for (const line of prepared.input.lines) {
      expect(Object.keys(line).sort()).toEqual(['catalog_entry_id', 'quantity', 'unit_price']);
    }
    expect(prepared.total_cents).toBe(9_750_000n);
  });

  it('refuses an empty quotation, a missing branch, a bad validity and an empty name', () => {
    const cart = add([], entry());
    expect(prepareQuote([], customer, 15, 2)).toEqual({ ok: false, message: quoteEmptyMessage });
    expect(prepareQuote(cart, customer, 15, 1)).toEqual({ ok: false, message: quoteBranchMessage });
    expect(prepareQuote(cart, customer, 0, 2)).toEqual({ ok: false, message: quoteValidityMessage });
    expect(prepareQuote(cart, customer, 366, 2)).toEqual({ ok: false, message: quoteValidityMessage });
    expect(prepareQuote(cart, { ...customer, name: '   ' }, 15, 2)).toEqual({
      ok: false, message: 'Escribí el nombre del cliente: el papel lo imprime.',
    });
    expect(prepareQuote(cart, { ...customer, phone: 'x'.repeat(41) }, 15, 2)).toEqual({
      ok: false, message: 'El teléfono y el documento llevan como máximo 40 caracteres.',
    });
  });

  it('names the floor when a line sits under it, before anything leaves the screen', () => {
    const cart = add([], entry());
    const low: readonly QuoteLine[] = [{ ...lineOf(cart, 1), unit_price_cents: 8_400_000n }];
    expect(prepareQuote(low, customer, 15, 2)).toEqual({
      ok: false, message: quotePriceFloorMessage(8_500_000n),
    });
    expect(moneyCents('85000.00')).toBe(8_500_000n);
  });

  it('refuses a document whose money cannot be stored', () => {
    const cart = add([], entry({ suggested_price: '9999999999.99', min_price: '1.00' }));
    const twice = add(cart, product({ suggested_price: '9999999999.99', min_price: '1.00' }));
    const prepared = prepareQuote(twice, customer, 15, 2);
    expect(prepared).toEqual({
      ok: false,
      message: 'El total cotizado supera el máximo que un documento puede guardar: bajá las cantidades o los precios.',
    });
  });
});

describe('the annulment the operator states', () => {
  it('trims the motive and the note and carries nothing else', () => {
    const prepared = prepareVoidQuote('  El cliente no compró  ', '  Volvió al día siguiente  ');
    expect(prepared).toEqual({
      ok: true, input: { motive: 'El cliente no compró', note: 'Volvió al día siguiente' },
    });
    if (prepared.ok) expect(Object.keys(prepared.input).sort()).toEqual(['motive', 'note']);
  });

  it('refuses an empty motive and a note outside the bound', () => {
    expect(prepareVoidQuote('   ', '')).toEqual({ ok: false, message: quoteVoidMotiveRequired });
    expect(prepareVoidQuote('x'.repeat(201), '')).toEqual({ ok: false, message: quoteVoidMotiveMessage });
    expect(prepareVoidQuote('Motivo', 'x'.repeat(501))).toEqual({ ok: false, message: quoteVoidNoteMessage });
    expect(prepareVoidQuote('Motivo', '')).toMatchObject({ ok: true });
  });
});

describe('the paging of the catalogue and the history', () => {
  it('offers 25/50/100 for the catalogue while the history keeps 10/25/50', () => {
    expect(quoteCatalogPageSizes).toEqual([25, 50, 100]);
    expect(quoteCatalogAdmittedPageSizes).toEqual([10, 25, 50, 100]);
    expect(quotePageSizes).toEqual([10, 25, 50]);
  });
});

describe('the catalogue filters of the quotation screen', () => {
  it('derives the capacity options of the page numerically and keeps a chosen value that left it', () => {
    expect(quoteCapacityOptions([
      { capacity_ah: '100' }, { capacity_ah: '35' }, { capacity_ah: null },
      { capacity_ah: '6.5' }, { capacity_ah: '35' },
    ], '')).toEqual(['6.5', '35', '100']);
    // A capacity the operator chose stays selectable even when the current page holds none of it.
    expect(quoteCapacityOptions([{ capacity_ah: '35' }, { capacity_ah: null }], '54'))
      .toEqual(['35', '54']);
    expect(quoteCapacityOptions([], '')).toEqual([]);
  });

  it('offers the same fixed L/R polarity labels Punto de venta uses', () => {
    expect(quotePolarityOptions).toEqual([
      { value: 'L', label: 'Izquierda [L]' },
      { value: 'R', label: 'Derecha [R]' },
    ]);
  });
});

describe('the words of the history', () => {
  it('states the server state and the motive of an annulled quote', () => {
    expect(quoteStatusLabel('issued')).toBe('Vigente');
    expect(quoteStatusLabel('voided')).toBe('Anulada');
    expect(voidMotiveLabel('El cliente no compró')).toBe('Motivo: El cliente no compró');
    expect(voidMotiveLabel('   ')).toBe('');
  });
});
