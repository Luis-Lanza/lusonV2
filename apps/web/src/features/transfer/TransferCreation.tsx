import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Kind, Metadata } from '../../domains/model';
import './transfer-creation-modal.css';
import { batteryRows, groupItems, rowLabel, validSearch } from '../../domains/model';
import { filterSourceInventory, loadSourceInventory, SourceInventoryError } from './sourceInventory';
import { addCartItem, cartStatus, createTransferCart, refreshCart, removeCartItem, setCartQuantity, reviewCart, restoreTransferCart } from './transferCart';
import { createTransferRecovery, type RecoveryFlight, type RecoverySnapshot } from './transferRecovery';
import { TransferAPIError, type TransferCreateResult } from './transferAPI';
import type { TransferCreateInput } from '../../domains/transferModel';
import TransferReview from './TransferReview';
import type { TransferCart } from './transferCart';
import { isWarehouseStockRequest, transferCatalogueKindLabels, transferCatalogueKinds, transferDirection, transferFlow, validTransferLocation } from '../../domains/transferModel';
import type { TransferFlow } from '../../domains/transferModel';
import type { SourceInventoryController, TransferAuthority, TransferController } from '../../useInventory';
import { isTransferFocusTarget } from './transferModalFocus';

export interface TransferCreationProps {
  controller: TransferController & SourceInventoryController;
  metadata: Metadata;
  onBack: () => void;
  onDetail?: (id: string, ownerTag: string) => void;
  loader?: typeof loadSourceInventory;
  recovery?: ReturnType<typeof createTransferRecovery>;
}
function owner(authority: TransferAuthority): string | null {
  const session = authority.session;
  if (!session?.authenticated || session.identity.must_change_password === true || !validTransferLocation(session.identity.location.id)) return null;
  return `${authority.epoch}/${session.identity.account_id}/${session.identity.location.id}${authority.sessionGeneration === undefined ? '' : `/${authority.sessionGeneration}`}`;
}
type Flight = { sequence: number; abort: AbortController; dirty: boolean };
type Held = { owner: string; flow: TransferFlow; cart: TransferCart };

export default function TransferCreation({ controller, metadata, onBack, loader = loadSourceInventory, recovery: injectedRecovery, onDetail }: TransferCreationProps) {
  const [isolatedRecovery] = useState(createTransferRecovery);
  const recovery = injectedRecovery ?? isolatedRecovery;
  // The two conserved selections of a draft are read from the recovery store at call time, so
  // their identity is stable and no effect restarts because a render happened.
  const cachedFlow = useCallback(() => {
    const snapshot = recovery.getCurrent(controller.getTransferAuthority);
    if (snapshot) return transferFlow(snapshot.direction.creator_location_id, snapshot.attempt.kind, snapshot.attempt.counterparty_location_id);
    const session = controller.getTransferAuthority().session;
    return session?.authenticated && session.identity.location.id === 1 ? 'directA' : 'requestWarehouse';
  }, [controller.getTransferAuthority, recovery]);
  // Fence every raw private read before effects: readiness is not a saved permission.
  const authority = controller.getTransferAuthority();
  const key = owner(authority);
  const allowed = authority.ready && key !== null;
  const [flow, setFlow] = useState<TransferFlow>(cachedFlow);
  const flowRef = useRef(flow);
  // The catalogue kind of this document: chosen before any catalogue is read, and
  // the one kind the picker offers. A conserved archive names its own kind.
  const cachedKind = useCallback((): Kind | null =>
    recovery.getCurrent(controller.getTransferAuthority)?.items[0]?.kind ?? null, [controller.getTransferAuthority, recovery]);
  const [kind, setKind] = useState<Kind | null>(cachedKind);
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const [held, setHeld] = useState<Held | null>(null);
  const heldRef = useRef(held);
  heldRef.current = held;
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [quantityError, setQuantityError] = useState('');
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [cartFilter, setCartFilter] = useState('');
  const [filter, setFilter] = useState({ search: '', brand: '', polarity: '' as '' | 'L' | 'R' });
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<TransferFlow | 'back' | 'edit' | 'discard' | null>(null);
  const [review, setReview] = useState<{ owner: string; snapshot: RecoverySnapshot } | null>(null);
  const [outcome, setOutcome] = useState<{ owner: string; result: TransferCreateResult } | null>(null);
  const [sendError, setSendError] = useState<{ owner: string; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const sendLock = useRef<{ owner: string; token: RecoveryFlight } | null>(null);
  const reviewTrigger = useRef<HTMLElement | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const mounted = useRef(false);
  const sequence = useRef(0);
  const flight = useRef<Flight | null>(null);
  const fresh = useRef(false);
  const renderOwner = useRef(key);
  if (!allowed || renderOwner.current !== key) fresh.current = false;
  renderOwner.current = key;
  const activeKey = useRef<string | null>(null);
  // The workspace belongs to one owner: the ref fences synchronous callbacks and
  // this state is what the render reads, so a mount without a catalog still paints
  // the kind step instead of the previous owner's private surface.
  const [fence, setFence] = useState<string | null>(null);
  const draftOwner = useRef(key);
  const read = useRef<(reason: 'manual' | 'passive') => void>(() => {});

  const current = useCallback(() => {
    const latest = controller.getTransferAuthority();
    return latest.ready && owner(latest) === key && activeKey.current === key && mounted.current ? latest : null;
  }, [controller.getTransferAuthority, key]);
  const abortRead = useCallback(() => {
    sequence.current++;
    flight.current?.abort.abort();
    flight.current = null;
  }, []);
  read.current = reason => {
    const captured = current();
    if (!captured || !captured.session?.authenticated) return;
    const selectedFlow = flowRef.current;
    // Nothing is read before the kind is chosen, and only that kind is read after.
    const selectedKind = kindRef.current;
    if (selectedKind === null) return;
    const source = transferDirection(captured.session.identity.location.id, selectedFlow).origin_location_id;
    const dirty = flight.current?.dirty ?? false;
    abortRead();
    const job: Flight = { sequence: ++sequence.current, abort: new AbortController(), dirty };
    flight.current = job;
    setBusy(true); setError('');
    const valid = () => current() !== null && flight.current === job && sequence.current === job.sequence
      && flowRef.current === selectedFlow && kindRef.current === selectedKind;
    void loader(source, { signal: job.abort.signal, reason, kind: selectedKind }).then(catalog => {
      if (!valid()) return;
      const latest = controller.getTransferAuthority();
      const previous = heldRef.current;
      const snapshot = recovery.getCurrent(controller.getTransferAuthority);
      const cart = previous?.owner === key && previous.flow === selectedFlow
        ? refreshCart(previous.cart, latest, catalog) : snapshot
          ? restoreTransferCart(latest, catalog, snapshot) : createTransferCart(latest, selectedFlow, catalog);
      const next = { owner: key!, flow: selectedFlow, cart };
      heldRef.current = next; fresh.current = true;
      setHeld(next); setStale(false);
    }).catch((failure: unknown) => {
      if (!valid()) return;
      setStale(true);
      setError('No se pudo actualizar el catálogo completo. Reintentá la consulta.');
      if (failure instanceof SourceInventoryError && failure.status === 401) void controller.settleUnauthorized(captured.epoch);
    }).finally(() => {
      if (!valid()) return;
      flight.current = null; setBusy(false);
      if (job.dirty) read.current('passive');
    });
  };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; abortRead(); };
  }, [abortRead]);
  useEffect(() => {
    abortRead(); activeKey.current = allowed ? key : null;
    setFence(allowed ? key : null);
    if (!allowed) return;
    if (draftOwner.current !== key) {
      draftOwner.current = key;
      heldRef.current = null; setHeld(null);
      const nextFlow = cachedFlow(); flowRef.current = nextFlow; setFlow(nextFlow);
      const nextKind = cachedKind(); kindRef.current = nextKind; setKind(nextKind);
      // Old promises retain their opaque token, but cannot unlock a newer owner's job.
      sendLock.current = null; setSending(false); setReview(null); setOutcome(null); setSendError(null);
      setQuantities({}); setFilter({ search: '', brand: '', polarity: '' }); setPage(1);
    }
    setPending(null); setQuantityError('');
    read.current('manual');
    const detach = controller.subscribeSourceInventoryInvalidation(() => {
      if (!current()) return;
      if (flight.current) flight.current.dirty = true;
      else read.current('passive');
    });
    return () => { detach(); abortRead(); activeKey.current = null; };
    // The catalogue read belongs to this owner and this kind; the loader and the guards above are
    // read at call time through `read.current`, so neither can restart it.
  }, [allowed, key, current, abortRead, cachedFlow, cachedKind, controller.subscribeSourceInventoryInvalidation]);
  useEffect(() => { if (pending) cancel.current?.focus(); else trigger.current?.focus(); }, [pending]);
  // The modal exists from the first committed render that carries it (an owner fence may paint a
  // notice first): its own close affordance is the first stop of the trap, taken exactly once.
  const modalFocusTaken = useRef(false);
  useEffect(() => {
    if (modalFocusTaken.current || !close.current) return;
    modalFocusTaken.current = true;
    close.current.focus();
  });

  // Do not even inspect held.cart, error strings or row inputs outside this fence.
  if (!allowed) return <section className="transfer-creation"><p role="status">La creación requiere una sesión activa asignada.</p></section>;
  if (fence !== key || (held !== null && held.owner !== key)) return <section className="transfer-creation"><p role="status">Preparando catálogo de la sesión activa…</p></section>;
  const snapshot = recovery.getCurrent(controller.getTransferAuthority);
  const inFlight = snapshot?.phase === 'inFlight' || (sending && sendLock.current?.owner === key);
  const visibleReview = review?.owner === key && review.snapshot.epoch === authority.epoch ? review : null;
  const visibleOutcome = outcome?.owner === key ? outcome.result : null;
  const visible = fresh.current && held?.owner === key && held.flow === flow;
  const cart = visible ? held.cart : null;
  const assigned = authority.session?.authenticated ? authority.session.identity.location.id : 2;
  const direction = transferDirection(assigned, flow);
  const location = (id: number) => metadata.locations.find(l => l.id === id)?.name ?? 'Ubicación no disponible';
  const sourceName = location(direction.origin_location_id);
  const status = cart ? cartStatus(cart, authority) : null;
  // La pasada de densidad del carrito (S12): el buscador y el pie con el total son estado de
  // presentación propio. Filtran las líneas que se renderizan, nunca las líneas guardadas.
  const cartLines = cart?.lines ?? [];
  const cartQuery = cartFilter.trim().toLowerCase();
  const visibleCartLines = cartQuery === '' ? cartLines
    : cartLines.filter(line => `${line.item.name} ${line.item.detail}`.toLowerCase().includes(cartQuery));
  const cartUnits = status?.total ?? 0n;
  const rows = cart && kind !== null ? filterSourceInventory(cart.catalog, { ...filter, kind }) : [];
  const lastPage = Math.max(1, Math.ceil(rows.length / 25));
  const displayedPage = Math.min(page, lastPage);
  const pageRows = rows.slice((displayedPage - 1) * 25, displayedPage * 25);
  const direct = direction.kind === 'direct_shipment';
  const reserveAtCreation = isWarehouseStockRequest(direction);
  const title = direct ? 'Crear envío' : flow === 'sendWarehouse' ? 'Proponer envío a Almacén' : direction.origin_location_id !== 1 ? 'Solicitar a otra sucursal' : kind === 'other' ? 'Solicitar productos' : 'Solicitar baterías';
  const productKind = kind === 'other';
  // One kind per document, so the kind changes only before anything is selected.
  const kindLocked = inFlight || !!visibleReview || !!pending || !!snapshot || (cart?.lines.length ?? 0) > 0;
  const otherBranches = metadata.locations.filter(l => l.id > 1 && l.id !== assigned);
  const routes = assigned === 1
    ? otherBranches.map(l => ({ value: transferFlow(assigned, 'direct_shipment', l.id), label: `Enviar a ${l.name}` }))
    : [{ value: 'requestWarehouse' as TransferFlow, label: 'Solicitar a Almacén' },
      ...otherBranches.map(l => ({ value: transferFlow(assigned, 'request_stock', l.id), label: `Solicitar a ${l.name}` })),
      { value: 'sendWarehouse' as TransferFlow, label: 'Proponer envío a Almacén' }];

  function guardedCart() {
    const latest = current();
    if (!latest || !fresh.current || recovery.getCurrent(controller.getTransferAuthority)?.phase === 'inFlight') return null;
    const previous = heldRef.current;
    if (!previous || previous.owner !== key || previous.flow !== flowRef.current) return null;
    return { latest, previous };
  }
  function editCart(operation: (cart: TransferCart, latest: TransferAuthority) => TransferCart) {
    const checked = guardedCart();
    if (!checked || sendLock.current?.owner === key) return false;
    const archived = recovery.getCurrent(controller.getTransferAuthority);
    if (archived?.phase === 'unknown') { requestCaution('edit'); return false; }
    try {
      const edited = operation(checked.previous.cart, checked.latest);
      if (archived && edited.attempt !== checked.previous.cart.attempt
        && !recovery.discardCurrent(controller.getTransferAuthority, archived.handle, false)) return false;
      const next = { ...checked.previous, cart: edited };
      heldRef.current = next; setHeld(next); setQuantityError(''); return true;
    } catch { setQuantityError('Ingresá una cantidad entera positiva, sin ceros iniciales y dentro del disponible (máximo int64).'); return false; }
  }
  function focusAdd(id: number) {
    const input = document.getElementById(`source-quantity-${id}`);
    if (input instanceof HTMLInputElement && !input.disabled) input.focus();
    else document.getElementById('creation-retry')?.focus();
  }
  function changeFlow(next: TransferFlow | 'back') {
    if (!current() || inFlight || sendLock.current?.owner === key) return;
    if (next === flowRef.current) return;
    if (recovery.getCurrent(controller.getTransferAuthority)) { requestCaution(next); return; }
    const previous = heldRef.current;
    if (previous?.owner === key && previous.cart.lines.length) {
      // The «Volver a transferencias» link is gone (X, Esc and the backdrop cover the exit), so the
      // focus the caution restores on cancellation is the modal's own X.
      trigger.current = next === 'back' ? close.current : picker.current;
      setPending(next); return;
    }
    applyFlow(next);
  }
  function applyKind(next: Kind) {
    if (!current() || kindLocked || next === kindRef.current) return;
    abortRead(); fresh.current = false;
    heldRef.current = null; setHeld(null); kindRef.current = next; setKind(next);
    setQuantities({}); setQuantityError(''); setError(''); setStale(false);
    setFilter({ search: '', brand: '', polarity: '' }); setPage(1);
    read.current('manual');
  }
  function applyFlow(next: TransferFlow | 'back') {
    if (!current()) return;
    if (next === 'back') { closeCreation(); return; }
    abortRead(); fresh.current = false;
    heldRef.current = null; setHeld(null); flowRef.current = next; setFlow(next);
    setPending(null); setQuantities({}); setQuantityError(''); setError(''); setStale(false);
    setFilter({ search: '', brand: '', polarity: '' }); setPage(1);
    read.current('manual'); picker.current?.focus();
  }
  function closeDialog() { if (!current() || inFlight) return; setPending(null); trigger.current?.focus(); }
  // Every close of the modal — Esc, the X, the backdrop click, the confirmed back with a conserved
  // attempt — goes to the transfers list that stays mounted behind it. The trigger the modal opened
  // from is that list's own CTA; the frame remounts the list screen on the close swap, so the
  // restore is handed to the frame right after the swap instead of to a node this unmount destroys.
  function closeCreation() {
    if (!current() || inFlight || sendLock.current?.owner === key) return;
    onBack();
    window.setTimeout(() => {
      const trigger = document.querySelector<HTMLElement>('.transfer-cta');
      if (isTransferFocusTarget(trigger)) trigger.focus();
    }, 0);
  }
  function requestCaution(action: TransferFlow | 'back' | 'edit' | 'discard') {
    if (!current() || sendLock.current?.owner === key) return;
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setReview(null); setPending(action);
  }
  function acknowledge() {
    const latest = current(); const archived = recovery.getCurrent(controller.getTransferAuthority);
    if (!latest || !pending || inFlight) return;
    if (pending === 'back' && archived) { setPending(null); closeCreation(); return; }
    if (archived) {
      const selected = heldRef.current;
      // Preparation must succeed before user-authorized discard, even for source changes.
      if (!fresh.current || !selected || selected.owner !== key) {
        setQuantityError('La edición requiere un catálogo completo actual. Se conserva la solicitud; podés reintentarla sin catálogo.'); return;
      }
      try {
        const restored = restoreTransferCart(latest, selected.cart.catalog, archived);
        if (!recovery.discardCurrent(controller.getTransferAuthority, archived.handle, true)) return;
        const next = { ...selected, cart: restored }; heldRef.current = next; setHeld(next);
      } catch { setQuantityError('No se pudo preparar la selección. Se conserva la solicitud para reintentar.'); return; }
    }
    const action = pending; setPending(null); setQuantityError('');
    if (action === 'edit' || action === 'discard') { trigger.current?.focus(); return; }
    applyFlow(action);
  }
  function openReview(sourceTrigger?: HTMLElement) {
    if (!current() || inFlight || sendLock.current?.owner === key) return;
    try {
      let archived = recovery.getCurrent(controller.getTransferAuthority);
      if (!archived) {
        const checked = guardedCart(); if (!checked) return;
        const reviewed = reviewCart(checked.previous.cart, checked.latest);
        recovery.capture(controller.getTransferAuthority, reviewed);
        const next = { ...checked.previous, cart: reviewed }; heldRef.current = next; setHeld(next);
        archived = recovery.getCurrent(controller.getTransferAuthority);
      }
      if (!archived) return;
      reviewTrigger.current = sourceTrigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setOutcome(null); setSendError(null); setReview({ owner: key!, snapshot: archived });
    } catch { setQuantityError('No se pudo preparar una revisión segura. No se envió ninguna solicitud.'); }
  }
  function closeReview() {
    if (!current() || sendLock.current?.owner === key || recovery.getCurrent(controller.getTransferAuthority)?.phase === 'inFlight') return;
    if (outcome?.owner === key) { closeCreation(); return; }
    setReview(null);
  }
  async function send(submit: (input: TransferCreateInput) => Promise<TransferCreateResult>) {
    if (!current() || sendLock.current?.owner === key) return;
    const archived = recovery.getCurrent(controller.getTransferAuthority);
    if (!archived || archived.phase === 'inFlight') return;
    let token: RecoveryFlight;
    try { token = recovery.begin(controller.getTransferAuthority, archived.handle); } catch { return; }
    const job = { owner: key!, token }; sendLock.current = job; setSending(true); setSendError(null);
    setReview({ owner: key!, snapshot: recovery.getCurrent(controller.getTransferAuthority)! });
    try {
      const result = await submit(archived.attempt);
      if (!current() || sendLock.current !== job || !recovery.confirmSuccess(controller.getTransferAuthority, token)) {
        recovery.markUnknown(token); return;
      }
      // Publish only actual parsed 201/200 data after exact-flight confirmation.
      setOutcome({ owner: key!, result }); setReview({ owner: key!, snapshot: archived });
      heldRef.current = null; setHeld(null); fresh.current = false;
    } catch (failure: unknown) {
      recovery.markUnknown(token);
      if (!current() || sendLock.current !== job) return;
      const code = failure instanceof TransferAPIError ? failure.code : 'invalid_response';
      const messages: Partial<Record<typeof code, string>> = {
        insufficient_stock: 'El servidor rechazó la creación por stock insuficiente. No confirmó una solicitud creada. Revisá la selección o reintentá la misma solicitud.',
        retry_conflict: 'La clave corresponde a otro contenido. No se reemplazó la solicitud. Conservá este intento y consultá al responsable.',
        forbidden: 'No tenés permiso para enviar esta solicitud. Se conserva el intento.',
        unauthenticated: 'La sesión debe validarse nuevamente. Se conserva el intento.',
        service_unavailable: 'El servicio no está disponible. Se conserva el intento para reintentar manualmente.',
        branch_frozen: 'La sucursal está congelada por una rendición abierta: no puede operar hasta que se cierre. Se conserva el intento.',
      };
      setSendError({ owner: key!, text: messages[code] ?? 'No pudimos confirmar el resultado. Conservamos la misma solicitud para reintentar manualmente.' });
      const retained = recovery.getCurrent(controller.getTransferAuthority);
      if (retained) setReview({ owner: key!, snapshot: retained });
    } finally {
      if (sendLock.current === job) { sendLock.current = null; if (current()) setSending(false); }
    }
  }
  // The trap of the modal itself (S4): the background is inert for the focus flow while it is open,
  // and Escape is its own close. When an inner dialog is open — the discard caution or the review —
  // that dialog owns both keys and the modal stays out of their way.
  function modalKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      if (pending || visibleReview || inFlight || sendLock.current?.owner === key) return;
      event.preventDefault(); changeFlow('back'); return;
    }
    if (event.key !== 'Tab') return;
    const focusables = event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])');
    if (focusables.length === 0) { event.preventDefault(); return; }
    const first = focusables[0]; const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  function changeFilter(next: typeof filter) {
    if (!current()) return;
    if (!validSearch(next.search) || !validSearch(next.brand)) return;
    setFilter(next); setPage(1);
  }
  // One labelled dialog over the transfers entry's own frame (S2): the shell keeps the hash and the
  // entry, and this screen's whole content is the modal. While an inner dialog — the discard caution
  // or the review, rendered beside it below — is open, this one steps out of the accessibility tree
  // so the operator's tree has exactly one dialog at a time.
  const innerDialogOpen = pending !== null || visibleReview !== null;
  // A click on the dimmed area around the dialog closes the modal through the same guarded path as
  // the X and Escape (S11): the caution of a cart with content or a conserved attempt opens before
  // anything is lost. Clicks that bubble up from inside the dialog —or while an inner dialog, the
  // caution or the review, is open— are not the backdrop and close nothing.
  return <div className="creation-modal-layer" onClick={event => {
    if (event.target !== event.currentTarget || innerDialogOpen) return;
    changeFlow('back');
  }}>
    <section role="dialog" aria-modal="true" aria-labelledby="creation-title"
      aria-hidden={innerDialogOpen ? true : undefined}
      className="transfer-creation creation-modal" onKeyDown={modalKeyDown}>
    <header className="creation-modal-header"><h1 id="creation-title">{title}</h1>
      <button ref={close} type="button" className="creation-modal-close" aria-label="Cerrar creación" disabled={inFlight} onClick={() => changeFlow('back')}>×</button></header>
    <div className="creation-modal-body">
    <p className="creation-breadcrumb">Transferencias / {title}</p>
    <p className="creation-intro">{direct ? 'Envío directo desde Almacén, sin aprobación del destino.' : 'Prepará una solicitud con el stock de su origen físico.'} La consulta no cambia tu ubicación asignada.</p>
    {snapshot && !visibleReview && <div className="creation-recovery" role="status"><p>{snapshot.phase === 'ready' ? 'Tenés una revisión preparada, todavía no enviada.' : 'Tenés un intento pendiente de confirmación.'}</p>
      <button type="button" disabled={inFlight} onClick={event => openReview(event.currentTarget)}>{snapshot.phase === 'ready' ? 'Retomar revisión' : 'Retomar misma solicitud'}</button>
      <button type="button" disabled={inFlight} onClick={() => requestCaution('edit')}>Editar selección conservada</button>
      <p>Recargar o cerrar la pestaña pierde esta memoria.</p></div>}
    {/* The screen asks the kind first: no catalogue and no cart exist until one is
        chosen, and one document never mixes the two kinds. */}
    <fieldset className="creation-kind-step" aria-label="Tipo de producto de la transferencia">
      {transferCatalogueKinds.map(option => <button type="button" key={option} aria-pressed={kind === option}
        disabled={kindLocked} onClick={() => applyKind(option)}>{transferCatalogueKindLabels[option]}</button>)}
    </fieldset>
    {kind === null && <p className="creation-kind-hint" role="status">Elegí el tipo de producto para ver el catálogo de origen.</p>}
    {kind !== null && <p className="creation-kind-line">Esta transferencia es de <strong>{transferCatalogueKindLabels[kind]}</strong>. Un documento nunca mezcla los dos tipos.</p>}
    {kind !== null && ((snapshot || (cart?.lines.length ?? 0) > 0) && <p className="creation-kind-hint">Para cambiar el tipo, quitá las líneas o descartá la revisión conservada.</p>)}
    {kind !== null && <fieldset className="creation-workspace" disabled={inFlight || !!visibleReview || !!pending}>
    <section className={`creation-route-controls${direct ? ' creation-direct-route' : ''}`} aria-label="Ruta física">
    {direct && <div className="creation-fixed-origin"><span>Origen · Fijo</span><strong>{sourceName}</strong></div>}
    <label className="creation-flow">{direct ? 'Destino' : 'Tipo de transferencia'}<select aria-label="Tipo de transferencia" ref={picker} value={flow} onChange={e => {
      if (!current()) return;
      const value = e.target.value;
      if (routes.some(route => route.value === value)) changeFlow(value as TransferFlow);
    }}>{routes.map(route => <option key={route.value} value={route.value}>{route.label}</option>)}</select></label>
    {!direct && <div className="creation-route">
      <div><span>Origen</span><strong>{sourceName}</strong></div><b aria-hidden="true">→</b><div><span>Destino</span><strong>{location(direction.destination_location_id)}</strong></div>
      <p>Requiere aprobación de {location(direction.approver_location_id)} · {reserveAtCreation ? `Reserva stock en ${sourceName} al enviar la solicitud` : 'No genera reserva inmediata de stock'}</p>
    </div>}
    </section>
    {direct && <p className="creation-route-notice">La creación autoriza y reserva el envío completo. No requiere aprobación del destino; el despacho se confirma por separado.</p>}
    <div className="creation-grid">
      <section className="creation-catalog" aria-label="Catálogo de origen" aria-busy={busy}>
        <header><h2>Disponibilidad en {sourceName}</h2><p>Disponibilidad orientativa. El servidor validará todas las cantidades al enviar; las páginas no son una foto atómica del stock.</p>
          <div className="creation-filters"><label>{productKind ? 'Buscar nombre o dato del producto' : 'Buscar marca o modelo'}<input type="search" value={filter.search} onChange={e => changeFilter({ ...filter, search: e.target.value })} /></label>
            {!productKind && <label>Marca<select value={filter.brand} onChange={e => changeFilter({ ...filter, brand: e.target.value })}><option value="">Todas las marcas</option>{metadata.brands.map(brand => <option key={brand}>{brand}</option>)}</select></label>}
            {!productKind && <label>Polaridad<select value={filter.polarity} onChange={e => {
              const polarity = e.target.value;
              if (polarity === '' || polarity === 'L' || polarity === 'R') changeFilter({ ...filter, polarity });
            }}><option value="">Todas</option><option value="L">Izquierda [L]</option><option value="R">Derecha [R]</option></select></label>}</div>
        </header>
        {busy && <p className="message" role="status">Actualizando catálogo completo…</p>}
        {stale && visible && <p className="message" role="status">Disponibilidad desactualizada: se conserva la última consulta completa.</p>}
        {error && <p className="message" role="alert">{error}</p>}
        <button id="creation-retry" type="button" className="creation-retry" onClick={() => { if (current()) read.current('manual'); }}>Reintentar catálogo</button>
        <div className="creation-table" onFocusCapture={event => {
          const target = event.target;
          if ((target instanceof HTMLInputElement || target instanceof HTMLButtonElement)
            && typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        }}><table className={productKind ? 'creation-table-other' : 'creation-table-battery'}><caption className="sr-only">{productKind ? `Productos disponibles en ${sourceName}` : `Catálogo de ${sourceName}`}</caption><thead><tr>{(productKind ? ['Producto', 'Detalle', 'Disponible', 'Cantidad', 'Acción'] : ['Batería', 'Polaridad', 'Disponible', 'Cantidad', 'Acción']).map(text => <th key={text} scope="col">{text}</th>)}</tr></thead>
          {productKind
            ? <tbody>{pageRows.map(row => {
              const selected = cart?.lines.find(line => line.item.variant_id === row.variant_id);
              return <tr key={row.variant_id}>
                <td className="creation-product"><strong>{row.name}</strong></td><td data-label="Detalle">{row.detail === row.name ? '' : row.detail}</td><td data-label="Disponible">{row.available.toString()}{row.available === 0n && <small>Sin disponible</small>}</td>
                <td data-label="Cantidad"><input id={`source-quantity-${row.variant_id}`} aria-label={`Cantidad ${rowLabel(row)}`} inputMode="numeric" value={quantities[row.variant_id] ?? '1'} disabled={row.available === 0n} onChange={e => {
                  if (!guardedCart()) return;
                  setQuantities(previous => ({ ...previous, [row.variant_id]: e.target.value }));
                }} /></td><td><button type="button" disabled={row.available === 0n} aria-label={`Añadir ${rowLabel(row)}`} onClick={() => {
                  if (!guardedCart()) return;
                  if (editCart((draft, latest) => addCartItem(draft, latest, row.variant_id, quantities[row.variant_id] ?? '1'))) focusAdd(row.variant_id);
                }}>{selected ? 'Añadir más' : 'Añadir'}</button>
                  {selected && <small className="creation-selected">En la selección: {selected.quantity.toString()}</small>}</td>
              </tr>; })}</tbody>
            : groupItems(batteryRows(pageRows)).map(group => <tbody key={group[0].catalog_entry_id} className="creation-model-group" aria-label={`${group[0].name} · ${group[0].battery.capacity_ah} Ah`}>
              <tr className="creation-model-heading"><td colSpan={5}><strong>{group[0].name}</strong><span>{group[0].battery.capacity_ah} Ah</span><small>{group.length} {group.length === 1 ? 'variante' : 'variantes'}</small></td></tr>
              {group.map(row => {
                const selected = cart?.lines.find(line => line.item.variant_id === row.variant_id);
                return <tr key={row.variant_id}>
                  <td className="creation-product"><strong>{row.name}</strong><small>{row.battery.capacity_ah} Ah</small></td><td data-label="Polaridad"><span className="polarity">{row.battery.polarity}</span></td><td data-label="Disponible">{row.available.toString()}{row.available === 0n && <small>Sin disponible</small>}</td>
                  <td data-label="Cantidad"><input id={`source-quantity-${row.variant_id}`} aria-label={`Cantidad ${row.battery.model} ${row.battery.polarity}`} inputMode="numeric" value={quantities[row.variant_id] ?? '1'} disabled={row.available === 0n} onChange={e => {
                    if (!guardedCart()) return;
                    setQuantities(previous => ({ ...previous, [row.variant_id]: e.target.value }));
                  }} /></td><td><button type="button" disabled={row.available === 0n} aria-label={`Añadir ${row.battery.model} ${row.battery.polarity}`} onClick={() => {
                    if (!guardedCart()) return;
                    if (editCart((draft, latest) => addCartItem(draft, latest, row.variant_id, quantities[row.variant_id] ?? '1'))) focusAdd(row.variant_id);
                  }}>{selected ? 'Añadir más' : 'Añadir'}</button>
                    {selected && <small className="creation-selected">En la selección: {selected.quantity.toString()}</small>}</td>
                </tr>; })}</tbody>)}</table></div>
        {visible && rows.length === 0 && <p role="status" className="message">No hay variantes para esta consulta.</p>}
        <footer className="creation-pager"><span>Mostrando {rows.length ? (displayedPage - 1) * 25 + 1 : 0}–{Math.min(displayedPage * 25, rows.length)} de {rows.length} variantes</span>
          <button type="button" aria-label="Página anterior" disabled={displayedPage <= 1} onClick={() => { if (current()) setPage(displayedPage - 1); }}>Anterior</button><span>{displayedPage} / {lastPage}</span>
          <button type="button" aria-label="Página siguiente" disabled={displayedPage >= lastPage} onClick={() => { if (current()) setPage(displayedPage + 1); }}>Siguiente</button></footer>
      </section>
      <aside className="creation-cart" aria-label="Carrito de transferencia"><header><h2>{productKind ? direct ? 'Productos en el envío' : 'Productos en la solicitud' : direct ? 'Baterías en el envío' : 'Baterías en la solicitud'}</h2><p>{cartQuery === ''
        ? `${cartLines.length} ${cartLines.length === 1 ? 'variante' : 'variantes'}`
        : `${visibleCartLines.length} de ${cartLines.length} líneas`}</p></header>
        {(cart?.lines.length ?? 0) > 0 && <input type="search" className="creation-cart-filter" aria-label="Filtrar líneas del carrito" placeholder="Filtrar líneas…" value={cartFilter} onChange={e => setCartFilter(e.target.value)} />}
        {!cart?.lines.length && <p>{productKind ? 'Agregá productos del catálogo de origen.' : 'Agregá baterías del catálogo de origen.'}</p>}
        {cart !== null && cartQuery !== '' && visibleCartLines.length === 0 && <p className="creation-cart-empty" role="status">Ninguna línea del carrito coincide con la búsqueda.</p>}
        {visibleCartLines.map(line => <article key={line.item.variant_id} className="creation-cart-line">
          <div className="creation-cart-line-main">
            <h3>{line.item.name}</h3>
            {line.item.battery !== null && <span className="polarity">{line.item.battery.polarity}</span>}
            <small>{line.item.detail}</small>
          </div>
          <small className="creation-cart-stock">Disponible: {line.available === null ? 'Variante ausente' : line.available.toString()}</small>
          {status?.invalid.includes(line.item.variant_id) && <p className="message creation-cart-invalid" role="alert">Selección inválida: revisá la cantidad o quitá la variante. No se ajustó automáticamente.</p>}
          <div className="creation-stepper"><button type="button" aria-label={`Reducir ${rowLabel(line.item)}`} onClick={() => {
            if (!guardedCart()) return;
            if (line.quantity === 1n) { if (editCart((draft, latest) => removeCartItem(draft, latest, line.item.variant_id))) focusAdd(line.item.variant_id); }
            else editCart((draft, latest) => setCartQuantity(draft, latest, line.item.variant_id, line.quantity - 1n));
          }}>−</button><input aria-label={`Cantidad seleccionada ${rowLabel(line.item)}`} inputMode="numeric" value={line.quantity.toString()} onChange={e => {
            if (!guardedCart()) return;
            if (e.target.value === '0') { if (editCart((draft, latest) => removeCartItem(draft, latest, line.item.variant_id))) focusAdd(line.item.variant_id); }
            else editCart((draft, latest) => setCartQuantity(draft, latest, line.item.variant_id, e.target.value));
          }} /><button type="button" aria-label={`Aumentar ${rowLabel(line.item)}`} onClick={() => {
            if (!guardedCart()) return;
            editCart((draft, latest) => setCartQuantity(draft, latest, line.item.variant_id, line.quantity + 1n));
          }}>+</button></div>
          <button type="button" className="creation-remove" aria-label={`Quitar ${rowLabel(line.item)}`} onClick={() => {
            if (editCart((draft, latest) => removeCartItem(draft, latest, line.item.variant_id))) focusAdd(line.item.variant_id);
          }}>Quitar</button>
        </article>)}
        <footer className="creation-cart-footer">
          {quantityError && <p className="message" role="alert">{quantityError}</p>}
          <p className="creation-cart-count">{cartLines.length} {cartLines.length === 1 ? 'línea' : 'líneas'} · {cartUnits.toString()} {cartUnits === 1n ? 'unidad' : 'unidades'}</p>
          <p className="creation-total">Total a transferir <strong role="note" aria-label="Total a transferir">{status?.total.toString() ?? '0'} {productKind ? 'productos' : 'baterías'}</strong></p>
          <p className="creation-draft-notice">Este borrador no reserva ni mueve existencias.</p><button type="button" className="primary" disabled={!snapshot && !status?.ready} onClick={event => openReview(event.currentTarget)}>{direct ? 'Revisar envío' : 'Revisar solicitud'}</button>
          <p>El envío es manual desde la revisión. Recargar o cerrar la pestaña pierde la recuperación en memoria.</p>
        </footer>
      </aside>
    </div>
    </fieldset>}
    </div>
    </section>
    {visibleReview && <TransferReview controller={controller} metadata={metadata} ownerTag={key!} snapshot={visibleReview.snapshot}
      busy={inFlight} error={sendError?.owner === key ? sendError.text : ''} result={visibleOutcome} returnFocus={reviewTrigger.current}
      onClose={closeReview} onEdit={() => {
        const archived = recovery.getCurrent(controller.getTransferAuthority);
        if (archived?.phase === 'unknown') requestCaution('edit'); else closeReview();
      }} onBack={() => { if (current() && !inFlight) closeCreation(); }} onSend={submit => { void send(submit); }}
      onDetail={onDetail ? id => {
        const latest = current(); const session = latest?.session;
        if (latest && session?.authenticated && !inFlight && outcome?.owner === key && outcome.result.record.id === id)
          onDetail(id, `${latest.epoch}/${session.identity.account_id}/${session.identity.location.id}`);
      } : undefined} />}
    {pending && <div className="creation-dialog-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="discard-title" className="creation-dialog" onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); closeDialog(); }
      if (e.key === 'Tab') {
        const buttons = e.currentTarget.querySelectorAll('button');
        if (e.shiftKey && document.activeElement === buttons[0]) { e.preventDefault(); buttons[1]?.focus(); }
        else if (!e.shiftKey && document.activeElement === buttons[1]) { e.preventDefault(); buttons[0]?.focus(); }
      }
    }}><h2 id="discard-title">{snapshot ? 'Antes de cambiar la solicitud' : '¿Descartar la selección?'}</h2>
      <p>{snapshot ? snapshot.phase === 'unknown' ? 'La solicitud puede haberse creado. Cambiarla puede generar otra solicitud; reintentá primero la misma para comprobarlo.' : 'Se conserva la revisión hasta que confirmes el cambio.' : 'Se eliminarán las líneas para cambiar de origen o volver al inventario.'}</p>
      {snapshot && <p>{pending === 'back' ? 'Al volver se conserva el intento en esta App, no al recargar o cerrar la pestaña.' : 'Primero se restaurarán todas las cantidades con el catálogo actual; no se ajustarán automáticamente. Un cambio real requerirá una nueva revisión.'}</p>}
      {quantityError && <p role="alert">{quantityError}</p>}
      <button ref={cancel} type="button" onClick={closeDialog}>Conservar selección</button><button type="button" onClick={acknowledge}>{snapshot ? pending === 'back' ? 'Volver conservando el intento' : 'Entiendo el riesgo, habilitar edición' : 'Descartar selección'}</button>
    </section></div>}
  </div>;
}
