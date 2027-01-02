import { describe, expect, it, vi } from 'vitest';
import { closingRail, closingCorrectedAmounts, closingCorrectedCommission,
  closingCorrectedCounts, closingCorrectedMaterials } from './model';
import {
  ClosingAPIError, closingBoardPath, closingCashPath, closingCorrectionDecisionPath,
  closingCorrectionPath, closingCountPath, closingDecisionPath, closingDetailPath,
  closingHistoryPath, closingMaterialsPath, closingProposePath, closingRefusalMessage,
  createClosingAPI, parseClosing, parseClosingBoardPage,
  parseClosingCorrection, parseClosingPage, parseClosingRefusal,
} from './api';

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const countedLine = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 1, catalog_entry_id: 1, brand: 'Bosch', model: 'S4', capacity_ah: '45',
  polarity: 'L', expected_quantity: 12, counted_quantity: 12, held_in_case_quantity: 0, ...overrides,
});

// One line of the second kind as the sheet publishes it: the name of the product and the detail the
// catalogue composes of its typed fields, and no battery attribute at all (S3).
const productLine = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 20, catalog_entry_id: 11, name: 'Agua acidulada', detail: 'volumen: 1 L',
  expected_quantity: 3, counted_quantity: 3, held_in_case_quantity: 0, ...overrides,
});

// One row of the branch's own ledger as the document publishes it: the expense the branch paid out of
// its till, with the kind it stated, the motive it was recorded with — the reference and the copy of the
// label it had, null when the row names none —, the movement a correction answers and the receipt of the
// pay-out, which is null on every row that carries none (S6, S7, S8, S13).
const expense = (overrides: Record<string, unknown> = {}) => ({
  id: 7, branch_location_id: 2, kind: 'gasto', amount: '100.00', description: 'Flete',
  occurred_at: '2026-09-12T10:00:00Z', created_by_account_id: 2, corrects_id: null,
  category_id: null, category_label: null, evidence: null, ...overrides,
});

// The closed settlement of the chosen artboard: Bs 7.015,00 expected, Bs 6.980,00 counted,
// Bs 900,00 fund, 4,50 % of Bs 32.480,00 reported beside the drawer. The period sold batteries and no
// other product, so the base the commission was computed on is its whole sale (S3).
const document = (overrides: Record<string, unknown> = {}) => ({
  id: 1, branch_location_id: 2, branch_name: 'Sopocachi', status: 'closed',
  period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z',
  closed_at: '2026-09-12T18:31:00Z', commission_rate_percent: '4.50',
  opening_cash: '800.00', cash_sales: '6430.00', cash_expenses: '215.00', cash_effective: '-215.00',
  expected_cash: '7015.00',
  counted_cash: '6980.00', cash_difference: '-35.00', contributed_cash: '0.00',
  closing_cash: '900.00', taken_cash: '6080.00', sales_total: '32480.00',
  commission_base: '32480.00', commission_amount: '1461.60',
  transfer_total: '1180.00',
  cheque_total: '2760.00', observation: 'contado en persona', opened_by_account_id: 1,
  count_lines: [countedLine(), countedLine({ variant_id: 2, polarity: 'R', expected_quantity: 9 })],
  rounds: [], expenses: [], corrections: [], ...overrides,
});

// One round of a proposal: the offer the warehouse made the branch, with the base its commission was
// multiplied on beside a total that still counts every line of the period (S3, S5).
const offer = (overrides: Record<string, unknown> = {}) => ({
  period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z',
  sales_total: '32480.00', commission_rate_percent: '4.50', commission_base: '20000.00',
  commission_amount: '900.00', cash_sales: '6430.00', cash_expenses: '215.00',
  transfer_total: '1180.00', cheque_total: '2760.00',
  counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00',
  observation: '', count_lines: [{ variant_id: 1, expected_quantity: 12, counted_quantity: 12 }],
  ...overrides });

const round = (overrides: Record<string, unknown> = {}) => ({
  id: 1, round: 1, offer: offer(), proposed_by_account_id: 1,
  proposed_at: '2026-09-12T18:31:00Z', decision: 'accepted', decision_reason: '',
  decided_by_account_id: 2, decided_at: '2026-09-12T18:35:00Z', ...overrides });

const openDocument = (overrides: Record<string, unknown> = {}) => document({
  status: 'open', closed_at: null, commission_rate_percent: null, cash_sales: '0.00',
  cash_expenses: '0.00', cash_effective: '0.00', expected_cash: '800.00', counted_cash: null,
  cash_difference: null,
  closing_cash: null, taken_cash: null, sales_total: '0.00', commission_base: '0.00',
  commission_amount: '0.00',
  transfer_total: '0.00', cheque_total: '0.00', observation: '',
  count_lines: [countedLine({ counted_quantity: null })], ...overrides,
});

function harness(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  });
  return { fetcher, calls, api: createClosingAPI(fetcher) };
}

async function refusalOf(promise: Promise<unknown>): Promise<ClosingAPIError> {
  try { await promise; } catch (error) {
    if (error instanceof ClosingAPIError) return error;
    throw error;
  }
  throw new Error('the call was expected to fail');
}

describe('the settlement document', () => {
  it('reads every amount of the document into exact cents and keeps the commission apart (S8, S9)', () => {
    const closing = parseClosing(JSON.stringify(document()));
    expect(closing.status).toBe('closed');
    expect(closing.commission_rate_percent).toBe('4.50');
    expect(closing.opening_cash_cents).toBe(80000n);
    expect(closing.counted_cash_cents).toBe(698000n);
    expect(closing.cheque_total_cents).toBe(276000n);
    const rail = closingRail(closing);
    expect(rail.expected_cents).toBe(701500n);
    expect(rail.difference_cents).toBe(-3500n);
    expect(rail.taken_cents).toBe(608000n);
    // The commission is a reported amount and the cheque was never in the drawer (S9, S13).
    expect(rail.commission_cents).toBe(146160n);
    expect(rail.expected_cents).toBe(80000n + 643000n - 21500n);
  });

  it('reads a count line of a product that states no battery attribute (S3)', () => {
    // The sheet of a branch that holds a product publishes its lines per kind: the battery row keeps
    // its four battery attributes and the product row carries its name and detail instead.
    const closing = parseClosing(JSON.stringify(document({
      count_lines: [countedLine(), productLine()] })));
    expect(closing.count_lines[0]).toEqual(countedLine());
    expect(closing.count_lines[1]).toEqual(productLine());
    // Nothing is invented for the attribute the wire omits: the product line has no battery fields.
    expect('brand' in closing.count_lines[1]).toBe(false);
    expect('polarity' in closing.count_lines[1]).toBe(false);
    // A line of neither kind is not read: half a battery and half a product is no line at all.
    const halfBattery = countedLine({ polarity: null });
    expect(() => parseClosing(JSON.stringify(document({ count_lines: [halfBattery] })))).toThrow();
    const both = countedLine({ name: 'Agua acidulada', detail: 'volumen: 1 L' });
    expect(() => parseClosing(JSON.stringify(document({ count_lines: [both] })))).toThrow();
  });

  it('reads a sheet longer than one request, whole, and still refuses one that is malformed (S1, S2)', () => {
    // A branch above 190 in-stock variants opens, counts and publishes its settlement: the sheet is one
    // line per variant with stock, so the catalogue bounds it and no line count does (S1).
    const sheet = Array.from({ length: 235 }, (_, index) => countedLine({
      variant_id: index + 1, catalog_entry_id: index + 1,
      expected_quantity: index % 5, counted_quantity: index % 5 }));
    const closing = parseClosing(JSON.stringify(document({ count_lines: sheet })));
    expect(closing.count_lines).toHaveLength(235);
    expect(closing.count_lines.map(line => line.variant_id))
      .toEqual(sheet.map(line => line.variant_id));
    expect(closing.count_lines[234]).toMatchObject({ variant_id: 235, counted_quantity: 4 });
    // The offer freezes the same sheet, so a proposal of a big branch is read whole too (S1).
    const offered = parseClosing(JSON.stringify(document({ rounds: [round({ offer: offer({
      count_lines: sheet.map(line => ({ variant_id: line.variant_id,
        expected_quantity: line.expected_quantity, counted_quantity: line.counted_quantity })) }) })] })));
    expect(offered.rounds[0].offer.count_lines).toHaveLength(235);
    expect(offered.rounds[0].offer.count_lines[234])
      .toEqual({ variant_id: 235, expected_quantity: 4, counted_quantity: 4 });
    // Every other rule of the sheet is still applied: a line that does not advance in variant is no
    // line of this contract, whatever the length of the sheet it sits in.
    const repeated = [...sheet];
    repeated[200] = countedLine({ variant_id: 200, catalog_entry_id: 200 });
    expect(() => parseClosing(JSON.stringify(document({ count_lines: repeated })))).toThrow();
    const notALine: Record<string, unknown>[] = [...sheet];
    notALine[234] = { ...countedLine({ variant_id: 235 }), polarity: null };
    expect(() => parseClosing(JSON.stringify(document({ count_lines: notALine })))).toThrow();
  });

  it('reads an open settlement whose drawer and totals are not stated yet', () => {
    const closing = parseClosing(JSON.stringify(openDocument()));
    expect(closing.commission_rate_percent).toBeNull();
    expect(closing.counted_cash_cents).toBeNull();
    const rail = closingRail(closing);
    expect(rail.expected_cents).toBe(80000n);
    expect(rail.difference_cents).toBeNull();
    expect(rail.taken_cents).toBeNull();
  });

  it('rejects a document whose expected drawer counts the commission', () => {
    // Bs 7.015,00 + Bs 1.461,60: the commission is inside no cash identity.
    expect(() => parseClosing(JSON.stringify(document({ expected_cash: '8476.60' })))).toThrow();
  });

  it('rejects a difference that disagrees with the counted cash and the expected drawer', () => {
    expect(() => parseClosing(JSON.stringify(document({ cash_difference: '-30.00' })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ cash_difference: '+35.00' })))).toThrow();
  });

  it('rejects a difference or a taken cash that is stated before the drawer is', () => {
    expect(() => parseClosing(JSON.stringify(openDocument({ cash_difference: '-35.00' })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ counted_cash: null })))).toThrow();
  });

  it('rejects a commission that is not the frozen rate over the total, rounded once half up (S6, S20)', () => {
    // Bs 0,10 at 5,00 % is exactly half a cent: the single rounding goes up to Bs 0,01.
    const half = document({ sales_total: '0.10', commission_base: '0.10', commission_amount: '0.01',
      commission_rate_percent: '5.00' });
    expect(closingRail(parseClosing(JSON.stringify(half))).commission_cents).toBe(1n);
    expect(() => parseClosing(JSON.stringify({ ...half, commission_amount: '0.00' }))).toThrow();
  });

  it('computes the commission on the battery base of the period and never on the whole sale (S1, S3)', () => {
    // The period sold a battery and an other product: Bs 32.480,00 of total, of which Bs 20.000,00 are
    // the battery lines. The frozen 4,50 % applies to those 20.000,00 and reports Bs 900,00 beside a
    // total that keeps counting both lines (S4).
    const mixed = document({ sales_total: '32480.00', commission_base: '20000.00',
      commission_amount: '900.00' });
    const closing = parseClosing(JSON.stringify(mixed));
    expect(closing.commission_base_cents).toBe(2000000n);
    expect(closing.sales_total_cents).toBe(3248000n);
    expect(closing.commission_amount_cents).toBe(90000n);
    expect(closingRail(closing).commission_cents).toBe(90000n);
    // The commission the whole sale would produce is not the commission of this base, and the parser
    // refuses the document instead of describing it (S1).
    expect(() => parseClosing(JSON.stringify({ ...mixed, commission_amount: '1461.60' }))).toThrow();
  });

  it('accepts an acta recorded before the rule as a document without a base (S6)', () => {
    // An acta recorded before the commission was restricted to the batteries states no base: its amount
    // is read as the money it is and is never recomputed over a base the document does not publish.
    const before: Record<string, unknown> = document({ commission_amount: '1461.60' });
    delete before.commission_base;
    const closing = parseClosing(JSON.stringify(before));
    expect(closing.commission_base_cents).toBeNull();
    expect(closing.commission_amount_cents).toBe(146160n);
    // The same document with the null the server publishes for it reads the same way.
    expect(parseClosing(JSON.stringify(document({ commission_base: null }))).commission_base_cents)
      .toBeNull();
    // Without a base only the shape of the amount is judged: a malformed one is still refused.
    expect(() => parseClosing(JSON.stringify(document({ commission_base: null,
      commission_amount: '1461.6' })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ commission_base: '-32480.00' })))).toThrow();
  });

  it('reads the base of a proposal round and refuses a commission that base does not produce (S3, S5)', () => {
    // The offer of the round is the preview the warehouse proposes: its total counts every line and its
    // commission is the rate over the battery base alone.
    const closing = parseClosing(JSON.stringify(document({ rounds: [round()] })));
    expect(closing.rounds[0].offer.commission_base_cents).toBe(2000000n);
    expect(closing.rounds[0].offer.sales_total_cents).toBe(3248000n);
    expect(closing.rounds[0].offer.commission_amount_cents).toBe(90000n);
    // An offer whose commission is the one the whole sale would produce is not this contract's.
    expect(() => parseClosing(JSON.stringify(document({ rounds: [round({
      offer: offer({ commission_amount: '1461.60' }) })] })))).toThrow();
    // An offer made before the rule publishes no base: only the shape of its amount is judged.
    const before = parseClosing(JSON.stringify(document({ rounds: [round({ offer: offer({
      commission_base: null, commission_amount: '1461.60' }) })] })));
    expect(before.rounds[0].offer.commission_base_cents).toBeNull();
  });

  it('rejects a shape this contract never publishes', () => {
    expect(() => parseClosing(JSON.stringify({ ...document(), total: '6080.00' }))).toThrow();
    const missing: Record<string, unknown> = document();
    delete missing.observation;
    expect(() => parseClosing(JSON.stringify(missing))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ status: 'settled' })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ counted_cash: '6980,00' })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({
      count_lines: [countedLine({ variant_id: 2 }), countedLine()] })))).toThrow();
  });

  it('refuses the retired card_total in a document and in an offer as invalid shapes', () => {
    expect(() => parseClosing(JSON.stringify(document({ card_total: '0.00' })))).toThrow();
    expect(() => parseClosing(JSON.stringify(openDocument({ card_total: '0.00' })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({
      rounds: [round({ offer: offer({ card_total: '0.00' }) })] })))).toThrow();
  });

  it('reads one newest-first page of the branch history', () => {
    const page = parseClosingPage(JSON.stringify({ page: 1, page_size: 25, total_closings: 2,
      closings: [document({ id: 2, cut_at: '2026-10-12T18:30:00Z', period_start: '2026-09-12T18:30:00Z' }),
        document({ id: 1 })] }));
    expect(page.total_closings).toBe(2);
    expect(page.closings.map(closing => closing.id)).toEqual([2, 1]);
    expect(() => parseClosingPage(JSON.stringify({ page: 1, page_size: 25, total_closings: 2,
      closings: [document({ id: 1 }), document({ id: 2, cut_at: '2026-10-12T18:30:00Z',
        period_start: '2026-09-12T18:30:00Z' })] }))).toThrow();
  });

  it('reads the expense list of the window with its kind, its motive and the movement each row answers (S8, S13)', () => {
    const closing = parseClosing(JSON.stringify(document({ expenses: [
      expense({ category_id: 1, category_label: 'Alquiler' }),
      expense({ id: 9, kind: 'correccion', amount: '40.00', description: 'Flete mal cargado',
        occurred_at: '2026-09-12T10:05:00Z', corrects_id: 7 }),
    ] })));
    // The list is the ledger the total was computed from: the gasto and the correction that answers it.
    expect(closing.cash_expenses_cents).toBe(21500n);
    // The motive of the expense travels to the acta, and the correction that answers it names none of
    // its own (S8, S10). The note is the optional text beside the motive, empty when there is none.
    // The receipt is the last fact of the row and it is always published: null when the pay-out carries
    // no photo, which is the fact both of these rows state (S1, S7).
    expect(closing.expenses).toEqual([
      { id: 7, kind: 'gasto', amount_cents: 10000n, motive: 'Alquiler', note: 'Flete',
        corrects_id: null, evidence: null },
      { id: 9, kind: 'correccion', amount_cents: 4000n, motive: null, note: 'Flete mal cargado',
        corrects_id: 7, evidence: null },
    ]);
  });

  it('reads an expense with a motive and no note, which is the row the book also publishes (S3, S8)', () => {
    const closing = parseClosing(JSON.stringify(document({ expenses: [
      expense({ category_id: 5, category_label: 'Limpieza', description: '' }),
    ] })));
    expect(closing.expenses[0]).toMatchObject({ motive: 'Limpieza', note: '' });
  });

  it('reads the whole expense list of a window the branch filled past 190 rows (S13)', () => {
    // The list is the branch's own ledger of the window and the server publishes it whole: what bounds
    // a settlement is the ledger of its period, never a number copied into this reader. A branch that
    // paid out more than 190 expenses in a period still reads its acta instead of losing the screen.
    const expenses = Array.from({ length: 191 },
      (_, index) => expense({ id: index + 1, description: `Flete ${index + 1}` }));
    const closing = parseClosing(JSON.stringify(document({ expenses })));
    expect(closing.expenses).toHaveLength(191);
    expect(closing.expenses[190]).toMatchObject({ id: 191, note: 'Flete 191' });
    // The list is still the ledger it was: every row keeps its shape and the whole list is frozen.
    expect(closing.expenses[0]).toMatchObject({ id: 1, kind: 'gasto', amount_cents: 10000n });
    expect(Object.isFrozen(closing.expenses)).toBe(true);
  });

  it('refuses an expense list that is not the ledger this contract publishes (S13)', () => {
    const refused = (expenses: unknown) => expect(() =>
      parseClosing(JSON.stringify(document({ expenses })))).toThrow();
    refused([expense({ kind: 'ajuste' })]);
    refused([expense({ amount: '0.00' })]);
    refused([expense({ amount: '-40.00' })]);
    // A correction names exactly one movement and no other kind names one (S6).
    refused([expense({ kind: 'correccion' })]);
    refused([expense({ corrects_id: 7 })]);
    // A key outside the contract, a padded description and a list that does not advance in id.
    refused([expense({ signed_amount: '100.00' })]);
    refused([expense({ description: ' Flete' })]);
    // The motive is the pair the book publishes: both keys or neither, an identity and a canonical
    // label, and stated by an expense only (S8, S10).
    refused([expense({ category_id: 1 })]);
    refused([expense({ category_label: 'Alquiler' })]);
    refused([expense({ category_id: 0, category_label: 'Alquiler' })]);
    refused([expense({ category_id: 1, category_label: ' Alquiler' })]);
    refused([expense({ category_id: 1, category_label: '' })]);
    refused([expense({ kind: 'correccion', corrects_id: 7, category_id: 1,
      category_label: 'Alquiler' })]);
    // The acta's list holds the pay-outs of the period and their corrections, never the money of the
    // drawer that is not an expense of the period (S13).
    refused([expense({ kind: 'aporte' })]);
    // Only the note of an expense may be empty: a correction still says what it is for.
    refused([expense({ kind: 'correccion', corrects_id: 7, description: '' })]);
    refused([expense({ id: 9 }), expense({ id: 7 })]);
    refused({ id: 7 });
  });

  it('reads the receipt of a pay-out as metadata alone (S1, S7)', () => {
    const receipt = { type: 'image/jpeg', size: 482_913, sha256: 'b'.repeat(64) };
    const closing = parseClosing(JSON.stringify(document({ expenses: [
      expense({ category_id: 1, category_label: 'Alquiler', evidence: receipt }),
      expense({ id: 9, amount: '15.00', description: 'Flete de la tarde',
        occurred_at: '2026-09-12T10:05:00Z' }),
    ] })));
    // The receipt is the three keys the book publishes beside it: never the bytes, never a URL.
    expect(closing.expenses[0].evidence).toEqual(receipt);
    expect(Object.isFrozen(closing.expenses[0].evidence)).toBe(true);
    // A pay-out recorded without a photo states null, which is a fact of its own (S1).
    expect(closing.expenses[1].evidence).toBeNull();
  });

  it('refuses a receipt the acta cannot have published', () => {
    const receipt = { type: 'image/png', size: 1_024, sha256: 'c'.repeat(64) };
    const refused = (expenseRow: Record<string, unknown>) => expect(() =>
      parseClosing(JSON.stringify(document({ expenses: [expenseRow] })))).toThrow();
    const withoutReceipt = (row: Record<string, unknown>) => {
      const { evidence: _dropped, ...rest } = row;
      return rest;
    };
    // The key is always published: a row that omits it is not a row of this document (S7).
    refused(withoutReceipt(expense()));
    // The three keys, all of them and nothing beside them.
    refused(expense({ evidence: { type: 'image/png', size: 1_024 } }));
    refused(expense({ evidence: { ...receipt, url: '/api/closings/cash-movements/7/evidence' } }));
    // Only the two formats the server decodes, a positive size inside the 8 MB cap and a lowercase digest.
    refused(expense({ evidence: { ...receipt, type: 'image/gif' } }));
    refused(expense({ evidence: { ...receipt, size: 0 } }));
    refused(expense({ evidence: { ...receipt, size: 8_388_609 } }));
    refused(expense({ evidence: { ...receipt, sha256: 'C'.repeat(64) } }));
    // Only a pay-out carries a receipt, and the acta lists the correction beside it (S2).
    refused(expense({ kind: 'correccion', corrects_id: 7, description: 'Flete mal cargado',
      evidence: receipt }));
  });

  it('reads the material sheet the document publishes (S7, S8, S9)', () => {
    const closing = parseClosing(JSON.stringify(document({ material_lines: materialLines() })));
    expect(closing.material_lines).toHaveLength(4);
    const [used, countedUsed, scrap, plomo] = closing.material_lines!;
    expect(used).toMatchObject({ kind: 'used', model: '27-60', material_id: null, material: null,
      unit: 'unit', expected_quantity: '12', counted_quantity: '12', difference: '0',
      delivered_quantity: '12' });
    expect(countedUsed.difference).toBe('-1');
    expect(scrap).toMatchObject({ kind: 'scrap', model: null, material_id: 1, material: 'Cobre',
      unit: 'kg', expected_quantity: '12.400' });
    // The difference is published with the scale of its own kind, and the delivery is the count.
    expect(plomo.difference).toBe('-4.300');
    expect(plomo.delivered_quantity).toBe('80.200');
  });

  it('reads a document that publishes no material sheet at all, and an empty one (S7)', () => {
    // An older document has no key: it is a settlement without a sheet, never an invalid answer.
    expect(parseClosing(JSON.stringify(document())).material_lines).toBeNull();
    // A period that bought nothing publishes the empty array, which is a truth of its own.
    expect(parseClosing(JSON.stringify(document({ material_lines: [] }))).material_lines)
      .toEqual([]);
  });

  it('reads an uncounted line with its count, difference and delivery null together (S8)', () => {
    const pending = [usedLine('31-100', '9', null), scrapLine(3, 'Plomo', '84.500', null)];
    const closing = parseClosing(JSON.stringify(document({ material_lines: pending })));
    expect(closing.material_lines![0].counted_quantity).toBeNull();
    expect(closing.material_lines![0].difference).toBeNull();
    expect(closing.material_lines![0].delivered_quantity).toBeNull();
  });

  it('refuses a sheet that is not the one this contract publishes (S8, S9)', () => {
    const line = usedLine('27-60', '12', '12');
    // The used lines sort by model, then the scrap ones by material id, and never the other way.
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [usedLine('31-100', '9', '8'),
      usedLine('27-60', '12', '12')] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [scrapLine(3, 'Plomo',
      '84.500', '80.200'), usedLine('27-60', '12', '12')] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [scrapLine(3, 'Plomo',
      '84.500', '80.200'), scrapLine(1, 'Cobre', '12.400', '12.400')] })))).toThrow();
    // A key is exactly the one its kind names.
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, material_id: 1 }] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, model: null }] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...scrapLine(1, 'Cobre', '12.400', '12.400'), model: '27-60' }] })))).toThrow();
    // The scale belongs to the unit: a fraction of a unit and a weight without its three decimals
    // are both refused instead of being rounded.
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      usedLine('27-60', '12.5', '12')] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      scrapLine(1, 'Cobre', '12.4', '12.400')] })))).toThrow();
    // The unit a kind publishes is the only one that kind can be counted in.
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, unit: 'kg' }] })))).toThrow();
  });

  it('refuses a difference or a delivery that disagrees with the count (S8, S9)', () => {
    const line = usedLine('27-60', '12', '12');
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, difference: '-1' }] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, delivered_quantity: '11' }] })))).toThrow();
    // The three of them are stated together or not at all.
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, counted_quantity: null }] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, counted_quantity: null, difference: null, delivered_quantity: null,
        expected_quantity: '12' }] })))).not.toThrow();
    // A key this contract does not publish is never tolerated.
    expect(() => parseClosing(JSON.stringify(document({ material_lines: [
      { ...line, material: 'Cobre' }] })))).toThrow();
  });

  it('builds only the paths of this contract', () => {
    expect(closingHistoryPath(2, 1, 25)).toBe('/api/closings?branch_location_id=2&page=1&page_size=25');
    expect(closingDetailPath(7)).toBe('/api/closings/7');
    expect(closingCountPath(7)).toBe('/api/closings/7/count');
    expect(closingCashPath(7)).toBe('/api/closings/7/cash');
    expect(closingProposePath(7)).toBe('/api/closings/7/propose');
    expect(closingDecisionPath(7)).toBe('/api/closings/7/decision');
    expect(closingCorrectionPath(7)).toBe('/api/closings/7/corrections');
    expect(closingMaterialsPath(7)).toBe('/api/closings/7/materials');
    expect(() => closingMaterialsPath(0)).toThrow();
    expect(closingCorrectionDecisionPath(8)).toBe('/api/closings/corrections/8/decision');
    expect(() => closingCorrectionPath(0)).toThrow();
    expect(() => closingCorrectionDecisionPath(-1)).toThrow();
    expect(() => closingHistoryPath(1, 1, 25)).toThrow();
    expect(() => closingHistoryPath(2, 1, 20)).toThrow();
    expect(() => closingDetailPath(0)).toThrow();
  });
});

// A window that returned more than it bought (S3, S11): Bs 300,00 inherited, Bs 120,50 of net
// purchases — a counter-document, so both sums are negative —, Bs 420,50 expected, Bs 420,00
// counted, a Bs 0,50 shortage and Bs 300,00 left for the next period.
const signedEnvelope = (overrides: Record<string, unknown> = {}) => document({
  purchase_fund_opening: '300.00', purchases_total: '-120.50', purchases_cash: '-120.50',
  purchase_fund_expected: '420.50', purchase_fund_counted: '420.00',
  purchase_fund_difference: '-0.50', purchase_fund_cash: '300.00', ...overrides });

describe('the purchase fund of the document', () => {
  it('reads a window whose net purchases are negative with the published expectation (S3, S9, S11)', () => {
    const fund = parseClosing(JSON.stringify(signedEnvelope())).purchase_fund!;
    expect(fund.purchases_cash_cents).toBe(-12050n);
    expect(fund.purchases_total_cents).toBe(-12050n);
    // A period with no fund movements: the server's expectation still matches the inherited balance
    // minus the net cash, but it is read as the published number (S9).
    expect(fund.expected_cents).toBe(42050n);
    expect(fund.difference_cents).toBe(fund.counted_cents! - fund.expected_cents);
    // An envelope whose period bought more than it returned keeps reading as it always did.
    expect(parseClosing(JSON.stringify(signedEnvelope({ purchases_total: '120.50',
      purchases_cash: '120.50', purchase_fund_expected: '179.50', purchase_fund_counted: '179.00',
      purchase_fund_difference: '-0.50' }))).purchase_fund!.purchases_cash_cents).toBe(12050n);
  });

  it('reads an expectation that includes the period\'s fund movements (S9)', () => {
    // The branch starts empty, registers an aporte (and maybe a correction) and buys nothing in cash:
    // the server publishes expected > opening while purchases_cash is 0.00. There is no effect
    // component in the payload, so the expectation is the server's own published number.
    const fund = parseClosing(JSON.stringify(signedEnvelope({
      purchase_fund_opening: '0.00', purchases_total: '0.00', purchases_cash: '0.00',
      purchase_fund_expected: '250.00', purchase_fund_counted: null,
      purchase_fund_difference: null, purchase_fund_cash: null,
    }))).purchase_fund!;
    expect(fund.opening_cents).toBe(0n);
    expect(fund.purchases_cash_cents).toBe(0n);
    expect(fund.expected_cents).toBe(25000n);
    expect(fund.expected_cents).not.toBe(fund.opening_cents - fund.purchases_cash_cents);
    expect(fund.counted_cents).toBeNull();
    expect(fund.difference_cents).toBeNull();
    // The derivable identity still holds when the warehouse counted: difference = counted - expected.
    const counted = parseClosing(JSON.stringify(signedEnvelope({
      purchase_fund_opening: '300.00', purchases_total: '120.50', purchases_cash: '120.50',
      purchase_fund_expected: '500.00', purchase_fund_counted: '490.00',
      purchase_fund_difference: '-10.00', purchase_fund_cash: '300.00',
    }))).purchase_fund!;
    expect(counted.expected_cents).toBe(50000n);
    expect(counted.difference_cents).toBe(-1000n);
  });

  it('reads the published signed effect and refuses a drawer that does not close on it (S4, S13)', () => {
    // The document publishes the window's signed effect, and the expectation is the server's one rule
    // over it: opening + cash sales + effect. The screen applies that rule to the numbers the server
    // published and refuses a document whose terms do not produce its expectation.
    const settled = parseClosing(JSON.stringify(document({
      opening_cash: '100.00', cash_sales: '0.00', cash_expenses: '45.50',
      cash_effective: '-15.50', expected_cash: '84.50',
      counted_cash: '84.50', cash_difference: '0.00', closing_cash: '84.50', taken_cash: '0.00',
      sales_total: '0.00', commission_base: '0.00', commission_amount: '0.00',
      transfer_total: '0.00', cheque_total: '0.00',
    })));
    expect(settled.cash_effective_cents).toBe(-1550n);
    expect(settled.cash_expenses_cents).toBe(4550n);
    // The acta's expectation is 84.50 and not the 54.50 a rule that subtracted the net expense a second
    // time would state.
    expect(closingRail(settled).expected_cents).toBe(8450n);
    // A document whose expectation disagrees with its own terms is refused, and so is one that does not
    // publish the effect at all: the term is part of the contract, not an optional courtesy.
    expect(() => parseClosing(JSON.stringify(document({
      opening_cash: '100.00', cash_sales: '0.00', cash_expenses: '45.50',
      cash_effective: '-15.50', expected_cash: '54.50',
    })))).toThrow();
    const withoutEffect: Record<string, unknown> = document();
    delete withoutEffect.cash_effective;
    expect(() => parseClosing(JSON.stringify(withoutEffect))).toThrow();
  });

  it('reads the movement totals of the window and refuses ones that do not produce its effect (S17)', () => {
    // The acta publishes one entry per kind of movement the branch wrote in the window, each with the sign
    // its kind carries: +200.00 of aporte, −100.00 of recaudación and −25.00 of the sale that came back. The
    // net expense of 30.00 is the `gasto` kind and is published beside them, so the terms add up to the
    // effect of the document: −30.00 + 200.00 − 100.00 − 25.00 = +45.00, and the expectation is
    // 500.00 + 100.00 + 45.00 = 645.00.
    const settled = parseClosing(JSON.stringify(document({
      opening_cash: '500.00', cash_sales: '100.00', cash_expenses: '30.00',
      cash_effective: '45.00', expected_cash: '645.00',
      counted_cash: '645.00', cash_difference: '0.00', closing_cash: '645.00', taken_cash: '0.00',
      sales_total: '0.00', commission_base: '0.00', commission_amount: '0.00',
      transfer_total: '0.00', cheque_total: '0.00',
      cash_movement_totals: [
        { kind: 'aporte', effective: '200.00' },
        { kind: 'recaudacion', effective: '-100.00' },
        { kind: 'devolucion', effective: '-25.00' },
      ],
    })));
    expect(settled.cash_movement_totals.map(line => [line.kind, line.effective_cents])).toEqual([
      ['aporte', 20000n], ['recaudacion', -10000n], ['devolucion', -2500n],
    ]);
    const rail = closingRail(settled);
    const printed = rail.opening_cents + rail.cash_sales_cents - rail.cash_expenses_cents
      + rail.movement_totals.reduce((sum, line) => sum + line.effective_cents, 0n);
    expect(printed).toBe(rail.expected_cents);
    expect(rail.expected_cents).toBe(64500n);
    // An older document states none: the acta prints the four terms it always printed and the tolerance is
    // the absence of the field, never a list that disagrees with the money beside it.
    expect(parseClosing(JSON.stringify(document())).cash_movement_totals).toEqual([]);
    // A list that does not produce the published effect is a document this read never wrote: the sums are
    // the acta's own identity, so one off by a cent is refused instead of printed.
    const off = (totals: unknown) => expect(() =>
      parseClosing(JSON.stringify(document({
        opening_cash: '500.00', cash_sales: '100.00', cash_expenses: '30.00',
        cash_effective: '45.00', expected_cash: '645.00',
        counted_cash: '645.00', cash_difference: '0.00', closing_cash: '645.00', taken_cash: '0.00',
        sales_total: '0.00', commission_base: '0.00', commission_amount: '0.00',
        transfer_total: '0.00', cheque_total: '0.00', cash_movement_totals: totals,
      })))).toThrow();
    off([{ kind: 'aporte', effective: '200.01' }, { kind: 'recaudacion', effective: '-100.00' },
      { kind: 'devolucion', effective: '-25.00' }]);
    // The sign is the one the kind states: an aporte never takes money out of the drawer.
    off([{ kind: 'aporte', effective: '-200.00' }, { kind: 'recaudacion', effective: '-100.00' },
      { kind: 'devolucion', effective: '245.00' }]);
    // A kind this book does not print, a kind named twice, a zero term and a list out of the document's
    // order are shapes it never wrote either.
    off([{ kind: 'gasto', effective: '45.00' }]);
    off([{ kind: 'aporte', effective: '45.00' }, { kind: 'aporte', effective: '0.00' }]);
    off([{ kind: 'aporte', effective: '45.00' }, { kind: 'devolucion', effective: '0.00' }]);
    off([{ kind: 'recaudacion', effective: '-100.00' }, { kind: 'aporte', effective: '200.00' },
      { kind: 'devolucion', effective: '-25.00' }]);
    // And a row of another shape, or a list that is not a list, is not a reading of this contract.
    off([{ kind: 'aporte', amount: '200.00', effective: '200.00' }]);
    off({ aporte: '200.00' });
  });

  it('refuses fund fields that are malformed or whose difference disagrees with counted and expected', () => {
    // The inherited balance is money the branch holds: canonical and never negative.
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_opening: '-300.00' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_opening: '300.0' }))))
      .toThrow();
    // The purchases are signed sums and the expectation is a signed canonical amount; a counter-document
    // makes the former negative and a period that spent more than it inherited makes the later negative.
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchases_cash: '120.500' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchases_cash: '+120.50' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchases_total: '120.5' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_expected: '420.5' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_expected: '-0.00' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_difference: '-0.5' }))))
      .toThrow();
    // Counted and left are non-negative published amounts, or null while the warehouse has not stated them.
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_counted: '-1.00' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_cash: '-1.00' }))))
      .toThrow();
    // The difference exists exactly when the envelope was counted and is counted - expected.
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_difference: '-0.51' }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_counted: null }))))
      .toThrow();
    expect(() => parseClosing(JSON.stringify(signedEnvelope({ purchase_fund_counted: '420.00',
      purchase_fund_difference: null })))).toThrow();
    // A payload that states only part of the seven keys is refused as before.
    const missing: Record<string, unknown> = signedEnvelope();
    delete missing.purchase_fund_expected;
    expect(() => parseClosing(JSON.stringify(missing))).toThrow();
  });
});

describe('a refusal of this contract', () => {
  it('names the variant still to count', () => {
    const refusal = parseClosingRefusal('{"error":"count_pending","variant_id":7}', 409);
    expect(refusal.code).toBe('count_pending');
    expect(refusal.variant_id).toBe(7);
    expect(closingRefusalMessage(refusal)).toBe('Falta contar la variante 7 del conteo: sin el conteo completo no se puede proponer.');
  });

  it('names the excess of a fund over the drawer', () => {
    const refusal = parseClosingRefusal('{"error":"fund_exceeds_drawer","excess":"50.00"}', 409);
    expect(refusal.excess_cents).toBe(5000n);
    expect(closingRefusalMessage(refusal)).toBe('El fondo supera la caja contada más el aporte en Bs 50,00: corregí el fondo.');
  });

  it('names the settlement that already holds the branch', () => {
    const refusal = parseClosingRefusal('{"error":"settlement_live","branch_location_id":2,"closing_id":7}', 409);
    expect(refusal.closing_id).toBe(7);
    expect(refusal.branch_location_id).toBe(2);
    expect(closingRefusalMessage(refusal)).toContain('la rendición #7 abierta');
    // The conflict the store could not read names the branch alone and invents no document.
    expect(parseClosingRefusal('{"error":"settlement_live","branch_location_id":2}', 409).closing_id).toBeNull();
  });

  it('admits only the code of its own status and never a companion key it cannot read', () => {
    expect(() => parseClosingRefusal('{"error":"count_pending"}', 409)).toThrow();
    expect(() => parseClosingRefusal('{"error":"fund_exceeds_drawer","excess":"50"}', 409)).toThrow();
    expect(() => parseClosingRefusal('{"error":"forbidden"}', 409)).toThrow();
    expect(() => parseClosingRefusal('{"error":"reserved_stock","variant_id":7}', 409)).toThrow();
    expect(parseClosingRefusal('{"error":"commission_rate_missing"}', 409).code).toBe('commission_rate_missing');
    expect(parseClosingRefusal('{"error":"service_unavailable"}', 503).code).toBe('service_unavailable');
  });
});

describe('the transport of the warehouse side', () => {
  it('opens the settlement of one branch with the only field the contract takes', async () => {
    const h = harness(() => json(openDocument(), 201));
    const closing = await h.api.open(2, csrf);
    expect(closing.id).toBe(1);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('/api/closings');
    expect(h.calls[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(h.calls[0].init.body).toBe('{"branch_location_id":2}');
    expect(new Headers(h.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
    expect(new Headers(h.calls[0].init.headers).get('Content-Type')).toBe('application/json');
  });

  it('refuses to open a branch the server already holds, naming the live settlement', async () => {
    const h = harness(() => json({ error: 'settlement_live', branch_location_id: 2, closing_id: 7 }, 409));
    const failure = await refusalOf(h.api.open(2, csrf));
    expect(failure.code).toBe('settlement_live');
    expect(failure.refusal?.closing_id).toBe(7);
    expect(closingRefusalMessage({ code: failure.code, closing_id: 7 })).toContain('#7');
  });

  it('reads one branch history with the page it asked for', async () => {
    const h = harness(() => json({ page: 1, page_size: 25, total_closings: 0, closings: [] }));
    const page = await h.api.history(3, 1, 25);
    expect(page.total_closings).toBe(0);
    expect(h.calls[0].url).toBe('/api/closings?branch_location_id=3&page=1&page_size=25');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(new Headers(h.calls[0].init.headers).has('X-CSRF-Token')).toBe(false);
    const wrong = harness(() => json({ page: 2, page_size: 25, total_closings: 0, closings: [] }));
    expect((await refusalOf(wrong.api.history(3, 1, 25))).code).toBe('invalid_response');
  });

  it('saves only what was counted, one line per variant', async () => {
    const h = harness(() => json(openDocument()));
    await h.api.count(1, [{ variant_id: 2, counted_quantity: 8 }], csrf);
    expect(h.calls[0].url).toBe('/api/closings/1/count');
    expect(h.calls[0].init.body).toBe('{"lines":[{"variant_id":2,"counted_quantity":8}]}');
    expect(new Headers(h.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
  });

  it('writes the counted materials in the shape each kind takes (S8)', async () => {
    const h = harness(() => json(document({ material_lines: materialLines() })));
    const closing = await h.api.materials(1, [
      { kind: 'used', model: '31-100', material_id: null, counted_quantity: '7' },
      { kind: 'scrap', model: null, material_id: 3, counted_quantity: '12.500' },
    ], csrf);
    expect(closing.id).toBe(1);
    expect(h.calls[0].url).toBe('/api/closings/1/materials');
    expect(h.calls[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin',
      cache: 'no-store' });
    // Only what was counted: the expected quantity and the derived ones cannot even be sent.
    expect(h.calls[0].init.body).toBe('{"lines":[{"kind":"used","model":"31-100",'
      + '"counted_quantity":"7"},{"kind":"scrap","material_id":3,'
      + '"counted_quantity":"12.500"}]}');
    expect(new Headers(h.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
  });

  it('reads a material sheet longer than the count sheet ever bounded (S7)', () => {
    // The sheet of a period is one line per model and per material it bought, so it states no line
    // bound of its own: the same rule the count sheet of the stock follows.
    const sheet = Array.from({ length: 191 },
      (_, index) => usedLine(`USADA-${String(index).padStart(3, '0')}`, '1', '1'));
    const closing = parseClosing(JSON.stringify(document({ material_lines: sheet })));
    expect(closing.material_lines).toHaveLength(191);
    expect(closing.material_lines![190]).toMatchObject({ model: 'USADA-190',
      counted_quantity: '1' });
  });

  it('sends a material count longer than the count sheet ever bounded (S8)', async () => {
    const lines = Array.from({ length: 191 }, (_, index) => ({ kind: 'used' as const,
      model: `USADA-${String(index).padStart(3, '0')}`, material_id: null,
      counted_quantity: '1' }));
    const h = harness(() => json(document({ material_lines: materialLines() })));
    expect((await h.api.materials(1, lines, csrf)).id).toBe(1);
    expect(JSON.parse(String(h.calls[0].init.body)).lines).toHaveLength(191);
  });

  it('never sends a material count the contract does not take (S8)', async () => {
    const h = harness(() => json(document({ material_lines: materialLines() })));
    const line = { kind: 'scrap' as const, model: null, material_id: 3, counted_quantity: '12.500' };
    expect((await refusalOf(h.api.materials(1, [], csrf))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.materials(1,
      [{ ...line, counted_quantity: '12.5' }], csrf))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.materials(1,
      [{ ...line, counted_quantity: '-12.500' }], csrf))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.materials(1,
      [{ ...line, material_id: 0 }], csrf))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.materials(1,
      [{ ...line, model: '27-60' }], csrf))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.materials(1,
      [{ kind: 'used', model: '', material_id: null, counted_quantity: '7' }], csrf))).code)
      .toBe('invalid_request');
    expect((await refusalOf(h.api.materials(1, [line], 'not a token'))).code).toBe('invalid_request');
    expect(h.calls).toHaveLength(0);
  });

  it('names the frozen sheet of a settlement the branch is deciding (S8)', async () => {
    const h = harness(() => json({ error: 'count_frozen' }, 409));
    const failure = await refusalOf(h.api.materials(1, [{ kind: 'used', model: '27-60',
      material_id: null, counted_quantity: '12' }], csrf));
    expect(failure.code).toBe('count_frozen');
    expect(closingRefusalMessage(failure)).toContain('ya no se puede editar');
  });

  it('surfaces the variant a frozen sheet refuses to change', async () => {
    const h = harness(() => json({ error: 'count_pending', variant_id: 9 }, 409));
    const failure = await refusalOf(h.api.count(1, [{ variant_id: 2, counted_quantity: 8 }], csrf));
    expect(failure.code).toBe('count_pending');
    expect(failure.refusal?.variant_id).toBe(9);
  });

  it('saves the drawer draft with its four keys, absent amounts as explicit nulls', async () => {
    const h = harness(() => json(openDocument()));
    await h.api.cash(1, { counted_cash: '6980.00', contributed_cash: '0.00',
      closing_cash: '900.00', observation: '' }, csrf);
    expect(h.calls[0].url).toBe('/api/closings/1/cash');
    expect(h.calls[0].init.body).toBe('{"counted_cash":"6980.00","contributed_cash":"0.00","closing_cash":"900.00","observation":""}');
    const empty = harness(() => json(openDocument()));
    await empty.api.cash(1, { counted_cash: null, contributed_cash: '0.00', closing_cash: null,
      observation: '' }, csrf);
    expect(empty.calls[0].init.body).toBe('{"counted_cash":null,"contributed_cash":"0.00","closing_cash":null,"observation":""}');
    // A draft missing a key is never sent.
    const missing = harness(() => json(openDocument()));
    expect((await refusalOf(missing.api.cash(1, { counted_cash: '6980.00', contributed_cash: '0.00',
      closing_cash: null } as never, csrf))).code).toBe('invalid_request');
    expect(missing.calls).toHaveLength(0);
  });

  it('offers the settlement with no body at all', async () => {
    const h = harness(() => json(document({ status: 'proposed', closed_at: null })));
    const closing = await h.api.propose(1, csrf);
    expect(closing.status).toBe('proposed');
    expect(closing.closed_at).toBeNull();
    expect(h.calls[0].url).toBe('/api/closings/1/propose');
    expect(h.calls[0].init.body).toBeUndefined();
    expect(new Headers(h.calls[0].init.headers).has('Content-Type')).toBe(false);
    expect(new Headers(h.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
  });

  it('accepts with the decision alone and rejects with its motive (S14)', async () => {
    const accepted = harness(() => json(document()));
    const closed = await accepted.api.decision(1, { decision: 'accepted' }, csrf);
    expect(closed.status).toBe('closed');
    expect(accepted.calls[0].url).toBe('/api/closings/1/decision');
    expect(accepted.calls[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(accepted.calls[0].init.body).toBe('{"decision":"accepted"}');
    expect(new Headers(accepted.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
    expect(new Headers(accepted.calls[0].init.headers).get('Content-Type')).toBe('application/json');

    const rejected = harness(() => json(document({ status: 'rejected', closed_at: null })));
    const returned = await rejected.api.decision(1, { decision: 'rejected', reason: 'faltó contar la bodega' }, csrf);
    expect(returned.status).toBe('rejected');
    expect(rejected.calls[0].init.body).toBe('{"decision":"rejected","reason":"faltó contar la bodega"}');
  });

  it('never sends a decision the contract does not take (S14)', async () => {
    const h = harness(() => json(document()));
    expect((await refusalOf(h.api.decision(1, { decision: 'accepted', reason: 'sobra' } as never, csrf))).code)
      .toBe('invalid_request');
    expect((await refusalOf(h.api.decision(1, { decision: 'rejected' } as never, csrf))).code)
      .toBe('invalid_request');
    expect((await refusalOf(h.api.decision(1, { decision: 'rejected', reason: '   ' }, csrf))).code)
      .toBe('invalid_request');
    expect((await refusalOf(h.api.decision(1, { decision: 'rejected', reason: 'x'.repeat(1001) }, csrf))).code)
      .toBe('invalid_request');
    expect((await refusalOf(h.api.decision(1, { decision: 'maybe' } as never, csrf))).code)
      .toBe('invalid_request');
    expect((await refusalOf(h.api.decision(1, { decision: 'accepted' }, 'not a token'))).code)
      .toBe('invalid_request');
    expect(h.calls).toHaveLength(0);
  });

  it('names the state a decision cannot be taken in, and another branch as not found', async () => {
    const conflict = harness(() => json({ error: 'state_conflict' }, 409));
    expect((await refusalOf(conflict.api.decision(1, { decision: 'accepted' }, csrf))).code)
      .toBe('state_conflict');
    const reserved = harness(() => json({ error: 'reserved_stock' }, 409));
    expect((await refusalOf(reserved.api.decision(1, { decision: 'accepted' }, csrf))).code)
      .toBe('reserved_stock');
    const foreign = harness(() => json({ error: 'not_found' }, 404));
    const failure = await refusalOf(foreign.api.decision(7, { decision: 'accepted' }, csrf));
    expect(failure.code).toBe('not_found');
    expect(closingRefusalMessage(failure)).toBe('La rendición no existe para esta cuenta.');
    const warehouse = harness(() => json({ error: 'forbidden' }, 403));
    expect((await refusalOf(warehouse.api.decision(1, { decision: 'rejected', reason: 'no' }, csrf))).code)
      .toBe('forbidden');
  });

  it('publishes the server refusal of a proposal and never a client guess', async () => {
    const h = harness(() => json({ error: 'commission_rate_missing' }, 409));
    const failure = await refusalOf(h.api.propose(1, csrf));
    expect(failure.code).toBe('commission_rate_missing');
    expect(closingRefusalMessage(failure)).toContain('porcentaje de comisión');
  });

  it('fails closed on a transport that is not this contract', async () => {
    const plain = harness(() => new Response('{"error":"forbidden"}', { status: 403 }));
    expect((await refusalOf(plain.api.detail(1))).code).toBe('invalid_response');
    const unadmitted = harness(() => json({ error: 'teapot' }, 418));
    expect((await refusalOf(unadmitted.api.detail(1))).code).toBe('invalid_response');
    const offline = harness(() => { throw new Error('offline'); });
    expect((await refusalOf(offline.api.detail(1))).code).toBe('network');
    const unexpected = harness(() => json(document({ id: 2 })));
    expect((await refusalOf(unexpected.api.detail(1))).code).toBe('invalid_response');
    const noToken = harness(() => json(openDocument(), 201));
    expect((await refusalOf(noToken.api.open(2, 'not a token'))).code).toBe('invalid_request');
    expect(noToken.calls).toHaveLength(0);
  });
});

/**
 * The material sheet of the document (S7, S8, S9): the used lines by model and then the scrap ones
 * by material id, each with the count, the difference and the delivery derived from it.
 */
const usedLine = (model: string, expected: string, counted: string | null) => ({
  kind: 'used', model, material_id: null, material: null, unit: 'unit', expected_quantity: expected,
  counted_quantity: counted,
  difference: counted === null ? null : String(Number(counted) - Number(expected)),
  delivered_quantity: counted });

const scrapLine = (material_id: number, material: string, expected: string, counted: string | null) =>
  ({ kind: 'scrap', model: null, material_id, material, unit: 'kg', expected_quantity: expected,
    counted_quantity: counted,
    difference: counted === null ? null
      : (Number(counted) - Number(expected)).toFixed(3),
    delivered_quantity: counted });

const materialLines = () => [usedLine('27-60', '12', '12'), usedLine('31-100', '9', '8'),
  scrapLine(1, 'Cobre', '12.400', '12.400'), scrapLine(3, 'Plomo', '84.500', '80.200')];

/** The accepted correction of a closed settlement: the drawer moved, and its delta is published. */

const acceptedCorrection = (overrides: Record<string, unknown> = {}) => ({
  id: 3, closing_id: 1, status: 'accepted', reason: 'conté mal el cajón',
  payload: { counted_cash: '6950.00' },
  proposed_by_account_id: 1, proposed_at: '2026-09-12T19:00:00Z',
  decided_by_account_id: 2, decided_at: '2026-09-12T19:10:00Z', decision_reason: '',
  effects: [{ kind: 'counted_cash', variant_id: null, quantity_delta: null, amount_delta: '-30.00',
    material_kind: null, model: null, material_id: null, material_quantity_delta: null }],
  ...overrides,
});

/** The correction that waits for the branch: no decision and no delta at all. */
const pendingCorrection = (overrides: Record<string, unknown> = {}) => ({
  id: 4, closing_id: 1, status: 'proposed', reason: 'la caja estaba mal',
  payload: { counted_quantities: [{ variant_id: 2, counted_quantity: 7 }] },
  proposed_by_account_id: 1, proposed_at: '2026-09-12T20:00:00Z',
  decided_by_account_id: null, decided_at: null, decision_reason: '', effects: [],
  ...overrides,
});

describe('the corrections a closed settlement publishes (S16)', () => {
  it('reads the accepted corrections with the deltas they applied', () => {
    const closing = parseClosing(JSON.stringify(document({ corrections: [acceptedCorrection()] })));
    expect(closing.corrections).toHaveLength(1);
    const [correction] = closing.corrections;
    expect(correction.status).toBe('accepted');
    expect(correction.reason).toBe('conté mal el cajón');
    expect(correction.payload.counted_cash_cents).toBe(695000n);
    expect(correction.payload.counted_quantities).toEqual([]);
    expect(correction.effects[0]).toMatchObject({ kind: 'counted_cash', amount_delta_cents: -3000n });
    expect(correction.decided_by_account_id).toBe(2);
  });

  it('reads the correction that waits for the branch with its status and no decision', () => {
    const closing = parseClosing(JSON.stringify(document({ corrections: [pendingCorrection()] })));
    expect(closing.corrections[0].status).toBe('proposed');
    expect(closing.corrections[0].decided_at).toBeNull();
    expect(closing.corrections[0].effects).toEqual([]);
    expect(closing.corrections[0].payload.counted_quantities[0]).toEqual(
      { variant_id: 2, counted_quantity: 7 });
    // An accepted correction may precede the pending one, and the pending one is always last.
    const both = parseClosing(JSON.stringify(document({
      corrections: [acceptedCorrection(), pendingCorrection()] })));
    expect(both.corrections.map(correction => correction.status)).toEqual(['accepted', 'proposed']);
  });

  it('refuses a document whose corrections are not ones it publishes (S16)', () => {
    // A rejected correction applied nothing and is never published.
    expect(() => parseClosing(JSON.stringify(document({
      corrections: [acceptedCorrection({ status: 'rejected', decision_reason: 'no' })] }))))
      .toThrow();
    // One correction waits at a time, and a decided correction is final: no accepted one follows.
    expect(() => parseClosing(JSON.stringify(document({
      corrections: [pendingCorrection(), pendingCorrection({ id: 5 })] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({
      corrections: [pendingCorrection(), acceptedCorrection({ id: 5 })] })))).toThrow();
    // A pending correction states no decision and journals nothing.
    expect(() => parseClosing(JSON.stringify(document({
      corrections: [pendingCorrection({ decided_at: '2026-09-12T21:00:00Z' })] })))).toThrow();
    expect(() => parseClosing(JSON.stringify(document({
      corrections: [pendingCorrection({
        effects: [{ kind: 'fund', variant_id: null, quantity_delta: null, amount_delta: '10.00',
          material_kind: null, model: null, material_id: null, material_quantity_delta: null }] })] }))))
      .toThrow();
    // A correction of another settlement is never described in this document.
    expect(() => parseClosing(JSON.stringify(document({
      corrections: [acceptedCorrection({ closing_id: 2 })] })))).toThrow();
    // An effect carries the unit of its kind, never the other one.
    expect(() => parseClosing(JSON.stringify(document({
      corrections: [acceptedCorrection({
        effects: [{ kind: 'stock', variant_id: 2, quantity_delta: -1, amount_delta: '-1.00',
          material_kind: null, model: null, material_id: null, material_quantity_delta: null }] })] }))))
      .toThrow();
    // A live settlement carries no corrections: it is corrected by its own rounds.
    expect(() => parseClosing(JSON.stringify(openDocument({
      corrections: [acceptedCorrection()] })))).toThrow();
  });

  it('publishes the proposal to the branch with the reason and only the values that changed', async () => {
    const h = harness(() => json(pendingCorrection(), 201));
    const correction = await h.api.correction(1, {
      reason: 'la caja estaba mal',
      payload: { counted_quantities: [{ variant_id: 2, counted_quantity: 7 }] },
    }, csrf);
    expect(correction.status).toBe('proposed');
    expect(h.calls[0].url).toBe('/api/closings/1/corrections');
    expect(h.calls[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(h.calls[0].init.body).toBe(
      '{"reason":"la caja estaba mal","payload":{"counted_quantities":[{"variant_id":2,"counted_quantity":7}]}}');
    expect(new Headers(h.calls[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
  });

  it('never sends a correction without a reason or without a value (S16)', async () => {
    const h = harness(() => json(pendingCorrection(), 201));
    expect((await refusalOf(h.api.correction(1, { reason: '   ', payload: { counted_cash: '1.00' } }, csrf)))
      .code).toBe('invalid_request');
    expect((await refusalOf(h.api.correction(1, { reason: 'un motivo', payload: {} }, csrf)))
      .code).toBe('invalid_request');
    expect((await refusalOf(h.api.correction(1,
      { reason: 'un motivo', payload: { counted_cash: 1 } } as never, csrf))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.correction(1,
      { reason: 'un motivo', payload: { fund: '1.00' } } as never, csrf))).code).toBe('invalid_request');
    expect(h.calls).toHaveLength(0);
  });

  it('decides the correction it was shown, with the same gate as the round (S14, S16)', async () => {
    const accepted = harness(() => json(acceptedCorrection()));
    const decided = await accepted.api.correctionDecision(3, { decision: 'accepted' }, csrf);
    expect(decided.status).toBe('accepted');
    expect(accepted.calls[0].url).toBe('/api/closings/corrections/3/decision');
    expect(accepted.calls[0].init.body).toBe('{"decision":"accepted"}');
    const rejected = harness(() => json(acceptedCorrection({ status: 'rejected',
      decided_at: '2026-09-12T19:10:00Z', decision_reason: 'no era así', effects: [] })));
    const returned = await rejected.api.correctionDecision(3,
      { decision: 'rejected', reason: '  no era así  ' }, csrf);
    expect(returned.status).toBe('rejected');
    expect(returned.decision_reason).toBe('no era así');
    expect(rejected.calls[0].init.body).toBe('{"decision":"rejected","reason":"no era así"}');
    // A decision the contract does not take never leaves the screen.
    const refused = harness(() => json(acceptedCorrection()));
    expect((await refusalOf(refused.api.correctionDecision(3, { decision: 'accepted', reason: 'x' } as never,
      csrf))).code).toBe('invalid_request');
    expect((await refusalOf(refused.api.correctionDecision(3, { decision: 'rejected' } as never, csrf)))
      .code).toBe('invalid_request');
    expect(refused.calls).toHaveLength(0);
  });

  it('does not describe a correction the server did not decide', async () => {
    // A decision route that answers the pending correction is not the answer this transport takes.
    const h = harness(() => json(pendingCorrection()));
    expect((await refusalOf(h.api.correctionDecision(3, { decision: 'accepted' }, csrf))).code)
      .toBe('invalid_response');
  });

  it('names the six refusals of a correction instead of reporting an outage', async () => {
    const notClosed = parseClosingRefusal('{"error":"correction_not_closed","closing_id":7}', 409);
    expect(notClosed.code).toBe('correction_not_closed');
    expect(notClosed.closing_id).toBe(7);
    for (const code of ['correction_pending', 'correction_decided', 'correction_payload',
      'correction_fund_started', 'correction_journal'] as const) {
      expect(parseClosingRefusal(`{"error":"${code}"}`, 409).code).toBe(code);
    }
    const pending = harness(() => json({ error: 'correction_pending' }, 409));
    expect((await refusalOf(pending.api.correction(1,
      { reason: 'otra', payload: { counted_cash: '1.00' } }, csrf))).code).toBe('correction_pending');
    const notClosedResponse = harness(() => json({ error: 'correction_not_closed', closing_id: 7 }, 409));
    const failure = await refusalOf(notClosedResponse.api.correction(7,
      { reason: 'una', payload: { counted_cash: '1.00' } }, csrf));
    expect(failure.code).toBe('correction_not_closed');
    expect(failure.refusal?.closing_id).toBe(7);
  });

  it('reads a correction that touches more lines than one request carried, whole (S1, S2)', () => {
    // The correction of a closed big settlement states one quantity per corrected variant and one
    // effect per accepted value: neither is a line count of the request the client sends.
    const quantities = Array.from({ length: 235 }, (_, index) =>
      ({ variant_id: index + 1, counted_quantity: index % 5 }));
    const effects = quantities.map(line => ({ kind: 'stock', variant_id: line.variant_id,
      quantity_delta: 1, amount_delta: null, material_kind: null, model: null, material_id: null,
      material_quantity_delta: null }));
    const closing = parseClosing(JSON.stringify(document({ corrections: [acceptedCorrection({
      payload: { counted_quantities: quantities }, effects })] })));
    expect(closing.corrections[0].payload.counted_quantities).toHaveLength(235);
    expect(closing.corrections[0].payload.counted_quantities[234])
      .toEqual({ variant_id: 235, counted_quantity: 4 });
    expect(closing.corrections[0].effects).toHaveLength(235);
    // The list of corrections of one settlement is its own list, not the sheet: a settlement corrected
    // many times is still one document.
    const many = parseClosing(JSON.stringify(document({ corrections:
      Array.from({ length: 191 }, (_, index) => acceptedCorrection({ id: 3 + index })) })));
    expect(many.corrections).toHaveLength(191);
    // And the payload is still the one this contract publishes: the same variant twice is refused.
    const repeated = [...quantities];
    repeated[200] = { variant_id: 200, counted_quantity: 1 };
    expect(() => parseClosing(JSON.stringify(document({ corrections: [acceptedCorrection({
      payload: { counted_quantities: repeated } })] })))).toThrow();
  });

  it('reads one correction on its own, which is what the two correction routes answer', () => {
    const correction = parseClosingCorrection(JSON.stringify(pendingCorrection()));
    expect(correction.closing_id).toBe(1);
    expect(correction.status).toBe('proposed');
    expect(correction.payload.counted_quantities).toHaveLength(1);
  });
});

/**
 * The accepted correction that moved the material sheet (S2, S3): the used model was 11 units and the
 * scrap one 82,500 kg, and each line publishes its own effect with the delta it applied.
 */
const acceptedMaterialCorrection = (overrides: Record<string, unknown> = {}) => ({
  id: 5, closing_id: 1, status: 'accepted', reason: 'La chatarra se pesó mal en el corte',
  payload: { material_quantities: [
    { kind: 'used', model: '31-100', counted_quantity: '11' },
    { kind: 'scrap', material_id: 3, counted_quantity: '82.500' }] },
  proposed_by_account_id: 1, proposed_at: '2026-09-12T19:00:00Z',
  decided_by_account_id: 2, decided_at: '2026-09-12T19:10:00Z', decision_reason: '',
  effects: [
    { kind: 'materials', variant_id: null, material_kind: 'used', model: '31-100', material_id: null,
      quantity_delta: null, material_quantity_delta: '3', amount_delta: null },
    { kind: 'materials', variant_id: null, material_kind: 'scrap', model: null, material_id: 3,
      quantity_delta: null, material_quantity_delta: '2.300', amount_delta: null }],
  ...overrides,
});

describe('the material sheet a closed settlement corrects (S2, S3)', () => {
  it('carries the corrected lines in the exact wire shape the sheet already posts (S2)', async () => {
    const h = harness(() => json(pendingCorrection({ payload: { material_quantities: [
      { kind: 'used', model: '12N5_3B', counted_quantity: '12' },
      { kind: 'scrap', material_id: 7, counted_quantity: '2.500' }] } }), 201));
    await h.api.correction(1, { reason: 'La chatarra se pesó mal en el corte', payload: {
      material_quantities: [
        { kind: 'used', model: '12N5_3B', counted_quantity: '12' },
        { kind: 'scrap', material_id: 7, counted_quantity: '2.500' }] } }, csrf);
    expect(h.calls[0].url).toBe('/api/closings/1/corrections');
    // The line shape is the one `POST /api/closings/{id}/materials` already posts: the one key the
    // kind names and the absolute count of its unit, never a difference (S2).
    expect(h.calls[0].init.body).toBe('{"reason":"La chatarra se pesó mal en el corte",'
      + '"payload":{"material_quantities":[{"kind":"used","model":"12N5_3B",'
      + '"counted_quantity":"12"},{"kind":"scrap","material_id":7,'
      + '"counted_quantity":"2.500"}]}}');
  });

  it('reads the materials effect with its own keys and its own delta (S3)', () => {
    const closing = parseClosing(JSON.stringify(document({ material_lines: materialLines(),
      corrections: [acceptedMaterialCorrection()] })));
    const [used, scrap] = closing.corrections[0].effects;
    // `quantity_delta` stays the stock-only integer and `amount_delta` the money-only one: a material
    // effect states neither of them and carries its own quantity, never zero.
    expect(used).toEqual({ kind: 'materials', variant_id: null, quantity_delta: null,
      amount_delta_cents: null, material_kind: 'used', model: '31-100', material_id: null,
      material_quantity_milli: 3000n });
    expect(scrap).toEqual({ kind: 'materials', variant_id: null, quantity_delta: null,
      amount_delta_cents: null, material_kind: 'scrap', model: null, material_id: 3,
      material_quantity_milli: 2300n });
    // The payload the warehouse sent is published as it was sent: one absolute count per key.
    expect(closing.corrections[0].payload.material_quantities).toEqual([
      { kind: 'used', model: '31-100', material_id: null, counted_quantity: '11' },
      { kind: 'scrap', model: null, material_id: 3, counted_quantity: '82.500' }]);
  });

  it('never counts a material effect as money nor as a stock quantity (S3)', () => {
    const closing = parseClosing(JSON.stringify(document({ material_lines: materialLines(),
      corrections: [acceptedMaterialCorrection()] })));
    expect(closingCorrectedAmounts(closing)).toEqual([]);
    expect(closingCorrectedCounts(closing)).toEqual([]);
    expect(closingCorrectedCommission(closing)).toBe(146160n);
    // The corrected lines of the sheet are the ones its own journal moved, in their own unit.
    expect(closingCorrectedMaterials(closing).map(entry => [entry.key, entry.corrected_milli]))
      .toEqual([['used:31-100', 11000n], ['scrap:3', 82500n]]);
  });

  it('degrades a material reply it cannot read to invalid_response, never to a zero (S3)', async () => {
    const effects = (effect: Record<string, unknown>) =>
      acceptedMaterialCorrection({ effects: [effect] });
    const materialEffect = { kind: 'materials', variant_id: null, material_kind: 'used',
      model: '31-100', material_id: null, quantity_delta: null, material_quantity_delta: '3',
      amount_delta: null };
    const refused = [
      // A material effect states neither a stock unit nor an amount.
      { ...materialEffect, quantity_delta: 3 },
      { ...materialEffect, amount_delta: '3.00' },
      // Neither side of the key at once, and exactly one of them.
      { ...materialEffect, material_id: 3 },
      { ...materialEffect, model: null },
      // A kind this contract does not publish.
      { ...materialEffect, material_kind: 'other' },
      // The scale belongs to the unit, and a delta of zero is not a delta.
      { ...materialEffect, material_quantity_delta: '3.000' },
      { ...materialEffect, material_quantity_delta: '0' },
      { ...materialEffect, material_quantity_delta: '-0' },
    ];
    for (const effect of refused) {
      expect(() => parseClosing(JSON.stringify(document({ material_lines: materialLines(),
        corrections: [effects(effect)] })))).toThrow();
    }
    // A published payload is the canonical list of the sheet: ordered, one line per key.
    for (const payload of [
      { material_quantities: [
        { kind: 'scrap', material_id: 3, counted_quantity: '82.500' },
        { kind: 'used', model: '31-100', counted_quantity: '11' }] },
      { material_quantities: [{ kind: 'used', model: '31-100', counted_quantity: '11.5' }] },
      { material_quantities: [] },
    ]) {
      expect(() => parseClosing(JSON.stringify(document({ material_lines: materialLines(),
        corrections: [acceptedMaterialCorrection({ payload })] })))).toThrow();
    }
    // And the transport reports it as a response it cannot read, never as a zero it could publish.
    const h = harness(() => json(effects({ ...materialEffect, amount_delta: '3.00' })));
    expect((await refusalOf(h.api.correctionDecision(5, { decision: 'accepted' }, csrf))).code)
      .toBe('invalid_response');
  });
});

// The branch's own catalogue, as the count sheet reads it when the admin counted a battery the
// cut did not know. The read is the branch's balance matrix: it carries every variant of the
// branch with the stock it holds, zero included (S4, S5, L38).
describe('the branch catalogue of the count sheet (S4, S5)', () => {
  // Capacity and the three stock quantities are JSON numbers in this contract, never text.
  const inventory = (overrides: Record<string, unknown> = {}) => ({
    location: { id: 2, name: 'Sopocachi' }, page: 1, page_size: 50, total_variants: 2,
    items: [
      { variant_id: 1, catalog_entry_id: 1, kind: 'battery', name: 'Bosch · S4', detail: '45 Ah · L',
        battery: { brand: 'Bosch', model: 'S4', capacity_ah: '45', polarity: 'L' }, fields: null,
        existing: 12, reserved: 0, available: 12 },
      { variant_id: 20, catalog_entry_id: 11, kind: 'battery', name: 'Toyo · NS60', detail: '65 Ah · R',
        battery: { brand: 'Toyo', model: 'NS60', capacity_ah: '65', polarity: 'R' }, fields: null,
        existing: 0, reserved: 0, available: 0 },
    ], ...overrides,
  });

  it('reads the branch catalogue with the search and the sheet page, stock as an exact quantity', async () => {
    const h = harness(() => json(inventory()));
    const variants = await h.api.catalogue(2, 'NS60');
    expect(h.calls[0].url).toBe('/api/inventory?location_id=2&page=1&page_size=50&kind=all&search=NS60');
    expect(variants).toEqual([
      { variant_id: 1, catalog_entry_id: 1, brand: 'Bosch', model: 'S4', capacity_ah: '45',
        polarity: 'L', existing: 12n },
      { variant_id: 20, catalog_entry_id: 11, brand: 'Toyo', model: 'NS60', capacity_ah: '65',
        polarity: 'R', existing: 0n },
    ]);
    // An empty search is the whole matrix, never an absent filter the contract would refuse.
    const all = harness(() => json(inventory()));
    await all.api.catalogue(2, '');
    expect(all.calls[0].url).toBe('/api/inventory?location_id=2&page=1&page_size=50&kind=all');
  });

  it('refuses a page that answers another branch, another page or another shape', async () => {
    const wrongBranch = harness(() => json(inventory({ location: { id: 3, name: 'Miraflores' } })));
    expect((await refusalOf(wrongBranch.api.catalogue(2, ''))).code).toBe('invalid_response');
    const wrongPage = harness(() => json(inventory({ page_size: 25 })));
    expect((await refusalOf(wrongPage.api.catalogue(2, ''))).code).toBe('invalid_response');
    const malformed = harness(() => json('{"items":[]}'));
    expect((await refusalOf(malformed.api.catalogue(2, ''))).code).toBe('invalid_response');
    const impossibleSearch = harness(() => json(inventory()));
    expect((await refusalOf(impossibleSearch.api.catalogue(2, 'a\0b'))).code).toBe('invalid_request');
  });

  it('offers both kinds of the catalogue, never only batteries (S4)', async () => {
    // The sheet counts every variant the branch holds, so the catalogue it completes the sheet from
    // is the branch's whole matrix: it asks for both kinds and it keeps the identity of each row.
    const both = harness(() => json(inventory({ total_variants: 1, items: [
      { variant_id: 40, catalog_entry_id: 20, kind: 'other', name: 'Agua acidulada',
        detail: 'volumen en L: 5 L', battery: null,
        fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
        existing: 3, reserved: 0, available: 3 },
    ] })));
    expect(await both.api.catalogue(2, '')).toEqual([{ variant_id: 40, catalog_entry_id: 20,
      name: 'Agua acidulada', detail: 'volumen en L: 5 L', existing: 3n }]);
    // The kind is the read's own: without it the server answers the battery listing alone, so a
    // product the branch holds would never be offered.
    expect(both.calls[0].url).toBe('/api/inventory?location_id=2&page=1&page_size=50&kind=all');
  });

  it('publishes the refusal of the read instead of an invented catalogue', async () => {
    const missing = harness(() => json({ error: 'not_found' }, 404));
    expect((await refusalOf(missing.api.catalogue(2, ''))).code).toBe('not_found');
    const offline = harness(() => json({ error: 'service_unavailable' }, 503));
    expect((await refusalOf(offline.api.catalogue(2, ''))).code).toBe('service_unavailable');
  });

  it('pages the catalogue with page, page_size and total_variants (S10)', async () => {
    const paged = harness(() => json(inventory({ page: 2, page_size: 25, total_variants: 51 })));
    const result = await paged.api.catalogue(2, 'NS60', 2, 25);
    expect(paged.calls[0].url)
      .toBe('/api/inventory?location_id=2&page=2&page_size=25&kind=all&search=NS60');
    expect(result.page).toBe(2);
    expect(result.page_size).toBe(25);
    expect(result.total_variants).toBe(51);
    expect(result.variants).toEqual([
      { variant_id: 1, catalog_entry_id: 1, brand: 'Bosch', model: 'S4', capacity_ah: '45',
        polarity: 'L', existing: 12n },
      { variant_id: 20, catalog_entry_id: 11, brand: 'Toyo', model: 'NS60', capacity_ah: '65',
        polarity: 'R', existing: 0n },
    ]);
    const size50 = harness(() => json(inventory({ page: 3, page_size: 50, total_variants: 101,
      items: [] })));
    const last = await size50.api.catalogue(2, '', 3, 50);
    expect(size50.calls[0].url)
      .toBe('/api/inventory?location_id=2&page=3&page_size=50&kind=all');
    expect(last.page).toBe(3);
    expect(last.page_size).toBe(50);
    expect(last.total_variants).toBe(101);
    expect(last.variants).toEqual([]);
  });

  it('keeps the legacy unpaged catalogue call and its array answer unchanged (S4, S10)', async () => {
    const legacy = harness(() => json(inventory()));
    const variants = await legacy.api.catalogue(2, 'NS60');
    expect(Array.isArray(variants)).toBe(true);
    expect(legacy.calls[0].url)
      .toBe('/api/inventory?location_id=2&page=1&page_size=50&kind=all&search=NS60');
    expect(variants).toEqual([
      { variant_id: 1, catalog_entry_id: 1, brand: 'Bosch', model: 'S4', capacity_ah: '45',
        polarity: 'L', existing: 12n },
      { variant_id: 20, catalog_entry_id: 11, brand: 'Toyo', model: 'NS60', capacity_ah: '65',
        polarity: 'R', existing: 0n },
    ]);
  });

  it('refuses a catalogue page that answers another page, size, branch or shape', async () => {
    const wrongPage = harness(() => json(inventory({ page: 1, page_size: 25, total_variants: 51 })));
    expect((await refusalOf(wrongPage.api.catalogue(2, '', 2, 25))).code).toBe('invalid_response');
    const wrongSize = harness(() => json(inventory({ page: 2, page_size: 50, total_variants: 51 })));
    expect((await refusalOf(wrongSize.api.catalogue(2, '', 2, 25))).code).toBe('invalid_response');
    const wrongBranch = harness(() => json(inventory({ location: { id: 3, name: 'Miraflores' },
      page: 2, page_size: 25, total_variants: 51 })));
    expect((await refusalOf(wrongBranch.api.catalogue(2, '', 2, 25))).code)
      .toBe('invalid_response');
    const missingTotal = harness(() => json({ location: { id: 2, name: 'Sopocachi' }, page: 2,
      page_size: 25, items: [] }));
    expect((await refusalOf(missingTotal.api.catalogue(2, '', 2, 25))).code)
      .toBe('invalid_response');
    const negativeTotal = harness(() => json(inventory({ page: 2, page_size: 25,
      total_variants: -1 })));
    expect((await refusalOf(negativeTotal.api.catalogue(2, '', 2, 25))).code)
      .toBe('invalid_response');
    const invalid = harness(() => json(inventory()));
    expect((await refusalOf(invalid.api.catalogue(2, '', 0, 25))).code).toBe('invalid_request');
    expect((await refusalOf(invalid.api.catalogue(2, '', 2, 10))).code).toBe('invalid_request');
    expect((await refusalOf(invalid.api.catalogue(2, 'a\0b', 2, 25))).code)
      .toBe('invalid_request');
    expect(invalid.calls).toHaveLength(0);
  });

  it('reads a reloaded sheet whose row the system did not have, with no expected quantity', () => {
    const grown = parseClosing(JSON.stringify(document({ count_lines: [
      countedLine(),
      countedLine({ variant_id: 20, catalog_entry_id: 11, brand: 'Toyo', model: 'NS60',
        capacity_ah: '65', polarity: 'R', expected_quantity: 0, counted_quantity: 3 }),
      productLine({ variant_id: 21, catalog_entry_id: 12, expected_quantity: 0 })] })));
    const added = grown.count_lines[1];
    expect(added.expected_quantity).toBe(0);
    expect(added.counted_quantity).toBe(3);
    // A product added by hand is a row of the same sheet, read with its own identity and no
    // expected quantity either (S3, S4).
    expect(grown.count_lines[2]).toEqual(productLine({ variant_id: 21, catalog_entry_id: 12,
      expected_quantity: 0 }));
  });
});


// The warehouse board across branches (S12): a newest-first index with the count differences of
// each count sheet and the signed cash difference of each settlement document.
const boardRow = (overrides: Record<string, unknown> = {}) => ({
  id: 2, branch_location_id: 2, branch_name: 'Sucursal A', status: 'open',
  period_start: '2026-03-23T18:30:00Z', cut_at: '2026-04-23T18:30:00Z', closed_at: null,
  count_differences: 2, cash_difference: '12.34', ...overrides,
});

const boardPage = (overrides: Record<string, unknown> = {}) => ({
  page: 1, page_size: 25, total_closings: 2, closings: [
    boardRow(),
    boardRow({ id: 1, branch_location_id: 3, branch_name: 'Sucursal B', status: 'closed',
      period_start: '2026-02-23T18:00:00Z', cut_at: '2026-03-23T18:30:00Z',
      closed_at: '2026-03-23T18:31:10Z', count_differences: 0, cash_difference: '-150.00' }),
  ], ...overrides,
});

describe('the warehouse board (S5, S12)', () => {
  it('builds only the exact board query, with the optional status omitted or included', () => {
    expect(closingBoardPath(2, 25)).toBe('/api/closings/board?page=2&page_size=25');
    expect(closingBoardPath(2, 25, 'open'))
      .toBe('/api/closings/board?page=2&page_size=25&status=open');
    expect(closingBoardPath(1, 10, 'closed'))
      .toBe('/api/closings/board?page=1&page_size=10&status=closed');
    for (const [page, size] of [[0, 25], [1, 20], [1, 10.5], [-1, 50]] as const) {
      expect(() => closingBoardPath(page, size)).toThrow();
    }
    expect(() => closingBoardPath(1, 25, 'settled' as never)).toThrow();
  });

  it('reads one newest-first board page with count differences and signed cash cents', () => {
    const page = parseClosingBoardPage(JSON.stringify(boardPage()));
    expect(page.page).toBe(1);
    expect(page.page_size).toBe(25);
    expect(page.total_closings).toBe(2);
    expect(page.closings).toEqual([
      { id: 2, branch_location_id: 2, branch_name: 'Sucursal A', status: 'open',
        period_start: '2026-03-23T18:30:00Z', cut_at: '2026-04-23T18:30:00Z', closed_at: null,
        count_differences: 2, cash_difference_cents: 1234n },
      { id: 1, branch_location_id: 3, branch_name: 'Sucursal B', status: 'closed',
        period_start: '2026-02-23T18:00:00Z', cut_at: '2026-03-23T18:30:00Z',
        closed_at: '2026-03-23T18:31:10Z', count_differences: 0,
        cash_difference_cents: -15000n },
    ]);
    // A page beyond the last one is legitimately empty.
    expect(parseClosingBoardPage(JSON.stringify(boardPage({ page: 3, closings: [] }))).closings)
      .toEqual([]);
  });

  it('refuses a board page with malformed rows, unknown keys or non-canonical money', () => {
    const refuses = (body: unknown) => expect(() =>
      parseClosingBoardPage(JSON.stringify(body))).toThrow();
    refuses(boardPage({ extra: 1 }));
    const missing: Record<string, unknown> = boardRow();
    delete missing.count_differences;
    refuses(boardPage({ closings: [missing] }));
    refuses(boardPage({ closings: [boardRow({ branch_name: '' })] }));
    refuses(boardPage({ closings: [boardRow({ status: 'settled' })] }));
    refuses(boardPage({ closings: [boardRow({ count_differences: -1 })] }));
    refuses(boardPage({ closings: [boardRow({ count_differences: '2' })] }));
    refuses(boardPage({ closings: [boardRow({ count_differences: 1.5 })] }));
    refuses(boardPage({ closings: [boardRow({ pending_batteries: 2 })] }));
    // The money is canonical signed two-decimal text, never a float, comma or padded shape.
    for (const money of ['12,34', '12.3', '00.50', '-0.00', 12.34, '1e2']) {
      refuses(boardPage({ closings: [boardRow({ cash_difference: money })] }));
    }
    // A closed row states its closure instant and its difference; an open one states neither.
    refuses(boardPage({ total_closings: 1, closings: [boardRow({
      status: 'closed', closed_at: null, cash_difference: '-1.00' })] }));
    refuses(boardPage({ total_closings: 1, closings: [boardRow({
      closed_at: '2026-04-24T18:30:00Z' })] }));
    refuses(boardPage({ total_closings: 1, closings: [boardRow({
      status: 'closed', closed_at: '2026-04-24T18:30:00Z', cash_difference: null })] }));
    refuses(boardPage({ closings: [boardRow({ cut_at: '2026-03-22T18:30:00Z' })] }));
    // Rows are newest first and never repeat or reorder a tie by id.
    refuses(boardPage({ closings: [boardRow({ id: 1, cut_at: '2026-03-23T18:30:00Z',
      period_start: '2026-02-23T18:00:00Z' }), boardRow({ id: 2 })] }));
    refuses(boardPage({ closings: [boardRow({ id: 1 }), boardRow({ id: 2 })] }));
    // The page contract is the history's own.
    refuses(boardPage({ page: 0 }));
    refuses(boardPage({ page_size: 20 }));
    refuses(boardPage({ total_closings: -1 }));
    refuses(boardPage({ page: 2, page_size: 25, total_closings: 2 }));
  });

  it('reads the board with the requested page, size and optional status', async () => {
    const h = harness(() => json(boardPage()));
    const page = await h.api.board(1, 25);
    expect(page.closings.map(row => row.id)).toEqual([2, 1]);
    expect(h.calls[0].url).toBe('/api/closings/board?page=1&page_size=25');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    expect(new Headers(h.calls[0].init.headers).has('X-CSRF-Token')).toBe(false);
    const filtered = harness(() => json(boardPage({ page: 2, page_size: 10, total_closings: 11,
      closings: [boardRow()] })));
    await filtered.api.board(2, 10, 'open');
    expect(filtered.calls[0].url)
      .toBe('/api/closings/board?page=2&page_size=10&status=open');
  });

  it('refuses an invalid board query, a wrong answer page or a malformed response', async () => {
    const h = harness(() => json(boardPage()));
    expect((await refusalOf(h.api.board(0, 25))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.board(1, 20))).code).toBe('invalid_request');
    expect((await refusalOf(h.api.board(1, 25, 'settled' as never))).code)
      .toBe('invalid_request');
    const wrong = harness(() => json(boardPage({ page: 2 })));
    expect((await refusalOf(wrong.api.board(1, 25))).code).toBe('invalid_response');
    const malformed = harness(() => json('{"page":1}'));
    expect((await refusalOf(malformed.api.board(1, 25))).code).toBe('invalid_response');
    const forbidden = harness(() => json({ error: 'forbidden' }, 403));
    expect((await refusalOf(forbidden.api.board(1, 25))).code).toBe('forbidden');
  });
});
