import type { ReactNode } from 'react';

/**
 * One line of screen-level feedback. Each tone is a (role, class) pair the screens already
 * write by hand, so this declares the vocabulary instead of inventing one:
 * - `problem`: an action or form problem, announced assertively (`catalog-status`).
 * - `notice`: the confirmation of an action (`catalog-notice`).
 * - `loading`: the list is being read (`catalog-message`).
 * - `loadFailure`: the list could not be read; the screen passes the retry button as a child.
 * - `plain`: the list's own empty text or note, written without a role (`catalog-message`).
 */
export type MessageTone = 'problem' | 'notice' | 'loading' | 'loadFailure' | 'plain';

const tones: Record<MessageTone, { readonly role?: 'alert' | 'status'; readonly className: string }> = {
  problem: { role: 'alert', className: 'catalog-status' },
  notice: { role: 'status', className: 'catalog-notice' },
  loading: { role: 'status', className: 'catalog-message' },
  loadFailure: { role: 'alert', className: 'catalog-message' },
  plain: { className: 'catalog-message' },
};

export default function Message({ tone, children }: { tone: MessageTone; children: ReactNode }) {
  const { role, className } = tones[tone];
  return <p role={role} className={className}>{children}</p>;
}
