import { useEffect, useMemo, useRef, useState } from 'react';
import TransferDate from '../../shared/TransferDate';
import { formatMoney, moneyCents } from '../../shared/money';
import {
  defaultQuotePageSize, maxQuoteSearch, maxVoidMotive, maxVoidNote, prepareVoidQuote, proformaDay,
  quotePageSizes, quoteStatusLabel, validityPassed, voidMotiveLabel,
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
 * The history of the quote documents: the list, its filters, the selected document beside it,
 * the A4 download and the annulment with its motive. An annulled quote stays in the list,
 * struck, with its motive readable; it never disappears (S14).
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
  const [voiding, setVoiding] = useState(false);
  const [motive, setMotive] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const [outcome, setOutcome] = useState('');
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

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
    if (open?.id === summary.id) return;
    void read(summary.id);
  }

  function startVoid() {
    if (busy || csrf === '') return;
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
      setOpen({ id: annulled.id, phase: 'ready', detail: annulled, problem: '' });
      setVoiding(false); setMotive(''); setNote('');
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
  const selected = open?.id ?? null;

  return <section className="proformas" aria-labelledby="proformas-history-title">
    <header className="proformas-heading">
      <small>{warehouse ? 'ALMACÉN / PROFORMAS' : 'SUCURSAL / PROFORMAS'}</small>
      <h1 id="proformas-history-title">Historial de proformas</h1>
      <p>{warehouse
        ? 'Desde acá el Almacén ve las proformas de todas las sucursales. Una sucursal ve sólo las suyas. Una proforma anulada no se borra: queda en la lista con su motivo.'
        : `Las proformas de ${branch}, de la más nueva a la más vieja. Una proforma anulada no se borra: queda en la lista con su motivo.`}
        {' '}Una proforma no es comprobante de venta: no cobra, no entrega y no reserva stock.</p>
      {onNew !== undefined && <button type="button" className="primary proformas-new" onClick={onNew}>Nueva proforma</button>}
    </header>

    <div className="proformas-history-layout">
      <section className="proformas-panel" aria-labelledby="proformas-list-title" aria-busy={state.phase === 'loading'}>
        <div className="proformas-panel-head">
          <div>
            <h2 id="proformas-list-title">Proformas emitidas</h2>
            <p className="proformas-hint">{`${total} ${total === 1 ? 'proforma' : 'proformas'} · elegí el número para leer el detalle al costado`}</p>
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
          <label htmlFor="proformas-history-search">Buscar proforma
            <input id="proformas-history-search" type="search" value={search} disabled={busy}
              placeholder="Número o cliente" maxLength={maxQuoteSearch}
              onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
          </label>
          {warehouse && <label htmlFor="proformas-history-branch">Para qué sucursal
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
        {rows.length > 0 && <div className="proformas-table-wrap">
          <table className="proformas-table">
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
                + (selectedRow ? ' active' : '')}
                data-proforma-id={row.id}>
                <td data-label="Número">
                  <button type="button" className="proformas-doc" aria-pressed={selectedRow}
                    aria-label={`Ver la proforma ${row.number}`} disabled={busy} onClick={() => select(row)}>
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
        </div>}
        {state.phase === 'loading' && <p className="proformas-message" role="status">Consultando el historial de proformas…</p>}
        {state.phase === 'error' && <p className="proformas-message" role="alert">{state.problem}
          <button type="button" onClick={() => setRevision(value => value + 1)}>Reintentar historial</button>
        </p>}
        {state.phase === 'ready' && rows.length === 0 && <p className="proformas-message">
          {status === '' && search === '' && branchFilter === null
            ? 'Todavía no hay proformas emitidas.'
            : 'Sin proformas para esta consulta.'}
        </p>}
        {outcome !== '' && <p className="proformas-outcome" role="status" aria-live="polite">{outcome}</p>}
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

      <aside className="proformas-detail" aria-label="Detalle de la proforma">
        {open === null && <section className="proformas-panel">
          <h2 className="proformas-detail-title">Detalle</h2>
          <p className="proformas-hint">Elegí el número de una proforma de la lista para leer su detalle, descargar su PDF o anularla.</p>
        </section>}
        {open !== null && <section className="proformas-panel" aria-labelledby="proformas-detail-number"
          aria-busy={open.phase === 'loading'}>
          {open.phase === 'loading' && <p className="proformas-message" role="status">Consultando la proforma…</p>}
          {open.phase === 'error' && <p className="proformas-message" role="alert">{open.problem}
            <button type="button" onClick={() => void read(open.id)}>Reintentar proforma</button>
          </p>}
          {detail !== null && <>
            <div className="proformas-detail-head">
              <div>
                <h2 id="proformas-detail-number" className="proformas-doc-static">{detail.number}</h2>
                <p className="proformas-hint">{detail.origin_location_id === detail.quoted_branch_location_id
                  ? `Emitida por ${detail.origin_name}`
                  : `Emitida por ${detail.origin_name} para ${detail.quoted_branch_name}`}</p>
              </div>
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
            </dl>
            <div className="proformas-detail-lines">{detail.lines.map(line =>
              <div className="proformas-detail-line" key={line.ordinal}>
                <div>
                  <b>{`${line.quantity} × ${line.name}`}</b>
                  <small>{`${formatMoney(moneyCents(line.unit_price))} cada uno · mínimo ${formatMoney(moneyCents(line.min_price))}`}</small>
                </div>
                <span className="proformas-num">{formatMoney(moneyCents(line.subtotal))}</span>
              </div>)}</div>
            <div className="proformas-total"><span>Total cotizado</span>
              <b>{formatMoney(moneyCents(detail.total))}</b></div>
            {detail.status === 'voided' && <div className="proformas-voided-facts">
              <h3>Anulada</h3>
              <p>{detail.void_motive}</p>
              {detail.void_note !== '' && <small>{detail.void_note}</small>}
              <small>{detail.voided_at === null ? '' : <>El <TransferDate value={detail.voided_at} /></>}
                {detail.voided_by_account_id === null ? '' : ` · cuenta #${detail.voided_by_account_id}`}</small>
            </div>}
            <div className="proformas-detail-actions">
              <a className="primary proformas-pdf" href={quoteSheetPath(detail.id)} download>Descargar PDF</a>
              {detail.status === 'issued' && csrf !== '' && !voiding &&
                <button type="button" className="proformas-danger" disabled={busy}
                  onClick={startVoid}>Anular</button>}
            </div>
            {detail.status === 'issued' && csrf === '' &&
              <p className="proformas-hint">Sin la sesión activa no se puede anular: volvé a iniciar sesión.</p>}
            {voiding && detail.status === 'issued' && <fieldset className="proformas-void-block" aria-labelledby="proformas-void-title">
              <h3 id="proformas-void-title">Anular esta proforma</h3>
              <p>Queda anulada y sigue en el historial con su motivo. No se borra nada.</p>
              <label htmlFor="proformas-void-motive">Motivo
                <input id="proformas-void-motive" list="proformas-void-motives" value={motive} disabled={busy}
                  maxLength={maxVoidMotive} autoComplete="off"
                  onChange={event => { setMotive(event.target.value); setProblem(''); }} />
              </label>
              <datalist id="proformas-void-motives">
                {voidMotives.map(value => <option key={value} value={value} />)}
              </datalist>
              <label htmlFor="proformas-void-note">Nota (opcional)
                <textarea id="proformas-void-note" value={note} disabled={busy} maxLength={maxVoidNote}
                  placeholder="Qué pasó, para quien la lea después"
                  onChange={event => { setNote(event.target.value); setProblem(''); }} />
              </label>
              <p className="proformas-hint">{`El motivo es obligatorio: entre 1 y ${maxVoidMotive} caracteres. La nota lleva hasta ${maxVoidNote}.`}</p>
              <div className="proformas-void-buttons">
                <button type="button" className="proformas-danger" disabled={busy}
                  onClick={() => void confirmVoid()}>Confirmar anulación</button>
                <button type="button" disabled={busy} onClick={cancelVoid}>Cancelar</button>
              </div>
            </fieldset>}
            {problem !== '' && <p className="proformas-status" role="alert">{problem}</p>}
            {busy && <p className="proformas-status" role="status">Anulando la proforma…</p>}
          </>}
        </section>}
      </aside>
    </div>
  </section>;
}
