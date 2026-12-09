import { readNavigation, writeNavigation, type NavigationRoute } from './navigation';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Brand, Icon } from './icons';
import { groupItems } from './model';
import { validTransferLocation } from './transferModel';
import type { Item } from './model';
import { useInventory, type Controller } from './useInventory';
import { useTransfers } from './useTransfers';
import { useWarrantyPending } from './useWarrantyPending';
import TransferCreation from './TransferCreation';
import TransferPending, { transferViewOwner } from './TransferPending';
import { createTransferRecovery } from './transferRecovery';
import AccountAdministration from './AccountAdministration';
import PasswordChange from './PasswordChange';
import StockEntry from './StockEntry';
import StockAdjustment from './StockAdjustment';
import ClosingWorkspace from './ClosingWorkspace';
import ClosingDecision from './ClosingDecision';
import CatalogPrices from './CatalogPrices';
import CatalogBatteries from './CatalogBatteries';
import CatalogOtherProducts from './CatalogOtherProducts';
import CatalogSuppliers from './CatalogSuppliers';
import CashCategories from './CashCategories';
import CatalogSectionBoundary from './CatalogSectionBoundary';
import PointOfSale, { SalesSectionBoundary, salesHistoryFailureMessage } from './PointOfSale';
import SalesHistory from './SalesHistory';
import Proformas from './Proformas';
import ProformaHistory from './ProformaHistory';
import Purchases from './Purchases';
import Cash from './Cash';
import Metrics from './Metrics';
import MetricsConsolidated from './MetricsConsolidated';
import Ledger from './Ledger';
import WholesaleBusinesses from './WholesaleBusinesses';
import WholesaleSale from './WholesaleSale';
import WarehouseTransferAudit from './WarehouseTransferAudit';
import WarrantyCases from './WarrantyCases';
import WarehouseWarrantySection from './WarehouseWarrantySection';

function Login({ state }: { state: Controller }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const userInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (state.focusLogin) userInput.current?.focus(); }, [state.focusLogin]);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (state.authBusy) return;
    const submitted = password;
    setPassword(''); setVisible(false);
    void state.login(username, submitted);
  }
  return <div className="login-page">
    <header className="login-header"><Brand /><span className="internal"><i />Sistema Interno</span></header>
    <main className="login-main">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-intro"><span className="logo">L</span><h1 id="login-title">Iniciar sesión</h1><p>Acceso para personal autorizado</p></div>
        <form onSubmit={submit} aria-busy={state.authBusy}>
          <label htmlFor="username">Usuario</label>
          <input ref={userInput} id="username" name="username" autoComplete="username" placeholder="Ingresá tu usuario" required value={username} onChange={e => setUsername(e.target.value)} />
          <label htmlFor="password">Contraseña</label>
          <div className="password-field"><input id="password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" placeholder="Ingresá tu contraseña" required value={password} onChange={e => setPassword(e.target.value)} />
            <button type="button" className="eye" aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'} aria-pressed={visible} onClick={() => setVisible(v => !v)}><Icon name="eye" /></button></div>
          <div className="login-notice"><Icon name="info" /><p>Tu cuenta tiene una ubicación asignada según el perfil operativo registrado.</p></div>
          {state.authNotice && <p className="message" role="status">{state.authNotice}</p>}
          {state.formError && <p className="message" role="alert">{state.formError}</p>}
          {state.authBusy && <p className="message" role="status">Verificando sesión…</p>}
          {!state.session && !state.authBusy && <button type="button" className="refresh" onClick={() => void state.retrySession()}>Reintentar conexión</button>}
          <button className="primary login-submit" type="submit" disabled={state.authBusy || !state.session}>Iniciar sesión<Icon name="arrow" /></button>
        </form>
      </section>
    </main>
    <footer className="login-footer"><span>Luson Baterías • Plataforma Operativa de Inventario y Transferencias</span><span>Uso interno restringido</span></footer>
  </div>;
}
function Available({ item }: { item: Item }) {
  return <span className={item.available === 0n ? 'available zero' : 'available'}>{item.available.toString()}{item.available === 0n && <small className="badge">Sin disponible</small>}</span>;
}
function Cards({ items }: { items: Item[] }) {
  return <div className="cards">{groupItems(items).map(group => {
    const first = group[0];
    return <article className="product-card" key={first.catalog_entry_id} data-catalog-entry-id={first.catalog_entry_id} data-kind={first.kind}>
      <header><h2><i />{first.name}</h2><small className="badge">{group.length} {group.length === 1 ? 'variante' : 'variantes'}</small></header>
      <div className="variants">{group.map(item => <div className="variant" key={item.variant_id} data-variant-id={item.variant_id}>
        <div className="variant-top"><div className="detail-label"><strong className="detail">{item.detail === item.name ? '' : item.detail}</strong>{item.kind === 'other' && <span className="tag">Otro producto</span>}</div><div className="quantity"><small>Disponibles</small><Available item={item} /></div></div>
        <div className="variant-bottom"><span>Existencias: <b>{item.existing.toString()}</b></span><span>Reservadas: <b>{item.reserved.toString()}</b></span></div>
      </div>)}</div>
    </article>;
  })}</div>;
}
const kindOptions = [['all', 'Todas'], ['battery', 'Baterías'], ['other', 'Otros productos']] as const;
function Pager({ state }: { state: Controller }) {
  const { data, query } = state;
  const total = data?.total_variants ?? 0;
  const first = data?.items.length ? (data.page - 1) * data.page_size + 1 : 0;
  const last = data?.items.length ? first + data.items.length - 1 : 0;
  return <footer className="pager">
    <span className="range" aria-live="polite">{data ? <>Mostrando <strong>{first}–{last}</strong> de <strong>{total}</strong> variantes</> : state.loading ? 'Consultando variantes…' : 'Sin resultados cargados.'}</span>
    <div className="page-controls"><label htmlFor="page-size">Filas por página</label><select id="page-size" value={query.size} disabled={state.authBusy} onChange={e => state.change({ size: Number(e.target.value) })}>{[10, 25, 50].map(n => <option key={n} value={n}>{n}</option>)}</select>
      <button type="button" aria-label="Página anterior" disabled={!data || query.page <= 1 || state.authBusy} onClick={() => state.change({ page: query.page - 1 }, true)}>‹<span>Anterior</span></button>
      <span className="current-page" aria-current="page">{query.page}</span>
      <button type="button" aria-label="Página siguiente" disabled={!data || query.page * query.size >= total || query.page >= 1000000 || state.authBusy} onClick={() => state.change({ page: query.page + 1 }, true)}><span>Siguiente</span>›</button>
    </div>
  </footer>;
}
function Navigation({ mobile = false, transfers, disabled, actionCount, countUnavailable, warrantyCount, warrantyUnavailable, onInventory, onPending, privateSection, admin, onAdmin, onPassword, stock, stockActive, onStock, adjustments, adjustmentsActive, onAdjustments, catalog, catalogActive, onCatalog, settlements, settlementsActive, onSettlements, settlementDecision, settlementDecisionActive, onSettlementDecision, sales, salesActive, onSales, salesHistory, salesHistoryActive, onSalesHistory, proformas, proformasActive, onProformas, proformasHistory, proformasHistoryActive, onProformasHistory, purchases, purchasesActive, onPurchases, cash, cashActive, onCash, metrics, metricsActive, onMetrics, metricsConsolidated, metricsConsolidatedActive, onMetricsConsolidated, ledger, ledgerActive, onLedger, businesses, businessesActive, onBusinesses, wholesaleSale, wholesaleSaleActive, onWholesaleSale, dispatchAudit, dispatchAuditActive, onDispatchAudit, warranty, warrantyActive, onWarranty }: {
  mobile?: boolean; transfers: boolean; disabled: boolean; actionCount: string | null; countUnavailable: boolean;
  warrantyCount: string | null; warrantyUnavailable: boolean;
  onInventory: () => void; onPending: () => void; privateSection?: string; admin: boolean;
  onAdmin: () => void; onPassword: () => void; stock: boolean; stockActive: boolean; onStock: () => void;
  adjustments: boolean; adjustmentsActive: boolean; onAdjustments: () => void;
  catalog: boolean; catalogActive: boolean; onCatalog: () => void;
  settlements: boolean; settlementsActive: boolean; onSettlements: () => void;
  settlementDecision: boolean; settlementDecisionActive: boolean; onSettlementDecision: () => void;
  sales: boolean; salesActive: boolean; onSales: () => void;
  salesHistory: boolean; salesHistoryActive: boolean; onSalesHistory: () => void;
  proformas: boolean; proformasActive: boolean; onProformas: () => void;
  proformasHistory: boolean; proformasHistoryActive: boolean; onProformasHistory: () => void;
  purchases: boolean; purchasesActive: boolean; onPurchases: () => void;
  cash: boolean; cashActive: boolean; onCash: () => void;
  metrics: boolean; metricsActive: boolean; onMetrics: () => void;
  metricsConsolidated: boolean; metricsConsolidatedActive: boolean;
  onMetricsConsolidated: () => void;
  ledger: boolean; ledgerActive: boolean; onLedger: () => void;
  businesses: boolean; businessesActive: boolean; onBusinesses: () => void;
  wholesaleSale: boolean; wholesaleSaleActive: boolean; onWholesaleSale: () => void;
  dispatchAudit: boolean; dispatchAuditActive: boolean; onDispatchAudit: () => void;
  warranty: boolean; warrantyActive: boolean; onWarranty: () => void;
}) {
  const statusID = mobile ? 'mobile-transfer-count' : 'desktop-transfer-count';
  const countStatus = actionCount !== null ? `Acciones requeridas: ${actionCount}`
    : countUnavailable ? 'Contador de acciones no disponible.' : 'Consultando acciones requeridas…';
  // The same badge, the same unknown/zero treatment and the same spoken status as transfers, for the
  // section that tells this side how many cases wait for it (S19).
  const warrantyStatusID = mobile ? 'mobile-warranty-count' : 'desktop-warranty-count';
  const warrantyStatus = warrantyCount !== null ? `Casos de garantía que esperan tu acción: ${warrantyCount}`
    : warrantyUnavailable ? 'Contador de casos de garantía no disponible.' : 'Consultando casos de garantía…';
  return <nav className={mobile ? 'bottom-nav' : 'side-nav'} aria-label={mobile ? 'Navegación móvil' : 'Navegación principal'}>
    <a href="#inventario" aria-current={!transfers && !privateSection && !stockActive && !adjustmentsActive && !catalogActive && !settlementsActive && !settlementDecisionActive && !salesActive && !salesHistoryActive && !proformasActive && !proformasHistoryActive && !purchasesActive && !cashActive && !metricsActive && !metricsConsolidatedActive && !ledgerActive && !businessesActive && !wholesaleSaleActive && !dispatchAuditActive && !warrantyActive ? 'page' : undefined} aria-disabled={disabled} onClick={event => { event.preventDefault(); if (!disabled) onInventory(); }}><Icon name="inventory" /><span>Inventario</span></a>
    <button type="button" disabled={disabled} aria-current={transfers ? 'page' : undefined} aria-describedby={statusID} onClick={onPending}><Icon name="transfer" /><span>Transferencias</span>
      <span className={'transfer-action-badge' + (actionCount === null ? ' unknown' : actionCount === '0' ? ' zero' : '')} aria-hidden="true">{actionCount ?? (countUnavailable ? '—' : '…')}</span>
    </button>
    {stock && <button type="button" disabled={disabled} aria-current={stockActive ? 'page' : undefined} onClick={onStock}><Icon name="warehouse" /><span>Ingresos</span></button>}
    {adjustments && <button type="button" disabled={disabled} aria-current={adjustmentsActive ? 'page' : undefined} onClick={onAdjustments}><Icon name="adjustment" /><span>Ajustes</span></button>}
    {catalog && <button type="button" disabled={disabled} aria-current={catalogActive ? 'page' : undefined} onClick={onCatalog}><Icon name="catalog" /><span>Catálogo</span></button>}
    {settlements && <button type="button" disabled={disabled} aria-current={settlementsActive ? 'page' : undefined} onClick={onSettlements}><Icon name="history" /><span>Rendiciones</span></button>}
    {settlementDecision && <button type="button" disabled={disabled} aria-current={settlementDecisionActive ? 'page' : undefined} onClick={onSettlementDecision}><Icon name="history" /><span>Rendición de cuentas</span></button>}
    {sales && <button type="button" disabled={disabled} aria-current={salesActive ? 'page' : undefined} onClick={onSales}><Icon name="sale" /><span>Punto de venta</span></button>}
    {salesHistory && <button type="button" disabled={disabled} aria-current={salesHistoryActive ? 'page' : undefined} onClick={onSalesHistory}><Icon name="history" /><span>Historial de ventas</span></button>}
    {proformas && <button type="button" disabled={disabled} aria-current={proformasActive ? 'page' : undefined} onClick={onProformas}><Icon name="sale" /><span>Proformas</span></button>}
    {proformasHistory && <button type="button" disabled={disabled} aria-current={proformasHistoryActive ? 'page' : undefined} onClick={onProformasHistory}><Icon name="history" /><span>Historial de proformas</span></button>}
    {purchases && <button type="button" disabled={disabled} aria-current={purchasesActive ? 'page' : undefined} onClick={onPurchases}><Icon name="sale" /><span>Compras</span></button>}
    {cash && <button type="button" disabled={disabled} aria-current={cashActive ? 'page' : undefined} onClick={onCash}><Icon name="sale" /><span>Caja</span></button>}
    {metrics && <button type="button" disabled={disabled} aria-current={metricsActive ? 'page' : undefined} onClick={onMetrics}><Icon name="metrics" /><span>Métricas</span></button>}
    {metricsConsolidated && <button type="button" disabled={disabled} aria-current={metricsConsolidatedActive ? 'page' : undefined} onClick={onMetricsConsolidated}><Icon name="metrics" /><span>Métricas de sucursales</span></button>}
    {businesses && <button type="button" disabled={disabled} aria-current={businessesActive ? 'page' : undefined} onClick={onBusinesses}><Icon name="administration" /><span>Negocios</span></button>}
    {wholesaleSale && <button type="button" disabled={disabled} aria-current={wholesaleSaleActive ? 'page' : undefined} onClick={onWholesaleSale}><Icon name="sale" /><span>Venta mayorista</span></button>}
    {ledger && <button type="button" disabled={disabled} aria-current={ledgerActive ? 'page' : undefined} onClick={onLedger}><Icon name="history" /><span>Libro de todo</span></button>}
    {dispatchAudit && <button type="button" disabled={disabled} aria-current={dispatchAuditActive ? 'page' : undefined} onClick={onDispatchAudit}><Icon name="transfer" /><span>Auditoría de despachos</span></button>}
    {warranty && <button type="button" disabled={disabled} aria-current={warrantyActive ? 'page' : undefined} aria-describedby={warrantyStatusID} onClick={onWarranty}><Icon name="history" /><span>Garantías</span>
      <span className={'transfer-action-badge' + (warrantyCount === null ? ' unknown' : warrantyCount === '0' ? ' zero' : '')} aria-hidden="true">{warrantyCount ?? (warrantyUnavailable ? '—' : '…')}</span>
    </button>}
    {admin && <button type="button" disabled={disabled} aria-current={privateSection === 'administration' ? 'page' : undefined} onClick={onAdmin}><Icon name="administration" /><span>Administración</span></button>}
    <button type="button" disabled={disabled} aria-current={privateSection === 'password' ? 'page' : undefined} onClick={onPassword}><Icon name="password" /><span>Mi contraseña</span></button>
    <span id={statusID} className="sr-only" role="status">{countStatus}</span>
    <span id={warrantyStatusID} className="sr-only" role="status">{warrantyStatus}</span>
  </nav>;
}
// The catalogue holds five screens of one section: the price matrix, the battery
// catalogue, the other products, the warehouse suppliers and the cash motives. All are gated by the
// same warehouse authority and remounted per owner, so a rotated session cannot
// publish any of them into a newer session.
function CatalogScreens({ owner, csrf, brands, screen, onScreen }: {
  owner: string; csrf: string; brands: readonly string[]; screen: 'prices' | 'batteries' | 'other-products' | 'suppliers';
  onScreen: (screen: 'prices' | 'batteries' | 'other-products' | 'suppliers') => void;
}) {
  // «Motivos de caja» is the fifth screen of this registry. Its own hash is not part of the
  // published navigation, so it lives here as a local tab: any hashed screen (a click, a typed
  // hash or the browser's back) closes it instead of drawing it over another screen.
  const [cashMotives, setCashMotives] = useState(false);
  useEffect(() => { setCashMotives(false); }, [screen]);
  const select = (target: 'prices' | 'batteries' | 'other-products' | 'suppliers') => {
    setCashMotives(false);
    onScreen(target);
  };
  const pressed = (target: 'prices' | 'batteries' | 'other-products' | 'suppliers') =>
    !cashMotives && screen === target;
  return <>
    <div className="admin-tabs" role="group" aria-label="Secciones del catálogo">
      <button type="button" aria-pressed={pressed('prices')} onClick={() => select('prices')}>Precios</button>
      <button type="button" aria-pressed={pressed('batteries')} onClick={() => select('batteries')}>Baterías</button>
      <button type="button" aria-pressed={pressed('other-products')} onClick={() => select('other-products')}>Otros productos</button>
      <button type="button" aria-pressed={pressed('suppliers')} onClick={() => select('suppliers')}>Proveedores</button>
      <button type="button" aria-pressed={cashMotives} onClick={() => setCashMotives(true)}>Motivos de caja</button>
    </div>
    {cashMotives
      ? <CashCategories key={`catalog-cash-motives-${owner}`} csrf={csrf} />
      : screen === 'batteries'
        ? <CatalogBatteries key={`catalog-batteries-${owner}`} csrf={csrf} />
        : screen === 'other-products'
          ? <CatalogOtherProducts key={`catalog-other-products-${owner}`} csrf={csrf} />
          : screen === 'suppliers'
            ? <CatalogSuppliers key={`catalog-suppliers-${owner}`} csrf={csrf} />
            : <CatalogPrices key={owner} csrf={csrf} brands={brands} />}
  </>;
}
// Exported for the hook-order test: App can never mount this with an unauthenticated
// controller, so the invariant is only reachable by rendering the shell directly.
export function InventoryView({ state, recovery }: { state: Controller; recovery: ReturnType<typeof createTransferRecovery> }) {
  // Every hook below runs unconditionally. The authentication gate must stay after the
  // last hook: an identity change must never alter the hook order of this component.
  const [creationRequested, setCreation] = useState(false);
  const ownerTag = transferViewOwner(state.getTransferAuthority());
  // Independent from Pending's lane: overlapping reads and differing snapshots are intentional.
  const shellTransfers = useTransfers({ controller: state, countsEnabled: ownerTag !== null });
  const counts = shellTransfers.counts;
  const countUnavailable = ownerTag !== null && !!shellTransfers.countsError;
  const actionCount = ownerTag !== null && counts && !shellTransfers.countsBusy && !countUnavailable
    ? counts.action_count.toString() : null;
  // The guarantee section notifies the same way transfers do: the cases waiting for this side, read
  // again on the warranty invalidation and honest when the count cannot be known (S19).
  const warrantyPending = useWarrantyPending({ controller: state, enabled: ownerTag !== null });
  const warrantyCount = ownerTag !== null && warrantyPending.actionCount !== null
    ? warrantyPending.actionCount.toString() : null;
  const warrantyUnavailable = ownerTag !== null && warrantyPending.unavailable;
  const [creationOwner, setCreationOwner] = useState<string | null>(null);
  const creation = creationRequested && creationOwner === ownerTag && ownerTag !== null;
  const [route, setRoute] = useState<NavigationRoute>(readNavigation);
  const routeOwner = useRef(ownerTag);
  function changeRoute(next: NavigationRoute) {
    writeNavigation(next); setRoute(next);
  }
  useEffect(() => {
    // An identity change must not carry private navigation into another session.
    if (routeOwner.current !== null && routeOwner.current !== ownerTag) {
      const next = { section: 'inventory' } as const;
      writeNavigation(next, true); setRoute(next);
    }
    routeOwner.current = ownerTag;
  }, [ownerTag]);
  useEffect(() => {
    const restore = () => {
      const latest = transferViewOwner(state.getTransferAuthority());
      if (!ownerTag || latest !== ownerTag || creation || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') {
        writeNavigation(route, true); return;
      }
      setRoute(readNavigation());
    };
    window.addEventListener('popstate', restore);
    window.addEventListener('hashchange', restore);
    return () => {
      window.removeEventListener('popstate', restore);
      window.removeEventListener('hashchange', restore);
    };
  }, [ownerTag, creation, route, recovery, state.getTransferAuthority]);
  const [narrow, setNarrow] = useState(() => window.matchMedia?.('(max-width: 767px)').matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 767px)');
    if (!media) return;
    const update = () => setNarrow(media.matches);
    update(); media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  // Last hook above. Everything below may depend on the authenticated identity.
  if (!state.session?.authenticated) return null;
  const { identity } = state.session;
  const { metadata, query, data } = state;
  const warehouse = identity.location.id === 1;
  // Cada local corrige lo que cuenta (S36): la sucursal es la otra mitad del mismo acto, así
  // que se deriva una vez acá, antes de las secciones que necesitan cualquiera de los dos lados.
  const branch = identity.location.id > 1;
  const adminOwner = state.privateOwner('admin');
  const passwordOwner = state.privateOwner('password');
  // Ingress is a warehouse-only surface: account 1 is the only identity assigned to
  // location 1. The adjustment is not: the document belongs to the caller's own location
  // (S36), so the warehouse and every branch reach the same screen for their own stock.
  // The gate is no longer the warehouse's and it is not unconditional either: only a
  // location this installation holds reaches the section, and the screen itself stays
  // fenced by the session tag (a completed password change), which is the server's own
  // rule for who counts. Every other section keeps its side untouched.
  const adjustmentLocation = validTransferLocation(identity.location.id);
  const stock = warehouse && route.section === 'stock';
  const adjustments = adjustmentLocation && route.section === 'adjustments';
  // The settlement of a branch is the warehouse's own work (S1, S2, S14): a branch identity
  // never sees the section and never reaches it with a typed hash. Both settlement screens are
  // routes like every other section, so a reload lands back on the same one.
  const settlements = warehouse && route.section === 'settlements';
  const catalog = warehouse && route.section === 'catalog';
  // The catalogue's four screens: its own hash opens the price matrix.
  const catalogScreen: 'prices' | 'batteries' | 'other-products' | 'suppliers'
    = catalog && (route.screen === 'batteries' || route.screen === 'other-products'
      || route.screen === 'suppliers') ? route.screen : 'prices';
  // The counter and its history are branch-only surfaces (S1): the warehouse (account 1,
  // location 1) neither sees them in the sidebar nor reaches them with a typed hash.
  // The branch decides the settlement of its own branch and nothing else: the screen reads
  // its own history and never offers a settlement it could not answer.
  const settlementDecision = branch && route.section === 'settlementDecision';
  const sales = branch && route.section === 'sales';
  const salesHistory = branch && route.section === 'salesHistory';
  // The quote document and its history are the two authorities' own screens (S1, S14): a clerk
  // quotes its branch and reads its history, the warehouse quotes the branch it names and reads
  // every branch. The route is the same for both; the render below decides who may open it.
  const proformas = route.section === 'proformas';
  const proformasHistory = route.section === 'proformasHistory';
  // Purchases is branch-only too, and never part of a sale (S1, S8).
  const purchases = branch && route.section === 'purchases';
  // The operational drawer is the branch's own till, so it is branch-only like Compras (S8, S12).
  const cash = branch && route.section === 'cash';
  // The metrics of the branch publish one branch: its own. The warehouse consolidated read belongs
  // to another vertical, so this identity never sees the section nor reaches it with a typed hash.
  const metrics = branch && route.section === 'metrics';
  // The consolidated read is the warehouse's own comparison of every branch (S1, S8, S10): a branch
  // neither sees it in the sidebar nor reaches it with a typed hash, and the warehouse's administrator is
  // the only identity that reads it.
  const consolidatedMetrics = warehouse && route.section === 'metricsConsolidated';
  // The ledger of every branch is the warehouse's own reading too, and read only (S1, S3): a branch neither
  // sees it in the sidebar nor reaches it with a typed hash, and no line of it writes anything.
  const ledger = warehouse && route.section === 'ledger';
  // El registro de negocios de la venta mayorista es del Almacén y de nadie más (S7, S17): una sucursal
  // no lo ve en la barra lateral ni lo alcanza con un hash escrito.
  const businesses = warehouse && route.section === 'businesses';
  // El mostrador mayorista es del Almacén y de nadie más (S5, S17): una sucursal no lo ve en la
  // barra lateral ni lo alcanza con un hash escrito.
  const wholesaleSale = warehouse && route.section === 'wholesaleSale';
  // The audit of every dispatch is the warehouse's own reading of the transfer cycle, and read only (S1,
  // S10): a branch neither sees it in the sidebar nor reaches it with a typed hash, exactly like the ledger
  // beside it.
  const dispatchAudit = warehouse && route.section === 'dispatchAudit';
  // The guarantee section has two sides of the same case: the branch owns it and answers its client
  // (S19), and the warehouse moves the battery through its own factory desk. Neither reaches the
  // other's acts: the section is gated per identity, like every other warehouse/branch pair.
  const warranty = (branch || warehouse) && route.section === 'warranty';
  // The warehouse's side of the guarantee has two screens of its own: the factory desk and the derived
  // stock of used batteries (S24). A branch never reaches either of them: its side is the tray.
  const usedStock = warehouse && route.section === 'warranty' && route.screen === 'used-stock';
  const session = state.session;
  const csrf = session !== null && session.authenticated ? session.csrf_token : '';
  const administration = route.section === 'administration' && adminOwner !== null;
  const password = route.section === 'password' && passwordOwner !== null;
  const privateSection = administration ? 'administration' : password ? 'password' : undefined;
  const pending = ownerTag !== null && route.section === 'transfers';
  const transfers = pending || creation;
  const creationAvailable = !state.authBusy && !!metadata && !!ownerTag
    && recovery.getCurrent(state.getTransferAuthority)?.phase !== 'inFlight';
  function openCreation() {
    const authority = state.getTransferAuthority();
    const latest = transferViewOwner(authority);
    if (!creationAvailable || creation || !latest || latest !== ownerTag || !authority.session?.authenticated
      || !validTransferLocation(authority.session.identity.location.id)
      || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') return;
    setCreationOwner(latest); setCreation(true);
  }
  function returnToTransfers() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (!latest || latest !== ownerTag || latest !== creationOwner
      || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') return;
    setCreation(false); changeRoute({ section: 'transfers', id: null });
  }
  function navigate(toPending: boolean) {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (!latest || latest !== ownerTag || creation || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') return;
    changeRoute(toPending ? { section: 'transfers', id: null } : { section: 'inventory' });
  }
  function openCreatedDetail(id: string, expectedOwner: string) {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (!latest || latest !== expectedOwner || latest !== ownerTag || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') return;
    setCreation(false);
    changeRoute({ section: 'transfers', id });
  }
  const mobile = warehouse && narrow;
  // The stock screen is the one surface where both kinds are visible at once, and
  // the kind filter belongs to the caller's own listing, exactly as the read treats
  // it: a branch reads its own product stock too. Consulting another location is
  // read-only, so it never shows a selection that read ignores.
  const kindSelection = query.location === identity.location.id;
  // Products alone never send the battery attributes, which the endpoint would
  // otherwise apply to them.
  const productsOnly = kindSelection && query.kind === 'other';
  const selected = metadata?.locations.find(l => l.id === query.location);
  const recoverable = recovery.getCurrent(state.getTransferAuthority);
  const navDisabled = !ownerTag || creation || recoverable?.phase === 'inFlight';
  function navigatePrivate(section: 'administration' | 'password') {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || latest !== ownerTag || !state.privateOwner(section === 'administration' ? 'admin' : 'password')) return;
    changeRoute({ section });
  }
  function navigateStock() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || stock || latest !== ownerTag) return;
    changeRoute({ section: 'stock' });
  }
  function navigateAdjustments() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || adjustments || latest !== ownerTag) return;
    changeRoute({ section: 'adjustments' });
  }
  function navigateSettlements() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || settlements || latest !== ownerTag) return;
    changeRoute({ section: 'settlements' });
  }
  function navigateSettlementDecision() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || settlementDecision || latest !== ownerTag) return;
    changeRoute({ section: 'settlementDecision' });
  }
  function navigateCatalog() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || catalog || latest !== ownerTag) return;
    changeRoute({ section: 'catalog' });
  }
  function navigateCatalogScreen(screen: 'prices' | 'batteries' | 'other-products' | 'suppliers') {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || !catalog || latest !== ownerTag || catalogScreen === screen) return;
    changeRoute({ section: 'catalog', screen });
  }
  function navigateSales() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || sales || latest !== ownerTag) return;
    changeRoute({ section: 'sales' });
  }
  function navigateSalesHistory() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || salesHistory || latest !== ownerTag) return;
    changeRoute({ section: 'salesHistory' });
  }
  function navigateProformas() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || proformas || latest !== ownerTag) return;
    changeRoute({ section: 'proformas' });
  }
  function navigateProformasHistory() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || proformasHistory || latest !== ownerTag) return;
    changeRoute({ section: 'proformasHistory' });
  }
  function navigatePurchases() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || purchases || latest !== ownerTag) return;
    changeRoute({ section: 'purchases' });
  }
  function navigateCash() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || cash || latest !== ownerTag) return;
    changeRoute({ section: 'cash' });
  }
  function navigateMetrics() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || metrics || latest !== ownerTag) return;
    changeRoute({ section: 'metrics' });
  }
  function navigateConsolidatedMetrics() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || consolidatedMetrics || latest !== ownerTag) return;
    changeRoute({ section: 'metricsConsolidated' });
  }
  function navigateLedger() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || ledger || latest !== ownerTag) return;
    changeRoute({ section: 'ledger' });
  }
  function navigateBusinesses() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || businesses || latest !== ownerTag) return;
    changeRoute({ section: 'businesses' });
  }
  function navigateWholesaleSale() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || wholesaleSale || latest !== ownerTag) return;
    changeRoute({ section: 'wholesaleSale' });
  }
  function navigateDispatchAudit() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || dispatchAudit || latest !== ownerTag) return;
    changeRoute({ section: 'dispatchAudit' });
  }
  function navigateWarranty() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || warranty || latest !== ownerTag) return;
    changeRoute({ section: 'warranty' });
  }
  // The two screens of the warehouse side are one route each, so a reload lands back on the same one.
  function navigateWarrantyScreen(screen: 'desk' | 'used-stock') {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || !warehouse || latest !== ownerTag) return;
    changeRoute(screen === 'used-stock' ? { section: 'warranty', screen: 'used-stock' } : { section: 'warranty' });
  }
  const navigation = { transfers, disabled: navDisabled, actionCount, countUnavailable, warrantyCount, warrantyUnavailable, privateSection, admin: adminOwner !== null,
    stock: warehouse, stockActive: stock, onStock: navigateStock,
    adjustments: adjustmentLocation, adjustmentsActive: adjustments, onAdjustments: navigateAdjustments,
    catalog: warehouse, catalogActive: catalog, onCatalog: navigateCatalog,
    settlements: warehouse, settlementsActive: settlements, onSettlements: navigateSettlements,
    settlementDecision: branch, settlementDecisionActive: settlementDecision,
    onSettlementDecision: navigateSettlementDecision,
    sales: branch, salesActive: sales, onSales: navigateSales,
    salesHistory: branch, salesHistoryActive: salesHistory, onSalesHistory: navigateSalesHistory,
    proformas: true, proformasActive: proformas, onProformas: navigateProformas,
    proformasHistory: true, proformasHistoryActive: proformasHistory,
    onProformasHistory: navigateProformasHistory,
    purchases: branch, purchasesActive: purchases, onPurchases: navigatePurchases,
    cash: branch, cashActive: cash, onCash: navigateCash,
    metrics: branch, metricsActive: metrics, onMetrics: navigateMetrics,
    metricsConsolidated: warehouse, metricsConsolidatedActive: consolidatedMetrics,
    onMetricsConsolidated: navigateConsolidatedMetrics,
    ledger: warehouse, ledgerActive: ledger, onLedger: navigateLedger,
    businesses: warehouse, businessesActive: businesses, onBusinesses: navigateBusinesses,
    wholesaleSale: warehouse, wholesaleSaleActive: wholesaleSale, onWholesaleSale: navigateWholesaleSale,
    dispatchAudit: warehouse, dispatchAuditActive: dispatchAudit, onDispatchAudit: navigateDispatchAudit,
    warranty: branch || warehouse, warrantyActive: warranty, onWarranty: navigateWarranty,
    onAdmin: () => navigatePrivate('administration'), onPassword: () => navigatePrivate('password'), onInventory: () => navigate(false), onPending: () => navigate(true) };
  return <div className={'app-shell' + (warehouse ? ' warehouse' : '') + (privateSection ? ' private-shell' : '')}>
    <aside className="sidebar" hidden={mobile}><div><Brand />{!mobile && <Navigation {...navigation} />}</div><div className="sidebar-footer"><div className="identity"><strong>{identity.username}</strong><small className="assigned-location">{identity.location.name}</small></div><button className="logout" type="button" disabled={state.authBusy} onClick={() => void state.logout()}><Icon name="logout" />Cerrar sesión</button></div></aside>
    <header className="app-header" hidden={mobile}><strong>Luson {administration ? 'Administración' : password ? 'Mi contraseña' : stock ? 'Ingresos' : adjustments ? 'Ajustes de stock' : catalog ? 'Catálogo' : settlements ? 'Rendiciones' : settlementDecision ? 'Rendición de cuentas' : sales ? 'Punto de venta' : salesHistory ? 'Historial de ventas' : proformas ? 'Proformas' : proformasHistory ? 'Historial de proformas' : purchases ? 'Compras' : cash ? 'Caja' : metrics ? 'Métricas' : consolidatedMetrics ? 'Métricas de sucursales' : ledger ? 'Libro de todo' : businesses ? 'Negocios' : wholesaleSale ? 'Venta mayorista' : dispatchAudit ? 'Auditoría de despachos' : warranty ? 'Garantías' : transfers ? 'Transferencias' : 'Inventario'}</strong><span><Icon name="warehouse" />Ubicación asignada: <b>{identity.location.name}</b></span></header>
    <header className="mobile-header" hidden={!mobile}><div><Brand /><button type="button" aria-label="Cerrar sesión" disabled={state.authBusy} onClick={() => void state.logout()}><Icon name="logout" /></button></div><div className="mobile-identity"><span><Icon name="warehouse" />{identity.location.name}</span><span>{identity.username}</span></div></header>
    <main id={transfers ? 'transferencias' : stock ? 'ingresos' : settlements ? 'rendiciones' : settlementDecision ? 'rendicion' : adjustments ? 'ajustes' : catalog ? 'catalogo' : sales ? 'ventas' : salesHistory ? 'historial-ventas' : proformas ? 'proformas' : proformasHistory ? 'historial-proformas' : purchases ? 'compras' : cash ? 'caja' : metrics ? 'metricas' : consolidatedMetrics ? 'metricas-sucursales' : ledger ? 'libro-de-todo' : businesses ? 'negocios' : wholesaleSale ? 'venta-mayorista' : dispatchAudit ? 'auditoria-despachos' : warranty ? 'garantias' : 'inventario'} className="inventory-main">
      {administration && adminOwner ? <AccountAdministration key={adminOwner} controller={state} owner={adminOwner}
        initialTab={route.section === 'administration' && route.screen === 'branches' ? 'branches' : 'accounts'} />
        : password && passwordOwner ? <PasswordChange key={passwordOwner} controller={state} owner={passwordOwner} onBack={() => navigate(false)} />
        : creation && metadata ? <TransferCreation controller={state} metadata={metadata} recovery={recovery} onBack={returnToTransfers} onDetail={openCreatedDetail} />
        : pending && ownerTag && route.section === 'transfers' ? <TransferPending key={ownerTag} controller={state} ownerTag={ownerTag} routedDetail={route.id} onRouteDetail={id => changeRoute({ section: 'transfers', id })} onInventory={() => navigate(false)} creationAvailable={creationAvailable} onCreate={openCreation} />
        : stock && adminOwner ? <StockEntry key={adminOwner} csrf={csrf} />
        : stock ? <p role="status">Verificando la sesión del Almacén…</p>
        : adjustments && ownerTag ? <StockAdjustment key={`ajustes-${ownerTag}`} csrf={csrf} realtime={state}
          location={identity.location} />
        : adjustments ? <p role="status">{warehouse
          ? 'Verificando la sesión del Almacén…' : 'Verificando la sesión de la sucursal…'}</p>
        : settlements && adminOwner ? <ClosingWorkspace key={`rendiciones-${adminOwner}`} csrf={csrf}
          branches={(metadata?.locations ?? []).filter(location => location.id > 1)} />
        : settlements ? <p role="status">Verificando la sesión del Almacén…</p>
        : settlementDecision && ownerTag ? <ClosingDecision key={`decision-${ownerTag}`} csrf={csrf}
          branch={identity.location.id} branchName={identity.location.name} />
        : settlementDecision ? <p role="status">Verificando la sesión de la sucursal…</p>
        : catalog && adminOwner ? <CatalogSectionBoundary key={adminOwner}>
          <CatalogScreens owner={adminOwner} csrf={csrf} brands={metadata?.brands ?? []}
            screen={catalogScreen} onScreen={navigateCatalogScreen} />
        </CatalogSectionBoundary>
        : catalog ? <p role="status">Verificando la sesión del Almacén…</p>
        : sales && ownerTag ? <SalesSectionBoundary key={`pos-${ownerTag}`}><PointOfSale key={ownerTag} csrf={csrf} branch={identity.location.name} brands={metadata?.brands ?? []} /></SalesSectionBoundary>
        : sales ? <p role="status">Verificando la sesión de la sucursal…</p>
        : salesHistory && ownerTag ? <SalesSectionBoundary key={`historial-${ownerTag}`} message={salesHistoryFailureMessage}><SalesHistory key={ownerTag} csrf={csrf} branch={identity.location.name} /></SalesSectionBoundary>
        : salesHistory ? <p role="status">Verificando la sesión de la sucursal…</p>
        : proformas && (warehouse ? adminOwner !== null && !!metadata : ownerTag !== null)
          ? <Proformas key={`proformas-${warehouse ? adminOwner : ownerTag}`} csrf={csrf}
            location={identity.location} warehouse={warehouse}
            branches={metadata?.locations ?? []} />
        : proformas ? <p role="status">{warehouse
          ? 'Verificando la sesión del Almacén…' : 'Verificando la sesión de la sucursal…'}</p>
        : proformasHistory && (warehouse ? adminOwner !== null : ownerTag !== null)
          ? <ProformaHistory key={`historial-proformas-${warehouse ? adminOwner : ownerTag}`} csrf={csrf}
            warehouse={warehouse} branches={metadata?.locations ?? []} branch={identity.location.name}
            onNew={() => changeRoute({ section: 'proformas' })} />
        : proformasHistory ? <p role="status">{warehouse
          ? 'Verificando la sesión del Almacén…' : 'Verificando la sesión de la sucursal…'}</p>
        : purchases && ownerTag ? <Purchases key={`compras-${ownerTag}`} csrf={csrf} branch={identity.location.name} location={identity.location.id} />
        : purchases ? <p role="status">Verificando la sesión de la sucursal…</p>
        : cash && ownerTag ? <Cash key={`caja-${ownerTag}`} csrf={csrf} branch={identity.location.name} />
        : cash ? <p role="status">Verificando la sesión de la sucursal…</p>
        : metrics && ownerTag ? <Metrics key={`metricas-${ownerTag}`} branch={identity.location.name} />
        : metrics ? <p role="status">Verificando la sesión de la sucursal…</p>
        : consolidatedMetrics && adminOwner
          ? <MetricsConsolidated key={`metricas-sucursales-${adminOwner}`} />
        : consolidatedMetrics ? <p role="status">Verificando la sesión del Almacén…</p>
        : ledger && adminOwner ? <Ledger key={`libro-de-todo-${adminOwner}`} />
        : ledger ? <p role="status">Verificando la sesión del Almacén…</p>
        : businesses && adminOwner ? <WholesaleBusinesses key={`negocios-${adminOwner}`} csrf={csrf} />
        : businesses ? <p role="status">Verificando la sesión del Almacén…</p>
        : wholesaleSale && adminOwner ? <WholesaleSale key={`venta-mayorista-${adminOwner}`} csrf={csrf} />
        : wholesaleSale ? <p role="status">Verificando la sesión del Almacén…</p>
        : dispatchAudit && adminOwner
          ? <WarehouseTransferAudit key={`auditoria-despachos-${adminOwner}`} />
        : dispatchAudit ? <p role="status">Verificando la sesión del Almacén…</p>
        : warranty && warehouse && adminOwner && metadata ? <WarehouseWarrantySection
          key={`garantias-almacen-${adminOwner}`} screen={usedStock ? 'used-stock' : 'desk'}
          onScreen={navigateWarrantyScreen} csrf={csrf} locations={metadata.locations} />
        : warranty && ownerTag && metadata ? <WarrantyCases key={`garantias-${ownerTag}`} csrf={csrf}
          branch={identity.location.name} locations={metadata.locations} />
        : warranty ? <p role="status">{warehouse
          ? 'Verificando la sesión del Almacén…' : 'Verificando la sesión de la sucursal…'}</p>
        : <>
      {recoverable && <section className="creation-recovery" aria-label="Recuperación de solicitud"><p>{recoverable.phase === 'ready' ? 'Tenés una revisión preparada, todavía no enviada.' : 'Tenés un intento pendiente de confirmación.'}</p>
        <button type="button" disabled={!creationAvailable} onClick={openCreation}>{recoverable.phase === 'ready' ? 'Retomar revisión' : 'Retomar misma solicitud'}</button>
        <p>Recargar o cerrar la pestaña pierde esta recuperación en memoria.</p></section>}
      <section className="inventory-heading">
        <div className="title-row"><div><h1>Inventario</h1><p>Consulta de existencias y disponibilidad en almacén y red de sucursales.</p></div><button className="primary transfer-cta" type="button" disabled={!creationAvailable} onClick={openCreation}><Icon name={warehouse ? 'transfer' : 'plus'} /><span className="desktop-cta">Nueva transferencia</span><span className="mobile-cta">Crear envío</span></button></div>
        <div className="location-tabs" hidden={mobile} role="group" aria-label="Vista de stock"><span>Vista de stock:</span>{metadata?.locations.map(l => <button type="button" key={l.id} aria-pressed={query.location === l.id} disabled={state.authBusy} onClick={() => state.change({ location: l.id })}>{l.name}<small>{l.id === identity.location.id ? 'Mi ubicación · Consulta' : 'Solo consulta'}</small></button>)}</div>
      </section>
      <section className="mobile-location" hidden={!mobile}>
        <label htmlFor="consult-location">Consultar ubicación</label><select id="consult-location" value={query.location} disabled={!metadata || state.authBusy} onChange={e => state.change({ location: Number(e.target.value) })}>{metadata?.locations.map(l => <option key={l.id} value={l.id}>{l.name} ({l.id === identity.location.id ? 'Mi ubicación · Consulta' : 'Solo consulta'})</option>)}</select>
        <strong>Estado: {selected?.id === identity.location.id ? 'Mi ubicación · Solo consulta' : 'Solo consulta'}</strong><p>La consulta a otras ubicaciones es de solo lectura y no reasigna la cuenta activa.</p>
      </section>
      <section className="filters" aria-label="Filtros de inventario">
        {kindSelection && <div className="kind-filter" role="group" aria-label="Filtrar por tipo de producto">
          {kindOptions.map(([kind, label]) => <button type="button" key={kind} aria-pressed={query.kind === kind} disabled={state.authBusy} onClick={() => state.change({ kind })}>{label}</button>)}
        </div>}
        <div className="search-field"><Icon name="search" /><label className="sr-only" htmlFor="search">Buscar marca, modelo o nombre</label><input id="search" type="search" placeholder="Buscar marca, modelo o nombre…" value={query.search} disabled={state.authBusy} onChange={e => state.change({ search: e.target.value })} aria-describedby="results-message" /></div>
        <div className="filter-pair"><div><label htmlFor="brand">Marca</label><select id="brand" value={query.brand} disabled={productsOnly || !metadata || state.authBusy} aria-describedby={productsOnly ? 'battery-filter-note' : undefined} onChange={e => state.change({ brand: e.target.value })}><option value="">Todas las marcas</option>{metadata?.brands.map(b => <option key={b} value={b}>{b}</option>)}</select></div>
          <div><label htmlFor="polarity">Polaridad</label><select id="polarity" value={query.polarity} disabled={productsOnly || state.authBusy} aria-describedby={productsOnly ? 'battery-filter-note' : undefined} onChange={e => state.change({ polarity: e.target.value as '' | 'L' | 'R' })}><option value="">Todas</option><option value="L">Izquierda [L]</option><option value="R">Derecha [R]</option></select></div></div>
        {productsOnly && <p className="message" id="battery-filter-note">Marca y polaridad son atributos de las baterías: no se aplican a otros productos.</p>}
      </section>
      <div className="formula"><Icon name="info" /><p><strong>Regla de cálculo:</strong> Disponible = existencias − reservadas. Las unidades reservadas permanecen físicamente en almacén hasta confirmación de salida.</p></div>
      <section className="results" aria-label="Resultados de inventario" aria-busy={state.loading}>
        <div id="results-message" aria-live="polite">{state.loading && <p role="status" className="message">Cargando inventario…</p>}{state.resultsError && <div className="message" role="alert">{state.resultsError}<button type="button" onClick={state.retryInventory} disabled={state.authBusy}>Reintentar</button></div>}{data?.items.length === 0 && <p role="status" className="message">No hay variantes para esta consulta.</p>}</div>
        {data && data.items.length > 0 && <>{!mobile && <div className="table-scroll"><table><caption className="sr-only">Inventario de {data.location.name}</caption><thead><tr>{['Producto', 'Detalle', 'Existencias', 'Reservadas', 'Disponibles'].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{data.items.map(item => <tr key={item.variant_id} data-variant-id={item.variant_id} data-catalog-entry-id={item.catalog_entry_id} data-kind={item.kind}><td><span className="name">{item.name}</span>{item.kind === 'other' && <small className="tag">Otro producto</small>}</td><td className="detail">{item.detail === item.name ? '' : item.detail}</td><td>{item.existing.toString()}</td><td>{item.reserved.toString()}</td><td><Available item={item} /></td></tr>)}</tbody></table></div>}{mobile && <Cards items={data.items} />}</>}
        <Pager state={state} />
      </section>
      </>}
    </main>
    {mobile && <Navigation mobile {...navigation} />}
  </div>;
}
export default function App() {
  // Above every authentication return: independent A/B slots survive child unmounts.
  const [recovery] = useState(createTransferRecovery);
  const state = useInventory();
  const wasAuthenticated = useRef(false);
  useEffect(() => {
    const authenticated = state.session?.authenticated === true;
    if (wasAuthenticated.current && !authenticated) writeNavigation({ section: 'inventory' }, true);
    wasAuthenticated.current = authenticated;
  }, [state.session?.authenticated]);
  if (!state.session?.authenticated) return <Login state={state} />;
  if (state.session.identity.must_change_password !== false) {
    const owner = state.privateOwner('password');
    return <div className="password-gate"><header><Brand /><button type="button" disabled={state.authBusy} onClick={() => void state.logout()}>Cerrar sesión</button></header>
      <main>{owner ? <PasswordChange key={owner} controller={state} owner={owner} forced /> : <p role="status">Verificando sesión…</p>}{state.resultsError && <p role="alert">{state.resultsError}</p>}</main></div>;
  }
  return <InventoryView state={state} recovery={recovery} />;
}
