import { useEffect, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from './navigation';
import Login from './app/login';
import Shell from './app/shell';
import type { NavigationRoute } from './app/routes';
import { Brand } from './shared/ui/icons';
import PasswordChange from './features/admin/PasswordChange';
import { useInventory } from './useInventory';
import type { Controller } from './useInventory';
import { useTransfers } from './features/transfer/useTransfers';
import { useWarrantyPending } from './features/warranty/useWarrantyPending';
import { useLowStockPending } from './features/inventory/useLowStockPending';
import { transferViewOwner } from './features/transfer/ui';
import { createTransferRecovery } from './features/transfer/transferRecovery';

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
  // The inventory entry notifies the stock of the session's own location, read again on the same
  // inventory invalidation the stock screens follow and never on the location its screen consults
  // (S7, S8, S10).
  const lowStock = useLowStockPending({ controller: state, enabled: ownerTag !== null });
  const lowStockCount = ownerTag !== null && lowStock.count !== null ? lowStock.count.toString() : null;
  const lowStockUnavailable = ownerTag !== null && lowStock.unavailable;
  const [creationOwner, setCreationOwner] = useState<string | null>(null);
  const creation = creationRequested && creationOwner === ownerTag && ownerTag !== null;
  const [route, setRoute] = useState<NavigationRoute>(readNavigation);
  const routeOwner = useRef(ownerTag);
  function changeRoute(next: NavigationRoute) {
    writeNavigation(next); setRoute(next);
  }
  function requestCreation(owner: string) { setCreationOwner(owner); setCreation(true); }
  function endCreation() { setCreation(false); }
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
  return <Shell state={state} recovery={recovery} route={route} changeRoute={changeRoute} narrow={narrow}
    transferOwner={ownerTag} actionCount={actionCount} countUnavailable={countUnavailable}
    warrantyCount={warrantyCount} warrantyUnavailable={warrantyUnavailable} creating={creation}
    lowStockCount={lowStockCount} lowStockUnavailable={lowStockUnavailable}
    requestCreation={requestCreation} endCreation={endCreation} />;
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
