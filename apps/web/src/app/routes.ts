import type { ReactNode } from 'react';
import type { IconName } from '../shared/ui/icons';
import type { Identity, Metadata } from '../domains/model';
import type { createTransferRecovery } from '../features/transfer/transferRecovery';
import type { Controller } from '../useInventory';
import InventoryScreen from './inventory';
import {
  AdjustmentsScreen, AdministrationScreen, CashScreen, CatalogScreen, CreationScreen, DispatchAuditScreen,
  LedgerScreen, MetricsConsolidatedScreen, MetricsScreen, PasswordScreen, ProformaHistoryScreen, ProformasScreen,
  PurchasesScreen, SalesHistoryScreen, SalesScreen, SettlementDecisionScreen, SettlementsScreen, StockScreen,
  TransfersScreen, WarrantyScreen, WholesaleBusinessesScreen, WholesaleSaleScreen, ChatarraScreen,
} from './screens';

/**
 * The route table (S4): one entry per screen, stating its hash, its title, the `main` id the shell
 * gives it, the authority that may see it and the component it renders. Nothing about a screen's
 * access is decided in the shell any more: the shell looks the entry up and reads these values.
 */

export type NavigationRoute = { section: 'inventory' } | { section: 'administration'; screen?: 'branches' } | { section: 'password' } | { section: 'stock'; screen?: 'new' } | { section: 'adjustments' } | { section: 'catalog'; screen?: 'prices' | 'batteries' | 'other-products' | 'suppliers' } | { section: 'sales' } | { section: 'salesHistory' } | { section: 'proformas' } | { section: 'proformasHistory' } | { section: 'purchases' } | { section: 'cash' } | { section: 'metrics' } | { section: 'metricsConsolidated' } | { section: 'ledger' } | { section: 'businesses' } | { section: 'wholesaleSale' } | { section: 'dispatchAudit' } | { section: 'warranty'; screen?: 'used-stock' } | { section: 'chatarra' } | { section: 'settlements' } | { section: 'settlementDecision' } | { section: 'transfers'; id: string | null };

/** The two sides of the network: the warehouse (location 1) and a branch (a location above 1). */
export type Side = 'warehouse' | 'branch';

/**
 * Who may see a screen. Declared once per entry, and never recomputed as a section boolean: every
 * other identity is refused to the inventory, with the typed hash left in the URL.
 */
export type Audience =
  | 'everyone' // any completed session, whichever side it acts from
  | 'warehouse' // the identity assigned to the warehouse
  | 'branch' // the identity assigned to a branch
  | 'administrator'; // the identity that owns the administration pane

/**
 * The session tag a screen mounts with. A screen whose tag does not exist yet is not mounted: the
 * shell states `unready` instead, so no screen of a rotated session is ever drawn for the next one.
 */
export type Tag = 'none' | 'admin' | 'transfer' | 'password';

/** The navigation entry a screen states, when the sidebar offers it. */
export interface MenuEntry {
  readonly label: string;
  readonly icon: IconName;
  /** The one entry the sidebar states as a link, under the application's own bare hash. */
  readonly control?: 'link';
  /** The live count the entry notifies from, when it notifies from one. */
  readonly badge?: 'transfer' | 'warranty' | 'inventory';
}

export type Recovery = ReturnType<typeof createTransferRecovery>;
export type Recoverable = ReturnType<Recovery['getCurrent']>;

/** What a screen of this table reads: the shell's own state, and nothing it has to reconstruct. */
export interface ScreenContext {
  readonly state: Controller;
  readonly recovery: Recovery;
  readonly identity: Identity;
  readonly csrf: string;
  readonly metadata: Metadata | null;
  readonly route: NavigationRoute;
  readonly warehouse: boolean;
  readonly mobile: boolean;
  readonly transferOwner: string | null;
  readonly adminOwner: string | null;
  readonly passwordOwner: string | null;
  readonly creating: boolean;
  readonly creationAvailable: boolean;
  readonly recoverable: Recoverable;
  readonly openCreation: () => void;
  readonly returnToTransfers: () => void;
  readonly openCreatedDetail: (id: string, expectedOwner: string) => void;
  /** A navigation the sidebar and a screen's own tabs offer: guarded by the transfer authority. */
  readonly navigate: (route: NavigationRoute) => void;
  /** The route write itself, for the movements a screen owns outright. */
  readonly changeRoute: (route: NavigationRoute) => void;
}

export interface ScreenProps { readonly context: ScreenContext }
export type ScreenComponent = (props: ScreenProps) => ReactNode;

export interface RouteEntry {
  /** The hash that names this screen. */
  readonly hash: string;
  /** The route this screen is; the transfers list carries a detail id at runtime. */
  readonly route: NavigationRoute;
  /** The title the shell's header states while this screen is shown. */
  readonly title: string;
  /** The `id` the shell gives `main` while this screen is shown. */
  readonly main: string;
  readonly menu?: MenuEntry;
  /**
   * A click on this entry while its own section is already shown does nothing at all: the hash stays
   * as it was, the screen is not swapped and no read of it is fired. It is the section that is
   * compared, never the hash -- which is what makes the catalogue's and the guarantee section's
   * sub-screens (`#/catalogo/baterias`, `#/garantias/usadas`) inert under their own menu entry.
   */
  readonly inert?: true;
  /** The identities that may see this screen. */
  readonly audience: Audience;
  /** The session tag that mounts it; `warehouseTag` overrides it at the warehouse side. */
  readonly tag: Tag;
  readonly warehouseTag?: Tag;
  /** The sides that also wait for the branch list (`metadata`) before the screen mounts. */
  readonly branches?: readonly Side[];
  /** What the shell shows while the tag is missing: a notice, or the inventory as a refusal. */
  readonly unready?: 'notice' | 'inventory';
  /** The pane is private to the session that owns it: a navigation re-reads its owner first. */
  readonly private?: true;
  /** The screen a creation in progress renders in place of this one. */
  readonly composing?: ScreenComponent;
  readonly component: ScreenComponent;
}

/**
 * The whole surface, in the order the sidebar states it: the entries that carry a `menu` are the
 * navigation, and the sub-screens of a section follow their section's own entry.
 */
export const ROUTES: readonly RouteEntry[] = [
  {
    hash: '#/inventario', route: { section: 'inventory' }, title: 'Luson Inventario', main: 'inventario',
    // The stock of the entry's own location is counted beside it (S7): the count is the session's
    // assigned location's, never the one the screen is consulting (S8).
    menu: { label: 'Inventario', icon: 'inventory', control: 'link', badge: 'inventory' },
    audience: 'everyone', tag: 'none', component: InventoryScreen,
  },
  {
    // The one screen of the table whose frame is not a hash of its own: a transfer being composed
    // renders where the list renders, so the composition is declared as this entry's own screen.
    hash: '#/transferencias', route: { section: 'transfers', id: null }, title: 'Luson Transferencias',
    main: 'transferencias', menu: { label: 'Transferencias', icon: 'transfer', badge: 'transfer' },
    audience: 'everyone', tag: 'transfer', unready: 'inventory',
    component: TransfersScreen, composing: CreationScreen,
  },
  {
    hash: '#/ingresos', route: { section: 'stock' }, title: 'Luson Ingresos', main: 'ingresos',
    menu: { label: 'Ingresos', icon: 'warehouse' },
    audience: 'warehouse', tag: 'admin', component: StockScreen,
    inert: true,
  },
  {
    // The dedicated entry view of the same section: it keeps the section's title
    // and `main` id, and the index's menu entry stays the current one.
    hash: '#/ingresos/nuevo', route: { section: 'stock', screen: 'new' },
    title: 'Luson Ingresos', main: 'ingresos',
    audience: 'warehouse', tag: 'admin', component: StockScreen,
  },
  {
    // Ingress is a warehouse-only surface, the adjustment is not: the document belongs to the
    // caller's own location (S36), so the warehouse and every branch reach the same screen.
    hash: '#/ajustes', route: { section: 'adjustments' }, title: 'Luson Ajustes de stock', main: 'ajustes',
    menu: { label: 'Ajustes', icon: 'adjustment' },
    audience: 'everyone', tag: 'transfer', component: AdjustmentsScreen,
    inert: true,
  },
  {
    hash: '#/catalogo', route: { section: 'catalog' }, title: 'Luson Catálogo', main: 'catalogo',
    menu: { label: 'Catálogo', icon: 'catalog' },
    audience: 'warehouse', tag: 'admin', component: CatalogScreen,
    inert: true,
  },
  {
    hash: '#/catalogo/baterias', route: { section: 'catalog', screen: 'batteries' },
    title: 'Luson Catálogo', main: 'catalogo',
    audience: 'warehouse', tag: 'admin', component: CatalogScreen,
  },
  {
    hash: '#/catalogo/otros-productos', route: { section: 'catalog', screen: 'other-products' },
    title: 'Luson Catálogo', main: 'catalogo',
    audience: 'warehouse', tag: 'admin', component: CatalogScreen,
  },
  {
    hash: '#/catalogo/proveedores', route: { section: 'catalog', screen: 'suppliers' },
    title: 'Luson Catálogo', main: 'catalogo',
    audience: 'warehouse', tag: 'admin', component: CatalogScreen,
  },
  {
    // The settlement of a branch is the warehouse's own work (S1, S2, S14): a branch identity never
    // sees the section and never reaches it with a typed hash.
    hash: '#/rendiciones', route: { section: 'settlements' }, title: 'Luson Rendiciones', main: 'rendiciones',
    menu: { label: 'Rendiciones', icon: 'history' },
    audience: 'warehouse', tag: 'admin', component: SettlementsScreen,
    inert: true,
  },
  {
    // The branch decides the settlement of its own branch and nothing else.
    hash: '#/rendicion', route: { section: 'settlementDecision' }, title: 'Luson Rendición de cuentas',
    main: 'rendicion', menu: { label: 'Rendición de cuentas', icon: 'history' },
    audience: 'branch', tag: 'transfer', component: SettlementDecisionScreen,
    inert: true,
  },
  {
    // The counter and its history are branch-only surfaces (S1): the warehouse neither sees them in
    // the sidebar nor reaches them with a typed hash.
    hash: '#/ventas', route: { section: 'sales' }, title: 'Luson Punto de venta', main: 'ventas',
    menu: { label: 'Punto de venta', icon: 'sale' },
    audience: 'branch', tag: 'transfer', component: SalesScreen,
    inert: true,
  },
  {
    hash: '#/ventas/historial', route: { section: 'salesHistory' }, title: 'Luson Historial de ventas',
    main: 'historial-ventas', menu: { label: 'Historial de ventas', icon: 'history' },
    audience: 'branch', tag: 'transfer', component: SalesHistoryScreen,
    inert: true,
  },
  {
    // The quote document and its history are the two authorities' own screens (S1, S14): a clerk
    // quotes its branch and reads its history, the warehouse quotes the branch it names and reads
    // every branch. The route is the same for both, and the entry states what mounts each side.
    hash: '#/proformas', route: { section: 'proformas' }, title: 'Luson Proformas', main: 'proformas',
    menu: { label: 'Proformas', icon: 'sale' },
    audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', branches: ['warehouse'],
    component: ProformasScreen,
    inert: true,
  },
  {
    hash: '#/proformas/historial', route: { section: 'proformasHistory' }, title: 'Luson Historial de proformas',
    main: 'historial-proformas', menu: { label: 'Historial de proformas', icon: 'history' },
    audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', component: ProformaHistoryScreen,
    inert: true,
  },
  {
    // Purchases is branch-only too, and never part of a sale (S1, S8); the operational drawer is the
    // branch's own till (S8, S12).
    hash: '#/compras', route: { section: 'purchases' }, title: 'Luson Compras', main: 'compras',
    menu: { label: 'Compras', icon: 'sale' },
    audience: 'branch', tag: 'transfer', component: PurchasesScreen,
    inert: true,
  },
  {
    hash: '#/caja', route: { section: 'cash' }, title: 'Luson Caja', main: 'caja',
    menu: { label: 'Caja', icon: 'sale' },
    audience: 'branch', tag: 'transfer', component: CashScreen,
    inert: true,
  },
  {
    // The metrics of the branch publish one branch: its own, cut by settlement period (S10).
    hash: '#/metricas', route: { section: 'metrics' }, title: 'Luson Métricas', main: 'metricas',
    menu: { label: 'Métricas', icon: 'metrics' },
    audience: 'branch', tag: 'transfer', component: MetricsScreen,
    inert: true,
  },
  {
    // The consolidated read is the warehouse's own comparison of every branch, and its
    // administrator is the only identity that reads it (S1, S8, S10).
    hash: '#/metricas-sucursales', route: { section: 'metricsConsolidated' },
    title: 'Luson Métricas de sucursales', main: 'metricas-sucursales',
    menu: { label: 'Métricas de sucursales', icon: 'metrics' },
    audience: 'warehouse', tag: 'admin', component: MetricsConsolidatedScreen,
    inert: true,
  },
  {
    // El registro de negocios de la venta mayorista es del Almacén y de nadie más (S7, S17): una
    // sucursal no lo ve en la barra lateral ni lo alcanza con un hash escrito.
    hash: '#/negocios', route: { section: 'businesses' }, title: 'Luson Negocios', main: 'negocios',
    menu: { label: 'Negocios', icon: 'administration' },
    audience: 'warehouse', tag: 'admin', component: WholesaleBusinessesScreen,
    inert: true,
  },
  {
    // El mostrador mayorista es del Almacén y de nadie más (S5, S17), exactamente como el registro.
    hash: '#/venta-mayorista', route: { section: 'wholesaleSale' }, title: 'Luson Venta mayorista',
    main: 'venta-mayorista', menu: { label: 'Venta mayorista', icon: 'sale' },
    audience: 'warehouse', tag: 'admin', component: WholesaleSaleScreen,
    inert: true,
  },
  {
    // Chatarra y usadas es una sección propia del administrador del almacén (S1, S14): historial de
    // rendiciones cerradas, saldo real, compradores y ventas con contradocumento, sin caja ni ledger.
    hash: '#/chatarra', route: { section: 'chatarra' }, title: 'Luson Chatarra', main: 'chatarra',
    menu: { label: 'Chatarra', icon: 'history' },
    audience: 'warehouse', tag: 'admin', component: ChatarraScreen,
    inert: true,
  },
  {
    // The ledger of every branch is the warehouse's own reading, and read only (S1, S3).
    hash: '#/libro-de-todo', route: { section: 'ledger' }, title: 'Luson Libro de todo', main: 'libro-de-todo',
    menu: { label: 'Libro de todo', icon: 'history' },
    audience: 'warehouse', tag: 'admin', component: LedgerScreen,
    inert: true,
  },
  {
    // The audit of every dispatch is the warehouse's own reading of the transfer cycle, and read
    // only (S1, S10), exactly like the ledger beside it.
    hash: '#/auditoria-despachos', route: { section: 'dispatchAudit' }, title: 'Luson Auditoría de despachos',
    main: 'auditoria-despachos', menu: { label: 'Auditoría de despachos', icon: 'transfer' },
    audience: 'warehouse', tag: 'admin', component: DispatchAuditScreen,
    inert: true,
  },
  {
    // The guarantee section has two sides of the same case: the branch owns it and answers its
    // client (S19), and the warehouse moves the battery through its own factory desk. Both read the
    // branch list before they mount, so a case never names a branch this session cannot see.
    hash: '#/garantias', route: { section: 'warranty' }, title: 'Luson Garantías', main: 'garantias',
    menu: { label: 'Garantías', icon: 'history', badge: 'warranty' },
    audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', branches: ['warehouse', 'branch'],
    component: WarrantyScreen,
    inert: true,
  },
  {
    // The warehouse's stock of used batteries is a screen of that same section (S24): the other
    // reading of the one thing both sides share, with its own hash so a reload lands back on it.
    hash: '#/garantias/usadas', route: { section: 'warranty', screen: 'used-stock' },
    title: 'Luson Garantías', main: 'garantias',
    audience: 'everyone', tag: 'transfer', warehouseTag: 'admin', branches: ['warehouse', 'branch'],
    component: WarrantyScreen,
  },
  {
    // The panel is private to the session that owns it, and its `main` id is the inventory's: the
    // shell's id chain has no case for it, and that is pinned as it is (S6).
    hash: '#/administracion', route: { section: 'administration' }, title: 'Luson Administración',
    main: 'inventario', menu: { label: 'Administración', icon: 'administration' },
    audience: 'administrator', tag: 'admin', private: true, component: AdministrationScreen,
  },
  {
    // The branches tab of the panel is its own screen: the settlement sends the warehouse there when
    // the branch has no commission to settle with.
    hash: '#/administracion/sucursales', route: { section: 'administration', screen: 'branches' },
    title: 'Luson Administración', main: 'inventario',
    audience: 'administrator', tag: 'admin', private: true, component: AdministrationScreen,
  },
  {
    // The password screen shares the inventory's `main` id, like the panel above it.
    hash: '#/mi-contrasena', route: { section: 'password' }, title: 'Luson Mi contraseña', main: 'inventario',
    menu: { label: 'Mi contraseña', icon: 'password' },
    audience: 'everyone', tag: 'password', unready: 'inventory', private: true, component: PasswordScreen,
  },
];

/** The `screen` of a route that holds more than one, as the table states it. */
function screenOf(route: NavigationRoute): string | null {
  return route.section === 'administration' || route.section === 'catalog' || route.section === 'warranty'
    || route.section === 'stock' ? route.screen ?? null : null;
}

/**
 * The entry of one route. A `screen` a section does not state (`#/catalogo/precios` is the
 * catalogue's own hash) resolves to the section's own entry, and a section no entry states is the
 * inventory.
 */
export function entryForRoute(route: NavigationRoute): RouteEntry {
  const screen = screenOf(route);
  const section = ROUTES.filter(entry => entry.route.section === route.section);
  return section.find(entry => screenOf(entry.route) === screen)
    ?? section.find(entry => screenOf(entry.route) === null)
    ?? ROUTES[0];
}

/** The entry that names one hash, if the hash names a screen of this application. */
export function entryForHash(hash: string): RouteEntry | undefined {
  return ROUTES.find(entry => entry.hash === hash);
}

/** The hash a route writes: the transfers list carries its detail id as the one variable tail. */
export function hashOfRoute(route: NavigationRoute): string {
  const entry = entryForRoute(route);
  return route.section === 'transfers' && route.id !== null ? `${entry.hash}/${route.id}` : entry.hash;
}
