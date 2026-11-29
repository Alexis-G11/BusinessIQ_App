/**
 * Currencies a business can keep its books in. Mirrors SUPPORTED_CURRENCIES in
 * apps/backend/app/money.py. Currencies with three minor digits (KWD, BHD, …)
 * are not offered because amounts are stored to two decimal places.
 */
const ZERO_DECIMAL = [
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
];
const TWO_DECIMAL = [
  'AED', 'AFN', 'ALL', 'AMD', 'ANG', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM', 'BBD', 'BDT', 'BMD', 'BND', 'BOB',
  'BRL', 'BSD', 'BTN', 'BWP', 'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CNY', 'COP', 'CRC', 'CUP', 'CVE', 'CZK', 'DKK',
  'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR', 'FJD', 'FKP', 'GBP', 'GEL', 'GHS', 'GIP', 'GMD', 'GTQ', 'GYD', 'HKD',
  'HNL', 'HTG', 'HUF', 'IDR', 'ILS', 'INR', 'IRR', 'JMD', 'KES', 'KGS', 'KHR', 'KPW', 'KYD', 'KZT', 'LAK', 'LBP',
  'LKR', 'LRD', 'LSL', 'MAD', 'MDL', 'MGA', 'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MYR',
  'MZN', 'NAD', 'NGN', 'NIO', 'NOK', 'NPR', 'NZD', 'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'QAR', 'RON', 'RSD',
  'RUB', 'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SVC', 'SYP', 'SZL',
  'THB', 'TJS', 'TMT', 'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH', 'USD', 'UYU', 'UZS', 'VES', 'WST', 'XCD', 'XCG',
  'YER', 'ZAR', 'ZMW', 'ZWG',
];

export interface CurrencyOption {
  code: string;
  name: string;
  decimals: 0 | 2;
}

function displayName(code: string): string {
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'currency' });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

export const CURRENCIES: CurrencyOption[] = [
  ...ZERO_DECIMAL.map((code) => ({ code, name: displayName(code), decimals: 0 as const })),
  ...TWO_DECIMAL.map((code) => ({ code, name: displayName(code), decimals: 2 as const })),
].sort((a, b) => a.name.localeCompare(b.name));

export function findCurrency(code: string | null | undefined): CurrencyOption | undefined {
  if (!code) return undefined;
  return CURRENCIES.find((c) => c.code === code.toUpperCase());
}

export function searchCurrencies(query: string): CurrencyOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return CURRENCIES;
  return CURRENCIES.filter((c) => c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q));
}

/** Decimal places used for amounts in this currency (0 for RWF, JPY…; 2 for USD, EUR…). */
export function currencyDecimals(code: string | null | undefined): 0 | 2 {
  return code && ZERO_DECIMAL.includes(code.toUpperCase()) ? 0 : 2;
}
