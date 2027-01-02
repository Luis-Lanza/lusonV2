import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MetricsConsolidated from './MetricsConsolidated';

const json = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'Content-Type': type } });

// One branch read by the branch's own contract, as the administrator's row carries it: the row adds the
// branch, its state and the settlement the read came from and no number of its own (S4, S10).
const closedPeriod = { kind: 'settlement', closing_id: 4, from: '2026-10-20T12:00:00Z',
  to: '2026-11-01T12:00:00Z', label: 'Rendición #4' };
// The range period as the server publishes it: the two instants of the window -- the midnight and the last
// second of the day in Bolivia, which fall on another day in UTC -- and the label of the days those instants
// cover in Bolivia (S1, S3).
const rangePeriod = { kind: 'range', closing_id: null, from: '2026-11-12T04:00:00Z',
  to: '2026-11-13T03:59:59Z', label: 'Del 12/11/2026 al 12/11/2026' };
const sales = { total: '1000.00', batteries: '800.00', cash: '1000.00',
  transfer: '0.00', cheque: '0.00', commission: '36.00', sales: 2, units: 3 };
// A drawer that was counted 100 short of its own expectation: the figure states the count and the line
// under it names the difference, never the expectation disguised as a count (S8).
const cash = { opening: '0.00', sales: '1000.00', expenses: '0.00', expected: '1000.00',
  counted: '900.00', difference: '-100.00' };
// No non-closing fund movements in this fixture: its published expectation still equals opening −
// purchases (500 − 200 = 300). Under S9 the server publishes the expectation including those movements.
const fund = { opening: '500.00', purchases: '200.00', expected: '300.00', counted: null,
  difference: null, replacement: '300.00' };
const materials = { used_units: 3, used_delivered_units: 3, scrap_milli: 1500,
  scrap_delivered_milli: 1500,
  materials: [{ material_id: 1, material: 'Cobre', bought_milli: 1500, delivered_milli: 1500 }] };
const stock = { units: 12 };
const topModels = [{ catalog_entry_id: 1, brand: 'Willard', model: 'UB 12-75', capacity_ah: '75',
  units: 3, money: '800.00' }];
const today = { since: '2026-11-01T12:00:00Z', opening: '0.00', sales: '1000.00', expenses: '0.00',
  effective: '0.00', expected: '1000.00', rate: '4.50', sold: '1000.00',
  commission_base: '800.00', commission: '36.00', movements: [] };
const fundToday = { since: '2026-11-01T12:00:00Z', opening: '0.00', purchases: '200.00',
  effective: '-200.00', balance: '-200.00', documents: 1, used_units: 3, scrap_milli: 1500 };

const settlementAnswer = () => ({ period: closedPeriod,
  source: 'settlement', sales, cash, fund, materials, top_models: topModels, stock, today,
  fund_today: fundToday });
// The administrator's calendar window: one period, its own origin, and no drawer, envelope or sheet --
// the three are null, which is the honest reading of a window nobody counted (S5b, S9).
const rangeAnswer = () => ({ period: rangePeriod, source: 'range',
  sales: { ...sales, commission: '0.00' }, cash: null, fund: null, materials: null,
  top_models: topModels, stock, today, fund_today: fundToday });

const metricsRow = (id: number, name: string, overrides: Record<string, unknown> = {}) => ({
  branch_location_id: id, branch_name: name, state: 'metrics',
  closing_id: (overrides.metrics === undefined ? settlementAnswer() : rangeAnswer()).period.closing_id,
  metrics: settlementAnswer(), ...overrides });
const closedRow = (id = 2, name = 'Sucursal A') => metricsRow(id, name);
const idleRow = (id = 3, name = 'Sucursal B') => ({ branch_location_id: id, branch_name: name,
  state: 'no_closing', closing_id: null, metrics: null });
const rangeRow = (id: number, name: string) => metricsRow(id, name, { closing_id: null,
  metrics: rangeAnswer() });

/** The answer of the last-closing mode: one read per branch, in the directory's own order. */
const lastClosingBody = (rows: unknown[] = [closedRow(), idleRow()]) => json(JSON.stringify(rows));

function setup(reply: (url: string) => Response | Promise<Response> = () =>
  Promise.resolve(lastClosingBody())) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return reply(String(input));
  });
  render(<MetricsConsolidated fetcher={fetcher} />);
  const urls = () => calls.map(call => call.url);
  return { calls, urls, fetcher };
}

/** The block of one branch, named by its heading. */
const branch = (name: string) => screen.getByRole('article', { name });

/** Chooses one mode of the period selector and, in the calendar one, types the two days. */
async function chooseRange(desde: string, hasta: string) {
  fireEvent.change(screen.getByLabelText('Período'), { target: { value: 'range' } });
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: desde } });
  fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: hasta } });
}

describe('the administrator consolidated metrics screen', () => {
  it('reads the last closing of every branch with one passive GET and states the screen it is', async () => {
    const { calls, urls } = setup();
    // The screen opens on the week of closings the warehouse compares (S5): one read for every branch.
    await waitFor(() => expect(urls()).toEqual(['/api/closings/branches/metrics']));
    // A read is a read: this screen has no mutating control at all (S1).
    expect(calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    expect(calls[0].init).not.toHaveProperty('body');
    // The only control of a block discloses what was already read: this screen has no form at all, so no
    // control here can write anything (S1).
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-expanded')))
      .toEqual(['false']);

    expect(screen.getByRole('heading', { level: 1, name: 'Métricas de sucursales' }))
      .toBeInTheDocument();
    // The screen only ever reads, and it says so.
    expect(screen.getByText('Solo lectura')).toBeInTheDocument();
    // Exactly the two modes of S5, and the last closing is the one it opens on.
    const modes = screen.getByLabelText('Período') as HTMLSelectElement;
    expect(within(modes).getAllByRole('option').map(option => (option as HTMLOptionElement).textContent))
      .toEqual(['Último cierre de cada sucursal', 'Rango de fechas']);
    expect(modes.value).toBe('last_closing');
    expect(document.body).toHaveTextContent('El cierre más reciente que firmó cada sucursal');
  });

  it('states each branch with its own cut, its badge and the four figures of its period', async () => {
    setup();
    const block = await screen.findByRole('article', { name: 'Sucursal A' });
    // The branch is the directory's own name, and the cut is the settlement's own instant.
    expect(within(block).getByRole('heading', { level: 3, name: 'Sucursal A' })).toBeInTheDocument();
    expect(block).toHaveTextContent('cerró el 01/11/2026');
    expect(within(block).getByText('Rendición cerrada')).toBeInTheDocument();
    // The four headline figures, each with the line that qualifies it.
    expect(within(block).getByText('Vendió')).toBeInTheDocument();
    expect(within(block).getByText('Bs 1.000,00')).toBeInTheDocument();
    expect(within(block).getByText('2 ventas · 3 unidades')).toBeInTheDocument();
    expect(within(block).getByText('Comisión devengada')).toBeInTheDocument();
    expect(within(block).getByText('Bs 36,00')).toBeInTheDocument();
    expect(within(block).getByText('sobre Bs 800,00 de baterías')).toBeInTheDocument();
    expect(within(block).getByText('Caja contada')).toBeInTheDocument();
    expect(within(block).getByText('Bs 900,00')).toBeInTheDocument();
    expect(within(block).getByText('contada · faltante de Bs 100,00')).toBeInTheDocument();
    expect(within(block).getByText('Fondo que queda')).toBeInTheDocument();
    expect(within(block).getByText('Bs 300,00')).toBeInTheDocument();
    expect(within(block).getByText('recambio del Almacén')).toBeInTheDocument();
  });

  it('states the secondary facts of the period and never a total of its own', async () => {
    setup();
    const block = await screen.findByRole('article', { name: 'Sucursal A' });
    expect(block).toHaveTextContent('Compras desde el corte');
    expect(block).toHaveTextContent('1 compra');
    expect(block).toHaveTextContent('Baterías usadas del período');
    expect(block).toHaveTextContent('3 u');
    expect(block).toHaveTextContent('Chatarra del período');
    expect(block).toHaveTextContent('1,500 kg');
    expect(block).toHaveTextContent('Stock hoy');
    expect(block).toHaveTextContent('12 u');
    // Nothing is summed, rounded or re-derived here (S11): the four figures stay the published ones and
    // the screen adds no total row.
    expect(screen.queryByText('Bs 2.236,00')).toBeNull();
    expect(screen.queryByText('Total')).toBeNull();
  });

  it('renders one block per branch, in the order the answer was published', async () => {
    setup(() => Promise.resolve(lastClosingBody([closedRow(2, 'Sucursal A'),
      idleRow(3, 'Sucursal B'), closedRow(4, 'Sucursal C')])));
    await screen.findByRole('article', { name: 'Sucursal A' });
    expect(screen.getAllByRole('article').map(entry => entry.textContent?.includes('Sucursal B')))
      .toHaveLength(3);
    const headings = screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent);
    expect(headings).toEqual(['Sucursal A', 'Sucursal B', 'Sucursal C']);
  });

  it('states a branch that never closed a settlement in words and never as a zero', async () => {
    setup();
    const block = await screen.findByRole('article', { name: 'Sucursal B' });
    expect(within(block).getByText('Nunca rindió')).toBeInTheDocument();
    // Three of the four figures state the absence in words: there is no acta, no rate and no count.
    expect(within(block).getAllByText('sin cierre')).toHaveLength(3);
    expect(within(block).getByText('sin tasa')).toBeInTheDocument();
    expect(within(block).getByText('nadie contó todavía')).toBeInTheDocument();
    // The row publishes no read at all, so the block explains the absence and states no figure: a zero
    // would read as a period in which nothing happened (S9).
    expect(block).toHaveTextContent('Todavía no cerró ninguna rendición');
    expect(block).not.toHaveTextContent('Bs 0,00');
    expect(block).not.toHaveTextContent('Stock hoy');
  });

  it('states the calendar window with its two days and asks for that exact window', async () => {
    const { urls } = setup(url => Promise.resolve(url === '/api/closings/branches/metrics'
      ? lastClosingBody() : json(JSON.stringify([rangeRow(2, 'Sucursal A')]))));
    await waitFor(() => expect(urls()).toEqual(['/api/closings/branches/metrics']));
    await chooseRange('2026-11-12', '2026-11-12');
    // Both bounds are the typed days in the Bolivian calendar: the window starts at the day's first second
    // and ends at its last one, with the −04:00 offset written into the text so the server reads the window
    // the operator meant and the label names those very days (S1, S2).
    await waitFor(() => expect(urls()).toContain(
      '/api/closings/branches/metrics?from=2026-11-12T00:00:00-04:00&to=2026-11-12T23:59:59-04:00'));
    expect(await screen.findByText('Del 12/11/2026 al 12/11/2026')).toBeInTheDocument();
    const block = branch('Sucursal A');
    expect(within(block).getByText('Rango de fechas')).toBeInTheDocument();
    // The money of the window is published, and its three accounts are null: a range is no acta.
    expect(within(block).getByText('Bs 1.000,00')).toBeInTheDocument();
    expect(within(block).getByText('No se devenga')).toBeInTheDocument();
    expect(within(block).getByText('un rango no propone rendición')).toBeInTheDocument();
    expect(within(block).getByText('Sin caja')).toBeInTheDocument();
    expect(within(block).getByText('Sin fondo')).toBeInTheDocument();
    expect(within(block).queryByText('Bs 0,00')).toBeNull();
  });

  it('refuses an impossible window without ever asking the server', async () => {
    const { urls } = setup();
    await waitFor(() => expect(urls()).toHaveLength(1));
    await chooseRange('2026-11-13', '2026-11-12');
    // A window without width is refused on the screen: the read the server would refuse is never sent.
    expect(screen.getByRole('alert'))
      .toHaveTextContent('La fecha de inicio tiene que ser anterior a la de fin.');
    expect(urls()).toEqual(['/api/closings/branches/metrics']);
    // A window nobody finished typing is refused the same way, and it never becomes a request either.
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Elegí las dos fechas del rango.');
    expect(urls()).toEqual(['/api/closings/branches/metrics']);
    // Nothing is being read, so the screen announces no read: the refused window is the only thing it says.
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
  });

  it('states an installation with no branch instead of an empty list', async () => {
    setup(() => Promise.resolve(json('[]')));
    expect(await screen.findByText('No hay sucursales para mostrar.')).toBeInTheDocument();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
  });

  it('refuses a payload the server could not have written and offers the same retry', async () => {
    // The row states a read and refuses to say which document it came from: it is not an answer this
    // route could have written, so the whole list is refused (S11).
    const broken = () => json(JSON.stringify([{ ...closedRow(), closing_id: 9 }]));
    const { urls } = setup(() => Promise.resolve(broken()));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Respuesta inválida del servidor.');
    // A refused answer states no branch at all: no figures survive it.
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(urls()).toEqual(['/api/closings/branches/metrics',
      '/api/closings/branches/metrics']));
    expect(await screen.findByRole('alert')).toHaveTextContent('Respuesta inválida del servidor.');
  });

  it('announces the read in a live region and names every block it states', async () => {
    setup();
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Consultando las métricas de las sucursales…');
    // The status region is the one the screen speaks through: it is announced, not only painted.
    expect(status.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
    const block = await screen.findByRole('article', { name: 'Sucursal A' });
    // The period of the screen is a landmark of its own, and the blocks are named by their headings.
    expect(screen.getByRole('region', { name: 'Las sucursales del período' })).toBeInTheDocument();
    expect(block).toHaveAttribute('aria-labelledby', expect.stringContaining('consolidated-branch'));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('opens the detail of one branch on demand and only ever reads', async () => {
    const { calls } = setup();
    const block = await screen.findByRole('article', { name: 'Sucursal A' });
    const open = within(block).getByRole('button', { name: 'Ver el detalle completo →' });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    expect(within(block).queryByRole('region', { name: 'Detalle de Sucursal A' })).toBeNull();
    fireEvent.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    const detail = within(block).getByRole('region', { name: 'Detalle de Sucursal A' });
    // What the block summarises is stated here: the ranking of the period and the scrap by material.
    expect(within(detail).getByText('Willard UB 12-75 75 Ah')).toBeInTheDocument();
    expect(within(detail).getByText('3 u · Bs 800,00')).toBeInTheDocument();
    expect(within(detail).getByText('Cobre')).toBeInTheDocument();
    expect(within(detail).getByText('1,500 kg')).toBeInTheDocument();
    // Opening a detail is a reading of what was already read: no request leaves the screen.
    expect(calls).toHaveLength(1);
    fireEvent.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'false');
    expect(within(block).queryByRole('region', { name: 'Detalle de Sucursal A' })).toBeNull();
  });
});
