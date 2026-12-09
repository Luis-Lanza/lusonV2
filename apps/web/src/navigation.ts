import { transferDetailPath } from './transferModel';

export type NavigationRoute = { section: 'inventory' } | { section: 'administration'; screen?: 'branches' } | { section: 'password' } | { section: 'stock' } | { section: 'adjustments' } | { section: 'catalog'; screen?: 'prices' | 'batteries' | 'other-products' | 'suppliers' } | { section: 'sales' } | { section: 'salesHistory' } | { section: 'proformas' } | { section: 'proformasHistory' } | { section: 'purchases' } | { section: 'cash' } | { section: 'metrics' } | { section: 'metricsConsolidated' } | { section: 'ledger' } | { section: 'businesses' } | { section: 'wholesaleSale' } | { section: 'dispatchAudit' } | { section: 'warranty'; screen?: 'used-stock' } | { section: 'settlements' } | { section: 'settlementDecision' } | { section: 'transfers'; id: string | null };

export function readNavigation(): NavigationRoute {
  const hash = window.location.hash;
  if (hash === '#/administracion') return { section: 'administration' };
  // The branches tab of the panel is its own screen: the settlement sends the warehouse there
  // when the branch has no commission to settle with.
  if (hash === '#/administracion/sucursales') return { section: 'administration', screen: 'branches' };
  if (hash === '#/mi-contrasena') return { section: 'password' };
  if (hash === '#/ingresos') return { section: 'stock' };
  if (hash === '#/ajustes') return { section: 'adjustments' };
  // The catalogue holds four screens of the same section: its price matrix, which
  // stays at the section's own hash, the battery catalogue, the other products and
  // the suppliers of the warehouse.
  if (hash === '#/catalogo/baterias') return { section: 'catalog', screen: 'batteries' };
  if (hash === '#/catalogo/otros-productos') return { section: 'catalog', screen: 'other-products' };
  if (hash === '#/catalogo/proveedores') return { section: 'catalog', screen: 'suppliers' };
  if (hash === '#/catalogo') return { section: 'catalog' };
  // The branch counter and its history: two screens of their own, reached from the sidebar.
  if (hash === '#/ventas') return { section: 'sales' };
  if (hash === '#/ventas/historial') return { section: 'salesHistory' };
  // The quote document and its history: two screens of their own, reached from the sidebar,
  // and the same two destinations for a branch and for the warehouse (S1, S5, S14).
  if (hash === '#/proformas') return { section: 'proformas' };
  if (hash === '#/proformas/historial') return { section: 'proformasHistory' };
  // Compras is a section of its own: used batteries and scrap, never part of a sale.
  if (hash === '#/compras') return { section: 'purchases' };
  // Caja is the operational drawer of the branch: its own section, never a query of the settlement.
  if (hash === '#/caja') return { section: 'cash' };
  // The metrics of the branch are cut by settlement period, so they are a section of their own and
  // never a query of the settlement screen.
  if (hash === '#/metricas') return { section: 'metrics' };
  // The administrator reads every branch at once, which is another question than one branch's own
  // periods: the consolidated screen is a section of its own, with its own hash and its own gate (S1, S10).
  if (hash === '#/metricas-sucursales') return { section: 'metricsConsolidated' };
  // The ledger of every branch is a reading of its own, and the administrator's: its own hash and its own
  // gate, beside the consolidated metrics and never inside them (S1, S7).
  if (hash === '#/libro-de-todo') return { section: 'ledger' };
  // El registro de negocios de la venta mayorista: del Almacén y de nadie más (S7, S17), con su propio
  // hash, y una pantalla que ninguna sucursal ve en su barra lateral.
  if (hash === '#/negocios') return { section: 'businesses' };
  // El mostrador mayorista del Almacén: su propio hash, al lado del registro de negocios, y una
  // pantalla que ninguna sucursal ve en su barra lateral ni alcanza con un hash escrito (S5, S17).
  if (hash === '#/venta-mayorista') return { section: 'wholesaleSale' };
  // The audit of every dispatch is the warehouse's own reading of the transfer cycle, and read only: its own
  // hash beside the ledger's, and its own gate (S1, S10).
  if (hash === '#/auditoria-despachos') return { section: 'dispatchAudit' };
  // The two settlement screens live in the hash like every other section: the warehouse
  // workspace and the branch decision, each behind its own identity gate.
  // The guarantee tray of the branch: its own section, never a query of the counter or the settlement.
  // The warehouse's stock of used batteries is a screen of that same section (S24): it is the other
  // reading of the one thing both sides share, and it has its own hash so a reload lands back on it.
  if (hash === '#/garantias/usadas') return { section: 'warranty', screen: 'used-stock' };
  if (hash === '#/garantias') return { section: 'warranty' };
  if (hash === '#/rendiciones') return { section: 'settlements' };
  if (hash === '#/rendicion') return { section: 'settlementDecision' };
  if (hash === '#/transferencias') return { section: 'transfers', id: null };
  const match = /^#\/transferencias\/([^/]+)$/.exec(hash);
  if (match) {
    try {
      transferDetailPath(match[1]);
      return { section: 'transfers', id: match[1] };
    } catch { /* Invalid routes never become API requests. */ }
  }
  return { section: 'inventory' };
}

export function navigationHash(route: NavigationRoute): string {
  if (route.section === 'administration') return route.screen === 'branches' ? '#/administracion/sucursales' : '#/administracion';
  if (route.section === 'password') return '#/mi-contrasena';
  if (route.section === 'inventory') return '#/inventario';
  if (route.section === 'stock') return '#/ingresos';
  if (route.section === 'adjustments') return '#/ajustes';
  if (route.section === 'catalog') {
    return route.screen === 'batteries' ? '#/catalogo/baterias'
      : route.screen === 'other-products' ? '#/catalogo/otros-productos'
        : route.screen === 'suppliers' ? '#/catalogo/proveedores' : '#/catalogo';
  }
  if (route.section === 'sales') return '#/ventas';
  if (route.section === 'salesHistory') return '#/ventas/historial';
  if (route.section === 'proformas') return '#/proformas';
  if (route.section === 'proformasHistory') return '#/proformas/historial';
  if (route.section === 'purchases') return '#/compras';
  if (route.section === 'cash') return '#/caja';
  if (route.section === 'metrics') return '#/metricas';
  if (route.section === 'metricsConsolidated') return '#/metricas-sucursales';
  if (route.section === 'ledger') return '#/libro-de-todo';
  if (route.section === 'businesses') return '#/negocios';
  if (route.section === 'wholesaleSale') return '#/venta-mayorista';
  if (route.section === 'dispatchAudit') return '#/auditoria-despachos';
  if (route.section === 'warranty') return route.screen === 'used-stock' ? '#/garantias/usadas' : '#/garantias';
  if (route.section === 'settlements') return '#/rendiciones';
  if (route.section === 'settlementDecision') return '#/rendicion';
  return '#/transferencias' + (route.id === null ? '' : '/' + route.id);
}

export function writeNavigation(route: NavigationRoute, replace = false) {
  const hash = navigationHash(route);
  if (window.location.hash !== hash) window.history[replace ? 'replaceState' : 'pushState'](null, '', hash);
}
