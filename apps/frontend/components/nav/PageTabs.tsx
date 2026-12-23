/** A row of tabs that joins related pages (Sales & POS, Contacts) under one menu item. */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { colors, fontWeights } from '@/theme';

export interface PageTab { label: string; href: string; path: string }

export const SALES_TABS: PageTab[] = [
  { label: 'Sell (POS)', href: '/(app)/sales/new', path: '/sales/new' },
  { label: 'Sales history', href: '/(app)/sales', path: '/sales' },
  { label: 'Upload sales', href: '/(app)/sales/import', path: '/sales/import' },
  { label: 'Daily totals', href: '/(app)/sales/daily', path: '/sales/daily' },
  { label: 'Invoices & receipts', href: '/(app)/invoices', path: '/invoices' },
  { label: 'Returns', href: '/(app)/sales/returns', path: '/sales/returns' },
];

export const CONTACT_TABS: PageTab[] = [
  { label: 'Customers', href: '/(app)/customers', path: '/customers' },
  { label: 'Suppliers', href: '/(app)/suppliers', path: '/suppliers' },
];

export function PageTabs({ tabs }: { tabs: PageTab[] }) {
  const router = useRouter();
  const here = usePathname();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} style={{ flexGrow: 0 }}>
      {tabs.map((t) => {
        const on = here === t.path;
        return (
          <Pressable key={t.path} onPress={() => router.navigate(t.href as never)} accessibilityRole="tab" accessibilityState={{ selected: on }}
            style={[styles.tab, on && styles.tabOn]}>
            <Text style={[styles.text, on && styles.textOn]}>{t.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 6, paddingBottom: 4 },
  tab: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  tabOn: { backgroundColor: colors.text, borderColor: colors.text },
  text: { fontSize: 14, color: colors.text, fontWeight: fontWeights.medium },
  textOn: { color: '#fff' },
});
