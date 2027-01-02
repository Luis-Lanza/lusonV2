import type { Page } from '@playwright/test';
import {
  arrangeBatterySale, arrangeMaterialPurchase, branchB, branchBSession, branchCashPanel,
  branchHistory, centsOf, closingDocument, closeEverything, countMaterials, countStock,
  decideClosing, ensureCommission, expect, expenseMotive, freeBranch, knownBranchId, moneyText,
  openBranchDecision, openClosing, proposeClosing, recordContribution, recordExpense,
  saveCashDraft, signedMoneyText, statusTag, summaryValue, test, typedMoney, uniqueText,
  warehouseRole, wire,
  type ClosingCountLine, type ClosingDocument, type ClosingMaterialLine,
} from './harness';

/**
 * S7 · la rendición de la sucursal muestra datos reales de dinero y de stock, no ceros ni placeholders.
 *
 * La prueba arma hechos de verdad por el contrato: una venta en efectivo, un aporte y un gasto del
 * cajón, una compra de una usada y chatarra del período, un conteo de stock con una diferencia
 * deliberada, el conteo de materiales, el borrador del cajón y del sobre de compras y la propuesta
 * del Almacén. Después lee la verdad del servidor —el documento de la rendición y la fila de la
 * bandeja de la sucursal— y contrasta contra esos números cada cifra de dinero y de stock que la
 * pantalla `#/rendicion` pinta para esa rendición. Si la pantalla mostrara ceros o números
 * inventados, cada comparación exacta contra el texto formateado por la UI falla.
 */

freeBranch();

test.use({ storageState: branchBSession });

// ---------------------------------------------------------------------------------
// Formato de materiales, el mismo que la pantalla escribe (S8, S13)
// ---------------------------------------------------------------------------------

/** Los milésimos exactos de una cantidad canónica de la planilla: `2` unidades o `12.500` kg. */
function materialMilli(text: string): bigint {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d{3}))?$/.exec(text);
  if (match === null) throw new Error(`cantidad de material fuera de su forma: ${text}`);
  const milli = BigInt(match[2]) * 1000n + BigInt((match[3] ?? '').padEnd(3, '0'));
  return match[1] === '-' ? -milli : milli;
}

/** La cantidad como la pantalla la escribe: `12,500` kilogramos y `2` unidades. */
function materialQuantityText(unit: 'unit' | 'kg', milli: bigint): string {
  const magnitude = milli < 0n ? -milli : milli;
  if (unit === 'unit') return String(magnitude / 1000n);
  return `${magnitude / 1000n},${String(magnitude % 1000n).padStart(3, '0')}`;
}

/** El texto canónico de kilogramos para el cuerpo de la API: `14.000`. */
function kilogramWire(milli: bigint): string {
  if (milli < 0n) throw new Error('una cantidad contada no puede ser negativa');
  return `${milli / 1000n}.${String(milli % 1000n).padStart(3, '0')}`;
}

/** La celda de una cantidad contada o comprada: `12` o `12,400 kg`. */
function materialCell(unit: 'unit' | 'kg', text: string): string {
  if (unit === 'kg') return `${materialQuantityText('kg', materialMilli(text))} kg`;
  return materialQuantityText('unit', materialMilli(text));
}

/** La celda de la diferencia de una línea: `+2`, `−1,500` o un guion cuando no hay diferencia. */
function materialSignedCell(unit: 'unit' | 'kg', milli: bigint): string {
  if (milli === 0n) return '—';
  const magnitude = milli < 0n ? -milli : milli;
  return `${milli < 0n ? '−' : '+'}${materialQuantityText(unit, magnitude)}`;
}

/** La diferencia con su unidad, como la cabeza de la cuenta de materiales la nombra. */
function materialDifferenceText(unit: 'unit' | 'kg', milli: bigint): string {
  if (milli === 0n) return materialSignedCell(unit, milli);
  const magnitude = milli < 0n ? -milli : milli;
  const quantity = materialQuantityText(unit, magnitude);
  const unitText = unit === 'kg' ? 'kg' : magnitude === 1000n ? 'unidad' : 'unidades';
  return `${milli < 0n ? '−' : '+'} ${quantity} ${unitText}`;
}

/** El nombre de una línea del conteo por su identidad de batería o de producto. */
function countLineLabel(line: ClosingCountLine): string {
  if (line.brand !== undefined) {
    return `${line.brand} ${line.model ?? ''} ${line.polarity ?? ''} · ${line.capacity_ah ?? ''} Ah`;
  }
  return `${line.name ?? ''} · ${line.detail ?? ''}`;
}

/** El nombre de una diferencia de dinero, como la pantalla la firma. */
function differenceName(cents: number): string {
  if (cents < 0) return 'Faltante';
  if (cents > 0) return 'Sobrante';
  return 'Sin diferencia';
}

/** El monto sin moneda, para el detalle de los saldos: `96.000,00`. */
function plainMoney(cents: number): string {
  return cents < 0 ? `− ${typedMoney(-cents)}` : typedMoney(cents);
}

interface MaterialGroupView {
  readonly label: string;
  readonly unit: 'unit' | 'kg';
  readonly lines: readonly ClosingMaterialLine[];
  readonly differing: number;
  readonly expectedMilli: bigint;
  readonly countedMilli: bigint | null;
  readonly differenceMilli: bigint;
}

function materialGroupView(label: string, unit: 'unit' | 'kg',
  lines: readonly ClosingMaterialLine[]): MaterialGroupView {
  let expectedMilli = 0n;
  let differenceMilli = 0n;
  let differing = 0;
  let allCounted = true;
  let countedMilli = 0n;
  for (const line of lines) {
    const expected = materialMilli(line.expected_quantity);
    expectedMilli += expected;
    if (line.counted_quantity === null) {
      allCounted = false;
      continue;
    }
    const counted = materialMilli(line.counted_quantity);
    countedMilli += counted;
    const difference = counted - expected;
    if (difference !== 0n) differing += 1;
    differenceMilli += difference;
  }
  return {
    label, unit, lines, differing, expectedMilli,
    countedMilli: allCounted ? countedMilli : null,
    differenceMilli,
  };
}

/** La cabeza de la cuenta `Materiales` de la tira de saldos, derivada de la planilla del servidor. */
function materialBalanceOf(document: ClosingDocument): { value: string; detail: string } {
  const usedLines = document.material_lines.filter(line => line.kind === 'used');
  const scrapLines = document.material_lines.filter(line => line.kind === 'scrap');
  const groups = [
    materialGroupView('Baterías usadas', 'unit', usedLines),
    materialGroupView('Chatarra', 'kg', scrapLines),
  ].filter(group => group.lines.length > 0);
  const total = document.material_lines.length;
  const counted = document.material_lines.filter(line => line.counted_quantity !== null).length;
  if (groups.length === 0) {
    return { value: 'Sin materiales', detail: 'El período no compró materiales' };
  }
  const countedText = `${counted} de ${total} ${total === 1 ? 'línea contada' : 'líneas contadas'}`;
  const differing = groups.filter(group => group.differing > 0);
  if (differing.length === 0) return { value: 'Sin diferencia', detail: countedText };
  if (differing.length === 1) {
    const [group] = differing;
    const value = group.differenceMilli === 0n
      ? `${group.differing} ${group.differing === 1 ? 'línea' : 'líneas'} con diferencia`
      : materialDifferenceText(group.unit, group.differenceMilli);
    return { value, detail: `${group.label} · ${group.differing} de ${group.lines.length} con diferencia` };
  }
  return {
    value: `${differing.length} cuentas con diferencia`,
    detail: differing.map(group =>
      `${group.label.toLowerCase()} ${materialDifferenceText(group.unit, group.differenceMilli)}`).join(' · '),
  };
}

/** La fila de la bandeja que la prueba eligió, o la excepción que nombra su ausencia. */
function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(message);
  return value;
}

test('la rendición de la sucursal muestra el dinero y el stock reales que publica el servidor',
  async ({ page, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);

    // El arreglo base: una tasa configurada, la sucursal libre y un cierre previo que deja un fondo
    // de compras y un cajón heredados conocidos para el período que esta prueba va a describir. Así
    // el sobre de compras de la rendición tiene un saldo heredado real que no depende del pasado de
    // la base compartida.
    const configuredRate = await ensureCommission(warehouse, knownBranchId);
    await closeEverything(warehouse, branch, knownBranchId);

    const baselineOpened = await openClosing(warehouse, knownBranchId);
    const baselineExpected = Math.max(centsOf(baselineOpened.expected_cash), 0);
    const baselineCounted = baselineExpected + 50_000;
    await saveCashDraft(warehouse, baselineOpened.id, {
      counted_cash: wire(baselineCounted),
      contributed_cash: '0.00',
      closing_cash: wire(baselineCounted),
      observation: uniqueText('Base del cierre previo'),
      purchase_fund_counted: '200000.00',
      purchase_fund_cash: '200000.00',
    });
    const baselineProposed = await proposeClosing(warehouse, baselineOpened.id);
    const baselineClosed = await decideClosing(branch, baselineProposed.id, { decision: 'accepted' });
    expect(baselineClosed.status).toBe('closed');
    expect(baselineClosed.purchase_fund?.cash).toBe('200000.00');

    // Los hechos del período que la pantalla va a mostrar: una venta en efectivo (base de la
    // comisión y del efectivo), un aporte y un gasto del cajón, y una compra de una usada y de
    // chatarra por kilo pagada con el fondo de compras.
    const sale = await arrangeBatterySale({ branch, warehouse }, `R9${Date.now().toString(36)}`);
    expect(sale.saleId).toBeGreaterThan(0);
    const motive = await expenseMotive(branch);
    const contributionNote = uniqueText('Cambio para el cajón real');
    const expenseNote = uniqueText('Flete del período real');
    await recordContribution(branch, '137.25', contributionNote);
    const expense = await recordExpense(branch, motive.id, '45.50', expenseNote);
    const purchase = await arrangeMaterialPurchase(warehouse, branch, knownBranchId, {
      usedUnits: 1, usedUnitPrice: '25000.00',
      materialId: 1, scrapKg: '12.500', scrapPricePerKg: '8000.00',
    });

    // El Almacén abre la rendición: el conteo de stock nace alineado con el sistema y la planilla de
    // materiales publica lo comprado en el período.
    const opened = await openClosing(warehouse, knownBranchId);

    // El conteo de stock: una variante con existencia suficiente se cuenta una unidad menos que lo
    // esperado, una diferencia deliberada que el panel «Qué cambia si aceptás» tiene que publicar.
    const preferred = opened.count_lines.find(line => line.expected_quantity >= 2
      && line.counted_quantity === line.expected_quantity);
    const chosen = preferred ?? required(opened.count_lines.find(line =>
      line.counted_quantity === line.expected_quantity), 'la planilla de stock está vacía');
    const stockCounted = preferred === undefined
      ? chosen.expected_quantity + 1 : chosen.expected_quantity - 1;
    expect(stockCounted).not.toBe(chosen.expected_quantity);
    const afterCount = await countStock(warehouse, opened.id,
      [{ variant_id: chosen.variant_id, counted_quantity: stockCounted }]);
    const countedStockLine = required(afterCount.count_lines.find(line =>
      line.variant_id === chosen.variant_id), 'el conteo perdió la variante elegida');
    expect(countedStockLine.counted_quantity).toBe(stockCounted);

    // El conteo de materiales: la usada comprada se cuenta una unidad más y la chatarra 1,500 kg más
    // que lo comprado, para que las dos unidades tengan datos reales y una diferencia no nula.
    const usedSheet = required(opened.material_lines.find(line =>
      line.kind === 'used' && line.model === purchase.model),
    `la planilla de materiales no publicó la usada ${purchase.model}`);
    const scrapSheet = required(opened.material_lines.find(line =>
      line.kind === 'scrap' && line.material_id === purchase.materialId),
    `la planilla de materiales no publicó la chatarra ${purchase.materialName}`);
    expect(usedSheet.expected_quantity).toBe(String(purchase.usedUnits));
    expect(scrapSheet.expected_quantity).toBe(purchase.scrapKg);
    const usedCounted = Number(usedSheet.expected_quantity) + 1;
    const scrapCountedMilli = materialMilli(scrapSheet.expected_quantity) + 1500n;
    const afterMaterials = await countMaterials(warehouse, opened.id, [
      { kind: 'used', model: purchase.model, counted_quantity: String(usedCounted) },
      { kind: 'scrap', material_id: purchase.materialId, counted_quantity: kilogramWire(scrapCountedMilli) },
    ]);
    const countedUsed = required(afterMaterials.material_lines.find(line =>
      line.kind === 'used' && line.model === purchase.model), 'el conteo perdió la usada');
    const countedScrap = required(afterMaterials.material_lines.find(line =>
      line.kind === 'scrap' && line.material_id === purchase.materialId), 'el conteo perdió la chatarra');
    expect(countedUsed.counted_quantity).toBe(String(usedCounted));
    expect(countedScrap.counted_quantity).toBe(kilogramWire(scrapCountedMilli));

    // El borrador del cajón y del sobre de compras, con diferencias reales en los dos: el cajón se
    // cuenta 123,45 menos que lo esperado y deja 5.000,00 menos en la sucursal; el sobre se cuenta
    // 250,00 más que lo esperado y deja 74.250,00 para el período siguiente.
    const expectedCash = centsOf(afterMaterials.expected_cash);
    const cashCounted = expectedCash - 12_345;
    const cashLeft = cashCounted - 500_000;
    expect(cashCounted).toBeGreaterThan(0);
    expect(cashLeft).toBeGreaterThan(0);
    const fundBefore = required(afterMaterials.purchase_fund, 'la rendición no publicó el sobre de compras');
    const fundExpected = centsOf(fundBefore.expected);
    const fundCounted = fundExpected + 25_000;
    const fundLeft = fundCounted - 10_000;
    expect(fundCounted).toBeGreaterThan(0);
    expect(fundLeft).toBeGreaterThan(0);
    const observation = uniqueText('Rendición con dinero y stock reales');
    await saveCashDraft(warehouse, opened.id, {
      counted_cash: wire(cashCounted),
      contributed_cash: '0.00',
      closing_cash: wire(cashLeft),
      observation,
      purchase_fund_counted: wire(fundCounted),
      purchase_fund_cash: wire(fundLeft),
    });
    const proposed = await proposeClosing(warehouse, opened.id);
    expect(proposed.status).toBe('proposed');

    // La verdad del servidor: el documento de la rendición y la fila de la bandeja de la sucursal,
    // leídos por las mismas dos rutas que la pantalla usa. Todos los números esperados salen de acá.
    const document = await closingDocument(warehouse, proposed.id);
    const history = await branchHistory(branch, knownBranchId, { page: 1, pageSize: 25 });
    const historyRow = required(history.closings.find(row => row.id === document.id),
      `la bandeja de la sucursal no publicó la rendición #${document.id}`);
    expect(historyRow.status).toBe('proposed');
    expect(historyRow.branch_location_id).toBe(knownBranchId);
    expect(historyRow.branch_name).toBe(document.branch_name);
    expect(historyRow.period_start).toBe(document.period_start);
    expect(historyRow.cut_at).toBe(document.cut_at);
    expect(historyRow.pending_correction).toBe(false);

    const opening = centsOf(document.opening_cash);
    const cashSales = centsOf(document.cash_sales);
    const cashExpenses = centsOf(document.cash_expenses);
    const cashEffective = centsOf(document.cash_effective);
    const expected = centsOf(document.expected_cash);
    const counted = centsOf(required(document.counted_cash, 'el documento no tiene caja contada'));
    const cashDifference = centsOf(required(document.cash_difference, 'el documento no tiene diferencia de caja'));
    const salesTotal = centsOf(document.sales_total);
    const commission = centsOf(document.commission_amount);
    const rate = required(document.commission_rate_percent, 'la propuesta no congeló la tasa de comisión');
    const transfer = centsOf(document.transfer_total);
    const cheque = centsOf(document.cheque_total);
    const closingCash = centsOf(required(document.closing_cash, 'el documento no tiene fondo en la caja'));

    // Las identidades del servidor y los hechos que esta corrida armó: todos los términos son reales
    // y no nulos, y la diferencia no es un cero disfrazado.
    expect(rate).toBe(configuredRate);
    expect(centsOf(rate)).toBeGreaterThan(0);
    expect(cashSales).toBe(centsOf('96000.00'));
    expect(cashExpenses).toBe(centsOf('45.50'));
    expect(cashEffective).toBe(centsOf('137.25') - centsOf('45.50'));
    expect(opening + cashSales + cashEffective).toBe(expected);
    expect(expected).toBeGreaterThan(0);
    expect(counted).toBe(cashCounted);
    expect(cashDifference).toBe(counted - expected);
    expect(cashDifference).not.toBe(0);
    expect(salesTotal).toBe(centsOf('96000.00'));
    expect(commission).toBe(Math.floor((salesTotal * centsOf(rate) + 5000) / 10000));
    expect(commission).toBeGreaterThan(0);
    expect(closingCash).toBe(cashLeft);
    expect(document.expenses.map(entry => entry.id)).toContain(expense.id);

    const fund = required(document.purchase_fund, 'el documento no tiene sobre de compras');
    const fundOpening = centsOf(fund.opening);
    const fundPurchases = centsOf(fund.purchases_cash);
    const fundExpectedServer = centsOf(fund.expected);
    const fundCountedServer = centsOf(required(fund.counted, 'el sobre no tiene fondo contado'));
    const fundDifference = centsOf(required(fund.difference, 'el sobre no tiene diferencia'));
    const fundCash = centsOf(required(fund.cash, 'el sobre no tiene lo que queda'));
    expect(fundOpening).toBe(centsOf('200000.00'));
    expect(fundPurchases).toBe(centsOf(purchase.total));
    // Este período no tiene aportes ni correcciones del fondo: el esperado del servidor es el saldo
    // heredado menos la compra; bajo S9 el esperado incluye el efecto firmado de esos movimientos.
    expect(fundExpectedServer).toBe(fundOpening - fundPurchases);
    expect(fundExpectedServer).toBeGreaterThan(0);
    expect(fundCountedServer).toBe(fundCounted);
    expect(fundDifference).toBe(fundCountedServer - fundExpectedServer);
    expect(fundDifference).not.toBe(0);
    expect(fundCash).toBe(fundLeft);
    expect(fundCash).toBeGreaterThan(0);

    const countedSheet = required(document.count_lines.find(line =>
      line.variant_id === chosen.variant_id), 'el documento perdió la variante contada');
    expect(countedSheet.expected_quantity).toBe(chosen.expected_quantity);
    expect(countedSheet.counted_quantity).toBe(stockCounted);
    expect(document.count_lines.filter(line =>
      line.counted_quantity !== null && line.counted_quantity !== line.expected_quantity)
      .map(line => line.variant_id)).toEqual([chosen.variant_id]);

    const usedDocument = required(document.material_lines.find(line =>
      line.kind === 'used' && line.model === purchase.model), 'el documento perdió la usada');
    const scrapDocument = required(document.material_lines.find(line =>
      line.kind === 'scrap' && line.material_id === purchase.materialId), 'el documento perdió la chatarra');
    expect(usedDocument.counted_quantity).toBe(String(usedCounted));
    expect(usedDocument.difference).toBe('1');
    expect(scrapDocument.counted_quantity).toBe(kilogramWire(scrapCountedMilli));
    expect(scrapDocument.difference).toBe('1.500');

    // La pantalla real de la sucursal: la fila que la bandeja del servidor publica se elige en la
    // bandeja y su documento se abre en el panel lateral.
    await openBranchDecision(page, document.id);
    const trayRow = page.locator(`tr[data-closing-id="${document.id}"]`);
    await expect(trayRow).toBeVisible();
    await expect(trayRow).toContainText(statusTagLabel(historyRow.status));
    await expect(statusTag(page, statusTagLabel(historyRow.status))).toBeVisible();

    // Los tres saldos de la tira: la caja, el sobre y los materiales, cada uno con su valor y su
    // detalle derivados del documento.
    const balances = page.locator('fieldset.closing-balances button.closing-balance');
    await expect(balances).toHaveCount(3);
    const materialBalance = materialBalanceOf(document);
    await expect(balances.nth(0).locator('small')).toHaveText('Caja operativa');
    await expect(balances.nth(0).locator('strong')).toHaveText(signedMoneyText(cashDifference));
    await expect(balances.nth(0).locator('em'))
      .toHaveText(`contada ${plainMoney(counted)} · esperada ${plainMoney(expected)}`);
    await expect(balances.nth(1).locator('small')).toHaveText('Fondo de compras');
    await expect(balances.nth(1).locator('strong')).toHaveText(signedMoneyText(fundDifference));
    await expect(balances.nth(1).locator('em'))
      .toHaveText(`contado ${plainMoney(fundCountedServer)} · esperado ${plainMoney(fundExpectedServer)}`);
    await expect(balances.nth(2).locator('small')).toHaveText('Materiales');
    await expect(balances.nth(2).locator('strong')).toHaveText(materialBalance.value);
    await expect(balances.nth(2).locator('em')).toHaveText(materialBalance.detail);

    // «Qué cambia si aceptás»: todas las líneas contadas del servidor, y la fila de la variante que
    // esta corrida contó distinta publica el sistema, lo contado y lo que queda, con su diferencia.
    const changes = page.locator('section[aria-labelledby="closing-decision-changes"]');
    await expect(changes).toBeVisible();
    const countedLines = document.count_lines.filter(line => line.counted_quantity !== null);
    await expect(changes.locator('tbody tr')).toHaveCount(countedLines.length);
    const differingLines = countedLines.filter(line => line.counted_quantity !== line.expected_quantity);
    expect(differingLines.map(line => line.variant_id)).toContain(chosen.variant_id);
    expect(differingLines.length).toBe(1);
    const changesTag = `${differingLines.length} `
      + `${differingLines.length === 1 ? 'diferencia' : 'diferencias'} de stock`;
    await expect(changes.locator('.closing-panel-head .closing-tag')).toHaveText(changesTag);
    for (const line of differingLines) {
      const row = changes.locator(`tr[data-variant-id="${line.variant_id}"]`);
      await expect(row).toBeVisible();
      await expect(row.locator('td').nth(0)).toHaveText(countLineLabel(line));
      await expect(row.locator('td').nth(1)).toHaveText(String(line.expected_quantity));
      await expect(row.locator('td').nth(2)).toHaveText(String(line.counted_quantity));
      await expect(row.locator('td').nth(3)).toHaveText(String(line.counted_quantity));
      await expect(row.locator('td').nth(3)).toHaveClass(/neg|pos/);
      expect(required(line.counted_quantity, 'la línea contada no tiene cantidad')
        - line.expected_quantity).not.toBe(0);
    }

    // «Caja y pago»: cada cifra de dinero que la pantalla muestra es la del documento, con el
    // formato de la UI; las clave son distintas de cero y de un texto `0,00`.
    const cashPanel = branchCashPanel(page);
    await expect(summaryValue(cashPanel, /^Fondo heredado$/)).toHaveText(moneyText(opening));
    await expect(summaryValue(cashPanel, /^Ventas en efectivo$/)).toHaveText(moneyText(cashSales));
    await expect(summaryValue(cashPanel, /^Gastos cargados$/))
      .toHaveText(`− ${moneyText(cashExpenses)}`);
    await expect(summaryValue(cashPanel, /^Caja esperada$/)).toHaveText(moneyText(expected));
    await expect(summaryValue(cashPanel, /^Caja contada$/)).toHaveText(moneyText(counted));
    const differenceValue = summaryValue(cashPanel, /^Diferencia$/);
    await expect(differenceValue.locator('span').first()).toHaveText(signedMoneyText(cashDifference));
    await expect(differenceValue.locator('.closing-difference-name'))
      .toHaveText(differenceName(cashDifference));
    await expect(summaryValue(cashPanel, /^Ventas sobre precio de venta$/)).toHaveText(moneyText(salesTotal));
    const commissionTerm = cashPanel.locator('dl.closing-summary dt')
      .filter({ hasText: /^Comisión del período/ });
    await expect(commissionTerm).toContainText(`${rate.replace('.', ',')} %`);
    await expect(summaryValue(cashPanel, /^Comisión del período/)).toHaveText(moneyText(commission));
    await expect(summaryValue(cashPanel, /^Fondo que queda en la caja$/)).toHaveText(moneyText(closingCash));

    // Los términos clave no son el cero que un placeholder pintaría.
    for (const figure of [cashSales, cashExpenses, cashEffective, expected, counted, cashDifference,
      salesTotal, commission, closingCash]) {
      expect(figure).not.toBe(0);
    }
    await expect(summaryValue(cashPanel, /^Ventas en efectivo$/)).not.toHaveText(moneyText(0));
    await expect(summaryValue(cashPanel, /^Caja esperada$/)).not.toHaveText(moneyText(0));
    await expect(summaryValue(cashPanel, /^Caja contada$/)).not.toHaveText(moneyText(0));
    await expect(differenceValue.locator('span').first()).not.toHaveText(moneyText(0));
    await expect(summaryValue(cashPanel, /^Ventas sobre precio de venta$/)).not.toHaveText(moneyText(0));
    await expect(summaryValue(cashPanel, /^Comisión del período/)).not.toHaveText(moneyText(0));

    // El gasto del período es una fila real del libro, con su motivo, su nota y su monto.
    const expenses = cashPanel.getByRole('group', { name: 'Gastos del período' });
    await expect(expenses.locator('li')).toHaveCount(document.expenses.length);
    const expenseRow = expenses.locator(`li[data-expense-id="${expense.id}"]`);
    await expect(expenseRow).toContainText(motive.label);
    await expect(expenseRow).toContainText(expenseNote);
    await expect(expenseRow).toContainText(`− ${moneyText(centsOf(expense.amount))}`);

    // La colecta electrónica se informa aparte con los montos del documento.
    await expect(summaryValue(cashPanel, /^Tarjeta$/)).toHaveCount(0);
    await expect(summaryValue(cashPanel, /^Transferencia$/)).toHaveText(moneyText(transfer));
    await expect(summaryValue(cashPanel, /^Cheque$/)).toHaveText(moneyText(cheque));

    // La solapa de chatarra: el sobre de compras y los materiales rendidos.
    await page.getByRole('tab', { name: /^Chatarra/ }).click();
    await expect(page.locator('#closing-decision-panel-chatarra')).toBeVisible();

    const envelope = page.locator('section[aria-labelledby="closing-decision-envelope"]');
    await expect(envelope).toBeVisible();
    await expect(summaryValue(envelope, /^Saldo heredado$/)).toHaveText(moneyText(fundOpening));
    await expect(summaryValue(envelope, /^Compras del período$/))
      .toHaveText(signedMoneyText(-fundPurchases));
    await expect(summaryValue(envelope, /^Fondo esperado$/)).toHaveText(moneyText(fundExpectedServer));
    await expect(summaryValue(envelope, /^Fondo contado$/)).toHaveText(moneyText(fundCountedServer));
    const fundDifferenceValue = summaryValue(envelope, /^Diferencia$/);
    await expect(fundDifferenceValue.locator('span').first()).toHaveText(signedMoneyText(fundDifference));
    await expect(fundDifferenceValue.locator('.closing-difference-name'))
      .toHaveText(differenceName(fundDifference));
    await expect(summaryValue(envelope, /^Tu fondo de compras arranca con$/)).toHaveText(moneyText(fundCash));
    for (const figure of [fundOpening, fundPurchases, fundExpectedServer, fundCountedServer,
      fundDifference, fundCash]) {
      expect(figure).not.toBe(0);
    }
    await expect(summaryValue(envelope, /^Fondo esperado$/)).not.toHaveText(moneyText(0));
    await expect(summaryValue(envelope, /^Fondo contado$/)).not.toHaveText(moneyText(0));
    await expect(summaryValue(envelope, /^Tu fondo de compras arranca con$/)).not.toHaveText(moneyText(0));

    // «Materiales rendidos»: cada línea que el servidor publica —usadas y chatarra— con lo comprado,
    // lo contado y su diferencia en la unidad de su tipo, más los totales que se lleva el Almacén.
    const materials = page.locator('section[aria-labelledby="closing-decision-materials"]');
    await expect(materials).toBeVisible();
    await expect(materials.getByRole('heading', { name: 'Materiales rendidos' })).toBeVisible();
    for (const line of document.material_lines) {
      const key = line.kind === 'used' ? `used:${line.model ?? ''}` : `scrap:${line.material_id ?? 0}`;
      const row = materials.locator(`tr[data-material-key="${key}"]`);
      await expect(row).toBeVisible();
      const countedQuantity = required(line.counted_quantity, `la línea ${key} no fue contada`);
      const difference = materialMilli(required(line.difference, `la línea ${key} no tiene diferencia`));
      expect(difference).not.toBe(0n);
      await expect(row.locator('td').nth(0))
        .toHaveText(line.kind === 'used' ? line.model ?? '' : line.material ?? '');
      await expect(row.locator('td').nth(1)).toHaveText(materialCell(line.unit, line.expected_quantity));
      await expect(row.locator('td').nth(2)).toHaveText(materialCell(line.unit, countedQuantity));
      await expect(row.locator('td').nth(3)).toHaveText(materialSignedCell(line.unit, difference));
      await expect(row.locator('td').nth(3)).toHaveClass(/neg|pos/);
    }
    const differingMaterials = document.material_lines.filter(line =>
      line.difference !== null && materialMilli(line.difference) !== 0n).length;
    await expect(materials.locator('.closing-panel-head .closing-tag')).toHaveText(
      differingMaterials === 0 ? 'Sin diferencia'
        : `${differingMaterials} ${differingMaterials === 1 ? 'diferencia' : 'diferencias'}`);

    const usedGroup = materialGroupView('Baterías usadas', 'unit',
      document.material_lines.filter(line => line.kind === 'used'));
    const scrapGroup = materialGroupView('Chatarra', 'kg',
      document.material_lines.filter(line => line.kind === 'scrap'));
    const usedTotal = required(usedGroup.countedMilli, 'las usadas no están todas contadas');
    const scrapTotal = required(scrapGroup.countedMilli, 'la chatarra no está toda contada');
    expect(usedTotal).toBeGreaterThan(0n);
    expect(scrapTotal).toBeGreaterThan(0n);
    await expect(summaryValue(materials, /^Usadas que se lleva el Almacén$/))
      .toHaveText(materialQuantityText('unit', usedTotal));
    await expect(summaryValue(materials, /^Chatarra que se lleva el Almacén$/))
      .toHaveText(`${materialQuantityText('kg', scrapTotal)} kg`);
    await expect(summaryValue(materials, /^Usadas que se lleva el Almacén$/)).not.toHaveText('0');
    await expect(summaryValue(materials, /^Chatarra que se lleva el Almacén$/)).not.toHaveText('0,000 kg');

    // La decisión: la propuesta viva ofrece aceptar o rechazar, con sus cifras ya publicadas; la
    // prueba no decide acá y la rendición sigue esperando la respuesta de la sucursal.
    const answer = page.locator('section[aria-labelledby="closing-decision-answer"]');
    await expect(answer).toBeVisible();
    await expect(answer.getByRole('button', { name: 'Aceptar y cerrar la rendición', exact: true }))
      .toBeEnabled();
    await expect(answer.getByRole('button', { name: 'Rechazar la propuesta', exact: true }))
      .toBeEnabled();
    await expect(balances.nth(0)).toBeVisible();
    await expect(balances.nth(1)).toBeVisible();
    await expect(balances.nth(2)).toBeVisible();

    const stillProposed = await closingDocument(warehouse, document.id);
    expect(stillProposed.status).toBe('proposed');
    expect(stillProposed.rounds.at(-1)?.decision).toBe('');
    expect(stillProposed.counted_cash).toBe(document.counted_cash);
  });

/** La etiqueta de estado que la cabecera y la bandeja escriben para cada estado del contrato. */
function statusTagLabel(status: 'open' | 'proposed' | 'rejected' | 'closed'): string {
  switch (status) {
    case 'open': return 'Abierta';
    case 'proposed': return 'Propuesta a la sucursal';
    case 'rejected': return 'Devuelta por la sucursal';
    case 'closed': return 'Cerrada';
  }
}
