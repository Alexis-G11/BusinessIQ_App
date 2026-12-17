import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { MoneyInput, parseAmount } from '@/components/ui/MoneyInput';
import { CurrencySelect } from '@/components/ui/CurrencySelect';
import { useCurrencies } from '@/hooks/useCurrencies';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';
import { expenseApi } from '@/lib/api';
import { createIdempotencyKey } from '@/lib/backend';
import { useContacts } from '@/hooks/useBusinessData';
import { SearchPicker } from '@/components/ui/SearchPicker';
import { DateField } from '@/components/finance/RangeBar';
import { isoDay } from '@/lib/finance';

const CATEGORIES = [
  { value: 'rent', label: 'Rent' },
  { value: 'utilities', label: 'Utilities' },
  { value: 'salaries', label: 'Salaries' },
  { value: 'supplies', label: 'Supplies' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'transport', label: 'Transport' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'professional_fees', label: 'Professional Fees' },
  { value: 'insurance', label: 'Insurance' },
  { value: 'taxes', label: 'Taxes' },
  { value: 'other', label: 'Other' },
];

const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'mobile_money', label: 'Mobile Money' },
  { value: 'other', label: 'Other' },
];

export default function NewExpenseScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const cur = useCurrencies();
  const [payCurrency, setPayCurrency] = useState<string | null>(null);
  const payIn = (payCurrency ?? cur.main).toUpperCase();
  const idempotencyKey = useRef(createIdempotencyKey());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: suppliers } = useContacts('supplier');
  const [unpaid, setUnpaid] = useState(false);
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [dueDays, setDueDays] = useState<number | null>(30);
  const [form, setForm] = useState({
    description: '',
    amount: '',
    category: 'other',
    payment_method: 'cash',
    expense_date: new Date().toISOString().split('T')[0],
    notes: '',
  });

  const update = (key: string, value: string) => {
    idempotencyKey.current = createIdempotencyKey();
    setForm((f) => ({ ...f, [key]: value }));
  };

  const handleSave = async () => {
    if (!currentBusiness) return;
    if (!form.description.trim()) {
      setError('Description is required.');
      return;
    }
    if (!form.amount || !(parseAmount(form.amount) > 0)) {
      setError('Amount must be greater than 0.');
      return;
    }

    if (unpaid && !supplierId) {
      setError('Choose who you owe this to, so it shows in Payables.');
      return;
    }
    setLoading(true);
    setError(null);

    try {
      await expenseApi.create(currentBusiness.id, {
        description: form.description.trim(),
        amount: form.amount,
        category: form.category as any,
        payment_method: form.payment_method as any,
        expense_date: form.expense_date,
        notes: form.notes.trim() || null,
        currency: payIn === cur.main ? null : payIn,
        unpaid,
        supplier_id: supplierId,
        due_date: unpaid && dueDays !== null ? isoDay(new Date(new Date(`${form.expense_date}T00:00:00`).getTime() + dueDays * 86400000)) : null,
      }, idempotencyKey.current, cur.exponentOf(payIn));
      router.replace('/(app)/expenses');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create expense');
      setLoading(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>Add Expense</Text>
        <Text style={styles.pageSubtitle}>Record a new business expense</Text>
      </View>

      {error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      <Card>
        <Input label="Description *" value={form.description} onChangeText={(v) => update('description', v)} placeholder="e.g. Office rent for October" />
        <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <View style={{ flex: 1, minWidth: 180 }}>
            <MoneyInput label="Amount *" value={form.amount} onChangeText={(v) => update('amount', v)} decimals={cur.exponentOf(payIn)} currency={payIn}
              hint={payIn !== cur.main && Number(form.amount.replace(/,/g, '')) > 0 ? `≈ ${cur.convert(Number(form.amount.replace(/,/g, '')), payIn, cur.main).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${cur.main} in your books` : undefined} />
          </View>
          <CurrencySelect label="Paid in" value={payIn} onChange={setPayCurrency} info={cur} />
        </View>

        <Text style={styles.label}>Category</Text>
        <View style={styles.chipRow}>
          {CATEGORIES.map((cat) => (
            <TouchableOpacity
              key={cat.value}
              onPress={() => update('category', cat.value)}
              style={[styles.chip, form.category === cat.value && styles.chipSelected]}
            >
              <Text style={[styles.chipLabel, form.category === cat.value && styles.chipLabelSelected]}>{cat.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.label}>Is it paid?</Text>
        <View style={styles.chipRow}>
          {[[false, 'Paid now'], [true, 'Not paid yet (I owe it)']].map(([v, label]) => (
            <TouchableOpacity key={String(v)} onPress={() => { idempotencyKey.current = createIdempotencyKey(); setUnpaid(v as boolean); }}
              style={[styles.chip, unpaid === v && styles.chipSelected]}>
              <Text style={[styles.chipLabel, unpaid === v && styles.chipLabelSelected]}>{label as string}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {!unpaid ? (
          <>
            <Text style={styles.label}>How was it paid?</Text>
            <View style={styles.chipRow}>
              {PAYMENT_METHODS.map((method) => (
                <TouchableOpacity
                  key={method.value}
                  onPress={() => update('payment_method', method.value)}
                  style={[styles.chip, form.payment_method === method.value && styles.chipSelected]}
                >
                  <Text style={[styles.chipLabel, form.payment_method === method.value && styles.chipLabelSelected]}>{method.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </>
        ) : (
          <>
            <Text style={styles.hint}>It still counts as an expense now, and shows in Payables until you pay it.</Text>
            <Text style={styles.label}>When must it be paid?</Text>
            <View style={styles.chipRow}>
              {[[7, 'In 7 days'], [14, 'In 14 days'], [30, 'In 30 days'], [0, 'Today']].map(([d, label]) => (
                <TouchableOpacity key={String(d)} onPress={() => setDueDays(d as number)} style={[styles.chip, dueDays === d && styles.chipSelected]}>
                  <Text style={[styles.chipLabel, dueDays === d && styles.chipLabelSelected]}>{label as string}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}
        <SearchPicker
          label={unpaid ? 'Who do you owe? *' : 'Paid to (optional)'}
          value={supplierId}
          items={(suppliers ?? []).map((x) => ({ key: x.id, label: x.name, detail: x.phone ?? undefined }))}
          onChange={setSupplierId}
          placeholder="Choose a supplier"
          searchPlaceholder="Find a supplier"
          hint={unpaid && !(suppliers ?? []).length ? 'Add the supplier first in Contacts.' : undefined}
        />

        <Text style={styles.label}>Date</Text>
        <DateField label="Date" value={form.expense_date} onChange={(v) => update('expense_date', v)} />
        <Input label="Notes" value={form.notes} onChangeText={(v) => update('notes', v)} placeholder="Additional notes..." multiline numberOfLines={3} />

        <View style={styles.buttonRow}>
          <Button label="Cancel" variant="outline" onPress={() => router.back()} />
          <Button label="Save Expense" onPress={handleSave} loading={loading} style={{ flex: 1 }} />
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
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.medium, color: colors.text, marginBottom: spacing.xs, marginTop: spacing.sm } as any,
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md } as any,
  chip: { paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  chipSelected: { borderColor: colors.blue, backgroundColor: colors.mint } as any,
  chipLabel: { fontSize: fontSizes.sm, color: colors.text } as any,
  chipLabelSelected: { color: colors.blue, fontWeight: fontWeights.semibold } as any,
  hint: { fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.sm } as any,
  buttonRow: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg } as any,
});
