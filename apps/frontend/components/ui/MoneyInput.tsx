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

/**
 * "15" → "15.00", "1500" → "1,500.00". Every currency is shown with two decimal
 * places; for currencies without cents (RWF, UGX, JPY…) the cents are always .00.
 * Leaves text that isn't a number unchanged.
 */
export function formatAmount(raw: string, _decimals?: number): string {
  if (String(raw ?? '').trim() === '') return '';
  const n = parseAmount(raw);
  if (!Number.isFinite(n) || n < 0) return raw;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Error message for an amount this currency can't hold (e.g. 15.50 in RWF), else undefined. */
export function amountProblem(raw: string, decimals: number, currency?: string): string | undefined {
  if (String(raw ?? '').trim() === '') return undefined;
  const n = parseAmount(raw);
  if (!Number.isFinite(n)) return 'Enter a number, for example 15.00';
  if (decimals === 0 && Math.round(n * 100) % 100 !== 0) {
    return `${(currency ?? 'This currency').toUpperCase()} has no cents: use a whole amount like ${Math.round(n).toLocaleString('en-US')}.00`;
  }
  return undefined;
}

/**
 * Money field. Shows the currency code inside the field and formats the amount
 * with two decimal places when the person leaves it (15 → 15.00, 1500 → 1,500.00).
 */
export function MoneyInput({
  label,
  value,
  onChangeText,
  decimals,
  currency,
  hint,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  decimals: number;
  currency?: string;
  hint?: string;
}) {
  const code = (currency ?? '').toUpperCase();
  const problem = amountProblem(value, decimals, code);
  return (
    <Input
      label={label}
      value={value}
      onChangeText={(text) => {
        // Digits and one decimal point, at most two decimals, while typing.
        const cleaned = text.replace(/[^\d.]/g, '');
        const [whole, ...rest] = cleaned.split('.');
        const fraction = rest.join('').slice(0, 2);
        onChangeText(cleaned.includes('.') ? `${whole}.${fraction}` : whole);
      }}
      onFocus={() => {
        // Edit without thousands separators; they come back on blur.
        if (value.includes(',')) onChangeText(value.replace(/,/g, ''));
      }}
      onBlur={() => onChangeText(formatAmount(value, decimals))}
      placeholder="0.00"
      keyboardType="decimal-pad"
      rightIcon={code ? <Text style={{ color: colors.textSecondary, fontWeight: fontWeights.semibold }}>{code}</Text> : undefined}
      error={problem}
      hint={problem ? undefined : hint}
    />
  );
}
