import { useWindowDimensions } from 'react-native';

/** Screen-size helpers shared by every page, so phones, tablets and desktops get layouts made for them. */
export const BREAKPOINTS = { phone: 640, tablet: 1024 } as const;

export function useLayout() {
  const { width, height } = useWindowDimensions();
  const isPhone = width < BREAKPOINTS.phone;
  const isTablet = !isPhone && width < BREAKPOINTS.tablet;
  return {
    width,
    height,
    isPhone,
    isTablet,
    isDesktop: !isPhone && !isTablet,
    /** Page padding: tighter on phones so content gets the width. */
    pagePadding: isPhone ? 16 : isTablet ? 24 : 32,
  };
}
