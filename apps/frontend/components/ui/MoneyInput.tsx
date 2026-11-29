import React from 'react';
import { Text } from 'react-native';
import { Input } from '@/components/ui/Input';
import { colors, fontWeights } from '@/theme';

/** Plain number from what the person typed ("1,500.00" → 1500). NaN when it isn't a number. */
export function parseAmount(raw: string): number {
  const cleaned = String(raw ?? '').replace(/[,\s]/g, '');
  if (cleaned === '' || !/^\d*\.?\d*$/.test(cleaned)) return Number.NaN;
  return Number(cleaned);
}

/** Group the whole part with commas: "1500" -> "1,500", "1234567.5" -> "1,234,567.5". */
export function groupDigits(raw: string, decimals = 2): string {
  const cleaned = String(raw ?? '').replace(/[^\d.]/g, '');
  if (cleaned === '') return '';
  const [wholeRaw, ...rest] = cleaned.split('.');
  const whole = (wholeRaw.replace(/^0+(?=\d)/, '') || (rest.length ? '0' : '')).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (decimals === 0 || !cleaned.includes('.')) return whole;
  return `${whole}.${rest.join('').slice(0, decimals)}`;
}

/**
 * Amount written the way the currency is normally written, always with
 * thousands separators: RWF 1500 -> "1,500"; USD 1500 -> "1,500.00".
 * Leaves text that isn't a number unchanged.
 */
export function formatAmount(raw: string, decimals = 2): string {
  if (String(raw ?? '').trim() === '') return '';
  const n = parseAmount(raw);
  if (!Number.isFinite(n) || n < 0) return raw;
  return n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** Error message for an amount this currency can't hold (e.g. 15.50 in RWF), else undefined. */
export function amountProblem(raw: string, decimals: number, currency?: string): string | undefined {
  if (String(raw ?? '').trim() === '') return undefined;
  const n = parseAmount(raw);
  if (!Number.isFinite(n)) return 'Enter a number, for example 15.00';
  if (decimals === 0 && Math.round(n * 100) % 100 !== 0) {
    return `${(currency ?? 'This currency').toUpperCase()} has no cents: use a whole amount like ${Math.round(n).toLocaleString('en-US')}`;
  }
  return undefined;
}

/**
 * Money field. Shows the currency code inside the field, adds thousands
 * separators as the person types, and when they leave the field writes the
 * amount the currency's usual way: RWF 1,500 / USD 1,500.00.
 */
export function MoneyInput({
  label,
  value,
  onChangeText,
  decimals,
  currency,
  hint,
  placeholder,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  decimals: number;
  currency?: string;
  hint?: string;
  placeholder?: string;
}) {
  const code = (currency ?? '').toUpperCase();
  const problem = amountProblem(value, decimals, code);
  return (
    <Input
      label={label}
      value={value}
      onChangeText={(text) => onChangeText(groupDigits(text, decimals))}
      onBlur={() => onChangeText(formatAmount(value, decimals))}
      placeholder={placeholder ?? (decimals === 0 ? '0' : '0.00')}
      keyboardType={decimals === 0 ? 'number-pad' : 'decimal-pad'}
      rightIcon={code ? <Text style={{ color: colors.textSecondary, fontWeight: fontWeights.semibold }}>{code}</Text> : undefined}
      error={problem}
      hint={problem ? undefined : hint}
    />
  );
}
