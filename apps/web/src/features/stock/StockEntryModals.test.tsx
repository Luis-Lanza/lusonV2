import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StockEntry from './StockEntry';

const csrf = 'c'.repeat(43);
const north = { id: 3, name: 'Proveedor del norte' };

const supplierRow = (id: number, name: string, kinds: readonly string[], offers: number, retired = false) =>
  JSON.stringify({ id, name, contact: '', retired, kinds, offers });
const defaultSuppliers = [
  supplierRow(3, 'Proveedor del norte', ['battery', 'other'], 4),
  supplierRow(4, 'Baterías Sur', ['battery'], 2),
];
const supplierReply = () => new Response(
  JSON.stringify({ suppliers: defaultSuppliers.map(row => JSON.parse(row) as unknown), page: 1, page_size: 50,
    total_suppliers: defaultSuppliers.length }),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const errorReply = (code: string, status: number) => new Response(JSON.stringify({ error: code }),
  { status, headers: { 'Content-Type': 'application/json' } });

const historyRow = (id: number, note: string, lines: number, units: number, reversedBy: number | null = null,
  supplier: { id: number; name: string } | null = north, reversesEntryId: number | null = null) =>
  JSON.stringify({ id, note, created_at: '2026-05-01T14:20:00Z', supplier, lines, total_units: units,
    reversed_by: reversedBy, reverses_entry_id: reversesEntryId });
const historyReply = (rows: readonly string[]) => new Response(
  JSON.stringify({ page: 1, page_size: 25, total_entries: rows.length,
    entries: rows.map(row => JSON.parse(row) as unknown) }),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const defaultHistoryRows = [historyRow(6, 'Remito 0002', 2, 18)];

const detailLineOf = (variant_id: number, model: string, quantity: number, capacity = '45') =>
  ({ variant_id, kind: 'battery', name: `TOYO · ${model}`, detail: `${capacity} Ah · L`,
    battery: { brand: 'TOYO', model, capacity_ah: capacity, polarity: 'L' as const }, fields: null, quantity });
const detailReply = (overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({
  id: 6, location_id: 1, note: 'Remito 0002', created_at: '2026-05-01T14:20:00Z',
  created_by_account_id: 1, reverses_entry_id: null, reversed_by: null, reason: '', supplier: north,
  lines: [detailLineOf(4, 'NS40ZL', 3, '35'), detailLineOf(9, 'NS60L', 15)], total_units: 18, ...overrides,
}), { status: 200, headers: { 'Content-Type': 'application/json' } });
const counterReply = () => new Response(JSON.stringify({
  id: 10, location_id: 1, note: '', created_by_account_id: 1, created_at: '2026-05-01T14:25:00Z',
  supplier: north, lines: [{ variant_id: 4, quantity: -3 }, { variant_id: 9, quantity: -15 }], total_units: -18,
}), { status: 201, headers: { 'Content-Type': 'application/json' } });

function harness(options: {
  history?: () => Response | Promise<Response>;
  detail?: (id: string) => Response | Promise<Response>;
  reverse?: () => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/suppliers?')) return supplierReply();
    if (url.startsWith('/api/stock-entries?')) return options.history?.() ?? historyReply(defaultHistoryRows);
    const reversal = /^\/api\/stock-entries\/([^/]+)\/reverse$/.exec(url);
    if (reversal) return options.reverse?.() ?? counterReply();
    const detail = /^\/api\/stock-entries\/([^/?]+)$/.exec(url);
    if (detail) return options.detail?.(detail[1]) ?? detailReply({ id: Number(detail[1]) });
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    reversals: () => calls.filter(call => call.url.endsWith('/reverse')) };
}

const historyPanel = () => screen.getByRole('region', { name: 'Historial de ingresos' });
const openDetail = async (trigger: HTMLElement) => {
  fireEvent.click(trigger);
  return screen.getByRole('dialog', { name: 'Detalle del ingreso #6' });
};
const openReversal = async (trigger: HTMLElement) => {
  fireEvent.click(trigger);
  return screen.getByRole('dialog', { name: 'Registrar contra-asiento' });
};

describe('stock ingress modals', () => {
  it('opens the detail modal with the shared header and closes with Escape, returning focus', async () => {
    const h = harness();
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    const trigger = within(historial).getByRole('button', { name: 'Ver detalle del ingreso #6' });
    const dialog = await openDetail(trigger);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'stock-detail-title');
    expect(dialog.contains(document.activeElement)).toBe(true);

    await within(dialog).findByText('TOYO · NS60L');
    expect(within(dialog).getByText('Almacén / Ingresos / Detalle')).toBeInTheDocument();
    expect(within(dialog).getByText('Vigente')).toBeInTheDocument();
    const sub = document.getElementById('stock-detail-sub');
    expect(sub?.textContent).toContain('Documento #6');
    expect(sub?.textContent).toContain('Proveedor del norte');
    expect(sub?.textContent).toContain('2026');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('keeps a detail load error visible inside the detail modal', async () => {
    const h = harness({ detail: () => errorReply('service_unavailable', 503) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    const dialog = await openDetail(within(historial).getByRole('button', { name: 'Ver detalle del ingreso #6' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No pudimos traer el detalle de este ingreso');
    expect(screen.getByRole('dialog', { name: 'Detalle del ingreso #6' })).toBeInTheDocument();
  });

  it('opens the reversal modal with the irreversible warning and disables confirm until the reason is valid', async () => {
    const h = harness();
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    const trigger = within(historial).getByRole('button', { name: 'Anular ingreso #6' });
    const dialog = await openReversal(trigger);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(document.getElementById('stock-reversal-sub')?.textContent).toContain('Documento #6');
    expect(document.getElementById('stock-reversal-sub')?.textContent).toContain('Proveedor del norte');
    expect(within(dialog).getByText('Vigente')).toBeInTheDocument();
    expect(within(dialog).getByRole('note')).toHaveTextContent('Acción irreversible');

    const confirm = within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' });
    expect(confirm).toBeDisabled();
    const reason = within(dialog).getByLabelText('Motivo del contra-asiento');
    expect(reason).toHaveFocus();
    fireEvent.change(reason, { target: { value: '   ' } });
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('El motivo es obligatorio');
    fireEvent.change(reason, { target: { value: 'Remito duplicado del 12/12.' } });
    expect(confirm).toBeEnabled();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('keeps a reversal error visible inside the open modal and returns focus on cancel', async () => {
    const h = harness({ reverse: () => errorReply('service_unavailable', 503) });
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#6');
    const trigger = within(historial).getByRole('button', { name: 'Anular ingreso #6' });
    const dialog = await openReversal(trigger);
    const reason = within(dialog).getByLabelText('Motivo del contra-asiento');
    fireEvent.change(reason, { target: { value: 'Remito duplicado' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar contra-asiento' }));
    const alert = await within(dialog).findByRole('alert');
    await waitFor(() => expect(alert.textContent).not.toBe(''));
    expect(h.reversals()).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Registrar contra-asiento' })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
