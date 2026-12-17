import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CatalogBatteriesAPIError, createCatalogBatteriesAPI } from './catalogBatteriesAPI';
import {
  catalogBatteriesErrorMessages, catalogBatteriesListUnavailable, catalogBatteryPricingHint,
  catalogBatteryUnsellableLabel, pricedBranchesLabel, validateCatalogBatteryCreateDraft,
  validateCatalogBatteryIdentityDraft, variantsLabel,
  type CatalogBatteriesErrorCode, type CatalogBatteryPage, type CatalogBatteryRow, type CatalogPolarity,
} from './catalogBatteriesModel';
import { catalogPricesDefaultPageSize, catalogPricesPageSizes } from '../../domains/catalogPricesModel';
import Chip from '../../shared/ui/Chip';
import ConfirmModal from '../../shared/ui/ConfirmModal';
import Drawer from '../../shared/ui/Drawer';
import Message from '../../shared/ui/Message';
import Pager from '../../shared/ui/Pager';
// The catalogue's own layout, tokens and 44px targets: this screen adds no colour
// and no new spacing, so it reuses the price screen's sheet instead of a new one.
import '../../shared/catalog-prices.css';

interface ListState { readonly phase: 'loading' | 'ready' | 'error'; readonly page: CatalogBatteryPage | null; readonly problem: string }
/** The drafted identity of a new battery, before it is validated. */
interface CreateDraft { readonly brand: string; readonly model: string; readonly capacity_ah: string; readonly polarities: readonly CatalogPolarity[] }
/** The editor of one listed battery: the complete identity it will write. */
interface EditDraft { readonly id: number; readonly brand: string; readonly model: string; readonly capacity_ah: string }
const emptyCreate: CreateDraft = { brand: '', model: '', capacity_ah: '', polarities: [] };
const polarities: readonly CatalogPolarity[] = ['L', 'R'];

export interface CatalogBatteriesProps {
  // The shell remounts this section per session fence, exactly like the price screen,
  // so a rotated session or CSRF token can never publish a battery into a newer one.
  csrf: string;
  fetcher?: typeof globalThis.fetch;
}

const productLabel = (row: { brand: string; model: string }) => `${row.brand} ${row.model}`;

export default function CatalogBatteries({ csrf, fetcher = globalThis.fetch }: CatalogBatteriesProps) {
  const api = useMemo(() => createCatalogBatteriesAPI(fetcher), [fetcher]);
  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [capacity, setCapacity] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(catalogPricesDefaultPageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ListState>({ phase: 'loading', page: null, problem: catalogBatteriesListUnavailable });
  const [createOpen, setCreateOpen] = useState(false);
  const [create, setCreate] = useState<CreateDraft>(emptyCreate);
  const [edit, setEdit] = useState<EditDraft | null>(null);
  const [archive, setArchive] = useState<CatalogBatteryRow | null>(null);
  const [optionBrands, setOptionBrands] = useState<readonly string[]>([]);
  const [optionCapacities, setOptionCapacities] = useState<readonly string[]>([]);
  const [createProblem, setCreateProblem] = useState('');
  const [editProblem, setEditProblem] = useState('');
  const [listProblem, setListProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [retireFocus, setRetireFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const mounted = useRef(true);
  const pending = useRef(false);
  const listTitleRef = useRef<HTMLHeadingElement>(null);
  const revisionRef = useRef(revision);
  revisionRef.current = revision;

  useEffect(() => {
    mounted.current = true;
    const flight = new AbortController();
    lifetime.current = flight;
    return () => { mounted.current = false; flight.abort(); };
  }, []);
  // Every handler checks the same fence: a reply from an aborted or replaced mount
  // never mutates the state of the session that is reading now.
  const alive = () => mounted.current && !lifetime.current.signal.aborted;

  // The page this catalogue reads: the query it asks for and the generation that asked for it again.
  // A write replaces the answer, so the same query is asked under a new generation instead of being
  // served from the one before; the read is described once per query and generation -- never once per
  // render -- so the effect below re-runs when a read is really due and never on a repaint.
  const request = useMemo(() => ({
    query: { kind: 'battery' as const, search, brand, capacity, page: pageNumber, page_size: pageSize },
    generation: revision,
  }), [search, brand, capacity, pageNumber, pageSize, revision]);
  useEffect(() => {
    const controller = new AbortController();
    // The fence is read from the refs, so this effect depends on the read alone.
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setState(previous => ({ phase: 'loading', page: previous.page, problem: catalogBatteriesListUnavailable }));
    void (async () => {
      try {
        // The battery catalogue reads the battery page of the price matrix and nothing
        // else, so the kind of its read is never left to the default.
        const page = await api.list(request.query, controller.signal);
        if (!current()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!current()) return;
        const code: CatalogBatteriesErrorCode = failure instanceof CatalogBatteriesAPIError ? failure.code : 'invalid_response';
        const problem = code === 'unauthenticated' ? catalogBatteriesErrorMessages.unauthenticated
          : code === 'forbidden' ? catalogBatteriesErrorMessages.forbidden : catalogBatteriesListUnavailable;
        setState({ phase: 'error', page: null, problem });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  // The brand and capacity selects list the whole active catalogue, read in separate
  // unfiltered 100-row pages, so the table query keeps its own filters and page size.
  useEffect(() => {
    const startedRevision = revision;
    const controller = new AbortController();
    const active = () => mounted.current && !lifetime.current.signal.aborted
      && !controller.signal.aborted && revisionRef.current === startedRevision;
    void (async () => {
      const brands = new Set<string>();
      const capacities = new Set<string>();
      let readAny = false;
      const collect = (result: CatalogBatteryPage) => {
        for (const row of result.rows) { brands.add(row.brand); capacities.add(row.capacity_ah); }
      };
      const commit = () => {
        if (!active()) return;
        setOptionBrands([...brands].sort((left, right) => left.localeCompare(right, 'es')));
        setOptionCapacities([...capacities].sort((left, right) => Number(left) - Number(right)));
      };
      try {
        const first = await api.list({ kind: 'battery', search: '', brand: '', capacity: '', page: 1, page_size: 100 }, controller.signal);
        if (!active()) return;
        readAny = true;
        collect(first);
        const totalOptions = first.total_batteries;
        let nextPage = 2;
        while ((nextPage - 1) * 100 < totalOptions) {
          const next = await api.list({ kind: 'battery', search: '', brand: '', capacity: '', page: nextPage, page_size: 100 }, controller.signal);
          if (!active()) return;
          collect(next);
          if (next.rows.length === 0) break;
          nextPage += 1;
        }
        commit();
      } catch {
        // A failed option read never breaks the listing: keep the pages that succeeded
        // and the current-page values remain available as a fallback.
        if (readAny) commit();
      }
    })();
    return () => controller.abort();
  }, [api, revision]);
  useEffect(() => {
    if (!retireFocus || archive !== null) return;
    listTitleRef.current?.focus();
    setRetireFocus(false);
  }, [retireFocus, archive]);

  const page = state.page;
  const rows = page?.rows ?? [];
  const total = page?.total_batteries ?? 0;
  const firstRow = page && rows.length > 0 ? (page.page - 1) * page.page_size + 1 : 0;
  const lastRow = page && rows.length > 0 ? firstRow + rows.length - 1 : 0;
  const brandOptions = useMemo(() => {
    const present = new Set<string>([...optionBrands, ...rows.map(row => row.brand)]);
    if (brand !== '') present.add(brand);
    return [...present].sort((left, right) => left.localeCompare(right, 'es'));
  }, [optionBrands, rows, brand]);
  const capacityOptions = useMemo(() => {
    const present = new Set<string>([...optionCapacities, ...rows.map(row => row.capacity_ah)]);
    if (capacity !== '') present.add(capacity);
    return [...present].sort((left, right) => Number(left) - Number(right));
  }, [optionCapacities, rows, capacity]);
  const editingRow = edit === null ? null : rows.find(row => row.id === edit.id) ?? null;
  const editLabel = editingRow !== null ? productLabel(editingRow)
    : edit !== null ? `${edit.brand} ${edit.model}` : '';
  const filtersActive = search !== '' || brand !== '' || capacity !== '';
  const emptySubject = (() => {
    const parts: string[] = [];
    if (brand !== '' && capacity !== '') parts.push(`${brand} de ${capacity} Ah`);
    else {
      if (brand !== '') parts.push(brand);
      if (capacity !== '') parts.push(`${capacity} Ah`);
    }
    if (search !== '') parts.push(search);
    return parts.join(' · ');
  })();
  const emptyMessage = filtersActive
    ? `«Sin baterías para ${emptySubject}». Los filtros actuales no devuelven modelos; se limpian con un botón y la tabla vuelve a la página 1.`
    : 'Sin baterías para esta consulta.';

  function refused(failure: unknown): string {
    const code: CatalogBatteriesErrorCode = failure instanceof CatalogBatteriesAPIError ? failure.code : 'invalid_response';
    return catalogBatteriesErrorMessages[code];
  }
  function togglePolarity(tag: CatalogPolarity, checked: boolean) {
    setCreateProblem('');
    setCreate(current => ({
      ...current,
      polarities: checked ? [...current.polarities, tag] : current.polarities.filter(entry => entry !== tag),
    }));
  }
  function clearFilters() {
    if (busy || pending.current) return;
    setSearch(''); setBrand(''); setCapacity(''); setPageNumber(1);
  }

  function openCreate(trigger: HTMLButtonElement) {
    if (busy || pending.current) return;
    trigger.focus();
    setCreate(emptyCreate);
    setCreateProblem(''); setEditProblem(''); setListProblem(''); setNotice('');
    setEdit(null); setArchive(null);
    setCreateOpen(true);
  }
  function closeCreate() {
    if (busy) return;
    setCreateOpen(false); setCreateProblem('');
  }

  async function createBattery(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current || !alive()) return;
    const validation = validateCatalogBatteryCreateDraft(create);
    setNotice('');
    setListProblem('');
    setCreateProblem('');
    if (!validation.valid) { setCreateProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const record = await api.create(validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      // The allocated id, the variant ids and the priced-branch count shown now are
      // the server's answer: nothing here was guessed by the client.
      setCreate(emptyCreate);
      setCreateOpen(false);
      setNotice(`Batería #${record.id} creada con las variantes ${variantsLabel(record.variants)}.`
        + (record.priced_branches === 0
          ? ` Todavía no es vendible: ${pricedBranchesLabel(0).toLowerCase()}. ${catalogBatteryPricingHint}`
          : ` ${pricedBranchesLabel(record.priced_branches)}.`));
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

  function openEdit(row: CatalogBatteryRow, trigger: HTMLButtonElement) {
    if (busy || pending.current) return;
    trigger.focus();
    setEditProblem(''); setListProblem(''); setNotice('');
    setCreateOpen(false); setArchive(null);
    setEdit({ id: row.id, brand: row.brand, model: row.model, capacity_ah: row.capacity_ah });
  }
  function openArchive(row: CatalogBatteryRow, trigger: HTMLButtonElement) {
    if (busy || pending.current) return;
    trigger.focus();
    setEditProblem(''); setListProblem(''); setNotice('');
    setCreateOpen(false); setEdit(null);
    setArchive(row);
  }
  function closeEditor() {
    if (busy) return;
    setEdit(null); setEditProblem('');
  }
  function closeArchive() {
    if (busy) return;
    setArchive(null);
  }

  async function saveEdit(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current || !alive() || edit === null) return;
    const validation = validateCatalogBatteryIdentityDraft({
      brand: edit.brand, model: edit.model, capacity_ah: edit.capacity_ah,
    });
    setNotice('');
    setEditProblem('');
    if (!validation.valid) { setEditProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const record = await api.edit(edit.id, validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setEdit(null);
      setNotice(`Batería #${record.id} actualizada: ${productLabel(record)} · ${record.capacity_ah} Ah.`
        + (record.priced_branches === 0 ? ' Sigue sin precio en ninguna sucursal: no es vendible.' : ''));
      setRevision(value => value + 1);
    } catch (failure) {
      if (alive()) setEditProblem(refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function archiveBattery(id: number) {
    if (pending.current || !alive() || archive === null || archive.id !== id) return;
    pending.current = true; setBusy(true); setNotice(''); setListProblem('');
    try {
      await api.archive(id, csrf, lifetime.current.signal);
      if (!alive()) return;
      setArchive(null);
      setRetireFocus(true);
      // A 204 is the retirement itself: the battery has left the editable catalogue,
      // so it leaves this list at once and the list is read again to report the page
      // the server now holds. Retirement is one way: nothing here restores it.
      setState(current => current.page === null ? current : {
        ...current,
        page: { ...current.page, rows: current.page.rows.filter(row => row.id !== id) },
      });
      setNotice(`Batería #${id} archivada. No se puede volver a activar y deja de aparecer en el catálogo.`);
      setRevision(value => value + 1);
    } catch (failure) {
      // The confirmation closes so the operator reads the reason before retrying.
      if (alive()) { setArchive(null); setListProblem(refused(failure)); }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="catalog-prices" aria-labelledby="catalog-batteries-title">
    <header className="catalog-heading catalog-prices-heading catalog-battery-heading">
      <div className="catalog-prices-heading-copy">
        <small>ALMACÉN / CATÁLOGO</small>
        <h1 id="catalog-batteries-title">Baterías del catálogo</h1>
        <p>Altas, identidad y variantes de cada batería, con o sin precio en sucursal. La tabla está preparada para 50–100 modelos: filtros por marca y capacidad, búsqueda y páginas de hasta 100.</p>
      </div>
      <button type="button" className="primary catalog-battery-create" disabled={busy}
        onClick={event => openCreate(event.currentTarget)}>Nueva batería</button>
    </header>
    <section className="catalog-panel catalog-battery-panel" aria-labelledby="catalog-batteries-list-title" aria-busy={state.phase === 'loading'}>
      <div className="catalog-panel-head">
        <div>
          <h2 id="catalog-batteries-list-title" ref={listTitleRef} tabIndex={-1}>Baterías</h2>
          <p className="catalog-hint">{`${total} ${total === 1 ? 'batería' : 'baterías'} · una fila por batería, con sus polaridades y su estado de venta`}</p>
        </div>
        <span className="catalog-tag">{state.phase === 'ready' ? `${total} ${total === 1 ? 'batería' : 'baterías'}` : 'Almacén'}</span>
      </div>
      <div className="catalog-filters catalog-battery-filters">
        <label htmlFor="catalog-batteries-search">Buscar marca o modelo
          <input id="catalog-batteries-search" type="search" value={search} placeholder="NS40ZL, TOYO" disabled={busy}
            onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
        </label>
        <label htmlFor="catalog-batteries-brand">Marca
          <select id="catalog-batteries-brand" value={brand} disabled={busy}
            onChange={event => { setPageNumber(1); setBrand(event.target.value); }}>
            <option value="">Todas</option>
            {brandOptions.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label htmlFor="catalog-batteries-capacity">Capacidad
          <select id="catalog-batteries-capacity" value={capacity} disabled={busy}
            onChange={event => { setPageNumber(1); setCapacity(event.target.value); }}>
            <option value="">Todas</option>
            {capacityOptions.map(value => <option key={value} value={value}>{value} Ah</option>)}
          </select>
        </label>
      </div>
      {rows.length > 0 && <div className="catalog-table-wrap">
        <table className="catalog-table catalog-battery-table">
          <caption>{`${total} ${total === 1 ? 'batería' : 'baterías'} cargadas. La tabla admite páginas de 10, 25, 50 y 100; el selector llega a 100.`}</caption>
          <thead><tr>
            <th scope="col">Batería</th>
            <th scope="col">Capacidad</th>
            <th scope="col">Polaridades</th>
            <th scope="col">Precio en sucursales</th>
            <th scope="col">Acciones</th>
          </tr></thead>
          <tbody>{rows.map(row => {
            const label = productLabel(row);
            return <tr key={row.id} data-battery-id={row.id} className="catalog-row catalog-battery-row">
              <td data-label="Batería"><strong>{row.brand} {row.model}</strong></td>
              <td data-label="Capacidad">{row.capacity_ah} Ah</td>
              {/* The listing publishes one polarity per variant; the allocated variant
                  ids only ever come from the echo of a write, never from this read. */}
              <td data-label="Polaridades"><div className="catalog-chips">
                {row.polarities.map(tag => <Chip key={tag}>{tag}</Chip>)}
              </div></td>
              <td data-label="Precio en sucursales">{row.priced_branches === 0
                ? <><Chip tone="short">{catalogBatteryUnsellableLabel}</Chip>
                  <small>{catalogBatteryPricingHint}</small></>
                : <Chip tone="ok">{pricedBranchesLabel(row.priced_branches)}</Chip>}</td>
              <td data-label="Acciones"><div className="catalog-battery-row-actions">
                <button type="button" className="catalog-row-action" disabled={busy} aria-label={`Editar ${label}`}
                  onClick={event => openEdit(row, event.currentTarget)}>Editar</button>
                <button type="button" className="catalog-row-action catalog-row-action-retire" disabled={busy}
                  aria-label={`Retirar ${label}`}
                  onClick={event => openArchive(row, event.currentTarget)}>Retirar</button>
              </div></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {state.phase === 'loading' && <Message tone="loading">Consultando el catálogo de baterías…</Message>}
      {state.phase === 'error' && <Message tone="loadFailure">{state.problem}
        <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar catálogo</button></Message>}
      {state.phase === 'ready' && rows.length === 0 && <section className="catalog-empty"
        aria-labelledby="catalog-batteries-empty-title">
        <h3 id="catalog-batteries-empty-title">Estado sin resultados</h3>
        <p>{emptyMessage}</p>
        {filtersActive && <button type="button" className="catalog-clear-filters" disabled={busy}
          onClick={clearFilters}>Limpiar filtros</button>}
      </section>}
      {listProblem !== '' && <Message tone="problem">{listProblem}</Message>}
      <Pager ariaLabel="Paginación del catálogo de baterías" rowsLabel="Baterías por página"
        id="catalog-batteries-page-size" unit={{ one: 'batería', many: 'baterías' }}
        ready={page !== null} pageNumber={pageNumber} pageSize={pageSize} pageSizes={catalogPricesPageSizes}
        total={total} firstRow={firstRow} lastRow={lastRow} busy={busy}
        setPageNumber={setPageNumber} setPageSize={setPageSize} />
      <Message tone="notice">{notice}</Message>
      <p className="catalog-hint">Una batería sin precio en ninguna sucursal existe en el catálogo pero no se puede vender: cargá su precio en el catálogo de precios. Archivar reemplaza a eliminar y no se deshace.</p>
    </section>
    {createOpen && <Drawer open onClose={closeCreate} title="Nueva batería"
      subtitle="Marca, modelo, capacidad y al menos una polaridad. El identificador de la batería y el de cada variante los asigna el servidor."
      busy={busy} panelId="catalog-battery-create-drawer" className="catalog-battery-drawer"
      footer={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeCreate}>Cancelar</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void createBattery()}>Crear batería</button>
      </>}>
      <form aria-label="Nueva batería" aria-busy={busy} onSubmit={event => void createBattery(event)}>
        <div className="catalog-pair">
          <label htmlFor="catalog-battery-brand">Marca
            <input id="catalog-battery-brand" value={create.brand} autoComplete="off" disabled={busy}
              onChange={event => { setCreateProblem(''); setCreate(current => ({ ...current, brand: event.target.value })); }} />
          </label>
          <label htmlFor="catalog-battery-model">Modelo
            <input id="catalog-battery-model" value={create.model} autoComplete="off" disabled={busy}
              onChange={event => { setCreateProblem(''); setCreate(current => ({ ...current, model: event.target.value })); }} />
          </label>
        </div>
        <label htmlFor="catalog-battery-capacity">Capacidad (Ah)
          <input id="catalog-battery-capacity" inputMode="decimal" value={create.capacity_ah} autoComplete="off" disabled={busy}
            aria-describedby="catalog-battery-capacity-hint"
            onChange={event => { setCreateProblem(''); setCreate(current => ({ ...current, capacity_ah: event.target.value })); }} />
        </label>
        <p id="catalog-battery-capacity-hint" className="catalog-hint">Capacidad positiva, hasta seis enteros y seis decimales. Se guarda normalizada: 045.50 queda como 45.5.</p>
        <fieldset className="catalog-branches">
          <legend>Polaridades en las que existe</legend>
          {polarities.map(tag => <label key={tag} className="catalog-branch">
            <input type="checkbox" checked={create.polarities.includes(tag)} disabled={busy}
              aria-label={`Polaridad ${tag}`} onChange={event => togglePolarity(tag, event.target.checked)} />
            <span><strong>{tag}</strong><small>{tag === 'L' ? 'Izquierda' : 'Derecha'}</small></span>
            <span className="catalog-branch-values"><span>{create.polarities.includes(tag) ? 'incluida' : 'no incluida'}</span></span>
          </label>)}
        </fieldset>
      </form>
      {createProblem !== '' && <Message tone="problem">{createProblem}</Message>}
    </Drawer>}
    {edit !== null && <Drawer key={edit.id} open onClose={closeEditor}
      title={`Editar ${editLabel}`}
      subtitle={<>Variantes: {editingRow === null ? '' : editingRow.polarities.join(' · ')} · no cambian al editar la identidad</>}
      busy={busy} panelId={`catalog-battery-edit-drawer-${edit.id}`} className="catalog-battery-drawer"
      footer={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeEditor}>Cancelar</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void saveEdit()}>Guardar cambios</button>
      </>}>
      <form aria-label={`Editar ${editLabel}`} aria-busy={busy} onSubmit={event => void saveEdit(event)}>
        <div className="catalog-pair">
          <label htmlFor={`catalog-battery-new-brand-${edit.id}`}>Nueva marca
            <input id={`catalog-battery-new-brand-${edit.id}`} value={edit.brand} autoComplete="off" disabled={busy}
              onChange={event => { setEditProblem(''); setEdit(current => current === null ? null : { ...current, brand: event.target.value }); }} />
          </label>
          <label htmlFor={`catalog-battery-new-model-${edit.id}`}>Nuevo modelo
            <input id={`catalog-battery-new-model-${edit.id}`} value={edit.model} autoComplete="off" disabled={busy}
              onChange={event => { setEditProblem(''); setEdit(current => current === null ? null : { ...current, model: event.target.value }); }} />
          </label>
        </div>
        <label htmlFor={`catalog-battery-new-capacity-${edit.id}`}>Nueva capacidad (Ah)
          <input id={`catalog-battery-new-capacity-${edit.id}`} inputMode="decimal" value={edit.capacity_ah} autoComplete="off" disabled={busy}
            onChange={event => { setEditProblem(''); setEdit(current => current === null ? null : { ...current, capacity_ah: event.target.value }); }} />
        </label>
        <p className="catalog-hint">Se envían siempre la marca, el modelo y la capacidad completa: la edición nunca cambia los identificadores, las variantes ni el precio.</p>
      </form>
      {editProblem !== '' && <Message tone="problem">{editProblem}</Message>}
    </Drawer>}
    {archive !== null && <ConfirmModal open onClose={closeArchive} title={`Retirar ${productLabel(archive)}`}
      busy={busy} panelId="catalog-battery-retire-modal" className="catalog-battery-retire"
      actions={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeArchive}>Cancelar</button>
        <button type="button" className="ui-modal-danger" disabled={busy}
          onClick={() => void archiveBattery(archive.id)}>Retirar batería</button>
      </>}>
      <p>La batería sale del catálogo y deja de ofrecerse en el punto de venta.</p>
      <p>{`Archivar ${productLabel(archive)} la saca del catálogo para siempre: no se puede volver a activar y las ventas, transferencias, ingresos y ajustes pasados la siguen mostrando. Sus existencias deben estar en cero y no puede tener transferencias pendientes.`}</p>
      <p className="catalog-modal-note">Las ventas, los ingresos y los movimientos que ya nombran esta batería se conservan: retirar no borra el historial.</p>
    </ConfirmModal>}
  </section>;
}
