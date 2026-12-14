import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { closingDifferenceName, closingMaterialQuantityText } from './model';
import { moneyText } from '../../shared/money';
import TransferDate from '../../shared/TransferDate';
import { MetricsAPIError } from '../../shared/metricsAPI';
import {
  consolidatedProblem, createConsolidatedMetricsAPI, type ConsolidatedBranchMetrics,
} from './metricsConsolidatedAPI';
import './metrics-consolidated.css';

export interface MetricsConsolidatedProps {
  fetcher?: typeof globalThis.fetch;
}

/**
 * The two modes of the period axis, and only two (S5): the last settlement every branch signed -- each
 * with its own cut, so the list compares results and never pretends the branches settled the same days --
 * and one calendar window, which is the only mode that compares the same stretch of time across branches.
 * There is no third mode, because settlements are per branch and their ids are disjoint by construction.
 */
type ConsolidatedMode = 'last_closing' | 'range';
const consolidatedModes: readonly (readonly [ConsolidatedMode, string])[] = [
  ['last_closing', 'Último cierre de cada sucursal'],
  ['range', 'Rango de fechas'],
];

/** One selection of the selector: a mode, and the two instants of the calendar one. */
type ConsolidatedSelection =
  | { readonly mode: 'last_closing' }
  | { readonly mode: 'range'; readonly from: string; readonly to: string };

/** One read of the whole list, in the order the screen travels it. */
interface ConsolidatedState {
  /** `idle` is the window being typed: the screen is waiting for an operator, not for a server. */
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly rows: readonly ConsolidatedBranchMetrics[];
  readonly problem: string;
}

const initialConsolidatedState: ConsolidatedState = Object.freeze({
  phase: 'loading', rows: [], problem: '',
});
const idleConsolidatedState: ConsolidatedState = Object.freeze({
  phase: 'idle', rows: [], problem: '',
});

/** The day an operator types in the browser's own date control. */
const consolidatedDayShape = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A day the calendar really has, as the midnight of its UTC day, or null when it is not one. */
function dayStart(day: string): number | null {
  const match = consolidatedDayShape.exec(day);
  if (!match) return null;
  const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(at)) return null;
  // A day the calendar does not have (30 February) rolls into the next month: that is not the day typed.
  return new Date(at).toISOString().slice(0, 10) === day ? at : null;
}

/**
 * The window the typed days name, as the two RFC3339 instants the read takes. The days are Bolivia's, so the
 * window is the Bolivia calendar day: from 00:00:00 to 23:59:59 of `America/La_Paz` (UTC−4). The server's own
 * window is half-open at the second it is given, so the upper bound is the LAST second of the day the operator
 * chose: the period the answer publishes then labels exactly those two days, and the words on the screen and
 * the instants behind them can never disagree. Null is the refusal the screen states without asking anything.
 *
 * The offset travels written into the text, never as a browser-local or UTC default, so the server reads the
 * window the operator meant and never has to guess a zone. It is the fixed −04:00 and not a named-zone lookup
 * on purpose: Bolivia has observed no daylight saving since 1932, so one offset is the whole rule.
 */
function windowOf(desde: string, hasta: string): ConsolidatedSelection | null {
  if (dayStart(desde) === null || dayStart(hasta) === null) return null;
  const from = `${desde}T00:00:00-04:00`;
  const to = `${hasta}T23:59:59-04:00`;
  // A window has to have width, and the day it starts on is read first: `2026-11-13 . . . 2026-11-12`.
  return Date.parse(from) < Date.parse(to) ? { mode: 'range', from, to } : null;
}

/** The refusal of a window the operator has not finished typing, or of one that has no width. */
function windowProblem(desde: string, hasta: string): string {
  if (desde === '' || hasta === '') return 'Elegí las dos fechas del rango.';
  return 'La fecha de inicio tiene que ser anterior a la de fin.';
}

/** A day as the operator reads it: `12/11/2026`. */
function dayText(day: string): string {
  const match = consolidatedDayShape.exec(day);
  return match === null ? day : `${match[3]}/${match[2]}/${match[1]}`;
}

/** A count of units is written by the settlement's own formatter, so both screens count alike. */
const units = (value: number): string => closingMaterialQuantityText('unit', BigInt(value) * 1000n);
const kilos = (value: bigint): string => closingMaterialQuantityText('kg', value);
const count = (value: number): string => `${units(value)} u`;
const weight = (value: bigint): string => `${kilos(value)} kg`;

/** One of the four headline figures of a branch: its name, its reading and the line that qualifies it. */
function Figure({ title, value, note }: { title: string; value: ReactNode; note: string }) {
  return <div className="consolidated-figure">
    <dt>{title}</dt>
    <dd className="consolidated-figure-value">{value}</dd>
    <dd className="consolidated-figure-note">{note}</dd>
  </div>;
}

/** What the drawer of the period states, or the words of a period that has no acta at all (S5b, S9). */
function cashFigure(row: ConsolidatedBranchMetrics): { value: ReactNode; note: string } {
  const metrics = row.metrics;
  if (metrics === null) return { value: 'sin cierre', note: 'nadie contó todavía' };
  // A calendar window counted nothing: the server publishes no drawer for it and invents none here.
  if (metrics.source === 'range') return { value: 'Sin caja', note: 'el rango no tiene acta' };
  const cash = metrics.cash;
  if (cash === null) return { value: 'Sin caja', note: 'este período no tiene caja' };
  if (cash.counted_cents === null) {
    return { value: moneyText(cash.expected_cents), note: 'todavía no se contó' };
  }
  const difference = cash.difference_cents;
  const magnitude = difference === null || difference === 0n ? 0n
    : difference < 0n ? -difference : difference;
  return {
    value: moneyText(cash.counted_cents),
    note: difference === null || difference === 0n
      ? 'contada · sin diferencia'
      : `contada · ${closingDifferenceName(difference).toLowerCase()} de ${moneyText(magnitude)}`,
  };
}

/** What the warehouse leaves in the envelope, which is the next opening and never a live balance. */
function fundFigure(row: ConsolidatedBranchMetrics): { value: ReactNode; note: string } {
  const metrics = row.metrics;
  if (metrics === null) return { value: 'sin cierre', note: 'Sin acta no hay fondo que leer' };
  if (metrics.source === 'range') return { value: 'Sin fondo', note: 'el rango no tiene acta' };
  const fund = metrics.fund;
  if (fund === null) return { value: 'Sin fondo', note: 'este período no tiene fondo' };
  if (fund.replacement_cents === null) {
    return { value: 'Sin declarar', note: 'el Almacén todavía no lo declaró' };
  }
  return { value: moneyText(fund.replacement_cents), note: 'recambio del Almacén' };
}

/** The commission the period earned. A window earns none: a commission is frozen when a settlement is
 *  proposed, and a range proposes nothing (S19, S5b). */
function commissionFigure(row: ConsolidatedBranchMetrics): { value: ReactNode; note: string } {
  const metrics = row.metrics;
  if (metrics === null) return { value: 'sin tasa', note: 'El Almacén no fijó comisión' };
  if (metrics.source === 'range') {
    return { value: 'No se devenga', note: 'un rango no propone rendición' };
  }
  const { batteries_cents: base, commission_cents: commission } = metrics.sales;
  return {
    value: moneyText(commission),
    note: base === 0n ? 'el período no vendió baterías' : `sobre ${moneyText(base)} de baterías`,
  };
}

/** The volume of the period: its sales and the units behind them, never a share or an average. */
function soldNote(row: ConsolidatedBranchMetrics): string {
  const sales = row.metrics?.sales;
  if (sales === undefined) return 'sin acta de este período';
  const salesText = sales.sales === 1 ? '1 venta' : `${sales.sales} ventas`;
  const unitsText = sales.units === 1 ? '1 unidad' : `${sales.units} unidades`;
  return `${salesText} · ${unitsText}`;
}

/** The two material readings of the period, in the words of a sheet nobody filled (S6, S9). */
function materialFacts(row: ConsolidatedBranchMetrics): { units: string; scrap: string } {
  const materials = row.metrics?.materials ?? null;
  if (materials === null) return { units: 'sin planilla', scrap: 'sin planilla' };
  return { units: count(materials.used_units), scrap: weight(materials.scrap_milli) };
}

/** What the answer states about the purchases of the live window, the one reading S6 sanctions here. */
function purchasesText(row: ConsolidatedBranchMetrics): string {
  const fundToday = row.metrics?.fund_today;
  if (fundToday === undefined) return 'sin dato';
  if (fundToday.documents === 0) return 'Sin compras';
  return fundToday.documents === 1 ? '1 compra' : `${fundToday.documents} compras`;
}

/**
 * One branch of the period: its name, its own cut or window, the badge of its state and the four figures
 * the comparison is for (S5, S10). Everything it states is published by the branch's own read and rendered
 * exactly as it arrived: no figure is recomputed, rounded or summed here (S11), and a state the branch
 * does not have is said in words instead of a zero (S9).
 */
function BranchBlock({ row }: { row: ConsolidatedBranchMetrics }) {
  const [open, setOpen] = useState(false);
  const metrics = row.metrics;
  const idle = row.state === 'no_closing';
  const title = `consolidated-branch-${row.branch_location_id}`;
  const cash = cashFigure(row);
  const fund = fundFigure(row);
  const commission = commissionFigure(row);
  const material = materialFacts(row);
  return <article className={idle ? 'consolidated-branch idle' : 'consolidated-branch'}
    aria-labelledby={title} data-branch-id={row.branch_location_id}>
    <div className="consolidated-branch-head">
      <div className="consolidated-branch-id">
        <h3 id={title}>{row.branch_name}</h3>
        {/* The branch's own moment: the cut it signed, or the end of the window it was read in. */}
        <p className="consolidated-branch-since">{metrics === null
          ? 'sin rendición cerrada'
          : metrics.source === 'range'
            ? <>hasta el <TransferDate value={metrics.period.to} /></>
            : <>cerró el <TransferDate value={metrics.period.to} /></>}</p>
      </div>
      {/* The state is a reading of its own: the branch that never settled says so with a badge (S9). */}
      <span className={idle ? 'consolidated-tag' : 'consolidated-tag ok'}>{idle ? 'Nunca rindió'
        : metrics?.source === 'range' ? 'Rango de fechas' : 'Rendición cerrada'}</span>
    </div>

    <dl className="consolidated-figures">
      <Figure title="Vendió" value={metrics === null ? 'sin cierre' : moneyText(metrics.sales.total_cents)}
        note={soldNote(row)} />
      <Figure title="Comisión devengada" value={commission.value} note={commission.note} />
      <Figure title="Caja contada" value={cash.value} note={cash.note} />
      <Figure title="Fondo que queda" value={fund.value} note={fund.note} />
    </dl>

    {idle
      // A branch with no closing has no purchases, no scrap and no shelf to read from this period: the row
      // publishes no read at all, so the block explains the absence and states no figure (S9).
      ? <p className="consolidated-idle-note">Todavía no cerró ninguna rendición: cuando firme la primera,
        esta comparación va a tener sus cifras.</p>
      : <>
        <div className="consolidated-branch-foot">
          <p className="consolidated-facts">
            <span>Compras desde el corte <b>{purchasesText(row)}</b></span>
            <span>Baterías usadas del período <b>{material.units}</b></span>
            <span>Chatarra del período <b>{material.scrap}</b></span>
            <span>Stock hoy <b>{metrics === null ? 'sin dato' : count(metrics.stock.units)}</b></span>
          </p>
          <button type="button" className="consolidated-open-detail" aria-expanded={open}
            onClick={() => setOpen(previous => !previous)}>Ver el detalle completo →</button>
        </div>
        {open && metrics !== null
          && <section className="consolidated-detail" aria-label={`Detalle de ${row.branch_name}`}>
          <dl className="consolidated-detail-figures">
            <div><dt>Cajón esperado</dt><dd>{metrics.cash === null
              ? 'Sin acta' : moneyText(metrics.cash.expected_cents)}</dd></div>
            <div><dt>Fondo esperado</dt><dd>{metrics.fund === null
              ? 'Sin acta' : moneyText(metrics.fund.expected_cents)}</dd></div>
          </dl>
          <h4>Más vendidas</h4>
          {metrics.top_models.length === 0
            ? <p>El período no vendió nada: no hay ranking que mostrar.</p>
            : <ul className="consolidated-detail-list">
              {metrics.top_models.map(model => <li key={model.catalog_entry_id}>
                <span>{'capacity_ah' in model
                  ? `${model.brand} ${model.model} ${model.capacity_ah} Ah` : model.name}</span>
                <b>{`${count(model.units)} · ${moneyText(model.money_cents)}`}</b>
              </li>)}
            </ul>}
          <h4>Materiales comprados</h4>
          {metrics.materials === null
            ? <p>Este período no tiene planilla de materiales.</p>
            : metrics.materials.materials.length === 0
              ? <p>El período no compró chatarra.</p>
              : <ul className="consolidated-detail-list">
                {metrics.materials.materials.map(line => <li key={line.material_id}>
                  <span>{line.material}</span>
                  <b>{weight(line.bought_milli)}</b>
                </li>)}
              </ul>}
        </section>}
      </>}
  </article>;
}

/**
 * The administrator's consolidated metrics: every live branch in one read, for one period the comparison
 * makes sense in (S1, S5, S10). The screen renders the shell's `main` only -- the sidebar, the header and
 * the identity belong to the shell -- and it is a reading of its own: no control here writes anything, and
 * every figure is the branch's own, published and never recomputed (S1, S11). A period the server could not
 * have written, and a window the operator cannot express, are both refused with words instead of numbers.
 */
export default function MetricsConsolidated({ fetcher = globalThis.fetch }: MetricsConsolidatedProps) {
  const api = useMemo(() => createConsolidatedMetricsAPI(fetcher), [fetcher]);
  const [mode, setMode] = useState<ConsolidatedMode>('last_closing');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ConsolidatedState>(initialConsolidatedState);

  // The window the mode names, or null while the calendar one is unfinished: a read is only ever asked
  // for a window with width, and the pure builder refuses the rest before it becomes a request (S5b).
  const selection = useMemo<ConsolidatedSelection | null>(() =>
    mode === 'last_closing' ? { mode: 'last_closing' } : windowOf(desde, hasta), [mode, desde, hasta]);
  const refused = mode === 'range' && selection === null ? windowProblem(desde, hasta) : '';

  // The window this screen reads: the selection the mode names and the generation that asked for it again.
  // The descriptor is built once per selection and generation -- never once per render -- so the effect below
  // re-runs on a retry or on another window and never on a repaint; the window's own shape stays what the
  // builder decided, so nothing of the retry travels in a request.
  const request = useMemo(() => ({ selection, generation: revision }), [selection, revision]);
  useEffect(() => {
    const chosen = request.selection;
    if (chosen === null) {
      // Nothing is asked: the window is still being typed, so neither a read nor its state is announced --
      // the refusal of the window is the only thing the screen has to say until it has width.
      setState(idleConsolidatedState);
      return;
    }
    const controller = new AbortController();
    setState({ phase: 'loading', rows: [], problem: '' });
    void (async () => {
      try {
        const rows = chosen.mode === 'last_closing'
          ? await api.lastClosing(controller.signal)
          : await api.range(chosen.from, chosen.to, controller.signal);
        if (!controller.signal.aborted) setState({ phase: 'ready', rows, problem: '' });
      } catch (error) {
        if (controller.signal.aborted) return;
        const code = error instanceof MetricsAPIError ? error.code : 'invalid_response';
        if (code === 'aborted') return;
        // An answer this client cannot trust is refused whole: no figures, no blocks, no selector state.
        setState({ phase: 'error', rows: [], problem: consolidatedProblem(code) });
      }
    })();
    return () => controller.abort();
  }, [api, request]);

  const ready = state.phase === 'ready';
  return <section className="consolidated-workspace" aria-labelledby="consolidated-title">
    <div className="consolidated-topline">
      <div className="consolidated-heading">
        <h1 id="consolidated-title">Métricas de sucursales</h1>
        <p className="consolidated-lede">Cada sucursal con sus cifras del período. El detalle completo se
          abre desde acá.</p>
      </div>
      {/* The screen states, once, that nothing here writes. */}
      <p className="consolidated-readonly">Solo lectura</p>
    </div>

    <div className="consolidated-period-bar">
      <div className="consolidated-field">
        <label htmlFor="consolidated-mode">Período</label>
        <select id="consolidated-mode" value={mode}
          onChange={event => setMode(event.target.value === 'range' ? 'range' : 'last_closing')}>
          {consolidatedModes.map(([value, label]) =>
            <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {mode === 'range' && <>
        <div className="consolidated-field">
          <label htmlFor="consolidated-from">Desde</label>
          <input id="consolidated-from" type="date" value={desde} disabled={state.phase === 'loading'}
            onChange={event => setDesde(event.target.value)} />
        </div>
        <div className="consolidated-field">
          <label htmlFor="consolidated-to">Hasta</label>
          <input id="consolidated-to" type="date" value={hasta} disabled={state.phase === 'loading'}
            onChange={event => setHasta(event.target.value)} />
        </div>
      </>}
      {/* Which mode produced the figures, in the words of that mode. */}
      <p className="consolidated-provenance">{mode === 'last_closing'
        ? 'El cierre más reciente que firmó cada sucursal.'
        : `Del ${dayText(desde)} al ${dayText(hasta)}`}</p>
    </div>

    {/* The one region the screen speaks through: what is being read, and why nothing is. */}
    <div className="consolidated-status" aria-live="polite">
      {state.phase === 'loading'
        && <p role="status">Consultando las métricas de las sucursales…</p>}
      {state.problem !== '' && <p className="consolidated-problem" role="alert">{state.problem}
        <button type="button" onClick={() => setRevision(value => value + 1)}>Reintentar</button>
      </p>}
      {ready && state.rows.length === 0 && !refused
        && <p className="consolidated-empty">No hay sucursales para mostrar.</p>}
    </div>

    {refused !== '' && <p className="consolidated-problem" role="alert">{refused}</p>}

    {ready && state.rows.length > 0 && <section aria-labelledby="consolidated-branches-title">
      <h2 id="consolidated-branches-title">Las sucursales del período</h2>
      <div className="consolidated-branches">
        {state.rows.map(row => <BranchBlock key={row.branch_location_id} row={row} />)}
      </div>
    </section>}

    <p className="consolidated-footnote">
      <strong>De dónde salen estos números:</strong> de la misma lectura que ya usa cada sucursal. El
      corte es el de la rendición elegida y el cajón se lee con la misma regla que ve la sucursal. Nada
      se recalcula acá.
    </p>
  </section>;
}
