import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import HistoryPager from './HistoryPager';

const pager = (overrides: Partial<Parameters<typeof HistoryPager>[0]> = {}) => ({
  ariaLabel: 'Paginación del historial de ajustes',
  rowsLabel: 'Ajustes por página',
  id: 'adjustment-history-size',
  pageNumber: 2,
  pageSize: 25,
  pageSizes: [10, 25, 50] as const,
  nextDisabled: false,
  onPageSize: vi.fn((_: number) => {}),
  onPrevious: vi.fn(() => {}),
  onNext: vi.fn(() => {}),
  ...overrides,
});

it('writes the history pager exactly as the screens write it', () => {
  const { container } = render(<HistoryPager {...pager()} />);
  const nav = container.firstElementChild;
  expect(nav?.tagName).toBe('NAV');
  expect(nav?.className).toBe('pager');
  expect(nav).toHaveAttribute('aria-label', 'Paginación del historial de ajustes');
  expect(screen.getByRole('navigation', { name: 'Paginación del historial de ajustes' })).toBe(nav);
  expect([...nav!.children].map(child => child.tagName)).toEqual(['DIV']);
  const controls = nav!.firstElementChild!;
  expect(controls.className).toBe('page-controls');
  expect([...controls.children].map(child => child.tagName)).toEqual(['LABEL', 'SELECT', 'BUTTON', 'SPAN', 'BUTTON']);
  expect(screen.getByLabelText('Ajustes por página')).toHaveAttribute('id', 'adjustment-history-size');
  expect(screen.getByRole('combobox')).toHaveValue('25');
  expect([...screen.getByRole('combobox').children].map(option => option.textContent)).toEqual(['10', '25', '50']);
  expect([...screen.getByRole('combobox').children].every(option => !option.hasAttribute('value'))).toBe(true);
  expect(screen.getByText('Anterior página')).toHaveAttribute('type', 'button');
  const current = screen.getByText('Página 2');
  expect(current).toHaveAttribute('aria-current', 'page');
  expect(current).not.toHaveAttribute('class');
  expect(screen.getByText('Siguiente página')).toHaveAttribute('type', 'button');
});

it('omits the aria-label when the screen states none', () => {
  const { container } = render(<HistoryPager {...pager({ ariaLabel: undefined })} />);
  expect(container.firstElementChild?.hasAttribute('aria-label')).toBe(false);
});

it('lets the screen own the page cap on the next button', () => {
  const { unmount } = render(<HistoryPager {...pager({ nextDisabled: false })} />);
  expect(screen.getByText('Siguiente página')).toBeEnabled();
  unmount();
  render(<HistoryPager {...pager({ nextDisabled: true })} />);
  expect(screen.getByText('Siguiente página')).toBeDisabled();
});

it('refuses the previous page at the first one', () => {
  render(<HistoryPager {...pager({ pageNumber: 1 })} />);
  expect(screen.getByText('Anterior página')).toBeDisabled();
});

it('hands the two page buttons to the screen', () => {
  const props = pager();
  render(<HistoryPager {...props} />);
  fireEvent.click(screen.getByText('Anterior página'));
  fireEvent.click(screen.getByText('Siguiente página'));
  expect(props.onPrevious).toHaveBeenCalledTimes(1);
  expect(props.onNext).toHaveBeenCalledTimes(1);
  expect(props.onPageSize).not.toHaveBeenCalled();
});

it('hands the chosen size over as a number, leaving the screen its own valid sizes', () => {
  const props = pager();
  render(<HistoryPager {...props} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '50' } });
  expect(props.onPageSize).toHaveBeenCalledWith(50);
  // The guard is the screen's: the component never decides which sizes are valid.
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } });
  expect(props.onPageSize).toHaveBeenLastCalledWith(0);
});
