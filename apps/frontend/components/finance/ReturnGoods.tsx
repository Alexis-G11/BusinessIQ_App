/** A customer brings goods back: choose what, how many, and how they are paid back. */
import React, { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { X } from 'lucide-react-native';
import { backendRequest, createIdempotencyKey } from '@/lib/backend';
import { moneyApi } from '@/lib/finance';
import { Button } from '@/components/ui/Button';
import { colors, fontWeights, spacing } from '@/theme';

interface Item { product_id: string; product_name: string; quantity: number; unit_price_cents: number }
const WAYS: [string, string][] = [['cash', 'Cash back'], ['mobile_money', 'Mobile money back'], ['bank', 'Bank'], ['card', 'Card'], ['credit', 'Take it off what they owe']];

export function ReturnGoods({ org, saleId, owed, money, onClose, onDone }: {
  org: string; saleId: string; owed: number; money: (c: number) => string; onClose: () => void; onDone: (ref: string) => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [refund, setRefund] = useState(owed > 0 ? 'credit' : 'cash');
  const [restock, setRestock] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(createIdempotencyKey());
  useEffect(() => {
    backendRequest<{ items: Item[] }>(`/sales/${saleId}`, { organizationId: org, fresh: true }).then((s) => setItems(s.items)).catch(() => undefined);
  }, [org, saleId]);
  const lines = items.map((i) => ({ product_id: i.product_id, quantity: parseInt(qty[i.product_id] ?? '0', 10) || 0 })).filter((l) => l.quantity > 0);
  const value = lines.reduce((s, l) => s + l.quantity * (items.find((i) => i.product_id === l.product_id)?.unit_price_cents ?? 0), 0);
  const save = async () => {
    if (!lines.length) { setError('Enter how many of each item came back.'); return; }
    setBusy(true); setError(null);
    try {
      const r = await moneyApi.returnGoods(org, saleId, { items: lines, refund, restock }, key.current);
      onDone(r.reference);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the return.'); }
    finally { setBusy(false); }
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.row}>
            <Text style={[styles.title, { flex: 1 }]}>Goods returned</Text>
            <Pressable onPress={onClose} accessibilityLabel="Close"><X size={20} color={colors.text} /></Pressable>
          </View>
          <Text style={styles.small}>How many of each item came back?</Text>
          {items.map((i) => (
            <View key={i.product_id} style={styles.row}>
              <Text style={[styles.cell, { flex: 1 }]}>{i.product_name}</Text>
              <Text style={styles.small}>{`sold ${i.quantity}`}</Text>
              <TextInput value={qty[i.product_id] ?? ''} onChangeText={(v) => setQty((q) => ({ ...q, [i.product_id]: v.replace(/[^0-9]/g, '') }))}
                keyboardType="number-pad" placeholder="0" placeholderTextColor={colors.textSecondary} style={styles.input} accessibilityLabel={`Returned ${i.product_name}`} />
            </View>
          ))}
          <Text style={styles.label}>How is the customer paid back?</Text>
          <View style={styles.pills}>
            {WAYS.filter(([w]) => w !== 'credit' || owed > 0).map(([w, l]) => (
              <Pressable key={w} onPress={() => setRefund(w)} style={[styles.pill, refund === w && styles.pillOn]}>
                <Text style={[styles.pillText, refund === w && { color: '#fff' }]}>{l}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable onPress={() => setRestock((v) => !v)} style={styles.row} accessibilityRole="checkbox" accessibilityState={{ checked: restock }}>
            <View style={[styles.box, restock && styles.boxOn]}>{restock ? <Text style={{ color: '#fff', fontSize: 12 }}>✓</Text> : null}</View>
            <Text style={styles.cell}>Put the goods back in stock (they can be sold again)</Text>
          </Pressable>
          {value ? <Text style={styles.cell}>{`About ${money(value)} back, less any discount given on the sale.`}</Text> : null}
          {error ? <Text style={{ color: colors.danger }}>{error}</Text> : null}
          <Button label="Save return" onPress={save} loading={busy} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(16,24,40,.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  sheet: { backgroundColor: colors.surface, borderRadius: 14, padding: spacing.lg, width: '100%', maxWidth: 520, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { fontSize: 17, fontWeight: fontWeights.semibold, color: colors.text },
  small: { fontSize: 12.5, color: colors.textSecondary },
  cell: { fontSize: 14, color: colors.text },
  label: { fontSize: 13.5, fontWeight: fontWeights.medium, color: colors.text },
  input: { width: 70, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, fontSize: 15, textAlign: 'right', color: colors.text, outlineStyle: 'none' } as object,
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: colors.border },
  pillOn: { backgroundColor: colors.text, borderColor: colors.text },
  pillText: { fontSize: 13.5, color: colors.text },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 2, borderColor: colors.borderDark, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
});
