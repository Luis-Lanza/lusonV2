import {
  addEntry, arrangeQuoted, branchA, downloadSheet, emitQuote, expect, fillQuoteCustomer, findQuote,
  money, openQuoteHistory, openQuoteScreen, quoteCustomer, quoteMotive, setPrice, setQuantity, test,
  voidQuote, warehouseRole,
} from './harness';

/**
 * T8 · anular deja el papel visible (odd/tasks/proformas.md, S5, S14).
 *
 * Una proforma anulada no se borra: la fila sigue en el historial, marcada anulada, con su motivo legible, y
 * su A4 se sigue bajando. Una anulada es un documento, no un hueco. La prueba emite, anula con un motivo
 * único del run y después lee lo que el operador encuentra: la fila que sigue estando, el motivo escrito y
 * el PDF que se descarga igual.
 */
test('anular deja la proforma visible como anulada, con su motivo y su PDF descargable',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const { battery, other } = await arrangeQuoted({ branch, warehouse });
    const customer = quoteCustomer('anulada');
    const motive = quoteMotive('anulacion');
    const note = 'El cliente volvió al día siguiente';

    await openQuoteScreen(page);
    await addEntry(page, battery);
    await setQuantity(page, battery, 2);
    await setPrice(page, battery, battery.quotePrice);
    await addEntry(page, other);
    await setPrice(page, other, other.quotePrice);
    await fillQuoteCustomer(page, customer);
    const { number } = await emitQuote(page);

    await openQuoteHistory(page);
    const row = await findQuote(page, number);
    await expect(row.getByText('Vigente', { exact: true })).toBeVisible();

    // El acto de anular, con su motivo y su nota: la pantalla publica el aviso con las palabras exactas.
    const detail = await voidQuote(page, number, motive, note);

    // La fila sigue en la lista, ahora marcada anulada y con el motivo legible sin desplegar nada (S14).
    const annulled = await findQuote(page, number);
    await expect(annulled.getByText('Anulada', { exact: true })).toBeVisible();
    await expect(annulled.getByText('Vigente', { exact: true })).toHaveCount(0);
    await expect(annulled.getByText(`Motivo: ${motive}`, { exact: true })).toBeVisible();

    // El detalle conserva el documento entero —sus líneas, su cliente y su total— y su anulación.
    await expect(detail.getByRole('heading', { level: 3, name: 'Anulada' })).toBeVisible();
    await expect(detail.getByText(motive, { exact: true })).toBeVisible();
    await expect(detail.getByText(note, { exact: true })).toBeVisible();
    await expect(detail).toContainText(customer.name);
    await expect(detail.getByText(`2 × ${battery.name}`)).toBeVisible();
    // Una anulada no se anula dos veces: el detalle ya no ofrece el acto.
    await expect(detail.getByRole('button', { name: 'Anular' })).toHaveCount(0);

    // Y el papel se sigue bajando: el nombre del archivo lleva el número de la anulada.
    const downloaded = await downloadSheet(page, detail.getByRole('link', { name: 'Descargar PDF' }));
    expect(downloaded.contentType).toBe('application/pdf');
    expect(downloaded.name).toBe(`proforma-${number}.pdf`);
    expect(downloaded.bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    // La fila y su estado se leen de la página: volver a abrir el historial las deja igual (D1).
    await openQuoteHistory(page);
    const reread = await findQuote(page, number);
    await expect(reread.getByText('Anulada', { exact: true })).toBeVisible();
    await expect(reread.getByText(`Motivo: ${motive}`, { exact: true })).toBeVisible();
  });
