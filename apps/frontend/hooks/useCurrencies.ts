import { useCallback, useEffect, useState } from 'react';
import { useBusiness } from '@/context/BusinessContext';
import { backendCurrencyApi, type CurrenciesState } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';

export interface CurrencyInfo {
  /** The business's main currency (its books). */
  main: string;
  mainExponent: number;
  /** Every currency the business uses, main first. */
  codes: string[];
  /** True when the business uses more than one currency. */
  multi: boolean;
  exponentOf: (code: string) => number;
  /** 1 unit of `code` = rateOf(code) units of the main currency (1 for the main currency). */
  rateOf: (code: string) => number;
  /** An amount (major units) from one currency to another, at today's rates. */
  convert: (amount: number, from: string, to: string) => number;
  state: CurrenciesState | null;
  reload: () => Promise<void>;
}

/** The current business's currencies and today's rates. */
export function useCurrencies(): CurrencyInfo {
  const { currentBusiness } = useBusiness();
  const [state, setState] = useState<CurrenciesState | null>(null);

  const reload = useCallback(async () => {
    if (!currentBusiness) return;
    try {
      setState(await backendCurrencyApi.list(currentBusiness.id, true));
    } catch {
      setState(null);
    }
  }, [currentBusiness]);

  useEffect(() => {
    if (!currentBusiness) return;
    backendCurrencyApi.list(currentBusiness.id).then(setState).catch(() => setState(null));
    return onDataChanged(() => { void reload(); });
  }, [currentBusiness, reload]);

  const main = (state?.main ?? currentBusiness?.currency ?? 'USD').toUpperCase();
  const mainExponent = state?.main_exponent ?? currentBusiness?.currency_exponent ?? 2;
  const extras = state?.currencies ?? [];
  const exponentOf = (code: string) => (code.toUpperCase() === main ? mainExponent : extras.find((c) => c.currency === code.toUpperCase())?.currency_exponent ?? 2);
  const rateOf = (code: string) => (code.toUpperCase() === main ? 1 : Number(extras.find((c) => c.currency === code.toUpperCase())?.rate ?? 0));
  const convert = (amount: number, from: string, to: string) => {
    const r1 = rateOf(from);
    const r2 = rateOf(to);
    return r1 && r2 ? (amount * r1) / r2 : 0;
  };
  return {
    main,
    mainExponent,
    codes: [main, ...extras.map((c) => c.currency)],
    multi: extras.length > 0,
    exponentOf,
    rateOf,
    convert,
    state,
    reload,
  };
}

/** "1 USD = 190 LRD" or "1 LRD = 0.0053 USD", whichever reads naturally (the bigger number on the right). */
export function describeRate(rate: number, foreign: string, main: string): string {
  if (!rate) return 'No rate set';
  if (rate >= 1) return `1 ${foreign} = ${fmtRate(rate)} ${main}`;
  return `1 ${main} = ${fmtRate(1 / rate)} ${foreign}`;
}

export function fmtRate(n: number): string {
  if (n >= 100) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return n.toLocaleString('en-US', { maximumSignificantDigits: 4 });
}
