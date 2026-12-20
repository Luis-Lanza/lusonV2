import { readFileSync } from 'node:fs';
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
async function openDetail(number: string) {
  fireEvent.click(screen.getByRole('button', { name: `Ver la proforma ${number}` }));
  const drawer = await screen.findByRole('dialog', { name: number });
  await within(drawer).findByRole('heading', { name: number });
  return drawer;
}
const voidModal = () => screen.getByRole('dialog', { name: 'Anular esta proforma' });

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
    // The history keeps its own pager of 10/25/50.
    const select = screen.getByLabelText('Proformas por página') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toEqual(['10', '25', '50']);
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

  it('composes the history filters as one row with the wide search naming document and CI', async () => {
    const h = harness();
    await historyScreen(h);
    const filters = document.querySelector('.proformas-filters') as HTMLElement;
    const search = screen.getByLabelText('Buscar proforma') as HTMLInputElement;
    expect(search).toHaveAttribute('id', 'proformas-history-search');
    expect(search).toHaveAttribute('aria-label', 'Buscar proforma');
    expect(search).toHaveAttribute('placeholder', 'Número, cliente, teléfono o CI');
    expect(search.maxLength).toBe(128);
    const searchLabel = search.closest('label') as HTMLElement;
    expect(searchLabel).toHaveClass('proformas-history-search');
    expect(searchLabel).toHaveTextContent('Buscar proforma');
    const hint = screen.getByText('Busca en número, cliente, teléfono o documento (CI/NIT) de todo el historial; no esconde filas cargadas.');
    expect(hint).toHaveClass('proformas-search-hint');
    // The hint is a note below the filter row, outside the row and outside the search label (S12).
    expect(hint.tagName).toBe('P');
    expect(filters.contains(hint)).toBe(false);
    expect(searchLabel.contains(hint)).toBe(false);
    expect(filters.nextElementSibling).toBe(hint);
    // One bar: the status tabs first, then the search growing beside them; a clerk has no branch select.
    expect(filters.children).toHaveLength(2);
    expect(filters.children[0]).toHaveClass('proformas-tabs');
    expect(filters.children[0].querySelectorAll('button')).toHaveLength(3);
    expect(filters.children[1]).toBe(searchLabel);
    expect(screen.queryByLabelText('Para qué sucursal')).not.toBeInTheDocument();
  });

  it('returns to page 1 when the status or the search changes', async () => {
    const h = harness({ page: url => {
      const page = Number(new URL(url, 'http://localhost').searchParams.get('page') ?? '1');
      return json(JSON.stringify({ page, page_size: 25, total: 60, proformas: [summary()] }));
    } });
    await historyScreen(h);
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/proformas?page=2&page_size=25'));
    fireEvent.click(screen.getByRole('button', { name: 'Vigentes' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas?status=issued&page=1&page_size=25'));
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas?status=issued&page=2&page_size=25'));
    fireEvent.change(screen.getByLabelText('Buscar proforma'), { target: { value: 'Ana' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/proformas?status=issued&search=Ana&page=1&page_size=25'));
  });

  it('keeps the warehouse branch select beside the tabs and the wide search', async () => {
    const h = harness();
    await historyScreen(h, { warehouse: true });
    const filters = document.querySelector('.proformas-filters') as HTMLElement;
    const searchLabel = screen.getByLabelText('Buscar proforma').closest('label') as HTMLElement;
    const branchLabel = screen.getByLabelText('Para qué sucursal').closest('label') as HTMLElement;
    expect(branchLabel).toHaveClass('proformas-history-branch');
    expect(filters.children).toHaveLength(3);
    expect(filters.children[0]).toHaveClass('proformas-tabs');
    expect(filters.children[1]).toBe(searchLabel);
    expect(filters.children[2]).toBe(branchLabel);
  });

  it('opens the selected document in a lateral drawer, with its facts, lines, total and PDF', async () => {
    const h = harness();
    await historyScreen(h);
    const drawer = await openDetail('PF-2-000012');
    expect(h.calls.some(call => call.url === '/api/proformas/12')).toBe(true);
    expect(drawer).toHaveClass('ui-drawer');
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(screen.queryByRole('complementary', { name: 'Detalle de la proforma' })).not.toBeInTheDocument();
    expect(within(drawer).getByText(/Detalle de la proforma/)).toBeInTheDocument();
    expect(within(drawer).getByText('2 × CAR · NS40ZL')).toBeInTheDocument();
    expect(within(drawer).getByText('4 × Agua acidulada')).toBeInTheDocument();
    expect(within(drawer).getByText(/Bs 96.000,00 cada uno · mínimo Bs 85.000,00/)).toBeInTheDocument();
    expect(within(drawer).getByText('Total cotizado').closest('.proformas-total')).toHaveTextContent('Bs 224.000,00');
    const link = within(drawer).getByRole('link', { name: 'Descargar PDF' });
    expect(link).toHaveAttribute('href', '/api/proformas/12/proforma.pdf');
    expect(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('closes the drawer with its own close control and returns to the list', async () => {
    const h = harness();
    await historyScreen(h);
    const drawer = await openDetail('PF-2-000012');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Cerrar el detalle de la proforma' }));
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('annuls once with its motive in a ConfirmModal, states one message and keeps the document visible', async () => {
    let annulled = false;
    const h = harness({
      page: () => json(pageBody(annulled
        ? [summary({ status: 'voided', void_motive: 'El cliente no compró' }), annulledRow()]
        : [summary(), annulledRow()])),
      void: () => { annulled = true; return json(JSON.stringify({ proforma: voidedDocument() })); },
    });
    await historyScreen(h);
    const drawer = await openDetail('PF-2-000012');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Anular' }));
    const modal = voidModal();
    expect(within(modal).getByRole('group', { name: 'Anular esta proforma' })).toBeInTheDocument();
    // The motive is mandatory: an empty one is refused before anything leaves the screen.
    fireEvent.click(within(modal).getByRole('button', { name: 'Confirmar anulación' }));
    expect(within(modal).getByRole('alert')).toHaveTextContent('Escribí el motivo de la anulación.');
    expect(h.writes()).toHaveLength(0);
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: '  El cliente no compró  ' } });
    fireEvent.change(within(modal).getByLabelText('Nota (opcional)'), { target: { value: ' Volvió al día siguiente ' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Confirmar anulación' }));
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
    // The modal closes and the drawer stays closed after the annulment; the row is struck.
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    await waitFor(() => expect(rowOf('PF-2-000012')).toHaveClass('voided'));
    expect(within(rowOf('PF-2-000012')).getByText('Motivo: El cliente no compró')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Anular' })).not.toBeInTheDocument();
    // Reopening the same row shows the voided facts and keeps the PDF available, with no second annulment.
    fireEvent.click(screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' }));
    const reopened = await screen.findByRole('dialog', { name: 'PF-2-000012' });
    expect(within(reopened).getByRole('heading', { level: 3, name: 'Anulada' })).toBeInTheDocument();
    expect(within(reopened).getByText('El cliente no compró')).toBeInTheDocument();
    expect(within(reopened).getByText('Volvió al día siguiente')).toBeInTheDocument();
    expect(within(reopened).getByRole('link', { name: 'Descargar PDF' }))
      .toHaveAttribute('href', '/api/proformas/12/proforma.pdf');
    expect(within(reopened).queryByRole('button', { name: 'Anular' })).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(1);
  });

  it('cancels the annulment modal without writing, closes the drawer and reopens the issued document', async () => {
    const h = harness();
    await historyScreen(h);
    const trigger = screen.getByRole('button', { name: 'Ver la proforma PF-2-000012' });
    const drawer = await openDetail('PF-2-000012');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Anular' }));
    const modal = voidModal();
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: 'A medias' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
    fireEvent.click(trigger);
    const reopened = await screen.findByRole('dialog', { name: 'PF-2-000012' });
    expect(within(reopened).getByRole('button', { name: 'Anular' })).toBeInTheDocument();
  });

  it('confirms exactly once while the annulment is in flight', async () => {
    let release: (() => void) | null = null;
    const held = new Promise<void>(resolve => { release = resolve; });
    const h = harness({ void: async () => { await held; return json(JSON.stringify({ proforma: voidedDocument() })); } });
    await historyScreen(h);
    const drawer = await openDetail('PF-2-000012');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Anular' }));
    const modal = voidModal();
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: 'El cliente no compró' } });
    const confirm = within(modal).getByRole('button', { name: 'Confirmar anulación' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    expect(voidModal()).toHaveAttribute('aria-busy', 'true');
    release!();
    await screen.findAllByText('Anulada');
    expect(h.writes()).toHaveLength(1);
  });

  it('refuses an annulled answer that does not repeat the motive, and keeps the form', async () => {
    const h = harness({ void: () => json(JSON.stringify({ proforma: voidedDocument({ void_motive: 'otra cosa' }) })) });
    await historyScreen(h);
    const drawer = await openDetail('PF-2-000012');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Anular' }));
    const modal = voidModal();
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: 'El cliente no compró' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Confirmar anulación' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La respuesta del servidor no es válida. No pudimos confirmar la proforma.');
    expect(within(voidModal()).getByLabelText('Motivo')).toHaveValue('El cliente no compró');
    expect(screen.queryByText(/anulada:/i)).not.toBeInTheDocument();
  });

  it('states an already annulled quote with its motive and no annulment form', async () => {
    const h = harness({ detail: () => json(voidedDocument({ id: 9, number: 'PF-2-000009',
      customer: { name: 'Juan Pérez', phone: '', document: '' }, total: '96000.00',
      lines: [line({ quantity: 1, subtotal: '96000.00' })],
      void_motive: 'El cliente no compró', void_note: 'Volvió al día siguiente' })) });
    await historyScreen(h);
    const drawer = await openDetail('PF-2-000009');
    expect(screen.getAllByText('Anulada').length).toBeGreaterThan(0);
    expect(within(drawer).getByRole('heading', { level: 3, name: 'Anulada' })).toBeInTheDocument();
    expect(within(drawer).getByText('El cliente no compró')).toBeInTheDocument();
    expect(within(drawer).getByText('Volvió al día siguiente')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Anular' })).not.toBeInTheDocument();
  });

  it('keeps the narrow history row facts and the single-column layout rules', () => {
    const styles = readFileSync(`${import.meta.dirname}/proformas.css`, 'utf8');
    expect(styles).toMatch(/@media\s*\(max-width:\s*1100px\)[\s\S]*?\.proformas-history-layout[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-col-when[\s\S]*?display:\s*none/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-col-branch[\s\S]*?display:\s*none/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-col-expires[\s\S]*?display:\s*none/);
    expect(styles).toMatch(/\.proformas-history-row\s+td\s*\{[^}]*height:\s*44px/);
    // The filter bar is one wrapping row: tabs, a wide search that grows to 560px and, for the
    // warehouse, a 220px branch select; it stacks in one full-width column at 767.
    expect(styles).toMatch(/\.proformas-filters\s*\{[^}]*display:\s*flex/);
    expect(styles).toMatch(/\.proformas-filters\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(styles).toMatch(/\.proformas-filters\s*\{[^}]*align-items:\s*(?:flex-)?end/);
    // The tabs fieldset resets the browser defaults so its bottom edge aligns with the 44px search.
    expect(styles).toMatch(/\.proformas-tabs\s*\{[^}]*margin:\s*0/);
    expect(styles).toMatch(/\.proformas-tabs\s*\{[^}]*padding:\s*0/);
    expect(styles).toMatch(/\.proformas-tabs\s*\{[^}]*border:\s*0/);
    expect(styles).toMatch(/\.proformas-tabs\s*\{[^}]*min-inline-size:\s*0/);
    expect(styles).toMatch(/\.proformas-filters\s+\.proformas-history-search\s*\{[^}]*flex:\s*1 1 320px/);
    expect(styles).toMatch(/\.proformas-filters\s+\.proformas-history-search\s*\{[^}]*max-width:\s*560px/);
    expect(styles).toMatch(/\.proformas-filters\s+\.proformas-history-branch\s*\{[^}]*flex:\s*0 1 220px/);
    expect(styles).toMatch(/\.proformas-filters\s+input,\s*\.proformas-filters\s+select\s*\{[^}]*min-height:\s*44px/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-filters\s*\{[^}]*flex-direction:\s*column/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.proformas-filters\s+\.proformas-history-search[^{]*\{[^}]*width:\s*100%[^}]*max-width:\s*none/);
    // The hint sits outside the row as a note, so it never stretches the row or shifts its baseline.
    expect(styles).toMatch(/\.proformas-filters\s*\+\s*\.proformas-search-hint\s*\{[^}]*margin:\s*0/);
  });
});
