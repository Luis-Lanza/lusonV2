import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useDialogFocus } from './useDialogFocus';
import './overlay.css';
import './period-picker.css';

/** One period the picker may offer: its wire token, its label and the literal text its search matches. */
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
}

export interface PeriodPickerProps {
  /** Id of the trigger button, so callers can keep a stable hook. */
  id?: string;
  /** Visual label of the field and first half of the trigger's accessible name. */
  label?: string;
  /** The token currently chosen; a token this picker never offered is not presented as chosen. */
  value: string;
  /** An optional pinned entry offered first (for example the live "en curso" window). */
  pinned?: PeriodOption;
  /** Every other period the server published, in the order it publishes them. */
  options: readonly PeriodOption[];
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
 * Searchable period selector shared by Caja and Métricas: the trigger is a button that shows the
 * chosen period and opens the shared overlay family as a modal, with a literal search over the
 * published options, arrow-key navigation and Enter to pick, Escape/close/backdrop to dismiss, the
 * dialog focus contract of `useDialogFocus`, a "Sin coincidencias" empty state and 44 px scrollable
 * rows inside the modal.
 */
export default function PeriodPicker({
  id, label = 'Período', value, pinned, options, onChange, disabled = false,
  title = 'Elegir período', subtitle, searchPlaceholder = 'Rendición #, desde, hasta', emptyHint,
}: PeriodPickerProps) {
  const baseId = (useId().replace(/[^a-zA-Z0-9_-]/g, '') || 'period-picker');
  const titleId = `${baseId}-title`;
  const searchId = `${baseId}-search`;
  const listId = `${baseId}-list`;
  const labelId = `${baseId}-label`;
  const valueId = `${baseId}-value`;
  const triggerId = id ?? `${baseId}-trigger`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const panelRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const close = () => setOpen(false);
  useDialogFocus(open, panelRef, false, close, '[data-period-search]');

  const all = pinned === undefined ? [...options] : [pinned, ...options];
  const selected = all.find(option => option.token === value) ?? null;

  const needle = query.trim().toLocaleLowerCase();
  const visible = all.filter(option => {
    if (needle === '') return true;
    const detail = typeof option.description === 'string' ? option.description : '';
    const haystack = [option.label, detail, option.keywords ?? '', option.tag ?? '', option.token]
      .join(' ').toLocaleLowerCase();
    return haystack.includes(needle);
  });
  const active = visible.length === 0 ? -1 : Math.min(activeIndex, visible.length - 1);
  const total = all.length;

  function openPicker() {
    if (disabled) return;
    const selectedIndex = all.findIndex(option => option.token === value);
    setQuery('');
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function choose(option: PeriodOption) {
    const offered = (pinned !== undefined && pinned.token === option.token)
      || options.some(candidate => candidate.token === option.token);
    if (!offered) return;
    onChange(option.token);
    setOpen(false);
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (visible.length === 0) return;
    const current = active < 0 ? 0 : active;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current + 1) % visible.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current - 1 + visible.length) % visible.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(visible.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(visible[current]);
    }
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
            placeholder={searchPlaceholder} autoComplete="off"
            aria-controls={listId} aria-activedescendant={active >= 0 ? optionId(active) : undefined}
            onChange={event => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={onSearchKeyDown} />
          <p className="ui-period-result" role="status">
            {visible.length === 0
              ? `Sin coincidencias para «${query.trim()}»`
              : <>Mostrando <b>{visible.length}</b> de <b>{total}</b> períodos · ↑↓ para mover, Enter para elegir</>}
          </p>
          {visible.length > 0
            ? <div className="ui-period-list" id={listId} role="listbox" aria-label="Períodos publicados">
              {visible.map((option, index) => <button key={option.token} id={optionId(index)}
                type="button" role="option" tabIndex={-1}
                className='ui-period-option'
                data-period-token={option.token} data-active={index === active ? 'true' : 'false'}
                aria-selected={option.token === value} aria-current={option.token === value ? 'true' : undefined}
                onMouseMove={() => setActiveIndex(index)} onClick={() => choose(option)}>
                <span className="ui-period-option-main">
                  <strong>{option.label}</strong>
                  {option.description !== undefined && option.description !== null
                    && <small>{option.description}</small>}
                </span>
                {option.tag !== undefined && option.tag !== '' && <span className="ui-period-tag">{option.tag}</span>}
              </button>)}
            </div>
            : <div className="ui-period-empty">
              <p><strong>Sin coincidencias</strong></p>
              <p>{`Sin períodos para «${query.trim()}».`}</p>
              <p>{emptyHint ?? `Probá con el número de rendición, el mes en texto o limpiá la búsqueda para ver los ${total} períodos publicados.`}</p>
              <button type="button" onClick={() => { setQuery(''); setActiveIndex(0); }}>Limpiar búsqueda</button>
            </div>}
        </div>
        <fieldset className="ui-modal-actions ui-period-actions">
          <button type="button" onClick={close}>Cancelar</button>
        </fieldset>
      </section>
    </div>}
  </>;
}
