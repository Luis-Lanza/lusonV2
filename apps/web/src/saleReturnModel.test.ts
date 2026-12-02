import { describe, expect, it, vi } from 'vitest';
import type { VariantIdentity } from './model';
import { formatMoney } from './pointOfSaleModel';
import type { SaleDetail, SaleReturnStatus } from './salesAPI';
import {
  canonicalReturnReason, chosenReturnLines, newSaleReturnKey, returnAmountCents,
  saleReturnAttempt, saleReturnCompleteReason, saleReturnEmptySelectionMessage, saleReturnExpiredReason,
  saleReturnFailureIsFinal, saleReturnLineLabel, saleReturnMaxReason, saleReturnMessages, saleReturnOffer,
  saleReturnReasonMessage, saleReturnRefusal, saleReturnRowOffer, saleReturnRowPosition, saleReturnRowState,
  saleReturnSelectionMessage, saleReturnUnknownReason,
  sameSaleReturnIntent, wholeReturnCents,
} from './saleReturnModel';

/** The returns block of one sale: nothing came back yet, and the month is still open. */
const status = (overrides: Partial<SaleReturnStatus> = {}): SaleReturnStatus => ({
  returned_amount: '0.00',
  fully_returned: false,
  deadline: '2026-12-04T23:35:02Z',
  expired: false,
  lines: [
    { variant_id: 1, sold: 1, returned: 0, remaining: 1 },
    { variant_id: 3, sold: 2, returned: 0, remaining: 2 },
  ],
  units: [
    { variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: false },
    { variant_id: 3, ordinal: 1, serial_number: 'TOYO-9', returned: false },
    { variant_id: 3, ordinal: 2, serial_number: 'TOYO-10', returned: false },
  ],
  ...overrides,
});

/** The sale the modal reads the money from: the frozen price of every line (S14). */
const source = (): Pick<SaleDetail, 'total' | 'lines'> => ({
  total: '320000.00',
  lines: [
    {
      variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
      quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }],
    },
    {
      variant_id: 3, catalog_entry_id: 3, brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'R',
      quantity: 2, unit_price: '112000.00', min_price: '100000.00', subtotal: '224000.00',
      units: [{ serial_number: 'TOYO-9', warranty_months: null }, { serial_number: 'TOYO-10', warranty_months: 24 }],
    },
  ],
});

const productIdentity: VariantIdentity = {
  variant_id: 191, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L', battery: null,
  fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
};

describe('the return a row offers', () => {
  it('offers nothing when the server published no status for the sale', () => {
    // The key is additive: a read that predates it publishes no deadline and no expiration, so
    // the screen is not the authority for the window and does not offer the return (S5).
    expect(saleReturnOffer(null)).toEqual({ kind: 'none', reason: saleReturnUnknownReason });
  });

  it('offers nothing once the sale came back whole', () => {
    expect(saleReturnOffer(status({
      fully_returned: true, returned_amount: '320000.00',
      lines: [{ variant_id: 1, sold: 1, returned: 1, remaining: 0 }], units: [],
    }))).toEqual({ kind: 'none', reason: saleReturnCompleteReason });
  });

  it('offers nothing when the month of the sale is over', () => {
    expect(saleReturnOffer(status({ expired: true })))
      .toEqual({ kind: 'none', reason: saleReturnExpiredReason });
    // A sale that came back whole reads as returned and not as expired: that is what the client did.
    expect(saleReturnOffer(status({
      expired: true, fully_returned: true,
      lines: [{ variant_id: 1, sold: 1, returned: 1, remaining: 0 }], units: [],
    }))).toEqual({ kind: 'none', reason: saleReturnCompleteReason });
  });

  it('offers the whole sale or a part of it while nothing came back', () => {
    expect(saleReturnOffer(status())).toEqual({ kind: 'whole-or-part' });
  });

  it('offers only a part once a partial return was issued', () => {
    // S1: a cancellation is the only return of its sale, so after a partial return the counter
    // can only state the rest of the sale.
    expect(saleReturnOffer(status({
      returned_amount: '96000.00',
      lines: [{ variant_id: 1, sold: 1, returned: 1, remaining: 0 },
        { variant_id: 3, sold: 2, returned: 0, remaining: 2 }],
      units: [
        { variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: true },
        { variant_id: 3, ordinal: 1, serial_number: 'TOYO-9', returned: false },
        { variant_id: 3, ordinal: 2, serial_number: 'TOYO-10', returned: false },
      ],
    }))).toEqual({ kind: 'part-only' });
  });
});

describe('the money of a return', () => {
  it('computes the cents of the sale price of the chosen quantities', () => {
    expect(wholeReturnCents(source())).toBe(32_000_000n);
    expect(formatMoney(wholeReturnCents(source()))).toBe('Bs 320.000,00');
    expect(returnAmountCents(source(), [{ variant_id: 1, quantity: 1 }])).toBe(9_600_000n);
    expect(formatMoney(returnAmountCents(source(), [{ variant_id: 3, quantity: 1 }]))).toBe('Bs 112.000,00');
    expect(returnAmountCents(source(), [{ variant_id: 1, quantity: 1 }, { variant_id: 3, quantity: 2 }]))
      .toBe(32_000_000n);
    // Every chosen quantity of the whole sale adds up to the same money as the sale itself.
    expect(returnAmountCents(source(), [{ variant_id: 1, quantity: 1 }, { variant_id: 3, quantity: 2 }]))
      .toBe(wholeReturnCents(source()));
  });

  it('refuses a line, a quantity or a repetition the sale does not hold', () => {
    expect(() => returnAmountCents(source(), [])).toThrow();
    expect(() => returnAmountCents(source(), [{ variant_id: 9, quantity: 1 }])).toThrow();
    expect(() => returnAmountCents(source(), [{ variant_id: 1, quantity: 0 }])).toThrow();
    expect(() => returnAmountCents(source(), [{ variant_id: 1, quantity: 2 }])).toThrow();
    expect(() => returnAmountCents(source(), [{ variant_id: 1, quantity: 1.5 }])).toThrow();
    expect(() => returnAmountCents(source(), [{ variant_id: 1, quantity: 1 }, { variant_id: 1, quantity: 1 }]))
      .toThrow();
  });
});

describe('the quantities the counter chooses', () => {
  it('keeps only the lines that come back with units', () => {
    expect(chosenReturnLines(status(), { 1: '1', 3: '0' })).toEqual([{ variant_id: 1, quantity: 1 }]);
    expect(chosenReturnLines(status(), { 1: '', 3: '2' })).toEqual([{ variant_id: 3, quantity: 2 }]);
    expect(chosenReturnLines(status(), {})).toEqual([]);
    expect(chosenReturnLines(status(), { 1: ' 1 ' })).toEqual([{ variant_id: 1, quantity: 1 }]);
  });

  it('refuses a quantity the sale no longer holds or one that is not a whole number', () => {
    const exhausted = status({
      lines: [{ variant_id: 1, sold: 1, returned: 1, remaining: 0 }], units: [],
    });
    expect(() => chosenReturnLines(exhausted, { 1: '1' })).toThrow();
    expect(() => chosenReturnLines(status(), { 1: '3' })).toThrow();
    expect(() => chosenReturnLines(status(), { 1: '-1' })).toThrow();
    expect(() => chosenReturnLines(status(), { 1: '1,5' })).toThrow();
    expect(() => chosenReturnLines(status(), { 1: 'dos' })).toThrow();
  });

  it('names the rules the counter has to satisfy', () => {
    expect(saleReturnEmptySelectionMessage).toBe('Elegí al menos una unidad para devolver.');
    expect(saleReturnSelectionMessage)
      .toBe('Revisá las cantidades: cada línea lleva entre 0 y lo que queda por devolver.');
  });
});

describe('the motive of a return', () => {
  it('trims what the cashier wrote and keeps it between one and five hundred characters', () => {
    expect(saleReturnMaxReason).toBe(500);
    expect(canonicalReturnReason('  Cliente devuelve una batería  ')).toBe('Cliente devuelve una batería');
    expect(canonicalReturnReason('x'.repeat(saleReturnMaxReason))).toHaveLength(500);
  });

  it('refuses a blank or an oversized motive', () => {
    expect(() => canonicalReturnReason('')).toThrow();
    expect(() => canonicalReturnReason('   ')).toThrow();
    expect(() => canonicalReturnReason('x'.repeat(saleReturnMaxReason + 1))).toThrow();
  });

  it('names the rule in the counter words', () => {
    expect(saleReturnReasonMessage).toBe('El motivo es obligatorio: escribí entre 1 y 500 caracteres.');
  });
});

describe('one key per attempt', () => {
  it('mints a key the contract admits', () => {
    expect(newSaleReturnKey()).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    // The same randomness gives the same key, so a test can pin it.
    expect(newSaleReturnKey({ getRandomValues: array => array })).toBe('0'.repeat(32));
    expect(() => newSaleReturnKey(null as never)).toThrow();
  });

  it('keeps the key of a retry of the same intent and mints a new one for another intent', () => {
    let minted = 0;
    const mint = vi.fn(() => `k${(++minted).toString().padStart(2, '0')}`.padStart(32, '0'));
    const intent = {
      sale_id: 2, kind: 'devolucion' as const, reason: 'Cliente devuelve una batería',
      lines: [{ variant_id: 1, quantity: 1 }],
    };
    const first = saleReturnAttempt(null, intent, mint);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(first.operation_key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    // The same intent stated again is the same attempt: an uncertain retry replays the document (S16).
    const retry = saleReturnAttempt(first, { ...intent, lines: [{ variant_id: 1, quantity: 1 }] }, mint);
    expect(retry.operation_key).toBe(first.operation_key);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(sameSaleReturnIntent(first.intent, intent)).toBe(true);
    // Another reason, another kind, another sale or another set of lines is a fresh document.
    const changed = [
      { ...intent, reason: 'Cliente cambió de opinión' },
      { ...intent, kind: 'cancelacion' as const, lines: [] },
      { ...intent, sale_id: 3 },
      { ...intent, lines: [{ variant_id: 3, quantity: 1 }] },
    ];
    const keys = changed.map(next => saleReturnAttempt(first, next, mint).operation_key);
    expect(new Set(keys).size).toBe(changed.length);
    expect(keys).not.toContain(first.operation_key);
    expect(mint).toHaveBeenCalledTimes(changed.length + 1);
    expect(changed.some(next => sameSaleReturnIntent(first.intent, next))).toBe(false);
  });
});

describe('the row that reads itself as returned', () => {
  it('takes the row state from the page and never from a mutation of its own', () => {
    // T4/S15: the page publishes what the sale gave back, so the row reads itself as returned
    // after a reload or a change of section, with no memory of a return the screen registered.
    expect(saleReturnRowState({ returned_amount: '0.00', fully_returned: false, expired: false }, status()))
      .toEqual({ returned_amount: '0.00', fully_returned: false, expired: false });
    // A sale only ever returns more, so the row reads the larger of the two answers and the sale
    // that either of them says is whole is whole.
    expect(saleReturnRowState({ returned_amount: '0.00', fully_returned: false, expired: false },
      status({ returned_amount: '96000.00' })))
      .toEqual({ returned_amount: '96000.00', fully_returned: false, expired: false });
    expect(saleReturnRowState({ returned_amount: '320000.00', fully_returned: true, expired: false },
      status({ returned_amount: '96000.00' })))
      .toEqual({ returned_amount: '320000.00', fully_returned: true, expired: false });
    // A page published before the key leaves the detail's answer as the only one there is.
    const known = status();
    expect(saleReturnRowState(null, known)).toBe(known);
    expect(saleReturnRowState({ returned_amount: '0.00', fully_returned: false, expired: false }, null))
      .toEqual({ returned_amount: '0.00', fully_returned: false, expired: false });
  });

  it('closes the offer of a row whose month is over, from the page alone', () => {
    // S5: the page's own statement says the month is over, so the row stops offering the return
    // without opening the modal; a row inside its month keeps offering it, and a row of a page that
    // never published the fact keeps the offer it always made.
    expect(saleReturnRowState({ returned_amount: '0.00', fully_returned: false, expired: true }, null))
      .toEqual({ returned_amount: '0.00', fully_returned: false, expired: true });
    // The month is the detail's answer too, and a row only ever reads more of it.
    expect(saleReturnRowState({ returned_amount: '0.00', fully_returned: false, expired: false },
      status({ expired: true })))
      .toEqual({ returned_amount: '0.00', fully_returned: false, expired: true });
  });

  it('offers the return from the published state and stops when nothing is left', () => {
    expect(saleReturnRowOffer({ returned_amount: '0.00', fully_returned: false, expired: false }))
      .toEqual({ kind: 'whole-or-part' });
    expect(saleReturnRowOffer({ returned_amount: '96000.00', fully_returned: false, expired: false }))
      .toEqual({ kind: 'part-only' });
    expect(saleReturnRowOffer({ returned_amount: '320000.00', fully_returned: true, expired: false }))
      .toEqual({ kind: 'none', reason: saleReturnCompleteReason });
    // The month of the sale closes the offer of the row the same way the modal states it (S5).
    expect(saleReturnRowOffer({ returned_amount: '0.00', fully_returned: false, expired: true }))
      .toEqual({ kind: 'none', reason: saleReturnExpiredReason });
    // A sale that came back whole reads as returned and not as expired: that is what the client did.
    expect(saleReturnRowOffer({ returned_amount: '320000.00', fully_returned: true, expired: true }))
      .toEqual({ kind: 'none', reason: saleReturnCompleteReason });
    // A page published before the key says nothing about the return, so the row keeps offering the
    // modal, which reads the sale and refuses what it no longer holds (S13).
    expect(saleReturnRowOffer(null)).toEqual({ kind: 'whole-or-part' });
  });

  it('reads the tag of the row from the published money and what is left', () => {
    expect(saleReturnRowPosition({ returned_amount: '0.00', fully_returned: false, expired: false })).toBeNull();
    expect(saleReturnRowPosition({ returned_amount: '96000.00', fully_returned: false, expired: false }))
      .toBe('Devolución parcial');
    expect(saleReturnRowPosition({ returned_amount: '320000.00', fully_returned: true, expired: false }))
      .toBe('Devuelta');
    // A sale that came back whole reads as returned even when the month of the sale is over.
    expect(saleReturnRowPosition({ returned_amount: '96000.00', fully_returned: false, expired: true }))
      .toBe('Fuera de plazo');
    expect(saleReturnRowPosition({ returned_amount: '320000.00', fully_returned: true, expired: true }))
      .toBe('Devuelta');
    expect(saleReturnRowPosition(null)).toBeNull();
  });
});

describe('the words of a refusal', () => {
  it('says in Spanish why the return was refused, and that nothing was written', () => {
    expect(saleReturnMessages.return_window_closed).toContain('mes');
    expect(saleReturnMessages.return_window_closed).toContain('No se registró nada.');
    expect(saleReturnMessages.cancellation_only).toContain('devolución parcial');
    expect(saleReturnMessages.sale_without_units).toContain('series');
    expect(saleReturnMessages.drawer_insufficient).toContain('cajón');
    expect(saleReturnMessages.retry_conflict).toContain('clave');
    expect(saleReturnMessages.branch_frozen).toContain('rendición');
    expect(saleReturnMessages.service_unavailable).toContain('no está disponible');
    // Every code a return can answer has its own sentence, none of them empty.
    for (const message of Object.values(saleReturnMessages)) {
      expect(message.trim().length).toBeGreaterThan(20);
    }
  });

  it('names the battery the server refused, by its serial', () => {
    const claimed = saleReturnRefusal('unit_under_claim', { serial: 'ABC123' });
    expect(claimed).toContain('ABC123');
    expect(claimed).toContain('reclamo');
    expect(claimed).toContain('No se registró nada.');
    const returned = saleReturnRefusal('unit_already_returned', { serial: 'ABC124' });
    expect(returned).toContain('ABC124');
    expect(returned).toContain('una sola vez');
    // A refusal that could not name the serial says the same rule without inventing one.
    expect(saleReturnRefusal('unit_under_claim')).toBe(saleReturnMessages.unit_under_claim);
    expect(saleReturnRefusal('unit_under_claim', { serial: null })).toBe(saleReturnMessages.unit_under_claim);
    expect(saleReturnRefusal('unit_already_returned', { serial: '' })).toBe(saleReturnMessages.unit_already_returned);
  });

  it('names the line the counter has to fix', () => {
    expect(saleReturnRefusal('return_exceeds_remaining', { label: 'CAR NS40ZL' })).toContain('CAR NS40ZL');
    expect(saleReturnRefusal('return_exceeds_remaining', { label: 'CAR NS40ZL' }))
      .toContain('No se registró nada.');
    expect(saleReturnRefusal('return_exceeds_remaining')).toBe(saleReturnMessages.return_exceeds_remaining);
  });

  it('states which refusals leave nothing written and which may have written the document', () => {
    // An uncertain answer keeps the attempt, because the key may already hold the document (S16).
    expect(saleReturnFailureIsFinal('network')).toBe(false);
    expect(saleReturnFailureIsFinal('aborted')).toBe(false);
    expect(saleReturnFailureIsFinal('service_unavailable')).toBe(false);
    expect(saleReturnFailureIsFinal('invalid_response')).toBe(false);
    // A refusal of the server wrote nothing: the next attempt is a new intent with a new key.
    expect(saleReturnFailureIsFinal('retry_conflict')).toBe(true);
    expect(saleReturnFailureIsFinal('drawer_insufficient')).toBe(true);
    expect(saleReturnFailureIsFinal('not_found')).toBe(true);
    expect(saleReturnFailureIsFinal('invalid_request')).toBe(true);
  });
});

describe('the label of a line', () => {
  it('names a battery by its brand and model and a product by its shared identity', () => {
    expect(saleReturnLineLabel(source().lines[0])).toBe('CAR NS40ZL');
    expect(saleReturnLineLabel({ variant_id: 191, identity: productIdentity })).toBe('Agua acidulada');
    // A line that publishes neither keeps the sale legible with what it has.
    expect(saleReturnLineLabel({ variant_id: 7 })).toBe('variante 7');
  });
});
