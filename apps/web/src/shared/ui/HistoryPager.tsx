/**
 * The history pager: the page-size select, the two page buttons and «Página N», without the
 * range line the catalogue pager carries. The screen owns its page cap, its valid sizes and
 * the words of the current page, so those arrive as props and the markup stays identical.
 */
export default function HistoryPager({ ariaLabel, rowsLabel, id, pageNumber, pageSize, pageSizes, nextDisabled,
  onPageSize, onPrevious, onNext }: {
  ariaLabel?: string; rowsLabel: string; id: string;
  pageNumber: number; pageSize: number; pageSizes: readonly number[]; nextDisabled: boolean;
  onPageSize: (size: number) => void; onPrevious: () => void; onNext: () => void;
}) {
  return <footer className="pager" aria-label={ariaLabel}><div className="page-controls">
    <label htmlFor={id}>{rowsLabel}</label>
    <select id={id} value={pageSize} onChange={event => {
      onPageSize(Number(event.target.value));
    }}>{pageSizes.map(value => <option key={value}>{value}</option>)}</select>
    <button type="button" disabled={pageNumber <= 1} onClick={onPrevious}>Anterior página</button>
    <span aria-current="page">Página {pageNumber}</span>
    <button type="button" disabled={nextDisabled} onClick={onNext}>Siguiente página</button>
  </div></footer>;
}
