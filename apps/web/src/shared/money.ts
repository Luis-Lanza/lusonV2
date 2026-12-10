/**
 * The one money vocabulary: exact integer cents, the canonical wire text, the typed and the entry
 * shapes, their grouping, the cap and the presentation the screens show.
 *
 * Money is integer cents from end to end (`bigint`) and is never parsed into a binary float. The
 * wire carries canonical decimal text (`"96000.00"`), the counter shows `Bs 96.000,00` and the
 * seller may type either `96.000,00` or `96000,00`. Every money path in the app reads this module
 * and nothing re-derives it: a screen, a model or an API that needs to parse, format, group or cap
 * an amount calls in here.
 *
 * This module sits at the bottom of the import graph: it imports nothing.
 */

/** The whole range of `numeric(12,2)` expressed in cents. */
export const maxMoneyCents = 999_999_999_999n;

const canonicalMoney = /^(0|[1-9]\d{0,9})\.\d{2}$/;
const signedMoneyShape = /^-?(0|[1-9]\d{0,9})\.\d{2}$/;
/** The typed shape: dot thousands groups and an optional comma fraction. */
const typedMoneyShape = /^(0|[1-9]\d*(?:\.\d{3})*)(?:,(\d{1,2}))?$/;
/** The entry shape: the dot is the decimal separator and the fraction is optional. */
const entryMoneyShape = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/;

function invalidMoney(): never { throw new Error('Monto inválido.'); }

/** The refusal of an amount that is not an entry amount; it is the one this shape has always thrown. */
function invalidEntry(): never { throw new Error('Precios inválidos.'); }

/** Exact cents of a canonical wire amount (`"96000.00"`). */
export function moneyCents(amount: string): bigint {
  if (typeof amount !== 'string' || !canonicalMoney.test(amount)) return invalidMoney();
  const [whole, fraction] = amount.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction);
  if (cents > maxMoneyCents) return invalidMoney();
  return cents;
}

/** The canonical wire amount of an exact amount of cents. */
export function centsToMoney(cents: bigint): string {
  if (typeof cents !== 'bigint' || cents < 0n || cents > maxMoneyCents) return invalidMoney();
  const whole = (cents / 100n).toString();
  return `${whole}.${(cents % 100n).toString().padStart(2, '0')}`;
}

/** A whole number in dot thousands groups, built by hand so it never depends on a locale. */
export function grouped(whole: bigint): string {
  return whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** The presentation format the counter and the warranty use: `Bs 1.234,56`. */
export function formatMoney(cents: bigint): string {
  if (typeof cents !== 'bigint' || cents < 0n || cents > maxMoneyCents) return invalidMoney();
  return `Bs ${grouped(cents / 100n)},${(cents % 100n).toString().padStart(2, '0')}`;
}

/**
 * Exact cents of what the seller typed. In this shape the dot is always the thousands
 * separator and the comma the decimal one, so `1.234` is `1234` and never `1,234`.
 */
export function parseTypedMoney(text: string): bigint {
  if (typeof text !== 'string') return invalidMoney();
  const trimmed = text.trim().replace(/^bs\s*/i, '');
  const match = typedMoneyShape.exec(trimmed);
  if (!match) return invalidMoney();
  const cents = BigInt(match[1].replace(/\./g, '')) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  if (cents > maxMoneyCents) return invalidMoney();
  return cents;
}

/** The value an amount field shows for a known amount of cents. */
export function typedMoney(cents: bigint): string {
  if (typeof cents !== 'bigint' || cents < 0n || cents > maxMoneyCents) return invalidMoney();
  return `${grouped(cents / 100n)},${(cents % 100n).toString().padStart(2, '0')}`;
}

/**
 * Exact cents of a signed canonical amount (`"-35.00"` is a shortage). A negative zero is not an
 * amount: it names no shortage and no balance.
 */
export function signedMoneyCents(amount: string): bigint {
  if (typeof amount !== 'string' || !signedMoneyShape.test(amount)) return invalidMoney();
  const negative = amount.startsWith('-');
  const cents = moneyCents(negative ? amount.slice(1) : amount);
  if (negative && cents === 0n) return invalidMoney();
  return negative ? -cents : cents;
}

/** A signed amount with the ASCII hyphen and no space: `-Bs 300,00` for a shortage. */
export function formatSignedMoney(cents: bigint): string {
  if (cents < 0n) return `-${formatMoney(-cents)}`;
  return formatMoney(cents);
}

/** A difference with its sign, the way the rail names it: `− Bs 35,00`, and a zero without one. */
export function formatDifference(cents: bigint): string {
  if (cents < 0n) return `− ${formatMoney(-cents)}`;
  if (cents > 0n) return `+ ${formatMoney(cents)}`;
  return formatMoney(0n);
}

/**
 * A published amount rendered as it is. Most of them are never negative, but a net sum that a
 * counter-document can leave negative is shown with its sign instead of failing to render a
 * settlement the server published.
 */
export function moneyText(cents: bigint): string {
  return cents < 0n ? formatDifference(cents) : formatMoney(cents);
}

/**
 * Exact cents of an entry amount: the shape the price fields write, where the dot is the decimal
 * separator and the fraction is optional (`"85000"`, `"85000.5"`, `"85000.50"`).
 */
export function entryMoneyCents(amount: unknown): bigint {
  if (typeof amount !== 'string') return invalidEntry();
  const match = entryMoneyShape.exec(amount.trim());
  if (!match) return invalidEntry();
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  if (cents > maxMoneyCents) return invalidEntry();
  return cents;
}

/** An entry amount as its field shows it: no grouping and no padded zeros (`96000.5`). */
export function entryMoneyText(cents: bigint): string {
  const whole = (cents / 100n).toString();
  const fraction = (cents % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return fraction === '' ? whole : `${whole}.${fraction}`;
}

/**
 * The price presentation: dot thousands groups, the fraction only when it exists and the house's
 * `$` mark (`$ 85.000`, `$ 96.000,50`).
 */
export function formatPriceMoney(cents: bigint): string {
  const whole = grouped(cents / 100n);
  const fraction = cents % 100n;
  return fraction === 0n ? `$ ${whole}` : `$ ${whole},${fraction.toString().padStart(2, '0')}`;
}
