import React, { useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Check, ChevronDown, Search, X } from 'lucide-react-native';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export interface PickerItem {
  key: string;
  label: string;
  detail?: string;
  leading?: string;
}

/**
 * A field that opens a searchable list (countries, currencies, timezones…).
 * Works with mouse, touch and keyboard; the list is virtualised so 250+ items stay fast.
 */
export function SearchPicker({
  label,
  value,
  items,
  onChange,
  placeholder = 'Select…',
  searchPlaceholder = 'Search',
  hint,
  renderValue,
  compact = false,
}: {
  label?: string;
  value: string | null;
  items: PickerItem[];
  onChange: (key: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  hint?: string;
  renderValue?: (item: PickerItem) => string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = items.find((i) => i.key === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^\+/, '');
    if (!q) return items;
    return items.filter((i) =>
      i.label.toLowerCase().includes(q)
      || i.key.toLowerCase().includes(q)
      || (i.detail ?? '').toLowerCase().replace(/^\+/, '').includes(q),
    );
  }, [items, query]);

  const shown = selected ? (renderValue ? renderValue(selected) : `${selected.leading ? `${selected.leading}  ` : ''}${selected.label}`) : placeholder;

  return (
    <View style={compact ? undefined : styles.group}>
      {label && !compact ? <Text style={styles.label}>{label}</Text> : null}
      <TouchableOpacity
        style={[styles.field, compact && styles.fieldCompact]}
        onPress={() => { setQuery(''); setOpen(true); }}
        accessibilityRole="button"
        accessibilityLabel={label ? `${label}: ${selected?.label ?? 'not selected'}` : selected?.label ?? placeholder}
      >
        <Text style={[styles.fieldText, !selected && { color: colors.textSecondary }]} numberOfLines={1}>{shown}</Text>
        <ChevronDown size={16} color={colors.textSecondary} />
      </TouchableOpacity>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={styles.sheet} onPress={() => undefined}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>{label ?? placeholder}</Text>
              <TouchableOpacity onPress={() => setOpen(false)} accessibilityRole="button" accessibilityLabel="Close">
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <View style={styles.searchRow}>
              <Search size={16} color={colors.textSecondary} />
              <TextInput
                style={styles.search}
                value={query}
                onChangeText={setQuery}
                placeholder={searchPlaceholder}
                placeholderTextColor={colors.textSecondary}
                autoFocus
                autoCorrect={false}
                autoCapitalize="none"
                accessibilityLabel={searchPlaceholder}
              />
            </View>
            <FlatList
              data={filtered}
              keyExtractor={(i) => i.key}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={30}
              style={styles.list}
              ListEmptyComponent={<Text style={styles.empty}>No matches</Text>}
              renderItem={({ item }) => {
                const active = item.key === value;
                return (
                  <TouchableOpacity
                    style={[styles.row, active && styles.rowActive]}
                    onPress={() => { onChange(item.key); setOpen(false); }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    {item.leading ? <Text style={styles.leading}>{item.leading}</Text> : null}
                    <Text style={styles.rowLabel} numberOfLines={1}>{item.label}</Text>
                    {item.detail ? <Text style={styles.rowDetail}>{item.detail}</Text> : null}
                    {active ? <Check size={16} color={colors.primary} /> : null}
                  </TouchableOpacity>
                );
              }}
            />
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { marginBottom: spacing.lg } as any,
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.medium, color: colors.text, marginBottom: spacing.sm } as any,
  field: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm,
    borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: spacing.md,
    minHeight: 48, backgroundColor: colors.surface,
  } as any,
  fieldCompact: { minHeight: 48, paddingHorizontal: 10 } as any,
  fieldText: { flexShrink: 1, fontSize: fontSizes.md, color: colors.text } as any,
  hint: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 6 } as any,
  backdrop: { flex: 1, backgroundColor: 'rgba(12,17,13,0.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.lg } as any,
  sheet: { width: '100%', maxWidth: 460, maxHeight: '80%', backgroundColor: colors.surface, borderRadius: 14, overflow: 'hidden' } as any,
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.lg, paddingBottom: spacing.sm } as any,
  sheetTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text } as any,
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.lg, marginBottom: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: spacing.md } as any,
  search: { flex: 1, paddingVertical: 10, fontSize: fontSizes.md, color: colors.text, outlineStyle: 'none' } as any,
  list: { flexGrow: 0 } as any,
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: 11 } as any,
  rowActive: { backgroundColor: colors.mint } as any,
  leading: { fontSize: 18, width: 26 } as any,
  rowLabel: { flex: 1, fontSize: fontSizes.md, color: colors.text } as any,
  rowDetail: { fontSize: fontSizes.sm, color: colors.textSecondary, fontVariant: ['tabular-nums'] } as any,
  empty: { padding: spacing.xl, textAlign: 'center', color: colors.textSecondary } as any,
});
