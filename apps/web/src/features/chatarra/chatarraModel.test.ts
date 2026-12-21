import { describe, expect, it } from 'vitest';
import {
  availableScrapLines, availableUsedLines, canonicalBuyerDraft, canonicalCorrectionInput,
  canonicalSaleInput, chatarraErrorMessages, chatarraPaperFileName, chatarraPaperPath,
  formatDate, formatKg, formatMoney, formatUnits,
  ingestMovements, filterMovementsForTab, pageMovements, parseBalancesPage, parseBuyerRecord,
  parseBuyersPage, parseChatarraError, parseIngresosPage, parsePriceInput, parseSaleDocument,
  parseSalesPage, parseUnitsInput, parseWeightInput, restoreSummary, validateBuyerDraft,
  validateCorrectionMotive, validateSaleDraft,
  invalidPriceMessage, invalidUnitsMessage, invalidWeightMessage,
  buyerNameRequiredMessage, motiveRequiredMessage,
  type ChatarraMovement, type ScrapBalance, type UsedBalance,
} from './chatarraModel';

const csrf = 'c'.repeat(43);
const key = 'sale-000001-recicladora';

const balancesBody = JSON.stringify({
  scrap: [
    { material_id: 1, material: 'Cobre', delivered: '15.000', sold: '12.500', available: '2.500' },
    { material_id: 2, material: 'Aluminio', delivered: '0.000', sold: '0.000', available: '0.000' },
    { material_id: 3, material: 'Plomo', delivered: '5.000', sold: '3.000', available: '2.000' },
    { material_id: 4, material: 'Bronce', delivered: '0.000', sold: '0.000', available: '0.000' },
  ],
  used: [
    { model: 'NS60ZL', delivered: '6', factory_returns: '0', loans_returned: '0', loans_given: '0',
      sold: '4', available: '2' },
  ],
  page: 1, page_size: 25, total_used: 1,
});

const ingresosBody = JSON.stringify({
  page: 1, page_size: 25, total_ingresos: 1,
  ingresos: [{
    closing_id: 128, branch_location_id: 2, branch_name: 'Sucursal B',
    cut_at: '2026-12-15T10:00:00Z', closed_at: '2026-12-15T11:00:00Z',
    scrap: [{ material_id: 1, material: 'Cobre', kg: '12.500' }],
    used: [{ model: 'NS60ZL', units: 6 }],
  }],
});

const saleSummary = {
  id: 1, number: 'CH-000001', buyer_id: 1, buyer_name: 'Recicladora del Sur',
  issued_at: '2026-02-03T10:00:00Z', total: '17700.00', reverses_sale_id: null, corrected_by: null,
};
const saleDoc = {
  id: 1, number: 'CH-000001', buyer_id: 1, buyer_name: 'Recicladora del Sur',
  issued_at: '2026-02-03T10:00:00Z', issued_by_account_id: 1, total: '17700.00',
  reverses_sale_id: null, corrected_by: null, motive: '',
  scrap_lines: [
    { material_id: 1, material: 'Cobre', kg: '12.500', price_per_kg: '1200.00', amount: '15000.00' },
    { material_id: 3, material: 'Plomo', kg: '3.000', price_per_kg: '900.00', amount: '2700.00' },
  ],
  used_lines: [],
};
const usedSaleDoc = {
  ...saleDoc, id: 2, number: 'CH-000002', total: '32000.00',
  scrap_lines: [], used_lines: [
    { model: 'NS60ZL', units: 4, price_per_unit: '8000.00', amount: '32000.00' },
  ],
};
const contraDoc = {
  ...saleDoc, id: 3, number: 'CH-000001-C', total: '-17700.00', reverses_sale_id: 1,
  corrected_by: null, motive: 'se cargó de más',
  scrap_lines: saleDoc.scrap_lines.map(line => ({
    ...line, kg: `-${line.kg}`, amount: `-${line.amount}`,
  })),
};

describe('chatarra formatting and entries', () => {
  it('formats kg with three decimals and Argentine separators, units grouped and signed money', () => {
    expect(formatKg('148.750')).toBe('148,750 kg');
    expect(formatKg('1234.500')).toBe('1.234,500 kg');
    expect(formatKg('-12.500')).toBe('−12,500 kg');
    expect(formatMoney('17700.00')).toBe('$ 17.700');
    expect(formatMoney('-4800.00')).toBe('−$ 4.800');
    expect(formatMoney('32002.53')).toBe('$ 32.002,53');
    expect(formatUnits('1181')).toBe('1.181 u');
    expect(formatUnits(4)).toBe('4 u');
    expect(formatDate('2026-12-15T10:00:00Z')).toBe('15 dic 2026');
  });

  it('parses typed kg as Argentine decimal with up to three decimals and rejects four', () => {
    expect(parseWeightInput('12,5')).toEqual({ valid: true, value: '12.500' });
    expect(parseWeightInput('1.234,500')).toEqual({ valid: true, value: '1234.500' });
    expect(parseWeightInput('12,5000')).toEqual({ valid: false, message: invalidWeightMessage });
    expect(parseWeightInput('')).toEqual({ valid: false, message: invalidWeightMessage });
    expect(parseWeightInput('0,000')).toEqual({ valid: false, message: invalidWeightMessage });
    expect(parseWeightInput('-1,000')).toEqual({ valid: false, message: invalidWeightMessage });
  });

  it('parses price and whole units exactly, rejecting zero and malformed values', () => {
    expect(parsePriceInput('1.200')).toEqual({ valid: true, value: '1200.00' });
    expect(parsePriceInput('1200,5')).toEqual({ valid: true, value: '1200.50' });
    expect(parsePriceInput('0')).toEqual({ valid: false, message: invalidPriceMessage });
    expect(parsePriceInput('12,345')).toEqual({ valid: false, message: invalidPriceMessage });
    expect(parseUnitsInput('1.200')).toEqual({ valid: true, value: 1200 });
    expect(parseUnitsInput('4')).toEqual({ valid: true, value: 4 });
    expect(parseUnitsInput('0')).toEqual({ valid: false, message: invalidUnitsMessage });
    expect(parseUnitsInput('1,5')).toEqual({ valid: false, message: invalidUnitsMessage });
  });
});

describe('sale draft validation and totals', () => {
  it('builds a canonical mixed payload with server-shaped canonical decimals', () => {
    const check = validateSaleDraft({
      buyer_id: 1,
      scrap: [{ material_id: 3, kg: '3,000', price: '900' }, { material_id: 1, kg: '12,500', price: '1.200' }],
      used: [{ model: ' ns60zl ', units: '4', price: '8.000' }],
    }, key);
    expect(check.valid).toBe(true);
    expect(check.buyerProblem).toBe('');
    expect(check.scrap.map(line => line.amountCents)).toEqual([270000n, 1500000n]);
    expect(check.used[0].amountCents).toBe(3200000n);
    expect(check.totalCents).toBe(4970000n);
    expect(check.input).toEqual({
      operation_key: key, buyer_id: 1,
      scrap_lines: [
        { material_id: 1, kg: '12.500', price_per_kg: '1200.00' },
        { material_id: 3, kg: '3.000', price_per_kg: '900.00' },
      ],
      used_lines: [{ model: 'NS60ZL', units: 4, price_per_unit: '8000.00' }],
    });
    expect(canonicalSaleInput({
      operation_key: key, buyer_id: 1,
      scrap_lines: [{ material_id: 1, kg: '12.500', price_per_kg: '1200.00' }],
    })).toEqual({
      operation_key: key, buyer_id: 1,
      scrap_lines: [{ material_id: 1, kg: '12.500', price_per_kg: '1200.00' }],
    });
    expect(canonicalSaleInput({
      operation_key: key, buyer_id: 1,
      used_lines: [{ model: ' ns60zl ', units: 4, price_per_unit: '8000.00' }],
    })).toEqual({
      operation_key: key, buyer_id: 1,
      used_lines: [{ model: 'NS60ZL', units: 4, price_per_unit: '8000.00' }],
    });
  });

  it('reports missing buyer, invalid scale, required lines and duplicates without building an input', () => {
    const missingBuyer = validateSaleDraft({ buyer_id: null, scrap: [], used: [] }, key);
    expect(missingBuyer.valid).toBe(false);
    expect(missingBuyer.buyerProblem).toBe('Comprador requerido: elegí uno del registro o creá uno en Compradores.');
    expect(missingBuyer.message).toBe('Comprador requerido: elegí uno del registro o creá uno en Compradores.');

    const badScale = validateSaleDraft({
      buyer_id: 1, used: [],
      scrap: [{ material_id: 1, kg: '12,5000', price: '1.200' }, { material_id: 1, kg: '1,000', price: '1.200' }],
    }, key);
    expect(badScale.valid).toBe(false);
    expect(badScale.scrap[0].kgProblem).toBe(invalidWeightMessage);
    expect(badScale.scrap[1].keyProblem).toBe('Dos líneas de chatarra para el mismo material.');
    expect(badScale.input).toBeNull();

    const duplicateModel = validateSaleDraft({
      buyer_id: 1, scrap: [],
      used: [{ model: 'ns60zl', units: '1', price: '100' }, { model: 'NS60ZL', units: '2', price: '100' }],
    }, key);
    expect(duplicateModel.valid).toBe(false);
    expect(duplicateModel.used[1].keyProblem).toBe('Dos líneas de usadas para el mismo modelo.');
  });

  it('builds sell-all lines from positive available balances only and leaves price editable', () => {
    const page = parseBalancesPage(balancesBody);
    expect(availableScrapLines(page)).toEqual([
      { material_id: 1, material: 'Cobre', kg: '2,500', price: '' },
      { material_id: 3, material: 'Plomo', kg: '2,000', price: '' },
    ]);
    expect(availableUsedLines(page)).toEqual([{ model: 'NS60ZL', units: '2', price: '' }]);
    const negative: UsedBalance = { model: 'X', delivered: '0', factory_returns: '0',
      loans_returned: '0', loans_given: '1', sold: '0', available: '-1' };
    expect(availableUsedLines({ ...page, used: [negative] })).toEqual([]);
    const zero: ScrapBalance = { material_id: 2, material: 'Aluminio', delivered: '0.000',
      sold: '0.000', available: '0.000' };
    expect(availableScrapLines({ ...page, scrap: [zero] })).toEqual([]);
  });

  it('validates correction motive and buyer drafts, trimming and keeping contact optional', () => {
    expect(validateCorrectionMotive('   ')).toEqual({ valid: false, message: motiveRequiredMessage });
    expect(validateCorrectionMotive('  se cargó de más  ')).toEqual({ valid: true, value: 'se cargó de más' });
    expect(canonicalCorrectionInput({ operation_key: key, motive: '  x  ' }))
      .toEqual({ operation_key: key, motive: 'x' });
    expect(validateBuyerDraft({ name: '   ', contact: '' }).valid).toBe(false);
    expect(validateBuyerDraft({ name: 'Recicladora del Sur' }))
      .toEqual({ valid: true, value: { name: 'Recicladora del Sur', contact: '' } });
    expect(canonicalBuyerDraft({ name: '  Recicladora del Sur ', contact: '  Marta  ' }))
      .toEqual({ name: 'Recicladora del Sur', contact: 'Marta' });
    const longName = validateBuyerDraft({ name: 'x'.repeat(121), contact: '' });
    expect(longName.valid).toBe(false);
    if (!longName.valid) expect(longName.message).toContain('120');
    const longContact = validateBuyerDraft({ name: 'x'.repeat(16), contact: 'c'.repeat(201) });
    expect(longContact.valid).toBe(false);
    if (!longContact.valid) expect(longContact.message).toContain('200');
  });
});

describe('strict API decoders and error envelope', () => {
  it('decodes balances, ingresos, sales, sale document and buyers strictly', () => {
    const balances = parseBalancesPage(balancesBody);
    expect(balances.scrap).toHaveLength(4);
    expect(balances.used[0].model).toBe('NS60ZL');
    expect(balances.total_used).toBe(1);
    expect(parseIngresosPage(ingresosBody).ingresos[0].scrap[0].kg).toBe('12.500');
    expect(parseSalesPage(JSON.stringify({ page: 1, page_size: 25, total_sales: 1, sales: [saleSummary] }))
      .sales[0].number).toBe('CH-000001');
    expect(parseSaleDocument(JSON.stringify(saleDoc)).scrap_lines[0].amount).toBe('15000.00');
    expect(parseSaleDocument(JSON.stringify(usedSaleDoc)).used_lines[0].units).toBe(4);
    expect(parseSaleDocument(JSON.stringify(contraDoc)).motive).toBe('se cargó de más');
    expect(parseBuyerRecord('{"id":1,"name":"Recicladora del Sur","contact":""}'))
      .toEqual({ id: 1, name: 'Recicladora del Sur', contact: '' });
    expect(parseBuyersPage(JSON.stringify({ buyers: [
      { id: 1, name: 'Recicladora del Sur', contact: 'Marta' },
    ], page: 1, page_size: 10, total_buyers: 1 })).buyers[0].id).toBe(1);
  });

  it('rejects malformed, duplicate-key or off-contract answers', () => {
    expect(() => parseBalancesPage('{"scrap":[],"used":[],"page":1,"page_size":25,"total_used":1}'))
      .toThrow();
    expect(() => parseSaleDocument(JSON.stringify({ ...saleDoc, total: '17700' }))).toThrow();
    expect(() => parseSaleDocument(JSON.stringify({ ...saleDoc, extra: true }))).toThrow();
    expect(() => parseSaleDocument('{"id":1,"id":1}')).toThrow();
    expect(() => parseBuyerRecord('{"id":0,"name":"X","contact":""}')).toThrow();
    expect(() => parseBuyersPage('{"buyers":[],"page":1,"page_size":7,"total_buyers":0}')).toThrow();
  });

  it('maps error envelopes including the oversell key', () => {
    expect(parseChatarraError('{"error":"invalid_request"}', 400).code).toBe('invalid_request');
    expect(parseChatarraError('{"error":"insufficient_stock","material_id":1}', 409))
      .toEqual({ code: 'insufficient_stock', materialId: 1, model: null });
    expect(parseChatarraError('{"error":"insufficient_stock","model":"NS60ZL"}', 409))
      .toEqual({ code: 'insufficient_stock', materialId: null, model: 'NS60ZL' });
    expect(parseChatarraError('{"error":"already_corrected"}', 409).code).toBe('already_corrected');
    expect(parseChatarraError('{"error":"retry_conflict"}', 409).code).toBe('retry_conflict');
    expect(() => parseChatarraError('{"error":"conflict"}', 400)).toThrow();
    expect(chatarraErrorMessages.insufficient_stock).toMatch(/saldo/i);
  });
});

describe('movements, search and paging', () => {
  const saleDetail = new Map([[1, parseSaleDocument(JSON.stringify(saleDoc))],
    [2, parseSaleDocument(JSON.stringify(usedSaleDoc))],
    [3, parseSaleDocument(JSON.stringify(contraDoc))]]);
  const sales = parseSalesPage(JSON.stringify({
    page: 1, page_size: 25, total_sales: 3,
    sales: [
      { ...saleSummary, id: 3, number: 'CH-000001-C', total: '-17700.00', reverses_sale_id: 1, corrected_by: null },
      { ...saleSummary, id: 1, corrected_by: 3 },
      { ...saleSummary, id: 2, number: 'CH-000002', total: '32000.00', buyer_name: 'Metales del Sur' },
    ],
  }));
  const ingresos = parseIngresosPage(ingresosBody);

  it('merges ingresos, sales and counterdocuments newest first with their real lines', () => {
    const movements: readonly ChatarraMovement[] = ingestMovements(ingresos.ingresos, sales.sales, saleDetail);
    expect(movements.map(entry => entry.key)).toEqual(['ingreso-128', 'sale-1', 'sale-2', 'sale-3']);
    const scrap = filterMovementsForTab(movements, 'scrap', '');
    expect(scrap.map(entry => entry.key)).toEqual(['ingreso-128', 'sale-1', 'sale-3']);
    const used = filterMovementsForTab(movements, 'used', '');
    expect(used.map(entry => entry.key)).toEqual(['ingreso-128', 'sale-2']);
    expect(filterMovementsForTab(movements, 'scrap', 'recicladora').map(entry => entry.key))
      .toEqual(['sale-1', 'sale-3']);
    expect(filterMovementsForTab(movements, 'used', 'ns60zl').map(entry => entry.key))
      .toEqual(['ingreso-128', 'sale-2']);
    expect(pageMovements(movements, 1, 2)).toMatchObject({ total: 4, first: 1, last: 2, page: 1, pages: 2 });
    expect(pageMovements(movements, 2, 2).items.map(entry => entry.key)).toEqual(['sale-2', 'sale-3']);
  });

  it('names the paper route and file name of a sale and its counterdocument', () => {
    expect(chatarraPaperPath(1)).toBe('/api/chatarra/sales/1/paper');
    expect(chatarraPaperPath(5)).toBe('/api/chatarra/sales/5/paper');
    expect(() => chatarraPaperPath(0)).toThrow();
    expect(chatarraPaperFileName('CH-000001')).toBe('venta-chatarra-CH-000001.pdf');
    expect(chatarraPaperFileName('CH-000001-C')).toBe('venta-chatarra-CH-000001-C.pdf');
    expect(() => chatarraPaperFileName('CH-1')).toThrow();
  });

  it('describes the negative counterdocument and the stock it restores', () => {
    const document = parseSaleDocument(JSON.stringify(contraDoc));
    expect(restoreSummary(document)).toBe('Restaura 12,500 kg de Cobre y 3,000 kg de Plomo al saldo del almacén.');
    expect(restoreSummary(parseSaleDocument(JSON.stringify(usedSaleDoc))))
      .toBe('Restaura 4 unidades NS60ZL al saldo real de usadas.');
  });
});
