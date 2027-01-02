import type { Locator, Page } from '@playwright/test';
import {
  actionBar, branchB, branchBSession, cashCountedField, cashFundField, cashObservationField,
  cashPurchaseCountedField, cashPurchaseFundField, centsOf, closeEverything, closingDocument,
  drawerPanel, ensureCommission, expect, freeBranch, knownBranchId, moneyText, openBranchDecision,
  openClosing, openWarehouseSettlement, origin, signedMoneyText, statusTag, summaryValue, test,
  typedMoney, uniqueText, warehouseRole, warehouseSessionState, wire,
} from '../closings/harness';
import {
  addScrapLine, cashField, cents as bigCents, confirmButton, milliFromWire, noteField,
  openPurchaseDialog, publishedMaterials, purchaseDocument, scrapAmount, waitReceipt, uniqueNote,
} from './harness';

/**
 * S6–S9 · los movimientos del fondo de compras se registran desde la sucursal y cuadran en la rendición.
 *
 * La prueba recorre el camino completo en el navegador: la sucursal registra un aporte en la pestaña
 * Fondo de Compras y lo corrige a la baja y a la suba, compra chatarra en efectivo del fondo, el
 * Almacén abre la rendición de la SUC 2 y declara lo contado y lo que deja, la sucursal lee el sobre
 * en su rendición y acepta, y al cerrar el libro queda reconciliado con lo que dejó el Almacén.
 *
 * El saldo de partida no se supone: se lee de la pantalla (la base es compartida con las demás
 * pruebas) y todos los números de la rendición se comparan contra ese saldo y contra el libro.
 */

freeBranch();

test.use({ storageState: warehouseSessionState });

/** El monto de la pantalla (`Bs 1.234,56`) en centavos exactos, sin depender de la locación. */
function screenCents(text: string): number {
  const match = /^Bs (\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$/.exec(text.trim());
  if (match === null) throw new Error(`monto en pantalla fuera de formato: ${text}`);
  return Number(match[1].replace(/\./g, '')) * 100 + Number(match[2]);
}

function fundPanel(page: Page): Locator {
  return page.locator('#purchases-panel-fondo');
}

function fundBalance(panel: Locator): Locator {
  return panel.locator('.purchases-fund-lead .purchases-fund-band-value');
}

function fundRow(panel: Locator, id: number): Locator {
  return panel.locator(`tr[data-fund-movement-id="${id}"]`);
}

async function openFund(page: Page): Promise<Locator> {
  await page.goto('/#/compras');
  await expect(page.getByRole('heading', { level: 1, name: 'Compras' })).toBeVisible();
  await page.getByRole('tab', { name: /^Fondo/ }).click();
  const panel = fundPanel(page);
  await expect(panel).toBeVisible();
  await expect(fundBalance(panel)).toHaveText(/^Bs [\d.]+,\d{2}$/);
  return panel;
}

async function showFund(page: Page): Promise<Locator> {
  await page.getByRole('tab', { name: /^Fondo/ }).click();
  const panel = fundPanel(page);
  await expect(panel).toBeVisible();
  await expect(fundBalance(panel)).toHaveText(/^Bs [\d.]+,\d{2}$/);
  return panel;
}

function factValue(dialog: Locator, term: RegExp): Locator {
  return dialog.locator('dl.purchases-fund-facts dt', { hasText: term })
    .locator('xpath=following-sibling::dd[1]').first();
}

test('los movimientos del fondo de Compras cuadran en la rendición de cuentas de la sucursal',
  async ({ page, browser, api }) => {
    const warehouse = await api.as(warehouseRole);
    const branch = await api.as(branchB);
    await ensureCommission(warehouse, knownBranchId);
    await closeEverything(warehouse, branch, knownBranchId);

    const branch_ = await browser.newContext({ baseURL: origin, storageState: branchBSession });
    const branchPage = await branch_.newPage();
    try {
      // ---------------------------------------------------------------- S6: aporte en la pestaña Fondo
      const panel = await openFund(branchPage);
      const startCents = screenCents(await fundBalance(panel).innerText());

      const aporteMotive = uniqueText('Aporte de cambio para compras');
      await branchPage.getByRole('button', { name: 'Registrar movimiento' }).click();
      const movementDialog = branchPage.getByRole('dialog', { name: 'Registrar movimiento' });
      await expect(movementDialog).toBeVisible();
      await expect(movementDialog.getByRole('button', { name: 'Aporte', exact: true }))
        .toHaveAttribute('aria-pressed', 'true');
      await movementDialog.getByLabel('Monto en bolivianos', { exact: true }).fill(typedMoney(50_000));
      await movementDialog.getByLabel('Motivo', { exact: true }).fill(aporteMotive);
      await movementDialog.getByRole('button', { name: 'Registrar aporte', exact: true }).click();
      await expect(movementDialog).toHaveCount(0);
      await expect(panel.getByText('Aporte registrado en el libro del fondo de compras.', { exact: true }))
        .toBeVisible();
      await expect(fundBalance(panel)).toHaveText(moneyText(startCents + 50_000));

      const aporteRow = panel.locator('tr[data-fund-movement-id]').filter({ hasText: aporteMotive });
      await expect(aporteRow).toHaveCount(1);
      const movementIdText = await aporteRow.getAttribute('data-fund-movement-id');
      if (movementIdText === null) throw new Error('la fila del aporte no publica su id');
      const movementId = Number(movementIdText);
      await expect(aporteRow.locator('td[data-label="Tipo"]')).toHaveText('Aporte');
      await expect(aporteRow.locator('td[data-label="Motivo"]')).toContainText(aporteMotive);
      await expect(aporteRow.locator('td[data-label="Autor"]')).not.toBeEmpty();
      await expect(aporteRow.locator('td[data-label="Monto"]')).toHaveText(signedMoneyText(50_000));

      // ---------------------------------------------------------------- S7: corrección a la baja
      const originalRow = fundRow(panel, movementId);
      await originalRow.getByRole('button', { name: `Corregir el movimiento #${movementId}` }).click();
      const lowDialog = branchPage.getByRole('dialog', { name: `Corregir el movimiento #${movementId}` });
      await expect(lowDialog).toBeVisible();
      await expect(factValue(lowDialog, /^Movimiento$/)).toHaveText('Aporte');
      await expect(factValue(lowDialog, /^Valor actual$/)).toHaveText(moneyText(50_000));
      await expect(lowDialog.getByText('Monto original', { exact: true })).toHaveCount(0);
      await lowDialog.getByLabel('Monto nuevo', { exact: true }).fill(typedMoney(40_000));
      await expect(lowDialog.locator('#purchases-fund-correction-preview'))
        .toHaveText('Se registrará una corrección de Bs 100,00 a la baja.');
      const lowMotive = uniqueText('Se cargó de más en el aporte');
      await lowDialog.getByLabel('Motivo de la corrección', { exact: true }).fill(lowMotive);
      await lowDialog.getByRole('button', { name: 'Registrar corrección' }).click();
      await expect(lowDialog).toHaveCount(0);
      await expect(panel.getByText(`Corrección registrada para el movimiento #${movementId}.`, { exact: true }))
        .toBeVisible();
      await expect(fundBalance(panel)).toHaveText(moneyText(startCents + 40_000));

      const lowRow = panel.locator('tr[data-fund-movement-id]').filter({ hasText: lowMotive });
      await expect(lowRow).toHaveCount(1);
      await expect(lowRow.locator('td[data-label="Tipo"]')).toHaveText('Corrección');
      await expect(lowRow.locator('td[data-label="Motivo"]')).toContainText(lowMotive);
      await expect(lowRow.getByText(`Corrige el movimiento #${movementId}`, { exact: true })).toBeVisible();
      await expect(lowRow.locator('td[data-label="Monto"]')).toHaveText(signedMoneyText(-10_000));
      await expect(lowRow.getByRole('button', { name: /Corregir/ })).toHaveCount(0);

      // ---------------------------------------------------------------- S7: corrección a la suba
      await originalRow.getByRole('button', { name: `Corregir el movimiento #${movementId}` }).click();
      const highDialog = branchPage.getByRole('dialog', { name: `Corregir el movimiento #${movementId}` });
      await expect(highDialog).toBeVisible();
      await expect(factValue(highDialog, /^Valor actual$/)).toHaveText(moneyText(40_000));
      await expect(factValue(highDialog, /^Monto original$/)).toHaveText(moneyText(50_000));
      await highDialog.getByLabel('Monto nuevo', { exact: true }).fill(typedMoney(100_000));
      await expect(highDialog.locator('#purchases-fund-correction-preview'))
        .toHaveText('Se registrará una corrección de Bs 600,00 a la suba.');
      const highMotive = uniqueText('El aporte era de mil bolivianos');
      await highDialog.getByLabel('Motivo de la corrección', { exact: true }).fill(highMotive);
      await highDialog.getByRole('button', { name: 'Registrar corrección' }).click();
      await expect(highDialog).toHaveCount(0);
      await expect(fundBalance(panel)).toHaveText(moneyText(startCents + 100_000));

      const highRow = panel.locator('tr[data-fund-movement-id]').filter({ hasText: highMotive });
      await expect(highRow).toHaveCount(1);
      await expect(highRow.locator('td[data-label="Tipo"]')).toHaveText('Corrección');
      await expect(highRow.getByText(`Corrige el movimiento #${movementId}`, { exact: true })).toBeVisible();
      await expect(highRow.locator('td[data-label="Monto"]')).toHaveText(signedMoneyText(60_000));
      await expect(highRow.getByRole('button', { name: /Corregir/ })).toHaveCount(0);

      // ---------------------------------------------------------------- S6: compra de chatarra del fondo
      const materials = await publishedMaterials(branch);
      const copper = materials.find(entry => entry.name === 'Cobre') ?? materials[0];
      if (copper === undefined) throw new Error('el contrato no publica ningún material de chatarra');
      const kgMilli = milliFromWire('1.000');
      const pricePerKg = bigCents('10.00');
      const purchaseTotalCents = Number(scrapAmount(kgMilli, pricePerKg));
      expect(purchaseTotalCents).toBeGreaterThan(0);

      await branchPage.getByRole('tab', { name: /^Chatarra/ }).click();
      const purchaseDialog = await openPurchaseDialog(branchPage);
      await addScrapLine(purchaseDialog,
        { materialId: copper.id, name: copper.name, kgMilli, pricePerKg });
      await noteField(purchaseDialog).fill(uniqueNote('chatarra del fondo'));
      await cashField(purchaseDialog).fill(typedMoney(purchaseTotalCents));
      await confirmButton(purchaseDialog).click();
      await expect(purchaseDialog).toBeHidden();
      const receipt = await waitReceipt(branchPage);
      await receipt.dialog.getByRole('button', { name: 'Volver', exact: true }).click();
      await expect(receipt.dialog).toBeHidden();
      const persistedPurchase = await purchaseDocument(branch, receipt.id);
      expect(persistedPurchase.total).toBe(wire(purchaseTotalCents));

      const afterPurchaseCents = startCents + 100_000 - purchaseTotalCents;
      const panelAfterPurchase = await showFund(branchPage);
      await expect(fundBalance(panelAfterPurchase)).toHaveText(moneyText(afterPurchaseCents));
      const purchaseRow = panelAfterPurchase.locator('tr[data-fund-movement-id]')
        .filter({ hasText: `Compra ${receipt.id}:` });
      await expect(purchaseRow).toHaveCount(1);
      await expect(purchaseRow.locator('td[data-label="Tipo"]')).toHaveText('Compra');
      await expect(purchaseRow.locator('td[data-label="Monto"]')).toHaveText(signedMoneyText(-purchaseTotalCents));

      // ---------------------------------------------------------------- S9: rendición desde el Almacén
      const opened = await openClosing(warehouse, knownBranchId);
      await openWarehouseSettlement(page);
      await page.getByRole('tab', { name: /^Caja y fondo/ }).click();
      await expect(drawerPanel(page)).toBeVisible();
      const fundRail = page.getByRole('complementary', { name: 'Números del fondo de compras' });
      await expect(fundRail).toBeVisible();

      const expectedFundCents = startCents + 100_000 - purchaseTotalCents;
      await expect(summaryValue(fundRail, /^Saldo heredado$/)).toHaveText(moneyText(startCents));
      await expect(summaryValue(fundRail, /^Compras del período$/))
        .toHaveText(signedMoneyText(-purchaseTotalCents));
      await expect(summaryValue(fundRail, /^Fondo esperado/)).toHaveText(moneyText(expectedFundCents));

      const expectedCashCents = centsOf(opened.expected_cash);
      const countedCashCents = Math.max(expectedCashCents, 0);
      const observation = uniqueText('Rendición con movimientos del fondo');
      const fundCountedCents = expectedFundCents - 5_000;
      const fundCashCents = 70_000;
      expect(fundCountedCents).toBeGreaterThan(0);

      await cashCountedField(page).fill(typedMoney(countedCashCents));
      await cashFundField(page).fill(typedMoney(countedCashCents));
      await cashObservationField(page).fill(observation);
      await cashPurchaseCountedField(page).fill(typedMoney(fundCountedCents));
      await cashPurchaseFundField(page).fill(typedMoney(fundCashCents));
      await expect(fundRail.locator('.closing-difference strong span').first())
        .toHaveText(signedMoneyText(fundCountedCents - expectedFundCents));
      await expect(fundRail.locator('.closing-difference-name')).toHaveText('Faltante');

      await actionBar(page).getByRole('button', { name: 'Guardar borrador' }).click();
      await expect(page.locator('p.closing-status')).toHaveText(
        'Borrador guardado: el conteo y la caja quedan registrados y sobreviven a una recarga.');
      await expect(cashPurchaseCountedField(page)).toHaveValue(typedMoney(fundCountedCents));
      await expect(cashPurchaseFundField(page)).toHaveValue(typedMoney(fundCashCents));

      const saved = await closingDocument(warehouse, opened.id);
      expect(saved.purchase_fund?.opening).toBe(wire(startCents));
      expect(saved.purchase_fund?.purchases_cash).toBe(wire(purchaseTotalCents));
      expect(saved.purchase_fund?.expected).toBe(wire(expectedFundCents));
      expect(saved.purchase_fund?.counted).toBe(wire(fundCountedCents));
      expect(centsOf(saved.purchase_fund?.difference ?? '0.00'))
        .toBe(fundCountedCents - expectedFundCents);
      expect(saved.purchase_fund?.cash).toBe(wire(fundCashCents));

      await actionBar(page).getByRole('button', { name: 'Proponer rendición' }).click();
      const proposeDialog = page.getByRole('dialog', { name: 'Proponer rendición' });
      await expect(proposeDialog).toBeVisible();
      await proposeDialog.getByRole('button', { name: 'Proponer rendición' }).click();
      await expect(proposeDialog).toHaveCount(0);
      await expect(page.locator('p.closing-status')).toHaveText(
        'Rendición propuesta a la sucursal: ahora espera su aceptación o su rechazo con motivo.');
      await expect(statusTag(page, 'Propuesta a la sucursal')).toBeVisible();

      // ---------------------------------------------------------------- S9: la sucursal lee y acepta
      await openBranchDecision(branchPage, opened.id);
      await expect(statusTag(branchPage, 'Propuesta a la sucursal')).toBeVisible();
      await branchPage.getByRole('tab', { name: /^Chatarra/ }).click();
      await expect(branchPage.locator('#closing-decision-panel-chatarra')).toBeVisible();
      const envelope = branchPage.locator('section[aria-labelledby="closing-decision-envelope"]');
      await expect(envelope).toBeVisible();
      await expect(summaryValue(envelope, /^Saldo heredado$/)).toHaveText(moneyText(startCents));
      await expect(summaryValue(envelope, /^Compras del período$/))
        .toHaveText(signedMoneyText(-purchaseTotalCents));
      await expect(summaryValue(envelope, /^Fondo esperado$/)).toHaveText(moneyText(expectedFundCents));
      await expect(summaryValue(envelope, /^Fondo contado$/)).toHaveText(moneyText(fundCountedCents));
      const differenceValue = summaryValue(envelope, /^Diferencia$/);
      await expect(differenceValue.locator('span').first())
        .toHaveText(signedMoneyText(fundCountedCents - expectedFundCents));
      await expect(differenceValue.locator('.closing-difference-name')).toHaveText('Faltante');
      await expect(summaryValue(envelope, /^Tu fondo de compras arranca con$/))
        .toHaveText(moneyText(fundCashCents));

      const answer = branchPage.locator('section[aria-labelledby="closing-decision-answer"]');
      await answer.getByRole('button', { name: 'Aceptar y cerrar la rendición', exact: true }).click();
      await expect(statusTag(branchPage, 'Cerrada')).toBeVisible();
      const closed = await closingDocument(warehouse, opened.id);
      expect(closed.status).toBe('closed');
      expect(closed.purchase_fund?.cash).toBe(wire(fundCashCents));

      // ---------------------------------------------------------------- S9: el libro quedó reconciliado
      const reconciledPanel = await openFund(branchPage);
      await expect(fundBalance(reconciledPanel)).toHaveText(moneyText(fundCashCents));
      const reconcileCents = expectedFundCents - fundCashCents;
      expect(reconcileCents).toBeGreaterThan(0);
      const closingRow = reconciledPanel.locator('tr[data-fund-movement-id]')
        .filter({ hasText: `Devolución del fondo de la rendición ${opened.id}` });
      await expect(closingRow).toHaveCount(1);
      await expect(closingRow.locator('td[data-label="Tipo"]')).toHaveText('Devolución');
      await expect(closingRow.locator('td[data-label="Monto"]')).toHaveText(signedMoneyText(-reconcileCents));
      await expect(closingRow.getByText(`Devolución del fondo de la rendición ${opened.id}`, { exact: true }))
        .toBeVisible();
    } finally {
      await branch_.close();
    }
  });
