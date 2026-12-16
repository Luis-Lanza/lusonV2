import { describe, expect, it } from 'vitest';
import { navigationHash, readNavigation, writeNavigation } from './navigation';

describe('T6 private navigation and existing transfer paths', () => {
  it('roundtrips the branches screen of the panel without private data in the URL', () => {
    writeNavigation({ section: 'administration', screen: 'branches' });
    expect(window.location.hash).toBe('#/administracion/sucursales');
    expect(readNavigation()).toEqual({ section: 'administration', screen: 'branches' });
  });
  it('gives the dedicated ingress entry view its own hash inside the ingresos section', () => {
    expect(navigationHash({ section: 'stock' })).toBe('#/ingresos');
    expect(navigationHash({ section: 'stock', screen: 'new' })).toBe('#/ingresos/nuevo');
    writeNavigation({ section: 'stock', screen: 'new' });
    expect(window.location.hash).toBe('#/ingresos/nuevo');
    expect(readNavigation()).toEqual({ section: 'stock', screen: 'new' });
    // The index stays its own hash, and a path below the entry view is not a screen.
    window.history.replaceState(null, '', '/#/ingresos');
    expect(readNavigation()).toEqual({ section: 'stock' });
    for (const hash of ['/#/ingresos/nuevo/2', '/#/ingresos/otro']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it.each([['administration', '#/administracion'], ['password', '#/mi-contrasena'], ['inventory', '#/inventario'], ['stock', '#/ingresos'], ['catalog', '#/catalogo'], ['sales', '#/ventas'], ['salesHistory', '#/ventas/historial'], ['purchases', '#/compras'], ['metrics', '#/metricas']] as const)('roundtrips %s without private data in the URL', (section, hash) => {
    writeNavigation({ section }); expect(window.location.hash).toBe(hash); expect(readNavigation()).toEqual({ section });
  });
  it('routes the warehouse adjustment history without private data in the URL', () => {
    writeNavigation({ section: 'adjustments' });
    expect(window.location.hash).toBe('#/ajustes');
    expect(readNavigation()).toEqual({ section: 'adjustments' });
    window.history.replaceState(null, '', '/#/ajustes');
    expect(readNavigation()).toEqual({ section: 'adjustments' });
  });
  it('keeps the counter and its history apart, so neither swallows the other', () => {
    expect(navigationHash({ section: 'sales' })).toBe('#/ventas');
    expect(navigationHash({ section: 'salesHistory' })).toBe('#/ventas/historial');
    window.history.replaceState(null, '', '/#/ventas');
    expect(readNavigation()).toEqual({ section: 'sales' });
    window.history.replaceState(null, '', '/#/ventas/historial');
    expect(readNavigation()).toEqual({ section: 'salesHistory' });
    // A path below the history is not a screen of this application.
    window.history.replaceState(null, '', '/#/ventas/historial/7');
    expect(readNavigation()).toEqual({ section: 'inventory' });
  });
  it('keeps purchases on its own hash apart from the counter and its history', () => {
    expect(navigationHash({ section: 'purchases' })).toBe('#/compras');
    window.history.replaceState(null, '', '/#/compras');
    expect(readNavigation()).toEqual({ section: 'purchases' });
    window.history.replaceState(null, '', '/#/compras/7');
    expect(readNavigation()).toEqual({ section: 'inventory' });
  });
  it('gives the branch metrics their own hash apart from Compras and the settlements', () => {
    expect(navigationHash({ section: 'metrics' })).toBe('#/metricas');
    writeNavigation({ section: 'metrics' });
    expect(window.location.hash).toBe('#/metricas');
    expect(readNavigation()).toEqual({ section: 'metrics' });
    // The metrics never swallow a sibling section, and a path below them is not a screen.
    for (const hash of ['/#/metricas/4', '/#/metricas/compras', '/#/compras']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual(hash === '/#/compras' ? { section: 'purchases' } : { section: 'inventory' });
    }
  });
  it('gives the consolidated metrics of every branch a hash of its own', () => {
    expect(navigationHash({ section: 'metricsConsolidated' })).toBe('#/metricas-sucursales');
    writeNavigation({ section: 'metricsConsolidated' });
    expect(window.location.hash).toBe('#/metricas-sucursales');
    expect(readNavigation()).toEqual({ section: 'metricsConsolidated' });
    // The consolidated screen never swallows the branch's own metrics, and neither swallows the other:
    // a path below either is not a screen of this application.
    window.history.replaceState(null, '', '/#/metricas');
    expect(readNavigation()).toEqual({ section: 'metrics' });
    for (const hash of ['/#/metricas-sucursales/2', '/#/metricas-sucursales-sucursal']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it('gives the audit of every dispatch a hash of its own, beside the ledger', () => {
    expect(navigationHash({ section: 'dispatchAudit' })).toBe('#/auditoria-despachos');
    writeNavigation({ section: 'dispatchAudit' });
    expect(window.location.hash).toBe('#/auditoria-despachos');
    expect(readNavigation()).toEqual({ section: 'dispatchAudit' });
    // Neither the audit nor the ledger swallows the other, and a path below either is not a screen.
    window.history.replaceState(null, '', '/#/libro-de-todo');
    expect(readNavigation()).toEqual({ section: 'ledger' });
    for (const hash of ['/#/auditoria-despachos/431', '/#/auditoria-despachos-almacen']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it('gives the warehouse settlement workspace and the branch decision their own hashes', () => {
    expect(navigationHash({ section: 'settlements' })).toBe('#/rendiciones');
    expect(navigationHash({ section: 'settlementDecision' })).toBe('#/rendicion');
    writeNavigation({ section: 'settlements' });
    expect(window.location.hash).toBe('#/rendiciones');
    expect(readNavigation()).toEqual({ section: 'settlements' });
    writeNavigation({ section: 'settlementDecision' });
    expect(window.location.hash).toBe('#/rendicion');
    expect(readNavigation()).toEqual({ section: 'settlementDecision' });
    window.history.replaceState(null, '', '/#/rendiciones');
    expect(readNavigation()).toEqual({ section: 'settlements' });
    window.history.replaceState(null, '', '/#/rendicion');
    expect(readNavigation()).toEqual({ section: 'settlementDecision' });
    // Neither settlement screen swallows the other, and a path below one is not a screen.
    for (const hash of ['/#/rendiciones/2', '/#/rendicion/1', '/#/rendiciones/rendicion']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it('gives the other products catalogue its own hash beside the batteries', () => {
    expect(navigationHash({ section: 'catalog', screen: 'other-products' })).toBe('#/catalogo/otros-productos');
    writeNavigation({ section: 'catalog', screen: 'other-products' });
    expect(window.location.hash).toBe('#/catalogo/otros-productos');
    expect(readNavigation()).toEqual({ section: 'catalog', screen: 'other-products' });
    // The four catalogue screens never swallow each other.
    for (const [hash, route] of [
      ['/#/catalogo', { section: 'catalog' }],
      ['/#/catalogo/baterias', { section: 'catalog', screen: 'batteries' }],
      ['/#/catalogo/otros-productos', { section: 'catalog', screen: 'other-products' }],
      ['/#/catalogo/proveedores', { section: 'catalog', screen: 'suppliers' }],
    ] as const) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual(route);
    }
    // A path below the products screen is not a screen of this application.
    for (const hash of ['/#/catalogo/otros-productos/2', '/#/catalogo/otros']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it('gives the warehouse suppliers their own catalogue hash', () => {
    expect(navigationHash({ section: 'catalog', screen: 'suppliers' })).toBe('#/catalogo/proveedores');
    writeNavigation({ section: 'catalog', screen: 'suppliers' });
    expect(window.location.hash).toBe('#/catalogo/proveedores');
    expect(readNavigation()).toEqual({ section: 'catalog', screen: 'suppliers' });
    // The suppliers never swallow a sibling screen, and a path below them is not a screen.
    for (const hash of ['/#/catalogo/proveedores/2', '/#/catalogo/proveedor']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it('gives the branch guarantee tray its own hash, apart from the rest of its sections', () => {
    expect(navigationHash({ section: 'warranty' })).toBe('#/garantias');
    writeNavigation({ section: 'warranty' });
    expect(window.location.hash).toBe('#/garantias');
    expect(readNavigation()).toEqual({ section: 'warranty' });
    // The tray never swallows a sibling section, and a path below it is not a screen.
    for (const hash of ['/#/garantias/4', '/#/garantias/casos', '/#/ventas']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual(hash === '/#/ventas' ? { section: 'sales' } : { section: 'inventory' });
    }
  });
  it('gives the warehouse stock of used batteries its own hash inside the guarantee section', () => {
    expect(navigationHash({ section: 'warranty', screen: 'used-stock' })).toBe('#/garantias/usadas');
    writeNavigation({ section: 'warranty', screen: 'used-stock' });
    expect(window.location.hash).toBe('#/garantias/usadas');
    expect(readNavigation()).toEqual({ section: 'warranty', screen: 'used-stock' });
    // The desk stays the section's own hash, and a path below the stock is not a screen either.
    expect(navigationHash({ section: 'warranty' })).toBe('#/garantias');
    window.history.replaceState(null, '', '/#/garantias');
    expect(readNavigation()).toEqual({ section: 'warranty' });
    window.history.replaceState(null, '', '/#/garantias/usadas/2');
    expect(readNavigation()).toEqual({ section: 'inventory' });
  });
  it('gives the wholesale sale desk a hash of its own beside the business registry', () => {
    expect(navigationHash({ section: 'wholesaleSale' })).toBe('#/venta-mayorista');
    writeNavigation({ section: 'wholesaleSale' });
    expect(window.location.hash).toBe('#/venta-mayorista');
    expect(readNavigation()).toEqual({ section: 'wholesaleSale' });
    // The desk never swallows the registry, and a path below it is not a screen.
    window.history.replaceState(null, '', '/#/negocios');
    expect(readNavigation()).toEqual({ section: 'businesses' });
    for (const hash of ['/#/venta-mayorista/3', '/#/venta-mayorista-negocios']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it('gives the warehouse business registry a hash of its own', () => {
    expect(navigationHash({ section: 'businesses' })).toBe('#/negocios');
    writeNavigation({ section: 'businesses' });
    expect(window.location.hash).toBe('#/negocios');
    expect(readNavigation()).toEqual({ section: 'businesses' });
    // The registry never swallows a sibling section, and a path below it is not a screen.
    window.history.replaceState(null, '', '/#/catalogo');
    expect(readNavigation()).toEqual({ section: 'catalog' });
    for (const hash of ['/#/negocios/3', '/#/negocio']) {
      window.history.replaceState(null, '', hash);
      expect(readNavigation()).toEqual({ section: 'inventory' });
    }
  });
  it('preserves list/detail navigation and malformed-path refusal', () => {
    expect(navigationHash({ section: 'transfers', id: null })).toBe('#/transferencias');
    writeNavigation({ section: 'transfers', id: '9007199254740993' });
    expect(readNavigation()).toEqual({ section: 'transfers', id: '9007199254740993' });
    window.history.replaceState(null, '', '/#/transferencias/not-an-id');
    expect(readNavigation()).toEqual({ section: 'inventory' });
  });
});
