import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StockEntryCreate from './StockEntryCreate';
import { stockEntryMaxLines } from './stockEntryModel';

afterEach(() => { vi.restoreAllMocks(); });

const csrf = 'c'.repeat(43);
const north = { id: 3, name: 'Proveedor del norte' };
type Polarity = 'L' | 'R';

const batteryRow = (variantID: number, entryID: number, brand: string, model: string, capacity: number,
  polarity: Polarity, stock = 0) => JSON.stringify({
  variant_id: variantID, catalog_entry_id: entryID, kind: 'battery', name: `${brand} · ${model}`,
  detail: `${capacity} Ah · ${polarity}`,
  battery: { brand, model, capacity_ah: String(capacity), polarity }, fields: null, stock,
});
const catalogPage = (items: readonly string[]) => `{"items":[${items.join(',')}],"page_size":500}`;
const ns40zl = [batteryRow(4, 11, 'TOYO', 'NS40ZL', 35, 'L')];
const ns60l = [batteryRow(8, 12, 'TOYO', 'NS60L', 45, 'L')];
const batteryItems = [...ns40zl, ...ns60l];
const catalogReply = (search: string) => new Response(
  catalogPage(search === 'NS60' ? ns60l : batteryItems),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const supplierReply = () => new Response(JSON.stringify({
  suppliers: [{ id: 3, name: north.name, contact: '', retired: false, kinds: ['battery', 'other'], offers: 4 }],
  page: 1, page_size: 50, total_suppliers: 1,
}), { status: 200, headers: { 'Content-Type': 'application/json' } });
const entryReply = () => new Response(JSON.stringify({
  id: 7, location_id: 1, note: '', created_by_account_id: 1, created_at: '2026-05-01T14:20:00Z',
  supplier: north, lines: [{ variant_id: 4, quantity: 2 }, { variant_id: 8, quantity: 3 }], total_units: 5,
}), { status: 201, headers: { 'Content-Type': 'application/json' } });

function harness(options: {
  post?: (init: RequestInit) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/suppliers?')) return supplierReply();
    const catalogue = /^\/api\/suppliers\/(\d+)\/catalog\?/.exec(url);
    if (catalogue) {
      const params = new URL(url, 'http://localhost').searchParams;
      return catalogReply(params.get('search') ?? '');
    }
    if (url === '/api/stock-entries') return options.post ? options.post(init) : entryReply();
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return {
    fetcher,
    posts: () => calls.filter(call => call.url === '/api/stock-entries'),
  };
}

const contextStrip = () => screen.getByRole('region', { name: 'Contexto del documento' });
const catalogPanel = () => screen.getByRole('region', { name: 'Catálogo' });
const documentPanel = () => screen.getByRole('region', { name: 'Documento' });
const supplierSelect = () => within(contextStrip()).getByLabelText('Proveedor') as HTMLSelectElement;
const supplierOption = (name: string) =>
  within(supplierSelect()).getByRole('option', { name: new RegExp(`^${name}`) }) as HTMLOptionElement;
const quantityInput = (name: string) => within(documentPanel()).getByLabelText(`Cantidad de ${name}`) as HTMLInputElement;
const deskConfirm = () => within(documentPanel()).getByRole('button', { name: 'Confirmar ingreso' });

async function chooseSupplier(name = north.name) {
  const select = supplierSelect();
  await waitFor(() => expect(within(select).getByRole('option', { name: new RegExp(`^${name}`) })).toBeInTheDocument());
  fireEvent.change(select, { target: { value: supplierOption(name).value } });
}
function chooseKind(label: 'Baterías' | 'Otros productos') {
  const control = screen.queryByRole('group', { name: 'Tipo de producto del ingreso' });
  if (control === null) throw new Error('the screen offers no kind control');
  fireEvent.click(within(control).getByRole('button', { name: label }));
}
async function ready(h: ReturnType<typeof harness>, options: { note?: string } = {}) {
  render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
  await chooseSupplier();
  chooseKind('Baterías');
  await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
  fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }));
  fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS60L polaridad L' }));
  fireEvent.change(quantityInput('TOYO · NS40ZL polaridad L'), { target: { value: '2' } });
  fireEvent.change(quantityInput('TOYO · NS60L polaridad L'), { target: { value: '3' } });
  if (options.note !== undefined) {
    fireEvent.change(within(documentPanel()).getByLabelText('Nota (opcional)'), { target: { value: options.note } });
  }
}
function openConfirm() {
  const trigger = deskConfirm();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Confirmar ingreso' });
  return { trigger, dialog };
}
const fact = (dialog: HTMLElement, term: string) =>
  within(dialog).getByText(term).closest('div') as HTMLElement;

describe('stock entry confirmation modal', () => {
  it('opens an accessible dialog with supplier, kind, note, review lines, totals and progress without sending', async () => {
    const h = harness();
    await ready(h, { note: 'Remito 0002-00045871' });
    const { dialog } = openConfirm();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const titleID = dialog.getAttribute('aria-labelledby');
    expect(document.getElementById(titleID ?? '')).toHaveTextContent('Confirmar ingreso');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(h.posts()).toHaveLength(0);
    expect(fact(dialog, 'Proveedor')).toHaveTextContent(north.name);
    expect(fact(dialog, 'Proveedor')).toHaveTextContent('Baterías');
    expect(fact(dialog, 'Nota')).toHaveTextContent('Remito 0002-00045871');
    expect(fact(dialog, 'Líneas')).toHaveTextContent('2');
    expect(fact(dialog, 'Líneas')).toHaveTextContent(`máximo ${stockEntryMaxLines}`);
    expect(fact(dialog, 'Unidades')).toHaveTextContent('5');
    const table = within(dialog).getByRole('table', { name: /Líneas del documento/ });
    const row = within(table).getByText('TOYO · NS40ZL').closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('35 Ah · Polaridad L');
    expect(row).toHaveTextContent('2');
    expect(row).toHaveTextContent('Válida');
    const secondRow = within(table).getByText('TOYO · NS60L').closest('tr') as HTMLElement;
    expect(secondRow).toHaveTextContent('3');
    const progress = within(dialog).getByRole('progressbar');
    expect(progress).toHaveAttribute('aria-valuenow', '2');
    expect(progress).toHaveAttribute('aria-valuemax', String(stockEntryMaxLines));
  });

  it('closes with Escape and returns focus to the invoking button without sending', async () => {
    const h = harness();
    await ready(h);
    const { trigger, dialog } = openConfirm();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.posts()).toHaveLength(0);
  });

  it('closes with Volver al documento and with the close button without sending', async () => {
    const h = harness();
    await ready(h);
    const first = openConfirm();
    fireEvent.click(within(first.dialog).getByRole('button', { name: 'Volver al documento' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(first.trigger).toHaveFocus();
    expect(h.posts()).toHaveLength(0);
    const second = openConfirm();
    fireEvent.click(within(second.dialog).getByRole('button', { name: 'Cerrar confirmación de ingreso' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(second.trigger).toHaveFocus();
    expect(h.posts()).toHaveLength(0);
  });

  it('disables the primary and shows the existing Spanish reason when the document is blocked', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(quantityInput('TOYO · NS40ZL polaridad L'), { target: { value: '' } });
    const { dialog } = openConfirm();
    const primary = within(dialog).getByRole('button', { name: 'Confirmar ingreso' });
    expect(primary).toBeDisabled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('No se puede confirmar: el documento tiene 1 problema');
    const reasonID = primary.getAttribute('aria-describedby');
    const reason = document.getElementById(reasonID ?? '');
    expect(reason).toHaveTextContent('Cantidad inválida: ingresá un entero entre 1 y 1.000.000 en cada línea.');
    expect(within(dialog).getByRole('alert'))
      .toHaveTextContent('Cantidad inválida: ingresá un entero entre 1 y 1.000.000 en cada línea.');
  });

  it('posts the document from the modal primary, shows the sending state and closes on success', async () => {
    let resolvePost: (response: Response) => void = () => {};
    const h = harness({ post: () => new Promise<Response>(resolve => { resolvePost = resolve; }) });
    await ready(h, { note: 'Remito 7' });
    const { dialog } = openConfirm();
    const primary = within(dialog).getByRole('button', { name: 'Confirmar ingreso' });
    fireEvent.click(primary);
    expect(h.posts()).toHaveLength(1);
    const payload = JSON.parse(String(h.posts()[0].init.body)) as {
      operation_key: string; supplier_id: number; note: string; lines: { variant_id: number; quantity: number }[];
    };
    expect(payload.supplier_id).toBe(3);
    expect(payload.note).toBe('Remito 7');
    expect(payload.lines).toEqual([{ variant_id: 4, quantity: 2 }, { variant_id: 8, quantity: 3 }]);
    expect(payload.operation_key).toEqual(expect.any(String));
    expect(within(dialog).getByRole('status')).toHaveTextContent('Confirmando ingreso…');
    expect(within(dialog).getByRole('button', { name: 'Confirmar ingreso' })).toBeDisabled();
    resolvePost(entryReply());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(documentPanel()).getByText('Todavía no agregaste líneas.')).toBeInTheDocument();
    expect(within(documentPanel()).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    expect(within(documentPanel()).getByRole('status'))
      .toHaveTextContent('Ingreso confirmado: documento 7');
    expect(h.posts()).toHaveLength(1);
  });

  it('keeps an API refusal error visible inside the open modal and allows another attempt', async () => {
    const h = harness({
      post: () => new Response(JSON.stringify({ error: 'invalid_request' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }),
    });
    await ready(h);
    const { dialog } = openConfirm();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar ingreso' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).not.toBeEmptyDOMElement();
    expect(screen.getByRole('dialog', { name: 'Confirmar ingreso' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Confirmar ingreso' })).toBeEnabled();
    expect(h.posts()).toHaveLength(1);
  });

  it('replays the same operation key after an uncertain failure', async () => {
    let attempt = 0;
    const h = harness({
      post: () => {
        attempt += 1;
        if (attempt === 1) throw new Error('network down');
        return entryReply();
      },
    });
    await ready(h);
    const { dialog } = openConfirm();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar ingreso' }));
    await within(dialog).findByRole('alert');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar ingreso' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(h.posts()).toHaveLength(2);
    const first = JSON.parse(String(h.posts()[0].init.body)) as { operation_key: string };
    const second = JSON.parse(String(h.posts()[1].init.body)) as { operation_key: string };
    expect(second.operation_key).toBe(first.operation_key);
  });
});
