import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

/**
 * The whole access surface, one identity at a time (S6).
 *
 * Today access is pinned only by scattered absences inside `App.test.tsx`: one test hides
 * Ingresos from a branch, another hides Rendiciones, a third falls back from a typed hash.
 * No test walks the whole surface with every identity, so a screen that quietly loses its
 * gate -- or gains one it should not have -- can be noticed by none of them.
 *
 * This is that test, written before the route table exists (T4) and against the behaviour of
 * the tree as it is: for every screen hash of `navigation.ts` it mounts `<App />` as every
 * identity this app distinguishes and asserts
 *
 *   1. the navigation that identity sees, as an exact ordered list of entries -- which is
 *      presence and absence in one assertion -- plus the entries it must not see, named;
 *   2. the title the shell puts in its header and the `id` of its `main` element;
 *   3. that `aria-current="page"` appears on exactly one entry of that navigation, the one
 *      of the screen being shown;
 *   4. what the shell renders for a screen this identity may not see: the inventory, under the
 *      inventory's own title and id, with the typed hash left alone. That is the only outcome
 *      this app has: `parseSession` refuses a session whose account 1-ness and location 1-ness
 *      disagree, so a warehouse session is always the administrator's and the "Verificando la
 *      sesión" notices behind the admin gate are unreachable through any real session.
 *
 * Every expectation below is written literally, and none of it is computed from the app's own
 * tables: a test that derived its expectations from the table the refactor introduces would
 * still pass if that table lied. A screen that moved from one identity's list to another is a
 * failing assertion here, which is the whole point of writing it before the move.
 */

const csrf = 'c'.repeat(43);
const metadata = {
  locations: [{ id: 1, name: 'Almacén' }, { id: 2, name: 'Sucursal A' }, { id: 3, name: 'Sucursal B' }],
  brands: ['TOYO', 'CAR'],
};

interface Identity {
  account_id: number; username: string; display_name: string;
  must_change_password: boolean; location: { id: number; name: string };
}

// `privateOwner('admin')` is the intersection of three facts, not just "the warehouse": the
// session must be ready, the account must be 1 and its location must be 1. Those last two are
// one identity and never two: `parseSession` refuses a session whose account 1-ness and
// location 1-ness disagree, so there is no "warehouse without administration" session this
// app can carry, and the notices those screens would show for one are unreachable -- except
// for the forced session below, where `authority.ready` is false by construction.
const WAREHOUSE_ADMIN: Identity = {
  account_id: 1, username: 'almacen', display_name: 'Encargado',
  must_change_password: false, location: { id: 1, name: 'Almacén' },
};
// A branch: `location.id > 1`, no `admin` owner, and the warehouse's own screens unreachable
// even by a typed hash.
const BRANCH: Identity = {
  account_id: 2, username: 'sucursala', display_name: 'Encargada',
  must_change_password: false, location: { id: 2, name: 'Sucursal A' },
};
// A session that must change its password never reaches the shell at all: `App` returns the
// password gate, and `privateOwner('password')` is the one owner such a session still has.
const FORCED: Identity = {
  account_id: 4, username: 'temporal', display_name: 'Temporal',
  must_change_password: true, location: { id: 2, name: 'Sucursal A' },
};

const sessionOf = (identity: Identity) => ({
  authenticated: true, csrf_token: csrf, identity, expires_at: '2030-01-01T00:00:00Z',
});
const anonymousSession = { authenticated: false };

function json(value: unknown) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

// The realtime source only has to exist: this net reads the shell, never a snapshot.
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

// Only the reads every shell makes are answered. A screen's own reads are answered as an
// unreachable server, which is a path every screen of this app already handles and which never
// moves the shell: the title, the `main` id and the navigation under test are the shell's.
function stubWire(identity: Identity | null) {
  const current = identity ? sessionOf(identity) : anonymousSession;
  Source.instances = [];
  vi.stubGlobal('EventSource', Source);
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/transfers/counts') return Promise.resolve(json({ pending_total: '0', action_count: '0' }));
    if (url === '/api/warranty-cases/counts') return Promise.resolve(json({ action_count: '0' }));
    if (url === '/api/auth/validate') return Promise.resolve(json(current));
    if (url.endsWith('/session')) return Promise.resolve(json(current));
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
  }));
}

afterEach(() => { vi.unstubAllGlobals(); });

// Every screen hash `navigation.ts` knows, with the title the header states and the `main` id
// the shell gives it. Literal on purpose: these two are what the refactor must not move.
interface ScreenCase { hash: string; title: string; main: string; label: string }
const SCREENS: readonly ScreenCase[] = [
  { hash: '#/inventario', title: 'Luson Inventario', main: 'inventario', label: 'Inventario' },
  { hash: '#/transferencias', title: 'Luson Transferencias', main: 'transferencias', label: 'Transferencias' },
  { hash: '#/transferencias/1001', title: 'Luson Transferencias', main: 'transferencias', label: 'Transferencias' },
  { hash: '#/ingresos', title: 'Luson Ingresos', main: 'ingresos', label: 'Ingresos' },
  { hash: '#/ingresos/nuevo', title: 'Luson Ingresos', main: 'ingresos', label: 'Ingresos' },
  { hash: '#/ajustes', title: 'Luson Ajustes de stock', main: 'ajustes', label: 'Ajustes' },
  { hash: '#/catalogo', title: 'Luson Catálogo', main: 'catalogo', label: 'Catálogo' },
  { hash: '#/catalogo/baterias', title: 'Luson Catálogo', main: 'catalogo', label: 'Catálogo' },
  { hash: '#/catalogo/otros-productos', title: 'Luson Catálogo', main: 'catalogo', label: 'Catálogo' },
  { hash: '#/catalogo/proveedores', title: 'Luson Catálogo', main: 'catalogo', label: 'Catálogo' },
  { hash: '#/rendiciones', title: 'Luson Rendiciones', main: 'rendiciones', label: 'Rendiciones' },
  { hash: '#/rendicion', title: 'Luson Rendición de cuentas', main: 'rendicion', label: 'Rendición de cuentas' },
  { hash: '#/ventas', title: 'Luson Punto de venta', main: 'ventas', label: 'Punto de venta' },
  { hash: '#/ventas/historial', title: 'Luson Historial de ventas', main: 'historial-ventas', label: 'Historial de ventas' },
  { hash: '#/compras', title: 'Luson Compras', main: 'compras', label: 'Compras' },
  { hash: '#/caja', title: 'Luson Caja', main: 'caja', label: 'Caja' },
  { hash: '#/metricas', title: 'Luson Métricas', main: 'metricas', label: 'Métricas' },
  { hash: '#/proformas', title: 'Luson Proformas', main: 'proformas', label: 'Proformas' },
  { hash: '#/proformas/historial', title: 'Luson Historial de proformas', main: 'historial-proformas', label: 'Historial de proformas' },
  { hash: '#/metricas-sucursales', title: 'Luson Métricas de sucursales', main: 'metricas-sucursales', label: 'Métricas de sucursales' },
  { hash: '#/libro-de-todo', title: 'Luson Libro de todo', main: 'libro-de-todo', label: 'Libro de todo' },
  { hash: '#/negocios', title: 'Luson Negocios', main: 'negocios', label: 'Negocios' },
  { hash: '#/venta-mayorista', title: 'Luson Venta mayorista', main: 'venta-mayorista', label: 'Venta mayorista' },
  { hash: '#/chatarra', title: 'Luson Chatarra', main: 'chatarra', label: 'Chatarra' },
  { hash: '#/auditoria-despachos', title: 'Luson Auditoría de despachos', main: 'auditoria-despachos', label: 'Auditoría de despachos' },
  { hash: '#/garantias', title: 'Luson Garantías', main: 'garantias', label: 'Garantías' },
  { hash: '#/garantias/usadas', title: 'Luson Garantías', main: 'garantias', label: 'Garantías' },
  // The panel and the password screen share the inventory's `main` id: the shell's id chain has
  // no case for either of them, and this net pins that as it is instead of wishing it different.
  { hash: '#/administracion', title: 'Luson Administración', main: 'inventario', label: 'Administración' },
  { hash: '#/administracion/sucursales', title: 'Luson Administración', main: 'inventario', label: 'Administración' },
  { hash: '#/mi-contrasena', title: 'Luson Mi contraseña', main: 'inventario', label: 'Mi contraseña' },
];

// The inventory the shell falls back to when this identity may not see the hash it typed.
const INVENTORY: ScreenCase = { hash: '#/inventario', title: 'Luson Inventario', main: 'inventario', label: 'Inventario' };

// Every entry this application's navigation can hold, written out once: the absence of the ones
// an identity must not see is asserted by name against this list, and not only by the shape of
// the ordered list below.
const MENU_LABELS: readonly string[] = [
  'Inventario', 'Transferencias', 'Ingresos', 'Ajustes', 'Catálogo', 'Rendiciones',
  'Rendición de cuentas', 'Punto de venta', 'Historial de ventas', 'Proformas',
  'Historial de proformas', 'Compras', 'Caja', 'Métricas', 'Métricas de sucursales', 'Negocios',
  'Venta mayorista', 'Chatarra', 'Libro de todo', 'Auditoría de despachos', 'Garantías', 'Administración',
  'Mi contraseña',
];

type Outcome = 'screen' | 'inventory';

interface ShellIdentity {
  name: string;
  identity: Identity;
  // The navigation this identity sees, in the order the shell renders it.
  nav: readonly string[];
  // Hashes whose screen this identity may not see: the shell shows the inventory instead.
  inventory: readonly string[];
}

const SHELL_IDENTITIES: readonly ShellIdentity[] = [
  {
    name: 'Almacén con administración (cuenta 1, ubicación 1)',
    identity: WAREHOUSE_ADMIN,
    nav: ['Inventario', 'Transferencias', 'Ingresos', 'Ajustes', 'Catálogo', 'Rendiciones',
      'Proformas', 'Historial de proformas', 'Métricas de sucursales', 'Negocios', 'Venta mayorista',
      'Chatarra', 'Libro de todo', 'Auditoría de despachos', 'Garantías', 'Administración', 'Mi contraseña'],
    inventory: ['#/rendicion', '#/ventas', '#/ventas/historial', '#/compras', '#/caja', '#/metricas'],
  },
  {
    name: 'Sucursal (cuenta 2, ubicación 2)',
    identity: BRANCH,
    nav: ['Inventario', 'Transferencias', 'Ajustes', 'Rendición de cuentas', 'Punto de venta',
      'Historial de ventas', 'Proformas', 'Historial de proformas', 'Compras', 'Caja', 'Métricas',
      'Garantías', 'Mi contraseña'],
    inventory: ['#/ingresos', '#/ingresos/nuevo', '#/catalogo', '#/catalogo/baterias', '#/catalogo/otros-productos',
      '#/catalogo/proveedores', '#/rendiciones', '#/metricas-sucursales', '#/libro-de-todo',
      '#/negocios', '#/venta-mayorista', '#/chatarra', '#/auditoria-despachos', '#/administracion',
      '#/administracion/sucursales'],
  },
];

function outcomeOf(who: ShellIdentity, hash: string): Outcome {
  return who.inventory.includes(hash) ? 'inventory' : 'screen';
}

// What the navigation actually renders: the entry's own words, with the badge this shell adds
// to a notification entry removed, because it is decoration and not part of the entry.
function entryLabel(element: Element): string {
  const clone = element.cloneNode(true) as HTMLElement;
  for (const hidden of [...clone.querySelectorAll('[aria-hidden="true"]')]) hidden.remove();
  return (clone.textContent ?? '').trim();
}
function navEntries(nav: HTMLElement): Element[] {
  // The shell's navigation renders its one link first and its buttons after it, so this order
  // is the rendered order of the shell's own entries and nothing else: its two live regions are
  // spans, and a nested `nav` of a screen is never inside this element.
  return [...nav.querySelectorAll('a, button')];
}
function headerTitle(): string {
  return (document.querySelector('.app-header strong')?.textContent ?? '').trim();
}

// Mounts the shell on one hash, and waits until the session's transfer authority is ready:
// before that every entry is disabled and a section still waits for its owner, so an assertion
// made too early would be a pass that means nothing.
async function mountShell(hash: string, identity: Identity): Promise<HTMLElement> {
  window.history.replaceState(null, '', hash);
  stubWire(identity);
  render(<App />);
  const nav = await screen.findByRole('navigation', { name: 'Navegación principal' });
  await waitFor(() => expect(within(nav).getByRole('button', { name: 'Transferencias' })).toBeEnabled());
  return nav;
}

for (const who of SHELL_IDENTITIES) {
  describe(who.name, () => {
    it.each([...SCREENS])('$hash', async screenCase => {
      const nav = await mountShell(screenCase.hash, who.identity);
      const outcome = outcomeOf(who, screenCase.hash);
      const expected = outcome === 'inventory' ? INVENTORY : screenCase;

      // 2. The header's title and the `main` element's id.
      expect(headerTitle()).toBe(expected.title);
      expect(screen.getByRole('main')).toHaveAttribute('id', expected.main);
      expect(document.querySelector('.app-header strong')).toHaveTextContent(expected.title);

      // 3. `aria-current` on exactly the current entry, and nowhere else: the entries that carry
      // it are exactly one, and it is the entry of the screen being shown.
      const entries = navEntries(nav);
      const current = entries.filter(entry => entry.hasAttribute('aria-current'));
      expect(current.map(entryLabel)).toEqual([expected.label]);
      expect(entries.filter(entry => !entry.hasAttribute('aria-current'))).toHaveLength(entries.length - 1);

      // 1. The navigation: exactly these entries, in this order, and no others. An entry that
      // gains a screen for this identity, or loses one, changes this list.
      const labels = entries.map(entryLabel);
      expect(labels).toEqual([...who.nav]);
      for (const absent of MENU_LABELS.filter(label => !who.nav.includes(label))) expect(labels).not.toContain(absent);

      // 5. What the shell renders instead of a screen this identity may not see: the
      // inventory, under the inventory's own title and id, with the typed hash left as it is.
      if (outcome === 'inventory') {
        expect(screen.getByRole('region', { name: 'Resultados de inventario' })).toBeInTheDocument();
        expect(window.location.hash).toBe(screenCase.hash);
      } else {
        // The section is this identity's own: no notice, and no inventory fallback wearing the
        // section's own id.
        await waitFor(() => expect(screen.getByRole('main')).not.toHaveTextContent('Verificando la sesión'));
        if (screenCase.hash !== '#/inventario') {
          expect(screen.queryByRole('region', { name: 'Resultados de inventario' })).not.toBeInTheDocument();
        }
      }
    });
  });
}

// Every entry label this application can put in a navigation, so the absence of the ones a
// given identity must not see is asserted by name and not only by the shape of the list.
describe('sessions that never reach the shell', () => {
  it.each([...SCREENS])('a session that must change its password never opens $hash', async screenCase => {
    window.history.replaceState(null, '', screenCase.hash);
    stubWire(FORCED);
    render(<App />);
    // The only owner such a session has is the password one, and it is the screen it gets.
    await screen.findByRole('heading', { name: 'Creá tu contraseña personal' });
    expect(document.querySelector('.password-gate')).toBeInTheDocument();
    // No shell: no menu, no title, no `main` id, no current entry.
    expect(document.querySelector('.app-shell')).not.toBeInTheDocument();
    expect(document.querySelector('.app-header')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('main')).not.toHaveAttribute('id');
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
  });

  it.each([...SCREENS])('an anonymous visit renders the login at $hash', async screenCase => {
    window.history.replaceState(null, '', screenCase.hash);
    stubWire(null);
    render(<App />);
    await screen.findByRole('heading', { name: 'Iniciar sesión' });
    expect(document.querySelector('.app-shell')).not.toBeInTheDocument();
    expect(document.querySelector('.app-header')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('main')).not.toHaveAttribute('id');
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
  });
});

describe('the surface this net walks', () => {
  it('classifies every screen exactly once per identity, so no case is silently skipped', () => {
    const hashes = SCREENS.map(screenCase => screenCase.hash);
    expect(new Set(hashes).size).toBe(hashes.length);
    for (const who of SHELL_IDENTITIES) {
      expect(new Set(who.inventory).size).toBe(who.inventory.length);
      for (const hash of who.inventory) expect(hashes).toContain(hash);
      // The menu entries of an identity are unique, and every one of them is a label the
      // application's navigation actually states.
      expect(new Set(who.nav).size).toBe(who.nav.length);
      for (const label of who.nav) expect(MENU_LABELS).toContain(label);
    }
    // The three identities' menus together are exactly the menu this application has: no entry
    // is forgotten and none is invented between the table above and the list of labels.
    expect([...new Set(SHELL_IDENTITIES.flatMap(who => who.nav))].sort())
      .toEqual([...MENU_LABELS].sort());
  });
});
