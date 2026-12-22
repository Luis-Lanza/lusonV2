import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PointOfSale from './PointOfSale';
const csrf = 'c'.repeat(43);
const json = (b: string) => new Response(b, { status: 200, headers: { 'Content-Type': 'application/json' } });
const item = (o: Record<string, unknown> = {}) => ({
  variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
  sellable: true, existing: 12, reserved: 0, available: 12, suggested_price: '96000.00', min_price: '85000.00', ...o });
const page = (items: unknown[]) => json(JSON.stringify({ page: 1, page_size: 10, total_variants: items.length, items }));
const issued = () => JSON.stringify({ sale: { id: 7, branch_location_id: 2, branch_sequence: 126, warranty_number: '2-000126',
  payment_method: 'cash', payments: [{ method: 'cash', amount: '180000.00' }],
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '' },
  total: '180000.00', created_by_account_id: 2, created_at: '2026-11-04T17:42:00Z',
  lines: [{ variant_id: 1, quantity: 2, unit_price: '90000.00', min_price: '85000.00', subtotal: '180000.00',
    units: [{ serial_number: 'ABC1', warranty_months: 12 }, { serial_number: 'ABC2', warranty_months: 12 }] }] } });
function harness() {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input); calls.push({ url, init });
    if (url === '/api/sales') return new Response(issued(), { status: 201, headers: { 'Content-Type': 'application/json' } });
    if (url.startsWith('/api/sales/sellable?')) return page([item()]);
    throw new Error('unexpected ' + url);
  });
  return { fetcher, writes: () => calls.filter(c => c.url === '/api/sales') };
}
const line = () => screen.getByRole('button', { name: 'Quitar CAR NS40ZL L' }).closest('.pos-line') as HTMLElement;
const trigger = () => screen.getByRole('button', { name: 'Editar la línea CAR NS40ZL L' });
async function ready(h: ReturnType<typeof harness>) {
  render(<PointOfSale csrf={csrf} branch="Sucursal A" fetcher={h.fetcher} />);
  await screen.findByRole('heading', { name: 'CAR NS40ZL' });
  fireEvent.click(within(screen.getByRole('heading', { name: 'CAR NS40ZL' }).closest('article')!)
    .getByRole('button', { name: 'Agregar a la venta' }));
}
describe('T4 rail probes (S2, S3, S4, S7, S9, Risk 3)', () => {
  it('S2 lane reserves the gutter inside its own scroll region', () => {
    const css = readFileSync(`${import.meta.dirname}/../../shared/point-of-sale.css`, 'utf8');
    const lane = /\.pos-rail-body\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    for (const p of [/overflow-y:\s*auto/, /overflow-x:\s*hidden/, /min-height:\s*0/, /scrollbar-gutter:\s*stable/,
      /scrollbar-width:\s*thin/, /padding:\s*8px 12px 8px 8px/, /border:\s*1px solid var\(--border\)/]) expect(lane).toMatch(p);
    expect(css.slice(css.indexOf('@media (max-width: 1100px)'))).toMatch(/\.pos-rail-body\s*\{[^}]*scrollbar-gutter:\s*auto/);
  });
  it('S3 button states: empty, plural partial, complete; whitespace serial is missing', async () => {
    const h = harness(); await ready(h);
    const b = trigger();
    expect(b.tagName).toBe('BUTTON'); expect(b).toHaveAttribute('aria-haspopup', 'dialog'); expect(b).toHaveAttribute('aria-expanded', 'false');
    expect(within(b).getByText('Falta serie')).toHaveClass('pos-tag', 'warn');
    fireEvent.click(within(line()).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    fireEvent.click(within(line()).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    expect(within(b).getByText(/0 de 3 con serie/)).toBeInTheDocument();
    fireEvent.click(trigger());
    const d = screen.getByRole('dialog', { name: 'Editar unidad' });
    expect(b).toHaveAttribute('aria-expanded', 'true'); expect(b).toHaveTextContent('▾');
    const s = (n: number) => within(d).getByLabelText(`Número de serie de la unidad ${n} de CAR NS40ZL L`);
    fireEvent.change(s(1), { target: { value: '   ' } }); expect(within(b).getByText('Falta serie')).toBeInTheDocument();
    fireEvent.change(s(2), { target: { value: 'ABC1' } }); expect(within(b).getByText('Falta 2 series')).toBeInTheDocument();
    fireEvent.change(s(3), { target: { value: 'ABC2' } }); expect(within(b).getByText('Falta 1 serie')).toBeInTheDocument();
    fireEvent.change(s(1), { target: { value: 'ABC0' } });
    expect(within(b).getByText('Con serie')).toHaveClass('pos-tag', 'ok');
  });
  it('S4/S9 inline card controls, floor, adjusted note, removal and header counts', async () => {
    const h = harness(); await ready(h);
    const l = line();
    expect(within(l).getByLabelText('Precio unit.')).toBeInTheDocument();
    expect(within(l).getByText('Mínimo autorizado Bs 85.000,00')).toBeInTheDocument();
    fireEvent.change(within(l).getByLabelText('Precio unitario de CAR NS40ZL L'), { target: { value: '90.000,00' } });
    expect(within(l).getByText('ajustado Bs 6.000,00 por debajo del sugerido')).toBeInTheDocument();
    expect(within(l).getByText('Bs 90.000,00')).toBeInTheDocument();
    fireEvent.change(within(l).getByLabelText('Precio unitario de CAR NS40ZL L'), { target: { value: '84.999,99' } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(within(l).getByText('Bs 90.000,00')).toBeInTheDocument();
    fireEvent.change(within(l).getByLabelText('Precio unitario de CAR NS40ZL L'), { target: { value: '90.000,00' } });
    fireEvent.click(within(l).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    expect(within(l).getByLabelText('Cantidad de CAR NS40ZL L')).toHaveValue('2');
    expect(within(l).getByText('Unidad 2')).toBeInTheDocument();
    expect(within(l).getByText('Bs 180.000,00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar CAR NS40ZL L' }));
    expect(screen.queryByLabelText('Cantidad de CAR NS40ZL L')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Venta en curso/ })).toHaveTextContent('0 líneas');
  });
  it('S7 inline edits flow to the existing charge payload', async () => {
    const h = harness(); await ready(h);
    fireEvent.click(within(line()).getByRole('button', { name: 'Sumar una unidad de CAR NS40ZL L' }));
    fireEvent.change(within(line()).getByLabelText('Precio unitario de CAR NS40ZL L'), { target: { value: '90.000,00' } });
    fireEvent.click(trigger());
    const d = screen.getByRole('dialog', { name: 'Editar unidad' });
    fireEvent.change(within(d).getByLabelText('Número de serie de la unidad 1 de CAR NS40ZL L'), { target: { value: 'ABC1' } });
    fireEvent.change(within(d).getByLabelText('Número de serie de la unidad 2 de CAR NS40ZL L'), { target: { value: 'ABC2' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText('Total').closest('.pos-grand')).toHaveTextContent('Bs 180.000,00');
    fireEvent.change(screen.getByLabelText('Cliente'), { target: { value: 'Marta Giménez' } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '381 555 0198' } });
    fireEvent.change(screen.getByLabelText('Documento'), { target: { value: '27.884.310' } });
    fireEvent.change(screen.getByLabelText('Efectivo'), { target: { value: '180.000,00' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cobrar y emitir garantía' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y emitir garantía' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Confirmar el cobro' }))
      .getByRole('button', { name: 'Cobrar y emitir garantía' }));
    await screen.findByText('Venta #126 · Garantía 2-000126');
    expect(JSON.parse(String(h.writes()[0].init.body))).toEqual({
      payments: [{ method: 'cash', amount: '180000.00' }],
      customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: '' },
      lines: [{ variant_id: 1, quantity: 2, unit_price: '90000.00',
        units: [{ serial_number: 'ABC1', warranty_months: 12 }, { serial_number: 'ABC2', warranty_months: 12 }] }],
    });
  });
  it('Risk 3: shared bases intact and new rules scoped/guarded', () => {
    const css = readFileSync(`${import.meta.dirname}/../../shared/point-of-sale.css`, 'utf8');
    expect(css).toMatch(/\.pos-qty\s*\{[^}]*display:\s*flex;[^}]*gap:\s*6px/);
    expect(css).toMatch(/\.pos-qty button\s*\{[^}]*min-height:\s*34px/);
    expect(css).toMatch(/\.pos-qty input\s*\{[^}]*width:\s*58px/);
    expect(css).toMatch(/\.pos-remove\s*\{[^}]*min-height:\s*34px/);
    expect(css).toMatch(/\.pos-line \.pos-qty\s*\{/);
    expect(css).toMatch(/\.point-of-sale:not\(\.wholesale-sale\) \.pos-cart > \.pos-panel\s*\{[^}]*padding:\s*12px/);
    const wholesale = readFileSync(`${import.meta.dirname}/../wholesale/WholesaleSale.tsx`, 'utf8');
    const history = readFileSync(`${import.meta.dirname}/SalesHistory.tsx`, 'utf8');
    for (const cls of ['pos-rail-body', 'pos-rail-head', 'pos-lines', 'pos-line-summary', 'pos-line-kind', 'pos-kind-note'])
      { expect(wholesale).not.toContain(cls); expect(history).not.toContain(cls); }
  });
  it('S9 rail lane is a focusable region with a unique name, list semantics and a visible focus ring', async () => {
    const h = harness(); await ready(h);
    const lane = screen.getByRole('region', { name: 'Líneas de la venta, 1 en total' });
    expect(lane).toHaveClass('pos-rail-body');
    expect(lane).toHaveAttribute('tabindex', '0');
    const list = within(lane).getByRole('list');
    expect(list.tagName).toBe('OL');
    expect(list).toHaveClass('pos-lines');
    expect(list).not.toHaveAttribute('aria-label', 'Líneas de la venta, 1 en total');
    const css = readFileSync(`${import.meta.dirname}/../../shared/point-of-sale.css`, 'utf8');
    expect(css).toMatch(/\.pos-rail-body:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--wine\);[^}]*outline-offset:\s*3px/);
  });
});
