import { useEffect, useMemo, useRef, useState } from 'react';
import { formatMoney, moneyCents } from '../../shared/money';
import { createWholesaleBusinessesAPI, WholesaleBusinessesAPIError } from './api';
import {
  wholesaleBusinessAddressLine, wholesaleBusinessContactLine, wholesaleBusinessesDefaultPageSize,
  wholesaleBusinessesListUnavailable,
  type WholesaleBusiness, type WholesaleBusinessesPage,
} from './model';
import { createWholesaleSalesAPI, WholesaleSalesAPIError } from './wholesaleSalesAPI';
import {
  addWholesaleLine, parseWholesaleQuantity, removeWholesaleLine, setWholesaleQuantity,
  wholesaleCatalogueDetail, wholesaleCatalogueLabel, wholesaleCatalogueUnavailable,
  wholesaleIssueInput, wholesaleIssueRefusalMessage, wholesaleLineLimitMessage,
  wholesaleLineSubtotal, wholesaleNoBusinessMessage, wholesaleNoLinesMessage,
  wholesalePaperPath, wholesaleSalesErrorMessages, wholesaleSettlement, wholesaleTotal,
  type WholesaleCatalogueItem, type WholesaleLine, type WholesaleSale as WholesaleSaleDocument,
  type WholesaleSaleIssueRefusal,
} from './wholesaleSalesModel';
import '../../shared/point-of-sale.css';
import './wholesale-sale.css';

interface BusinessState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly page: WholesaleBusinessesPage | null;
  readonly problem: string;
}
interface CatalogueState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly items: readonly WholesaleCatalogueItem[];
  readonly problem: string;
}

const businessUnavailable = wholesaleBusinessesListUnavailable;

function businessProblem(failure: unknown): string {
  if (failure instanceof WholesaleBusinessesAPIError
    && (failure.code === 'unauthenticated' || failure.code === 'forbidden')) {
    return wholesaleSalesErrorMessages[failure.code];
  }
  return businessUnavailable;
}

function catalogueProblem(failure: unknown): string {
  if (failure instanceof WholesaleSalesAPIError
    && (failure.code === 'unauthenticated' || failure.code === 'forbidden')) {
    return wholesaleSalesErrorMessages[failure.code];
  }
  return wholesaleCatalogueUnavailable;
}

export interface WholesaleSaleProps {
  /** The session fence: the shell remounts the desk per session, so a rotated CSRF token cannot
   * publish a sale into a newer warehouse session. */
  csrf: string;
  fetcher?: typeof globalThis.fetch;
}

/**
 * The warehouse's sale desk: choose a business of the registry, build lines with a quantity
 * (the amount is the catalogue's and has no field of its own), state what is collected now and
 * issue. It is the warehouse's money and stock and never a branch's (S5, S6, S8, S10, S11).
 */
export default function WholesaleSale({ csrf, fetcher = globalThis.fetch }: WholesaleSaleProps) {
  const api = useMemo(() => createWholesaleSalesAPI(fetcher), [fetcher]);
  const businessesAPI = useMemo(() => createWholesaleBusinessesAPI(fetcher), [fetcher]);
  const [businessSearch, setBusinessSearch] = useState('');
  const [businessPage, setBusinessPage] = useState(1);
  const [businessRevision, setBusinessRevision] = useState(0);
  const [businessState, setBusinessState] = useState<BusinessState>({ phase: 'loading', page: null,
    problem: businessUnavailable });
  const [catalogueSearch, setCatalogueSearch] = useState('');
  const [catalogueRevision, setCatalogueRevision] = useState(0);
  const [catalogueState, setCatalogueState] = useState<CatalogueState>({ phase: 'loading', items: [],
    problem: wholesaleCatalogueUnavailable });
  const [selected, setSelected] = useState<WholesaleBusiness | null>(null);
  const [lines, setLines] = useState<readonly WholesaleLine[]>([]);
  const [quantityDrafts, setQuantityDrafts] = useState<Readonly<Record<number, string>>>({});
  const [lineProblems, setLineProblems] = useState<Readonly<Record<number, string>>>({});
  const [catalogueIssue, setCatalogueIssue] = useState('');
  const [collected, setCollected] = useState('');
  const [issueProblem, setIssueProblem] = useState('');
  const [issued, setIssued] = useState<WholesaleSaleDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  const businessSearchField = useRef<HTMLInputElement>(null);
  const catalogueSearchField = useRef<HTMLInputElement>(null);
  const collectedField = useRef<HTMLInputElement>(null);
  const issueAction = useRef<() => void>(() => {});

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);
  const alive = () => mounted.current && !lifetime.current.signal.aborted;

  // The page of businesses this sale reads: the query of the listing and the generation that asked for it again.
  // A write replaces the answer, so the same query is asked under a new generation instead of being served from
  // the one before; the read is described once per query and generation -- never once per render -- so the effect
  // below re-runs when a read is really due and never on a repaint.
  const businessesRequest = useMemo(() => ({
    query: { search: businessSearch, page: businessPage, page_size: wholesaleBusinessesDefaultPageSize },
    generation: businessRevision,
  }), [businessSearch, businessPage, businessRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setBusinessState(previous => ({ phase: 'loading', page: previous.page, problem: businessUnavailable }));
    void (async () => {
      try {
        const page = await businessesAPI.list(businessesRequest.query, controller.signal);
        if (!current()) return;
        setBusinessState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setBusinessState({ phase: 'error', page: null, problem: businessProblem(failure) });
      }
    })();
    return () => controller.abort();
  }, [businessesAPI, businessesRequest]);

  // The sellable catalogue of the sale, asked again on every generation of it: the descriptor holds the search and
  // the generation, so it is built once per search and generation and never once per render.
  const catalogueRequest = useMemo(() => ({
    generation: catalogueRevision, read: (signal: AbortSignal) => api.catalogue(catalogueSearch, signal),
  }), [api, catalogueSearch, catalogueRevision]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setCatalogueState(previous => ({ phase: 'loading', items: previous.items,
      problem: wholesaleCatalogueUnavailable }));
    void (async () => {
      try {
        const items = await catalogueRequest.read(controller.signal);
        if (!current()) return;
        setCatalogueState({ phase: 'ready', items, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setCatalogueState({ phase: 'error', items: [], problem: catalogueProblem(failure) });
      }
    })();
    return () => controller.abort();
  }, [catalogueRequest]);

  const businessPageData = businessState.page;
  const businesses = businessPageData?.businesses ?? [];
  const businessTotal = businessPageData?.total_businesses ?? 0;
  const catalogue = catalogueState.items;
  const total = wholesaleTotal(lines);
  const settlement = wholesaleSettlement(total, collected);
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  const lineBlocked = Object.keys(lineProblems).length > 0;
  const selectedBalance = selected === null ? null : moneyCents(selected.balance);
  const resultingBalance = selectedBalance !== null && settlement.valid
    ? selectedBalance + settlement.debtCents : null;
  const canIssue = !busy && issued === null && selected !== null && lines.length > 0
    && settlement.valid && !lineBlocked;
  const status = busy ? 'Emitiendo la venta…'
    : issued !== null ? `Venta ${issued.number} emitida. El papel está listo para descargar.`
    : selected === null ? wholesaleNoBusinessMessage
    : lines.length === 0 ? wholesaleNoLinesMessage
    : lineBlocked ? 'Revisá las cantidades marcadas: hay una línea fuera del stock del Almacén.'
    : !settlement.valid ? settlement.message
    : `Lista para confirmar: ${lines.length} ${lines.length === 1 ? 'línea' : 'líneas'}, ${units} `
      + `${units === 1 ? 'unidad' : 'unidades'}. Todavía no se descontó stock.`;

  function pickBusiness(business: WholesaleBusiness) {
    if (busy || business.retired) return;
    setSelected(business);
    setIssueProblem('');
  }

  function clearLineProblem(variantID: number) {
    setLineProblems(current => {
      if (!Object.hasOwn(current, variantID)) return current;
      const next = { ...current };
      delete next[variantID];
      return next;
    });
  }

  function addItem(item: WholesaleCatalogueItem) {
    if (busy || issued !== null) return;
    const edit = addWholesaleLine(lines, item);
    if (!edit.ok) { setCatalogueIssue(edit.message); return; }
    setCatalogueIssue('');
    setLines(edit.lines);
    const line = edit.lines.find(entry => entry.item.variant_id === item.variant_id);
    if (line !== undefined) {
      setQuantityDrafts(current => ({ ...current, [item.variant_id]: String(line.quantity) }));
      clearLineProblem(item.variant_id);
    }
  }

  function changeQuantity(line: WholesaleLine, text: string) {
    if (busy || issued !== null) return;
    const variantID = line.item.variant_id;
    setQuantityDrafts(current => ({ ...current, [variantID]: text }));
    const parsed = parseWholesaleQuantity(line.item, text);
    if (!parsed.valid) {
      setLineProblems(current => ({ ...current, [variantID]: parsed.message }));
      return;
    }
    const edit = setWholesaleQuantity(lines, variantID, parsed.quantity);
    if (!edit.ok) {
      setLineProblems(current => ({ ...current, [variantID]: edit.message }));
      return;
    }
    clearLineProblem(variantID);
    setLines(edit.lines);
  }

  function stepQuantity(line: WholesaleLine, delta: number) {
    changeQuantity(line, String(line.quantity + delta));
  }

  function dropLine(line: WholesaleLine) {
    if (busy || issued !== null) return;
    const variantID = line.item.variant_id;
    setLines(removeWholesaleLine(lines, variantID));
    setQuantityDrafts(current => {
      const next = { ...current };
      delete next[variantID];
      return next;
    });
    clearLineProblem(variantID);
  }

  function labelOfVariant(variantID: number | null): string {
    if (variantID === null) return '—';
    const line = lines.find(entry => entry.item.variant_id === variantID);
    const item = line?.item ?? catalogue.find(entry => entry.variant_id === variantID);
    return item === undefined ? `#${variantID}` : wholesaleCatalogueLabel(item);
  }

  async function issueSale() {
    if (pending.current || !alive() || issued !== null) return;
    if (selected === null) { setIssueProblem(wholesaleNoBusinessMessage); return; }
    if (!settlement.valid) { setIssueProblem(settlement.message); return; }
    const check = wholesaleIssueInput(selected.id, lines, settlement.collectedCents);
    setIssueProblem('');
    if (!check.valid) { setIssueProblem(check.message); return; }
    pending.current = true;
    setBusy(true);
    try {
      const sale = await api.issue(check.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setIssued(sale);
      // The balance the API answered with is the business's live balance; the desk never
      // recomputes it locally after the write.
      setSelected(sale.business);
      setBusinessRevision(value => value + 1);
      setCatalogueRevision(value => value + 1);
    } catch (failure) {
      // A refusal writes nothing and the draft stays exactly as the operator built it.
      if (!alive()) return;
      if (failure instanceof WholesaleSalesAPIError) {
        const refusal: WholesaleSaleIssueRefusal = { code: failure.code,
          variantId: failure.variantId, businessId: failure.businessId };
        setIssueProblem(wholesaleIssueRefusalMessage(refusal, labelOfVariant(failure.variantId)));
      } else {
        setIssueProblem(wholesaleSalesErrorMessages.invalid_response);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => { issueAction.current = () => { void issueSale(); }; });
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.key === 'F2') { event.preventDefault(); businessSearchField.current?.focus(); }
      else if (event.key === 'F3') { event.preventDefault(); catalogueSearchField.current?.focus(); }
      else if (event.key === 'F4') { event.preventDefault(); collectedField.current?.focus(); }
      else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        issueAction.current();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  function newSale() {
    setIssued(null);
    setLines([]);
    setQuantityDrafts({});
    setLineProblems({});
    setCollected('');
    setIssueProblem('');
    setCatalogueIssue('');
    setCatalogueRevision(value => value + 1);
  }

  const firstBusiness = businessPageData && businesses.length > 0
    ? (businessPageData.page - 1) * businessPageData.page_size + 1 : 0;
  const lastBusiness = businessPageData && businesses.length > 0
    ? firstBusiness + businesses.length - 1 : 0;

  return <section className="point-of-sale wholesale-sale" aria-labelledby="wholesale-sale-title">
    <header className="pos-heading">
      <p className="wholesale-eyebrow">Almacén Central · Venta mayorista</p>
      <h1 id="wholesale-sale-title">Nueva venta mayorista</h1>
      <p>Se vende con el <strong>precio mayorista del Almacén</strong>, que ninguna sucursal ve ni cobra.
        El negocio sale del registro, no se escribe a mano. Lo que no se cobra hoy queda como deuda del
        negocio: <strong>sin vencimiento y sin bloquear la próxima venta</strong>.</p>
    </header>

    <section className="pos-panel" aria-labelledby="wholesale-business-step">
      <div className="pos-panel-head">
        <div>
          <span className="wholesale-step">Paso 1 · <kbd>F2</kbd></span>
          <h2 id="wholesale-business-step">¿A qué negocio?</h2>
        </div>
        <span className="pos-tag">{businessState.phase === 'ready'
          ? `${businessTotal} ${businessTotal === 1 ? 'negocio' : 'negocios'} en el registro`
          : 'Registro del Almacén'}</span>
      </div>
      <div className="wholesale-searchrow">
        <label>Buscar negocio por nombre, documento o teléfono
          <input ref={businessSearchField} type="search" value={businessSearch}
            placeholder="San Jorge, 1842905011, 3 344…" disabled={busy}
            onChange={event => { setBusinessPage(1); setBusinessSearch(event.target.value); }} />
        </label>
      </div>
      {businesses.length > 0 && <fieldset className="wholesale-picks" aria-label="Elegir el negocio de esta venta">
        {businesses.map(business => {
          const owing = moneyCents(business.balance) > 0n;
          return <button type="button" key={business.id} className="wholesale-pick"
            data-business-id={business.id} data-balance={business.balance}
            aria-pressed={selected?.id === business.id} disabled={busy || business.retired}
            onClick={() => pickBusiness(business)}>
            <b>{business.name}{business.retired ? ' · retirado' : ''}</b>
            <small>{wholesaleBusinessContactLine(business)}</small>
            <span className={'wholesale-saldo' + (owing ? ' due' : '')}>
              {owing ? `Debe ${formatMoney(moneyCents(business.balance))}` : 'Al día'}
            </span>
          </button>;
        })}
      </fieldset>}
      {businessState.phase === 'loading' && <p className="pos-message" role="status">Consultando el registro de negocios…</p>}
      {businessState.phase === 'error' && <p className="pos-message" role="alert">{businessState.problem}
        <button type="button" disabled={busy} onClick={() => setBusinessRevision(value => value + 1)}>Reintentar negocios</button></p>}
      {businessState.phase === 'ready' && businesses.length === 0
        && <p className="pos-message">Sin negocios para esta consulta.</p>}
      {businessPageData && businessPageData.total_businesses > businessPageData.page_size
        && <nav className="pager" aria-label="Paginación de negocios">
          <span className="range" aria-live="polite">Mostrando {firstBusiness}–{lastBusiness} de {businessTotal}</span>
          <div className="page-controls">
            <button type="button" disabled={busy || businessPage <= 1}
              onClick={() => setBusinessPage(value => Math.max(1, value - 1))}>Página anterior</button>
            <span className="current-page" aria-current="page">{businessPage}</span>
            <button type="button" disabled={busy || businessPage * businessPageData.page_size >= businessTotal}
              onClick={() => setBusinessPage(value => value + 1)}>Siguiente página</button>
          </div>
        </nav>}
      {selected !== null && <p className="wholesale-note" role="status">
        Vendés a <strong>{selected.name}</strong> · {wholesaleBusinessAddressLine(selected)} · arrastra{' '}
        <strong>{formatMoney(moneyCents(selected.balance))}</strong> de sus ventas anteriores, sin vencimiento.
        Eso no impide la venta de hoy: el papel va a decir lo que se cobra y lo que queda debiendo.
      </p>}
      <p className="pos-hint">La deuda del negocio no bloquea la venta: no hay vencimiento, no hay límite de
        crédito y solo queda el saldo. El negocio se elige del registro y nunca se escribe a mano.</p>
    </section>

    <div className="pos-layout">
      <div className="wholesale-left">
        <section className="pos-panel" aria-labelledby="wholesale-catalogue-step">
          <div className="pos-panel-head">
            <div>
              <span className="wholesale-step">Paso 2 · <kbd>F3</kbd></span>
              <h2 id="wholesale-catalogue-step">Baterías con precio mayorista</h2>
            </div>
            <span className="pos-tag">{catalogueState.phase === 'ready'
              ? `${catalogue.length} ${catalogue.length === 1 ? 'disponible' : 'disponibles'}` : 'Catálogo del Almacén'}</span>
          </div>
          <div className="wholesale-searchrow">
            <label>Buscar batería
              <input ref={catalogueSearchField} type="search" value={catalogueSearch}
                placeholder="Marca, modelo o capacidad" disabled={busy}
                onChange={event => setCatalogueSearch(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || event.ctrlKey || event.metaKey) return;
                  event.preventDefault();
                  if (catalogue.length > 0) addItem(catalogue[0]);
                }} />
            </label>
          </div>
          {catalogue.length > 0 && <div className="pos-table-wrap">
            <table className="wholesale-table">
              <caption>El precio unitario sale del catálogo mayorista y no se escribe en la venta.</caption>
              <thead><tr>
                <th scope="col">Batería</th><th scope="col" className="num">Precio mayorista</th>
                <th scope="col" className="num">En stock</th><th scope="col">Acción</th>
              </tr></thead>
              <tbody>{catalogue.map(item => {
                const label = wholesaleCatalogueLabel(item);
                return <tr key={item.variant_id} data-variant-id={item.variant_id}
                  data-unit-price={item.unit_price}>
                  <td><strong>{label}</strong><small>{wholesaleCatalogueDetail(item)}</small></td>
                  <td className="num price">{formatMoney(moneyCents(item.unit_price))}</td>
                  <td className="num">{item.available.toString()}</td>
                  <td><button type="button" disabled={busy || issued !== null || item.available < 1n}
                    aria-label={`Agregar ${label}`}
                    onClick={() => addItem(item)}>{item.available < 1n ? 'Sin stock' : 'Agregar'}</button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>}
          {catalogueIssue !== '' && <p role="alert" className="pos-banner">{catalogueIssue}</p>}
          {catalogueState.phase === 'loading' && <p className="pos-message" role="status">Consultando el catálogo mayorista…</p>}
          {catalogueState.phase === 'error' && <p className="pos-message" role="alert">{catalogueState.problem}
            <button type="button" disabled={busy} onClick={() => setCatalogueRevision(value => value + 1)}>Reintentar catálogo</button></p>}
          {catalogueState.phase === 'ready' && catalogue.length === 0
            && <p className="pos-message">Sin baterías con precio mayorista para esta consulta.</p>}
          <p className="pos-hint">Las baterías que no tienen precio mayorista no aparecen en esta lista: no son
            vendibles al por mayor. El stock que se descuenta es el del Almacén, nunca el de una sucursal.</p>
        </section>

        {issued === null && <section className="pos-panel" aria-labelledby="wholesale-cart-step">
          <div className="pos-panel-head">
            <div>
              <span className="wholesale-step">Paso 3</span>
              <h2 id="wholesale-cart-step">Venta en curso</h2>
            </div>
            <span className="pos-tag">{`${lines.length} ${lines.length === 1 ? 'línea' : 'líneas'} · ${units} `
              + `${units === 1 ? 'unidad' : 'unidades'}`}</span>
          </div>
          {lines.length === 0
            ? <p className="pos-message" role="status">Sin líneas todavía: agregá una batería del catálogo mayorista.</p>
            : <div className="pos-table-wrap">
              <table className="wholesale-table">
                <caption>El precio unitario no se edita: viene del catálogo mayorista. Sólo se cambia la
                  cantidad, y sale una línea por batería.</caption>
                <thead><tr>
                  <th scope="col">Batería</th><th scope="col">Cantidad</th>
                  <th scope="col" className="num">Precio unitario</th>
                  <th scope="col" className="num">Subtotal</th><th scope="col"><span className="sr-only">Quitar</span></th>
                </tr></thead>
                <tbody>{lines.map(line => {
                  const label = wholesaleCatalogueLabel(line.item);
                  const problem = lineProblems[line.item.variant_id];
                  return <tr key={line.item.variant_id} data-variant-id={line.item.variant_id}>
                    <td><strong>{label}</strong><small>{wholesaleCatalogueDetail(line.item)}</small></td>
                    <td><div className="pos-qty">
                      <button type="button" disabled={busy || issued !== null}
                        aria-label={`Restar una ${label}`}
                        onClick={() => stepQuantity(line, -1)}>−</button>
                      <input aria-label={`Cantidad de ${label}`} inputMode="numeric"
                        value={quantityDrafts[line.item.variant_id] ?? String(line.quantity)}
                        disabled={busy || issued !== null}
                        onChange={event => changeQuantity(line, event.target.value)} />
                      <button type="button" disabled={busy || issued !== null}
                        aria-label={`Sumar una ${label}`}
                        onClick={() => stepQuantity(line, 1)}>+</button>
                    </div>
                    {problem !== undefined && <p role="alert" className="wholesale-line-problem">{problem}</p>}</td>
                    <td className="num price">{formatMoney(moneyCents(line.item.unit_price))}
                      <small>del catálogo</small></td>
                    <td className="num">{formatMoney(wholesaleLineSubtotal(line))}</td>
                    <td><button type="button" className="pos-remove" disabled={busy || issued !== null}
                      aria-label={`Quitar ${label}`} onClick={() => dropLine(line)}>Quitar</button></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>}
          <p className="pos-hint">No hay garantía ni números de serie: la venta mayorista lleva cantidades.
            {' '}{wholesaleLineLimitMessage}</p>
        </section>}
      </div>

      <section className="pos-cart"
        aria-labelledby={issued === null ? 'wholesale-money-step' : 'wholesale-issued-step'}>
        {issued === null && <div className="pos-panel">
          <div className="pos-panel-head">
            <div>
              <span className="wholesale-step">Paso 4 · <kbd>F4</kbd></span>
              <h2 id="wholesale-money-step">Cobro de hoy</h2>
            </div>
            <span className="wholesale-doc">Número al emitir</span>
          </div>
          <dl className="pos-totals">
            <div className="pos-row wholesale-total"><dt>Total de la venta</dt>
              <dd className="pos-grand">{formatMoney(total)}</dd></div>
            <label className="wholesale-collected">Cobrado ahora en Bs
              <input ref={collectedField} inputMode="decimal" value={collected} disabled={busy || issued !== null}
                placeholder="0,00" aria-describedby="wholesale-debt-note"
                onChange={event => { setCollected(event.target.value); setIssueProblem(''); }} />
            </label>
            <div className="pos-row wholesale-debt"><dt>Queda a deber</dt>
              <dd>{settlement.valid ? formatMoney(settlement.debtCents) : '—'}</dd></div>
          </dl>
          <p className="pos-hint" id="wholesale-debt-note">Sin vencimiento. Se cobra cuando el negocio pague,
            por el monto que entregue. Cobrar cero es una venta a cuenta.</p>
          {selected !== null && settlement.valid && resultingBalance !== null && <dl className="wholesale-balance">
            <div><dt>Saldo que ya debía</dt><dd>{formatMoney(moneyCents(selected.balance))}</dd></div>
            <div><dt>Saldo con esta venta</dt><dd>{formatMoney(resultingBalance)}</dd></div>
          </dl>}
          <div className="wholesale-confirm">
            <button type="button" className="primary" disabled={!canIssue} onClick={() => void issueSale()}>
              Confirmar la venta y sacar el papel</button>
            <p className="pos-status" role="status">{status}</p>
            {!settlement.valid && <p className="pos-banner" role="alert">{settlement.message}</p>}
            {issueProblem !== '' && <p className="pos-banner" role="alert">{issueProblem}</p>}
          </div>
          <section className="wholesale-keys" aria-label="Atajos del mostrador">
            <span><kbd>F2</kbd> negocio</span><span><kbd>F3</kbd> batería</span>
            <span><kbd>↵</kbd> agregar</span><span><kbd>F4</kbd> cobrado</span>
            <span><kbd>Ctrl</kbd>+<kbd>↵</kbd> confirmar</span>
          </section>
          <p className="pos-hint">Esta venta no entra en la caja ni en las métricas de ninguna sucursal: es
            plata y stock del Almacén. El papel sale en Carta y dice que no es comprobante fiscal y que no
            lleva garantía.</p>
        </div>}
        {issued !== null && <div className="pos-issued">
          <h3 id="wholesale-issued-step">Venta emitida</h3>
          <span className="pos-issued-number">{issued.number}</span>
          <small>Total {formatMoney(moneyCents(issued.total))} · cobrado{' '}
            {formatMoney(moneyCents(issued.collected))} · queda a deber{' '}
            {formatMoney(moneyCents(issued.balance))}.</small>
          <small>{issued.business.name}: su saldo ahora es {formatMoney(moneyCents(issued.business.balance))}.</small>
          <div className="pos-issued-actions">
            <a className="pos-pdf" href={wholesalePaperPath(issued.id)} download>Descargar el papel</a>
            <button type="button" onClick={newSale}>Nueva venta</button>
          </div>
        </div>}
      </section>
    </div>
  </section>;
}
