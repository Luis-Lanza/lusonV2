import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import TransferDate from './shared/TransferDate';
import { createWholesaleBusinessesAPI, WholesaleBusinessesAPIError } from './wholesaleBusinessesAPI';
import {
  formatWholesaleBalance, validateWholesaleBusinessCreate, validateWholesaleBusinessEdit,
  wholesaleBusinessAddressLine, wholesaleBusinessBalanceLabel, wholesaleBusinessContactLine,
  wholesaleBusinessDraftOf, wholesaleBusinessesDefaultPageSize, wholesaleBusinessesErrorMessages,
  wholesaleBusinessesListUnavailable, wholesaleBusinessesMaxSearch,
  wholesaleBusinessesPageSizes, wholesaleRetirementRefusalMessage,
  type WholesaleBusiness, type WholesaleBusinessDraft, type WholesaleBusinessesErrorCode,
  type WholesaleBusinessesPage,
} from './wholesaleBusinessesModel';
// The catalogue's own layout, tokens and 44px targets: this screen adds no colour and no
// new spacing, so it reuses the price screen's sheet instead of a fourth one.
import './catalog-prices.css';
import './wholesale-businesses.css';

interface ListState { readonly phase: 'loading' | 'ready' | 'error'; readonly page: WholesaleBusinessesPage | null; readonly problem: string }
/** The one form of the screen: the creation draft and the edit draft are the same shape. */
interface EditDraft { readonly id: number; readonly draft: WholesaleBusinessDraft }
/** The confirmation of a retirement: one way, so it names the business it retires. */
interface RetireDraft { readonly id: number; readonly name: string }

const errorMessages = wholesaleBusinessesErrorMessages;
const emptyDraft: WholesaleBusinessDraft = { name: '', phone: '', document: '', address: '' };

/** A refusal that concerns the whole read keeps the screen's own words. */
function readProblem(failure: unknown): string {
  const code: WholesaleBusinessesErrorCode = failure instanceof WholesaleBusinessesAPIError ? failure.code : 'invalid_response';
  if (code === 'unauthenticated' || code === 'forbidden') return errorMessages[code];
  return wholesaleBusinessesListUnavailable;
}

/**
 * The one form the screen uses for a creation and for an edit. The fields are the same four
 * and the bounds are the API's own; what changes is what the submit states — a creation
 * names the business, an edit states only the fields the operator changed.
 */
function BusinessForm({ label, prefix, title, busy, draft, problem, submit, onSubmit, onChange, onCancel }: {
  label: string; prefix: string; title: string; busy: boolean; draft: WholesaleBusinessDraft;
  problem: string; submit: string; onSubmit: (event: FormEvent) => void;
  onChange: (patch: Partial<WholesaleBusinessDraft>) => void; onCancel?: () => void;
}) {
  const field = (key: keyof WholesaleBusinessDraft, text: string, hint: string) => {
    const id = `${prefix}-${key}`;
    // The label carries the field's own name and nothing else, so the control is called
    // exactly «Nombre», «Teléfono», «Documento» or «Dirección» for the person reading it.
    return <div className="wholesale-field" key={key}>
      <label htmlFor={id}>{text}</label>
      <input id={id} value={draft[key]} autoComplete="off" disabled={busy}
        aria-describedby={`${id}-hint`}
        onChange={event => onChange({ [key]: event.target.value } as Partial<WholesaleBusinessDraft>)} />
      <span id={`${id}-hint`} className="catalog-hint">{hint}</span>
    </div>;
  };
  return <form aria-label={label} aria-busy={busy} onSubmit={onSubmit}>
    <h3>{title}</h3>
    <div className="catalog-pair">
      {field('name', 'Nombre', 'Obligatorio: hasta 120 caracteres.')}
      {field('phone', 'Teléfono', 'Opcional: hasta 40 caracteres.')}
      {field('document', 'Documento', 'Opcional: hasta 40 caracteres. Por ejemplo, el NIT del negocio.')}
      {field('address', 'Dirección', 'Opcional: hasta 200 caracteres.')}
    </div>
    <div className="catalog-actions">
      {onCancel && <button type="button" className="catalog-cancel" disabled={busy} onClick={onCancel}>Cancelar</button>}
      <button type="submit" className="primary" disabled={busy}>{submit}</button>
    </div>
    {problem !== '' && <p role="alert" className="catalog-status">{problem}</p>}
  </form>;
}

export interface WholesaleBusinessesProps {
  // The shell remounts this section per session fence, exactly like the catalogue screens,
  // so a rotated session or CSRF token can never publish a business into a newer one.
  csrf: string;
  fetcher?: typeof globalThis.fetch;
}

export default function WholesaleBusinesses({ csrf, fetcher = globalThis.fetch }: WholesaleBusinessesProps) {
  const api = useMemo(() => createWholesaleBusinessesAPI(fetcher), [fetcher]);
  const [search, setSearch] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(wholesaleBusinessesDefaultPageSize);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ListState>({ phase: 'loading', page: null, problem: wholesaleBusinessesListUnavailable });
  const [create, setCreate] = useState<WholesaleBusinessDraft>(emptyDraft);
  const [edit, setEdit] = useState<EditDraft | null>(null);
  const [retire, setRetire] = useState<RetireDraft | null>(null);
  const [createProblem, setCreateProblem] = useState('');
  const [editProblem, setEditProblem] = useState('');
  const [retirementProblem, setRetirementProblem] = useState('');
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
  // Every handler checks the same fence: a reply from an aborted or replaced mount never
  // mutates the state of the session that is reading now.
  const alive = () => mounted.current && !lifetime.current.signal.aborted;

  useEffect(() => {
    const controller = new AbortController();
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setState(previous => ({ phase: 'loading', page: previous.page, problem: wholesaleBusinessesListUnavailable }));
    void (async () => {
      try {
        const page = await api.list({ search, page: pageNumber, page_size: pageSize }, controller.signal);
        if (!current()) return;
        setState({ phase: 'ready', page, problem: '' });
      } catch (failure) {
        if (!current()) return;
        setState({ phase: 'error', page: null, problem: readProblem(failure) });
      }
    })();
    return () => controller.abort();
    // `revision` is not read by the body: it is the invalidation trigger that makes a write
    // re-read the book it changed, so the screen never shows a record it assumed.
  }, [api, search, pageNumber, pageSize, revision]);

  const page = state.page;
  const rows = page?.businesses ?? [];
  const total = page?.total_businesses ?? 0;
  const firstRow = page && rows.length > 0 ? (page.page - 1) * page.page_size + 1 : 0;
  const lastRow = page && rows.length > 0 ? firstRow + rows.length - 1 : 0;
  const owing = rows.filter(business => !business.retired && business.balance !== '0.00').length;

  function refused(failure: unknown): string {
    const code: WholesaleBusinessesErrorCode = failure instanceof WholesaleBusinessesAPIError ? failure.code : 'invalid_response';
    return errorMessages[code];
  }
  // Only one detail row can be open at a time: opening another closes the previous.
  function clearPanels() {
    setEdit(null); setRetire(null);
    setEditProblem(''); setRetirementProblem(''); setNotice('');
  }

  async function createBusiness(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !alive()) return;
    const validation = validateWholesaleBusinessCreate(create);
    setNotice(''); setCreateProblem('');
    if (!validation.valid) { setCreateProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const business = await api.create(validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setCreate(emptyDraft);
      setNotice(`Negocio #${business.id} creado: ${business.name}.`);
      // Never assume the result: the book is read again.
      setRevision(value => value + 1);
    } catch (failure) {
      // The draft stays exactly as the operator typed it.
      if (alive()) setCreateProblem(refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function openEdit(business: WholesaleBusiness) {
    if (busy || pending.current || business.retired) return;
    clearPanels();
    setEdit({ id: business.id, draft: wholesaleBusinessDraftOf(business) });
  }
  function openRetire(business: WholesaleBusiness) {
    if (busy || pending.current || business.retired) return;
    clearPanels();
    setRetire({ id: business.id, name: business.name });
  }
  function closePanels() {
    if (busy) return;
    setEdit(null); setRetire(null); setEditProblem(''); setRetirementProblem('');
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !alive() || edit === null) return;
    const business = rows.find(row => row.id === edit.id);
    if (business === undefined || business.retired) {
      setEditProblem(errorMessages.not_found); return;
    }
    const validation = validateWholesaleBusinessEdit(business, edit.draft);
    setNotice(''); setEditProblem('');
    if (!validation.valid) { setEditProblem(validation.message); return; }
    pending.current = true; setBusy(true);
    try {
      const updated = await api.edit(edit.id, validation.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      setEdit(null);
      setNotice(`Negocio #${updated.id} actualizado: ${updated.name}.`);
      setRevision(value => value + 1);
    } catch (failure) {
      // The draft stays exactly as the operator typed it.
      if (alive()) setEditProblem(refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function retireBusiness(id: number) {
    if (pending.current || !alive() || retire === null || retire.id !== id) return;
    setNotice(''); setRetirementProblem('');
    pending.current = true; setBusy(true);
    try {
      const business = await api.retire(id, csrf, lifetime.current.signal);
      if (!alive()) return;
      setRetire(null);
      // Retiring is not deleting: the row stays in the book, and it is read again so the
      // screen shows the fact the server stored instead of one it assumed.
      setNotice(`Negocio #${business.id} retirado: sigue en el registro y su historial se sigue leyendo.`);
      setRevision(value => value + 1);
    } catch (failure) {
      // A refused retirement is no retirement: the row, its balance and its actions stay
      // exactly where they were, and the reason is stated with the amount it names.
      if (!alive()) return;
      const refusedBy = failure instanceof WholesaleBusinessesAPIError ? failure : null;
      setRetirementProblem(refusedBy !== null && refusedBy.code === 'outstanding_balance'
        && refusedBy.businessId !== null && refusedBy.balance !== null
        ? wholesaleRetirementRefusalMessage(refusedBy.businessId, refusedBy.balance)
        : refused(failure));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="catalog-prices" aria-labelledby="wholesale-businesses-title">
    <header className="catalog-heading">
      <small>ALMACÉN / NEGOCIOS</small>
      <h1 id="wholesale-businesses-title">Negocios y saldos</h1>
      <p>El registro de los negocios a los que el Almacén vende al por mayor. Cada ficha guarda el nombre, el teléfono, el documento y la dirección, y muestra el saldo que el negocio debe hoy: un negocio sin ventas aparece con saldo <b>$ 0</b>. Un negocio se retira, nunca se borra, y no se retira mientras deba.</p>
    </header>
    <section className="catalog-panel" aria-labelledby="wholesale-businesses-create-title">
      <div className="catalog-panel-head">
        <div>
          <h2 id="wholesale-businesses-create-title">Nuevo negocio</h2>
          <p className="catalog-hint">El nombre es obligatorio; el teléfono, el documento y la dirección son opcionales. El identificador lo asigna el servidor y el saldo arranca en cero.</p>
        </div>
        <span className="catalog-tag">Almacén</span>
      </div>
      <BusinessForm label="Nuevo negocio" prefix="wholesale-business-new" title="Datos del negocio"
        busy={busy} draft={create} problem={createProblem} submit="Crear negocio"
        onSubmit={event => void createBusiness(event)}
        onChange={patch => { setCreateProblem(''); setCreate(current => ({ ...current, ...patch })); }} />
    </section>
    <section className="catalog-panel" aria-labelledby="wholesale-businesses-list-title" aria-busy={state.phase === 'loading'}>
      <div className="catalog-panel-head">
        <div>
          <h2 id="wholesale-businesses-list-title">Registro de negocios</h2>
          <p className="catalog-hint">{`${total} ${total === 1 ? 'negocio' : 'negocios'} · activos primero, retirados al final${owing > 0 ? ` · ${owing} con saldo en esta página` : ''}`}</p>
        </div>
        <span className="catalog-tag">{state.phase === 'ready' ? `${rows.length} en esta página` : 'Almacén'}</span>
      </div>
      <div className="catalog-filters catalog-filters-single">
        <label htmlFor="wholesale-businesses-search">Buscar por nombre, documento, teléfono o dirección
          <input id="wholesale-businesses-search" type="search" value={search}
            placeholder="Distribuidora Norte, J-12345678-9, 555…" disabled={busy}
            maxLength={wholesaleBusinessesMaxSearch}
            onChange={event => { setPageNumber(1); setSearch(event.target.value); }} />
        </label>
      </div>
      {rows.length > 0 && <div className="catalog-table-wrap">
        <table className="catalog-table">
          <caption className="sr-only">Negocios del Almacén, con su dirección, su saldo pendiente y sus acciones</caption>
          <thead><tr>
            <th scope="col">Negocio</th><th scope="col">Dirección</th>
            <th scope="col">Saldo</th><th scope="col">Acciones</th>
          </tr></thead>
          <tbody>{rows.map(business => {
            const detailID = `wholesale-business-detail-${business.id}`;
            const editing = edit !== null && edit.id === business.id;
            const retiring = retire !== null && retire.id === business.id;
            const open = editing || retiring;
            const detail = business.retired ? null : <tr key={`detail-${business.id}`} id={detailID}
              className="catalog-detail" hidden={!open}>
              <td colSpan={4}>
                {editing && edit !== null && <div className="catalog-detail-inner">
                  <BusinessForm label={`Editar ${business.name}`} prefix={`wholesale-business-edit-${business.id}`}
                    title={`Editar ${business.name}`} busy={busy} draft={edit.draft} problem={editProblem}
                    submit="Guardar cambios" onSubmit={event => void saveEdit(event)} onCancel={closePanels}
                    onChange={patch => {
                      setEditProblem('');
                      setEdit(current => current === null ? null : { ...current, draft: { ...current.draft, ...patch } });
                    }} />
                  <p className="catalog-hint">Sólo se envían los campos que cambiaste: lo que dejes igual queda como está, y un teléfono, documento o dirección vacío se borra.</p>
                </div>}
                {retiring && retire !== null && <div className="catalog-detail-inner">
                  <fieldset className="catalog-branches">
                    <legend>{`Retirar ${business.name}`}</legend>
                    <p>Retirar a {business.name} es de una sola vía: deja de estar disponible para una venta nueva y su ficha queda como historial. No se borra, y no se retira mientras su saldo pendiente no sea cero.</p>
                    <p className="catalog-hint">{`Saldo pendiente: ${formatWholesaleBalance(business.balance)}.`}</p>
                    {retirementProblem !== '' && <p role="alert" className="catalog-status">{retirementProblem}</p>}
                    <div className="catalog-actions">
                      <button type="button" className="catalog-cancel" disabled={busy}
                        onClick={() => { if (!busy) { setRetire(null); setRetirementProblem(''); } }}>Cancelar retiro</button>
                      <button type="button" className="primary" disabled={busy}
                        onClick={() => void retireBusiness(business.id)}>Confirmar retiro</button>
                    </div>
                  </fieldset>
                </div>}
              </td>
            </tr>;
            return [<tr key={`row-${business.id}`} data-business-id={business.id}
              data-retired={business.retired ? 'true' : 'false'} data-balance={business.balance}
              className="catalog-row" aria-expanded={business.retired ? undefined : open}
              aria-controls={business.retired ? undefined : detailID}>
              <td data-label="Negocio"><strong>{business.name}</strong>
                <small>{wholesaleBusinessContactLine(business)}</small>
                <span className={'catalog-chip' + (business.retired ? ' short' : ' ok')}>
                  {wholesaleBusinessBalanceLabel(business)}
                </span></td>
              <td data-label="Dirección">{wholesaleBusinessAddressLine(business)}</td>
              <td data-label="Saldo"><span className="wholesale-balance-value">{formatWholesaleBalance(business.balance)}</span>
                <small>{business.retired
                  ? <>Retirado el <TransferDate value={business.retired_at} /></>
                  : business.balance === '0.00' ? 'Sin deuda pendiente' : 'Saldo pendiente'}</small></td>
              {business.retired
                ? <td data-label="Acciones"><span className="catalog-chip short">Solo lectura</span></td>
                : <td data-label="Acciones"><div className="catalog-actions">
                  <button type="button" disabled={busy} aria-label={`Editar ${business.name}`}
                    onClick={() => openEdit(business)}>Editar</button>
                  <button type="button" disabled={busy} aria-label={`Retirar ${business.name}`}
                    onClick={() => openRetire(business)}>Retirar</button>
                </div></td>}
            </tr>, detail];
          })}</tbody>
        </table>
      </div>}
      {state.phase === 'loading' && <p className="catalog-message" role="status">Consultando los negocios…</p>}
      {state.phase === 'error' && <p className="catalog-message" role="alert">{state.problem}
        <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar negocios</button></p>}
      {state.phase === 'ready' && rows.length === 0 && <p className="catalog-message">Sin negocios para esta consulta.</p>}
      <footer className="pager" aria-label="Paginación de negocios">
        <span className="range" aria-live="polite">{page
          ? `Mostrando ${firstRow}–${lastRow} de ${total} ${total === 1 ? 'negocio' : 'negocios'}`
          : 'Sin resultados cargados.'}</span>
        <div className="page-controls">
          <label htmlFor="wholesale-businesses-page-size">Negocios por página</label>
          <select id="wholesale-businesses-page-size" value={pageSize} disabled={busy}
            onChange={event => {
              const next = Number(event.target.value);
              if (wholesaleBusinessesPageSizes.includes(next)) { setPageNumber(1); setPageSize(next); }
            }}>{wholesaleBusinessesPageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select>
          <button type="button" disabled={busy || pageNumber <= 1}
            onClick={() => setPageNumber(value => Math.max(1, value - 1))}>Página anterior</button>
          <span className="current-page" aria-current="page">{pageNumber}</span>
          <button type="button" disabled={busy || page === null || pageNumber * pageSize >= total}
            onClick={() => setPageNumber(value => value + 1)}>Siguiente página</button>
        </div>
      </footer>
      <p role="status" className="catalog-notice">{notice}</p>
      <p className="catalog-hint">Un negocio nunca se borra: se retira. La fila retirada sigue en el registro, marcada, y su saldo y su historial se siguen leyendo. Un negocio con saldo pendiente no se retira hasta que su saldo quede en cero.</p>
    </section>
  </section>;
}
