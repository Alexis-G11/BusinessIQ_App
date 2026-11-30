import React from 'react';
import { FilterSelect } from '@/components/ui/FilterSelect';
import type { CurrencyInfo } from '@/hooks/useCurrencies';

/** Pick one of the business's currencies. Renders nothing for a single-currency business. */
export function CurrencySelect({
  label = 'Currency',
  value,
  onChange,
  info,
  minWidth = 120,
}: {
  label?: string;
  value: string;
  onChange: (code: string) => void;
  info: CurrencyInfo;
  minWidth?: number;
}) {
  if (!info.multi) return null;
  return (
    <FilterSelect
      label={label}
      value={value}
      options={info.codes.map((c) => ({ key: c, label: c === info.main ? `${c} (main)` : c }))}
      onChange={onChange}
      minWidth={minWidth}
    />
  );
}
