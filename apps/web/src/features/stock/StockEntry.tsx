import { useEffect, useMemo, useRef, useState } from 'react';
import TransferDate from '../../shared/TransferDate';
import HistoryPager from '../../shared/ui/HistoryPager';
import { createStockEntryAPI, StockEntryDetailAPIError, StockEntryReversalAPIError } from './stockEntryAPI';
import {
  canonicalStockEntryReversalInput, canonicalStockEntryReversalReason, newStockEntryOperationKey,
  stockEntryDetailErrorMessages, stockEntryHistoryDefaultPageSize, stockEntryHistoryMaxPage,
  stockEntryHistoryNoResults, stockEntryHistoryPageSizes, stockEntryHistoryUnavailable,
  stockEntryReversalErrorMessages, stockEntryReversalFailureIsDefinite, stockEntryReversible,
  readStockSupplierChoices,
  type StockEntryDetail, type StockEntryDetailErrorCode, type StockEntryDetailLine,
  type StockEntryHistoryFilters, type StockEntryHistoryPage, type StockEntryHistoryRow,
  type StockEntryReversalErrorCode, type StockEntryReversalInput, type SupplierChoice,
} from './stockEntryModel';
import './stock-entry.css';

// The history index is its own read: a failed history never touches the
// supplier filter list and a failed supplier read never hides the history.
interface HistoryState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: StockEntryHistoryPage | null;
  readonly problem: string;
}
interface SupplierState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly choices: readonly SupplierChoice[];
  readonly problem: string;
}
// The detail is its own read, tagged with the document it asked about so a reply
// for one row can never be rendered for another.
interface DetailState {
  readonly id: number;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly document: StockEntryDetail | null;
  readonly problem: string;
}
interface FilterState {
  readonly supplier: string; readonly from: string; readonly to: string;
  readonly status: '' | 'active' | 'reversed'; readonly q: string;
}
const emptyFilters: FilterState = { supplier: '', from: '', to: '', status: '', q: '' };
const supplierUnavailable = 'No se pudo consultar la lista de proveedores. Revisá la conexión e intentá de nuevo.';
const detailBatteryLines = (lines: readonly StockEntryDetailLine[]) =>
  lines.flatMap(line => line.battery === null ? [] : [{ line, battery: line.battery }]);
const supplierName = (supplier: { readonly name: string } | null) => supplier === null ? 'sin proveedor' : supplier.name;

// One modal shell for the detail and the counter-entry: the same header (document
// id, state pill, supplier and date), body and footer pattern. The artboard is
// design/ingresos-almacen/05-detalle-y-reversion.html.
function StockEntryModalHeader({ kicker, titleId, title, subId, documentId, createdAt, supplier, note,
  status, closeLabel, closeDisabled = false, onClose }: {
  readonly kicker: string;
  readonly titleId: string;
  readonly title: string;
  readonly subId: string;
  readonly documentId: number;
  readonly createdAt: string;
  readonly supplier: { readonly name: string } | null;
  readonly note: string;
  readonly status: { readonly label: string; readonly tone: 'ok' | 'quiet' };
  readonly closeLabel: string;
  readonly closeDisabled?: boolean;
  readonly onClose: () => void;
}) {
  return <header className="stock-entry-modal-header">
    <div className="stock-entry-modal-heading">
      <p className="stock-entry-kicker">{kicker}</p>
      <h2 id={titleId}>{title}</h2>
      <p className="stock-entry-sub" id={subId}>
        Documento #{documentId} · <TransferDate value={createdAt} /> · {supplierName(supplier)} · {note || 'sin nota'}
      </p>
    </div>
    <div className="stock-entry-modal-header-right">
      <span className={`stock-pill ${status.tone}`}>{status.label}</span>
      <button type="button" className="stock-entry-modal-close" aria-label={closeLabel}
        disabled={closeDisabled} onClick={onClose}>×</button>
    </div>
  </header>;
}

export interface StockEntryProps {
  // The parent remounts this section per session fence, so a rotated session or
  // CSRF token can never publish a result into a newer warehouse session.
  csrf: string;
  fetcher?: typeof globalThis.fetch;
  onNew?: () => void;
}

export default function StockEntry({ csrf, fetcher = globalThis.fetch, onNew }: StockEntryProps) {
  const api = useMemo(() => createStockEntryAPI(fetcher), [fetcher]);
  const [filters, setFilters] = useState<FilterState>(emptyFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(stockEntryHistoryDefaultPageSize);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [history, setHistory] = useState<HistoryState>({ phase: 'loading', page: null, problem: stockEntryHistoryUnavailable });
  const [suppliersState, setSuppliersState] = useState<SupplierState>(
    { phase: 'loading', choices: [], problem: supplierUnavailable });
  const [suppliersRevision, setSuppliersRevision] = useState(0);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  // The counter-entry dialog: one row at a time, its own reason and its own key.
  const [reversal, setReversal] = useState<{ row: StockEntryHistoryRow; trigger: HTMLButtonElement } | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [reversalReasonTouched, setReversalReasonTouched] = useState(false);
  const [reversalProblem, setReversalProblem] = useState('');
  const [reversalNotice, setReversalNotice] = useState('');
  const [reversalBusy, setReversalBusy] = useState(false);
  const reversalDialog = useRef<HTMLElement>(null);
  const reversalReasonField = useRef<HTMLTextAreaElement>(null);
  const reversalNoticeArea = useRef<HTMLParagraphElement>(null);
  // One key per (target, canonical reason): an uncertain retry replays exactly,
  // and a different motive becomes a different counter-entry intent.
  const reversalAttempt = useRef<{ target: number; reason: string; key: string } | null>(null);
  let reversalReasonValid = false;
  try { canonicalStockEntryReversalReason(reversalReason); reversalReasonValid = true; }
  catch { reversalReasonValid = false; }
  // The detail dialog: the row that opened it, the focusable action to return to
  // and its own read, which is discarded the moment another row is opened.
  const [detail, setDetail] = useState<{ row: StockEntryHistoryRow; trigger: HTMLButtonElement } | null>(null);
  const [detailLoad, setDetailLoad] = useState<DetailState>({ id: 0, phase: 'loading', document: null, problem: '' });
  const [detailRevision, setDetailRevision] = useState(0);
  const detailDialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const flight = lifetime.current;
    mounted.current = true;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  // The supplier choices for the filter select, walking every published page so a
  // supplier that sorts last is as selectable as the first one.
  const suppliersRequest = useMemo(() => ({
    generation: suppliersRevision,
    read: (pageNumber: number, size: number, signal?: AbortSignal) => api.suppliers(pageNumber, size, signal),
  }), [api, suppliersRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setSuppliersState(current => ({ phase: 'loading', choices: current.choices, problem: supplierUnavailable }));
    void (async () => {
      try {
        const choices = await readStockSupplierChoices(suppliersRequest.read, controller.signal);
        if (!alive()) return;
        setSuppliersState({ phase: 'ready', choices, problem: '' });
      } catch {
        if (alive()) setSuppliersState(current => ({ ...current, phase: 'error', problem: supplierUnavailable }));
      }
    })();
    return () => controller.abort();
  }, [suppliersRequest]);

  const requestedFilters = useMemo<StockEntryHistoryFilters>(() => ({
    ...(filters.supplier === '' ? {} : { supplier_id: Number(filters.supplier) }),
    ...(filters.from === '' ? {} : { from: filters.from }),
    ...(filters.to === '' ? {} : { to: filters.to }),
    ...(filters.status === '' ? {} : { status: filters.status }),
    ...(filters.q.trim() === '' ? {} : { q: filters.q }),
  }), [filters]);
  const historyRequest = useMemo(() => ({
    page, size: pageSize, filters: requestedFilters, generation: historyRevision,
  }), [page, pageSize, requestedFilters, historyRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setHistory(current => ({ phase: 'loading', page: current.page, problem: stockEntryHistoryUnavailable }));
    void (async () => {
      try {
        const current = await api.history(historyRequest.page, historyRequest.size, historyRequest.filters, controller.signal);
        if (!alive()) return;
        setHistory({ phase: 'ready', page: current, problem: '' });
      } catch {
        if (alive()) setHistory(current => ({ ...current, phase: 'error', problem: stockEntryHistoryUnavailable }));
      }
    })();
    return () => controller.abort();
  }, [api, historyRequest]);

  // One document detail per open dialog: the read is aborted when the dialog closes
  // or another row is opened, and only a reply for the requested id is stored.
  const detailRequest = useMemo(() => ({ detail, generation: detailRevision }), [detail, detailRevision]);
  useEffect(() => {
    const dialog = detailRequest.detail;
    if (dialog === null) return;
    const id = dialog.row.id;
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setDetailLoad({ id, phase: 'loading', document: null, problem: '' });
    void (async () => {
      try {
        const document = await api.detail(id, controller.signal);
        if (!alive() || document.id !== id) return;
        setDetailLoad({ id, phase: 'ready', document, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        const code: StockEntryDetailErrorCode = failure instanceof StockEntryDetailAPIError ? failure.code : 'invalid_response';
        setDetailLoad({ id, phase: 'error', document: null, problem: stockEntryDetailErrorMessages[code] });
      }
    })();
    return () => controller.abort();
  }, [api, detailRequest]);

  const focusableWithin = (element: HTMLElement | null) => Array.from(element?.querySelectorAll<HTMLElement>(
    'button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]') ?? []);
  // Focus never escapes a dialog: Tab and Shift+Tab cycle its own controls.
  function trapFocus(event: React.KeyboardEvent, element: HTMLElement | null) {
    if (event.key !== 'Tab') return;
    const focusable = focusableWithin(element);
    if (!focusable.length) { event.preventDefault(); return; }
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === element)) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === element)) {
      event.preventDefault(); first.focus();
    }
  }

  function setFilter<K extends keyof FilterState>(key: K, value: FilterState[K]) {
    setFilters(current => ({ ...current, [key]: value }));
    setPage(1);
  }
  function clearFilters() {
    setFilters(emptyFilters);
    setPage(1);
  }

  function openReversal(row: StockEntryHistoryRow, trigger: HTMLButtonElement) {
    if (reversal || detail || reversalBusy || !stockEntryReversible(row)) return;
    reversalAttempt.current = null;
    setReversal({ row, trigger });
    setReversalReason('');
    setReversalReasonTouched(false);
    setReversalProblem('');
    setReversalNotice('');
  }
  function closeReversal() {
    if (reversalBusy) return;
    const trigger = reversal?.trigger;
    setReversal(null);
    setReversalReason('');
    setReversalReasonTouched(false);
    setReversalProblem('');
    if (trigger?.isConnected) trigger.focus();
  }
  // Focus moves into the dialog as soon as it exists, so keyboard and screen
  // reader users are never left behind on the history table.
  useEffect(() => {
    if (reversal) reversalReasonField.current?.focus();
    // The row that triggered the dialog may no longer offer the action, so the
    // announced result is the focus target once the dialog is gone.
    else if (reversalNotice) reversalNoticeArea.current?.focus();
  }, [reversal, reversalNotice]);

  async function confirmReversal() {
    const open = reversal;
    if (!open || reversalBusy || pending.current) return;
    let canonicalReason: string;
    try { canonicalReason = canonicalStockEntryReversalReason(reversalReason); }
    catch { setReversalProblem('El motivo es obligatorio: escribí entre 1 y 500 caracteres.'); return; }
    if (reversalAttempt.current === null || reversalAttempt.current.target !== open.row.id
      || reversalAttempt.current.reason !== canonicalReason) {
      try {
        reversalAttempt.current = { target: open.row.id, reason: canonicalReason, key: newStockEntryOperationKey() };
      } catch {
        setReversalProblem('No se pudo generar una clave segura para este contra-asiento. No se envió nada.');
        return;
      }
    }
    const attempt = reversalAttempt.current;
    let input: StockEntryReversalInput;
    try { input = canonicalStockEntryReversalInput({ operation_key: attempt.key, reason: canonicalReason }); }
    catch { setReversalProblem('El motivo del contra-asiento no es válido. Revisá el texto e intentá de nuevo.'); return; }
    pending.current = true; setReversalBusy(true); setReversalProblem(''); setReversalNotice('');
    try {
      const result = await api.reverse(open.row, input, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      reversalAttempt.current = null;
      const units = result.record.total_units;
      const counter = result.record.id;
      const replayed = result.replayed;
      setReversal(null); setReversalReason(''); setReversalReasonTouched(false);
      // The counter-entry is the newest document, so the ledger restarts at page one.
      setPage(1); setHistoryRevision(value => value + 1);
      setReversalNotice(`Contra-asiento registrado: documento ${counter} · ${units} ${units === -1 ? 'unidad' : 'unidades'}${replayed ? ' (reintento sin duplicar)' : ''}.`);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code: StockEntryReversalErrorCode = failure instanceof StockEntryReversalAPIError ? failure.code : 'invalid_response';
      // A definite rejection wrote nothing: the next attempt is a new intent.
      if (stockEntryReversalFailureIsDefinite(code)) reversalAttempt.current = null;
      // A stale row is not a reason to keep a dialog open on a document the
      // server already resolved; the history is reloaded instead.
      if (code === 'not_found' || code === 'decision_conflict') {
        setReversal(null); setReversalReason(''); setReversalReasonTouched(false);
        setHistoryRevision(value => value + 1);
        setReversalNotice(stockEntryReversalErrorMessages[code]);
      } else {
        setReversalProblem(stockEntryReversalErrorMessages[code]);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setReversalBusy(false);
    }
  }

  function openDetail(row: StockEntryHistoryRow, trigger: HTMLButtonElement) {
    if (detail || reversal || reversalBusy) return;
    // The previous document is dropped before the new read starts, so no render can
    // pair a new row with the detail of the one before it.
    setDetailLoad({ id: row.id, phase: 'loading', document: null, problem: '' });
    setDetail({ row, trigger });
  }
  function closeDetail() {
    const trigger = detail?.trigger;
    setDetail(null);
    setDetailLoad({ id: 0, phase: 'loading', document: null, problem: '' });
    if (trigger?.isConnected) trigger.focus();
  }
  // Focus moves into the dialog as soon as it exists, so keyboard and screen
  // reader users are never left behind on the history table.
  useEffect(() => {
    if (detail) detailDialog.current?.focus();
  }, [detail]);

  const supplierChoices = suppliersState.phase === 'ready' ? suppliersState.choices : [];
  const historyRows = history.phase === 'ready' && history.page ? history.page.entries : [];
  // A detail is only ever rendered for the document that asked for it.
  const detailView = detail && detailLoad.id === detail.row.id ? detailLoad : null;
  const detailDocument = detailView?.phase === 'ready' ? detailView.document : null;
  // A document is of one kind, so the detail table of a product document reads the
  // name and the detail of every line and never invents a battery attribute.
  const detailKind = detailDocument && detailDocument.lines.length > 0 ? detailDocument.lines[0].kind : null;
  const historyTotal = history.page ? history.page.total_entries : 0;
  const historyCount = history.phase === 'ready'
    ? `${historyTotal} ${historyTotal === 1 ? 'ingreso' : 'ingresos'}` : 'Almacén';
  const hasActiveFilters = filters.supplier !== '' || filters.from !== '' || filters.to !== ''
    || filters.status !== '' || filters.q.trim() !== '';
  const nextHistoryPage = () => {
    if (history.page && page < stockEntryHistoryMaxPage && page * pageSize < history.page.total_entries) {
      setPage(page + 1);
    }
  };
  const statusTab = (value: FilterState['status'], label: string) =>
    <button type="button" key={value || 'all'} aria-pressed={filters.status === value}
      onClick={() => setFilter('status', value)}>{label}</button>;

  return <section className="stock-entry stock-index" aria-labelledby="stock-entry-title">
    <header className="stock-entry-heading stock-index-heading">
      <div>
        <small>ALMACÉN / INGRESOS</small>
        <h1 id="stock-entry-title">Ingresos al almacén</h1>
        <p>Consulta los documentos de ingreso del depósito. Cada documento agrupa las líneas de un
          proveedor y <strong>se aplica completo</strong> recién al confirmar.</p>
      </div>
      <button type="button" className="primary stock-new" onClick={() => onNew?.()}>
        <span aria-hidden="true">＋</span> Nuevo ingreso
      </button>
    </header>
    <section className="stock-entry-panel stock-index-filters" aria-label="Filtros del historial de ingresos">
      <div className="stock-filters">
        <label className="stock-filter-field">Proveedor
          <select value={filters.supplier} disabled={suppliersState.phase !== 'ready'}
            onChange={event => setFilter('supplier', event.target.value)}>
            <option value="">Todos los proveedores</option>
            {supplierChoices.map(choice => <option key={choice.id} value={choice.id}>
              {choice.name}{choice.retired ? ' · Retirado' : ''}
            </option>)}
          </select>
        </label>
        <fieldset className="stock-filter-dates">
          <legend className="sr-only">Rango de fechas</legend>
          <label>Desde<input type="date" value={filters.from}
            onChange={event => setFilter('from', event.target.value)} /></label>
          <label>Hasta<input type="date" value={filters.to}
            onChange={event => setFilter('to', event.target.value)} /></label>
        </fieldset>
        <fieldset className="stock-filter-status">
          <legend className="stock-filter-label">Estado</legend>
          <div className="stock-status-tabs">
            {statusTab('', 'Todos')}
            {statusTab('active', 'Vigentes')}
            {statusTab('reversed', 'Revertidos')}
          </div>
        </fieldset>
        <label className="stock-filter-field">Buscar por nota
          <input type="search" value={filters.q} maxLength={128} placeholder="Remito, factura o nota"
            onChange={event => setFilter('q', event.target.value)} />
        </label>
        <button type="button" className="stock-filter-clear" onClick={clearFilters}>Limpiar</button>
      </div>
      {suppliersState.phase === 'loading' && <p className="stock-hint" role="status">Consultando proveedores…</p>}
      {suppliersState.phase === 'error' && <p className="stock-message" role="alert">{suppliersState.problem}
        <button type="button" onClick={() => setSuppliersRevision(value => value + 1)}>Reintentar proveedores</button></p>}
    </section>
    <section className="stock-entry-panel stock-history" aria-labelledby="stock-history-title" aria-busy={history.phase === 'loading'}>
      <div className="stock-panel-head">
        <div><h2 id="stock-history-title">Historial de ingresos</h2>
          <p className="stock-hint">Los documentos confirmados no se editan ni se borran: se corrigen con un contra-asiento.</p></div>
        <span className="stock-tag">{historyCount}</span>
      </div>
      {historyRows.length > 0 && <div className="stock-table-wrap">
        <table className="stock-table stock-history-table">
          <caption className="sr-only">Historial de ingresos del Almacén</caption>
          <colgroup>
            <col className="stock-col-fecha" /><col className="stock-col-supplier" /><col className="stock-col-note" />
            <col className="stock-col-num" /><col className="stock-col-num" /><col className="stock-col-state" />
            <col className="stock-col-action" />
          </colgroup>
          <thead><tr>
            <th scope="col">Fecha</th>
            <th scope="col">Proveedor</th>
            <th scope="col">Nota</th>
            <th scope="col" className="stock-num">Líneas</th>
            <th scope="col" className="stock-num">Unidades</th>
            <th scope="col">Estado</th>
            <th scope="col">Acción</th>
          </tr></thead>
          <tbody>{historyRows.map(row => <tr key={row.id} data-entry-id={row.id}
            className={row.reversed_by === null ? undefined : 'reverted'}>
            <td data-label="Fecha">
              <span className="stock-cell-time"><TransferDate value={row.created_at} /></span>
              <span className="doc-code">#{row.id}</span>
            </td>
            <td data-label="Proveedor"><span className="stock-supplier">{supplierName(row.supplier)}</span></td>
            <td data-label="Nota">{row.note || (row.reverses_entry_id === null
              ? '—' : `Contra-asiento del #${row.reverses_entry_id}`)}</td>
            <td data-label="Líneas" className="stock-num">{row.lines}</td>
            <td data-label="Unidades" className="stock-num">{row.total_units}</td>
            <td data-label="Estado">{row.reverses_entry_id !== null
              ? <span className="stock-pill quiet">Contra-asiento</span>
              : row.reversed_by === null
                ? <span className="stock-pill ok">Vigente</span>
                : <span className="stock-pill quiet">Revertido</span>}</td>
            <td data-label="Acción"><div className="stock-row-actions">
              <button type="button" className="stock-detail" aria-label={`Ver detalle del ingreso #${row.id}`}
                disabled={reversalBusy} onClick={event => openDetail(row, event.currentTarget)}>Ver detalle</button>
              {stockEntryReversible(row) && <button type="button" className="stock-reverse"
                aria-label={`Anular ingreso #${row.id}`} disabled={reversalBusy}
                onClick={event => openReversal(row, event.currentTarget)}>Anular</button>}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
      {reversalNotice && <p className="stock-status" role="status" tabIndex={-1} ref={reversalNoticeArea}>{reversalNotice}</p>}
      {history.phase === 'loading' && <p className="stock-message" role="status">Consultando el historial de ingresos…</p>}
      {history.phase === 'error' && <p className="stock-message" role="alert">{history.problem}
        <button type="button" onClick={() => setHistoryRevision(value => value + 1)}>Reintentar historial</button></p>}
      {history.phase === 'ready' && historyRows.length === 0 &&
        <p className="stock-message">{hasActiveFilters ? stockEntryHistoryNoResults : 'Todavía no hay ingresos registrados.'}</p>}
      <HistoryPager ariaLabel="Paginación del historial de ingresos" rowsLabel="Ingresos por página"
        id="stock-history-size" pageNumber={page} pageSize={pageSize}
        pageSizes={stockEntryHistoryPageSizes}
        nextDisabled={page >= stockEntryHistoryMaxPage || page * pageSize >= historyTotal}
        onPageSize={next => { if (stockEntryHistoryPageSizes.includes(next)) { setPage(1); setPageSize(next); } }}
        onPrevious={() => { if (page > 1) setPage(page - 1); }}
        onNext={nextHistoryPage} />
    </section>
    {reversal && <div className="transfer-decision-backdrop"><section ref={reversalDialog} tabIndex={-1}
      className="transfer-decision-modal stock-entry-modal stock-reversal-modal" role="dialog" aria-modal="true"
      aria-labelledby="stock-reversal-title" aria-describedby="stock-reversal-sub" aria-busy={reversalBusy}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); closeReversal(); return; }
        trapFocus(event, reversalDialog.current);
      }}>
      <StockEntryModalHeader kicker="Almacén / Ingresos / Contra-asiento" titleId="stock-reversal-title"
        title="Registrar contra-asiento" subId="stock-reversal-sub" documentId={reversal.row.id}
        createdAt={reversal.row.created_at} supplier={reversal.row.supplier} note={reversal.row.note}
        status={reversal.row.reversed_by === null
          ? { label: 'Vigente', tone: 'ok' }
          : { label: 'Revertido', tone: 'quiet' }}
        closeLabel={`Cerrar contra-asiento del ingreso #${reversal.row.id}`}
        closeDisabled={reversalBusy} onClose={closeReversal} />
      <div className="stock-entry-modal-body">
        <dl className="stock-entry-band">
          <div><dt>Líneas</dt><dd>{reversal.row.lines}</dd></div>
          <div><dt>Unidades del original</dt><dd>{reversal.row.total_units}</dd></div>
          <div><dt>Unidades del contra-asiento</dt><dd className="negative">{`−${Math.abs(reversal.row.total_units)}`}</dd></div>
        </dl>
        <p id="stock-reversal-notice" className="stock-entry-notice">Se registra un documento nuevo con las mismas líneas en negativo y este motivo.
          El contra-asiento hereda el proveedor del original: no se pide de nuevo.
          {' '}<strong>El original nunca cambia</strong>: queda Vigente en el historial y el contra-asiento aparece como documento aparte.</p>
        <div className="stock-entry-warning" role="note">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3 2.7 19a1 1 0 0 0 .9 1.5h16.8a1 1 0 0 0 .9-1.5L12 3Z" /><path d="M12 9v5" /><path d="M12 17h.01" />
          </svg>
          <p><strong>Acción irreversible.</strong> El contra-asiento queda fijo y solo se corrige con otro contra-asiento. Revisá el motivo antes de confirmar.</p>
        </div>
        <label className="stock-reversal-reason" htmlFor="stock-reversal-reason">Motivo del contra-asiento
          <textarea id="stock-reversal-reason" ref={reversalReasonField} required maxLength={500}
            aria-describedby="stock-reversal-required" aria-invalid={reversalReasonTouched && !reversalReasonValid}
            value={reversalReason}
            onChange={event => { setReversalReason(event.target.value); setReversalReasonTouched(true); }} />
        </label>
        <p id="stock-reversal-required" className="stock-reversal-help">Obligatorio: entre 1 y 500 caracteres. {Array.from(reversalReason).length}/500</p>
        {reversalReasonTouched && !reversalReasonValid && <p role="alert" className="stock-entry-error">El motivo es obligatorio: escribí entre 1 y 500 caracteres.</p>}
        {reversalBusy && <p role="status" className="stock-status">Registrando contra-asiento…</p>}
        {reversalProblem && <p role="alert" className="stock-entry-error">{reversalProblem}</p>}
      </div>
      <footer className="stock-entry-modal-footer">
        <p className="stock-entry-modal-footer-note">No se puede deshacer: el original sigue Vigente y el contra-asiento queda registrado como documento nuevo.</p>
        <div className="stock-entry-modal-actions">
          <button type="button" disabled={reversalBusy} onClick={closeReversal}>Cancelar</button>
          <button type="button" className="primary" disabled={reversalBusy || !reversalReasonValid}
            onClick={() => void confirmReversal()}>Confirmar contra-asiento</button>
        </div>
      </footer>
    </section></div>}
    {detail && <div className="transfer-decision-backdrop"><section ref={detailDialog} tabIndex={-1}
      className="transfer-decision-modal stock-entry-modal stock-detail-modal" role="dialog" aria-modal="true"
      aria-labelledby="stock-detail-title" aria-describedby="stock-detail-sub" aria-busy={detailView?.phase !== 'ready'}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); closeDetail(); return; }
        trapFocus(event, detailDialog.current);
      }}>
      <StockEntryModalHeader kicker="Almacén / Ingresos / Detalle" titleId="stock-detail-title"
        title={`Detalle del ingreso #${detail.row.id}`} subId="stock-detail-sub" documentId={detail.row.id}
        createdAt={detail.row.created_at} supplier={detail.row.supplier} note={detail.row.note}
        status={detailView?.phase === 'ready' && detailView.document !== null
          ? detailView.document.reverses_entry_id !== null
            ? { label: 'Contra-asiento', tone: 'quiet' }
            : detailView.document.reversed_by !== null
              ? { label: 'Revertido', tone: 'quiet' }
              : { label: 'Vigente', tone: 'ok' }
          : detail.row.reversed_by !== null
            ? { label: 'Revertido', tone: 'quiet' }
            : { label: 'Vigente', tone: 'ok' }}
        closeLabel={`Cerrar detalle del ingreso #${detail.row.id}`} onClose={closeDetail} />
      <div className="stock-entry-modal-body">
        {(!detailView || detailView.phase === 'loading') && <p role="status" className="stock-message">Consultando el detalle del ingreso…</p>}
        {detailView?.phase === 'error' && <p role="alert" className="stock-message">{detailView.problem}
          <button type="button" onClick={() => setDetailRevision(value => value + 1)}>Reintentar detalle</button></p>}
        {detailView?.phase === 'ready' && detailView.document && <>
          <dl className="stock-entry-facts">
            <div><dt>Documento</dt><dd>#{detailView.document.id}</dd></div>
            <div><dt>Fecha</dt><dd><TransferDate value={detailView.document.created_at} /></dd></div>
            <div><dt>Proveedor</dt><dd>{supplierName(detailView.document.supplier)}</dd></div>
            <div><dt>Estado</dt><dd>{detailView.document.reverses_entry_id !== null
              ? 'Contra-asiento'
              : detailView.document.reversed_by !== null
                ? `Anulado por contra-asiento #${detailView.document.reversed_by}`
                : 'Aplicado'}</dd></div>
            <div><dt>Tipo</dt><dd>{detailKind === 'battery' ? 'Baterías' : detailKind === 'other' ? 'Otros' : '—'}</dd></div>
            {detailView.document.note !== '' && <div><dt>Nota</dt><dd>{detailView.document.note}</dd></div>}
            {detailView.document.reverses_entry_id !== null &&
              <div><dt>Contra-asiento del documento</dt><dd>#{detailView.document.reverses_entry_id}</dd></div>}
            {detailView.document.reverses_entry_id !== null &&
              <div><dt>Motivo</dt><dd>{detailView.document.reason}</dd></div>}
          </dl>
          <div className="stock-entry-table-wrap">
            {detailKind === 'other'
              ? <table className="stock-table stock-detail-table">
                <caption>{`${detailView.document.lines.length} ${detailView.document.lines.length === 1 ? 'línea' : 'líneas'} en el documento · Unidades totales: ${detailView.document.total_units}.`}</caption>
                <thead><tr><th scope="col">Producto</th><th scope="col">Detalle</th><th scope="col" className="stock-num">Cantidad</th></tr></thead>
                <tbody>{detailView.document.lines.map(line => <tr key={line.variant_id} data-variant-id={line.variant_id}>
                  <td data-label="Producto"><strong>{line.name}</strong></td>
                  <td data-label="Detalle">{line.detail}</td>
                  <td data-label="Cantidad" className="stock-num">{line.quantity}</td>
                </tr>)}</tbody>
              </table>
              : <table className="stock-table stock-detail-table">
                <caption>{`${detailView.document.lines.length} ${detailView.document.lines.length === 1 ? 'línea' : 'líneas'} en el documento · Unidades totales: ${detailView.document.total_units}.`}</caption>
                <thead><tr><th scope="col">Producto</th><th scope="col">Capacidad</th><th scope="col">Polaridad</th><th scope="col" className="stock-num">Cantidad</th></tr></thead>
                <tbody>{detailBatteryLines(detailView.document.lines).map(({ line, battery }) => <tr key={line.variant_id} data-variant-id={line.variant_id}>
                  <td data-label="Producto"><strong>{line.name}</strong></td>
                  <td data-label="Capacidad">{battery.capacity_ah} Ah</td>
                  <td data-label="Polaridad"><span className="polarity">{battery.polarity}</span></td>
                  <td data-label="Cantidad" className="stock-num">{line.quantity}</td>
                </tr>)}</tbody>
              </table>}
          </div>
          <div className="stock-entry-total-line">
            <span>Totales del documento</span>
            <p className="stock-detail-total">{`Unidades del documento: ${detailView.document.total_units}`}</p>
          </div>
        </>}
      </div>
      <footer className="stock-entry-modal-footer">
        <p className="stock-entry-modal-footer-note">Los documentos confirmados no se editan ni se borran: se corrigen con un contra-asiento.</p>
        <div className="stock-entry-modal-actions">
          <button type="button" onClick={closeDetail}>Volver</button>
        </div>
      </footer>
    </section></div>}
  </section>;
}
