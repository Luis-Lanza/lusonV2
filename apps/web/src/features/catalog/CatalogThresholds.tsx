import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Message from '../../shared/ui/Message';
import { CatalogThresholdsAPIError, createCatalogThresholdsAPI } from './catalogThresholdsAPI';
import {
  catalogThresholdsDraftOf, catalogThresholdsErrorMessages, catalogThresholdsLoadUnavailable,
  validateCatalogThresholdsDraft,
  type CatalogThresholds as CatalogThresholdsPair, type CatalogThresholdsDraft, type CatalogThresholdsErrorCode,
} from './catalogThresholdsModel';
// The catalogue's own layout and tokens: the block adds no colour and no new spacing,
// so it reuses the price screen's sheet instead of a new one.
import '../../shared/catalog-prices.css';

interface ThresholdsState {
  readonly phase: 'loading' | 'ready' | 'error';
  /** The pair the server answered: the only pair this block treats as stored. */
  readonly pair: CatalogThresholdsPair | null;
  readonly problem: string;
}

export interface CatalogThresholdsProps {
  // The parent remounts the catalogue section per session fence, so a rotated session or
  // CSRF token can never publish a pair into a newer warehouse session.
  csrf: string;
  fetcher?: typeof globalThis.fetch;
  /** Inside a drawer the shared header names the panel, so the block drops its own panel chrome. */
  inDrawer?: boolean;
  /** Optional cancel action offered beside Guardar when the block lives in a drawer. */
  onCancel?: () => void;
  /** Tells a host drawer when a write is in flight, so it can stay busy and refuse dismissal. */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * The global pair of low stock thresholds (S1, S2): the warehouse administrator edits
 * it here, inside the catalogue section, and every location reads the same two numbers.
 *
 * The block shows the pair the server answered, never the numbers typed here: a save
 * publishes the stored pair in place (S10), so the screen never needs a reload, and no
 * timer or second subscription is added to learn what this very write produced.
 */
export default function CatalogThresholds({ csrf, fetcher = globalThis.fetch, inDrawer = false,
  onCancel, onBusyChange }: CatalogThresholdsProps) {
  const api = useMemo(() => createCatalogThresholdsAPI(fetcher), [fetcher]);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ThresholdsState>({
    phase: 'loading', pair: null, problem: catalogThresholdsLoadUnavailable,
  });
  const [draft, setDraft] = useState<CatalogThresholdsDraft>({ battery: '', other: '' });
  const [problem, setProblem] = useState('');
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
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  // Every handler checks the same fence: a reply from an aborted or replaced mount never
  // mutates the state of the session that is reading now.
  const alive = () => mounted.current && !lifetime.current.signal.aborted;

  // The request this block issues: the pair of thresholds, asked through this descriptor's own reader and
  // asked again under a new generation when the operator retries. The descriptor is built once per
  // generation -- never once per render -- and the generation is the read's identity: it is what makes a
  // retry a second read of the same question instead of the answer the block already holds.
  const request = useMemo(() => ({ generation: revision, read: (signal: AbortSignal) => api.read(signal) }),
    [api, revision]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => mounted.current && !lifetime.current.signal.aborted && !controller.signal.aborted;
    setState(previous => ({ phase: 'loading', pair: previous.pair, problem: catalogThresholdsLoadUnavailable }));
    void (async () => {
      try {
        const pair = await request.read(controller.signal);
        if (!current()) return;
        setState({ phase: 'ready', pair, problem: '' });
        // The boxes hold what the server holds: a read never leaves a draft behind.
        setDraft(catalogThresholdsDraftOf(pair));
      } catch (failure) {
        if (!current()) return;
        const code: CatalogThresholdsErrorCode = failure instanceof CatalogThresholdsAPIError ? failure.code : 'invalid_response';
        const message = code === 'unauthenticated' ? catalogThresholdsErrorMessages.unauthenticated
          : code === 'forbidden' ? catalogThresholdsErrorMessages.forbidden : catalogThresholdsLoadUnavailable;
        setState({ phase: 'error', pair: null, problem: message });
      }
    })();
    return () => controller.abort();
    // The read belongs to the api it asks through and to the generation that asked for it.
  }, [request]);

  const validation = validateCatalogThresholdsDraft(draft);
  const stored = state.pair;
  // The pair on screen is already stored when both counters match it: saving it again
  // would write nothing new, so the control stays disabled until the values differ.
  const unchanged = validation.valid && stored !== null
    && validation.input.battery === stored.battery && validation.input.other === stored.other;
  const canSave = state.phase === 'ready' && stored !== null && !busy && validation.valid && !unchanged;

  function edit(patch: Partial<CatalogThresholdsDraft>) {
    setProblem(''); setNotice('');
    setDraft(current => ({ ...current, ...patch }));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || pending.current || !alive()) return;
    const checked = validateCatalogThresholdsDraft(draft);
    setNotice(''); setProblem('');
    // A negative value, a fraction and an empty box are refused here: the server would
    // refuse them too, and nothing is sent for them.
    if (!checked.valid) { setProblem(checked.message); return; }
    if (stored !== null && checked.input.battery === stored.battery && checked.input.other === stored.other) return;
    pending.current = true; setBusy(true);
    try {
      const written = await api.save(checked.input, csrf, lifetime.current.signal);
      if (!alive()) return;
      // The response is the pair the server stored: it becomes what the block shows, so
      // the new umbrella is on screen without reading it again or reloading the page.
      setState({ phase: 'ready', pair: written, problem: '' });
      setDraft(catalogThresholdsDraftOf(written));
      setNotice(`Umbrales guardados: baterías ${written.battery} · otros productos ${written.other}.`);
    } catch (failure) {
      if (!alive()) return;
      const code: CatalogThresholdsErrorCode = failure instanceof CatalogThresholdsAPIError ? failure.code : 'invalid_response';
      // The typed values stay in the boxes: only the message is replaced.
      setProblem(catalogThresholdsErrorMessages[code]);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  // The rule is stated while the pair is as the server left it; as soon as a value is
  // impossible the block says so instead of waiting for a click that cannot happen.
  const invalidMessage = state.phase === 'ready' && !validation.valid ? validation.message : '';

  return <section className={inDrawer ? 'catalog-thresholds-body' : 'catalog-panel'}
    aria-labelledby={inDrawer ? undefined : 'catalog-thresholds-title'}
    aria-label={inDrawer ? 'Umbral de stock bajo' : undefined}
    aria-busy={state.phase === 'loading'}>
    {!inDrawer && <div className="catalog-panel-head">
      <div>
        <h2 id="catalog-thresholds-title">Umbral de stock bajo</h2>
        <p className="catalog-hint">Un par de números globales: el Almacén y cada sucursal comparan contra los mismos dos umbrales. Aplica el stock físico, no el disponible.</p>
      </div>
      <span className="catalog-tag">{state.phase === 'ready' ? 'Global' : 'Almacén'}</span>
    </div>}
    {inDrawer && <p className="catalog-hint">Un par de números globales: el Almacén y cada sucursal comparan contra los mismos dos umbrales. Aplica el stock físico, no el disponible.</p>}
    <form aria-busy={busy} onSubmit={event => void save(event)}>
      <div className="catalog-pair">
        <label htmlFor="catalog-threshold-battery">Umbral de baterías
          <input id="catalog-threshold-battery" inputMode="numeric" value={draft.battery}
            autoComplete="off" disabled={busy} aria-describedby="catalog-thresholds-hint"
            onChange={event => edit({ battery: event.target.value })} />
        </label>
        <label htmlFor="catalog-threshold-other">Umbral de otros productos
          <input id="catalog-threshold-other" inputMode="numeric" value={draft.other}
            autoComplete="off" disabled={busy} aria-describedby="catalog-thresholds-hint"
            onChange={event => edit({ other: event.target.value })} />
        </label>
      </div>
      <p id="catalog-thresholds-hint" className="catalog-hint">Enteros mayores o iguales a cero. Una variante activa con existencias físicas en cero o por debajo de su umbral cuenta como stock bajo.</p>
      <div className="catalog-actions">
        {inDrawer && onCancel !== undefined
          && <button type="button" className="catalog-cancel" disabled={busy} onClick={onCancel}>Cancelar</button>}
        <button type="submit" className="primary" disabled={!canSave}>Guardar umbrales</button>
      </div>
    </form>
    {state.phase === 'loading' && <Message tone="loading">Consultando los umbrales de stock bajo…</Message>}
    {state.phase === 'error' && <Message tone="loadFailure">{state.problem}
      <button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Reintentar umbrales</button></Message>}
    {invalidMessage !== '' && <Message tone="problem">{invalidMessage}</Message>}
    {problem !== '' && <Message tone="problem">{problem}</Message>}
    <Message tone="notice">{notice}</Message>
  </section>;
}
