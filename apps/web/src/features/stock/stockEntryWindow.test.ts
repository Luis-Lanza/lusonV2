import { describe, expect, it } from 'vitest';
import {
  stockWindowFallbackViewport, stockWindowOverscanRows, stockWindowRange, stockWindowRowHeight,
} from './stockEntryWindow';

/**
 * Windowing of the two bounded lists of the ingress desk. The row height is shared
 * with stock-entry.css (fixed rows that stay measurable while scrolling) and the
 * viewport comes from the scroll container; no dependency is added.
 */
describe('stock entry windowing', () => {
  it('documents the fixed row height, the overscan and the fallback viewport', () => {
    expect(stockWindowRowHeight).toBe(56);
    expect(stockWindowOverscanRows).toBe(4);
    expect(stockWindowFallbackViewport).toBe(480);
  });

  it('renders nothing for an empty list', () => {
    expect(stockWindowRange({ total: 0, scrollTop: 0, viewportHeight: 560 }))
      .toEqual({ start: 0, end: 0, top: 0, bottom: 0 });
    expect(stockWindowRange({ total: -3, scrollTop: 120, viewportHeight: 560 }))
      .toEqual({ start: 0, end: 0, top: 0, bottom: 0 });
  });

  it('renders a filtered list down to a few rows in full', () => {
    expect(stockWindowRange({ total: 3, scrollTop: 0, viewportHeight: 560 }))
      .toEqual({ start: 0, end: 3, top: 0, bottom: 0 });
    // The browser may keep a stale scrollTop when the filter shrinks the list:
    // the window still clamps to the rows that exist.
    expect(stockWindowRange({ total: 2, scrollTop: 4000, viewportHeight: 560 }))
      .toEqual({ start: 0, end: 2, top: 0, bottom: 0 });
  });

  it('renders only the visible window plus the overscan at the top of a long list', () => {
    const range = stockWindowRange({ total: 100, scrollTop: 0, viewportHeight: 560 });
    expect(range.start).toBe(0);
    // 560 / 56 = 10 full rows, one for the partial edge, plus 4 above and 4 below.
    expect(range.end).toBe(15);
    expect(range.top).toBe(0);
    expect(range.bottom).toBe((100 - 15) * stockWindowRowHeight);
  });

  it('moves the window with the scroll and keeps fixed-height spacers', () => {
    const range = stockWindowRange({ total: 100, scrollTop: 2800, viewportHeight: 560 });
    expect(range.start).toBe(46);
    expect(range.end).toBe(65);
    expect(range.top).toBe(46 * stockWindowRowHeight);
    expect(range.bottom).toBe((100 - 65) * stockWindowRowHeight);
    expect(range.start).toBeLessThanOrEqual(Math.floor(2800 / stockWindowRowHeight));
    expect(range.end).toBeGreaterThan(Math.floor(2800 / stockWindowRowHeight));
    // The spacers plus the rendered rows always measure the whole list.
    expect(range.top + (range.end - range.start) * stockWindowRowHeight + range.bottom)
      .toBe(100 * stockWindowRowHeight);
  });

  it('clamps the window to the last rows when the scroll goes past the end', () => {
    const range = stockWindowRange({ total: 40, scrollTop: 100_000, viewportHeight: 560 });
    expect(range.end).toBe(40);
    expect(range.start).toBe(35);
    expect(range.top).toBe(35 * stockWindowRowHeight);
    expect(range.bottom).toBe(0);
  });

  it('keeps a focused row rendered when it falls outside the visible window', () => {
    const range = stockWindowRange({ total: 100, scrollTop: 0, viewportHeight: 560, pinnedIndex: 80 });
    expect(range.start).toBe(0);
    expect(range.end).toBeGreaterThanOrEqual(81);
    expect(range.end - range.start).toBeLessThan(100);
  });

  it('falls back to a measurable viewport when the container has not been measured yet', () => {
    const range = stockWindowRange({ total: 100, scrollTop: 0, viewportHeight: 0 });
    expect(range.end).toBeGreaterThan(1);
    expect(range.end).toBeLessThan(100);
    expect(range.end).toBe(Math.ceil(stockWindowFallbackViewport / stockWindowRowHeight) + 1
      + stockWindowOverscanRows);
  });

  it('accepts another row height without changing the contract', () => {
    const range = stockWindowRange({ total: 20, scrollTop: 200, viewportHeight: 200, rowHeight: 40, overscan: 1 });
    expect(range.start).toBe(4);
    expect(range.end).toBe(12);
    expect(range.top).toBe(160);
    expect(range.bottom).toBe(320);
  });
});
