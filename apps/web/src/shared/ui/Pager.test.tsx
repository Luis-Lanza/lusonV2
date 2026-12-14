import { fireEvent, render, screen } from '@testing-library/react';
import type { SetStateAction } from 'react';
import { expect, it, vi } from 'vitest';
import Pager from './Pager';

const pager = (overrides: Partial<Parameters<typeof Pager>[0]> = {}) => ({
  ariaLabel: 'Paginación del catálogo de otros productos',
  rowsLabel: 'Productos por página',
  id: 'catalog-other-products-page-size',
  unit: { one: 'producto', many: 'productos' },
  ready: true,
  pageNumber: 2,
  pageSize: 25,
  pageSizes: [10, 25, 50] as const,
  total: 300,
  firstRow: 26,
  lastRow: 50,
  busy: false,
  setPageNumber: vi.fn((_: SetStateAction<number>) => {}),
  setPageSize: vi.fn((_: SetStateAction<number>) => {}),
  ...overrides,
});

it('writes the catalogue pager exactly as the screens write it', () => {
  const props = pager();
  const { container } = render(<Pager {...props} />);
  const nav = container.firstElementChild;
  expect(nav?.tagName).toBe('NAV');
  expect(nav?.className).toBe('pager');
  expect(nav).toHaveAttribute('aria-label', 'Paginación del catálogo de otros productos');
  expect(screen.getByRole('navigation', { name: 'Paginación del catálogo de otros productos' })).toBe(nav);
  expect([...nav!.children].map(child => child.tagName)).toEqual(['SPAN', 'DIV']);
  const range = nav!.querySelector('.range');
  expect(range).toHaveAttribute('aria-live', 'polite');
  expect(range?.textContent).toBe('Mostrando 26–50 de 300 productos');
  expect(screen.getByLabelText('Productos por página')).toBe(screen.getByRole('combobox'));
  expect(screen.getByRole('combobox')).toHaveAttribute('id', 'catalog-other-products-page-size');
  expect(screen.getByRole('combobox')).toHaveValue('25');
  expect([...screen.getByRole('combobox').children].map(option => option.textContent)).toEqual(['10', '25', '50']);
  const current = nav!.querySelector('.current-page');
  expect(current).toHaveAttribute('aria-current', 'page');
  expect(current?.textContent).toBe('2');
  expect(screen.getByText('Página anterior')).toHaveAttribute('type', 'button');
  expect(screen.getByText('Siguiente página')).toHaveAttribute('type', 'button');
});

it.each([[1, 'producto'], [0, 'productos'], [2, 'productos']] as const)(
  'counts %i rows in the singular or the plural the screen states', (total, word) => {
    const { container } = render(<Pager {...pager({ total, unit: { one: 'producto', many: 'productos' } })} />);
    expect(container.querySelector('.range')?.textContent).toBe(`Mostrando 26–50 de ${total} ${word}`);
  });

it('says it has nothing loaded and refuses the next page while the list is missing', () => {
  render(<Pager {...pager({ ready: false })} />);
  expect(screen.getByText('Sin resultados cargados.')).toBeVisible();
  expect(screen.getByText('Siguiente página')).toBeDisabled();
  expect(screen.getByText('Página anterior')).toBeEnabled();
});

it('disables the whole control while the screen is busy', () => {
  render(<Pager {...pager({ busy: true })} />);
  expect(screen.getByRole('combobox')).toBeDisabled();
  expect(screen.getByText('Página anterior')).toBeDisabled();
  expect(screen.getByText('Siguiente página')).toBeDisabled();
});

it('refuses the previous page at the first one and the next at the last one', () => {
  const { unmount } = render(<Pager {...pager({ pageNumber: 1 })} />);
  expect(screen.getByText('Página anterior')).toBeDisabled();
  expect(screen.getByText('Siguiente página')).toBeEnabled();
  unmount();
  render(<Pager {...pager({ pageNumber: 12 })} />);
  expect(screen.getByText('Siguiente página')).toBeDisabled();
});

it('asks the screen for the previous and the next page with the updater it already used', () => {
  const setPageNumber = vi.fn((_: SetStateAction<number>) => {});
  const setPageSize = vi.fn((_: SetStateAction<number>) => {});
  render(<Pager {...pager({ setPageNumber, setPageSize })} />);
  fireEvent.click(screen.getByText('Página anterior'));
  fireEvent.click(screen.getByText('Siguiente página'));
  const updates: SetStateAction<number>[] = setPageNumber.mock.calls.map(call => call[0]);
  expect(updates).toHaveLength(2);
  expect(updates.map(update => typeof update === 'function' ? update(2) : update)).toEqual([1, 3]);
  expect(setPageSize).not.toHaveBeenCalled();
});

it('accepts only the page sizes the screen lists and restarts at the first page', () => {
  const props = pager();
  render(<Pager {...props} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '50' } });
  expect(props.setPageNumber).toHaveBeenCalledWith(1);
  expect(props.setPageSize).toHaveBeenCalledWith(50);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } });
  expect(props.setPageSize).toHaveBeenCalledTimes(1);
  expect(props.setPageNumber).toHaveBeenCalledTimes(1);
});
