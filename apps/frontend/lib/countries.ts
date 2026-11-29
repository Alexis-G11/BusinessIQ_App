/**
 * Countries with their international calling code, main currency and a primary
 * timezone. Used by the phone-number picker and the business setup screen.
 * [ISO code, name, calling code, currency, timezone]
 */
type Row = [string, string, string, string, string];

const ROWS: Row[] = [
  ['AF', 'Afghanistan', '93', 'AFN', 'Asia/Kabul'],
  ['AL', 'Albania', '355', 'ALL', 'Europe/Tirane'],
  ['DZ', 'Algeria', '213', 'DZD', 'Africa/Algiers'],
  ['AS', 'American Samoa', '1', 'USD', 'Pacific/Pago_Pago'],
  ['AD', 'Andorra', '376', 'EUR', 'Europe/Andorra'],
  ['AO', 'Angola', '244', 'AOA', 'Africa/Luanda'],
  ['AI', 'Anguilla', '1', 'XCD', 'America/Anguilla'],
  ['AG', 'Antigua and Barbuda', '1', 'XCD', 'America/Antigua'],
  ['AR', 'Argentina', '54', 'ARS', 'America/Argentina/Buenos_Aires'],
  ['AM', 'Armenia', '374', 'AMD', 'Asia/Yerevan'],
  ['AW', 'Aruba', '297', 'AWG', 'America/Aruba'],
  ['AU', 'Australia', '61', 'AUD', 'Australia/Sydney'],
  ['AT', 'Austria', '43', 'EUR', 'Europe/Vienna'],
  ['AZ', 'Azerbaijan', '994', 'AZN', 'Asia/Baku'],
  ['BS', 'Bahamas', '1', 'BSD', 'America/Nassau'],
  ['BH', 'Bahrain', '973', 'USD', 'Asia/Bahrain'],
  ['BD', 'Bangladesh', '880', 'BDT', 'Asia/Dhaka'],
  ['BB', 'Barbados', '1', 'BBD', 'America/Barbados'],
  ['BY', 'Belarus', '375', 'BYN', 'Europe/Minsk'],
  ['BE', 'Belgium', '32', 'EUR', 'Europe/Brussels'],
  ['BZ', 'Belize', '501', 'BZD', 'America/Belize'],
  ['BJ', 'Benin', '229', 'XOF', 'Africa/Porto-Novo'],
  ['BM', 'Bermuda', '1', 'BMD', 'Atlantic/Bermuda'],
  ['BT', 'Bhutan', '975', 'BTN', 'Asia/Thimphu'],
  ['BO', 'Bolivia', '591', 'BOB', 'America/La_Paz'],
  ['BA', 'Bosnia and Herzegovina', '387', 'BAM', 'Europe/Sarajevo'],
  ['BW', 'Botswana', '267', 'BWP', 'Africa/Gaborone'],
  ['BR', 'Brazil', '55', 'BRL', 'America/Sao_Paulo'],
  ['VG', 'British Virgin Islands', '1', 'USD', 'America/Tortola'],
  ['BN', 'Brunei', '673', 'BND', 'Asia/Brunei'],
  ['BG', 'Bulgaria', '359', 'EUR', 'Europe/Sofia'],
  ['BF', 'Burkina Faso', '226', 'XOF', 'Africa/Ouagadougou'],
  ['BI', 'Burundi', '257', 'BIF', 'Africa/Bujumbura'],
  ['CV', 'Cabo Verde', '238', 'CVE', 'Atlantic/Cape_Verde'],
  ['KH', 'Cambodia', '855', 'KHR', 'Asia/Phnom_Penh'],
  ['CM', 'Cameroon', '237', 'XAF', 'Africa/Douala'],
  ['CA', 'Canada', '1', 'CAD', 'America/Toronto'],
  ['KY', 'Cayman Islands', '1', 'KYD', 'America/Cayman'],
  ['CF', 'Central African Republic', '236', 'XAF', 'Africa/Bangui'],
  ['TD', 'Chad', '235', 'XAF', 'Africa/Ndjamena'],
  ['CL', 'Chile', '56', 'CLP', 'America/Santiago'],
  ['CN', 'China', '86', 'CNY', 'Asia/Shanghai'],
  ['CO', 'Colombia', '57', 'COP', 'America/Bogota'],
  ['KM', 'Comoros', '269', 'KMF', 'Indian/Comoro'],
  ['CG', 'Congo', '242', 'XAF', 'Africa/Brazzaville'],
  ['CD', 'Congo (DRC)', '243', 'CDF', 'Africa/Kinshasa'],
  ['CK', 'Cook Islands', '682', 'NZD', 'Pacific/Rarotonga'],
  ['CR', 'Costa Rica', '506', 'CRC', 'America/Costa_Rica'],
  ['CI', "Côte d'Ivoire", '225', 'XOF', 'Africa/Abidjan'],
  ['HR', 'Croatia', '385', 'EUR', 'Europe/Zagreb'],
  ['CU', 'Cuba', '53', 'CUP', 'America/Havana'],
  ['CW', 'Curaçao', '599', 'XCG', 'America/Curacao'],
  ['CY', 'Cyprus', '357', 'EUR', 'Asia/Nicosia'],
  ['CZ', 'Czechia', '420', 'CZK', 'Europe/Prague'],
  ['DK', 'Denmark', '45', 'DKK', 'Europe/Copenhagen'],
  ['DJ', 'Djibouti', '253', 'DJF', 'Africa/Djibouti'],
  ['DM', 'Dominica', '1', 'XCD', 'America/Dominica'],
  ['DO', 'Dominican Republic', '1', 'DOP', 'America/Santo_Domingo'],
  ['EC', 'Ecuador', '593', 'USD', 'America/Guayaquil'],
  ['EG', 'Egypt', '20', 'EGP', 'Africa/Cairo'],
  ['SV', 'El Salvador', '503', 'USD', 'America/El_Salvador'],
  ['GQ', 'Equatorial Guinea', '240', 'XAF', 'Africa/Malabo'],
  ['ER', 'Eritrea', '291', 'ERN', 'Africa/Asmara'],
  ['EE', 'Estonia', '372', 'EUR', 'Europe/Tallinn'],
  ['SZ', 'Eswatini', '268', 'SZL', 'Africa/Mbabane'],
  ['ET', 'Ethiopia', '251', 'ETB', 'Africa/Addis_Ababa'],
  ['FK', 'Falkland Islands', '500', 'FKP', 'Atlantic/Stanley'],
  ['FO', 'Faroe Islands', '298', 'DKK', 'Atlantic/Faroe'],
  ['FJ', 'Fiji', '679', 'FJD', 'Pacific/Fiji'],
  ['FI', 'Finland', '358', 'EUR', 'Europe/Helsinki'],
  ['FR', 'France', '33', 'EUR', 'Europe/Paris'],
  ['GF', 'French Guiana', '594', 'EUR', 'America/Cayenne'],
  ['PF', 'French Polynesia', '689', 'XPF', 'Pacific/Tahiti'],
  ['GA', 'Gabon', '241', 'XAF', 'Africa/Libreville'],
  ['GM', 'Gambia', '220', 'GMD', 'Africa/Banjul'],
  ['GE', 'Georgia', '995', 'GEL', 'Asia/Tbilisi'],
  ['DE', 'Germany', '49', 'EUR', 'Europe/Berlin'],
  ['GH', 'Ghana', '233', 'GHS', 'Africa/Accra'],
  ['GI', 'Gibraltar', '350', 'GIP', 'Europe/Gibraltar'],
  ['GR', 'Greece', '30', 'EUR', 'Europe/Athens'],
  ['GL', 'Greenland', '299', 'DKK', 'America/Nuuk'],
  ['GD', 'Grenada', '1', 'XCD', 'America/Grenada'],
  ['GP', 'Guadeloupe', '590', 'EUR', 'America/Guadeloupe'],
  ['GU', 'Guam', '1', 'USD', 'Pacific/Guam'],
  ['GT', 'Guatemala', '502', 'GTQ', 'America/Guatemala'],
  ['GN', 'Guinea', '224', 'GNF', 'Africa/Conakry'],
  ['GW', 'Guinea-Bissau', '245', 'XOF', 'Africa/Bissau'],
  ['GY', 'Guyana', '592', 'GYD', 'America/Guyana'],
  ['HT', 'Haiti', '509', 'HTG', 'America/Port-au-Prince'],
  ['HN', 'Honduras', '504', 'HNL', 'America/Tegucigalpa'],
  ['HK', 'Hong Kong', '852', 'HKD', 'Asia/Hong_Kong'],
  ['HU', 'Hungary', '36', 'HUF', 'Europe/Budapest'],
  ['IS', 'Iceland', '354', 'ISK', 'Atlantic/Reykjavik'],
  ['IN', 'India', '91', 'INR', 'Asia/Kolkata'],
  ['ID', 'Indonesia', '62', 'IDR', 'Asia/Jakarta'],
  ['IR', 'Iran', '98', 'IRR', 'Asia/Tehran'],
  ['IQ', 'Iraq', '964', 'USD', 'Asia/Baghdad'],
  ['IE', 'Ireland', '353', 'EUR', 'Europe/Dublin'],
  ['IL', 'Israel', '972', 'ILS', 'Asia/Jerusalem'],
  ['IT', 'Italy', '39', 'EUR', 'Europe/Rome'],
  ['JM', 'Jamaica', '1', 'JMD', 'America/Jamaica'],
  ['JP', 'Japan', '81', 'JPY', 'Asia/Tokyo'],
  ['JO', 'Jordan', '962', 'USD', 'Asia/Amman'],
  ['KZ', 'Kazakhstan', '7', 'KZT', 'Asia/Almaty'],
  ['KE', 'Kenya', '254', 'KES', 'Africa/Nairobi'],
  ['KI', 'Kiribati', '686', 'AUD', 'Pacific/Tarawa'],
  ['XK', 'Kosovo', '383', 'EUR', 'Europe/Belgrade'],
  ['KW', 'Kuwait', '965', 'USD', 'Asia/Kuwait'],
  ['KG', 'Kyrgyzstan', '996', 'KGS', 'Asia/Bishkek'],
  ['LA', 'Laos', '856', 'LAK', 'Asia/Vientiane'],
  ['LV', 'Latvia', '371', 'EUR', 'Europe/Riga'],
  ['LB', 'Lebanon', '961', 'LBP', 'Asia/Beirut'],
  ['LS', 'Lesotho', '266', 'LSL', 'Africa/Maseru'],
  ['LR', 'Liberia', '231', 'LRD', 'Africa/Monrovia'],
  ['LY', 'Libya', '218', 'USD', 'Africa/Tripoli'],
  ['LI', 'Liechtenstein', '423', 'CHF', 'Europe/Vaduz'],
  ['LT', 'Lithuania', '370', 'EUR', 'Europe/Vilnius'],
  ['LU', 'Luxembourg', '352', 'EUR', 'Europe/Luxembourg'],
  ['MO', 'Macao', '853', 'MOP', 'Asia/Macau'],
  ['MG', 'Madagascar', '261', 'MGA', 'Indian/Antananarivo'],
  ['MW', 'Malawi', '265', 'MWK', 'Africa/Blantyre'],
  ['MY', 'Malaysia', '60', 'MYR', 'Asia/Kuala_Lumpur'],
  ['MV', 'Maldives', '960', 'MVR', 'Indian/Maldives'],
  ['ML', 'Mali', '223', 'XOF', 'Africa/Bamako'],
  ['MT', 'Malta', '356', 'EUR', 'Europe/Malta'],
  ['MH', 'Marshall Islands', '692', 'USD', 'Pacific/Majuro'],
  ['MQ', 'Martinique', '596', 'EUR', 'America/Martinique'],
  ['MR', 'Mauritania', '222', 'MRU', 'Africa/Nouakchott'],
  ['MU', 'Mauritius', '230', 'MUR', 'Indian/Mauritius'],
  ['YT', 'Mayotte', '262', 'EUR', 'Indian/Mayotte'],
  ['MX', 'Mexico', '52', 'MXN', 'America/Mexico_City'],
  ['FM', 'Micronesia', '691', 'USD', 'Pacific/Pohnpei'],
  ['MD', 'Moldova', '373', 'MDL', 'Europe/Chisinau'],
  ['MC', 'Monaco', '377', 'EUR', 'Europe/Monaco'],
  ['MN', 'Mongolia', '976', 'MNT', 'Asia/Ulaanbaatar'],
  ['ME', 'Montenegro', '382', 'EUR', 'Europe/Podgorica'],
  ['MS', 'Montserrat', '1', 'XCD', 'America/Montserrat'],
  ['MA', 'Morocco', '212', 'MAD', 'Africa/Casablanca'],
  ['MZ', 'Mozambique', '258', 'MZN', 'Africa/Maputo'],
  ['MM', 'Myanmar', '95', 'MMK', 'Asia/Yangon'],
  ['NA', 'Namibia', '264', 'NAD', 'Africa/Windhoek'],
  ['NR', 'Nauru', '674', 'AUD', 'Pacific/Nauru'],
  ['NP', 'Nepal', '977', 'NPR', 'Asia/Kathmandu'],
  ['NL', 'Netherlands', '31', 'EUR', 'Europe/Amsterdam'],
  ['NC', 'New Caledonia', '687', 'XPF', 'Pacific/Noumea'],
  ['NZ', 'New Zealand', '64', 'NZD', 'Pacific/Auckland'],
  ['NI', 'Nicaragua', '505', 'NIO', 'America/Managua'],
  ['NE', 'Niger', '227', 'XOF', 'Africa/Niamey'],
  ['NG', 'Nigeria', '234', 'NGN', 'Africa/Lagos'],
  ['KP', 'North Korea', '850', 'KPW', 'Asia/Pyongyang'],
  ['MK', 'North Macedonia', '389', 'MKD', 'Europe/Skopje'],
  ['MP', 'Northern Mariana Islands', '1', 'USD', 'Pacific/Saipan'],
  ['NO', 'Norway', '47', 'NOK', 'Europe/Oslo'],
  ['OM', 'Oman', '968', 'USD', 'Asia/Muscat'],
  ['PK', 'Pakistan', '92', 'PKR', 'Asia/Karachi'],
  ['PW', 'Palau', '680', 'USD', 'Pacific/Palau'],
  ['PS', 'Palestine', '970', 'ILS', 'Asia/Gaza'],
  ['PA', 'Panama', '507', 'PAB', 'America/Panama'],
  ['PG', 'Papua New Guinea', '675', 'PGK', 'Pacific/Port_Moresby'],
  ['PY', 'Paraguay', '595', 'PYG', 'America/Asuncion'],
  ['PE', 'Peru', '51', 'PEN', 'America/Lima'],
  ['PH', 'Philippines', '63', 'PHP', 'Asia/Manila'],
  ['PL', 'Poland', '48', 'PLN', 'Europe/Warsaw'],
  ['PT', 'Portugal', '351', 'EUR', 'Europe/Lisbon'],
  ['PR', 'Puerto Rico', '1', 'USD', 'America/Puerto_Rico'],
  ['QA', 'Qatar', '974', 'QAR', 'Asia/Qatar'],
  ['RE', 'Réunion', '262', 'EUR', 'Indian/Reunion'],
  ['RO', 'Romania', '40', 'RON', 'Europe/Bucharest'],
  ['RU', 'Russia', '7', 'RUB', 'Europe/Moscow'],
  ['RW', 'Rwanda', '250', 'RWF', 'Africa/Kigali'],
  ['KN', 'Saint Kitts and Nevis', '1', 'XCD', 'America/St_Kitts'],
  ['LC', 'Saint Lucia', '1', 'XCD', 'America/St_Lucia'],
  ['VC', 'Saint Vincent and the Grenadines', '1', 'XCD', 'America/St_Vincent'],
  ['WS', 'Samoa', '685', 'WST', 'Pacific/Apia'],
  ['SM', 'San Marino', '378', 'EUR', 'Europe/San_Marino'],
  ['ST', 'São Tomé and Príncipe', '239', 'STN', 'Africa/Sao_Tome'],
  ['SA', 'Saudi Arabia', '966', 'SAR', 'Asia/Riyadh'],
  ['SN', 'Senegal', '221', 'XOF', 'Africa/Dakar'],
  ['RS', 'Serbia', '381', 'RSD', 'Europe/Belgrade'],
  ['SC', 'Seychelles', '248', 'SCR', 'Indian/Mahe'],
  ['SL', 'Sierra Leone', '232', 'SLE', 'Africa/Freetown'],
  ['SG', 'Singapore', '65', 'SGD', 'Asia/Singapore'],
  ['SX', 'Sint Maarten', '1', 'XCG', 'America/Lower_Princes'],
  ['SK', 'Slovakia', '421', 'EUR', 'Europe/Bratislava'],
  ['SI', 'Slovenia', '386', 'EUR', 'Europe/Ljubljana'],
  ['SB', 'Solomon Islands', '677', 'SBD', 'Pacific/Guadalcanal'],
  ['SO', 'Somalia', '252', 'SOS', 'Africa/Mogadishu'],
  ['ZA', 'South Africa', '27', 'ZAR', 'Africa/Johannesburg'],
  ['KR', 'South Korea', '82', 'KRW', 'Asia/Seoul'],
  ['SS', 'South Sudan', '211', 'SSP', 'Africa/Juba'],
  ['ES', 'Spain', '34', 'EUR', 'Europe/Madrid'],
  ['LK', 'Sri Lanka', '94', 'LKR', 'Asia/Colombo'],
  ['SD', 'Sudan', '249', 'SDG', 'Africa/Khartoum'],
  ['SR', 'Suriname', '597', 'SRD', 'America/Paramaribo'],
  ['SE', 'Sweden', '46', 'SEK', 'Europe/Stockholm'],
  ['CH', 'Switzerland', '41', 'CHF', 'Europe/Zurich'],
  ['SY', 'Syria', '963', 'SYP', 'Asia/Damascus'],
  ['TW', 'Taiwan', '886', 'TWD', 'Asia/Taipei'],
  ['TJ', 'Tajikistan', '992', 'TJS', 'Asia/Dushanbe'],
  ['TZ', 'Tanzania', '255', 'TZS', 'Africa/Dar_es_Salaam'],
  ['TH', 'Thailand', '66', 'THB', 'Asia/Bangkok'],
  ['TL', 'Timor-Leste', '670', 'USD', 'Asia/Dili'],
  ['TG', 'Togo', '228', 'XOF', 'Africa/Lome'],
  ['TO', 'Tonga', '676', 'TOP', 'Pacific/Tongatapu'],
  ['TT', 'Trinidad and Tobago', '1', 'TTD', 'America/Port_of_Spain'],
  ['TN', 'Tunisia', '216', 'EUR', 'Africa/Tunis'],
  ['TR', 'Türkiye', '90', 'TRY', 'Europe/Istanbul'],
  ['TM', 'Turkmenistan', '993', 'TMT', 'Asia/Ashgabat'],
  ['TC', 'Turks and Caicos Islands', '1', 'USD', 'America/Grand_Turk'],
  ['TV', 'Tuvalu', '688', 'AUD', 'Pacific/Funafuti'],
  ['UG', 'Uganda', '256', 'UGX', 'Africa/Kampala'],
  ['UA', 'Ukraine', '380', 'UAH', 'Europe/Kyiv'],
  ['AE', 'United Arab Emirates', '971', 'AED', 'Asia/Dubai'],
  ['GB', 'United Kingdom', '44', 'GBP', 'Europe/London'],
  ['US', 'United States', '1', 'USD', 'America/New_York'],
  ['UY', 'Uruguay', '598', 'UYU', 'America/Montevideo'],
  ['VI', 'U.S. Virgin Islands', '1', 'USD', 'America/St_Thomas'],
  ['UZ', 'Uzbekistan', '998', 'UZS', 'Asia/Tashkent'],
  ['VU', 'Vanuatu', '678', 'VUV', 'Pacific/Efate'],
  ['VA', 'Vatican City', '39', 'EUR', 'Europe/Vatican'],
  ['VE', 'Venezuela', '58', 'VES', 'America/Caracas'],
  ['VN', 'Vietnam', '84', 'VND', 'Asia/Ho_Chi_Minh'],
  ['WF', 'Wallis and Futuna', '681', 'XPF', 'Pacific/Wallis'],
  ['YE', 'Yemen', '967', 'YER', 'Asia/Aden'],
  ['ZM', 'Zambia', '260', 'ZMW', 'Africa/Lusaka'],
  ['ZW', 'Zimbabwe', '263', 'USD', 'Africa/Harare'],
];

export interface Country {
  code: string;
  name: string;
  dial: string;
  currency: string;
  timezone: string;
  flag: string;
}

/** 🇷🇼 from "RW" (regional-indicator letters). */
function flagOf(code: string): string {
  return code.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}

export const COUNTRIES: Country[] = ROWS.map(([code, name, dial, currency, timezone]) => ({
  code, name, dial: `+${dial}`, currency, timezone, flag: flagOf(code),
}));

export function findCountry(code: string | null | undefined): Country | undefined {
  if (!code) return undefined;
  return COUNTRIES.find((c) => c.code === code.toUpperCase());
}

/** The device's timezone, e.g. "Africa/Kigali" (falls back to UTC). */
export function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Best guess of the user's country: first from the device timezone, then from
 * the device language region (e.g. "en-GB" → GB). Never assumes a fixed country.
 */
export function guessCountry(): Country | undefined {
  const tz = deviceTimezone();
  const byTz = COUNTRIES.find((c) => c.timezone === tz);
  if (byTz) return byTz;
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    const region = locale.split('-').find((part) => /^[A-Z]{2}$/.test(part));
    return findCountry(region);
  } catch {
    return undefined;
  }
}

export function searchCountries(query: string): Country[] {
  const q = query.trim().toLowerCase().replace(/^\+/, '');
  if (!q) return COUNTRIES;
  return COUNTRIES.filter((c) =>
    c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q || c.dial.slice(1).startsWith(q),
  );
}
