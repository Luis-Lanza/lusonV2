import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import Chip from './Chip';

it.each([
  [undefined, 'catalog-chip'],
  ['ok', 'catalog-chip ok'],
  ['short', 'catalog-chip short'],
] as const)('writes the %s chip exactly as the screens write it', (tone, className) => {
  const { container } = render(<Chip tone={tone}>Baterías</Chip>);
  expect(container.children).toHaveLength(1);
  const chip = container.firstElementChild;
  expect(chip?.tagName).toBe('SPAN');
  expect(chip?.className).toBe(className);
  expect(chip?.textContent).toBe('Baterías');
  expect(chip?.hasAttribute('title')).toBe(false);
});

it('carries the title only when the screen states one', () => {
  render(<Chip tone="ok" title="Centro: mínimo 100">Centro</Chip>);
  expect(screen.getByText('Centro')).toHaveAttribute('title', 'Centro: mínimo 100');
});
