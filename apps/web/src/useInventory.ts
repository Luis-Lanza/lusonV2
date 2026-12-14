import { useCallback, useEffect, useRef, useState } from 'react';
import { initialQuery, parseInventory, parseMetadata, parseSession, queryURL, validSearch } from './domains/model';
import type { Inventory, Metadata, Query, Session } from './domains/model';
import { createHttp, type HttpMethod } from './shared/http';
import { useRealtime } from './useRealtime';
import type { Recovery } from './useRealtime';
import { createTransferDecisionRecovery, decisionOwner, type DecisionOwner, type TransferDecisionRecovery } from './features/transfer/transferDecisionRecovery';
import type { TransferRecord, TransferStatus } from './domains/transferModel';
import { createTransferReceiptRecovery, type TransferReceiptRecovery } from './features/transfer/transferReceiptRecovery';
import { createTransferDispatchRecovery, type TransferDispatchRecovery } from './features/transfer/transferDispatchRecovery';
import { createTransferCancellationRecovery, type TransferCancellationRecovery } from './features/transfer/transferCancellationRecovery';
import { createTransferCountCorrectionRecovery, type TransferCountCorrectionRecovery } from './features/transfer/transferCountCorrectionRecovery';
import type { CountOperation } from './features/transfer/transferCountCorrectionModel';
import { createTransferRestitutionRecovery, type TransferRestitutionRecovery } from './features/transfer/transferRestitutionRecovery';
import type { RestitutionOperation } from './features/transfer/transferRestitutionModel';
import type { DispatchReconciliationOperation } from './features/transfer/transferDispatchReconciliationModel';

class HTTPError extends Error {
  constructor(public status: number) { super('HTTP request failed'); }
}
export function errorMessage(error: unknown): string {
  if (error instanceof HTTPError) {
    switch (error.status) {
      case 400: return 'Solicitud inválida. Revisá los datos e intentá de nuevo.';
      case 401: return 'Usuario o contraseña incorrectos.';
      case 403: return 'Solicitud no autorizada. Actualizá la sesión e intentá de nuevo.';
      case 429: return 'Demasiados intentos. Esperá un minuto antes de volver a intentar.';
      case 503: return 'Servicio no disponible. Intentá de nuevo más tarde.';
    }
  }
  return error instanceof Error && (error.message.startsWith('Respuesta inválida') || error.message.startsWith('La cuenta requiere'))
    ? error.message : 'No se pudo conectar con el servidor. Intentá de nuevo.';
}
async function request(path: string, init: RequestInit = {}, expected = 200, passive = false): Promise<string> {
  // Selectors are additive: never erase Content-Type or memory CSRF headers. The request's own headers
  // travel as they were stated and the transport adds the pair it always added; the badge of a passive
  // read is the last one in, so no caller can erase it.
  const stated = init.headers as Record<string, string> | undefined;
  const headers = passive ? { ...stated, 'X-Luson-Passive': '1' } : stated;
  // The client reads the fetcher of this moment, as this module always did: a test that stubs the global
  // one after the module was loaded still owns every request.
  const outcome = await createHttp().send({ path, method: init.method as HttpMethod | undefined,
    credentials: init.credentials, cache: init.cache, signal: init.signal ?? undefined,
    body: (init.body ?? undefined) as string | FormData | undefined, headers });
  // A request without an answer is the connection it never reached, worded as it always was.
  if (outcome.kind !== 'answer') throw new Error('No se pudo conectar con el servidor. Intentá de nuevo.');
  if (outcome.status !== expected) {
    if (outcome.status >= 200 && outcome.status < 300) throw new Error('Respuesta inválida del servidor.');
    throw new HTTPError(outcome.status);
  }
  return outcome.raw;
}
type Job = { sequence: number; reason: 'initial' | 'manual' | 'event'; full: boolean };
type Read = { auth: number; generation: number; dirty: boolean; full: boolean };
type Bootstrap = { settled: Promise<void>; controller: AbortController; uncertain: boolean; cancelTimeout: () => void };
export interface TransferAuthority { epoch: number; ready: boolean; session: Session | null; sessionGeneration?: number }
export interface TransferController {
  authorityEpoch: number;
  getTransferAuthority: () => TransferAuthority;
  subscribeTransferInvalidation: (listener: () => void) => () => void;
  settleUnauthorized: (expectedEpoch: number) => Promise<Recovery>;
  decisionRecovery?: TransferDecisionRecovery;
  dispatchRecovery?: TransferDispatchRecovery;
  receiptRecovery?: TransferReceiptRecovery;
  cancellationRecovery?: TransferCancellationRecovery;
  restitutionRecovery?: TransferRestitutionRecovery;
  confirmTransferRestitution?: (owner: DecisionOwner, operation: RestitutionOperation) => void;
  confirmTransferDispatchReconciliation?: (owner: DecisionOwner, operation: DispatchReconciliationOperation) => void;
  countCorrectionRecovery?: TransferCountCorrectionRecovery;
  confirmTransferCountCorrection?: (owner: DecisionOwner, operation: CountOperation) => void;
  confirmTransferCreation?: (owner: DecisionOwner, record: TransferRecord) => void;
  confirmTransferCancellation?: (owner: DecisionOwner, record: TransferRecord) => void;
  confirmTransferReceipt?: (owner: DecisionOwner, record: TransferRecord) => void;
  confirmTransferDispatch?: (owner: DecisionOwner) => void;
  confirmTransferDecision?: (owner: DecisionOwner, status: TransferStatus) => void;
}

export type PrivateScope = 'admin' | 'password';
export interface PrivateController {
  privateOwner: (scope: PrivateScope) => string | null;
  privateRequest: (owner: string, scope: PrivateScope, path: string, signal: AbortSignal, method?: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: object, expected?: number) => Promise<string>;
  changePassword: (owner: string, current: string, next: string, signal: AbortSignal) => Promise<void>;
  refreshBranches: (owner: string) => void;
}

export interface SourceInventoryController {
  authorityEpoch: number;
  getTransferAuthority: () => TransferAuthority;
  subscribeSourceInventoryInvalidation: (listener: () => void) => () => void;
}

export type Controller = ReturnType<typeof useInventory>;

// The rendición screens read their own document on every invalidation, but the shell mounts them
// without a controller. Their fan-out therefore lives beside the transfer one and at module scope,
// notified by the same `transfers` frame the settlement's own trigger (058) publishes: the branch's
// stream already resolves the audience from the session, so no screen opens a second EventSource
// and no new scope is invented (S8, S9, S10).
const closingListeners = new Set<() => void>();
export function subscribeClosingInvalidation(listener: () => void): () => void {
  closingListeners.add(listener);
  return () => { closingListeners.delete(listener); };
}
// Only the shell notifies, and only after its own readiness and authority checks: a subscriber
// never receives a payload and one that fails cannot interrupt the readers of the same frame.
export function notifyClosingInvalidation(): void {
  for (const listener of [...closingListeners]) {
    try { listener(); } catch { /* No subscriber payload or error is logged. */ }
  }
}
// The list of motives is global, so its scope carries no location and the frame reaches every
// session: whoever has the cash screen or the catalogue open re-reads the list it is showing.
const catalogueListeners = new Set<() => void>();
export function subscribeCatalogueInvalidation(listener: () => void): () => void {
  catalogueListeners.add(listener);
  return () => { catalogueListeners.delete(listener); };
}
export function notifyCatalogueInvalidation(): void {
  for (const listener of [...catalogueListeners]) {
    try { listener(); } catch { /* No subscriber payload or error is logged. */ }
  }
}
// The battery case is a participant audience of its own (S19, 070): the branch that owns the case
// and the warehouse that moves it share one document, so the frame is delivered by location and
// carries no record. Every warranty screen re-reads what it was showing, and one that fails cannot
// interrupt another reader of the same frame.
const warrantyListeners = new Set<() => void>();
export function subscribeWarrantyInvalidation(listener: () => void): () => void {
  warrantyListeners.add(listener);
  return () => { warrantyListeners.delete(listener); };
}
export function notifyWarrantyInvalidation(): void {
  for (const listener of [...warrantyListeners]) {
    try { listener(); } catch { /* No subscriber payload or error is logged. */ }
  }
}
// The low stock counter beside the inventory entry is a read of the caller's own stock that no screen
// owns: it follows the very invalidation the stock listing follows, so a balance that moved and a
// threshold that changed (S10) reach it through the one `inventory` frame without a reload. One
// reader of a frame that fails cannot interrupt the others, and no payload is ever delivered.
const lowStockListeners = new Set<() => void>();
export function subscribeLowStockInvalidation(listener: () => void): () => void {
  lowStockListeners.add(listener);
  return () => { lowStockListeners.delete(listener); };
}
export function notifyLowStockInvalidation(): void {
  for (const listener of [...lowStockListeners]) {
    try { listener(); } catch { /* No subscriber payload or error is logged. */ }
  }
}
// The kind selection and the stock selection belong to the caller's own listing, which
// now holds both kinds of stock and can be narrowed to its low stock. Consulting another
// location stays the read-only consultation it already is, so that listing keeps the
// battery-only, unfiltered read it has today.
function listedQuery(query: Query, assigned: number): Query {
  return query.location === assigned ? query : { ...query, kind: undefined, stock: undefined };
}
export function useInventory() {
  const [decisionRecovery] = useState(createTransferDecisionRecovery);
  const [dispatchRecovery] = useState(createTransferDispatchRecovery);
  const [receiptRecovery] = useState(createTransferReceiptRecovery);
  const [cancellationRecovery] = useState(createTransferCancellationRecovery);
  const [countCorrectionRecovery] = useState(createTransferCountCorrectionRecovery);
  const [restitutionRecovery] = useState(createTransferRestitutionRecovery);
  const [session, setSession] = useState<Session | null>(null);
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [data, setData] = useState<Inventory | null>(null);
  const [query, setQuery] = useState<Query>(initialQuery(1));
  const [job, setJob] = useState<Job>({ sequence: 0, reason: 'initial', full: true });
  const [loading, setLoading] = useState(false);
  const [authBusy, setAuthBusy] = useState(true);
  const [formError, setFormError] = useState('');
  const [resultsError, setResultsError] = useState('');
  const [realtimeError, setRealtimeError] = useState('');
  const [focusLogin, setFocusLogin] = useState(0);
  const authGeneration = useRef(0);
  const readGeneration = useRef(0);
  const active = useRef(new Set<AbortController>());
  const privateActive = useRef(new Set<AbortController>());
  const [authNotice, setAuthNotice] = useState('');
  const inFlight = useRef<Read | null>(null);
  const csrf = useRef('');
  const mounted = useRef(true);
  const bootstrap = useRef<Bootstrap | null>(null);
  const mutation = useRef(false);
  const authorityState = useRef({ session, authBusy });
  authorityState.current = { session, authBusy };
  const transferListeners = useRef(new Set<{ epoch: number; listener: () => void }>());
  const sourceInventoryListeners = useRef(new Set<{ epoch: number; listener: () => void }>());
  const neutralProbe = useRef<{ epoch: number; promise: Promise<Recovery>; cancel: () => void } | null>(null);
  const unauthorizedCooldown = useRef({ epoch: -1, until: 0 });
  const validateLatest = useRef<(signal: AbortSignal) => Promise<Recovery>>(async () => 'unavailable');
  // Auth-only fingerprint detects even in-place changes before React renders.
  // Recovery receives only the monotonic generation, never this credential tag.
  const sessionFence = useRef({ fingerprint: '', generation: 0 });
  // This is not a pure getter: it advances the session fence generation when the auth
  // fingerprint changes and synchronizes the restitution recovery store, so each call has
  // side effects. The shell calls it during render on purpose (this hook body, App.tsx and
  // InventoryView) to advance the fence before children render. Changing that call pattern
  // is a fence redesign, not a local cleanup.
  const getTransferAuthority = useCallback((): TransferAuthority => {
    const session = authorityState.current.session;
    const fingerprint = session?.authenticated ? JSON.stringify([session.identity.account_id, session.identity.username,
      session.identity.location.id, session.identity.location.name, session.identity.must_change_password, session.expires_at, session.csrf_token]) : '';
    if (sessionFence.current.fingerprint !== fingerprint) {
      sessionFence.current = { fingerprint, generation: sessionFence.current.generation + 1 };
    }
    const authority = { epoch: authGeneration.current, session, sessionGeneration: sessionFence.current.generation,
      ready: mounted.current && !mutation.current && !authorityState.current.authBusy && !!session?.authenticated && session.identity.must_change_password === false };
    restitutionRecovery.synchronize(decisionOwner(authority));
    return authority;
  }, [restitutionRecovery]);
  // Controller memory survives pane remounts, but never authority retirement.
  getTransferAuthority();
  const subscribeTransferInvalidation = useCallback((listener: () => void) => {
    const entry = { epoch: authGeneration.current, listener };
    transferListeners.current.add(entry);
    return () => { transferListeners.current.delete(entry); };
  }, []);
  const subscribeSourceInventoryInvalidation = useCallback((listener: () => void) => {
    const entry = { epoch: authGeneration.current, listener };
    sourceInventoryListeners.current.add(entry);
    return () => { sourceInventoryListeners.current.delete(entry); };
  }, []);
  const settleUnauthorized = useCallback(async (expectedEpoch: number): Promise<Recovery> => {
    const authority = getTransferAuthority();
    if (!authority.ready || authority.epoch !== expectedEpoch) return 'anonymous';
    if (neutralProbe.current?.epoch === expectedEpoch) {
      unauthorizedCooldown.current = { epoch: expectedEpoch, until: Date.now() + 5000 };
      return neutralProbe.current.promise;
    }
    const cooldown = unauthorizedCooldown.current;
    if (cooldown.epoch === expectedEpoch && Date.now() < cooldown.until) return 'unavailable';
    unauthorizedCooldown.current = { epoch: expectedEpoch, until: Date.now() + 5000 };
    return validateLatest.current(new AbortController().signal);
  }, [getTransferAuthority]);
  function decisionIsCurrent(owner: DecisionOwner) {
    const now = decisionOwner(getTransferAuthority());
    return !!now && now.account === owner.account && now.location === owner.location
      && now.epoch === owner.epoch && now.generation === owner.generation;
  }
  function notifyTransfers(epoch: number, owner?: DecisionOwner) {
    const authority = getTransferAuthority();
    if (!authority.ready || authority.epoch !== epoch) return;
    // A settlement writes a fact of the branch and the server frames it in this same event: the
    // rendición readers refresh with it, so the freeze and the acceptance arrive without a reload.
    notifyClosingInvalidation();
    for (const entry of [...transferListeners.current]) {
      if (owner && !decisionIsCurrent(owner)) return;
      if (entry.epoch !== epoch || !transferListeners.current.has(entry) || !current(epoch) || mutation.current) continue;
      // A failed subscriber must not interrupt other readers or inventory resync.
      try { entry.listener(); } catch { /* No subscriber payload or error is logged. */ }
    }
  }

  function notifySourceInventory(epoch: number, owner?: DecisionOwner) {
    for (const entry of [...sourceInventoryListeners.current]) {
      const authority = getTransferAuthority();
      if (!authority.ready || authority.epoch !== epoch || (owner && !decisionIsCurrent(owner))) return;
      if (entry.epoch !== epoch || !sourceInventoryListeners.current.has(entry) || !current(epoch) || mutation.current) continue;
      // Signals have no data; subscriber failures must not disrupt other readers.
      try { entry.listener(); } catch { /* No subscriber payload or error is logged. */ }
    }
  }

  // Retiring every read is a call-time operation over this hook's own refs, so its identity is
  // stable: a render never restarts an effect that cancels reads.
  const cancelReads = useCallback(() => {
    readGeneration.current++; inFlight.current = null;
    for (const controller of active.current) controller.abort();
    active.current.clear();
  }, []);
  function clearProtected() {
    neutralProbe.current?.cancel(); neutralProbe.current = null;
    cancelReads();
    for (const controller of privateActive.current) controller.abort();
    privateActive.current.clear();
    setMetadata(null); setData(null); setResultsError(''); setRealtimeError(''); setLoading(false);
    csrf.current = ''; authorityState.current.session = null; setSession(null);
    restitutionRecovery.synchronize(null);
  }
  // A read is current only while its authority and its generation are. The guard reads refs alone,
  // so its identity is stable and listing it in a dependency list cannot restart a read.
  const current = useCallback((auth: number, read?: number) =>
    mounted.current && authGeneration.current === auth && (read === undefined || readGeneration.current === read), []);
  function initial(next: Session) {
    csrf.current = next.csrf_token; authorityState.current.session = next; setSession(next);
    if (next.authenticated && next.identity.must_change_password === false) {
      // The stock screen lists both kinds at once for the caller's own location,
      // warehouse or branch: a branch reads its own product stock too.
      setQuery(initialQuery(next.identity.location.id, 'all'));
      setJob(previous => ({ sequence: previous.sequence + 1, reason: 'initial', full: true }));
    }
  }
  async function restore(anonymousOnly = false, message = '', reconcile = false) {
    // Session GET can write cookies. Do not overlap it with another bootstrap,
    // or mistake abort/generation guards for rollback of browser cookie headers.
    const previous = bootstrap.current;
    if (previous) {
      await previous.settled;
      // Concurrent restoration attempts share the existing result, not a queue
      // of subsequent cookie writers. An uncertain result cannot be retried here.
      return;
    }
    if (!mounted.current) return;
    stopRealtime();
    const auth = ++authGeneration.current;
    clearProtected(); setAuthBusy(true); setFormError(message);
    if (anonymousOnly) setFocusLogin(n => n + 1);
    const controller = new AbortController();
    let settle!: () => void;
    const gate: Bootstrap = { settled: new Promise(resolve => { settle = resolve; }), controller, uncertain: false, cancelTimeout: () => {} };
    bootstrap.current = gate;
    let timedOut!: () => void;
    const timeout = new Promise<never>((_, reject) => {
      timedOut = () => { gate.uncertain = true; controller.abort(); reject(new Error('Bootstrap timeout')); };
    });
    const timer = setTimeout(timedOut, 10000);
    gate.cancelTimeout = () => clearTimeout(timer);
    try {
      const next = await Promise.race([
        request('/api/auth/session', { signal: controller.signal }, 200, true).then(raw => parseSession(raw)), timeout,
      ]);
      if (!current(auth)) return;
      if (anonymousOnly && next.authenticated && !reconcile) throw new Error('Respuesta inválida del servidor.');
      initial(next);
    } catch (error) {
      if (controller.signal.aborted) gate.uncertain = true;
      if (current(auth)) setFormError(errorMessage(error));
    } finally {
      clearTimeout(timer); settle();
      // Uncertain cookie-writing aborts remain a fail-closed mutation barrier.
      if (!gate.uncertain && bootstrap.current === gate) bootstrap.current = null;
      if (current(auth)) setAuthBusy(false);
    }
  }
  function expire() {
    stopRealtime();
    void restore(true, 'La sesión venció. Iniciá sesión nuevamente.');
  }
  function invalidate(full: boolean) {
    if (!session?.authenticated || authBusy || mutation.current) return;
    // The counter beside the inventory entry is the same staleness the listing is: it re-reads with
    // every invalidation this hook admits, and never on a timer of its own (S7, S10).
    notifyLowStockInvalidation();
    const pending = inFlight.current;
    if (pending && current(pending.auth, pending.generation)) {
      pending.dirty = true; pending.full ||= full;
    } else setJob(previous => ({ sequence: previous.sequence + 1, reason: 'event', full: previous.reason === 'event' ? previous.full || full : full }));
  }
  async function validateCurrent(signal: AbortSignal): Promise<Recovery> {
    const auth = authGeneration.current;
    if (!session?.authenticated || mutation.current) return 'anonymous';
    setRealtimeError('Se interrumpió la conexión. Podés volver a consultar.');
    try {
      const raw = await request('/api/auth/validate', { signal }, 200, true);
      if (!current(auth) || signal.aborted || mutation.current) return 'anonymous';
      // Anonymous validate deliberately has no CSRF: only the distinct bootstrap
      // endpoint may establish the anonymous mutation token.
      let anonymous: boolean;
      try {
        const value: unknown = JSON.parse(raw);
        anonymous = value !== null && typeof value === 'object' && !Array.isArray(value)
          && Object.keys(value).length === 1 && (value as { authenticated?: unknown }).authenticated === false;
      } catch { throw new Error('Respuesta inválida del servidor.'); }
      if (anonymous) { stopRealtime(); void restore(true, '', true); return 'anonymous'; }
      const next = parseSession(raw);
      if (!next.authenticated) throw new Error('Respuesta inválida del servidor.');
      const before = session.identity; const after = next.identity;
      const same = before.account_id === after.account_id && before.username === after.username
        && before.location.id === after.location.id && before.location.name === after.location.name
        && session.csrf_token === next.csrf_token && before.must_change_password === after.must_change_password;
      if (!same) {
        stopRealtime(); authGeneration.current++; clearProtected(); initial(next);
      }
      // A healthy probe leaves the Session object, query, snapshot and CSRF alone.
      return 'authorized';
    } catch (error) {
      if (current(auth) && !signal.aborted) setRealtimeError(errorMessage(error));
      return 'unavailable';
    }
  }
  async function validate(signal: AbortSignal): Promise<Recovery> {
    const epoch = authGeneration.current;
    if (signal.aborted || !getTransferAuthority().ready) return 'anonymous';
    if (neutralProbe.current?.epoch === epoch) return neutralProbe.current.promise;
    neutralProbe.current?.cancel();
    const controller = new AbortController();
    let finish!: (value: Recovery) => void;
    const bounded = new Promise<Recovery>(resolve => { finish = resolve; });
    const timer = setTimeout(() => { controller.abort(); finish('unavailable'); }, 5000);
    const promise = Promise.race([validateCurrent(controller.signal), bounded]).finally(() => {
      clearTimeout(timer);
      if (neutralProbe.current?.promise === promise) neutralProbe.current = null;
    });
    neutralProbe.current = { epoch, promise, cancel: () => { clearTimeout(timer); controller.abort(); finish('anonymous'); } };
    return promise;
  }
  validateLatest.current = validate;
  const creationEffects = useRef<(owner: DecisionOwner, record: TransferRecord) => void>(() => {});
  creationEffects.current = (owner, record) => {
    if (!decisionIsCurrent(owner) || record.creator_location_id !== owner.location) return;
    notifyTransfers(owner.epoch, owner);
    if (record.kind === 'direct_shipment' && decisionIsCurrent(owner)) {
      invalidate(false); notifySourceInventory(owner.epoch, owner);
    }
  };
  const confirmTransferCreation = useCallback((owner: DecisionOwner, record: TransferRecord) => creationEffects.current(owner, record), []);
  const decisionEffects = useRef<(owner: DecisionOwner, status: TransferStatus) => void>(() => {});
  decisionEffects.current = (owner, status) => {
    if (!decisionIsCurrent(owner) || status === 'pending') return;
    notifyTransfers(owner.epoch, owner);
    if ((status === 'approved' || status === 'in_transit') && decisionIsCurrent(owner)) {
      invalidate(false); notifySourceInventory(owner.epoch, owner);
    }
  };
  const confirmTransferDecision = useCallback((owner: DecisionOwner, status: TransferStatus) => decisionEffects.current(owner, status), []);
  const receiptEffects = useRef<(owner: DecisionOwner, record: TransferRecord) => void>(() => {});
  receiptEffects.current = (owner, record) => {
    if (!decisionIsCurrent(owner) || record.status !== 'received' || record.destination_location_id !== owner.location) return;
    notifyTransfers(owner.epoch, owner);
    if (record.receipt.items.some(line => line.expected_quantity > 0n && line.available_quantity > 0n) && decisionIsCurrent(owner)) {
      invalidate(false); notifySourceInventory(owner.epoch, owner);
    }
  };
  const confirmTransferReceipt = useCallback((owner: DecisionOwner, record: TransferRecord) => receiptEffects.current(owner, record), []);
  const cancellationEffects = useRef<(owner: DecisionOwner, record: TransferRecord) => void>(() => {});
  cancellationEffects.current = (owner, record) => {
    if (!decisionIsCurrent(owner) || record.status !== 'cancelled'
      || (record.origin_location_id !== owner.location && record.destination_location_id !== owner.location)) return;
    notifyTransfers(owner.epoch, owner);
    if (record.decision_location_id !== undefined && decisionIsCurrent(owner)) {
      invalidate(false); notifySourceInventory(owner.epoch, owner);
    }
  };
  const confirmTransferCancellation = useCallback((owner: DecisionOwner, record: TransferRecord) => cancellationEffects.current(owner, record), []);
  const countCorrectionEffects = useRef<(owner: DecisionOwner, operation: CountOperation) => void>(() => {});
  countCorrectionEffects.current = (owner, operation) => {
    if (!decisionIsCurrent(owner) || operation.actor_location_id !== owner.location) return;
    // Detached panes can retain pins: retire this request before any fanout,
    // including proposals, rejections and zero-delta acceptances.
    restitutionRecovery.invalidate(owner, operation.request_id, 'restitution');
    if (!decisionIsCurrent(owner)) return;
    restitutionRecovery.invalidate(owner, operation.request_id, 'count');
    if (!decisionIsCurrent(owner)) return;
    notifyTransfers(owner.epoch, owner);
    if (operation.action === 'accept' && decisionIsCurrent(owner)) {
      invalidate(false);
      if (decisionIsCurrent(owner)) notifySourceInventory(owner.epoch, owner);
    }
  };
  const confirmTransferCountCorrection = useCallback((owner: DecisionOwner, operation: CountOperation) => countCorrectionEffects.current(owner, operation), []);
  const restitutionEffects = useRef<(owner: DecisionOwner, operation: RestitutionOperation) => void>(() => {});
  restitutionEffects.current = (owner, operation) => {
    if (!decisionIsCurrent(owner) || operation.actor_location_id !== owner.location) return;
    notifyTransfers(owner.epoch, owner);
    // Destination confirms, origin is credited. These are read invalidations,
    // independent of the currently selected inventory location.
    if (operation.action === 'accept' && decisionIsCurrent(owner)) {
      invalidate(false);
      if (decisionIsCurrent(owner)) notifySourceInventory(owner.epoch, owner);
    }
  };
  const confirmTransferRestitution = useCallback((owner: DecisionOwner, operation: RestitutionOperation) => restitutionEffects.current(owner, operation), []);
  const reconciliationEffects = useRef<(owner: DecisionOwner, operation: DispatchReconciliationOperation) => void>(() => {});
  reconciliationEffects.current = (owner, operation) => {
    if (!decisionIsCurrent(owner) || operation.actor_location_id !== owner.location) return;
    // Exact historical confirmation invalidates current readers and detached pins.
    // Operation balances are audit evidence, never a replacement inventory snapshot.
    restitutionRecovery.invalidate(owner, operation.request_id, 'restitution');
    if (!decisionIsCurrent(owner)) return;
    restitutionRecovery.invalidate(owner, operation.request_id, 'count');
    if (!decisionIsCurrent(owner)) return;
    notifyTransfers(owner.epoch, owner);
    if (operation.action === 'accept' && decisionIsCurrent(owner)) {
      invalidate(false);
      if (decisionIsCurrent(owner)) notifySourceInventory(owner.epoch, owner);
    }
  };
  const confirmTransferDispatchReconciliation = useCallback((owner: DecisionOwner, operation: DispatchReconciliationOperation) => reconciliationEffects.current(owner, operation), []);
  const realtimeEpoch = authGeneration.current;
  const stopRealtime = useRealtime({ enabled: !!session?.authenticated && session.identity.must_change_password === false && !authBusy, epoch: realtimeEpoch,
    resync: () => { invalidate(true); notifyTransfers(realtimeEpoch); notifySourceInventory(realtimeEpoch); notifyCatalogueInvalidation(); notifyWarrantyInvalidation(); },
    inventory: () => { invalidate(false); notifySourceInventory(realtimeEpoch); },
    transfers: () => notifyTransfers(realtimeEpoch), error: validate,
    catalogue: () => notifyCatalogueInvalidation(),
    warranty: () => notifyWarrantyInvalidation() });

  // The three lifecycles of this hook -- session restoration, the absolute expiry deadline and
  // the login query transition -- are read at the moment they act. Their per-render identity is
  // not a reason to restart a bootstrap, reschedule a deadline or re-issue a read, so they are
  // held here and the effects below list only the values that really decide when they run.
  const sessionLifecycle = useRef({ restore, stopRealtime, expire });
  sessionLifecycle.current = { restore, stopRealtime, expire };
  // A read reads the metadata it already has unless the job is a full one; the cached value is
  // read at call time and is never a reason to run the read effect again.
  const cachedMetadata = useRef(metadata);
  cachedMetadata.current = metadata;
  // The query transition of a read (a location the server retired) retires that read first.
  const change = useCallback((patch: Partial<Query>, paging = false) => {
    cancelReads(); setData(null); setResultsError('');
    setJob(previous => ({ sequence: previous.sequence + 1, reason: 'manual', full: false }));
    setQuery(previous => ({ ...previous, ...patch, page: paging ? patch.page ?? previous.page : 1 }));
  }, [cancelReads]);

  useEffect(() => {
    mounted.current = true; void sessionLifecycle.current.restore();
    return () => {
      mounted.current = false; sessionLifecycle.current.stopRealtime(); authGeneration.current++; cancelReads(); csrf.current = '';
      for (const controller of privateActive.current) controller.abort();
      privateActive.current.clear();
      restitutionRecovery.synchronize(null);
      transferListeners.current.clear(); sourceInventoryListeners.current.clear();
      neutralProbe.current?.cancel(); neutralProbe.current = null;
      const gate = bootstrap.current;
      if (gate) { gate.uncertain = true; gate.cancelTimeout(); gate.controller.abort(); }
    };
    // Session restoration is a mount operation, never a login POST.
  }, [cancelReads, restitutionRecovery]);

  useEffect(() => {
    if (!session?.authenticated || authBusy) return;
    const deadline = Date.parse(session.expires_at);
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const remaining = deadline - Date.now();
      timer = setTimeout(remaining > 2147483647 ? schedule : () => sessionLifecycle.current.expire(), Math.max(0, Math.min(remaining, 2147483647)));
    }
    schedule();
    return () => clearTimeout(timer);
    // Absolute expiry never renews through passive probes, and the expiry handler is read when the
    // deadline fires: the timer is scheduled once per granted session, not once per render.
  }, [session, authBusy]);

  useEffect(() => {
    if (!session?.authenticated || session.identity.must_change_password !== false || authBusy) return;
    const auth = authGeneration.current;
    const read = ++readGeneration.current;
    const pending: Read = { auth, generation: read, dirty: false, full: false };
    inFlight.current = pending;
    const controller = new AbortController(); active.current.add(controller);
    const passive = job.reason !== 'manual';
    if (!passive) setData(null);
    setLoading(true); setResultsError('');
    if (!validSearch(query.search)) {
      setResultsError('La búsqueda admite hasta 128 bytes UTF-8, sin caracteres inválidos.');
      setLoading(false); active.current.delete(controller); inFlight.current = null; return;
    }
    void (async () => {
      try {
        const cached = cachedMetadata.current;
        const meta = !cached || job.full
          ? parseMetadata(await request('/api/inventory/metadata', { signal: controller.signal }, 200, passive)) : cached;
        if (!current(auth, read) || controller.signal.aborted) return;
        setMetadata(meta);
        if (!meta.locations.some(location => location.id === query.location)) {
          // Only the warehouse can switch inventory locations. Reuse the normal
          // query transition to retire this read, preserve filters and reset page.
          if (session.identity.location.id !== 1) throw new Error('Respuesta inválida del servidor.');
          change({ location: session.identity.location.id });
          return;
        }
        const next = parseInventory(await request(queryURL(listedQuery(query, session.identity.location.id)), { signal: controller.signal }, 200, passive));
        if (!current(auth, read)) return;
        if (next.location.id !== query.location || next.page !== query.page || next.page_size !== query.size) throw new Error('Respuesta inválida del servidor.');
        if (!pending.dirty) {
          setData(next);
          if (job.reason === 'event') setRealtimeError('');
        }
      } catch (error) {
        if (!current(auth, read)) return;
        if (error instanceof HTTPError && error.status === 401) sessionLifecycle.current.expire();
        else setResultsError(errorMessage(error));
      } finally {
        active.current.delete(controller);
        if (current(auth, read)) {
          inFlight.current = null; setLoading(false);
          if (pending.dirty) setJob(previous => ({ sequence: previous.sequence + 1, reason: 'event', full: pending.full }));
        }
      }
    })();
    return () => { controller.abort(); active.current.delete(controller); if (inFlight.current === pending) inFlight.current = null; if (readGeneration.current === read) readGeneration.current++; };
    // Each job captures its query, reason and epoch; callbacks never alter headers
    // of an in-flight request. The metadata already read and the expiry handler are read
    // at call time, so neither one can restart or duplicate this request.
  }, [session, query, job, authBusy, current, change]);
  async function mutationBarrier(): Promise<boolean> {
    const gate = bootstrap.current;
    if (gate) { await gate.settled; if (gate.uncertain) return false; }
    return mounted.current && !!csrf.current;
  }
  async function login(username: string, password: string) {
    if (authBusy || mutation.current || !csrf.current) return;
    mutation.current = true; stopRealtime(); neutralProbe.current?.cancel(); neutralProbe.current = null;
    const auth = ++authGeneration.current;
    cancelReads(); setAuthBusy(true); setFormError(''); setAuthNotice('');
    try {
      if (!await mutationBarrier() || !current(auth)) return;
      const next = parseSession(await request('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.current },
        body: JSON.stringify({ username, password }),
      }));
      if (!current(auth)) return;
      if (!next.authenticated) throw new Error('Respuesta inválida del servidor.');
      setMetadata(null); setData(null); initial(next);
    } catch (error) {
      if (!current(auth)) return;
      if (error instanceof HTTPError && error.status === 401) await restore(true, errorMessage(error));
      else setFormError(errorMessage(error));
    } finally { mutation.current = false; if (current(auth)) setAuthBusy(false); }
  }
  async function logout() {
    if (authBusy || mutation.current || !session?.authenticated) return;
    mutation.current = true; stopRealtime(); neutralProbe.current?.cancel(); neutralProbe.current = null;
    const auth = ++authGeneration.current;
    cancelReads();
    for (const controller of privateActive.current) controller.abort();
    privateActive.current.clear();
    setLoading(false); setAuthBusy(true); setResultsError('');
    setJob(previous => ({ sequence: previous.sequence + 1, reason: 'event', full: false }));
    try {
      if (!await mutationBarrier() || !current(auth)) return;
      await request('/api/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrf.current } }, 204);
      if (current(auth)) await restore(true);
    } catch (error) {
      if (!current(auth)) return;
      if (error instanceof HTTPError && error.status === 401) expire();
      else setResultsError(errorMessage(error));
    } finally { mutation.current = false; if (current(auth)) setAuthBusy(false); }
  }
  // Private panes share the authentication coordinator, including forced sessions
  // which deliberately have no operational transfer authority.
  function privateOwner(scope: PrivateScope): string | null {
    const authority = getTransferAuthority();
    const value = authority.session;
    if (!mounted.current || mutation.current || authorityState.current.authBusy || !value?.authenticated) return null;
    if (scope === 'admin' && (!authority.ready || value.identity.account_id !== 1 || value.identity.location.id !== 1)) return null;
    return JSON.stringify([authority.epoch, authority.sessionGeneration, value.identity.account_id, value.identity.location.id, value.identity.display_name]);
  }
  async function privateRequest(owner: string, scope: PrivateScope, path: string, signal: AbortSignal,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', body?: object, expected = 200): Promise<string> {
    // The panel reads and writes the branch commission through the settlement surface that owns
    // the rule: it is the warehouse's own configuration, refused by the server for any other actor.
    const commission = path === '/api/closings/branches/commissions' ? method === 'GET'
      : method === 'POST' && /^\/api\/closings\/branches\/[1-9]\d{0,4}\/commission$/.test(path);
    // The two balances of the panel are a read of its own: they belong to the administration surface
    // and nowhere else, and the read is admitted as the one method it exists for -- a read never writes.
    const fundBooks = method === 'GET' && path === '/api/admin/branches/balances';
    // The administrator's consolidated read is one literal with two modes told apart by the query alone: the
    // last-closing read states no query and the calendar one states exactly its two bounds. Both are the one
    // passive GET they are, and neither is a branch id, so the closed list admits them by name (S1, S5b).
    const consolidatedMetrics = method === 'GET'
      && (path === '/api/closings/branches/metrics'
        || /^\/api\/closings\/branches\/metrics\?from=[^&]+&to=[^&]+$/.test(path));
    // The administrator's ledger is one more literal this browser admits for the administration, and it is
    // admitted with the exact shapes its screen composes: the three filters, the page and its size. A named
    // branch and a named kind are the only optional keys (an absent one is `all`), the two bounds exist only
    // beside `window=range` and are the fixed Bolivia instants, and nothing else is a request this screen
    // makes -- so every other spelling is refused before any read leaves the browser (S1, S6, S7).
    // An instant of this contract is an RFC3339 moment in the Bolivia offset. Its colons arrive either
    // escaped (`%3A`, the spelling `encodeURIComponent` produces and the one the screen sends) or literal
    // (`:`, the spelling the server also reads), and both are the same instant, so both are admitted and
    // nothing else is: no other byte of an instant has two spellings.
    const ledgerInstant = String.raw`\d{4}-\d{2}-\d{2}T\d{2}(?::|%3A)\d{2}(?::|%3A)\d{2}-04(?::|%3A)00`;
    const ledger = method === 'GET' && (path === '/api/ledger'
      || new RegExp(String.raw`^/api/ledger\?(?:(?:branch=[1-9]\d{0,4})&)?(?:(?:kind=(?:sale|purchase|transfer|settlement|cash|adjustment|stock_entry|fund))&)?(?:window=(?:today|yesterday|week)&page=[1-9]\d{0,6}&page_size=(?:10|25|50)|window=range&from=${ledgerInstant}&to=${ledgerInstant}&page=[1-9]\d{0,6}&page_size=(?:10|25|50))$`).test(path));
    const allowed = scope === 'password' ? path === '/api/auth/password' && method === 'POST'
      : method === 'DELETE' ? /^\/api\/admin\/(accounts|branches)\/[1-9]\d*$/.test(path)
      : commission || fundBooks || consolidatedMetrics || ledger || /^\/api\/admin\/(accounts(?:\/[1-9]\d*(?:\/password)?)?|branches)$/.test(path);
    if (!allowed || signal.aborted || privateOwner(scope) !== owner) throw new Error('La sesión cambió. Cerrá esta pantalla.');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true }); privateActive.current.add(controller);
    const owned = () => !signal.aborted && !controller.signal.aborted && privateOwner(scope) === owner;
    try {
      // The badge of a read and the token of a write are this request's own headers, exactly as this
      // module always built them: it composes the token itself and the transport adds nothing on its own.
      const headers: Record<string, string> = method === 'GET' ? { 'X-Luson-Passive': '1' }
        : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.current };
      const outcome = await createHttp().send({ path, method, headers, signal: controller.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!owned()) throw new Error('La sesión cambió. Cerrá esta pantalla.');
      // A request without an answer is the connection it never reached, worded as it always was.
      if (outcome.kind !== 'answer') throw new Error('No se pudo conectar con el servidor. Intentá de nuevo.');
      const raw = outcome.raw;
      if (outcome.status !== expected) {
        let code = '';
        try { const value: unknown = JSON.parse(raw); if (value && typeof value === 'object' && 'error' in value && typeof value.error === 'string') code = value.error; } catch { /* Never display untrusted response bodies. */ }
        if (outcome.status === 401 && code === 'unauthenticated') {
          // Only the exact live owner may initiate cookie-writing restoration.
          if (owned()) await restore(true, 'La sesión venció. Iniciá sesión nuevamente.');
        }
        const messages: Record<string, string> = {
          invalid_credentials: 'La contraseña actual es incorrecta.', invalid_request: 'Solicitud inválida. Revisá los datos.',
          forbidden: 'No tenés permiso para realizar esta acción.', password_change_required: 'Debés cambiar tu contraseña antes de operar.',
          conflict: 'El usuario o nombre de sucursal ya existe.', not_found: 'La cuenta o sucursal ya no está disponible.',
          rate_limited: 'Demasiados intentos. Esperá un minuto.', service_unavailable: 'Servicio no disponible. Intentá más tarde.',
          unauthenticated: 'La sesión venció. Iniciá sesión nuevamente.',
          branch_has_stock: 'La sucursal tiene stock o reservas. Resolvé el stock y las reservas antes de eliminarla.',
          branch_has_users: 'La sucursal tiene usuarios asignados, incluso desactivados. Reasignalos o eliminalos antes de eliminarla.',
          branch_has_pending_operations: 'La sucursal tiene operaciones pendientes. Resolvelas antes de eliminarla.',
          branch_frozen: 'La sucursal está congelada por una rendición en curso: no se carga plata hasta que la rendición se cierre.',
        };
        throw new Error(messages[code] ?? 'Respuesta inválida del servidor.');
      }
      if (expected === 204 && raw !== '') throw new Error('Respuesta inválida del servidor.');
      return raw;
    } finally { signal.removeEventListener('abort', abort); privateActive.current.delete(controller); }
  }
  async function changePassword(owner: string, currentPassword: string, newPassword: string, signal: AbortSignal) {
    await privateRequest(owner, 'password', '/api/auth/password', signal, 'POST',
      { current_password: currentPassword, new_password: newPassword }, 204);
    if (signal.aborted || privateOwner('password') !== owner) return;
    stopRealtime(); authGeneration.current++; clearProtected();
    setAuthNotice('Contraseña actualizada. Iniciá sesión nuevamente.');
    await restore(true);
  }
  function refreshBranches(owner: string) { if (privateOwner('admin') === owner) invalidate(true); }
  return { session, metadata, data, query, loading, authBusy, formError, authNotice, resultsError: resultsError || realtimeError, focusLogin,
    privateOwner, privateRequest, changePassword, refreshBranches,
    login, logout, change, retrySession: () => restore(), retryInventory: () => change({}, true),
    confirmTransferCreation, decisionRecovery, confirmTransferDecision, dispatchRecovery, receiptRecovery, confirmTransferReceipt, cancellationRecovery, confirmTransferCancellation,
    countCorrectionRecovery, confirmTransferCountCorrection, restitutionRecovery, confirmTransferRestitution, confirmTransferDispatchReconciliation,
    confirmTransferDispatch: useCallback((owner: DecisionOwner) => decisionEffects.current(owner, 'in_transit'), []),
    authorityEpoch: authGeneration.current, getTransferAuthority, subscribeTransferInvalidation, subscribeSourceInventoryInvalidation, settleUnauthorized };
}
