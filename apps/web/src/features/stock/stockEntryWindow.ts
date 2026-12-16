/**
 * Windowing of the two bounded lists of the ingress desk.
 *
 * The row height is shared with the fixed rows of stock-entry.css: every
 * rendered row keeps that fixed height while scrolling, so the spacers above
 * and below measure exactly the rows left off screen.
 */
export const stockWindowRowHeight = 56;
export const stockWindowOverscanRows = 4;
export const stockWindowFallbackViewport = 480;

export interface StockWindowInput {
  readonly total: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly pinnedIndex?: number;
  readonly rowHeight?: number;
  readonly overscan?: number;
}

export interface StockWindowResult {
  readonly start: number;
  readonly end: number;
  readonly top: number;
  readonly bottom: number;
}

/**
 * The slice of a fixed-height list to render for a scroll position, plus the
 * fixed-height spacers above and below it. The window clamps to the rows that
 * exist, falls back to a measurable viewport before the container is measured,
 * and keeps a pinned row (keyboard focus) rendered even outside the window.
 */
export function stockWindowRange(input: StockWindowInput): StockWindowResult {
  const { total, scrollTop, viewportHeight, pinnedIndex } = input;
  const rowHeight = input.rowHeight ?? stockWindowRowHeight;
  const overscan = input.overscan ?? stockWindowOverscanRows;
  if (!Number.isFinite(total) || total <= 0) {
    return { start: 0, end: 0, top: 0, bottom: 0 };
  }
  const viewport = viewportHeight > 0 ? viewportHeight : stockWindowFallbackViewport;
  const scroll = scrollTop > 0 ? scrollTop : 0;
  const firstVisible = Math.min(Math.floor(scroll / rowHeight), total - 1);
  const lastVisible = Math.ceil((scroll + viewport) / rowHeight);
  let start = Math.max(0, firstVisible - overscan);
  let end = Math.min(total, lastVisible + 1 + overscan);
  if (pinnedIndex !== undefined && Number.isInteger(pinnedIndex) && pinnedIndex >= 0 && pinnedIndex < total) {
    if (pinnedIndex < start) start = pinnedIndex;
    if (pinnedIndex >= end) end = Math.min(total, pinnedIndex + 1);
  }
  return { start, end, top: start * rowHeight, bottom: (total - end) * rowHeight };
}
