import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CatalogBatteries from './CatalogBatteries';
import {
  catalogBatteriesErrorMessages, catalogBatteriesListUnavailable, catalogBatteryCapacityMessage,
  catalogBatteryNameMessage, catalogBatteryPolarityMessage, catalogBatteryPricingHint, catalogBatteryUnsellableLabel,
} from './catalogBatteriesModel';

const csrf = 'c'.repeat(43);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const price = (branch: number) => ({
  branch_location_id: branch, min_price: '85000.00', suggested_price: '96000.00',
  updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1, updated_by_display_name: 'Almacén',
});
const priced = { kind: 'battery', catalog_entry_id: 96, brand: 'TOYO', model: 'NS40ZL', capacity_ah: '45',
  polarities: ['L', 'R'], cells: [], prices: [price(2)] };
const unpriced = { kind: 'battery', catalog_entry_id: 97, brand: 'CAR', model: 'NS60', capacity_ah: '60',
  polarities: ['L'], cells: [], prices: [] };
const pageBody = (batteries: readonly unknown[] = [priced, unpriced], total = 97) => JSON.stringify({
  branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
  rows: batteries, page: 1, page_size: 10, total,
});
const created = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 98, brand: 'HYBRID', model: 'BT54L', capacity_ah: '54',
  variants: [{ id: 195, polarity: 'L' }, { id: 196, polarity: 'R' }], priced_branches: 0, ...overrides,
});
const edited = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 96, brand: 'TOYO', model: 'NS40ZL', capacity_ah: '45.5',
  variants: [{ id: 191, polarity: 'L' }, { id: 192, polarity: 'R' }], priced_branches: 1, ...overrides,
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
    if (url.startsWith('/api/catalog/prices?')) return options.page?.(url) ?? json(pageBody());
    if (url === '/api/catalog/batteries' && method === 'POST') {
      return options.create?.(String(init.body)) ?? json(created(), 201);
    }
    const match = /^\/api\/catalog\/batteries\/(\d+)$/.exec(url);
    if (match && method === 'PATCH') return options.edit?.(match[1], String(init.body)) ?? json(edited());
    if (match && method === 'DELETE') return options.archive?.(match[1]) ?? new Response(null, { status: 204 });
    throw new Error('Unexpected mocked URL: ' + method + ' ' + url);
  });
  return {
    fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/catalog/prices?')),
    writes: () => calls.filter(call => call.init.method !== undefined && call.init.method !== 'GET'),
  };
}
const tableReads = (h: ReturnType<typeof harness>) =>
  h.reads().filter(call => !/[?&]page_size=100(?:&|$)/.test(call.url));
const optionsPageBody = (page: number, total: number, rows: readonly unknown[]) => JSON.stringify({
  branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
  rows, page, page_size: 100, total,
});

const rowOf = (label: string) => screen.getAllByRole('row')
  .find(row => row.hasAttribute('data-battery-id') && (row.textContent ?? '').startsWith(label))!;
const listing = () => within(screen.getByRole('region', { name: 'Baterías' }));
const createDialog = () => within(screen.getByRole('dialog', { name: 'Nueva batería' }));
const openCreate = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Nueva batería' }));
  return screen.getByRole('dialog', { name: 'Nueva batería' });
};
const typeCreate = (values: { brand: string; model: string; capacity: string; polarities?: readonly string[] }) => {
  const dialog = createDialog();
  fireEvent.change(dialog.getByLabelText('Marca'), { target: { value: values.brand } });
  fireEvent.change(dialog.getByLabelText('Modelo'), { target: { value: values.model } });
  fireEvent.change(dialog.getByLabelText('Capacidad (Ah)'), { target: { value: values.capacity } });
  for (const polarity of values.polarities ?? []) {
    fireEvent.click(dialog.getByRole('checkbox', { name: `Polaridad ${polarity}` }));
  }
};
async function ready(h: ReturnType<typeof harness>) {
  render(<CatalogBatteries csrf={csrf} fetcher={h.fetcher} />);
  await screen.findByRole('table');
}

describe('the catalogue battery screen', () => {
  it('lists the batteries with their variants and marks the unpriced one as not sellable', async () => {
    const h = harness();
    await ready(h);
    expect(h.reads()[0].url).toBe('/api/catalog/prices?kind=battery&page=1&page_size=10');
    expect(h.reads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    const toyo = rowOf('TOYO NS40ZL');
    expect(within(toyo).getByText('45 Ah')).toBeInTheDocument();
    expect(within(toyo).getByText('L')).toBeInTheDocument();
    expect(within(toyo).getByText('R')).toBeInTheDocument();
    expect(within(toyo).getByText('Con precio en 1 sucursal')).toBeInTheDocument();
    expect(within(toyo).queryByText(catalogBatteryUnsellableLabel)).not.toBeInTheDocument();
    // The battery exists but it is not sellable: the screen says so and names the price screen.
    const car = rowOf('CAR NS60');
    expect(within(car).getByText(catalogBatteryUnsellableLabel)).toBeInTheDocument();
    expect(within(car).getByText(catalogBatteryPricingHint)).toBeInTheDocument();
    expect(within(car).queryByText(/Con precio/)).not.toBeInTheDocument();
    // Nothing is written until the operator asks for it.
    expect(h.writes()).toHaveLength(0);
    expect(listing().getByText('Mostrando 1–2 de 97 baterías')).toBeInTheDocument();
    expect(listing().getByText('97 baterías')).toBeInTheDocument();
    // Data the listing does not publish is not invented as a column or a line.
    expect(screen.queryByRole('columnheader', { name: 'Variantes' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Actualizada/)).not.toBeInTheDocument();
  });

  it('offers the create, edit and archive affordances of every listed battery', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByRole('button', { name: 'Nueva batería' })).toBeInTheDocument();
    expect(within(rowOf('TOYO NS40ZL')).getByRole('button', { name: 'Editar TOYO NS40ZL' })).toBeInTheDocument();
    expect(within(rowOf('TOYO NS40ZL')).getByRole('button', { name: 'Retirar TOYO NS40ZL' })).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
  });

  it('creates once with brand, model, capacity and at least one polarity, then re-reads', async () => {
    const h = harness();
    await ready(h);
    openCreate();
    typeCreate({ brand: 'HYBRID', model: 'BT54L', capacity: '054.0', polarities: ['L', 'R'] });
    fireEvent.click(createDialog().getByRole('button', { name: 'Crear batería' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/catalog/batteries');
    expect(write.init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(write.init.body))).toEqual({
      brand: 'HYBRID', model: 'BT54L', capacity_ah: '54', polarities: ['L', 'R'],
    });
    // The allocated identity comes from the server response, and the list is re-read.
    expect(await screen.findByText(/Batería #98 creada con las variantes #195 L · #196 R\./)).toBeInTheDocument();
    expect(screen.getByText(/Todavía no es vendible: sin precio en ninguna sucursal\./)).toBeInTheDocument();
    // The same hint also stands in the unpriced row; the notice carries it too.
    expect(screen.getByText(/Batería #98 creada/).closest('p')).toHaveTextContent(catalogBatteryPricingHint);
    await waitFor(() => expect(tableReads(h)).toHaveLength(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    openCreate();
    expect(createDialog().getByLabelText('Marca')).toHaveValue('');
    expect(createDialog().getByLabelText('Modelo')).toHaveValue('');
    expect(createDialog().getByLabelText('Capacidad (Ah)')).toHaveValue('');
    expect(createDialog().getByRole('checkbox', { name: 'Polaridad L' })).not.toBeChecked();
  });

  it('keeps the create draft when the server refuses the battery', async () => {
    const h = harness({ create: () => json('{"error":"conflict"}', 409) });
    await ready(h);
    openCreate();
    typeCreate({ brand: 'TOYO', model: 'NS40ZL', capacity: '45', polarities: ['L'] });
    fireEvent.click(createDialog().getByRole('button', { name: 'Crear batería' }));
    expect(await createDialog().findByRole('alert')).toHaveTextContent(catalogBatteriesErrorMessages.conflict);
    const dialog = createDialog();
    expect(dialog.getByLabelText('Marca')).toHaveValue('TOYO');
    expect(dialog.getByLabelText('Modelo')).toHaveValue('NS40ZL');
    expect(dialog.getByLabelText('Capacidad (Ah)')).toHaveValue('45');
    expect(dialog.getByRole('checkbox', { name: 'Polaridad L' })).toBeChecked();
    expect(h.writes()).toHaveLength(1);
    expect(tableReads(h)).toHaveLength(1);
  });

  it('mirrors the create rules before writing anything', async () => {
    const h = harness();
    await ready(h);
    openCreate();
    typeCreate({ brand: 'HYBRID', model: 'BT54L', capacity: '54' });
    fireEvent.click(createDialog().getByRole('button', { name: 'Crear batería' }));
    expect(createDialog().getByRole('alert')).toHaveTextContent(catalogBatteryPolarityMessage);
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(createDialog().getByRole('checkbox', { name: 'Polaridad L' }));
    fireEvent.change(createDialog().getByLabelText('Marca'), { target: { value: '' } });
    fireEvent.click(createDialog().getByRole('button', { name: 'Crear batería' }));
    expect(createDialog().getByRole('alert')).toHaveTextContent(catalogBatteryNameMessage);
    fireEvent.change(createDialog().getByLabelText('Marca'), { target: { value: 'HYBRID' } });
    fireEvent.change(createDialog().getByLabelText('Capacidad (Ah)'), { target: { value: '0' } });
    fireEvent.click(createDialog().getByRole('button', { name: 'Crear batería' }));
    expect(createDialog().getByRole('alert')).toHaveTextContent(catalogBatteryCapacityMessage);
    expect(h.writes()).toHaveLength(0);
  });

  it('edits the complete identity of a listed battery and re-reads', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(rowOf('TOYO NS40ZL')).getByRole('button', { name: 'Editar TOYO NS40ZL' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Editar TOYO NS40ZL' }));
    expect(dialog.getByLabelText('Nueva marca')).toHaveValue('TOYO');
    expect(dialog.getByLabelText('Nuevo modelo')).toHaveValue('NS40ZL');
    expect(dialog.getByLabelText('Nueva capacidad (Ah)')).toHaveValue('45');
    // The variants are the database's identities: the edit never changes them.
    expect(dialog.getByText(/Variantes: L · R · no cambian al editar la identidad/)).toBeInTheDocument();
    expect(dialog.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Nueva capacidad (Ah)'), { target: { value: '45.5' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/catalog/batteries/96');
    expect(h.writes()[0].init).toMatchObject({ method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({ brand: 'TOYO', model: 'NS40ZL', capacity_ah: '45.5' });
    expect(await screen.findByText('Batería #96 actualizada: TOYO NS40ZL · 45.5 Ah.')).toBeInTheDocument();
    await waitFor(() => expect(tableReads(h)).toHaveLength(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the edit draft when the server refuses the identity', async () => {
    const h = harness({ edit: () => json('{"error":"conflict"}', 409) });
    await ready(h);
    fireEvent.click(within(rowOf('TOYO NS40ZL')).getByRole('button', { name: 'Editar TOYO NS40ZL' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Editar TOYO NS40ZL' }));
    fireEvent.change(dialog.getByLabelText('Nuevo modelo'), { target: { value: 'NS40ZR' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar cambios' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(catalogBatteriesErrorMessages.conflict);
    expect(dialog.getByLabelText('Nuevo modelo')).toHaveValue('NS40ZR');
    expect(dialog.getByLabelText('Nueva capacidad (Ah)')).toHaveValue('45');
    expect(h.writes()).toHaveLength(1);
  });

  it('opens the create drawer from the heading action, traps focus and closes without writing', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nueva batería' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Nueva batería' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const close = within(dialog).getByRole('button', { name: 'Cerrar' });
    const submit = within(dialog).getByRole('button', { name: 'Crear batería' });
    expect(close).toHaveFocus();
    submit.focus();
    fireEvent.keyDown(submit, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(submit).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    const backdrop = screen.getByRole('dialog').parentElement!;
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('marks the edit drawer aria-busy during save and refuses dismissal while the write is in flight', async () => {
    let resolveEdit!: (response: Response) => void;
    const h = harness({ edit: () => new Promise<Response>(resolve => { resolveEdit = resolve; }) });
    await ready(h);
    const trigger = within(rowOf('TOYO NS40ZL')).getByRole('button', { name: 'Editar TOYO NS40ZL' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Editar TOYO NS40ZL' });
    expect(dialog).toHaveAttribute('aria-busy', 'false');
    fireEvent.change(within(dialog).getByLabelText('Nueva capacidad (Ah)'), { target: { value: '45.5' } });
    const save = within(dialog).getByRole('button', { name: 'Guardar cambios' });
    fireEvent.click(save);
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(save).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).toBeVisible();
    resolveEdit(json(edited()));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Batería #96 actualizada: TOYO NS40ZL · 45.5 Ah.')).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('marks the create drawer aria-busy during save and refuses dismissal while the write is in flight', async () => {
    let resolveCreate!: (response: Response) => void;
    const h = harness({ create: () => new Promise<Response>(resolve => { resolveCreate = resolve; }) });
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Nueva batería' });
    trigger.focus();
    fireEvent.click(trigger);
    typeCreate({ brand: 'HYBRID', model: 'BT54L', capacity: '54', polarities: ['L', 'R'] });
    const dialog = screen.getByRole('dialog', { name: 'Nueva batería' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear batería' }));
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'true'));
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Crear batería' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).toBeVisible();
    resolveCreate(json(created(), 201));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(/Batería #98 creada/)).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('archives only after a confirmation and removes the retired battery from the list', async () => {
    let release = () => {};
    const pendingRead = new Promise<Response>(resolve => { release = () => resolve(json(pageBody([unpriced], 96))); });
    let reads = 0;
    const h = harness({ page: (url) => {
      if (url.includes('page_size=100')) return json(optionsPageBody(1, 0, []));
      reads += 1;
      return reads === 1 ? json(pageBody()) : pendingRead;
    } });
    await ready(h);
    fireEvent.click(within(rowOf('TOYO NS40ZL')).getByRole('button', { name: 'Retirar TOYO NS40ZL' }));
    const confirmation = within(screen.getByRole('dialog', { name: 'Retirar TOYO NS40ZL' }));
    expect(confirmation.getByText('La batería sale del catálogo y deja de ofrecerse en el punto de venta.'))
      .toBeInTheDocument();
    expect(confirmation.getByText(/no se puede volver a activar/i)).toBeInTheDocument();
    expect(confirmation.getByText(/retirar no borra el historial/i)).toBeInTheDocument();
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(confirmation.getByRole('button', { name: 'Retirar batería' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(h.writes()[0].url).toBe('/api/catalog/batteries/96');
    expect(h.writes()[0].init).toMatchObject({ method: 'DELETE', headers: { 'X-CSRF-Token': csrf } });
    // The 204 is the retirement: the row leaves the editable list before the re-read.
    expect(await screen.findByText('Batería #96 archivada. No se puede volver a activar y deja de aparecer en el catálogo.'))
      .toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getAllByRole('row').some(row => (row.textContent ?? '').startsWith('TOYO NS40ZL'))).toBe(false);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Baterías' })).toHaveFocus());
    release();
    await waitFor(() => expect(tableReads(h)).toHaveLength(2));
  });

  it('traps focus in the retire confirmation, closes with Escape and backdrop, and locks dismissal while busy', async () => {
    let resolveDelete!: (response: Response) => void;
    const h = harness({ archive: () => new Promise<Response>(resolve => { resolveDelete = resolve; }) });
    await ready(h);
    const trigger = within(rowOf('TOYO NS40ZL')).getByRole('button', { name: 'Retirar TOYO NS40ZL' });
    trigger.focus();
    fireEvent.click(trigger);
    let dialog = screen.getByRole('dialog', { name: 'Retirar TOYO NS40ZL' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancelar' });
    const confirm = within(dialog).getByRole('button', { name: 'Retirar batería' });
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
    dialog = screen.getByRole('dialog', { name: 'Retirar TOYO NS40ZL' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retirar batería' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true'));
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retirar batería' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(screen.getByRole('dialog', { name: 'Retirar TOYO NS40ZL' })).toBeVisible();
    resolveDelete(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Batería #96 archivada. No se puede volver a activar y deja de aparecer en el catálogo.')).toBeInTheDocument();
  });

  it.each([
    ['catalog_battery_has_stock', /stock|existencias/i],
    ['catalog_battery_has_pending', /transferencia/i],
    ['conflict', /marca y modelo/i],
  ])('shows the %s refusal as its own message and keeps the battery', async (code, wording) => {
    const h = harness({ archive: () => json(JSON.stringify({ error: code }), 409) });
    await ready(h);
    fireEvent.click(within(rowOf('CAR NS60')).getByRole('button', { name: 'Retirar CAR NS60' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Retirar CAR NS60' }))
      .getByRole('button', { name: 'Retirar batería' }));
    const alert = await listing().findByRole('alert');
    expect(alert).toHaveTextContent(catalogBatteriesErrorMessages[code as keyof typeof catalogBatteriesErrorMessages]);
    expect(alert.textContent).toMatch(wording);
    expect(alert.textContent).not.toBe(catalogBatteriesErrorMessages.invalid_response);
    expect(rowOf('CAR NS60')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(tableReads(h)).toHaveLength(1);
  });

  it('reports an unavailable listing and reads it again on demand', async () => {
    let failing = true;
    const h = harness({ page: () => failing ? json('{"error":"service_unavailable"}', 503) : json(pageBody()) });
    render(<CatalogBatteries csrf={csrf} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(catalogBatteriesListUnavailable);
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar catálogo' }));
    await screen.findByText('TOYO NS40ZL');
    expect(tableReads(h)).toHaveLength(2);
  });

  it('keeps the read contract in the query when the page changes', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(listing().getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(tableReads(h)).toHaveLength(2));
    expect(tableReads(h)[1].url).toBe('/api/catalog/prices?kind=battery&page=2&page_size=10');
    fireEvent.change(listing().getByLabelText('Buscar marca o modelo'), { target: { value: 'NS40' } });
    await waitFor(() => expect(tableReads(h).at(-1)?.url).toBe('/api/catalog/prices?kind=battery&search=NS40&page=1&page_size=10'));
    expect(h.writes()).toHaveLength(0);
  });

  it('filters by brand and capacity, sends them in the strict query and reflects the selection', async () => {
    const h = harness({ page: (url) => {
      const params = new URL(url, 'http://localhost').searchParams;
      return json(JSON.stringify({
        branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
        rows: [priced, unpriced], page: Number(params.get('page')), page_size: Number(params.get('page_size')), total: 97,
      }));
    } });
    await ready(h);
    expect([...screen.getByLabelText('Marca').querySelectorAll('option')].map(option => option.value))
      .toEqual(['', 'CAR', 'TOYO']);
    expect([...screen.getByLabelText('Capacidad').querySelectorAll('option')].map(option => option.value))
      .toEqual(['', '45', '60']);
    fireEvent.click(listing().getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(tableReads(h).at(-1)?.url).toBe('/api/catalog/prices?kind=battery&page=2&page_size=10'));
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'TOYO' } });
    await waitFor(() => expect(tableReads(h).at(-1)?.url)
      .toBe('/api/catalog/prices?kind=battery&brand=TOYO&page=1&page_size=10'));
    expect(screen.getByLabelText('Marca')).toHaveValue('TOYO');
    fireEvent.change(screen.getByLabelText('Capacidad'), { target: { value: '45' } });
    await waitFor(() => expect(tableReads(h).at(-1)?.url)
      .toBe('/api/catalog/prices?kind=battery&brand=TOYO&capacity=45&page=1&page_size=10'));
    expect(screen.getByLabelText('Marca')).toHaveValue('TOYO');
    expect(screen.getByLabelText('Capacidad')).toHaveValue('45');
    expect(h.writes()).toHaveLength(0);
  });

  it('offers page sizes 10, 25, 50 and 100 and reads up to 100 rows', async () => {
    const pageFor = (url: string) => {
      const params = new URL(url, 'http://localhost').searchParams;
      return json(JSON.stringify({
        branches: [{ id: 2, name: 'Sucursal A' }], rows: [priced, unpriced],
        page: Number(params.get('page')), page_size: Number(params.get('page_size')), total: 97,
      }));
    };
    const h = harness({ page: pageFor });
    await ready(h);
    const select = screen.getByLabelText('Baterías por página');
    expect([...select.children].map(option => option.textContent)).toEqual(['10', '25', '50', '100']);
    fireEvent.change(select, { target: { value: '100' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/catalog/prices?kind=battery&page=1&page_size=100'));
    expect(screen.getByLabelText('Baterías por página')).toHaveValue('100');
    expect(screen.getByText('Mostrando 1–2 de 97 baterías')).toBeInTheDocument();
    const reads = h.reads().length;
    fireEvent.change(select, { target: { value: '7' } });
    expect(h.reads()).toHaveLength(reads);
  });

  it('shows the empty state with the artboard copy and clears active filters back to page 1', async () => {
    const h = harness({ page: (url) => {
      const params = new URL(url, 'http://localhost').searchParams;
      if (url.includes('brand=TOYO')) return json(pageBody([], 0));
      return json(JSON.stringify({
        branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
        rows: [priced, unpriced], page: Number(params.get('page')), page_size: Number(params.get('page_size')), total: 97,
      }));
    } });
    await ready(h);
    fireEvent.click(listing().getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(tableReads(h)).toHaveLength(2));
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'TOYO' } });
    const empty = await screen.findByRole('region', { name: 'Estado sin resultados' });
    expect(empty).toHaveTextContent('«Sin baterías para TOYO».');
    expect(empty).not.toHaveTextContent('«Sin baterías para «');
    expect(within(empty).getByRole('button', { name: 'Limpiar filtros' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Mostrando 0–0 de 0 baterías')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Capacidad'), { target: { value: '45' } });
    await waitFor(() => expect(tableReads(h).at(-1)?.url)
      .toBe('/api/catalog/prices?kind=battery&brand=TOYO&capacity=45&page=1&page_size=10'));
    const withCapacity = await screen.findByRole('region', { name: 'Estado sin resultados' });
    expect(withCapacity).toHaveTextContent('«Sin baterías para TOYO de 45 Ah».');
    expect(withCapacity).not.toHaveTextContent('«Sin baterías para «');
    fireEvent.click(within(withCapacity).getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => expect(tableReads(h).at(-1)?.url).toBe('/api/catalog/prices?kind=battery&page=1&page_size=10'));
    expect(screen.getByLabelText('Buscar marca o modelo')).toHaveValue('');
    expect(screen.getByLabelText('Marca')).toHaveValue('');
    expect(screen.getByLabelText('Capacidad')).toHaveValue('');
    await screen.findByRole('table');
  });

  it('shows the plain empty state without an action when the active catalogue has no batteries', async () => {
    const h = harness({ page: () => json(pageBody([], 0)) });
    render(<CatalogBatteries csrf={csrf} fetcher={h.fetcher} />);
    const empty = await screen.findByRole('region', { name: 'Estado sin resultados' });
    expect(empty).toHaveTextContent('Sin baterías para esta consulta.');
    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).not.toBeInTheDocument();
    expect(screen.getByText('Mostrando 0–0 de 0 baterías')).toBeInTheDocument();
  });

  it('loads brand and capacity options beyond the current page by iterating unfiltered 100-row pages', async () => {
    const optionRows: Record<number, readonly unknown[]> = {
      1: [{ ...priced, catalog_entry_id: 301, brand: 'ALFA', model: 'A1', capacity_ah: '30', polarities: ['L'], prices: [] }],
      2: [{ ...priced, catalog_entry_id: 302, brand: 'ZETA', model: 'Z1', capacity_ah: '90', polarities: ['R'], prices: [] }],
    };
    const h = harness({ page: (url) => {
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.get('page_size') === '100' && !params.has('search')
        && !params.has('brand') && !params.has('capacity')) {
        const page = Number(params.get('page'));
        return json(optionsPageBody(page, 120, optionRows[page] ?? []));
      }
      return json(JSON.stringify({
        branches: [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
        rows: [priced], page: Number(params.get('page')), page_size: Number(params.get('page_size')), total: 120,
      }));
    } });
    await ready(h);
    const brandValues = () => [...screen.getByLabelText('Marca').querySelectorAll('option')].map(option => option.value);
    const capacityValues = () => [...screen.getByLabelText('Capacidad').querySelectorAll('option')].map(option => option.value);
    await waitFor(() => expect(brandValues()).toEqual(['', 'ALFA', 'TOYO', 'ZETA']));
    expect(capacityValues()).toEqual(['', '30', '45', '90']);
    expect(tableReads(h)[0].url).toBe('/api/catalog/prices?kind=battery&page=1&page_size=10');
    expect(h.reads().filter(call => call.url.includes('page_size=100')).map(call => call.url)).toEqual([
      '/api/catalog/prices?kind=battery&page=1&page_size=100',
      '/api/catalog/prices?kind=battery&page=2&page_size=100',
    ]);
  });

  it('keeps the listing usable when an option page fails and keeps the pages that succeeded', async () => {
    const h = harness({ page: (url) => {
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.get('page_size') === '100' && !params.has('search')
        && !params.has('brand') && !params.has('capacity')) {
        if (params.get('page') === '1') {
          return json(optionsPageBody(1, 150, [{ ...priced, catalog_entry_id: 301, brand: 'ALFA', capacity_ah: '30', prices: [] }]));
        }
        return json('{"error":"service_unavailable"}', 503);
      }
      return json(pageBody());
    } });
    await ready(h);
    await waitFor(() => expect([...screen.getByLabelText('Marca').querySelectorAll('option')]
      .map(option => option.value)).toContain('ALFA'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(rowOf('TOYO NS40ZL')).toBeInTheDocument();
    expect(screen.getByLabelText('Marca')).toHaveValue('');
  });
});
