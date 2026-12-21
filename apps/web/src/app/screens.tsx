import { useState } from 'react';
import AccountAdministration from '../features/admin/AccountAdministration';
import BranchClosings from '../features/closing/BranchClosings';
import Cash from '../features/closing/Cash';
import CashCategories from '../features/closing/CashCategories';
import CatalogBatteries from '../features/catalog/CatalogBatteries';
import CatalogOtherProducts from '../features/catalog/CatalogOtherProducts';
import CatalogPrices from '../features/catalog/CatalogPrices';
import Chatarra from '../features/chatarra/Chatarra';
import CatalogSectionBoundary from '../features/catalog/CatalogSectionBoundary';
import CatalogSuppliers from '../features/catalog/CatalogSuppliers';
import ClosingWorkspace from '../features/closing/ui';
import Ledger from '../features/ledger/ui';
import Metrics from '../features/closing/Metrics';
import MetricsConsolidated from '../features/closing/MetricsConsolidated';
import PasswordChange from '../features/admin/PasswordChange';
import PointOfSale, { SalesSectionBoundary, salesHistoryFailureMessage } from '../features/pos/PointOfSale';
import ProformaHistory from '../features/proformas/ProformaHistory';
import Proformas from '../features/proformas/ui';
import Purchases from '../features/stock/Purchases';
import SalesHistory from '../features/pos/SalesHistory';
import StockAdjustment from '../features/stock/StockAdjustment';
import StockEntry from '../features/stock/StockEntry';
import StockEntryCreate from '../features/stock/StockEntryCreate';
import TransferCreation from '../features/transfer/TransferCreation';
import TransferPending from '../features/transfer/ui';
import WarehouseTransferAudit from '../features/transfer/WarehouseTransferAudit';
import WarehouseWarrantySection from '../features/warranty/ui';
import WarrantyCases from '../features/warranty/WarrantyCases';
import WholesaleBusinesses from '../features/wholesale/ui';
import WholesaleSale from '../features/wholesale/WholesaleSale';
import type { ScreenProps } from './routes';

/**
 * The components the route table points at: one adapter per screen, mounted with the props the
 * shell already holds. Each one is the same element, with the same key, the same props and the
 * same order of them, that `App.tsx` used to write in place.
 */

export function TransfersScreen({ context }: ScreenProps) {
  const owner = context.transferOwner!;
  return <TransferPending key={owner} controller={context.state} ownerTag={owner}
    routedDetail={context.route.section === 'transfers' ? context.route.id : null}
    onRouteDetail={id => context.changeRoute({ section: 'transfers', id })}
    onInventory={() => context.navigate({ section: 'inventory' })}
    creationAvailable={context.creationAvailable} onCreate={context.openCreation} />;
}

// S11: composing no longer blanks the background — the transfers list stays mounted and the
// creation dialog overlays it: the composing frame is the list plus the modal, not the modal alone.
export function CreationScreen({ context }: ScreenProps) {
  return <>
    <TransfersScreen context={context} />
    <TransferCreation controller={context.state} metadata={context.metadata!} recovery={context.recovery}
      onBack={context.returnToTransfers} onDetail={context.openCreatedDetail} />
  </>;
}

export function StockScreen({ context }: ScreenProps) {
  const creating = context.route.section === 'stock' && context.route.screen === 'new';
  // The index and the dedicated entry view are two screens of the same section:
  // each is remounted per owner, and leaving the entry view returns to the index.
  return creating
    ? <StockEntryCreate key={`ingreso-nuevo-${context.adminOwner}`} csrf={context.csrf}
        onBack={() => context.changeRoute({ section: 'stock' })} />
    : <StockEntry key={`ingresos-${context.adminOwner}`} csrf={context.csrf}
        onNew={() => context.changeRoute({ section: 'stock', screen: 'new' })} />;
}

export function AdjustmentsScreen({ context }: ScreenProps) {
  return <StockAdjustment key={`ajustes-${context.transferOwner}`} csrf={context.csrf}
    realtime={context.state} location={context.identity.location} />;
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
  // The local tab belongs to the screen it was opened over, and a hashed screen -- a click, a typed hash or
  // the browser's back -- replaces that screen: the tab is read as closed then, in the same render that draws
  // the other screen, instead of by an effect that would reset it after the screen was already painted.
  const [motivesFor, setMotivesFor] = useState<string | null>(null);
  const cashMotives = motivesFor === screen;
  const select = (target: 'prices' | 'batteries' | 'other-products' | 'suppliers') => {
    setMotivesFor(null);
    onScreen(target);
  };
  const pressed = (target: 'prices' | 'batteries' | 'other-products' | 'suppliers') =>
    !cashMotives && screen === target;
  return <>
    <fieldset className="admin-tabs" aria-label="Secciones del catálogo">
      <button type="button" aria-pressed={pressed('prices')} onClick={() => select('prices')}>Precios</button>
      <button type="button" aria-pressed={pressed('batteries')} onClick={() => select('batteries')}>Baterías</button>
      <button type="button" aria-pressed={pressed('other-products')} onClick={() => select('other-products')}>Otros productos</button>
      <button type="button" aria-pressed={pressed('suppliers')} onClick={() => select('suppliers')}>Proveedores</button>
      <button type="button" aria-pressed={cashMotives} onClick={() => setMotivesFor(screen)}>Motivos de caja</button>
    </fieldset>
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

export function CatalogScreen({ context }: ScreenProps) {
  const route = context.route;
  // The catalogue's four screens: its own hash opens the price matrix.
  const screen: 'prices' | 'batteries' | 'other-products' | 'suppliers'
    = route.section === 'catalog' && (route.screen === 'batteries' || route.screen === 'other-products'
      || route.screen === 'suppliers') ? route.screen : 'prices';
  const owner = context.adminOwner!;
  return <CatalogSectionBoundary key={owner}>
    <CatalogScreens owner={owner} csrf={context.csrf} brands={context.metadata?.brands ?? []}
      screen={screen} onScreen={target => context.navigate({ section: 'catalog', screen: target })} />
  </CatalogSectionBoundary>;
}

export function SettlementsScreen({ context }: ScreenProps) {
  return <ClosingWorkspace key={`rendiciones-${context.adminOwner}`} csrf={context.csrf}
    branches={(context.metadata?.locations ?? []).filter(location => location.id > 1)} />;
}

export function SettlementDecisionScreen({ context }: ScreenProps) {
  return <BranchClosings key={`rendiciones-sucursal-${context.transferOwner}`} csrf={context.csrf}
    branch={context.identity.location.id} branchName={context.identity.location.name} />;
}

export function SalesScreen({ context }: ScreenProps) {
  return <SalesSectionBoundary key={`pos-${context.transferOwner}`}>
    <PointOfSale key={context.transferOwner!} csrf={context.csrf} branch={context.identity.location.name}
      brands={context.metadata?.brands ?? []} />
  </SalesSectionBoundary>;
}

export function SalesHistoryScreen({ context }: ScreenProps) {
  return <SalesSectionBoundary key={`historial-${context.transferOwner}`} message={salesHistoryFailureMessage}>
    <SalesHistory key={context.transferOwner!} csrf={context.csrf} branch={context.identity.location.name} />
  </SalesSectionBoundary>;
}

export function ProformasScreen({ context }: ScreenProps) {
  return <Proformas key={`proformas-${context.warehouse ? context.adminOwner : context.transferOwner}`}
    csrf={context.csrf} location={context.identity.location} warehouse={context.warehouse}
    branches={context.metadata?.locations ?? []} brands={context.metadata?.brands ?? []} />;
}

export function ProformaHistoryScreen({ context }: ScreenProps) {
  return <ProformaHistory key={`historial-proformas-${context.warehouse ? context.adminOwner : context.transferOwner}`}
    csrf={context.csrf} warehouse={context.warehouse} branches={context.metadata?.locations ?? []}
    branch={context.identity.location.name} onNew={() => context.changeRoute({ section: 'proformas' })} />;
}

export function PurchasesScreen({ context }: ScreenProps) {
  return <Purchases key={`compras-${context.transferOwner}`} csrf={context.csrf}
    branch={context.identity.location.name} location={context.identity.location.id} />;
}

export function CashScreen({ context }: ScreenProps) {
  return <Cash key={`caja-${context.transferOwner}`} csrf={context.csrf} branch={context.identity.location.name} />;
}

export function MetricsScreen({ context }: ScreenProps) {
  return <Metrics key={`metricas-${context.transferOwner}`} branch={context.identity.location.name} />;
}

export function MetricsConsolidatedScreen({ context }: ScreenProps) {
  return <MetricsConsolidated key={`metricas-sucursales-${context.adminOwner}`} />;
}

export function LedgerScreen({ context }: ScreenProps) {
  return <Ledger key={`libro-de-todo-${context.adminOwner}`} />;
}

export function WholesaleBusinessesScreen({ context }: ScreenProps) {
  return <WholesaleBusinesses key={`negocios-${context.adminOwner}`} csrf={context.csrf} />;
}

export function WholesaleSaleScreen({ context }: ScreenProps) {
  return <WholesaleSale key={`venta-mayorista-${context.adminOwner}`} csrf={context.csrf} />;
}

export function ChatarraScreen({ context }: ScreenProps) {
  return <Chatarra key={`chatarra-${context.adminOwner}`} csrf={context.csrf} />;
}

export function DispatchAuditScreen({ context }: ScreenProps) {
  return <WarehouseTransferAudit key={`auditoria-despachos-${context.adminOwner}`} />;
}

export function WarrantyScreen({ context }: ScreenProps) {
  const route = context.route;
  const locations = context.metadata!.locations;
  // The warehouse's stock of used batteries is a screen of that same section (S24): it is the other
  // reading of the one thing both sides share, and it has its own hash so a reload lands back on it.
  if (context.warehouse) {
    return <WarehouseWarrantySection key={`garantias-almacen-${context.adminOwner}`}
      screen={route.section === 'warranty' && route.screen === 'used-stock' ? 'used-stock' : 'desk'}
      onScreen={target => context.navigate(target === 'used-stock'
        ? { section: 'warranty', screen: 'used-stock' } : { section: 'warranty' })}
      csrf={context.csrf} locations={locations} />;
  }
  return <WarrantyCases key={`garantias-${context.transferOwner}`} csrf={context.csrf}
    branch={context.identity.location.name} locations={locations} />;
}

export function AdministrationScreen({ context }: ScreenProps) {
  const owner = context.adminOwner!;
  return <AccountAdministration key={owner} controller={context.state} owner={owner}
    initialTab={context.route.section === 'administration' && context.route.screen === 'branches'
      ? 'branches' : 'accounts'} />;
}

export function PasswordScreen({ context }: ScreenProps) {
  const owner = context.passwordOwner!;
  return <PasswordChange key={owner} controller={context.state} owner={owner}
    onBack={() => context.navigate({ section: 'inventory' })} />;
}
