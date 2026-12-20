import { useEffect, useMemo, useRef, useState } from 'react';
import TransferDate from '../../shared/TransferDate';
import ConfirmModal from '../../shared/ui/ConfirmModal';
import Drawer from '../../shared/ui/Drawer';
import { formatMoney, moneyCents } from '../../shared/money';
import {
  defaultQuotePageSize, maxQuoteLines, maxQuoteSearch, maxVoidMotive, maxVoidNote, prepareVoidQuote,
  proformaDay, quotePageSizes, quoteStatusLabel, validityPassed, voidMotiveLabel,
  type QuoteStatusFilter,
} from './model';
import {
  ProformasAPIError, createProformasAPI, proformasErrorMessages, quoteDetailUnavailable,
  quoteHistoryUnavailable, quoteSheetPath, type QuoteDocument, type QuotePage, type QuoteSummary,
} from './api';
import './proformas.css';

interface HistoryState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: QuotePage | null;
  readonly problem: string;
}

/** The selected document and the state of its own read. */
interface OpenDocument {
  readonly id: number;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly detail: QuoteDocument | null;
  readonly problem: string;
}

/** The status tabs: the server's two states, and both. An expiry is never a status of its own. */
const statusTabs: readonly { readonly value: QuoteStatusFilter; readonly label: string }[] = [
  { value: '', label: 'Todas' },
  { value: 'issued', label: 'Vigentes' },
  { value: 'voided', label: 'Anuladas' },
];

/** The annulment motives the operator can pick, or write their own. */
const voidMotives: readonly string[] = [
  'El cliente no la aceptó',
  'Se cotizó mal un precio',
  'Se cargaron productos equivocados',
  'La proforma venció antes de la venta',
];

/** Restores focus after a dialog exits to the row trigger, then the search box, then the heading. */
function focusAfterDialogClose(number: string | null, searchBox: HTMLInputElement | null,
  heading: HTMLHeadingElement | null) {
  const row = number === null ? null
    : document.querySelector<HTMLButtonElement>(`button[aria-label="Ver la proforma ${number}"]`);
  if (row !== null && row.isConnected && !row.disabled) { row.focus(); return; }
  if (searchBox !== null && !searchBox.disabled) { searchBox.focus(); return; }
  heading?.focus();
}

export interface ProformaHistoryProps {
  /** The session token an annulment is stated with: the mutation guard requires it. */
  csrf?: string;
  /** True for the warehouse: it reads every branch and filters by the quoted branch (S14). */
  warehouse?: boolean;
  /** The active branches of the filter. A clerk never receives one and never sends it. */
  branches?: readonly { readonly id: number; readonly name: string }[];
  /** The session's own branch, named in the heading and in the copy. */
  branch?: string;
  onNew?: () => void;
  fetcher?: typeof globalThis.fetch;
}

/**
 * The history of the quote documents: the dense list, its server filters, the selected document
 * in a lateral drawer, the A4 download and the annulment with its motive in a confirmation modal.
 * An annulled quote stays in the list, struck, with its motive readable; it never disappears (S14).
 */
export default function ProformaHistory({ csrf = '', warehouse = false, branches = [],
  branch = 'esta sucursal', onNew, fetcher = globalThis.fetch }: ProformaHistoryProps) {
  const api = useMemo(() => createProformasAPI(fetcher), [fetcher]);
  const branchList = useMemo(() => branches.filter(candidate => candidate.id > 1), [branches]);
  const [status, setStatus] = useState<QuoteStatusFilter>('');
  const [search, setSearch] = useState('');
  const [branchFilter, setBranchFilter] = useState<number | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(defaultQuotePageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<HistoryState>({ phase: 'loading', page: null, problem: quoteHistoryUnavailable });
  const [open, setOpen] = useState<OpenDocument | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [motive, setMotive] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const [outcome, setOutcome] = useState('');
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  const voidWasOpen = useRef(false);
  const voidFocusAfterRead = useRef<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  // The drawer closes before the annulment modal opens, following the POS history pattern: only
  // one dialog owns the keyboard at a time. When the modal exits, focus returns to the row button
  // that opened the document, or to the history search box if that row is gone after a re-read.
  useEffect(() => {
    if (voiding) { voidWasOpen.current = true; return; }
    if (!voidWasOpen.current) return;
    voidWasOpen.current = false;
    // A successful annulment re-reads the list and may remove the row: wait for that read to
    // settle before choosing the final focus target instead of focusing a row about to unmount.
    if (voidFocusAfterRead.current !== null) return;
    focusAfterDialogClose(open?.detail?.number ?? null, searchRef.current, headingRef.current);
  }, [voiding, open]);

  // Once the post-annulment read settles, focus the surviving row or the documented fallback.
  useEffect(() => {
    if (state.phase === 'loading') return;
    const number = voidFocusAfterRead.current;
    if (number === null) return;
    voidFocusAfterRead.current = null;
    focusAfterDialogClose(number, searchRef.current, headingRef.current);
  }, [state]);

  // The page of quotes this screen reads: the query of the history and the generation that asked for it again.
  // A void replaces the answer, so the same query is asked under a new generation instead of being served from
  // the one before; the read is described once per query and generation -- never once per render -- so the
  // effect below re-runs when a read is really due and never on a repaint.
  const request = useMemo(() => ({
    query: { status, branch: warehouse ? branchFilter : null, search, page: pageNumber, page_size: pageSize },
    generation: revision,
  }), [warehouse, branchFilter, status, search, pageNumber, pageSize, revision]);
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setState(current => ({ phase: 'loading', page: current.page, problem: quoteHistoryUnavailable }));
    void (async () => {
      try {
        const page = await api.history(request.query, controller.signal);
        if (!alive()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        const code = failure instanceof ProformasAPIError ? failure.code : 'invalid_response';
        const message = code === 'unauthenticated' ? proformasErrorMessages.unauthenticated
          : code === 'forbidden' ? proformasErrorMessages.forbidden : quoteHistoryUnavailable;
        setState({ phase: 'error', page: null, problem: message });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  const read = async (id: number) => {
    setOpen({ id, phase: 'loading', detail: null, problem: '' });
    try {
      const detail = await api.detail(id, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      setOpen(current => current?.id === id ? { id, phase: 'ready', detail, problem: '' } : current);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code = failure instanceof ProformasAPIError ? failure.code : 'invalid_response';
      const message = code === 'unauthenticated' ? proformasErrorMessages.unauthenticated
        : code === 'forbidden' ? proformasErrorMessages.forbidden
          : code === 'not_found' ? proformasErrorMessages.not_found : quoteDetailUnavailable;
      setOpen(current => current?.id === id ? { id, phase: 'error', detail: null, problem: message } : current);
    }
  };

  function select(summary: QuoteSummary) {
    if (busy) return;
    setVoiding(false); setMotive(''); setNote(''); setProblem(''); setOutcome('');
    if (drawerOpen && open?.id === summary.id) return;
    setDrawerOpen(true);
    if (open?.id === summary.id && open.phase !== 'error') return;
    void read(summary.id);
  }

  function closeDetail() {
    if (busy) return;
    setDrawerOpen(false);
    setOpen(null);
    setVoiding(false); setMotive(''); setNote(''); setProblem('');
  }

  function startVoid() {
    if (busy || csrf === '' || open?.detail == null || open.detail.status !== 'issued') return;
    // One overlay at a time: closing the drawer unmounts its focus trap before the modal mounts.
    voidFocusAfterRead.current = null;
    setDrawerOpen(false);
    setVoiding(true); setMotive(''); setNote(''); setProblem(''); setOutcome('');
  }

  function cancelVoid() {
    if (busy) return;
    setVoiding(false); setMotive(''); setNote(''); setProblem('');
  }

  /** Confirms the annulment exactly once: a busy guard and the echoed motive, or it is not evidence. */
  async function confirmVoid() {
    const document = open?.detail ?? null;
    if (document === null || busy || pending.current || csrf === '') return;
    const prepared = prepareVoidQuote(motive, note);
    if (!prepared.ok) { setProblem(prepared.message); return; }
    pending.current = true; setBusy(true); setProblem('');
    try {
      const annulled = await api.voidQuote(document.id, prepared.input, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      voidFocusAfterRead.current = annulled.number;
      setOpen({ id: annulled.id, phase: 'ready', detail: annulled, problem: '' });
      setDrawerOpen(false);
      setVoiding(false); setMotive(''); setNote(''); setProblem('');
      setOutcome(`Proforma ${annulled.number} anulada: ${annulled.void_motive}. Sigue en el historial y su PDF se descarga igual.`);
      // The list is read again, so the row states the annulment the server persisted (S14).
      setRevision(value => value + 1);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code = failure instanceof ProformasAPIError ? failure.code : 'invalid_response';
      setProblem(proformasErrorMessages[code] ?? proformasErrorMessages.invalid_response);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const rows = state.page?.proformas ?? [];
  const total = state.page?.total ?? 0;
  const firstRow = state.page && rows.length > 0 ? (state.page.page - 1) * state.page.page_size + 1 : 0;
  const lastRow = state.page && rows.length > 0 ? firstRow + rows.length - 1 : 0;
  const detail = open?.phase === 'ready' ? open.detail : null;
  const selected = drawerOpen && open !== null ? open.id : null;
  const emittedBy = detail === null ? ''
    : detail.origin_location_id === detail.quoted_branch_location_id
      ? `Emitida por ${detail.origin_name}`
      : `Emitida por ${detail.origin_name} para ${detail.quoted_branch_name}`;

  return <section className="proformas" aria-labelledby="proformas-history-title">
    <header className="proformas-heading">
      <small>{warehouse ? 'ALMACÉN / PROFORMAS' : 'SUCURSAL / PROFORMAS'}</small>
      <h1 ref={headingRef} tabIndex={-1} id="proformas-history-title">Historial de proformas</h1>
      <p>{warehouse
        ? 'Desde acá el Almacén ve las proformas de todas las sucursales. Una sucursal ve sólo las suyas. Una proforma anulada no se borra: queda en la lista con su motivo.'
        : `Las proformas de ${branch}, de la más nueva a la más vieja. Una proforma anulada no se borra: queda en la lista con su motivo.`}
        {' '}Una proforma no es comprobante de venta: no cobra, no entrega y no reserva stock.</p>
      {onNew !== undefined && <button type="button" className="primary proformas-new" onClick={onNew}>Nueva proforma</button>}
    </header>

    <section className="proformas-panel" aria-labelledby="proformas-list-title" aria-busy={state.phase === 'loading'}>
      <div className="proformas-panel-head">
        <div>
          <h2 id="proformas-list-title">Proformas emitidas</h2>
          <p className="proformas-hint">{`${total} ${total === 1 ? 'proforma' : 'proformas'} · elegí el número para abrir el detalle en un drawer lateral`}</p>
        </div>
        <span className="proformas-tag">{state.phase === 'ready' ? `${rows.length} en esta página` : 'Historial'}</span>
      </div>
      <div className="proformas-filters">
        <fieldset className="proformas-tabs" aria-label="Filtrar por estado">
          {statusTabs.map(tab => <button type="button" key={tab.value || 'all'} aria-pressed={status === tab.value}
            disabled={busy} onClick={() => { setPageNumber(1); setStatus(tab.value); }}>
            {tab.label}
          </button>)}
        </fieldset>
        <label className="proformas-history-search" htmlFor="proformas-history-search">Buscar proforma
          <input ref={searchRef} id="proformas-history-search" aria-label="Buscar proforma" type="search" value={search}
            disabled={busy} placeholder="Número, cliente, teléfono o CI" maxLength={maxQuoteSearch}
            onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
          <span className="proformas-search-hint">Busca en número, cliente, teléfono o documento (CI/NIT) de todo el historial; no esconde filas cargadas.</span>
        </label>
        {warehouse && <label className="proformas-history-branch" htmlFor="proformas-history-branch">Para qué sucursal
          <select id="proformas-history-branch" value={branchFilter === null ? '' : String(branchFilter)}
            disabled={busy}
            onChange={event => {
              setPageNumber(1);
              setBranchFilter(event.target.value === '' ? null : Number(event.target.value));
            }}>
            <option value="">Todas</option>
            {branchList.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
          </select>
        </label>}
      </div>
      {rows.length > 0 && <section className="proformas-table-wrap proformas-history-wrap"
        aria-label="Lista de proformas emitidas">
        <table className="proformas-table proformas-history-table">
          <caption className="sr-only">Proformas de la sesión, de la más nueva a la más vieja</caption>
          <thead><tr>
            <th scope="col">Número</th>
            <th scope="col" className="proformas-col-when">Emitida</th>
            <th scope="col" className="proformas-col-branch">Para</th>
            <th scope="col">Cliente</th>
            <th scope="col" className="num">Total</th>
            <th scope="col" className="proformas-col-expires">Vence</th>
            <th scope="col">Estado</th>
          </tr></thead>
          <tbody>{rows.map(row => {
            const selectedRow = selected === row.id;
            const annulled = row.status === 'voided';
            const motive = voidMotiveLabel(row.void_motive);
            const expired = !annulled && validityPassed(row.valid_until);
            return <tr key={row.id} className={'proformas-history-row' + (annulled ? ' voided' : '')
              + (selectedRow ? ' active' : '')} data-proforma-id={row.id}>
              <td data-label="Número">
                <button type="button" className="proformas-doc" aria-pressed={selectedRow}
                  aria-haspopup="dialog" aria-label={`Ver la proforma ${row.number}`} disabled={busy}
                  onClick={() => select(row)}>
                  {row.number}
                </button>
                {annulled && motive !== '' && <small className="proformas-motive">{motive}</small>}
              </td>
              <td data-label="Emitida" className="proformas-col-when"><TransferDate value={row.issued_at} /></td>
              <td data-label="Para" className="proformas-col-branch">
                {row.quoted_branch_name}
                {row.origin_location_id !== row.quoted_branch_location_id && row.origin_name !== ''
                  && <small>{row.origin_name}</small>}
              </td>
              <td data-label="Cliente">{row.customer_name}</td>
              <td data-label="Total" className="num">{formatMoney(moneyCents(row.total))}</td>
              <td data-label="Vence" className="proformas-col-expires">{proformaDay(row.valid_until)}</td>
              <td data-label="Estado">
                <span className={'proformas-pill' + (annulled ? '' : ' ok')}>{quoteStatusLabel(row.status)}</span>
                {expired && <small className="proformas-expired">Venció</small>}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </section>}
      {outcome !== '' && <p className="proformas-outcome" role="status" aria-live="polite">{outcome}</p>}
      {state.phase === 'loading' && <p className="proformas-message" role="status">Consultando el historial de proformas…</p>}
      {state.phase === 'error' && <p className="proformas-message" role="alert">{state.problem}
        <button type="button" onClick={() => setRevision(value => value + 1)}>Reintentar historial</button>
      </p>}
      {state.phase === 'ready' && rows.length === 0 && <div className="proformas-empty">
        <p className="proformas-message">
          {status === '' && search === '' && branchFilter === null
            ? 'Todavía no hay proformas emitidas.'
            : 'Sin proformas para esta consulta.'}
        </p>
        {(status !== '' || search !== '' || branchFilter !== null) && state.phase === 'ready' &&
          <button type="button" disabled={busy} onClick={() => {
            setPageNumber(1); setStatus(''); setSearch(''); setBranchFilter(null);
          }}>Limpiar filtros</button>}
      </div>}
      <nav className="pager" aria-label="Paginación del historial de proformas">
        <span className="range" aria-live="polite">{state.page
          ? <>Mostrando <strong>{firstRow}–{lastRow}</strong> de <strong>{total}</strong> proformas</>
          : 'Sin resultados cargados.'}</span>
        <div className="page-controls">
          <label htmlFor="proformas-history-page-size">Proformas por página</label>
          <select id="proformas-history-page-size" value={pageSize}
            onChange={event => {
              const next = Number(event.target.value);
              if (quotePageSizes.includes(next)) { setPageNumber(1); setPageSize(next); }
            }}>{quotePageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select>
          <button type="button" aria-label="Página anterior" disabled={pageNumber <= 1}
            onClick={() => setPageNumber(value => Math.max(1, value - 1))}>‹<span>Anterior</span></button>
          <span className="current-page" aria-current="page">{pageNumber}</span>
          <button type="button" aria-label="Página siguiente"
            disabled={state.page === null || pageNumber * pageSize >= total}
            onClick={() => setPageNumber(value => value + 1)}><span>Siguiente</span>›</button>
        </div>
      </nav>
    </section>

    <Drawer open={drawerOpen && open !== null} onClose={closeDetail} busy={busy}
      panelId="proformas-detail-drawer" className="proformas-detail-drawer"
      closeLabel="Cerrar el detalle de la proforma"
      title={detail?.number ?? 'Detalle de la proforma'}
      subtitle={detail === null ? undefined : emittedBy}
      footer={detail === null ? undefined : <>
        {detail.status === 'issued' && csrf !== '' &&
          <button type="button" className="proformas-danger" disabled={busy} onClick={startVoid}>Anular</button>}
        <a className="primary proformas-pdf" href={quoteSheetPath(detail.id)} download>Descargar PDF</a>
      </>}>
      {open !== null && open.phase === 'loading' &&
        <p className="proformas-message" role="status">Consultando la proforma…</p>}
      {open !== null && open.phase === 'error' &&
        <p className="proformas-message" role="alert">{open.problem}
          <button type="button" onClick={() => void read(open.id)}>Reintentar proforma</button>
        </p>}
      {detail !== null && <>
        <h3 className="proformas-detail-title">Detalle de la proforma</h3>
        <div className="proformas-detail-status">
          <span className="proformas-hint">Documento de la sucursal</span>
          <span className={'proformas-pill' + (detail.status === 'voided' ? '' : ' ok')}>
            {quoteStatusLabel(detail.status)}
          </span>
        </div>
        <dl className="proformas-facts">
          <div><dt>Emitida</dt><dd><TransferDate value={detail.issued_at} /></dd></div>
          <div><dt>Vence</dt><dd>{proformaDay(detail.valid_until)}</dd></div>
          <div><dt>Cliente</dt><dd>{detail.customer.name}</dd></div>
          <div><dt>Documento</dt><dd>{detail.customer.document === '' ? '—' : detail.customer.document}</dd></div>
          {detail.customer.phone !== '' && <div><dt>Teléfono</dt><dd>{detail.customer.phone}</dd></div>}
          <div><dt>Líneas</dt><dd>{`${detail.lines.length} de ${maxQuoteLines}`}</dd></div>
        </dl>
        <div className="proformas-detail-lines-block">
          <div className="proformas-detail-lines-head">
            <h3>Líneas</h3>
            <small>{`${detail.lines.length} ${detail.lines.length === 1 ? 'línea' : 'líneas'}`}</small>
          </div>
          <section className="proformas-detail-lines"
            aria-label={`Líneas de la proforma ${detail.number}`}>
            {detail.lines.map(line => <div className="proformas-detail-line" key={line.ordinal}>
              <div>
                <b>{`${line.quantity} × ${line.name}`}</b>
                <small>{`${formatMoney(moneyCents(line.unit_price))} cada uno · mínimo ${formatMoney(moneyCents(line.min_price))}`}</small>
              </div>
              <span className="proformas-num">{formatMoney(moneyCents(line.subtotal))}</span>
            </div>)}
          </section>
        </div>
        <div className="proformas-total"><span>Total cotizado</span>
          <b>{formatMoney(moneyCents(detail.total))}</b></div>
        {detail.status === 'voided' && <div className="proformas-voided-facts">
          <h3>Anulada</h3>
          <p>{detail.void_motive}</p>
          {detail.void_note !== '' && <small>{detail.void_note}</small>}
          <small>{detail.voided_at === null ? '' : <>El <TransferDate value={detail.voided_at} /></>}
            {detail.voided_by_account_id === null ? '' : ` · cuenta #${detail.voided_by_account_id}`}</small>
        </div>}
        {detail.status === 'issued' && csrf === '' &&
          <p className="proformas-hint">Sin la sesión activa no se puede anular: volvé a iniciar sesión.</p>}
        <p className="proformas-hint">La proforma no es comprobante de venta: no cobra, no entrega y no reserva stock.</p>
      </>}
    </Drawer>

    <ConfirmModal open={voiding && detail !== null && detail.status === 'issued'} onClose={cancelVoid}
      title="Anular esta proforma" busy={busy} className="proformas-void-modal" panelId="proformas-void-dialog"
      initialFocusSelector="#proformas-void-motive"
      actions={<>
        <button type="button" disabled={busy} onClick={cancelVoid}>Cancelar</button>
        <button type="button" className="proformas-danger" disabled={busy}
          onClick={() => void confirmVoid()}>Confirmar anulación</button>
      </>}>
      {detail !== null && <>
        <p className="proformas-confirm-sub">
          {`${detail.number} · ${detail.customer.name} · ${formatMoney(moneyCents(detail.total))}`}
        </p>
        <p>Queda anulada y sigue en el historial con su motivo. No se borra nada.</p>
        <fieldset className="proformas-void-block proformas-void-fields" aria-label="Anular esta proforma">
          <label htmlFor="proformas-void-motive">
            <span className="proformas-void-head">
              <span>Motivo</span>
              <span className="proformas-count">{`${motive.length}/${maxVoidMotive}`}</span>
            </span>
            <input id="proformas-void-motive" aria-label="Motivo" list="proformas-void-motives"
              value={motive} disabled={busy}
              maxLength={maxVoidMotive} autoComplete="off"
              onChange={event => { setMotive(event.target.value); setProblem(''); }} />
          </label>
          <datalist id="proformas-void-motives">
            {voidMotives.map(value => <option key={value} value={value} />)}
          </datalist>
          <label htmlFor="proformas-void-note">
            <span className="proformas-void-head">
              <span>Nota (opcional)</span>
              <span className="proformas-count">{`${note.length}/${maxVoidNote}`}</span>
            </span>
            <textarea id="proformas-void-note" aria-label="Nota (opcional)" value={note} disabled={busy}
              maxLength={maxVoidNote} placeholder="Qué pasó, para quien la lea después"
              onChange={event => { setNote(event.target.value); setProblem(''); }} />
          </label>
          <p className="proformas-hint">{`El motivo es obligatorio: entre 1 y ${maxVoidMotive} caracteres. La nota lleva hasta ${maxVoidNote}.`}</p>
          {problem !== '' && <p className="proformas-status" role="alert">{problem}</p>}
          {busy && <p className="proformas-status" role="status">Anulando la proforma…</p>}
        </fieldset>
      </>}
    </ConfirmModal>
  </section>;
}
