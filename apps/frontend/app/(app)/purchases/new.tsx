import React, { useState, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { useContacts, useProducts } from '@/hooks/useBusinessData';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { LoadingState } from '@/components/ui/States';
import { moneyToCents, productApi, purchaseApi } from '@/lib/api';
import { MoneyInput, formatAmount, parseAmount } from '@/components/ui/MoneyInput';
import { CurrencySelect } from '@/components/ui/CurrencySelect';
import { useCurrencies } from '@/hooks/useCurrencies';
import { formatCurrency } from '@/lib/format';
import { createIdempotencyKey } from '@/lib/backend';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';
import { Search, Plus, X } from 'lucide-react-native';

type NewProduct = { name: string; unit: string; sellingPrice: string };
type Line = { productId: string; quantity: string; unitCost: string; query: string; newProduct: NewProduct | null };
const emptyLine = (): Line => ({ productId: '', quantity: '1', unitCost: '', query: '', newProduct: null });

export default function NewPurchaseScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const cur = useCurrencies();
  const [billCurrency, setBillCurrency] = useState<string | null>(null);
  const bill = (billCurrency ?? cur.main).toUpperCase();
  const billExp = cur.exponentOf(bill);
  const { data: suppliers, loading: suppliersLoading, error: supplierError } = useContacts('supplier');
  const { data: products, loading: productsLoading, error: productsError } = useProducts();
  const [supplierId, setSupplierId] = useState('');
  const [supplierSearch, setSupplierSearch] = useState('');
  const [paidAmount, setPaidAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'bank' | 'card' | 'mobile_money' | 'other'>('cash');
  const [notes, setNotes] = useState('');
  const [lineItems, setLineItems] = useState<Line[]>([emptyLine()]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittedRequest = useRef<{ fingerprint: string; key: string } | null>(null);

  const filteredSuppliers = suppliers.filter((s) => s.name.toLowerCase().includes(supplierSearch.toLowerCase()));

  const addLineItem = () => setLineItems((list) => [...list, emptyLine()]);
  const removeLineItem = (index: number) => setLineItems((list) => list.filter((_, i) => i !== index));
  const patchLine = (index: number, patch: Partial<Line>) =>
    setLineItems((list) => list.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const activeProducts = products.filter((p) => p.is_active);
  const matchesFor = (query: string) => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return activeProducts
      .filter((p) => p.name.toLowerCase().includes(q) || (p.sku ?? '').toLowerCase().includes(q) || (p.barcode ?? '').includes(q))
      .slice(0, 6);
  };

  const totalCents = lineItems.reduce((sum, item) => {
    const quantity = Number(item.quantity);
    if (!Number.isSafeInteger(quantity) || quantity <= 0) return sum;
    try {
      return sum + quantity * moneyToCents(item.unitCost, billExp);
    } catch {
      return sum;
    }
  }, 0);

  const handleCreate = async () => {
    if (!currentBusiness) return;
    const supplier = suppliers.find((s) => s.id === supplierId);
    if (!supplier) { setError('Select a supplier.'); return; }
    if (lineItems.some((item) => !item.productId && !item.newProduct)) { setError('Choose a product for every line, or add it as a new product.'); return; }
    for (const item of lineItems) {
      if (item.newProduct && !item.newProduct.name.trim()) { setError('Give every new product a name.'); return; }
      if (item.newProduct && !(parseAmount(item.newProduct.sellingPrice) > 0)) { setError(`Enter a selling price for ${item.newProduct.name.trim() || 'the new product'}.`); return; }
    }

    setSubmitting(true);
    setError(null);
    try {
      // New products are added to the catalogue first (no opening stock: the
      // purchase itself brings the stock in), then used like any other line.
      const ids: string[] = [];
      for (const item of lineItems) {
        if (item.productId) { ids.push(item.productId); continue; }
        const np = item.newProduct!;
        const costMain = cur.convert(parseAmount(item.unitCost) || 0, bill, cur.main);
        const created = await productApi.create(
          currentBusiness.id,
          { name: np.name.trim(), unit: np.unit.trim() || 'piece', cost_price: Number(costMain.toFixed(cur.exponentOf(cur.main))), selling_price: parseAmount(np.sellingPrice) },
          createIdempotencyKey(),
          cur.exponentOf(cur.main),
        );
        ids.push(created.id);
        const idx = lineItems.indexOf(item);
        patchLine(idx, { productId: created.id, newProduct: null, query: created.name });
      }
      const items = lineItems.map((item, idx) => {
        const quantity = Number(item.quantity);
        if (!Number.isSafeInteger(quantity) || quantity < 1) {
          throw new Error('Each product quantity must be a whole number greater than zero.');
        }
        return {
          product_id: ids[idx],
          quantity,
          unit_cost_cents: moneyToCents(item.unitCost, billExp),
        };
      });
      const amountPaidCents = paidAmount.trim()
        ? moneyToCents(paidAmount, billExp)
        : 0;
      if (amountPaidCents > totalCents) throw new Error('Amount paid cannot exceed the purchase total.');

      const request = {
        supplier_id: supplier.id,
        items,
        amount_paid_cents: amountPaidCents,
        payment_method: amountPaidCents > 0 ? paymentMethod : null,
        note: notes.trim() || null,
        currency: bill === cur.main ? null : bill,
      };
      const fingerprint = JSON.stringify(request);
      if (submittedRequest.current?.fingerprint !== fingerprint) {
        submittedRequest.current = { fingerprint, key: createIdempotencyKey() };
      }
      await purchaseApi.create(currentBusiness.id, request, submittedRequest.current.key);
      router.replace('/(app)/purchases');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create purchase');
      setSubmitting(false);
    }
  };

  if (suppliersLoading || productsLoading) return <LoadingState message="Loading..." />;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>New Purchase Order</Text>
        <Text style={styles.pageSubtitle}>Record a purchase from a supplier</Text>
      </View>

      {error && <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View>}
      {(supplierError || productsError) && (
        <View style={styles.errorBox}><Text style={styles.errorText}>{supplierError ?? productsError}</Text></View>
      )}

      <Card>
        <Text style={styles.sectionLabel}>Supplier</Text>
        <View style={styles.searchWrap}>
          <Search size={18} color={colors.textSecondary} />
          <TextInput style={styles.searchInput} placeholder="Search suppliers..." value={supplierSearch} onChangeText={setSupplierSearch} placeholderTextColor={colors.textSecondary} />
        </View>
        {filteredSuppliers.length === 0 ? (
          <Text style={styles.emptyText}>No suppliers found. Add a supplier first.</Text>
        ) : (
          <View style={styles.supplierChips}>
            {filteredSuppliers.map((s) => (
              <TouchableOpacity key={s.id} onPress={() => setSupplierId(s.id)} style={[styles.chip, supplierId === s.id && styles.chipSelected]}>
                <Text style={[styles.chipText, supplierId === s.id && styles.chipTextSelected]}>{s.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </Card>

      <Card>
        <View style={styles.lineHeader}>
          <Text style={styles.sectionLabel}>Line Items</Text>
          <CurrencySelect label="Supplier bill in" value={bill} onChange={setBillCurrency} info={cur} />
          <TouchableOpacity onPress={addLineItem}><Text style={styles.addLink}>+ Add Line</Text></TouchableOpacity>
        </View>
        {lineItems.map((item, i) => (
          <View key={i} style={styles.lineItem}>
            <View style={styles.lineItemTop}>
              <Text style={styles.lineItemNum}>{i + 1}</Text>
              {lineItems.length > 1 && (
                <TouchableOpacity onPress={() => removeLineItem(i)}><Text style={styles.removeLine}>Remove</Text></TouchableOpacity>
              )}
            </View>
            <Text style={styles.label}>Product</Text>
            {item.productId ? (
              <View style={styles.pickedRow}>
                <Text style={styles.pickedName} numberOfLines={2}>{products.find((p) => p.id === item.productId)?.name ?? item.query}</Text>
                <TouchableOpacity onPress={() => patchLine(i, { productId: '', query: '' })}><Text style={styles.addLink}>Change</Text></TouchableOpacity>
              </View>
            ) : item.newProduct ? (
              <View style={styles.newBox}>
                <View style={styles.pickedRow}>
                  <Text style={styles.newTitle}>New product</Text>
                  <TouchableOpacity onPress={() => patchLine(i, { newProduct: null })} accessibilityLabel="Cancel new product"><X size={18} color={colors.textSecondary} /></TouchableOpacity>
                </View>
                <Input label="Name *" value={item.newProduct.name} onChangeText={(v) => patchLine(i, { newProduct: { ...item.newProduct!, name: v } })} />
                <View style={styles.row}>
                  <View style={styles.half}><Input label="Unit" value={item.newProduct.unit} onChangeText={(v) => patchLine(i, { newProduct: { ...item.newProduct!, unit: v } })} placeholder="piece, kg, carton" /></View>
                  <View style={styles.half}><MoneyInput label="Selling price *" value={item.newProduct.sellingPrice} onChangeText={(v) => patchLine(i, { newProduct: { ...item.newProduct!, sellingPrice: v } })} decimals={cur.exponentOf(cur.main)} currency={cur.main} /></View>
                </View>
                <Text style={styles.receiptHint}>It is added to your products when you save this purchase, with the unit cost below as its cost price.</Text>
              </View>
            ) : (
              <>
                <View style={styles.searchWrap}>
                  <Search size={18} color={colors.textSecondary} />
                  <TextInput style={styles.searchInput} placeholder="Search your products, or type a new one" value={item.query} onChangeText={(v) => patchLine(i, { query: v })} placeholderTextColor={colors.textSecondary} />
                </View>
                {matchesFor(item.query).map((product) => (
                  <TouchableOpacity
                    key={product.id}
                    style={styles.matchRow}
                    onPress={() => patchLine(i, {
                      productId: product.id,
                      query: product.name,
                      unitCost: formatAmount(String(cur.convert(Number(product.cost_price), cur.main, bill)), billExp),
                    })}
                  >
                    <Text style={styles.matchName} numberOfLines={1}>{product.name}</Text>
                    <Text style={styles.matchMeta}>{Number(product.stock_quantity).toLocaleString()} {product.unit} in stock</Text>
                  </TouchableOpacity>
                ))}
                {item.query.trim() !== '' && !activeProducts.some((p) => p.name.toLowerCase() === item.query.trim().toLowerCase()) && (
                  <TouchableOpacity style={[styles.matchRow, styles.addNewRow]} onPress={() => patchLine(i, { newProduct: { name: item.query.trim(), unit: 'piece', sellingPrice: '' } })}>
                    <Plus size={16} color={colors.primary} />
                    <Text style={styles.addNewText} numberOfLines={1}>Add "{item.query.trim()}" as a new product</Text>
                  </TouchableOpacity>
                )}
              </>
            )}
            <View style={styles.row}>
              <View style={styles.half}><Input label="Quantity" value={item.quantity} onChangeText={(v) => patchLine(i, { quantity: v.replace(/[^\d]/g, '') })} keyboardType="number-pad" /></View>
              <View style={styles.half}><MoneyInput label="Unit cost" value={item.unitCost} onChangeText={(v) => patchLine(i, { unitCost: v })} decimals={billExp} currency={bill} /></View>
            </View>
          </View>
        ))}
      </Card>

      <Card>
        <Text style={styles.receiptHint}>Stock is added when this purchase is received. The server calculates the total and updates inventory and accounting together.</Text>
        <MoneyInput label="Amount paid now" value={paidAmount} onChangeText={setPaidAmount} decimals={billExp} currency={bill} hint="Leave empty to record the balance as payable" />
        <Text style={styles.label}>Payment Method (when paying now)</Text>
        <View style={styles.statusRow}>
          {(['cash', 'bank', 'card', 'mobile_money', 'other'] as const).map((method) => (
            <TouchableOpacity key={method} onPress={() => setPaymentMethod(method)} style={[styles.statusChip, paymentMethod === method && styles.statusChipSelected]}>
              <Text style={[styles.statusText, paymentMethod === method && styles.statusTextSelected]}>{method.replace('_', ' ')}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Input label="Notes" value={notes} onChangeText={setNotes} placeholder="Optional notes" multiline numberOfLines={2} />

        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total</Text>
          <Text style={styles.totalValue}>{formatCurrency(totalCents / 100, bill, billExp)}</Text>
        </View>
      </Card>

      <View style={styles.buttonRow}>
        <Button label="Cancel" variant="outline" onPress={() => router.back()} />
        <Button label="Create Purchase" onPress={handleCreate} loading={submitting} style={{ flex: 1 }} />
      </View>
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
  sectionLabel: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: spacing.sm } as any,
  searchWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: spacing.md, minHeight: 48, gap: spacing.sm, marginBottom: spacing.md } as any,
  searchInput: { flex: 1, fontSize: fontSizes.md, color: colors.text, outlineStyle: 'none' } as any,
  emptyText: { fontSize: fontSizes.sm, color: colors.textSecondary, paddingVertical: spacing.md } as any,
  supplierChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } as any,
  chip: { paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  chipSelected: { borderColor: colors.blue, backgroundColor: colors.mint } as any,
  chipText: { fontSize: fontSizes.sm, color: colors.text } as any,
  chipTextSelected: { color: colors.blue, fontWeight: fontWeights.semibold } as any,
  lineHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm, flexWrap: 'wrap', gap: spacing.sm } as any,
  addLink: { fontSize: fontSizes.sm, color: colors.blue, fontWeight: fontWeights.semibold } as any,
  lineItem: { paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border } as any,
  lineItemTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.xs } as any,
  lineItemNum: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.textSecondary } as any,
  removeLine: { fontSize: fontSizes.xs, color: colors.danger } as any,
  row: { flexDirection: 'row', gap: spacing.md } as any,
  half: { flex: 1 } as any,
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.medium, color: colors.text, marginBottom: spacing.xs, marginTop: spacing.sm } as any,
  statusRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap' } as any,
  statusChip: { flexGrow: 1, minWidth: 90, paddingVertical: spacing.sm, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center' } as any,
  statusChipSelected: { borderColor: colors.blue, backgroundColor: colors.mint } as any,
  statusText: { fontSize: fontSizes.sm, color: colors.textSecondary } as any,
  statusTextSelected: { color: colors.blue, fontWeight: fontWeights.semibold } as any,
  receiptHint: { fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20, marginBottom: spacing.md } as any,
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, marginTop: spacing.sm } as any,
  totalLabel: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.text } as any,
  totalValue: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.blue } as any,
  buttonRow: { flexDirection: 'row', gap: spacing.md } as any,
  pickedRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.md } as any,
  pickedName: { flex: 1, fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text } as any,
  matchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, paddingVertical: 10, paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.border, borderRadius: 8, marginBottom: 6, backgroundColor: colors.surface } as any,
  matchName: { flex: 1, fontSize: fontSizes.sm, color: colors.text, fontWeight: fontWeights.medium } as any,
  matchMeta: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  addNewRow: { justifyContent: 'flex-start', borderStyle: 'dashed', borderColor: colors.primary } as any,
  addNewText: { flex: 1, fontSize: fontSizes.sm, color: colors.primary, fontWeight: fontWeights.semibold } as any,
  newBox: { borderWidth: 1, borderColor: colors.primary, borderRadius: 10, padding: spacing.md, gap: spacing.xs, backgroundColor: colors.mint } as any,
  newTitle: { fontSize: fontSizes.sm, fontWeight: fontWeights.bold, color: colors.primaryDark } as any,
});
