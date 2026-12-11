import {
  balanceOf, branchBook, branchCard, branchBalances, createBranch, deleteBranch, expect, openBranchesPanel,
  test, uniqueTag, warehouseRole, warehouseSessionState,
} from './harness';

/**
 * S2 · los saldos de una sucursal, leídos en el navegador y nunca cargados desde la administración.
 *
 * Este archivo cubría la carga de fondos por el Almacén. Ese acto ya no existe: el administrador no
 * declara montos, ni al crear una sucursal ni después (S6). Lo que queda de su contrato es la lectura,
 * y es lo que esta prueba fija: los dos números de la tarjeta son los que el servidor lee de los libros
 * —la expectativa del cajón y la suma firmada del fondo de compras— y se publican de sólo lectura, sin
 * ningún campo ni botón que los escriba. El dinero de la caja operativa entra desde la caja de la propia
 * sucursal con el movimiento `aporte`, y el fondo de compras desde sus cierres (S7).
 *
 * La sucursal que se lee la crea esta prueba por el contrato público, sólo con su nombre, y la retira al
 * final: las sucursales de la semilla nunca se tocan (S4).
 */

test.use({ storageState: warehouseSessionState });

test('la tarjeta de una sucursal publica sus dos saldos de sólo lectura y no ofrece cargar fondos', async ({ page, api }) => {
  const warehouse = await api.as(warehouseRole);
  const tag = uniqueTag();
  const name = `Sucursal ${tag}`;
  const branch = await createBranch(warehouse, { name });

  await openBranchesPanel(page);
  const card = branchCard(page, name);
  await expect(card).toHaveCount(1);

  // La tarjeta publica los dos libros de la sucursal tal como el servidor los leyó: los dos en cero.
  const book = branchBook(page, name);
  await expect(book.getByText('Fondo de caja operativa', { exact: true })).toBeVisible();
  await expect(book.getByText('Fondo de compras', { exact: true })).toBeVisible();
  await expect(book.getByText('Bs 0,00', { exact: true })).toHaveCount(2);
  await expect(book.getByText('Rendición en curso')).toHaveCount(0);

  // La lectura no es un formulario: los saldos no se editan desde la administración (S6).
  await expect(book.locator('input, select, textarea, button')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Cargar fondos' })).toHaveCount(0);
  await expect(card.getByLabel('Fondo de caja operativa')).toHaveCount(0);
  await expect(card.getByLabel('Fondo de compras')).toHaveCount(0);
  // Y la pantalla entera no ofrece la acción, ni su diálogo ni su confirmación.
  await expect(page.getByRole('button', { name: 'Cargar fondos' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirmar carga' })).toHaveCount(0);

  // Lo que la tarjeta afirma es lo que el servidor lee: nada se escribió al crear la sucursal.
  const created = await balanceOf(warehouse, branch.id);
  expect(created.cash_balance).toBe('0.00');
  expect(created.fund_balance).toBe('0.00');
  expect(created.frozen).toBe(false);

  // La sucursal es de esta corrida: se retira por el contrato, sin tocar ninguna otra.
  await deleteBranch(warehouse, branch.id);
  expect((await branchBalances(warehouse)).some(row => row.branch_id === branch.id)).toBe(false);
});
