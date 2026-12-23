import { Component, Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import TransferDate from '../../shared/TransferDate';
import ConfirmModal from '../../shared/ui/ConfirmModal';
import Drawer from '../../shared/ui/Drawer';
import {
  addToCart, cartCount, cartTotal, changeQuantity, counterPaymentMethods, customerLabel, customerProblem,
  emptyCustomer, emptyPayments,
  fillRemaining, issuesWarranty,
  lineBattery, lineIdentity, lineKind,
  maxCustomerAddress, maxSerialLength, maxWarrantyMonths, minWarrantyMonths, moneySumMessage,
  paymentAmount, paymentBreakdown, paymentsWire, posEmptyCartMessage, posNoCustomerMessage, posNotSellableReason, posQuantityMessage,
  posWarrantyMessage, prepareSale, removeFromCart, serialSoldProblem, setPayment, setQuantity, setUnitPrice,
  setUnitSerial,
  setUnitWarranty, setWarranty, settlement, unitsProblem, variantLabel, warrantyCustomerRefusal,
  warrantyLabel,
  type CartEdit, type CartLine, type CounterPaymentMethod, type PaymentSplit, type SaleCustomer, type SellablePage,
  type SellableVariant, type WarrantyCustomerField,
} from '../../domains/pointOfSaleModel';
import { formatMoney, moneyCents, typedMoney } from '../../shared/money';
import {
  SalesAPIError, createSalesAPI, salesDefaultPageSize, salesErrorMessages, salesPageSizes, sellableUnavailable,
  warrantyPath, type SaleDocument, type SalesErrorCode,
} from '../../domains/salesAPI';
import '../../shared/point-of-sale.css';

/** The one message the reader sees when the counter itself fails. */
export const pointOfSaleFailureMessage =
  'La sección del punto de venta dejó de responder. El resto de la aplicación sigue funcionando.';
export const salesHistoryFailureMessage =
  'La sección del historial de ventas dejó de responder. El resto de la aplicación sigue funcionando.';

interface BoundaryProps { readonly children: ReactNode; readonly message?: string }
interface BoundaryState { readonly failed: boolean; readonly attempt: number }

/**
 * Contains a failing counter or history section: the shell keeps working and the
 * reader can retry. The retry remounts the section under a new key, so the new attempt
 * starts from a fresh read instead of the state that just threw.
 */
export class SalesSectionBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): { readonly failed: true } {
    return { failed: true };
  }

  private retry = () => {
    this.setState(current => ({ failed: false, attempt: current.attempt + 1 }));
  };

  render() {
    if (this.state.failed) {
      return <section className="point-of-sale" role="alert">
        <section className="pos-panel">
          <p className="pos-message">{this.props.message ?? pointOfSaleFailureMessage}</p>
          <button type="button" onClick={this.retry}>Reintentar sección</button>
        </section>
      </section>;
    }
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

interface CatalogueState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: SellablePage | null;
  readonly problem: string;
}
/** What the seller has typed in one line, before it is admitted into the cart. */
interface LineDraft { readonly quantity: string; readonly price: string; readonly bulk: string }
/** One amount field per method the counter offers: cash, transfer and cheque. */
interface PaymentDrafts { readonly cash: string; readonly transfer: string; readonly cheque: string }

const noPayments: PaymentDrafts = { cash: '', transfer: '', cheque: '' };
/** The label of each offered method, so the counter names it the way the document does. */
const paymentFields: Readonly<Record<CounterPaymentMethod, string>> = {
  cash: 'Efectivo', transfer: 'Transferencia', cheque: 'Cheque',
};
const blockedReason = (variantID: number) => `pos-blocked-${variantID}`;
/** A zero field shows nothing instead of `0,00`, so the seller sees it as unpaid. */
const entryOf = (cents: bigint): string => cents === 0n ? '' : typedMoney(cents);
const draftOf = (line: CartLine): LineDraft => ({
  quantity: String(line.quantity), price: typedMoney(line.unit_price_cents), bulk: '',
});
/** One months field per battery: empty is the explicit absence of warranty, never a zero. */
const unitKey = (variantID: number, index: number) => `${variantID}:${index}`;
const termText = (months: number | null): string => months === null ? '' : String(months);
const unitCountText = (count: number): string => `${count} ${count === 1 ? 'unidad' : 'unidades'}`;
/** The term the whole line promises: one value when every unit matches, or the mixed case. */
function warrantySummary(line: CartLine): string {
  if (line.units.length === 0) return 'Sin garantía';
  const first = line.units[0].warranty_months;
  return line.units.every(unit => unit.warranty_months === first)
    ? warrantyLabel(first) : 'Garantías variadas';
}
/** How many of the physical batteries already carry the serial the seller read. */
function serialsSummary(line: CartLine): string {
  const written = line.units.filter(unit => unit.serial_number.trim() !== '').length;
  return `${written} de ${line.units.length} con serie`;
}
/** The series control names its state: complete, partial or empty, never a vague count alone. */
function serialState(line: CartLine): { readonly tag: string; readonly tone: 'ok' | 'warn' } {
  const total = line.units.length;
  const written = line.units.filter(unit => unit.serial_number.trim() !== '').length;
  if (total > 0 && written === total) return { tag: 'Con serie', tone: 'ok' };
  if (written === 0) return { tag: 'Falta serie', tone: 'warn' };
  const missing = total - written;
  return { tag: `Falta ${missing} ${missing === 1 ? 'serie' : 'series'}`, tone: 'warn' };
}
/** A months field that still holds something the contract does not accept. */
function draftTermInvalid(typed: string | undefined): boolean {
  if (typed === undefined) return false;
  const text = typed.trim();
  if (text === '') return false;
  if (!/^\d+$/.test(text)) return true;
  const months = Number(text);
  return months < minWarrantyMonths || months > maxWarrantyMonths;
}
const lineRefusals: Record<string, string> = {
  variant_not_sellable: 'no es vendible: no tiene precio en esta sucursal.',
  below_minimum: 'cobra menos que el precio mínimo de esta sucursal.',
  insufficient_stock: 'no tiene stock suficiente en esta sucursal.',
};

export interface PointOfSaleProps {
  /** The session fence: the parent remounts the section per session, so a rotated
   * CSRF token can never publish a sale into a newer branch session. */
  csrf: string;
  branch?: string;
  brands?: readonly string[];
  fetcher?: typeof globalThis.fetch;
}

export default function PointOfSale({ csrf, branch = 'esta sucursal', brands = [], fetcher = globalThis.fetch }: PointOfSaleProps) {
  const api = useMemo(() => createSalesAPI(fetcher), [fetcher]);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'battery' | 'other'>('battery');
  const [brand, setBrand] = useState('');
  const [capacity, setCapacity] = useState('');
  const [polarity, setPolarity] = useState<'' | 'L' | 'R'>('');
  // T8/S2: at narrow widths the secondary catalogue filters fold behind a disclosure; the
  // desktop layout keeps them visible through the stylesheet.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(salesDefaultPageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<CatalogueState>({ phase: 'loading', page: null, problem: sellableUnavailable });
  const [cart, setCart] = useState<readonly CartLine[]>([]);
  const [split, setSplit] = useState<PaymentSplit>(emptyPayments);
  const [customer, setCustomer] = useState<SaleCustomer>(emptyCustomer);
  const [drafts, setDrafts] = useState<Readonly<Record<number, LineDraft>>>({});
  const [termDrafts, setTermDrafts] = useState<Readonly<Record<string, string>>>({});
  const [editing, setEditing] = useState<number | null>(null);
  const [payDrafts, setPayDrafts] = useState<PaymentDrafts>(noPayments);
  const [problem, setProblem] = useState('');
  const [issued, setIssued] = useState<SaleDocument | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  // `/` jumps to the catalogue search unless the reader is already typing in a field.
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return;
      }
      event.preventDefault();
      searchInput.current?.focus();
    }
    document.addEventListener('keydown', focusSearch);
    return () => document.removeEventListener('keydown', focusSearch);
  }, []);

  // The page this till reads: the query of the sellable catalogue and the generation that asked for it again.
  // A sale replaces the answer, so the same query is asked under a new generation instead of being served from
  // the one before; the read is described once per query and generation -- never once per render -- so the
  // effect below re-runs when a read is really due and never on a repaint.
  const request = useMemo(() => ({
    query: { search, brand, capacity, polarity, kind, page: pageNumber, page_size: pageSize },
    generation: revision,
  }), [search, brand, capacity, polarity, kind, pageNumber, pageSize, revision]);
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setState(current => ({ phase: 'loading', page: current.page, problem: sellableUnavailable }));
    void (async () => {
      try {
        const page = await api.sellable(request.query, controller.signal);
        if (!alive()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        const code: SalesErrorCode = failure instanceof SalesAPIError ? failure.code : 'invalid_response';
        const message = code === 'unauthenticated' ? salesErrorMessages.unauthenticated
          : code === 'forbidden' ? salesErrorMessages.forbidden : sellableUnavailable;
        setState({ phase: 'error', page: null, problem: message });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  const items = state.page?.items ?? [];
  const total = state.page?.total_variants ?? 0;
  const firstRow = state.page && items.length > 0 ? (state.page.page - 1) * state.page.page_size + 1 : 0;
  const lastRow = state.page && items.length > 0 ? firstRow + items.length - 1 : 0;
  const capacities = useMemo(() => {
    if (kind === 'other') return [];
    const present = [...new Set(items.flatMap(item => item.capacity_ah === undefined ? [] : [item.capacity_ah]))];
    if (capacity !== '' && !present.includes(capacity)) present.push(capacity);
    return present.sort((left, right) => Number(left) - Number(right));
  }, [items, capacity, kind]);
  const saleTotal = cartTotal(cart);
  const paidMethods = paymentsWire(split);
  const unitsInSale = cartCount(cart);
  const editingLine = editing === null ? null : cart.find(line => line.variant_id === editing) ?? null;
  const editingProduct = editingLine !== null && lineKind(editingLine) === 'other';
  const open = settlement(saleTotal, split);
  // S9: the client belongs to the warranty. Only a cart carrying a battery demands one, and the
  // screen states the exact datum the cashier still has to type instead of blocking silently.
  const warrantySale = issuesWarranty(cart);
  const customerIssue = customerProblem(cart, customer);
  const closable = open.status === 'exact';
  // Every battery needs its serial and a valid term before the sale can be charged (S2, S3).
  const unitsIssue = unitsProblem(cart);
  // A months field the seller is still typing blocks the charge too: the counter never
  // charges a term the seller sees one way and the document records another.
  const termIssue = cart.some(line => line.units.some((_, index) =>
    draftTermInvalid(termDrafts[unitKey(line.variant_id, index)]))) ? posWarrantyMessage : null;
  const canCharge = !busy && cart.length > 0 && closable && customerIssue === null
    && unitsIssue === null && termIssue === null;
  // The sum already states what is missing, so the hint only covers what it cannot say.
  const hint = busy ? 'Emitiendo la venta…'
    : cart.length === 0 ? posEmptyCartMessage
    : closable && customerIssue !== null ? customerIssue
    : unitsIssue !== null ? unitsIssue
    : termIssue ?? '';

  function draftFor(line: CartLine): LineDraft {
    return drafts[line.variant_id] ?? draftOf(line);
  }
  function patchDraft(line: CartLine, patch: Partial<LineDraft>) {
    setDrafts(current => ({ ...current, [line.variant_id]: { ...(current[line.variant_id] ?? draftOf(line)), ...patch } }));
  }
  /** The months field of one battery: what the seller typed, or what the unit carries. */
  function termFor(line: CartLine, index: number): string {
    return termDrafts[unitKey(line.variant_id, index)] ?? termText(line.units[index].warranty_months);
  }
  /** Forgets the months the seller typed for the units of one line, from `index` on. */
  function dropTerms(variantID: number, from = 0) {
    setTermDrafts(current => {
      const next = { ...current };
      for (const key of Object.keys(next)) {
        if (Number(key.split(':')[0]) === variantID && Number(key.split(':')[1]) >= from) delete next[key];
      }
      return next;
    });
  }
  function commit(edit: CartEdit): boolean {
    if (!edit.ok) { setProblem(edit.message); return false; }
    setProblem(''); setCart(edit.cart);
    return true;
  }
  function openUnits(variantID: number) {
    if (busy) return;
    setEditing(variantID);
  }
  function closeUnits() {
    if (busy) return;
    setEditing(null);
  }
  function chooseKind(next: 'battery' | 'other') {
    setPageNumber(1); setKind(next);
    // The brand, the capacity and the polarity are the battery's: a product
    // listing starts without them instead of carrying a stale filter.
    if (next === 'other') { setBrand(''); setCapacity(''); setPolarity(''); }
  }

  function add(variant: SellableVariant) {
    if (busy) return;
    setProblem('');
    const added = addToCart(cart, variant);
    if (!added.ok) { setProblem(added.message); return; }
    const line = added.cart.find(entry => entry.variant_id === variant.variant_id);
    if (line) patchDraft(line, draftOf(line));
    setCart(added.cart);
  }
  function remove(variantID: number) {
    if (busy) return;
    setProblem('');
    if (editing === variantID) setEditing(null);
    setCart(removeFromCart(cart, variantID));
    dropTerms(variantID);
    setDrafts(current => { const next = { ...current }; delete next[variantID]; return next; });
  }
  function step(line: CartLine, delta: number) {
    if (busy) return;
    const edit = changeQuantity(cart, line.variant_id, delta);
    if (!edit.ok) { setProblem(edit.message); return; }
    const next = edit.cart.find(entry => entry.variant_id === line.variant_id);
    commit(edit);
    if (next === undefined) return;
    patchDraft(next, { quantity: String(next.quantity) });
    // A unit the seller just removed no longer keeps the months written for it.
    dropTerms(line.variant_id, next.quantity);
  }
  function typeQuantity(line: CartLine, value: string) {
    patchDraft(line, { quantity: value });
    if (!/^\d+$/.test(value)) { setProblem(posQuantityMessage); return; }
    const edit = setQuantity(cart, line.variant_id, Number(value));
    if (!edit.ok) { setProblem(edit.message); return; }
    // A unit the seller just removed no longer keeps the months written for it.
    dropTerms(line.variant_id, Number(value));
    commit(edit);
  }
  function typeSerial(line: CartLine, index: number, value: string) {
    commit(setUnitSerial(cart, line.variant_id, index, value));
  }
  /** A cleared months field is the seller saying this battery carries no warranty (S3). */
  function typeTerm(line: CartLine, index: number, value: string) {
    setTermDrafts(current => ({ ...current, [unitKey(line.variant_id, index)]: value }));
    const typed = value.trim();
    if (typed === '') { commit(setUnitWarranty(cart, line.variant_id, index, null)); return; }
    if (!/^\d+$/.test(typed)) { setProblem(posWarrantyMessage); return; }
    commit(setUnitWarranty(cart, line.variant_id, index, Number(typed)));
  }
  /** D5: one action sets the same term, or its absence, on every unit of the line. */
  function applyTerm(line: CartLine, months: number | null) {
    const edit = setWarranty(cart, line.variant_id, months);
    if (!commit(edit)) return;
    dropTerms(line.variant_id);
    patchDraft(line, { bulk: '' });
  }
  function applyTypedTerm(line: CartLine) {
    const typed = draftFor(line).bulk.trim();
    if (typed === '') { setProblem(posWarrantyMessage); return; }
    applyTerm(line, Number(typed));
  }
  function typePrice(line: CartLine, value: string) {
    patchDraft(line, { price: value });
    commit(setUnitPrice(cart, line.variant_id, value));
  }
  function typePayment(method: CounterPaymentMethod, value: string) {
    setPayDrafts(current => ({ ...current, [method]: value }));
    const edit = setPayment(split, method, value);
    if (!edit.ok) { setProblem(edit.message); return; }
    setProblem(''); setSplit(edit.split);
  }
  function rest() {
    const filled = fillRemaining(split, saleTotal);
    if (filled === null) return;
    setProblem('');
    setSplit(filled);
    setPayDrafts({ cash: entryOf(paymentAmount(filled, 'cash')),
      transfer: entryOf(paymentAmount(filled, 'transfer')), cheque: entryOf(paymentAmount(filled, 'cheque')) });
  }

  function openConfirmation() {
    if (busy || !canCharge) return;
    const prepared = prepareSale(cart, split, customer);
    if (!prepared.ok) { setProblem(prepared.message); return; }
    setProblem('');
    setConfirming(true);
  }

  async function confirmCharge() {
    if (busy || pending.current) return;
    setConfirming(false);
    await charge();
  }

  async function charge() {
    if (busy || pending.current) return;
    const prepared = prepareSale(cart, split, customer);
    if (!prepared.ok) { setProblem(prepared.message); return; }
    pending.current = true; setBusy(true); setProblem('');
    try {
      const sale = await api.create(prepared.input, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      setIssued(sale);
      setEditing(null);
      setCart([]); setDrafts({}); setTermDrafts({}); setSplit(emptyPayments); setPayDrafts(noPayments);
      setCustomer(emptyCustomer);
      // The catalogue is re-read because the branch stock just changed.
      setRevision(value => value + 1);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code: SalesErrorCode = failure instanceof SalesAPIError ? failure.code : 'invalid_response';
      const mismatch = failure instanceof SalesAPIError ? failure.mismatch : null;
      const variantID = failure instanceof SalesAPIError ? failure.variantId : null;
      const serial = failure instanceof SalesAPIError ? failure.serialNumber : null;
      const customerFields: readonly WarrantyCustomerField[] =
        failure instanceof SalesAPIError ? failure.customerFields : [];
      if (code === 'payments_mismatch' && mismatch !== null) {
        setProblem(mismatch.side === 'missing'
          ? `Faltan ${formatMoney(moneyCents(mismatch.amount))} para cubrir el total.`
          : `Sobran ${formatMoney(moneyCents(mismatch.amount))}: la suma no puede superar el total.`);
        return;
      }
      if (code === 'serial_already_sold' && serial !== null) {
        setProblem(serialSoldProblem(cart, serial));
        return;
      }
      // The client the warranty prints is the server's own refusal: the screen repeats the data
      // it named, so the cashier types exactly that and nothing is guessed.
      if (code === 'warranty_customer_incomplete') {
        setProblem(warrantyCustomerRefusal(customerFields));
        return;
      }
      const named = variantID === null ? null : cart.find(line => line.variant_id === variantID) ?? null;
      if (named !== null && lineRefusals[code] !== undefined) {
        setProblem(`${variantLabel(named)}: ${lineRefusals[code]} No se registró nada.`);
        return;
      }
      setProblem(salesErrorMessages[code]);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="point-of-sale" aria-labelledby="point-of-sale-title">
    <header className="pos-heading">
      <div className="pos-heading-text">
        <small>SUCURSAL / PUNTO DE VENTA</small>
        <h1 id="point-of-sale-title">Nueva venta</h1>
        <p>{kind === 'other'
          ? `Sólo los productos con precio cargado en ${branch} se pueden vender. Se cobran por cantidad y no llevan serie ni plazo de garantía. El precio mínimo es un piso: por debajo de él la venta se rechaza.`
          : `Sólo las baterías con precio cargado en ${branch} se pueden vender. Cada batería lleva el número de serie que leés en el momento y su plazo de garantía, o su ausencia. El precio mínimo es un piso: por debajo de él la venta se rechaza.`}</p>
      </div>
      {issued !== null && <section className="pos-issued" aria-labelledby="pos-issued-title">
        <div className="pos-issued-summary">
          <h3 id="pos-issued-title">Venta emitida</h3>
          <p className="pos-issued-number">{`Venta #${issued.branch_sequence} · Garantía ${issued.warranty_number}`}</p>
          <small><TransferDate value={issued.created_at} />
            {` · ${issued.lines.length} ${issued.lines.length === 1 ? 'línea' : 'líneas'} · ${formatMoney(moneyCents(issued.total))}`}
          </small>
          <p className="pos-issued-pay">{paymentBreakdown(issued.payments)}</p>
        </div>
        <div className="pos-issued-actions">
          <a className="primary pos-pdf" href={warrantyPath(issued.id)} download>Descargar PDF</a>
          <button type="button" className="quiet" onClick={() => setIssued(null)}>Nueva venta</button>
        </div>
      </section>}
    </header>
    <section className="pos-search-band" aria-label="Buscar en el catálogo vendible">
      <div className="pos-band-top">
        <div className="pos-search-field">
          <label htmlFor="pos-search">{kind === 'other' ? 'Buscar producto' : 'Buscar batería'}</label>
          <span className="pos-search-wrap">
            <span className="pos-search-icon" aria-hidden="true">⌕</span>
            <input ref={searchInput} id="pos-search" type="search" value={search}
              placeholder={kind === 'other' ? 'Nombre o detalle' : 'Marca o modelo'} disabled={busy}
              onChange={event => { setPageNumber(1); setSearch(event.target.value); }}
              onKeyDown={event => {
                if (event.key !== 'Enter') return;
                const first = items.find(entry => entry.sellable);
                if (first === undefined) return;
                event.preventDefault();
                add(first);
              }} />
          </span>
        </div>
        <p className="pos-band-kbd"><kbd>/</kbd> enfoca <kbd>↵</kbd> agrega la primera coincidencia</p>
      </div>
      <div className="pos-band-filters">
        <fieldset className="pos-kind-toggle">
          <legend>Tipo de producto</legend>
          <div className="pos-toggle">
            <button type="button" aria-pressed={kind === 'battery'} disabled={busy}
              onClick={() => chooseKind('battery')}>Batería</button>
            <button type="button" aria-pressed={kind === 'other'} disabled={busy}
              onClick={() => chooseKind('other')}>Otro producto</button>
          </div>
        </fieldset>
        {kind !== 'other' && <>
          <button type="button" className="pos-filter-toggle" aria-expanded={filtersOpen}
            aria-controls="pos-secondary-filters" disabled={busy}
            onClick={() => setFiltersOpen(value => !value)}>Filtros (3)</button>
          <div id="pos-secondary-filters" className="pos-secondary-filters"
            data-open={filtersOpen ? 'true' : 'false'}>
            <label htmlFor="pos-brand">Marca
              <select id="pos-brand" value={brand} disabled={busy}
                onChange={event => { setPageNumber(1); setBrand(event.target.value); }}>
                <option value="">Todas</option>
                {brands.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label htmlFor="pos-capacity">Capacidad
              <select id="pos-capacity" value={capacity} disabled={busy}
                onChange={event => { setPageNumber(1); setCapacity(event.target.value); }}>
                <option value="">Todas</option>
                {capacities.map(value => <option key={value} value={value}>{value} Ah</option>)}
              </select>
            </label>
            <label htmlFor="pos-polarity">Polaridad
              <select id="pos-polarity" value={polarity} disabled={busy}
                onChange={event => { setPageNumber(1); setPolarity(event.target.value as '' | 'L' | 'R'); }}>
                <option value="">Todas</option>
                <option value="L">Izquierda [L]</option>
                <option value="R">Derecha [R]</option>
              </select>
            </label>
          </div>
        </>}
        <span className="pos-tag">{`${pageSize} por página · búsqueda en el servidor`}</span>
      </div>
    </section>
    <div className="pos-layout">
      <section className="pos-panel pos-catalogue" aria-labelledby="pos-catalogue-title" aria-busy={state.phase === 'loading'}>
        <div className="pos-panel-head">
          <div>
            <h2 id="pos-catalogue-title">{kind === 'other' ? 'Productos' : 'Baterías'}</h2>
            <p className="pos-hint">{`${total} ${total === 1 ? 'variante' : 'variantes'} · las que no tienen precio quedan bloqueadas`}</p>
          </div>
          <span className="pos-tag">{state.phase === 'ready' ? `${items.length} en esta página` : 'Sucursal'}</span>
        </div>
        {items.length > 0 && <ul className="pos-result-list"
          aria-label={kind === 'other' ? 'Productos que coinciden con la búsqueda' : 'Baterías que coinciden con la búsqueda'}>{items.map(item => {
          const reasonID = blockedReason(item.variant_id);
          const identity = item.identity;
          const battery = identity?.battery ?? null;
          const product = identity?.kind === 'other';
          return <li className="pos-result-item" key={item.variant_id} data-variant-id={item.variant_id}>
            <article className={'pos-result-row' + (item.sellable ? '' : ' blocked')}>
              <div className="pos-result-main">
                <h3>{product && identity ? identity.name : `${battery?.brand ?? item.brand} ${battery?.model ?? item.model}`}</h3>
                {product && identity
                  ? <p className="pos-detail">{identity.detail}</p>
                  : <div className="pos-meta">
                    <span className="pos-tag">{`${battery?.capacity_ah ?? item.capacity_ah} Ah`}</span>
                    <span className="pos-tag">{battery?.polarity ?? item.polarity}</span>
                  </div>}
                {!item.sellable && <p className="pos-row-blocked" id={reasonID}>{posNotSellableReason}</p>}
                {!item.sellable && <small className="pos-row-blocked-label">No vendible</small>}
              </div>
              <span className="pos-stock">{`${item.available.toString()} disp.`}</span>
              <span className="pos-price">{item.sellable && item.suggested_price !== null
                ? formatMoney(moneyCents(item.suggested_price)) : 'Bs —'}</span>
              <button type="button" className="pos-add" disabled={!item.sellable || busy}
                aria-describedby={item.sellable ? undefined : reasonID}
                onClick={() => add(item)}>Agregar a la venta</button>
            </article>
          </li>;
        })}</ul>}
        {state.phase === 'loading' && <p className="pos-message" role="status">Consultando el catálogo vendible…</p>}
        {state.phase === 'error' && <p className="pos-message" role="alert">{state.problem}
          <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar catálogo vendible</button>
        </p>}
        {state.phase === 'ready' && items.length === 0 &&
          <p className="pos-message">{kind === 'other' ? 'Sin productos para esta consulta.' : 'Sin baterías para esta consulta.'}</p>}
        <nav className="pager" aria-label="Paginación del catálogo vendible">
          <span className="range" aria-live="polite">{state.page
            ? <>Mostrando <strong>{firstRow}–{lastRow}</strong> de <strong>{total}</strong> variantes</>
            : 'Sin resultados cargados.'}</span>
          <div className="page-controls">
            <label htmlFor="pos-page-size">{kind === 'other' ? 'Productos por página' : 'Baterías por página'}</label>
            <select id="pos-page-size" value={pageSize} disabled={busy}
              onChange={event => {
                const next = Number(event.target.value);
                if (salesPageSizes.includes(next)) { setPageNumber(1); setPageSize(next); }
              }}>{salesPageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select>
            <button type="button" disabled={busy || pageNumber <= 1} onClick={() => setPageNumber(value => Math.max(1, value - 1))}>Anterior página</button>
            <span className="current-page" aria-current="page">{pageNumber}</span>
            <button type="button" disabled={busy || state.page === null || pageNumber * pageSize >= total}
              onClick={() => setPageNumber(value => value + 1)}>Siguiente página</button>
          </div>
        </nav>
      </section>

      <aside className="pos-cart" aria-labelledby="pos-cart-title">
        <section className="pos-panel">
          <div className="pos-rail-head">
            <h2 id="pos-cart-title">Venta en curso <span className="pos-tag">{`${cart.length} ${cart.length === 1 ? 'línea' : 'líneas'}`}</span></h2>
            <span className="pos-chip">{`${unitsInSale} ${unitsInSale === 1 ? 'unidad' : 'unidades'}`}</span>
          </div>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: S2/S9 — the rail lane is a deliberately focusable keyboard-scroll region, as the artboard's tabindex="0" rail-lane specifies */}
          <section className="pos-rail-body" tabIndex={0}
            aria-label={`Líneas de la venta, ${cart.length} en total`}>
          <ol className="pos-lines">{cart.map(line => {
            const label = variantLabel(line);
            const identity = lineIdentity(line);
            const battery = lineBattery(line);
            const product = lineKind(line) === 'other';
            const adjusted = line.suggested_price_cents > line.unit_price_cents;
            const open = editing === line.variant_id;
            const draft = draftFor(line);
            const series = serialState(line);
            const summary = open
              ? `${unitCountText(line.units.length)} · ${serialsSummary(line)}`
              : `${unitCountText(line.units.length)} · ${warrantySummary(line)} · ${serialsSummary(line)}`;
            return <li className="pos-line" key={line.variant_id}>
              <div className="pos-line-head">
                <div className="pos-line-id">
                  <strong>{product ? identity.name : `${battery?.brand} ${battery?.model}`}</strong>
                  <div className="pos-line-meta">
                    <span>{product ? identity.detail : `${battery?.capacity_ah} Ah · ${battery?.polarity}`}</span>
                    {!product && !open && <span className="pos-line-unit-marks" aria-label={`Unidades de ${label}`}>{line.units.map((_, index) =>
                      <span className="pos-line-unit-mark" key={unitKey(line.variant_id, index)}>
                        {`Unidad ${index + 1}`}
                      </span>)}</span>}
                  </div>
                </div>
                <span className="pos-num pos-line-total">{formatMoney(line.unit_price_cents * BigInt(line.quantity))}</span>
              </div>
              <div className="pos-line-controls" data-open={open ? 'true' : 'false'}>
                {!open && <>
                  <div className="pos-qty">
                    <button type="button" aria-label={`Restar una unidad de ${label}`} disabled={busy}
                      onClick={() => step(line, -1)}>−</button>
                    <input aria-label={`Cantidad de ${label}`} inputMode="numeric" value={draft.quantity}
                      disabled={busy} onChange={event => typeQuantity(line, event.target.value)} />
                    <button type="button" aria-label={`Sumar una unidad de ${label}`} disabled={busy}
                      onClick={() => step(line, 1)}>+</button>
                  </div>
                  <label htmlFor={`pos-line-price-${line.variant_id}`}>Precio unit.
                    <input id={`pos-line-price-${line.variant_id}`} aria-label={`Precio unitario de ${label}`}
                      inputMode="decimal" value={draft.price} disabled={busy}
                      onChange={event => typePrice(line, event.target.value)} />
                  </label>
                </>}
                <button type="button" className="pos-remove" aria-label={`Quitar ${label}`} disabled={busy}
                  onClick={() => remove(line.variant_id)}>Quitar</button>
              </div>
              {product
                ? <button type="button" className="pos-line-summary pos-line-kind" aria-haspopup="dialog"
                    aria-expanded={open} aria-label={`Editar la línea ${label}`} disabled={busy}
                    onClick={() => openUnits(line.variant_id)}>
                    <span className="pos-kind-note"><span>Sin unidad ni serie</span><span className="pos-chip">Se cobra por cantidad</span></span>
                    <span className="pos-line-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
                  </button>
                : <button type="button" className="pos-line-summary" aria-haspopup="dialog"
                    aria-expanded={open} aria-label={`Editar la línea ${label}`} disabled={busy}
                    onClick={() => openUnits(line.variant_id)}>
                    <span className="pos-line-summary-main">
                      <span className="pos-line-kicker">Serie y garantía</span>
                      <span className="pos-line-summary-text">{summary}</span>
                    </span>
                    <span className="pos-line-summary-side">
                      <span className={`pos-tag ${series.tone}`}>{series.tag}</span>
                      <span className="pos-line-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
                    </span>
                  </button>}
              <p className="pos-hint pos-line-floor">
                {`Mínimo autorizado ${formatMoney(line.min_price_cents)}`}
                {adjusted && <> · <span className="pos-line-adjusted">{`ajustado ${formatMoney(line.suggested_price_cents - line.unit_price_cents)} por debajo del sugerido`}</span></>}
              </p>
            </li>;
          })}</ol>
          <div className="pos-totals">
            {cart.map(line => {
              const identity = lineIdentity(line);
              const battery = lineBattery(line);
              const name = lineKind(line) === 'other' ? identity.name : `${battery?.brand} ${battery?.model}`;
              return <div className="pos-row" key={line.variant_id}>
                <span className="pos-hint">{`${line.quantity} × ${name}`}</span>
                <span>{formatMoney(line.unit_price_cents * BigInt(line.quantity))}</span>
              </div>;
            })}
            <div className="pos-row pos-grand"><span>Total</span><span>{formatMoney(saleTotal)}</span></div>
          </div>
          <fieldset className="pos-payments">
            <legend>{`Formas de pago · total ${formatMoney(saleTotal)}`}</legend>
            <div className="pos-payment-methods">
              {counterPaymentMethods.map(method => <label key={method} htmlFor={`pos-payment-${method}`}>
                {paymentFields[method]}
                <input id={`pos-payment-${method}`} inputMode="decimal" value={payDrafts[method]} disabled={busy}
                  onChange={event => typePayment(method, event.target.value)} />
              </label>)}
            </div>
            <div className="pos-pay-sum">
              <span className="pos-pay-tags">
                <span className={open.status === 'exact' ? 'pos-tag ok' : 'pos-tag short'}>{moneySumMessage(saleTotal, split)}</span>
                {paidMethods.length > 1 && <span className="pos-chip">Mixto</span>}
              </span>
              <button type="button" className="pos-rest" disabled={busy || fillRemaining(split, saleTotal) === null}
                onClick={rest}>Resto</button>
            </div>
          </fieldset>
          <p className="pos-hint">Un solo monto es una venta normal; más de uno queda como Mixto. El cheque no es efectivo y no entra en la caja. Si la suma no es exactamente el total, el cobro queda deshabilitado.</p>
          <div className="pos-customer">
            {cart.length > 0 && !warrantySale && <p className="pos-hint">{posNoCustomerMessage}</p>}
            <label htmlFor="pos-customer-name">Cliente
              <input id="pos-customer-name" value={customer.name} disabled={busy} autoComplete="off" maxLength={120}
                onChange={event => setCustomer({ ...customer, name: event.target.value })} />
            </label>
            <label htmlFor="pos-customer-phone">Teléfono
              <input id="pos-customer-phone" inputMode="tel" value={customer.phone} disabled={busy} maxLength={40}
                onChange={event => setCustomer({ ...customer, phone: event.target.value })} />
            </label>
            <label htmlFor="pos-customer-document">Documento
              <input id="pos-customer-document" inputMode="numeric" value={customer.document} disabled={busy} maxLength={40}
                onChange={event => setCustomer({ ...customer, document: event.target.value })} />
            </label>
            <label htmlFor="pos-customer-address" className="pos-address">Dirección o barrio
              <input id="pos-customer-address" value={customer.address} disabled={busy}
                maxLength={maxCustomerAddress} autoComplete="off"
                onChange={event => setCustomer({ ...customer, address: event.target.value })} />
            </label>
          </div>
          </section>
          <div className="pos-rail-foot">
            <button type="button" className="primary pos-charge" disabled={!canCharge} onClick={openConfirmation}>Cobrar y emitir garantía</button>
            {editingLine === null && problem !== '' && <p className="pos-status" role="alert">{problem}</p>}
            {hint !== '' && <p className="pos-hint" role="status">{hint}</p>}
          </div>
        </section>

        <Drawer open={editingLine !== null} onClose={closeUnits} busy={busy}
          className="pos-unit-drawer"
          title={editingProduct ? 'Editar línea' : 'Editar unidad'}
          closeLabel={editingProduct ? 'Cerrar la edición de la línea' : 'Cerrar la edición de la unidad'}
          subtitle={editingLine === null ? undefined
            : `${variantLabel(editingLine)} · línea ${cart.findIndex(line => line.variant_id === editingLine.variant_id) + 1} de ${cart.length}`}
          footer={<button type="button" className="primary" disabled={busy} onClick={closeUnits}>Volver a la venta</button>}>
          {editingLine !== null && (() => {
            const line = editingLine;
            const label = variantLabel(line);
            const identity = lineIdentity(line);
            const product = lineKind(line) === 'other';
            const draft = draftFor(line);
            const adjusted = line.suggested_price_cents > line.unit_price_cents;
            return <>
              {problem !== '' && <p className="pos-status" role="alert">{problem}</p>}
              <div className="pos-drawer-tags">
                <span className="pos-tag">{product ? identity.detail : unitCountText(line.units.length)}</span>
                {!product && <span className="pos-tag">{`${serialsSummary(line)}`}</span>}
              </div>
              <div className="pos-line-controls">
                <div className="pos-qty">
                  <button type="button" aria-label={`Restar una unidad de ${label}`} disabled={busy}
                    onClick={() => step(line, -1)}>−</button>
                  <input aria-label={`Cantidad de ${label}`} inputMode="numeric" value={draft.quantity} disabled={busy}
                    onChange={event => typeQuantity(line, event.target.value)} />
                  <button type="button" aria-label={`Sumar una unidad de ${label}`} disabled={busy}
                    onClick={() => step(line, 1)}>+</button>
                </div>
                <label htmlFor={`pos-price-${line.variant_id}`}>Precio unitario
                  <input id={`pos-price-${line.variant_id}`} aria-label={`Precio unitario de ${label}`}
                    inputMode="decimal" value={draft.price} disabled={busy}
                    onChange={event => typePrice(line, event.target.value)} />
                </label>
              </div>
              <p className="pos-hint pos-drawer-floor">
                {`Mínimo autorizado ${formatMoney(line.min_price_cents)}`}
                {adjusted && ` · ajustado ${formatMoney(line.suggested_price_cents - line.unit_price_cents)} por debajo del sugerido`}
              </p>
              {!product && <>
                <div className="pos-units">{line.units.map((unit, index) => <div className="pos-unit"
                  key={unitKey(line.variant_id, index)}>
                  <div className="pos-unit-head">
                    <span className="pos-unit-index">{`Unidad ${index + 1}`}</span>
                    <span className="pos-tag">{warrantyLabel(unit.warranty_months)}</span>
                  </div>
                  <label htmlFor={`pos-serial-${line.variant_id}-${index}`}>Número de serie
                    <input id={`pos-serial-${line.variant_id}-${index}`}
                      aria-label={`Número de serie de la unidad ${index + 1} de ${label}`}
                      value={unit.serial_number} maxLength={maxSerialLength} disabled={busy} autoComplete="off"
                      placeholder="Leelo de la batería"
                      onChange={event => typeSerial(line, index, event.target.value)} />
                  </label>
                  <label htmlFor={`pos-unit-warranty-${line.variant_id}-${index}`}>Garantía (meses)
                    <input id={`pos-unit-warranty-${line.variant_id}-${index}`}
                      aria-label={`Garantía en meses de la unidad ${index + 1} de ${label}`}
                      inputMode="numeric" value={termFor(line, index)} disabled={busy} placeholder="Sin garantía"
                      onChange={event => typeTerm(line, index, event.target.value)} />
                  </label>
                </div>)}</div>
                <div className="pos-line-bulk">
                  <label htmlFor={`pos-bulk-${line.variant_id}`}>Plazo para todas (meses)
                    <input id={`pos-bulk-${line.variant_id}`}
                      aria-label={`Plazo en meses para todas las unidades de ${label}`}
                      inputMode="numeric" value={draft.bulk} disabled={busy} placeholder="1 a 120"
                      onChange={event => patchDraft(line, { bulk: event.target.value })} />
                  </label>
                  <button type="button" disabled={busy}
                    aria-label={`Aplicar plazo a todas las unidades de ${label}`}
                    onClick={() => applyTypedTerm(line)}>Aplicar a todas</button>
                  <button type="button" disabled={busy}
                    aria-label={`Sin garantía a todas las unidades de ${label}`}
                    onClick={() => applyTerm(line, null)}>Sin garantía a todas</button>
                </div>
              </>}
            </>;
          })()}
        </Drawer>

      </aside>
    </div>

    <ConfirmModal open={confirming} onClose={() => setConfirming(false)} title="Confirmar el cobro"
      busy={busy} className="pos-confirm"
      actions={<>
        <button type="button" onClick={() => setConfirming(false)}>Cancelar</button>
        <button type="button" className="primary" onClick={() => void confirmCharge()}>Cobrar y emitir garantía</button>
      </>}>
      <div className="pos-confirm-summary">
        <p className="pos-confirm-total">{`Total ${formatMoney(saleTotal)} · ${cart.length} ${cart.length === 1 ? 'línea' : 'líneas'} · ${unitCountText(unitsInSale)} · Cliente ${customerLabel(customer.name)}`}</p>
        <p className="pos-confirm-pay">{paymentBreakdown(paidMethods)}</p>
        <p className="pos-confirm-effect">{`Al confirmar se descuenta el stock de ${branch} y se emite la garantía.`}</p>
      </div>
    </ConfirmModal>
  </section>;
}
