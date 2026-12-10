import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../App';

/**
 * A sidebar click on the entry of the section already shown does nothing at all (S4, S5).
 *
 * The base kept that refusal in each of its section navigators (`|| stock`, `|| catalog`, `||
 * warranty`) and the route table keeps it as the entry's own declaration, compared per section and
 * never per hash. The four cases below are the ones where a repeat click would otherwise move all
 * three things at once: the catalogue's and the warehouse guarantee's sub-screens each have an own
 * hash while their menu entry states the section's own, so a click there used to push a history
 * entry, swap the screen back to the section's first screen and fire that screen's reads again.
 */

const csrf = 'c'.repeat(43);
const metadata = {
  locations: [{ id: 1, name: 'Almacén' }, { id: 2, name: 'Sucursal A' }],
  brands: ['TOYO', 'CAR'],
};
// The identity the rest of the app-level suite uses for the warehouse: account 1 at location 1.
const identity = {
  account_id: 1, username: 'almacen', display_name: 'Encargado',
  must_change_password: false, location: { id: 1, name: 'Almacén' },
};
const session = { authenticated: true, csrf_token: csrf, identity, expires_at: '2030-01-01T00:00:00Z' };

function json(value: unknown) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

// The realtime source only has to exist: this test reads the shell and the screen it was on.
class Source {
  static instances: Source[] = [];
  readyState = 0;
  listeners = new Map<string, Set<EventListener>>();
  constructor(public url: string) { Source.instances.push(this); }
  addEventListener(kind: string, callback: EventListener) {
    const set = this.listeners.get(kind) ?? new Set(); set.add(callback); this.listeners.set(kind, set);
  }
  removeEventListener(kind: string, callback: EventListener) { this.listeners.get(kind)?.delete(callback); }
  close() { this.readyState = 2; }
}

// Only the reads every shell makes are answered; a screen's own reads are answered as an unreachable
// server, which is a path every screen of this app already handles.
function stubWire() {
  Source.instances = [];
  vi.stubGlobal('EventSource', Source);
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/transfers/counts') return Promise.resolve(json({ pending_total: '0', action_count: '0' }));
    if (url === '/api/warranty-cases/counts') return Promise.resolve(json({ action_count: '0' }));
    if (url === '/api/auth/validate') return Promise.resolve(json(session));
    if (url.endsWith('/session')) return Promise.resolve(json(session));
    if (url.endsWith('/metadata')) return Promise.resolve(json(metadata));
    if (url.startsWith('/api/inventory?')) {
      const params = new URL(url, 'http://localhost').searchParams;
      const location = metadata.locations.find(l => String(l.id) === params.get('location_id')) ?? metadata.locations[0];
      return Promise.resolve(json({
        location, items: [], page: 1,
        page_size: Number(params.get('page_size') ?? '10'), total_variants: 0,
      }));
    }
    return Promise.reject(new Error('Unexpected read: ' + url));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// Mounts the shell on one hash and waits until the transfer authority is ready: before that every
// entry is disabled, so a click assertion made too early would be a pass that means nothing.
async function mountShell(hash: string, own: string) {
  window.history.replaceState(null, '', hash);
  const fetchMock = stubWire();
  render(<App />);
  const nav = await screen.findByRole('navigation', { name: 'Navegación principal' });
  await waitFor(() => expect(within(nav).getByRole('button', { name: 'Transferencias' })).toBeEnabled());
  // The screen of this hash reads for itself on mount: waiting for that read is what makes the count
  // of requests below a count of requests the click did not make.
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith(own))).toBe(true));
  await act(async () => {});
  return { nav, fetchMock };
}

const CASES = [
  {
    hash: '#/catalogo/baterias', entry: 'Catálogo', group: 'Secciones del catálogo', shown: 'Baterías',
    own: '/api/catalog/prices?kind=battery',
  },
  {
    hash: '#/catalogo/otros-productos', entry: 'Catálogo', group: 'Secciones del catálogo', shown: 'Otros productos',
    own: '/api/catalog/other-products?',
  },
  {
    hash: '#/catalogo/proveedores', entry: 'Catálogo', group: 'Secciones del catálogo', shown: 'Proveedores',
    own: '/api/suppliers?',
  },
  {
    hash: '#/garantias/usadas', entry: 'Garantías', group: 'Pantallas de garantías del Almacén', shown: 'Stock de usadas',
    own: '/api/warranty-cases/used-stock',
  },
] as const;

describe('a repeat click on the section already shown', () => {
  it.each([...CASES])('is inert at $hash instead of reopening $entry', async ({ hash, entry, group, shown, own }) => {
    const { nav, fetchMock } = await mountShell(hash, own);
    const pushState = vi.spyOn(window.history, 'pushState');
    const tabs = screen.getByRole('group', { name: group });
    expect(within(tabs).getByRole('button', { name: shown })).toHaveAttribute('aria-pressed', 'true');
    const reads = fetchMock.mock.calls.length;

    fireEvent.click(within(nav).getByRole('button', { name: entry }));
    // The click is refused before any route write, and the screen it would have swapped in never
    // mounts: no history entry, no hash of the section's own, and no read of the first screen.
    await act(async () => {});
    expect(pushState).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(hash);
    expect(fetchMock.mock.calls).toHaveLength(reads);
    // The sub-screen this session was on is still the one being shown.
    expect(within(tabs).getByRole('button', { name: shown })).toHaveAttribute('aria-pressed', 'true');
  });
});
