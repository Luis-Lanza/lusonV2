import { describe, expect, it } from 'vitest';
import {
  centsToMoney, entryMoneyCents, entryMoneyText, formatDifference, formatMoney, formatPriceMoney,
  formatSignedMoney, grouped, maxMoneyCents, moneyCents, moneyText, parseTypedMoney, signedMoneyCents, typedMoney,
} from './money';

/** The one money vocabulary: parse, format, group and cap, in exact integer cents. */

describe('the canonical wire amount', () => {
  it('reads the canonical text into exact cents', () => {
    expect(moneyCents('96000.00')).toBe(9_600_000n);
    expect(moneyCents('0.00')).toBe(0n);
    expect(moneyCents('0.01')).toBe(1n);
    expect(moneyCents('9999999999.99')).toBe(999_999_999_999n);
  });

  it.each([
    ['an amount with no fraction', '96000'], ['one decimal', '96000.0'], ['three decimals', '96000.000'],
    ['a padded integer', '096000.00'], ['a negative amount', '-1.00'], ['a decimal comma', '96000,00'],
    ['a grouped amount', '96.000,00'], ['an empty amount', ''], ['a non numeric amount', 'ochenta'],
    ['a padded amount', ' 96000.00'],
  ])('refuses the wire amount %s', (_, amount) => {
    expect(() => moneyCents(amount)).toThrow('Monto inválido.');
  });

  it('writes exact cents as the canonical text', () => {
    expect(centsToMoney(9_600_000n)).toBe('96000.00');
    expect(centsToMoney(1n)).toBe('0.01');
    expect(centsToMoney(0n)).toBe('0.00');
    expect(centsToMoney(999_999_999_999n)).toBe('9999999999.99');
  });

  it.each([
    ['a negative amount', -1n], ['the cap plus one cent', 1_000_000_000_000n],
  ])('refuses to write %s', (_, cents) => {
    expect(() => centsToMoney(cents)).toThrow('Monto inválido.');
  });

  it('round-trips every exact amount through the wire text', () => {
    for (const cents of [0n, 1n, 99n, 100n, 9_600_000n, 123_456_705n, 999_999_999_999n]) {
      expect(moneyCents(centsToMoney(cents))).toBe(cents);
    }
  });
});

describe('the cap', () => {
  it('is the whole range of numeric(12,2), stated once', () => {
    expect(maxMoneyCents).toBe(999_999_999_999n);
  });

  it.each([
    ['the formatted amount', (cents: bigint) => formatMoney(cents)],
    ['the signed amount', (cents: bigint) => formatSignedMoney(cents)],
    ['the difference', (cents: bigint) => formatDifference(cents)],
    ['the money text', (cents: bigint) => moneyText(cents)],
    ['the typed amount', (cents: bigint) => typedMoney(cents)],
    ['the wire amount', (cents: bigint) => centsToMoney(cents)],
  ])('refuses %s one cent above it', (_, write) => {
    expect(write(maxMoneyCents)).toBeTruthy();
    expect(() => write(maxMoneyCents + 1n)).toThrow('Monto inválido.');
  });

  it('refuses an amount that the wire text could not carry', () => {
    expect(() => parseTypedMoney('10000000000')).toThrow('Monto inválido.');
    expect(parseTypedMoney('9999999999,99')).toBe(999_999_999_999n);
    expect(() => entryMoneyCents('10000000000')).toThrow('Precios inválidos.');
    expect(entryMoneyCents('9999999999.99')).toBe(999_999_999_999n);
  });
});

describe('the grouping', () => {
  it('groups a whole number with dots and never with a locale', () => {
    expect(grouped(0n)).toBe('0');
    expect(grouped(999n)).toBe('999');
    expect(grouped(1_000n)).toBe('1.000');
    expect(grouped(1_234_567n)).toBe('1.234.567');
    expect(grouped(9_999_999_999n)).toBe('9.999.999.999');
  });
});

describe('the presentation', () => {
  it('writes bolivianos with dot thousands and comma decimals', () => {
    expect(formatMoney(9_600_000n)).toBe('Bs 96.000,00');
    expect(formatMoney(12_345_600n)).toBe('Bs 123.456,00');
    expect(formatMoney(0n)).toBe('Bs 0,00');
    expect(formatMoney(5n)).toBe('Bs 0,05');
    expect(formatMoney(999_999_999_999n)).toBe('Bs 9.999.999.999,99');
  });

  it('writes a signed amount with the ASCII hyphen and no space', () => {
    expect(formatSignedMoney(500_000n)).toBe('Bs 5.000,00');
    expect(formatSignedMoney(0n)).toBe('Bs 0,00');
    expect(formatSignedMoney(-30_000n)).toBe('-Bs 300,00');
    expect(formatSignedMoney(-999_999_999_999n)).toBe('-Bs 9.999.999.999,99');
  });

  it('writes a difference with its sign, and a zero without one', () => {
    expect(formatDifference(-3_500n)).toBe('− Bs 35,00');
    expect(formatDifference(3_500n)).toBe('+ Bs 35,00');
    expect(formatDifference(0n)).toBe('Bs 0,00');
  });

  it('writes a published amount with a sign only when it is negative', () => {
    expect(moneyText(701_500n)).toBe('Bs 7.015,00');
    expect(moneyText(0n)).toBe('Bs 0,00');
    expect(moneyText(-120_500n)).toBe('− Bs 1.205,00');
  });
});

describe('the typed amount', () => {
  it('parses what the seller types, grouped or not', () => {
    expect(parseTypedMoney('96.000,00')).toBe(9_600_000n);
    expect(parseTypedMoney('96000,00')).toBe(9_600_000n);
    expect(parseTypedMoney('96000')).toBe(9_600_000n);
    expect(parseTypedMoney('96.000')).toBe(9_600_000n);
    expect(parseTypedMoney('1.234.567,05')).toBe(123_456_705n);
    expect(parseTypedMoney(' 96.000,00 ')).toBe(9_600_000n);
    expect(parseTypedMoney('Bs 96.000,00')).toBe(9_600_000n);
    expect(parseTypedMoney('96.000,5')).toBe(9_600_050n);
    expect(parseTypedMoney('0,50')).toBe(50n);
    // The point is always the thousands separator, never a decimal one.
    expect(parseTypedMoney('1.234')).toBe(123_400n);
  });

  it.each([
    ['an empty field', ''], ['a negative amount', '-1'], ['three decimals', '1,234'],
    ['a two-digit group', '1.23'], ['a decimal point as the separator', '96.000,00,00'],
    ['text', 'ochenta'], ['a bare comma', ',50'],
  ])('refuses the typed amount %s', (_, typed) => {
    expect(() => parseTypedMoney(typed)).toThrow('Monto inválido.');
  });

  it('shows an amount in the entry field', () => {
    expect(typedMoney(9_600_000n)).toBe('96.000,00');
    expect(typedMoney(50n)).toBe('0,50');
    expect(typedMoney(123_456_705n)).toBe('1.234.567,05');
  });

  it('round-trips every exact amount through the typed text', () => {
    for (const cents of [0n, 1n, 50n, 9_600_000n, 123_456_705n]) {
      expect(parseTypedMoney(typedMoney(cents))).toBe(cents);
    }
  });
});

describe('the signed wire amount', () => {
  it('reads a signed canonical amount into exact cents', () => {
    expect(signedMoneyCents('35.00')).toBe(3_500n);
    expect(signedMoneyCents('-35.00')).toBe(-3_500n);
    expect(signedMoneyCents('0.00')).toBe(0n);
    expect(signedMoneyCents('-9999999999.99')).toBe(-999_999_999_999n);
  });

  it.each([
    ['an unsigned fraction', '35'], ['one decimal', '35.0'], ['three decimals', '35.000'],
    ['a negative zero', '-0.00'], ['a leading plus', '+35.00'], ['a padded integer', '035.00'],
    ['a decimal comma', '35,00'], ['a grouped amount', '1.234,00'], ['an untrimmed amount', ' 35.00'],
    ['a padded amount', '35.00 '], ['an empty amount', ''],
  ])('refuses the signed amount %s', (_, amount) => {
    expect(() => signedMoneyCents(amount)).toThrow('Monto inválido.');
  });
});

describe('the entry amount', () => {
  it('reads the shape the price fields write, where the dot is the decimal separator', () => {
    expect(entryMoneyCents('85000')).toBe(8_500_000n);
    expect(entryMoneyCents('85000.00')).toBe(8_500_000n);
    expect(entryMoneyCents('85000.5')).toBe(8_500_050n);
    expect(entryMoneyCents(' 85000.50 ')).toBe(8_500_050n);
    expect(entryMoneyCents('0')).toBe(0n);
    expect(entryMoneyCents('0.01')).toBe(1n);
  });

  it.each([
    ['three decimals', '85000.000'], ['a padded integer', '085000'], ['a negative amount', '-1'],
    ['a decimal comma', '85000,00'], ['an empty amount', ''], ['a non numeric amount', 'ochenta'],
  ])('refuses the entry amount %s', (_, amount) => {
    expect(() => entryMoneyCents(amount)).toThrow('Precios inválidos.');
  });

  it('shows the entry field without grouping and without padded zeros', () => {
    expect(entryMoneyText(8_500_000n)).toBe('85000');
    expect(entryMoneyText(9_600_050n)).toBe('96000.5');
    expect(entryMoneyText(1n)).toBe('0.01');
    expect(entryMoneyText(10n)).toBe('0.1');
    expect(entryMoneyText(0n)).toBe('0');
  });

  it('writes the price presentation: grouped, the fraction only when it exists and the $ mark', () => {
    expect(formatPriceMoney(8_500_000n)).toBe('$ 85.000');
    expect(formatPriceMoney(9_600_050n)).toBe('$ 96.000,50');
    expect(formatPriceMoney(123_456_705n)).toBe('$ 1.234.567,05');
    expect(formatPriceMoney(0n)).toBe('$ 0');
  });

  it('round-trips every exact amount through the entry text', () => {
    for (const cents of [0n, 1n, 10n, 50n, 8_500_000n, 9_600_050n]) {
      expect(entryMoneyCents(entryMoneyText(cents))).toBe(cents);
    }
  });
});
