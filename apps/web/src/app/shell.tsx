import type { ReactNode } from 'react';
import { Brand, Icon } from '../shared/ui/icons';
import { transferViewOwner } from '../features/transfer/ui';
import { validTransferLocation } from '../domains/transferModel';
import type { Controller } from '../useInventory';
import {
  entryForRoute, ROUTES, type Audience, type NavigationRoute, type Recovery, type RouteEntry, type ScreenContext,
  type Side, type Tag,
} from './routes';

/**
 * The frame that reads the route table (S4). It resolves which entry an identity may see, states
 * that entry's title and `main` id, marks its one navigation entry current, and refuses every other
 * hash to the inventory. No section of this file decides access: it reads the audience, the tag and
 * the fallback an entry declares.
 */

/** The identity facts the table's audiences are read against, resolved once per render. */
export interface Authority {
  readonly side: Side;
  readonly account: number;
  /** The administrator's private owner: the identity that may see the administration pane. */
  readonly adminOwner: string | null;
  readonly passwordOwner: string | null;
  readonly transferOwner: string | null;
  /** The branch list is loaded, so a screen that names a branch may mount. */
  readonly branchList: boolean;
}

export type Content = 'screen' | 'creation' | 'notice' | 'inventory';

/** What the shell shows for one route and one identity: the entry that states the frame, and the
 *  path its `main` takes. */
export interface View {
  readonly entry: RouteEntry;
  readonly content: Content;
}

export function maySee(audience: Audience, who: Authority): boolean {
  if (audience === 'warehouse') return who.side === 'warehouse';
  if (audience === 'branch') return who.side === 'branch';
  if (audience === 'administrator') return who.adminOwner !== null;
  return true;
}

function tagOf(entry: RouteEntry, side: Side): Tag {
  return side === 'warehouse' && entry.warehouseTag !== undefined ? entry.warehouseTag : entry.tag;
}

/** The private pane a navigation re-reads its owner for, or null for every operational screen. */
function privateScopeOf(entry: RouteEntry, side: Side): 'admin' | 'password' | null {
  const tag = tagOf(entry, side);
  return entry.private === true && (tag === 'admin' || tag === 'password') ? tag : null;
}

function tagReady(entry: RouteEntry, who: Authority): boolean {
  if ((entry.branches ?? []).includes(who.side) && !who.branchList) return false;
  const tag = tagOf(entry, who.side);
  if (tag === 'none') return true;
  if (tag === 'admin') return who.adminOwner !== null;
  if (tag === 'transfer') return who.transferOwner !== null;
  return who.passwordOwner !== null;
}

function contentOf(route: NavigationRoute, who: Authority): Content {
  const entry = entryForRoute(route);
  if (!maySee(entry.audience, who)) return 'inventory';
  if (!tagReady(entry, who)) return entry.unready === 'inventory' ? 'inventory' : 'notice';
  return 'screen';
}

/** The one screen of this application that is not a hash: a transfer being composed takes the
 *  transfers entry's own frame. */
const TRANSFERS: NavigationRoute = { section: 'transfers', id: null };
const INVENTORY: NavigationRoute = { section: 'inventory' };

export function viewOf(route: NavigationRoute, who: Authority, creating: boolean): View {
  const content = contentOf(route, who);
  if (creating) return { entry: entryForRoute(TRANSFERS), content: who.branchList ? 'creation' : content };
  return { entry: content === 'inventory' ? entryForRoute(INVENTORY) : entryForRoute(route), content };
}

export function menuEntries(who: Authority): readonly RouteEntry[] {
  return ROUTES.filter(entry => entry.menu !== undefined && maySee(entry.audience, who));
}

export type MenuBadgeName = 'transfer' | 'warranty' | 'inventory';
const BADGES: readonly MenuBadgeName[] = ['transfer', 'warranty', 'inventory'];

export interface MenuBadge {
  readonly count: string | null;
  readonly unavailable: boolean;
  readonly status: string;
}

function Navigation({ mobile = false, entries, current, disabled, badges, onSelect }: {
  mobile?: boolean; entries: readonly RouteEntry[]; current: string; disabled: boolean;
  badges: Readonly<Record<MenuBadgeName, MenuBadge>>; onSelect: (entry: RouteEntry) => void;
}) {
  const live = (name: MenuBadgeName) => `${mobile ? 'mobile' : 'desktop'}-${name}-count`;
  return <nav className={mobile ? 'bottom-nav' : 'side-nav'} aria-label={mobile ? 'Navegación móvil' : 'Navegación principal'}>
    {entries.map(entry => {
      const { menu } = entry;
      if (menu === undefined) return null;
      // The current entry is the one of the screen the shell is showing, whatever its hash was.
      const active = entry.route.section === current;
      const badge = menu.badge === undefined ? undefined : badges[menu.badge];
      const body = <>
        <Icon name={menu.icon} /><span>{menu.label}</span>
        {badge && <span className={'transfer-action-badge' + (badge.count === null ? ' unknown' : badge.count === '0' ? ' zero' : '')} aria-hidden="true">{badge.count ?? (badge.unavailable ? '—' : '…')}</span>}
      </>;
      // The inventory is the one entry the sidebar states as a link, under the application's own
      // bare hash; every other entry is a button that writes its section through the table. Both
      // state the same badge, so the live count is described by the same status span either way.
      if (menu.control === 'link') {
        return <a key={entry.hash} href={`#${entry.hash.slice(2)}`} aria-current={active ? 'page' : undefined}
          aria-disabled={disabled} aria-describedby={menu.badge === undefined ? undefined : live(menu.badge)}
          onClick={event => { event.preventDefault(); if (!disabled) onSelect(entry); }}>{body}</a>;
      }
      return <button key={entry.hash} type="button" disabled={disabled} aria-current={active ? 'page' : undefined}
        aria-describedby={menu.badge === undefined ? undefined : live(menu.badge)}
        onClick={() => onSelect(entry)}>{body}</button>;
    })}
    {BADGES.map(name => <span key={name} id={live(name)} className="sr-only" role="status">{badges[name].status}</span>)}
  </nav>;
}

export interface ShellProps {
  readonly state: Controller;
  readonly recovery: Recovery;
  readonly route: NavigationRoute;
  readonly changeRoute: (route: NavigationRoute) => void;
  readonly narrow: boolean;
  readonly transferOwner: string | null;
  readonly actionCount: string | null;
  readonly countUnavailable: boolean;
  readonly warrantyCount: string | null;
  readonly warrantyUnavailable: boolean;
  readonly lowStockCount: string | null;
  readonly lowStockUnavailable: boolean;
  readonly creating: boolean;
  readonly requestCreation: (owner: string) => void;
  readonly endCreation: () => void;
}

export default function Shell(props: ShellProps) {
  const { state, recovery, route, changeRoute, creating } = props;
  const session = state.session;
  if (!session?.authenticated) return null;
  const { identity } = session;
  const { metadata } = state;
  const csrf = session.csrf_token;
  const warehouse = identity.location.id === 1;
  const side: Side = warehouse ? 'warehouse' : 'branch';
  // Cada panel privado se monta con la etiqueta de su propia sesión, y cada lado es la mitad del
  // mismo acto (S36): ambas se leen una vez acá, nunca por sección.
  const adminOwner = state.privateOwner('admin');
  const passwordOwner = state.privateOwner('password');
  const who: Authority = { side, account: identity.account_id, adminOwner, passwordOwner,
    transferOwner: props.transferOwner, branchList: metadata !== null };
  const mobile = warehouse && props.narrow;
  const recoverable = recovery.getCurrent(state.getTransferAuthority);
  const navDisabled = !props.transferOwner || creating || recoverable?.phase === 'inFlight';
  const creationAvailable = !state.authBusy && !!metadata && !!props.transferOwner
    && recovery.getCurrent(state.getTransferAuthority)?.phase !== 'inFlight';
  const view = viewOf(route, who, creating);
  const current = view.entry.route.section;
  function navigate(next: NavigationRoute) {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (navDisabled || !latest || latest !== props.transferOwner) return;
    // A private pane is opened only by the session that owns it, and it re-reads that owner now.
    const scope = privateScopeOf(entryForRoute(next), side);
    if (scope !== null && !state.privateOwner(scope)) return;
    changeRoute(next);
  }
  function select(entry: RouteEntry) {
    // A click on the entry of the section already shown does nothing at all: the sidebar never
    // moves the hash, the screen or its reads while that section is the one being shown, which is
    // the four cases the catalogue's and the guarantee section's sub-screens would otherwise reach
    // (S4). It is the section that is compared, never the hash.
    if (entry.inert === true && entry.route.section === current) return;
    navigate(entry.route);
  }
  function openCreation() {
    const authority = state.getTransferAuthority();
    const latest = transferViewOwner(authority);
    if (!creationAvailable || creating || !latest || latest !== props.transferOwner || !authority.session?.authenticated
      || !validTransferLocation(authority.session.identity.location.id)
      || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') return;
    props.requestCreation(latest);
  }
  function returnToTransfers() {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (!latest || latest !== props.transferOwner
      || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') return;
    props.endCreation(); changeRoute({ section: 'transfers', id: null });
  }
  function openCreatedDetail(id: string, expectedOwner: string) {
    const latest = transferViewOwner(state.getTransferAuthority());
    if (!latest || latest !== expectedOwner || latest !== props.transferOwner
      || recovery.getCurrent(state.getTransferAuthority)?.phase === 'inFlight') return;
    props.endCreation();
    changeRoute({ section: 'transfers', id });
  }
  const context: ScreenContext = { state, recovery, identity, csrf, metadata, route, warehouse, mobile,
    transferOwner: props.transferOwner, adminOwner, passwordOwner, creating, creationAvailable, recoverable,
    openCreation, returnToTransfers, openCreatedDetail, navigate, changeRoute };
  const entries = menuEntries(who);
  const badges: Record<MenuBadgeName, MenuBadge> = {
    transfer: { count: props.actionCount, unavailable: props.countUnavailable,
      status: props.actionCount !== null ? `Acciones requeridas: ${props.actionCount}`
        : props.countUnavailable ? 'Contador de acciones no disponible.' : 'Consultando acciones requeridas…' },
    warranty: { count: props.warrantyCount, unavailable: props.warrantyUnavailable,
      status: props.warrantyCount !== null ? `Casos de garantía que esperan tu acción: ${props.warrantyCount}`
        : props.warrantyUnavailable ? 'Contador de casos de garantía no disponible.' : 'Consultando casos de garantía…' },
    // The stock of the session's own location, in the same three states as the two counters above
    // (S7): the number it states is always the assigned location's (S8).
    inventory: { count: props.lowStockCount, unavailable: props.lowStockUnavailable,
      status: props.lowStockCount !== null ? `Variantes con stock bajo (físico) en tu ubicación: ${props.lowStockCount}`
        : props.lowStockUnavailable ? 'Contador de stock bajo no disponible.' : 'Consultando stock bajo…' },
  };
  return <div className={'app-shell' + (warehouse ? ' warehouse' : '') + (view.entry.private === true ? ' private-shell' : '')}>
    <aside className="sidebar" hidden={mobile}><div><Brand />{!mobile && <Navigation entries={entries} current={current} disabled={navDisabled} badges={badges} onSelect={select} />}</div><div className="sidebar-footer"><div className="identity"><strong>{identity.username}</strong><small className="assigned-location">{identity.location.name}</small></div><button className="logout" type="button" disabled={state.authBusy} onClick={() => void state.logout()}><Icon name="logout" />Cerrar sesión</button></div></aside>
    <header className="app-header" hidden={mobile}><strong>{view.entry.title}</strong><span><Icon name="warehouse" />Ubicación asignada: <b>{identity.location.name}</b></span></header>
    <header className="mobile-header" hidden={!mobile}><div><Brand /><button type="button" aria-label="Cerrar sesión" disabled={state.authBusy} onClick={() => void state.logout()}><Icon name="logout" /></button></div><div className="mobile-identity"><span><Icon name="warehouse" />{identity.location.name}</span><span>{identity.username}</span></div></header>
    <main id={view.entry.main} className="inventory-main">{content(view, context)}</main>
    {mobile && <Navigation mobile entries={entries} current={current} disabled={navDisabled} badges={badges} onSelect={select} />}
  </div>;
}

function content(view: View, context: ScreenContext): ReactNode {
  if (view.content === 'notice') {
    return <p role="status">{`Verificando la sesión ${context.warehouse ? 'del Almacén' : 'de la sucursal'}…`}</p>;
  }
  const Screen = view.content === 'creation' ? view.entry.composing
    : view.content === 'inventory' ? entryForRoute(INVENTORY).component : view.entry.component;
  return Screen === undefined ? null : <Screen context={context} />;
}
