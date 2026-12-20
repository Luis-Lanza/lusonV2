import { useEffect, useMemo, useRef, useState } from 'react';
import ConfirmModal from '../../shared/ui/ConfirmModal';
import { maxCustomerDocument, maxCustomerName, maxCustomerPhone } from '../../domains/pointOfSaleModel';
import { formatMoney, moneyCents, typedMoney } from '../../shared/money';
import {
  addQuoted, belowSuggested, belowSuggestedAmount, changeQuotedQuantity, defaultQuotePageSize,
  defaultValidDays, emptyQuoteCustomer, lineSubtotal, maxQuoteLines, parseValidDays, prepareQuote,
  proformaDay, quoteCapacityOptions, quoteCatalogPageSizes, quoteCount, quoteMinimumQuantityMessage,
  quotePolarityOptions, quotePriceFloorMessage, quoteQuantityMessage, quoteTotal, quoteValidityMessage,
  removeQuoted, setQuotedPrice, setQuotedQuantity, validityWindow,
  type QuotableEntry, type QuoteCart, type QuoteCustomer, type QuoteKind, type QuoteLine, type QuotePolarity,
} from './model';
import {
  ProformasAPIError, branchPricingUnavailable, createProformasAPI, proformasErrorMessages,
  quoteCatalogUnavailable, quoteSheetPath, type BranchPricing, type QuoteCatalogPage, type QuoteDocument,
} from './api';
import './proformas.css';

/** The kind tabs of the catalogue page: the same two kinds the counter publishes, plus both. */
type KindTab = 'all' | QuoteKind;
const kindTabs: readonly { readonly value: KindTab; readonly label: string }[] = [
  { value: 'all', label: 'Todas' },
  { value: 'battery', label: 'Baterías' },
  { value: 'other', label: 'Otros productos' },
];

interface CatalogueState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: QuoteCatalogPage | null;
  readonly problem: string;
}

/** What the operator has typed in one line, before it is admitted into the quotation. */
interface LineDraft { readonly quantity: string; readonly price: string }

const draftOf = (line: QuoteLine): LineDraft =>
  ({ quantity: String(line.quantity), price: typedMoney(line.unit_price_cents) });

/** `24 productos con precio`: the count the warehouse chooser states in words. */
export function pricedLabel(priced: number): string {
  if (priced === 0) return 'Sin precios cargados: no se puede cotizar todavía';
  return priced === 1 ? '1 producto con precio' : `${priced} productos con precio`;
}

const kindNoun = (tab: KindTab, total: number): string =>
  tab === 'battery' ? (total === 1 ? 'batería' : 'baterías')
    : tab === 'other' ? (total === 1 ? 'otro producto' : 'otros productos')
      : (total === 1 ? 'producto' : 'productos');

export interface ProformasProps {
  /** The session fence: the parent remounts the section per session. */
  csrf: string;
  /** The session's own location: a clerk quotes that branch and never another. */
  location: { readonly id: number; readonly name: string };
  /** True for the warehouse administrator, which keeps no list of its own and names the branch. */
  warehouse?: boolean;
  /** The active branches a warehouse may quote. It never offers the warehouse itself. */
  branches?: readonly { readonly id: number; readonly name: string }[];
  /** The catalogue brands the session publishes; the MARCA filter offers them verbatim. */
  brands?: readonly string[];
  fetcher?: typeof globalThis.fetch;
}

/**
 * The quote screen: the branch catalogue in a dense table on the left and the quotation in a
 * sticky rail on the right. A branch clerk quotes its own list; the warehouse first chooses the
 * branch whose prices it prints.
 *
 * The screen decides nothing the server decides: the body names the branch, the validity, the
 * client and the lines, and the number, the minimum, the subtotal, the total, the status and the
 * actor are the database's and the session's.
 */
export default function Proformas({ csrf, location, warehouse = false, branches = [], brands = [],
  fetcher = globalThis.fetch }: ProformasProps) {
  const api = useMemo(() => createProformasAPI(fetcher), [fetcher]);
  const branchList = useMemo(() => branches.filter(branch => branch.id > 1), [branches]);
  const branchKey = branchList.map(branch => branch.id).join(',');
  // The branch whose prices the quote prints: the session's own for a clerk, none until the
  // warehouse chooses one (S3). Choosing a branch and changing it are the same act.
  const [chosen, setChosen] = useState<{ readonly id: number; readonly name: string } | null>(
    warehouse ? null : { id: location.id, name: location.name });
  const quoted = chosen;
  const quotedID = quoted === null ? null : quoted.id;

  const [pricing, setPricing] = useState<readonly BranchPricing[] | null>(null);
  const [pricingProblem, setPricingProblem] = useState('');
  const [pricingRevision, setPricingRevision] = useState(0);

  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<KindTab>('all');
  const [brand, setBrand] = useState('');
  const [capacity, setCapacity] = useState('');
  const [polarity, setPolarity] = useState<QuotePolarity>('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(defaultQuotePageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<CatalogueState>({ phase: 'loading', page: null, problem: quoteCatalogUnavailable });

  const [cart, setCart] = useState<QuoteCart>([]);
  const [drafts, setDrafts] = useState<Readonly<Record<number, LineDraft>>>({});
  const [customer, setCustomer] = useState<QuoteCustomer>(emptyQuoteCustomer);
  const [validity, setValidity] = useState(String(defaultValidDays));
  const [problem, setProblem] = useState('');
  const [issued, setIssued] = useState<QuoteDocument | null>(null);
  const [confirming, setConfirming] = useState(false);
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

  // The warehouse chooser: how many entries each branch prices and when its list was last
  // touched. It reads the price matrix, because the quote catalogue publishes no summary. The branches it
  // asks about and the generation that asked for the read again are the whole identity of this read.
  const pricingRequest = useMemo(() => ({
    ids: branchKey === '' ? null : branchKey.split(',').map(Number),
    generation: pricingRevision,
  }), [branchKey, pricingRevision]);
  useEffect(() => {
    const ids = pricingRequest.ids;
    if (!warehouse || ids === null) return;
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setPricing(null);
    setPricingProblem('');
    void (async () => {
      try {
        const summaries = await api.branchPricing(ids, controller.signal);
        if (alive()) setPricing(summaries);
      } catch {
        if (alive()) setPricingProblem(branchPricingUnavailable);
      }
    })();
    return () => controller.abort();
  }, [api, warehouse, pricingRequest]);

  // The catalogue of the quoted branch: nothing at all until a branch is chosen. The kind is a
  // server filter, so the counts always answer the whole catalogue under the current search.
  const kindQuery: QuoteKind | null = tab === 'all' ? null : tab;
  const catalogRequest = useMemo(() => ({
    open: quotedID !== null,
    // A clerk reads its own branch and never names one; the warehouse names the branch it quotes.
    query: { branch: warehouse ? quotedID : null, search, kind: kindQuery, brand, capacity, polarity,
      page: pageNumber, page_size: pageSize },
    generation: revision,
  }), [warehouse, quotedID, search, kindQuery, brand, capacity, polarity, pageNumber, pageSize, revision]);
  useEffect(() => {
    if (!catalogRequest.open) return;
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setState(current => ({ phase: 'loading', page: current.page, problem: quoteCatalogUnavailable }));
    void (async () => {
      try {
        const page = await api.catalog(catalogRequest.query, controller.signal);
        if (!alive()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        const code = failure instanceof ProformasAPIError ? failure.code : 'invalid_response';
        const message = code === 'forbidden' ? proformasErrorMessages.forbidden
          : code === 'unauthenticated' ? proformasErrorMessages.unauthenticated : quoteCatalogUnavailable;
        setState({ phase: 'error', page: null, problem: message });
      }
    })();
    return () => controller.abort();
  }, [api, catalogRequest]);

  const items = state.page?.items ?? [];
  const capacities = useMemo(
    () => tab === 'other' ? [] : quoteCapacityOptions(items, capacity),
    [items, capacity, tab]);
  const total = state.page?.total ?? 0;
  const counts = state.page?.counts ?? { battery: 0, other: 0 };
  const firstRow = state.page && items.length > 0 ? (state.page.page - 1) * state.page.page_size + 1 : 0;
  const lastRow = state.page && items.length > 0 ? firstRow + items.length - 1 : 0;
  const kindCount = (kind: KindTab): number =>
    kind === 'all' ? counts.battery + counts.other : counts[kind];
  const totalOfCart = quoteTotal(cart);
  const unitsOfCart = quoteCount(cart);
  const branchName = quoted?.name ?? location.name;
  const batteryFiltered = brand !== '' || capacity !== '' || polarity !== '';

  // The preview of the expiry: the document's own date is the server's clock, so this is a preview.
  const days = ((): number | null => {
    try { return parseValidDays(validity); } catch { return null; }
  })();
  const validityPreview = ((): { issued: string; expires: string } | null => {
    if (days === null) return null;
    try { return validityWindow(days); } catch { return null; }
  })();

  function draftFor(line: QuoteLine): LineDraft {
    return drafts[line.catalog_entry_id] ?? draftOf(line);
  }
  function patchDraft(line: QuoteLine, patch: Partial<LineDraft>) {
    setDrafts(current => ({ ...current, [line.catalog_entry_id]:
      { ...(current[line.catalog_entry_id] ?? draftOf(line)), ...patch } }));
  }
  function commit(edit: ReturnType<typeof addQuoted>): boolean {
    if (!edit.ok) { setProblem(edit.message); return false; }
    setProblem(''); setCart(edit.cart);
    return true;
  }

  function choose(branch: { readonly id: number; readonly name: string }) {
    if (busy) return;
    // The prices, the minimums and the lines belong to the branch: changing it starts over.
    setChosen(branch); setCart([]); setDrafts({}); setProblem('');
    setPageNumber(1); setSearch(''); setTab('all');
    setBrand(''); setCapacity(''); setPolarity('');
  }
  function chooseTab(next: KindTab) {
    setPageNumber(1); setTab(next);
    // The brand, the capacity and the polarity are the battery's: other products start without
    // them instead of carrying a stale filter, exactly like the point of sale.
    if (next === 'other') { setBrand(''); setCapacity(''); setPolarity(''); }
  }
  function changeBranch() {
    if (busy) return;
    setChosen(null); setCart([]); setDrafts({}); setProblem(''); setIssued(null); setConfirming(false);
  }

  function add(entry: QuotableEntry) {
    if (busy || issued !== null) return;
    setProblem('');
    const added = addQuoted(cart, entry, branchName);
    if (!added.ok) { setProblem(added.message); return; }
    const line = added.cart.find(candidate => candidate.catalog_entry_id === entry.catalog_entry_id);
    if (line) patchDraft(line, draftOf(line));
    setCart(added.cart);
  }
  function remove(entryID: number) {
    if (busy) return;
    setProblem('');
    setCart(removeQuoted(cart, entryID));
    setDrafts(current => { const next = { ...current }; delete next[entryID]; return next; });
  }
  function step(line: QuoteLine, delta: number) {
    if (busy) return;
    const edit = changeQuotedQuantity(cart, line.catalog_entry_id, delta);
    if (!edit.ok) { setProblem(edit.message); return; }
    const next = edit.cart.find(candidate => candidate.catalog_entry_id === line.catalog_entry_id);
    if (!commit(edit)) return;
    if (next) patchDraft(next, { quantity: String(next.quantity) });
  }
  function typeQuantity(line: QuoteLine, value: string) {
    patchDraft(line, { quantity: value });
    if (!/^\d+$/.test(value)) { setProblem(quoteQuantityMessage); return; }
    const amount = Number(value);
    if (amount < 1) { setProblem(quoteMinimumQuantityMessage); return; }
    commit(setQuotedQuantity(cart, line.catalog_entry_id, amount));
  }
  function typePrice(line: QuoteLine, value: string) {
    patchDraft(line, { price: value });
    commit(setQuotedPrice(cart, line.catalog_entry_id, value));
  }

  /** The refused line the server named, in the operator's words, and the floor it named. */
  function refusal(failure: unknown): string {
    const code = failure instanceof ProformasAPIError ? failure.code : 'invalid_response';
    if (failure instanceof ProformasAPIError) {
      const entryID = failure.catalogEntryId;
      const line = entryID === null ? undefined : cart.find(candidate => candidate.catalog_entry_id === entryID);
      if (code === 'below_minimum' && line !== undefined && failure.minimum !== null) {
        return `${line.name}: ${quotePriceFloorMessage(moneyCents(failure.minimum))} No se registró nada.`;
      }
      if (code === 'not_priced' && line !== undefined) {
        return `${branchName} no tiene precio de ${line.name}. No se registró nada.`;
      }
    }
    return proformasErrorMessages[code] ?? proformasErrorMessages.invalid_response;
  }

  /** Opens the confirmation modal only after the same client-side admission as before. */
  function openEmitConfirm() {
    if (busy || pending.current || quoted === null || issued !== null) return;
    const prepared = prepareQuote(cart, customer, days ?? 0, quoted.id);
    if (!prepared.ok) { setProblem(prepared.message); return; }
    setProblem('');
    setConfirming(true);
  }

  async function emit() {
    if (busy || pending.current || quoted === null) return;
    const prepared = prepareQuote(cart, customer, days ?? 0, quoted.id);
    if (!prepared.ok) { setProblem(prepared.message); setConfirming(false); return; }
    pending.current = true; setBusy(true); setProblem('');
    try {
      const document = await api.create(prepared.input, csrf, lifetime.current.signal);
      if (!mounted.current || lifetime.current.signal.aborted) return;
      // The issued number and its download replace the working state (S7).
      setIssued(document);
      setCart([]); setDrafts({}); setCustomer(emptyQuoteCustomer); setValidity(String(defaultValidDays));
      // The catalogue is read again: the list may have moved under the quotation.
      setRevision(value => value + 1);
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      setProblem(refusal(failure));
    } finally {
      pending.current = false;
      if (mounted.current) { setBusy(false); setConfirming(false); }
    }
  }

  const emitDisabled = busy || cart.length === 0 || days === null || quoted === null || issued !== null;
  const hint = busy ? 'Emitiendo la proforma…'
    : cart.length === 0 ? 'Agregá productos del catálogo para cotizar.'
      : days === null ? quoteValidityMessage
        : '';

  if (warehouse && quoted === null) {
    return <section className="proformas" aria-labelledby="proformas-title">
      <header className="proformas-heading">
        <small>{`${location.name.toUpperCase()} / COTIZACIÓN`}</small>
        <h1 id="proformas-title">Nueva proforma</h1>
        <p>El Almacén no tiene lista de precios propia: <strong>cotiza para una sucursal</strong>. Al elegirla,
          los productos, los precios y los mínimos son los que esa sucursal tiene hoy.</p>
      </header>
      <section className="proformas-panel" aria-labelledby="proformas-branch-title">
        <div className="proformas-panel-head">
          <div>
            <span className="proformas-step">Paso 1</span>
            <h2 id="proformas-branch-title">¿Para qué sucursal cotizás?</h2>
          </div>
          <span className="proformas-tag">{`${branchList.length} ${branchList.length === 1 ? 'sucursal activa' : 'sucursales activas'}`}</span>
        </div>
        <fieldset className="proformas-bands" aria-label="Elegir la sucursal para la que se cotiza">
          {branchList.map(branch => {
            const summary = pricing?.find(candidate => candidate.branch_id === branch.id) ?? null;
            const empty = summary !== null && summary.priced === 0;
            return <button type="button" key={branch.id} className="proformas-band" disabled={empty || busy}
              aria-pressed={false} onClick={() => choose(branch)}>
              <b>{branch.name}</b>
              <small>{summary !== null ? pricedLabel(summary.priced)
                : pricingProblem !== '' ? 'No pudimos leer su lista de precios' : 'Consultando su lista de precios…'}</small>
              <span className="proformas-band-when">
                {summary !== null && summary.priced > 0 && summary.updated_at !== null
                  ? `Actualizada ${proformaDay(summary.updated_at)}` : ' '}
              </span>
            </button>;
          })}
        </fieldset>
        {branchList.length === 0 && <p className="proformas-message">No hay sucursales activas para cotizar.</p>}
        {pricingProblem !== '' && <p className="proformas-message" role="alert">{pricingProblem}
          <button type="button" disabled={busy} onClick={() => setPricingRevision(value => value + 1)}>Reintentar lista de precios</button>
        </p>}
        <p className="proformas-note">La proforma sale <strong>a nombre del Almacén</strong>, con su propia
          numeración, y el papel dice que los precios son de la sucursal que elijas. El cliente va a pagar en la
          sucursal, no en el Almacén.</p>
      </section>
    </section>;
  }

  return <section className="proformas" aria-labelledby="proformas-title">
    <header className="proformas-heading">
      <small>{`${location.name.toUpperCase()} / COTIZACIÓN`}</small>
      <h1 id="proformas-title">Nueva proforma</h1>
      <p>{warehouse
        ? `Cotizás para ${branchName} con su lista de precios: no se crea una lista del Almacén. El mínimo de cada línea es el de esa sucursal.`
        : `Se cotiza con los precios de ${branchName} y no por debajo del mínimo de cada producto. La proforma no descuenta stock: la mercadería se reserva recién cuando se vende.`}</p>
    </header>

    <div className="proformas-layout">
      <section className="proformas-panel" aria-labelledby="proformas-catalogue-title" aria-busy={state.phase === 'loading'}>
        <div className="proformas-panel-head">
          <div>
            <h2 id="proformas-catalogue-title">{warehouse ? `Catálogo de ${branchName}` : 'Qué cotizar'}</h2>
            <p className="proformas-hint">{`${total} ${total === 1 ? 'producto' : 'productos'} en la lista · ${items.length} en esta página`}</p>
          </div>
          {warehouse && quoted !== null && <button type="button" className="proformas-quiet" disabled={busy}
            onClick={changeBranch}>Cambiar la sucursal</button>}
        </div>
        <p className="proformas-scope proformas-scope-compact">El filtro por tipo, los contadores, la búsqueda y los filtros de batería (marca, capacidad y polaridad) cubren <strong>todo el catálogo de {branchName}</strong>, no sólo la página visible.</p>
        <div className="proformas-catalog-filters">
          <fieldset className="proformas-tabs" aria-label="Filtrar por tipo de producto">
            {kindTabs.map(option => <button type="button" key={option.value} aria-pressed={tab === option.value}
              disabled={busy} onClick={() => chooseTab(option.value)}>
              {`${option.label} · ${kindCount(option.value)}`}
            </button>)}
          </fieldset>
          <label className="proformas-search" htmlFor="proformas-search">Buscar en el catálogo
            <input id="proformas-search" aria-label="Buscar en el catálogo" type="search" value={search}
              disabled={busy} placeholder="Marca, modelo o capacidad"
              onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
            <span className="proformas-search-hint">Busca en marca, modelo o nombre de todo el catálogo; el servidor devuelve la página de coincidencias.</span>
          </label>
          {tab !== 'other' && <>
            <button type="button" className="proformas-filter-toggle" aria-expanded={filtersOpen}
              aria-controls="proformas-secondary-filters" disabled={busy}
              onClick={() => setFiltersOpen(value => !value)}>Filtros (3)</button>
            <div id="proformas-secondary-filters" className="proformas-secondary-filters"
              data-open={filtersOpen ? 'true' : 'false'}>
              <label htmlFor="proformas-brand">Marca
                <select id="proformas-brand" value={brand} disabled={busy}
                  onChange={event => { setPageNumber(1); setBrand(event.target.value); }}>
                  <option value="">Todas</option>
                  {brands.map(value => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label htmlFor="proformas-capacity">Capacidad
                <select id="proformas-capacity" value={capacity} disabled={busy}
                  onChange={event => { setPageNumber(1); setCapacity(event.target.value); }}>
                  <option value="">Todas</option>
                  {capacities.map(value => <option key={value} value={value}>{`${value} Ah`}</option>)}
                </select>
              </label>
              <label htmlFor="proformas-polarity">Polaridad
                <select id="proformas-polarity" value={polarity} disabled={busy}
                  onChange={event => { setPageNumber(1); setPolarity(event.target.value as QuotePolarity); }}>
                  <option value="">Todas</option>
                  {quotePolarityOptions.map(option =>
                    <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            </div>
          </>}
        </div>
        {items.length > 0 && <section className="proformas-table-wrap proformas-catalog-wrap"
          aria-label={`Catálogo de ${branchName}`}>
          <table className="proformas-table proformas-catalog-table">
            <caption className="sr-only">{`Catálogo de ${branchName}, con precio sugerido, stock disponible y acción para agregar cada producto a la proforma`}</caption>
            <thead><tr>
              <th scope="col">Producto</th>
              <th scope="col" className="num">Sugerido</th>
              <th scope="col" className="num">Stock</th>
              <th scope="col">Acción</th>
            </tr></thead>
            <tbody>{items.map(entry => {
              const reasonID = `proformas-noprice-${entry.catalog_entry_id}`;
              return <tr key={entry.catalog_entry_id}
                className={entry.priced ? undefined : 'unpriced'}
                data-catalog-entry-id={entry.catalog_entry_id} data-kind={entry.kind}>
                <td data-label="Producto" className="proformas-col-product">
                  <span className="proformas-prod">
                    <strong>{entry.name}</strong>
                    <small>{entry.kind === 'other' ? `Otro producto · ${entry.detail}` : `Batería · ${entry.detail}`}</small>
                    {!entry.priced && <small className="proformas-banner" id={reasonID}>
                      {`Sin precio en ${branchName}. No se puede cotizar hasta que el Almacén lo cargue.`}</small>}
                    {/* The free quantity is information, never a hold: nothing was reserved and the row
                        is still quotable at zero, exactly like the artboard. */}
                    {entry.priced && entry.available === 0 && <small className="proformas-stock-note">
                      {`Hoy no hay disponibles en ${branchName}. Igual se puede cotizar.`}</small>}
                  </span>
                </td>
                <td data-label="Sugerido" className="num proformas-col-price">
                  <span className="proformas-price">{entry.priced && entry.suggested_price !== null
                    ? formatMoney(moneyCents(entry.suggested_price)) : 'Bs —'}</span>
                </td>
                <td data-label="Stock" className="num proformas-col-stock">
                  <span className="proformas-stock">{`${entry.available} disp.`}</span>
                  {entry.priced && entry.min_price !== null &&
                    <small className="proformas-min">{`Mín. ${formatMoney(moneyCents(entry.min_price))}`}</small>}
                </td>
                <td data-label="Acción" className="proformas-col-action">
                  <button type="button" className="primary proformas-row-add"
                    disabled={!entry.priced || busy || issued !== null}
                    aria-describedby={entry.priced ? undefined : reasonID}
                    onClick={() => add(entry)}>Agregar a la proforma</button>
                </td>
              </tr>;
            })}</tbody>
          </table>
        </section>}
        {state.phase === 'loading' && <p className="proformas-message" role="status">Consultando el catálogo de {branchName}…</p>}
        {state.phase === 'error' && <p className="proformas-message" role="alert">{state.problem}
          <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar catálogo</button>
        </p>}
        {state.phase === 'ready' && total === 0 && <div className="proformas-empty">
          <p className="proformas-message">{search === '' && tab === 'all' && !batteryFiltered
            ? `${branchName} no tiene productos en su lista.`
            : search === '' && batteryFiltered
              ? `Sin resultados para los filtros de batería (marca, capacidad y polaridad)${tab === 'all' ? '' : tab === 'battery' ? ' en Baterías' : ' en Otros productos'}. Probá ampliar la marca, la capacidad o la polaridad.`
              : `Sin resultados para esta búsqueda${tab === 'all' ? '' : tab === 'battery' ? ' en Baterías' : ' en Otros productos'}.`}</p>
          {search !== '' && <button type="button" disabled={busy}
            onClick={() => { setPageNumber(1); setSearch(''); }}>Limpiar búsqueda</button>}
          {search === '' && batteryFiltered
            && <button type="button" disabled={busy}
              onClick={() => { setPageNumber(1); setBrand(''); setCapacity(''); setPolarity(''); }}>Limpiar filtros</button>}
        </div>}
        <nav className="pager" aria-label="Paginación del catálogo de la cotización">
          <span className="range" aria-live="polite">{state.page
            ? <>Mostrando <strong>{firstRow}–{lastRow}</strong> de <strong>{total}</strong> {kindNoun(tab, total)}</>
            : 'Sin resultados cargados.'}</span>
          <div className="page-controls">
            <label htmlFor="proformas-page-size">Productos por página</label>
            <select id="proformas-page-size" value={pageSize} disabled={busy}
              onChange={event => {
                const next = Number(event.target.value);
                if (quoteCatalogPageSizes.includes(next)) { setPageNumber(1); setPageSize(next); }
              }}>{quoteCatalogPageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select>
            <button type="button" aria-label="Página anterior" disabled={busy || pageNumber <= 1}
              onClick={() => setPageNumber(value => Math.max(1, value - 1))}>‹<span>Anterior</span></button>
            <span className="current-page" aria-current="page">{pageNumber}</span>
            <button type="button" aria-label="Página siguiente"
              disabled={busy || state.page === null || pageNumber * pageSize >= total}
              onClick={() => setPageNumber(value => value + 1)}><span>Siguiente</span>›</button>
          </div>
        </nav>
      </section>

      <aside className="proformas-rail" aria-labelledby={issued === null ? 'proformas-cart-title' : 'proformas-issued-title'}>
        {issued === null
          ? <section className="proformas-panel">
            <div className="proformas-panel-head">
              <div>
                <h2 id="proformas-cart-title">Cotización en curso</h2>
                <p className="proformas-hint">Precios y mínimos de esta sucursal</p>
              </div>
              <span className="proformas-tag">{`${cart.length} ${cart.length === 1 ? 'línea' : 'líneas'}`}</span>
            </div>
            {warehouse && <div className="proformas-scope">
              <strong>{`Cotizando para ${branchName}`}</strong>
              <small>Precios y mínimos de esa sucursal, tal como están hoy.</small>
            </div>}
            {cart.length > 0 && <section className="proformas-lines-wrap"
              aria-label={`Líneas de la cotización, ${cart.length} en total`}>
              <div className="proformas-lines">{cart.map(line => {
                const draft = draftFor(line);
                const adjusted = belowSuggested(line);
                return <div className="proformas-line" key={line.catalog_entry_id}
                  data-catalog-entry-id={line.catalog_entry_id}>
                  <div className="proformas-line-head">
                    <div><strong>{line.name}</strong><small>{line.detail}</small></div>
                    <span className="proformas-num">{formatMoney(lineSubtotal(line))}</span>
                  </div>
                  <div className="proformas-line-controls">
                    <div className="proformas-qty">
                      <button type="button" aria-label={`Restar una unidad de ${line.name}`} disabled={busy}
                        onClick={() => step(line, -1)}>−</button>
                      <input aria-label={`Cantidad de ${line.name}`} inputMode="numeric" value={draft.quantity}
                        disabled={busy} onChange={event => typeQuantity(line, event.target.value)} />
                      <button type="button" aria-label={`Sumar una unidad de ${line.name}`} disabled={busy}
                        onClick={() => step(line, 1)}>+</button>
                    </div>
                    <label htmlFor={`proformas-price-${line.catalog_entry_id}`}>Precio unit.
                      <input id={`proformas-price-${line.catalog_entry_id}`}
                        aria-label={`Precio unitario de ${line.name}`} inputMode="decimal" value={draft.price}
                        disabled={busy} onChange={event => typePrice(line, event.target.value)} />
                    </label>
                    <button type="button" className="proformas-remove" aria-label={`Quitar ${line.name}`}
                      disabled={busy} onClick={() => remove(line.catalog_entry_id)}>Quitar</button>
                  </div>
                  <span className={'proformas-floor' + (adjusted ? ' adjusted' : '')}>
                    {`Mínimo autorizado ${formatMoney(line.min_price_cents)}`}
                    {adjusted && ` · ${formatMoney(belowSuggestedAmount(line))} por debajo del sugerido`}
                  </span>
                </div>;
              })}</div>
            </section>}
            <p className="proformas-hint">{`Recortá o ampliá la cotización: las líneas se desplazan dentro del rail y el límite de una proforma es ${maxQuoteLines} líneas.`}</p>
            <div className="proformas-totals">
              <div className="proformas-row"><span className="proformas-hint">{`${unitsOfCart} ${unitsOfCart === 1 ? 'unidad' : 'unidades'}`}</span>
                <span className="proformas-hint">{`${cart.length} de ${maxQuoteLines} líneas`}</span></div>
              <div className="proformas-row proformas-grand"><span>Total cotizado</span><span>{formatMoney(totalOfCart)}</span></div>
            </div>
            <div className="proformas-client">
              <label htmlFor="proformas-customer-name">Cliente
                <input id="proformas-customer-name" value={customer.name} disabled={busy} autoComplete="off"
                  maxLength={maxCustomerName}
                  onChange={event => setCustomer({ ...customer, name: event.target.value })} />
              </label>
              <label htmlFor="proformas-customer-phone">Teléfono
                <input id="proformas-customer-phone" inputMode="tel" value={customer.phone} disabled={busy}
                  maxLength={maxCustomerPhone}
                  onChange={event => setCustomer({ ...customer, phone: event.target.value })} />
              </label>
              <label htmlFor="proformas-customer-document">Documento
                <input id="proformas-customer-document" inputMode="numeric" value={customer.document}
                  disabled={busy} maxLength={maxCustomerDocument}
                  onChange={event => setCustomer({ ...customer, document: event.target.value })} />
              </label>
            </div>
            <div className="proformas-validity">
              <label htmlFor="proformas-validity">Válida por (días)
                <input id="proformas-validity" inputMode="numeric" value={validity} disabled={busy}
                  onChange={event => { setValidity(event.target.value); setProblem(''); }} />
              </label>
              <p className="proformas-range-note">Entre 1 y 365 días · por defecto 15.</p>
              <div className="proformas-dates">
                <span>Se emite hoy <b>{validityPreview === null ? '—' : validityPreview.issued}</b></span>
                <span>Vence <b>{validityPreview === null ? '—' : validityPreview.expires}</b></span>
              </div>
              {warehouse && <div className="proformas-serie"><span>Numeración del Almacén</span>
                <b>{`PF-${location.id}-…`}</b></div>}
            </div>
            <p className="proformas-note">Los precios quedan congelados al emitir: si la lista cambia, esta
              proforma sigue diciendo lo mismo hasta que vence. Emitir no reserva nada: la mercadería se reserva
              recién cuando se vende.</p>
            <button type="button" className="primary proformas-emit" disabled={emitDisabled}
              onClick={openEmitConfirm}>Emitir proforma y descargar PDF</button>
            {problem !== '' && <p className="proformas-status" role="alert">{problem}</p>}
            {hint !== '' && problem === '' && <p className="proformas-status" role="status" aria-live="polite">{hint}</p>}
          </section>
          : <section className="proformas-panel proformas-issued" aria-labelledby="proformas-issued-title"
            aria-live="polite">
            <h2 id="proformas-issued-title">Proforma emitida</h2>
            <span className="proformas-issued-number">{issued.number}</span>
            <small>{`${issued.customer.name} · ${formatMoney(moneyCents(issued.total))} · vence ${proformaDay(issued.valid_until)}`}</small>
            <small>{quoted !== null && quoted.name !== issued.quoted_branch_name
              ? `Precios de ${issued.quoted_branch_name}` : `Emitida por ${issued.origin_name}`}</small>
            <div className="proformas-issued-actions">
              <a className="primary proformas-pdf" href={quoteSheetPath(issued.id)} download>Descargar PDF</a>
              <button type="button" className="proformas-quiet" disabled={busy}
                onClick={() => { setIssued(null); setProblem(''); }}>Nueva proforma</button>
            </div>
            <p className="proformas-hint">La proforma no es comprobante de venta: no cobra, no entrega y no
              reserva stock.</p>
          </section>}
      </aside>
    </div>

    <ConfirmModal open={confirming} onClose={() => { if (!busy) setConfirming(false); }}
      title="Emitir proforma" busy={busy} className="proformas-emit-modal" panelId="proformas-emit-dialog"
      actions={<>
        <button type="button" disabled={busy} onClick={() => setConfirming(false)}>Cancelar</button>
        <button type="button" className="primary proformas-confirm-emit" disabled={busy}
          onClick={() => void emit()}>Emitir proforma y descargar PDF</button>
      </>}>
      <p className="proformas-confirm-sub">Revisá el resumen antes de emitir: la proforma se numera y queda en el historial.</p>
      <dl className="proformas-confirm-summary">
        <div><dt>Para</dt><dd>{branchName}</dd></div>
        <div><dt>Cliente</dt><dd>{customer.name.trim() === '' ? '—' : customer.name}</dd></div>
        <div><dt>Documento</dt><dd>{customer.document.trim() === '' ? '—' : customer.document}</dd></div>
        <div><dt>Líneas</dt><dd>{`${cart.length} (máximo ${maxQuoteLines})`}</dd></div>
        <div><dt>Validez</dt><dd>{`${days ?? 0} días · vence ${validityPreview?.expires ?? '—'}`}</dd></div>
        <div className="proformas-confirm-total"><dt>Total cotizado</dt><dd>{formatMoney(totalOfCart)}</dd></div>
      </dl>
      <p className="proformas-hint">Los precios quedan congelados al emitir. Emitir no reserva stock: no cobra, no entrega y no descuenta. Al confirmar se emite la proforma y queda listo el enlace «Descargar PDF».</p>
      {busy && <p className="proformas-status" role="status">Emitiendo la proforma…</p>}
    </ConfirmModal>
  </section>;
}
