/**
 * BusinessIQ palette: green, white and black.
 *
 * Legacy token names (navy, blue, deepBlue) are kept so every existing screen
 * picks up the new palette; prefer the semantic names (ink, primary, live) in new code.
 */
const ink = '#0C110D';        // text and dark panels: black with a faint ledger-green cast
const primary = '#0E7A3E';    // ledger green: primary actions (5.4:1 on white)
const primaryDark = '#0A5C2F';
const live = '#2FBF71';       // receipt green: "just happened" signals and chart highlights
const mint = '#E8F5EC';

export const colors = {
  // Semantic brand tokens
  ink,
  primary,
  primaryDark,
  live,
  mint,
  inkSurface: '#151C17',      // raised surface on dark panels
  neutralData: '#7B8799',     // comparison / secondary series (3:1 on white, distinct from brand green)
  gridline: '#EDF1F5',
  inkBorder: '#26302A',

  // Legacy names mapped onto the new palette
  navy: ink,
  blue: primary,
  deepBlue: primaryDark,

  // Surfaces
  background: '#F4F6F9',
  surface: '#FFFFFF',
  surfaceAlt: '#EEF2F6',

  // Text
  text: ink,
  textSecondary: '#5B6576',
  textInverse: '#FFFFFF',
  textInverseSecondary: '#A9B7AD',

  // Borders
  border: '#E2E8F0',
  borderDark: '#CBD5E1',

  // Status
  success: '#0E7A3E',
  successBg: mint,
  warning: '#B7791F',
  warningBg: '#FBF3E2',
  danger: '#C2410C',
  dangerBg: '#FDEDE6',
  info: '#1F6F5C',
  infoBg: '#E6F2EF',

  // Chart palette: greens first, then quiet neutrals and two warm signals
  chart: {
    primary: primary,
    secondary: live,
    success: '#5FA77E',
    warning: '#B7791F',
    danger: '#C2410C',
    purple: '#2E4A3A',
    teal: '#94C9A9',
    navy: ink,
  },
} as const;

export type ColorName = keyof typeof colors;
