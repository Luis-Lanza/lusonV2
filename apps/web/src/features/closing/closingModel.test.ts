import { describe, expect, it } from 'vitest';
import * as model from './model';
import {
  canonicalCountPayload, canonicalDrawerPayload, closingAcceptance, closingAccountLabel,
  closingBlockers, closingBlockReason, closingCents, closingDecisionPayload, closingDecisionReadiness,
  closingDifferenceName, closingIsBatteryLine, closingLineDifference, closingLineLabel, closingMomentText,
  closingAssumedQuantity, closingChangedTag, closingCountDifferenceText, closingCountMatchTag,
  closingCountReading, closingSeedQuantity,
  closingPeriod, closingPeriodLabel, closingQuantityText,
  closingRail, closingMoneyText, closingRoundStateLabel, closingSheetChanges, closingSignedCents,
  closingExpenseEffect, closingExpenseMotive, closingExpenseNote,
  closingEvidencePath, closingEvidenceSizeText, closingEvidenceText,
  closingSignedText, closingMovementTotalLabel, drawerDraftFrom, drawerView, emptyDrawerDraft,
  filterCountLines,
  filterMaterialRows,
  canonicalCorrection, canonicalCorrectionBody, closingAcceptedCorrections, closingCorrectedAmounts,
  closingCorrectedCommission, closingCorrectedCounts, closingCorrectedMaterials,
  closingCorrectionPreview,
  closingCorrectionReadiness, closingPendingCorrection, correctionDraftFrom,
  closingAddLine, closingCatalogueOptions, closingCountChanges, closingLineIsOutsideSystem,
  closingCataloguePageCount, closingCataloguePageParams, closingCataloguePageSizes,
  closingCatalogueSlice, closingBranchMatches, closingBoardLastActionText, closingBoardPageSizes,
  closingBoardStatusGroups, closingDifferenceBatteryCount, closingDifferenceCountText,
  closingDifferenceFirstLines,
  closingSheetRows, closingSheetVariantIDs, filterClosingBoardRows,
  closingEnvelope, emptyPurchaseFundDraft, purchaseFundDraftFrom, purchaseFundView,
  closingBalanceStrip, closingBalancesLabel, closingMaterialDeliveryHelp, closingMaterialDifferenceText,
  closingMaterialEmptySheet, closingMaterialKindLabels, closingMaterialLines,
  closingMaterialMilli, closingMaterialQuantityIsCanonical, closingMaterialQuantityLabel,
  closingMaterialQuantityText, closingMaterialReading, closingMaterialSeed,
  closingMaterialSignedText, closingMaterialWireText, closingOfferedTabs,
  closingPendingCorrectionMarker, closingTabAfter, closingTabLabels,
  closingTabMarker, closingTabOrder, closingTabsLabel, emptyMaterialDraft, materialDraftFrom,
  type Closing, type ClosingCatalogueVariant, type ClosingCountLine,
  type ClosingBoardRow, type ClosingCorrection, type ClosingProductLine,
  type ClosingMaterialLine, type ClosingOffer, type ClosingPurchaseFund, type ClosingRound,
  type MaterialCountedInput,
  type CorrectionDraft, type DrawerDraft, type PurchaseFundDraft,
} from './model';

// The numbers of the chosen artboard (design/rendicion-de-cuentas/03-mesa-conteo.html), read as
// a fixture: Bs 7.015,00 expected, Bs 6.980,00 counted, Bs 900,00 fund, 4,50 % of Bs 32.480,00.
const line = (variant_id: number, expected: number, counted: number | null,
  overrides: Partial<ClosingCountLine> = {}): ClosingCountLine => Object.freeze({
  variant_id, catalog_entry_id: variant_id, brand: 'Bosch', model: 'S4', capacity_ah: '45',
  polarity: variant_id % 2 === 0 ? 'R' : 'L', expected_quantity: expected, counted_quantity: counted,
  held_in_case_quantity: 0,
  ...overrides,
});

// One line of the second kind: the name of the product and the detail the catalogue composes of
// its typed fields, with no battery attribute at all (S3).
const productLine = (overrides: Partial<ClosingProductLine> = {}): ClosingProductLine =>
  Object.freeze({ variant_id: 20, catalog_entry_id: 11, name: 'Agua acidulada', detail: '1 L',
    expected_quantity: 3, counted_quantity: 3, held_in_case_quantity: 0, ...overrides });

const lines: readonly ClosingCountLine[] = [
  line(1, 12, 12), line(2, 9, 8), line(3, 14, 14), line(4, 11, 13), line(5, 7, 7), line(6, 6, 6),
  line(7, 4, 3), line(8, 2, 2), line(9, 1, 1), line(10, 3, null, { model: 'Power', capacity_ah: '110' }),
  line(11, 2, null, { model: 'S5', capacity_ah: '100' }),
];

/**
 * The purchase fund of the artboard (design/rendicion-caja-y-chatarra/01-mesa-dos-pestanas.html):
 * Bs 2.000,00 inherited, Bs 1.621,00 spent in cash, Bs 379,00 expected, Bs 375,00 counted and
 * Bs 1.500,00 left for the next period (S1, S5, S6).
 */
const purchaseFund = (overrides: Partial<ClosingPurchaseFund> = {}): ClosingPurchaseFund =>
  Object.freeze({
    opening_cents: 200000n, purchases_total_cents: 162100n, purchases_cash_cents: 162100n,
    expected_cents: 37900n, counted_cents: 37500n, difference_cents: -400n, new_cents: 150000n,
    ...overrides,
  });

const closing = (overrides: Partial<Closing> = {}): Closing => Object.freeze({
  id: 1, branch_location_id: 2, branch_name: 'Sopocachi', status: 'open',
  period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z', closed_at: null,
  commission_rate_percent: null,
  opening_cash_cents: 80000n, cash_sales_cents: 643000n, cash_expenses_cents: 21500n,
  cash_effective_cents: -21500n,
  counted_cash_cents: null, contributed_cash_cents: 0n, closing_cash_cents: null,
  sales_total_cents: 3248000n, commission_amount_cents: 146160n,
  transfer_total_cents: 118000n, cheque_total_cents: 276000n,
  observation: '', opened_by_account_id: 1, count_lines: lines, rounds: [], corrections: [],
  expenses: [], cash_movement_totals: [],
  material_lines: null,
  purchase_fund: purchaseFund(),
  ...overrides,
});

/** The first settlement of a branch (S11): no inherited fund, no sales, an empty till. */
const bootstrap = (overrides: Partial<Closing> = {}): Closing => closing({
  opening_cash_cents: 0n, cash_sales_cents: 0n, cash_expenses_cents: 0n,
  cash_effective_cents: 0n,
  sales_total_cents: 0n, commission_amount_cents: 0n,
  transfer_total_cents: 0n, cheque_total_cents: 0n, ...overrides,
});

describe('S1 the settlement and its period', () => {
  it('shows the period as the range between two rendiciones', () => {
    const period = closingPeriod('2026-08-12T18:00:00Z', '2026-09-12T18:30:00Z');
    expect(period.from).toBe('12 ago 2026');
    expect(period.to).toBe('12 sept 2026');
    expect(period.empty).toBe(false);
    expect(closingPeriodLabel(period)).toBe('12 ago 2026 → 12 sept 2026');
  });

  it('marks the bootstrap settlement, which starts and cuts at the same instant', () => {
    const period = closingPeriod('2026-08-12T18:00:00Z', '2026-08-12T18:00:00Z');
    expect(period.empty).toBe(true);
    expect(closingPeriodLabel(period)).toBe('12 ago 2026 → 12 ago 2026');
  });

  it('never names the act with the retired word, in any exported message or label', () => {
    const surfaces: string[] = [];
    for (const value of Object.values(model)) {
      if (typeof value === 'string') surfaces.push(value);
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const inner of Object.values(value as Record<string, unknown>)) {
          if (typeof inner === 'string') surfaces.push(inner);
        }
      }
    }
    expect(surfaces.length).toBeGreaterThan(5);
    for (const surface of surfaces) expect(surface.toLowerCase()).not.toContain('arqueo');
  });

  it('names the four states of the settlement', () => {
    expect(model.closingStatusLabels.open).toBe('Abierta');
    expect(model.closingStatusLabels.closed).toBe('Cerrada');
    expect(model.closingIsLive('proposed')).toBe(true);
    expect(model.closingIsLive('closed')).toBe(false);
    expect(model.closingIsEditable('rejected')).toBe(true);
    expect(model.closingIsEditable('proposed')).toBe(false);
  });
});

describe('S8 the drawer and its difference', () => {
  it('derives the expected drawer from the inherited fund and the period cash', () => {
    const rail = closingRail(closing());
    expect(rail.expected_cents).toBe(701500n);
    expect(closingMoneyText(rail.expected_cents)).toBe('Bs 7.015,00');
  });

  it('shows a shortage with its sign and its name', () => {
    const rail = closingRail(closing({ counted_cash_cents: 698000n, closing_cash_cents: 90000n }));
    expect(rail.difference_cents).toBe(-3500n);
    expect(closingSignedText(-3500n)).toBe('− Bs 35,00');
    expect(closingDifferenceName(-3500n)).toBe('Faltante');
    expect(rail.taken_cents).toBe(608000n);
    expect(closingMoneyText(rail.taken_cents!)).toBe('Bs 6.080,00');
  });

  it('shows a surplus with its sign and its name, and a match as no difference', () => {
    const surplus = closingRail(closing({ counted_cash_cents: 705000n }));
    expect(surplus.difference_cents).toBe(3500n);
    expect(closingSignedText(surplus.difference_cents!)).toBe('+ Bs 35,00');
    expect(closingDifferenceName(surplus.difference_cents!)).toBe('Sobrante');
    expect(closingDifferenceName(0n)).toBe('Sin diferencia');
  });

  it('publishes the difference and what the warehouse takes only once the drawer states them', () => {
    const partial = closingRail(closing({ counted_cash_cents: 698000n }));
    expect(partial.difference_cents).toBe(-3500n);
    expect(partial.taken_cents).toBeNull();
  });

  it('reads a signed amount, never a float', () => {
    expect(closingSignedCents('-35.00')).toBe(-3500n);
    expect(closingSignedCents('35.00')).toBe(3500n);
    expect(closingCents('7015.00')).toBe(701500n);
    expect(() => closingSignedCents('-0.00')).toThrow();
    expect(() => closingCents('7.015,00')).toThrow();
    expect(() => closingSignedCents('35')).toThrow();
  });
});

describe('S9 the commission is reported beside the drawer and inside no cash identity', () => {
  it('leaves the expected drawer and the taken cash untouched by the commission', () => {
    const without = closingRail(closing({ commission_amount_cents: 0n }));
    const withMoney = closingRail(closing({ commission_amount_cents: 999_999_900n }));
    expect(withMoney.expected_cents).toBe(without.expected_cents);
    expect(withMoney.difference_cents).toBe(without.difference_cents);
    expect(withMoney.taken_cents).toBe(without.taken_cents);
    expect(withMoney.commission_cents).toBe(999_999_900n);
  });

  it('keeps the electronic collection out of the till as well (S13)', () => {
    const rail = closingRail(closing({ transfer_total_cents: 118000n,
      cheque_total_cents: 276000n }));
    expect(rail.expected_cents).toBe(701500n);
    expect(rail.expected_cents).toBe(rail.opening_cents + rail.cash_sales_cents
      + rail.cash_effective_cents);
    expect(rail.cheque_cents).toBe(276000n);
    expect(rail.transfer_cents).toBe(118000n);
    expect(rail.transfer_cents + rail.cheque_cents).toBe(394000n);
    expect(rail).not.toHaveProperty('card_cents');
    expect(rail.expected_cents).not.toBe(rail.opening_cents + rail.cash_sales_cents
      + rail.cash_effective_cents + rail.cheque_cents);
  });

  it('reads the published signed effect and never subtracts the net expense a second time (S4, S13)', () => {
    // The reproduced drawer: 100.00 inherited, 45.50 paid out and 30.00 received, so the window's signed
    // effect is −15.50 and the expectation is 84.50. The net expense of 45.50 is one term of that effect
    // already, so subtracting it as well would state 54.50 and the book would expect 84.50: two numbers
    // of one till (S13).
    const rail = closingRail(closing({ opening_cash_cents: 10000n, cash_sales_cents: 0n,
      cash_expenses_cents: 4550n, cash_effective_cents: -1550n }));
    expect(rail.expected_cents).toBe(8450n);
    expect(closingMoneyText(rail.expected_cents)).toBe('Bs 84,50');
    expect(rail.expected_cents).not.toBe(rail.opening_cents + rail.cash_sales_cents
      - rail.cash_expenses_cents);
    // The expense the screen reports is still what the branch paid, not the net of the whole window.
    expect(rail.cash_expenses_cents).toBe(4550n);
  });
});

describe('S17 the acta prints the terms of the effect it publishes', () => {
  // The reproduced window: 500.00 inherited, 100.00 collected in cash, 30.00 of gastos, an aporte of
  // 200.00, a recaudación of 100.00 and the 25.00 of a sale that came back. The effect is
  // +200.00 − 30.00 − 100.00 − 25.00 = +45.00 and the expectation is 500.00 + 100.00 + 45.00 = 645.00.
  const everyKind = () => closing({
    opening_cash_cents: 50000n, cash_sales_cents: 10000n, cash_expenses_cents: 3000n,
    cash_effective_cents: 4500n,
    cash_movement_totals: [
      { kind: 'aporte', effective_cents: 20000n },
      { kind: 'recaudacion', effective_cents: -10000n },
      { kind: 'devolucion', effective_cents: -2500n },
    ],
  });

  it('prints a line per kind of the window and they add up to the expectation it prints', () => {
    const rail = closingRail(everyKind());
    expect(rail.movement_totals.map(line => line.kind)).toEqual(['aporte', 'recaudacion', 'devolucion']);
    expect(rail.movement_totals.map(line => line.effective_cents)).toEqual([20000n, -10000n, -2500n]);
    // The terms a reader prints: the fund it inherited, the cash of its sales, minus the net expense and
    // plus the signed effect of every other kind.
    const printed = rail.opening_cents + rail.cash_sales_cents - rail.cash_expenses_cents
      + rail.movement_totals.reduce((sum, line) => sum + line.effective_cents, 0n);
    expect(printed).toBe(rail.expected_cents);
    expect(printed).toBe(64500n);
    // And it is the server's own identity, never a second arithmetic: the expense is already one term of
    // the effect, so subtracting it twice would state another drawer.
    expect(rail.expected_cents).toBe(rail.opening_cents + rail.cash_sales_cents
      + rail.cash_effective_cents);
    expect(rail.expected_cents).not.toBe(rail.opening_cents + rail.cash_sales_cents
      - rail.cash_expenses_cents);
  });

  it('prints no line for a kind the window never moved, and still adds up', () => {
    // A period that paid only gastos: the list is empty and the printed terms are the four the acta always
    // printed, which is the number it always showed.
    const rail = closingRail(closing());
    expect(rail.movement_totals).toEqual([]);
    expect(rail.opening_cents + rail.cash_sales_cents - rail.cash_expenses_cents)
      .toBe(rail.expected_cents);
    // A window that moved only a return prints that one term and nothing else.
    const returned = closingRail(closing({ opening_cash_cents: 50000n, cash_sales_cents: 0n,
      cash_expenses_cents: 0n, cash_effective_cents: -2500n,
      cash_movement_totals: [{ kind: 'devolucion', effective_cents: -2500n }] }));
    expect(returned.movement_totals).toHaveLength(1);
    expect(returned.opening_cents + returned.cash_sales_cents
      + returned.movement_totals[0].effective_cents).toBe(returned.expected_cents);
    expect(returned.expected_cents).toBe(47500n);
  });

  it('names every kind the book writes in Spanish', () => {
    expect(closingMovementTotalLabel('aporte')).toBe('Aportes del período');
    expect(closingMovementTotalLabel('recaudacion')).toBe('Recaudaciones del período');
    expect(closingMovementTotalLabel('devolucion')).toBe('Devoluciones del período');
  });
});

describe('S1, S5, S6 the purchase fund is the branch\'s second envelope', () => {
  it('reads the inherited balance, the purchases, the expectation and the difference', () => {
    const fund = closing().purchase_fund!;
    expect(closingMoneyText(fund.opening_cents)).toBe('Bs 2.000,00');
    expect(closingMoneyText(fund.purchases_cash_cents)).toBe('Bs 1.621,00');
    expect(closingMoneyText(fund.expected_cents)).toBe('Bs 379,00');
    // This fixture has no fund movements: a period with aportes or corrections publishes an
    // expectation above the inherited balance minus its cash purchases (S9).
    expect(fund.expected_cents).toBe(fund.opening_cents - fund.purchases_cash_cents);
    const withEffect = closing({ purchase_fund: purchaseFund({ opening_cents: 0n,
      purchases_total_cents: 0n, purchases_cash_cents: 0n, expected_cents: 25000n,
      counted_cents: null, difference_cents: null }) }).purchase_fund!;
    expect(withEffect.expected_cents).toBe(25000n);
    expect(withEffect.expected_cents).not.toBe(withEffect.opening_cents - withEffect.purchases_cash_cents);
    expect(closingMoneyText(fund.counted_cents!)).toBe('Bs 375,00');
    expect(closingSignedText(fund.difference_cents!)).toBe('− Bs 4,00');
    expect(closingDifferenceName(fund.difference_cents!)).toBe('Faltante');
    // The amount the warehouse leaves opens the next period and is not the one it counted (S5, S6).
    expect(closingMoneyText(fund.new_cents!)).toBe('Bs 1.500,00');
    // A payload that does not publish the envelope leaves the settlement without one.
    expect(closing({ purchase_fund: null }).purchase_fund).toBeNull();
  });

  it('keeps the envelope inside no cash identity and out of the commission (S12)', () => {
    const without = closing({ purchase_fund: null });
    const heavy = closing({ purchase_fund: purchaseFund({ opening_cents: 900000n,
      purchases_cash_cents: 100000n, expected_cents: 800000n, counted_cents: 0n,
      difference_cents: -800000n, new_cents: 999900n }) });
    // Not one number of the drawer moves: the envelope is settled apart from it (S1, S12).
    expect(closingRail(heavy)).toEqual(closingRail(without));
    expect(closingRail(heavy).expected_cents).toBe(701500n);
    expect(closingRail(heavy).difference_cents).toBeNull();
    expect(closingRail(heavy).commission_cents).toBe(146160n);
  });

  it('reads the envelope the warehouse types and publishes its difference with its sign (S5, S8)', () => {
    const fund = closing().purchase_fund!;
    const empty = purchaseFundView(fund, emptyPurchaseFundDraft);
    expect(empty.counted_cents).toBeNull();
    expect(empty.new_cents).toBeNull();
    expect(empty.difference_cents).toBeNull();
    expect(empty.expected_cents).toBe(37900n);
    expect(empty.problem).toBe('');
    const typed = purchaseFundView(fund, { counted: '375,00', cash: '1.500,00' });
    expect(typed.counted_cents).toBe(37500n);
    expect(typed.new_cents).toBe(150000n);
    expect(typed.difference_cents).toBe(-400n);
    // A count above the expectation is a surplus, published with its sign like the drawer's.
    expect(purchaseFundView(fund, { counted: '400,00', cash: '' }).difference_cents).toBe(2100n);
    expect(closingDifferenceName(purchaseFundView(fund, { counted: '400,00', cash: '' })
      .difference_cents!)).toBe('Sobrante');
  });

  it('never bounds the new amount by what was counted (S5)', () => {
    const fund = closing().purchase_fund!;
    // The warehouse brings money from outside the branch, so it may leave more than it found.
    const more = purchaseFundView(fund, { counted: '375,00', cash: '5.000,00' });
    expect(more.new_cents).toBe(500000n);
    expect(more.difference_cents).toBe(-400n);
    expect(more.problem).toBe('');
    expect(canonicalDrawerPayload(emptyDrawerDraft, { counted: '375,00', cash: '5.000,00' }))
      .toMatchObject({ purchase_fund_counted: '375.00', purchase_fund_cash: '5000.00' });
  });

  it('renders an envelope amount with its own sign, because it can be negative (S3)', () => {
    // The expectation is negative whenever the envelope spent more than it inherited, and it is
    // shown as it is instead of failing to render a settlement the server published.
    expect(closingMoneyText(purchaseFund({ expected_cents: -12050n }).expected_cents))
      .toBe('− Bs 120,50');
    expect(closingMoneyText(-120500n)).toBe('− Bs 1.205,00');
  });

  it('refuses an amount of the envelope it cannot read (S5)', () => {
    const unreadable = purchaseFundView(closing().purchase_fund!, { counted: '375,001', cash: '' });
    expect(unreadable.problem).toBe(model.closingAmountMessage);
    expect(unreadable.counted_cents).toBeNull();
    expect(unreadable.difference_cents).toBeNull();
    // The envelope is a non-negative amount, exactly like the rest of the drawer draft.
    expect(() => canonicalDrawerPayload(emptyDrawerDraft, { counted: '-1', cash: '' }))
      .toThrow(model.closingAmountMessage);
  });

  it('states both keys of the envelope in the drawer draft, and neither when it states none', () => {
    expect(canonicalDrawerPayload({ counted: '6.980,00', contribution: '0,00', fund: '900,00',
      observation: '' }, { counted: '375,00', cash: '1.500,00' })).toEqual({
      counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00', observation: '',
      purchase_fund_counted: '375.00', purchase_fund_cash: '1500.00' });
    // An envelope nobody counted states neither key: an absent one is not an invented zero.
    expect(canonicalDrawerPayload(emptyDrawerDraft, emptyPurchaseFundDraft)).toEqual({
      counted_cash: null, contributed_cash: '0.00', closing_cash: null, observation: '' });
    // The two sides are independent: a counted envelope with no new amount yet is stated as such.
    expect(canonicalDrawerPayload(emptyDrawerDraft, { counted: '375,00', cash: '' })).toEqual({
      counted_cash: null, contributed_cash: '0.00', closing_cash: null, observation: '',
      purchase_fund_counted: '375.00', purchase_fund_cash: null });
  });

  it('seeds the envelope draft from the settlement, count and new amount included', () => {
    expect(purchaseFundDraftFrom(closing())).toEqual<PurchaseFundDraft>({ counted: '375,00',
      cash: '1.500,00' });
    // An uncounted envelope reopens empty, never with an invented zero.
    expect(purchaseFundDraftFrom(closing({ purchase_fund: purchaseFund({ counted_cents: null,
      difference_cents: null, new_cents: null }) }))).toEqual<PurchaseFundDraft>({ counted: '',
        cash: '' });
    expect(purchaseFundDraftFrom(closing({ purchase_fund: null }))).toEqual<PurchaseFundDraft>({
      counted: '', cash: '' });
  });

  it('says in words that the envelope is apart and what the new amount is for (S1, S5)', () => {
    expect(model.closingEnvelopeApartHelp).toContain('sobre aparte');
    expect(model.closingEnvelopeApartHelp).toContain('ninguna venta lo alimenta');
    expect(model.closingEnvelopeNewHelp).toContain('baterías usadas y chatarra');
    expect(model.closingEnvelopeNewHelp).toContain('período siguiente');
    expect(model.closingEnvelopeAcceptanceHelp).toContain('pasa a ser tu fondo de compras');
  });
});

/**
 * The material sheet of the chosen artboard (design/rendicion-caja-y-chatarra/01-mesa-dos-pestanas.html):
 * three used models in units and four scrap materials in kilograms, with one shortage of each kind.
 */
const usedMaterial = (model: string, expected: string, counted: string | null,
  overrides: Partial<ClosingMaterialLine> = {}): ClosingMaterialLine => Object.freeze({
  kind: 'used', model, material_id: null, material: null, unit: 'unit', expected_quantity: expected,
  counted_quantity: counted,
  difference: counted === null ? null : String(Number(counted) - Number(expected)),
  delivered_quantity: counted, ...overrides,
});

const scrapMaterial = (material_id: number, material: string, expected: string,
  counted: string | null, overrides: Partial<ClosingMaterialLine> = {}): ClosingMaterialLine =>
  Object.freeze({ kind: 'scrap', model: null, material_id, material, unit: 'kg',
    expected_quantity: expected, counted_quantity: counted,
    difference: counted === null ? null
      : closingMaterialWireText('kg', closingMaterialMilli('kg', counted)
        - closingMaterialMilli('kg', expected)),
    delivered_quantity: counted, ...overrides });

const materialLines: readonly ClosingMaterialLine[] = [
  usedMaterial('24F-45', '6', '6'),
  usedMaterial('27-60', '12', '12'),
  usedMaterial('31-100', '9', '8'),
  scrapMaterial(1, 'Cobre', '12.400', '12.400'),
  scrapMaterial(2, 'Aluminio', '8.750', '8.750'),
  scrapMaterial(3, 'Plomo', '84.500', '80.200'),
  scrapMaterial(4, 'Bronce', '3.100', '3.100'),
];

/**
 * The material sheet of a branch the sheet has no bound for (S7, S8): 300 lines over its two kinds,
 * every used model of one of two families and the four materials the branch sells as scrap.
 */
const longMaterialSheet: readonly ClosingMaterialLine[] = [
  ...Array.from({ length: 180 }, (_, index) => usedMaterial(
    `${index % 2 === 0 ? 'NS60' : '24F'}-${String(index).padStart(3, '0')}`, '4', '4')),
  ...Array.from({ length: 120 }, (_, index) => scrapMaterial(index + 1,
    ['Cobre', 'Plomo', 'Aluminio', 'Bronce'][index % 4], '1.000', '1.000')),
];

describe('S7, S8, S9 the materials the purchase fund bought', () => {
  it('narrows a long sheet by the model of a used row and the material of a scrap one (S7, S8)', () => {
    const reading = closingMaterialReading(longMaterialSheet, emptyMaterialDraft);
    expect(reading.total).toBe(300);
    // An empty search is the whole sheet of both kinds, in the order the document published it.
    expect(filterMaterialRows(reading.used.lines, '')).toHaveLength(180);
    expect(filterMaterialRows(reading.scrap.lines, '')).toHaveLength(120);
    expect(filterMaterialRows(reading.used.lines, '')).toEqual(reading.used.lines);
    // A used row answers to its model, in any case and with the blanks around the term ignored.
    const ns60 = filterMaterialRows(reading.used.lines, ' ns60 ');
    expect(ns60).toHaveLength(90);
    expect(ns60.every(row => row.line.kind === 'used'
      && (row.line.model ?? '').startsWith('NS60'))).toBe(true);
    // A scrap row answers to the name of its material, which is the identity its kind shows.
    const plomo = filterMaterialRows(reading.scrap.lines, 'PLOMO');
    expect(plomo).toHaveLength(30);
    expect(plomo.every(row => row.line.material === 'Plomo')).toBe(true);
    // A kind the term does not reach is narrowed to nothing, and no row is invented for it.
    expect(filterMaterialRows(reading.scrap.lines, 'ns60')).toEqual([]);
    expect(filterMaterialRows(reading.used.lines, 'plomo')).toEqual([]);
    // A term that is not a search is refused instead of being read as no row at all.
    expect(() => filterMaterialRows(reading.rows, 'x'.repeat(200)))
      .toThrow(model.closingSearchMessage);
  });

  it('reads a quantity of either kind in exact thousandths, never as a float', () => {
    expect(closingMaterialMilli('kg', '84.500')).toBe(84500n);
    expect(closingMaterialMilli('unit', '12')).toBe(12000n);
    expect(closingMaterialQuantityText('kg', 84500n)).toBe('84,500');
    expect(closingMaterialQuantityText('unit', 12000n)).toBe('12');
    expect(closingMaterialQuantityLabel('kg', '12.400')).toBe('12,400 kg');
    // A quantity of the other scale, a padded one and a fraction of a unit are all refused (S8).
    expect(closingMaterialQuantityIsCanonical('unit', '7')).toBe(true);
    expect(closingMaterialQuantityIsCanonical('unit', '7.5')).toBe(false);
    expect(closingMaterialQuantityIsCanonical('kg', '7.5')).toBe(false);
    expect(closingMaterialQuantityIsCanonical('kg', '07.500')).toBe(false);
    expect(() => closingMaterialMilli('unit', '7.5')).toThrow(model.closingMaterialQuantityMessage);
    // A published quantity is unsigned: only a difference carries a sign.
    expect(closingMaterialQuantityIsCanonical('kg', '-1.000')).toBe(false);
  });

  it('shows a difference with its sign and the unit it is counted in (S13)', () => {
    expect(closingMaterialSignedText('kg', -4300n)).toBe('−4,300');
    expect(closingMaterialSignedText('unit', 2000n)).toBe('+2');
    expect(closingMaterialSignedText('unit', 0n)).toBe('—');
    expect(closingMaterialDifferenceText('kg', -4300n)).toBe('− 4,300 kg');
    expect(closingMaterialDifferenceText('unit', -1000n)).toBe('− 1 unidad');
    expect(closingMaterialDifferenceText('unit', 2000n)).toBe('+ 2 unidades');
  });

  it('reads the sheet of the artboard with each kind total and the whole delivery (S9)', () => {
    const reading = closingMaterialReading(materialLines, emptyMaterialDraft);
    expect(reading.empty).toBe(false);
    expect(reading.total).toBe(7);
    expect(reading.counted).toBe(7);
    // One used battery and 4,300 kg of lead are missing: two lines, in two units (S8).
    expect(reading.differing).toBe(2);
    expect(reading.used.counted_milli).toBe(26000n);
    expect(reading.used.expected_milli).toBe(27000n);
    expect(reading.used.difference_milli).toBe(-1000n);
    expect(reading.used.complete).toBe(true);
    expect(reading.scrap.expected_milli).toBe(108750n);
    expect(reading.scrap.counted_milli).toBe(104450n);
    expect(reading.scrap.difference_milli).toBe(-4300n);
    // Everything counted goes to the warehouse and the shelf starts the next period at zero.
    expect(reading.delivery).toBe('Se lleva todo lo contado: 26 usadas y 104,450 kg de chatarra.');
    expect(closingMaterialDeliveryHelp).toContain('la sucursal queda en cero');
  });

  it('never adds a kilogram to a unit: it names the kind when only one differs (S13)', () => {
    const both = closingMaterialReading(materialLines, emptyMaterialDraft);
    expect(both.value).toBe('2 cuentas con diferencia');
    expect(both.tone).toBe('mixed');
    expect(both.detail).toContain('chatarra');
    const scrapOnly = closingMaterialReading(materialLines.map(entry => entry.kind === 'used'
      ? Object.freeze({ ...entry, counted_quantity: entry.expected_quantity,
        difference: '0', delivered_quantity: entry.expected_quantity }) : entry),
    emptyMaterialDraft);
    expect(scrapOnly.value).toBe('− 4,300 kg');
    expect(scrapOnly.tone).toBe('neg');
    expect(scrapOnly.detail).toContain('Chatarra');
    const usedOnly = closingMaterialReading(materialLines.map(entry => entry.kind === 'scrap'
      ? Object.freeze({ ...entry, counted_quantity: entry.expected_quantity,
        difference: '0.000', delivered_quantity: entry.expected_quantity }) : entry),
    emptyMaterialDraft);
    expect(usedOnly.value).toBe('− 1 unidad');
    expect(usedOnly.detail).toContain('Baterías usadas');
  });

  it('reads a sheet without a single difference as a coinciding shelf', () => {
    const even = materialLines.map(entry => Object.freeze({ ...entry,
      counted_quantity: entry.expected_quantity, delivered_quantity: entry.expected_quantity,
      difference: entry.unit === 'kg' ? '0.000' : '0' }));
    const reading = closingMaterialReading(even, emptyMaterialDraft);
    expect(reading.differing).toBe(0);
    expect(reading.value).toBe('Sin diferencia');
    expect(reading.tone).toBe('zero');
    expect(reading.difference).toBe(false);
    expect(reading.delivery).toContain('27 usadas');
  });

  it('says plainly that a period bought no materials, instead of showing an empty table (S7)', () => {
    const reading = closingMaterialReading([], emptyMaterialDraft);
    expect(reading.empty).toBe(true);
    expect(reading.value).toBe('Sin materiales');
    expect(reading.delivery).toBe(closingMaterialEmptySheet);
    expect(closingMaterialEmptySheet).toContain('no compró materiales');
    // A payload that publishes no sheet at all is read as a sheet without lines, never as a crash.
    expect(closingMaterialLines(closing())).toEqual([]);
    expect(closingMaterialLines(closing({ material_lines: [] }))).toEqual([]);
  });

  it('reads an uncounted line as pending, with no difference and no delivery of its own (S8)', () => {
    const pending = [usedMaterial('31-100', '9', null), scrapMaterial(3, 'Plomo', '84.500', null)];
    const reading = closingMaterialReading(pending, emptyMaterialDraft);
    expect(reading.rows[0].counted_milli).toBeNull();
    expect(reading.rows[0].difference_milli).toBeNull();
    expect(reading.rows[0].delivered_milli).toBeNull();
    expect(reading.counted).toBe(0);
    expect(reading.used.counted_milli).toBeNull();
    expect(reading.used.complete).toBe(false);
    // Nothing counted is nothing delivered, and the delivery says what is still to count.
    expect(reading.delivery).toContain('contá la estantería');
    expect(reading.value).toBe('Sin diferencia');
  });

  it('reads what the warehouse typed, in the unit of each line (S8)', () => {
    const typed = closingMaterialReading(materialLines, { 'scrap:3': '80,2', 'used:31-100': '7' });
    expect(typed.rows.find(row => row.key === 'scrap:3')!.counted_milli).toBe(80200n);
    expect(typed.rows.find(row => row.key === 'scrap:3')!.difference_milli).toBe(-4300n);
    expect(typed.rows.find(row => row.key === 'used:31-100')!.counted_milli).toBe(7000n);
    expect(typed.rows.find(row => row.key === 'used:31-100')!.difference_milli).toBe(-2000n);
    expect(typed.unsaved).toBe(true);
    // Only the lines whose count changed are sent, with the canonical text of their unit (S8).
    expect(typed.changes).toEqual([
      { kind: 'used', model: '31-100', material_id: null, counted_quantity: '7' },
      { kind: 'scrap', model: null, material_id: 3, counted_quantity: '80.200' },
    ]);
    expect(typed.problem).toBe('');
  });

  it('refuses a fraction of a battery and a cleared count instead of inventing one (S8, S9)', () => {
    const fraction = closingMaterialReading(materialLines, { 'used:31-100': '7,5' });
    expect(fraction.problem).toBe(model.closingMaterialQuantityMessage);
    expect(fraction.changes).toEqual([]);
    expect(fraction.rows.find(row => row.key === 'used:31-100')!.counted_milli).toBeNull();
    const cleared = closingMaterialReading(materialLines, { 'scrap:3': '' });
    expect(cleared.problem).toBe(model.closingMaterialClearedMessage);
    expect(cleared.changes).toEqual([]);
  });

  it('seeds the counted cells from the document, kilograms in the text the screen writes (S8)', () => {
    expect(closingMaterialSeed(usedMaterial('27-60', '12', '12'))).toBe('12');
    expect(closingMaterialSeed(scrapMaterial(3, 'Plomo', '84.500', '80.200'))).toBe('80,200');
    // An uncounted line opens empty: the sheet counts what the warehouse found, never a seed.
    expect(closingMaterialSeed(scrapMaterial(3, 'Plomo', '84.500', null))).toBe('');
    const draft = materialDraftFrom(closing({ material_lines: materialLines }));
    expect(draft['scrap:3']).toBe('80,200');
    expect(draft['used:31-100']).toBe('8');
    // A reload of the saved counts is not an unsaved change.
    expect(closingMaterialReading(materialLines, draft).unsaved).toBe(false);
    expect(closingMaterialReading(materialLines, draft).changes).toEqual([]);
  });
});

describe('S10, S13 the two tabs and the three balances of one settlement', () => {
  const facts = (overrides: Partial<Parameters<typeof closingBalanceStrip>[0]> = {}) => ({
    cash_counted_cents: 698000n,
    cash_expected_cents: 701500n,
    cash_difference_cents: -3500n,
    fund_counted_cents: 37500n,
    fund_expected_cents: 37900n,
    fund_difference_cents: -400n,
    materials: closingMaterialReading(materialLines, emptyMaterialDraft),
    ...overrides,
  });

  it('states the three balances above the tabs, each in its own unit (S13)', () => {
    const balances = closingBalanceStrip(facts());
    expect(balances.map(balance => balance.key)).toEqual(['cash', 'fund', 'materials']);
    expect(balances.map(balance => balance.label)).toEqual(['Caja operativa', 'Fondo de compras',
      'Materiales']);
    expect(balances[0].value).toBe('− Bs 35,00');
    expect(balances[0].detail).toBe('contada 6.980,00 · esperada 7.015,00');
    expect(balances[1].value).toBe('− Bs 4,00');
    expect(balances[1].detail).toBe('contado 375,00 · esperado 379,00');
    // The materials are named in their own unit and never added to any money figure.
    expect(balances[2].value).toBe('2 cuentas con diferencia');
    expect(balances[0].tab).toBe('caja');
    expect(balances[1].tab).toBe('chatarra');
    expect(balances[2].tab).toBe('chatarra');
    expect(balances[0].tone).toBe('neg');
    for (const balance of balances) expect(balance.difference).toBe(true);
  });

  it('says there is no difference instead of showing a zero (S13)', () => {
    const balances = closingBalanceStrip(facts({ cash_difference_cents: 0n,
      fund_difference_cents: 0n, materials: closingMaterialReading([], emptyMaterialDraft) }));
    expect(balances[0].value).toBe('Sin diferencia');
    expect(balances[1].value).toBe('Sin diferencia');
    expect(balances[2].value).toBe('Sin materiales');
    for (const balance of balances) {
      expect(balance.difference).toBe(false);
      expect(closingTabMarker(balances, balance.tab)).toBeNull();
    }
    // A drawer nobody counted is not a zero: it says it was not counted.
    expect(closingBalanceStrip(facts({ cash_counted_cents: null, cash_difference_cents: null,
      fund_counted_cents: null, fund_difference_cents: null }))[0].value).toBe('Sin contar');
    // A document without an envelope says so instead of inventing an expectation.
    expect(closingBalanceStrip(facts({ fund_expected_cents: null, fund_counted_cents: null,
      fund_difference_cents: null }))[1].value).toBe('Sin sobre');
  });

  it('reads a signed expectation as it is, instead of failing to render the settlement (S3, S11)', () => {
    // The drawer's expectation and the envelope's are derived amounts and the model carries their
    // sign: the second envelope spends more than it inherited whenever a period buys with an empty
    // opening, and its expectation is then negative. The strip is the head of that reading, so it
    // shows the sign instead of refusing an amount the model handed it as money.
    const balances = closingBalanceStrip(facts({ cash_counted_cents: null,
      cash_difference_cents: null, cash_expected_cents: -10000n,
      fund_counted_cents: null, fund_difference_cents: null, fund_expected_cents: -12050n }));
    expect(balances[0].detail).toBe('esperada − 100,00');
    expect(balances[1].detail).toBe('esperado − 120,50');
    // The head of each account keeps saying what is not counted, never a signed amount it invents.
    expect(balances[0].value).toBe('Sin contar');
    expect(balances[1].value).toBe('Sin contar');
  });

  it('marks each tab with the difference of its accounts, in words (S13)', () => {
    const balances = closingBalanceStrip(facts());
    expect(closingTabMarker(balances, 'caja')).toBe('− Bs 35,00');
    // Two accounts of one tab carry a difference: the marker is their count, never a bare dot.
    expect(closingTabMarker(balances, 'chatarra')).toBe('2 con diferencia');
    const materialsOnly = closingBalanceStrip(facts({ fund_difference_cents: 0n }));
    expect(closingTabMarker(materialsOnly, 'chatarra')).toBe('2 cuentas con diferencia');
  });

  it('moves between the three tabs with the arrows and wraps around (S10, S16)', () => {
    expect(closingTabOrder).toEqual(['caja', 'chatarra', 'correcciones']);
    expect(closingTabLabels.caja).toBe('Caja');
    expect(closingTabLabels.chatarra).toBe('Chatarra');
    expect(closingTabLabels.correcciones).toBe('Correcciones');
    expect(closingTabsLabel).toBe('Rendición');
    expect(closingBalancesLabel).toBe('Saldos de la rendición');
    expect(closingTabAfter('caja', 'ArrowRight')).toBe('chatarra');
    expect(closingTabAfter('chatarra', 'ArrowRight')).toBe('correcciones');
    // The last tab wraps around to the first one, and the first one back to the last.
    expect(closingTabAfter('correcciones', 'ArrowRight')).toBe('caja');
    expect(closingTabAfter('caja', 'ArrowLeft')).toBe('correcciones');
    expect(closingTabAfter('chatarra', 'ArrowLeft')).toBe('caja');
    expect(closingTabAfter('correcciones', 'ArrowLeft')).toBe('chatarra');
    // Nothing else moves the selection: the tabs are the only thing the arrows change.
    expect(closingTabAfter('caja', 'Enter')).toBeNull();
    expect(closingTabAfter('caja', 'Tab')).toBeNull();
    expect(closingMaterialKindLabels.used).toBe('Baterías usadas');
    expect(closingMaterialKindLabels.scrap).toBe('Chatarra');
  });

  it('offers the corrections tab only when the screen has a correction panel (S16)', () => {
    // A screen without a corrections panel offers the two tabs it always had...
    expect(closingOfferedTabs(false)).toEqual(['caja', 'chatarra']);
    expect(closingTabOrder).toEqual(['caja', 'chatarra', 'correcciones']);
    // ...and the arrows walk only the tabs that are offered, wrapping around them.
    const offered = closingOfferedTabs(false);
    expect(closingTabAfter('chatarra', 'ArrowRight', offered)).toBe('caja');
    expect(closingTabAfter('caja', 'ArrowLeft', offered)).toBe('chatarra');
    expect(closingTabAfter('chatarra', 'ArrowLeft', offered)).toBe('caja');
    // With a panel to show, the third tab joins the walk between the two others.
    expect(closingOfferedTabs(true)).toEqual(['caja', 'chatarra', 'correcciones']);
    const all = closingOfferedTabs(true);
    expect(closingTabAfter('chatarra', 'ArrowRight', all)).toBe('correcciones');
    expect(closingTabAfter('correcciones', 'ArrowLeft', all)).toBe('chatarra');
  });

  it('marks the corrections tab while a correction waits for the branch (S16)', () => {
    const balances = closingBalanceStrip(facts());
    // A correction is not one of the three accounts of the strip: with nothing waiting the tab is
    // bare, and a correction the branch already answered is no reason to mark it either.
    expect(closingTabMarker(balances, 'correcciones')).toBeNull();
    expect(closingTabMarker(balances, 'correcciones',
      closingPendingCorrection(settled({ corrections: [accepted()] })))).toBeNull();
    // The correction that waits is stated on the tab itself, in words and never a bare dot.
    expect(closingTabMarker(balances, 'correcciones',
      closingPendingCorrection(settled({ corrections: [pending()] })))).toBe('Corrección pendiente');
    expect(closingPendingCorrectionMarker).toBe('Corrección pendiente');
    // The marker a tab already carries from its balances is untouched by the correction argument.
    expect(closingTabMarker(balances, 'caja',
      closingPendingCorrection(settled({ corrections: [pending()] })))).toBe('− Bs 35,00');
  });
});

describe('S4 the count sheet is not blind and never recalculates the expected quantity', () => {
  it('assumes a line without a count coincides with the system, with no hole in the sheet (S1)', () => {
    // A line that carries no count can only come from a settlement opened before the seed (L3):
    // it is read as coinciding, so it is neither an empty cell nor a difference.
    expect(closingAssumedQuantity(line(10, 3, null))).toBe(3);
    expect(closingLineDifference(line(10, 3, null))).toBe(0);
    expect(closingSeedQuantity(line(10, 3, null))).toBe('3');
    expect(closingSeedQuantity(line(2, 9, 8))).toBe('8');
    expect(closingSeedQuantity(line(2, 9, 9))).toBe('9');
    // A row the cut did not know publishes nothing: its quantity is the admin's to state (S4).
    expect(closingSeedQuantity(line(20, 0, null))).toBe('');
  });

  it('shows the difference of a row with its sign, and a dash for a row that coincides', () => {
    expect(closingLineDifference(line(2, 9, 8))).toBe(-1);
    expect(closingLineDifference(line(4, 11, 13))).toBe(2);
    expect(closingLineDifference(line(1, 12, 12))).toBe(0);
    expect(closingLineDifference(line(10, 3, null))).toBe(0);
    expect(closingQuantityText(-1)).toBe('−1');
    expect(closingQuantityText(2)).toBe('+2');
    expect(closingQuantityText(0)).toBe('—');
    expect(closingQuantityText(null)).toBe('—');
  });

  it('takes only what was counted, so the expected quantity cannot even be expressed', () => {
    expect(canonicalCountPayload([{ variant_id: 2, counted: '8' }, { variant_id: 10, counted: '0' }]))
      .toEqual([{ variant_id: 2, counted_quantity: 8 }, { variant_id: 10, counted_quantity: 0 }]);
    expect(() => canonicalCountPayload([])).toThrow(model.closingCountEmptyMessage);
    expect(() => canonicalCountPayload([{ variant_id: 2, counted: '' }])).toThrow(model.closingQuantityMessage);
    expect(() => canonicalCountPayload([{ variant_id: 2, counted: '1.5' }])).toThrow(model.closingQuantityMessage);
    expect(() => canonicalCountPayload([{ variant_id: 2, counted: '1000001' }])).toThrow(model.closingQuantityMessage);
    expect(() => canonicalCountPayload([{ variant_id: 0, counted: '1' }])).toThrow(model.closingQuantityMessage);
    expect(() => canonicalCountPayload([{ variant_id: 2, counted: '1' }, { variant_id: 2, counted: '2' }]))
      .toThrow(model.closingQuantityMessage);
  });

  it('saves a sheet longer than one request in order, never dropping a counted line', () => {
    const lines = Array.from({ length: 191 }, (_, index) => ({ variant_id: index + 1, counted_quantity: index }));
    const batches = model.closingCountBatches(lines);
    expect(batches.map(batch => batch.length)).toEqual([190, 1]);
    expect(batches.flat().map(line => line.variant_id)).toEqual(lines.map(line => line.variant_id));
    expect(model.closingCountBatches(lines.slice(0, 190)).map(batch => batch.length)).toEqual([190]);
    expect(model.closingCountBatches([])).toEqual([]);
  });

  it('takes a sheet of any size, because the bound is the request and never the sheet (S1, S2)', () => {
    // A branch above 190 in-stock variants counts them all: the sheet has no bound of its own, so the
    // canonicalization takes the whole change set and the request bound is applied only by the batches.
    const changed = Array.from({ length: 235 }, (_, index) =>
      ({ variant_id: index + 1, counted: String(index % 5) }));
    const payload = canonicalCountPayload(changed);
    expect(payload).toHaveLength(235);
    expect(payload[234]).toEqual({ variant_id: 235, counted_quantity: 4 });
    expect(model.closingCountBatches(payload).map(batch => batch.length)).toEqual([190, 45]);
    expect(model.closingCountBatches(payload).flat().map(line => line.variant_id))
      .toEqual(changed.map(line => line.variant_id));
    // The request bound is the one the server publishes, derived from its body limit and never a
    // sheet size: the ceiling is what one body can carry, far above the batch this client sends.
    expect(model.closingMaxRequestLines).toBe(862);
    expect(model.closingCountRequestLines).toBeLessThan(model.closingMaxRequestLines);
  });

  it('filters the sheet by brand, model, capacity and polarity without asking the server', () => {
    expect(filterCountLines(lines, '').length).toBe(11);
    expect(filterCountLines(lines, 'S5').map(entry => entry.variant_id)).toEqual([11]);
    expect(filterCountLines(lines, '110').map(entry => entry.variant_id)).toEqual([10]);
    expect(filterCountLines(lines, 'r').map(entry => entry.variant_id)).toEqual([2, 4, 6, 8, 10]);
    expect(() => filterCountLines(lines, 'x'.repeat(200))).toThrow(model.closingSearchMessage);
  });

  it('labels a row with its battery, polarity and capacity', () => {
    expect(closingLineLabel(line(10, 3, null, { model: 'Power', capacity_ah: '110' })))
      .toBe('Bosch Power R · 110 Ah');
  });

  it('labels a product row with its name and detail, never with a battery attribute (S3, S4)', () => {
    expect(closingLineLabel(productLine())).toBe('Agua acidulada · 1 L');
    // The two kinds say their own identity: a battery is never read as a product nor the other way.
    expect(closingIsBatteryLine(line(1, 1, 1))).toBe(true);
    expect(closingIsBatteryLine(productLine())).toBe(false);
  });

  it('filters the sheet by the product identity too (S3, S4)', () => {
    const sheet: readonly ClosingCountLine[] = [...lines, productLine({ variant_id: 20 })];
    expect(filterCountLines(sheet, 'agua').map(entry => entry.variant_id)).toEqual([20]);
    expect(filterCountLines(sheet, '1 l').map(entry => entry.variant_id)).toEqual([20]);
    expect(filterCountLines(sheet, '20').map(entry => entry.variant_id)).toEqual([20]);
    // A product is not found by a battery attribute it does not have.
    expect(filterCountLines(sheet, 'polarity')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------
// The count of the sheet against the system: a purely local reading of the draft (S2)
// ---------------------------------------------------------------------------------

describe('S2 the count the admin writes is a difference of the draft only', () => {
  /** The sheet of a live settlement as the seed leaves it: every line carries the expected one. */
  const seeded = closing({ count_lines: lines.map(entry => Object.freeze({ ...entry,
    counted_quantity: entry.expected_quantity })) });
  const rows = closingSheetRows(seeded);
  const seededDraft = (subject: readonly ClosingCountLine[]) => Object.fromEntries(
    subject.map(row => [row.variant_id, closingSeedQuantity(row)]));

  it('counts the rows the draft moves away from the expected quantity, and only those (S2)', () => {
    const draft = seededDraft(rows);
    // A sheet nobody touched coincides with the system: no difference at all (S1).
    expect(closingCountReading(rows, draft)).toEqual({ total: 11, differing: 0, differences: [] });
    const edited = closingCountReading(rows, { ...draft, 2: '8' });
    expect(edited.differing).toBe(1);
    expect(edited.differences).toEqual([{ variant_id: 2, label: 'Bosch S4 R · 45 Ah',
      expected_quantity: 9, counted_quantity: 8, difference: -1 }]);
    expect(closingCountDifferenceText(edited.differing)).toBe('1 diferencia contra el sistema');
    expect(closingCountDifferenceText(2)).toBe('2 diferencias contra el sistema');
    // A line edited back to the expected quantity is a line that coincides again.
    expect(closingCountReading(rows, { ...draft, 2: '9' }).differing).toBe(0);
    expect(closingCountReading(rows, { ...draft, 2: '8', 4: '13' }).differing).toBe(2);
    // The two words the screen uses are the same ones the tests read (S2).
    expect(closingCountMatchTag).toBe('Conteo coincidente');
    expect(closingChangedTag).toBe('No coincide');
  });

  it('keeps a zero the admin wrote explicitly, in the reading and in the payload (S4)', () => {
    const draft = { ...seededDraft(rows), 5: '0' };
    expect(closingCountReading(rows, draft).differences).toEqual([{ variant_id: 5,
      label: 'Bosch S4 L · 45 Ah', expected_quantity: 7, counted_quantity: 0, difference: -7 }]);
    // Zero is a count like any other: it is written whole and never dropped as an absent one.
    expect(closingCountChanges(rows, draft)).toEqual([{ variant_id: 5, counted: '0' }]);
    expect(canonicalCountPayload(closingCountChanges(rows, draft)))
      .toEqual([{ variant_id: 5, counted_quantity: 0 }]);
  });

  it('leaves the offer to the declared drawer alone, with or without differences (S1, S3)', () => {
    const stated = (subject: Closing) => drawerView(closingRail(subject), { counted: '7.015,00',
      contribution: '0,00', fund: '900,00', observation: '' });
    // The unseeded shape is read as coinciding too, so nothing on the count side blocks it.
    const unseeded = closing();
    expect(closingBlockers(unseeded, stated(unseeded))).toEqual([]);
    // The sheet that only differs keeps the same gate: the count adds no arm and no step (S2).
    expect(closingBlockers(seeded, stated(seeded))).toEqual([]);
    expect(closingBlockReason([])).toBe('La rendición se puede proponer: la caja está declarada.');
    // The branch without a commission cannot propose either, and the reason is the sentence the
    // server would answer with, said before the button is pressed (S5).
    expect(closingBlockers(unseeded, stated(unseeded), false, true)).toEqual([{
      code: 'commission_missing',
      message: 'La sucursal no tiene porcentaje de comisión configurado: sin eso no se puede proponer.',
    }]);
  });
});

describe('S10 the fund, the contribution and what the warehouse takes', () => {
  it('reads the drawer the admin types over the facts the settlement holds', () => {
    const rail = closingRail(closing());
    const view = drawerView(rail, { counted: '6.980,00', contribution: '0,00', fund: '900,00',
      observation: '' });
    expect(view.problem).toBe('');
    expect(view.counted_cents).toBe(698000n);
    expect(view.contribution_cents).toBe(0n);
    expect(view.fund_cents).toBe(90000n);
    expect(view.difference_cents).toBe(-3500n);
    expect(view.taken_cents).toBe(608000n);
    expect(view.excess_cents).toBeNull();
  });

  it('names the amount the fund exceeds the drawer by, contribution included', () => {
    const rail = closingRail(closing());
    const above = drawerView(rail, { counted: '6.980,00', contribution: '0,00', fund: '7.100,00',
      observation: '' });
    expect(above.excess_cents).toBe(12000n);
    // A fund that cannot be left leaves nothing to take: it is a draft, not an offer.
    expect(above.taken_cents).toBeNull();
    // The contribution the admin declares lifts the bound by exactly its own amount (S10, L13).
    const contributed = drawerView(rail, { counted: '6.980,00', contribution: '120,00', fund: '7.100,00',
      observation: '' });
    expect(contributed.excess_cents).toBeNull();
    expect(contributed.taken_cents).toBe(0n);
    expect(contributed.contribution_cents).toBe(12000n);
    // One cent over the bound is still over it.
    const offByOneCent = drawerView(rail, { counted: '6.980,00', contribution: '119,99', fund: '7.100,00',
      observation: '' });
    expect(offByOneCent.excess_cents).toBe(1n);
  });

  it('lets an empty drawer reach a fund once the admin declares the contribution (S11)', () => {
    const rail = closingRail(bootstrap());
    expect(rail.expected_cents).toBe(0n);
    // With no contribution the empty till bounds the fund at zero: the first settlement is refused.
    const noAporte = drawerView(rail, { counted: '0,00', contribution: '0,00', fund: '500,00',
      observation: '' });
    expect(noAporte.excess_cents).toBe(50000n);
    expect(noAporte.taken_cents).toBeNull();
    // The money the warehouse puts in is the fund it leaves behind: nothing is taken out.
    const declared = drawerView(rail, { counted: '0,00', contribution: '500,00', fund: '500,00',
      observation: '' });
    expect(declared.excess_cents).toBeNull();
    expect(declared.taken_cents).toBe(0n);
    expect(declared.difference_cents).toBe(0n);
    // Bs 300,00 into an empty till cannot leave Bs 500,00 behind.
    const short = drawerView(rail, { counted: '0,00', contribution: '300,00', fund: '500,00',
      observation: '' });
    expect(short.excess_cents).toBe(20000n);
  });

  it('keeps the contribution out of the money collected and out of the commission', () => {
    const rail = closingRail(closing());
    const withAporte = drawerView(rail, { counted: '6.980,00', contribution: '500,00', fund: '900,00',
      observation: '' });
    // It is money the warehouse put in: the expected drawer and its difference do not move.
    expect(withAporte.expected_cents).toBe(rail.expected_cents);
    expect(withAporte.difference_cents).toBe(-3500n);
    expect(rail.cash_sales_cents).toBe(643000n);
    expect(rail.sales_total_cents).toBe(3248000n);
    expect(rail.commission_cents).toBe(146160n);
    // counted + aporte − fondo: the contribution is what makes the fund reachable, nothing else.
    expect(withAporte.taken_cents).toBe(658000n);
  });

  it('keeps a draft the admin has not stated yet explicitly absent, never zero', () => {
    const rail = closingRail(closing());
    const view = drawerView(rail, emptyDrawerDraft);
    expect(view.counted_cents).toBeNull();
    expect(view.contribution_cents).toBe(0n);
    expect(view.fund_cents).toBeNull();
    expect(view.difference_cents).toBeNull();
    expect(view.taken_cents).toBeNull();
    expect(view.excess_cents).toBeNull();
  });

  it('publishes the bound of the fund as counted cash plus the contribution', () => {
    const rail = closingRail(closing());
    const view = drawerView(rail, { counted: '6.980,00', contribution: '500,00', fund: '900,00',
      observation: '' });
    expect(view.bound_cents).toBe(748000n);
    const undeclared = drawerView(rail, { counted: '6.980,00', contribution: '', fund: '900,00',
      observation: '' });
    expect(undeclared.bound_cents).toBeNull();
    const empty = drawerView(rail, emptyDrawerDraft);
    expect(empty.bound_cents).toBeNull();
  });

  it('never guesses the fund bound while the contribution is not declared', () => {
    // Without the contribution the screen cannot tell the bound, so it publishes none: the
    // server's own refusal is then the only one the admin reads.
    const view = drawerView(closingRail(closing()), { counted: '6.980,00', contribution: '',
      fund: '9.999,00', observation: '' });
    expect(view.contribution_cents).toBeNull();
    expect(view.excess_cents).toBeNull();
    expect(view.taken_cents).toBeNull();
    // A contribution it cannot read is an amount it names, and not a bound it invents either.
    const unreadable = drawerView(closingRail(closing()), { counted: '6.980,00', contribution: 'mil',
      fund: '900,00', observation: '' });
    expect(unreadable.problem).toBe(model.closingAmountMessage);
    expect(unreadable.excess_cents).toBeNull();
  });

  it('reports an amount it cannot read instead of guessing one', () => {
    const view = drawerView(closingRail(closing()), { counted: '6.980,001', contribution: '0,00',
      fund: '', observation: '' });
    expect(view.problem).toBe(model.closingAmountMessage);
    expect(view.counted_cents).toBeNull();
  });

  it('saves the drawer with the four keys of the contract and the declared contribution', () => {
    expect(canonicalDrawerPayload({ counted: '6.980,00', contribution: '0,00', fund: '900,00',
      observation: 'contado en persona' }))
      .toEqual({ counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00',
        observation: 'contado en persona' });
    expect(canonicalDrawerPayload({ counted: '0,00', contribution: '500,00', fund: '500,00',
      observation: '' }))
      .toEqual({ counted_cash: '0.00', contributed_cash: '500.00', closing_cash: '500.00', observation: '' });
    expect(canonicalDrawerPayload(emptyDrawerDraft)).toEqual({
      counted_cash: null, contributed_cash: '0.00', closing_cash: null, observation: '' });
    // The contribution is a fact of the settlement: an empty field is a decision still to make.
    expect(() => canonicalDrawerPayload({ ...emptyDrawerDraft, contribution: '' }))
      .toThrow(model.closingContributionMessage);
    expect(() => canonicalDrawerPayload({ counted: '0,00', contribution: 'mil', fund: '0,00', observation: '' }))
      .toThrow(model.closingAmountMessage);
    expect(() => canonicalDrawerPayload({ ...emptyDrawerDraft, contribution: '0,00',
      observation: 'x'.repeat(1001) })).toThrow();
  });

  it('restores the draft the settlement already holds, contribution included', () => {
    const draft = drawerDraftFrom(closing({ counted_cash_cents: 698000n, closing_cash_cents: 90000n,
      contributed_cash_cents: 50000n, observation: 'contado en persona' }));
    expect(draft).toEqual<DrawerDraft>({ counted: '6.980,00', contribution: '500,00', fund: '900,00',
      observation: 'contado en persona' });
    // A saved draft never reopens with its contribution silently zeroed.
    expect(drawerDraftFrom(closing()).contribution).toBe('0,00');
    expect(drawerDraftFrom(closing())).toEqual<DrawerDraft>({ counted: '', contribution: '0,00',
      fund: '', observation: '' });
  });
});

describe('S14 what still blocks the offer, named', () => {
  const complete = (overrides: Partial<Closing> = {}) => closing({
    counted_cash_cents: 698000n, closing_cash_cents: 90000n,
    count_lines: lines.map(entry => Object.freeze({ ...entry,
      counted_quantity: entry.counted_quantity ?? entry.expected_quantity })),
    ...overrides,
  });

  const view = (subject: Closing, draft: DrawerDraft = { counted: '6.980,00', contribution: '0,00',
    fund: '900,00', observation: '' }) => drawerView(closingRail(subject), draft);

  it('names only the drawer that is not stated, never a variant to count', () => {
    const subject = closing();
    const blockers = closingBlockers(subject, view(subject, emptyDrawerDraft));
    // The count side has no arm: the sheet opens coinciding with the system (S1, S3).
    expect(blockers.map(blocker => blocker.code)).toEqual(['cash_not_stated']);
    expect(blockers[0].message).toBe('Falta la caja contada y el fondo que queda en la caja: el cierre no puede proponerse sin eso.');
    expect(closingBlockReason(blockers)).not.toContain('por contar');
  });

  it('names the contribution it does not have and never guesses the bound without it', () => {
    const subject = complete();
    const missing = closingBlockers(subject, view(subject, { counted: '6.980,00', contribution: '',
      fund: '900,00', observation: '' }));
    expect(missing.map(blocker => blocker.code)).toEqual(['cash_not_stated']);
    expect(missing[0].message).toBe('Falta el aporte del Almacén: el cierre no puede proponerse sin eso.');
    // With the contribution declared the fund the drawer cannot hold is a fund that fits.
    expect(closingBlockers(subject, view(subject, { counted: '6.980,00', contribution: '120,00',
      fund: '7.100,00', observation: '' }))).toEqual([]);
    expect(closingBlockers(subject, view(subject, { counted: '6.980,00', contribution: '119,99',
      fund: '7.100,00', observation: '' })).map(blocker => blocker.code)).toEqual(['fund_exceeds_drawer']);
  });

  it('names only the side of the drawer that is missing', () => {
    const subject = complete();
    expect(closingBlockers(subject, view(subject, { counted: '', contribution: '0,00', fund: '900,00',
      observation: '' }))[0].message)
      .toBe('Falta la caja contada: el cierre no puede proponerse sin eso.');
    expect(closingBlockers(subject, view(subject, { counted: '6.980,00', contribution: '0,00', fund: '',
      observation: '' }))[0].message)
      .toBe('Falta el fondo que queda en la caja: el cierre no puede proponerse sin eso.');
  });

  it('lets the offer through only when the sheet is covered, the drawer is stated and nothing is unsaved', () => {
    const subject = complete();
    expect(closingBlockers(subject, view(subject), false)).toEqual([]);
    expect(closingBlockReason([])).toBe('La rendición se puede proponer: la caja está declarada.');
    expect(closingBlockers(subject, view(subject), true).map(blocker => blocker.code)).toEqual(['unsaved']);
  });

  it('names a fund above the drawer and an amount it cannot read', () => {
    const subject = complete();
    const excess = closingBlockers(subject, view(subject, { counted: '6.980,00', contribution: '0,00',
      fund: '7.100,00', observation: '' }));
    expect(excess.map(blocker => blocker.code)).toEqual(['fund_exceeds_drawer']);
    expect(excess[0].message).toBe('El fondo supera la caja contada más el aporte en Bs 120,00.');
    const invalid = closingBlockers(subject, view(subject, { counted: '6.980,001', contribution: '0,00',
      fund: '900,00', observation: '' }));
    expect(invalid.map(blocker => blocker.code)).toEqual(['invalid_amount']);
  });

  it('refuses to offer again while the branch decides or after the closure', () => {
    const proposed = closingBlockers(complete({ status: 'proposed', commission_rate_percent: '4.50' }),
      view(complete({ status: 'proposed', commission_rate_percent: '4.50' })));
    expect(proposed.map(blocker => blocker.code)).toEqual(['state_conflict']);
    expect(proposed[0].message).toContain('decisión de la sucursal');
    const closed = closingBlockers(complete({ status: 'closed', commission_rate_percent: '4.50',
      closed_at: '2026-09-12T18:31:00Z' }), view(complete()));
    expect(closed[0].message).toBe('La rendición está cerrada: no se puede proponer ni editar.');
  });
});

// ---------------------------------------------------------------------------------
// The branch's side: it only accepts or rejects the offer it is shown (S14, S15)
// ---------------------------------------------------------------------------------

const completeLines: readonly ClosingCountLine[] = lines.map(entry => Object.freeze({
  ...entry, counted_quantity: entry.counted_quantity ?? entry.expected_quantity }));

const offerLines = completeLines.map(entry => Object.freeze({
  variant_id: entry.variant_id, expected_quantity: entry.expected_quantity,
  counted_quantity: entry.counted_quantity! }));

const offer = (overrides: Partial<ClosingOffer> = {}): ClosingOffer => Object.freeze({
  period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z',
  sales_total_cents: 3248000n, commission_rate_percent: '4.50', commission_amount_cents: 146160n,
  cash_sales_cents: 643000n, cash_expenses_cents: 21500n,
  transfer_total_cents: 118000n, cheque_total_cents: 276000n,
  counted_cash_cents: 698000n, contributed_cash_cents: 0n, closing_cash_cents: 90000n,
  purchase_fund_counted_cents: 37500n, purchase_fund_cash_cents: 150000n,
  observation: '', count_lines: offerLines, ...overrides,
});

const answer = (overrides: Partial<ClosingRound> = {}): ClosingRound => Object.freeze({
  id: 1, round: 1, offer: offer(), proposed_by_account_id: 1,
  proposed_at: '2026-09-12T14:58:00Z', decision: '', decision_reason: '',
  decided_by_account_id: null, decided_at: null, ...overrides,
});

const proposed = (overrides: Partial<Closing> = {}): Closing => closing({
  status: 'proposed', commission_rate_percent: '4.50', count_lines: completeLines,
  counted_cash_cents: 698000n, closing_cash_cents: 90000n, rounds: [answer()], ...overrides,
});

describe('S14 the branch only accepts or rejects, with a mandatory motive', () => {
  it('states the two decisions it can send and never a rejection without its motive', () => {
    expect(closingDecisionPayload('accepted', '')).toEqual({ decision: 'accepted' });
    expect(closingDecisionPayload('rejected', '  faltó contar la bodega  '))
      .toEqual({ decision: 'rejected', reason: 'faltó contar la bodega' });
    expect(() => closingDecisionPayload('rejected', '')).toThrow(model.closingMotiveRequiredMessage);
    expect(() => closingDecisionPayload('rejected', '   ')).toThrow(model.closingMotiveRequiredMessage);
    expect(() => closingDecisionPayload('rejected', 'x'.repeat(1001)))
      .toThrow(model.closingMotiveLengthMessage);
    expect(() => closingDecisionPayload('rejected', 'motivo\u0000')).toThrow(model.closingMotiveLengthMessage);
    // An acceptance carries no reason at all: the two decisions are exclusive.
    expect(closingDecisionPayload('accepted', 'x'.repeat(1001))).toEqual({ decision: 'accepted' });
  });

  it('offers a decision only while the settlement is proposed, naming why otherwise', () => {
    expect(closingDecisionReadiness(proposed())).toEqual({ awaiting: true, reason: '' });
    const open = closingDecisionReadiness(closing({ status: 'open' }));
    expect(open.awaiting).toBe(false);
    expect(open.reason).toContain('congelada');
    expect(open.reason).toContain('todavía no propuso');
    const rejected = closingDecisionReadiness(closing({ status: 'rejected',
      commission_rate_percent: '4.50' }));
    expect(rejected.awaiting).toBe(false);
    expect(rejected.reason).toContain('todavía no propuso');
    const closed = closingDecisionReadiness(closing({ status: 'closed',
      commission_rate_percent: '4.50', closed_at: '2026-09-12T18:31:00Z' }));
    expect(closed.awaiting).toBe(false);
    expect(closed.reason).toContain('cerrada');
  });

  it('reads the offer it is accepting: what every counted variant becomes and the drawer', () => {
    const acceptance = closingAcceptance(proposed())!;
    expect(acceptance.round.round).toBe(1);
    expect(acceptance.changes).toHaveLength(11);
    const power = acceptance.changes.find(change => change.variant_id === 10)!;
    expect(power.label).toBe('Bosch Power R · 110 Ah');
    expect({ system: power.system_quantity, counted: power.counted_quantity, becomes: power.becomes_quantity,
      difference: power.difference }).toEqual({ system: 3, counted: 3, becomes: 3, difference: 0 });
    const short = acceptance.changes.find(change => change.variant_id === 2)!;
    expect({ system: short.system_quantity, counted: short.counted_quantity, becomes: short.becomes_quantity,
      difference: short.difference }).toEqual({ system: 9, counted: 8, becomes: 8, difference: -1 });
    // Bs 7.015,00 expected, Bs 6.980,00 counted, Bs 35,00 short: the commission is inside no identity.
    expect(acceptance.rail.expected_cents).toBe(701500n);
    expect(acceptance.rail.difference_cents).toBe(-3500n);
    expect(acceptance.rail.fund_cents).toBe(90000n);
    expect(acceptance.rail.taken_cents).toBe(608000n);
    expect(acceptance.rail.commission_cents).toBe(146160n);
    expect(acceptance.rail.expected_cents).toBe(80000n + 643000n - 21500n);
    // An open settlement has no offer to accept.
    expect(closingAcceptance(closing())).toBeNull();
  });

  it('reads the envelope the branch accepts from the offer that froze it (S5, S6)', () => {
    expect(closingEnvelope(proposed(), answer().offer)).toMatchObject({ counted_cents: 37500n,
      difference_cents: -400n, new_cents: 150000n });
    // Without an offer the document's own envelope is the one read.
    expect(closingEnvelope(proposed())!.counted_cents).toBe(37500n);
    // A document that publishes no envelope offers none to read either.
    expect(closingEnvelope(closing({ purchase_fund: null }))).toBeNull();
    // An offer whose envelope disagrees with the document is never described as acceptable.
    const drifted = proposed({ rounds: [answer({
      offer: offer({ purchase_fund_cash_cents: 90000n }) })] });
    expect(() => closingAcceptance(drifted)).toThrow(model.closingAcceptanceMismatchMessage);
  });

  it('refuses an offer that does not agree with the settlement it belongs to', () => {
    const drifted = proposed({ counted_cash_cents: 700000n });
    expect(() => closingAcceptance(drifted)).toThrow(model.closingAcceptanceMismatchMessage);
    const decided = proposed({ rounds: [answer({ decision: 'accepted', decided_by_account_id: 2,
      decided_at: '2026-09-12T15:00:00Z' })] });
    expect(closingAcceptance(decided)).toBeNull();
  });

  it('reads the counted sheet of a settlement that is not being offered', () => {
    const changes = closingSheetChanges(closing({ count_lines: completeLines }));
    expect(changes).toHaveLength(11);
    expect(changes.find(change => change.variant_id === 4)).toMatchObject({ system_quantity: 11,
      counted_quantity: 13, becomes_quantity: 13, difference: 2 });
    expect(closingSheetChanges(closing()).map(change => change.variant_id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe('S15 every round of the settlement stays legible', () => {
  it('names who answered each round and when, in the branch time zone', () => {
    expect(closingAccountLabel(12)).toBe('Cuenta #12');
    expect(closingMomentText('2026-09-12T14:44:00Z')).toBe('12 sept 2026, 10:44');
    expect(closingMomentText('not an instant')).toBe('Fecha no disponible');
  });

  it('names the state of every round and keeps each rejection motive', () => {
    expect(closingRoundStateLabel('')).toBe('Por decidir');
    expect(closingRoundStateLabel('accepted')).toBe('Aceptada');
    expect(closingRoundStateLabel('rejected')).toBe('Rechazada');
    const rounds = [answer({ decision: 'rejected', decision_reason: 'La comisión estaba mal.',
      decided_by_account_id: 2, decided_at: '2026-09-12T14:44:00Z' }),
    answer({ id: 2, round: 2 })];
    expect(rounds.map(entry => entry.decision_reason)).toEqual(['La comisión estaba mal.', '']);
    expect(rounds.map(entry => closingRoundStateLabel(entry.decision))).toEqual(['Rechazada', 'Por decidir']);
  });
});

// ---------------------------------------------------------------------------------
// Corrections of a closed settlement (S16)
// ---------------------------------------------------------------------------------

/** The closed settlement of the artboard: Bs 6.980,00 counted over Bs 7.015,00 expected, fund 900. */
const settled = (overrides: Partial<Closing> = {}): Closing => closing({
  status: 'closed', closed_at: '2026-09-12T18:31:00Z', commission_rate_percent: '4.50',
  counted_cash_cents: 698000n, closing_cash_cents: 90000n, ...overrides,
});

const accepted = (overrides: Partial<ClosingCorrection> = {}): ClosingCorrection => Object.freeze({
  id: 3, closing_id: 1, status: 'accepted', reason: 'conté mal el cajón',
  payload: Object.freeze({ counted_quantities: Object.freeze([]), counted_cash_cents: 695000n,
    commission_amount_cents: null, closing_cash_cents: null,
    material_quantities: Object.freeze([]) }),
  proposed_by_account_id: 1, proposed_at: '2026-09-12T19:00:00Z',
  decided_by_account_id: 2, decided_at: '2026-09-12T19:10:00Z', decision_reason: '',
  effects: Object.freeze([Object.freeze({ kind: 'counted_cash' as const, variant_id: null,
    quantity_delta: null, amount_delta_cents: -3000n, material_kind: null, model: null,
    material_id: null, material_quantity_milli: null })]),
  ...overrides,
});

const pending = (overrides: Partial<ClosingCorrection> = {}): ClosingCorrection => Object.freeze({
  id: 4, closing_id: 1, status: 'proposed', reason: 'la caja estaba mal y una batería',
  payload: Object.freeze({ counted_quantities: Object.freeze([{ variant_id: 2, counted_quantity: 7 }]),
    counted_cash_cents: 710000n, commission_amount_cents: null, closing_cash_cents: null,
    material_quantities: Object.freeze([]) }),
  proposed_by_account_id: 1, proposed_at: '2026-09-12T20:00:00Z',
  decided_by_account_id: null, decided_at: null, decision_reason: '', effects: Object.freeze([]),
  ...overrides,
});

const draft = (overrides: Partial<CorrectionDraft> = {}): CorrectionDraft => Object.freeze({
  reason: 'conté mal el cajón', counted: Object.freeze({}), materials: Object.freeze({}),
  counted_cash: '6.980,00', commission: '1.461,60', fund: '900,00', ...overrides,
});

describe('S16 what the accepted corrections already changed', () => {
  it('shows a corrected number as corrected, beside the signed one and with its delta', () => {
    // The published drawer is the corrected one: Bs 6.950,00 over the Bs 6.980,00 that were signed.
    const document = settled({ counted_cash_cents: 695000n, corrections: [accepted()] });
    const amounts = closingCorrectedAmounts(document);
    expect(amounts).toHaveLength(1);
    expect(amounts[0]).toEqual({ kind: 'counted_cash', label: 'Caja contada',
      signed_cents: 698000n, corrected_cents: 695000n, delta_cents: -3000n });
    // The corrected drawer is the one the identities of the document follow.
    expect(closingRail(document).difference_cents).toBe(695000n - 701500n);
    expect(closingRail(document).taken_cents).toBe(695000n - 90000n);
  });

  it('recovers the signed commission from the published one plus its delta', () => {
    const document = settled({ corrections: [accepted({
      payload: Object.freeze({ counted_quantities: Object.freeze([]), counted_cash_cents: null,
        commission_amount_cents: 200000n, closing_cash_cents: null,
        material_quantities: Object.freeze([]) }),
      effects: Object.freeze([Object.freeze({ kind: 'commission' as const, variant_id: null,
        quantity_delta: null, amount_delta_cents: 200000n - 146160n, material_kind: null,
        model: null, material_id: null, material_quantity_milli: null })]) })] });
    // The document publishes the commission the period was signed with; the corrected one is derived.
    expect(closingCorrectedCommission(document)).toBe(200000n);
    const commission = closingCorrectedAmounts(document)
      .find(amount => amount.kind === 'commission')!;
    expect(commission.signed_cents).toBe(146160n);
    expect(commission.corrected_cents).toBe(200000n);
    expect(commission.delta_cents).toBe(200000n - 146160n);
  });

  it('shows a corrected quantity with the signed one and the delta of the journal', () => {
    const document = settled({ corrections: [accepted({
      payload: Object.freeze({ counted_quantities: Object.freeze([{ variant_id: 2, counted_quantity: 7 }]),
        counted_cash_cents: null, commission_amount_cents: null, closing_cash_cents: null,
        material_quantities: Object.freeze([]) }),
      effects: Object.freeze([Object.freeze({ kind: 'stock' as const, variant_id: 2,
        quantity_delta: -1, amount_delta_cents: null, material_kind: null, model: null,
        material_id: null, material_quantity_milli: null })]) })] });
    const counts = closingCorrectedCounts(document);
    expect(counts).toHaveLength(1);
    expect(counts[0]).toMatchObject({ variant_id: 2, signed_quantity: 8,
      corrected_quantity: 7, delta: -1 });
    expect(counts[0].label).toBe('Bosch S4 R · 45 Ah');
  });

  it('renders nothing invented for a settlement with no correction', () => {
    expect(closingCorrectedAmounts(settled())).toEqual([]);
    expect(closingCorrectedCounts(settled())).toEqual([]);
    expect(closingAcceptedCorrections(settled())).toEqual([]);
    expect(closingPendingCorrection(settled())).toBeNull();
    expect(closingCorrectionPreview(settled())).toBeNull();
    expect(closingCorrectedCommission(settled())).toBe(146160n);
  });
});

describe('S16 the correction that waits for the branch', () => {
  it('is the proposed one, and the only one, with its reason and its author', () => {
    const document = settled({ corrections: [accepted(), pending()] });
    const waiting = closingPendingCorrection(document)!;
    expect(waiting.id).toBe(4);
    expect(waiting.reason).toBe('la caja estaba mal y una batería');
    expect(waiting.proposed_by_account_id).toBe(1);
    expect(closingAcceptedCorrections(document)).toHaveLength(1);
    expect(closingCorrectionReadiness(document)).toEqual({ awaiting: true, reason: '' });
  });

  it('states what accepting it would change, with the identities over the corrected drawer', () => {
    const preview = closingCorrectionPreview(settled({ corrections: [pending()] }))!;
    expect(preview.correction.id).toBe(4);
    expect(preview.amounts).toEqual([{ kind: 'counted_cash', label: 'Caja contada',
      current_cents: 698000n, proposed_cents: 710000n, delta_cents: 12000n }]);
    expect(preview.counts).toEqual([{ variant_id: 2, label: 'Bosch S4 R · 45 Ah',
      current_quantity: 8, proposed_quantity: 7, delta: -1 }]);
    // The expected cash is untouched by a correction and the difference follows the corrected drawer.
    expect(preview.expected_cents).toBe(701500n);
    expect(preview.counted_cents).toBe(710000n);
    expect(preview.difference_cents).toBe(710000n - 701500n);
    expect(preview.fund_cents).toBe(90000n);
    expect(preview.taken_cents).toBe(710000n - 90000n);
    expect(preview.commission_cents).toBe(146160n);
  });

  it('is not decidable before the closure, and says so', () => {
    const live = closing({ status: 'proposed', commission_rate_percent: '4.50',
      corrections: [pending()] });
    expect(closingCorrectionPreview(live)).toBeNull();
    expect(closingCorrectionReadiness(live).awaiting).toBe(false);
    expect(closingCorrectionReadiness(live).reason).toContain('no está cerrada');
    expect(closingCorrectionReadiness(settled()).awaiting).toBe(false);
    expect(closingCorrectionReadiness(settled()).reason).toContain('no tiene una corrección');
  });

  it('refuses a correction of another settlement instead of describing it', () => {
    expect(() => closingCorrectionPreview(settled({ corrections: [pending({ closing_id: 2 })] })))
      .toThrow();
  });
});

describe('S16 the correction the warehouse proposes', () => {
  it('seeds the draft from the numbers the settlement reads today', () => {
    const document = settled({ counted_cash_cents: 695000n, corrections: [accepted()] });
    const seeded = correctionDraftFrom(document);
    // The corrected drawer is what a second correction takes its difference against (036, 040).
    expect(seeded.counted_cash).toBe('6.950,00');
    expect(seeded.commission).toBe('1.461,60');
    expect(seeded.fund).toBe('900,00');
    expect(seeded.reason).toBe('');
    expect(seeded.counted[1]).toBe('12');
  });

  it('states only the values that really changed', () => {
    const body = canonicalCorrection(settled(), draft({
      counted: Object.freeze({ 2: '7' }), counted_cash: '7.100,00' }));
    expect(body).toEqual({
      reason: 'conté mal el cajón',
      payload: { counted_quantities: [{ variant_id: 2, counted_quantity: 7 }], counted_cash: '7100.00' },
    });
    // A restated value is not a correction of it, neither an amount nor a quantity: the sheet keeps
    // what it counted and only the line that changed is stated.
    const restated = canonicalCorrection(settled(), draft({ reason: 'motivo',
      counted: Object.freeze({ 1: '11', 2: '8' }), counted_cash: '7.100,00' }));
    expect(restated.payload).toEqual({
      counted_quantities: [{ variant_id: 1, counted_quantity: 11 }], counted_cash: '7100.00' });
    // A value restated as it reads today is not a correction of it, and a correction that states
    // nothing at all is refused instead of sent.
    expect(() => canonicalCorrection(settled(),
      draft({ reason: 'motivo', counted_cash: '', fund: '900,00' }))).toThrow(/al menos un valor/);
  });

  it('refuses a correction without a reason or without any value', () => {
    expect(() => canonicalCorrection(settled(), draft({ reason: '   ', counted: Object.freeze({ 2: '7' }) })))
      .toThrow(/motivo/);
    expect(() => canonicalCorrection(settled(), draft({ reason: 'un motivo' })))
      .toThrow(/al menos un valor/);
    expect(() => canonicalCorrectionBody({ reason: '', payload: { counted_cash: '1.00' } }))
      .toThrow(/motivo/);
    expect(() => canonicalCorrectionBody({ reason: 'un motivo', payload: {} }))
      .toThrow(/al menos un valor/);
  });

  it('takes a correction of a sheet longer than one request (S1, S2)', () => {
    const quantities = Array.from({ length: 235 }, (_, index) =>
      ({ variant_id: index + 1, counted_quantity: index % 5 }));
    const body = canonicalCorrectionBody({ reason: 'conté mal media planilla',
      payload: { counted_quantities: quantities } });
    expect(body.payload.counted_quantities).toHaveLength(235);
    expect(body.payload.counted_quantities?.[234]).toEqual({ variant_id: 235, counted_quantity: 4 });
    // What a correction does not exceed is one request of the transport the server publishes.
    const beyond = Array.from({ length: model.closingMaxRequestLines + 1 }, (_, index) =>
      ({ variant_id: index + 1, counted_quantity: 1 }));
    expect(() => canonicalCorrectionBody({ reason: 'un motivo',
      payload: { counted_quantities: beyond } })).toThrow(model.closingCorrectionLimitMessage);
  });

  it('admits only canonical money and whole quantities', () => {
    expect(() => canonicalCorrection(settled(), draft({ counted_cash: 'no es un monto' })))
      .toThrow(/monto/i);
    expect(() => canonicalCorrection(settled(), draft({ counted: Object.freeze({ 1: '1.5' }) })))
      .toThrow(/entero/);
    expect(() => canonicalCorrection(settled(), draft({ counted: Object.freeze({ 1: '-1' }) })))
      .toThrow(/entero/);
    expect(() => canonicalCorrectionBody({ reason: 'un motivo', payload: { counted_cash: '6980' } }))
      .toThrow(/monto/i);
    // A key the contract does not take is never sent.
    expect(() => canonicalCorrectionBody({ reason: 'un motivo',
      payload: { fund: '1.00' } } as never)).toThrow(/al menos un valor/);
  });
});

// ---------------------------------------------------------------------------------
// The fifth book a closed settlement signs: the material sheet, corrected by the absolute count of
// one of its own lines, exactly as `counted_quantities` corrects the stock sheet (S2, S3, S6).

/** The sheet of the closed settlement, in the order the contract freezes (S2). */
const materialSheet = (): readonly ClosingMaterialLine[] => Object.freeze([
  Object.freeze({ kind: 'used', model: '12N5_3B', material_id: null, material: null, unit: 'unit',
    expected_quantity: '12', counted_quantity: '9', difference: '-3', delivered_quantity: '9' }),
  Object.freeze({ kind: 'used', model: '24F-45', material_id: null, material: null, unit: 'unit',
    expected_quantity: '6', counted_quantity: '6', difference: '0', delivered_quantity: '6' }),
  Object.freeze({ kind: 'scrap', model: null, material_id: 7, material: 'Plomo', unit: 'kg',
    expected_quantity: '84.500', counted_quantity: '80.200', difference: '-4.300',
    delivered_quantity: '80.200' }),
]);

const settlement = (overrides: Partial<Closing> = {}): Closing =>
  settled({ material_lines: materialSheet(), ...overrides });

/** The material lines a correction states, in the shape the sheet already posts (S2). */
const correctedMaterials = (...lines: readonly MaterialCountedInput[]) =>
  Object.freeze([...lines]);

const correctedUsed = (model: string, counted_quantity: string): MaterialCountedInput =>
  Object.freeze({ kind: 'used', model, material_id: null, counted_quantity });

const correctedScrap = (material_id: number, counted_quantity: string): MaterialCountedInput =>
  Object.freeze({ kind: 'scrap', model: null, material_id, counted_quantity });

/** The delta one accepted material effect journalled, in thousandths of its own unit (S3). */
const materialEffect = (kind: 'used' | 'scrap', model: string | null, material_id: number | null,
  milli: bigint) => Object.freeze({ kind: 'materials' as const, variant_id: null,
  quantity_delta: null, amount_delta_cents: null, material_kind: kind, model, material_id,
  material_quantity_milli: milli });

/** One accepted correction of the sheet: the used model signed 9 units and a scrap line moved 2 kg. */
const acceptedMaterial = (overrides: Partial<ClosingCorrection> = {}): ClosingCorrection =>
  accepted({
    payload: Object.freeze({ counted_quantities: Object.freeze([]), counted_cash_cents: null,
      commission_amount_cents: null, closing_cash_cents: null,
      material_quantities: correctedMaterials(correctedUsed('12N5_3B', '12'),
        correctedScrap(7, '78.200')) }),
    effects: Object.freeze([materialEffect('used', '12N5_3B', null, 3000n),
      materialEffect('scrap', null, 7, -2000n)]),
    ...overrides,
  });

/** The correction that waits for the branch: the same used line restated as 12 units. */
const pendingMaterial = (overrides: Partial<ClosingCorrection> = {}): ClosingCorrection =>
  pending({
    payload: Object.freeze({ counted_quantities: Object.freeze([]), counted_cash_cents: null,
      commission_amount_cents: null, closing_cash_cents: null,
      material_quantities: correctedMaterials(correctedUsed('12N5_3B', '12')) }),
    ...overrides,
  });

describe('S2, S3, S6 the correction of the material sheet', () => {
  it('seeds the draft from the counts the sheet carries', () => {
    const seeded = correctionDraftFrom(settlement());
    // One cell per line, written the way its own unit is written: units whole and kilograms with
    // three decimals and the comma of the screen (S2, S6).
    expect(seeded.materials).toEqual({ 'used:12N5_3B': '9', 'used:24F-45': '6',
      'scrap:7': '80,200' });
    expect(seeded.reason).toBe('');
    // The four values of the other books are seeded as they were: nothing is restated.
    expect(seeded.counted_cash).toBe('6.980,00');
  });

  it('takes the difference against what the sheet reads today, not against the signed count (S4)', () => {
    const seeded = correctionDraftFrom(settlement({ corrections: [acceptedMaterial()] }));
    // The accepted correction moved the used line to 12 units and the scrap one to 78,200 kg.
    expect(seeded.materials['used:12N5_3B']).toBe('12');
    expect(seeded.materials['scrap:7']).toBe('78,200');
  });

  it('states only the material lines that really changed, canonical and ordered', () => {
    const body = canonicalCorrection(settlement(), draft({ materials: Object.freeze({
      'used:24F-45': '7', 'used:12N5_3B': '12', 'scrap:7': '82,5' }) }));
    // The used lines by model ascending and then the scrap ones by material id, one line per key,
    // each quantity canonical for its unit (S2).
    expect(body.payload.material_quantities).toEqual([
      { kind: 'used', model: '12N5_3B', counted_quantity: '12' },
      { kind: 'used', model: '24F-45', counted_quantity: '7' },
      { kind: 'scrap', material_id: 7, counted_quantity: '82.500' },
    ]);
    // The other books are not restated: a value the warehouse did not touch is absent.
    expect(body.payload.counted_quantities).toBeUndefined();
    expect(body.payload.counted_cash).toBeUndefined();
    expect(body.reason).toBe('conté mal el cajón');
  });

  it('states nothing for a sheet nobody touched', () => {
    // A correction with no value at all is refused, as it already is for the other four books.
    expect(() => canonicalCorrection(settlement(), draft({ reason: 'motivo' })))
      .toThrow(/al menos un valor/);
    // Restating the count the sheet carries is not a correction of it, in either unit.
    expect(() => canonicalCorrection(settlement(), draft({ reason: 'motivo',
      materials: Object.freeze({ 'used:12N5_3B': '9', 'scrap:7': '80,2' }) })))
      .toThrow(/al menos un valor/);
  });

  it('refuses a duplicate, an unordered key and a quantity no unit takes (S2)', () => {
    const used = (model: string, counted_quantity: string) => ({ kind: 'used' as const, model,
      counted_quantity });
    const scrap = (material_id: number, counted_quantity: string) => ({ kind: 'scrap' as const,
      material_id, counted_quantity });
    const body = (lines: readonly unknown[]) => ({ reason: 'un motivo',
      payload: { material_quantities: lines as never } });
    // One line per key and the order the contract freezes, exactly like the stock count.
    expect(() => canonicalCorrectionBody(body([used('24F-45', '7'), used('24F-45', '7')])))
      .toThrow(model.closingCorrectionMaterialOrderMessage);
    expect(() => canonicalCorrectionBody(body([used('24F-45', '7'), used('12N5_3B', '12')])))
      .toThrow(model.closingCorrectionMaterialOrderMessage);
    expect(() => canonicalCorrectionBody(body([scrap(7, '82.500'), used('12N5_3B', '12')])))
      .toThrow(model.closingCorrectionMaterialOrderMessage);
    expect(() => canonicalCorrectionBody(body([scrap(7, '82.500'), scrap(3, '1.000')])))
      .toThrow(model.closingCorrectionMaterialOrderMessage);
    // A battery is not divisible and a weight is written with its three decimals.
    expect(() => canonicalCorrectionBody(body([used('12N5_3B', '12.5')])))
      .toThrow(model.closingMaterialQuantityMessage);
    expect(() => canonicalCorrectionBody(body([scrap(7, '82.5')])))
      .toThrow(model.closingMaterialQuantityMessage);
    // The canonical list is taken whole, which is the example of the contract itself.
    expect(canonicalCorrectionBody(body([used('12N5_3B', '12'), scrap(7, '2.500')]))
      .payload.material_quantities).toEqual([
      { kind: 'used', model: '12N5_3B', counted_quantity: '12' },
      { kind: 'scrap', material_id: 7, counted_quantity: '2.500' },
    ]);
  });

  it('reads the corrected material lines with the delta the journal applied (S3)', () => {
    const document = settlement({ corrections: [acceptedMaterial()] });
    expect(closingCorrectedMaterials(document)).toEqual([
      { kind: 'used', key: 'used:12N5_3B', label: '12N5_3B', unit: 'unit',
        signed_milli: 9000n, corrected_milli: 12000n, delta_milli: 3000n },
      { kind: 'scrap', key: 'scrap:7', label: 'Plomo', unit: 'kg',
        signed_milli: 80200n, corrected_milli: 78200n, delta_milli: -2000n },
    ]);
    // A material delta is neither money nor a stock unit: it enters no other corrected figure.
    expect(closingCorrectedAmounts(document)).toEqual([]);
    expect(closingCorrectedCounts(document)).toEqual([]);
    expect(closingCorrectedCommission(document)).toBe(146160n);
    expect(closingCorrectedMaterials(settlement())).toEqual([]);
  });

  it('previews the corrected line under the row label Materiales, with its delta (S6)', () => {
    const preview = closingCorrectionPreview(settlement({ corrections: [pendingMaterial()] }))!;
    expect(preview.materials).toEqual([{ key: 'used:12N5_3B',
      label: model.closingCorrectionKindLabels.materials, line: '12N5_3B', unit: 'unit',
      current_milli: 9000n, proposed_milli: 12000n, delta_milli: 3000n }]);
    expect(model.closingCorrectionKindLabels.materials).toBe('Materiales');
    // None of the four rows of the money and of the stock sheet is invented for it.
    expect(preview.amounts).toEqual([]);
    expect(preview.counts).toEqual([]);
    expect(preview.counted_cents).toBe(698000n);
    expect(preview.taken_cents).toBe(608000n);
  });

  // S6: the correction of a line the sheet never counted. An unknown current count is a count of
  // nothing and never a line with no movement to state, so the line is published with a current count
  // of zero and the whole proposed count as its delta: the branch decides a movement it can see.
  it('previews the correction of a line the sheet never counted (S6)', () => {
    const uncounted = (): readonly ClosingMaterialLine[] => Object.freeze([
      Object.freeze({ kind: 'used', model: '12N5_3B', material_id: null, material: null,
        unit: 'unit', expected_quantity: '12', counted_quantity: null, difference: null,
        delivered_quantity: null }),
      Object.freeze({ kind: 'scrap', model: null, material_id: 7, material: 'Plomo', unit: 'kg',
        expected_quantity: '84.500', counted_quantity: null, difference: null,
        delivered_quantity: null }),
    ]);
    const document = settlement({ material_lines: uncounted(), corrections: [pendingMaterial({
      payload: Object.freeze({ counted_quantities: Object.freeze([]), counted_cash_cents: null,
        commission_amount_cents: null, closing_cash_cents: null,
        material_quantities: correctedMaterials(correctedUsed('12N5_3B', '2'),
          correctedScrap(7, '80.200')) }) })] });
    const preview = closingCorrectionPreview(document)!;
    // Neither line is dropped, and each one states the whole proposed count as its delta, in the
    // unit of its own line and against the zero the sheet counts today.
    expect(preview.materials).toEqual([
      { key: 'used:12N5_3B', label: model.closingCorrectionKindLabels.materials, line: '12N5_3B',
        unit: 'unit', current_milli: 0n, proposed_milli: 2000n, delta_milli: 2000n },
      { key: 'scrap:7', label: model.closingCorrectionKindLabels.materials, line: 'Plomo',
        unit: 'kg', current_milli: 0n, proposed_milli: 80200n, delta_milli: 80200n },
    ]);
    // None of the four rows of the money and of the stock sheet is invented for them.
    expect(preview.amounts).toEqual([]);
    expect(preview.counts).toEqual([]);
  });

  it('adds a second correction of the same line to the first one (S5)', () => {
    const document = settlement({ corrections: [acceptedMaterial(), pendingMaterial({
      id: 5, payload: Object.freeze({ counted_quantities: Object.freeze([]), counted_cash_cents: null,
        commission_amount_cents: null, closing_cash_cents: null,
        material_quantities: correctedMaterials(correctedUsed('12N5_3B', '14')) }) })] });
    const preview = closingCorrectionPreview(document)!;
    // The line reads 12 today, so the second correction moves it by what is left of it.
    expect(preview.materials).toEqual([{ key: 'used:12N5_3B',
      label: model.closingCorrectionKindLabels.materials, line: '12N5_3B', unit: 'unit',
      current_milli: 12000n, proposed_milli: 14000n, delta_milli: 2000n }]);
    expect(correctionDraftFrom(document).materials['used:12N5_3B']).toBe('12');
  });
});

// A battery that exists physically and the system does not have: the sheet only lists what the cut
// knew, so the upward half of S5 is a row the admin adds from the branch's own catalogue (L38).
const catalogueVariant = (variant_id: number, overrides: Partial<ClosingCatalogueVariant> = {}):
ClosingCatalogueVariant => Object.freeze({
  variant_id, catalog_entry_id: variant_id, brand: 'Toyo', model: 'NS60', capacity_ah: '65',
  polarity: 'R', existing: 0n, ...overrides,
});

describe('S4, S5 a battery the system did not have', () => {
  it('offers only what the branch does not hold and the sheet does not list', () => {
    const options = closingCatalogueOptions([
      catalogueVariant(1, { brand: 'Bosch', model: 'S4', capacity_ah: '45', polarity: 'L' }),
      catalogueVariant(20),
      // The same variant twice in one page is offered once, never twice.
      catalogueVariant(20),
      catalogueVariant(21, { existing: 4n, polarity: 'L' }),
    ], closingSheetVariantIDs(closing()));
    expect(options.map(option => [option.variant.variant_id, option.state])).toEqual([
      [1, 'listed'], [20, 'addable'], [21, 'held']]);
    // The three states are said in words, so the admin never guesses from a colour.
    expect(model.closingCatalogueListedTag).toBe('Ya está en la planilla');
    expect(model.closingCatalogueHeldTag).toBe('La sucursal ya tiene stock');
    expect(model.closingOutsideSystemTag).toBe('Fuera del sistema');
  });

  it('adds a product of the catalogue as a row of its own kind (S3, S4)', () => {
    const product = Object.freeze({ variant_id: 21, catalog_entry_id: 12,
      name: 'Agua acidulada', detail: 'volumen: 1 L', existing: 0n });
    const rows = closingSheetRows(closing(), [product]);
    const added = rows[rows.length - 1];
    expect(added).toEqual({ variant_id: 21, catalog_entry_id: 12, name: 'Agua acidulada',
      detail: 'volumen: 1 L', expected_quantity: 0, counted_quantity: null });
    // The stock the catalogue read is never a column of the sheet.
    expect('existing' in added).toBe(false);
    expect(closingLineLabel(added)).toBe('Agua acidulada · volumen: 1 L');
    expect(closingLineIsOutsideSystem(added)).toBe(true);
  });

  it('marks an added row as outside the system, with no expected quantity at all', () => {
    const rows = closingSheetRows(closing(), [catalogueVariant(20)]);
    // The sheet of the cut keeps every line and the new row joins it, in variant order.
    expect(rows.map(row => row.variant_id)).toEqual([...lines.map(line => line.variant_id), 20]);
    const added = rows[rows.length - 1];
    expect(added.expected_quantity).toBe(0);
    expect(added.counted_quantity).toBeNull();
    expect(closingLineIsOutsideSystem(added)).toBe(true);
    expect(closingLineLabel(added)).toBe('Toyo NS60 R · 65 Ah');
    // A line of the cut is never outside the system: the sheet only seeded what the branch held.
    expect(rows.slice(0, -1).every(row => !closingLineIsOutsideSystem(row))).toBe(true);
  });

  it('refuses the same variant twice and a variant the sheet already lists', () => {
    const taken = closingSheetVariantIDs(closing());
    expect(() => closingAddLine([], catalogueVariant(1, { brand: 'Bosch', model: 'S4',
      capacity_ah: '45', polarity: 'L' }), taken)).toThrow(model.closingDuplicateLineMessage);
    const once = closingAddLine([], catalogueVariant(20), taken);
    expect(once.map(line => line.variant_id)).toEqual([20]);
    expect(() => closingAddLine(once, catalogueVariant(20), taken)).toThrow(model.closingDuplicateLineMessage);
  });

  it('sends only what the admin counted, the added row included and nothing else', () => {
    const rows = closingSheetRows(closing(), [catalogueVariant(20)]);
    // The screen seeds the draft from the sheet, so a row the admin did not touch is not a change.
    const seeded = Object.fromEntries(rows.map(row => [row.variant_id, closingSeedQuantity(row)]));
    const changes = closingCountChanges(rows, { ...seeded, 1: '11', 20: '3' });
    // The added row travels exactly like a sheet row: its counted quantity and its variant.
    expect(changes).toEqual([{ variant_id: 1, counted: '11' }, { variant_id: 20, counted: '3' }]);
    expect(canonicalCountPayload(changes)).toEqual([
      { variant_id: 1, counted_quantity: 11 }, { variant_id: 20, counted_quantity: 3 }]);
    // What was not counted is not sent: no row invents a zero for the admin (S4).
    expect(closingCountChanges(rows, { ...seeded, 1: '11' })).toEqual([{ variant_id: 1, counted: '11' }]);
    // The lines of the cut that arrive without a count are sent only when the admin writes one.
    expect(closingCountChanges(rows, seeded)).toEqual([]);
  });

  it('never blocks on the added row itself: a row with no count asserts nothing (S1, S3)', () => {
    const sheetless = closing({ count_lines: [] });
    const stated = drawerView(closingRail(sheetless), { counted: '7.015,00', contribution: '0,00',
      fund: '900,00', observation: '' });
    const rows = closingSheetRows(sheetless, [catalogueVariant(20)]);
    // A row the cut did not know assumes nothing, so the gate is the drawer's alone; what holds the
    // offer back is that the row is still an unsaved change of the draft.
    expect(closingBlockers(sheetless, stated)).toEqual([]);
    expect(closingBlockers(sheetless, stated, true).map(blocker => blocker.code)).toEqual(['unsaved']);
    // Once the admin states its count it is a difference of the sheet, read in the draft only (S2).
    expect(closingCountReading(rows, { 20: '4' }).differences).toEqual([{ variant_id: 20,
      label: 'Toyo NS60 R · 65 Ah', expected_quantity: 0, counted_quantity: 4, difference: 4 }]);
    expect(closingCountReading(rows, {})).toEqual({ total: 1, differing: 0, differences: [] });
  });

  it('keeps the added row of a reloaded draft, still outside the system', () => {
    const reloaded = closing({ count_lines: [...lines, line(20, 0, 3,
      { brand: 'Toyo', model: 'NS60', capacity_ah: '65', polarity: 'R' })] });
    const added = closingSheetRows(reloaded).find(row => row.variant_id === 20)!;
    expect(closingLineIsOutsideSystem(added)).toBe(true);
    expect(added.counted_quantity).toBe(3);
    expect(closingLineDifference(added)).toBe(3);
    // The reloaded sheet carries the added row like any other line of the count.
    expect(closingSheetRows(reloaded)).toHaveLength(lines.length + 1);
  });
});

describe('S8, S13 the expense row of the acta tells the same story as the book', () => {
  const expense = (overrides: Partial<model.ClosingExpense> = {}): model.ClosingExpense =>
    Object.freeze({ id: 7, kind: 'gasto', amount_cents: 4550n, motive: 'Alquiler', note: '',
      corrects_id: null, evidence: null, ...overrides });

  it('names the motive of the expense even when the row states no note', () => {
    expect(closingExpenseMotive(expense())).toBe('Alquiler');
    expect(closingExpenseNote(expense())).toBeNull();
  });

  it('reads the note under the motive when the row states one', () => {
    const withNote = expense({ motive: 'Limpieza', note: 'Detergente y escobas' });
    expect(closingExpenseMotive(withNote)).toBe('Limpieza');
    expect(closingExpenseNote(withNote)).toBe('Detergente y escobas');
  });

  it('keeps a row recorded before the closed list readable, with its own text as the reason', () => {
    // A gasto of a period settled before 061: no motive and its free text, which is the only reason it
    // ever had, so it is never read twice and never as an expense with no reason (S7).
    const historical = expense({ motive: null, note: 'Flete de la semana pasada' });
    expect(closingExpenseMotive(historical)).toBe('Flete de la semana pasada');
    expect(closingExpenseNote(historical)).toBeNull();
  });

  it('reads what the row does to the drawer from its kind, never from a stored sign', () => {
    expect(closingExpenseEffect(expense())).toBe(-4550n);
    expect(closingSignedText(closingExpenseEffect(expense()))).toBe('− Bs 45,50');
    expect(closingExpenseEffect(expense({ kind: 'correccion', amount_cents: 1000n,
      corrects_id: 7, motive: null, note: 'Flete mal cargado' }))).toBe(1000n);
  });
});

// The receipt of a pay-out is metadata the book and the acta publish, and the photo itself is served by
// its own route (S1, S7, S8): the screen needs the words of one row and the path of the image.
describe('S1, S7 the receipt of a pay-out', () => {
  const receipt = Object.freeze({ type: 'image/jpeg' as const, size: 482_913,
    sha256: 'a'.repeat(64) });

  it('states the type and the size of the photo in the words of the screen', () => {
    expect(model.closingEvidenceTypeText('image/jpeg')).toBe('JPEG');
    expect(model.closingEvidenceTypeText('image/png')).toBe('PNG');
    expect(closingEvidenceSizeText(0)).toBe('0 B');
    expect(closingEvidenceSizeText(1023)).toBe('1023 B');
    expect(closingEvidenceSizeText(2048)).toBe('2 KB');
    expect(closingEvidenceSizeText(85_000)).toBe('83 KB');
    expect(closingEvidenceSizeText(482_913)).toBe('472 KB');
    expect(closingEvidenceSizeText(1_500_000)).toBe('1,4 MB');
    expect(closingEvidenceSizeText(8_388_608)).toBe('8 MB');
    // One row states its photo in one line: the format and the size, never a raw byte count.
    expect(closingEvidenceText(receipt)).toBe('Comprobante JPEG · 472 KB');
    expect(closingEvidenceText({ ...receipt, type: 'image/png' })).toBe('Comprobante PNG · 472 KB');
  });

  it('serves the photo of one movement by its own route, and only of a movement that exists', () => {
    expect(closingEvidencePath(21)).toBe('/api/closings/cash-movements/21/evidence');
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
      expect(() => closingEvidencePath(id)).toThrow();
    }
  });
});

describe('the units a warranty case holds', () => {
  // A written-off battery leaves the balance but stays on the shelf until it ships, so the sheet
  // states how many units of the variant a case holds and the operator does not count them as stock.
  it('keeps the held quantity of a counted line apart from the snapshot and the count', () => {
    const held = line(1, 12, 12, { held_in_case_quantity: 2 });
    expect(held.held_in_case_quantity).toBe(2);
    expect(held.expected_quantity).toBe(12);
    expect(held.counted_quantity).toBe(12);
  });
});


// The warehouse board across branches (S5) and the catalogue paging the drawer reads (S10): the
// count differences are the same criterion as the count sheet, and the filter labels reuse the
// status vocabulary of the document.
describe('S5 the warehouse board and the count differences sheet', () => {
  const boardRow = (overrides: Partial<ClosingBoardRow> = {}): ClosingBoardRow => Object.freeze({
    id: 2, branch_location_id: 2, branch_name: 'Sopocachi', status: 'open',
    period_start: '2026-03-23T18:30:00Z', cut_at: '2026-04-23T18:30:00Z', closed_at: null,
    count_differences: 2, cash_difference_cents: 1234n, ...overrides,
  });

  it('orders differing count lines first, stably and without touching the sheet', () => {
    const mixed: readonly ClosingCountLine[] = [
      line(1, 12, 12), line(2, 9, null), productLine({ variant_id: 3, counted_quantity: null }),
      line(4, 11, 14), line(5, 7, null), line(6, 6, 6),
    ];
    const ordered = closingDifferenceFirstLines(mixed);
    // A line without a count is assumed to equal the system, so only line 4 differs.
    expect(ordered.map(row => row.variant_id)).toEqual([4, 1, 2, 3, 5, 6]);
    expect(mixed.map(row => row.variant_id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Object.isFrozen(ordered)).toBe(true);
    expect(closingDifferenceFirstLines(lines).map(row => row.variant_id))
      .toEqual([2, 4, 7, 1, 3, 5, 6, 8, 9, 10, 11]);
  });

  it('counts the count lines whose effective counted quantity differs from the expected one', () => {
    const mixed: readonly ClosingCountLine[] = [
      line(1, 12, 12), line(2, 9, null), productLine({ variant_id: 3, counted_quantity: null }),
      line(4, 11, 14),
    ];
    expect(closingDifferenceBatteryCount(mixed)).toBe(1);
    expect(closingDifferenceBatteryCount(lines)).toBe(3);
    expect(closingDifferenceBatteryCount([])).toBe(0);
    // Counted equal, above and below; an absent count is assumed equal; a zero expectation can differ.
    expect(closingDifferenceBatteryCount([line(1, 12, 12)])).toBe(0);
    expect(closingDifferenceBatteryCount([line(1, 12, 15)])).toBe(1);
    expect(closingDifferenceBatteryCount([line(1, 12, 11)])).toBe(1);
    expect(closingDifferenceBatteryCount([line(1, 12, null)])).toBe(0);
    expect(closingDifferenceBatteryCount([line(1, 0, 3)])).toBe(1);
    expect(closingDifferenceBatteryCount([line(1, 0, 0)])).toBe(0);
  });

  it('states the count differences in words for the badge and the summary', () => {
    expect(closingDifferenceCountText(0)).toBe('0 diferencias');
    expect(closingDifferenceCountText(1)).toBe('1 diferencia');
    expect(closingDifferenceCountText(3)).toBe('3 diferencias');
  });

  it('builds the bandeja status filters with their counts and status labels', () => {
    expect(closingBoardPageSizes).toEqual([10, 25, 50]);
    expect(closingBoardPageSizes).toBe(model.closingPageSizes);
    const groups = closingBoardStatusGroups({ open: 2, proposed: 4, rejected: 1, closed: 5 });
    expect(groups.map(group => [group.filter, group.label, group.count])).toEqual([
      ['all', 'Todas', 12],
      ['open', 'Abierta', 2],
      ['proposed', 'Propuesta a la sucursal', 4],
      ['rejected', 'Devuelta por la sucursal', 1],
      ['closed', 'Cerrada', 5],
    ]);
    expect(groups[1].label).toBe(model.closingStatusLabels.open);
    expect(groups[2].label).toBe(model.closingStatusLabels.proposed);
    expect(groups[3].label).toBe(model.closingStatusLabels.rejected);
    expect(groups[4].label).toBe(model.closingStatusLabels.closed);
    expect(() => closingBoardStatusGroups({ open: -1, proposed: 0, rejected: 0, closed: 0 }))
      .toThrow();
  });

  it('searches branches ignoring case and accents, never touching the order', () => {
    const rows = [
      boardRow({ id: 1, branch_name: 'Sopocachi' }),
      boardRow({ id: 2, branch_name: 'Sucursal Ávila' }),
      boardRow({ id: 3, branch_name: 'Miraflores' }),
    ];
    expect(filterClosingBoardRows(rows, 'SOPO').map(row => row.id)).toEqual([1]);
    expect(filterClosingBoardRows(rows, 'avila').map(row => row.id)).toEqual([2]);
    expect(filterClosingBoardRows(rows, 'sucursal avila').map(row => row.id)).toEqual([2]);
    expect(filterClosingBoardRows(rows, '  ').map(row => row.id)).toEqual([1, 2, 3]);
    expect(closingBranchMatches('Sucursal Ávila', 'AVILA')).toBe(true);
    expect(closingBranchMatches('Sopocachi', 'mira')).toBe(false);
    expect(() => filterClosingBoardRows(rows, 'a\0b')).toThrow(model.closingSearchMessage);
  });

  it('takes the last action from the closure when closed and from the cut otherwise', () => {
    const closed = boardRow({ status: 'closed', cut_at: '2026-09-12T14:44:00Z',
      closed_at: '2026-09-12T15:10:00Z', cash_difference_cents: -3500n });
    const open = boardRow({ status: 'open', cut_at: '2026-09-12T14:44:00Z', closed_at: null,
      cash_difference_cents: null });
    expect(closingBoardLastActionText(closed)).toBe('12 sept 2026, 11:10');
    expect(closingBoardLastActionText(open)).toBe('12 sept 2026, 10:44');
    expect(closingBoardLastActionText(closed)).toBe(closingMomentText(closed.closed_at!));
    expect(closingBoardLastActionText(open)).toBe(closingMomentText(open.cut_at));
    expect(closingBoardLastActionText(boardRow({ cut_at: 'not an instant', closed_at: null })))
      .toBe('Fecha no disponible');
  });
});

describe('S10 catalogue paging helpers', () => {
  it('counts catalogue pages for 25/50 and refuses a foreign page size', () => {
    expect(closingCataloguePageSizes).toEqual([25, 50]);
    expect(closingCataloguePageCount(0, 25)).toBe(1);
    expect(closingCataloguePageCount(1, 25)).toBe(1);
    expect(closingCataloguePageCount(25, 25)).toBe(1);
    expect(closingCataloguePageCount(26, 25)).toBe(2);
    expect(closingCataloguePageCount(51, 50)).toBe(2);
    expect(() => closingCataloguePageCount(10, 10)).toThrow();
    expect(() => closingCataloguePageCount(-1, 25)).toThrow();
  });

  it('builds validated page params and slices a list over 25/50', () => {
    expect(closingCataloguePageParams(2, 25)).toEqual({ page: 2, page_size: 25 });
    expect(closingCataloguePageParams(1, 50)).toEqual({ page: 1, page_size: 50 });
    expect(Object.isFrozen(closingCataloguePageParams(2, 25))).toBe(true);
    for (const [page, size] of [[0, 25], [1_000_001, 25], [1, 10], [1, 100], [1, 25.5]] as const) {
      expect(() => closingCataloguePageParams(page, size)).toThrow();
    }
    const items = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(closingCatalogueSlice(items, 1, 25)).toEqual(items.slice(0, 25));
    expect(closingCatalogueSlice(items, 2, 25)).toEqual(items.slice(25, 50));
    expect(closingCatalogueSlice(items, 4, 25)).toHaveLength(25);
    expect(closingCatalogueSlice(items, 5, 25)).toEqual([]);
    expect(closingCatalogueSlice(items, 2, 50)).toEqual(items.slice(50, 100));
    expect(Object.isFrozen(closingCatalogueSlice(items, 2, 25))).toBe(true);
    expect(() => closingCatalogueSlice(items, 0, 25)).toThrow();
  });
});
