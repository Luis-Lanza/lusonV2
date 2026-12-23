import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import BranchClosings from './BranchClosings';
import { notifyClosingInvalidation } from '../../useInventory';
import {
  closingHistoryUnavailable, closingDocumentUnavailable,
} from './api';
import {
  closingBranchWaitingMarker, closingBranchNoActionMarker, closingPendingCorrectionMarker,
  closingPeriod, closingPeriodLabel,
} from './model';

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const countedLine = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 1, catalog_entry_id: 1, brand: 'Bosch', model: 'S4', capacity_ah: '45',
  polarity: 'L', expected_quantity: 4, counted_quantity: 4, held_in_case_quantity: 0, ...overrides,
});

const offerFor = (row: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
  period_start: row.period_start, cut_at: row.cut_at, sales_total: '0.00',
  commission_rate_percent: '4.50', commission_base: '0.00', commission_amount: '0.00',
  cash_sales: '0.00', cash_expenses: '0.00', card_total: '0.00', transfer_total: '0.00',
  cheque_total: '0.00', counted_cash: '0.00', contributed_cash: '0.00', closing_cash: '0.00',
  observation: `Observación de la rendición #${String(row.id)}`,
  count_lines: [{ variant_id: 1, expected_quantity: 4, counted_quantity: 4 }],
  ...overrides,
});

const rowRound = (row: Record<string, unknown>, number: number,
  decision: '' | 'accepted' | 'rejected', overrides: Record<string, unknown> = {}) => ({
  id: number, round: number, offer: offerFor(row), proposed_by_account_id: 1,
  proposed_at: '2026-12-12T18:05:00Z', decision, decision_reason: '',
  decided_by_account_id: null, decided_at: null, ...overrides,
});

/** One complete settlement document for a tray row, valid under the strict closing parser. */
const documentFor = (row: Record<string, unknown>, overrides: Record<string, unknown> = {}) => {
  const status = row.status as string;
  const open = status === 'open';
  const closed = status === 'closed';
  const rounds = status === 'proposed'
    ? [rowRound(row, 1, '')]
    : status === 'rejected'
      ? [rowRound(row, 1, 'rejected', { decision_reason: 'Falta contar el plomo',
        decided_by_account_id: 2, decided_at: '2026-12-13T10:00:00Z' })]
      : closed
        ? [rowRound(row, 1, 'accepted', { decided_by_account_id: 2,
          decided_at: '2026-11-13T10:00:00Z' })]
        : [];
  return {
    id: row.id, branch_location_id: row.branch_location_id, branch_name: row.branch_name,
    status, period_start: row.period_start, cut_at: row.cut_at,
    closed_at: closed ? row.closed_at : null,
    commission_rate_percent: open ? null : '4.50',
    opening_cash: '0.00', cash_sales: '0.00', cash_expenses: '0.00', cash_effective: '0.00',
    expected_cash: '0.00', cash_movement_totals: [],
    counted_cash: open ? null : '0.00', cash_difference: open ? null : '0.00',
    contributed_cash: '0.00', closing_cash: open ? null : '0.00',
    taken_cash: open ? null : '0.00', sales_total: '0.00', commission_base: '0.00',
    commission_amount: '0.00', card_total: '0.00', transfer_total: '0.00', cheque_total: '0.00',
    observation: `Observación de la rendición #${String(row.id)}`,
    opened_by_account_id: 1,
    count_lines: [countedLine({ counted_quantity: open ? null : 4 })],
    material_lines: [], rounds, expenses: [], corrections: [], ...overrides,
  };
};

const historyRow = (overrides: Record<string, unknown> = {}) => ({
  id: 128, branch_location_id: 2, branch_name: 'Sopocachi', status: 'proposed',
  period_start: '2026-11-12T18:00:00Z', cut_at: '2026-12-12T18:30:00Z', closed_at: null,
  pending_correction: false, ...overrides,
});

const rows = () => [
  historyRow(),
  historyRow({ id: 127, status: 'closed', period_start: '2026-10-12T18:00:00Z',
    cut_at: '2026-11-12T18:30:00Z', closed_at: '2026-11-13T18:00:00Z', pending_correction: true }),
  historyRow({ id: 126, status: 'closed', period_start: '2026-09-12T18:00:00Z',
    cut_at: '2026-10-12T18:30:00Z', closed_at: '2026-10-13T18:00:00Z', pending_correction: false }),
  historyRow({ id: 125, status: 'rejected', period_start: '2026-08-12T18:00:00Z',
    cut_at: '2026-09-12T18:30:00Z', closed_at: null, pending_correction: false }),
];

const manyRows = (count = 100) => Array.from({ length: count }, (_, index) =>
  historyRow({ id: 1000 - index, status: 'closed',
    period_start: '2026-11-12T18:00:00Z', cut_at: '2026-12-12T18:30:00Z',
    closed_at: '2026-12-13T18:00:00Z', pending_correction: false }));

const matchesSearch = (row: Record<string, unknown>, search: string): boolean => {
  const needle = search.toLocaleLowerCase('es');
  return [String(row.id), String(row.branch_name), String(row.period_start),
    String(row.cut_at), String(row.closed_at ?? '')]
    .some(value => value.toLocaleLowerCase('es').includes(needle));
};

const statusCounts = (scope: readonly Record<string, unknown>[]) => ({
  open: scope.filter(row => row.status === 'open').length,
  proposed: scope.filter(row => row.status === 'proposed').length,
  rejected: scope.filter(row => row.status === 'rejected').length,
  closed: scope.filter(row => row.status === 'closed').length,
  correction_pending: scope.filter(row => row.pending_correction === true).length,
});

function server(initialRows: readonly Record<string, unknown>[] = rows(),
  options: { failHistory?: () => boolean; failDetail?: (id: number) => boolean } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const parsed = new URL(url, 'http://localhost');
    if (parsed.pathname === '/api/closings/branch-history') {
      if (options.failHistory?.()) return json({ error: 'service_unavailable' }, 503);
      const branchID = Number(parsed.searchParams.get('branch_location_id'));
      const page = Number(parsed.searchParams.get('page') ?? '1');
      const pageSize = Number(parsed.searchParams.get('page_size') ?? '25');
      const status = parsed.searchParams.get('status');
      const search = parsed.searchParams.get('search');
      const branchRows = initialRows.filter(row => row.branch_location_id === branchID);
      const scope = search === null ? branchRows
        : branchRows.filter(row => matchesSearch(row, search));
      const filtered = scope.filter(row => {
        if (status === null) return true;
        if (status === 'correction_pending') return row.pending_correction === true;
        return row.status === status;
      });
      const start = (page - 1) * pageSize;
      return json({
        page, page_size: pageSize, total_closings: filtered.length,
        status_counts: statusCounts(scope),
        closings: filtered.slice(start, start + pageSize),
      });
    }
    const detail = /^\/api\/closings\/(\d+)$/.exec(parsed.pathname);
    if (detail && init.method !== 'POST') {
      const id = Number(detail[1]);
      if (options.failDetail?.(id)) return json({ error: 'service_unavailable' }, 503);
      const row = initialRows.find(entry => entry.id === id);
      if (row === undefined) return json({ error: 'not_found' }, 404);
      return json(documentFor(row));
    }
    const decision = /^\/api\/closings\/(\d+)\/decision$/.exec(parsed.pathname);
    if (decision && init.method === 'POST') {
      const id = Number(decision[1]);
      const row = initialRows.find(entry => entry.id === id);
      if (row === undefined) return json({ error: 'not_found' }, 404);
      const body = JSON.parse(String(init.body)) as { decision: string; reason?: string };
      if (body.decision === 'accepted') {
        const document = documentFor(row, {
          status: 'closed', closed_at: '2026-12-13T18:00:00Z',
          commission_rate_percent: '4.50', counted_cash: '0.00', cash_difference: '0.00',
          closing_cash: '0.00', taken_cash: '0.00',
          rounds: [rowRound(row, 1, 'accepted', { decided_by_account_id: 2,
            decided_at: '2026-12-13T10:00:00Z' })],
        });
        Object.assign(row, { status: 'closed', closed_at: '2026-12-13T18:00:00Z' });
        return json(document);
      }
      const document = documentFor(row, {
        status: 'rejected', closed_at: null,
        rounds: [rowRound(row, 1, 'rejected', { decision_reason: body.reason ?? '',
          decided_by_account_id: 2, decided_at: '2026-12-13T10:00:00Z' })],
      });
      Object.assign(row, { status: 'rejected', closed_at: null });
      return json(document);
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    historyCalls: () => calls.filter(call => call.url.includes('/api/closings/branch-history')) };
}

function mount(h: ReturnType<typeof server>) {
  return render(<BranchClosings csrf={csrf} branch={2} branchName="Sopocachi"
    fetcher={h.fetcher} />);
}

const tray = () => screen.getByRole('region', { name: 'Bandeja de Sopocachi' });
const detailPanel = () => screen.getByRole('complementary',
  { name: 'Detalle de la rendición seleccionada' });
const rowOf = (id: number) => screen.getByRole('button',
  { name: `Abrir rendición #${id}` }).closest('tr') as HTMLElement;

describe('the branch tray', () => {
  it('renders the dense table: period, status, cut date and the waiting marker only on waiting rows', async () => {
    const h = server();
    mount(h);
    await screen.findByRole('heading', { name: 'Bandeja de Sopocachi' });
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(h.historyCalls()[0].url)
      .toBe('/api/closings/branch-history?branch_location_id=2&page=1&page_size=25');
    expect(within(tray()).getAllByRole('columnheader').map(header => header.textContent))
      .toEqual(['Rendición', 'Estado', 'Para vos', 'Última acción']);
    expect(within(tray()).getAllByRole('row')).toHaveLength(5);
    const first = rowOf(128);
    expect(first).toHaveTextContent('#128');
    expect(first).toHaveTextContent(closingPeriodLabel(
      closingPeriod('2026-11-12T18:00:00Z', '2026-12-12T18:30:00Z')));
    expect(within(first).getByText('Propuesta a la sucursal')).toBeInTheDocument();
    expect(within(first).getByText(closingBranchWaitingMarker)).toBeInTheDocument();
    const correction = rowOf(127);
    expect(within(correction).getByText('Cerrada')).toBeInTheDocument();
    expect(within(correction).getByText(closingBranchWaitingMarker)).toBeInTheDocument();
    expect(within(correction).getByText(closingPendingCorrectionMarker)).toBeInTheDocument();
    const closed = rowOf(126);
    expect(within(closed).getByText('Cerrada')).toBeInTheDocument();
    expect(within(closed).queryByText(closingBranchWaitingMarker)).not.toBeInTheDocument();
    expect(within(closed).getByText(closingBranchNoActionMarker)).toBeInTheDocument();
    const rejected = rowOf(125);
    expect(within(rejected).getByText('Devuelta por la sucursal')).toBeInTheDocument();
    expect(within(rejected).queryByText(closingBranchWaitingMarker)).not.toBeInTheDocument();
    // The header states the branch's total and how many rows wait for its decision.
    expect(screen.getByText('4 rendiciones · 2 esperan tu decisión')).toBeInTheDocument();
    // The first row is selected and its document loads beside the tray.
    await screen.findByText('Observación de la rendición #128');
  });

  it('shows every status chip with the counts from status_counts and filters on the server', async () => {
    const h = server();
    mount(h);
    const group = await screen.findByRole('group', { name: 'Filtrar por estado' });
    await waitFor(() => expect(within(group).getByRole('button', { name: /^Todas/ }))
      .toHaveTextContent('4'));
    expect(within(group).getAllByRole('button').map(button => button.tagName)).toEqual(
      ['BUTTON', 'BUTTON', 'BUTTON', 'BUTTON', 'BUTTON', 'BUTTON']);
    expect(within(group).getByRole('button', { name: /^Todas/ })).toHaveTextContent('Todas 4');
    expect(within(group).getByRole('button', { name: /^Abierta/ })).toHaveTextContent('Abierta 0');
    expect(within(group).getByRole('button', { name: /^Propuesta a la sucursal/ }))
      .toHaveTextContent('Propuesta a la sucursal 1');
    expect(within(group).getByRole('button', { name: /^Devuelta por la sucursal/ }))
      .toHaveTextContent('Devuelta por la sucursal 1');
    expect(within(group).getByRole('button', { name: /^Cerrada/ })).toHaveTextContent('Cerrada 2');
    expect(within(group).getByRole('button', { name: /^Corrección pendiente/ }))
      .toHaveTextContent('Corrección pendiente 1');
    const closed = within(group).getByRole('button', { name: /^Cerrada/ });
    fireEvent.click(closed);
    await waitFor(() => expect(closed).toHaveAttribute('aria-pressed', 'true'));
    expect(within(group).getByRole('button', { name: /^Todas/ }))
      .toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&status=closed'))
      .toBe(true));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Abrir rendición #128' }))
      .not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Abrir rendición #127' })).toBeInTheDocument();
    const correction = within(group).getByRole('button', { name: /^Corrección pendiente/ });
    fireEvent.click(correction);
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&status=correction_pending'))
      .toBe(true));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Abrir rendición #126' }))
      .not.toBeInTheDocument());
  });

  it('searches on the server after a debounce, resets the page, clears with Escape and shows Sin coincidencias', async () => {
    const h = server(manyRows(30));
    mount(h);
    const pager = await screen.findByRole('navigation', { name: 'Paginación de la bandeja' });
    await screen.findByRole('button', { name: 'Abrir rendición #1000' });
    fireEvent.click(within(pager).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=2&page_size=25'))
      .toBe(true));
    const search = screen.getByLabelText('Buscar en la bandeja');
    expect(search).toHaveAttribute('placeholder', 'Número, período u observación');
    fireEvent.change(search, { target: { value: 'Sopocachi' } });
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&search=Sopocachi'))
      .toBe(true));
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    await waitFor(() => expect(h.historyCalls().at(-1)?.url)
      .toBe('/api/closings/branch-history?branch_location_id=2&page=1&page_size=25'));
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(await screen.findByText('Sin coincidencias para «zzz».')).toBeInTheDocument();
    expect(screen.getByText(
      /Probá con el número de rendición, el período o una palabra de la observación/))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Limpiar búsqueda' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(search).toHaveValue('');
    await screen.findByRole('button', { name: 'Abrir rendición #1000' });
  });

  it('pages 25/50/100 on the server and keeps the filter and the search while paging', async () => {
    const h = server(manyRows(100));
    mount(h);
    const pager = () => screen.getByRole('navigation', { name: 'Paginación de la bandeja' });
    await screen.findByRole('button', { name: 'Abrir rendición #1000' });
    expect(within(pager()).getByText(/Mostrando 1–25 de 100 rendiciones/)).toBeInTheDocument();
    const size = within(pager()).getByLabelText('Rendiciones por página');
    expect(within(size).getAllByRole('option').map(option => option.getAttribute('value')))
      .toEqual(['25', '50', '100']);
    const group = screen.getByRole('group', { name: 'Filtrar por estado' });
    fireEvent.click(within(group).getByRole('button', { name: /^Cerrada/ }));
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&status=closed'))
      .toBe(true));
    const search = screen.getByLabelText('Buscar en la bandeja');
    fireEvent.change(search, { target: { value: 'Sopocachi' } });
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&status=closed&search=Sopocachi'))
      .toBe(true));
    fireEvent.click(within(pager()).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=2&page_size=25&status=closed&search=Sopocachi'))
      .toBe(true));
    expect(within(pager()).getByText('2', { selector: '.current-page' })).toBeInTheDocument();
    fireEvent.change(within(pager()).getByLabelText('Rendiciones por página'),
      { target: { value: '50' } });
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=50&status=closed&search=Sopocachi'))
      .toBe(true));
    await waitFor(() => expect(within(pager()).getByText(/Mostrando 1–50 de 100 rendiciones/))
      .toBeInTheDocument());
    fireEvent.click(within(pager()).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=2&page_size=50&status=closed&search=Sopocachi'))
      .toBe(true));
  });

  it('shows the loading state, the empty branch state and the no-match state with its clear action', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const base = server();
    const slow = vi.fn<typeof fetch>(async (input, init = {}) => {
      if (String(input).includes('/api/closings/branch-history')) await gate;
      return base.fetcher(input as string, init as RequestInit);
    });
    const view = render(<BranchClosings csrf={csrf} branch={2} branchName="Sopocachi"
      fetcher={slow} />);
    expect(await screen.findByText('Consultando las rendiciones de la sucursal…'))
      .toBeInTheDocument();
    release();
    await screen.findByRole('button', { name: 'Abrir rendición #128' });
    view.unmount();

    const empty = server([]);
    mount(empty);
    expect(await screen.findByText(
      'La sucursal no tiene una rendición abierta ni cerrada todavía.')).toBeInTheDocument();
    expect(screen.getByText(
      /La bandeja queda vacía hasta que el Almacén proponga la primera rendición de Sopocachi\./))
      .toBeInTheDocument();
    expect(await screen.findByRole('navigation', { name: 'Paginación de la bandeja' }))
      .toHaveTextContent(/Mostrando 0–0 de 0 rendiciones/);
    const idle = within(detailPanel()).getByText(
      'Elegí una rendición de la bandeja para abrirla acá.');
    expect(idle.closest('.branch-detail-state')).toHaveClass('branch-detail-idle');
  });

  it('shows the tray error and retries the read', async () => {
    let fail = true;
    const h = server(rows(), { failHistory: () => fail });
    mount(h);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(closingHistoryUnavailable);
    const retry = within(alert).getByRole('button', { name: 'Reintentar' });
    fail = false;
    fireEvent.click(retry);
    await screen.findByRole('button', { name: 'Abrir rendición #128' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('selects a row, loads its detail once and renders the decision document beside the tray', async () => {
    const h = server();
    mount(h);
    await screen.findByText('Observación de la rendición #128');
    expect(h.calls.filter(call => call.url === '/api/closings/128')).toHaveLength(1);
    expect(h.calls.some(call => call.url.startsWith('/api/closings?'))).toBe(false);
    expect(screen.getByRole('button', { name: 'Abrir rendición #128' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(detailPanel()).getByText('Rendición de cuentas · Sopocachi'))
      .toBeInTheDocument();
    const detail = detailPanel();
    expect(detail.querySelector('.closing-detail-view')).not.toBeNull();
    const action = within(detail).getByRole('region', { name: 'Tu decisión' });
    const tabs = within(detail).getByRole('tablist', { name: 'Rendición' });
    expect(action.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    const balances = within(detail).getByRole('group', { name: 'Saldos de la rendición' });
    expect(balances).toHaveClass('closing-detail-balances');
    expect(within(balances).getAllByRole('button').map(button =>
      button.querySelector('small')?.textContent))
      .toEqual(['Caja operativa', 'Fondo de compras', 'Materiales']);
    expect(within(detail).getByRole('region', { name: 'Rondas de esta rendición' }))
      .toBeInTheDocument();
    const closed = screen.getByRole('button', { name: 'Abrir rendición #126' });
    fireEvent.click(closed);
    await screen.findByText('Observación de la rendición #126');
    expect(closed).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Abrir rendición #128' }))
      .toHaveAttribute('aria-pressed', 'false');
    expect(h.calls.filter(call => call.url === '/api/closings/126')).toHaveLength(1);
    expect(within(detailPanel()).getByText('Observación de la rendición #126'))
      .toBeInTheDocument();
  });

  it('shows the detail loading state and the detail error with its retry', async () => {
    let fail = true;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const serverWithGate = server(rows(), { failDetail: id => fail && id === 128 });
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      if (String(input) === '/api/closings/128' && !fail) await gate;
      return serverWithGate.fetcher(input as string, init as RequestInit);
    });
    const view = render(<BranchClosings csrf={csrf} branch={2} branchName="Sopocachi"
      fetcher={fetcher} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(closingDocumentUnavailable);
    expect(alert).toHaveClass('branch-detail-error');
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Recargar la rendición' }));
    expect(await screen.findByText('Consultando la rendición de la sucursal…'))
      .toBeInTheDocument();
    const loading = screen.getByText('Consultando la rendición de la sucursal…')
      .closest('.branch-detail-state') as HTMLElement;
    expect(loading).toHaveClass('branch-detail-loading');
    expect(loading.querySelector('.branch-detail-skeleton')).not.toBeNull();
    release();
    expect(await screen.findByText('Observación de la rendición #128')).toBeInTheDocument();
    view.unmount();
  });

  it('keeps the decision contracts in the panel: accepting closes the rendition', async () => {
    const h = server();
    mount(h);
    const accept = await screen.findByRole('button', { name: 'Aceptar y cerrar la rendición' });
    fireEvent.click(accept);
    await waitFor(() => expect(h.calls.some(call =>
      call.url === '/api/closings/128/decision' && call.init.method === 'POST')).toBe(true));
    const posted = h.calls.find(call =>
      call.url === '/api/closings/128/decision' && call.init.method === 'POST');
    expect(posted?.init.body).toBe('{"decision":"accepted"}');
    expect(await screen.findByText('Rendición cerrada: la sucursal vuelve a operar.'))
      .toBeInTheDocument();
  });

  it('collapses the status chips behind an accessible toggle and keeps the filter behaviour', async () => {
    const h = server();
    mount(h);
    await screen.findByRole('button', { name: 'Abrir rendición #128' });
    const group = await screen.findByRole('group', { name: 'Filtrar por estado' });
    const toggle = screen.getByRole('button', { name: /^Filtros/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', group.id);
    expect(group.id).not.toBe('');
    expect(group).toHaveAttribute('data-expanded', 'false');
    expect(toggle).toHaveTextContent('Filtros · Todas (4)');
    expect(toggle.querySelector('span[aria-hidden="true"]')).not.toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(group).toHaveAttribute('data-expanded', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(group).toHaveAttribute('data-expanded', 'false');
    fireEvent.click(toggle);
    fireEvent.click(within(group).getByRole('button', { name: /^Cerrada/ }));
    await waitFor(() => expect(h.historyCalls().some(call =>
      call.url === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=25&status=closed'))
      .toBe(true));
    expect(toggle).toHaveTextContent('Filtros · Cerrada (2)');
  });

  it('announces the result count and the no-match outcome in its status region', async () => {
    const h = server();
    mount(h);
    await screen.findByRole('button', { name: 'Abrir rendición #128' });
    expect(within(tray()).getByRole('status')).toHaveTextContent('4 rendiciones de Sopocachi');
    expect(within(tray()).getByRole('status'))
      .toHaveTextContent('Mostrando 1–4 de 4 rendiciones');
    const search = screen.getByLabelText('Buscar en la bandeja');
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(await screen.findByText('Sin coincidencias para «zzz».')).toBeInTheDocument();
    await waitFor(() => expect(within(tray()).getByRole('status'))
      .toHaveTextContent('Sin coincidencias para «zzz».'));
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
    await waitFor(() => expect(within(tray()).getByRole('status'))
      .toHaveTextContent('4 rendiciones de Sopocachi'));
  });

  it('opens the detail full-screen at narrow widths with a back path that returns to the tray', async () => {
    const h = server();
    const view = mount(h);
    await screen.findByText('Observación de la rendición #128');
    const root = view.container.querySelector('section.branch-closings') as HTMLElement;
    expect(root).toHaveAttribute('data-detail-open', 'false');
    const back = screen.getByRole('button', { name: 'Volver a la bandeja' });
    expect(back).toHaveClass('branch-detail-back');
    expect(back.querySelector('[aria-hidden="true"]')).not.toBeNull();
    const row = screen.getByRole('button', { name: 'Abrir rendición #127' });
    row.focus();
    fireEvent.click(row);
    expect(root).toHaveAttribute('data-detail-open', 'true');
    await screen.findByText('Observación de la rendición #127');
    fireEvent.click(back);
    expect(root).toHaveAttribute('data-detail-open', 'false');
    expect(row).toHaveFocus();
  });

  it('styles the lateral detail states to fill the panel without moving the tray', () => {
    const styles = readFileSync(`${import.meta.dirname}/branch-closings.css`, 'utf8');
    expect(styles).toMatch(
      /\.branch-detail-state\s*\{[^}]*width:\s*100%[^}]*min-height:/);
    expect(styles).toMatch(
      /\.branch-detail-skeleton\s*\{[^}]*display:\s*grid/);
  });

  it('styles the narrow 390 px layout: collapsible filters, full-screen detail and dense rows', () => {
    const styles = readFileSync(`${import.meta.dirname}/branch-closings.css`, 'utf8');
    expect(styles).toMatch(/\.branch-filter-toggle\s*\{[^}]*display:\s*none/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.branch-filter-toggle\s*\{[^}]*display:\s*flex/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.branch-status-filters\[data-expanded="false"\]\s*\{[^}]*display:\s*none/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.branch-closings\[data-detail-open="true"\]\s+\.branch-detail\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.branch-detail-back\s*\{[^}]*display:\s*inline-flex/);
    expect(styles).toMatch(/\.branch-tray-table\s*\{[^}]*min-width:\s*660px[^}]*table-layout:\s*fixed/);
    expect(styles).toMatch(/\.branch-tray-table tr\s*\{[^}]*height:\s*44px/);
    expect(styles).toMatch(/\.branch-tray-table td\s*\{[^}]*white-space:\s*nowrap/);
    expect(styles).toMatch(/\.branch-tray-table-wrap\s*\{[^}]*overflow:\s*auto/);
    expect(styles).toMatch(/\.branch-tray \.branch-rend-link:focus-visible\s*\{[^}]*outline-offset:\s*-2px/);
    expect(styles).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.branch-tray \.pager \.page-controls button[^}]*min-height:\s*44px/);
    expect(styles).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it('re-reads the tray and the selected detail when the closing stream announces a warehouse act', async () => {
    const listed = rows();
    const h = server(listed);
    mount(h);
    await screen.findByText('Observación de la rendición #128');
    const historyReads = h.historyCalls().length;
    const detailReads = h.calls.filter(call => call.url === '/api/closings/128').length;
    Object.assign(listed[0], { status: 'closed', closed_at: '2026-12-13T18:00:00Z' });
    act(() => notifyClosingInvalidation());
    await waitFor(() => expect(h.historyCalls().length).toBeGreaterThan(historyReads));
    await waitFor(() => expect(
      h.calls.filter(call => call.url === '/api/closings/128').length)
      .toBeGreaterThan(detailReads));
    await waitFor(() => expect(within(rowOf(128)).getByText('Cerrada')).toBeInTheDocument());
  });

  it('re-reads the tray after a local decision so the row and its counts are never stale', async () => {
    const h = server();
    mount(h);
    await screen.findByText('Observación de la rendición #128');
    const historyReads = h.historyCalls().length;
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar y cerrar la rendición' }));
    await waitFor(() => expect(h.calls.some(call =>
      call.url === '/api/closings/128/decision' && call.init.method === 'POST')).toBe(true));
    await waitFor(() => expect(h.historyCalls().length).toBeGreaterThan(historyReads));
    await waitFor(() => expect(within(rowOf(128)).getByText('Cerrada')).toBeInTheDocument());
  });

  it('keeps the rejection contract: the motive is mandatory and the decision carries it', async () => {
    const h = server();
    mount(h);
    const reject = await screen.findByRole('button', { name: 'Rechazar la propuesta' });
    fireEvent.click(reject);
    const send = screen.getByRole('button', { name: 'Enviar rechazo al Almacén' });
    expect(send).toBeDisabled();
    const motive = screen.getByLabelText('Motivo del rechazo');
    fireEvent.change(motive, { target: { value: 'Falta contar el plomo' } });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(h.calls.some(call =>
      call.url === '/api/closings/128/decision' && call.init.method === 'POST')).toBe(true));
    const posted = h.calls.find(call =>
      call.url === '/api/closings/128/decision' && call.init.method === 'POST');
    expect(posted?.init.body)
      .toBe('{"decision":"rejected","reason":"Falta contar el plomo"}');
    expect(await screen.findByText(
      'Rechazo enviado al Almacén: la rendición vuelve al Almacén y la sucursal sigue congelada.'))
      .toBeInTheDocument();
  });
});
