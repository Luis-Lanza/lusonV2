import TransferDate from '../../shared/TransferDate';
import { transferDispatchActFileName, transferDispatchActPath } from './transferAPI';
import type { WarehouseTransferRecord } from './warehouseTransfersAPI';
import {
  warehouseActaState, warehouseAuditPageSizes, warehouseFilterSummary, warehouseKindName,
  warehouseListTitle, warehouseStatusMark, warehouseStatusName, warehouseStatusOptions,
} from './warehouseTransferAuditModel';
import { useWarehouseTransferAudit, type WarehouseAuditController } from './useWarehouseTransferAudit';
import './warehouse-transfer-audit.css';

export interface Props {
  fetcher?: typeof globalThis.fetch;
}

/** The words every acta control states, whether it downloads or explains why it cannot. */
const actaLabel = 'Descargar el acta (PDF)';

/**
 * The sentence the two windows state, once, where they are typed (S7, S12). The screen never composes an instant:
 * it sends the typed days and the server places them on the Bolivia calendar.
 */
const rangeNote = <>
  Los dos rangos de fechas son independientes y se combinan: el de <strong>creación</strong> filtra por la fecha
  en que se creó la transferencia y el de <strong>despacho</strong> por la fecha en que salió. Una transferencia que
  nunca se despachó queda fuera de todo rango de despacho y aparece mientras no se ponga ninguno.
</>;

/** The branches the selectors can offer, in the directory's own names. */
function branchDirectory(controller: WarehouseAuditController): readonly { id: number; name: string }[] {
  const answer = controller.state.answer;
  if (answer === null) return [];
  const names = new Map<number, string>();
  for (const record of answer.records) {
    if (!names.has(record.origin_location_id)) names.set(record.origin_location_id, record.origin_location_name);
    if (!names.has(record.destination_location_id)) {
      names.set(record.destination_location_id, record.destination_location_name);
    }
  }
  return [...names].map(([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name, 'es') || left.id - right.id);
}

/** The name one location reads in the answer, or null when no row of the page names it. */
function locationName(controller: WarehouseAuditController, id: number): string | null {
  return branchDirectory(controller).find(branch => branch.id === id)?.name ?? null;
}

/** The dispatch column of a transfer that never left: a dash, and its own spoken form. */
function NeverDispatched() {
  return <><span className="audit-none">—</span><span className="sr-only">Sin despacho</span></>;
}

/**
 * One row of the audit: the reference, the kind, the state, both branches, the two dates and the two
 * aggregates (S4), and the ONE action of this screen on the right -- the download of the acta, which exists
 * only when the merchandise left, and which says its reason when it does not (S1, S5).
 */
function AuditRow({ record }: { record: WarehouseTransferRecord }) {
  const acta = warehouseActaState(record);
  const reasonID = `audit-acta-reason-${record.id}`;
  return <tr>
    <th scope="row" data-label="Referencia"><span className="audit-code">{record.reference}</span></th>
    <td data-label="Tipo"><span className="audit-kind">{warehouseKindName(record.kind)}</span></td>
    <td data-label="Estado">
      <span className={`audit-pill ${warehouseStatusMark(record.status)}`}>
        {warehouseStatusName(record.status)}
      </span>
    </td>
    <td data-label="Origen" className="audit-branch">{record.origin_location_name}</td>
    <td data-label="Destino" className="audit-branch">{record.destination_location_name}</td>
    <td data-label="Creada" className="audit-when audit-date"><TransferDate value={record.created_at} /></td>
    <td data-label="Despachada" className="audit-when audit-date">
      {record.dispatched_at === null ? <NeverDispatched /> : <TransferDate value={record.dispatched_at} />}
    </td>
    <td data-label="Líneas" className="audit-num">{record.line_count}</td>
    <td data-label="Unidades" className="audit-num">{record.units}</td>
    <td data-label="Acta" className="audit-acta-cell">
      {acta.available
        // The paper is the acta route's own document and this screen only links to it: a plain anchor, never
        // a fetch or a blob, so the browser downloads exactly what the route serves (S5).
        ? <a className="audit-acta" href={transferDispatchActPath(record.id)}
          download={transferDispatchActFileName(record.reference)}
          aria-label={`Descargar el acta de ${record.reference} en PDF`}>{actaLabel}</a>
        : <span className="audit-acta-action">
          <button type="button" disabled aria-describedby={reasonID}>{actaLabel}</button>
          <small className="audit-acta-reason" id={reasonID}>{acta.reason}</small>
        </span>}
    </td>
  </tr>;
}

/**
 * The warehouse's dispatch audit: every transfer of every branch, in every state, read only, filtered by two
 * independent date windows (S1, S2, S4, S6, S7, S12). The screen renders the shell's `main` only -- the sidebar,
 * the header and the identity belong to the shell -- and it states once that nothing here writes: no control of
 * this screen changes the state of a transfer, and its only action downloads the acta of a dispatch that
 * already happened (S1, S5).
 */
export default function WarehouseTransferAudit({ fetcher }: Props) {
  const controller = useWarehouseTransferAudit({ fetcher });
  const { selection, state, problems } = controller;
  const answer = state.answer;
  const ready = state.phase === 'ready' && answer !== null;
  const branches = branchDirectory(controller);
  const total = answer === null ? 0 : Number(answer.total_count);
  const first = answer === null || answer.records.length === 0 ? 0
    : (answer.page - 1) * answer.page_size + 1;
  const last = answer === null ? 0 : first + answer.records.length - 1;
  const summary = warehouseFilterSummary(selection, id => locationName(controller, id));

  return <section className="audit-workspace" data-transfer-stage="audit" aria-labelledby="audit-title">
    <div className="audit-topline">
      <div className="audit-heading">
        <small className="audit-breadcrumb">Almacén · transferencias de todas las sucursales</small>
        <h1 id="audit-title">Auditoría de despachos</h1>
        <p className="audit-lede">Todas las transferencias de todas las sucursales, en cualquier estado,
          incluidas las que se movieron entre dos sucursales sin pasar por el Almacén. Se leen y no se
          tocan: la única acción de cada renglón es descargar el acta de lo que ya salió.</p>
      </div>
      {/* The screen cannot act, so it says it once. The absence of a primary button is the other half. */}
      <p className="audit-readonly">Solo lectura</p>
    </div>

    <form className="audit-filters" aria-label="Filtros de la auditoría de despachos"
      onSubmit={event => event.preventDefault()}>
      <div className="audit-field">
        <label htmlFor="audit-status">Estado</label>
        <select id="audit-status" value={selection.status}
          onChange={event => controller.filter({
            status: event.target.value as typeof selection.status,
          })}>
          {warehouseStatusOptions.map(([value, label]) =>
            <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="audit-field">
        <label htmlFor="audit-origin">Sucursal de origen</label>
        <select id="audit-origin" value={String(selection.origin)}
          onChange={event => controller.filter({
            origin: event.target.value === 'all' ? 'all' : Number(event.target.value),
          })}>
          <option value="all">Todas las sucursales</option>
          {branches.map(branch => <option key={branch.id} value={String(branch.id)}>{branch.name}</option>)}
        </select>
      </div>
      <div className="audit-field">
        <label htmlFor="audit-destination">Sucursal de destino</label>
        <select id="audit-destination" value={String(selection.destination)}
          onChange={event => controller.filter({
            destination: event.target.value === 'all' ? 'all' : Number(event.target.value),
          })}>
          <option value="all">Todas las sucursales</option>
          {branches.map(branch => <option key={branch.id} value={String(branch.id)}>{branch.name}</option>)}
        </select>
      </div>
      {/* The two date windows are two groups on purpose: each one is titled with the date it filters, so the
          creation pair and the dispatch pair are never read as one range (S7, S12). The creation pair keeps the
          labels the shipped browser locators find -- «Desde» and «Hasta» -- and the dispatch pair names its ends
          «Inicial» and «Final», so neither locator becomes ambiguous. */}
      <fieldset className="audit-group">
        <legend className="audit-legend">Fecha de creación</legend>
        <div className="audit-group-days">
          <div className="audit-field audit-field-date">
            <label htmlFor="audit-from">Desde</label>
            <input id="audit-from" type="date" value={selection.desde}
              onChange={event => controller.filter({ desde: event.target.value })} />
          </div>
          <div className="audit-field audit-field-date">
            <label htmlFor="audit-until">Hasta</label>
            <input id="audit-until" type="date" value={selection.hasta}
              onChange={event => controller.filter({ hasta: event.target.value })} />
          </div>
        </div>
      </fieldset>
      <fieldset className="audit-group">
        <legend className="audit-legend">Fecha de despacho</legend>
        <div className="audit-group-days">
          <div className="audit-field audit-field-date">
            <label htmlFor="audit-dispatched-from">Inicial</label>
            <input id="audit-dispatched-from" type="date" value={selection.desdeDespacho}
              onChange={event => controller.filter({ desdeDespacho: event.target.value })} />
          </div>
          <div className="audit-field audit-field-date">
            <label htmlFor="audit-dispatched-until">Final</label>
            <input id="audit-dispatched-until" type="date" value={selection.hastaDespacho}
              onChange={event => controller.filter({ hastaDespacho: event.target.value })} />
          </div>
        </div>
      </fieldset>
      <span className="audit-spacer" />
      <button type="button" className="audit-reset" onClick={controller.reset}>Limpiar filtros</button>
    </form>

    <p className="audit-range-note">{rangeNote}</p>

    {/* The limitation is stated where it is acted on: the branch selectors offer the branches that appear
        in the page being read, because the contract publishes the branches of an answer and no directory. */}
    <p className="audit-limit">Los selectores de sucursal ofrecen las sucursales que aparecen en la página que
      estás leyendo: una sucursal sin transferencias en estos filtros todavía no se puede elegir desde acá.</p>

    {problems.map(problem =>
      <p className="audit-problem" role="alert" key={problem}>{problem}</p>)}

    {/* The region the screen speaks through: what is being read, why nothing is, and what it holds. */}
    <div className="audit-status" aria-live="polite">
      {state.phase === 'loading' && <p role="status">Consultando las transferencias de todas las
        sucursales…</p>}
      {state.phase === 'error' && <p className="audit-problem" role="alert">{state.problem}
        <button type="button" onClick={controller.retry}>Reintentar</button>
      </p>}
      {ready && total === 0 && <div className="audit-empty">
        <p><b>Ninguna transferencia coincide con estos filtros.</b>
          {summary.length === 0 ? '' : ` ${summary.join(' · ')}.`}</p>
        <button type="button" className="audit-reset" onClick={controller.reset}>Limpiar filtros</button>
      </div>}
    </div>

    {ready && total > 0 && <div className="audit-results">
      <div className="audit-list-head">
        <h2 id="audit-list-title">{warehouseListTitle(selection)}</h2>
        {/* The count is the whole filtered set and never the length of the page (S8). */}
        <p className="audit-list-count" aria-live="polite">
          {total === 1 ? '1 transferencia' : `${total} transferencias`}
        </p>
      </div>
      <div className="audit-grid-wrap">
        <table className="audit-grid" aria-labelledby="audit-list-title">
          <caption className="sr-only">Transferencias de todas las sucursales en cualquier estado, de la más
            reciente a la más antigua por fecha de creación, con el botón del acta de despacho en cada
            renglón.</caption>
          <thead>
            <tr>
              <th scope="col">Referencia</th>
              <th scope="col">Tipo</th>
              <th scope="col">Estado</th>
              <th scope="col">Origen</th>
              <th scope="col">Destino</th>
              <th scope="col">Creada</th>
              <th scope="col">Despachada</th>
              <th scope="col" className="audit-num">Líneas</th>
              <th scope="col" className="audit-num">Unidades</th>
              <th scope="col">Acta</th>
            </tr>
          </thead>
          <tbody>
            {answer.records.map(record => <AuditRow key={record.id} record={record} />)}
          </tbody>
        </table>
      </div>
      <div className="audit-pager">
        <span aria-live="polite">Renglones {first} a {last} de {total} · de la más reciente a la más antigua
          por fecha de creación</span>
        <span className="audit-pager-controls">
          <button type="button" aria-label="Página anterior" disabled={answer.page <= 1}
            onClick={() => controller.goToPage(answer.page - 1)}>‹<span> Anterior</span></button>
          <span className="audit-current-page" aria-current="page">{answer.page}</span>
          <button type="button" aria-label="Página siguiente"
            disabled={answer.page * answer.page_size >= total}
            onClick={() => controller.goToPage(answer.page + 1)}><span>Siguiente </span>›</button>
          <label className="audit-page-size" htmlFor="audit-page-size">Por página</label>
          <select id="audit-page-size" value={answer.page_size}
            onChange={event => controller.filter({ page_size: Number(event.target.value) })}>
            {warehouseAuditPageSizes.map(size => <option key={size} value={size}>{size}</option>)}
          </select>
        </span>
      </div>
    </div>}

    {/* S1: the words say what the screen does not do, where the acta is disabled and why. */}
    <p className="audit-note"><strong>Qué no hace esta pantalla:</strong> no aprueba, no despacha, no recibe
      y no anula. Ningún renglón cambia el estado de una transferencia; el único botón de la pantalla
      descarga el acta de un despacho que ya ocurrió. Por eso el acta está deshabilitada —con su razón
      escrita al lado— en todo lo que no llegó a salir de su sucursal: sin despacho no hay papel que
      firmar.</p>
  </section>;
}
