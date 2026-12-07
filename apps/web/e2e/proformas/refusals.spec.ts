import {
  addEntry, amountOf, arrangeQuoted, arrangeUnpricedEntry, branchA, cartTotal, cents, expect, findEntry,
  issuedSheet, money, openQuoteScreen, quoteRail, setPrice, test, warehouseRole,
} from './harness';

/**
 * T8 · los dos rechazos que una persona provoca desde la pantalla (odd/tasks/proformas.md, S8, S10).
 *
 * El primero es el piso de la sucursal: un precio unitario por debajo del mínimo no se admite y el mensaje
 * nombra el mínimo, con la misma cifra que la línea publica. El segundo es la entrada que la sucursal no
 * tiene precio: se muestra en el catálogo —no se esconde— y su acción está deshabilitada, porque una
 * proforma no tiene precio escrito a mano.
 *
 * En ninguno de los dos casos la cotización cambia: la línea conservada sigue con el precio sugerido y la
 * cotización en curso sigue teniendo una sola línea, que es lo que el operador ve después del rechazo.
 */
test('la pantalla no acepta un precio por debajo del mínimo ni cotiza un producto sin precio',
  async ({ page, api }) => {
    const branch = await api.as(branchA);
    const warehouse = await api.as(warehouseRole);
    const { battery } = await arrangeQuoted({ branch, warehouse });
    const unpriced = await arrangeUnpricedEntry(branch);

    await openQuoteScreen(page);
    await addEntry(page, battery);

    // Un precio por debajo del mínimo: la línea nace con el sugerido y el rechazo no la mueve (S8).
    await setPrice(page, battery, amountOf(cents(battery.minimum) - 100n));
    await expect(quoteRail(page).getByRole('alert')).toHaveText(
      `El precio no puede quedar por debajo del mínimo de la sucursal ${money(battery.minimum)}.`);
    await expect(cartTotal(page)).toContainText(money(battery.suggested));
    await expect(issuedSheet(page)).toHaveCount(0);

    // Una entrada sin precio en la sucursal: la tarjeta está, la acción no se puede apretar y el motivo
    // aparece en el propio pie de la tarjeta (S8, S10).
    const card = await findEntry(page, unpriced);
    const add = card.getByRole('button', { name: 'Agregar a la proforma' });
    await expect(add).toBeDisabled();
    await expect(card.getByText(unpriced.message)).toBeVisible();
    await expect(add).toHaveAccessibleDescription(unpriced.message);

    // Nada se agregó: la cotización en curso sigue con la única línea que el operador cargó.
    await expect(quoteRail(page).getByText('1 línea', { exact: true })).toBeVisible();
    await expect(quoteRail(page).getByLabel(`Cantidad de ${unpriced.name}`)).toHaveCount(0);
  });
