import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { RANGES, isoDay, type RangeKey } from '@/lib/finance';
import { colors, fontWeights } from '@/theme';

export function DateField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  if (Platform.OS !== 'web') return <Text>{value}</Text>;
  return React.createElement('input', {
    type: 'date', value, max: isoDay(new Date()), 'aria-label': label,
    onChange: (e: { target: { value: string } }) => e.target.value && onChange(e.target.value),
    style: { border: `1px solid ${colors.border}`, borderRadius: 8, padding: '7px 10px', fontSize: 14, fontFamily: 'inherit', color: colors.text, background: '#fff' },
  });
}

/** Today, Yesterday, Last 7 days ... This year, Custom. */
export function RangeBar({ value, onChange, custom, onCustom, keys }: {
  value: RangeKey; onChange: (k: RangeKey) => void; custom: { from: string; to: string };
  onCustom: (c: { from: string; to: string }) => void; keys?: RangeKey[];
}) {
  const list = keys ? RANGES.filter(([k]) => keys.includes(k)) : RANGES;
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.row}>
        {list.map(([k, label]) => (
          <Pressable key={k} onPress={() => onChange(k)} style={[styles.pill, value === k && styles.on]} accessibilityRole="button" accessibilityState={{ selected: value === k }}>
            <Text style={[styles.text, value === k && { color: '#fff' }]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {value === 'custom' ? (
        <View style={styles.row}>
          <DateField label="From" value={custom.from} onChange={(v) => onCustom({ ...custom, from: v })} />
          <Text style={{ color: colors.textSecondary }}>to</Text>
          <DateField label="To" value={custom.to} onChange={(v) => onCustom({ ...custom, to: v })} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  pill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  on: { backgroundColor: colors.text, borderColor: colors.text },
  text: { fontSize: 13, color: colors.text, fontWeight: fontWeights.medium },
});
