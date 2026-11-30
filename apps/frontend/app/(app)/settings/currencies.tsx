import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Coins } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { backendCurrencyApi, type BusinessCurrency } from '@/lib/backend';
import { emitDataChanged } from '@/lib/events';
import { describeRate, fmtRate, useCurrencies } from '@/hooks/useCurrencies';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const COMMON = ['USD', 'EUR', 'GBP', 'LRD', 'SLE', 'GHS', 'NGN', 'XOF', 'XAF', 'GNF', 'KES', 'UGX', 'TZS', 'RWF', 'BIF', 'CDF', 'ZAR', 'ZMW', 'MWK', 'ETB', 'SSP', 'SOS', 'AED', 'CNY', 'INR'];

const money = (cents: number, digits = 2) => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** "1 USD = [190] LRD" with the side chosen so the number is 1 or more. Returns the API rate (1 foreign = rate main). */
function RateInput({ main, foreign, initial, onChange }: { main: string; foreign: string; initial: number; onChange: (apiRate: string | null) => void }) {
  const [perMain, setPerMain] = useState(initial > 0 ? initial < 1 : true);
  const [text, setText] = useState(initial > 0 ? fmtRate(initial < 1 ? 1 / initial : initial).replace(/,/g, '') : '');
  useEffect(() => {
    const n = Number(text.replace(/,/g, ''));
    if (!Number.isFinite(n) || n <= 0) return onChange(null);
    onChange((perMain ? 1 / n : n).toPrecision(15));
  }, [text, perMain]);
  const left = perMain ? main : foreign;
  const right = perMain ? foreign : main;
  return (
    <View style={styles.rateRow}>
      <Text style={styles.rateText}>1</Text>
      <Pressable onPress={() => setPerMain(!perMain)} style={styles.swap} accessibilityRole="button" accessibilityLabel={`Switch to 1 ${right} =`}>
        <Text style={styles.swapText}>{left} ⇄</Text>
      </Pressable>
      <Text style={styles.rateText}>=</Text>
      <TextInput value={text} onChangeText={(t) => setText(t.replace(/[^\d.,]/g, ''))} keyboardType="decimal-pad" style={styles.rateField}
        placeholder="0" placeholderTextColor={colors.textSecondary} accessibilityLabel={`How many ${right} for 1 ${left}`} />
      <Text style={styles.rateText}>{right}</Text>
    </View>
  );
}

function CurrencyCard({ c, main, mainExponent, onSaved }: { c: BusinessCurrency; main: string; mainExponent: number; onSaved: () => void }) {
  const { currentBusiness } = useBusiness();
  const [rate, setRate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const current = Number(c.rate ?? 0);

  const save = async () => {
    if (!currentBusiness || !rate) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await backendCurrencyApi.setRate(currentBusiness.id, c.currency, rate);
      const r = res.revaluation_main_cents;
      setMsg({ tone: 'ok', text: r === 0 ? 'Rate saved.'
        : `Rate saved. The ${c.currency} you hold is now worth ${money(Math.abs(r))} ${main} ${r > 0 ? 'more (an exchange gain)' : 'less (an exchange loss)'}; your books show it.` });
      emitDataChanged('payments');
      onSaved();
    } catch (e) {
      setMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save the rate.' });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!currentBusiness) return;
    setBusy(true);
    try {
      await backendCurrencyApi.remove(currentBusiness.id, c.currency);
      onSaved();
    } catch (e) {
      setMsg({ tone: 'error', text: e instanceof Error ? e.message : 'Could not remove it.' });
    } finally {
      setBusy(false);
    }
  };

  const total = c.held.cash_cents + c.held.bank_cents;
  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Text style={styles.code}>{c.currency}</Text>
        <Text style={styles.muted}>{describeRate(current, c.currency, main)}{c.rate_effective_on ? `  ·  since ${c.rate_effective_on}` : ''}</Text>
      </View>
      <View style={styles.stats}>
        <View style={styles.stat}><Text style={styles.statLabel}>Cash in {c.currency}</Text><Text style={styles.statValue}>{money(c.held.cash_cents)}</Text></View>
        <View style={styles.stat}><Text style={styles.statLabel}>MoMo, bank and card</Text><Text style={styles.statValue}>{money(c.held.bank_cents)}</Text></View>
        <View style={styles.stat}><Text style={styles.statLabel}>Worth today in {main}</Text><Text style={styles.statValue}>{money(c.held.value_main_cents, mainExponent === 0 ? 0 : 2)}</Text></View>
      </View>
      <Text style={styles.label}>Today's rate</Text>
      <RateInput main={main} foreign={c.currency} initial={current} onChange={setRate} />
      <Text style={styles.hint}>Tap the currency to flip the direction. A new rate applies from today; earlier sales keep the rate of their day.</Text>
      {msg && <Text style={msg.tone === 'ok' ? styles.ok : styles.error}>{msg.text}</Text>}
      <View style={styles.row}>
        <Button label="Save rate" onPress={save} loading={busy} disabled={!rate} />
        {total === 0 && <Button label={`Remove ${c.currency}`} variant="ghost" onPress={remove} disabled={busy} />}
      </View>
    </Card>
  );
}

export default function CurrenciesScreen() {
  const { currentBusiness, currentRole } = useBusiness();
  const info = useCurrencies();
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState('USD');
  const [rate, setRate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canManage = currentRole === 'owner' || currentRole === 'admin';
  const choices = COMMON.filter((c) => !info.codes.includes(c));

  useEffect(() => { if (choices.length && !choices.includes(code)) setCode(choices[0]); }, [info.codes.join()]);

  const add = async () => {
    if (!currentBusiness || !rate) return;
    setBusy(true);
    setError(null);
    try {
      await backendCurrencyApi.add(currentBusiness.id, code, rate);
      setAdding(false);
      await info.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the currency.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={{ gap: 4 }}>
        <Text style={styles.title}>Currencies</Text>
        <Text style={styles.lede}>
          Your books and reports are in {info.main}. Add the other currencies your customers pay in or you pay with.
          Each amount keeps its own currency and is converted to {info.main} at your rate.
        </Text>
      </View>

      <Card style={styles.card}>
        <View style={styles.head}>
          <Coins size={20} color={colors.primary} />
          <Text style={styles.code}>{info.main}</Text>
          <Text style={styles.muted}>Main currency: profit, reports and the dashboard</Text>
        </View>
      </Card>

      {(info.state?.currencies ?? []).map((c) => (
        <CurrencyCard key={c.currency} c={c} main={info.main} mainExponent={info.mainExponent} onSaved={info.reload} />
      ))}

      {canManage && (adding ? (
        <Card style={styles.card}>
          <Text style={styles.cardTitle}>Add a currency</Text>
          <FilterSelect label="Currency" value={code} options={choices.map((c) => ({ key: c, label: c }))} onChange={setCode} minWidth={160} />
          <Text style={styles.label}>Your rate</Text>
          <RateInput key={code} main={info.main} foreign={code} initial={0} onChange={setRate} />
          <Text style={styles.hint}>Use the rate your shop actually trades at. You can change it any time.</Text>
          {error && <Text style={styles.error}>{error}</Text>}
          <View style={styles.row}>
            <Button label={`Add ${code}`} onPress={add} loading={busy} disabled={!rate} />
            <Button label="Cancel" variant="outline" onPress={() => setAdding(false)} />
          </View>
        </Card>
      ) : (
        <View style={styles.row}><Button label="Add a currency" variant="outline" onPress={() => setAdding(true)} /></View>
      ))}
      {!canManage && <Text style={styles.muted}>Only the owner or an admin can add currencies or change rates.</Text>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, maxWidth: 760, width: '100%', alignSelf: 'center' } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  lede: { fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: 22 },
  card: { gap: spacing.md } as any,
  cardTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  head: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 } as any,
  code: { fontSize: fontSizes.xl, fontWeight: fontWeights.bold, color: colors.text },
  muted: { fontSize: fontSizes.sm, color: colors.textSecondary },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg } as any,
  stat: { minWidth: 150, gap: 2 },
  statLabel: { fontSize: fontSizes.xs, color: colors.textSecondary },
  statValue: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text },
  hint: { fontSize: fontSizes.xs, color: colors.textSecondary },
  rateRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' } as any,
  rateText: { fontSize: fontSizes.lg, color: colors.text, fontWeight: fontWeights.medium },
  swap: { paddingHorizontal: 12, minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: colors.border, justifyContent: 'center', backgroundColor: colors.surface },
  swapText: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.primary },
  rateField: { minWidth: 120, minHeight: 44, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, fontSize: fontSizes.lg, color: colors.text, backgroundColor: colors.surface } as any,
  ok: { fontSize: fontSizes.sm, color: colors.primaryDark },
  error: { fontSize: fontSizes.sm, color: colors.danger },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } as any,
});
