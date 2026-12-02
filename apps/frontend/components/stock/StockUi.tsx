import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import type { ArrivalStatus, StockStatus } from '@/lib/stock';
import { colors, fontWeights } from '@/theme';

export const BLUE = '#1D4ED8';
export const BLUE_BG = '#EAF1FF';
export const YELLOW = '#8A5A00';
export const YELLOW_BG = '#FFF4D6';

const STOCK: Record<StockStatus | 'soon', { label: string; fg: string; bg: string; dot: string }> = {
  in: { label: 'In stock', fg: colors.success, bg: colors.successBg, dot: '#16A34A' },
  low: { label: 'Low stock', fg: YELLOW, bg: YELLOW_BG, dot: '#EAB308' },
  soon: { label: 'Runs out soon', fg: YELLOW, bg: YELLOW_BG, dot: '#EAB308' },
  out: { label: 'Out of stock', fg: '#B42318', bg: '#FEE4E2', dot: '#DC2626' },
};

const ARRIVAL: Record<ArrivalStatus, { label: string; fg: string; bg: string }> = {
  pending: { label: 'Pending', fg: BLUE, bg: BLUE_BG },
  due_today: { label: 'Due today', fg: '#7A2E0E', bg: '#FFEAD5' },
  overdue: { label: 'Late', fg: '#B42318', bg: '#FEE4E2' },
};

/** Traffic light: green In stock, yellow Low stock, red Out of stock. */
export function StockBadge({ status, label }: { status: StockStatus | 'soon'; label?: string }) {
  const s = STOCK[status];
  return (
    <View style={[styles.badge, { backgroundColor: s.bg }]}>
      <View style={[styles.dot, { backgroundColor: s.dot }]} />
      <Text style={[styles.badgeText, { color: s.fg }]}>{label ?? s.label}</Text>
    </View>
  );
}

export function ArrivalBadge({ status }: { status: ArrivalStatus }) {
  const s = ARRIVAL[status];
  return (
    <View style={[styles.badge, { backgroundColor: s.bg }]}>
      <Text style={[styles.badgeText, { color: s.fg }]}>{s.label}</Text>
    </View>
  );
}

export function Tick({ on, onPress, label, size = 22 }: { on: boolean; onPress: () => void; label: string; size?: number }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={label}
      style={[styles.tick, { width: size, height: size }, on && styles.tickOn]}
    >
      {on ? <Check size={size - 7} color="#fff" strokeWidth={3} /> : null}
    </Pressable>
  );
}

export function Pill({ label, active, onPress, tone }: { label: string; active: boolean; onPress: () => void; tone?: 'red' | 'orange' }) {
  const fg = tone === 'red' ? '#B42318' : tone === 'orange' ? '#7A2E0E' : colors.text;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: active }}
      style={[styles.pill, active && styles.pillOn]}>
      <Text style={[styles.pillText, { color: active ? '#fff' : fg }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  badgeText: { fontSize: 12.5, fontWeight: fontWeights.semibold },
  tick: { borderWidth: 2, borderColor: colors.borderDark, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  tickOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  pill: { paddingHorizontal: 13, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  pillOn: { backgroundColor: colors.text, borderColor: colors.text },
  pillText: { fontSize: 13.5, fontWeight: fontWeights.medium },
});
