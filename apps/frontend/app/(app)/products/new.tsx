import React, { useState, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { MoneyInput, parseAmount } from '@/components/ui/MoneyInput';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';
import { productApi } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { createIdempotencyKey } from '@/lib/backend';
import { CurrencySelect } from '@/components/ui/CurrencySelect';
import { useCurrencies } from '@/hooks/useCurrencies';

export default function NewProductScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { session } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKey = useRef(createIdempotencyKey());

  const [form, setForm] = useState({
    name: '',
    sku: '',
    barcode: '',
    description: '',
    cost_price: '',
    selling_price: '',
    stock_quantity: '',
    reorder_threshold: '',
    unit: 'piece',
  });
  const decimals = currentBusiness?.currency_exponent ?? 2;
  const cur = useCurrencies();
  const [priceCurrency, setPriceCurrency] = useState<string | null>(null);
  const sellIn = (priceCurrency ?? cur.main).toUpperCase();

  const update = (key: string, value: string) => {
    idempotencyKey.current = createIdempotencyKey();
    setForm((f) => ({ ...f, [key]: value }));
  };

  const handleSave = async () => {
    if (!currentBusiness || !session?.user) return;
    if (!form.name.trim()) {
      setError('Product name is required.');
      return;
    }
    if (!form.selling_price || !(parseAmount(form.selling_price) > 0)) {
      setError('Selling price must be greater than 0.');
      return;
    }
    if (form.stock_quantity && !/^\d+$/.test(form.stock_quantity)) {
      setError('Stock on hand must be a whole number.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      await productApi.create(currentBusiness.id, {
        name: form.name.trim(),
        sku: form.sku.trim() || null,
        barcode: form.barcode.trim() || null,
        description: form.description.trim() || null,
        cost_price: parseAmount(form.cost_price || '0') || 0,
        selling_price: parseAmount(form.selling_price),
        stock_quantity: Number(form.stock_quantity) || 0,
        reorder_threshold: form.reorder_threshold === '' ? 5 : Number(form.reorder_threshold) || 0,
        unit: form.unit.trim() || 'piece',
        price_currency: sellIn === cur.main ? null : sellIn,
      }, idempotencyKey.current, currentBusiness.currency_exponent, cur.exponentOf(sellIn));
      router.replace('/(app)/products');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create product');
      setLoading(false);
    }
  };

  if (!currentBusiness) {
    return <Text style={styles.noBiz}>Please select a business first.</Text>;
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>Add Product</Text>
        <Text style={styles.pageSubtitle}>Create a new product or service</Text>
      </View>

      {error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      <Card>
        <Input label="Product name *" value={form.name} onChangeText={(v) => update('name', v)} placeholder="e.g. Coffee Mug" />
        <View style={styles.row}>
          <View style={styles.halfInput}>
            <Input label="SKU (optional)" value={form.sku} onChangeText={(v) => update('sku', v)} placeholder="Made for you if empty" />
          </View>
          <View style={styles.halfInput}>
            <Input label="Barcode (optional)" value={form.barcode} onChangeText={(v) => update('barcode', v)} placeholder="1234567890" keyboardType="numeric" hint="Have a barcode scanner? Click here and scan the product." />
          </View>
        </View>
        <Input label="Description" value={form.description} onChangeText={(v) => update('description', v)} placeholder="Product description" multiline numberOfLines={3} />
        <View style={styles.row}>
          <View style={styles.halfInput}>
            <MoneyInput label="Cost price" value={form.cost_price} onChangeText={(v) => update('cost_price', v)} decimals={decimals} currency={currentBusiness.currency} hint="What you pay your supplier" />
          </View>
          <View style={styles.halfInput}>
            <MoneyInput label="Selling price *" value={form.selling_price} onChangeText={(v) => update('selling_price', v)} decimals={cur.exponentOf(sellIn)} currency={sellIn} hint={`Customers pay this, in ${sellIn}`} />
          </View>
        </View>
        {cur.multi && (
          <View style={{ gap: 4, marginBottom: spacing.md }}>
            <CurrencySelect label="Selling price is in" value={sellIn} onChange={(c) => { setPriceCurrency(c); idempotencyKey.current = createIdempotencyKey(); }} info={cur} minWidth={160} />
            <Text style={styles.stockHint}>Cost price stays in {cur.main}, your main currency, so profit adds up in one currency.</Text>
          </View>
        )}
        <View style={styles.row}>
          <View style={styles.halfInput}>
            <Input label="Stock on hand" value={form.stock_quantity} onChangeText={(v) => update('stock_quantity', v.replace(/[^\d]/g, ''))} placeholder="0" keyboardType="number-pad" hint="How many you have right now" />
          </View>
          <View style={styles.halfInput}>
            <Input label="Low-stock alert at" value={form.reorder_threshold} onChangeText={(v) => update('reorder_threshold', v.replace(/[^\d]/g, ''))} placeholder="5" keyboardType="number-pad" hint="Warn me when stock falls to this" />
          </View>
        </View>
        <Text style={styles.stockHint}>Stock on hand is recorded in your books as opening stock at the cost price. Later deliveries go through Purchases.</Text>
        <Input label="Unit" value={form.unit} onChangeText={(v) => update('unit', v)} placeholder="piece, kg, liter..." />

        <View style={styles.buttonRow}>
          <Button label="Cancel" variant="outline" onPress={() => router.back()} />
          <Button label="Save Product" onPress={handleSave} loading={loading} style={{ flex: 1 }} />
        </View>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 720 } as any,
  header: { marginBottom: spacing.sm } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 } as any,
  errorBox: { backgroundColor: colors.dangerBg, borderRadius: 8, padding: spacing.md } as any,
  errorText: { color: colors.danger, fontSize: fontSizes.sm } as any,
  row: { flexDirection: 'row', gap: spacing.md } as any,
  halfInput: { flex: 1 } as any,
  buttonRow: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg } as any,
  stockHint: { fontSize: fontSizes.xs, color: colors.textSecondary, marginBottom: spacing.md } as any,
  noBiz: { padding: spacing.xl, color: colors.textSecondary } as any,
});
