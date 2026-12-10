import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ProformaHistory from './ProformaHistory';

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 12, number: 'PF-2-000012', origin_location_id: 2, origin_name: 'Sucursal A',
  quoted_branch_location_id: 2, quoted_branch_name: 'Sucursal A', customer_name: 'Marta Giménez',
  total: '336000.00', status: 'issued', void_motive: '', issued_at: '2026-12-06T10:04:00Z',
  valid_until: '2026-12-21T10:04:00Z', lines: 2, ...overrides,
});
const annulledRow = (overrides: Record<string, unknown> = {}) => summary({
  id: 9, number: 'PF-2-000009', customer_name: 'Juan Pérez', total: '210000.00', status: 'voided',
  void_motive: 'El cliente no compró', issued_at: '2026-11-22T08:52:00Z',
  valid_until: '2026-12-07T08:52:00Z', lines: 1, ...overrides });
const pageBody = (rows: readonly unknown[] = [summary(), annulledRow()]) => JSON.stringify({
  page: 1, page_size: 25, total: rows.length, proformas: rows });

const line = (overrides: Record<string, unknown> = {}) => ({
  ordinal: 1, catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
  quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00', ...overrides,
});
const documentJSON = (overrides: Record<string, unknown> = {}) => ({
  id: 12, number: 'PF-2-000012', origin_location_id: 2, origin_name: 'Sucursal A',
  quoted_branch_location_id: 2, quoted_branch_name: 'Sucursal A',
  issued_at: '2026-12-06T10:04:00Z', valid_days: 15, valid_until: '2026-12-21T10:04:00Z',
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310' },
  total: '224000.00', status: 'issued', void_motive: '', void_note: '',
  voided_at: null, voided_by_account_id: null, created_by_account_id: 2,
  created_at: '2026-12-06T10:04:00Z',
  lines: [line(), line({ ordinal: 2, catalog_entry_id: 9, kind: 'other', name: 'Agua acidulada',
    detail: 'Envase 1 L', quantity: 4, unit_price: '8000.00', min_price: '7000.00',
    subtotal: '32000.00' })],
  ...overrides,
});
const voidedDocument = (overrides: Record<string, unknown> = {}) => documentJSON({
  status: 'voided', void_motive: 'El cliente no compró', void_note: 'Volvió al día siguiente',
  voided_at: '2026-12-07T09:00:00Z', voided_by_account_id: 2, ...overrides });

const branches = [{ id: 1, name: 'Almacén Central' }, { id: 2, name: 'Sucursal A' },
  { id: 3, name: 'Sucursal B' }];

function harness(options: { page?: (url: string) => Response | Promise<Response>;
  detail?: (id: number) => Response | Promise<Response>;
  void?: (init: RequestInit) => Response | Promise<Response> } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/proformas?')) return options.page?.(url) ?? json(pageBody());
    const voidMatch = /^\/api\/proformas\/(\d+)\/void$/.exec(url);
    if (voidMatch) return options.void?.(init) ?? json(JSON.stringify({ proforma: voidedDocument({ id: Number(voidMatch[1]) }) }));
    const detailMatch = /^\/api\/proformas\/(\d+)$/.exec(url);
    if (detailMatch) {
      const id = Number(detailMatch[1]);
      return options.detail?.(id) ?? json(id === 9 ? voidedDocument({ id: 9, number: 'PF-2-000009',
        customer: { name: 'Juan Pérez', phone: '', document: '' }, total: '96000.00',
        lines: [line({ quantity: 1, subtotal: '96000.00' })],
        void_motive: 'El cliente no compró' }) : documentJSON());
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/proformas?')),
    writes: () => calls.filter(call => call.url.endsWith('/void')) };
}

const rowOf = (number: string) => screen.getByRole('button', { name: `Ver la proforma ${number}` }).closest('tr') as HTMLElement;

async function historyScreen(h: ReturnType<typeof harness>, options: { warehouse?: boolean } = {}) {
  render(<ProformaHistory csrf={csrf} warehouse={options.warehouse} branches={branches}
    branch="Sucursal A" fetcher={h.fetcher} />);
  await screen.findByRole('button', { name: 'Ver la proforma PF-2-000012' });
}

describe('the history of the quote documents', () => {
  it('lists number, issue, branch, client, total, expiry and state, with the annulled struck', async () => {
    const h = harness();
    await historyScreen(h);
    const live = rowOf('PF-2-000012');
    expect(within(live).getByText('Sucursal A')).toBeInTheDocument();
    expect(within(live).getByText('Marta Giménez')).toBeInTheDocument();
    expect(within(live).getByText('Bs 336.000,00')).toBeInTheDocument();
    expect(within(live).getByText('21/12/2026')).toBeInTheDocument();
    expect(within(live).getByText('Vigente')).toBeInTheDocument();
    const annulled = rowOf('PF-2-000009');
    expect(annulled).toHaveClass('voided');
    expect(within(annulled).getByText('Anulada')).toBeInTheDocument();
    // A voided quote stays in the list with its motive readable: it never disappears (S14).
    expect(within(annulled).getByText('Motivo: El cliente no compró')).toBeInTheDocument();
    // The narrow layout hides the three secondary columns and keeps the four that matter.
    expect(document.querySelectorAll('.proformas-col-when').length).toBe(3);
    expect(document.querySelectorAll('.proformas-col-branch').length).toBe(3);
    expect(document.querySelectorAll('.proformas-col-expires').length).toBe(3);
  });

  it('filters by the server status, by the literal search and, only for the warehouse, by branch', async () => {
    const h = harness();
    await historyScreen(h);
    expect(h.reads()[0].url).toBe('/api/proformas?page=1&page_size=25');
    fireEvent.click(screen.getByRole('button', { name: 'Anuladas' }));
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/proformas?status=voided&page=1&page_size=25'));
    fireEvent.change(screen.getByLabelText('Buscar proforma'), { target: { value: 'Juan' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas?status=voided&search=Juan&page=1&page_size=25'));
    // A clerk never sees the branch filter and never sends one.
    expect(screen.queryByLabelText('Para qué sucursal')).not.toBeInTheDocument();
  });

  it('offers the branch filter to the warehouse and sends the quoted branch', async () => {
    const h = harness();
    await historyScreen(h, { warehouse: true });
    const filter = screen.getByLabelText('Para qué sucursal');
    fireEvent.change(filter, { target: { value: '3' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas?branch=3&page=1&page_size=25'));
    fireEvent.change(filter, { target: { value: '' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/proformas?page=1&page_size=25'));
  });

  it('reads the selected document beside the list, with its lines, total and PDF', async () => {
    const h = harness();
    await historyScreen(h);
    fireEvent.click(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' }));
    await screen.findByRole('heading', { name: 'PF-2-000012' });
    expect(h.calls.some(call => call.url === '/api/proformas/12')).toBe(true);
    expect(screen.getByText('2 × CAR · NS40ZL')).toBeInTheDocument();
    expect(screen.getByText('4 × Agua acidulada')).toBeInTheDocument();
    expect(screen.getByText(/Bs 96.000,00 cada uno · mínimo Bs 85.000,00/)).toBeInTheDocument();
    expect(screen.getByText('Total cotizado').closest('.proformas-total')).toHaveTextContent('Bs 224.000,00');
    const link = screen.getByRole('link', { name: 'Descargar PDF' });
    expect(link).toHaveAttribute('href', '/api/proformas/12/proforma.pdf');
    expect(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('annuls once with its motive, states one message and keeps the document visible', async () => {
    let annulled = false;
    const h = harness({
      page: () => json(pageBody(annulled
        ? [summary({ status: 'voided', void_motive: 'El cliente no compró' }), annulledRow()]
        : [summary(), annulledRow()])),
      void: () => { annulled = true; return json(JSON.stringify({ proforma: voidedDocument() })); },
    });
    await historyScreen(h);
    fireEvent.click(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' }));
    await screen.findByRole('heading', { name: 'PF-2-000012' });
    fireEvent.click(screen.getByRole('button', { name: 'Anular' }));
    // The motive is mandatory: an empty one is refused before anything leaves the screen.
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar anulación' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Escribí el motivo de la anulación.');
    expect(h.writes()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: '  El cliente no compró  ' } });
    fireEvent.change(screen.getByLabelText('Nota (opcional)'), { target: { value: ' Volvió al día siguiente ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar anulación' }));
    const outcome = await screen.findByText(/Sigue en el historial y su PDF se descarga igual/);
    expect(outcome).toHaveTextContent(
      'Proforma PF-2-000012 anulada: El cliente no compró. Sigue en el historial y su PDF se descarga igual.');
    expect(outcome).toHaveAttribute('role', 'status');
    expect(outcome).toHaveAttribute('aria-live', 'polite');
    // Exactly one write, and its body carries only what the operator stated.
    expect(h.writes()).toHaveLength(1);
    const body = JSON.parse(String(h.writes()[0].init.body));
    expect(body).toEqual({ motive: 'El cliente no compró', note: 'Volvió al día siguiente' });
    expect(Object.keys(body).sort()).toEqual(['motive', 'note']);
    for (const forbidden of ['number', 'total', 'min_price', 'minimum', 'subtotal', 'status']) {
      expect(String(h.writes()[0].init.body)).not.toContain(forbidden);
    }
    expect(new Headers(h.writes()[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
    // The document stays visible and struck, with its motive, and it offers no second annulment.
    await waitFor(() => expect(rowOf('PF-2-000012')).toHaveClass('voided'));
    expect(within(rowOf('PF-2-000012')).getByText('Motivo: El cliente no compró')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Anular' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Descargar PDF' })).toHaveAttribute('href', '/api/proformas/12/proforma.pdf');
    expect(h.writes()).toHaveLength(1);
  });

  it('confirms exactly once while the annulment is in flight', async () => {
    let release: (() => void) | null = null;
    const held = new Promise<void>(resolve => { release = resolve; });
    const h = harness({ void: async () => { await held; return json(JSON.stringify({ proforma: voidedDocument() })); } });
    await historyScreen(h);
    fireEvent.click(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' }));
    await screen.findByRole('heading', { name: 'PF-2-000012' });
    fireEvent.click(screen.getByRole('button', { name: 'Anular' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'El cliente no compró' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar anulación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar anulación' }));
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    release!();
    await screen.findAllByText('Anulada');
    expect(h.writes()).toHaveLength(1);
  });

  it('refuses an annulled answer that does not repeat the motive, and keeps the form', async () => {
    const h = harness({ void: () => json(JSON.stringify({ proforma: voidedDocument({ void_motive: 'otra cosa' }) })) });
    await historyScreen(h);
    fireEvent.click(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' }));
    await screen.findByRole('heading', { name: 'PF-2-000012' });
    fireEvent.click(screen.getByRole('button', { name: 'Anular' }));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'El cliente no compró' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar anulación' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La respuesta del servidor no es válida. No pudimos confirmar la proforma.');
    expect(screen.getByLabelText('Motivo')).toHaveValue('El cliente no compró');
    expect(screen.queryByText(/anulada:/i)).not.toBeInTheDocument();
  });

  it('states an already annulled quote with its motive and no annulment form', async () => {
    const h = harness({ detail: () => json(voidedDocument({ id: 9, number: 'PF-2-000009',
      customer: { name: 'Juan Pérez', phone: '', document: '' }, total: '96000.00',
      lines: [line({ quantity: 1, subtotal: '96000.00' })],
      void_motive: 'El cliente no compró', void_note: 'Volvió al día siguiente' })) });
    await historyScreen(h);
    fireEvent.click(screen.getByRole('button', { name: 'Ver la proforma PF-2-000009' }));
    await screen.findByRole('heading', { name: 'PF-2-000009' });
    expect(screen.getAllByText('Anulada').length).toBeGreaterThan(0);
    expect(screen.getByText('El cliente no compró')).toBeInTheDocument();
    expect(screen.getByText('Volvió al día siguiente')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Anular' })).not.toBeInTheDocument();
  });
});
