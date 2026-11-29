import React, { useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export interface HBarItem {
  key: string;
  label: string;
  value: number;
  detail?: string;
  color?: string;
}

/**
 * Ranked horizontal bars: label and value as text (never only colour), bar
 * length for magnitude. Hovering a row (web) shows its share of the total.
 */
export function HBarList({
  items,
  format,
  color = colors.primary,
  emptyText,
  maxItems = 6,
}: {
  items: HBarItem[];
  format: (n: number) => string;
  color?: string;
  emptyText: string;
  maxItems?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const shown = items.slice(0, maxItems);
  const rest = items.slice(maxItems);
  const rows = rest.length
    ? [...shown, { key: '__other', label: `${rest.length} more`, value: rest.reduce((a, b) => a + b.value, 0) }]
    : shown;
  const max = Math.max(0, ...rows.map((r) => r.value));
  const total = rows.reduce((a, b) => a + b.value, 0);

  if (!rows.length || max <= 0) return <Text style={styles.empty}>{emptyText}</Text>;

  return (
    <View style={styles.list}>
      {rows.map((row) => {
        const pct = total > 0 ? Math.round((row.value / total) * 100) : 0;
        const webHover = Platform.OS === 'web'
          ? { onPointerEnter: () => setHover(row.key), onPointerLeave: () => setHover(null) }
          : {};
        return (
          <View key={row.key} style={[styles.row, hover === row.key && styles.rowHover]} {...(webHover as object)}>
            <View style={styles.labels}>
              <Text style={styles.label} numberOfLines={1}>{row.label}</Text>
              <Text style={styles.value}>
                {format(row.value)}
                {hover === row.key ? <Text style={styles.share}>  {pct}% of total</Text> : null}
              </Text>
            </View>
            <View style={styles.track}>
              <View
                style={[
                  styles.bar,
                  { width: `${Math.max(2, (row.value / max) * 100)}%`, backgroundColor: row.key === '__other' ? colors.borderDark : (row as HBarItem).color ?? color },
                ]}
              />
            </View>
            {(row as HBarItem).detail ? <Text style={styles.detail}>{(row as HBarItem).detail}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.md } as any,
  row: { gap: 6, borderRadius: 6, paddingVertical: 2 } as any,
  rowHover: { backgroundColor: colors.surfaceAlt } as any,
  labels: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md } as any,
  label: { flex: 1, fontSize: fontSizes.sm, color: colors.text } as any,
  value: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, fontVariant: ['tabular-nums'] } as any,
  share: { fontWeight: fontWeights.regular, color: colors.textSecondary, fontSize: fontSizes.xs } as any,
  track: { height: 8, borderRadius: 4, backgroundColor: colors.surfaceAlt, overflow: 'hidden' } as any,
  bar: { height: 8, borderTopRightRadius: 4, borderBottomRightRadius: 4 } as any,
  detail: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  empty: { fontSize: fontSizes.sm, color: colors.textSecondary, paddingVertical: spacing.lg } as any,
});
