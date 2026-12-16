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
const ns40zl = [batteryRow(4, 11, 'TOYO', 'NS40ZL', 35, 'L'), batteryRow(5, 11, 'TOYO', 'NS40ZL', 35, 'R')];
const ns60l = [batteryRow(8, 12, 'TOYO', 'NS60L', 45, 'L'), batteryRow(9, 12, 'TOYO', 'NS60L', 45, 'R')];
const willard = [batteryRow(21, 21, 'WILLARD', '55D23L', 50, 'L'), batteryRow(22, 21, 'WILLARD', '55D23L', 50, 'R')];
const batteryItems = [...ns40zl, ...ns60l, ...willard];
const catalogReply = (search: string) => new Response(
  catalogPage(search === 'NS60' ? ns60l : search === 'nada' ? [] : batteryItems),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const supplierRow = (id: number, name: string, kinds: readonly string[], offers: number) =>
  JSON.stringify({ id, name, contact: '', retired: false, kinds, offers });
const supplierReply = () => new Response(JSON.stringify({
  suppliers: [JSON.parse(supplierRow(3, north.name, ['battery', 'other'], 4))],
  page: 1, page_size: 50, total_suppliers: 1,
}), { status: 200, headers: { 'Content-Type': 'application/json' } });
const entryReply = () => new Response(JSON.stringify({
  id: 7, location_id: 1, note: '', created_by_account_id: 1, created_at: '2026-05-01T14:20:00Z',
  supplier: north, lines: [{ variant_id: 4, quantity: 1 }], total_units: 1,
}), { status: 201, headers: { 'Content-Type': 'application/json' } });

function harness(options: {
  catalog?: (search: string, kind: string, supplierID: string) => Response;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/suppliers?')) return supplierReply();
    const catalogue = /^\/api\/suppliers\/(\d+)\/catalog\?/.exec(url);
    if (catalogue) {
      const params = new URL(url, 'http://localhost').searchParams;
      const search = params.get('search') ?? '';
      return options.catalog?.(search, params.get('kind') ?? '', catalogue[1]) ?? catalogReply(search);
    }
    if (url === '/api/stock-entries') return entryReply();
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return {
    fetcher,
    catalogs: () => calls.filter(call => /^\/api\/suppliers\/\d+\/catalog\?/.test(call.url)),
    posts: () => calls.filter(call => call.url === '/api/stock-entries'),
  };
}

const contextStrip = () => screen.getByRole('region', { name: 'Contexto del documento' });
const catalogPanel = () => screen.getByRole('region', { name: 'Catálogo' });
const documentPanel = () => screen.getByRole('region', { name: 'Documento' });
const supplierSelect = () => within(contextStrip()).getByLabelText('Proveedor') as HTMLSelectElement;
const kindControl = () => screen.queryByRole('group', { name: 'Tipo de producto del ingreso' });
const supplierOption = (name: string) =>
  within(supplierSelect()).getByRole('option', { name: new RegExp(`^${name}`) }) as HTMLOptionElement;

async function chooseSupplier(name = north.name) {
  const select = supplierSelect();
  await waitFor(() => expect(within(select).getByRole('option', { name: new RegExp(`^${name}`) })).toBeInTheDocument());
  fireEvent.change(select, { target: { value: supplierOption(name).value } });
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
const searchInput = () => within(catalogPanel()).getByLabelText('Buscar marca, modelo o capacidad') as HTMLInputElement;
const pasteButton = () => within(catalogPanel()).getByRole('button', { name: 'Pegar lote' });
const quantityInput = (name: string) => within(documentPanel()).getByLabelText(`Cantidad de ${name}`) as HTMLInputElement;
const progressBar = () => within(documentPanel()).getByRole('progressbar');

describe('stock entry shortcuts', () => {
  it('focuses the catalogue search with the / shortcut unless focus is inside an input', async () => {
    const h = harness();
    await ready(h);
    const search = searchInput();
    expect(search).toHaveAttribute('placeholder', expect.stringMatching(/\/ para buscar/));
    expect(screen.getByText(/enfoca la búsqueda/)).toBeInTheDocument();
    expect(screen.getByText(/pega lote/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: '/' });
    expect(search).toHaveFocus();
    const note = within(documentPanel()).getByLabelText('Nota (opcional)');
    note.focus();
    fireEvent.keyDown(note, { key: '/' });
    expect(note).toHaveFocus();
    expect(search).not.toHaveFocus();
  });

  it('adds the first offered result of the current search with Enter and keeps focus in the search', async () => {
    const h = harness();
    await ready(h);
    const search = searchInput();
    fireEvent.change(search, { target: { value: 'NS60' } });
    await within(catalogPanel()).findByRole('button', { name: 'Agregar TOYO NS60L polaridad L' });
    expect(within(catalogPanel()).queryByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }))
      .not.toBeInTheDocument();
    search.focus();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(quantityInput('TOYO · NS60L polaridad L')).toHaveValue(1);
    expect(search).toHaveFocus();
  });

  it('follows the duplicate rule when Enter adds a variant already in the document', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }));
    const search = searchInput();
    search.focus();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(quantityInput('TOYO · NS40ZL polaridad L')).toHaveValue(2);
    expect(within(documentPanel()).getAllByLabelText(/^Cantidad de /)).toHaveLength(1);
    expect(within(documentPanel()).getByRole('status'))
      .toHaveTextContent('TOYO · NS40ZL polaridad L ya estaba en el documento: ahora 2 unidades.');
    expect(search).toHaveFocus();
  });
});

describe('stock entry paste batch overlay', () => {
  it('opens from the Pegar lote button, focuses the textarea and Cancelar closes returning focus', async () => {
    const h = harness();
    await ready(h);
    const button = pasteButton();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Pegar lote' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const titleId = dialog.getAttribute('aria-labelledby');
    expect(document.getElementById(titleId ?? '')).toHaveTextContent('Pegar lote');
    const textarea = within(dialog).getByLabelText('Líneas para pegar');
    expect(textarea).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('opens with the Alt+P shortcut and Escape closes returning focus', async () => {
    const h = harness();
    await ready(h);
    const button = pasteButton();
    fireEvent.keyDown(window, { key: 'p', altKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Pegar lote' });
    const textarea = within(dialog).getByLabelText('Líneas para pegar');
    expect(textarea).toHaveFocus();
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('previews addable, duplicate, unmatched and invalid quantity rows live', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }));
    fireEvent.click(pasteButton());
    const dialog = screen.getByRole('dialog', { name: 'Pegar lote' });
    const textarea = within(dialog).getByLabelText('Líneas para pegar');
    fireEvent.change(textarea, { target: { value: 'NS60L 2\nTOYO NS40ZL 3\nNO EXISTE 2\nWILLARD 55D23L 01' } });
    const preview = await within(dialog).findByRole('status', { name: 'Vista previa del lote' });
    expect(preview).toHaveTextContent('4 líneas detectadas');
    expect(preview).toHaveTextContent('1 para agregar');
    expect(preview).toHaveTextContent('3 rechazadas');
    expect(preview).toHaveTextContent('TOYO · NS60L polaridad L');
    expect(preview).toHaveTextContent('Se agrega');
    expect(preview).toHaveTextContent('TOYO · NS40ZL polaridad L');
    expect(preview).toHaveTextContent('Duplicada: ya está en el documento');
    expect(preview).toHaveTextContent('Sin coincidencia en el catálogo');
    expect(preview).toHaveTextContent('Cantidad inválida');
    expect(within(dialog).getByRole('button', { name: 'Agregar al documento' })).toBeEnabled();
  });

  it('previews ceiling excess over 190 lines and applies only the rows that fit', async () => {
    const items = Array.from({ length: 191 }, (_, index) =>
      batteryRow(1000 + index, 2000 + index, 'MARCA', `M${index + 1}`, 45, 'L'));
    const h = harness({
      catalog: () => new Response(catalogPage(items),
        { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });
    render(<StockEntryCreate csrf={csrf} fetcher={h.fetcher} />);
    await chooseSupplier();
    chooseKind('Baterías');
    await within(catalogPanel()).findByRole('button', { name: 'Agregar MARCA M1 polaridad L' });
    fireEvent.click(pasteButton());
    const dialog = screen.getByRole('dialog', { name: 'Pegar lote' });
    const textarea = within(dialog).getByLabelText('Líneas para pegar');
    const pasted = Array.from({ length: 191 }, (_, index) => `M${index + 1}`).join('\n');
    fireEvent.change(textarea, { target: { value: pasted } });
    const preview = await within(dialog).findByRole('status', { name: 'Vista previa del lote' });
    expect(preview).toHaveTextContent('191 líneas detectadas');
    expect(preview).toHaveTextContent(`${stockEntryMaxLines} para agregar`);
    expect(preview).toHaveTextContent('1 por encima de 190 líneas');
    expect(preview).toHaveTextContent(`Supera el máximo de ${stockEntryMaxLines} líneas`);
    expect(preview).toHaveTextContent(`El documento admite hasta ${stockEntryMaxLines} líneas: la línea excedente no se agrega.`);
    const add = within(dialog).getByRole('button', { name: 'Agregar al documento' });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(progressBar()).toHaveAttribute('aria-valuenow', String(stockEntryMaxLines));
    expect(within(documentPanel()).getByRole('status'))
      .toHaveTextContent(`1 línea no se agregó: el documento admite hasta ${stockEntryMaxLines} líneas.`);
  });

  it('adds the valid non-duplicate rows in one action and Cancelar changes nothing', async () => {
    const h = harness();
    await ready(h);
    fireEvent.click(pasteButton());
    let dialog = screen.getByRole('dialog', { name: 'Pegar lote' });
    fireEvent.change(within(dialog).getByLabelText('Líneas para pegar'),
      { target: { value: 'NS60L 3\nWILLARD 55D23L 2\nNO EXISTE 4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(documentPanel()).getByText('Todavía no agregaste líneas.')).toBeInTheDocument();
    expect(progressBar()).toHaveAttribute('aria-valuenow', '0');
    expect(h.posts()).toHaveLength(0);
    fireEvent.click(within(catalogPanel()).getByRole('button', { name: 'Agregar TOYO NS40ZL polaridad L' }));
    fireEvent.click(pasteButton());
    dialog = screen.getByRole('dialog', { name: 'Pegar lote' });
    fireEvent.change(within(dialog).getByLabelText('Líneas para pegar'),
      { target: { value: 'TOYO NS40ZL 5\nNS60L 3\nWILLARD 55D23L 2\nNO EXISTE 4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar al documento' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(quantityInput('TOYO · NS40ZL polaridad L')).toHaveValue(1);
    expect(quantityInput('TOYO · NS60L polaridad L')).toHaveValue(3);
    expect(quantityInput('WILLARD · 55D23L polaridad L')).toHaveValue(2);
    expect(within(documentPanel()).getAllByLabelText(/^Cantidad de /)).toHaveLength(3);
    expect(progressBar()).toHaveAttribute('aria-valuenow', '3');
    expect(within(documentPanel()).getByRole('status'))
      .toHaveTextContent('Se agregaron 2 líneas al documento.');
    expect(h.posts()).toHaveLength(0);
  });
});
