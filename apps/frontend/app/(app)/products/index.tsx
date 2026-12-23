import React, { useState, useCallback, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, RefreshControl, Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { useCurrencies } from '@/hooks/useCurrencies';
import { productFromBackend } from '@/lib/api';
import { backendProductApi } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import type { Product } from '@/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Table, TableHeader, HeaderCell, TableRow, Cell } from '@/components/ui/Table';
import { Button } from '@/components/ui/Button';
import { LoadingState, EmptyState, ErrorState } from '@/components/ui/States';
import { formatCurrency } from '@/lib/format';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';
import { Plus, Search, Package, AlertTriangle, FileSpreadsheet, Check, Trash2 } from 'lucide-react-native';
import { RecentUploads } from '@/components/products/UndoUpload';

const PAGE = 100;

export default function ProductsScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const cur = useCurrencies();
  const currencyExponent = currentBusiness?.currency_exponent ?? 2;
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [hidden, setHidden] = useState(0);              // inactive products: kept for records, not shown unless asked
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeMsg, setRemoveMsg] = useState<string | null>(null);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const stopSelecting = () => { setSelecting(false); setSelected(new Set()); setConfirm(false); };
  const removeSelected = async () => {
    if (!currentBusiness || !selected.size) return;
    setRemoving(true); setRemoveMsg(null);
    try {
      const r = await backendProductApi.remove(currentBusiness.id, { product_ids: [...selected] });
      setRemoveMsg(!r.deleted && !r.archived
        ? 'These products are already hidden. They stay in your records because they were sold, received or counted before, so your past sales and reports stay right.'
        : [r.deleted ? `${r.deleted.toLocaleString()} product${r.deleted === 1 ? '' : 's'} removed.` : '',
           r.archived ? `${r.archived.toLocaleString()} ${r.archived === 1 ? 'was' : 'were'} sold, received or counted before, so ${r.archived === 1 ? 'it was' : 'they were'} hidden instead, to keep your records right.` : ''].filter(Boolean).join(' '));
      stopSelecting();
      await refetch();
    } catch (e) { setRemoveMsg(e instanceof Error ? e.message : 'Could not remove them.'); }
    finally { setRemoving(false); }
  };

  // Debounce typing so each keystroke doesn't hit the server.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async (offset: number) => {
    if (!currentBusiness) return;
    const rows = await backendProductApi.search(currentBusiness.id, { q: query || undefined, limit: PAGE, offset, activeOnly: !showHidden });
    const mapped = rows.map((r) => productFromBackend(r, currentBusiness.id));
    setProducts((prev) => (offset === 0 ? mapped : [...prev, ...mapped]));
    setHasMore(rows.length === PAGE);
  }, [currentBusiness, query, showHidden]);

  const refetch = useCallback(async () => {
    if (!currentBusiness) return;
    setError(null);
    try {
      await Promise.all([
        load(0),
        Promise.all([backendProductApi.count(currentBusiness.id, true), backendProductApi.count(currentBusiness.id, false)])
          .then(([active, all]) => { setTotal(active.count); setHidden(Math.max(0, all.count - active.count)); }).catch(() => undefined),
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load products.');
    } finally {
      setLoading(false);
    }
  }, [currentBusiness, load]);

  useEffect(() => { void refetch(); }, [refetch]);
  useEffect(() => onDataChanged(() => { void refetch(); }), [refetch]);

  const loadMore = async () => {
    setLoadingMore(true);
    try { await load(products.length); } catch { /* keep what we have */ } finally { setLoadingMore(false); }
  };

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  const filtered = products;

  if (loading) return <LoadingState message="Loading products..." />;
  if (error) return <ErrorState message={error} onRetry={refetch} />;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={styles.header}>
        <View style={{ flexShrink: 1, minWidth: 220 }}>
          <Text style={styles.pageTitle}>Products & Services</Text>
          <Text style={styles.pageSubtitle}>{total === null ? `${products.length} shown` : `${total.toLocaleString()} product${total === 1 ? '' : 's'}`}</Text>
          {hidden ? (
            <Pressable onPress={() => setShowHidden((v) => !v)} accessibilityRole="button">
              <Text style={styles.hiddenLink}>{showHidden ? 'Hide the hidden products' : `Show hidden products (${hidden.toLocaleString()})`}</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
          {products.length ? <Button label={selecting ? 'Cancel' : 'Select'} variant="ghost" onPress={() => (selecting ? stopSelecting() : setSelecting(true))} /> : null}
          <Button label="Import" variant="outline" onPress={() => router.push('/(app)/products/import' as any)} leftIcon={<FileSpreadsheet size={18} color={colors.primary} />} />
          <Button label="Add product" onPress={() => router.push('/(app)/products/add' as any)} leftIcon={<Plus size={18} color={colors.textInverse} />} />
        </View>
      </View>

      {currentBusiness ? <RecentUploads org={currentBusiness.id} onDone={() => { void refetch(); }} /> : null}
      {removeMsg ? <Text style={styles.removeMsg}>{removeMsg}</Text> : null}
      {selecting ? (
        <View style={styles.selectBar}>
          <Text style={styles.selectText}>{selected.size ? `${selected.size.toLocaleString()} selected` : 'Tap products to select them'}</Text>
          <Button label={`Select all ${products.length.toLocaleString()} shown`} variant="ghost" size="sm" onPress={() => setSelected(new Set(products.map((p) => p.id)))} />
          {selected.size ? <Button label="Clear" variant="ghost" size="sm" onPress={() => setSelected(new Set())} /> : null}
          {selected.size && !confirm ? (
            <Button label={`Remove ${selected.size.toLocaleString()}`} size="sm" variant="outline" onPress={() => setConfirm(true)} leftIcon={<Trash2 size={15} color={colors.danger} />} />
          ) : null}
          {confirm ? (
            <View style={styles.confirm}>
              <Text style={styles.selectText}>{`Remove ${selected.size.toLocaleString()} product${selected.size === 1 ? '' : 's'}? Products never sold are deleted. Products with sales are hidden instead, so your records stay right.`}</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button label="Yes, remove" size="sm" loading={removing} onPress={() => { void removeSelected(); }} />
                <Button label="Keep them" size="sm" variant="ghost" onPress={() => setConfirm(false)} />
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={styles.searchRow}>
        <View style={styles.searchInputWrap}>
          <Search size={18} color={colors.textSecondary} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search by name, SKU, or barcode..."
            value={search}
            onChangeText={setSearch}
            placeholderTextColor={colors.textSecondary}
          />
        </View>
      </View>

      {filtered.length === 0 ? (
        <Card>
          <EmptyState
            title={search ? "No matching products" : "No products yet"}
            message={search ? "Try a different search term." : "Import your product list from Excel or CSV, scan barcodes, or add products one by one."}
            icon={<Package size={28} color={colors.textSecondary} />}
          />
        </Card>
      ) : (
        <Card padding="md">
          <Table>
          <TableHeader>
            <HeaderCell flex={2}>Product</HeaderCell>
            <HeaderCell flex={1.3} align="right">Price</HeaderCell>
            <HeaderCell flex={1.2}>Stock</HeaderCell>
            <HeaderCell flex={0.8}>Status</HeaderCell>
          </TableHeader>
          {filtered.map((product) => {
            const isLowStock = Number(product.stock_quantity) <= Number(product.reorder_threshold);
            const isOutOfStock = Number(product.stock_quantity) <= 0;
            return (
              <TableRow key={product.id} onPress={() => (selecting ? toggle(product.id) : router.push(`/(app)/products/${product.id}` as any))}>
                <Cell flex={2} phone="title">
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    {selecting ? (
                      <Pressable onPress={() => toggle(product.id)} accessibilityRole="checkbox" accessibilityState={{ checked: selected.has(product.id) }}
                        style={[styles.box, selected.has(product.id) && styles.boxOn]}>
                        {selected.has(product.id) ? <Check size={14} color="#fff" /> : null}
                      </Pressable>
                    ) : null}
                    <Text style={[styles.productName, { flexShrink: 1 }]} numberOfLines={2}>{product.name}</Text>
                  </View>
                  {product.sku ? <Text style={styles.productSku}>SKU: {product.sku}</Text> : null}
                </Cell>
                <Cell flex={1.3} align="right" phone="figure">
                  <Text style={[styles.productPrice, { textAlign: 'right' }]}>{formatCurrency(Number(product.selling_price), product.price_currency ?? currentBusiness?.currency, product.price_currency ? cur.exponentOf(product.price_currency) : currencyExponent)}</Text>
                  <Text style={[styles.productCost, { textAlign: 'right' }]}>cost {formatCurrency(Number(product.cost_price), currentBusiness?.currency, currencyExponent)}</Text>
                </Cell>
                <Cell flex={1.2} phone="meta">
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <Text style={styles.stockValue}>{Number(product.stock_quantity).toLocaleString()} {product.unit}</Text>
                    {isLowStock && (
                      <View style={styles.stockWarning}>
                        <AlertTriangle size={12} color={isOutOfStock ? colors.danger : colors.warning} />
                        <Text style={[styles.stockWarningText, { color: isOutOfStock ? colors.danger : colors.warning }]}>
                          {isOutOfStock ? 'Out' : 'Low'}
                        </Text>
                      </View>
                    )}
                  </View>
                </Cell>
                <Cell flex={0.8} phone="end">
                  <Badge label={product.is_active ? 'Active' : 'Inactive'} tone={product.is_active ? 'success' : 'neutral'} />
                </Cell>
              </TableRow>
            );
          })}
          </Table>
          {hasMore && (
            <Button label="Show more products" variant="ghost" loading={loadingMore} onPress={() => void loadMore()} style={{ marginTop: spacing.md }} />
          )}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg } as any,
  selectBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: spacing.sm },
  selectText: { fontSize: 14, color: colors.text, fontWeight: fontWeights.medium },
  confirm: { width: '100%', gap: 8, backgroundColor: '#FEF3F2', borderRadius: 8, padding: spacing.sm },
  removeMsg: { fontSize: 14, color: colors.success, fontWeight: fontWeights.medium },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: colors.borderDark, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  hiddenLink: { fontSize: 14, color: colors.primary, fontWeight: fontWeights.semibold, marginTop: 4, textDecorationLine: 'underline' },
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 } as any,
  searchRow: { flexDirection: 'row', gap: spacing.md } as any,
  searchInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: spacing.md,
    minHeight: 48,
    gap: spacing.sm,
  } as any,
  searchInput: {
    flex: 1,
    fontSize: fontSizes.md,
    color: colors.text,
    outlineStyle: 'none',
  } as any,
  tableHeader: {
    flexDirection: 'row',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
  } as any,
  tableHeaderText: {
    fontSize: fontSizes.xs,
    fontWeight: fontWeights.semibold,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  } as any,
  tableRow: {
    flexDirection: 'row',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    alignItems: 'center',
  } as any,
  colName: { flex: 2 } as any,
  colPrice: { flex: 1.5 } as any,
  colStock: { flex: 1.2, flexDirection: 'row', alignItems: 'center', gap: spacing.xs } as any,
  colStatus: { flex: 1, alignItems: 'flex-end' } as any,
  productName: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  productSku: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
  productPrice: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  productCost: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 2 } as any,
  stockValue: { fontSize: fontSizes.sm, color: colors.text, fontWeight: fontWeights.medium } as any,
  stockWarning: { flexDirection: 'row', alignItems: 'center', gap: 2 } as any,
  stockWarningText: { fontSize: fontSizes.xs, fontWeight: fontWeights.semibold } as any,
});
