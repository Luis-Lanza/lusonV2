import { describe, expect, it } from 'vitest';
import { ROUTES } from './routes';
import { viewOf } from './shell';
import type { Authority } from './shell';

/**
 * The route table is the authority of this application (S4), so its surface is written out here by
 * hand: one literal row per screen with the hash, the audience that may see it, the session tag that
 * mounts it, the warehouse override of that tag, the sides that also wait for the branch list and the
 * `main` id the shell gives it. A row that moves from one identity to another, gains a gate or loses
 * one, or changes the id of `main`, has to face this test.
 *
 * Nothing below is derived from the table: the expectations are literals, and the second block only
 * reads the table to answer one question -- what a branch is refused.
 */

interface Row {
  readonly hash: string;
  readonly audience: string;
  readonly tag: string;
  readonly warehouseTag: string | null;
  readonly branches: readonly string[] | null;
  readonly main: string;
}

const DECLARED: readonly Row[] = [
  { hash: '#/inventario', audience: 'everyone', tag: 'none', warehouseTag: null, branches: null, main: 'inventario' },
  { hash: '#/transferencias', audience: 'everyone', tag: 'transfer', warehouseTag: null, branches: null, main: 'transferencias' },
  { hash: '#/ingresos', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'ingresos' },
  { hash: '#/ingresos/nuevo', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'ingresos' },
  { hash: '#/ajustes', audience: 'everyone', tag: 'transfer', warehouseTag: null, branches: null, main: 'ajustes' },
  { hash: '#/catalogo', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'catalogo' },
  { hash: '#/catalogo/baterias', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'catalogo' },
  { hash: '#/catalogo/otros-productos', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'catalogo' },
  { hash: '#/catalogo/proveedores', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'catalogo' },
  { hash: '#/rendiciones', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'rendiciones' },
  { hash: '#/rendicion', audience: 'branch', tag: 'transfer', warehouseTag: null, branches: null, main: 'rendicion' },
  { hash: '#/ventas', audience: 'branch', tag: 'transfer', warehouseTag: null, branches: null, main: 'ventas' },
  { hash: '#/ventas/historial', audience: 'branch', tag: 'transfer', warehouseTag: null, branches: null, main: 'historial-ventas' },
  { hash: '#/proformas', audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', branches: ['warehouse'], main: 'proformas' },
  { hash: '#/proformas/historial', audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', branches: null, main: 'historial-proformas' },
  { hash: '#/compras', audience: 'branch', tag: 'transfer', warehouseTag: null, branches: null, main: 'compras' },
  { hash: '#/caja', audience: 'branch', tag: 'transfer', warehouseTag: null, branches: null, main: 'caja' },
  { hash: '#/metricas', audience: 'branch', tag: 'transfer', warehouseTag: null, branches: null, main: 'metricas' },
  { hash: '#/metricas-sucursales', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'metricas-sucursales' },
  { hash: '#/negocios', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'negocios' },
  { hash: '#/venta-mayorista', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'venta-mayorista' },
  { hash: '#/chatarra', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'chatarra' },
  { hash: '#/libro-de-todo', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'libro-de-todo' },
  { hash: '#/auditoria-despachos', audience: 'warehouse', tag: 'admin', warehouseTag: null, branches: null, main: 'auditoria-despachos' },
  { hash: '#/garantias', audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', branches: ['warehouse', 'branch'], main: 'garantias' },
  { hash: '#/garantias/usadas', audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', branches: ['warehouse', 'branch'], main: 'garantias' },
  { hash: '#/administracion', audience: 'administrator', tag: 'admin', warehouseTag: null, branches: null, main: 'inventario' },
  { hash: '#/administracion/sucursales', audience: 'administrator', tag: 'admin', warehouseTag: null, branches: null, main: 'inventario' },
  { hash: '#/mi-contrasena', audience: 'everyone', tag: 'password', warehouseTag: null, branches: null, main: 'inventario' },
];

it('declares the whole surface, one entry per screen, exactly as written here', () => {
  expect(ROUTES.map(entry => ({
    hash: entry.hash, audience: entry.audience, tag: entry.tag,
    warehouseTag: entry.warehouseTag ?? null, branches: entry.branches ?? null, main: entry.main,
  }))).toEqual(DECLARED);
});

it('keeps the four `main` ids the shell has no case for on the inventory', () => {
  for (const hash of ['#/administracion', '#/administracion/sucursales', '#/mi-contrasena']) {
    expect(ROUTES.find(entry => entry.hash === hash)?.main).toBe('inventario');
  }
});

// A branch: `location.id > 1`, no administration owner, and its own transfer and password tags.
const BRANCH: Authority = {
  side: 'branch', account: 2, adminOwner: null, passwordOwner: 'password-owner',
  transferOwner: 'transfer-owner', branchList: true,
};

// The whole surface a branch may not see, written out by hand and in the table's own order: the
// warehouse's screens, its readings, and the administrator's panel.
const REFUSED_TO_A_BRANCH: readonly string[] = [
  '#/ingresos', '#/ingresos/nuevo', '#/catalogo', '#/catalogo/baterias', '#/catalogo/otros-productos', '#/catalogo/proveedores',
  '#/rendiciones', '#/metricas-sucursales', '#/negocios', '#/venta-mayorista', '#/chatarra', '#/libro-de-todo',
  '#/auditoria-despachos', '#/administracion', '#/administracion/sucursales',
];

it('refuses exactly these hashes to a branch, and no other', () => {
  expect(ROUTES.filter(entry => viewOf(entry.route, BRANCH, false).content === 'inventory').map(entry => entry.hash))
    .toEqual([...REFUSED_TO_A_BRANCH]);
});

describe('what a branch is refused', () => {
  it.each([...REFUSED_TO_A_BRANCH])('%s renders the inventory, under the inventory id', hash => {
    const entry = ROUTES.find(candidate => candidate.hash === hash);
    expect(entry).toBeDefined();
    const view = viewOf(entry!.route, BRANCH, false);
    // The refusal is the inventory: its own entry states the frame, so the title, the id and the
    // current navigation entry are the inventory's, while the typed hash is left alone by the shell.
    expect(view.content).toBe('inventory');
    expect(view.entry.main).toBe('inventario');
    expect(view.entry.hash).toBe('#/inventario');
  });
});
