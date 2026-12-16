import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StockEntryCreate from './StockEntryCreate';
import {
  readStockEntryDraft, stockEntryDraftStorageKey, writeStockEntryDraft,
} from './stockEntryDraft';

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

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
const ns40zl = [batteryRow(4, 11, 'TOYO', 'NS40ZL', 35, 'L'), batteryRow(5, 11, 'TOYO', 'NS40ZL', 35, 'R')];
const ns60l = [batteryRow(8, 12, 'TOYO', 'NS60L', 45, 'L'), batteryRow(9, 12, 'TOYO', 'NS60L', 45, 'R')];
const willard = [batteryRow(21, 21, 'WILLARD', '55D23L', 50, 'L'), batteryRow(22, 21, 'WILLARD', '55D23L', 50, 'R')];
const batteryItems = [...ns40zl, ...ns60l, ...willard];
const supplierReply = () => new Response(JSON.stringify({
  suppliers: [JSON.parse(JSON.stringify({ id: 3, name: north.name, contact: '', retired: false,
    kinds: ['battery', 'other'], offers: 4 }))],
  page: 1, page_size: 50, total_suppliers: 1,
}), { status: 200, headers: { 'Content-Type': 'application/json' } });
const entryReply = () => new Response(JSON.stringify({
  id: 7, location_id: 1, note: 'Remito A', created_by_account_id: 1, created_at: '2026-05-01T14:20:00Z',
  supplier: north, lines: [{ variant_id: 4, quantity: 1 }], total_units: 1,
}), { status: 201, headers: { 'Content-Type': 'application/json' } });

function harness() {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/suppliers?')) return supplierReply();
    if (/^\/api\/suppliers\/\d+\/catalog\?/.test(url)) {
      return new Response(catalogPage(batteryItems),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/stock-entries') return entryReply();
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls };
}

const contextStrip = () => screen.getByRole('region', { name: 'Contexto del documento' });
const catalogPanel = () => screen.getByRole('region', { name: 'Catálogo' });
const documentPanel = () => screen.getByRole('region', { name: 'Documento' });
const supplierSelect = () => within(contextStrip()).getByLabelText('Proveedor') as HTMLSelectElement;
const kindControl = () => screen.queryByRole('group', { name: 'Tipo de producto del ingreso' });
const noteInput = () => within(documentPanel()).getByLabelText('Nota (opcional)') as HTMLInputElement;
const quantityInput = (name: string) => within(documentPanel()).getByLabelText(`Cantidad de ${name}`) as HTMLInputElement;

async function chooseSupplier() {
  const select = supplierSelect();
  await waitFor(() => expect(within(select).getByRole('option', { name: /^Proveedor del norte/ })).toBeInTheDocument());
  const option = within(select).getByRole('option', { name: /^Proveedor del norte/ }) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: option.value } });
}
function chooseKind(label: 'Baterías' | 'Otros productos') {
  const control = kindControl();
  if (control === null) throw new Error('the screen offers no kind control');
  fireEvent.click(within(control).getByRole('button', { name: label }));
}
async function ready(h: ReturnType<typeof harness>) {
  render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
  await chooseSupplier();
  chooseKind('Baterías');
  await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
}

describe('stock entry browser draft', () => {
  it('saves the draft on every change of supplier, kind, note and lines', async () => {
    const h = harness();
    await ready(h);
    expect(readStockEntryDraft()).toMatchObject({
      supplier_id: 3, kind: 'battery', note: '', lines: [],
    });
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }));
    fireEvent.change(quantityInput('TOYO · NS40ZL polaridad L'), { target: { value: '5' } });
    fireEvent.change(noteInput(), { target: { value: 'Remito A' } });
    expect(readStockEntryDraft()).toMatchObject({
      supplier_id: 3, kind: 'battery', note: 'Remito A',
      lines: [{ variant_id: 4, quantity: '5' }],
    });
    expect(typeof readStockEntryDraft()?.saved_at).toBe('string');
  });

  it('restores a saved draft after a remount and shows the resume notice', async () => {
    const first = harness();
    const view = render(<StockEntryCreate csrf={csrf} fetcher={first.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' });
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }));
    fireEvent.change(quantityInput('TOYO · NS40ZL polaridad L'), { target: { value: '4' } });
    fireEvent.change(noteInput(), { target: { value: 'Borrador persistente' } });
    expect(readStockEntryDraft()).not.toBeNull();
    view.unmount();

    const second = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={second.fetcher} />);
    await screen.findByText(/Borrador reanudado/);
    expect(screen.getByRole('button', { name: 'Descartar' })).toBeInTheDocument();
    await waitFor(() => expect(supplierSelect()).toHaveValue('3'));
    await waitFor(() => expect(noteInput()).toHaveValue('Borrador persistente'));
    await waitFor(() => expect(quantityInput('TOYO · NS40ZL polaridad L')).toHaveValue(4));
    expect(within(documentPanel()).getByRole('button', { name: 'Confirmar ingreso' })).toBeEnabled();
  });

  it('clears the draft and resets the desk when Descartar is pressed', async () => {
    writeStockEntryDraft({
      supplier_id: 3, kind: 'battery', note: 'Borrador a descartar',
      lines: [{ variant_id: 4, quantity: '2' }],
    });
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await screen.findByText(/Borrador reanudado/);
    await waitFor(() => expect(supplierSelect()).toHaveValue('3'));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(readStockEntryDraft()).toBeNull();
    expect(screen.queryByText(/Borrador reanudado/)).not.toBeInTheDocument();
    expect(supplierSelect()).toHaveValue('');
    expect(screen.queryByRole('region', { name: 'Documento' })).not.toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(stockEntryDraftStorageKey)).toBeNull());
  });

  it('clears the draft after a successful confirmation', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }));
    expect(readStockEntryDraft()).not.toBeNull();
    fireEvent.click(within(documentPanel()).getByRole('button', { name: 'Confirmar ingreso' }));
    const dialog = screen.getByRole('dialog', { name: 'Confirmar ingreso' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar ingreso' }));
    await waitFor(() => expect(screen.getByText(/Ingreso confirmado:/)).toBeInTheDocument());
    expect(readStockEntryDraft()).toBeNull();
    await waitFor(() => expect(localStorage.getItem(stockEntryDraftStorageKey)).toBeNull());
  });

  it('ignores corrupted stored data without showing a resume notice', async () => {
    localStorage.setItem(stockEntryDraftStorageKey, '{"version":1,oops');
    const h = harness();
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await waitFor(() => expect(within(supplierSelect()).getByRole('option', { name: /^Proveedor del norte/ })).toBeInTheDocument());
    expect(screen.queryByText(/Borrador reanudado/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Descartar' })).not.toBeInTheDocument();
    expect(supplierSelect()).toHaveValue('');
  });
});
