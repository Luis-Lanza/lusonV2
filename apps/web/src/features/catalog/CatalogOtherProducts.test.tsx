import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CatalogOtherProducts from './CatalogOtherProducts';
import {
  catalogOtherProductDuplicateFieldMessage, catalogOtherProductNameMessage, catalogOtherProductNumberMessage,
  catalogOtherProductsErrorMessages, catalogOtherProductsListUnavailable,
} from './catalogOtherProductsModel';

const csrf = 'c'.repeat(43);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const product = (overrides: Record<string, unknown> = {}) => ({
  id: 113, name: 'Agua acidulada',
  fields: [
    { name: 'volumen en L', kind: 'number', unit: 'L', number: '5' },
    { name: 'origen', kind: 'text', text: 'importado' },
  ], ...overrides,
});
const pageBody = (products: readonly unknown[] = [product()], total = 1) => JSON.stringify({
  products, page: 1, page_size: 10, total_products: total,
});
const created = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 114, name: 'Agua acidulada',
  fields: [
    { name: 'volumen en L', kind: 'number', unit: 'L', number: '5' },
    { name: 'origen', kind: 'text', text: 'importado' },
  ], ...overrides,
});
const edited = JSON.stringify({
  id: 113, name: 'Agua acidulada', fields: [{ name: 'color', kind: 'text', text: 'ámbar' }],
});

function harness(options: {
  page?: (url: string) => Response | Promise<Response>;
  create?: (body: string) => Response | Promise<Response>;
  edit?: (id: string, body: string) => Response | Promise<Response>;
  archive?: (id: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const method = init.method ?? 'GET';
    if (url.startsWith('/api/catalog/other-products?')) return options.page?.(url) ?? json(pageBody());
    if (url === '/api/catalog/other-products' && method === 'POST') {
      return options.create?.(String(init.body)) ?? json(created(), 201);
    }
    const match = /^\/api\/catalog\/other-products\/(\d+)$/.exec(url);
    if (match && method === 'PATCH') return options.edit?.(match[1], String(init.body)) ?? json(edited);
    if (match && method === 'DELETE') return options.archive?.(match[1]) ?? new Response(null, { status: 204 });
    throw new Error('Unexpected mocked URL: ' + method + ' ' + url);
  });
  return {
    fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/catalog/other-products?')),
    writes: () => calls.filter(call => call.init.method !== undefined && call.init.method !== 'GET'),
  };
}

const rowOf = (label: string) => screen.getAllByRole('row')
  .find(row => row.hasAttribute('data-product-id') && (row.textContent ?? '').startsWith(label))!;
const listing = () => within(screen.getByRole('region', { name: 'Otros productos' }));
const createDialog = () => screen.getByRole('dialog', { name: 'Nuevo producto' });
const createScope = () => within(createDialog());
const openCreate = () => {
  const trigger = screen.getByRole('button', { name: 'Nuevo producto' });
  trigger.focus();
  fireEvent.click(trigger);
  return createDialog();
};
const fieldRow = (scope: ReturnType<typeof within>, index: number) =>
  scope.getByRole('group', { name: `Campo ${index}` });

interface FieldInput { readonly name: string; readonly kind?: 'Texto'; readonly unit?: string; readonly value: string }
function typeCreate(fields: readonly FieldInput[], name = 'Agua acidulada') {
  const dialog = createScope();
  fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: name } });
  fields.forEach((field, index) => {
    if (index > 0) fireEvent.click(dialog.getByRole('button', { name: 'Agregar campo' }));
    const row = within(fieldRow(dialog, index + 1));
    fireEvent.change(row.getByLabelText('Nombre del campo'), { target: { value: field.name } });
    if (field.kind === 'Texto') fireEvent.change(row.getByLabelText('Tipo'), { target: { value: 'text' } });
    if (field.unit !== undefined) fireEvent.change(row.getByLabelText('Unidad (opcional)'), { target: { value: field.unit } });
    fireEvent.change(row.getByLabelText('Valor'), { target: { value: field.value } });
  });
}
async function ready(h: ReturnType<typeof harness>) {
  render(<CatalogOtherProducts csrf={csrf} fetcher={h.fetcher} />);
  await screen.findByRole('table');
}

describe('the other products catalogue screen', () => {
  it('lists every product with its dynamic fields rendered as chips and the visible total', async () => {
    const h = harness();
    await ready(h);
    expect(h.reads()[0].url).toBe('/api/catalog/other-products?page=1&page_size=10');
    expect(h.reads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    const row = rowOf('Agua acidulada');
    // A number renders with its unit, a text as it was written, each as a chip.
    expect([...row.querySelectorAll('.catalog-chip')].map(chip => chip.textContent))
      .toEqual(['volumen en L: 5 L', 'origen: importado']);
    expect(listing().getByText('Mostrando 1–1 de 1 producto')).toBeInTheDocument();
    expect(listing().getByText('1 producto')).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('offers the heading create action and the edit and retire actions of every row', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByRole('button', { name: 'Nuevo producto' })).toBeInTheDocument();
    const row = rowOf('Agua acidulada');
    expect(within(row).getByRole('button', { name: 'Editar Agua acidulada' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Retirar Agua acidulada' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Campo 1' })).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('focuses the first form field when the create and edit drawers open', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo producto' }));
    expect(within(createDialog()).getByLabelText('Nombre')).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(within(rowOf('Agua acidulada')).getByRole('button', { name: 'Editar Agua acidulada' }));
    const editor = within(screen.getByRole('dialog', { name: 'Editar Agua acidulada' }));
    expect(editor.getByLabelText('Nuevo nombre')).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('reads the list again with the search the operator typed', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(listing().getByLabelText('Buscar producto'), { target: { value: 'Agua' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/other-products?search=Agua&page=1&page_size=10'));
    expect(h.writes()).toHaveLength(0);
  });

  it('creates a product from the drawer with a numeric field carrying a unit and a text field, then re-reads', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nuevo producto' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = within(createDialog());
    expect(createDialog()).toHaveAttribute('aria-modal', 'true');
    typeCreate([
      { name: 'volumen en L', unit: 'L', value: '5' },
      { name: 'origen', kind: 'Texto', value: 'importado' },
    ]);
    fireEvent.click(dialog.getByRole('button', { name: 'Crear producto' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/catalog/other-products');
    expect(write.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(write.init.body))).toEqual({
      name: 'Agua acidulada',
      fields: [
        { name: 'volumen en L', kind: 'number', number: '5', unit: 'L' },
        { name: 'origen', kind: 'text', text: 'importado' },
      ],
    });
    // The allocated id comes from the server response, and the list is re-read.
    expect(await screen.findByText('Producto #114 creado: Agua acidulada · 2 campos.')).toBeInTheDocument();
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    // Reopening the drawer starts a fresh draft.
    openCreate();
    expect(createScope().getByLabelText('Nombre')).toHaveValue('');
    expect(createScope().getAllByLabelText('Nombre del campo')).toHaveLength(1);
    expect(createScope().getByLabelText('Nombre del campo')).toHaveValue('');
    expect(h.writes()).toHaveLength(1);
  });

  it('adds and removes the repeatable field rows and offers the unit only for a number', async () => {
    const h = harness();
    await ready(h);
    openCreate();
    const dialog = createScope();
    expect(dialog.getAllByLabelText('Nombre del campo')).toHaveLength(1);
    fireEvent.click(dialog.getByRole('button', { name: 'Agregar campo' }));
    expect(dialog.getAllByLabelText('Nombre del campo')).toHaveLength(2);
    fireEvent.click(dialog.getByRole('button', { name: 'Quitar campo 2' }));
    expect(dialog.getAllByLabelText('Nombre del campo')).toHaveLength(1);
    // The unit belongs to a numeric field: a text field offers no unit at all.
    expect(within(fieldRow(dialog, 1)).getByLabelText('Unidad (opcional)')).toBeInTheDocument();
    fireEvent.change(within(fieldRow(dialog, 1)).getByLabelText('Tipo'), { target: { value: 'text' } });
    expect(within(fieldRow(dialog, 1)).queryByLabelText('Unidad (opcional)')).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('mirrors the create rules before writing anything', async () => {
    const h = harness();
    await ready(h);
    openCreate();
    typeCreate([{ name: 'volumen en L', unit: 'L', value: '5' }], 'ab');
    const dialog = createScope();
    fireEvent.click(dialog.getByRole('button', { name: 'Crear producto' }));
    expect(dialog.getByRole('alert')).toHaveTextContent(catalogOtherProductNameMessage);
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Agua acidulada' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Agregar campo' }));
    const second = within(fieldRow(dialog, 2));
    fireEvent.change(second.getByLabelText('Nombre del campo'), { target: { value: 'VOLUMEN EN L' } });
    fireEvent.change(second.getByLabelText('Tipo'), { target: { value: 'text' } });
    fireEvent.change(second.getByLabelText('Valor'), { target: { value: 'x' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crear producto' }));
    expect(dialog.getByRole('alert')).toHaveTextContent(catalogOtherProductDuplicateFieldMessage);
    fireEvent.click(dialog.getByRole('button', { name: 'Quitar campo 2' }));
    fireEvent.change(within(fieldRow(dialog, 1)).getByLabelText('Valor'), { target: { value: 'mucho' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Crear producto' }));
    expect(dialog.getByRole('alert')).toHaveTextContent(catalogOtherProductNumberMessage);
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps the create draft in the open drawer when the server refuses the product', async () => {
    const h = harness({ create: () => json('{"error":"conflict"}', 409) });
    await ready(h);
    openCreate();
    typeCreate([{ name: 'volumen en L', unit: 'L', value: '5' }]);
    const dialog = createScope();
    fireEvent.click(dialog.getByRole('button', { name: 'Crear producto' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(catalogOtherProductsErrorMessages.conflict);
    expect(createDialog()).toBeVisible();
    expect(dialog.getByLabelText('Nombre')).toHaveValue('Agua acidulada');
    expect(within(fieldRow(dialog, 1)).getByLabelText('Nombre del campo')).toHaveValue('volumen en L');
    expect(within(fieldRow(dialog, 1)).getByLabelText('Unidad (opcional)')).toHaveValue('L');
    expect(within(fieldRow(dialog, 1)).getByLabelText('Valor')).toHaveValue('5');
    expect(h.writes()).toHaveLength(1);
    expect(h.reads()).toHaveLength(1);
  });

  it('edits a listed product in the drawer by replacing its whole field set, then re-reads', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(rowOf('Agua acidulada')).getByRole('button', { name: 'Editar Agua acidulada' }));
    const dialog = screen.getByRole('dialog', { name: 'Editar Agua acidulada' });
    const editor = within(dialog);
    expect(editor.getByLabelText('Nuevo nombre')).toHaveFocus();
    expect(editor.getByText(/Otros productos · 2 campos/)).toBeInTheDocument();
    expect(editor.getByLabelText('Nuevo nombre')).toHaveValue('Agua acidulada');
    expect(within(fieldRow(editor, 1)).getByLabelText('Nombre del campo')).toHaveValue('volumen en L');
    expect(within(fieldRow(editor, 1)).getByLabelText('Valor')).toHaveValue('5');
    expect(within(fieldRow(editor, 2)).getByLabelText('Tipo')).toHaveValue('text');
    // Replacing means replacing: the previous fields are dropped, never merged.
    fireEvent.click(editor.getByRole('button', { name: 'Quitar campo 2' }));
    fireEvent.click(editor.getByRole('button', { name: 'Quitar campo 1' }));
    fireEvent.click(editor.getByRole('button', { name: 'Agregar campo' }));
    const row = within(fieldRow(editor, 1));
    fireEvent.change(row.getByLabelText('Nombre del campo'), { target: { value: 'color' } });
    fireEvent.change(row.getByLabelText('Tipo'), { target: { value: 'text' } });
    fireEvent.change(row.getByLabelText('Valor'), { target: { value: 'ámbar' } });
    fireEvent.click(editor.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/catalog/other-products/113');
    expect(h.writes()[0].init).toMatchObject({ method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      name: 'Agua acidulada', fields: [{ name: 'color', kind: 'text', text: 'ámbar' }],
    });
    expect(await screen.findByText('Producto #113 actualizado: Agua acidulada · 1 campo.')).toBeInTheDocument();
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Editar Agua acidulada' })).not.toBeInTheDocument();
  });

  it('keeps the edit draft in the open drawer when the server refuses the new field set', async () => {
    const h = harness({ edit: () => json('{"error":"conflict"}', 409) });
    await ready(h);
    fireEvent.click(within(rowOf('Agua acidulada')).getByRole('button', { name: 'Editar Agua acidulada' }));
    const editor = within(screen.getByRole('dialog', { name: 'Editar Agua acidulada' }));
    fireEvent.change(editor.getByLabelText('Nuevo nombre'), { target: { value: 'Agua acidulada fina' } });
    fireEvent.click(editor.getByRole('button', { name: 'Guardar cambios' }));
    expect(await editor.findByRole('alert')).toHaveTextContent(catalogOtherProductsErrorMessages.conflict);
    expect(editor.getByLabelText('Nuevo nombre')).toHaveValue('Agua acidulada fina');
    expect(screen.getByRole('dialog', { name: 'Editar Agua acidulada' })).toBeVisible();
    expect(h.writes()).toHaveLength(1);
    expect(h.reads()).toHaveLength(1);
  });

  it('opens the create drawer, traps focus, closes with Escape, backdrop and Cancelar, and restores focus', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nuevo producto' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Nuevo producto' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const close = within(dialog).getByRole('button', { name: 'Cerrar' });
    const submit = within(dialog).getByRole('button', { name: 'Crear producto' });
    expect(within(dialog).getByLabelText('Nombre')).toHaveFocus();
    submit.focus();
    fireEvent.keyDown(submit, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(submit).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('marks the create drawer aria-busy during save and refuses dismissal while the write is in flight', async () => {
    let resolveCreate!: (response: Response) => void;
    const h = harness({ create: () => new Promise<Response>(resolve => { resolveCreate = resolve; }) });
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nuevo producto' });
    trigger.focus();
    fireEvent.click(trigger);
    typeCreate([{ name: 'volumen en L', unit: 'L', value: '5' }]);
    const dialog = screen.getByRole('dialog', { name: 'Nuevo producto' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear producto' }));
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Crear producto' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).toBeVisible();
    resolveCreate(json(created({ fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }] }), 201));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Producto #114 creado: Agua acidulada · 1 campo.')).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('marks the edit drawer aria-busy during save and refuses dismissal while the write is in flight', async () => {
    let resolveEdit!: (response: Response) => void;
    const h = harness({ edit: () => new Promise<Response>(resolve => { resolveEdit = resolve; }) });
    await ready(h);
    const trigger = within(rowOf('Agua acidulada')).getByRole('button', { name: 'Editar Agua acidulada' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Editar Agua acidulada' });
    expect(dialog).toHaveAttribute('aria-busy', 'false');
    const save = within(dialog).getByRole('button', { name: 'Guardar cambios' });
    fireEvent.click(save);
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(save).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).toBeVisible();
    resolveEdit(json(JSON.stringify(product())));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Producto #113 actualizado: Agua acidulada · 2 campos.')).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('retires only after a confirmation modal and removes the product from the list', async () => {
    let release = () => {};
    const pendingRead = new Promise<Response>(resolve => { release = () => resolve(json(pageBody([], 0))); });
    let reads = 0;
    const h = harness({ page: () => { reads += 1; return reads === 1 ? json(pageBody()) : pendingRead; } });
    await ready(h);
    fireEvent.click(within(rowOf('Agua acidulada')).getByRole('button', { name: 'Retirar Agua acidulada' }));
    const confirmation = within(screen.getByRole('dialog', { name: 'Retirar Agua acidulada' }));
    expect(confirmation.getByText(/no se puede volver a activar/i)).toBeInTheDocument();
    expect(confirmation.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument();
    expect(confirmation.getByRole('button', { name: 'Confirmar retiro' })).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(confirmation.getByRole('button', { name: 'Confirmar retiro' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/catalog/other-products/113');
    expect(h.writes()[0].init).toMatchObject({ method: 'DELETE', headers: { 'X-CSRF-Token': csrf } });
    // The 204 is the retirement: the row leaves the editable list before the re-read.
    expect(await screen.findByText('Producto #113 retirado. No se puede volver a activar y deja de aparecer en el catálogo.'))
      .toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryAllByRole('row').some(row => (row.textContent ?? '').startsWith('Agua acidulada'))).toBe(false);
    release();
    await waitFor(() => expect(h.reads()).toHaveLength(2));
  });

  it('traps focus in the retire confirmation, closes with Escape and backdrop, and locks dismissal while busy', async () => {
    let resolveDelete!: (response: Response) => void;
    const h = harness({ archive: () => new Promise<Response>(resolve => { resolveDelete = resolve; }) });
    await ready(h);
    const trigger = within(rowOf('Agua acidulada')).getByRole('button', { name: 'Retirar Agua acidulada' });
    trigger.focus();
    fireEvent.click(trigger);
    let dialog = screen.getByRole('dialog', { name: 'Retirar Agua acidulada' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancelar' });
    const confirm = within(dialog).getByRole('button', { name: 'Confirmar retiro' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(confirm, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    dialog = screen.getByRole('dialog', { name: 'Retirar Agua acidulada' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar retiro' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true'));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirmar retiro' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(screen.getByRole('dialog', { name: 'Retirar Agua acidulada' })).toBeVisible();
    resolveDelete(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Producto #113 retirado. No se puede volver a activar y deja de aparecer en el catálogo.'))
      .toBeInTheDocument();
  });

  it.each([
    ['catalog_product_has_stock', /stock|existencias/i],
    ['catalog_product_has_pending', /transferencia/i],
    ['not_found', /catálogo activo/i],
  ])('shows the %s refusal as its own message and keeps the product', async (code, wording) => {
    const h = harness({ archive: () => json(JSON.stringify({ error: code }), code === 'not_found' ? 404 : 409) });
    await ready(h);
    fireEvent.click(within(rowOf('Agua acidulada')).getByRole('button', { name: 'Retirar Agua acidulada' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Retirar Agua acidulada' }))
      .getByRole('button', { name: 'Confirmar retiro' }));
    const alert = await listing().findByRole('alert');
    expect(alert).toHaveTextContent(catalogOtherProductsErrorMessages[code as keyof typeof catalogOtherProductsErrorMessages]);
    expect(alert.textContent).toMatch(wording);
    expect(alert.textContent).not.toBe(catalogOtherProductsErrorMessages.invalid_response);
    expect(rowOf('Agua acidulada')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(h.reads()).toHaveLength(1);
  });

  it('offers page sizes 10, 25, 50 and 100 and reads up to 100 rows', async () => {
    const pageFor = (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams;
      return json(JSON.stringify({
        products: [product()], page: Number(params.get('page')),
        page_size: Number(params.get('page_size')), total_products: 1,
      }));
    };
    const h = harness({ page: pageFor });
    await ready(h);
    const select = screen.getByLabelText('Productos por página');
    expect([...select.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
    fireEvent.change(select, { target: { value: '100' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/other-products?page=1&page_size=100'));
    expect(screen.getByLabelText('Productos por página')).toHaveValue('100');
    expect(listing().getByText('Mostrando 1–1 de 1 producto')).toBeInTheDocument();
    const reads = h.reads().length;
    fireEvent.change(select, { target: { value: '7' } });
    expect(h.reads()).toHaveLength(reads);
    fireEvent.change(select, { target: { value: '101' } });
    expect(h.reads()).toHaveLength(reads);
  });

  it('shows the empty state for a search without results and clears it back to page 1', async () => {
    const pageFor = (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.get('search') === 'nada') {
        return json(JSON.stringify({ products: [], page: 1, page_size: 10, total_products: 0 }));
      }
      return json(JSON.stringify({
        products: [product()], page: Number(params.get('page')),
        page_size: Number(params.get('page_size')), total_products: 97,
      }));
    };
    const h = harness({ page: pageFor });
    await ready(h);
    fireEvent.click(listing().getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.reads()).toHaveLength(2));
    fireEvent.change(listing().getByLabelText('Buscar producto'), { target: { value: 'nada' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/catalog/other-products?search=nada&page=1&page_size=10'));
    const empty = await screen.findByRole('region', { name: 'Estado sin resultados' });
    expect(empty).toHaveTextContent('Sin productos para «nada»');
    expect(empty).toHaveTextContent('Limpiar filtros');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Mostrando 0–0 de 0 productos')).toBeInTheDocument();
    fireEvent.click(within(empty).getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/other-products?page=1&page_size=10'));
    expect(screen.getByLabelText('Buscar producto')).toHaveValue('');
    await screen.findByRole('table');
  });

  it('shows the plain empty state when the active catalogue has no products', async () => {
    const h = harness({ page: () => json(pageBody([], 0)) });
    render(<CatalogOtherProducts csrf={csrf} fetcher={h.fetcher} />);
    const empty = await screen.findByRole('region', { name: 'Estado sin resultados' });
    expect(empty).toHaveTextContent('Sin productos para esta consulta.');
    expect(screen.getByRole('button', { name: 'Limpiar filtros' })).toBeInTheDocument();
    expect(screen.getByText('Mostrando 0–0 de 0 productos')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('reports an unavailable listing and reads it again on demand', async () => {
    let failing = true;
    const h = harness({ page: () => failing ? json('{"error":"service_unavailable"}', 503) : json(pageBody()) });
    render(<CatalogOtherProducts csrf={csrf} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(catalogOtherProductsListUnavailable);
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar catálogo' }));
    await screen.findByText('Agua acidulada');
    expect(h.reads()).toHaveLength(2);
  });
});
