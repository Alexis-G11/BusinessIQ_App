import React from 'react';
import Svg, { Rect } from 'react-native-svg';
import { colors } from '@/theme';

/**
 * The BusinessIQ mark: a tiny dashboard. Two KPI cards on top, a sales chart
 * below, with today's bar in live green. Same drawing as the favicon and app icon.
 */
export function Logo({ size = 32, onDark = false }: { size?: number; onDark?: boolean }) {
  const tile = onDark ? colors.inkSurface : colors.ink;
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" accessibilityLabel="BusinessIQ">
      <Rect width={48} height={48} rx={11} fill={tile} />
      <Rect x={8} y={8} width={19} height={11} rx={3} fill="#FFFFFF" />
      <Rect x={30} y={8} width={10} height={11} rx={3} fill={colors.live} />
      <Rect x={8} y={22} width={32} height={18} rx={3} fill={colors.inkBorder} />
      <Rect x={12} y={31} width={4} height={5} rx={1} fill="#FFFFFF" />
      <Rect x={19} y={28} width={4} height={8} rx={1} fill="#FFFFFF" />
      <Rect x={26} y={29.5} width={4} height={6.5} rx={1} fill="#FFFFFF" />
      <Rect x={33} y={25} width={4} height={11} rx={1} fill={colors.live} />
    </Svg>
  );
}
