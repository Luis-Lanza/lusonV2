import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createSuppliersAPI, SuppliersAPIError } from './catalogSuppliersAPI';
import {
  canonicalSupplierOffers, supplierCatalogUnavailable, supplierDraftOf, supplierEntryDetail,
  supplierEntryLabel, supplierKindLabel, supplierOffersLabel, supplierOffersMessage, supplierStateLabel,
  suppliersDefaultPageSize, suppliersErrorMessages, suppliersListUnavailable, suppliersPageSizes,
  supplierOffersUnavailable, validateSupplierDraft,
  type SupplierCatalogEntry, type SupplierKind, type SupplierListPage, type SupplierListRow,
  type SuppliersErrorCode,
} from './catalogSuppliersModel';
import Chip from '../../shared/ui/Chip';
import ConfirmModal from '../../shared/ui/ConfirmModal';
import Drawer from '../../shared/ui/Drawer';
import Message from '../../shared/ui/Message';
import Pager from '../../shared/ui/Pager';
// The catalogue's own layout, tokens and 44px targets: this screen adds no colour
// and no new spacing, so it reuses the price screen's sheet instead of a new one.
import '../../shared/catalog-prices.css';

interface ListState { readonly phase: 'loading' | 'ready' | 'error'; readonly page: SupplierListPage | null; readonly problem: string }
/** One read of a set of catalogue entries: the entries, or the reason they were not read. */
interface EntriesState {
  readonly phase: 'loading' | 'ready' | 'error';
  readonly entries: readonly SupplierCatalogEntry[]; readonly problem: string;
}
/** One read of a page of the assignable catalogue: entries, total and problem. */
interface CatalogState extends EntriesState { readonly total: number }
/** The drafted supplier of the create drawer. */
interface CreateDraft { readonly name: string; readonly contact: string }
/** The editor of one listed supplier: the complete identity it will write. */
interface EditDraft { readonly id: number; readonly name: string; readonly contact: string }
/** The confirmation of a retirement: one way, so it names the supplier it retires. */
interface RetireDraft { readonly id: number; readonly name: string }
/** The selected supplier whose offer set is being edited. */
interface AssignDraft { readonly id: number; readonly name: string; readonly contact: string }

const errorMessages = suppliersErrorMessages;
const kindOptions = [['', 'Todos'], ['battery', 'Baterías'], ['other', 'Otros productos']] as const;
const statusOptions = [['', 'Todos'], ['active', 'Activo'], ['retired', 'Retirado']] as const;

/** A refusal that concerns the whole read keeps the screen's own words. */
function readProblem(failure: unknown, fallback: string): string {
  const code: SuppliersErrorCode = failure instanceof SuppliersAPIError ? failure.code : 'invalid_response';
  if (code === 'unauthenticated' || code === 'forbidden') return errorMessages[code];
  return fallback;
}
const entriesLabel = (count: number) => count === 1 ? '1 producto' : `${count} productos`;
const entriesTag = (count: number) => count === 1 ? '1 entrada' : `${count} entradas`;

export interface CatalogSuppliersProps {
  // The shell remounts this section per session fence, exactly like the price and
  // other-products screens, so a rotated session or CSRF token can never publish a
  // supplier into a newer one.
  csrf: string;
  fetcher?: typeof globalThis.fetch;
}

/**
 * The editor of the complete offer set of one supplier: assigned entries first, then
 * the available catalogue with its own search, type filter and pager. Every row
 * toggles the assignment locally and the whole set is written once, as one `PUT`.
 */
function OfferEditor({ name, busy, assigned, catalog, search, kind, page, pageSize, problem,
  onSearch, onKind, onPage, onPageSize, onToggle, onSave, onRetryAssigned, onRetryCatalog }: {
  name: string; busy: boolean; assigned: EntriesState; catalog: CatalogState;
  search: string; kind: '' | SupplierKind; page: number; pageSize: number; problem: string;
  onSearch: (value: string) => void; onKind: (value: '' | SupplierKind) => void;
  onPage: (value: number) => void; onPageSize?: (value: number) => void;
  onToggle: (entry: SupplierCatalogEntry) => void;
  onSave: (event?: FormEvent) => void; onRetryAssigned: () => void; onRetryCatalog: () => void;
}) {
  const assignedIDs = new Set(assigned.entries.map(entry => entry.catalog_entry_id));
  // The available section lists only what is not already assigned, so the same entry
  // never appears in both lists and unassigning moves it straight back.
  const available = catalog.entries.filter(entry => !assignedIDs.has(entry.catalog_entry_id));
  const catalogFirst = catalog.total === 0 ? 0 : (page - 1) * pageSize + 1;
  const catalogLast = catalog.total === 0 ? 0 : Math.min(page * pageSize, (page - 1) * pageSize + catalog.entries.length);
  return <form aria-label={`Productos que ofrece ${name}`} aria-busy={busy} onSubmit={event => onSave(event)}>
    <p className="catalog-hint">Guardar reemplaza el conjunto completo de productos que ofrece el proveedor. Quitar un producto no borra los ingresos ya registrados: los documentos que lo nombran se siguen leyendo igual.</p>
    <p className="catalog-status" role="status">{`Productos asignados: ${assigned.entries.length}`}</p>
    <div className="catalog-offer-sections">
      <section className="catalog-offer-section" aria-labelledby="catalog-suppliers-assigned-title">
        <div className="catalog-offer-section-head">
          <h3 id="catalog-suppliers-assigned-title">Asignados</h3>
          <span className="catalog-tag">{entriesLabel(assigned.entries.length)}</span>
        </div>
        {assigned.phase === 'loading' && <Message tone="loading">Consultando los productos que ofrece el proveedor…</Message>}
        {assigned.phase === 'error' && <Message tone="loadFailure">{assigned.problem}
          <button type="button" disabled={busy} onClick={onRetryAssigned}>Reintentar productos del proveedor</button></Message>}
        {assigned.phase === 'ready' && <fieldset className="catalog-offer-list catalog-offer-group" aria-label="Productos asignados">
          {assigned.entries.length === 0 && <p className="catalog-hint">Sin productos asignados todavía.</p>}
          {assigned.entries.map(entry => <label key={entry.catalog_entry_id} className="catalog-offer-row">
            <input type="checkbox" checked disabled={busy}
              aria-label={`Ofrecer ${supplierEntryLabel(entry)}`} onChange={() => onToggle(entry)} />
            <span className="catalog-offer-name"><strong>{supplierEntryLabel(entry)}</strong>
              <small>{supplierEntryDetail(entry)}</small></span>
          </label>)}
        </fieldset>}
      </section>
      <section className="catalog-offer-section" aria-labelledby="catalog-suppliers-available-title">
        <div className="catalog-offer-section-head">
          <h3 id="catalog-suppliers-available-title">Catálogo disponible</h3>
          <span className="catalog-tag">{catalog.phase === 'ready' ? entriesTag(catalog.total) : 'Catálogo'}</span>
        </div>
        <div className="catalog-filters catalog-offer-filters">
          <label htmlFor="catalog-suppliers-entry-search">Buscar en el catálogo
            <input id="catalog-suppliers-entry-search" type="search" value={search} placeholder="Willard 12N24"
              disabled={busy} onChange={event => onSearch(event.target.value)} />
          </label>
          <label htmlFor="catalog-suppliers-entry-kind">Tipo de producto
            <select id="catalog-suppliers-entry-kind" value={kind} disabled={busy}
              onChange={event => onKind(event.target.value === 'battery' || event.target.value === 'other'
                ? event.target.value : '')}>
              {kindOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        {catalog.phase === 'loading' && <Message tone="loading">Consultando el catálogo asignable…</Message>}
        {catalog.phase === 'error' && <Message tone="loadFailure">{catalog.problem}
          <button type="button" disabled={busy} onClick={onRetryCatalog}>Reintentar catálogo</button></Message>}
        {catalog.phase === 'ready' && <fieldset className="catalog-offer-list catalog-offer-group" aria-label="Productos disponibles para asignar">
          {available.length === 0 && <p className="catalog-hint">Sin productos para esta consulta.</p>}
          {available.map(entry => <label key={entry.catalog_entry_id} className="catalog-offer-row">
            <input type="checkbox" checked={false} disabled={busy}
              aria-label={`Ofrecer ${supplierEntryLabel(entry)}`} onChange={() => onToggle(entry)} />
            <span className="catalog-offer-name"><strong>{supplierEntryLabel(entry)}</strong>
              <small>{supplierEntryDetail(entry)}</small></span>
          </label>)}
        </fieldset>}
        <Pager ariaLabel="Paginación del catálogo del proveedor" rowsLabel="Resultados por página"
          id="catalog-suppliers-entry-page-size" unit={{ one: 'entrada', many: 'entradas' }}
          ready={catalog.phase === 'ready'} pageNumber={page} pageSize={pageSize} pageSizes={suppliersPageSizes}
          total={catalog.total} firstRow={catalogFirst} lastRow={catalogLast} busy={busy}
          setPageNumber={value => onPage(typeof value === 'function' ? value(page) : value)}
          setPageSize={value => {
            const next = typeof value === 'function' ? value(pageSize) : value;
            if (suppliersPageSizes.includes(next)) onPageSize?.(next);
          }} />
      </section>
    </div>
    {problem !== '' && <Message tone="problem">{problem}</Message>}
  </form>;
}

export default function CatalogSuppliers({ csrf, fetcher = globalThis.fetch }: CatalogSuppliersProps) {
  const api = useMemo(() => createSuppliersAPI(fetcher), [fetcher]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | 'active' | 'retired'>('');
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(suppliersDefaultPageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ListState>({ phase: 'loading', page: null, problem: suppliersListUnavailable });
  const [createOpen, setCreateOpen] = useState(false);
  const [create, setCreate] = useState<CreateDraft>({ name: '', contact: '' });
  const [edit, setEdit] = useState<EditDraft | null>(null);
  const [retire, setRetire] = useState<RetireDraft | null>(null);
  const [assigning, setAssigning] = useState<AssignDraft | null>(null);
  const [assigned, setAssigned] = useState<EntriesState>({ phase: 'loading', entries: [], problem: '' });
  const [catalogState, setCatalogState] = useState<CatalogState>({ phase: 'loading', entries: [], total: 0, problem: '' });
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogKind, setCatalogKind] = useState<'' | SupplierKind>('');
  const [catalogPageNumber, setCatalogPageNumber] = useState(1);
  const [catalogPageSize, setCatalogPageSize] = useState(suppliersDefaultPageSize);
  const [assignedRevision, setAssignedRevision] = useState(0);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [createProblem, setCreateProblem] = useState('');
  const [editProblem, setEditProblem] = useState('');
  const [listProblem, setListProblem] = useState('');
  const [assignProblem, setAssignProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [retireFocus, setRetireFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  const listTitleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);
  // Every handler checks the same fence: a reply from an aborted or replaced mount
  // never mutates the state of the session that is reading now.
  const alive = () => mounted.current && !lifetime.current.signal.aborted;
  useEffect(() => {
    if (!retireFocus || retire !== null) return;
    listTitleRef.current?.focus();
    setRetireFocus(false);
  }, [retireFocus, retire]);

  // The page this listing reads: the query it asks for and the generation that asked for it again. A
  // write replaces the answer, so the same query is asked under a new generation instead of being served
  // from the one before; the read is described once per query and generation -- never once per render --
  // so the effect below re-runs when a read is really due and never on a repaint.
  const request = useMemo(() => ({
    query: { search, status, page: pageNumber, page_size: pageSize }, generation: revision,
  }), [search, status, pageNumber, pageSize, revision]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setState(previous => ({ phase: 'loading', page: previous.page, problem: suppliersListUnavailable }));
    void (async () => {
      try {
        const page = await api.list(request.query, controller.signal);
        if (!current()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setState({ phase: 'error', page: null, problem: readProblem(failure, suppliersListUnavailable) });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  // The assigned set is read from the supplier itself: the listing publishes the
  // count, never the entries. The supplier on screen and the generation that asked for it again are the
  // whole identity of this read, so opening a supplier -- even the one already open -- is a new read.
  const assignedRequest = useMemo(() => ({ assigning, generation: assignedRevision }), [assigning, assignedRevision]);
  useEffect(() => {
    const current = assignedRequest.assigning;
    if (current === null) { setAssigned({ phase: 'loading', entries: [], problem: '' }); return; }
    const controller = new AbortController();
    const active = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setAssigned({ phase: 'loading', entries: [], problem: supplierOffersUnavailable });
    void (async () => {
      try {
        const detail = await api.detail(current.id, controller.signal);
        if (!active()) return;
        setAssigned({ phase: 'ready', entries: detail.offers, problem: '' });
      } catch (failure) {
        if (!active()) return;
        setAssigned({ phase: 'error', entries: [], problem: readProblem(failure, supplierOffersUnavailable) });
      }
    })();
    return () => controller.abort();
  }, [api, assignedRequest]);

  // What can be assigned is the active catalogue, filtered by kind, search and page,
  // ordered assigned-first by the supplier_id hint: the screen never offers a retired entry.
  const catalogRequest = useMemo(() => ({
    assigning,
    query: {
      kind: catalogKind, search: catalogSearch, page: catalogPageNumber, page_size: catalogPageSize,
      supplier_id: assigning === null ? undefined : assigning.id,
    },
    generation: catalogRevision,
  }), [assigning, catalogKind, catalogSearch, catalogPageNumber, catalogPageSize, catalogRevision]);
  useEffect(() => {
    if (catalogRequest.assigning === null) return;
    const controller = new AbortController();
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setCatalogState({ phase: 'loading', entries: [], total: 0, problem: supplierCatalogUnavailable });
    void (async () => {
      try {
        const page = await api.catalog(catalogRequest.query, controller.signal);
        if (!current()) return;
        setCatalogState({ phase: 'ready', entries: page.entries, total: page.total_entries, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setCatalogState({ phase: 'error', entries: [], total: 0,
          problem: readProblem(failure, supplierCatalogUnavailable) });
      }
    })();
    return () => controller.abort();
  }, [api, catalogRequest]);

  const page = state.page;
  const rows = page?.rows ?? [];
  const total = page?.total_suppliers ?? 0;
  const firstRow = page && rows.length > 0 ? (page.page - 1) * page.page_size + 1 : 0;
  const lastRow = page && rows.length > 0 ? firstRow + rows.length - 1 : 0;
  const editingRow = edit === null ? null : rows.find(row => row.id === edit.id) ?? null;
  const editLabel = editingRow !== null ? editingRow.name : edit?.name ?? '';
  const filtersActive = search !== '' || status !== '';
  const emptyMessage = filtersActive
    ? 'Sin proveedores para esta consulta. Los filtros actuales no devuelven proveedores; se limpian con un botón y la tabla vuelve a la página 1.'
    : 'Sin proveedores para esta página.';

  function refused(failure: unknown): string {
    const code: SuppliersErrorCode = failure instanceof SuppliersAPIError ? failure.code : 'invalid_response';
    return errorMessages[code];
  }
  // Only one drawer or modal can be open at a time: opening another closes the previous.
  function clearPanels() {
    setEdit(null); setRetire(null); setAssigning(null);
    setEditProblem(''); setAssignProblem(''); setListProblem(''); setNotice('');
  }
  function clearFilters() {
    if (busy || pending.current) return;
    setSearch(''); setStatus(''); setPageNumber(1);
  }
  function openCreate(trigger: HTMLButtonElement) {
    if (busy || pending.current) return;
    trigger.focus();
    clearPanels();
    setCreate({ name: '', contact: '' }); setCreateProblem('');
    setCreateOpen(true);
  }
  function closeCreate() {
    if (busy) return;
    setCreateOpen(false); setCreateProblem('');
  }
  function openEdit(row: SupplierListRow, trigger: HTMLButtonElement) {
    if (busy || pending.current || row.retired) return;
    trigger.focus();
    clearPanels();
    setCreateOpen(false);
    const draft = supplierDraftOf(row);
    setEdit({ id: row.id, name: draft.name, contact: draft.contact });
  }
  function closeEditor() {
    if (busy) return;
    setEdit(null); setEditProblem('');
  }
  function openRetire(row: SupplierListRow, trigger: HTMLButtonElement) {
    if (busy || pending.current || row.retired) return;
    trigger.focus();
    clearPanels();
    setCreateOpen(false);
    setRetire({ id: row.id, name: row.name });
  }
  function closeRetire() {
    if (busy) return;
    setRetire(null);
  }
  function openOffers(row: SupplierListRow, trigger: HTMLButtonElement) {
    if (busy || pending.current || row.retired) return;
    trigger.focus();
    clearPanels();
    setCreateOpen(false);
    // Every opening starts from the whole catalogue again.
    setCatalogSearch(''); setCatalogKind(''); setCatalogPageNumber(1);
    setCatalogPageSize(suppliersDefaultPageSize);
    setAssigning({ id: row.id, name: row.name, contact: row.contact });
  }
  function closeAssign() {
    if (busy) return;
    setAssigning(null); setAssignProblem('');
  }

  async function createSupplier(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current || !alive()) return;
    const validation = validateSupplierDraft(create);
    setNotice(''); setListProblem(''); setCreateProblem('');
    if (!validation.valid) { setCreateProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const record = await api.create(validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setCreate({ name: '', contact: '' });
      setCreateOpen(false);
      setNotice(`Proveedor #${record.id} creado: ${record.name}.`);
      // Never assume the result: the list is read again.
      setRevision(value => value + 1);
    } catch (failure) {
      // The draft stays exactly as it was typed.
      if (alive()) setCreateProblem(refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function saveEdit(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current || !alive() || edit === null) return;
    const validation = validateSupplierDraft({ name: edit.name, contact: edit.contact });
    setNotice(''); setEditProblem('');
    if (!validation.valid) { setEditProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const record = await api.edit(edit.id, validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setEdit(null);
      setNotice(`Proveedor #${record.id} actualizado: ${record.name}.`);
      setRevision(value => value + 1);
    } catch (failure) {
      if (alive()) setEditProblem(refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function retireSupplier(id: number) {
    if (pending.current || !alive() || retire === null || retire.id !== id) return;
    pending.current = true; setBusy(true); setNotice(''); setListProblem('');
    try {
      await api.retire(id, csrf, lifetime.current.signal);
      if (!alive()) return;
      setRetire(null);
      setRetireFocus(true);
      // A 204 is the retirement itself: the supplier is gone from the editable list
      // before the listing is read again. Retirement is one way: nothing restores it.
      setState(current => current.page === null ? current : {
        ...current,
        page: { ...current.page, rows: current.page.rows.filter(row => row.id !== id) },
      });
      setNotice(`Proveedor #${id} retirado. Deja de estar disponible en Ingresos y sus documentos ya registrados se siguen leyendo.`);
      setRevision(value => value + 1);
    } catch (failure) {
      // The confirmation closes so the operator reads the reason before retrying.
      if (alive()) { setRetire(null); setListProblem(refused(failure)); }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function toggleOffer(entry: SupplierCatalogEntry) {
    if (busy) return;
    setAssignProblem('');
    setAssigned(current => {
      if (current.phase !== 'ready') return current;
      const assigned = current.entries.some(held => held.catalog_entry_id === entry.catalog_entry_id);
      return { phase: 'ready', problem: '', entries: assigned
        ? current.entries.filter(held => held.catalog_entry_id !== entry.catalog_entry_id)
        : [...current.entries, entry] };
    });
  }

  async function saveOffers(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current || !alive() || assigning === null || assigned.phase !== 'ready') return;
    let ids: readonly number[];
    try { ids = canonicalSupplierOffers(assigned.entries.map(entry => entry.catalog_entry_id)); }
    catch { setAssignProblem(supplierOffersMessage); return; }
    setNotice(''); setListProblem(''); setAssignProblem('');
    pending.current = true; setBusy(true);
    try {
      const detail = await api.saveOffers(assigning.id, ids, csrf, lifetime.current.signal);
      if (!alive()) return;
      setAssigned({ phase: 'ready', entries: detail.offers, problem: '' });
      setNotice(`Proveedor #${detail.id} actualizado: ofrece ${supplierOffersLabel(detail.offers.length)}.`);
      // The echo is the new set; the supplier is read again to confirm what it offers.
      setAssignedRevision(value => value + 1);
    } catch (failure) {
      // The selected set stays as the operator left it.
      if (alive()) setAssignProblem(refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="catalog-prices" aria-labelledby="catalog-suppliers-title">
    <header className="catalog-heading catalog-prices-heading catalog-suppliers-heading">
      <div className="catalog-prices-heading-copy">
        <small>ALMACÉN / CATÁLOGO</small>
        <h1 id="catalog-suppliers-title">Proveedores del almacén</h1>
        <p>El Almacén crea, edita y retira sus proveedores y les asigna los productos del catálogo que ofrecen. Un proveedor retirado deja de estar disponible en Ingresos y sus documentos ya registrados se siguen leyendo.</p>
      </div>
      <button type="button" className="primary catalog-suppliers-create" disabled={busy}
        onClick={event => openCreate(event.currentTarget)}>Nuevo proveedor</button>
    </header>
    <section className="catalog-panel catalog-suppliers-panel" aria-labelledby="catalog-suppliers-list-title" aria-busy={state.phase === 'loading'}>
      <div className="catalog-panel-head">
        <div>
          <h2 id="catalog-suppliers-list-title" ref={listTitleRef} tabIndex={-1}>Proveedores</h2>
          <p className="catalog-hint">{`${total} ${total === 1 ? 'proveedor' : 'proveedores'} · activos primero y retirados al final`}</p>
        </div>
        <span className="catalog-tag">{state.phase === 'ready' ? `${total} ${total === 1 ? 'proveedor' : 'proveedores'}` : 'Almacén'}</span>
      </div>
      <div className="catalog-filters catalog-suppliers-filters">
        <label htmlFor="catalog-suppliers-search">Buscar proveedor
          <input id="catalog-suppliers-search" type="search" value={search} placeholder="Willard, María Gómez"
            disabled={busy} onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
        </label>
        <label htmlFor="catalog-suppliers-status">Estado
          <select id="catalog-suppliers-status" value={status} disabled={busy}
            onChange={event => { setPageNumber(1); setStatus(event.target.value === 'active' || event.target.value === 'retired'
              ? event.target.value : ''); }}>
            {statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {rows.length > 0 && <div className="catalog-table-wrap">
        <table className="catalog-table catalog-suppliers-table">
          <caption>{`${total} ${total === 1 ? 'proveedor' : 'proveedores'} del almacén con los productos que ofrece cada uno y sus acciones.`}</caption>
          <thead><tr>
            <th scope="col">Proveedor</th><th scope="col">Productos que ofrece</th><th scope="col">Acciones</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.id} data-supplier-id={row.id} data-retired={row.retired ? 'true' : 'false'}
            className="catalog-row catalog-suppliers-row">
            <td data-label="Proveedor">
              <div className="catalog-suppliers-name">
                <strong>{row.name}</strong>
                <Chip tone={row.retired ? 'short' : 'ok'}>{supplierStateLabel(row.retired)}</Chip>
              </div>
              <small>{row.contact === '' ? 'Sin contacto' : row.contact}</small>
            </td>
            <td data-label="Productos que ofrece"><strong>{supplierOffersLabel(row.offers)}</strong>
              <div className="catalog-chips">{row.kinds.length === 0
                ? <Chip tone="short">Sin productos asignados</Chip>
                : row.kinds.map(kind => <Chip key={kind}>{supplierKindLabel(kind)}</Chip>)}</div></td>
            {row.retired
              ? <td data-label="Acciones"><Chip tone="short">Solo lectura</Chip></td>
              : <td data-label="Acciones"><div className="catalog-suppliers-row-actions">
                <button type="button" className="catalog-row-action" disabled={busy} aria-label={`Asignar productos a ${row.name}`}
                  onClick={event => openOffers(row, event.currentTarget)}>Asignar productos</button>
                <button type="button" className="catalog-row-action" disabled={busy} aria-label={`Editar ${row.name}`}
                  onClick={event => openEdit(row, event.currentTarget)}>Editar</button>
                <button type="button" className="catalog-row-action catalog-row-action-retire" disabled={busy}
                  aria-label={`Retirar ${row.name}`}
                  onClick={event => openRetire(row, event.currentTarget)}>Retirar</button>
              </div></td>}
          </tr>)}</tbody>
        </table>
      </div>}
      {state.phase === 'loading' && <Message tone="loading">Consultando los proveedores…</Message>}
      {state.phase === 'error' && <Message tone="loadFailure">{state.problem}
        <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar proveedores</button></Message>}
      {state.phase === 'ready' && rows.length === 0 && <section className="catalog-empty"
        aria-labelledby="catalog-suppliers-empty-title">
        <h3 id="catalog-suppliers-empty-title">Estado sin resultados</h3>
        <p>{emptyMessage}</p>
        {filtersActive && <button type="button" className="catalog-clear-filters" disabled={busy}
          onClick={clearFilters}>Limpiar filtros</button>}
      </section>}
      {listProblem !== '' && <Message tone="problem">{listProblem}</Message>}
      <Pager ariaLabel="Paginación de proveedores" rowsLabel="Proveedores por página"
        id="catalog-suppliers-page-size" unit={{ one: 'proveedor', many: 'proveedores' }}
        ready={page !== null} pageNumber={pageNumber} pageSize={pageSize} pageSizes={suppliersPageSizes}
        total={total} firstRow={firstRow} lastRow={lastRow} busy={busy}
        setPageNumber={setPageNumber} setPageSize={setPageSize} />
      <Message tone="notice">{notice}</Message>
      <p className="catalog-hint">Retirar es de una sola vía: un proveedor retirado no se reactiva, deja de poder recibir productos nuevos y sus documentos pasados lo siguen nombrando.</p>
    </section>
    {createOpen && <Drawer open onClose={closeCreate} title="Nuevo proveedor"
      subtitle="Nombre y contacto. El identificador lo asigna el servidor; el nombre es único entre los proveedores activos."
      busy={busy} panelId="catalog-suppliers-create-drawer" className="catalog-suppliers-drawer"
      initialFocusSelector="#catalog-suppliers-name"
      footer={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeCreate}>Cancelar</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void createSupplier()}>Crear proveedor</button>
      </>}>
      <form aria-label="Nuevo proveedor" aria-busy={busy} onSubmit={event => void createSupplier(event)}>
        <div className="catalog-pair">
          <label htmlFor="catalog-suppliers-name">Nombre
            <input id="catalog-suppliers-name" value={create.name} autoComplete="off" disabled={busy}
              aria-describedby="catalog-suppliers-name-hint"
              onChange={event => { setCreateProblem(''); setCreate(current => ({ ...current, name: event.target.value })); }} />
          </label>
          <label htmlFor="catalog-suppliers-contact">Contacto
            <input id="catalog-suppliers-contact" value={create.contact} autoComplete="off" disabled={busy}
              aria-describedby="catalog-suppliers-contact-hint"
              onChange={event => { setCreateProblem(''); setCreate(current => ({ ...current, contact: event.target.value })); }} />
          </label>
        </div>
        <p id="catalog-suppliers-name-hint" className="catalog-hint">Por ejemplo, Baterías del Sur. Entre 3 y 64 caracteres, sin espacios al principio ni al final.</p>
        <p id="catalog-suppliers-contact-hint" className="catalog-hint">Opcional: hasta 200 caracteres, sin caracteres de control.</p>
      </form>
      {createProblem !== '' && <Message tone="problem">{createProblem}</Message>}
    </Drawer>}
    {edit !== null && <Drawer key={edit.id} open onClose={closeEditor} title={`Editar ${editLabel}`}
      subtitle={`Proveedor activo · ${entriesLabel(editingRow === null ? 0 : editingRow.offers)}`}
      busy={busy} panelId={`catalog-suppliers-edit-drawer-${edit.id}`} className="catalog-suppliers-drawer"
      initialFocusSelector={`#catalog-suppliers-new-name-${edit.id}`}
      footer={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeEditor}>Cancelar</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void saveEdit()}>Guardar cambios</button>
      </>}>
      <form aria-label={`Editar ${editLabel}`} aria-busy={busy} onSubmit={event => void saveEdit(event)}>
        <div className="catalog-pair">
          <label htmlFor={`catalog-suppliers-new-name-${edit.id}`}>Nuevo nombre
            <input id={`catalog-suppliers-new-name-${edit.id}`} value={edit.name} autoComplete="off" disabled={busy}
              onChange={event => { setEditProblem(''); setEdit(current => current === null ? null
                : { ...current, name: event.target.value }); }} />
          </label>
          <label htmlFor={`catalog-suppliers-new-contact-${edit.id}`}>Contacto
            <input id={`catalog-suppliers-new-contact-${edit.id}`} value={edit.contact} autoComplete="off" disabled={busy}
              onChange={event => { setEditProblem(''); setEdit(current => current === null ? null
                : { ...current, contact: event.target.value }); }} />
          </label>
        </div>
        <p className="catalog-hint">La edición cambia el nombre y el contacto del proveedor. Los productos que ofrece se conservan y se editan aparte.</p>
      </form>
      {editProblem !== '' && <Message tone="problem">{editProblem}</Message>}
    </Drawer>}
    {retire !== null && <ConfirmModal open onClose={closeRetire} title={`Retirar ${retire.name}`}
      busy={busy} panelId="catalog-suppliers-retire-modal" className="catalog-suppliers-retire"
      actions={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeRetire}>Cancelar</button>
        <button type="button" className="ui-modal-danger" disabled={busy}
          onClick={() => void retireSupplier(retire.id)}>Confirmar retiro</button>
      </>}>
      <p>{`Retirar a ${retire.name} es de una sola vía: deja de estar disponible para elegir en Ingresos y no puede recibir productos nuevos. Sus documentos ya registrados lo siguen mostrando y se pueden seguir leyendo.`}</p>
      <p className="catalog-modal-note">Retirar es de una sola vía: un proveedor retirado no se reactiva y sus documentos pasados lo siguen nombrando.</p>
    </ConfirmModal>}
    {assigning !== null && <Drawer open onClose={closeAssign} title={`Productos que ofrece ${assigning.name}`}
      subtitle={`Proveedor activo · ${assigning.contact === '' ? 'Sin contacto' : assigning.contact}`}
      busy={busy} panelId={`catalog-suppliers-offer-drawer-${assigning.id}`} className="catalog-suppliers-drawer catalog-offer-drawer"
      initialFocusSelector="#catalog-suppliers-entry-search"
      footer={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeAssign}>Cancelar</button>
        <button type="button" className="primary" disabled={busy || assigned.phase !== 'ready'}
          onClick={() => void saveOffers()}>Guardar asignación</button>
      </>}>
      <OfferEditor name={assigning.name} busy={busy}
        assigned={assigned} catalog={catalogState} search={catalogSearch} kind={catalogKind}
        page={catalogPageNumber} pageSize={catalogPageSize} problem={assignProblem}
        onSearch={value => { setAssignProblem(''); setCatalogPageNumber(1); setCatalogSearch(value); }}
        onKind={value => { setAssignProblem(''); setCatalogPageNumber(1); setCatalogKind(value); }}
        onPage={setCatalogPageNumber}
        onPageSize={value => { setAssignProblem(''); setCatalogPageSize(value); }}
        onToggle={toggleOffer} onSave={event => void saveOffers(event)}
        onRetryAssigned={() => setAssignedRevision(value => value + 1)}
        onRetryCatalog={() => setCatalogRevision(value => value + 1)} />
    </Drawer>}
  </section>;
}
