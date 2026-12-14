import { useEffect, useMemo, useRef, useState } from 'react';
import TransferDate from '../../shared/TransferDate';
import Chip from '../../shared/ui/Chip';
import Message from '../../shared/ui/Message';
import CatalogThresholds from './CatalogThresholds';
import { CatalogPricesAPIError, createCatalogPricesAPI } from '../../domains/catalogPricesAPI';
import {
  branchTag, catalogAmountEntry, catalogKindColumns, catalogKindLabels, catalogKinds, catalogPricesDefaultPageSize,
  catalogPricesErrorMessages, catalogPricesListUnavailable, catalogPricesPageSizes, catalogWholesaleAbsenceLabel,
  formatCatalogMoney, polaritiesLabel, sharedPriceLabel, validateCatalogDestinations, wholesaleFailureMessage,
  type CatalogKind, type CatalogPriceResult, type CatalogPriceRow, type CatalogPricesErrorCode, type CatalogPricesPage,
  type WholesalePrice, type WholesalePriceResult,
} from '../../domains/catalogPricesModel';
import '../../shared/catalog-prices.css';

interface PricesState {
  readonly phase: 'loading' | 'ready' | 'error'; readonly page: CatalogPricesPage | null;
  /** The wholesale amounts of the page, by catalogue entry: its own collection, joined here. */
  readonly wholesale: ReadonlyMap<number, WholesalePrice | null>; readonly problem: string;
}
/** The unfolded row: which catalogue entry, and the draft its form currently holds. */
interface OpenRow { readonly entryId: number; readonly draft: Draft }
interface Draft {
  readonly min: string; readonly suggested: string; readonly checked: readonly number[];
  /** The wholesale amount and its destination box: unticked means untouched. */
  readonly wholesale: string; readonly wholesaleChecked: boolean;
}

export interface CatalogPricesProps {
  // The parent remounts this section per session fence, so a rotated session or
  // CSRF token can never publish a price block into a newer warehouse session.
  csrf: string;
  brands?: readonly string[];
  fetcher?: typeof globalThis.fetch;
}

// The row identity as the notice names it: brand and model of a battery, the free
// name of a product.
const rowLabel = (row: CatalogPriceRow) => row.kind === 'battery' ? `${row.brand} · ${row.model}` : row.name;
const branchWord = (count: number) => count === 1 ? 'sucursal' : 'sucursales';
const destinationWord = (count: number) => count === 1 ? 'destino' : 'destinos';
/**
 * The confirmation of one click: the pair of the branches that were written and the
 * wholesale amount when it was written, each only when it was actually sent.
 */
function applyNotice(label: string, branches: CatalogPriceResult | null,
  wholesale: WholesalePriceResult | null): string {
  let text = `Precios aplicados: ${label}`;
  if (branches !== null) {
    text += ` · mínimo ${formatCatalogMoney(branches.min_price)} · sugerido ${formatCatalogMoney(branches.suggested_price)}`
      + ` en ${branches.written} ${branchWord(branches.written)}`;
  }
  if (wholesale !== null) text += ` · mayorista ${formatCatalogMoney(wholesale.price)}`;
  return text + '.';
}

export default function CatalogPrices({ csrf, brands = [], fetcher = globalThis.fetch }: CatalogPricesProps) {
  const api = useMemo(() => createCatalogPricesAPI(fetcher), [fetcher]);
  // One page is one kind, chosen with the same two tabs the stock screens use.
  const [kind, setKind] = useState<CatalogKind>('battery');
  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [capacity, setCapacity] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(catalogPricesDefaultPageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<PricesState>({ phase: 'loading', page: null, wholesale: new Map(), problem: catalogPricesListUnavailable });
  const [open, setOpen] = useState<OpenRow | null>(null);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  const rowRefs = useRef(new Map<number, HTMLTableRowElement>());

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);

  // The page this matrix reads: the query it asks for, the wholesale collection joined to it by catalogue
  // entry and the generation that asked for the read again. A write replaces the answer, so the same query
  // is read under a new generation instead of being served from the one before; the read is described once
  // per query and generation -- never once per render -- so the effect below re-runs when a read is really
  // due and never on a repaint.
  const request = useMemo(() => ({
    query: { kind, search, brand, capacity, page: pageNumber, page_size: pageSize },
    // The wholesale amount is a collection of its own, warehouse-only, and only a battery page has one.
    wholesale: kind === 'battery'
      ? { search, brand, capacity, page: pageNumber, page_size: pageSize }
      : null,
    generation: revision,
  }), [kind, search, brand, capacity, pageNumber, pageSize, revision]);
  useEffect(() => {
    const controller = new AbortController();
    const alive = () => mounted.current && !controller.signal.aborted && !lifetime.current.signal.aborted;
    setState(current => ({ phase: 'loading', page: current.page, wholesale: current.wholesale, problem: catalogPricesListUnavailable }));
    void (async () => {
      try {
        const [page, amounts] = await Promise.all([
          api.list(request.query, controller.signal),
          // The wholesale amount is a collection of its own, warehouse-only, joined to
          // the matrix by catalogue entry: it never travels inside a branch payload.
          request.wholesale === null
            ? Promise.resolve(null)
            : api.wholesale(request.wholesale, controller.signal),
        ]);
        if (!alive()) return;
        const wholesale = new Map<number, WholesalePrice | null>(
          (amounts?.rows ?? []).map(row => [row.catalog_entry_id, row.wholesale_price] as const));
        setState({ phase: 'ready', page, wholesale, problem: '' });
      } catch (failure) {
        if (!alive()) return;
        const code: CatalogPricesErrorCode = failure instanceof CatalogPricesAPIError ? failure.code : 'invalid_response';
        const message = code === 'unauthenticated' ? catalogPricesErrorMessages.unauthenticated
          : code === 'forbidden' ? catalogPricesErrorMessages.forbidden : catalogPricesListUnavailable;
        setState({ phase: 'error', page: null, wholesale: new Map(), problem: message });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  const batteryTab = kind === 'battery';
  const page = state.page;
  const branches = page?.branches ?? [];
  const rows = page?.rows ?? [];
  const capacities = useMemo(() => {
    const present = [...new Set(rows.flatMap(row => row.kind === 'battery' ? [row.capacity_ah] : []))];
    if (capacity !== '' && !present.includes(capacity)) present.push(capacity);
    return present.sort((left, right) => Number(left) - Number(right));
  }, [rows, capacity]);
  const total = page?.total ?? 0;
  const firstRow = page && rows.length > 0 ? (page.page - 1) * page.page_size + 1 : 0;
  const lastRow = page && rows.length > 0 ? firstRow + rows.length - 1 : 0;
  const current = open === null ? null : rows.find(row => row.catalog_entry_id === open.entryId) ?? null;
  /**
   * The wholesale amount of one row, read from its own collection and joined by the
   * catalogue entry: the matrix payload never carries it, and a product never has one.
   */
  const wholesaleAmount = (row: CatalogPriceRow): WholesalePrice | null =>
    row.kind === 'battery' ? state.wholesale.get(row.catalog_entry_id) ?? null : null;

  /**
   * A tab is a new page: the unfolded draft and the battery-only filters of the other
   * kind never travel to it, because a product page refuses brand and capacity.
   */
  function chooseKind(next: CatalogKind) {
    if (busy || pending.current || next === kind) return;
    setOpen(null); setProblem(''); setNotice('');
    setSearch(''); setBrand(''); setCapacity(''); setPageNumber(1);
    setKind(next);
  }

  /** The draft an unfolded row starts with: its first persisted pair and the destinations it already reaches. */
  function draftFor(row: CatalogPriceRow, matrix: readonly { id: number }[], amount: WholesalePrice | null): Draft {
    const priced = matrix
      .map(branch_ => row.prices.find(price => price.branch_location_id === branch_.id))
      .filter((price): price is NonNullable<typeof price> => price !== undefined);
    const first = priced[0];
    return {
      min: first ? catalogAmountEntry(first.min_price) : '',
      suggested: first ? catalogAmountEntry(first.suggested_price) : '',
      checked: priced.map(price => price.branch_location_id),
      // One amount and nothing else: the box is ticked when — and only when — one is set.
      wholesale: amount ? catalogAmountEntry(amount.price) : '',
      wholesaleChecked: amount !== null,
    };
  }

  function toggle(row: CatalogPriceRow) {
    if (busy) return;
    setProblem(''); setNotice('');
    if (open?.entryId === row.catalog_entry_id) { setOpen(null); return; }
    setOpen({ entryId: row.catalog_entry_id, draft: draftFor(row, branches, wholesaleAmount(row)) });
  }
  function close(entryId: number) {
    if (busy) return;
    setOpen(null); setProblem('');
    // Cancelar returns the reader to the row it came from.
    rowRefs.current.get(entryId)?.focus();
  }
  function edit(patch: Partial<Draft>) {
    setProblem('');
    setOpen(current_ => current_ === null ? null : { ...current_, draft: { ...current_.draft, ...patch } });
  }
  function toggleBranch(branchId: number, checked: boolean) {
    if (!open) return;
    const next = checked ? [...open.draft.checked, branchId] : open.draft.checked.filter(id => id !== branchId);
    edit({ checked: next });
  }

  async function apply(row: CatalogPriceRow) {
    if (busy || pending.current || !open || open.entryId !== row.catalog_entry_id) return;
    // One click writes the ticked destinations: the pair of the branches and the
    // wholesale amount when its box is ticked. An unticked one is simply not sent.
    const validation = validateCatalogDestinations(row.catalog_entry_id, {
      min_price: open.draft.min, suggested_price: open.draft.suggested, branch_ids: open.draft.checked,
      wholesale_price: open.draft.wholesale, wholesale: open.draft.wholesaleChecked,
    });
    setNotice('');
    if (!validation.valid) { setProblem(validation.message); return; }
    const branchInput = validation.input.branches;
    const wholesaleInput = validation.input.wholesale;
    pending.current = true; setBusy(true); setProblem('');
    let branchesWritten = false;
    try {
      let branchResult: CatalogPriceResult | null = null;
      if (branchInput !== null) {
        branchResult = await api.apply(branchInput, csrf, lifetime.current.signal);
        if (!mounted.current || lifetime.current.signal.aborted) return;
        branchesWritten = true;
      }
      // The wholesale amount travels only through its own call: never inside the pair.
      let wholesaleResult: WholesalePriceResult | null = null;
      if (wholesaleInput !== null) {
        wholesaleResult = await api.setWholesale(wholesaleInput, csrf, lifetime.current.signal);
        if (!mounted.current || lifetime.current.signal.aborted) return;
      }
      setOpen(null);
      // Both collections are re-read so the chips and the amounts show what was written.
      setRevision(value => value + 1);
      setNotice(applyNotice(rowLabel(row), branchResult, wholesaleResult));
    } catch (failure) {
      if (!mounted.current || lifetime.current.signal.aborted) return;
      const code: CatalogPricesErrorCode = failure instanceof CatalogPricesAPIError ? failure.code : 'invalid_response';
      const retired = failure instanceof CatalogPricesAPIError ? failure.branchId : null;
      // The typed values stay in the draft: only the message — and, when the server
      // names a retired branch, that one checkbox — is replaced.
      if (branchInput === null) { setProblem(wholesaleFailureMessage(code, false)); return; }
      // The pair of the branches did reach them, so the matrix is re-read to show it.
      if (branchesWritten) {
        setRevision(value => value + 1);
        setProblem(wholesaleFailureMessage(code, true));
        return;
      }
      if (code === 'retired_branch' && retired !== null) {
        const named = branches.find(branch_ => branch_.id === retired);
        edit({ checked: open.draft.checked.filter(id => id !== retired) });
        setProblem(`La sucursal ${named ? named.name : `#${retired}`} fue retirada: quitala de la lista y volvé a intentar. No se escribió ningún precio.`);
        return;
      }
      setProblem(catalogPricesErrorMessages[code]);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const wholesale = current === null ? null : wholesaleAmount(current);
  const replaced = open === null || current === null ? 0 : open.draft.checked
    .filter(id => current.prices.some(price => price.branch_location_id === id)).length
    // The wholesale amount is one more destination, so a ticked box replaces one price too.
    + (open.draft.wholesaleChecked && wholesale !== null ? 1 : 0);
  const destinations = open === null ? 0 : open.draft.checked.length + (open.draft.wholesaleChecked ? 1 : 0);
  const latest = (row: CatalogPriceRow) => row.prices.reduce<(typeof row.prices)[number] | null>(
    (newest, price) => newest === null || Date.parse(price.updated_at) >= Date.parse(newest.updated_at) ? price : newest, null);
  const column = catalogKindColumns[kind];

  return <section className="catalog-prices" aria-labelledby="catalog-prices-title">
    <header className="catalog-heading">
      <small>ALMACÉN / CATÁLOGO</small>
      <h1 id="catalog-prices-title">Catálogo de precios</h1>
      <p>{batteryTab
        ? 'Cada batería guarda tres importes: el mínimo y el sugerido que reciben las sucursales y el mayorista para vender al por mayor a un negocio. En la misma fila se elige a qué destinos se aplican, y ventas por mayor es uno más de esa lista. Ninguna sucursal ve el importe mayorista.'
        : 'El Almacén define el precio mínimo y el sugerido de cada producto y elige a qué sucursales se les aplica. Cada sucursal mantiene sus propios valores.'}</p>
    </header>
    {/* One page is one kind: the same two tabs the stock screens already use. */}
    <div className="catalog-kinds" role="tablist" aria-label="Tipo de producto del catálogo de precios">
      {catalogKinds.map(option => <button type="button" key={option} role="tab" aria-selected={kind === option}
        disabled={busy} onClick={() => chooseKind(option)}>{catalogKindLabels[option]}</button>)}
    </div>
    <section className="catalog-panel" aria-labelledby="catalog-list-title" aria-busy={state.phase === 'loading'}>
      <div className="catalog-panel-head">
        <div>
          <h2 id="catalog-list-title">{catalogKindLabels[kind]}</h2>
          <p className="catalog-hint">{batteryTab
            ? `${total} ${total === 1 ? 'batería' : 'baterías'} · desplegá una batería para cargar o cambiar sus precios`
            : `${total} ${total === 1 ? 'producto' : 'productos'} · desplegá un producto para cargar o cambiar sus precios`}</p>
        </div>
        <span className="catalog-tag">{state.phase === 'ready' ? `${rows.length} en esta página` : 'Almacén'}</span>
      </div>
      {/* Marca y capacidad son filtros de batería: una página de productos no los nombra. */}
      <div className={batteryTab ? 'catalog-filters' : 'catalog-filters catalog-filters-single'}>
        <label htmlFor="catalog-search">{batteryTab ? 'Buscar marca o modelo' : 'Buscar nombre o dato del producto'}
          <input id="catalog-search" type="search" value={search}
            placeholder={batteryTab ? 'NS40ZL, TOYO' : 'Agua acidulada, 5 L'} disabled={busy}
            onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
        </label>
        {batteryTab && <label htmlFor="catalog-brand">Marca
          <select id="catalog-brand" value={brand} onChange={event => { setPageNumber(1); setBrand(event.target.value); }}>
            <option value="">Todas</option>
            {brands.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>}
        {batteryTab && <label htmlFor="catalog-capacity">Capacidad
          <select id="catalog-capacity" value={capacity} onChange={event => { setPageNumber(1); setCapacity(event.target.value); }}>
            <option value="">Todas</option>
            {capacities.map(value => <option key={value} value={value}>{value} Ah</option>)}
          </select>
        </label>}
      </div>
      {rows.length > 0 && <div className="catalog-table-wrap">
        <table className="catalog-table">
          <caption className="sr-only">{batteryTab
            ? 'Baterías del catálogo de precios, con sus polaridades, sus sucursales y su última actualización'
            : 'Otros productos del catálogo de precios, con sus sucursales y su última actualización'}</caption>
          <thead><tr>
            <th scope="col">{column}</th><th scope="col">Sucursales con precio</th>
            <th scope="col">Última actualización</th><th scope="col">Acción</th>
          </tr></thead>
          <tbody>{rows.map(row => {
            const expanded = open?.entryId === row.catalog_entry_id;
            const detailId = `catalog-detail-${row.catalog_entry_id}`;
            const rowId = `catalog-row-${row.catalog_entry_id}`;
            const updated = latest(row);
            return [
              <tr key={`row-${row.catalog_entry_id}`} id={rowId} className="catalog-row" tabIndex={0}
                aria-expanded={expanded} aria-controls={detailId}
                ref={element => { if (element) rowRefs.current.set(row.catalog_entry_id, element); else rowRefs.current.delete(row.catalog_entry_id); }}
                onClick={() => toggle(row)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault(); toggle(row);
                }}>
                <td data-label={column}>{row.kind === 'battery'
                  ? <><strong>{row.brand} {row.model}</strong><small>{row.capacity_ah} Ah · {polaritiesLabel(row.polarities)}</small></>
                  : <><strong>{row.name}</strong><small>{row.detail}</small></>}</td>
                <td data-label="Sucursales con precio"><div className="catalog-chips">{branches.map(branch_ => {
                  const price = row.prices.find(entry => entry.branch_location_id === branch_.id);
                  return price
                    ? <Chip key={branch_.id} tone="ok" title={`${branch_.name}: mínimo ${formatCatalogMoney(price.min_price)} · sugerido ${formatCatalogMoney(price.suggested_price)}`}>{branchTag(branch_.name)}</Chip>
                    : <Chip key={branch_.id} tone="short" title={`${branch_.name}: sin precio`}>{branchTag(branch_.name)} sin precio</Chip>;
                })}</div></td>
                <td data-label="Última actualización">{updated
                  ? <><TransferDate value={updated.updated_at} />{updated.updated_by_display_name !== ''
                    && <small>{updated.updated_by_display_name}</small>}</>
                  : <small>Sin precio cargado</small>}</td>
                <td data-label="Acción"><span className="catalog-openaction">{expanded ? 'Cerrar −' : 'Desplegar +'}</span></td>
              </tr>,
              <tr key={`detail-${row.catalog_entry_id}`} id={detailId} className="catalog-detail" hidden={!expanded}>
                <td colSpan={4}>{expanded && open && current !== null && current.catalog_entry_id === row.catalog_entry_id &&
                  <div className="catalog-detail-inner">
                    <header>
                      <div>
                        <h3>{row.kind === 'battery' ? `Precios de ${row.brand} ${row.model}` : `Precios de ${row.name}`}</h3>
                        <p>{row.kind === 'battery'
                          ? <>{row.capacity_ah} Ah · {polaritiesLabel(row.polarities)}
                            {row.cells.length > 0 && ` · ${row.cells.length} ${row.cells.length === 1 ? 'celda de origen' : 'celdas de origen'} (${row.cells.join(', ')})`}</>
                          : row.detail}</p>
                      </div>
                      <span className="catalog-tag">{row.kind === 'battery' ? 'Mínimo, sugerido y mayorista' : 'Mínimo y sugerido por sucursal'}</span>
                    </header>
                    {/* A product has no polarity, so the shared-price line has nothing to say. */}
                    {row.kind === 'battery' && <p className="catalog-shared">{sharedPriceLabel(row.polarities)}</p>}
                    <div className="catalog-form">
                      <div>
                        <div className={row.kind === 'battery' ? 'catalog-pair catalog-pair-three' : 'catalog-pair'}>
                          <label htmlFor={`catalog-min-${row.catalog_entry_id}`}>Precio mínimo de venta
                            <input id={`catalog-min-${row.catalog_entry_id}`} inputMode="decimal" value={open.draft.min}
                              aria-describedby={`catalog-amounts-${row.catalog_entry_id}`} disabled={busy}
                              onChange={event => edit({ min: event.target.value })} />
                          </label>
                          <label htmlFor={`catalog-suggested-${row.catalog_entry_id}`}>Precio sugerido de venta
                            <input id={`catalog-suggested-${row.catalog_entry_id}`} inputMode="decimal" value={open.draft.suggested}
                              aria-describedby={`catalog-amounts-${row.catalog_entry_id}`} disabled={busy}
                              onChange={event => edit({ suggested: event.target.value })} />
                          </label>
                          {/* The third amount is the warehouse's own: a battery is the unit, not a branch. */}
                          {row.kind === 'battery' && <div className="catalog-amount">
                            <label htmlFor={`catalog-wholesale-${row.catalog_entry_id}`}>Precio mayorista
                              <input id={`catalog-wholesale-${row.catalog_entry_id}`} inputMode="decimal" placeholder="—"
                                value={open.draft.wholesale} disabled={busy}
                                aria-describedby={`catalog-wholesale-hint-${row.catalog_entry_id}`}
                                onChange={event => edit({ wholesale: event.target.value })} />
                            </label>
                            <span className="catalog-field-mark">Sólo el Almacén</span>
                          </div>}
                        </div>
                        <p id={`catalog-amounts-${row.catalog_entry_id}`} className="catalog-hint">Montos con dos decimales. El sugerido nunca puede quedar por debajo del mínimo: por debajo del mínimo la sucursal no puede vender.</p>
                        {row.kind === 'battery' && <p id={`catalog-wholesale-hint-${row.catalog_entry_id}`} className="catalog-hint">
                          El mayorista no tiene piso ni se compara con el precio de ninguna sucursal: lo decide el Almacén. Ninguna sucursal lo ve.</p>}
                      </div>
                      <div>
                        <fieldset className="catalog-branches">
                          <legend>Destinos a los que se aplica este precio</legend>
                          {/* Ventas por mayor is one more destination, first in the list, drawn like a branch. */}
                          {row.kind === 'battery' && <label className="catalog-branch">
                            <input type="checkbox" checked={open.draft.wholesaleChecked} disabled={busy}
                              aria-label="Aplicar a ventas por mayor"
                              onChange={event => edit({ wholesaleChecked: event.target.checked })} />
                            <span><strong>Ventas por mayor</strong><small>sólo el Almacén</small></span>
                            <span className="catalog-branch-values">{wholesale
                              ? <span>{formatCatalogMoney(wholesale.price)}</span>
                              : <span>{catalogWholesaleAbsenceLabel}</span>}</span>
                          </label>}
                          {branches.map(branch_ => {
                            const price = row.prices.find(entry => entry.branch_location_id === branch_.id);
                            const checked = open.draft.checked.includes(branch_.id);
                            return <label key={branch_.id} className="catalog-branch">
                              <input type="checkbox" checked={checked} disabled={busy} aria-label={`Aplicar a ${branch_.name}`}
                                onChange={event => toggleBranch(branch_.id, event.target.checked)} />
                              <span><strong>{branch_.name}</strong><small>activo</small></span>
                              <span className="catalog-branch-values">{price
                                ? <><span>{`mín ${formatCatalogMoney(price.min_price)}`}</span><span>{`sug ${formatCatalogMoney(price.suggested_price)}`}</span></>
                                : <span>sin precio</span>}</span>
                            </label>;
                          })}
                        </fieldset>
                        <div className="catalog-note">
                          <strong>{replaced === 0
                            ? 'No se reemplaza ningún precio existente.'
                            : `Se van a reemplazar ${replaced} ${replaced === 1 ? 'precio existente' : 'precios existentes'}.`}</strong>{' '}
                          {row.kind === 'battery'
                            ? 'Las destinaciones sin tildar no se tocan, igual que las sucursales: si destildás ventas por mayor, su precio queda donde está. Un precio mayorista se reemplaza, nunca se borra.'
                            : 'Las sucursales sin tildar no se tocan: las que hoy tienen precio quedan con este par mínimo/sugerido.'}
                        </div>
                        <div className="catalog-actions">
                          <button type="button" className="catalog-cancel" disabled={busy}
                            onClick={() => close(row.catalog_entry_id)}>Cancelar</button>
                          <button type="button" className="primary" disabled={busy}
                            onClick={() => void apply(row)}>{`Aplicar a ${destinations} ${destinationWord(destinations)}`}</button>
                        </div>
                        {problem !== '' && <Message tone="problem">{problem}</Message>}
                      </div>
                    </div>
                  </div>}
                </td>
              </tr>,
            ];
          })}</tbody>
        </table>
      </div>}
      {state.phase === 'loading' && <Message tone="loading">Consultando el catálogo de precios…</Message>}
      {state.phase === 'error' && <Message tone="loadFailure">{state.problem}
        <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar catálogo</button></Message>}
      {state.phase === 'ready' && rows.length === 0
        && <Message tone="plain">{batteryTab ? 'Sin baterías para esta consulta.' : 'Sin productos para esta consulta.'}</Message>}
      <nav className="pager" aria-label="Paginación del catálogo de precios">
        <span className="range" aria-live="polite">{page
          ? <>Mostrando <strong>{firstRow}–{lastRow}</strong> de <strong>{total}</strong> {batteryTab ? 'baterías' : 'productos'}</>
          : 'Sin resultados cargados.'}</span>
        <div className="page-controls">
          <label htmlFor="catalog-page-size">{batteryTab ? 'Baterías por página' : 'Productos por página'}</label>
          <select id="catalog-page-size" value={pageSize} disabled={busy}
            onChange={event => {
              const next = Number(event.target.value);
              if (catalogPricesPageSizes.includes(next)) { setPageNumber(1); setPageSize(next); }
            }}>{catalogPricesPageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select>
          <button type="button" disabled={busy || pageNumber <= 1} onClick={() => setPageNumber(value => Math.max(1, value - 1))}>Anterior página</button>
          <span className="current-page" aria-current="page">{pageNumber}</span>
          <button type="button" disabled={busy || page === null || pageNumber * pageSize >= total}
            onClick={() => setPageNumber(value => value + 1)}>Siguiente página</button>
        </div>
      </nav>
      <Message tone="notice">{notice}</Message>
      <p className="catalog-hint">{batteryTab
        ? 'Una fila por batería y un solo precio para sus polaridades. El formulario se despliega debajo de la fila elegida y se cierra con Cancelar.'
        : 'Una fila por producto y un solo par de precios por sucursal. El formulario se despliega debajo de la fila elegida y se cierra con Cancelar.'}</p>
    </section>
    {/* El umbral es global y del catálogo: es un bloque de esta sección, con su propio
        número de baterías y de otros productos, y nunca una pantalla ni una ruta nueva. */}
    <CatalogThresholds csrf={csrf} fetcher={fetcher} />
  </section>;
}
