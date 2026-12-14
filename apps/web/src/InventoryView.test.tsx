import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InventoryView } from './App';
import InventoryScreen from './app/inventory';
import type { ScreenContext } from './app/routes';
import type { Metadata, Query, Session } from './domains/model';
import { createTransferRecovery } from './features/transfer/transferRecovery';
import { emptyStockPage, stockPage } from './test-fixtures';
import { useInventory } from './useInventory';
import type { Controller, TransferAuthority } from './useInventory';

// App only mounts InventoryView for an authenticated identity without a pending
// password change, so the shell is rendered directly here: that is the only way to
// drive the same component instance across an authentication transition.
const csrf = 'c'.repeat(43);
const anonymous: Session = { authenticated: false, csrf_token: csrf };
const identity = { account_id: 1, username: 'component-user', display_name: 'Operador', must_change_password: false, location: { id: 1, name: 'Almacén' } };
const session: Session = { authenticated: true, csrf_token: csrf, identity, expires_at: '2030-01-01T00:00:00Z' };
const metadata: Metadata = { locations: [identity.location, { id: 2, name: 'Sucursal A' }], brands: ['TOYO', 'CAR'] };
const query: Query = { location: 1, search: '', brand: '', polarity: '', page: 1, size: 10 };
const response = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });

// Only the members InventoryView reads at render time are real. The unchecked cast
// mirrors DetailController in TransferDetail.test.tsx: a hand-built controller would
// be a second, silently diverging contract for the ~50-member shell controller.
function controller(authority: TransferAuthority): Controller {
  return {
    session: authority.session, metadata, query, data: null, loading: false, authBusy: false, resultsError: '',
    getTransferAuthority: () => authority,
    subscribeTransferInvalidation: () => () => {},
    // Only a 401 from the count lane reaches this; the stub below never answers 401.
    settleUnauthorized: async () => 'unavailable' as const,
    privateOwner: () => null,
  } as unknown as Controller;
}
// Reachable seam for the component's own effects: the narrow-viewport hook reads it
// during the unauthenticated render, before the authentication gate returns null.
function stubMatchMedia() {
  const matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('matchMedia', matchMedia);
  return matchMedia;
}
function stubFetch() {
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    // Only the shell's passive transfer count lane may reach the network here.
    if (url === '/api/transfers/counts') return Promise.resolve(response({ pending_total: '0', action_count: '0' }));
    throw new Error('Unexpected mocked URL: ' + url);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('InventoryView hook order across an authentication transition', () => {
  it('renders the same instance before and after authentication without changing the hook order', async () => {
    const matchMedia = stubMatchMedia();
    const fetchMock = stubFetch();
    const recovery = createTransferRecovery();
    const view = render(<InventoryView state={controller({ epoch: 1, ready: false, sessionGeneration: 1, session: anonymous })} recovery={recovery} />);
    expect(view.container.querySelector('.app-shell')).toBeNull();
    // The gate is the last statement, not the first: hooks and their effects already ran.
    // React cannot report 0-to-N hook transitions itself (the update dispatcher needs a
    // previous hook list), so this effect is the observable proof of the hook order.
    expect(matchMedia).toHaveBeenCalled();
    // Same mounted instance, authenticated authority: every hook must still be the same hook.
    expect(() => view.rerender(<InventoryView state={controller({ epoch: 1, ready: true, sessionGeneration: 1, session })} recovery={recovery} />))
      .not.toThrow();
    const navigation = await screen.findByRole('navigation', { name: 'Navegación principal' });
    expect(screen.getByText('Almacén', { selector: '.assigned-location' })).toBeInTheDocument();
    // The count lane settling proves the authenticated children mounted, not just the shell div.
    await waitFor(() => expect(navigation.querySelector('[id$="transfer-count"]')).toHaveTextContent('Acciones requeridas: 0'));
    expect(fetchMock).toHaveBeenCalled();
  });
});

// The branch inventory screen drives its own reads here: the harness mounts the real
// controller of the hook, so a filter change is the request the network answers, and the
// rest of the context is what the shell already resolved for one identity. The cast mirrors
// the narrow controller above: a hand-built context would be a second, silently diverging
// contract for the ~20 members the shell passes.
const branch = { authenticated: true, csrf_token: csrf, expires_at: '2030-01-01T00:00:00Z',
  identity: { account_id: 2, username: 'sucursala', display_name: 'Encargada', must_change_password: false,
    location: { id: 2, name: 'Sucursal A' } } };
const pageBody = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
function StockScreen() {
  const state = useInventory();
  const identity = state.session?.authenticated ? state.session.identity : null;
  if (!identity) return <p>Esperando la sesión…</p>;
  const context = { state, identity, metadata: state.metadata, recoverable: null, warehouse: false, mobile: false,
    creationAvailable: false, openCreation: () => {} } as unknown as ScreenContext;
  return <InventoryScreen context={context} />;
}
// A listing that answers the page and the size it was asked for: a narrowed listing states
// its rows and its total together, and the low stock selection is one of those listings.
function stubStockScreen(alwaysEmpty = false) {
  class Events { addEventListener() {} removeEventListener() {} close() {} }
  vi.stubGlobal('EventSource', Events);
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/auth/session') return Promise.resolve(response(branch));
    if (url === '/api/inventory/metadata') return Promise.resolve(response(metadata));
    if (url.startsWith('/api/inventory?')) {
      const params = new URL(url, 'http://localhost').searchParams;
      const location = metadata.locations.find(l => String(l.id) === params.get('location_id')) ?? branch.identity.location;
      const page = Number(params.get('page')); const size = Number(params.get('page_size'));
      return Promise.resolve(pageBody(alwaysEmpty || params.get('stock') === 'low'
        ? emptyStockPage(location, page, size) : stockPage(location, page, size)));
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
const stockReads = (mock: ReturnType<typeof stubStockScreen>) =>
  mock.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith('/api/inventory?'));
const lastStockParams = (mock: ReturnType<typeof stubStockScreen>) =>
  new URL(stockReads(mock).at(-1)!, 'http://localhost').searchParams;

describe('the low stock filter of the branch inventory screen (S5)', () => {
  it('sits beside the kind filter, refetches the low listing from its first page and states an empty one truthfully', async () => {
    const mock = stubStockScreen();
    render(<StockScreen />);
    const next = await screen.findByRole('button', { name: 'Página siguiente' });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
    await waitFor(() => expect(lastStockParams(mock).get('page')).toBe('2'));
    // One labelled control of the existing filter bar, next to the kind selector, with the
    // wording that makes the choice the physical stock the server compares.
    const control = screen.getByLabelText('Stock');
    expect(within(control).getByRole('option', { name: 'Todo el stock' })).toBeInTheDocument();
    expect(within(control).getByRole('option', { name: 'Stock bajo (físico)' })).toBeInTheDocument();
    fireEvent.change(control, { target: { value: 'low' } });
    await waitFor(() => expect(lastStockParams(mock).get('stock')).toBe('low'));
    // The other filters of the listing are preserved and the page restarts at the first one.
    expect(Object.fromEntries(lastStockParams(mock)))
      .toMatchObject({ location_id: '2', page: '1', page_size: '10', kind: 'all', stock: 'low' });
    // A low listing with no rows is not an empty catalogue: the screen states what it read.
    expect(await screen.findByText('No hay variantes con stock bajo (físico) para esta consulta.')).toBeInTheDocument();
  });
  it('keeps stating an empty listing of the whole stock as it always did', async () => {
    stubStockScreen(true);
    render(<StockScreen />);
    expect(await screen.findByText('No hay variantes para esta consulta.')).toBeInTheDocument();
  });
});
