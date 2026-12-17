import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CatalogOtherProductsAPIError, createCatalogOtherProductsAPI } from './catalogOtherProductsAPI';
import {
  catalogOtherFieldLabel, catalogOtherFieldsCountLabel, catalogOtherProductDraftOf,
  catalogOtherProductsDefaultPageSize, catalogOtherProductsErrorMessages, catalogOtherProductsListUnavailable,
  catalogOtherProductsPageSizes, validateCatalogOtherProductDraft,
  type CatalogOtherProductDraft, type CatalogOtherProductPage,
  type CatalogOtherProductRecord, type CatalogOtherProductsErrorCode,
} from './catalogOtherProductsModel';
import FieldEditor, { type FieldRow } from './FieldEditor';
import Chip from '../../shared/ui/Chip';
import ConfirmModal from '../../shared/ui/ConfirmModal';
import Drawer from '../../shared/ui/Drawer';
import Message from '../../shared/ui/Message';
import Pager from '../../shared/ui/Pager';
// The catalogue's own layout, tokens and 44px targets: this screen adds no colour
// and no new spacing, so it reuses the price screen's sheet instead of a new one.
import '../../shared/catalog-prices.css';

interface ListState { readonly phase: 'loading' | 'ready' | 'error'; readonly page: CatalogOtherProductPage | null; readonly problem: string }
/** The drafted product of the create drawer: its name and its repeatable field rows. */
interface CreateDraft { readonly name: string; readonly rows: readonly FieldRow[] }
/** The editor of one listed product: the complete identity it will write. */
interface EditDraft { readonly id: number; readonly name: string; readonly rows: readonly FieldRow[] }

/**
 * The draft both writes send: the name and the whole field set. The row key is a
 * React list identity, never part of the payload.
 */
function draftOf(name: string, rows: readonly FieldRow[]): CatalogOtherProductDraft {
  return {
    name,
    fields: rows.map(row => ({ name: row.name, kind: row.kind, unit: row.unit, number: row.number, text: row.text })),
  };
}

export interface CatalogOtherProductsProps {
  // The shell remounts this section per session fence, exactly like the battery and
  // price screens, so a rotated session or CSRF token can never publish a product
  // into a newer one.
  csrf: string;
  fetcher?: typeof globalThis.fetch;
}

const productLabel = (row: { name: string }) => row.name;

export default function CatalogOtherProducts({ csrf, fetcher = globalThis.fetch }: CatalogOtherProductsProps) {
  const api = useMemo(() => createCatalogOtherProductsAPI(fetcher), [fetcher]);
  const [search, setSearch] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(catalogOtherProductsDefaultPageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ListState>({ phase: 'loading', page: null, problem: catalogOtherProductsListUnavailable });
  // Field rows are identified by a key of their own, so reordering never reuses a row.
  const nextKey = useRef(1);
  const newRow = (): FieldRow => ({ key: nextKey.current++, name: '', kind: 'number', unit: '', number: '', text: '' });
  // The create drawer starts with one empty row: the operator writes a field or adds another.
  const [createOpen, setCreateOpen] = useState(false);
  const [create, setCreate] = useState<CreateDraft>(() => ({ name: '', rows: [newRow()] }));
  const [edit, setEdit] = useState<EditDraft | null>(null);
  const [archive, setArchive] = useState<CatalogOtherProductRecord | null>(null);
  const [createProblem, setCreateProblem] = useState('');
  const [editProblem, setEditProblem] = useState('');
  const [listProblem, setListProblem] = useState('');
  const [notice, setNotice] = useState('');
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
  // Every handler checks the same fence: a reply from an aborted or replaced mount
  // never mutates the state of the session that is reading now.
  const alive = () => mounted.current && !lifetime.current.signal.aborted;

  // The page this catalogue reads: the query it asks for and the generation that asked for it again.
  // A write replaces the answer, so the same query is asked under a new generation instead of being
  // served from the one before; the read is described once per query and generation -- never once per
  // render -- so the effect below re-runs when a read is really due and never on a repaint.
  const request = useMemo(() => ({
    query: { search, page: pageNumber, page_size: pageSize }, generation: revision,
  }), [search, pageNumber, pageSize, revision]);
  useEffect(() => {
    const controller = new AbortController();
    // The fence is read from the refs, so this effect depends on the read alone.
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setState(previous => ({ phase: 'loading', page: previous.page, problem: catalogOtherProductsListUnavailable }));
    void (async () => {
      try {
        const page = await api.list(request.query, controller.signal);
        if (!current()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!current()) return;
        const code: CatalogOtherProductsErrorCode = failure instanceof CatalogOtherProductsAPIError ? failure.code : 'invalid_response';
        const problem = code === 'unauthenticated' ? catalogOtherProductsErrorMessages.unauthenticated
          : code === 'forbidden' ? catalogOtherProductsErrorMessages.forbidden : catalogOtherProductsListUnavailable;
        setState({ phase: 'error', page: null, problem });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  const page = state.page;
  const rows = page?.rows ?? [];
  const total = page?.total_products ?? 0;
  const firstRow = page && rows.length > 0 ? (page.page - 1) * page.page_size + 1 : 0;
  const lastRow = page && rows.length > 0 ? firstRow + rows.length - 1 : 0;
  const editingRow = edit === null ? null : rows.find(row => row.id === edit.id) ?? null;
  const editLabel = editingRow !== null ? editingRow.name : edit?.name ?? '';
  const emptyMessage = search === ''
    ? 'Sin productos para esta consulta.'
    : `Sin productos para «${search}». La búsqueda actual no devuelve productos; se limpia con un botón y la tabla vuelve a la página 1.`;

  function refused(failure: unknown): string {
    const code: CatalogOtherProductsErrorCode = failure instanceof CatalogOtherProductsAPIError ? failure.code : 'invalid_response';
    return catalogOtherProductsErrorMessages[code];
  }
  function patchCreate(key: number, patch: Partial<FieldRow>) {
    setCreateProblem('');
    setCreate(current => ({ ...current, rows: current.rows.map(row => row.key === key ? { ...row, ...patch } : row) }));
  }
  function patchEdit(key: number, patch: Partial<FieldRow>) {
    setEditProblem('');
    setEdit(current => current === null ? null
      : { ...current, rows: current.rows.map(row => row.key === key ? { ...row, ...patch } : row) });
  }
  function clearFilters() {
    if (busy || pending.current) return;
    setSearch('');
    setPageNumber(1);
  }

  function openCreate(trigger: HTMLButtonElement) {
    if (busy || pending.current) return;
    trigger.focus();
    setCreate({ name: '', rows: [newRow()] });
    setCreateProblem(''); setEditProblem(''); setListProblem(''); setNotice('');
    setEdit(null); setArchive(null);
    setCreateOpen(true);
  }
  function closeCreate() {
    if (busy) return;
    setCreateOpen(false); setCreateProblem('');
  }
  function openEdit(row: CatalogOtherProductRecord, trigger: HTMLButtonElement) {
    if (busy || pending.current) return;
    trigger.focus();
    setEditProblem(''); setListProblem(''); setNotice('');
    setCreateOpen(false); setArchive(null);
    const draft = catalogOtherProductDraftOf(row);
    setEdit({ id: row.id, name: draft.name, rows: draft.fields.map(field => ({
      key: nextKey.current++, name: field.name, kind: field.kind === 'text' ? 'text' : 'number',
      unit: field.unit ?? '', number: field.number ?? '', text: field.text ?? '',
    })) });
  }
  function closeEditor() {
    if (busy) return;
    setEdit(null); setEditProblem('');
  }
  function openArchive(row: CatalogOtherProductRecord, trigger: HTMLButtonElement) {
    if (busy || pending.current) return;
    trigger.focus();
    setEditProblem(''); setListProblem(''); setNotice('');
    setCreateOpen(false); setEdit(null);
    setArchive(row);
  }
  function closeArchive() {
    if (busy) return;
    setArchive(null);
  }

  async function createProduct(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current || !alive()) return;
    const validation = validateCatalogOtherProductDraft(draftOf(create.name, create.rows));
    setNotice('');
    setListProblem('');
    setCreateProblem('');
    if (!validation.valid) { setCreateProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const record = await api.create(validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      // The allocated id shown now is the server's answer: nothing here was guessed.
      setCreate({ name: '', rows: [newRow()] });
      setCreateOpen(false);
      setNotice(`Producto #${record.id} creado: ${record.name} · ${catalogOtherFieldsCountLabel(record.fields)}.`);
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
    const validation = validateCatalogOtherProductDraft(draftOf(edit.name, edit.rows));
    setNotice('');
    setEditProblem('');
    if (!validation.valid) { setEditProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const record = await api.edit(edit.id, validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setEdit(null);
      setNotice(`Producto #${record.id} actualizado: ${record.name} · ${catalogOtherFieldsCountLabel(record.fields)}.`);
      setRevision(value => value + 1);
    } catch (failure) {
      if (alive()) setEditProblem(refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function archiveProduct(id: number) {
    if (pending.current || !alive() || archive === null || archive.id !== id) return;
    pending.current = true; setBusy(true); setNotice(''); setListProblem('');
    try {
      await api.archive(id, csrf, lifetime.current.signal);
      if (!alive()) return;
      setArchive(null);
      // A 204 is the retirement itself: the product has left the editable catalogue,
      // so it leaves this list at once and the list is read again to report the page
      // the server now holds. Retirement is one way: nothing here restores it.
      setState(current => current.page === null ? current : {
        ...current,
        page: { ...current.page, rows: current.page.rows.filter(row => row.id !== id) },
      });
      setNotice(`Producto #${id} retirado. No se puede volver a activar y deja de aparecer en el catálogo.`);
      setRevision(value => value + 1);
    } catch (failure) {
      // The confirmation closes so the operator reads the reason before retrying.
      if (alive()) { setArchive(null); setListProblem(refused(failure)); }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="catalog-prices" aria-labelledby="catalog-other-products-title">
    <header className="catalog-heading catalog-prices-heading catalog-other-products-heading">
      <div className="catalog-prices-heading-copy">
        <small>ALMACÉN / CATÁLOGO</small>
        <h1 id="catalog-other-products-title">Otros productos del catálogo</h1>
        <p>El Almacén crea, edita y retira los productos que no son baterías. Cada producto lleva su nombre y los campos que le correspondan: un número con unidad opcional, o un texto.</p>
      </div>
      <button type="button" className="primary catalog-other-products-create" disabled={busy}
        onClick={event => openCreate(event.currentTarget)}>Nuevo producto</button>
    </header>
    <section className="catalog-panel" aria-labelledby="catalog-other-products-list-title" aria-busy={state.phase === 'loading'}>
      <div className="catalog-panel-head">
        <div>
          <h2 id="catalog-other-products-list-title">Otros productos</h2>
          <p className="catalog-hint">{`${total} ${total === 1 ? 'producto' : 'productos'} · cada uno con sus campos personalizados`}</p>
        </div>
        <span className="catalog-tag">{state.phase === 'ready' ? `${total} ${total === 1 ? 'producto' : 'productos'}` : 'Almacén'}</span>
      </div>
      <div className="catalog-filters catalog-filters-single catalog-other-products-filters">
        <label htmlFor="catalog-other-products-search">Buscar producto
          <input id="catalog-other-products-search" type="search" value={search}
            placeholder="Agua acidulada, 5 L" disabled={busy}
            onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
        </label>
      </div>
      {rows.length > 0 && <div className="catalog-table-wrap">
        <table className="catalog-table catalog-other-products-table">
          <caption>{`${total} ${total === 1 ? 'producto' : 'productos'} con sus campos personalizados y sus acciones.`}</caption>
          <thead><tr>
            <th scope="col">Producto</th><th scope="col">Campos</th><th scope="col">Acciones</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.id} data-product-id={row.id}
            className="catalog-row catalog-other-products-row">
            <td data-label="Producto"><strong>{row.name}</strong>
              <small>{catalogOtherFieldsCountLabel(row.fields)}</small></td>
            <td data-label="Campos"><div className="catalog-chips">
              {row.fields.length === 0
                ? <Chip tone="short">Sin campos</Chip>
                : row.fields.map(field => <Chip key={field.name}>{catalogOtherFieldLabel(field)}</Chip>)}
            </div></td>
            <td data-label="Acciones"><div className="catalog-other-products-row-actions">
              <button type="button" className="catalog-row-action" disabled={busy} aria-label={`Editar ${productLabel(row)}`}
                onClick={event => openEdit(row, event.currentTarget)}>Editar</button>
              <button type="button" className="catalog-row-action catalog-row-action-retire" disabled={busy}
                aria-label={`Retirar ${productLabel(row)}`}
                onClick={event => openArchive(row, event.currentTarget)}>Retirar</button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
      {state.phase === 'loading' && <Message tone="loading">Consultando el catálogo de otros productos…</Message>}
      {state.phase === 'error' && <Message tone="loadFailure">{state.problem}
        <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar catálogo</button></Message>}
      {state.phase === 'ready' && rows.length === 0 && <section className="catalog-empty"
        aria-labelledby="catalog-other-products-empty-title">
        <h3 id="catalog-other-products-empty-title">Estado sin resultados</h3>
        <p>{emptyMessage}</p>
        <button type="button" className="catalog-clear-filters" disabled={busy} onClick={clearFilters}>Limpiar filtros</button>
      </section>}
      {listProblem !== '' && <Message tone="problem">{listProblem}</Message>}
      <Pager ariaLabel="Paginación del catálogo de otros productos" rowsLabel="Productos por página"
        id="catalog-other-products-page-size" unit={{ one: 'producto', many: 'productos' }}
        ready={page !== null} pageNumber={pageNumber} pageSize={pageSize} pageSizes={catalogOtherProductsPageSizes}
        total={total} firstRow={firstRow} lastRow={lastRow} busy={busy}
        setPageNumber={setPageNumber} setPageSize={setPageSize} />
      <Message tone="notice">{notice}</Message>
      <p className="catalog-hint">Retirar reemplaza a eliminar y no se deshace. Un producto retirado deja de aparecer en el catálogo aunque sus operaciones pasadas lo sigan nombrando.</p>
    </section>
    {createOpen && <Drawer open onClose={closeCreate} title="Nuevo producto"
      subtitle="Nombre del producto y sus campos. El identificador lo asigna el servidor; el nombre es único entre los productos activos."
      busy={busy} wide panelId="catalog-other-products-create-drawer" className="catalog-other-products-drawer"
      initialFocusSelector="#catalog-other-products-name"
      footer={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeCreate}>Cancelar</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void createProduct()}>Crear producto</button>
      </>}>
      <form aria-label="Nuevo producto" aria-busy={busy} onSubmit={event => void createProduct(event)}>
        <div className="catalog-pair">
          <label htmlFor="catalog-other-products-name">Nombre
            <input id="catalog-other-products-name" value={create.name} autoComplete="off" disabled={busy}
              aria-describedby="catalog-other-products-name-hint"
              onChange={event => { setCreateProblem(''); setCreate(current => ({ ...current, name: event.target.value })); }} />
          </label>
        </div>
        <p id="catalog-other-products-name-hint" className="catalog-hint">Por ejemplo, Agua acidulada. Entre 3 y 64 bytes, sin espacios al principio ni al final.</p>
        <FieldEditor prefix="catalog-other-products-create" rows={create.rows} disabled={busy}
          onAdd={() => { setCreateProblem(''); setCreate(current => ({ ...current, rows: [...current.rows, newRow()] })); }}
          onRemove={key => { setCreateProblem(''); setCreate(current => ({ ...current, rows: current.rows.filter(row => row.key !== key) })); }}
          onChange={patchCreate} />
      </form>
      {createProblem !== '' && <Message tone="problem">{createProblem}</Message>}
    </Drawer>}
    {edit !== null && <Drawer key={edit.id} open onClose={closeEditor} title={`Editar ${editLabel}`}
      subtitle={<>Otros productos · {editingRow === null ? '' : catalogOtherFieldsCountLabel(editingRow.fields)}</>}
      busy={busy} wide panelId={`catalog-other-products-edit-drawer-${edit.id}`} className="catalog-other-products-drawer"
      initialFocusSelector={`#catalog-other-products-new-name-${edit.id}`}
      footer={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeEditor}>Cancelar</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void saveEdit()}>Guardar cambios</button>
      </>}>
      <form aria-label={`Editar ${editLabel}`} aria-busy={busy} onSubmit={event => void saveEdit(event)}>
        <label htmlFor={`catalog-other-products-new-name-${edit.id}`}>Nuevo nombre
          <input id={`catalog-other-products-new-name-${edit.id}`} value={edit.name} autoComplete="off" disabled={busy}
            onChange={event => { setEditProblem(''); setEdit(current => current === null ? null : { ...current, name: event.target.value }); }} />
        </label>
        <p className="catalog-hint">La edición reemplaza todos los campos del producto: los que quites no se conservan y los nuevos se guardan en su lugar.</p>
        <FieldEditor prefix={`catalog-other-products-edit-${edit.id}`} rows={edit.rows} disabled={busy}
          onAdd={() => { setEditProblem(''); setEdit(current => current === null ? null : { ...current, rows: [...current.rows, newRow()] }); }}
          onRemove={key => { setEditProblem(''); setEdit(current => current === null ? null : { ...current, rows: current.rows.filter(entry => entry.key !== key) }); }}
          onChange={patchEdit} />
      </form>
      {editProblem !== '' && <Message tone="problem">{editProblem}</Message>}
    </Drawer>}
    {archive !== null && <ConfirmModal open onClose={closeArchive} title={`Retirar ${productLabel(archive)}`}
      busy={busy} panelId="catalog-other-products-retire-modal" className="catalog-other-products-retire"
      actions={<>
        <button type="button" className="catalog-cancel" disabled={busy} onClick={closeArchive}>Cancelar</button>
        <button type="button" className="ui-modal-danger" disabled={busy}
          onClick={() => void archiveProduct(archive.id)}>Confirmar retiro</button>
      </>}>
      <p>{`Retirar ${productLabel(archive)} lo saca del catálogo para siempre: no se puede volver a activar y las transferencias e ingresos pasados lo siguen mostrando. Sus existencias deben estar en cero y no puede tener transferencias pendientes.`}</p>
      <p className="catalog-modal-note">Retirar reemplaza a eliminar y no se deshace. Un producto retirado deja de aparecer en el catálogo aunque sus operaciones pasadas lo sigan nombrando.</p>
    </ConfirmModal>}
  </section>;
}
