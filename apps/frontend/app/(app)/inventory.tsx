import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput } from 'react-native';
import { useLayout } from '@/hooks/useLayout';
import { useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { useInventorySummary, useProducts } from '@/hooks/useBusinessData';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { LoadingState, EmptyState, ErrorState } from '@/components/ui/States';
import { fitFontSize, formatCurrency } from '@/lib/format';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';
import { AlertTriangle, Boxes, Search } from 'lucide-react-native';

const PAGE = 50;

export default function InventoryScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { data: products, loading, error } = useProducts();
  const { data: summary, loading: summaryLoading, error: summaryError } = useInventorySummary();
  const { width } = useLayout();
  // Card rows until there is room for five clear columns.
  const isPhone = width < 900;
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? products.filter((p) => p.name.toLowerCase().includes(q) || (p.sku ?? '').toLowerCase().includes(q) || (p.barcode ?? '').includes(q))
      : products;
    // Problems first: out of stock, then low, then the rest by name.
    const rank = (p: any) => (Number(p.stock_quantity) <= 0 ? 0 : Number(p.stock_quantity) <= Number(p.reorder_threshold) ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [products, query]);

  if (loading || summaryLoading) return <LoadingState message="Loading inventory..." />;
  if (error || summaryError) return <ErrorState message={error ?? summaryError ?? 'Failed to load inventory.'} />;

  const currency = currentBusiness?.currency ?? 'USD';
  const currencyExponent = currentBusiness?.currency_exponent ?? 2;

  const activeProducts = products.filter((p) => p.is_active);
  const inventoryValue = (summary?.inventory_value_cents ?? 0) / 100;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>Inventory</Text>
        <Text style={styles.pageSubtitle}>Track and manage your stock levels</Text>
      </View>

      <View style={styles.kpiRow}>
        <Card style={styles.kpiCard}>
          <Text style={styles.kpiLabel}>Inventory Value</Text>
          {(v => <Text style={[styles.kpiValue, { fontSize: fitFontSize(v, 22, 14, 15) }]}>{v}</Text>)(formatCurrency(inventoryValue, currency, currencyExponent))}
          <Text style={styles.kpiMeta}>{summary?.active_products ?? activeProducts.length} active products · weighted average</Text>
        </Card>
        <Card style={styles.kpiCard}>
          <Text style={styles.kpiLabel}>Low Stock</Text>
          <Text style={[styles.kpiValue, { color: colors.warning }]}>{String(summary?.low_stock ?? 0)}</Text>
          <Text style={styles.kpiMeta}>At or below reorder threshold</Text>
        </Card>
        <Card style={styles.kpiCard}>
          <Text style={styles.kpiLabel}>Out of Stock</Text>
          <Text style={[styles.kpiValue, { color: colors.danger }]}>{String(summary?.out_of_stock ?? 0)}</Text>
          <Text style={styles.kpiMeta}>No stock available</Text>
        </Card>
      </View>

      {products.length === 0 ? (
        <Card>
          <EmptyState title="No products" message="Add products to track inventory." icon={<Boxes size={28} color={colors.textSecondary} />} />
        </Card>
      ) : (
        <Card padding="md">
          <View style={styles.searchWrap}>
            <Search size={16} color={colors.textSecondary} />
            <TextInput
              style={styles.searchInput}
              placeholder="Search by name, SKU or barcode"
              placeholderTextColor={colors.textSecondary}
              value={query}
              onChangeText={(t) => { setQuery(t); setShown(PAGE); }}
            />
          </View>
          {!isPhone && (
            <View style={styles.tableHeader}>
              <Text style={[styles.tableHeaderText, styles.colName]}>Product</Text>
              <Text style={[styles.tableHeaderText, styles.colStock]}>Stock</Text>
              <Text style={[styles.tableHeaderText, styles.colValue]}>Value</Text>
              <Text style={[styles.tableHeaderText, styles.colStatus]}>Status</Text>
              <Text style={[styles.tableHeaderText, styles.colAction]}> </Text>
            </View>
          )}
          {filtered.length === 0 && <Text style={styles.noMatch}>No products match "{query}".</Text>}
          {filtered.slice(0, shown).map((product) => {
            const isLow = Number(product.stock_quantity) > 0 && Number(product.stock_quantity) <= Number(product.reorder_threshold);
            const isOut = Number(product.stock_quantity) <= 0;
            const value = Number(product.cost_price) * Number(product.stock_quantity);
            const count = () => router.push({ pathname: '/(app)/inventory-adjustment', params: { productId: product.id } });
            const warning = (isLow || isOut) && (
              <View style={styles.stockWarning}>
                <AlertTriangle size={12} color={isOut ? colors.danger : colors.warning} />
                <Text style={[styles.stockWarningText, { color: isOut ? colors.danger : colors.warning }]}>{isOut ? 'Out' : 'Low'}</Text>
              </View>
            );
            if (isPhone) {
              return (
                <View key={product.id} style={styles.phoneRow}>
                  <View style={styles.phoneTop}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.productName} numberOfLines={2}>{product.name}</Text>
                      {product.sku ? <Text style={styles.productSku}>{product.sku}</Text> : null}
                    </View>
                    <Text style={styles.phoneValue}>{formatCurrency(value, currency, currencyExponent)}</Text>
                  </View>
                  <View style={styles.phoneBottom}>
                    <Text style={styles.stockValue}>{Number(product.stock_quantity).toLocaleString()} {product.unit}</Text>
                    {warning}
                    {!product.is_active && <Badge label="Inactive" tone="neutral" />}
                    <View style={{ flex: 1 }} />
                    {product.is_active && (
                      <TouchableOpacity onPress={count} style={styles.countBtn} accessibilityRole="button">
                        <Text style={styles.countBtnText}>Count stock</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            }
            return (
              <View key={product.id} style={styles.tableRow}>
                <View style={styles.colName}>
                  <Text style={styles.productName} numberOfLines={1}>{product.name}</Text>
                  {product.sku ? <Text style={styles.productSku}>{product.sku}</Text> : null}
                </View>
                <View style={styles.colStock}>
                  <Text style={styles.stockValue}>{Number(product.stock_quantity).toLocaleString()} {product.unit}</Text>
                  {warning}
                </View>
                <Text style={styles.colValue}>{formatCurrency(value, currency, currencyExponent)}</Text>
                <View style={styles.colStatus}>
                  <Badge label={product.is_active ? 'Active' : 'Inactive'} tone={product.is_active ? 'success' : 'neutral'} />
                </View>
                <View style={styles.colAction}>
                  {product.is_active && (
                    <TouchableOpacity onPress={count} style={styles.countBtn} accessibilityRole="button">
                      <Text style={styles.countBtnText}>Count stock</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          })}
          {filtered.length > shown && (
            <TouchableOpacity onPress={() => setShown(shown + PAGE)} style={styles.moreBtn}>
              <Text style={styles.moreText}>Show more ({filtered.length - shown} left)</Text>
            </TouchableOpacity>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg } as any,
  header: { marginBottom: spacing.sm } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  pageSubtitle: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: 4 } as any,
  kpiRow: { flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' } as any,
  kpiCard: { flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 } as any,
  kpiLabel: { fontSize: fontSizes.sm, color: colors.textSecondary, fontWeight: fontWeights.medium } as any,
  kpiValue: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text, marginTop: spacing.xs } as any,
  kpiMeta: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 4 } as any,
  tableHeader: { flexDirection: 'row', paddingVertical: spacing.md, paddingHorizontal: spacing.sm, borderBottomWidth: 2, borderBottomColor: colors.border } as any,
  tableHeaderText: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold, color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 } as any,
  tableRow: { flexDirection: 'row', paddingVertical: spacing.md, paddingHorizontal: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border, alignItems: 'center' } as any,
  colName: { flex: 2 } as any,
  colStock: { flex: 1.2, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' } as any,
  colValue: { flex: 1.3, fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, textAlign: 'right', paddingRight: spacing.lg } as any,
  colAction: { width: 120, alignItems: 'flex-end' } as any,
  colStatus: { flex: 0.8, alignItems: 'flex-start' } as any,
  productName: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  productSku: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
  stockValue: { fontSize: fontSizes.sm, color: colors.text, fontWeight: fontWeights.medium } as any,
  adjustLink: { fontSize: fontSizes.xs, color: colors.blue, fontWeight: fontWeights.semibold, marginTop: 4 } as any,
  stockWarning: { flexDirection: 'row', alignItems: 'center', gap: 2 } as any,
  stockWarningText: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold } as any,
  searchWrap: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: spacing.md, marginBottom: spacing.sm, backgroundColor: colors.surface } as any,
  searchInput: { flex: 1, paddingVertical: 10, fontSize: fontSizes.md, color: colors.text, outlineStyle: 'none' } as any,
  noMatch: { padding: spacing.lg, color: colors.textSecondary, fontSize: fontSizes.sm, textAlign: 'center' } as any,
  phoneRow: { paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, gap: spacing.sm } as any,
  phoneTop: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md } as any,
  phoneValue: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  phoneBottom: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' } as any,
  countBtn: { borderWidth: 1, borderColor: colors.primary, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 } as any,
  countBtnText: { fontSize: fontSizes.xs, color: colors.primary, fontWeight: fontWeights.semibold } as any,
  moreBtn: { paddingVertical: spacing.md, alignItems: 'center' } as any,
  moreText: { fontSize: fontSizes.sm, color: colors.primary, fontWeight: fontWeights.semibold } as any,
});
