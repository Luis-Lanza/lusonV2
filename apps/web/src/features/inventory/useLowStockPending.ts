import { useEffect, useMemo, useState } from 'react';
import type { Session } from '../../domains/model';
import { subscribeLowStockInvalidation, type TransferController } from '../../useInventory';
import { createLowStockCountAPI, LowStockCountAPIError, type LowStockCountAPI } from './lowStockCount';

/**
 * The notification of the inventory entry (S7): how many variants of the SESSION'S OWN location are
 * low stock, and never the location the inventory screen is consulting (S8). The count is one
 * aggregate read of the inventory contract, so the badge beside the navigation entry is honest while
 * no listing is open, and it is read again on the same inventory invalidation the stock screens
 * already refresh from -- a threshold change arrives through that frame too (S10) -- so there is no
 * polling timer and no second EventSource. A count that cannot be known is reported as unknown, never
 * as a zero and never as the previous number.
 */

export interface LowStockPending {
  /** The exact count of low stock variants of the assigned location, or null while it is read. */
  readonly count: bigint | null;
  readonly busy: boolean;
  /** True when the last read failed: the panel says the count is unknown instead of guessing. */
  readonly unavailable: boolean;
}

export interface LowStockPendingOptions {
  controller: TransferController;
  enabled: boolean;
  api?: Pick<LowStockCountAPI, 'read'>;
}

function identityOf(session: Session | null): string {
  if (!session?.authenticated || session.identity.must_change_password === true) return '';
  // Snapshot scalar authority, never a mutable session object, and never the consulted location:
  // the tag names the session's own location, which is the only one this counter answers (S8).
  return JSON.stringify([session.csrf_token, session.identity.account_id, session.identity.location.id]);
}

export function useLowStockPending({ controller, enabled, api: injected }: LowStockPendingOptions): LowStockPending {
  const [defaultAPI] = useState(() => createLowStockCountAPI());
  const api = injected ?? defaultAPI;
  const authority = controller.getTransferAuthority();
  const { epoch, ready, session } = authority;
  const identity = identityOf(session);
  const active = enabled && ready && identity !== '';
  const [state, setState] = useState({ epoch: -1, identity: '', count: null as bigint | null,
    busy: false, unavailable: false });
  const [revision, setRevision] = useState(0);
  const settleUnauthorized = controller.settleUnauthorized;
  // The count this badge reads: the scan's own scope (whether it is active, the epoch and the identity it
  // belongs to) and the generation that asked for it again. The descriptor is built once per scope and
  // generation -- never once per render -- so the effect below re-runs on an invalidation or another session
  // and never on a repaint of the shell.
  const request = useMemo(() => ({ active, epoch, identity, generation: revision }),
    [active, epoch, identity, revision]);
  useEffect(() => {
    if (!request.active) {
      setState({ epoch: request.epoch, identity: request.identity, count: null, busy: false, unavailable: false });
      return;
    }
    const flight = new AbortController();
    let alive = true;
    setState(previous => ({
      epoch: request.epoch, identity: request.identity,
      // A new identity never inherits another session's count; the same one keeps it while it re-reads.
      count: previous.epoch === request.epoch && previous.identity === request.identity ? previous.count : null,
      busy: true, unavailable: false,
    }));
    void (async () => {
      try {
        const counts = await api.read(flight.signal);
        if (!alive) return;
        setState({ epoch: request.epoch, identity: request.identity, count: counts.total, busy: false, unavailable: false });
      } catch (error) {
        if (!alive) return;
        setState({ epoch: request.epoch, identity: request.identity, count: null, busy: false, unavailable: true });
        if (error instanceof LowStockCountAPIError && error.status === 401) await settleUnauthorized(request.epoch);
      }
    })();
    return () => { alive = false; flight.abort(); };
  }, [api, request, settleUnauthorized]);
  useEffect(() => {
    if (!active) return;
    return subscribeLowStockInvalidation(() => setRevision(value => value + 1));
  }, [active]);
  const visible = active && state.epoch === epoch && state.identity === identity;
  return {
    count: visible ? state.count : null,
    busy: visible && state.busy,
    unavailable: visible && state.unavailable,
  };
}
