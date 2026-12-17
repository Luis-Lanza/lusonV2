import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CatalogSuppliers from './CatalogSuppliers';
import {
  supplierContactMessage, supplierNameMessage, suppliersErrorMessages, suppliersListUnavailable,
} from './catalogSuppliersModel';

const csrf = 'c'.repeat(43);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const supplierRow = (overrides: Record<string, unknown> = {}) => ({
  id: 3, name: 'Baterías del Sur', contact: 'Llamar al 4455-1122', retired: false,
  kinds: ['battery', 'other'], offers: 2, ...overrides,
});
const retiredRow = (overrides: Record<string, unknown> = {}) => ({
  id: 5, name: 'Repuestos Viejos', contact: '', retired: true, kinds: [], offers: 0, ...overrides,
});
const batteryEntry = { catalog_entry_id: 7, kind: 'battery', brand: 'Willard', model: '12N24', capacity_ah: '12' };
const otherEntry = { catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada' };
const thirdEntry = { catalog_entry_id: 13, kind: 'other', name: 'Agua destilada' };
const pageOf = (url: string) => new URL(url, 'http://localhost').searchParams;
const listBody = (suppliers: readonly unknown[] = [supplierRow()], total = suppliers.length,
  page = 1, pageSize = 10) => JSON.stringify({ suppliers, page, page_size: pageSize, total_suppliers: total });
const detailBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 3, name: 'Baterías del Sur', contact: 'Llamar al 4455-1122', retired: false,
  offers: [batteryEntry, otherEntry], kinds: ['battery', 'other'], ...overrides,
});
const catalogBody = (entries: readonly unknown[] = [batteryEntry, otherEntry, thirdEntry],
  page = 1, pageSize = 10, total = entries.length) =>
  JSON.stringify({ entries, page, page_size: pageSize, total_entries: total });
const created = JSON.stringify({ id: 11, name: 'Baterías del Sur', contact: 'Llamar al 4455-1122' });
const edited = JSON.stringify({ id: 3, name: 'Baterías del Norte', contact: 'Llamar al 4000-0000' });

function defaultPage(url: string): Response {
  const params = pageOf(url);
  return json(listBody([supplierRow()], 1, Number(params.get('page') ?? 1), Number(params.get('page_size') ?? 10)));
}
function defaultCatalog(url: string): Response {
  const params = pageOf(url);
  const page = Number(params.get('page') ?? 1);
  const pageSize = Number(params.get('page_size') ?? 10);
  const entries = page === 1 ? [batteryEntry, otherEntry, thirdEntry] : [];
  return json(catalogBody(entries, page, pageSize, 3));
}

function harness(options: {
  page?: (url: string) => Response | Promise<Response>;
  detail?: () => Response | Promise<Response>;
  catalog?: (url: string) => Response | Promise<Response>;
  create?: (body: string) => Response | Promise<Response>;
  edit?: (id: string, body: string) => Response | Promise<Response>;
  retire?: (id: string) => Response | Promise<Response>;
  offers?: (id: string, body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const method = init.method ?? 'GET';
    if (url.startsWith('/api/suppliers/catalog?')) return options.catalog?.(url) ?? defaultCatalog(url);
    if (url === '/api/suppliers?' || url.startsWith('/api/suppliers?')) return options.page?.(url) ?? defaultPage(url);
    if (url === '/api/suppliers' && method === 'POST') return options.create?.(String(init.body)) ?? json(created, 201);
    const offerMatch = /^\/api\/suppliers\/(\d+)\/offers$/.exec(url);
    if (offerMatch && method === 'PUT') return options.offers?.(offerMatch[1], String(init.body)) ?? json(detailBody());
    const match = /^\/api\/suppliers\/(\d+)$/.exec(url);
    if (match && method === 'GET') return options.detail?.() ?? json(detailBody());
    if (match && method === 'PATCH') return options.edit?.(match[1], String(init.body)) ?? json(edited);
    if (match && method === 'DELETE') return options.retire?.(match[1]) ?? new Response(null, { status: 204 });
    throw new Error('Unexpected mocked URL: ' + method + ' ' + url);
  });
  return {
    fetcher, calls,
    listReads: () => calls.filter(call => call.url.startsWith('/api/suppliers?')),
    detailReads: () => calls.filter(call => /^\/api\/suppliers\/\d+$/.test(call.url)),
    catalogReads: () => calls.filter(call => call.url.startsWith('/api/suppliers/catalog?')),
    writes: () => calls.filter(call => call.init.method !== undefined && call.init.method !== 'GET'),
  };
}

const rows = () => screen.getAllByRole('row').filter(row => row.hasAttribute('data-supplier-id'));
const rowOf = (label: string) => rows().find(row => (row.textContent ?? '').startsWith(label))!;
const listing = () => within(screen.getByRole('region', { name: 'Proveedores' }));
const createDialog = () => screen.getByRole('dialog', { name: 'Nuevo proveedor' });
const createScope = () => within(createDialog());
const editDialog = (name = 'Baterías del Sur') => screen.getByRole('dialog', { name: `Editar ${name}` });
const offerDialog = (name = 'Baterías del Sur') => screen.getByRole('dialog', { name: `Productos que ofrece ${name}` });
const retireDialog = (name = 'Baterías del Sur') => screen.getByRole('dialog', { name: `Retirar ${name}` });
function openCreate() {
  const trigger = screen.getByRole('button', { name: 'Nuevo proveedor' });
  trigger.focus();
  fireEvent.click(trigger);
  return createDialog();
}
async function ready(h: ReturnType<typeof harness>) {
  render(<CatalogSuppliers csrf={csrf} fetcher={h.fetcher} />);
  await screen.findByRole('table');
}
function typeCreate(name = 'Baterías del Sur', contact = 'Llamar al 4455-1122') {
  const dialog = createScope();
  fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: name } });
  fireEvent.change(dialog.getByLabelText('Contacto'), { target: { value: contact } });
}

describe('the suppliers screen', () => {
  it('lists every supplier with its contact, its products and its state', async () => {
    const h = harness({ page: () => json(listBody([supplierRow(), retiredRow()], 2)) });
    await ready(h);
    expect(h.listReads()[0].url).toBe('/api/suppliers?page=1&page_size=10');
    expect(h.listReads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    const active = rowOf('Baterías del Sur');
    expect(within(active).getByText('Llamar al 4455-1122')).toBeInTheDocument();
    expect(within(active).getByText('2 productos')).toBeInTheDocument();
    expect(within(active).getByText('Baterías')).toBeInTheDocument();
    expect(within(active).getByText('Otros productos')).toBeInTheDocument();
    expect(within(active).getByText('Activo')).toBeInTheDocument();
    expect(within(active).getByRole('button', { name: 'Asignar productos a Baterías del Sur' })).toBeInTheDocument();
    // The retired supplier stays listed, marked, read-only and without any action.
    const retired = rowOf('Repuestos Viejos');
    expect(within(retired).getByText('Retirado')).toBeInTheDocument();
    expect(within(retired).getByText('Sin productos asignados')).toBeInTheDocument();
    expect(within(retired).getByText('Solo lectura')).toBeInTheDocument();
    expect(within(retired).queryByRole('button', { name: 'Editar Repuestos Viejos' })).not.toBeInTheDocument();
    expect(within(retired).queryByRole('button', { name: 'Retirar Repuestos Viejos' })).not.toBeInTheDocument();
    expect(within(retired).queryByRole('button', { name: 'Asignar productos a Repuestos Viejos' })).not.toBeInTheDocument();
    expect(listing().getByText('Mostrando 1–2 de 2 proveedores')).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('offers page sizes 10, 25, 50 and 100 and reads the size the operator chose', async () => {
    const h = harness();
    await ready(h);
    const select = listing().getByLabelText('Proveedores por página');
    expect([...select.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
    fireEvent.change(select, { target: { value: '100' } });
    await waitFor(() => expect(h.listReads().at(-1)?.url).toBe('/api/suppliers?page=1&page_size=100'));
    expect(h.listReads().at(-1)?.url).not.toContain('page_size=101');
    const reads = h.listReads().length;
    fireEvent.change(select, { target: { value: '15' } });
    fireEvent.change(select, { target: { value: '101' } });
    expect(h.listReads()).toHaveLength(reads);
    expect(h.writes()).toHaveLength(0);
  });

  it('reads the list again with the search and the state the operator chose', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(listing().getByLabelText('Buscar proveedor'), { target: { value: 'Willard' } });
    await waitFor(() => expect(h.listReads().at(-1)?.url).toBe('/api/suppliers?search=Willard&page=1&page_size=10'));
    const status = listing().getByLabelText('Estado');
    expect([...status.children].map(option => option.textContent)).toEqual(['Todos', 'Activo', 'Retirado']);
    fireEvent.change(status, { target: { value: 'active' } });
    await waitFor(() => expect(h.listReads().at(-1)?.url)
      .toBe('/api/suppliers?search=Willard&status=active&page=1&page_size=10'));
    fireEvent.change(listing().getByLabelText('Buscar proveedor'), { target: { value: '' } });
    await waitFor(() => expect(h.listReads().at(-1)?.url)
      .toBe('/api/suppliers?status=active&page=1&page_size=10'));
    expect(h.writes()).toHaveLength(0);
  });

  it('creates a supplier from the drawer with its name and contact, then re-reads', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nuevo proveedor' });
    const dialog = openCreate();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(createScope().getByLabelText('Nombre')).toHaveFocus();
    typeCreate();
    fireEvent.click(createScope().getByRole('button', { name: 'Crear proveedor' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/suppliers');
    expect(write.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(write.init.body))).toEqual({ name: 'Baterías del Sur', contact: 'Llamar al 4455-1122' });
    expect(await screen.findByText('Proveedor #11 creado: Baterías del Sur.')).toBeInTheDocument();
    await waitFor(() => expect(h.listReads()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    // Reopening starts a fresh draft.
    openCreate();
    expect(createScope().getByLabelText('Nombre')).toHaveValue('');
    expect(createScope().getByLabelText('Contacto')).toHaveValue('');
    expect(h.writes()).toHaveLength(1);
  });

  it('mirrors the create rules before writing anything', async () => {
    const h = harness();
    await ready(h);
    openCreate();
    typeCreate('ab');
    fireEvent.click(createScope().getByRole('button', { name: 'Crear proveedor' }));
    expect(createScope().getByRole('alert')).toHaveTextContent(supplierNameMessage);
    typeCreate('á'.repeat(65));
    fireEvent.click(createScope().getByRole('button', { name: 'Crear proveedor' }));
    expect(createScope().getByRole('alert')).toHaveTextContent(supplierNameMessage);
    typeCreate('Baterías\tSur');
    fireEvent.click(createScope().getByRole('button', { name: 'Crear proveedor' }));
    expect(createScope().getByRole('alert')).toHaveTextContent(supplierNameMessage);
    typeCreate('Baterías del Sur', 'a'.repeat(201));
    fireEvent.click(createScope().getByRole('button', { name: 'Crear proveedor' }));
    expect(createScope().getByRole('alert')).toHaveTextContent(supplierContactMessage);
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps the create draft in the open drawer when the server refuses the supplier', async () => {
    const h = harness({ create: () => json('{"error":"conflict"}', 409) });
    await ready(h);
    openCreate();
    typeCreate('Baterías del Norte');
    fireEvent.click(createScope().getByRole('button', { name: 'Crear proveedor' }));
    expect(await createScope().findByRole('alert')).toHaveTextContent(suppliersErrorMessages.conflict);
    expect(createDialog()).toBeVisible();
    expect(createScope().getByLabelText('Nombre')).toHaveValue('Baterías del Norte');
    expect(createScope().getByLabelText('Contacto')).toHaveValue('Llamar al 4455-1122');
    expect(h.writes()).toHaveLength(1);
    expect(h.listReads()).toHaveLength(1);
  });

  it('opens the create drawer, traps focus, closes with Escape, backdrop and Cancelar, and restores focus', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nuevo proveedor' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = createDialog();
    const close = within(dialog).getByRole('button', { name: 'Cerrar' });
    const submit = within(dialog).getByRole('button', { name: 'Crear proveedor' });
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
    const trigger = screen.getByRole('button', { name: 'Nuevo proveedor' });
    const dialog = openCreate();
    typeCreate();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear proveedor' }));
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Crear proveedor' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).toBeVisible();
    resolveCreate(json(created, 201));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Proveedor #11 creado: Baterías del Sur.')).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('edits a listed supplier in the drawer, then re-reads', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Editar Baterías del Sur' }));
    const dialog = editDialog();
    const editor = within(dialog);
    expect(editor.getByLabelText('Nuevo nombre')).toHaveFocus();
    expect(editor.getByText(/Proveedor activo · 2 productos/)).toBeInTheDocument();
    expect(editor.getByLabelText('Nuevo nombre')).toHaveValue('Baterías del Sur');
    expect(editor.getByLabelText('Contacto')).toHaveValue('Llamar al 4455-1122');
    fireEvent.change(editor.getByLabelText('Nuevo nombre'), { target: { value: 'Baterías del Norte' } });
    fireEvent.change(editor.getByLabelText('Contacto'), { target: { value: 'Llamar al 4000-0000' } });
    fireEvent.click(editor.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/suppliers/3');
    expect(h.writes()[0].init).toMatchObject({ method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      name: 'Baterías del Norte', contact: 'Llamar al 4000-0000',
    });
    expect(await screen.findByText('Proveedor #3 actualizado: Baterías del Norte.')).toBeInTheDocument();
    await waitFor(() => expect(h.listReads()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps the edit draft when the server refuses the new name', async () => {
    const h = harness({ edit: () => json('{"error":"conflict"}', 409) });
    await ready(h);
    fireEvent.click(within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Editar Baterías del Sur' }));
    const editor = within(editDialog());
    fireEvent.change(editor.getByLabelText('Nuevo nombre'), { target: { value: 'Repuestos Viejos' } });
    fireEvent.click(editor.getByRole('button', { name: 'Guardar cambios' }));
    expect(await editor.findByRole('alert')).toHaveTextContent(suppliersErrorMessages.conflict);
    expect(editor.getByLabelText('Nuevo nombre')).toHaveValue('Repuestos Viejos');
    expect(editor.getByLabelText('Contacto')).toHaveValue('Llamar al 4455-1122');
    expect(editDialog()).toBeVisible();
    expect(h.writes()).toHaveLength(1);
    expect(h.listReads()).toHaveLength(1);
  });

  it('retires only after a confirmation modal that explains Ingresos and the documents', async () => {
    let reads = 0;
    // The retired supplier no longer answers the listing: the server excludes it.
    const h = harness({ page: () => { reads += 1; return reads === 1 ? json(listBody()) : json(listBody([], 0)); } });
    await ready(h);
    fireEvent.click(within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Retirar Baterías del Sur' }));
    const confirmation = within(retireDialog());
    expect(retireDialog()).toHaveTextContent(/Ingresos/);
    expect(retireDialog()).toHaveTextContent(/documentos/i);
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(confirmation.getByRole('button', { name: 'Confirmar retiro' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/suppliers/3');
    expect(h.writes()[0].init).toMatchObject({ method: 'DELETE', headers: { 'X-CSRF-Token': csrf } });
    expect(await screen.findByText('Proveedor #3 retirado. Deja de estar disponible en Ingresos y sus documentos ya registrados se siguen leyendo.'))
      .toBeInTheDocument();
    expect(screen.queryAllByRole('row').some(row => (row.textContent ?? '').startsWith('Baterías del Sur'))).toBe(false);
    await waitFor(() => expect(h.listReads()).toHaveLength(2));
  });

  it('traps focus in the retire confirmation, closes with Escape and backdrop, and locks dismissal while busy', async () => {
    let resolveDelete!: (response: Response) => void;
    const h = harness({ retire: () => new Promise<Response>(resolve => { resolveDelete = resolve; }) });
    await ready(h);
    const trigger = within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Retirar Baterías del Sur' });
    trigger.focus();
    fireEvent.click(trigger);
    let dialog = retireDialog();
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
    dialog = retireDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar retiro' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true'));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirmar retiro' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(retireDialog()).toBeVisible();
    resolveDelete(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Proveedor #3 retirado. Deja de estar disponible en Ingresos y sus documentos ya registrados se siguen leyendo.'))
      .toBeInTheDocument();
  });

  it.each([
    ['conflict', /nombre|modificar/i],
    ['not_found', /no existe/i],
  ])('shows the %s refusal as its own message and keeps the supplier', async (code, wording) => {
    const h = harness({ retire: () => json(JSON.stringify({ error: code }), code === 'not_found' ? 404 : 409) });
    await ready(h);
    fireEvent.click(within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Retirar Baterías del Sur' }));
    fireEvent.click(within(retireDialog()).getByRole('button', { name: 'Confirmar retiro' }));
    const alert = await listing().findByRole('alert');
    expect(alert).toHaveTextContent(suppliersErrorMessages[code as keyof typeof suppliersErrorMessages]);
    expect(alert.textContent).toMatch(wording);
    expect(alert.textContent).not.toBe(suppliersErrorMessages.invalid_response);
    expect(rowOf('Baterías del Sur')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(h.listReads()).toHaveLength(1);
  });

  it('shows the assigned entries first, then the available catalogue with search, type and a 100-row pager', async () => {
    const h = harness({
      offers: () => json(detailBody({ offers: [batteryEntry, thirdEntry], kinds: ['battery', 'other'] })),
    });
    await ready(h);
    const trigger = within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Asignar productos a Baterías del Sur' });
    fireEvent.click(trigger);
    const dialog = offerDialog();
    const editor = within(dialog);
    expect(editor.getByText(/Proveedor activo · Llamar al 4455-1122/)).toBeInTheDocument();
    expect(editor.getByLabelText('Buscar en el catálogo')).toHaveFocus();
    const assigned = editor.getByRole('heading', { name: 'Asignados' });
    const available = editor.getByRole('heading', { name: 'Catálogo disponible' });
    expect(assigned.compareDocumentPosition(available) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(editor.getByText('Productos asignados: 2')).toBeInTheDocument());
    expect(h.detailReads()[0].url).toBe('/api/suppliers/3');
    expect(h.catalogReads()[0].url).toBe('/api/suppliers/catalog?page=1&page_size=10&supplier_id=3');
    // The assigned entries arrive checked in the first section; the available list excludes them.
    expect(editor.getByLabelText('Ofrecer Willard 12N24')).toBeChecked();
    expect(editor.getByLabelText('Ofrecer Agua acidulada')).toBeChecked();
    expect(editor.getByLabelText('Ofrecer Agua destilada')).not.toBeChecked();
    expect(editor.getByText('2 productos')).toBeInTheDocument();
    expect(editor.getByText('3 entradas')).toBeInTheDocument();
    // Adding and removing are local: nothing is written until the whole set is saved.
    fireEvent.click(editor.getByLabelText('Ofrecer Agua destilada'));
    expect(editor.getByText('Productos asignados: 3')).toBeInTheDocument();
    fireEvent.click(editor.getByLabelText('Ofrecer Agua acidulada'));
    expect(editor.getByText('Productos asignados: 2')).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
    const select = editor.getByLabelText('Resultados por página');
    expect([...select.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
    fireEvent.click(editor.getByRole('button', { name: 'Guardar asignación' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/suppliers/3/offers');
    expect(write.init).toMatchObject({ method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(write.init.body))).toEqual({ catalog_entry_ids: [7, 13] });
    expect(await screen.findByText('Proveedor #3 actualizado: ofrece 2 productos.')).toBeInTheDocument();
    await waitFor(() => expect(h.detailReads()).toHaveLength(2));
    expect(h.catalogReads()).toHaveLength(1);
  });

  it('reads the assignable catalogue again with the search, the type and the page the operator chose', async () => {
    const h = harness({
      catalog: (url) => {
        const params = pageOf(url);
        const page = Number(params.get('page') ?? 1);
        const pageSize = Number(params.get('page_size') ?? 10);
        return json(catalogBody(page === 1 ? [batteryEntry, thirdEntry] : [], page, pageSize, 24));
      },
    });
    await ready(h);
    fireEvent.click(within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Asignar productos a Baterías del Sur' }));
    const dialog = offerDialog();
    const editor = within(dialog);
    await waitFor(() => expect(h.catalogReads()).toHaveLength(1));
    fireEvent.change(editor.getByLabelText('Buscar en el catálogo'), { target: { value: 'Willard' } });
    await waitFor(() => expect(h.catalogReads().at(-1)?.url)
      .toBe('/api/suppliers/catalog?search=Willard&page=1&page_size=10&supplier_id=3'));
    fireEvent.change(editor.getByLabelText('Tipo de producto'), { target: { value: 'battery' } });
    await waitFor(() => expect(h.catalogReads().at(-1)?.url)
      .toBe('/api/suppliers/catalog?kind=battery&search=Willard&page=1&page_size=10&supplier_id=3'));
    await waitFor(() => expect(editor.getByRole('button', { name: 'Siguiente página' })).toBeEnabled());
    fireEvent.click(editor.getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.catalogReads().at(-1)?.url)
      .toBe('/api/suppliers/catalog?kind=battery&search=Willard&page=2&page_size=10&supplier_id=3'));
    fireEvent.change(editor.getByLabelText('Resultados por página'), { target: { value: '100' } });
    await waitFor(() => expect(h.catalogReads().at(-1)?.url)
      .toBe('/api/suppliers/catalog?kind=battery&search=Willard&page=1&page_size=100&supplier_id=3'));
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps the assignment draft when the server refuses the set', async () => {
    const h = harness({ offers: () => json('{"error":"conflict"}', 409) });
    await ready(h);
    fireEvent.click(within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Asignar productos a Baterías del Sur' }));
    const editor = within(offerDialog());
    await waitFor(() => expect(editor.getByText('Productos asignados: 2')).toBeInTheDocument());
    fireEvent.click(editor.getByLabelText('Ofrecer Agua destilada'));
    fireEvent.click(editor.getByRole('button', { name: 'Guardar asignación' }));
    expect(await editor.findByRole('alert')).toHaveTextContent(suppliersErrorMessages.conflict);
    // The selected set is still the operator's draft, not the server's old one.
    expect(editor.getByText('Productos asignados: 3')).toBeInTheDocument();
    expect(editor.getByLabelText('Ofrecer Agua destilada')).toBeChecked();
    expect(h.writes()).toHaveLength(1);
    expect(h.detailReads()).toHaveLength(1);
  });

  it('saves an empty set and says that removing a product never erases a document', async () => {
    const h = harness({ offers: () => json(detailBody({ offers: [], kinds: [] })) });
    await ready(h);
    fireEvent.click(within(rowOf('Baterías del Sur')).getByRole('button', { name: 'Asignar productos a Baterías del Sur' }));
    const editor = within(offerDialog());
    await waitFor(() => expect(editor.getByText('Productos asignados: 2')).toBeInTheDocument());
    expect(editor.getByText(/no borra los ingresos ya registrados/i)).toBeInTheDocument();
    fireEvent.click(editor.getByLabelText('Ofrecer Willard 12N24'));
    fireEvent.click(editor.getByLabelText('Ofrecer Agua acidulada'));
    expect(editor.getByText('Productos asignados: 0')).toBeInTheDocument();
    fireEvent.click(editor.getByRole('button', { name: 'Guardar asignación' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({ catalog_entry_ids: [] });
  });

  it('shows the empty state for filters without results and clears them back to page 1', async () => {
    const h = harness({
      page: (url) => {
        const params = pageOf(url);
        const page = Number(params.get('page') ?? 1);
        const pageSize = Number(params.get('page_size') ?? 10);
        if (params.get('search') === 'nada' || params.get('status') === 'retired') {
          return json(listBody([], 0, 1, pageSize));
        }
        return json(listBody([supplierRow()], 1, page, pageSize));
      },
    });
    await ready(h);
    fireEvent.change(listing().getByLabelText('Buscar proveedor'), { target: { value: 'nada' } });
    const empty = await screen.findByRole('region', { name: 'Estado sin resultados' });
    expect(empty).toHaveTextContent('Sin proveedores para esta consulta.');
    expect(empty).toHaveTextContent('Limpiar filtros');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(listing().getByText('Mostrando 0–0 de 0 proveedores')).toBeInTheDocument();
    fireEvent.click(within(empty).getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => expect(h.listReads().at(-1)?.url).toBe('/api/suppliers?page=1&page_size=10'));
    expect(listing().getByLabelText('Buscar proveedor')).toHaveValue('');
    expect(listing().getByLabelText('Estado')).toHaveValue('');
    await screen.findByRole('table');
  });

  it('reports an unavailable listing and reads it again on demand', async () => {
    let failing = true;
    const h = harness({ page: () => failing ? json('{"error":"service_unavailable"}', 503) : json(listBody()) });
    render(<CatalogSuppliers csrf={csrf} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(suppliersListUnavailable);
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar proveedores' }));
    await screen.findByText('Baterías del Sur');
    expect(h.listReads()).toHaveLength(2);
  });

  it.each([
    ['forbidden', 403],
    ['unauthenticated', 401],
  ])('shows the %s authority refusal with the words the other catalogue screens use', async (code, status) => {
    const h = harness({ page: () => json(JSON.stringify({ error: code }), status) });
    render(<CatalogSuppliers csrf={csrf} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      suppliersErrorMessages[code as keyof typeof suppliersErrorMessages]);
  });
});
