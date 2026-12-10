import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import Message from './Message';

// Each tone is one of the (role, class) pairs the screens already wrote by hand.
it.each([
  ['problem', 'alert', 'catalog-status'],
  ['notice', 'status', 'catalog-notice'],
  ['loading', 'status', 'catalog-message'],
  ['loadFailure', 'alert', 'catalog-message'],
  ['plain', null, 'catalog-message'],
] as const)('writes the %s line exactly as the screens write it', (tone, role, className) => {
  const { container } = render(<Message tone={tone}>No se pudo consultar</Message>);
  expect(container.children).toHaveLength(1);
  const line = container.firstElementChild;
  expect(line?.tagName).toBe('P');
  expect(line?.className).toBe(className);
  expect(line?.textContent).toBe('No se pudo consultar');
  if (role === null) expect(line?.hasAttribute('role')).toBe(false);
  else expect(line).toHaveAttribute('role', role);
});

it('keeps the retry button inside the load failure line', () => {
  render(<Message tone="loadFailure">Sin respuesta<button type="button" disabled>Reintentar</button></Message>);
  const line = screen.getByRole('alert');
  expect(line).toHaveTextContent('Sin respuesta');
  expect(line.querySelector('button')).toHaveTextContent('Reintentar');
  expect(line.querySelector('button')).toBeDisabled();
});

it('renders an empty line when the screen has nothing to say yet', () => {
  const { container } = render(<Message tone="notice">{''}</Message>);
  expect(container.firstElementChild?.textContent).toBe('');
  expect(container.firstElementChild).toHaveClass('catalog-notice');
});
