import React, { useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { MoneyInput, formatAmount, parseAmount } from '@/components/ui/MoneyInput';
import { LoadingState } from '@/components/ui/States';
import { productApi } from '@/lib/api';
import { useCurrencies } from '@/hooks/useCurrencies';
import { useLayout } from '@/hooks/useLayout';
import type { Product } from '@/types';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/** Edit a product: name, prices, unit, codes and low-stock level. Stock is counted in Inventory. */
export default function EditProductScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { currentBusiness } = useBusiness();
  const cur = useCurrencies();
  const { isPhone } = useLayout();
  const [product, setProduct] = useState<Product | null>(null);
  const [form, setForm] = useState({ name: '', sku: '', barcode: '', description: '', unit: '', cost_price: '', selling_price: '', reorder_threshold: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const decimals = currentBusiness?.currency_exponent ?? 2;
  const sellIn = (product?.price_currency ?? cur.main ?? currentBusiness?.currency ?? '').toUpperCase();
  const sellDecimals = cur.exponentOf(sellIn);

  useEffect(() => {
    if (!currentBusiness || !id) return;
    productApi.get(currentBusiness.id, String(id)).then((p) => {
      setProduct(p);
      setForm({
        name: p.name,
        sku: p.sku ?? '',
        barcode: p.barcode ?? '',
        description: p.description ?? '',
        unit: p.unit ?? 'piece',
        cost_price: p.cost_price ? formatAmount(String(p.cost_price), decimals) : '',
        selling_price: formatAmount(String(p.selling_price), cur.exponentOf((p.price_currency ?? cur.main).toUpperCase())),
        reorder_threshold: String(p.reorder_threshold ?? ''),
      });
    }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load this product.'));
  }, [currentBusiness?.id, id]);

  const set = (k: keyof typeof form, v: string) => { setSaved(false); setForm((f) => ({ ...f, [k]: v })); };

  const save = async () => {
    if (!currentBusiness || !product) return;
    if (!form.name.trim()) return setError('Product name is required.');
    if (!(parseAmount(form.selling_price) > 0)) return setError('Selling price must be greater than 0.');
    setSaving(true); setError(null);
    try {
      const p = await productApi.update(currentBusiness.id, product.id, {
        name: form.name.trim(),
        sku: form.sku.trim() || null,
        barcode: form.barcode.trim() || null,
        description: form.description.trim() || null,
        unit: form.unit.trim() || 'piece',
        cost_price: parseAmount(form.cost_price || '0') || 0,
        selling_price: parseAmount(form.selling_price),
        reorder_threshold: form.reorder_threshold === '' ? 0 : Number(form.reorder_threshold) || 0,
      }, decimals, sellDecimals);
      setProduct(p);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the product.');
    } finally {
      setSaving(false);
    }
  };

  const archive = async () => {
    if (!currentBusiness || !product) return;
    const msg = `Stop selling ${product.name}? It disappears from new sales and purchases. Past records stay.`;
    if (Platform.OS === 'web' && !window.confirm(msg)) return;
    setSaving(true);
    try {
      await productApi.update(currentBusiness.id, product.id, { is_active: false });
      router.replace('/(app)/products');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not archive the product.');
      setSaving(false);
    }
  };

  if (!currentBusiness) return <Text style={styles.muted}>Please select a business first.</Text>;
  if (!product && !error) return <LoadingState message="Loading product..." />;

  const sell = parseAmount(form.selling_price);
  const cost = parseAmount(form.cost_price || '0');
  const sameCurrency = sellIn === (cur.main ?? '').toUpperCase();
  const margin = sameCurrency && sell > 0 && cost > 0 ? ((sell - cost) / sell) * 100 : null;

  return (
    <ScrollView style={styles.container} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <View>
        <Text style={[styles.pageTitle, isPhone && { fontSize: fontSizes.xl }]}>Edit product</Text>
        <Text style={styles.pageSubtitle}>Changes apply to new sales. Past sales keep the price they were sold at.</Text>
      </View>

      {error && <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View>}
      {saved && <View style={styles.okBox}><Text style={styles.okText}>Saved.</Text></View>}

      {product && (
        <Card>
          <Input label="Product name *" value={form.name} onChangeText={(v) => set('name', v)} />
          <View style={styles.row}>
            <View style={styles.half}>
              <MoneyInput label="Cost price" value={form.cost_price} onChangeText={(v) => set('cost_price', v)} decimals={decimals} currency={cur.main ?? currentBusiness.currency} hint="What you pay the supplier for one unit" />
            </View>
            <View style={styles.half}>
              <MoneyInput label="Selling price *" value={form.selling_price} onChangeText={(v) => set('selling_price', v)} decimals={sellDecimals} currency={sellIn} hint={`Customers pay this, in ${sellIn}`} />
            </View>
          </View>
          {margin !== null && (
            <Text style={[styles.hint, margin < 0 && { color: colors.danger }]}>
              {margin < 0 ? 'You lose money on every one sold at this price.' : `Profit on each one: ${margin.toFixed(0)}% of the selling price.`}
            </Text>
          )}
          {!(cost > 0) && <Text style={[styles.hint, { color: colors.danger }]}>Enter a cost price, or your profit will look higher than it is.</Text>}
          <View style={styles.row}>
            <View style={styles.half}>
              <Input label="Unit" value={form.unit} onChangeText={(v) => set('unit', v)} placeholder="piece, kg, bottle..." />
            </View>
            <View style={styles.half}>
              <Input label="Low-stock alert at" value={form.reorder_threshold} onChangeText={(v) => set('reorder_threshold', v.replace(/[^\d]/g, ''))} keyboardType="number-pad" />
            </View>
          </View>
          <View style={styles.row}>
            <View style={styles.half}><Input label="SKU" value={form.sku} onChangeText={(v) => set('sku', v)} /></View>
            <View style={styles.half}><Input label="Barcode" value={form.barcode} onChangeText={(v) => set('barcode', v)} keyboardType="numeric" /></View>
          </View>
          <Input label="Description" value={form.description} onChangeText={(v) => set('description', v)} multiline numberOfLines={3} />
          <Text style={styles.hint}>
            In stock: {product.stock_quantity} {product.unit}. To change it, count it in Inventory with Count stock.
          </Text>

          <View style={styles.buttons}>
            <Button label="Back" variant="outline" onPress={() => router.back()} />
            <Button label="Save changes" onPress={save} loading={saving} style={{ flexGrow: 1 }} />
          </View>
          {product.is_active && (
            <View style={{ marginTop: spacing.lg, alignItems: 'flex-start' }}>
              <Button label="Stop selling this product" variant="ghost" onPress={archive} disabled={saving} />
            </View>
          )}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 720, width: '100%' } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 } as any,
  errorBox: { backgroundColor: colors.dangerBg, borderRadius: 8, padding: spacing.md } as any,
  errorText: { color: colors.danger, fontSize: fontSizes.sm } as any,
  okBox: { backgroundColor: colors.successBg, borderRadius: 8, padding: spacing.md } as any,
  okText: { color: colors.success, fontSize: fontSizes.sm, fontWeight: fontWeights.semibold } as any,
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md } as any,
  half: { flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 } as any,
  hint: { fontSize: fontSizes.xs, color: colors.textSecondary, marginBottom: spacing.md } as any,
  buttons: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg } as any,
  muted: { padding: spacing.xl, color: colors.textSecondary } as any,
});
