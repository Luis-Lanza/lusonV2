import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { validSearch } from '../../domains/model';
import {
  closingBranchAwaitsDecision, closingBranchHistoryDefaultPageSize,
  closingBranchHistoryPageSizes, closingBranchHistoryStatusGroups, closingBranchLastActionText,
  closingBranchNoActionMarker, closingBranchWaitingMarker, closingPeriod, closingPeriodLabel,
  closingPendingCorrectionMarker, closingSearchMessage, closingStatusLabels,
  type Closing, type ClosingBranchHistoryCounts, type ClosingBranchHistoryFilter,
  type ClosingBranchHistoryPage, type ClosingBranchHistoryRow,
} from './model';
import {
  ClosingAPIError, closingDocumentUnavailable, closingErrorMessages, closingHistoryUnavailable,
  closingRefusalMessage, createClosingAPI,
} from './api';
import Pager from '../../shared/ui/Pager';
import ClosingDecision from './ClosingDecision';
import { subscribeClosingInvalidation } from '../../useInventory';
import './closings.css';
import './branch-closings.css';

export interface BranchClosingsProps {
  /** The session's CSRF token: the panel's decision operations travel with it. */
  csrf: string;
  /** The branch of the session itself: the only branch this tray may read. */
  branch: number;
  branchName: string;
  fetcher?: typeof globalThis.fetch;
}

const emptyBranchCounts: ClosingBranchHistoryCounts = Object.freeze({
  open: 0, proposed: 0, rejected: 0, closed: 0, correction_pending: 0,
});

interface TrayState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: ClosingBranchHistoryPage | null;
  readonly counts: ClosingBranchHistoryCounts;
  readonly problem: string;
}

interface DetailState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly closing: Closing | null;
  readonly problem: string;
}

function failureOf(error: unknown): ClosingAPIError {
  return error instanceof ClosingAPIError ? error : new ClosingAPIError('invalid_response', null);
}

function refusalMessage(error: ClosingAPIError): string {
  return error.refusal === null ? closingErrorMessages[error.code]
    : closingRefusalMessage(error.refusal);
}

/**
 * The tray speaks of the branch's list, never of a write: a failed read names the list and the
 * retry, while a refusal of the account keeps the server's own reason.
 */
function trayProblem(error: ClosingAPIError): string {
  if (error.code === 'invalid_response' || error.code === 'network'
    || error.code === 'aborted' || error.code === 'service_unavailable') {
    return closingHistoryUnavailable;
  }
  return refusalMessage(error);
}

function detailProblem(error: ClosingAPIError): string {
  if (error.code === 'invalid_response' || error.code === 'network'
    || error.code === 'aborted' || error.code === 'service_unavailable') {
    return closingDocumentUnavailable;
  }
  return refusalMessage(error);
}

function branchStatusTone(status: ClosingBranchHistoryRow['status']): string {
  switch (status) {
    case 'open': return 'live';
    case 'proposed': return 'live';
    case 'rejected': return 'short';
    case 'closed': return 'closed';
  }
}

/** The tray's own sentence for the scope it just read, in the product's Spanish voice. */
function traySummary(counts: ClosingBranchHistoryCounts, branchName: string): string {
  const total = counts.open + counts.proposed + counts.rejected + counts.closed;
  const awaiting = counts.proposed + counts.correction_pending;
  const rendered = `${total} ${total === 1 ? 'rendición' : 'rendiciones'} de ${branchName}`;
  if (total === 0) return `${rendered}: ninguna todavía.`;
  return `${rendered}: ${counts.closed} ${counts.closed === 1 ? 'cerrada' : 'cerradas'}, `
    + `${counts.proposed} ${counts.proposed === 1 ? 'propuesta' : 'propuestas'} a la sucursal y `
    + `${counts.rejected} ${counts.rejected === 1 ? 'devuelta' : 'devueltas'}. `
    + `${awaiting} ${awaiting === 1 ? 'espera' : 'esperan'} tu decisión.`;
}

/**
 * The branch's rendiciones tray (S3, S5): one dense, server-paged table of the branch's own
 * settlements, with server-side search and status chips carrying the counts of `status_counts`.
 * Selecting a row reads its document and opens the existing decision document beside the tray,
 * so accepting, rejecting with a motive and deciding a correction keep their exact contract (S6).
 */
export default function BranchClosings({
  csrf, branch, branchName, fetcher = globalThis.fetch,
}: BranchClosingsProps) {
  const api = useMemo(() => createClosingAPI(fetcher), [fetcher]);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(closingBranchHistoryDefaultPageSize);
  const [statusFilter, setStatusFilter] = useState<ClosingBranchHistoryFilter>('all');
  const [searchDraft, setSearchDraft] = useState('');
  const [committedSearch, setCommittedSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [tray, setTray] = useState<TrayState>({
    phase: 'loading', page: null, counts: emptyBranchCounts, problem: '',
  });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [detailRevision, setDetailRevision] = useState(0);
  const [detail, setDetail] = useState<DetailState>({
    phase: 'idle', closing: null, problem: '',
  });
  const mounted = useRef(true);
  const lifetime = useRef(new AbortController());
  const backButton = useRef<HTMLButtonElement | null>(null);
  const selectedRow = useRef<HTMLButtonElement | null>(null);
  // Whether the selected detail is answering right now, and the frame that arrived meanwhile: the
  // stream never reads the document over a motive the branch is typing (S10).
  const detailAnswering = useRef(false);
  const waiting = useRef(false);

  const noteAnswering = useCallback((answering: boolean) => {
    detailAnswering.current = answering;
    if (answering || !waiting.current || !mounted.current
      || lifetime.current.signal.aborted) return;
    waiting.current = false;
    setRevision(value => value + 1);
    setDetailRevision(value => value + 1);
  }, []);

  const refreshAfterDecision = useCallback(() => {
    if (!mounted.current || lifetime.current.signal.aborted) return;
    setRevision(value => value + 1);
  }, []);

  useEffect(() => {
    const flight = lifetime.current;
    mounted.current = true;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  // The settlement the warehouse opens or proposes arrives on the branch's own stream (058): the
  // tray reads its page and the selected document again instead of waiting for a reload, so the
  // tray's status_counts and rows stay true and the detail follows the warehouse (S10).
  useEffect(() => subscribeClosingInvalidation(() => {
    if (!mounted.current || lifetime.current.signal.aborted) return;
    if (detailAnswering.current) { waiting.current = true; return; }
    setRevision(value => value + 1);
    setDetailRevision(value => value + 1);
  }), []);

  // The search asks the server after a short pause, never on every keystroke, and every committed
  // term restarts at the first page so the filtered history is read whole (S3, S5).
  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (!validSearch(trimmed)) return;
    const timer = setTimeout(() => {
      if (!mounted.current) return;
      setPageNumber(1);
      setCommittedSearch(current => current === trimmed ? current : trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchDraft]);

  // The tray read: the branch is mandatory, the page contract is 25/50/100 and the server resolves
  // status, search, order and pagination over the branch's whole history.
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted
      && !lifetime.current.signal.aborted;
    setTray(current => ({ ...current, phase: 'loading', problem: '' }));
    void (async () => {
      try {
        const status = statusFilter === 'all' ? undefined : statusFilter;
        const search = committedSearch === '' ? undefined : committedSearch;
        const result = await api.branchHistory(branch, pageNumber, pageSize, status, search,
          controller.signal);
        if (!alive()) return;
        setTray({ phase: 'ready', page: result, counts: result.status_counts, problem: '' });
        setSelectedId(current => result.closings.some(row => row.id === current)
          ? current : result.closings[0]?.id ?? null);
      } catch (failure) {
        if (!alive()) return;
        setTray(current => ({ ...current, phase: 'error', page: null,
          problem: trayProblem(failureOf(failure)) }));
      }
    })();
    return () => controller.abort();
  }, [api, branch, pageNumber, pageSize, statusFilter, committedSearch, revision]);

  // The selected row is one document read; the panel renders the existing decision document with
  // the document this screen read, so its decisions keep working exactly as before (S6).
  useEffect(() => {
    if (selectedId === null) {
      setDetail({ phase: 'idle', closing: null, problem: '' });
      return;
    }
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted
      && !lifetime.current.signal.aborted;
    setDetail({ phase: 'loading', closing: null, problem: '' });
    void (async () => {
      try {
        const closing = await api.detail(selectedId, controller.signal);
        if (!alive()) return;
        if (closing.branch_location_id !== branch) {
          setDetail({ phase: 'error', closing: null, problem: closingErrorMessages.not_found });
          return;
        }
        setDetail({ phase: 'ready', closing, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        setDetail({ phase: 'error', closing: null,
          problem: detailProblem(failureOf(failure)) });
      }
    })();
    return () => controller.abort();
  }, [api, branch, selectedId, detailRevision]);

  // At a narrow viewport the tray is the first screen and the selected rendition opens full-screen
  // over it; the back button takes focus into that detail and returns it to the row that opened it.
  useEffect(() => {
    if (detailOpen) backButton.current?.focus();
  }, [detailOpen]);

  const counts = tray.counts;
  const statusGroups = closingBranchHistoryStatusGroups(counts);
  const activeStatusGroup = statusGroups.find(group => group.filter === statusFilter)
    ?? statusGroups[0];
  const total = tray.page?.total_closings ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const firstRow = total === 0 ? 0 : (pageNumber - 1) * pageSize + 1;
  const lastRow = total === 0 ? 0 : Math.min(pageNumber * pageSize, total);
  const scopeTotal = statusGroups[0].count;
  const awaitingCount = counts.proposed + counts.correction_pending;
  const searchValid = validSearch(searchDraft.trim());
  const trayAnnouncement = tray.phase !== 'ready' || tray.page === null ? ''
    : tray.page.closings.length === 0
      ? committedSearch !== ''
        ? `Sin coincidencias para «${committedSearch}». Probá con otro número, período u observación, o limpiá la búsqueda.`
        : statusFilter !== 'all'
          ? 'El filtro no muestra rendiciones: probá con otro estado o limpiá los filtros.'
          : `No hay rendiciones para ${branchName}: aparecerán cuando el Almacén proponga la primera.`
      : `Bandeja actualizada: ${traySummary(counts, branchName)} Mostrando ${firstRow}–${lastRow} `
        + `de ${total} ${total === 1 ? 'rendición' : 'rendiciones'}.`;

  function closeDetail() {
    setDetailOpen(false);
    selectedRow.current?.focus();
  }

  function clearFilters() {
    setStatusFilter('all');
    setSearchDraft('');
    setCommittedSearch('');
    setPageNumber(1);
  }

  function clearSearch() {
    setSearchDraft('');
    setCommittedSearch('');
    setPageNumber(1);
  }

  return <section className="closing-workspace branch-closings"
    data-detail-open={detailOpen ? 'true' : 'false'}
    aria-labelledby="branch-closings-title">
    <header className="closing-heading branch-heading">
      <div>
        <small>SUCURSAL / RENDICIONES</small>
        <h1 id="branch-closings-title">Rendiciones de la sucursal</h1>
        <p>{`Las rendiciones de ${branchName}, de la más reciente a la más vieja. Elegí una fila y la rendición se abre al lado para decidir sin salir de la bandeja.`}</p>
      </div>
      <span className="closing-tag branch-heading-total">{`${scopeTotal}
        ${scopeTotal === 1 ? 'rendición' : 'rendiciones'} · ${awaitingCount}
        ${awaitingCount === 1 ? 'espera tu decisión' : 'esperan tu decisión'}`.replace(/\s+/g, ' ')}</span>
    </header>

    <div className="branch-split">
      <section className="closing-panel branch-tray" aria-labelledby="branch-tray-title">
        <header className="closing-panel-head">
          <div>
            <h2 id="branch-tray-title">{`Bandeja de ${branchName}`}</h2>
            <p className="closing-muted">{traySummary(counts, branchName)}</p>
          </div>
          <span className="closing-tag branch-page-indicator">{`Página ${pageNumber} de ${pages}`}</span>
        </header>

        <div className="branch-tray-controls">
          <div className="branch-tray-search">
            <label htmlFor="branch-tray-search">Buscar en la bandeja</label>
            <input id="branch-tray-search" type="search" autoComplete="off"
              placeholder="Número, período u observación" value={searchDraft}
              onChange={event => setSearchDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                clearSearch();
              }} />
          </div>
          <button type="button" className="branch-filter-toggle"
            aria-expanded={filtersOpen} aria-controls="branch-status-filters"
            onClick={() => setFiltersOpen(open => !open)}>
            <span>{`Filtros · ${activeStatusGroup.label} (${activeStatusGroup.count})`}</span>
            <span aria-hidden="true">{filtersOpen ? '▴' : '▾'}</span>
          </button>
          <div id="branch-status-filters" className="closing-seg branch-status-filters"
            role="group" aria-label="Filtrar por estado"
            data-expanded={filtersOpen ? 'true' : 'false'}>
            {statusGroups.map(group => <button key={group.filter} type="button"
              aria-pressed={statusFilter === group.filter}
              onClick={() => {
                setStatusFilter(group.filter);
                setPageNumber(1);
              }}>{group.label} <b>{group.count}</b></button>)}
          </div>
        </div>

        <p role="status" aria-live="polite" aria-atomic="true"
          className="sr-only branch-tray-announcement">{trayAnnouncement}</p>

        {tray.phase === 'loading' && <p role="status" className="closing-muted branch-tray-state">
          Consultando las rendiciones de la sucursal…
        </p>}
        {tray.phase === 'error' && <div role="alert" className="closing-problem branch-tray-state">
          <span>{tray.problem}</span>
          <button type="button" onClick={() => setRevision(value => value + 1)}>Reintentar</button>
        </div>}

        {tray.phase === 'ready' && tray.page !== null && <>
          {!searchValid && <p role="alert" className="closing-problem branch-tray-state">
            {closingSearchMessage}
          </p>}
          {tray.page.closings.length === 0 && (committedSearch !== ''
            ? <div className="branch-tray-state branch-tray-empty">
              <p className="closing-muted">
                Sin coincidencias para «{committedSearch}».
              </p>
              <p className="closing-muted">
                {`Probá con el número de rendición, el período o una palabra de la observación, o limpiá la búsqueda para ver todas las rendiciones de ${branchName}.`}
              </p>
              <button type="button" onClick={clearSearch}>Limpiar búsqueda</button>
            </div>
            : statusFilter !== 'all'
              ? <div className="branch-tray-state branch-tray-empty">
                <p className="closing-muted">Ninguna rendición coincide con el filtro.</p>
                <button type="button" onClick={clearFilters}>Limpiar filtros</button>
              </div>
              : <div className="branch-tray-state branch-tray-empty">
                <p><b>La sucursal no tiene una rendición abierta ni cerrada todavía.</b></p>
                <p className="closing-muted">
                  {`La bandeja queda vacía hasta que el Almacén proponga la primera rendición de ${branchName}. El historial empieza con esa primera rendición.`}
                </p>
              </div>)}

          {tray.page.closings.length > 0 &&
            <div className="branch-tray-table-wrap">
              <table className="closing-table branch-tray-table">
                <caption className="sr-only">
                  {`Rendiciones de ${branchName} · página de ${pageSize} filas sobre ${total}; el estado y la búsqueda filtran la bandeja completa en el servidor.`}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Rendición</th>
                    <th scope="col">Estado</th>
                    <th scope="col">Para vos</th>
                    <th scope="col">Última acción</th>
                  </tr>
                </thead>
                <tbody>
                  {tray.page.closings.map(row => {
                    const selected = selectedId === row.id;
                    const waits = closingBranchAwaitsDecision(row);
                    return <tr key={row.id} data-closing-id={row.id}
                      className={selected ? 'selected' : undefined}>
                      <td>
                        <button type="button" className="branch-rend-link"
                          aria-pressed={selected} aria-label={`Abrir rendición #${row.id}`}
                          onClick={event => {
                            selectedRow.current = event.currentTarget;
                            setSelectedId(row.id);
                            setDetailOpen(true);
                          }}>
                          <span className="branch-rend-code">{`#${row.id}`}</span>
                          <span className="branch-rend-period">
                            {closingPeriodLabel(closingPeriod(row.period_start, row.cut_at))}
                          </span>
                        </button>
                      </td>
                      <td>
                        <span className={`closing-tag branch-status-pill ${branchStatusTone(row.status)}`}>
                          {closingStatusLabels[row.status]}
                        </span>
                      </td>
                      <td className="branch-wait-cell">
                        {waits
                          ? <>
                            <span className="closing-tag frozen">{closingBranchWaitingMarker}</span>
                            {row.pending_correction && <small className="branch-wait-sub">
                              {closingPendingCorrectionMarker}</small>}
                          </>
                          : <span className="closing-tag branch-no-action">
                            {closingBranchNoActionMarker}</span>}
                      </td>
                      <td className="branch-last-action">{closingBranchLastActionText(row)}</td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>}

          <Pager ariaLabel="Paginación de la bandeja" rowsLabel="Rendiciones por página"
            id="branch-tray-size" unit={{ one: 'rendición', many: 'rendiciones' }}
            ready={tray.phase === 'ready'} pageNumber={pageNumber} pageSize={pageSize}
            pageSizes={closingBranchHistoryPageSizes} total={total}
            firstRow={firstRow} lastRow={lastRow} busy={false}
            setPageNumber={setPageNumber} setPageSize={setPageSize} />

          <p className="closing-help branch-tray-help">La más reciente queda arriba. La fila con
            {' '}<span className="closing-tag frozen">{closingBranchWaitingMarker}</span> lleva el
            filete vino y abre la rendición que necesita tu respuesta.</p>
        </>}
      </section>

      <aside className="branch-detail" aria-label="Detalle de la rendición seleccionada"
        data-open={detailOpen ? 'true' : 'false'}>
        {selectedId !== null && <div className="branch-detail-bar">
          <button type="button" className="branch-detail-back" ref={backButton}
            onClick={closeDetail}>
            <span aria-hidden="true">←</span> Volver a la bandeja
          </button>
        </div>}
        {detail.phase === 'idle' &&
          <div className="branch-detail-state branch-detail-idle">
            <p className="closing-muted">
              Elegí una rendición de la bandeja para abrirla acá.
            </p>
          </div>}
        {detail.phase === 'loading' &&
          <div role="status" className="branch-detail-state branch-detail-loading">
            <p className="closing-muted">
              Consultando la rendición de la sucursal…
            </p>
            <div className="branch-detail-skeleton" aria-hidden="true">
              <span /><span /><span /><span />
            </div>
          </div>}
        {detail.phase === 'error' && <div role="alert"
          className="closing-problem branch-detail-state branch-detail-error">
          <span>{detail.problem}</span>
          <button type="button" onClick={() => setDetailRevision(value => value + 1)}>
            Recargar la rendición
          </button>
        </div>}
        {detail.phase === 'ready' && detail.closing !== null &&
          <ClosingDecision key={`${detail.closing.id}-${detailRevision}`} csrf={csrf}
            branch={branch} branchName={branchName} fetcher={fetcher}
            initialClosing={detail.closing} onAnsweringChange={noteAnswering}
            onDecided={refreshAfterDecision} />}
      </aside>
    </div>
  </section>;
}
