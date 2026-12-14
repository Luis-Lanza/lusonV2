import { useEffect, useMemo, useState } from 'react';
import TransferDate from '../../shared/TransferDate';
import { formatMoney, moneyCents } from '../../shared/money';
import {
  LedgerAPIError, createLedgerAPI, ledgerPath, ledgerProblem, ledgerUnitUnit,
  type LedgerAnswer, type LedgerKind, type LedgerLine, type LedgerQuery,
} from './api';
import './ledger.css';

export interface Props {
  fetcher?: typeof globalThis.fetch;
}

/**
 * The ledger of everything that happens in every branch, read only (S1, S3). One chronological list across
 * the branches; the branch, the kind and the time are facts of a line and the only three filters, and they
 * filter in the server (S6, S7). A line opens its own detail under itself, because the detail of a document
 * is the document that already exists and this vertical does not re-implement it (S5). The list publishes
 * no total, no balance and no cross-branch figure: the footnote says in words what it does not say (S8).
 */
type LedgerWindowToken = 'today' | 'yesterday' | 'week' | 'range';

/** The time filter's four options, and never a fifth (S7). */
const ledgerWindowOptions: readonly (readonly [LedgerWindowToken, string])[] = [
  ['today', 'Hoy'], ['yesterday', 'Ayer'], ['week', 'Esta semana'], ['range', 'Un rango…'],
];

/** The eight kinds of the contract in the product's own words, plus the one option that names none. */
const ledgerKindOptions: readonly (readonly [LedgerKind | 'all', string])[] = [
  ['all', 'Todo'], ['sale', 'Ventas'], ['purchase', 'Compras'], ['transfer', 'Transferencias'],
  ['settlement', 'Rendiciones'], ['cash', 'Caja'], ['adjustment', 'Ajustes'], ['stock_entry', 'Ingresos'],
  ['fund', 'Fondo de compras'],
];

/** The kind of one line: the singular the shelf, the counter and the acta already write. */
const ledgerKindNames: Readonly<Record<LedgerKind, string>> = {
  sale: 'Venta', purchase: 'Compra', transfer: 'Transferencia', settlement: 'Rendición', cash: 'Caja',
  adjustment: 'Ajuste', stock_entry: 'Ingreso', fund: 'Fondo',
};

/**
 * The words of a document's state. The state is the document's own token and its vocabulary arrives with
 * each document's source: the cancellation the specs need (S4), the sale that stands, the two states of a
 * purchase and its reversal, and the four states of a settlement. A token this map does not know is
 * printed as it arrived instead of being guessed into a word the server never published.
 */
const ledgerStateNames: Readonly<Record<string, string>> = {
  // A sale, and the cancellation that answers it: the same word, because the state is the same fact.
  issued: 'Emitida', cancelled: 'Anulada',
  // A purchase and its counter-document.
  registered: 'Registrada', reversed: 'Anulada', reversal: 'Contra-documento',
  // A settlement, through its four states.
  open: 'Abierta', proposed: 'Propuesta', rejected: 'Rechazada', closed: 'Cerrada',
  // A transfer, through its whole cycle: the five states the transfers contract persists. `pending` to
  // `received` are a journey and its two ends, and the branch that reads this list must not meet an
  // English token where the rest of the screen writes Spanish.
  pending: 'Pendiente', approved: 'Aprobada', in_transit: 'En tránsito', received: 'Recibida',
};

/** The page size every read of this screen asks for: the contract's own default. */
const ledgerPageSize = 25;

/** The fixed Bolivia offset of every instant of this contract, in milliseconds. */
const ledgerOffsetMilliseconds = 4 * 3_600_000;

/** One selection of the three filters, the two days of the calendar one and the page being read. */
interface Selection {
  readonly branch: number | 'all';
  readonly kind: LedgerKind | 'all';
  readonly window: LedgerWindowToken;
  readonly desde: string;
  readonly hasta: string;
  readonly page: number;
}

/** The default of the screen, and of the endpoint: every branch, every kind, today (S7). */
const defaultSelection: Selection = Object.freeze({
  branch: 'all', kind: 'all', window: 'today', desde: '', hasta: '', page: 1,
});

/**
 * One read of the list, in the order the screen travels it. `idle` is the window being typed: the screen is
 * waiting for an operator, not for a server. The answer is kept while a read is in flight or refused, so the
 * filter bar never loses the branch it offers, and nothing of it is painted unless the read is ready.
 */
interface LedgerState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly answer: LedgerAnswer | null;
  readonly problem: string;
}

/** The day an operator types in the browser's own date control. */
const ledgerDayShape = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The midnight of one typed day, as UTC milliseconds, or null when the calendar has no such day. */
function dayStart(day: string): number | null {
  const match = ledgerDayShape.exec(day);
  if (!match) return null;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(at)) return null;
  // A day the calendar does not have (30 February) rolls into the next month: that is not the day typed.
  return new Date(at).toISOString().slice(0, 10) === day ? at : null;
}

/** The day after one typed day: the upper bound of a half-open window is the next midnight. */
function dayAfter(day: string): string | null {
  const start = dayStart(day);
  return start === null ? null : new Date(start + 86_400_000).toISOString().slice(0, 10);
}

/**
 * The window the typed days name, as the two Bolivia instants the read takes. The server's window is
 * half-open -- the instant it starts at belongs to it and the one it ends at does not -- so the last day the
 * operator typed ends where the NEXT day starts; a `hasta` at its own midnight would leave the whole day out.
 * The days are Bolivia's, written as the fixed −04:00 the whole contract is placed on and never as a
 * device-local or UTC midnight.
 */
function rangeWindow(desde: string, hasta: string): { from: string; to: string } | null {
  const after = dayAfter(hasta);
  if (dayStart(desde) === null || dayStart(hasta) === null || after === null || desde > hasta) return null;
  return { from: `${desde}T00:00:00-04:00`, to: `${after}T00:00:00-04:00` };
}

/** The refusal of a window the operator has not finished typing, or of one that has no width. */
function rangeProblem(desde: string, hasta: string): string {
  if (desde === '' || hasta === '') return 'Elegí las dos fechas del rango.';
  return 'La fecha de inicio no puede ser posterior a la de fin.';
}

/**
 * The two facts of the moment that a row prints. The server publishes every instant in the Bolivia offset,
 * so the hour and the day are read off the published text itself: a second conversion could only move them.
 */
const timeOf = (at: string): string => at.slice(11, 16);
const dayOf = (at: string): string => `${at.slice(8, 10)}/${at.slice(5, 7)}`;

/**
 * Whether the window the answer states covers more than one Bolivia day. The row prints the day of the fact
 * only then: one day of window has already named itself in the list's head, and a range does not.
 */
function spansDays(answer: LedgerAnswer): boolean {
  const last = Date.parse(answer.window.to) - 1;
  if (!Number.isFinite(last)) return false;
  const endDay = new Date(last - ledgerOffsetMilliseconds).toISOString().slice(0, 10);
  return answer.window.from.slice(0, 10) !== endDay;
}

/** The state of a document in words, or the token itself when this screen does not know it yet. */
const stateName = (state: string): string => ledgerStateNames[state] ?? state;

/**
 * The signed effect of an entry, in the product's own money: `+ Bs 3.000,00` for money into the drawer and
 * `− Bs 25,50` for money out of it. Direction is carried by the sign and by the colour, and the amount is
 * never re-derived: the text the server signed is the text this screen formats (S8).
 */
function signedAmount(published: string) {
  const out = published.startsWith('-');
  const cents = moneyCents(out ? published.slice(1) : published);
  return <span className={out ? 'ledger-amount out' : 'ledger-amount in'}>
    {`${out ? '−' : '+'} ${formatMoney(cents)}`}
  </span>;
}

/**
 * The signed units of a stock entry: `+ 4 unidades` for a count that found more and `− 3 unidades` for one
 * that found less. A quantity is never formatted as money and never added to one (T7): it is a different
 * fact of a different column, and the unit is the one the server stated.
 */
function signedQuantity(published: string, counted: string) {
  const out = published.startsWith('-');
  const units = out ? published.slice(1) : published;
  const word = counted === ledgerUnitUnit ? (units === '1' ? 'unidad' : 'unidades') : counted;
  return <span className={out ? 'ledger-amount ledger-quantity out' : 'ledger-amount ledger-quantity in'}>
    {`${out ? '−' : '+'} ${units} ${word}`}
  </span>;
}

/**
 * The branches the selector can offer: every branch this answer names -- the one its filter resolved and the
 * ones its lines belong to -- in the directory's own names. A branch with no line in the window is not in the
 * answer at all, which is the limitation the screen states in words instead of hiding (see the note under
 * the bar): no second request is made for a directory the contract does not publish.
 */
function branchDirectory(answer: LedgerAnswer | null): readonly { id: number; name: string }[] {
  if (answer === null) return [];
  const names = new Map<number, string>();
  if (typeof answer.filter.branch === 'number' && answer.filter.branch_name !== null) {
    names.set(answer.filter.branch, answer.filter.branch_name);
  }
  for (const line of answer.lines) if (!names.has(line.branch.id)) names.set(line.branch.id, line.branch.name);
  return [...names].map(([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name, 'es') || left.id - right.id);
}

/** The document facts of one line: its code and its state, in that order and never an amount (S4). */
function documentFacts(line: LedgerLine): string {
  const parts: string[] = [];
  if (line.code !== null) parts.push(line.code);
  if (line.state !== null) parts.push(stateName(line.state));
  return parts.join(' · ');
}

/**
 * Where the detail of each document lives, in the screen that already serves it (S5). The list never
 * re-implements a document: it names the surface that owns it, and every family this contract publishes
 * has one.
 */
const documentNotes: Readonly<Record<string, string>> = {
  sale: 'La venta se abre en el historial de ventas de la sucursal que la emitió: este libro no la vuelve '
    + 'a escribir y acá se leen su código, su estado y el cliente que la pagó.',
  purchase: 'La compra se abre en la pantalla Compras de la sucursal que la registró: este libro no la '
    + 'vuelve a escribir.',
  transfer: 'La transferencia se abre en la pantalla Transferencias de las sucursales que la movieron: '
    + 'este libro no la vuelve a escribir y no publica su ciclo completo.',
  settlement: 'La rendición se abre en la pantalla de Rendición de cuentas: el acta es el documento que la '
    + 'sucursal firma, y este libro no la reescribe ni publica sus totales.',
};

/** The words of a document this screen does not know how to open yet: never an invented detail (S5). */
const unknownDocumentNote = 'Este libro no vuelve a escribir el documento: su detalle vive en la pantalla '
  + 'que ya lo sirve, y este renglón publica sólo su código y su estado.';

/** Where the detail of a cash movement lives: the branch's own drawer screen, which this list does not
 *  re-implement (S5). */
const cashNote = 'El detalle propio del cajón vive en la pantalla Caja de la sucursal, y el de una '
  + 'devolución en el historial de ventas que la registró: este libro no lo vuelve a escribir, y acá el '
  + 'movimiento se lee como lo publica el servidor.';

/** The purchase fund is its own book: its movements are read beside the purchases they paid for (S5). */
const fundNote = 'El libro del fondo de compras se lee en la pantalla de Compras y en la rendición que lo '
  + 'cierra: este libro no lo vuelve a escribir ni publica su saldo.';

/** Where the detail of any other entry lives, in the same words and without inventing one (S5). */
const entryNote = 'El detalle propio de este movimiento vive en la pantalla de la sucursal que lo registró: '
  + 'este libro no lo vuelve a escribir.';

/** The detail of one line, unfolded under it: what the server publishes today and nothing it does not. */
function LineDetail({ line }: { line: LedgerLine }) {
  const document = line.class === 'document';
  return <>
    <dl className="ledger-detail-facts">
      <div><dt>Qué</dt><dd>{ledgerKindNames[line.kind]}</dd></div>
      <div><dt>Sucursal</dt><dd>{line.branch.name}</dd></div>
      <div><dt>Firmado por</dt><dd>{line.author}</dd></div>
      <div><dt>Cuándo</dt><dd><TransferDate value={line.at} /></dd></div>
      <div>
        {/* A quantity entry moves stock and not money, so the label states which effect the line carries
            instead of calling every entry a drawer movement (T7). */}
        <dt>{document ? 'Documento' : line.quantity !== null ? 'Efecto en el stock' : 'Efecto en la caja'}</dt>
        <dd>{document ? documentFacts(line) : line.quantity !== null
          ? signedQuantity(line.quantity, line.unit ?? ledgerUnitUnit)
          : signedAmount(line.amount ?? '')}</dd>
      </div>
    </dl>
    <p className="ledger-detail-note">{document ? documentNotes[line.kind] ?? unknownDocumentNote
      : line.kind === 'cash' ? cashNote : line.kind === 'fund' ? fundNote : entryNote}</p>
  </>;
}

/**
 * One line of the list and, under it, its own detail. The row control states its moment, its concept, its
 * branch and author, its kind and its amount or its document code -- the six facts of S3 and nothing else --
 * and `aria-expanded` says whether its detail is unfolded (S3, S4).
 */
function LedgerRow({ line, withDay, expanded, onToggle }: {
  line: LedgerLine; withDay: boolean; expanded: boolean; onToggle: () => void;
}) {
  const detailID = `ledger-detail-${line.id}`;
  return <li className="ledger-item">
    <button type="button" className="ledger-row" aria-expanded={expanded} aria-controls={detailID}
      onClick={onToggle}>
      <span className="ledger-when">
        {withDay && <span className="ledger-day">{dayOf(line.at)}</span>}
        <time className="ledger-time" dateTime={line.at}>{timeOf(line.at)}</time>
      </span>
      <span className="ledger-what">
        <span className="ledger-concept">{line.concept}</span>
        <span className="ledger-meta">
          <span className="ledger-branch">{line.branch.name}</span>
          <span className="ledger-separator" aria-hidden="true"> · </span>
          <span className="ledger-author">{line.author}</span>
        </span>
      </span>
      <span className="ledger-kind">
        <span className={line.class === 'document' ? 'ledger-chip doc' : 'ledger-chip'}>
          {ledgerKindNames[line.kind]}
        </span>
      </span>
      {/* The two classes are told apart here: a document states its code and its state, an entry its signed
          amount, and neither states the other's fact (S4). */}
      <span className="ledger-figure">
        {line.class === 'document'
          ? <>
            <span className="ledger-code">{line.code ?? ''}</span>
            {line.state !== null && <span className="ledger-state">{stateName(line.state)}</span>}
          </>
          : line.quantity !== null
            ? signedQuantity(line.quantity, line.unit ?? ledgerUnitUnit)
            : signedAmount(line.amount ?? '')}
      </span>
    </button>
    {expanded && <div className="ledger-detail" id={detailID}><LineDetail line={line} /></div>}
  </li>;
}

/**
 * The administrator's ledger: one chronological list of what happens in every branch (S1, S3). The screen
 * renders the shell's `main` only -- the sidebar, the header and the identity belong to the shell -- and it
 * is a reading of its own: no control here writes anything, so the screen states «Solo lectura» once and
 * paints no primary action at all (S1).
 */
export default function Ledger({ fetcher = globalThis.fetch }: Props) {
  const api = useMemo(() => createLedgerAPI(fetcher), [fetcher]);
  const [selection, setSelection] = useState<Selection>(defaultSelection);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<LedgerState>({ phase: 'loading', answer: null, problem: '' });
  const [openId, setOpenId] = useState<string | null>(null);

  // The read the selection names, or null while the calendar window is still being typed: a read is only
  // ever asked for a window with width, and the builder refuses the rest before it becomes a request.
  const query = useMemo<LedgerQuery | null>(() => {
    if (selection.window !== 'range') {
      return { branch: selection.branch, kind: selection.kind, window: selection.window,
        page: selection.page, page_size: ledgerPageSize };
    }
    const range = rangeWindow(selection.desde, selection.hasta);
    return range === null ? null : { branch: selection.branch, kind: selection.kind, window: 'range',
      ...range, page: selection.page, page_size: ledgerPageSize };
  }, [selection]);
  const refused = selection.window === 'range' && query === null
    ? rangeProblem(selection.desde, selection.hasta) : '';

  // The read the selection names, described once per selection and generation: the query it asks for and the
  // generation that asked for it again. A repaint builds neither, so the effect below re-runs on a filter, on
  // a page, on a retry and on nothing else.
  const request = useMemo(() => ({ query, generation: revision }), [query, revision]);
  useEffect(() => {
    const read = request.query;
    if (read === null) {
      // Nothing is asked: the window is still being typed, so neither a read nor its state is announced --
      // the refusal of that window is the only thing the screen has to say until it has width.
      setState(previous => ({ phase: 'idle', answer: previous.answer, problem: '' }));
      return;
    }
    const controller = new AbortController();
    setState(previous => ({ phase: 'loading', answer: previous.answer, problem: '' }));
    // A new read answers for other lines: an open detail belongs to the list it was opened in.
    setOpenId(null);
    void (async () => {
      try {
        const answer = await api.read(ledgerPath(read), controller.signal);
        if (!controller.signal.aborted) setState({ phase: 'ready', answer, problem: '' });
      } catch (error) {
        if (controller.signal.aborted) return;
        const code = error instanceof LedgerAPIError ? error.code : 'invalid_response';
        if (code === 'aborted') return;
        // An answer this client cannot trust is refused whole: no rows, no count and no window label.
        setState({ phase: 'error', answer: null, problem: ledgerProblem(code) });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  /** A filter change reads immediately, and it reads the first page of the new filter (S6, S7). */
  function filter(patch: Partial<Selection>) {
    setSelection(previous => ({ ...previous, ...patch, page: 1 }));
  }
  function goToPage(page: number) { setSelection(previous => ({ ...previous, page })); }
  function reset() { setSelection(defaultSelection); setOpenId(null); }

  const answer = state.answer;
  const ready = state.phase === 'ready' && answer !== null;
  const branches = branchDirectory(answer);
  const withDay = answer !== null && spansDays(answer);
  const pages = Math.max(1, Math.ceil((answer?.total ?? 0) / (answer?.page_size ?? ledgerPageSize)));
  const branchLabel = selection.branch === 'all' ? 'todas las sucursales'
    : answer !== null && answer.filter.branch_name !== null ? answer.filter.branch_name
      : 'la sucursal elegida';
  const filtering = selection.branch !== 'all' || selection.kind !== 'all';
  const listTitle = answer === null ? '' : `${answer.window.label} · ${branchLabel}`;

  return <section className="ledger-workspace" aria-labelledby="ledger-title">
    <div className="ledger-topline">
      <div className="ledger-heading">
        <small className="ledger-breadcrumb">Almacén · solo lectura</small>
        <h1 id="ledger-title">Libro de todo</h1>
        <p className="ledger-lede">Todo lo que ocurre en cada sucursal, en una sola línea de tiempo: ventas,
          compras, transferencias, rendiciones, caja, ajustes e ingresos. Se lee y no se toca.</p>
      </div>
      {/* The screen states, once, that nothing here writes. */}
      <p className="ledger-readonly">Solo lectura</p>
    </div>

    <form className="ledger-filters" aria-label="Filtros del libro de todo"
      onSubmit={event => event.preventDefault()}>
      <div className="ledger-field">
        <label htmlFor="ledger-branch">Sucursal</label>
        <select id="ledger-branch" value={String(selection.branch)}
          onChange={event => filter({ branch: event.target.value === 'all'
            ? 'all' : Number(event.target.value) })}>
          <option value="all">Todas las sucursales</option>
          {branches.map(branch => <option key={branch.id} value={String(branch.id)}>{branch.name}</option>)}
        </select>
      </div>
      <div className="ledger-field">
        <label htmlFor="ledger-kind">Qué</label>
        <select id="ledger-kind" value={selection.kind}
          onChange={event => filter({ kind: event.target.value as LedgerKind | 'all' })}>
          {ledgerKindOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="ledger-field">
        <label htmlFor="ledger-when">Cuándo</label>
        <select id="ledger-when" value={selection.window}
          onChange={event => filter({ window: event.target.value as LedgerWindowToken })}>
          {ledgerWindowOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {selection.window === 'range' && <>
        <div className="ledger-field">
          <label htmlFor="ledger-from">Desde</label>
          <input id="ledger-from" type="date" value={selection.desde}
            onChange={event => filter({ desde: event.target.value })} />
        </div>
        <div className="ledger-field">
          <label htmlFor="ledger-hasta">Hasta</label>
          <input id="ledger-hasta" type="date" value={selection.hasta}
            onChange={event => filter({ hasta: event.target.value })} />
        </div>
      </>}
      <span className="ledger-spacer" />
      <button type="button" className="ledger-reset" onClick={reset}>Limpiar filtros</button>
    </form>

    {/* The limitation is stated where it is acted on, not hidden: the directory of the selector is the
        window being read, because the contract publishes the branches of an answer and no directory of its
        own. */}
    <p className="ledger-limit">El selector de sucursal ofrece las sucursales que aparecen en la ventana que
      estás leyendo: una sucursal sin renglones en ese período todavía no se puede elegir desde acá.</p>

    {/* The region the screen speaks through: what is being read, why nothing is, and what a window holds. */}
    <div className="ledger-status" aria-live="polite">
      {state.phase === 'loading' && <p role="status">Consultando el libro de todo…</p>}
      {state.phase === 'error' && <p className="ledger-problem" role="alert">{state.problem}
        <button type="button" onClick={() => setRevision(value => value + 1)}>Reintentar</button>
      </p>}
      {ready && answer.total === 0
        && <p className="ledger-empty">{filtering
          ? `Ningún movimiento coincide con estos filtros en ${answer.window.label}.`
          : `En ${answer.window.label} no hay movimientos en ninguna sucursal.`}
          <button type="button" className="ledger-reset" onClick={reset}>Limpiar filtros</button>
        </p>}
    </div>

    {refused !== '' && <p className="ledger-problem" role="alert">{refused}</p>}

    {ready && answer.total > 0 && <>
      <div className="ledger-list-head">
        <h2 id="ledger-list-title">{listTitle}</h2>
        {/* The count is the whole filtered set and never the length of the page (S6). */}
        <p className="ledger-list-count" aria-live="polite">
          {answer.total === 1 ? '1 movimiento' : `${answer.total} movimientos`}
        </p>
      </div>
      {answer.total > answer.lines.length
        && <p className="ledger-paged">Esta página muestra {answer.lines.length} de {answer.total}
          {' '}movimientos{pages > 1 ? ': usá Anterior y Siguiente para recorrer el resto.' : '.'}</p>}
      <ol className="ledger-list" aria-labelledby="ledger-list-title">
        {answer.lines.map(line => <LedgerRow key={line.id} line={line} withDay={withDay}
          expanded={openId === line.id}
          onToggle={() => setOpenId(openId === line.id ? null : line.id)} />)}
      </ol>
      {pages > 1 && <footer className="ledger-pager">
        <button type="button" aria-label="Página anterior" disabled={answer.page <= 1}
          onClick={() => goToPage(answer.page - 1)}>‹<span>Anterior</span></button>
        <span className="ledger-current-page" aria-current="page">{answer.page}</span>
        <button type="button" aria-label="Página siguiente" disabled={answer.page * answer.page_size >= answer.total}
          onClick={() => goToPage(answer.page + 1)}><span>Siguiente</span>›</button>
      </footer>}
    </>}

    {/* S8: the words say what the list does not publish, and where those numbers do live. */}
    <p className="ledger-note">
      <strong>Qué no dice este libro:</strong> ningún total, ningún saldo y ninguna comparación entre
      sucursales. Cada renglón es un hecho con su documento; los números que se firman siguen viviendo en la
      rendición, que es el documento que la sucursal firma. Una clase sin renglones no dice que en esa
      sucursal no pasó nada: dice que el libro todavía no la publica.
    </p>
  </section>;
}
