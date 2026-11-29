import React, { createContext, useContext } from 'react';
import { StyleProp, StyleSheet, Text, TextStyle, TouchableOpacity, View, ViewStyle } from 'react-native';
import { useLayout } from '@/hooks/useLayout';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/**
 * A list table that is a real table on wide screens and becomes stacked rows on
 * phones, so no figure is squeezed, cut off or run into its neighbour.
 *
 * On phones each Cell says where it goes:
 *   phone="title"  full first line (name, customer)
 *   phone="figure" right of the title on the same line (the amount)
 *   phone="meta"   small second-line item (date, number, stock)
 *   phone="end"    pushed to the end of the second line (status badge)
 *   phone="hide"   not shown on phones
 */
const PhoneCtx = createContext(false);

export function Table({ children, breakpoint = 760, style }: { children: React.ReactNode; breakpoint?: number; style?: StyleProp<ViewStyle> }) {
  const { width } = useLayout();
  return <PhoneCtx.Provider value={width < breakpoint}><View style={style}>{children}</View></PhoneCtx.Provider>;
}

export function TableHeader({ children }: { children: React.ReactNode }) {
  const phone = useContext(PhoneCtx);
  if (phone) return null;
  return <View style={styles.header}>{children}</View>;
}

export function HeaderCell({ children, flex = 1, align = 'left' }: { children: React.ReactNode; flex?: number; align?: 'left' | 'right' }) {
  return <Text style={[styles.headerText, { flex, textAlign: align }]}>{children}</Text>;
}

export function TableRow({ children, onPress, style }: { children: React.ReactNode; onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const phone = useContext(PhoneCtx);
  const kids = React.Children.toArray(children) as React.ReactElement<CellProps>[];
  let body: React.ReactNode;
  if (phone) {
    const pick = (k: CellProps['phone']) => kids.filter((c) => (c.props?.phone ?? 'meta') === k);
    body = (
      <View style={{ gap: 6 }}>
        <View style={styles.phoneLine}>
          <View style={{ flex: 1, minWidth: 0 }}>{pick('title')}</View>
          {pick('figure')}
        </View>
        {(pick('meta').length > 0 || pick('end').length > 0) && (
          <View style={styles.phoneLine2}>
            {pick('meta')}
            <View style={{ flex: 1 }} />
            {pick('end')}
          </View>
        )}
      </View>
    );
  } else {
    body = <View style={styles.rowInner}>{children}</View>;
  }
  const rowStyle = [styles.row, style];
  return onPress ? <TouchableOpacity style={rowStyle} onPress={onPress}>{body}</TouchableOpacity> : <View style={rowStyle}>{body}</View>;
}

type CellProps = {
  children: React.ReactNode;
  flex?: number;
  align?: 'left' | 'right';
  phone?: 'title' | 'figure' | 'meta' | 'end' | 'hide';
  style?: StyleProp<ViewStyle>;
};

export function Cell({ children, flex = 1, align = 'left', phone: role = 'meta', style }: CellProps) {
  const phone = useContext(PhoneCtx);
  if (phone && role === 'hide') return null;
  if (phone) {
    return <View style={[role === 'figure' && { alignItems: 'flex-end', maxWidth: '55%' }, style]}>{children}</View>;
  }
  return <View style={[{ flex, minWidth: 0 }, align === 'right' && { alignItems: 'flex-end' }, style]}>{children}</View>;
}

/** Text styles shared by table cells. */
export const cellText = StyleSheet.create({
  main: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as TextStyle,
  plain: { fontSize: fontSizes.sm, color: colors.text } as TextStyle,
  meta: { fontSize: fontSizes.xs, color: colors.textSecondary } as TextStyle,
  figure: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, textAlign: 'right', fontVariant: ['tabular-nums'] } as TextStyle,
});

const styles = StyleSheet.create({
  header: { flexDirection: 'row', paddingVertical: spacing.md, paddingHorizontal: spacing.sm, borderBottomWidth: 2, borderBottomColor: colors.border, gap: spacing.md } as ViewStyle,
  headerText: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 } as TextStyle,
  row: { paddingVertical: spacing.md, paddingHorizontal: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border } as ViewStyle,
  rowInner: { flexDirection: 'row', alignItems: 'center', gap: spacing.md } as ViewStyle,
  phoneLine: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md } as ViewStyle,
  phoneLine2: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' } as ViewStyle,
});
