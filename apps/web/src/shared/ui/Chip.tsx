import type { ReactNode } from 'react';

/**
 * One catalogue chip: the `catalog-chip` span and its two modifiers, exactly as the screens
 * write them today. `title` is only carried when the screen states one.
 */
export default function Chip({ tone, title, children }: {
  tone?: 'ok' | 'short';
  title?: string;
  children: ReactNode;
}) {
  return <span className={'catalog-chip' + (tone === undefined ? '' : ` ${tone}`)} title={title}>{children}</span>;
}
