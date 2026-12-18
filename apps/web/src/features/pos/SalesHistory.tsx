import { useEffect, useMemo, useRef, useState } from 'react';
import TransferDate from '../../shared/TransferDate';
import Drawer from '../../shared/ui/Drawer';
import { customerLabel, paymentLabel, warrantyLabel, type SaleCustomer } from '../../domains/pointOfSaleModel';
import { formatMoney, moneyCents } from '../../shared/money';
import {
  SalesAPIError, createSalesAPI, saleDetailUnavailable, salesDefaultPageSize, salesErrorMessages,
  salesHistoryUnavailable, salesPageSizes, warrantyPath, type SaleDetail, type SaleDetailLine,
  type SalesPage, type SaleSummary, type SalesErrorCode, type SaleReturnKind, type SaleReturnLineInput,
  type SaleReturnStatus,
} from '../../domains/salesAPI';
import {
  canonicalReturnReason, chosenReturnLines, returnAmountCents, saleReturnAttempt,
  saleReturnEmptySelectionMessage, saleReturnFailureIsFinal, saleReturnKeyMessage, saleReturnLineLabel,
  saleReturnMaxReason, saleReturnOffer, saleReturnReasonMessage, saleReturnRefusal,
  saleReturnRowOffer, saleReturnRowPosition, saleReturnRowState, saleReturnSelectionMessage,
  saleReturnSessionMessage, wholeReturnCents,
  type SaleReturnAttempt, type SaleReturnOffer,
} from '../../domains/saleReturnModel';
import '../../shared/point-of-sale.css';

interface HistoryState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: SalesPage | null;
  readonly problem: string;
}
/** The document opened in the lateral drawer, or the reason it could not be read. */
interface OpenDocument {
  readonly id: number;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly detail: SaleDetail | null;
  readonly problem: string;
}

type PaymentFilter = '' | 'cash' | 'card' | 'transfer' | 'qr' | 'mixed';
const paymentFilters: readonly PaymentFilter[] = ['', 'cash', 'transfer', 'card', 'qr', 'mixed'];

/** The return modal: one sale, the document it unfolds and the reason it could not be read. */
interface ReturnModal {
  readonly sale: SaleSummary;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly detail: SaleDetail | null;
  readonly problem: string;
}

export interface SalesHistoryProps {
  branch?: string;
  /** The session token a return is stated with: the mutation guard of the collection requires it. */
  csrf?: string;
  fetcher?: typeof globalThis.fetch;
}

/**
 * How a sale's warranty stands, from its counts alone, without unfolding the document. A
 * sale with no unit at all was issued before the counter registered the series and the term
 * of each battery, so nothing was ever recorded for it: naming it "Sin garantía" would claim
 * an absent warranty nobody stated (S5, T12).
 *
 * A sale that came back whole is the third case and says its own reason: every unit it sold is
 * back in stock and its warranty was cancelled (S6, S12), so its warranted count reads zero even
 * though the sale was sold with a warranty. `returnedWhole` is the state the sale publishes (S15).
 */
export function warrantyPosition(sale: SaleSummary, returnedWhole: boolean): string {
  if (returnedWhole) return 'Devuelta entera: garantía anulada';
  if (sale.units_total === 0) return 'Sin series registradas';
  if (sale.units_with_warranty === 0) return 'Sin garantía';
  if (sale.units_with_warranty === sale.units_total) {
    return `${sale.units_total} con garantía`;
  }
  return `${sale.units_with_warranty} de ${sale.units_total} con garantía`;
}

/** The one sentence that names a document issued before per-unit series and warranty. */
const preVerticalNote = 'Venta emitida antes de que el punto de venta registrara la serie y la garantía de cada batería: este documento no tiene series registradas.';

/** The one word of a battery that already came back: its warranty went with it (S6, S12), so the row
 * states the return instead of a term that no longer covers the piece. */
const returnedUnitLabel = 'Devuelta: la garantía se anuló';

/** The identity of one battery inside its sale: the variant of its line and the ordinal the sale gave it. */
const unitKey = (variantID: number, ordinal: number): string => `${variantID}:${ordinal}`;

/**
 * The batteries of one document that already came back, by that identity, read from the `returns` block
 * the detail publishes and never counted here (S15). The unit that came back is the one whose ordinal is
 * gone from what is left, so its row stops stating a warranty as if it were alive.
 */
function returnedUnitKeys(detail: SaleDetail | null): ReadonlySet<string> {
  const units = detail?.returns?.units ?? [];
  return new Set(units.filter(unit => unit.returned)
    .map(unit => unitKey(unit.variant_id, unit.ordinal)));
}

/** One line's batteries: the serial of each piece, and its term or the return that ended it (S12). */
function SaleUnits({ line, returned }: {
  line: SaleDetailLine; returned: ReadonlySet<string>;
}) {
  return <ul className="sales-detail-units">{line.units.map((unit, index) =>
    <li key={unit.serial_number}>
      <span className="pos-doc">{unit.serial_number}</span>
      <small>{returned.has(unitKey(line.variant_id, index + 1))
        ? returnedUnitLabel : warrantyLabel(unit.warranty_months)}</small>
    </li>)}</ul>;
}

/** The client the warranty names: the address the seller wrote, then the two contacts. */
const customerLine = (customer: SaleCustomer): string =>
  [customer.address.trim(), customer.phone, customer.document].filter(part => part !== '').join(' · ');

export default function SalesHistory({ branch = 'esta sucursal', csrf = '',
  fetcher = globalThis.fetch }: SalesHistoryProps) {
  const api = useMemo(() => createSalesAPI(fetcher), [fetcher]);
  const [search, setSearch] = useState('');
  const [method, setMethod] = useState<PaymentFilter>('');
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(salesDefaultPageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<HistoryState>({ phase: 'loading', page: null, problem: salesHistoryUnavailable });
  const [open, setOpen] = useState<OpenDocument | null>(null);
  // What each sale already returned, learned from its own detail: the row reads as returned from
  // the server's answer and never from a quantity this screen counted (S15).
  const [returns, setReturns] = useState<Readonly<Record<number, SaleReturnStatus>>>({});
  const [returnModal, setReturnModal] = useState<ReturnModal | null>(null);
  const [returnKind, setReturnKind] = useState<SaleReturnKind>('cancelacion');
  const [returnQuantities, setReturnQuantities] = useState<Readonly<Record<number, string>>>({});
  const [returnReason, setReturnReason] = useState('');
  const [returnProblem, setReturnProblem] = useState('');
  const [returnBusy, setReturnBusy] = useState(false);
  const [issued, setIssued] = useState('');
  const attempt = useRef<SaleReturnAttempt | null>(null);
  const returnTrigger = useRef<HTMLButtonElement | null>(null);
  const returnPending = useRef(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  // The page of sales this screen reads: the query of the history and the generation that asked for it again.
  // A return replaces the answer, so the same query is asked under a new generation instead of being served
  // from the one before; the read is described once per query and generation -- never once per render -- so
  // the effect below re-runs when a read is really due and never on a repaint.
  const request = useMemo(() => ({
    query: { search, payment_method: method, page: pageNumber, page_size: pageSize }, generation: revision,
  }), [search, method, pageNumber, pageSize, revision]);
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setState(current => ({ phase: 'loading', page: current.page, problem: salesHistoryUnavailable }));
    void (async () => {
      try {
        const page = await api.history(request.query, controller.signal);
        if (!alive()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        const code: SalesErrorCode = failure instanceof SalesAPIError ? failure.code : 'invalid_response';
        const message = code === 'unauthenticated' ? salesErrorMessages.unauthenticated
          : code === 'forbidden' ? salesErrorMessages.forbidden : salesHistoryUnavailable;
        setState({ phase: 'error', page: null, problem: message });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  const sales = state.page?.sales ?? [];
  const total = state.page?.total_sales ?? 0;
  const firstRow = state.page && sales.length > 0 ? (state.page.page - 1) * state.page.page_size + 1 : 0;
  const lastRow = state.page && sales.length > 0 ? firstRow + sales.length - 1 : 0;

  async function unfold(id: number) {
    if (open?.id === id) { setOpen(null); return; }
    setOpen({ id, phase: 'loading', detail: null, problem: '' });
    try {
      const detail = await api.detail(id, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      setOpen(current => current?.id === id ? { id, phase: 'ready', detail, problem: '' } : current);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code: SalesErrorCode = failure instanceof SalesAPIError ? failure.code : 'invalid_response';
      const message = code === 'unauthenticated' ? salesErrorMessages.unauthenticated
        : code === 'forbidden' ? salesErrorMessages.forbidden : salesErrorMessages[code];
      setOpen(current => current?.id === id ? { id, phase: 'error', detail: null, problem: message } : current);
    }
  }

  // ---- the return of one sale (S13) -------------------------------------------
  /** Opens the modal of one row and reads its document: the offer is the server's answer (S5). */
  function openReturn(sale: SaleSummary, trigger: HTMLButtonElement) {
    if (returnModal !== null || returnBusy) return;
    returnTrigger.current = trigger;
    attempt.current = null;
    setReturnKind('cancelacion');
    setReturnQuantities({});
    setReturnReason('');
    setReturnProblem('');
    setIssued('');
    setReturnModal({ sale, phase: 'loading', detail: null, problem: '' });
    void readReturn(sale.id);
  }

  async function readReturn(id: number) {
    setReturnModal(current => current?.sale.id === id ? { ...current, phase: 'loading', problem: '' } : current);
    try {
      const detail = await api.detail(id, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const known = detail.returns;
      if (known !== null) {
        setReturns(all => ({ ...all, [id]: known }));
        // S1: a cancellation is the only return of its sale, so once a part came back the modal
        // states the rest and never a second total.
        setReturnKind(saleReturnOffer(known).kind === 'part-only' ? 'devolucion' : 'cancelacion');
      }
      setReturnModal(current => current?.sale.id === id
        ? { sale: current.sale, phase: 'ready', detail, problem: '' } : current);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code: SalesErrorCode = failure instanceof SalesAPIError ? failure.code : 'invalid_response';
      const message = code === 'unauthenticated' ? salesErrorMessages.unauthenticated
        : code === 'forbidden' ? salesErrorMessages.forbidden : saleDetailUnavailable;
      setReturnModal(current => current?.sale.id === id ? { ...current, phase: 'error', problem: message } : current);
    }
  }

  function closeReturn() {
    if (returnBusy) return;
    const trigger = returnTrigger.current;
    attempt.current = null;
    setReturnModal(null); setReturnReason(''); setReturnQuantities({}); setReturnProblem('');
    if (trigger?.isConnected) trigger.focus();
  }

  /** One attempt of one intent: the same intent replays the document, another mints its key (S16). */
  async function confirmReturn() {
    const modal = returnModal;
    const detail = modal?.detail ?? null;
    if (modal === null || detail === null || detail.returns === null || returnBusy ||
      returnPending.current) return;
    let reason: string;
    try { reason = canonicalReturnReason(returnReason); }
    catch { setReturnProblem(saleReturnReasonMessage); return; }
    // The lines and the money the counter saw on screen are the ones this attempt states (S14).
    const lines = chosen === null ? null : chosen.lines;
    if (lines === null) { setReturnProblem(saleReturnSelectionMessage); return; }
    if (returnKind === 'devolucion' && lines.length === 0) { setReturnProblem(saleReturnEmptySelectionMessage); return; }
    let current: SaleReturnAttempt;
    try {
      current = saleReturnAttempt(attempt.current, { sale_id: detail.id, kind: returnKind, reason, lines });
    } catch { setReturnProblem(saleReturnKeyMessage); return; }
    attempt.current = current;
    returnPending.current = true;
    setReturnBusy(true); setReturnProblem('');
    try {
      const document = await api.returnSale(detail.id, {
        kind: current.intent.kind, operation_key: current.operation_key, reason: current.intent.reason,
        ...(current.intent.kind === 'devolucion' ? { lines: current.intent.lines } : {}),
      }, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      attempt.current = null;
      // The sale now holds what its own answer and the persisted document say, and the row reads it
      // from the page itself: the history is read again, so the state of the row is the server's and
      // not a quantity this screen counted (S15).
      setReturns(all => {
        const next = { ...all };
        delete next[detail.id];
        return next;
      });
      setRevision(value => value + 1);
      setReturnModal(null); setReturnReason(''); setReturnQuantities({}); setReturnProblem('');
      setIssued(`Devolución registrada: documento #${document.id} · ${formatMoney(moneyCents(document.amount))}`
        + `${document.kind === 'cancelacion' ? ' · la venta quedó devuelta entera' : ''}.`);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code: SalesErrorCode = failure instanceof SalesAPIError ? failure.code : 'invalid_response';
      if (saleReturnFailureIsFinal(code)) attempt.current = null;
      const variant = failure instanceof SalesAPIError ? failure.variantId : null;
      const line = variant === null ? null : detail.lines.find(candidate => candidate.variant_id === variant) ?? null;
      setReturnProblem(saleReturnRefusal(code, {
        serial: failure instanceof SalesAPIError ? failure.serialNumber : null,
        label: line === null ? null : saleReturnLineLabel(line),
      }));
    } finally {
      returnPending.current = false;
      if (mounted.current) setReturnBusy(false);
    }
  }

  const modalDetail = returnModal !== null && returnModal.phase === 'ready' ? returnModal.detail : null;
  const modalStatus = modalDetail === null ? null : modalDetail.returns;
  const modalOffer: SaleReturnOffer = returnModal === null ? { kind: 'none', reason: '' } : saleReturnOffer(modalStatus);
  const modalReason = modalOffer.kind === 'none' ? modalOffer.reason : '';
  // The money on screen before anything is sent: the price of the sale of those quantities (S14).
  const chosen = ((): { readonly lines: readonly SaleReturnLineInput[]; readonly cents: bigint } | null => {
    if (modalDetail === null || modalStatus === null || modalOffer.kind === 'none') return null;
    try {
      if (returnKind === 'cancelacion') return { lines: [], cents: wholeReturnCents(modalDetail) };
      const lines = chosenReturnLines(modalStatus, returnQuantities);
      return { lines, cents: lines.length === 0 ? 0n : returnAmountCents(modalDetail, lines) };
    } catch { return null; }
  })();
  const modalLabels = new Map((modalDetail?.lines ?? []).map(line =>
    [line.variant_id, saleReturnLineLabel(line)] as const));
  // The token of the session is what signs the document: without it the modal never offers the act.
  const canState = csrf !== '';

  /** What the sale already returned, read from the page it came from (S15): the row and the drawer
   * read themselves as returned after a reload or a change of section, and stop offering what the
   * sale no longer holds. The month of the sale arrives in the same block, derived by the server (S5),
   * so neither decides the deadline with the clock of this machine. */
  function readRow(sale: SaleSummary) {
    const known = returns[sale.id] ?? null;
    const rowState = saleReturnRowState(sale.returns, known);
    const rowOffer = saleReturnRowOffer(rowState);
    const position = saleReturnRowPosition(rowState);
    // S5: a sale past its month states the reason instead of offering a return the door would
    // refuse. A sale that came back whole needs no sentence: the tag «Devuelta» already says it.
    const returnReason = rowOffer.kind === 'none' && rowState !== null && rowState.expired &&
      !rowState.fully_returned ? rowOffer.reason : null;
    // D2/S12: the warranty of a sale that came back whole died with its units, so the row does
    // not link to a document that answers 410. A partly returned sale keeps it: that PDF
    // prints only the units still sold.
    const returnedWhole = rowState !== null && rowState.fully_returned;
    return { rowOffer, position, returnReason, returnedWhole };
  }

  function closeDetail() {
    setOpen(null);
  }

  const openSale = open === null ? null : sales.find(sale => sale.id === open.id) ?? null;
  const openSequence = open?.detail?.branch_sequence ?? openSale?.branch_sequence ?? null;
  const openReading = openSale === null ? null : readRow(openSale);
  // What each battery of the open document already returned: the detail's own block, so the unit
  // that came back is read from the wire and not from a count of this screen (S15).
  const backUnits = returnedUnitKeys(open?.phase === 'ready' ? open.detail : null);

  return <section className="point-of-sale sales-history" aria-labelledby="sales-history-title">
    <header className="pos-heading">
      <small>SUCURSAL / PUNTO DE VENTA</small>
      <h1 id="sales-history-title">Historial de ventas</h1>
      <p>{`Todas las ventas de ${branch}, de la más nueva a la más vieja. Cada una conserva el precio, la serie y el plazo de cada batería que se cobraron ese día, y su garantía se descarga desde la misma fila.`}</p>
    </header>
    <section className="pos-panel" aria-labelledby="sales-history-list" aria-busy={state.phase === 'loading'}>
      <div className="pos-panel-head">
        <div>
          <h2 id="sales-history-list">Ventas emitidas</h2>
          <p className="pos-hint">{`${total} ${total === 1 ? 'venta' : 'ventas'} · el detalle se abre en un drawer lateral`}</p>
        </div>
        <span className="pos-tag">{state.phase === 'ready' ? `${sales.length} en esta página` : 'Sucursal'}</span>
      </div>
      <div className="pos-filters pos-history-filters">
        <label htmlFor="sales-search">Buscar venta
          <input id="sales-search" type="search" value={search} placeholder="Número de garantía o cliente"
            onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
        </label>
        <label htmlFor="sales-payment">Forma de pago
          <select id="sales-payment" value={method}
            onChange={event => { setPageNumber(1); setMethod(event.target.value as PaymentFilter); }}>
            {paymentFilters.map(value => <option key={value || 'all'} value={value}>{value === '' ? 'Todas' : paymentLabel(value)}</option>)}
          </select>
        </label>
      </div>
      {sales.length > 0 && <div className="pos-table-wrap">
        <table className="sales-table">
          <caption className="sr-only">Ventas de {branch}, de la más nueva a la más vieja</caption>
          <thead><tr>
            <th scope="col">Venta</th><th scope="col">Garantía</th><th scope="col">Fecha y hora</th>
            <th scope="col">Cliente</th><th scope="col">Forma de pago</th><th scope="col" className="num">Líneas</th>
            <th scope="col">Garantías</th><th scope="col" className="num">Total</th><th scope="col">Acciones</th>
          </tr></thead>
          <tbody>{sales.map(sale => {
            const unfolded = open?.id === sale.id;
            const { rowOffer, position, returnReason, returnedWhole } = readRow(sale);
            return <tr key={`row-${sale.id}`} className="sales-row" id={`sales-row-${sale.id}`} aria-expanded={unfolded}
              aria-controls="sales-detail-drawer">
              <td data-label="Venta" className="pos-doc">{`#${sale.branch_sequence}`}</td>
              <td data-label="Garantía" className="pos-doc">{sale.warranty_number}</td>
              <td data-label="Fecha y hora"><TransferDate value={sale.created_at} /></td>
              <td data-label="Cliente">{customerLabel(sale.customer_name)}</td>
              <td data-label="Forma de pago"><span className={`pos-tag ${sale.payment_method}`}>{paymentLabel(sale.payment_method)}</span></td>
              <td data-label="Líneas" className="num">{sale.lines}</td>
              <td data-label="Garantías">{warrantyPosition(sale, returnedWhole)}</td>
              <td data-label="Total" className="num">{formatMoney(moneyCents(sale.total))}</td>
              <td data-label="Acciones"><div className="sales-actions">
                {position !== null && <span className="pos-tag">{position}</span>}
                <button type="button" className="pos-quiet" aria-label={`Ver la venta ${sale.branch_sequence}`}
                  aria-haspopup="dialog" aria-expanded={unfolded} aria-controls="sales-detail-drawer"
                  onClick={event => { event.currentTarget.focus(); void unfold(sale.id); }}>Ver</button>
                {!returnedWhole && <a className="pos-quiet" href={warrantyPath(sale.id)} download
                  aria-label={`Descargar la garantía ${sale.warranty_number}`}>PDF</a>}
                {/* S5/S13: the button is offered only while the sale still takes a return; when its
                    month is over, the row states the reason without opening anything. */}
                {returnReason !== null && <small className="pos-hint">{returnReason}</small>}
                {rowOffer.kind !== 'none' && <button type="button" className="pos-quiet"
                  aria-label={`Devolver la venta ${sale.branch_sequence}`}
                  onClick={event => openReturn(sale, event.currentTarget)}>Devolver</button>}
              </div></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {state.phase === 'loading' && <p className="pos-message" role="status">Consultando el historial de ventas…</p>}
      {state.phase === 'error' && <p className="pos-message" role="alert">{state.problem}
        <button type="button" onClick={() => setRevision(value => value + 1)}>Reintentar historial</button>
      </p>}
      {state.phase === 'ready' && sales.length === 0 && <p className="pos-message">Sin ventas para esta consulta.</p>}
      {issued !== '' && <p className="pos-status" role="status">{issued}</p>}
      <nav className="pager" aria-label="Paginación del historial de ventas">
        <span className="range" aria-live="polite">{state.page
          ? <>Mostrando <strong>{firstRow}–{lastRow}</strong> de <strong>{total}</strong> ventas</>
          : 'Sin resultados cargados.'}</span>
        <div className="page-controls">
          <label htmlFor="sales-page-size">Ventas por página</label>
          <select id="sales-page-size" value={pageSize}
            onChange={event => {
              const next = Number(event.target.value);
              if (salesPageSizes.includes(next)) { setPageNumber(1); setPageSize(next); }
            }}>{salesPageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select>
          <button type="button" aria-label="Página anterior" disabled={pageNumber <= 1}
            onClick={() => setPageNumber(value => Math.max(1, value - 1))}>‹<span>Anterior</span></button>
          <span className="current-page" aria-current="page">{pageNumber}</span>
          <button type="button" aria-label="Página siguiente" disabled={state.page === null || pageNumber * pageSize >= total}
            onClick={() => setPageNumber(value => value + 1)}><span>Siguiente</span>›</button>
        </div>
      </nav>
      <p className="pos-hint">El historial es de la sucursal de la sesión: otra sucursal nunca ve estas ventas. El precio cobrado, la serie de cada batería y su plazo quedan congelados en el documento, así que cambiar un precio hoy no altera una venta de ayer.</p>
    </section>

    <Drawer open={open !== null && openSale !== null && openSequence !== null} onClose={closeDetail}
      panelId="sales-detail-drawer" className="sales-detail-drawer"
      title={openSequence === null ? 'Venta' : `Venta #${openSequence}`}
      subtitle={openSale === null ? undefined
        : <><span className="pos-doc">{openSale.warranty_number}</span> · <TransferDate value={openSale.created_at} /></>}
      closeLabel="Cerrar el detalle de la venta">
      {open !== null && openSale !== null && openSequence !== null &&
        <section className="sales-detail-inner" aria-label={`Venta ${openSequence}`}>
          {open.phase === 'loading' && <p className="pos-message" role="status">Consultando la venta…</p>}
          {open.phase === 'error' && <p className="pos-message" role="alert">{open.problem}</p>}
          {open.phase === 'ready' && open.detail && <>
            <header>
              <h3>{`Venta #${open.detail.branch_sequence} · Garantía ${open.detail.warranty_number}`}</h3>
              <p className="pos-hint"><TransferDate value={open.detail.created_at} />
                {` · ${customerLabel(open.detail.customer.name)}${customerLine(open.detail.customer) === '' ? '' : ` · ${customerLine(open.detail.customer)}`}`}
              </p>
            </header>
            {open.detail.lines.every(line => line.identity === undefined && line.units.length === 0) &&
              <p className="pos-hint" data-testid="pre-vertical-note">{preVerticalNote}</p>}
            <div className="pos-table-wrap">
              <table className="sales-detail-lines">
                <caption className="sr-only">Líneas de la venta {open.detail.branch_sequence}</caption>
                <thead><tr>
                  <th scope="col">Batería</th><th scope="col">Cantidad</th><th scope="col">Precio unitario</th>
                  <th scope="col">Unidades</th><th scope="col" className="num">Subtotal</th>
                </tr></thead>
                <tbody>{open.detail.lines.map(line => <tr key={line.variant_id}>
                  <td data-label="Batería">
                    {line.identity
                      ? <><strong>{line.identity.name}</strong><small>{line.identity.detail}</small></>
                      : <><strong>{`${line.brand} ${line.model}`}</strong>
                        <small>{`${line.capacity_ah} Ah · ${line.polarity}`}</small></>}
                  </td>
                  <td data-label="Cantidad">{`${line.quantity} × ${formatMoney(moneyCents(line.unit_price))}`}</td>
                  <td data-label="Precio unitario">{formatMoney(moneyCents(line.unit_price))}
                    <small>{`Mínimo al vender ${formatMoney(moneyCents(line.min_price))}`}</small></td>
                  <td data-label="Unidades">
                    {line.identity
                      ? <small>Sin serie: alcanza la cantidad</small>
                      : line.units.length === 0
                        ? <small>Sin series registradas</small>
                        : <SaleUnits line={line} returned={backUnits} />}
                  </td>
                  <td data-label="Subtotal" className="num">{formatMoney(moneyCents(line.subtotal))}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <div className="sales-detail-payments">
              <div>
                <h4>Formas de pago</h4>
                <ul>{open.detail.payments.map(payment => <li key={payment.method}>
                  <span>{paymentLabel(payment.method)}</span>
                  <span className="pos-num">{formatMoney(moneyCents(payment.amount))}</span>
                </li>)}</ul>
              </div>
              <div className="pos-row pos-grand"><span>Total</span>
                <span>{formatMoney(moneyCents(open.detail.total))}</span></div>
            </div>
            <div className="sales-detail-actions">
              {openReading !== null && openReading.rowOffer.kind !== 'none' && !openReading.returnedWhole &&
                <button type="button" className="pos-quiet" aria-label={`Devolver la venta ${openSequence}`}
                  onClick={event => {
                    const trigger = event.currentTarget;
                    setOpen(null);
                    openReturn(openSale, trigger);
                  }}>Devolver</button>}
              {openReading !== null && !openReading.returnedWhole &&
                <a className="pos-quiet" href={warrantyPath(openSale.id)} download
                  aria-label={`Descargar la garantía ${openSale.warranty_number}`}>PDF</a>}
              {openReading?.returnReason != null && <small className="pos-hint">{openReading.returnReason}</small>}
            </div>
          </>}
        </section>}
    </Drawer>

    {returnModal && <div className="transfer-decision-backdrop">
      <section className="transfer-decision-modal sales-return-modal" role="dialog" aria-modal="true"
        aria-labelledby="sales-return-title" aria-busy={returnBusy}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); closeReturn(); } }}>
        <header>
          <div>
            <h2 id="sales-return-title">{`Devolver la venta #${returnModal.sale.branch_sequence}`}</h2>
            <p>{`${returnModal.sale.warranty_number} · ${customerLabel(returnModal.sale.customer_name)}`}</p>
          </div>
          <button type="button" aria-label="Cerrar la devolución" disabled={returnBusy} onClick={closeReturn}>×</button>
        </header>
        <div className="transfer-decision-body">
          {returnModal.phase === 'loading' && <p className="pos-message" role="status">Consultando la venta…</p>}
          {returnModal.phase === 'error' && <p className="pos-message" role="alert">{returnModal.problem}
            <button type="button" onClick={() => void readReturn(returnModal.sale.id)}>Reintentar la venta</button>
          </p>}
          {returnModal.phase === 'ready' && modalDetail && <>
            {/* A sale whose returns block is absent or closed offers nothing, and says why (S5). */}
            {(modalStatus === null || modalOffer.kind === 'none') &&
              <p className="pos-message" role="status">{modalReason}</p>}
            {/* A session without its token signs nothing: the door refuses the mutation anyway. */}
            {!canState && <p className="pos-message" role="alert">{saleReturnSessionMessage}</p>}
            {canState && modalStatus !== null && modalOffer.kind !== 'none' && <>
              <fieldset className="sales-return-choice">
                <legend>Qué vuelve</legend>
                {modalOffer.kind === 'whole-or-part' && <label>
                  <input type="radio" name="sales-return-kind" checked={returnKind === 'cancelacion'}
                    onChange={() => { setReturnKind('cancelacion'); setReturnProblem(''); }} />
                  Devolución total (cancelación)
                </label>}
                <label>
                  <input type="radio" name="sales-return-kind" checked={returnKind === 'devolucion'}
                    onChange={() => { setReturnKind('devolucion'); setReturnProblem(''); }} />
                  Devolución parcial
                </label>
              </fieldset>
              {modalOffer.kind === 'part-only' &&
                <p className="pos-hint">Esta venta ya tiene una devolución parcial: se devuelve el resto de lo que quedó.</p>}
              {returnKind === 'cancelacion'
                ? <p className="pos-hint">Vuelve toda la venta: todo el stock y toda la plata, en efectivo del cajón.</p>
                : <div className="sales-return-lines">{modalStatus.lines.map(line => {
                  const label = modalLabels.get(line.variant_id) ?? `variante ${line.variant_id}`;
                  return <label className="sales-return-line" key={line.variant_id}
                    htmlFor={`sales-return-quantity-${line.variant_id}`}>
                    <span>
                      <strong>{label}</strong>
                      <small>{line.remaining === 0
                        ? 'Ya volvió entera'
                        : `${line.remaining} de ${line.sold} por devolver`}</small>
                    </span>
                    <input id={`sales-return-quantity-${line.variant_id}`} type="number" min={0}
                      max={line.remaining} inputMode="numeric" disabled={line.remaining === 0}
                      aria-label={`Unidades de ${label}`}
                      value={returnQuantities[line.variant_id] ?? ''}
                      onChange={event => {
                        setReturnQuantities(current => ({ ...current, [line.variant_id]: event.target.value }));
                        setReturnProblem('');
                      }} />
                  </label>;
                })}</div>}
              <dl className="sales-return-money">
                <div><dt>Plata que vuelve</dt><dd>{formatMoney(chosen?.cents ?? 0n)}</dd></div>
                <div><dt>Ya devuelto</dt><dd>{formatMoney(moneyCents(modalStatus.returned_amount))}</dd></div>
              </dl>
              <label className="sales-return-reason" htmlFor="sales-return-reason">Motivo de la devolución
                <textarea id="sales-return-reason" required maxLength={saleReturnMaxReason} value={returnReason}
                  onChange={event => { setReturnReason(event.target.value); setReturnProblem(''); }} />
              </label>
              <p className="pos-hint">{`Obligatorio: entre 1 y ${saleReturnMaxReason} caracteres. ${Array.from(returnReason).length}/${saleReturnMaxReason}`}</p>
            </>}
          </>}
          {returnBusy && <p className="pos-message" role="status">Registrando la devolución…</p>}
          {returnProblem !== '' && <p className="pos-message" role="alert">{returnProblem}</p>}
        </div>
        <footer>
          <button type="button" disabled={returnBusy} onClick={closeReturn}>Cancelar</button>
          {returnModal.phase === 'ready' && canState && modalOffer.kind !== 'none' &&
            <button type="button" className="primary" disabled={returnBusy} onClick={() => void confirmReturn()}>
              {returnKind === 'cancelacion' ? 'Devolver la venta entera' : 'Devolver las unidades elegidas'}
            </button>}
        </footer>
      </section>
    </div>}
  </section>;
}
