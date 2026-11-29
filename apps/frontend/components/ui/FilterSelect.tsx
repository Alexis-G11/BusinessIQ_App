import React, { useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Check, ChevronDown } from 'lucide-react-native';
import { colors, fontSizes, fontWeights } from '@/theme';

export interface FilterOption {
  key: string;
  label: string;
}

/** Compact header dropdown ("Date range: Last 30 days ▾"). The menu opens under the button. */
export function FilterSelect({
  label,
  value,
  options,
  onChange,
  minWidth = 150,
  grow = false,
}: {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (key: string) => void;
  minWidth?: number;
  grow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ x: 0, y: 0, w: minWidth });
  const ref = useRef<View>(null);
  const { width: screenW, height: screenH } = useWindowDimensions();
  const selected = options.find((o) => o.key === value) ?? options[0];

  const show = () => {
    ref.current?.measureInWindow((x, y, w, h) => {
      setAnchor({ x, y: y + h + 4, w: Math.max(w, minWidth) });
      setOpen(true);
    });
  };

  const menuW = Math.max(anchor.w, 200);
  const left = Math.max(8, Math.min(anchor.x, screenW - menuW - 8));
  const maxH = Math.max(160, Math.min(360, screenH - anchor.y - 16));

  return (
    <>
      <Pressable
        ref={ref}
        onPress={show}
        style={({ pressed }) => [styles.button, { minWidth }, grow && { flex: 1, paddingHorizontal: 8 }, pressed && { backgroundColor: colors.surfaceAlt }]}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${selected?.label ?? ''}`}
        accessibilityHint="Opens a list of options"
      >
        <View style={{ flexShrink: 1 }}>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.value} numberOfLines={1}>{selected?.label}</Text>
        </View>
        <ChevronDown size={16} color={colors.textSecondary} />
      </Pressable>
      <Modal visible={open} transparent animationType="none" onRequestClose={() => setOpen(false)}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} accessibilityLabel="Close menu" />
        <View style={[styles.menu, { top: anchor.y, left, width: menuW, maxHeight: maxH }]} accessibilityRole="menu">
          <ScrollView>
            {options.map((o) => {
              const active = o.key === selected?.key;
              return (
                <Pressable
                  key={o.key}
                  onPress={() => {
                    setOpen(false);
                    onChange(o.key);
                  }}
                  style={({ pressed, hovered }: any) => [styles.item, (pressed || hovered) && { backgroundColor: colors.surfaceAlt }]}
                  accessibilityRole="menuitem"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.itemText, active && { fontWeight: fontWeights.semibold, color: colors.text }]} numberOfLines={1}>{o.label}</Text>
                  {active && <Check size={15} color={colors.primary} />}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 8,
    paddingHorizontal: 12, paddingVertical: 6, height: 44,
    ...(Platform.OS === 'web' ? { cursor: 'pointer' } : {}),
  } as any,
  label: { fontSize: 11, color: colors.textSecondary, lineHeight: 14 } as any,
  value: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, lineHeight: 18 } as any,
  menu: {
    position: 'absolute', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 8,
    paddingVertical: 4, shadowColor: colors.ink, shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  } as any,
  item: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 12, paddingVertical: 9 } as any,
  itemText: { fontSize: fontSizes.sm, color: colors.textSecondary, flexShrink: 1 } as any,
});
