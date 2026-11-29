import { formatCurrency } from '@/lib/format';
import React, { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, PackagePlus, X } from 'lucide-react-native';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { formatAmount, MoneyInput, parseAmount } from '@/components/ui/MoneyInput';
import { backendRequest, createIdempotencyKey } from '@/lib/backend';
import { moneyToCents, productApi } from '@/lib/api';
import type { Product } from '@/types';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

interface BusinessLike { id: string; currency: string; currency_exponent: number }

/**
 * Unknown barcode at the till: name it, price it, keep selling.
 * Creates the product with the scanned barcode and the stock on hand.
 */
export function QuickAddProductModal({
  visible, barcode, business, onClose, onCreated,
}: {
  visible: boolean;
  barcode: string;
  business: BusinessLike;
  onClose: () => void;
  onCreated: (product: Product) => void;
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [cost, setCost] = useState('');
  const [stock, setStock] = useState('1');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(createIdempotencyKey());
  const currency = business.currency.toUpperCase();

  const reset = () => { setName(''); setPrice(''); setCost(''); setStock('1'); setError(null); key.current = createIdempotencyKey(); };

  const save = async () => {
    if (!name.trim()) { setError('Enter the product name.'); return; }
    if (!(parseAmount(price) > 0)) { setError('Enter the selling price.'); return; }
    if (!/^\d+$/.test(stock.trim()) || Number(stock) < 1) { setError('Enter how many you have now, including the one being sold (at least 1).'); return; }
    setSaving(true);
    setError(null);
    try {
      const product = await productApi.create(business.id, {
        name: name.trim(),
        barcode,
        selling_price: parseAmount(price),
        cost_price: parseAmount(cost || '0') || 0,
        stock_quantity: Number(stock),
        reorder_threshold: 5,
        unit: 'piece',
      }, key.current, business.currency_exponent);
      reset();
      onCreated(product);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the product.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
      <View style={styles.sheet} accessibilityViewIsModal>
        <View style={styles.head}>
          <PackagePlus size={20} color={colors.primary} />
          <Text style={styles.title}>New product</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X size={20} color={colors.textSecondary} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={{ gap: 4 }}>
          <Text style={styles.text}>Barcode <Text style={styles.code}>{barcode}</Text> isn’t in your products yet. Add it now and it goes straight into this sale.</Text>
          <Input label="Product name *" value={name} onChangeText={setName} placeholder="e.g. Sunbright Sunflower oil 1L" autoFocus autoCapitalize="words" />
          <MoneyInput label="Selling price *" value={price} onChangeText={setPrice} decimals={business.currency_exponent} currency={currency} />
          <MoneyInput label="Cost price" value={cost} onChangeText={setCost} decimals={business.currency_exponent} currency={currency} hint="What you pay your supplier (needed for profit)" />
          <Input label="How many do you have now? *" value={stock} onChangeText={(v) => setStock(v.replace(/[^\d]/g, ''))} keyboardType="number-pad" hint="Include the one being sold" />
          {error && <View style={styles.error}><AlertTriangle size={14} color={colors.danger} /><Text style={styles.errorText}>{error}</Text></View>}
          <View style={styles.actions}>
            <Button label="Add and sell" onPress={save} loading={saving} disabled={saving} />
            <Button label="Cancel" variant="outline" onPress={() => { reset(); onClose(); }} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const PAYMENT = [
  { key: 'cash', label: 'Paid now in cash' },
  { key: 'mobile_money', label: 'Paid now by mobile money' },
  { key: 'bank', label: 'Paid now by bank transfer' },
  { key: 'card', label: 'Paid now by card' },
  { key: 'credit', label: 'Not paid yet (owed to supplier)' },
];

/**
 * A product that already exists was scanned: receive more of it (a delivery).
 * Recorded as a purchase so stock, cost and the books all stay right.
 */
export function AddStockPanel({
  product, business, suppliers, onDone, onCancel,
}: {
  product: Product;
  business: BusinessLike;
  suppliers: { id: string; name: string }[];
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState(product.cost_price ? formatAmount(String(product.cost_price), business.currency_exponent) : '');
  const [payment, setPayment] = useState('cash');
  const [supplierId, setSupplierId] = useState('none');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(createIdempotencyKey());
  const currency = business.currency.toUpperCase();

  const save = async () => {
    const quantity = Number(qty);
    if (!/^\d+$/.test(qty.trim()) || quantity < 1) { setError('Enter how many units arrived.'); return; }
    let unitCost: number;
    try { unitCost = moneyToCents(cost || '0', business.currency_exponent); } catch (e) { setError(e instanceof Error ? e.message : 'Check the cost.'); return; }
    const onCredit = payment === 'credit';
    if (onCredit && supplierId === 'none') { setError('Choose the supplier you owe, or pick a way it was paid.'); return; }
    setSaving(true);
    setError(null);
    try {
      const total = unitCost * quantity;
      await backendRequest('/purchases', {
        method: 'POST',
        organizationId: business.id,
        idempotencyKey: key.current,
        body: {
          supplier_id: supplierId === 'none' ? null : supplierId,
          items: [{ product_id: product.id, quantity, unit_cost_cents: unitCost }],
          amount_paid_cents: onCredit ? 0 : total,
          payment_method: onCredit || total === 0 ? null : payment,
        },
      });
      key.current = createIdempotencyKey();
      onDone(`Added ${quantity.toLocaleString()} × ${product.name}. Stock is now ${(Number(product.stock_quantity ?? 0) + quantity).toLocaleString()}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the stock.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.panel}>
      <Text style={styles.panelTitle}>{product.name}</Text>
      <Text style={styles.text}>
        Already in your products · {Number(product.stock_quantity ?? 0).toLocaleString()} in stock · sells for {formatCurrency(Number(product.selling_price), currency, business.currency_exponent)}
      </Text>
      <Text style={[styles.text, { color: colors.text, fontWeight: fontWeights.semibold, marginTop: spacing.sm }]}>Receive a delivery</Text>
      <Input label="Units received *" value={qty} onChangeText={(v) => setQty(v.replace(/[^\d]/g, ''))} keyboardType="number-pad" autoFocus />
      <MoneyInput label="Cost per unit" value={cost} onChangeText={setCost} decimals={business.currency_exponent} currency={currency} />
      <FilterSelect label="Payment" value={payment} options={PAYMENT} onChange={setPayment} minWidth={0} />
      <View style={{ height: spacing.sm }} />
      <FilterSelect label="Supplier" value={supplierId} options={[{ key: 'none', label: 'No supplier' }, ...suppliers.map((s) => ({ key: s.id, label: s.name }))]} onChange={setSupplierId} minWidth={0} />
      {error && <View style={[styles.error, { marginTop: spacing.sm }]}><AlertTriangle size={14} color={colors.danger} /><Text style={styles.errorText}>{error}</Text></View>}
      <View style={[styles.actions, { marginTop: spacing.md }]}>
        <Button label="Add stock" onPress={save} loading={saving} disabled={saving} />
        <Button label="Scan another" variant="outline" onPress={onCancel} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(12,17,13,0.45)' } as any,
  sheet: { position: 'absolute', alignSelf: 'center', top: '8%', width: '92%', maxWidth: 480, maxHeight: '84%', backgroundColor: colors.surface, borderRadius: 12, padding: spacing.lg } as any,
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm } as any,
  title: { flex: 1, fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.text } as any,
  text: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20, marginBottom: spacing.sm } as any,
  code: { fontWeight: fontWeights.semibold, color: colors.text } as any,
  actions: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' } as any,
  error: { flexDirection: 'row', gap: 6, alignItems: 'center', backgroundColor: colors.dangerBg, padding: spacing.sm, borderRadius: 6 } as any,
  errorText: { flex: 1, fontSize: fontSizes.sm, color: colors.danger } as any,
  panel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: spacing.lg, gap: 4 } as any,
  panelTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.text } as any,
});
