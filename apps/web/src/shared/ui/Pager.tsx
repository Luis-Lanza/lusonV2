import type { Dispatch, SetStateAction } from 'react';

/**
 * The catalogue pager: the range line, the page-size select and the two page buttons, in the
 * order and with the labels the catalogue screens already write. It owns the controls; the
 * screen owns the state, so the setters arrive unchanged and every click behaves as before.
 */
export default function Pager({ ariaLabel, rowsLabel, id, unit, ready, pageNumber, pageSize, pageSizes, total,
  firstRow, lastRow, busy, setPageNumber, setPageSize }: {
  ariaLabel: string; rowsLabel: string; id: string;
  /** The screen's own words for one row and for many; «baterías» is the same for both. */
  unit: { readonly one: string; readonly many: string };
  /** The list this page belongs to has been read. */
  ready: boolean;
  pageNumber: number; pageSize: number; pageSizes: readonly number[]; total: number;
  firstRow: number; lastRow: number; busy: boolean;
  setPageNumber: Dispatch<SetStateAction<number>>;
  setPageSize: Dispatch<SetStateAction<number>>;
}) {
  return <footer className="pager" aria-label={ariaLabel}>
    <span className="range" aria-live="polite">{ready
      ? `Mostrando ${firstRow}–${lastRow} de ${total} ${total === 1 ? unit.one : unit.many}`
      : 'Sin resultados cargados.'}</span>
    <div className="page-controls">
      <label htmlFor={id}>{rowsLabel}</label>
      <select id={id} value={pageSize} disabled={busy}
        onChange={event => {
          const next = Number(event.target.value);
          if (pageSizes.includes(next)) { setPageNumber(1); setPageSize(next); }
        }}>{pageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select>
      <button type="button" disabled={busy || pageNumber <= 1} onClick={() => setPageNumber(value => Math.max(1, value - 1))}>Página anterior</button>
      <span className="current-page" aria-current="page">{pageNumber}</span>
      <button type="button" disabled={busy || !ready || pageNumber * pageSize >= total}
        onClick={() => setPageNumber(value => value + 1)}>Siguiente página</button>
    </div>
  </footer>;
}
