import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { catalogSectionFailureMessage } from './features/catalog/CatalogSectionBoundary';
import { identityOf } from './domains/model';
import { useInventory } from './useInventory';
import PeriodPicker from './shared/ui/PeriodPicker';

const csrf = 'c'.repeat(43);
// The creation screen asks the catalogue kind before it reads anything: every flow
// opened in this suite is a battery document, so it chooses that kind first.
function chooseBattery() {
  const button = screen.queryByRole('button', { name: 'Baterías' });
  if (button) fireEvent.click(button);
}
const anonymous = { authenticated: false, csrf_token: csrf };
const identity = { account_id: 1, username: 'component-user', display_name: 'Operador', must_change_password: false, location: { id: 1, name: 'Almacén' } };
const session = { authenticated: true, csrf_token: csrf, identity, expires_at: '2030-01-01T00:00:00Z' };
const metadata = { locations: [identity.location, { id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }], brands: ['TOYO', 'CAR'] };
const response = (value: unknown, status = 200) => new Response(typeof value === 'string' ? value : JSON.stringify(value), { status });
// The stock wire is the variant identity plus its three stock numbers, one shape
// for both kinds: a battery row carries its battery attributes and no typed field.
const rowJSON = '{"variant_id":1,"catalog_entry_id":1,"kind":"battery","name":"TOYO · A_%\\\\","detail":"6.5 Ah · L","battery":{"brand":"TOYO","model":"A_%\\\\","capacity_ah":"6.5","polarity":"L"},"fields":null,"existing":9007199254740993,"reserved":1,"available":9007199254740992}';
const pageJSON = (items = rowJSON, page = 1, total = 190) => `{"location":{"id":1,"name":"Almacén"},"items":[${items}],"page":${page},"page_size":10,"total_variants":${total}}`;
class AppSource {
  static instances: AppSource[] = [];
  readyState = 0;
  listeners = new Map<string, Set<EventListener>>();
  close = vi.fn(() => { this.readyState = 2; });
  constructor(public url: string) { AppSource.instances.push(this); }
  addEventListener(kind: string, callback: EventListener) {
    const set = this.listeners.get(kind) ?? new Set(); set.add(callback); this.listeners.set(kind, set);
  }
  removeEventListener(kind: string, callback: EventListener) { this.listeners.get(kind)?.delete(callback); }
  emit(kind: string, data = '{}') { for (const callback of this.listeners.get(kind) ?? []) callback(new MessageEvent(kind, { data })); }
}
// The catalogue reads the wholesale amount from its own warehouse-only collection,
// joined to the matrix by catalogue entry: a battery with none reads it as null.
const wholesaleCatalogPage = JSON.stringify({
  rows: [{ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
    polarities: ['L', 'R'], cells: ['B5', 'C5'], wholesale_price: null }],
  page: 1, page_size: 10, total: 1,
});
function setup(current: unknown = anonymous, override?: (url: string, init: RequestInit) => Promise<Response> | undefined) {
  AppSource.instances = []; vi.stubGlobal('EventSource', AppSource);
  const mock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const custom = override?.(url, init);
    if (custom) return custom;
    if (url === '/api/warranty-cases/counts') return Promise.resolve(transferResponse({ action_count: '0' }));
    if (url === '/api/inventory/low-stock/counts') return Promise.resolve(lowStockResponse());
    if (url === '/api/transfers/counts') return Promise.resolve(countResponse('0', '0'));
    if (url === '/api/auth/validate') return Promise.resolve(response((current as typeof session).authenticated ? current : { authenticated: false }));
    if (url.endsWith('/session')) return Promise.resolve(response(current));
    if (url.endsWith('/login')) { current = session; return Promise.resolve(response(session)); }
    if (url.endsWith('/logout')) { current = anonymous; return Promise.resolve(new Response(null, { status: 204 })); }
    if (url.endsWith('/metadata')) return Promise.resolve(response(metadata));
    // The ingress screen chooses a supplier first and then reads only that
    // supplier's catalogue: the list and the catalogue of one supplier, never the
    // whole inventory catalogue.
    if (url.startsWith('/api/suppliers?')) {
      const params = new URL(url, 'http://localhost').searchParams;
      return Promise.resolve(new Response(JSON.stringify({ total_suppliers: 1, page: Number(params.get('page') ?? '1'),
        page_size: Number(params.get('page_size') ?? '50'),
        suppliers: [{ id: 3, name: 'Proveedor del norte', contact: '', retired: false,
          kinds: ['battery', 'other'], offers: 4 }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (/^\/api\/suppliers\/\d+\/catalog\?/.test(url)) {
      const params = new URL(url, 'http://localhost').searchParams;
      return Promise.resolve(new Response(JSON.stringify({ page_size: 50,
        items: [{ variant_id: 4, catalog_entry_id: 1, kind: params.get('kind') ?? 'battery',
          name: 'TOYO · NS40ZL', detail: '6.5 Ah · L',
          battery: { brand: 'TOYO', model: 'NS40ZL', capacity_ah: '6.5', polarity: 'L' }, fields: null, stock: 0 }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (url.startsWith('/api/stock-entries?')) {
      return Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, total_entries: 0, entries: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    // The catalogue reads the wholesale amount from its own warehouse-only collection.
    if (url.startsWith('/api/catalog/wholesale-prices?')) {
      return Promise.resolve(new Response(wholesaleCatalogPage,
        { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (!url.startsWith('/api/inventory?')) throw new Error('Unexpected mocked URL: ' + url);
    const params = new URL(url, 'http://localhost').searchParams;
    const location = metadata.locations.find(l => String(l.id) === params.get('location_id')) ?? identity.location;
    return Promise.resolve(response(pageJSON().replace('"location":{"id":1,"name":"Almacén"}', '"location":' + JSON.stringify(location)).replace('"page_size":10', '"page_size":' + (params.get('page_size') ?? '10'))));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
async function inventory() { await screen.findByRole('table'); await within(screen.getByRole('region', { name: 'Resultados de inventario' })).findByText('9007199254740993'); }
async function login() {
  await screen.findByLabelText('Usuario');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'component-user' } });
  fireEvent.change(screen.getByLabelText('Contraseña', { exact: true }), { target: { value: 'component-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
  await inventory();
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const stockCalls = (mock: ReturnType<typeof setup>) => mock.mock.calls.filter(([url]) => String(url).startsWith('/api/inventory?'));
async function hookInventory(result: { current: ReturnType<typeof useInventory> }) {
  await waitFor(() => expect(result.current.data?.items[0].existing).toBe(9007199254740993n));
}

const countCalls = (mock: ReturnType<typeof setup>) => mock.mock.calls.filter(([url]) => url === '/api/transfers/counts');
const transferResponse = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const countResponse = (action = '9007199254740993', total = '9007199254740994') => transferResponse({ pending_total: total, action_count: action });
// The low stock counter is the one read that names no location: the contract counts the session's own
// and offers no way to ask for another (S8), so the three counters are the whole answer.
const lowStockResponse = (battery = '0', other = '0', total = '0') =>
  transferResponse({ battery_count: battery, other_count: other, total_count: total });
// The shell is the product's own navigation and the only one that carries the notification badges.
// The pager of a list is a navigation too, so every assertion that means the shell names it here
// instead of taking the one navigation on the page.
const shellNavigation = () => screen.getByRole('navigation', { name: /^Navegación (principal|móvil)$/ });
// The navigation carries one status per notification badge: the shell count is the transfer one.
const shellCount = () => shellNavigation().querySelector('[id$="transfer-count"]') as HTMLElement;
// The transfer badge is read on its own entry: the menu carries more than one live badge now, and the
// first of them is no longer the transfers one.
const transferBadge = () => screen.getByRole('button', { name: 'Transferencias' }).querySelector('.transfer-action-badge') as HTMLElement;
function passiveCounts(mock: ReturnType<typeof setup>) {
  for (const [, init] of countCalls(mock)) {
    expect(init?.method).toBe('GET'); expect(init?.body).toBeUndefined();
    expect([...new Headers(init?.headers)]).toEqual([]);
    expect(init?.credentials).toBe('same-origin'); expect(init?.cache).toBe('no-store');
  }
}

describe('W2 assigned warehouse creation entry', () => {
  it.each([2, 3])('opens warehouse creation without POST while consulting branch %s and keeps source fixed at 1', async consulted => {
    const mock = setup(session);
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(metadata.locations[consulted - 1].name) }));
    await inventory();
    expect(new URL(String(stockCalls(mock).at(-1)![0]), 'http://localhost').searchParams.get('location_id'))
      .toBe(String(consulted));
    expect(screen.getByText('Almacén', { selector: '.assigned-location' })).toBeInTheDocument();
    const entry = screen.getByRole('button', { name: /Nueva transferencia/ });
    expect(entry).toBeEnabled();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    const before = stockCalls(mock).length;
    fireEvent.click(entry); chooseBattery();
    const route = await screen.findByRole('region', { name: 'Ruta física' });
    expect(within(route).getByText('Origen · Fijo').parentElement).toHaveTextContent('Almacén');
    await screen.findByRole('region', { name: 'Catálogo de origen' });
    await waitFor(() => expect(stockCalls(mock).length).toBeGreaterThan(before));
    for (const [url] of stockCalls(mock).slice(before)) {
      const query = new URL(String(url), 'http://localhost').searchParams;
      expect(query.get('location_id')).toBe('1');
      expect(query.get('page_size')).toBe('50');
    }
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});

describe('R2 workflow action badges', () => {
  it.each([false, true])('truthfully exposes required actions when Pending is zero (mobile=%s)', async mobile => {
    vi.stubGlobal('matchMedia', () => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const mock = setup(session, url => url === '/api/transfers/counts' ? Promise.resolve(countResponse('1', '0')) : undefined);
    render(<App />);
    const navigation = await screen.findByRole('navigation', { name: mobile ? 'Navegación móvil' : 'Navegación principal' });
    const status = navigation.querySelector('[id$="transfer-count"]') as HTMLElement;
    await waitFor(() => expect(status).toHaveTextContent(/acciones.*1/i));
    expect(status).not.toHaveTextContent(/aprobación/i);
    expect(within(navigation).getByRole('button', { name: 'Transferencias' }).querySelector('.transfer-action-badge')).toHaveTextContent('1');
    passiveCounts(mock);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});

describe('D2 dispatch shell lifetime', () => {
  it('keeps uncertain dispatch across Inventory navigation, consults explicitly, and refreshes workflow shell counts without SSE', async () => {
    const approved = { id: '1001', reference: 'TR-1001', kind: 'request_stock', status: 'approved',
      creator_location_id: 2, creator_location_name: 'Sucursal A', origin_location_id: 1, origin_location_name: 'Almacén',
      destination_location_id: 2, destination_location_name: 'Sucursal A', approver_location_id: 1, approver_location_name: 'Almacén',
      created_at: '2028-01-01T00:00:00Z', decision_location_id: 1, decided_at: '2028-01-02T00:00:00.000000001Z',
      items: [{ ...identityOf({ variant_id: 1, kind: 'battery', name: 'TOYO · Exact-1', detail: '75.125 Ah · L',
        battery: { brand: 'TOYO', model: 'Exact-1', capacity_ah: '75.125', polarity: 'L' }, fields: null }), quantity: '2' }] };
    const transit = { ...approved, status: 'in_transit', dispatch_location_id: 1, dispatched_at: '2028-01-02T00:00:00.000000002Z' };
    let dispatched = false;
    const mock = setup(session, (url, init) => {
      if (url === '/api/transfers/counts') return Promise.resolve(countResponse('2', '5'));
      if (url.startsWith('/api/transfers?')) {
        const query = new URL(url, 'http://localhost').searchParams;
        const selected = query.get('status'); const record = dispatched ? transit : approved;
        const records = selected === 'all' || selected === record.status ? [record] : [];
        return Promise.resolve(transferResponse({ page: 1, page_size: 25, status: selected, total_count: records.length.toString(), records }));
      }
      if (url === '/api/transfers/1001/dispatch' && init.method === 'POST') {
        dispatched = true; return Promise.reject(new Error('lost after commit'));
      }
      if (url === '/api/transfers/1001') return Promise.resolve(transferResponse(dispatched ? transit : approved));
      return undefined;
    });
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    fireEvent.change(await screen.findByLabelText('Estado de transferencia'), { target: { value: 'approved' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Ver detalle TR-1001' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Despachar solicitud' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar despacho' }));
    await screen.findByText('Despacho pendiente de confirmación');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar confirmación de despacho' }));
    fireEvent.click(screen.getByRole('button', { name: 'Volver al inventario' })); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    const recovery = await screen.findByRole('region', { name: 'Recuperación de despacho' });
    expect(recovery).toHaveTextContent('Despacho pendiente de confirmación');
    const posts = () => mock.mock.calls.filter(([url, init]) => String(url).endsWith('/dispatch') && init?.method === 'POST');
    expect(posts()).toHaveLength(1);
    const countsBefore = countCalls(mock).length; const stockBefore = stockCalls(mock).length;
    fireEvent.click(within(recovery).getByRole('button', { name: 'Consultar resultado original del despacho' }));
    await waitFor(() => expect(recovery).toHaveTextContent('Estado confirmado: En tránsito.'));
    await waitFor(() => expect(countCalls(mock).length).toBeGreaterThan(countsBefore));
    await waitFor(() => expect(stockCalls(mock).length).toBeGreaterThan(stockBefore));
    expect(shellCount()).toHaveTextContent('Acciones requeridas: 2');
    expect(posts()).toHaveLength(1); expect(AppSource.instances).toHaveLength(1);
  });
});

describe('B4 assigned-participant shell badge', () => {
  it.each([false, true])('shows exact shell counts independently of Pending rows and totals, mobile=%s', async mobile => {
    vi.stubGlobal('matchMedia', () => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    let reads = 0;
    const mock = setup(session, url => {
      if (url === '/api/transfers/counts') return Promise.resolve(countResponse(++reads === 1 ? '9007199254740993' : '2'));
      if (url.startsWith('/api/transfers?')) return Promise.resolve(transferResponse({ page: 1, page_size: 25, status: 'all', total_count: '0', records: [] }));
      return undefined;
    });
    render(<App />);
    await within(await screen.findByRole('region', { name: 'Resultados de inventario' })).findByText('9007199254740993');
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    await screen.findByText('0 transferencias');
    await waitFor(() => expect(screen.getByRole('region', { name: 'Contadores de solicitudes' })).toHaveTextContent('Pendientes de tu ubicación: 9007199254740994'));
    expect(shellCount()).toHaveTextContent('Acciones requeridas: 9007199254740993');
    expect(transferBadge()).toHaveTextContent('9007199254740993');
    await waitFor(() => expect(countCalls(mock)).toHaveLength(2));
    expect(screen.getByRole('region', { name: 'Contadores de solicitudes' })).toHaveTextContent('2 transferencias requieren tu atención');
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' }));
    await within(screen.getByRole('region', { name: 'Resultados de inventario' })).findByText('9007199254740993');
    expect(shellCount()).toHaveTextContent('9007199254740993');
    expect(screen.queryByLabelText(/Requieren acción/)).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false); passiveCounts(mock);
  });
  it.each([1, 2, 3])('reads assigned location %s while consulting another inventory location', async assigned => {
    const actor = { ...session, identity: { ...identity, account_id: assigned, location: metadata.locations[assigned - 1] } };
    const mock = setup(actor, url => url === '/api/transfers/counts' ? Promise.resolve(countResponse()) : undefined);
    render(<App />); await inventory();
    await waitFor(() => expect(shellCount()).toHaveTextContent('9007199254740993'));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(metadata.locations[assigned === 3 ? 0 : 2].name) })); await inventory();
    expect(countCalls(mock)).toHaveLength(1); expect(shellCount()).toHaveTextContent('9007199254740993');
    if (assigned === 1) expect(screen.getByRole('button', { name: /Nueva transferencia/ })).toBeEnabled();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false); passiveCounts(mock);
  });
  it.each([false, true])('distinguishes loading from exact zero in the mobile=%s shell', async mobile => {
    vi.stubGlobal('matchMedia', () => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const held = deferred<Response>();
    const mock = setup(session, url => url === '/api/transfers/counts' ? held.promise : undefined);
    render(<App />);
    await screen.findByRole('navigation', { name: mobile ? 'Navegación móvil' : 'Navegación principal' });
    expect(shellCount()).toHaveTextContent('Consultando acciones requeridas…');
    expect(transferBadge()).not.toHaveTextContent('0');
    expect(screen.getByRole('button', { name: 'Transferencias' })).toBeEnabled();
    await act(async () => held.resolve(countResponse('0', '7')));
    await waitFor(() => expect(shellCount()).toHaveTextContent('Acciones requeridas: 0'));
    expect(transferBadge()).toHaveTextContent(/^0$/);
    expect(screen.getByRole('button', { name: mobile ? /Crear envío/ : /Nueva transferencia/ })).toBeEnabled(); passiveCounts(mock);
  });
  it.each(['403', '404', '503', 'network', 'malformed'])('keeps navigation usable with unavailable counts: %s', async kind => {
    const mock = setup(session, url => {
      if (url === '/api/transfers/counts') return kind === 'network' ? Promise.reject(new Error('offline'))
        : Promise.resolve(kind === 'malformed' ? transferResponse({ pending_total: '1', action_count: '01' })
          : transferResponse({ error: kind === '403' ? 'forbidden' : kind === '404' ? 'not_found' : 'service_unavailable' }, Number(kind)));
      if (url.startsWith('/api/transfers?')) return Promise.resolve(transferResponse({ error: 'service_unavailable' }, 503));
      return undefined;
    });
    render(<App />); await inventory();
    await waitFor(() => expect(shellCount()).toHaveTextContent('Contador de acciones no disponible.'));
    expect(transferBadge()).toHaveTextContent('—');
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    await screen.findByText('No se pudieron consultar las transferencias.');
    expect(shellCount()).toHaveTextContent('Contador de acciones no disponible.');
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' })); await inventory();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false); passiveCounts(mock);
  });
  it('does not replace good shell counts with an unavailable list snapshot', async () => {
    const mock = setup(session, url => url === '/api/transfers/counts' ? Promise.resolve(countResponse())
      : url.startsWith('/api/transfers?') ? Promise.resolve(transferResponse({ error: 'service_unavailable' }, 503)) : undefined);
    render(<App />); await inventory(); await waitFor(() => expect(shellCount()).toHaveTextContent('9007199254740993'));
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' })); await screen.findByText('No se pudieron consultar las transferencias.');
    expect(shellCount()).toHaveTextContent('9007199254740993'); expect(countCalls(mock)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Volver al inventario' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Inventario' })).toBeEnabled(); passiveCounts(mock);
  });
  it('removes the prior value on a failed refresh and recovers through resync', async () => {
    let reads = 0;
    const mock = setup(session, url => url === '/api/transfers/counts'
      ? Promise.resolve(++reads === 2 ? transferResponse({ error: 'forbidden' }, 403) : countResponse(reads === 1 ? '6' : '0')) : undefined);
    render(<App />); await inventory(); await waitFor(() => expect(shellCount()).toHaveTextContent('requeridas: 6'));
    act(() => AppSource.instances[0].emit('transfers'));
    await waitFor(() => expect(shellCount()).toHaveTextContent('Contador de acciones no disponible.'));
    expect(transferBadge()).toHaveTextContent('—');
    act(() => AppSource.instances[0].emit('resync'));
    await waitFor(() => expect(shellCount()).toHaveTextContent('requeridas: 0')); expect(reads).toBe(3); passiveCounts(mock);
  });
  it('discards stale values and coalesces dirty refreshes within its lane without reading stock on transfers', async () => {
    const held = deferred<Response>(); const latest = deferred<Response>(); let reads = 0;
    const mock = setup(session, url => url === '/api/transfers/counts'
      ? ++reads === 1 ? Promise.resolve(countResponse()) : reads === 2 ? held.promise : latest.promise : undefined);
    render(<App />); await inventory();
    await waitFor(() => expect(shellCount()).toHaveTextContent('9007199254740993'));
    const stocks = stockCalls(mock).length;
    act(() => AppSource.instances[0].emit('transfers'));
    await waitFor(() => expect(reads).toBe(2));
    expect(shellCount()).toHaveTextContent('Consultando'); expect(shellCount()).not.toHaveTextContent('9007199254740993');
    act(() => { for (let i = 0; i < 20; i++) AppSource.instances[0].emit('transfers'); });
    expect(reads).toBe(2);
    await act(async () => held.resolve(countResponse('8')));
    await waitFor(() => expect(reads).toBe(3));
    expect(shellCount()).not.toHaveTextContent('8');
    await act(async () => latest.resolve(countResponse('0')));
    await waitFor(() => expect(shellCount()).toHaveTextContent('requeridas: 0'));
    expect(stockCalls(mock)).toHaveLength(stocks); passiveCounts(mock);
  });
  it.each(['success', 'network', '401'])('ignores obsolete %s after logout and a new login', async kind => {
    const held = deferred<Response>(); let reads = 0;
    const mock = setup(session, url => url === '/api/transfers/counts'
      ? ++reads === 1 ? Promise.resolve(countResponse()) : reads === 2 ? held.promise : Promise.resolve(countResponse('3')) : undefined);
    render(<App />); await inventory(); await waitFor(() => expect(shellCount()).toHaveTextContent('9007199254740993'));
    act(() => AppSource.instances[0].emit('transfers')); await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' })); await screen.findByLabelText('Usuario');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument(); expect(reads).toBe(2);
    await login(); await waitFor(() => expect(shellCount()).toHaveTextContent('requeridas: 3'));
    expect(countCalls(mock)[1][1]?.signal?.aborted).toBe(true);
    await act(async () => { if (kind === 'network') held.reject(new Error('old offline')); else held.resolve(kind === '401' ? transferResponse({ error: 'unauthenticated' }, 401) : countResponse('8')); });
    expect(shellCount()).toHaveTextContent('requeridas: 3'); expect(screen.queryByLabelText('Usuario')).not.toBeInTheDocument();
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/logout'))).toHaveLength(1); passiveCounts(mock);
  });
  it.each(['identity', 'csrf'].flatMap(kind => ['success', 'network', '401'].map(reply => [kind, reply])))('fences %s changes against obsolete %s in the same shell', async (kind, reply) => {
    const held = deferred<Response>(); let reads = 0;
    const next = kind === 'csrf' ? { ...session, csrf_token: 'n'.repeat(43) }
      : { ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } };
    const mock = setup(session, url => url === '/api/auth/validate' ? Promise.resolve(response(next))
      : url === '/api/transfers/counts' ? ++reads === 1 ? held.promise : Promise.resolve(countResponse('4')) : undefined);
    render(<App />); await inventory(); await waitFor(() => expect(reads).toBe(1));
    act(() => AppSource.instances[0].emit('error'));
    await waitFor(() => expect(shellCount()).toHaveTextContent('requeridas: 4'));
    expect(countCalls(mock)[0][1]?.signal?.aborted).toBe(true);
    await act(async () => {
      if (reply === 'network') held.reject(new Error('old offline'));
      else held.resolve(reply === '401' ? transferResponse({ error: 'unauthenticated' }, 401) : countResponse('8'));
    });
    expect(shellCount()).toHaveTextContent('requeridas: 4'); expect(screen.queryByLabelText('Usuario')).not.toBeInTheDocument();
    expect(countCalls(mock)).toHaveLength(2); passiveCounts(mock);
  });
  it('clears private counts on current 401 and never reads counts while anonymous', async () => {
    let reads = 0;
    const mock = setup(session, url => url === '/api/transfers/counts'
      ? Promise.resolve(++reads === 1 ? countResponse() : transferResponse({ error: 'unauthenticated' }, 401))
      : url === '/api/auth/validate' && reads > 1 ? Promise.resolve(response({ authenticated: false }))
      : url.endsWith('/session') && reads > 1 ? Promise.resolve(response(anonymous)) : undefined);
    render(<App />); await inventory(); await waitFor(() => expect(shellCount()).toHaveTextContent('9007199254740993'));
    act(() => AppSource.instances[0].emit('transfers')); await screen.findByLabelText('Usuario');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument(); expect(reads).toBe(2);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false); passiveCounts(mock);
  });
});

describe('R03 passive invalidation', () => {
  it('makes bootstrap and initial snapshots passive while explicit filter requests remain ordinary', async () => {
    const mock = setup(session); render(<App />); await inventory();
    for (const [url, init] of mock.mock.calls) {
      if (url === '/api/transfers/counts') continue;
      expect(new Headers(init?.headers).get('X-Luson-Passive')).toBe('1');
    }
    passiveCounts(mock);
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'manual' } });
    await inventory();
    expect(new Headers(mock.mock.calls.at(-1)![1]?.headers).has('X-Luson-Passive')).toBe(false);
  });
});

describe('R03 passive invalidation across the source lifetime', () => {
  it('anonymous bootstrap never subscribes, login creates one source and mutations keep exact headers', async () => {
    const mock = setup(); render(<App />);
    await screen.findByLabelText('Usuario'); expect(AppSource.instances).toHaveLength(0);
    await login(); expect(AppSource.instances).toHaveLength(1);
    const post = mock.mock.calls.find(([url]) => String(url).endsWith('/login'))!;
    expect(post[1]?.headers).toEqual({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf });
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'same-source' } });
    await inventory(); expect(AppSource.instances).toHaveLength(1);
  });
  it('open does not refetch; resync reads full metadata and current snapshot; transfers do not read stock', async () => {
    const mock = setup(session); render(<App />); await inventory();
    const source = AppSource.instances[0]; const before = mock.mock.calls.length;
    act(() => { source.emit('open'); source.emit('unknown'); source.emit('inventory', '{"record":1}'); });
    expect(mock.mock.calls).toHaveLength(before);
    act(() => source.emit('transfers'));
    await waitFor(() => expect(countCalls(mock)).toHaveLength(2));
    expect(stockCalls(mock)).toHaveLength(1);
    act(() => source.emit('resync'));
    await waitFor(() => expect(stockCalls(mock)).toHaveLength(2)); await inventory();
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/metadata'))).toHaveLength(2);
    for (const [url, init] of mock.mock.calls.slice(before)) {
      if (url === '/api/transfers/counts') continue;
      expect([...new Headers(init?.headers)]).toEqual([['x-luson-passive', '1']]);
    }
    await waitFor(() => expect(countCalls(mock)).toHaveLength(3)); passiveCounts(mock);
    expect(mock.mock.calls.filter(([url]) => String(url).startsWith('/api/transfers') && url !== '/api/transfers/counts')).toHaveLength(0);
  });
  it('refreshes lossless stock without losing filter, page, focus, consulted location or assigned actor', async () => {
    let changed = false;
    const mock = setup(session, url => {
      if (!url.startsWith('/api/inventory?')) return undefined;
      const params = new URL(url, 'http://localhost').searchParams;
      let raw = pageJSON(undefined, Number(params.get('page'))).replace('"location":{"id":1,"name":"Almacén"}', '"location":{"id":3,"name":"Sucursal B"}');
      if (params.get('location_id') !== '3') return undefined;
      if (changed) raw = raw.replace('9007199254740993', '9007199254740995').replace('9007199254740992', '9007199254740994');
      return Promise.resolve(response(raw));
    });
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: /Sucursal B/ })); await inventory();
    const search = screen.getByLabelText('Buscar marca, modelo o nombre'); search.focus();
    fireEvent.change(search, { target: { value: 'TOYO' } }); await inventory();
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'TOYO' } }); await inventory();
    fireEvent.change(screen.getByLabelText('Polaridad'), { target: { value: 'R' } }); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' })); await inventory();
    const previousURL = stockCalls(mock).at(-1)![0]; changed = true;
    act(() => AppSource.instances[0].emit('inventory'));
    await screen.findByText('9007199254740995');
    expect(stockCalls(mock).at(-1)![0]).toBe(previousURL); expect(search).toHaveFocus();
    expect(search).toHaveValue('TOYO'); expect(screen.getByLabelText('Marca')).toHaveValue('TOYO');
    expect(screen.getByLabelText('Polaridad')).toHaveValue('R');
    expect(screen.getByText('2', { selector: '[aria-current="page"]' })).toBeInTheDocument();
    expect(screen.getByText('Almacén', { selector: '.assigned-location' })).toBeInTheDocument();
    expect(AppSource.instances).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' })); await screen.findByLabelText('Usuario');
    expect(mock.mock.calls.find(([url]) => String(url).endsWith('/logout'))![1]?.headers).toEqual({ 'X-CSRF-Token': csrf });
  });
  it('dirty in-flight bursts converge with one follow-up and do not publish the obsolete provisional snapshot', async () => {
    const pending = deferred<Response>(); let stocks = 0;
    const mock = setup(session, url => url.startsWith('/api/inventory?') && ++stocks === 1 ? pending.promise : undefined);
    const { result } = renderHook(() => useInventory());
    await waitFor(() => expect(stockCalls(mock)).toHaveLength(1));
    act(() => { for (let i = 0; i < 50; i++) AppSource.instances[0].emit(i % 2 ? 'inventory' : 'resync'); });
    expect(stockCalls(mock)).toHaveLength(1);
    await act(async () => pending.resolve(response(pageJSON().replace('TOYO', 'OBSOLETE'))));
    await hookInventory(result); expect(stockCalls(mock)).toHaveLength(2);
    expect(result.current.data?.items[0].battery?.brand).toBe('TOYO');
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/metadata'))).toHaveLength(2);
  });
  it('invalidations during the follow-up cause another bounded latest read rather than dropping dirty work', async () => {
    const pending = deferred<Response>(); let stocks = 0;
    const mock = setup(session, url => url.startsWith('/api/inventory?') && ++stocks === 2 ? pending.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    act(() => AppSource.instances[0].emit('inventory')); await waitFor(() => expect(stocks).toBe(2));
    act(() => { for (let i = 0; i < 30; i++) AppSource.instances[0].emit('inventory'); });
    await act(async () => pending.resolve(response(pageJSON())));
    await waitFor(() => expect(stockCalls(mock)).toHaveLength(3)); await hookInventory(result);
    expect(result.current.query).toEqual({ location: 1, kind: 'all', search: '', brand: '', polarity: '', page: 1, size: 10 });
  });
  it('healthy coalesced cookie-neutral probes preserve session object, query, snapshots and CSRF', async () => {
    const probe = deferred<Response>();
    const mock = setup(session, url => url === '/api/auth/validate' ? probe.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    act(() => result.current.change({ location: 3, search: 'literal', brand: 'TOYO', polarity: 'L' })); await hookInventory(result);
    const previous = { session: result.current.session, query: result.current.query, data: result.current.data };
    const reads = stockCalls(mock).length;
    act(() => { AppSource.instances[0].emit('error'); AppSource.instances[0].emit('error'); });
    expect(mock.mock.calls.filter(([url]) => url === '/api/auth/validate')).toHaveLength(1);
    await act(async () => probe.resolve(response(session)));
    expect(result.current.session).toBe(previous.session); expect(result.current.query).toBe(previous.query); expect(result.current.data).toBe(previous.data);
    expect(stockCalls(mock)).toHaveLength(reads); expect(AppSource.instances).toHaveLength(1);
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/session'))).toHaveLength(1);
    const validation = mock.mock.calls.find(([url]) => url === '/api/auth/validate')![1]!;
    expect([...new Headers(validation.headers)]).toEqual([['x-luson-passive', '1']]);
    expect(validation.credentials).toBe('same-origin'); expect(validation.cache).toBe('no-store');
  });
  it.each(['503', 'network', 'invalid'])('keeps known protected state on unavailable probe %s', async kind => {
    const mock = setup(session, url => url === '/api/auth/validate'
      ? kind === 'network' ? Promise.reject(new Error('offline')) : Promise.resolve(response(kind === 'invalid' ? { authenticated: false, csrf_token: csrf } : {}, kind === '503' ? 503 : 200)) : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const previous = result.current.session; const data = result.current.data;
    act(() => AppSource.instances[0].emit('error'));
    await waitFor(() => expect(result.current.resultsError).not.toBe('Se interrumpió la conexión. Podés volver a consultar.'));
    expect(result.current.session).toBe(previous); expect(result.current.data).toBe(data);
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/session'))).toHaveLength(1);
  });
  it.each(['identity', 'csrf'])('reconciles changed %s as new authority, aborting old readers before fresh assigned snapshot', async kind => {
    const old = deferred<Response>();
    const next = kind === 'csrf' ? { ...session, csrf_token: 'n'.repeat(43) }
      : { ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } };
    const mock = setup(session, url => url === '/api/auth/validate' ? Promise.resolve(response(next)) : url.includes('search=old') ? old.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    act(() => result.current.change({ location: 3, search: 'old' }));
    await waitFor(() => expect(mock.mock.calls.some(([url]) => String(url).includes('search=old'))).toBe(true));
    const source = AppSource.instances[0]; act(() => source.emit('error'));
    await waitFor(() => expect(result.current.session?.csrf_token).toBe(next.csrf_token));
    await hookInventory(result); expect(result.current.query.search).toBe('');
    expect(result.current.query.location).toBe(next.identity.location.id); expect(source.close).toHaveBeenCalled();
    expect(AppSource.instances).toHaveLength(2);
    expect(mock.mock.calls.find(([url]) => String(url).includes('search=old'))![1]?.signal?.aborted).toBe(true);
    await act(async () => old.resolve(response({}, 401))); expect(result.current.session?.authenticated).toBe(true);
    await act(async () => result.current.logout());
    expect(mock.mock.calls.find(([url]) => String(url).endsWith('/logout'))![1]?.headers).toEqual({ 'X-CSRF-Token': next.csrf_token });
  });
  it('anonymous validate immediately clears authority and cookie-writing bootstrap must settle before login', async () => {
    const boot = deferred<Response>(); let restores = 0;
    const mock = setup(session, url => url === '/api/auth/validate' ? Promise.resolve(response({ authenticated: false }))
      : url.endsWith('/session') && restores++ > 0 ? boot.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const source = AppSource.instances[0]; act(() => source.emit('error'));
    await waitFor(() => expect(result.current.session).toBeNull());
    expect(result.current.data).toBeNull(); expect(result.current.authBusy).toBe(true); expect(source.close).toHaveBeenCalled();
    await act(async () => result.current.login('component-user', 'password'));
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    await act(async () => boot.resolve(response({ ...anonymous, csrf_token: 'a'.repeat(43) })));
    expect(result.current.authBusy).toBe(false);
    await act(async () => result.current.login('component-user', 'password'));
    await hookInventory(result);
    expect(mock.mock.calls.find(([url]) => String(url).endsWith('/login'))![1]?.headers).toEqual({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'a'.repeat(43) });
  });
  it('anonymous bootstrap can reconcile an external-tab login without accepting the consulted location as actor', async () => {
    let restores = 0;
    const next = { ...session, identity: { ...identity, account_id: 3, location: metadata.locations[2] } };
    setup(session, url => url === '/api/auth/validate' ? Promise.resolve(response({ authenticated: false }))
      : url.endsWith('/session') && restores++ > 0 ? Promise.resolve(response(next)) : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    act(() => result.current.change({ location: 2, search: 'old' })); await hookInventory(result);
    act(() => AppSource.instances[0].emit('error'));
    await waitFor(() => expect(result.current.query.location).toBe(3)); await hookInventory(result);
    expect(result.current.query.search).toBe(''); expect(result.current.session).toMatchObject({ identity: next.identity });
  });
  it('obsolete source callbacks and probe responses cannot clear a subsequent login', async () => {
    const probe = deferred<Response>();
    const mock = setup(session, url => url === '/api/auth/validate' ? probe.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const old = AppSource.instances[0]; const callback = [...old.listeners.get('inventory')!][0];
    act(() => old.emit('error'));
    const signal = mock.mock.calls.find(([url]) => url === '/api/auth/validate')![1]?.signal;
    await act(async () => result.current.logout()); expect(signal?.aborted).toBe(true);
    await act(async () => result.current.login('component-user', 'password')); await hookInventory(result);
    const reads = stockCalls(mock).length;
    await act(async () => { probe.resolve(response({ authenticated: false })); callback(new MessageEvent('inventory', { data: '{}' })); });
    expect(result.current.session?.authenticated).toBe(true); expect(stockCalls(mock)).toHaveLength(reads);
    expect(AppSource.instances).toHaveLength(2);
  });
  it('cookie-writing bootstrap timeout is uncertain and blocks all mutations and overlapping restores', async () => {
    const boot = deferred<Response>(); const mock = setup(anonymous, url => url.endsWith('/session') ? boot.promise : undefined);
    vi.useFakeTimers(); const { result, unmount } = renderHook(() => useInventory());
    await act(async () => vi.advanceTimersByTime(10000));
    expect(result.current.formError).not.toBe(''); expect(result.current.session).toBeNull();
    await act(async () => { await result.current.login('user', 'password'); await result.current.retrySession(); });
    expect(mock.mock.calls).toHaveLength(1); expect(mock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => boot.resolve(response(anonymous)));
    expect(result.current.session).toBeNull(); unmount(); expect(vi.getTimerCount()).toBe(0);
  });
  it('coalesces retries behind a cookie-writing bootstrap without overlapping cookie writers', async () => {
    const boot = deferred<Response>(); let restores = 0;
    const mock = setup(anonymous, url => url.endsWith('/session') && restores++ === 0 ? boot.promise : undefined);
    const { result, unmount } = renderHook(() => useInventory());
    let retry!: Promise<void>; act(() => { retry = result.current.retrySession(); });
    expect(mock.mock.calls).toHaveLength(1);
    await act(async () => boot.resolve(response(anonymous))); await act(async () => retry);
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/session'))).toHaveLength(1);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false); unmount();
  });
  it('manual retry and page/size reads touch; failed logout may reopen current authority passively', async () => {
    const mock = setup(session, url => url.endsWith('/logout') ? Promise.resolve(response({}, 503)) : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    await act(async () => result.current.retryInventory()); await hookInventory(result);
    expect(new Headers(stockCalls(mock).at(-1)![1]?.headers).has('X-Luson-Passive')).toBe(false);
    act(() => result.current.change({ size: 25 }, true)); await hookInventory(result);
    expect(new Headers(stockCalls(mock).at(-1)![1]?.headers).has('X-Luson-Passive')).toBe(false);
    await act(async () => result.current.logout()); await hookInventory(result);
    expect(result.current.session?.authenticated).toBe(true); expect(AppSource.instances).toHaveLength(2);
    expect(new Headers(stockCalls(mock).at(-1)![1]?.headers).get('X-Luson-Passive')).toBe('1');
  });
  it('CLOSED recovery validates twice, creates one fresh source and resync refetches passively', async () => {
    const mock = setup(session); const { result, unmount } = renderHook(() => useInventory()); await hookInventory(result);
    vi.useFakeTimers(); const old = AppSource.instances[0]; old.readyState = 2;
    await act(async () => { old.emit('error'); old.emit('error'); });
    expect(mock.mock.calls.filter(([url]) => url === '/api/auth/validate')).toHaveLength(1);
    expect(AppSource.instances).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(AppSource.instances).toHaveLength(2);
    expect(mock.mock.calls.filter(([url]) => url === '/api/auth/validate')).toHaveLength(2);
    const before = stockCalls(mock).length;
    act(() => AppSource.instances[1].emit('open')); expect(stockCalls(mock)).toHaveLength(before);
    await act(async () => AppSource.instances[1].emit('resync'));
    expect(stockCalls(mock)).toHaveLength(before + 1);
    expect(result.current.resultsError).toBe('');
    expect(new Headers(stockCalls(mock).at(-1)![1]?.headers).get('X-Luson-Passive')).toBe('1');
    unmount(); expect(vi.getTimerCount()).toBe(0);
  });
  it('probe timeout aborts cookie-neutral work and ignores a late anonymous response without a bootstrap', async () => {
    const probe = deferred<Response>();
    const mock = setup(session, url => url === '/api/auth/validate' ? probe.promise : undefined);
    const { result, unmount } = renderHook(() => useInventory()); await hookInventory(result);
    vi.useFakeTimers(); act(() => AppSource.instances[0].emit('error'));
    await act(async () => vi.advanceTimersByTime(5000));
    expect(mock.mock.calls.find(([url]) => url === '/api/auth/validate')![1]?.signal?.aborted).toBe(true);
    await act(async () => probe.resolve(response({ authenticated: false })));
    expect(result.current.session?.authenticated).toBe(true); expect(result.current.data).not.toBeNull();
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/session'))).toHaveLength(1);
    unmount(); expect(vi.getTimerCount()).toBe(0);
  });
  it('unsupported EventSource keeps a truthful error after the initial snapshot and ordinary manual retry', async () => {
    const mock = setup(session); vi.stubGlobal('EventSource', undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    expect(result.current.resultsError).toContain('Se interrumpió');
    expect(mock.mock.calls.filter(([url]) => url === '/api/auth/validate')).toHaveLength(1);
    await act(async () => result.current.retryInventory()); await hookInventory(result);
    expect(result.current.resultsError).toContain('Se interrumpió'); expect(AppSource.instances).toHaveLength(0);
    expect(new Headers(stockCalls(mock).at(-1)![1]?.headers).has('X-Luson-Passive')).toBe(false);
  });
  it('unmount aborts a cookie-writing bootstrap and ignores its late authority response', async () => {
    const boot = deferred<Response>();
    const mock = setup(anonymous, url => url.endsWith('/session') ? boot.promise : undefined);
    const { unmount } = renderHook(() => useInventory()); unmount();
    expect(mock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => boot.resolve(response(session))); expect(AppSource.instances).toHaveLength(0);
    expect(stockCalls(mock)).toHaveLength(0);
  });
  it('ordinary manual pagination captures a touching job while the next invalidation uses passive headers', async () => {
    const mock = setup(session, url => url.includes('page=2') ? Promise.resolve(response(pageJSON(undefined, 2))) : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    act(() => result.current.change({ page: 2 }, true)); await hookInventory(result);
    expect(result.current.query.page).toBe(2);
    expect(new Headers(stockCalls(mock).at(-1)![1]?.headers).has('X-Luson-Passive')).toBe(false);
    await act(async () => AppSource.instances[0].emit('inventory')); await hookInventory(result);
    expect(result.current.query.page).toBe(2);
    expect(new Headers(stockCalls(mock).at(-1)![1]?.headers).get('X-Luson-Passive')).toBe('1');
  });
  it('does not expire an authenticated session by time or schedule a deadline timer', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2029-12-31T23:59:59Z'));
    const liveSession = { authenticated: true, csrf_token: csrf, identity };
    const mock = setup(liveSession);
    const { result, unmount } = renderHook(() => useInventory());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.session?.authenticated).toBe(true);
    await act(async () => vi.advanceTimersByTime(24 * 60 * 60 * 1000));
    expect(result.current.session?.authenticated).toBe(true);
    expect(AppSource.instances[0]?.close).not.toHaveBeenCalled();
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/session'))).toHaveLength(1);
    for (const [, init] of mock.mock.calls) expect(new Headers(init?.headers).get('X-Luson-Passive')).toBe('1');
    unmount(); expect(vi.getTimerCount()).toBe(0);
  });
});

describe('cookie session lifecycle', () => {
  it('boots anonymous once, posts exact login JSON + memory CSRF only on submit; never browser storage', async () => {
    const mock = setup(); render(<App />); await login();
    const posts = mock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe('/api/auth/login');
    expect(posts[0][1]).toMatchObject({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ username: 'component-user', password: 'component-password' }) });
    expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0);
    expect(screen.getAllByText('component-user').length).toBeGreaterThan(0);
    expect(screen.queryByText('Encargado de almacén')).not.toBeInTheDocument();
  });
  it('bad credentials refresh anonymous CSRF and retry uses only the new memory token', async () => {
    let attempts = 0;
    let restores = 0;
    const fresh = 'n'.repeat(43);
    const mock = setup(anonymous, url => {
      if (url.endsWith('/session')) return Promise.resolve(response({ ...anonymous, csrf_token: restores++ ? fresh : csrf }));
      if (url.endsWith('/login') && attempts++ === 0) return Promise.resolve(response({}, 401));
      return undefined;
    });
    render(<App />);
    await screen.findByLabelText('Usuario');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'component-user' } });
    fireEvent.change(screen.getByLabelText('Contraseña', { exact: true }), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    await screen.findByText('Usuario o contraseña incorrectos.');
    await waitFor(() => expect(screen.getByLabelText('Usuario')).toHaveFocus());
    await login();
    const posts = mock.mock.calls.filter(([url]) => String(url).endsWith('/login'));
    expect(posts).toHaveLength(2);
    expect(posts[1][1]?.headers).toMatchObject({ 'X-CSRF-Token': fresh });
  });
  it('restores identity and inventory from GET session without a login POST', async () => {
    const mock = setup(session); render(<App />); await inventory();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  it('logout succeeds only on 204 and obtains fresh anonymous CSRF', async () => {
    const mock = setup(session); render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    await screen.findByLabelText('Usuario');
    await waitFor(() => expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/session'))).toHaveLength(2));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('component-user')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Usuario')).toHaveFocus();
  });
  it('does not accept a 200 logout as success', async () => {
    setup(session, url => url.endsWith('/logout') ? Promise.resolve(response({})) : undefined);
    render(<App />); await inventory(); fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    await screen.findByText(/Respuesta inválida/);
    expect(screen.getByRole('table')).toBeInTheDocument();
  });
  it.each([400, 403, 429, 503])('announces truthful login failure %s in form', async status => {
    setup(anonymous, url => url.endsWith('/login') ? Promise.resolve(response({}, status)) : undefined);
    render(<App />);
    const user = userEvent.setup();
    await screen.findByLabelText('Usuario');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeEnabled());
    await user.type(screen.getByLabelText('Usuario'), 'test'); await user.type(screen.getByLabelText('Contraseña', { exact: true }), 'test');
    await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    const messages: Record<number, string> = { 400: 'Solicitud inválida', 403: 'Solicitud no autorizada', 429: 'Demasiados intentos', 503: 'Servicio no disponible' };
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(messages[status]));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Contraseña', { exact: true })).toHaveValue('');
  });
  it('expiry focuses and clears immediately while refresh is pending, then does not steal focus again', async () => {
    let restores = 0;
    let finish!: (response: Response) => void;
    setup(session, url => {
      if (url.endsWith('/session') && restores++ > 0) return new Promise(resolve => { finish = resolve; });
      if (url.includes('search=wait-expiry')) return Promise.resolve(response({}, 401));
      return undefined;
    });
    render(<App />); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'wait-expiry' } });
    await screen.findByLabelText('Usuario');
    await waitFor(() => expect(screen.getByLabelText('Usuario')).toHaveFocus());
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('component-user')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeDisabled();
    screen.getByLabelText('Contraseña', { exact: true }).focus();
    await act(async () => finish(response(anonymous)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Iniciar sesión' })).toBeEnabled());
    expect(screen.getByLabelText('Contraseña', { exact: true })).toHaveFocus();
  });
  it('401 removes all protected rows/identity, refreshes anonymous CSRF and focuses login', async () => {
    const mock = setup(session, url => url.includes('search=expire') ? Promise.resolve(response({}, 401)) : undefined);
    render(<App />); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'expire' } });
    await screen.findByLabelText('Usuario');
    await waitFor(() => expect(screen.getByLabelText('Usuario')).toHaveFocus());
    expect(screen.queryByText('component-user')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/session'))).toHaveLength(2);
  });
});

describe('inventory interaction and stale guards', () => {
  const productRow = { variant_id: 210, catalog_entry_id: 96, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L', battery: null,
    fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }], existing: 8, reserved: 0, available: 8 };
  const repeatedRow = { variant_id: 211, catalog_entry_id: 97, kind: 'other', name: 'Trapos de limpieza', detail: 'Trapos de limpieza', battery: null,
    fields: [], existing: 0, reserved: 0, available: 0 };
  const bothKinds = (url: string) => url.startsWith('/api/inventory?')
    ? Promise.resolve(response(pageJSON(rowJSON + ',' + JSON.stringify(productRow), 1, 2))) : undefined;

  it('lists both kinds by default in one name and detail pair, and refetches the kind filter', async () => {
    const mock = setup(session, bothKinds);
    render(<App />); await inventory();
    const kindControl = screen.getByRole('group', { name: 'Filtrar por tipo de producto' });
    expect(within(kindControl).getByRole('button', { name: 'Todas' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(kindControl).getByRole('button', { name: 'Baterías' })).toHaveAttribute('aria-pressed', 'false');
    expect(new URL(String(stockCalls(mock)[0][0]), 'http://localhost').searchParams.get('kind')).toBe('all');
    // One table of name plus detail: the battery columns are gone.
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Producto' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Detalle' })).toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: 'Marca' })).not.toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /CAR|TOYO/ })).toHaveTextContent('6.5 Ah · L');
    const product = within(table).getByRole('row', { name: /Agua acidulada/ });
    expect(product).toHaveTextContent('volumen en L: 5 L');
    // Changing the filter is a refetch, never a client-side hide.
    const before = stockCalls(mock).length;
    fireEvent.click(within(kindControl).getByRole('button', { name: 'Otros productos' }));
    await waitFor(() => expect(stockCalls(mock)).toHaveLength(before + 1));
    const query = new URL(String(stockCalls(mock).at(-1)![0]), 'http://localhost').searchParams;
    expect(query.get('kind')).toBe('other');
    expect(query.get('brand')).toBeNull(); expect(query.get('polarity')).toBeNull();
    expect(screen.getByLabelText('Marca')).toBeDisabled(); expect(screen.getByLabelText('Polaridad')).toBeDisabled();
    expect(screen.getByText(/Marca y polaridad son atributos de las baterías/)).toBeInTheDocument();
    // The battery-only filters are asked for again by the battery listing.
    fireEvent.click(within(kindControl).getByRole('button', { name: 'Baterías' }));
    await waitFor(() => expect(new URL(String(stockCalls(mock).at(-1)![0]), 'http://localhost').searchParams.get('kind')).toBe('battery'));
    expect(screen.getByLabelText('Marca')).toBeEnabled();
  });
  it('gates the kind control on the listed location, so the control and the query agree', async () => {
    const mock = setup(session, bothKinds);
    render(<App />); await inventory();
    const last = () => new URL(String(stockCalls(mock).at(-1)![0]), 'http://localhost').searchParams;
    // The warehouse listing offers both kinds and asks for both.
    expect(screen.getByRole('group', { name: 'Filtrar por tipo de producto' })).toBeInTheDocument();
    expect(last().get('kind')).toBe('all');
    // The same warehouse account listing a branch: no control, and no kind on the wire.
    const before = stockCalls(mock).length;
    fireEvent.click(screen.getByRole('button', { name: /^Sucursal B/ }));
    await waitFor(() => expect(last().get('location_id')).toBe('3'));
    expect(stockCalls(mock).length).toBeGreaterThan(before);
    expect(screen.queryByRole('group', { name: 'Filtrar por tipo de producto' })).not.toBeInTheDocument();
    expect(last().get('kind')).toBeNull();
    // Back on the warehouse listing the control returns with its selection.
    fireEvent.click(screen.getByRole('button', { name: /^Almacén/ }));
    await waitFor(() => expect(last().get('location_id')).toBe('1'));
    expect(screen.getByRole('group', { name: 'Filtrar por tipo de producto' })).toBeInTheDocument();
    expect(last().get('kind')).toBe('all');
  });
  it('offers the kind switch on a branch own stock and reads its own products', async () => {
    const branch = { ...session, identity: { ...identity, account_id: 2, username: 'sucursal', location: { id: 2, name: 'Sucursal A' } } };
    const mock = setup(branch, url => {
      if (!url.startsWith('/api/inventory?')) return undefined;
      const params = new URL(url, 'http://localhost').searchParams;
      const location = metadata.locations.find(l => String(l.id) === params.get('location_id'))!;
      return Promise.resolve(response(pageJSON(rowJSON + ',' + JSON.stringify(productRow), 1, 2)
        .replace('"location":{"id":1,"name":"Almacén"}', '"location":' + JSON.stringify(location))));
    });
    render(<App />);
    const table = await screen.findByRole('table');
    const reads = () => stockCalls(mock).map(([url]) => new URL(String(url), 'http://localhost').searchParams);
    expect(reads().at(-1)!.get('location_id')).toBe('2');
    expect(reads().at(-1)!.get('kind')).toBe('all');
    expect(within(table).getByRole('row', { name: /Agua acidulada/ })).toHaveTextContent('volumen en L: 5 L');
    const kindControl = screen.getByRole('group', { name: 'Filtrar por tipo de producto' });
    fireEvent.click(within(kindControl).getByRole('button', { name: 'Baterías' }));
    await waitFor(() => expect(reads().at(-1)!.get('kind')).toBe('battery'));
    expect(reads().at(-1)!.get('location_id')).toBe('2');
    // Consulting another location stays the read-only consultation it already is.
    fireEvent.click(screen.getByRole('button', { name: /^Almacén/ }));
    await waitFor(() => expect(reads().at(-1)!.get('location_id')).toBe('1'));
    expect(screen.queryByRole('group', { name: 'Filtrar por tipo de producto' })).not.toBeInTheDocument();
    expect(reads().at(-1)!.get('kind')).toBeNull();
    expect(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })).toHaveAttribute('aria-pressed', 'true');
  });
  it('never prints a product name twice when the server repeats it as the detail', async () => {
    setup(session, url => url.startsWith('/api/inventory?') ? Promise.resolve(response(pageJSON(JSON.stringify(repeatedRow), 1, 1))) : undefined);
    render(<App />);
    const table = await screen.findByRole('table');
    const row = within(table).getByRole('row', { name: /Trapos de limpieza/ });
    expect(within(row).getAllByText('Trapos de limpieza')).toHaveLength(1);
    expect(within(row).getAllByRole('cell')[1].textContent).toBe('');
  });
  it('carries the same name and detail pair in the mobile cards', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    setup(session, bothKinds);
    const { container } = render(<App />);
    await screen.findByText('volumen en L: 5 L');
    const cards = [...container.querySelectorAll('.product-card')];
    expect(cards).toHaveLength(2);
    expect(cards[1]).toHaveTextContent('Agua acidulada');
    expect(cards[1]).toHaveTextContent('volumen en L: 5 L');
  });
  it('maps filters AND omission, resets page atomically, keeps assignment and ordinary fetch focus', async () => {
    const mock = setup(session, url => url.includes('page=2') ? Promise.resolve(response(pageJSON('', 2))) : undefined);
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(screen.getByText('2', { selector: '[aria-current="page"]' })).toBeInTheDocument());
    const search = screen.getByLabelText('Buscar marca, modelo o nombre'); search.focus();
    fireEvent.change(search, { target: { value: 'á_%\\' } });
    await waitFor(() => expect(mock.mock.calls.some(([url]) => String(url).includes('search='))).toBe(true));
    expect(search).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'TOYO' } });
    fireEvent.change(screen.getByLabelText('Polaridad'), { target: { value: 'R' } });
    fireEvent.click(screen.getByRole('button', { name: /Sucursal B/ }));
    fireEvent.change(screen.getByLabelText('Filas por página'), { target: { value: '25' } });
    await waitFor(() => {
      const urls = mock.mock.calls.map(([url]) => String(url));
      const last = new URL(urls.at(-1)!, 'http://localhost');
      // The kind selection belongs to the warehouse listing alone: a branch listing
      // never asks for both kinds, whoever is consulting it.
      expect(Object.fromEntries(last.searchParams)).toEqual({ location_id: '3', page: '1', page_size: '25', search: 'á_%\\', brand: 'TOYO', polarity: 'R' });
    });
    expect(screen.getByText('Almacén', { selector: '.assigned-location' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sucursal B/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Transferencias' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Nueva transferencia/ })).toBeEnabled();
  });
  it.each(['success', 'error'])('ignores obsolete %s even when transport ignores AbortSignal', async kind => {
    let finish!: (r: Response) => void;
    const mock = setup(session, url => url.includes('search=old') ? new Promise(resolve => { finish = resolve; }) : undefined);
    render(<App />); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'old' } });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'new' } });
    await inventory();
    const old = mock.mock.calls.find(([url]) => String(url).includes('search=old'))!;
    expect(old[1]?.signal?.aborted).toBe(true);
    await act(async () => finish(kind === 'success' ? response(pageJSON().replace('TOYO', 'OBSOLETE')) : response({}, 401)));
    expect(screen.queryByText('OBSOLETE')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Usuario')).not.toBeInTheDocument();
  });
  it('ignores obsolete rejected fetch after a paging/size change and renders only the current page', async () => {
    let rejectOld!: (reason: Error) => void;
    setup(session, url => url.includes('page=2') ? new Promise((_, reject) => { rejectOld = reject; }) : undefined);
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(rejectOld).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Filas por página'), { target: { value: '50' } });
    await inventory();
    await act(async () => rejectOld(new Error('obsolete network failure')));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('1', { selector: '[aria-current="page"]' })).toBeInTheDocument();
    expect(screen.getByLabelText('Filas por página')).toHaveValue('50');
  });
  it('ignores late protected results after logout and a subsequent login', async () => {
    let finish!: (r: Response) => void;
    setup(session, url => url.includes('search=old') ? new Promise(resolve => { finish = resolve; }) : undefined);
    render(<App />); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'old' } });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    await login();
    await act(async () => finish(response({}, 401)));
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByLabelText('Usuario')).not.toBeInTheDocument();
  });
  it('keeps results empty on current error and validates Unicode byte limit without a request', async () => {
    const mock = setup(session, url => url.includes('search=fail') ? Promise.resolve(response({}, 503)) : undefined);
    render(<App />); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'fail' } });
    await screen.findByText(/Servicio no disponible/); expect(screen.queryByText('9007199254740993')).not.toBeInTheDocument();
    const before = mock.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'á'.repeat(65) } });
    await screen.findByText(/128 bytes/); expect(mock.mock.calls).toHaveLength(before);
  });
  it('uses warehouse-only mobile layout class, page-local singleton and server zero availability', async () => {
    const raw = pageJSON().replace('9007199254740993', '6').replace('"reserved":1', '"reserved":6').replace('9007199254740992', '0');
    setup(session, url => url.startsWith('/api/inventory?') ? Promise.resolve(response(raw)) : undefined);
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { container } = render(<App />); await screen.findByText('Sin disponible');
    expect(container.querySelector('.warehouse')).toBeInTheDocument();
    expect(screen.queryByText('Sin stock')).not.toBeInTheDocument();
    expect(screen.getByText('6', { selector: '.variant-bottom span:first-child b' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Transferencias' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Crear envío/ })).toBeEnabled();
    // CSS chooses the visible renderer at 768px; real geometry is verifier-owned.
    expect(container.querySelectorAll('.product-card')).toHaveLength(1);
    expect(container.querySelector('.product-card')).toHaveTextContent('1 variante');
  });
  it('branch assignment never opts into warehouse cards', async () => {
    setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    const { container } = render(<App />); await inventory();
    expect(container.querySelector('.warehouse')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.product-card')).toHaveLength(0);
  });
});

describe('R04 controller transfer seams', () => {
  it('forwards resync and transfers with isolated listeners and owned cleanup', async () => {
    setup(session); const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const first = vi.fn(() => { throw new Error('Subscriber failure'); }); const second = vi.fn();
    const detachFirst = result.current.subscribeTransferInvalidation(first);
    const detachSecond = result.current.subscribeTransferInvalidation(second);
    act(() => AppSource.instances[0].emit('inventory')); expect(second).not.toHaveBeenCalled();
    act(() => { AppSource.instances[0].emit('resync'); AppSource.instances[0].emit('transfers'); });
    expect(first).toHaveBeenCalledTimes(2); expect(second).toHaveBeenCalledTimes(2);
    expect(AppSource.instances).toHaveLength(1); expect(result.current.query.location).toBe(1);
    detachFirst(); detachSecond(); act(() => AppSource.instances[0].emit('transfers'));
    expect(second).toHaveBeenCalledTimes(2);
  });
  it('shares a bounded neutral probe and refuses an obsolete epoch', async () => {
    const probe = deferred<Response>();
    const mock = setup(session, url => url === '/api/auth/validate' ? probe.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const epoch = result.current.authorityEpoch;
    let a!: Promise<unknown>; let b!: Promise<unknown>;
    act(() => { a = result.current.settleUnauthorized(epoch); b = result.current.settleUnauthorized(epoch); });
    await act(async () => { probe.resolve(response(session)); await Promise.all([a, b]); });
    expect(mock.mock.calls.filter(([url]) => url === '/api/auth/validate')).toHaveLength(1);
    const before = mock.mock.calls.length;
    await expect(result.current.settleUnauthorized(epoch - 1)).resolves.toBe('anonymous');
    expect(mock.mock.calls).toHaveLength(before);
  });
  it('shares an existing realtime probe and cools down subsequent transfer401 settlement', async () => {
    const probe = deferred<Response>(); const mock = setup(session, url => url === '/api/auth/validate' ? probe.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    let joined!: Promise<unknown>;
    act(() => { AppSource.instances[0].emit('error'); joined = result.current.settleUnauthorized(result.current.authorityEpoch); });
    await act(async () => { probe.resolve(response(session)); await joined; });
    await expect(result.current.settleUnauthorized(result.current.authorityEpoch)).resolves.toBe('unavailable');
    expect(mock.mock.calls.filter(([url]) => url === '/api/auth/validate')).toHaveLength(1);
  });
  it('bounds shared validation to five seconds even if the transport ignores abort', async () => {
    const probe = deferred<Response>();
    const mock = setup(session, url => url === '/api/auth/validate' ? probe.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    vi.useFakeTimers(); let pending!: Promise<unknown>;
    act(() => { pending = result.current.settleUnauthorized(result.current.authorityEpoch); });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    await expect(pending).resolves.toBe('unavailable');
    const signal = mock.mock.calls.find(([url]) => url === '/api/auth/validate')![1]?.signal;
    expect(signal?.aborted).toBe(true); expect(result.current.session?.authenticated).toBe(true);
    await act(async () => probe.resolve(response({ authenticated: false })));
    expect(result.current.session?.authenticated).toBe(true);
    vi.useRealTimers();
  });
});

// R04b2a adds an authority-bound signal, not a source catalog reader.
describe('R04b2a source-stock bridge', () => {
  it.each([1, 2, 3])('routes distinct channels for assigned location %s without reading physical source stock', async assigned => {
    const actor = { ...session, identity: { ...identity, account_id: assigned, location: metadata.locations[assigned - 1] } };
    const mock = setup(actor); const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const subscribe = result.current.subscribeSourceInventoryInvalidation;
    const source = vi.fn(); const privateSignal = vi.fn();
    const before = mock.mock.calls.length;
    const detachSource = subscribe(source); const detachPrivate = result.current.subscribeTransferInvalidation(privateSignal);
    expect(mock.mock.calls).toHaveLength(before); expect(AppSource.instances).toHaveLength(1);
    const epoch = result.current.authorityEpoch;
    const consulted = assigned === 3 ? 1 : 3;
    act(() => result.current.change({ location: consulted })); await hookInventory(result);
    expect(result.current.subscribeSourceInventoryInvalidation).toBe(subscribe);
    expect(result.current.authorityEpoch).toBe(epoch);
    expect(result.current.getTransferAuthority().session).toEqual(actor);
    const stream = AppSource.instances[0]; const stockBefore = stockCalls(mock).length;
    act(() => stream.emit('inventory'));
    expect(source).toHaveBeenCalledExactlyOnceWith(); expect(privateSignal).not.toHaveBeenCalled();
    await waitFor(() => expect(stockCalls(mock)).toHaveLength(stockBefore + 1)); await hookInventory(result);
    const metaBefore = mock.mock.calls.filter(([url]) => String(url).endsWith('/metadata')).length;
    act(() => stream.emit('resync'));
    expect(source).toHaveBeenCalledTimes(2); expect(privateSignal).toHaveBeenCalledExactlyOnceWith();
    await waitFor(() => expect(stockCalls(mock)).toHaveLength(stockBefore + 2)); await hookInventory(result);
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/metadata'))).toHaveLength(metaBefore + 1);
    const settled = mock.mock.calls.length;
    act(() => { stream.emit('transfers'); stream.emit('inventory', '{"source_id":2}'); });
    expect(source).toHaveBeenCalledTimes(2); expect(privateSignal).toHaveBeenCalledTimes(2);
    expect(mock.mock.calls).toHaveLength(settled);
    for (const [url, init] of mock.mock.calls.slice(before)) {
      expect(String(url).includes(`location_id=${assigned}`)).toBe(false);
      if (String(url).startsWith('/api/inventory?') && new Headers(init?.headers).has('X-Luson-Passive')) {
        expect(new Headers(init?.headers).get('X-Luson-Passive')).toBe('1');
      }
    }
    detachSource(); act(() => stream.emit('resync'));
    expect(source).toHaveBeenCalledTimes(2); expect(privateSignal).toHaveBeenCalledTimes(3);
    detachPrivate();
  });
  it('checks membership per listener and keeps independent unsubscriptions and throwing callbacks isolated', async () => {
    setup(session); const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const log = vi.spyOn(console, 'error'); const warn = vi.spyOn(console, 'warn');
    let detachLater = () => {};
    const first = vi.fn(() => { detachLater(); throw new Error('private subscriber error'); });
    const later = vi.fn(); const survivor = vi.fn(); const privateSignal = vi.fn();
    const detachFirst = result.current.subscribeSourceInventoryInvalidation(first);
    detachLater = result.current.subscribeSourceInventoryInvalidation(later);
    result.current.subscribeSourceInventoryInvalidation(survivor);
    const detachPrivate = result.current.subscribeTransferInvalidation(privateSignal);
    act(() => AppSource.instances[0].emit('resync'));
    expect(first).toHaveBeenCalledOnce(); expect(later).not.toHaveBeenCalled();
    expect(survivor).toHaveBeenCalledExactlyOnceWith(); expect(privateSignal).toHaveBeenCalledOnce();
    detachPrivate(); detachFirst(); act(() => AppSource.instances[0].emit('resync'));
    expect(survivor).toHaveBeenCalledTimes(2); expect(privateSignal).toHaveBeenCalledOnce();
    expect(log).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled(); log.mockRestore(); warn.mockRestore();
  });
  it.each(['account', 'assignment', 'csrf', 'anonymous'])('rejects old registrations after %s validation and delivers only to the new ready epoch', async change => {
    const branchSession = { ...session, identity: { ...identity, account_id: 20, location: metadata.locations[1] } };
    let next: unknown = branchSession;
    setup(branchSession, url => url === '/api/auth/validate' ? Promise.resolve(response(next)) : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const old = vi.fn(); result.current.subscribeSourceInventoryInvalidation(old);
    const epoch = result.current.authorityEpoch;
    next = change === 'anonymous' ? { authenticated: false } : {
      ...branchSession, csrf_token: change === 'csrf' ? 'd'.repeat(43) : csrf,
      identity: { ...branchSession.identity, account_id: change === 'account' ? 21 : 20,
        location: change === 'assignment' ? metadata.locations[2] : branchSession.identity.location },
    };
    await act(async () => { await result.current.settleUnauthorized(epoch); });
    await waitFor(() => expect(result.current.getTransferAuthority().ready).toBe(true));
    expect(result.current.authorityEpoch).toBeGreaterThan(epoch);
    const fresh = vi.fn(); result.current.subscribeSourceInventoryInvalidation(fresh);
    act(() => { AppSource.instances.at(-1)!.emit('inventory'); AppSource.instances.at(-1)!.emit('resync'); });
    expect(old).not.toHaveBeenCalled(); expect(fresh).toHaveBeenCalledTimes(2);
  });
  it('masks authority synchronously when an earlier listener starts logout and restores only new-epoch registrations after failure', async () => {
    const pending = deferred<Response>();
    setup(session, url => url.endsWith('/logout') ? pending.promise : undefined);
    const { result } = renderHook(() => useInventory()); await hookInventory(result);
    const later = vi.fn(); const privateSignal = vi.fn(); let logout!: Promise<void>;
    result.current.subscribeSourceInventoryInvalidation(() => {
      logout = result.current.logout(); expect(result.current.getTransferAuthority().ready).toBe(false);
    });
    result.current.subscribeSourceInventoryInvalidation(later);
    result.current.subscribeTransferInvalidation(privateSignal);
    act(() => AppSource.instances[0].emit('inventory'));
    expect(later).not.toHaveBeenCalled(); expect(privateSignal).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(response({}, 503)); await logout; });
    await hookInventory(result); expect(result.current.getTransferAuthority().ready).toBe(true);
    const fresh = vi.fn(); result.current.subscribeSourceInventoryInvalidation(fresh);
    act(() => AppSource.instances.at(-1)!.emit('resync'));
    expect(later).not.toHaveBeenCalled(); expect(privateSignal).not.toHaveBeenCalled(); expect(fresh).toHaveBeenCalledOnce();
  });
  it('accepts unready registration without leaking authority and requires re-subscription at a ready epoch', async () => {
    setup(); const { result } = renderHook(() => useInventory());
    const old = vi.fn(); result.current.subscribeSourceInventoryInvalidation(old);
    await waitFor(() => expect(result.current.authBusy).toBe(false));
    expect(result.current.getTransferAuthority().ready).toBe(false); expect(AppSource.instances).toHaveLength(0);
    await act(async () => result.current.login('component-user', 'component-password')); await hookInventory(result);
    const fresh = vi.fn(); result.current.subscribeSourceInventoryInvalidation(fresh);
    act(() => AppSource.instances[0].emit('inventory'));
    expect(old).not.toHaveBeenCalled(); expect(fresh).toHaveBeenCalledOnce();
  });
  it('owns subscriber sets per controller and leaves unmounted registrations inert on a fresh mount', async () => {
    setup(session);
    const a = renderHook(() => useInventory()); const b = renderHook(() => useInventory());
    await hookInventory(a.result); await hookInventory(b.result);
    const first = vi.fn(); const second = vi.fn();
    a.result.current.subscribeSourceInventoryInvalidation(first); b.result.current.subscribeSourceInventoryInvalidation(second);
    expect(AppSource.instances).toHaveLength(2);
    act(() => AppSource.instances[0].emit('inventory'));
    expect(first).toHaveBeenCalledOnce(); expect(second).not.toHaveBeenCalled();
    a.unmount(); expect(AppSource.instances[0].close).toHaveBeenCalled();
    const c = renderHook(() => useInventory()); await hookInventory(c.result);
    const fresh = vi.fn(); c.result.current.subscribeSourceInventoryInvalidation(fresh);
    act(() => { AppSource.instances[0].emit('resync'); AppSource.instances[1].emit('inventory'); AppSource.instances[2].emit('inventory'); });
    expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce(); expect(fresh).toHaveBeenCalledOnce();
  });
});

describe('R04b2b App workspace entry', () => {
  it.each([2, 3])('opens for branch %s independent of consulted stock and returns with the same query', async assigned => {
    const branch = { ...session, identity: { ...identity, account_id: assigned, location: metadata.locations[assigned - 1] } };
    const sourceCalls: { url: string; init: RequestInit }[] = [];
    const mock = setup(branch, (url, init) => {
      if (!url.startsWith('/api/inventory?')) return undefined;
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.get('page_size') !== '50') {
        if (params.get('page') === '1') return undefined;
        const location = metadata.locations[Number(params.get('location_id')) - 1];
        return Promise.resolve(response(pageJSON(undefined, Number(params.get('page'))).replace('"location":{"id":1,"name":"Almacén"}', '"location":' + JSON.stringify(location))));
      }
      sourceCalls.push({ url, init });
      const page = Number(params.get('page')); const source = Number(params.get('location_id'));
      const items = Array.from({ length: Math.min(50, 190 - (page - 1) * 50) }, (_, index) => {
        const variant = (page - 1) * 50 + index + 1;
        return { variant_id: variant, catalog_entry_id: Math.ceil(variant / 2), kind: 'battery',
          name: `TOYO · Batería ${variant}`, detail: `75.125 Ah · ${variant % 2 ? 'L' : 'R'}`,
          battery: { brand: 'TOYO', model: `Batería ${variant}`, capacity_ah: '75.125', polarity: variant % 2 ? 'L' : 'R' },
          fields: null, existing: 10, reserved: 0, available: 10 };
      });
      return Promise.resolve(new Response(JSON.stringify({ location: metadata.locations[source - 1], page, page_size: 50, total_variants: 190, items }),
        { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
    });
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'TOYO' } }); await inventory();
    fireEvent.change(screen.getByLabelText('Marca'), { target: { value: 'TOYO' } }); await inventory();
    fireEvent.change(screen.getByLabelText('Polaridad'), { target: { value: 'L' } }); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' })); await inventory();
    const query = stockCalls(mock).at(-1)![0];
    const cta = screen.getByRole('button', { name: /Nueva transferencia/ }); expect(cta).toBeEnabled(); fireEvent.click(cta); chooseBattery();
    await screen.findByRole('button', { name: 'Añadir Batería 1 L' });
    expect(sourceCalls).toHaveLength(4);
    expect(sourceCalls.map(call => new URL(call.url, 'http://localhost').searchParams.get('page'))).toEqual(['1', '2', '3', '4']);
    for (const call of sourceCalls) {
      expect(new URL(call.url, 'http://localhost').searchParams.get('location_id')).toBe('1');
      expect(new Headers(call.init.headers).has('X-Luson-Passive')).toBe(false);
    }
    expect(screen.getByRole('button', { name: 'Transferencias' })).toBeDisabled();
    // The «Volver a transferencias» link is gone (S11): the modal's own X is the close affordance.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar creación' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' })); await inventory();
    expect(screen.getByLabelText('Buscar marca, modelo o nombre')).toHaveValue('TOYO');
    expect(screen.getByLabelText('Marca')).toHaveValue('TOYO'); expect(screen.getByLabelText('Polaridad')).toHaveValue('L');
    expect(stockCalls(mock).filter(([url]) => String(url) === String(query))).toHaveLength(1);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    expect(AppSource.instances).toHaveLength(1);
  });
  it('keeps warehouse creation available without automatic reads when consulting a branch on desktop', async () => {
    const mock = setup(session); render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: /Sucursal A/ })); await inventory();
    const before = mock.mock.calls.length;
    const cta = screen.getByRole('button', { name: /Nueva transferencia/ }); expect(cta).toBeEnabled();
    expect(mock.mock.calls).toHaveLength(before); expect(screen.queryByLabelText('Tipo de transferencia')).not.toBeInTheDocument();
  });
  it('has no anonymous creation entry or private source request', async () => {
    const mock = setup(); render(<App />); await screen.findByLabelText('Usuario');
    expect(screen.queryByRole('button', { name: /Nueva transferencia/ })).not.toBeInTheDocument();
    expect(stockCalls(mock)).toHaveLength(0); expect(countCalls(mock)).toHaveLength(0);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });
});

function r04b2c2App() {
  const branch = (id: number, token: string) => ({ ...session, csrf_token: token,
    identity: { account_id: id, username: `TEST-branch-${id}`, display_name: 'Operador', must_change_password: false, location: metadata.locations[id - 1] } });
  let current: typeof session | typeof anonymous = branch(2, 'a'.repeat(43));
  let next = branch(3, 'b'.repeat(43)); let failedSource = false; let stock = 8;
  const posts: RequestInit[] = [];
  const mock = setup(current, (url, init) => {
    if (url.endsWith('/session')) return Promise.resolve(response(current));
    if (url.endsWith('/validate')) return Promise.resolve(response(current.authenticated ? current : { authenticated: false }));
    if (url.endsWith('/logout')) { current = anonymous; return Promise.resolve(new Response(null, { status: 204 })); }
    if (url.endsWith('/login')) { current = next; return Promise.resolve(response(current)); }
    if (url.startsWith('/api/transfers?')) return Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, status: 'all', total_count: '0', records: [] }), { headers: { 'Content-Type': 'application/json' } }));
    if (url === '/api/transfers') {
      posts.push(init);
      if (posts.length === 1) return Promise.reject(new Error('lost TEST reply'));
      return Promise.resolve(new Response(JSON.stringify({ id: '1001', reference: 'TR-1001', kind: 'request_stock', status: 'pending', created_at: '2028-01-01T00:00:00.123456789Z',
        creator_location_id: 2, creator_location_name: 'Sucursal A', origin_location_id: 3, origin_location_name: 'Sucursal B', destination_location_id: 2,
        destination_location_name: 'Sucursal A', approver_location_id: 3, approver_location_name: 'Sucursal B',
        items: [{ ...identityOf({ variant_id: 1, kind: 'battery', name: 'TOYO · Private selected', detail: '75.125 Ah · L',
          battery: { brand: 'TOYO', model: 'Private selected', capacity_ah: '75.125', polarity: 'L' }, fields: null }), quantity: '1' }] }),
      { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
    }
    if (url.startsWith('/api/inventory?') && new URL(url, 'http://localhost').searchParams.get('page_size') === '50') {
      if (failedSource) return Promise.reject(new Error('failed TEST source'));
      const source = Number(new URL(url, 'http://localhost').searchParams.get('location_id'));
      return Promise.resolve(new Response(JSON.stringify({ location: metadata.locations[source - 1], page: 1, page_size: 50, total_variants: 1,
        items: [{ variant_id: 1, catalog_entry_id: 1, kind: 'battery', name: 'TOYO · Private selected', detail: '75.125 Ah · L',
          battery: { brand: 'TOYO', model: 'Private selected', capacity_ah: '75.125', polarity: 'L' }, fields: null,
          existing: stock, reserved: 0, available: stock }] }),
      { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
    }
    return undefined;
  });
  return { mock, posts, loginAs: (id: number, token: string) => { next = branch(id, token); }, failSource: () => { failedSource = true; }, fallStock: () => { stock = 0; } };
}
async function r04b2c2OpenAndLose() {
  fireEvent.click(screen.getByRole('button', { name: /Nueva transferencia/ })); chooseBattery();
  await screen.findByRole('button', { name: 'Añadir Private selected L' });
  fireEvent.change(screen.getByLabelText('Tipo de transferencia'), { target: { value: 'requestOther' } });
  await screen.findByRole('heading', { name: 'Disponibilidad en Sucursal B' });
  await waitFor(() => expect(screen.queryByText('Actualizando catálogo completo…')).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Añadir Private selected L' }));
  fireEvent.click(screen.getByRole('button', { name: 'Revisar solicitud' }));
  fireEvent.click(screen.getByRole('button', { name: 'Enviar solicitud' })); await screen.findByRole('alert');
}

describe('R04b2c2 root lifetime', () => {
  it.each(['failed', 'fallen'])('retains A through logout/login B/private exclusion/login A with %s source and current CSRF', async source => {
    const h = r04b2c2App(); render(<App />); await inventory(); await r04b2c2OpenAndLose();
    const first = JSON.parse(String(h.posts[0].body));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' })); await screen.findByLabelText('Usuario');
    expect(screen.queryByText(/Private selected|pendiente de confirmación|Retomar/)).not.toBeInTheDocument();
    await login();
    expect(screen.queryByRole('region', { name: 'Recuperación de solicitud' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Private selected/)).not.toBeInTheDocument(); expect(h.posts).toHaveLength(1);
    h.loginAs(2, 'f'.repeat(43));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' })); await screen.findByLabelText('Usuario');
    await login(); expect(await screen.findByRole('region', { name: 'Recuperación de solicitud' })).toHaveTextContent('pendiente de confirmación');
    if (source === 'failed') h.failSource(); else h.fallStock();
    fireEvent.click(screen.getByRole('button', { name: 'Retomar misma solicitud' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retomar misma solicitud' }));
    expect(screen.getByRole('main')).toHaveAttribute('id', 'transferencias');
    expect(screen.getByRole('button', { name: 'Transferencias' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByLabelText('Tipo de transferencia')).toHaveValue('requestOther');
    expect(h.posts).toHaveLength(1); fireEvent.click(screen.getByRole('button', { name: 'Reintentar misma solicitud' }));
    expect(await screen.findByText('TR-1001')).toBeVisible(); expect(h.posts).toHaveLength(2);
    expect(JSON.parse(String(h.posts[1].body))).toEqual(first);
    expect(new Headers(h.posts[1].headers).get('X-CSRF-Token')).toBe('f'.repeat(43));
    expect(h.mock.mock.calls.filter(([url]) => String(url) === '/api/transfers')).toHaveLength(2);
    passiveCounts(h.mock);
    expect(AppSource.instances.filter(instance => instance.readyState !== 2)).toHaveLength(1);
  });
  it('returns through Transfers to the consulted inventory query with an owner-only recovery banner', async () => {
    const h = r04b2c2App(); render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'kept-query' } }); await inventory();
    await r04b2c2OpenAndLose(); fireEvent.click(screen.getByRole('button', { name: 'Cerrar revisión' }));
    // S11: the «Volver a transferencias» link is gone; the X opens the same guarded caution.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar creación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Volver conservando el intento' }));
    await screen.findByRole('heading', { name: 'Transferencias' });
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' })); await inventory();
    expect(screen.getByLabelText('Buscar marca, modelo o nombre')).toHaveValue('kept-query');
    expect(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Recuperación de solicitud' })).toHaveTextContent('Recargar o cerrar');
    expect(h.posts).toHaveLength(1); expect(h.mock.mock.calls.filter(([url]) => /^\/api\/transfers\/[1-9][0-9]*$/.test(String(url)))).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Transferencias' })).toBeEnabled();
  });
  it('does not persist recovery across actual App unmount and new mount', async () => {
    const h = r04b2c2App(); const view = render(<App />); await inventory(); await r04b2c2OpenAndLose();
    view.unmount(); render(<App />); await inventory();
    expect(screen.queryByRole('region', { name: 'Recuperación de solicitud' })).not.toBeInTheDocument();
    expect(h.posts).toHaveLength(1);
  });
});

describe('R04c Pending navigation', () => {
  it('opens participant Pending without inventing a loading count', async () => {
    const pending = deferred<Response>();
    setup(session, url => url.startsWith('/api/transfers?') ? pending.promise : undefined);
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    expect(await screen.findByRole('heading', { name: 'Transferencias' })).toBeVisible();
    expect(screen.queryByText('0 transferencias')).not.toBeInTheDocument();
    pending.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, status: 'all', total_count: '0', records: [] }), { headers: { 'Content-Type': 'application/json' } }));
    expect(await screen.findByText('0 transferencias')).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' })); await inventory();
  });
  it('keeps the unknown root attempt through Pending and inventory, then retries the exact key and quantities manually', async () => {
    const h = r04b2c2App(); const previous = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => String(input).startsWith('/api/transfers?')
      ? Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, status: 'all', total_count: '0', records: [] }), { headers: { 'Content-Type': 'application/json' } })) : previous(input, init)));
    render(<App />); await inventory(); await r04b2c2OpenAndLose();
    const attempt = JSON.parse(String(h.posts[0].body));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar revisión' }));
    expect(screen.getByRole('button', { name: 'Transferencias' })).toBeDisabled();
    // S11: the X replaces the removed «Volver a transferencias» link on the same guarded path.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar creación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Volver conservando el intento' }));
    await screen.findByText('0 transferencias'); expect(h.posts).toHaveLength(1);
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' })); await inventory();
    expect(screen.getByRole('region', { name: 'Recuperación de solicitud' })).toHaveTextContent('pendiente de confirmación');
    fireEvent.click(screen.getByRole('button', { name: 'Retomar misma solicitud' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retomar misma solicitud' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar misma solicitud' })); await screen.findByText('TR-1001');
    expect(h.posts).toHaveLength(2); expect(JSON.parse(String(h.posts[1].body))).toEqual(attempt);
  });
});

function r04cRecord() {
  return { id: '9007199254740993', reference: 'TR-9007199254740993', kind: 'request_stock', status: 'pending', created_at: '2028-01-01T00:00:00.123456789Z',
    creator_location_id: 2, creator_location_name: 'Sucursal A', origin_location_id: 1, origin_location_name: 'Almacén', destination_location_id: 2,
    destination_location_name: 'Sucursal A', approver_location_id: 1, approver_location_name: 'Almacén',
    items: [{ ...identityOf({ variant_id: 1, kind: 'battery', name: 'TOYO · Real response', detail: '75.125 Ah · L',
      battery: { brand: 'TOYO', model: 'Real response', capacity_ah: '75.125', polarity: 'L' }, fields: null }), quantity: '1' }] };
}
function r04cApp(status: number, stalled?: ReturnType<typeof deferred<Response>>, assigned = 2) {
  const actor = { ...session, identity: { ...identity, account_id: assigned, location: metadata.locations[assigned - 1] } };
  const posts: RequestInit[] = [];
  const mock = setup(actor, (url, init) => {
    if (url === '/api/transfers') { posts.push(init); return stalled?.promise ?? Promise.resolve(new Response(JSON.stringify(r04cRecord()), { status, headers: { 'Content-Type': 'application/json' } })); }
    if (url === '/api/transfers/counts') return Promise.resolve(countResponse(assigned === 1 ? '1' : '0', '1'));
    if (url.startsWith('/api/transfers/')) return Promise.resolve(new Response(JSON.stringify(r04cRecord()), { headers: { 'Content-Type': 'application/json' } }));
    if (url.startsWith('/api/transfers?')) {
      const q = new URL(url, 'http://localhost').searchParams;
      return Promise.resolve(new Response(JSON.stringify({ page: Number(q.get('page')), page_size: Number(q.get('page_size')), status: q.get('status'), total_count: '1', records: [{ ...r04cRecord(), creator_location_id: assigned === 3 ? 3 : 2,
        creator_location_name: assigned === 3 ? 'Sucursal B' : 'Sucursal A', destination_location_id: assigned === 3 ? 3 : 2,
        destination_location_name: assigned === 3 ? 'Sucursal B' : 'Sucursal A' }] }), { headers: { 'Content-Type': 'application/json' } }));
    }
    if (url.startsWith('/api/inventory?') && new URL(url, 'http://localhost').searchParams.get('page_size') === '50') {
      const source = Number(new URL(url, 'http://localhost').searchParams.get('location_id'));
      return Promise.resolve(new Response(JSON.stringify({ location: metadata.locations[source - 1], page: 1, page_size: 50, total_variants: 1,
        items: [{ variant_id: 1, catalog_entry_id: 1, kind: 'battery', name: 'TOYO · Real response', detail: '75.125 Ah · L',
          battery: { brand: 'TOYO', model: 'Real response', capacity_ah: '75.125', polarity: 'L' }, fields: null,
          existing: 8, reserved: 0, available: 8 }] }), { headers: { 'Content-Type': 'application/json' } }));
    }
    return undefined;
  });
  return { mock, posts };
}
async function r04cSend() {
  fireEvent.click(screen.getByRole('button', { name: /Nueva transferencia/ })); chooseBattery();
  fireEvent.click(await screen.findByRole('button', { name: 'Añadir Real response L' }));
  fireEvent.click(screen.getByRole('button', { name: 'Revisar solicitud' }));
  fireEvent.click(screen.getByRole('button', { name: 'Enviar solicitud' }));
}
describe('R05-U1 creation section', () => {
  function transfersContext() {
    expect(screen.getByRole('button', { name: 'Transferencias' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Inventario' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'transferencias');
    expect(document.querySelector('.app-header')).toHaveTextContent('Luson Transferencias');
    expect(document.querySelector('.creation-breadcrumb')).toHaveTextContent(/^Transferencias \/ /);
    expect(shellNavigation().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  }
  it.each(['inventory', 'pending-A', 'pending-B'])('opens the same Transfers-owned form from %s and discards back to Transfers', async entry => {
    const h = r04cApp(201, undefined, entry === 'pending-B' ? 3 : 2);
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })); await inventory();
    if (entry !== 'inventory') {
      fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
      await screen.findByText('1 transferencia');
    }
    fireEvent.click(screen.getByRole('button', { name: /Nueva transferencia/ })); chooseBattery();
    const add = await screen.findByRole('button', { name: 'Añadir Real response L' });
    transfersContext();
    // S11: the list stays mounted behind the dialog, so the frame keeps the list's own heading.
    expect(screen.getByRole('heading', { name: 'Transferencias' })).toBeInTheDocument();
    expect(screen.getAllByLabelText('Tipo de transferencia')).toHaveLength(1);
    fireEvent.click(add);
    // S11: the «Volver a transferencias» link is gone; the X opens the same discard caution.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar creación' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar selección' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await screen.findByRole('heading', { name: 'Transferencias' });
    expect(screen.getByRole('main')).toHaveAttribute('id', 'transferencias');
    expect(h.posts).toHaveLength(0);
  });
  it.each(['inventory', 'pending'])('returns an empty creation to Transfers from %s', async entry => {
    r04cApp(201); render(<App />); await inventory();
    if (entry === 'pending') {
      fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
      await screen.findByRole('heading', { name: 'Transferencias' });
    }
    fireEvent.click(screen.getByRole('button', { name: /Nueva transferencia/ })); chooseBattery();
    await screen.findByRole('button', { name: 'Añadir Real response L' });
    // S11: the «Volver a transferencias» link is gone; the X is the close affordance.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar creación' }));
    await screen.findByRole('heading', { name: 'Transferencias' });
  });
  it.each([false, true])('preserves warehouse list/detail/inventory at mobile=%s without creation reads or POST', async mobile => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const h = r04cApp(201, undefined, 1); render(<App />);
    const catalogReads = () => h.mock.mock.calls.filter(([input]) => {
      const url = new URL(String(input), 'http://localhost');
      return url.pathname === '/api/inventory' && url.searchParams.get('page_size') === '50';
    });
    await screen.findByText('9007199254740993');
    expect(catalogReads()).toHaveLength(0);
    const cta = screen.getByRole('button', { name: /Nueva transferencia|Crear envío/ });
    expect(cta).toBeEnabled();
    expect(catalogReads()).toHaveLength(0);
    expect(screen.queryByLabelText('Tipo de transferencia')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    await screen.findByText('1 transferencia');
    expect(screen.getByRole('button', { name: 'Crear envío' })).toBeEnabled();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'transferencias');
    expect(shellNavigation().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(catalogReads()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalle TR-9007199254740993' }));
    await screen.findByRole('heading', { name: 'TR-9007199254740993' });
    expect(screen.queryByRole('button', { name: 'Crear envío' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actualizar stock de origen' })).toBeEnabled());
    expect(catalogReads()).toHaveLength(1);
    const [input, init] = catalogReads()[0];
    const url = new URL(String(input), 'http://localhost');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      location_id: String(r04cRecord().origin_location_id), page: '1', page_size: '50',
    });
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    const headers = new Headers(init?.headers);
    expect(headers.get('X-Luson-Passive')).toBe('1');
    expect(headers.has('X-CSRF-Token')).toBe(false);
    expect(init?.body).toBeUndefined();
    const products = screen.getByRole('region', { name: 'Productos solicitados' });
    const requestedTable = within(products).getByRole('table', { name: 'Baterías solicitadas' });
    expect(within(requestedTable).getByRole('columnheader', { name: 'Solicitadas' })).toBeInTheDocument();
    expect(within(requestedTable).getByRole('columnheader', { name: 'Disponibles en origen' })).toBeInTheDocument();
    const productRow = within(requestedTable).getByRole('row', { name: /TOYO · Real response/ });
    expect(productRow).toHaveAttribute('data-variant-id', '1');
    const requestedCell = within(productRow).getByRole('cell', { name: '1' });
    expect(requestedCell).toHaveAttribute('data-label', 'Solicitadas');
    expect(requestedCell).toHaveTextContent(/^1$/);
    const availableCell = within(productRow).getByRole('cell', { name: '8 uds.' });
    expect(availableCell).toHaveAttribute('data-label', 'Disponibles en origen');
    expect(availableCell).toHaveTextContent(/^8 uds\.$/);
    expect(screen.queryByLabelText('Tipo de transferencia')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a transferencias' }));
    await screen.findByRole('heading', { name: 'Transferencias' });
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' }));
    await screen.findByText('9007199254740993');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'inventario');
    expect(h.posts).toHaveLength(0);
    expect(catalogReads()).toHaveLength(1);
    expect(h.mock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  });
  it.each(['inventory', 'pending'])('returns confirmed review to Transfers from %s', async entry => {
    const h = r04cApp(201); render(<App />); await inventory();
    if (entry === 'pending') {
      fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
      await screen.findByRole('heading', { name: 'Transferencias' });
    }
    await r04cSend(); await screen.findByRole('heading', { name: 'Solicitud Pending confirmada' });
    transfersContext();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a transferencias' }));
    await screen.findByRole('heading', { name: 'Transferencias' });
    expect(h.posts).toHaveLength(1);
  });
});

describe('R04c guarded success navigation', () => {
  it('does not request a selected A detail under B after actual logout/login, even when the old reply arrives late', async () => {
    const h = r04b2c2App(); const previous = globalThis.fetch; const late = deferred<Response>(); let assigned = 2;
    const records = () => assigned === 2 ? [r04cRecord()] : [{ ...r04cRecord(), id: '9007199254740994', reference: 'TR-9007199254740994',
      creator_location_id: 3, creator_location_name: 'Sucursal B', destination_location_id: 3, destination_location_name: 'Sucursal B' }];
    const fetch = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith('/login')) assigned = 3;
      if (url.startsWith('/api/transfers?')) return Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, status: 'all', total_count: '1', records: records() }), { headers: { 'Content-Type': 'application/json' } }));
      if (url === '/api/transfers/counts') return Promise.resolve(response({ pending_total: '1', action_count: '0' }));
      if (/^\/api\/transfers\/[1-9][0-9]*$/.test(url)) return late.promise;
      return previous(input, init);
    }); vi.stubGlobal('fetch', fetch);
    render(<App />); await inventory(); fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ver detalle TR-9007199254740993' }));
    await waitFor(() => expect(fetch.mock.calls.filter(([url]) => String(url) === '/api/transfers/9007199254740993')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' })); await screen.findByLabelText('Usuario'); await login();
    expect(screen.queryByRole('heading', { name: 'Detalle de solicitud' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    await screen.findByRole('button', { name: 'Ver detalle TR-9007199254740994' });
    await act(async () => { late.resolve(new Response(JSON.stringify(r04cRecord()), { headers: { 'Content-Type': 'application/json' } })); });
    expect(document.body).not.toHaveTextContent('TR-9007199254740993');
    expect(fetch.mock.calls.filter(([url]) => /^\/api\/transfers\/[1-9][0-9]*$/.test(String(url))).map(([url]) => url)).toEqual(['/api/transfers/9007199254740993']); expect(h.posts).toHaveLength(0);
  });
  it.each([1, 2])('uses assigned role %s at narrow viewport independently of the consulted warehouse', async assigned => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const actor = { ...session, identity: { ...identity, account_id: assigned, location: metadata.locations[assigned - 1] } };
    setup(actor, url => url.startsWith('/api/transfers?') ? Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, status: 'all', total_count: '1', records: [r04cRecord()] }), { headers: { 'Content-Type': 'application/json' } })) : undefined);
    render(<App />); if (assigned === 1) await screen.findByText('9007199254740993'); else await inventory();
    if (assigned === 2) { fireEvent.click(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })); await inventory(); }
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' })); await screen.findByText('1 transferencia');
    expect(document.querySelector('.app-shell')?.classList.contains('warehouse')).toBe(assigned === 1);
    expect(document.querySelector('.pending-cards') !== null).toBe(assigned === 1);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'transferencias');
    expect(shellNavigation().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    if (assigned === 1) expect(screen.getByRole('button', { name: 'Crear envío' })).toBeEnabled();
    expect(screen.queryByRole('navigation', { name: 'Navegación móvil' }) !== null).toBe(assigned === 1);
    expect(screen.getByRole('table', { name: 'Transferencias participantes' })).toBeInTheDocument();
  });
  it.each([201, 200])('opens only the validated %s record ID and returns to the unchanged inventory query', async status => {
    const h = r04cApp(status); render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'kept-r04c' } }); await inventory();
    fireEvent.change(screen.getByLabelText('Marca', { exact: true }), { target: { value: 'TOYO' } }); await inventory();
    fireEvent.change(screen.getByLabelText('Polaridad', { exact: true }), { target: { value: 'L' } }); await inventory();
    fireEvent.change(screen.getByLabelText('Filas por página'), { target: { value: '10' } }); await inventory();
    await r04cSend(); await screen.findByRole('heading', { name: 'Solicitud Pending confirmada' });
    expect(h.mock.mock.calls.filter(([url, init]) => String(url).startsWith('/api/transfers/') && url !== '/api/transfers/counts' && init?.method !== 'POST')).toHaveLength(0);
    // S11: the list mounted behind the dialog reads its own counts lane, so the counts read is one
    // on App mount, one on the list's mount, and two refreshes after the POST's invalidation (the
    // badge's and the list's own).
    await waitFor(() => expect(countCalls(h.mock)).toHaveLength(4)); passiveCounts(h.mock);
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalle' }));
    await screen.findByRole('heading', { name: 'TR-9007199254740993' });
    const reads = h.mock.mock.calls.filter(([url]) => /^\/api\/transfers\/[1-9][0-9]*$/.test(String(url)));
    // S11: the mounted list keeps its own counts lane here too, so the detail's counts read lands
    // one later than before (mount, list mount, two post-send refreshes, detail's refresh).
    await waitFor(() => expect(countCalls(h.mock)).toHaveLength(5));
    const counts = countCalls(h.mock);
    expect(counts).toHaveLength(5); passiveCounts(h.mock);
    expect(counts[0][1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect([...new Headers(counts[0][1]?.headers)]).toEqual([]);
    expect(counts[0][1]?.body).toBeUndefined();
    expect(reads).toHaveLength(1); expect(reads[0][0]).toBe('/api/transfers/9007199254740993');
    expect(new Headers(reads[0][1]?.headers).has('X-Luson-Passive')).toBe(false);
    expect(h.posts).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Volver al inventario' })); await inventory();
    expect(screen.getByLabelText('Buscar marca, modelo o nombre')).toHaveValue('kept-r04c');
    expect(screen.getByLabelText('Marca', { exact: true })).toHaveValue('TOYO'); expect(screen.getByLabelText('Polaridad', { exact: true })).toHaveValue('L');
    expect(screen.getByLabelText('Filas por página')).toHaveValue('10');
    expect(screen.getByRole('button', { name: /Almacén.*Solo consulta/ })).toHaveAttribute('aria-pressed', 'true'); expect(h.posts).toHaveLength(1);
  });
  it('blocks sidebar inventory and Pending exit during POST and keeps one POST', async () => {
    const pending = deferred<Response>(); const h = r04cApp(201, pending); render(<App />); await inventory(); await r04cSend();
    await screen.findByText('Enviando solicitud… No cambies la selección mientras se resuelve.');
    expect(screen.getByRole('button', { name: 'Transferencias' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Transferencias' })); fireEvent.click(screen.getByRole('link', { name: 'Inventario' }));
    // S11: composing keeps the list mounted behind the dialog, so what this line pins is that the
    // creation modal —the screen the POST locks— is still the one mounted.
    expect(document.querySelector('.creation-modal')).not.toBeNull();
    pending.resolve(new Response(JSON.stringify(r04cRecord()), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    await screen.findByRole('button', { name: 'Ver detalle' }); expect(h.posts).toHaveLength(1);
  });
  it('keeps one existing EventSource and refreshes both detail and list on transfers/resync', async () => {
    const h = r04cApp(201); render(<App />); await inventory(); fireEvent.click(screen.getByRole('button', { name: 'Transferencias' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ver detalle TR-9007199254740993' })); await screen.findByRole('heading', { name: 'TR-9007199254740993' });
    for (const kind of ['transfers', 'resync']) {
      const listBefore = h.mock.mock.calls.filter(([url]) => String(url).startsWith('/api/transfers?')).length;
      const detailBefore = h.mock.mock.calls.filter(([url]) => url === '/api/transfers/9007199254740993').length;
      const countsBefore = h.mock.mock.calls.filter(([url]) => url === '/api/transfers/counts').length;
      act(() => { AppSource.instances[0].emit(kind); });
      await waitFor(() => expect(h.mock.mock.calls.filter(([url]) => url === '/api/transfers/9007199254740993')).toHaveLength(detailBefore + 1));
      await waitFor(() => expect(h.mock.mock.calls.filter(([url]) => url === '/api/transfers/counts')).toHaveLength(countsBefore + 2));
      expect(h.mock.mock.calls.filter(([url]) => String(url).startsWith('/api/transfers?'))).toHaveLength(listBefore + 1);
    }
    expect(AppSource.instances.filter(s => s.readyState !== 2)).toHaveLength(1); expect(h.posts).toHaveLength(0);
    for (const [url, init] of h.mock.mock.calls.filter(([url]) => String(url).startsWith('/api/transfers')).slice(-4)) {
      if (url === '/api/transfers/counts') {
        expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
        expect([...new Headers(init?.headers)]).toEqual([]);
        expect(init?.body).toBeUndefined();
      } else expect(new Headers(init?.headers).get('X-Luson-Passive')).toBe('1');
    }
  });
});


describe('safe retirement inventory selection', () => {
 it('refreshes operational metadata after branch deletion and falls back from selected branch 4', async () => {
  let retired = false;
  const branch = { id: 4, name: 'Sucursal C' }; const locations = () => retired ? metadata.locations : [...metadata.locations, branch];
  const mock = setup(session, (url, init) => {
   if (url === '/api/inventory/metadata' || url === '/api/admin/branches') return Promise.resolve(response(url === '/api/admin/branches' ? locations() : { ...metadata, locations: locations() }));
   if (url === '/api/admin/accounts') return Promise.resolve(response([{ id: '1', username: 'almacen', display_name: 'Admin', location_id: 1, enabled: true, must_change_password: false }]));
   // The panel reads the configured commissions of the branches it lists.
   if (url === '/api/closings/branches/commissions') return Promise.resolve(response([]));
   // ... and the two balances of each one, one row per live branch and never for the warehouse.
   if (url === '/api/admin/branches/balances') return Promise.resolve(response(locations().filter(item => item.id !== 1).map(item => ({ branch_id: item.id, cash_balance: '0.00', fund_balance: '0.00', frozen: false }))));
   if (url === '/api/admin/branches/4' && init.method === 'DELETE') { retired = true; return Promise.resolve(new Response(null, { status: 204 })); }
   if (url.startsWith('/api/inventory?') && new URL(url, 'http://localhost').searchParams.get('location_id') === '4')
    return Promise.resolve(retired ? response({ error: 'not_found' }, 404) : response(pageJSON().replace('"location":{"id":1,"name":"Almacén"}', '"location":' + JSON.stringify(branch))));
  });
  render(<App />); await inventory(); fireEvent.click(screen.getByRole('button', { name: /Sucursal C.*Solo consulta/ }));
  await waitFor(() => expect(screen.getByRole('button', { name: /Sucursal C.*Solo consulta/ })).toHaveAttribute('aria-pressed', 'true'));
  await inventory(); fireEvent.click(screen.getByRole('button', { name: 'Administración' }));
  await screen.findByRole('button', { name: 'Gestionar almacen' }); fireEvent.click(screen.getByRole('button', { name: 'Sucursales' }));
  const card = screen.getByRole('heading', { name: 'Sucursal C', level: 3 }).closest('article')!;
  fireEvent.click(within(card).getByRole('button', { name: /eliminar sucursal/i }));
  expect(mock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: /confirmar eliminación/i }));
  await waitFor(() => expect(mock.mock.calls.filter(([url]) => url === '/api/inventory/metadata')).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sucursal C', level: 3 })).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('link', { name: 'Inventario' })); await inventory();
  expect(screen.queryByRole('button', { name: /Sucursal C/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Almacén.*Mi ubicación/ })).toHaveAttribute('aria-pressed', 'true');
  expect(new URL(String(stockCalls(mock).at(-1)![0]), 'http://localhost').searchParams.get('location_id')).toBe('1');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument(); expect(mock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
  expect(screen.getByText('Almacén', { selector: '.assigned-location' })).toBeInTheDocument();
 });
});

describe('T6 administration directory', () => {
  const accounts = [{ id: '1', username: 'almacen', display_name: 'Admin', location_id: 1, enabled: true, must_change_password: false },
    { id: '4', username: 'personal.c', display_name: '', location_id: 4, enabled: false, must_change_password: true }];
  const branches = [...metadata.locations, { id: 4, name: 'Sucursal C' }];
  function directorySetup() {
    return setup(session, url => url === '/api/admin/accounts' ? Promise.resolve(response(accounts))
      : url === '/api/admin/branches' ? Promise.resolve(response(branches))
      : url === '/api/closings/branches/commissions' ? Promise.resolve(response([]))
      : url === '/api/admin/branches/balances' ? Promise.resolve(response(branches.filter(item => item.id !== 1).map(item => ({ branch_id: item.id, cash_balance: '0.00', fund_balance: '0.00', frozen: false })))) : undefined);
  }
  it.each(['Administración', 'Mi contraseña'])('renders a matching decorative icon for %s', async name => {
    directorySetup(); render(<App />); await inventory();
    const button = screen.getByRole('button', { name });
    const icon = button.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveAttribute('width', '20');
    expect(icon).toHaveAttribute('height', '20');
    expect(button.querySelector('span')).toHaveTextContent(name);
  });
  it('opens real account/branch lists, permits blank legacy names and protects only account 1', async () => {
    const mock = directorySetup(); render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Administración' }));
    await screen.findByRole('heading', { name: 'Usuarios y sucursales' });
    await screen.findByRole('button', { name: 'Gestionar personal.c' });
    const reads = mock.mock.calls.filter(([url]) => String(url).startsWith('/api/admin/'));
    expect(reads.map(([url]) => url).sort()).toEqual(['/api/admin/accounts', '/api/admin/branches', '/api/admin/branches/balances']);
    for (const [, init] of reads) {
      expect(init?.method).toBe('GET'); expect(init?.credentials).toBe('same-origin');
      expect(new Headers(init?.headers).get('X-Luson-Passive')).toBe('1'); expect(init?.body).toBeUndefined();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Gestionar almacen' }));
    expect(screen.queryByLabelText('Sucursal asignada')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restablecer contraseña' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar gestión' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gestionar personal.c' }));
    expect(screen.getByLabelText('Sucursal asignada')).toHaveValue('4');
    expect(screen.getByRole('button', { name: 'Restablecer contraseña' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'PATCH' || init?.method === 'POST')).toBe(false);
  });
  it('keeps operators out of administration even at a direct hash', async () => {
    window.history.replaceState(null, '', '/#/administracion');
    const mock = setup({ ...session, identity: { ...identity, account_id: 4, location: { id: 4, name: 'Sucursal C' } } }, url =>
      url === '/api/inventory/metadata' ? Promise.resolve(response({ ...metadata, locations: [...metadata.locations, { id: 4, name: 'Sucursal C' }] })) :
      url.startsWith('/api/inventory?') ? Promise.resolve(response(pageJSON().replace('"location":{"id":1,"name":"Almacén"}', '"location":{"id":4,"name":"Sucursal C"}'))) : undefined);
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Administración' })).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([url]) => String(url).startsWith('/api/admin/'))).toBe(false);
  });
});

describe('T6 password lifecycle', () => {
  it.each([1, 20])('gates mandatory-password account %s without operational HTTP or SSE and permits logout', async account => {
    const restricted = { ...session, identity: { ...identity, account_id: account, must_change_password: true,
      location: account === 1 ? identity.location : { id: 4, name: 'Sucursal C' } } };
    const mock = setup(restricted);
    render(<App />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña personal' });
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(mock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/session']);
    expect(AppSource.instances).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    await screen.findByLabelText('Usuario');
    expect(mock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/session', '/api/auth/logout', '/api/auth/session']);
  });
  it.each([1, 2])('offers own-password change for completed account %s without losing consulted inventory', async account => {
    const actor = { ...session, identity: { ...identity, account_id: account, location: metadata.locations[account - 1] } };
    const mock = setup(actor);
    render(<App />); await inventory();
    fireEvent.change(screen.getByLabelText('Buscar marca, modelo o nombre'), { target: { value: 'kept-password-query' } }); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Mi contraseña' }));
    await screen.findByRole('heading', { name: 'Cambiar mi contraseña' });
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
    await inventory();
    expect(screen.getByLabelText('Buscar marca, modelo o nombre')).toHaveValue('kept-password-query');
    expect(AppSource.instances).toHaveLength(1);
  });
});

describe('URL navigation persistence', () => {
  function routedSetup() {
    return setup(session, url => {
      if (url.startsWith('/api/transfers?')) return Promise.resolve(transferResponse({ page: 1, page_size: 25, status: 'all', total_count: '1', records: [r04cRecord()] }));
      if (url === '/api/transfers/9007199254740993') return Promise.resolve(transferResponse(r04cRecord()));
    });
  }
  it('restores the transfer list after a fresh application mount', async () => {
    window.history.replaceState(null, '', '/#/transferencias');
    routedSetup(); render(<App />);
    await screen.findByRole('heading', { name: /Transferencias/ });
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
  });
  it('restores a detail from its URL without submitting a business action', async () => {
    window.history.replaceState(null, '', '/#/transferencias/9007199254740993');
    const mock = routedSetup(); render(<App />);
    await screen.findByRole('region', { name: 'Detalle de transferencia' });
    await waitFor(() => expect(mock.mock.calls.some(([url]) => url === '/api/transfers/9007199254740993')).toBe(true));
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  it('writes navigation to the URL and responds to browser history changes', async () => {
    routedSetup(); render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: /Transferencias/ }));
    expect(window.location.hash).toBe('#/transferencias');
    act(() => { window.history.replaceState(null, '', '/#/inventario'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await inventory();
    expect(screen.queryByRole('region', { name: 'Detalle de transferencia' })).not.toBeInTheDocument();
  });
});


describe('URL navigation boundaries', () => {
  it.each(['#/transferencias/no-es-un-id', '#/transferencias/1/otro', '#/desconocida'])('does not request private detail for malformed route %s', async hash => {
    window.history.replaceState(null, '', '/' + hash);
    const mock = setup(session); render(<App />); await inventory();
    expect(mock.mock.calls.filter(([url]) => String(url).startsWith('/api/transfers/') && url !== '/api/transfers/counts')).toEqual([]);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  it('does not request a routed detail before authentication', async () => {
    window.history.replaceState(null, '', '/#/transferencias/9007199254740993');
    const mock = setup(); render(<App />);
    await screen.findByLabelText('Usuario');
    expect(mock.mock.calls.some(([url]) => String(url).startsWith('/api/transfers'))).toBe(false);
  });
  it('keeps a forbidden detail unavailable instead of restoring private cached data', async () => {
    window.history.replaceState(null, '', '/#/transferencias/9007199254740993');
    const mock = setup(session, url => {
      if (url.startsWith('/api/transfers?')) return Promise.resolve(transferResponse({ page: 1, page_size: 25, status: 'pending', total_count: '0', records: [] }));
      if (url === '/api/transfers/9007199254740993') return Promise.resolve(transferResponse({ error: 'forbidden' }, 403));
    });
    render(<App />);
    await screen.findByRole('region', { name: 'Detalle de transferencia' });
    await waitFor(() => expect(mock.mock.calls.some(([url]) => url === '/api/transfers/9007199254740993')).toBe(true));
    expect(screen.queryByText('Real response')).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});

describe('stock ingress section', () => {
  it('offers Ingresos to the warehouse identity, opens the index and routes Nuevo ingreso to the dedicated view', async () => {
    const mock = setup(session); render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Ingresos' }));
    await screen.findByRole('heading', { name: 'Ingresos al almacén' });
    expect(window.location.hash).toBe('#/ingresos');
    expect(screen.getByText('Luson Ingresos')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    // The index reads the supplier list for its filter and the first history page.
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/suppliers?page=1&page_size=50')).toBe(true);
    await waitFor(() => expect(mock.mock.calls.some(([url]) => String(url) === '/api/stock-entries?page=1&page_size=25')).toBe(true));
    expect(screen.getByRole('region', { name: 'Filtros del historial de ingresos' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Historial de ingresos' })).toBeInTheDocument();
    // The primary action opens the dedicated entry view under the same section.
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo ingreso' }));
    await screen.findByRole('heading', { name: 'Nuevo ingreso de stock' });
    expect(window.location.hash).toBe('#/ingresos/nuevo');
    expect(screen.getByRole('button', { name: 'Ingresos' })).toHaveAttribute('aria-current', 'page');
    // The screen asks who brings the merchandise first: the supplier strip is the
    // only read, and no catalogue is read until a supplier is chosen. The strip is
    // compact because the supplier is a native select, not a list of buttons.
    const supplierStep = screen.getByRole('region', { name: 'Contexto del documento' });
    const supplierSelect = await within(supplierStep).findByLabelText('Proveedor') as HTMLSelectElement;
    const supplierOption = await within(supplierSelect).findByRole('option', { name: /^Proveedor del norte/ }) as HTMLOptionElement;
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/suppliers?page=1&page_size=50')).toBe(true);
    expect(mock.mock.calls.some(([url]) => String(url).includes('/catalog?'))).toBe(false);
    fireEvent.change(supplierSelect, { target: { value: supplierOption.value } });
    fireEvent.click(screen.getByRole('button', { name: /^Baterías/ }));
    // The picker is the catalogue of that supplier, read with the chosen kind, and
    // the whole inventory catalogue is never consulted for it.
    await waitFor(() => expect(mock.mock.calls.some(([url]) => String(url) === '/api/suppliers/3/catalog?kind=battery')).toBe(true));
    expect(mock.mock.calls.some(([url]) => String(url).startsWith('/api/inventory') && String(url).includes('kind=battery'))).toBe(false);
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/stock-entries')).toBe(false);
    // Leaving the entry view returns to the index.
    fireEvent.click(screen.getByRole('button', { name: 'Volver a ingresos' }));
    await screen.findByRole('heading', { name: 'Ingresos al almacén' });
    expect(window.location.hash).toBe('#/ingresos');
  });
  it('hides Ingresos from a branch identity and falls back from typed hashes to inventory', async () => {
    window.history.replaceState(null, '', '/#/ingresos');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Ingresos' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Ingresos al almacén' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/stock-entries')).toBe(false);
  });
  it('never opens the entry view for a branch identity even from its typed hash', async () => {
    window.history.replaceState(null, '', '/#/ingresos/nuevo');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    render(<App />); await inventory();
    expect(screen.queryByRole('heading', { name: 'Nuevo ingreso de stock' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/stock-entries')).toBe(false);
  });
  it('restores a typed #/ingresos hash for the warehouse identity without any write', async () => {
    window.history.replaceState(null, '', '/#/ingresos');
    const mock = setup(session); render(<App />);
    await screen.findByRole('heading', { name: 'Ingresos al almacén' });
    expect(screen.getByRole('button', { name: 'Ingresos' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Inventario' })).not.toHaveAttribute('aria-current');
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/stock-entries')).toBe(false);
  });
  it('restores a typed #/ingresos/nuevo hash for the warehouse identity into the entry view', async () => {
    window.history.replaceState(null, '', '/#/ingresos/nuevo');
    const mock = setup(session); render(<App />);
    await screen.findByRole('heading', { name: 'Nuevo ingreso de stock' });
    expect(screen.getByRole('button', { name: 'Ingresos' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Inventario' })).not.toHaveAttribute('aria-current');
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/stock-entries')).toBe(false);
  });
});

describe('warehouse adjustment section', () => {
  const adjustmentRow = { id: 6, reason: 'Merma o rotura', detail: '', created_at: '2026-11-02T09:12:00Z', kind: 'battery',
    lines: 1, total_difference: 0, reverses_adjustment_id: null, reversed_by: null };
  it('reaches the adjustment history from the shell without reading stock for the capture', async () => {
    const mock = setup(session, url => url.startsWith('/api/stock-adjustments?')
      ? Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, total_adjustments: 1,
        adjustments: [adjustmentRow] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : undefined);
    render(<App />);
    await inventory();
    const navigation = await screen.findByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Ajustes' }));
    expect(window.location.hash).toBe('#/ajustes');
    const history = await screen.findByRole('region', { name: 'Documentos' });
    expect(await within(history).findByText('#6')).toBeInTheDocument();
    expect(mock.mock.calls.some(([url]) => String(url).startsWith('/api/stock-adjustments/catalog?'))).toBe(false);
    passiveCounts(mock);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  // S36 · el ajuste es de cada local: la sucursal corrige su propio stock con el mismo
  // documento, y por esto no se abre ninguna otra sección del Almacén.
  it('opens the adjustments to a branch identity for its own stock and widens nothing else', async () => {
    const emptyHistory = () => Promise.resolve(new Response(JSON.stringify({
      page: 1, page_size: 25, total_adjustments: 0, adjustments: [] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } },
      url => url.startsWith('/api/stock-adjustments?') ? emptyHistory() : undefined);
    render(<App />);
    await inventory();
    const navigation = await screen.findByRole('navigation', { name: 'Navegación principal' });
    // El Almacén conserva sus secciones y la sucursal no las gana por este cambio.
    expect(within(navigation).queryByRole('button', { name: 'Ingresos' })).not.toBeInTheDocument();
    expect(within(navigation).queryByRole('button', { name: 'Catálogo' })).not.toBeInTheDocument();
    expect(within(navigation).queryByRole('button', { name: 'Rendiciones' })).not.toBeInTheDocument();
    fireEvent.click(within(navigation).getByRole('button', { name: 'Ajustes' }));
    expect(window.location.hash).toBe('#/ajustes');
    const history = await screen.findByRole('region', { name: 'Documentos' });
    expect(await within(history).findByText('Todavía no hay ajustes registrados.')).toBeInTheDocument();
    // El acto dice de qué local es: el de la sesión, y no un documento anónimo.
    expect(screen.getByText(/El ajuste mueve el stock vendible de/))
      .toHaveTextContent('El ajuste mueve el stock vendible de Sucursal A.');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('restores a typed #/ajustes hash for a branch identity without any write', async () => {
    window.history.replaceState(null, '', '/#/ajustes');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } },
      url => url.startsWith('/api/stock-adjustments?')
        ? Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, total_adjustments: 0, adjustments: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }))
        : undefined);
    render(<App />);
    await screen.findByRole('region', { name: 'Documentos' });
    expect(screen.getByRole('button', { name: 'Ajustes' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Inventario' })).not.toHaveAttribute('aria-current');
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});

describe('warehouse catalogue section', () => {
  const catalogBranches = [{ id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }];
  const catalogPage = JSON.stringify({
    branches: catalogBranches,
    rows: [{ kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarities: ['L', 'R'],
      cells: ['B5', 'C5'],
      prices: [{ branch_location_id: 2, min_price: '85000.00', suggested_price: '96000.00',
        updated_at: '2026-11-04T10:00:00Z', updated_by_account_id: 1, updated_by_display_name: 'Almacén' }] }],
    page: 1, page_size: 10, total: 1,
  });
  const otherProductsPage = JSON.stringify({
    products: [{ id: 113, name: 'Agua acidulada',
      fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }] }],
    page: 1, page_size: 10, total_products: 1,
  });
  const catalogMock = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/catalog/prices'));

  it('offers Catálogo to the warehouse identity and opens the real section', async () => {
    const mock = setup(session, url => url.startsWith('/api/catalog/prices?')
      ? Promise.resolve(new Response(catalogPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : undefined);
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Catálogo' }));
    await screen.findByRole('heading', { name: 'Catálogo de precios' });
    expect(window.location.hash).toBe('#/catalogo');
    expect(screen.getByText('Luson Catálogo')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(await screen.findByText('CAR NS40ZL')).toBeInTheDocument();
    expect(catalogMock(mock)).toHaveLength(1);
    expect(catalogMock(mock)[0][1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(mock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    expect(screen.getByRole('button', { name: 'Catálogo' })).toHaveAttribute('aria-current', 'page');
  });

  it('hides Catálogo from a branch identity and falls back from a typed hash to inventory', async () => {
    window.history.replaceState(null, '', '/#/catalogo');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Catálogo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Catálogo de precios' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(catalogMock(mock)).toHaveLength(0);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('restores a typed #/catalogo hash for the warehouse identity without any write', async () => {    window.history.replaceState(null, '', '/#/catalogo');
    const mock = setup(session, url => url.startsWith('/api/catalog/prices?')
      ? Promise.resolve(new Response(catalogPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : undefined);
    render(<App />);
    await screen.findByRole('heading', { name: 'Catálogo de precios' });
    expect(screen.getByRole('button', { name: 'Catálogo' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Inventario' })).not.toHaveAttribute('aria-current');
    expect(mock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('contains a failing catalogue section without taking the shell down', async () => {
    const mock = setup(session, url => url.startsWith('/api/catalog/prices?')
      ? Promise.resolve(new Response(catalogPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : undefined);
    render(<App />); await inventory();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A rendering failure inside the section: the shell must survive it.
    const clock = vi.spyOn(Intl, 'DateTimeFormat')
      .mockImplementation((() => { throw new Error('formato no disponible'); }) as never);
    try {
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Navegación principal' }))
        .getByRole('button', { name: 'Catálogo' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(catalogSectionFailureMessage);
      expect(screen.queryByRole('heading', { name: 'Catálogo de precios' })).not.toBeInTheDocument();
      expect(screen.getByRole('navigation', { name: 'Navegación principal' })).toBeInTheDocument();
      expect(catalogMock(mock).length).toBeGreaterThan(0);
      clock.mockRestore();
      // The retry remounts the section, which reads and renders the matrix again.
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar catálogo' }));
      expect(await screen.findByText('CAR NS40ZL')).toBeInTheDocument();
      expect(screen.queryByText(catalogSectionFailureMessage)).not.toBeInTheDocument();
    } finally {
      clock.mockRestore(); errors.mockRestore();
    }
  });

  it('offers both catalogue screens and reaches the battery catalogue from the price screen', async () => {
    const createdBattery = JSON.stringify({ id: 5, brand: 'PRUEBA', model: 'NUEVA', capacity_ah: '45',
      variants: [{ id: 9, polarity: 'L' }], priced_branches: 0 });
    const mock = setup(session, (url, init) => {
      if (url.startsWith('/api/catalog/prices?')) {
        return Promise.resolve(new Response(catalogPage, { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      if (url === '/api/catalog/batteries' && init.method === 'POST') {
        return Promise.resolve(new Response(createdBattery, { status: 201, headers: { 'Content-Type': 'application/json' } }));
      }
      return undefined;
    });
    render(<App />); await inventory();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Navegación principal' }))
      .getByRole('button', { name: 'Catálogo' }));
    await screen.findByRole('heading', { name: 'Catálogo de precios' });
    const screens = screen.getByRole('group', { name: 'Secciones del catálogo' });
    expect(within(screens).getByRole('button', { name: 'Precios' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(screens).getByRole('button', { name: 'Baterías' }));
    await screen.findByRole('heading', { name: 'Baterías del catálogo' });
    expect(window.location.hash).toBe('#/catalogo/baterias');
    expect(screen.queryByRole('heading', { name: 'Catálogo de precios' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nueva batería' })).toBeInTheDocument();
    expect(await screen.findByText('CAR NS40ZL')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Catálogo' })).toHaveAttribute('aria-current', 'page');
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    // The redesigned screen opens the creation drawer from its heading action; the
    // submit inside the drawer sends the complete identity and its polarities.
    fireEvent.click(screen.getByRole('button', { name: 'Nueva batería' }));
    const create = screen.getByRole('dialog', { name: 'Nueva batería' });
    expect(create).toHaveAttribute('aria-modal', 'true');
    fireEvent.change(within(create).getByLabelText('Marca'), { target: { value: 'PRUEBA' } });
    fireEvent.change(within(create).getByLabelText('Modelo'), { target: { value: 'NUEVA' } });
    fireEvent.change(within(create).getByLabelText('Capacidad (Ah)'), { target: { value: '45' } });
    fireEvent.click(within(create).getByRole('checkbox', { name: 'Polaridad L' }));
    fireEvent.click(within(create).getByRole('button', { name: 'Crear batería' }));
    expect(await screen.findByText(/Batería #5 creada con las variantes #9 L\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const writes = mock.mock.calls.filter(([, init]) => init?.method !== undefined && init.method !== 'GET');
    expect(writes).toHaveLength(1);
    const write = writes[0];
    if (write === undefined || write[1] === undefined) throw new Error('la alta no registró su petición');
    expect(write[0]).toBe('/api/catalog/batteries');
    expect(write[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(write[1].body)))
      .toEqual({ brand: 'PRUEBA', model: 'NUEVA', capacity_ah: '45', polarities: ['L'] });

    // Coming back to the price matrix is the section's own hash.
    fireEvent.click(within(screens).getByRole('button', { name: 'Precios' }));
    await screen.findByRole('heading', { name: 'Catálogo de precios' });
    expect(window.location.hash).toBe('#/catalogo');
    expect(mock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('restores a typed #/catalogo/baterias hash for the warehouse identity', async () => {
    window.history.replaceState(null, '', '/#/catalogo/baterias');
    const mock = setup(session, url => url.startsWith('/api/catalog/prices?')
      ? Promise.resolve(new Response(catalogPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : undefined);
    render(<App />);
    await screen.findByRole('heading', { name: 'Baterías del catálogo' });
    expect(screen.getByRole('button', { name: 'Catálogo' })).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText('CAR NS40ZL'), ).toBeInTheDocument();
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('offers the third catalogue screen and reaches the other products catalogue', async () => {
    const mock = setup(session, url => url.startsWith('/api/catalog/other-products?')
      ? Promise.resolve(new Response(otherProductsPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : url.startsWith('/api/catalog/prices?')
        ? Promise.resolve(new Response(catalogPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
        : undefined);
    render(<App />); await inventory();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Navegación principal' }))
      .getByRole('button', { name: 'Catálogo' }));
    await screen.findByRole('heading', { name: 'Catálogo de precios' });
    const screens = screen.getByRole('group', { name: 'Secciones del catálogo' });
    expect(within(screens).getByRole('button', { name: 'Otros productos' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(within(screens).getByRole('button', { name: 'Otros productos' }));
    await screen.findByRole('heading', { name: 'Otros productos del catálogo' });
    expect(window.location.hash).toBe('#/catalogo/otros-productos');
    expect(screen.queryByRole('heading', { name: 'Catálogo de precios' })).not.toBeInTheDocument();
    expect(await screen.findByText('Agua acidulada')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Catálogo' })).toHaveAttribute('aria-current', 'page');
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('hides the battery catalogue and its write affordances from a branch identity', async () => {
    // A typed path below the catalogue is not a screen this branch session can reach.
    window.history.replaceState(null, '', '/#/catalogo/baterias');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Catálogo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Secciones del catálogo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Baterías del catálogo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Crear batería' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Editar|Archivar) / })).not.toBeInTheDocument();
    expect(screen.queryByText(/Nueva batería/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(mock.mock.calls.some(([url]) => String(url).startsWith('/api/catalog/batteries'))).toBe(false);
    expect(mock.mock.calls.some(([url]) => String(url).startsWith('/api/catalog/prices'))).toBe(false);
    expect(mock.mock.calls.some(([, init]) => init?.method && init.method !== 'GET')).toBe(false);
  });
});

describe('branch point of sale and its history', () => {
  const branchSession = { ...session, identity: { ...identity, account_id: 2, username: 'sucursala', location: metadata.locations[1] } };
  const jsonResponse = (body: string) =>
    new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
  const sellablePage = JSON.stringify({ page: 1, page_size: 10, total_variants: 1, items: [
    { variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
      sellable: true, existing: 12, reserved: 0, available: 12,
      suggested_price: '96000.00', min_price: '85000.00' }] });
  const historyPage = JSON.stringify({ page: 1, page_size: 10, total_sales: 1, sales: [
    { id: 1, branch_sequence: 126, warranty_number: '2-000126', payment_method: 'cash',
      customer_name: 'Marta Giménez', total: '96000.00', created_at: '2026-11-04T17:42:00Z', lines: 1,
      units_total: 1, units_with_warranty: 1 }] });
  const salesCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/sales'));
  const branchSetup = () => setup(branchSession, url => url.startsWith('/api/sales/sellable?')
    ? Promise.resolve(jsonResponse(sellablePage))
    : url.startsWith('/api/sales?') ? Promise.resolve(jsonResponse(historyPage)) : undefined);

  it('offers the counter and its history to a branch session and opens both', async () => {
    const mock = branchSetup();
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Punto de venta' }));
    await screen.findByRole('heading', { name: 'Nueva venta' });
    expect(window.location.hash).toBe('#/ventas');
    expect(screen.getByText('Luson Punto de venta')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'CAR NS40ZL' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Punto de venta' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([url]) => String(url).startsWith('/api/sales/sellable?'))).toBe(true);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    fireEvent.click(within(navigation).getByRole('button', { name: 'Historial de ventas' }));
    await screen.findByRole('heading', { name: 'Historial de ventas' });
    expect(window.location.hash).toBe('#/ventas/historial');
    expect(screen.getByText('Luson Historial de ventas')).toBeInTheDocument();
    expect(await screen.findByText('2-000126')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Historial de ventas' })).toHaveAttribute('aria-current', 'page');
    expect(salesCalls(mock).some(([url]) => String(url).startsWith('/api/sales?'))).toBe(true);
  });

  it.each([['#/ventas'], ['#/ventas/historial']])('hides both sections from the warehouse and falls back from %s', async hash => {
    window.history.replaceState(null, '', '/' + hash);
    const mock = setup(session);
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Punto de venta' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Historial de ventas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nueva venta' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Historial de ventas' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(salesCalls(mock)).toHaveLength(0);
  });
});

describe('branch purchases', () => {
  const branchSession = { ...session, identity: { ...identity, account_id: 2, username: 'sucursala', location: metadata.locations[1] } };
  const purchasesResponse = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const branchSetup = () => setup(branchSession, url => {
    if (url === '/api/purchases/models') return Promise.resolve(purchasesResponse({ models: [] }));
    if (url === '/api/purchases/materials') return Promise.resolve(purchasesResponse({ materials: [{ id: 1, name: 'Cobre' }] }));
    if (url === '/api/purchases/last-prices') return Promise.resolve(purchasesResponse({ models: [], materials: [] }));
    if (url === '/api/purchases/received') return Promise.resolve(purchasesResponse({ used: [], scrap: [] }));
    if (url === '/api/warranty-cases/used-stock') return Promise.resolve(purchasesResponse({ stock: [] }));
    // The period roster is its own read of the contract: the pinned anchors and one page of closed
    // settlements, never part of the listing answer (S5, S6).
    if (url.startsWith('/api/metrics/periods?')) return Promise.resolve(purchasesResponse({
      search: '', page: 1, page_size: 12, total: 0,
      pinned: [
        { kind: 'pending', closing_id: null, from: null, to: null, label: 'Pendiente' },
        { kind: 'all', closing_id: null, from: null, to: null, label: 'Todo el historial' },
      ],
      periods: [] }));
    if (url.startsWith('/api/purchases?page=')) return Promise.resolve(purchasesResponse({
      page: 1, page_size: 25, total_purchases: 0, purchases: [],
      // The screen opens on the pending period, so the answer carries that period, the three zeros of
      // a branch that bought nothing and the empty balance they read.
      period: { kind: 'pending', closing_id: null, from: null, to: null, label: 'Pendiente' },
      totals: { money: null, used_units: '0', scrap_kg: '0.000' },
      balance: { used: [], scrap: [] } }));
    return undefined;
  });
  const purchaseCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/purchases'));

  it('offers Compras to a branch session and opens it without any write', async () => {
    const mock = branchSetup();
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Compras' }));
    await screen.findByRole('heading', { name: 'Compras' });
    expect(window.location.hash).toBe('#/compras');
    expect(screen.getByText('Luson Compras')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Compras' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(purchaseCalls(mock).some(([url]) => String(url) === '/api/purchases/received')).toBe(true);
    expect(purchaseCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('hides Compras from the warehouse and falls back from its typed hash', async () => {
    window.history.replaceState(null, '', '/#/compras');
    const mock = setup(session);
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Compras' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Compras' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(purchaseCalls(mock)).toHaveLength(0);
  });
});

describe('branch metrics', () => {
  const branchSession = { ...session, identity: { ...identity, account_id: 2, username: 'sucursala', location: metadata.locations[1] } };
  const metricsAnswer = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const allPeriod = { kind: 'all', closing_id: null, from: null, to: null, label: 'Todo el historial' };
  const closedPeriod = { kind: 'settlement', closing_id: 4, from: '2026-10-20T12:00:00Z',
    to: '2026-11-01T12:00:00Z', label: 'Rendición #4' };
  // The period the screen opens on, and the body it reads when another period is chosen.
  const currentPeriod = { kind: 'current', closing_id: null, from: '2026-11-01T12:00:00Z', to: null,
    label: 'Desde el último corte' };
  const pendingPeriod = { kind: 'pending', closing_id: null, from: null, to: null, label: 'Pendiente' };
  const metricsBody = {
    period: allPeriod, source: 'history',
    sales: { total: '0.00', batteries: '0.00', cash: '0.00', transfer: '0.00',
      cheque: '0.00', commission: '0.00', sales: 0, units: 0 },
    cash: null, fund: null, materials: null, top_models: [], stock: { units: 0 },
    // The drawer of today is published whatever the period is, so even the history states it.
    // A branch the warehouse never configured and that sold nothing: the drawer, the base and the
    // commission it did not earn are all stated, and the absence of a rate is a null (S18-S20).
    today: { since: null, opening: '0.00', sales: '0.00', expenses: '0.00', effective: '0.00',
      expected: '0.00',
      rate: null, sold: '0.00', commission_base: '0.00', commission: '0.00', movements: [] },
    fund_today: { since: null, opening: '0.00', purchases: '0.00', effective: '0.00', balance: '0.00', documents: 0,
      used_units: 0, scrap_milli: 0 } };
  // The screen opens on the window since the last cut (S10): a computed period with no acta, so it
  // states no drawer and says when it will be counted.
  const metricsWindow = { ...metricsBody, period: currentPeriod, source: 'live' };
  const metricsSetup = () => setup(branchSession, url => url.startsWith('/api/metrics/periods?')
    ? Promise.resolve(metricsAnswer({
      search: '', page: 1, page_size: 12, total: 1,
      pinned: [currentPeriod, pendingPeriod, allPeriod], periods: [closedPeriod],
    }))
    : url.includes('period=current')
      ? Promise.resolve(metricsAnswer(metricsWindow))
      : url.startsWith('/api/metrics?') ? Promise.resolve(metricsAnswer(metricsBody)) : undefined);
  const metricsCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/metrics'));

  it('offers Métricas to a branch session and opens it without any write', async () => {
    const mock = metricsSetup();
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Métricas' }));
    await screen.findByRole('heading', { name: 'Métricas de la sucursal' });
    expect(window.location.hash).toBe('#/metricas');
    expect(screen.getByText('Luson Métricas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Métricas' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    // The screen opened on the window since the last cut: it states there is no acta yet, in words.
    const figures = await screen.findByRole('region', { name: 'Lo que dejó el período' });
    expect(await within(figures).findByText('Sin caja')).toBeInTheDocument();
    expect(within(figures).getByText('se cuenta al rendir')).toBeInTheDocument();
    expect(metricsCalls(mock).some(([url]) => String(url) === '/api/metrics?period=current')).toBe(true);
    expect(metricsCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('hides Métricas from the warehouse and falls back from its typed hash', async () => {
    window.history.replaceState(null, '', '/#/metricas');
    const mock = setup(session);
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Métricas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Métricas de la sucursal' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(metricsCalls(mock)).toHaveLength(0);
  });
});

describe('the guarantee section of each side', () => {
  const warrantyTray = () => new Response(JSON.stringify({ cases: [] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } });
  const warrantySetup = (current: unknown = session) => setup(current,
    url => url === '/api/warranty-cases/counts'
      ? Promise.resolve(transferResponse({ action_count: '0' }))
      : url.startsWith('/api/warranty-cases') ? Promise.resolve(warrantyTray()) : undefined);
  // The notification count is not a screen read: the desk's four questions and the tray are.
  const warrantyCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/warranty-cases')
      && String(url) !== '/api/warranty-cases/counts');
  const branchSession = { ...session, identity: { ...identity, account_id: 20, username: 'sucursala',
    location: metadata.locations[1] } };

  it('offers the factory desk to the warehouse identity and opens it without any write', async () => {
    const mock = warrantySetup();
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Garantías' }));
    await screen.findByRole('heading', { name: 'Mesa de fábrica' });
    expect(window.location.hash).toBe('#/garantias');
    expect(screen.getByText('Luson Garantías')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Garantías' })).toHaveAttribute('aria-current', 'page');
    // The desk asks the four questions of its own contract and never opens a case of its own.
    const desk = await screen.findByRole('group', { name: 'Figuras de la mesa por etapa' });
    expect(within(desk).getAllByRole('button')).toHaveLength(4);
    expect(warrantyCalls(mock).map(([url]) => String(url)).sort()).toEqual([
      '/api/warranty-cases?phase=at_factory', '/api/warranty-cases?phase=at_warehouse',
      '/api/warranty-cases?phase=in_transit', '/api/warranty-cases?phase=resolved',
    ]);
    expect(warrantyCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
    expect(screen.queryByRole('heading', { name: 'Casos de garantía' })).not.toBeInTheDocument();
  });

  it('restores the desk from a typed #/garantias hash after a reload', async () => {
    window.history.replaceState(null, '', '/#/garantias');
    const mock = warrantySetup();
    render(<App />);
    await screen.findByRole('heading', { name: 'Mesa de fábrica' });
    expect(screen.getByRole('button', { name: 'Garantías' })).toHaveAttribute('aria-current', 'page');
    expect(warrantyCalls(mock)).toHaveLength(4);
    expect(warrantyCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('keeps the branch tray for the branch identity, with no desk in it (S19)', async () => {
    const mock = warrantySetup(branchSession);
    render(<App />); await inventory();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Navegación principal' }))
      .getByRole('button', { name: 'Garantías' }));
    await screen.findByRole('heading', { name: 'Casos de garantía' });
    // The branch reads its own tray and never the desk's four questions.
    expect(screen.queryByRole('group', { name: 'Figuras de la mesa por etapa' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Mesa de fábrica' })).not.toBeInTheDocument();
    expect(warrantyCalls(mock).map(([url]) => String(url))).toEqual(['/api/warranty-cases']);
  });

  // The Almacén holds the used batteries of the whole installation (S24): its own screen, inside the
  // guarantee section, and never a screen the branch side can open.
  const usedStockRow = { location_id: 1, model: 'NS60ZL', purchased: '0', factory_returns: '2',
    loans_returned: '0', delivered: '3', loans_given: '0', available: '5' };
  const stockSetup = (current: unknown = session) => setup(current, url => {
    if (url === '/api/warranty-cases/counts') return Promise.resolve(transferResponse({ action_count: '0' }));
    if (url === '/api/warranty-cases/used-stock') return Promise.resolve(response({ stock: [usedStockRow] }));
    if (url.startsWith('/api/warranty-cases')) return Promise.resolve(warrantyTray());
    return undefined;
  });

  it('opens the stock of used batteries from the guarantee section and restores it from its hash', async () => {
    const mock = stockSetup();
    render(<App />); await inventory();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Navegación principal' }))
      .getByRole('button', { name: 'Garantías' }));
    const tabs = await screen.findByRole('group', { name: 'Pantallas de garantías del Almacén' });
    fireEvent.click(within(tabs).getByRole('button', { name: 'Stock de usadas' }));
    await screen.findByRole('heading', { name: 'Stock de usadas' });
    expect(window.location.hash).toBe('#/garantias/usadas');
    expect(screen.getByText('Luson Garantías')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Garantías' })).toHaveAttribute('aria-current', 'page');
    // The stock is one read of the contract, and it is never a write.
    const reads = mock.mock.calls.filter(([url]) => String(url) === '/api/warranty-cases/used-stock');
    expect(reads).toHaveLength(1);
    expect(reads.every(([, init]) => init?.method !== 'POST')).toBe(true);
  });

  it('never opens the warehouse stock for a branch identity, even from a typed hash', async () => {
    window.history.replaceState(null, '', '/#/garantias/usadas');
    const mock = stockSetup(branchSession);
    render(<App />);
    await screen.findByRole('heading', { name: 'Casos de garantía' });
    expect(screen.queryByRole('heading', { name: 'Stock de usadas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Pantallas de garantías del Almacén' })).not.toBeInTheDocument();
    expect(mock.mock.calls.some(([url]) => String(url) === '/api/warranty-cases/used-stock')).toBe(false);
  });
});

describe('warehouse settlement workspace', () => {
  const branchSession = { ...session, identity: { ...identity, account_id: 2, username: 'sucursala', location: metadata.locations[1] } };
  const closingCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/closings'));
  const settlementSetup = () => setup(session, url => url.startsWith('/api/closings/board?')
    ? Promise.resolve(new Response(JSON.stringify({
      page: Number(new URL(url, 'http://localhost').searchParams.get('page') ?? '1'),
      page_size: Number(new URL(url, 'http://localhost').searchParams.get('page_size') ?? '25'),
      total_closings: 0, closings: [] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }))
    : undefined);

  it('offers Rendiciones to the warehouse identity and opens the workspace without any write', async () => {
    const mock = settlementSetup();
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Rendiciones' }));
    await screen.findByRole('heading', { name: 'Bandeja de rendiciones' });
    expect(window.location.hash).toBe('#/rendiciones');
    expect(screen.getByText('Luson Rendiciones')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rendiciones' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    // The branches are the ones of this session, and the warehouse itself is never one of them.
    const select = screen.getByLabelText('Nueva rendición por sucursal');
    const options = within(select).getAllByRole('option').map(option => option.textContent);
    expect(options).toEqual(['Elegí la sucursal que vas a rendir', 'Sucursal A', 'Sucursal B']);
    expect(screen.getByRole('button', { name: 'Abrir rendición' })).toBeDisabled();
    expect(await screen.findByText('No hay rendiciones registradas todavía.')).toBeInTheDocument();
    expect(closingCalls(mock).some(([url]) => String(url) === '/api/closings/board?page=1&page_size=25')).toBe(true);
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('restores the workspace from a typed #/rendiciones hash after a reload, without any write', async () => {
    window.history.replaceState(null, '', '/#/rendiciones');
    const mock = settlementSetup();
    render(<App />);
    await screen.findByRole('heading', { name: 'Bandeja de rendiciones' });
    expect(window.location.hash).toBe('#/rendiciones');
    expect(screen.getByText('Luson Rendiciones')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rendiciones' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    const select = screen.getByLabelText('Nueva rendición por sucursal');
    // The workspace reaches its branches from the session metadata, like every other screen.
    expect(await within(select).findByRole('option', { name: 'Sucursal A' })).toBeInTheDocument();
    expect(closingCalls(mock).some(([url]) => String(url) === '/api/closings/board?page=1&page_size=25')).toBe(true);
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('falls back to the inventory when the warehouse types the branch decision hash', async () => {
    window.history.replaceState(null, '', '/#/rendicion');
    const mock = setup(session, url => url.startsWith('/api/closings') ? Promise.reject(new Error('unexpected read')) : undefined);
    render(<App />); await inventory();
    expect(screen.queryByRole('region', { name: 'Tu decisión' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Bandeja de rendiciones' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Rendición de cuentas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rendición de cuentas' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(closingCalls(mock)).toHaveLength(0);
  });

  it('does not carry the open workspace into the next identity', async () => {
    window.history.replaceState(null, '', '/#/rendiciones');
    let current: typeof session | typeof anonymous = session;
    const mock = setup(session, url => {
      if (url === '/api/auth/validate') return Promise.resolve(response(current));
      if (url.startsWith('/api/closings?')) return Promise.resolve(new Response(JSON.stringify({ page: 1, page_size: 25, total_closings: 0, closings: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }));
      return undefined;
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'Bandeja de rendiciones' });
    await waitFor(() => expect(AppSource.instances).toHaveLength(1));
    current = branchSession;
    await act(async () => { AppSource.instances[0].emit('error'); });
    await inventory();
    expect(window.location.hash).toBe('#/inventario');
    expect(screen.queryByRole('heading', { name: 'Bandeja de rendiciones' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Nueva rendición por sucursal')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('hides Rendiciones from a branch identity and keeps the inventory', async () => {
    const mock = setup(branchSession, url => url.startsWith('/api/closings') ? Promise.reject(new Error('unexpected read')) : undefined);
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Rendiciones' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Bandeja de rendiciones' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(closingCalls(mock)).toHaveLength(0);
  });

  it('returns to the inventory from the workspace without losing the shell', async () => {
    const mock = settlementSetup();
    render(<App />); await inventory();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Navegación principal' }))
      .getByRole('button', { name: 'Rendiciones' }));
    await screen.findByRole('heading', { name: 'Bandeja de rendiciones' });
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' }));
    await inventory();
    expect(window.location.hash).toBe('#/inventario');
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('heading', { name: 'Bandeja de rendiciones' })).not.toBeInTheDocument();
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});

describe('branch settlement decision', () => {
  const branchSession = { ...session, identity: { ...identity, account_id: 2, username: 'sucursala', location: metadata.locations[1] } };
  const countLine = (variant_id: number, expected: number, counted: number, extra: Record<string, unknown> = {}) => ({
    variant_id, catalog_entry_id: variant_id, brand: 'Bosch', model: 'S4', capacity_ah: '45',
    polarity: 'L', expected_quantity: expected, counted_quantity: counted,
    held_in_case_quantity: 0, ...extra });
  const settlement = {
    id: 1, branch_location_id: 2, branch_name: 'Sucursal A', status: 'proposed',
    period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z', closed_at: null,
    commission_rate_percent: '4.50', opening_cash: '800.00', cash_sales: '6430.00',
    cash_expenses: '215.00', cash_effective: '-215.00', expected_cash: '7015.00',
    counted_cash: '6980.00',
    cash_difference: '-35.00', contributed_cash: '0.00', closing_cash: '900.00',
    taken_cash: '6080.00', sales_total: '32480.00', commission_amount: '1461.60',
    transfer_total: '1180.00', cheque_total: '2760.00', observation: '',
    opened_by_account_id: 1,
    count_lines: [countLine(1, 12, 12), countLine(2, 9, 8, { model: 'Power', capacity_ah: '110' }),
      countLine(3, 14, 13, { model: 'Blue', capacity_ah: '60' })],
    rounds: [{ id: 1, round: 1, offer: {
      period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z', sales_total: '32480.00',
      commission_rate_percent: '4.50', commission_amount: '1461.60', cash_sales: '6430.00',
      cash_expenses: '215.00', transfer_total: '1180.00', cheque_total: '2760.00',
      counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00', observation: '',
      count_lines: [{ variant_id: 1, expected_quantity: 12, counted_quantity: 12 },
        { variant_id: 2, expected_quantity: 9, counted_quantity: 8 },
        { variant_id: 3, expected_quantity: 14, counted_quantity: 13 }] },
      proposed_by_account_id: 1, proposed_at: '2026-09-12T14:58:00Z', decision: '',
      decision_reason: '', decided_by_account_id: null, decided_at: null }],
    expenses: [],
    corrections: [],
  };
  const settlementJSON = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const branchHistoryPage = () => ({
    page: 1, page_size: 25, total_closings: 1,
    status_counts: { open: 0, proposed: 1, rejected: 0, closed: 0, correction_pending: 0 },
    closings: [{ id: settlement.id, branch_location_id: settlement.branch_location_id,
      branch_name: settlement.branch_name, status: settlement.status,
      period_start: settlement.period_start, cut_at: settlement.cut_at,
      closed_at: settlement.closed_at, pending_correction: false }],
  });
  const branchSetup = () => setup(branchSession, url => {
    if (url.startsWith('/api/closings/branch-history?')) {
      return Promise.resolve(settlementJSON(branchHistoryPage()));
    }
    if (url === '/api/closings/1') return Promise.resolve(settlementJSON(settlement));
    return undefined;
  });
  const closingCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/closings'));

  it('offers the branch its own settlement and opens the decision without any write', async () => {
    const mock = branchSetup();
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Rendición de cuentas' }));
    expect(await screen.findByRole('heading', { name: 'Bandeja de Sucursal A' })).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Rendición de cuentas · Sucursal A' });
    expect(window.location.hash).toBe('#/rendicion');
    expect(screen.getByText('Luson Rendición de cuentas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rendición de cuentas' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abrir rendición #1' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByRole('region', { name: 'Tu decisión' }))
      .getByRole('button', { name: 'Aceptar y cerrar la rendición' })).toBeEnabled();
    // The branch reads only its own tray history: the branch of the session, never a chosen one.
    expect(closingCalls(mock).some(([url]) =>
      String(url) === '/api/closings/branch-history?branch_location_id=2&page=1&page_size=25')).toBe(true);
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('restores the decision from a typed #/rendicion hash after a reload, without any write', async () => {
    window.history.replaceState(null, '', '/#/rendicion');
    const mock = branchSetup();
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Bandeja de Sucursal A' })).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Rendición de cuentas · Sucursal A' });
    expect(window.location.hash).toBe('#/rendicion');
    expect(screen.getByText('Luson Rendición de cuentas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rendición de cuentas' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Abrir rendición #1' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(await screen.findByRole('region', { name: 'Tu decisión' }))
      .getByRole('button', { name: 'Aceptar y cerrar la rendición' })).toBeEnabled();
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('falls back to the inventory when a branch types the warehouse workspace hash', async () => {
    window.history.replaceState(null, '', '/#/rendiciones');
    const mock = setup(branchSession, url => url.startsWith('/api/closings') ? Promise.reject(new Error('unexpected read')) : undefined);
    render(<App />); await inventory();
    expect(screen.queryByRole('heading', { name: 'Rendición de cuentas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Sucursal a rendir' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rendiciones' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(closingCalls(mock)).toHaveLength(0);
  });

  it('does not carry the open decision into the next identity', async () => {
    window.history.replaceState(null, '', '/#/rendicion');
    let current: typeof session | typeof anonymous = branchSession;
    const mock = setup(branchSession, url => {
      if (url === '/api/auth/validate') return Promise.resolve(response(current));
      if (url.startsWith('/api/closings/branch-history?')) {
        return Promise.resolve(settlementJSON(branchHistoryPage()));
      }
      if (url === '/api/closings/1') return Promise.resolve(settlementJSON(settlement));
      return undefined;
    });
    render(<App />);
    await screen.findByRole('heading', { name: 'Bandeja de Sucursal A' });
    await screen.findByRole('heading', { name: 'Rendición de cuentas · Sucursal A' });
    await waitFor(() => expect(AppSource.instances).toHaveLength(1));
    current = session;
    await act(async () => { AppSource.instances[0].emit('error'); });
    await inventory();
    expect(window.location.hash).toBe('#/inventario');
    expect(screen.queryByRole('heading', { name: 'Bandeja de Sucursal A' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Rendición de cuentas · Sucursal A' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Tu decisión' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('returns to the inventory from the decision and keeps the shell', async () => {
    const mock = branchSetup();
    render(<App />); await inventory();
    fireEvent.click(screen.getByRole('button', { name: 'Rendición de cuentas' }));
    expect(await screen.findByRole('heading', { name: 'Bandeja de Sucursal A' })).toBeInTheDocument();
    await screen.findByRole('heading', { name: 'Rendición de cuentas · Sucursal A' });
    fireEvent.click(screen.getByRole('link', { name: 'Inventario' }));
    await inventory();
    expect(window.location.hash).toBe('#/inventario');
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('heading', { name: 'Bandeja de Sucursal A' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Rendición de cuentas · Sucursal A' })).not.toBeInTheDocument();
    expect(closingCalls(mock).some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('keeps the branch decision out of the warehouse shell', async () => {
    const mock = setup(session);
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Rendición de cuentas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Tu decisión' })).not.toBeInTheDocument();
    expect(closingCalls(mock)).toHaveLength(0);
  });
});

describe('narrow period picker dialog (T8)', () => {
  it('keeps the dialog named, its close glyph decorative and its result announced', async () => {
    const loader = vi.fn(async (search: string) => (search === ''
      ? { total: 1, options: [{ token: '4', label: 'Rendición #4',
        description: '1 nov 2026 → 12 nov 2026', tag: 'Cerrada' }] }
      : { total: 0, options: [] }));
    render(<PeriodPicker id="test-period" value="live"
      anchors={[{ token: 'live', label: 'En curso', description: 'En vivo', tag: 'Actual' }]}
      loadPage={loader} onChange={() => {}} />);
    const trigger = screen.getByRole('button', { name: /Período/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Elegir período' });
    expect(dialog).toHaveClass('ui-modal', 'ui-period-modal');
    const titleId = dialog.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)).toHaveTextContent('Elegir período');
    expect(dialog.querySelector('.ui-period-body')).not.toBeNull();
    expect(dialog.querySelector('.ui-modal-actions')).not.toBeNull();
    const close = within(dialog).getByRole('button', { name: 'Cerrar' });
    expect(close.querySelector('[aria-hidden="true"]')?.textContent).toBe('×');
    await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent('Mostrando 1–1 de 1'));
    fireEvent.change(within(dialog).getByLabelText('Buscar período'), { target: { value: 'zzz' } });
    await waitFor(() => expect(within(dialog).getByRole('status'))
      .toHaveTextContent('Sin coincidencias para «zzz»'), { timeout: 1500 });
  });
});

describe('T10 warranty section notification', () => {
  const warrantyCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => url === '/api/warranty-cases/counts');
  const warrantyBadge = () => screen.getByRole('button', { name: 'Garantías' }).querySelector('.transfer-action-badge') as HTMLElement;
  const warrantyStatus = (mobile = false) =>
    document.getElementById(mobile ? 'mobile-warranty-count' : 'desktop-warranty-count');
  it('counts the cases waiting for this side and refreshes on the warranty invalidation', async () => {
    let reads = 0;
    const mock = setup(session, url => url === '/api/warranty-cases/counts'
      ? Promise.resolve(transferResponse({ action_count: ++reads === 1 ? '0' : '2' })) : undefined);
    render(<App />); await inventory();
    await waitFor(() => expect(warrantyBadge()).toHaveTextContent(/^0$/));
    // The zero is exact and stated as zero, never a missing value.
    expect(warrantyBadge()).toHaveClass('zero');
    expect(screen.getByRole('button', { name: 'Garantías' }))
      .toHaveAttribute('aria-describedby', 'desktop-warranty-count');
    expect(warrantyStatus()).toHaveTextContent('Casos de garantía que esperan tu acción: 0');
    act(() => AppSource.instances[0].emit('warranty'));
    await waitFor(() => expect(warrantyBadge()).toHaveTextContent(/^2$/));
    expect(warrantyBadge()).not.toHaveClass('zero');
    expect(warrantyStatus()).toHaveTextContent('Casos de garantía que esperan tu acción: 2');
    expect(warrantyCalls(mock)).toHaveLength(2);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
  it('keeps the section usable with an honest unknown count', async () => {
    setup(session, url => url === '/api/warranty-cases/counts'
      ? Promise.resolve(transferResponse({ error: 'service_unavailable' }, 503)) : undefined);
    render(<App />); await inventory();
    await waitFor(() => expect(warrantyBadge()).toHaveTextContent('—'));
    expect(warrantyBadge()).toHaveClass('unknown');
    expect(warrantyStatus()).toHaveTextContent('Contador de casos de garantía no disponible.');
    expect(screen.getByRole('button', { name: 'Garantías' })).toBeEnabled();
  });
  it.each([false, true])('distinguishes a count still being read from an exact zero (mobile=%s)', async mobile => {
    vi.stubGlobal('matchMedia', () => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const held = deferred<Response>();
    setup(session, url => url === '/api/warranty-cases/counts' ? held.promise : undefined);
    render(<App />);
    await screen.findByRole('navigation', { name: mobile ? 'Navegación móvil' : 'Navegación principal' });
    await waitFor(() => expect(warrantyStatus(mobile)).toHaveTextContent('Consultando casos de garantía…'));
    expect(warrantyBadge()).not.toHaveTextContent('0');
    await act(async () => held.resolve(transferResponse({ action_count: '0' })));
    await waitFor(() => expect(warrantyStatus(mobile)).toHaveTextContent('Casos de garantía que esperan tu acción: 0'));
    expect(warrantyBadge()).toHaveTextContent(/^0$/);
  });
});

describe('T6 low stock notification beside Inventario', () => {
  const lowStockCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => url === '/api/inventory/low-stock/counts');
  // The entry of the inventory is the one link of the sidebar, and its badge is the one the panel
  // states beside it: the same class, the same zero and the same unknown as its two neighbours.
  const inventoryEntry = () => screen.getByRole('link', { name: 'Inventario' });
  const lowStockBadge = () => inventoryEntry().querySelector('.transfer-action-badge') as HTMLElement;
  const lowStockStatus = (mobile = false) =>
    document.getElementById(mobile ? 'mobile-inventory-count' : 'desktop-inventory-count');
  // The listing itself, in the shape the shell states it on each side: the table of the desktop and
  // the cards of the narrow layout are the same read.
  async function listed() {
    await within(await screen.findByRole('region', { name: 'Resultados de inventario' })).findByText('9007199254740993');
  }
  it.each([false, true])('renders the count the contract answers and refreshes on the inventory invalidation (mobile=%s)', async mobile => {
    vi.stubGlobal('matchMedia', () => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    let reads = 0;
    const mock = setup(session, url => url === '/api/inventory/low-stock/counts'
      ? Promise.resolve(++reads === 1 ? lowStockResponse() : lowStockResponse('2', '0', '2')) : undefined);
    render(<App />); await listed();
    await waitFor(() => expect(lowStockBadge()).toHaveTextContent(/^0$/));
    // The zero is exact and stated as zero, in the quiet styling the neighbours use for it.
    expect(lowStockBadge()).toHaveClass('zero');
    expect(inventoryEntry()).toHaveAttribute('aria-describedby', mobile ? 'mobile-inventory-count' : 'desktop-inventory-count');
    expect(lowStockStatus(mobile)).toHaveTextContent('Variantes con stock bajo (físico) en tu ubicación: 0');
    // The panel refreshes with the very invalidation the stock screens already follow (S7, S10).
    act(() => AppSource.instances.at(-1)!.emit('inventory'));
    await waitFor(() => expect(lowStockBadge()).toHaveTextContent(/^2$/));
    expect(lowStockBadge()).not.toHaveClass('zero');
    expect(lowStockStatus(mobile)).toHaveTextContent('Variantes con stock bajo (físico) en tu ubicación: 2');
    expect(lowStockCalls(mock)).toHaveLength(2);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    for (const [, init] of lowStockCalls(mock)) {
      expect(init?.method).toBe('GET'); expect(init?.body).toBeUndefined();
      expect(init?.credentials).toBe('same-origin'); expect(init?.cache).toBe('no-store');
      // A background read never slides the session, exactly like the count of the guarantee section.
      expect(new Headers(init?.headers).get('X-Luson-Passive')).toBe('1');
    }
  });
  it.each(['503', 'malformed', 'network'])('states the unknown count of its neighbours instead of inventing a number: %s', async kind => {
    setup(session, url => url === '/api/inventory/low-stock/counts'
      ? kind === 'network' ? Promise.reject(new Error('offline'))
        : Promise.resolve(kind === 'malformed' ? transferResponse({ battery_count: '1', other_count: '0', total_count: '01' })
          : transferResponse({ error: 'service_unavailable' }, 503)) : undefined);
    render(<App />); await listed();
    await waitFor(() => expect(lowStockBadge()).toHaveTextContent('—'));
    expect(lowStockBadge()).toHaveClass('unknown');
    expect(lowStockBadge()).not.toHaveTextContent(/[0-9]/);
    expect(lowStockStatus()).toHaveTextContent('Contador de stock bajo no disponible.');
    // The entry itself stays exactly the one it was: the panel never blocks on a count it lacks.
    expect(inventoryEntry()).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(inventoryEntry()); await listed();
    expect(lowStockBadge()).toHaveTextContent('—');
  });
  it.each([1, 2])('counts the assigned location %s and never the one the inventory screen consults', async assigned => {
    const actor = { ...session, identity: { ...identity, account_id: assigned, location: metadata.locations[assigned - 1] } };
    const mock = setup(actor, url => url === '/api/inventory/low-stock/counts'
      ? Promise.resolve(lowStockResponse('1', '3', '4')) : undefined);
    render(<App />); await listed();
    await waitFor(() => expect(lowStockBadge()).toHaveTextContent(/^4$/));
    // The one request names no location at all: the contract answers the session's own and offers no
    // way to ask for another, so nothing here may depend on the tab the screen is consulting (S8).
    expect(lowStockCalls(mock)).toHaveLength(1);
    expect(String(lowStockCalls(mock)[0][0])).toBe('/api/inventory/low-stock/counts');
    expect(lowStockStatus()).toHaveTextContent('Variantes con stock bajo (físico) en tu ubicación: 4');
    fireEvent.click(screen.getByRole('button', { name: new RegExp(metadata.locations[2].name) }));
    await inventory();
    expect(new URL(String(stockCalls(mock).at(-1)![0]), 'http://localhost').searchParams.get('location_id'))
      .toBe('3');
    expect(lowStockCalls(mock)).toHaveLength(1);
    expect(lowStockBadge()).toHaveTextContent(/^4$/);
    expect(lowStockStatus()).toHaveTextContent('Variantes con stock bajo (físico) en tu ubicación: 4');
  });
});

describe('the consolidated metrics of every branch', () => {
  const branchSession = { ...session, identity: { ...identity, account_id: 2, username: 'sucursala',
    location: metadata.locations[1] } };
  const jsonAnswer = (body: unknown) => new Response(JSON.stringify(body),
    { status: 200, headers: { 'Content-Type': 'application/json' } });
  // One period of one branch, as the branch's own read publishes it: the administrator's row carries that
  // very answer, so the consolidated screen adds no arithmetic of its own (S4, S10).
  const closedPeriod = { kind: 'settlement', closing_id: 4, from: '2026-10-20T12:00:00Z',
    to: '2026-11-01T12:00:00Z', label: 'Rendición #4' };
  const allPeriod = { kind: 'all', closing_id: null, from: null, to: null, label: 'Todo el historial' };
  const row = {
    branch_location_id: 2, branch_name: 'Sucursal A', state: 'metrics', closing_id: 4,
    metrics: {
      period: closedPeriod, source: 'settlement',
      sales: { total: '1000.00', batteries: '800.00', cash: '1000.00',
        transfer: '0.00', cheque: '0.00', commission: '36.00', sales: 2, units: 3 },
      cash: { opening: '0.00', sales: '1000.00', expenses: '0.00', expected: '1000.00',
        counted: '900.00', difference: '-100.00' },
      // No non-closing fund movements in this fixture: expected still equals opening − purchases (500 −
      // 200 = 300). Under S9 the server publishes the expectation including those movements.
      fund: { opening: '500.00', purchases: '200.00', expected: '300.00', counted: null,
        difference: null, replacement: '300.00' },
      materials: { used_units: 3, used_delivered_units: 3, scrap_milli: 1500,
        scrap_delivered_milli: 1500, materials: [{ material_id: 1, material: 'Cobre',
          bought_milli: 1500, delivered_milli: 1500 }] },
      top_models: [], stock: { units: 12 },
      today: { since: '2026-11-01T12:00:00Z', opening: '0.00', sales: '1000.00', expenses: '0.00',
        effective: '0.00', expected: '1000.00', rate: '4.50', sold: '1000.00',
        commission_base: '800.00', commission: '36.00', movements: [] },
      fund_today: { since: '2026-11-01T12:00:00Z', opening: '0.00', purchases: '200.00',
        effective: '-200.00', balance: '-200.00', documents: 1, used_units: 3, scrap_milli: 1500 },
    },
  };
  const idle = { branch_location_id: 3, branch_name: 'Sucursal B', state: 'no_closing',
    closing_id: null, metrics: null };
  const consolidatedSetup = (current: unknown = session) => setup(current, url =>
    url === '/api/closings/branches/metrics'
      ? Promise.resolve(jsonAnswer([row, idle])) : undefined);
  const consolidatedCalls = (mock: ReturnType<typeof setup>) => mock.mock.calls
    .filter(([url]) => String(url).startsWith('/api/closings/branches/metrics'));

  it('offers the consolidated metrics to the warehouse identity and opens them without any write', async () => {
    const mock = consolidatedSetup();
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Métricas de sucursales' }));
    await screen.findByRole('heading', { level: 1, name: 'Métricas de sucursales' });
    expect(window.location.hash).toBe('#/metricas-sucursales');
    expect(screen.getByText('Luson Métricas de sucursales')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Métricas de sucursales' }))
      .toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'metricas-sucursales');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    // Every branch of the installation is read at once, and nothing is written (S1, S10).
    expect(await screen.findByRole('article', { name: 'Sucursal A' })).toBeInTheDocument();
    expect(consolidatedCalls(mock)).toHaveLength(1);
    expect(consolidatedCalls(mock).some(([, init]) => init?.method !== 'GET')).toBe(false);
    expect(consolidatedCalls(mock).some(([, init]) => init?.body !== undefined)).toBe(false);
  });

  it('restores the consolidated screen from a typed hash after a reload', async () => {
    window.history.replaceState(null, '', '/#/metricas-sucursales');
    const mock = consolidatedSetup();
    render(<App />);
    // A reload lands back on the consolidated screen: the inventory is never drawn under it.
    expect(await screen.findByRole('article', { name: 'Sucursal A' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Métricas de sucursales' }))
      .toHaveAttribute('aria-current', 'page');
    expect(consolidatedCalls(mock).every(([, init]) => init?.method === 'GET')).toBe(true);
  });

  it('hides the consolidated metrics from a branch identity and falls back from its typed hash', async () => {
    window.history.replaceState(null, '', '/#/metricas-sucursales');
    const mock = setup(branchSession);
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Métricas de sucursales' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Métricas de sucursales' })).not.toBeInTheDocument();
    // The hash of another identity's screen falls back to the inventory, like every other forbidden one.
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(consolidatedCalls(mock)).toHaveLength(0);
  });
});

// S1, S5, S10 · la auditoría de despachos es del Almacén y de nadie más: una sucursal no la ve en la barra
// lateral, no la alcanza con un hash escrito y no puede pedir su lectura ni una vez.
describe('warehouse dispatch audit section', () => {
  const auditAnswer = (url: string) => {
    const params = new URL(url, 'http://localhost').searchParams;
    return transferResponse({ page: Number(params.get('page') ?? '1'),
      page_size: Number(params.get('page_size') ?? '25'), status: params.get('status') ?? 'all',
      total_count: '1', records: [{ id: '431', reference: 'TR-431', kind: 'request_stock',
        status: 'received', origin_location_id: 1, origin_location_name: 'Almacén',
        destination_location_id: 2, destination_location_name: 'Sucursal A',
        created_at: '2026-12-07T12:52:00Z', dispatched_at: '2026-12-07T14:14:00Z',
        line_count: '3', units: '18' }] });
  };
  const auditCalls = (mock: ReturnType<typeof setup>) =>
    mock.mock.calls.filter(([url]) => String(url).startsWith('/api/warehouse/transfers'));

  it('offers the audit to the warehouse and opens the real section, reading it once with a GET', async () => {
    const mock = setup(session, url => url.startsWith('/api/warehouse/transfers')
      ? Promise.resolve(auditAnswer(url)) : undefined);
    render(<App />);
    await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Auditoría de despachos' }));
    await screen.findByRole('heading', { name: 'Auditoría de despachos' });
    expect(window.location.hash).toBe('#/auditoria-despachos');
    expect(screen.getByText('Luson Auditoría de despachos')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Descargar el acta de TR-431 en PDF' }))
      .toHaveAttribute('href', '/api/transfers/431/dispatch-act.pdf');
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Auditoría de despachos' })).toHaveAttribute('aria-current', 'page');
    expect(auditCalls(mock)).toHaveLength(1);
    expect(auditCalls(mock)[0][1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    // Nothing of the screen writes: the only request of it is the read and the acta is an anchor.
    expect(mock.mock.calls.some(([, init]) => init?.method !== undefined && init.method !== 'GET')).toBe(false);
    passiveCounts(mock);
  });

  it('hides the audit from a branch and refuses a typed hash without asking for it', async () => {
    window.history.replaceState(null, '', '/#/auditoria-despachos');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    render(<App />);
    await inventory();
    expect(screen.queryByRole('button', { name: 'Auditoría de despachos' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Auditoría de despachos' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(auditCalls(mock)).toHaveLength(0);
  });

  it('restores a typed #/auditoria-despachos hash for the warehouse with a single read', async () => {
    window.history.replaceState(null, '', '/#/auditoria-despachos');
    const mock = setup(session, url => url.startsWith('/api/warehouse/transfers')
      ? Promise.resolve(auditAnswer(url)) : undefined);
    render(<App />);
    await screen.findByRole('heading', { name: 'Auditoría de despachos' });
    expect(screen.getByRole('button', { name: 'Auditoría de despachos' })).toHaveAttribute('aria-current', 'page');
    // The heading is unconditional and commits before the audit's passive effect issues its
    // read, so wait for the request this assertion is about instead of reading the call list
    // on that commit.
    await waitFor(() => expect(auditCalls(mock)).toHaveLength(1));
    expect(mock.mock.calls.some(([, init]) => init?.method !== undefined && init.method !== 'GET')).toBe(false);
    passiveCounts(mock);
  });
});

// S7, S17 · el registro de negocios es del Almacén y de nadie más: la sucursal no lo ve en la barra
// lateral ni lo alcanza con un hash escrito, y la pantalla del Almacén lista el saldo que la API manda.
describe('warehouse business registry section', () => {
  const businessPage = JSON.stringify({ businesses: [
    { id: 1, name: 'Distribuidora Norte', phone: '555-1234', document: 'J-12345678-9',
      address: 'Av. Principal 100', retired: false, retired_at: null, balance: '10000.00' },
    { id: 9, name: 'Zeta Repuestos', phone: '', document: '', address: '',
      retired: true, retired_at: '2026-11-04T10:00:00Z', balance: '0.00' },
  ], page: 1, page_size: 10, total_businesses: 2 });
  const registryCalls = (mock: ReturnType<typeof setup>) => mock.mock.calls
    .filter(([url]) => String(url).startsWith('/api/wholesale/businesses'));

  it('offers Negocios to the warehouse identity and opens the real section without any write', async () => {
    const mock = setup(session, url => url.startsWith('/api/wholesale/businesses?')
      ? Promise.resolve(new Response(businessPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : undefined);
    render(<App />); await inventory();
    const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Negocios' }));
    await screen.findByRole('heading', { level: 1, name: 'Negocios y saldos' });
    expect(window.location.hash).toBe('#/negocios');
    expect(screen.getByText('Luson Negocios')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
    expect(await screen.findByText('Distribuidora Norte')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Negocios' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'negocios');
    expect(registryCalls(mock)).toHaveLength(1);
    expect(registryCalls(mock)[0][1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(registryCalls(mock)[0][0]).toBe('/api/wholesale/businesses?page=1&page_size=10');
    expect(mock.mock.calls.some(([, init]) => init?.method !== undefined && init.method !== 'GET')).toBe(false);
  });

  it('hides Negocios from a branch identity and falls back from its typed hash to inventory', async () => {
    window.history.replaceState(null, '', '/#/negocios');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Negocios' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Negocios y saldos' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(registryCalls(mock)).toHaveLength(0);
  });

  it('restores a typed #/negocios hash for the warehouse identity', async () => {
    window.history.replaceState(null, '', '/#/negocios');
    const mock = setup(session, url => url.startsWith('/api/wholesale/businesses?')
      ? Promise.resolve(new Response(businessPage, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : undefined);
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Negocios y saldos' });
    expect(screen.getByRole('button', { name: 'Negocios' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Inventario' })).not.toHaveAttribute('aria-current');
    // The unconditional heading commits before the section's passive effect issues the
    // registry read, so wait for the request this assertion is about: reading the mock's
    // call list on that commit can observe zero calls.
    await waitFor(() => expect(registryCalls(mock)).toHaveLength(1));
  });
});

// S5, S6, S8, S10, S11 · el mostrador mayorista es del Almacén: vende baterías con precio
// mayorista, elige el negocio del registro y no toca la caja ni la navegación de una sucursal.
describe('warehouse wholesale sale section', () => {
  const saleBusinesses = JSON.stringify({ businesses: [
    { id: 1, name: 'Ferretería San Jorge', phone: '3 344 1120', document: '1842905011',
      address: 'Av. Grigotá 780', retired: false, retired_at: null, balance: '232000.00' },
  ], page: 1, page_size: 10, total_businesses: 1 });
  const salePrices = JSON.stringify({ rows: [
    { kind: 'battery', catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
      polarities: ['L'], cells: ['B5'], wholesale_price: { price: '84000.00', updated_at: '2026-11-04T10:00:00Z',
        updated_by_account_id: 1, updated_by_display_name: 'Almacén' } },
  ], page: 1, page_size: 50, total: 1 });
  const saleStock = JSON.stringify({ location: { id: 1, name: 'Almacén' }, items: [
    { variant_id: 18, catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah · L',
      battery: { brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L' }, fields: null,
      existing: 42, reserved: 0, available: 42 },
  ], page: 1, page_size: 50, total_variants: 1 });
  const saleCalls = (mock: ReturnType<typeof setup>, prefix: string) => mock.mock.calls
    .filter(([url]) => String(url).startsWith(prefix));

  it('offers Venta mayorista beside Negocios and opens the desk without issuing anything', async () => {
    const mock = setup(session, url => url.startsWith('/api/wholesale/businesses?')
      ? Promise.resolve(new Response(saleBusinesses, { status: 200, headers: { 'Content-Type': 'application/json' } }))
      : url.startsWith('/api/catalog/wholesale-prices?')
        ? Promise.resolve(new Response(salePrices, { status: 200, headers: { 'Content-Type': 'application/json' } }))
        : url.startsWith('/api/inventory?')
          ? Promise.resolve(new Response(saleStock, { status: 200, headers: { 'Content-Type': 'application/json' } }))
          : undefined);
    render(<App />);
    const navigation = await screen.findByRole('navigation', { name: 'Navegación principal' });
    expect(within(navigation).getByRole('button', { name: 'Negocios' })).toBeInTheDocument();
    fireEvent.click(within(navigation).getByRole('button', { name: 'Venta mayorista' }));
    await screen.findByRole('heading', { level: 1, name: 'Nueva venta mayorista' });
    expect(window.location.hash).toBe('#/venta-mayorista');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'venta-mayorista');
    expect(screen.getByText('Luson Venta mayorista')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Venta mayorista' })).toHaveAttribute('aria-current', 'page');
    expect(saleCalls(mock, '/api/wholesale/businesses?')).toHaveLength(1);
    expect(saleCalls(mock, '/api/catalog/wholesale-prices?')).toHaveLength(1);
    // The shell reads its own inventory page and the desk reads the warehouse stock once.
    expect(saleCalls(mock, '/api/inventory?').some(([url]) => String(url).includes('page_size=50'))).toBe(true);
    expect(mock.mock.calls.some(([, init]) => init?.method !== undefined && init.method !== 'GET')).toBe(false);
  });

  it('hides the desk from a branch identity and falls back from its typed hash to inventory', async () => {
    window.history.replaceState(null, '', '/#/venta-mayorista');
    const mock = setup({ ...session, identity: { ...identity, account_id: 2, location: metadata.locations[1] } });
    render(<App />); await inventory();
    expect(screen.queryByRole('button', { name: 'Venta mayorista' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nueva venta mayorista' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Inventario' })).toHaveAttribute('aria-current', 'page');
    expect(saleCalls(mock, '/api/wholesale/businesses?')).toHaveLength(0);
    expect(saleCalls(mock, '/api/catalog/wholesale-prices?')).toHaveLength(0);
    expect(mock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});
