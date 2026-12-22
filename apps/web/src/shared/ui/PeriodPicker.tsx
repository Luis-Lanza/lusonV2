import {
  useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode,
} from 'react';
import { useDialogFocus } from './useDialogFocus';
import './overlay.css';
import './period-picker.css';

/**
 * One period the picker may offer: its wire token, its label and the literal text its search matches.
 * The optional `kind`/`from`/`to` fields carry the server period DTO into the server-driven mode, where
 * a closed settlement row renders its day range from the two instants and its `Cerrada` tag.
 */
export interface PeriodOption {
  /** Stable token the caller sends for this period. */
  readonly token: string;
  /** Main label shown in the row and in the trigger once chosen. */
  readonly label: string;
  /** Optional second line under the label. */
  readonly description?: ReactNode;
  /** Optional short tag at the right of the row. */
  readonly tag?: string;
  /** Extra literal text the search matches (dates, kind, token). */
  readonly keywords?: string;
  /** Optional kind of the period: settlement rows carry `Cerrada` and a `Ver Rendición #N` confirm. */
  readonly kind?: 'settlement' | 'current' | 'open' | 'pending' | 'all' | 'range';
  /** Start instant of the window, as the wire publishes it (RFC3339 or null). */
  readonly from?: string | null;
  /** End instant of the window, as the wire publishes it (RFC3339 or null). */
  readonly to?: string | null;
}

/** One page of closed settlements returned by the server-side search loader. */
export interface PeriodSearchPage {
  /** Total closed rendiciones that match the search, not only the loaded page. */
  readonly total: number;
  /** Closed rendiciones of this page, in server order (newest cut first). */
  readonly options: readonly PeriodOption[];
}

/** The async page loader of the server-driven mode: the trimmed query text and the 1-based page. */
export type PeriodSearchLoader = (
  search: string,
  page: number,
  signal?: AbortSignal,
) => Promise<PeriodSearchPage>;

/** One period as `GET /api/metrics/periods` publishes it, enough to compose a row. */
export interface PeriodWire {
  readonly kind: 'settlement' | 'current' | 'open' | 'pending' | 'all' | 'range';
  readonly closing_id: number | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly label: string;
}

export interface PeriodPickerProps {
  /** Id of the trigger button, so callers can keep a stable hook. */
  id?: string;
  /** Visual label of the field and first half of the trigger's accessible name. */
  label?: string;
  /** The token currently chosen; a token this picker never offered is not presented as chosen. */
  value: string;
  /** Legacy local mode: an optional pinned entry offered first (for example the live "en curso" window). */
  pinned?: PeriodOption;
  /** Legacy local mode: every other period the server published, filtered locally as you type. */
  options?: readonly PeriodOption[];
  /** Server mode: the fixed anchors always rendered on top, never filtered by the search. */
  anchors?: readonly PeriodOption[];
  /** Server mode: the async page loader. Its presence enables server search and pagination. */
  loadPage?: PeriodSearchLoader;
  /** Server mode: the already-known chosen option, so the trigger names it before a page arrives. */
  selectedOption?: PeriodOption;
  /** Server mode: accessible label of the fixed anchors group. */
  anchorsLabel?: string;
  /** Receives the token of the offered option that was chosen. */
  onChange: (token: string) => void;
  disabled?: boolean;
  /** Modal heading and its accessible name. */
  title?: string;
  /** Quiet line under the modal heading. */
  subtitle?: ReactNode;
  searchPlaceholder?: string;
  emptyHint?: string;
}

/** A day label in the branch's timezone, used by callers to compose each period's literal search text. */
export function periodDayText(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return value;
  return new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz', day: 'numeric', month: 'short', year: 'numeric',
  }).format(parsed).replace(/\./g, '');
}

/**
 * Maps one period of the branch's period list read to the row the picker renders: the token the read
 * accepts, the label the server published, the day range of the two instants (`D MMM YYYY → D MMM YYYY`)
 * and the tag of its kind (`Cerrada`, `Saldo abierto`, `Historial` or `Actual`).
 */
export function periodOptionFromWire(period: PeriodWire): PeriodOption {
  const from = periodDayText(period.from);
  const to = periodDayText(period.to);
  const range = from !== '' && to !== '' ? `${from} → ${to}` : '';
  const description = period.kind === 'settlement' && range !== ''
    ? range
    : from !== '' ? `Desde el corte del ${from}` : undefined;
  const tag = period.kind === 'settlement' ? 'Cerrada'
    : period.kind === 'pending' ? 'Saldo abierto'
      : period.kind === 'all' ? 'Historial' : 'Actual';
  const token = period.closing_id === null ? period.kind : String(period.closing_id);
  const keywords = [period.label, range, from, to, period.from ?? '', period.to ?? '', period.kind]
    .filter(part => part !== '').join(' ');
  return {
    token, label: period.label,
    ...(description === undefined ? {} : { description }),
    tag, keywords, kind: period.kind, from: period.from, to: period.to,
  };
}

function optionDescription(option: PeriodOption): ReactNode {
  if (option.description !== undefined && option.description !== null) return option.description;
  const from = periodDayText(option.from);
  const to = periodDayText(option.to);
  return from !== '' && to !== '' ? `${from} → ${to}` : undefined;
}

function optionTag(option: PeriodOption): string | undefined {
  if (option.tag !== undefined && option.tag !== '') return option.tag;
  return option.kind === 'settlement' ? 'Cerrada' : undefined;
}

function dedupeOptions(options: readonly PeriodOption[]): readonly PeriodOption[] {
  const seen = new Set<string>();
  const unique: PeriodOption[] = [];
  for (const option of options) {
    if (seen.has(option.token)) continue;
    seen.add(option.token);
    unique.push(option);
  }
  return unique;
}

/** The debounce the server search waits after the last keystroke before asking for page 1. */
const searchDebounceMs = 250;

type LoadingState = 'idle' | 'search' | 'more';

/**
 * Searchable period selector shared by Compras, Caja and Métricas: the trigger is a button that shows
 * the chosen period and opens the shared overlay family as a modal. The legacy mode filters the offered
 * options locally and literally; the server-driven mode (when `loadPage` is provided) keeps the fixed
 * anchors on top and asks the server for closed settlements with a ~250 ms debounce, accumulating pages
 * of 12 with `Ver más rendiciones (quedan N)`, ignoring stale answers, keeping 44 px scrollable rows,
 * arrow/Home/End/Enter/Escape keyboard navigation with `scrollIntoView` and the `useDialogFocus` contract.
 */
export default function PeriodPicker({
  id, label = 'Período', value, pinned, options = [], anchors, loadPage,
  selectedOption, anchorsLabel = 'Anclas fijas', onChange, disabled = false,
  title = 'Elegir período', subtitle, searchPlaceholder, emptyHint,
}: PeriodPickerProps) {
  const baseId = (useId().replace(/[^a-zA-Z0-9_-]/g, '') || 'period-picker');
  const titleId = `${baseId}-title`;
  const searchId = `${baseId}-search`;
  const listId = `${baseId}-list`;
  const labelId = `${baseId}-label`;
  const valueId = `${baseId}-value`;
  const triggerId = id ?? `${baseId}-trigger`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const serverMode = loadPage !== undefined;
  const anchorList: readonly PeriodOption[] = serverMode
    ? (anchors ?? (pinned === undefined ? [] : [pinned]))
    : [];

  const panelRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [loaded, setLoaded] = useState<readonly PeriodOption[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState<LoadingState>('idle');
  const [searchFailed, setSearchFailed] = useState(false);
  const [loadedSearch, setLoadedSearch] = useState('');
  const [loadedPage, setLoadedPage] = useState(1);

  const openRef = useRef(false);
  const requestRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const positionTokenRef = useRef<string | null>(null);
  const optionRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const activeRef = useRef(-1);
  const anchorsRef = useRef<readonly PeriodOption[]>(anchorList);
  anchorsRef.current = anchorList;

  const close = () => {
    openRef.current = false;
    cancelPending();
    setOpen(false);
  };
  useDialogFocus(open, panelRef, false, close, '[data-period-search]');

  // Opening and dismissing the dialog are the two ends of every server request it made.
  useEffect(() => () => {
    if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    abortRef.current?.abort();
    requestRef.current += 1;
  }, []);

  const legacyAll = pinned === undefined ? [...options] : [pinned, ...options];
  const known = serverMode
    ? [...anchorList, ...loaded, ...(selectedOption === undefined ? [] : [selectedOption])]
    : legacyAll;
  const selected = known.find(option => option.token === value) ?? null;

  const needle = query.trim().toLocaleLowerCase();
  const visible = serverMode ? [] : legacyAll.filter(option => {
    if (needle === '') return true;
    const detail = typeof option.description === 'string' ? option.description : '';
    const haystack = [option.label, detail, option.keywords ?? '', option.tag ?? '', option.token]
      .join(' ').toLocaleLowerCase();
    return haystack.includes(needle);
  });
  const serverRows = serverMode ? [...anchorList, ...loaded] : [];
  const rows = serverMode ? serverRows : visible;
  const active = serverMode
    ? (rows.length === 0 || activeIndex < 0 ? -1 : Math.min(activeIndex, rows.length - 1))
    : (rows.length === 0 ? -1 : Math.min(activeIndex, rows.length - 1));
  activeRef.current = active;
  const legacyTotal = legacyAll.length;
  const trimmedQuery = query.trim();
  const remaining = total === null ? 0 : Math.max(0, total - loaded.length);
  const serverEmpty = serverMode && loading === 'idle' && !searchFailed
    && total === 0 && trimmedQuery !== '';
  const activeOption = serverMode && active >= 0 ? serverRows[active] : undefined;
  const confirmLabel = selected !== null && selected.kind === 'settlement'
    ? `Ver ${selected.label}` : 'Ver período';
  const searchPlaceholderValue = searchPlaceholder ?? (serverMode
    ? 'Número o fecha — p. ej. 104 o dic 2026' : 'Rendición #, desde, hasta');

  let serverResult: ReactNode;
  if (loading === 'search' || (total === null && !searchFailed)) {
    serverResult = 'Buscando rendiciones…';
  } else if (searchFailed) {
    serverResult = 'No se pudieron leer los períodos.';
  } else if (trimmedQuery !== '') {
    serverResult = total === 0
      ? `Sin coincidencias para «${trimmedQuery}»`
      : `${loaded.length} coincidencias de ${total}`;
  } else if (total === 0) {
    serverResult = 'Sin rendiciones cerradas';
  } else {
    serverResult = `Mostrando 1–${loaded.length} de ${total}`;
  }
  if (loading === 'more') {
    serverResult = <>{serverResult}{' · Cargando más rendiciones…'}</>;
  }

  function scrollActiveIntoView(index: number) {
    const element = optionRefs.current[index];
    if (element !== null && element !== undefined && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }

  function cancelPending() {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    requestRef.current += 1;
  }

  function requestPage(search: string, page: number, more: boolean) {
    if (loadPage === undefined) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = requestRef.current + 1;
    requestRef.current = seq;
    setSearchFailed(false);
    setLoading(more ? 'more' : 'search');
    if (!more) {
      setLoaded([]);
      setTotal(null);
    }
    setLoadedPage(page);
    setLoadedSearch(search);
    let promise: Promise<PeriodSearchPage>;
    try {
      promise = loadPage(search, page, controller.signal);
    } catch {
      if (seq === requestRef.current) {
        setLoading('idle');
        setSearchFailed(true);
      }
      return;
    }
    promise.then(result => {
      if (seq !== requestRef.current || !openRef.current) return;
      const fresh = dedupeOptions(result.options);
      const anchorsNow = anchorsRef.current;
      if (more) {
        setLoaded(previous => dedupeOptions([...previous, ...fresh]));
        setTotal(result.total);
        setLoading('idle');
        if (activeRef.current >= 0) scrollActiveIntoView(activeRef.current);
        return;
      }
      setLoaded(fresh);
      setTotal(result.total);
      setLoading('idle');
      const pendingToken = positionTokenRef.current;
      positionTokenRef.current = null;
      let nextActive = activeRef.current;
      if (pendingToken !== null) {
        nextActive = -1;
        const anchorIndex = anchorsNow.findIndex(option => option.token === pendingToken);
        if (anchorIndex >= 0) nextActive = anchorIndex;
        else {
          const rowIndex = fresh.findIndex(option => option.token === pendingToken);
          if (rowIndex >= 0) nextActive = anchorsNow.length + rowIndex;
        }
      }
      if (nextActive < 0 && fresh.length > 0) {
        nextActive = search !== '' ? anchorsNow.length : 0;
      }
      setActiveIndex(nextActive);
      activeRef.current = nextActive;
    }, failure => {
      if (seq !== requestRef.current || !openRef.current) return;
      const aborted = controller.signal.aborted
        || (typeof failure === 'object' && failure !== null && 'name' in failure
          && (failure as { name?: string }).name === 'AbortError');
      if (aborted) return;
      setLoading('idle');
      setSearchFailed(true);
    });
  }

  function openPicker() {
    if (disabled) return;
    openRef.current = true;
    if (!serverMode) {
      const selectedIndex = legacyAll.findIndex(option => option.token === value);
      setQuery('');
      setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
      setOpen(true);
      return;
    }
    cancelPending();
    setQuery('');
    setLoaded([]);
    setTotal(null);
    setLoading('idle');
    setSearchFailed(false);
    setLoadedSearch('');
    setLoadedPage(1);
    const anchorIndex = anchorList.findIndex(option => option.token === value);
    if (anchorIndex >= 0) {
      setActiveIndex(anchorIndex);
      activeRef.current = anchorIndex;
      positionTokenRef.current = null;
    } else {
      setActiveIndex(-1);
      activeRef.current = -1;
      positionTokenRef.current = value === '' ? null : value;
    }
    setOpen(true);
    requestPage('', 1, false);
  }

  function choose(option: PeriodOption | undefined) {
    if (option === undefined) return;
    const offered = serverMode
      ? anchorList.some(candidate => candidate.token === option.token)
        || loaded.some(candidate => candidate.token === option.token)
      : (pinned !== undefined && pinned.token === option.token)
        || options.some(candidate => candidate.token === option.token);
    if (!offered) return;
    onChange(option.token);
    close();
  }

  function onInputChange(next: string) {
    setQuery(next);
    if (!serverMode) {
      setActiveIndex(0);
      return;
    }
    cancelPending();
    setActiveIndex(-1);
    activeRef.current = -1;
    positionTokenRef.current = null;
    setLoaded([]);
    setTotal(null);
    setSearchFailed(false);
    setLoading('search');
    setLoadedSearch(next.trim());
    setLoadedPage(1);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      if (!openRef.current) return;
      requestPage(next.trim(), 1, false);
    }, searchDebounceMs);
  }

  function clearSearch() {
    if (!serverMode) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    cancelPending();
    setQuery('');
    setActiveIndex(-1);
    activeRef.current = -1;
    positionTokenRef.current = null;
    setLoadedSearch('');
    setLoadedPage(1);
    setSearchFailed(false);
    requestPage('', 1, false);
  }

  function loadMore() {
    if (!serverMode || loading !== 'idle' || total === null) return;
    if (total - loaded.length <= 0) return;
    requestPage(loadedSearch, loadedPage + 1, true);
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (rows.length === 0) return;
    if (event.key === 'Enter') {
      const option = active >= 0 ? rows[active] : undefined;
      if (option === undefined) return;
      event.preventDefault();
      choose(option);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp'
      && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const current = active;
    const next = event.key === 'ArrowDown'
      ? (current < 0 ? 0 : (current + 1) % rows.length)
      : event.key === 'ArrowUp'
        ? (current < 0 ? rows.length - 1 : (current - 1 + rows.length) % rows.length)
        : event.key === 'Home' ? 0 : rows.length - 1;
    setActiveIndex(next);
    activeRef.current = next;
    if (serverMode) scrollActiveIntoView(next);
  }

  function renderServerOption(option: PeriodOption, index: number) {
    const description = optionDescription(option);
    const tag = optionTag(option);
    return <button key={option.token} id={optionId(index)}
      ref={element => { optionRefs.current[index] = element; }}
      type="button" role="option" tabIndex={-1}
      className='ui-period-option'
      data-period-token={option.token} data-active={index === active ? 'true' : 'false'}
      aria-selected={option.token === value} aria-current={option.token === value ? 'true' : undefined}
      onMouseMove={() => { setActiveIndex(index); activeRef.current = index; }}
      onClick={() => choose(option)}>
      <span className="ui-period-option-main">
        <strong>{option.label}</strong>
        {description !== undefined && description !== null && <small>{description}</small>}
      </span>
      {tag !== undefined && <span className="ui-period-tag">{tag}</span>}
    </button>;
  }

  return <>
    <div className="ui-period-field">
      <label id={labelId} className="ui-period-label" htmlFor={triggerId}>{label}</label>
      <button id={triggerId} type="button" className="ui-period-trigger" disabled={disabled}
        data-period-token={selected === null ? '' : selected.token}
        aria-haspopup="dialog" aria-expanded={open}
        aria-labelledby={`${labelId} ${valueId}`} onClick={openPicker}>
        <span id={valueId} className="ui-period-trigger-value">
          {selected === null ? 'Elegí un período' : selected.label}
        </span>
        <span className="ui-period-caret" aria-hidden="true">▾</span>
      </button>
    </div>

    {open && <div className="ui-overlay-backdrop ui-modal-backdrop" data-overlay-backdrop
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <section ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        tabIndex={-1} className="ui-modal ui-period-modal ui-overlay-adaptive">
        <header className="ui-period-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle !== undefined && subtitle !== null && <p className="ui-period-sub">{subtitle}</p>}
          </div>
          <button type="button" className="ui-period-close" aria-label="Cerrar" onClick={close}>
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div className="ui-period-body">
          <label htmlFor={searchId}>Buscar período</label>
          <input id={searchId} data-period-search type="search" value={query}
            placeholder={searchPlaceholderValue} autoComplete="off" spellCheck={false}
            aria-controls={listId} aria-activedescendant={active >= 0 ? optionId(active) : undefined}
            onChange={event => onInputChange(event.target.value)}
            onKeyDown={onSearchKeyDown} />
          <p className="ui-period-result" role="status">
            {serverMode
              ? serverResult
              : visible.length === 0
                ? `Sin coincidencias para «${query.trim()}»`
                : <>Mostrando <b>{visible.length}</b> de <b>{legacyTotal}</b> períodos · ↑↓ para mover, Enter para elegir</>}
          </p>
          {serverMode ? <>
            <div className="ui-period-list" id={listId} role="listbox" aria-label="Períodos disponibles">
              {anchorList.length > 0 && <fieldset className="ui-period-group">
                <legend className="ui-period-group-label">{anchorsLabel}</legend>
                {anchorList.map((option, index) => renderServerOption(option, index))}
              </fieldset>}
              {loaded.length > 0 && <fieldset className="ui-period-group">
                <legend className="ui-period-group-label">Rendiciones cerradas</legend>
                {loaded.map((option, offset) =>
                  renderServerOption(option, anchorList.length + offset))}
              </fieldset>}
            </div>
            {remaining > 0 && <button type="button" className="ui-period-more"
              disabled={loading !== 'idle'} onClick={loadMore}>
              {`Ver más rendiciones (quedan ${remaining})`}
            </button>}
            {serverEmpty && <div className="ui-period-empty">
              <p><strong>{`No hay rendición que coincida con «${trimmedQuery}»`}</strong></p>
              <button type="button" onClick={clearSearch}>Limpiar búsqueda</button>
            </div>}
          </> : (visible.length > 0
            ? <div className="ui-period-list" id={listId} role="listbox" aria-label="Períodos publicados">
              {visible.map((option, index) => {
                const description = optionDescription(option);
                const tag = optionTag(option);
                return <button key={option.token} id={optionId(index)}
                  ref={element => { optionRefs.current[index] = element; }}
                  type="button" role="option" tabIndex={-1}
                  className='ui-period-option'
                  data-period-token={option.token} data-active={index === active ? 'true' : 'false'}
                  aria-selected={option.token === value}
                  aria-current={option.token === value ? 'true' : undefined}
                  onMouseMove={() => setActiveIndex(index)} onClick={() => choose(option)}>
                  <span className="ui-period-option-main">
                    <strong>{option.label}</strong>
                    {description !== undefined && description !== null && <small>{description}</small>}
                  </span>
                  {tag !== undefined && <span className="ui-period-tag">{tag}</span>}
                </button>;
              })}
            </div>
            : <div className="ui-period-empty">
              <p><strong>Sin coincidencias</strong></p>
              <p>{`Sin períodos para «${query.trim()}».`}</p>
              <p>{emptyHint ?? `Probá con el número de rendición, el mes en texto o limpiá la búsqueda para ver los ${legacyTotal} períodos publicados.`}</p>
              <button type="button" onClick={clearSearch}>Limpiar búsqueda</button>
            </div>)}
        </div>
        <fieldset className="ui-modal-actions ui-period-actions">
          <button type="button" onClick={close}>Cancelar</button>
          {serverMode && <button type="button" className="primary ui-period-confirm"
            disabled={activeOption === undefined} onClick={() => choose(activeOption)}>
            {confirmLabel}
          </button>}
        </fieldset>
      </section>
    </div>}
  </>;
}
