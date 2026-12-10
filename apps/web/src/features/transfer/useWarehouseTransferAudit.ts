import { useEffect, useMemo, useState } from 'react';
import {
  createWarehouseTransfersAPI, WarehouseTransferAPIError, warehouseInvalidRequestMessage,
  warehouseTransferProblem, warehouseTransfersPath,
  type WarehouseTransferAnswer,
} from './warehouseTransfersAPI';
import {
  defaultWarehouseAuditSelection, warehouseAuditQuery, warehouseProblems,
  type WarehouseAuditSelection,
} from './warehouseTransferAuditModel';

/**
 * The read of the warehouse's dispatch audit, as the screen holds it: the filter, the page the read is on,
 * and the one answer or refusal on screen (S10).
 *
 * The state is the ledger's own four phases, and there is no fifth: `idle` is a range still being typed (the
 * screen is waiting for an operator, not for a server), `loading` is a read in flight, `ready` is the answer
 * being painted and `error` is the one refusal the screen states. The answer is kept while a read is in
 * flight or refused so the filter bar never loses the branches it offers, and nothing of it is painted
 * unless the read is ready.
 *
 * Nothing here caches and nothing here remembers: a filter change goes back to the first page of the new
 * filter (S6, S8), and the retry asks for the very same path again.
 */
export interface WarehouseAuditState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly answer: WarehouseTransferAnswer | null;
  readonly problem: string;
}

export interface WarehouseAuditController {
  readonly selection: WarehouseAuditSelection;
  readonly state: WarehouseAuditState;
  /**
   * The refusals of the two date windows on screen, stated without asking the server anything: the creation
   * window's and the dispatch window's, each in its own words and each one only while it cannot be read (S7,
   * S12). One unreadable window never hides the other.
   */
  readonly problems: readonly string[];
  /** A filter change reads immediately, and it reads the first page of the new filter. */
  readonly filter: (patch: Partial<WarehouseAuditSelection>) => void;
  readonly goToPage: (page: number) => void;
  readonly reset: () => void;
  readonly retry: () => void;
}

export interface WarehouseAuditOptions {
  readonly fetcher?: typeof globalThis.fetch;
}

const initialState: WarehouseAuditState = Object.freeze({
  phase: 'loading', answer: null, problem: '',
});

/** What one render has to do: ask, refuse locally, or wait for the range to be readable. */
type WarehouseAuditRead =
  | { readonly kind: 'idle' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'path'; readonly path: string };

export function useWarehouseTransferAudit(
  { fetcher = globalThis.fetch }: WarehouseAuditOptions = {},
): WarehouseAuditController {
  const api = useMemo(() => createWarehouseTransfersAPI(fetcher), [fetcher]);
  const [selection, setSelection] = useState<WarehouseAuditSelection>(defaultWarehouseAuditSelection);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<WarehouseAuditState>(initialState);

  // The read this selection names: nothing while the creation range cannot be read (a request is only ever
  // composed for a range with width), a local refusal for a query the module cannot express, and otherwise
  // the path the contract reads. `revision` is the retry, and it is part of this decision so the same path
  // is asked for again instead of being cached.
  const read = useMemo<WarehouseAuditRead>(() => {
    void revision;
    const query = warehouseAuditQuery(selection);
    if (query === null) return { kind: 'idle' };
    try {
      return { kind: 'path', path: warehouseTransfersPath(query) };
    } catch {
      return { kind: 'invalid' };
    }
  }, [selection, revision]);
  // The two windows are read before any request is composed, and neither of them can be read while the other
  // one cannot: both are terms of the same read (S7, S12).
  const problems = useMemo(() => warehouseProblems(selection), [selection]);

  useEffect(() => {
    if (read.kind === 'idle') {
      // Nothing is asked: the range is still being typed, so neither a read nor its state is announced --
      // the refusal of that range is the only thing the screen has to say until it can be read.
      setState(previous => ({ phase: 'idle', answer: previous.answer, problem: '' }));
      return;
    }
    if (read.kind === 'invalid') {
      setState({ phase: 'error', answer: null, problem: warehouseInvalidRequestMessage });
      return;
    }
    const controller = new AbortController();
    setState(previous => ({ phase: 'loading', answer: previous.answer, problem: '' }));
    void (async () => {
      try {
        const answer = await api.read(read.path, controller.signal);
        if (!controller.signal.aborted) setState({ phase: 'ready', answer, problem: '' });
      } catch (error) {
        if (controller.signal.aborted) return;
        const code = error instanceof WarehouseTransferAPIError ? error.code : 'invalid_response';
        if (code === 'aborted') return;
        // An answer this client cannot trust is refused whole: no rows and no count.
        setState({ phase: 'error', answer: null, problem: warehouseTransferProblem(code) });
      }
    })();
    return () => controller.abort();
  }, [api, read]);

  return {
    selection,
    state,
    problems,
    filter: (patch: Partial<WarehouseAuditSelection>) =>
      setSelection(previous => ({ ...previous, ...patch, page: 1 })),
    goToPage: (page: number) => setSelection(previous => ({ ...previous, page })),
    reset: () => setSelection(defaultWarehouseAuditSelection),
    retry: () => setRevision(value => value + 1),
  };
}
