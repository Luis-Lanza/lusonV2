import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StockEntry from './StockEntry';

const csrf = 'c'.repeat(43);
const north = { id: 3, name: 'Proveedor del norte' };

const historyReply = (rows: readonly Record<string, unknown>[]) => new Response(
  JSON.stringify({ page: 1, page_size: 25, total_entries: rows.length, entries: rows }),
  { status: 200, headers: { 'Content-Type': 'application/json' } });
const supplierReply = () => new Response(
  JSON.stringify({ suppliers: [{ id: north.id, name: north.name, contact: '', retired: false,
    kinds: ['battery', 'other'], offers: 4 }], page: 1, page_size: 50, total_suppliers: 1 }),
  { status: 200, headers: { 'Content-Type': 'application/json' } });

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 6, note: 'Remito 0002', created_at: '2026-05-01T14:20:00Z', supplier: north,
  lines: 2, total_units: 18, reversed_by: null, reverses_entry_id: null, ...overrides,
});

function harness(rows: readonly Record<string, unknown>[]) {
  const fetcher = vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url.startsWith('/api/suppliers?')) return supplierReply();
    if (url.startsWith('/api/stock-entries?')) return historyReply(rows);
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher };
}

const historyPanel = () => screen.getByRole('region', { name: 'Historial de ingresos' });
const cell = (entry: HTMLElement, label: string) =>
  entry.querySelector(`td[data-label="${label}"]`) as HTMLElement;

describe('stock ingress history counter-entry row', () => {
  it('marks a counter-entry as Contra-asiento with a fallback note and no reversal action', async () => {
    const h = harness([
      row({ id: 10, note: '', lines: 2, total_units: -18, reverses_entry_id: 6 }),
      row({ id: 6, reversed_by: 10 }),
      row({ id: 4, note: '', lines: 1, total_units: 2 }),
    ]);
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#10');
    const rows = within(historial).getAllByRole('row').slice(1) as HTMLElement[];

    const state = cell(rows[0], 'Estado');
    expect(state.textContent).toBe('Contra-asiento');
    expect(state.querySelector('.stock-pill.quiet')).not.toBeNull();
    expect(cell(rows[0], 'Nota').textContent).toBe('Contra-asiento del #6');
    expect(cell(rows[0], 'Unidades').textContent).toBe('-18');
    expect(within(rows[0]).queryByRole('button', { name: 'Anular ingreso #10' })).not.toBeInTheDocument();
    expect(within(rows[0]).getByRole('button', { name: 'Ver detalle del ingreso #10' })).toBeInTheDocument();

    expect(cell(rows[1], 'Estado').textContent).toBe('Revertido');
    expect(within(rows[1]).queryByRole('button', { name: 'Anular ingreso #6' })).not.toBeInTheDocument();
    expect(cell(rows[2], 'Estado').textContent).toBe('Vigente');
    expect(cell(rows[2], 'Nota').textContent).toBe('—');
    expect(within(rows[2]).getByRole('button', { name: 'Anular ingreso #4' })).toBeInTheDocument();
  });

  it('keeps the stored note of a counter-entry instead of the fallback copy', async () => {
    const h = harness([row({ id: 9, note: 'Error de carga', lines: 1, total_units: -4, reverses_entry_id: 4 })]);
    render(<StockEntry csrf={csrf} fetcher={h.fetcher} />);
    const historial = historyPanel();
    await within(historial).findByText('#9');
    const rows = within(historial).getAllByRole('row').slice(1) as HTMLElement[];
    expect(cell(rows[0], 'Estado').textContent).toBe('Contra-asiento');
    expect(cell(rows[0], 'Nota').textContent).toBe('Error de carga');
  });
});
