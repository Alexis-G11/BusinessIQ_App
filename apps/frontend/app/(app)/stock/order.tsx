/** Order from a supplier: what, how many, when it arrives and how you pay. The goods wait as Pending until they come. */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Platform } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Search, X } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useContacts } from '@/hooks/useBusinessData';
import { useLayout } from '@/hooks/useLayout';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { SearchPicker } from '@/components/ui/SearchPicker';
import { Pill } from '@/components/stock/StockUi';
import { moneyToCents } from '@/lib/api';
import { backendRequest, createIdempotencyKey } from '@/lib/backend';
import { formatCurrency } from '@/lib/format';
import { addDays, orderDraft, whenText, setOrderDraft, stockApi, type KnownProduct } from '@/lib/stock';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Line = { product_id: string; quantity: string; cost: string };
const SHOW = 100;
const WHEN: [string, number | 'now'][] = [['It has already arrived', 'now'], ['Today', 0], ['Tomorrow', 1], ['In 3 days', 3], ['In a week', 7], ['In 2 weeks', 14]];
const PAY: [string, string | null][] = [['Cash', 'cash'], ['Mobile money', 'mobile_money'], ['Bank', 'bank'], ['Card', 'card'], ['On credit (pay later)', null]];

export default function NewOrderScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ from?: string }>();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const { data: suppliers } = useContacts('supplier');
  const exponent = currentBusiness?.currency_exponent ?? 2;
  const currency = (currentBusiness?.currency ?? '').toUpperCase();
  const org = currentBusiness?.id ?? '';
  // Products the form knows about: from Running low, from searching, and from a typed list.
  const [byId, setById] = useState<Map<string, KnownProduct>>(() => new Map(
    (params.from === 'low' ? orderDraft : []).filter((l) => l.product).map((l) => [l.product_id, l.product!])));
  const remember = (ps: KnownProduct[]) => setById((m) => { const n = new Map(m); ps.forEach((p) => n.set(p.id, p)); return n; });
  const [find, setFind] = useState('');
  const [found, setFound] = useState<KnownProduct[]>([]);
  useEffect(() => {
    if (!org || find.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => { stockApi.searchProducts(org, find.trim()).then(setFound).catch(() => setFound([])); }, 250);
    return () => clearTimeout(t);
  }, [find, org]);

  const [lines, setLines] = useState<Line[]>(() => {
    const d = params.from === 'low' ? orderDraft : [];
    return d.map((l) => ({ product_id: l.product_id, quantity: String(l.quantity), cost: '' }));
  });
  const [supplier, setSupplier] = useState<string | null>(() => {
    const ids = new Set((params.from === 'low' ? orderDraft : []).map((l) => l.supplier_id).filter(Boolean));
    return ids.size === 1 ? ([...ids][0] as string) : null;
  });
  const [when, setWhen] = useState<number | 'now'>(1);
  const [pay, setPay] = useState<string | null | undefined>(undefined);
  const [note, setNote] = useState('');
  const [typed, setTyped] = useState('');
  const [typedMsg, setTypedMsg] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(createIdempotencyKey());

  const costOf = (l: Line, p?: KnownProduct) => (l.cost !== '' ? l.cost : p ? String(p.cost_cents / 100) : '');
  const total = lines.reduce((sum, l) => {
    const p = byId.get(l.product_id);
    const q = parseInt(l.quantity, 10) || 0;
    const c = parseFloat(costOf(l, p).replace(/,/g, '')) || 0;
    return sum + q * c;
  }, 0);
  const valid = lines.filter((l) => (parseInt(l.quantity, 10) || 0) > 0);

  const add = (p: KnownProduct) => {
    remember([p]);
    setLines((ls) => ls.some((l) => l.product_id === p.id) ? ls : [...ls, { product_id: p.id, quantity: '1', cost: '' }]);
    setFind(''); setFound([]);
  };
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  /** "Rice 25kg, 10, 32000": name, barcode or SKU, then how many, then the buying price if you know it. */
  const readTyped = async (text?: string) => {
    const parsed = (text ?? typed).split(/\r?\n/).map((raw) => raw.replace(/(\d),(?=\d{3}(?!\d))/g, '$1').trim())
      .filter((l) => l && !l.startsWith('#')).map((l) => l.split(/[,;\t]/).map((x) => x.trim()));
    if (!parsed.length || !org) return;
    setTypedMsg('Looking them up…');
    try {
      const { results } = await stockApi.match(org, parsed.map((p) => p[0]));
      const ok: Line[] = [];
      const missing: string[] = [];
      const several: string[] = [];
      results.forEach((r, i) => {
        if (!r.product) { (r.several ? several : missing).push(r.typed); return; }
        ok.push({ product_id: r.product.id, quantity: String(parseInt(parsed[i][1] ?? '1', 10) || 1), cost: parsed[i][2] ?? '' });
      });
      remember(results.flatMap((r) => (r.product ? [r.product] : [])));
      setLines((ls) => { const m = new Map(ls.map((l) => [l.product_id, l])); ok.forEach((l) => m.set(l.product_id, l)); return [...m.values()]; });
      const list = (xs: string[]) => `${xs.slice(0, 5).join(', ')}${xs.length > 5 ? ` and ${xs.length - 5} more` : ''}`;
      setTypedMsg([`${ok.length.toLocaleString()} added.`,
        several.length ? `More than one product matches ${list(several)}: type the full name or barcode.` : '',
        missing.length ? `${missing.length.toLocaleString()} new product${missing.length === 1 ? '' : 's'}: add ${missing.length === 1 ? 'it' : 'them'} below.` : '',
      ].filter(Boolean).join(' '));
      setNewOnes(parsed.filter((p) => missing.includes(p[0])).map((p) => ({ name: p[0], qty: p[1] ?? '1', cost: p[2] ?? '', price: '' })));
      setTyped(several.length ? parsed.filter((p) => several.includes(p[0])).map((p) => p.join(', ')).join('\n') : '');
    } catch (e) { setTypedMsg(e instanceof Error ? e.message : 'Could not read the list.'); }
  };

  // Products on the list that BusinessIQ doesn't know yet: create them here, so they are not lost or duplicated.
  const [newOnes, setNewOnes] = useState<{ name: string; qty: string; cost: string; price: string }[]>([]);
  const [busyNew, setBusyNew] = useState(false);
  const createNew = async () => {
    if (!org) return;
    const ready = newOnes.filter((n) => parseFloat(n.price.replace(/,/g, '')) > 0);
    if (!ready.length) { setTypedMsg('Enter the selling price for each new product.'); return; }
    setBusyNew(true);
    try {
      const made: KnownProduct[] = [];
      for (const n of ready) {
        const cents = (v: string) => Math.round((parseFloat(v.replace(/,/g, '')) || 0) * 100);
        const r = await backendRequest<{ id: string; name: string; unit: string | null }>('/products', {
          method: 'POST', organizationId: org, idempotencyKey: createIdempotencyKey(),
          body: { name: n.name, cost_price_cents: cents(n.cost), selling_price_cents: cents(n.price), initial_stock: 0 } });
        made.push({ id: r.id, name: r.name, unit: r.unit, on_hand: 0, cost_cents: cents(n.cost) });
        setLines((ls) => [...ls, { product_id: r.id, quantity: String(parseInt(n.qty, 10) || 1), cost: n.cost }]);
      }
      remember(made);
      setNewOnes((xs) => xs.filter((x) => !ready.includes(x)));
      setTypedMsg(`${made.length} new product${made.length === 1 ? '' : 's'} added to your products and to this order.`);
    } catch (e) { setTypedMsg(e instanceof Error ? e.message : 'Could not add the new products.'); }
    finally { setBusyNew(false); }
  };
  const addAllLow = async () => {
    if (!org) return;
    setTypedMsg('Finding everything running low…');
    try {
      const low = await stockApi.low(org, true);
      const want = low.items.filter((r) => r.buy > 0 && r.status !== 'soon');
      remember(want.map((r) => ({ id: r.product_id, name: r.name, unit: r.unit, on_hand: r.stock, cost_cents: Math.round((r.cost_price ?? 0) * 100) })));
      setLines((ls) => { const m = new Map(ls.map((l) => [l.product_id, l])); want.forEach((r) => { if (!m.has(r.product_id)) m.set(r.product_id, { product_id: r.product_id, quantity: String(r.buy), cost: '' }); }); return [...m.values()]; });
      setTypedMsg(want.length ? `${want.length.toLocaleString()} products running low added, with the suggested amounts. Change any number you like.` : 'Nothing is running low right now.');
    } catch (e) { setTypedMsg(e instanceof Error ? e.message : 'Could not load what is running low.'); }
  };
  const uploadFile = () => {
    if (Platform.OS !== 'web' || !org) return;
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.xlsx,.xls,.csv,.txt,.docx,.pdf';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      setTypedMsg(`Reading ${f.name}…`);
      try {
        const form = new FormData(); form.append('file', f, f.name);
        const r = await backendRequest<{ lines: string[]; count: number }>('/stock/order-file', { method: 'POST', organizationId: org, body: form });
        await readTyped(r.lines.join('\n'));
      } catch (e) { setTypedMsg(e instanceof Error ? e.message : 'Could not read the file.'); }
    };
    input.click();
  };

  const save = async () => {
    if (!currentBusiness) return;
    setError(null);
    if (!valid.length) { setError('Add at least one product with a quantity.'); return; }
    if (pay === undefined) { setError('Choose how you will pay.'); return; }
    if (pay === null && !supplier) { setError('To buy on credit, choose the supplier.'); return; }
    setSaving(true);
    try {
      const org = currentBusiness.id;
      const order = await stockApi.createOrder(org, {
        supplier_id: supplier, pay_method: pay, note: note.trim() || null,
        expected_date: addDays(when === 'now' ? 0 : when),
        items: valid.map((l) => {
          const p = byId.get(l.product_id);
          const c = costOf(l, p);
          return { product_id: l.product_id, quantity: parseInt(l.quantity, 10), unit_cost_cents: c === '' ? null : moneyToCents(c, exponent) };
        }),
      }, key.current);
      if (when === 'now') {
        const all = await stockApi.pending(org, { order_id: order.id, limit: 1 }, true);
        const r = await stockApi.receive(org, all.item_ids.map((id) => ({ item_id: id })), `${key.current}-in`);
        if (r.problems.length) throw new Error(r.problems[0]);
      }
      setOrderDraft([]);
      router.replace((when === 'now' ? '/(app)/stock?tab=all' : '/(app)/stock?tab=buy') as never);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the order.');
    } finally {
      setSaving(false);
    }
  };

  const supplierItems = (suppliers ?? []).map((s) => ({ key: s.id, label: s.name, detail: s.phone ?? undefined }));
  const shown = showAll ? lines : lines.slice(0, SHOW);

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <Text style={styles.title}>Order from a supplier</Text>
      <Text style={styles.sub}>The goods wait as "Pending" until they arrive. They are not in your stock until you tick them.</Text>

      <Card padding="lg" style={styles.section}>
        <Text style={styles.h}>Supplier</Text>
        <SearchPicker value={supplier} items={supplierItems} onChange={setSupplier} placeholder="Choose a supplier (optional)" searchPlaceholder="Find a supplier" />
        {supplier ? <Pressable onPress={() => setSupplier(null)}><Text style={styles.link}>No supplier (bought at the market)</Text></Pressable> : null}
      </Card>

      <Card padding="lg" style={styles.section}>
        <Text style={styles.h}>When will it arrive?</Text>
        <View style={styles.pills}>
          {WHEN.map(([label, v]) => <Pill key={label} label={label} active={when === v} onPress={() => setWhen(v)} />)}
        </View>
        <Text style={styles.small}>{when === 'now' ? 'It goes straight into your stock when you save.' : `Expected ${whenText(addDays(when as number))}. You'll see it in Buy more, and get a reminder that day.`}</Text>
      </Card>

      <Card padding="lg" style={styles.section}>
        <Text style={styles.h}>How will you pay?</Text>
        <View style={styles.pills}>
          {PAY.map(([label, v]) => <Pill key={label} label={label} active={pay === v} onPress={() => setPay(v)} />)}
        </View>
        <Text style={styles.small}>{pay === null ? 'What you owe is added to Payables when the goods arrive.' : pay ? 'The money is counted as paid when the goods arrive.' : 'Choose one.'}</Text>
      </Card>

      <Card padding="lg" style={styles.section}>
        <Text style={styles.h}>{`What are you buying?${lines.length ? ` (${lines.length.toLocaleString()})` : ''}`}</Text>
        <View style={styles.find}>
          <Search size={17} color={colors.textSecondary} />
          <TextInput value={find} onChangeText={setFind} placeholder="Add a product: type its name or scan a barcode" placeholderTextColor={colors.textSecondary}
            style={styles.findInput} accessibilityLabel="Add a product" />
        </View>
        {found.length ? (
          <View style={styles.results}>
            {found.map((p) => (
              <Pressable key={p.id} onPress={() => add(p)} style={({ pressed }) => [styles.result, pressed && { backgroundColor: colors.surfaceAlt }]} accessibilityRole="button">
                <Text style={styles.name}>{p.name}</Text>
                <Text style={styles.small}>{`${p.on_hand.toLocaleString()} ${p.unit || ''} in stock`}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {shown.map((l, i) => {
          const p = byId.get(l.product_id);
          return (
            <View key={l.product_id} style={styles.line}>
              <View style={{ flex: 1, minWidth: 150 }}>
                <Text style={styles.name}>{p?.name ?? 'Product'}</Text>
                {p ? <Text style={styles.small}>{`${p.on_hand.toLocaleString()} ${p.unit || ''} in stock`}</Text> : null}
              </View>
              <View style={styles.field}>
                <Text style={styles.fieldLabel}>How many</Text>
                <TextInput value={l.quantity} onChangeText={(v) => set(i, { quantity: v.replace(/[^0-9]/g, '') })} keyboardType="number-pad" style={styles.input} accessibilityLabel={`How many ${p?.name ?? ''}`} />
              </View>
              <View style={styles.field}>
                <Text style={styles.fieldLabel}>Buying price each</Text>
                <TextInput value={costOf(l, p)} onChangeText={(v) => set(i, { cost: v })} keyboardType="decimal-pad" style={styles.input} accessibilityLabel={`Buying price of ${p?.name ?? ''}`} />
              </View>
              <Pressable onPress={() => setLines((ls) => ls.filter((x) => x.product_id !== l.product_id))} hitSlop={8} accessibilityLabel={`Remove ${p?.name ?? 'line'}`}>
                <X size={18} color={colors.textSecondary} />
              </Pressable>
            </View>
          );
        })}
        {lines.length > SHOW && !showAll ? <Button label={`Show all ${lines.length.toLocaleString()}`} variant="outline" onPress={() => setShowAll(true)} /> : null}

        <View style={styles.pills}>
          <Button label="Add everything running low" variant="outline" size="sm" onPress={() => { void addAllLow(); }} />
          <Button label="Upload a list (Excel, CSV, Word, PDF)" variant="outline" size="sm" onPress={uploadFile} />
        </View>
        <View style={styles.typed}>
          <Text style={styles.fieldLabel}>Or type a list: one product per line, with how many and the buying price</Text>
          <TextInput value={typed} onChangeText={setTyped} multiline placeholder={'Rice 25kg, 10, 32000\nCooking oil 5L, 12'}
            placeholderTextColor="#A8B0BC" style={styles.box} textAlignVertical="top" accessibilityLabel="Type a list of products" />
          <View style={styles.pills}>
            <Button label="Add these" variant="outline" size="sm" disabled={!typed.trim()} onPress={() => { void readTyped(); }} />
            {typedMsg ? <Text style={[styles.small, { flex: 1 }]}>{typedMsg}</Text> : null}
          </View>
        </View>
        {newOnes.length ? (
          <View style={styles.typed}>
            <Text style={styles.fieldLabel}>New products (not in BusinessIQ yet): enter the price you will sell each one for</Text>
            {newOnes.slice(0, 100).map((n, i) => (
              <View key={n.name + i} style={styles.pills}>
                <Text style={[styles.small, { flex: 1, minWidth: 140, color: colors.text }]}>{`${n.name} · ${n.qty} at ${n.cost || '?'}`}</Text>
                <TextInput value={n.price} onChangeText={(v) => setNewOnes((xs) => xs.map((x, j) => (j === i ? { ...x, price: v } : x)))}
                  placeholder="Selling price" keyboardType="decimal-pad" placeholderTextColor={colors.textSecondary}
                  style={[styles.input, { width: 140 }]} accessibilityLabel={`Selling price of ${n.name}`} />
                <Pressable onPress={() => setNewOnes((xs) => xs.filter((_, j) => j !== i))} accessibilityLabel={`Leave out ${n.name}`}>
                  <X size={16} color={colors.textSecondary} />
                </Pressable>
              </View>
            ))}
            <Button label={`Add ${newOnes.length === 1 ? 'this product' : 'these products'} and order ${newOnes.length === 1 ? 'it' : 'them'}`}
              size="sm" loading={busyNew} onPress={() => { void createNew(); }} />
          </View>
        ) : null}
      </Card>

      <Card padding="lg" style={styles.section}>
        <Text style={styles.fieldLabel}>Note (optional)</Text>
        <TextInput value={note} onChangeText={setNote} placeholder="e.g. invoice number from the supplier" placeholderTextColor={colors.textSecondary} style={styles.input} />
      </Card>

      <View style={styles.footer}>
        <Text style={styles.total}>{`Total: ${formatCurrency(total, currency, exponent)}`}</Text>
        {error ? <Text style={styles.err}>{error}</Text> : null}
        <View style={styles.pills}>
          <Button label={when === 'now' ? 'Save, it is in my stock' : 'Save order'} size="lg" loading={saving} onPress={save} />
          <Button label="Cancel" variant="outline" onPress={() => router.back()} disabled={saving} />
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 820, width: '100%', alignSelf: 'center', paddingBottom: 80 } as object,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text },
  section: { gap: spacing.sm },
  h: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  link: { color: colors.primary, fontSize: 13, textDecorationLine: 'underline' },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: spacing.md, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  field: { width: 130, gap: 3 },
  fieldLabel: { fontSize: 12.5, color: colors.textSecondary },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  typed: { marginTop: spacing.md, gap: 6 },
  find: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, backgroundColor: colors.surface },
  findInput: { flex: 1, paddingVertical: 11, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
  results: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, overflow: 'hidden' },
  result: { paddingHorizontal: 12, paddingVertical: 9, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  box: { minHeight: 110, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: spacing.md, fontSize: 15, lineHeight: 22, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  footer: { gap: spacing.sm, backgroundColor: colors.surface, borderRadius: 12, padding: spacing.lg, borderWidth: 1, borderColor: colors.border, position: 'sticky', bottom: 10 } as object,
  total: { fontSize: fontSizes.lg, fontWeight: fontWeights.bold, color: colors.text },
  err: { color: colors.danger, fontSize: fontSizes.sm },
});
