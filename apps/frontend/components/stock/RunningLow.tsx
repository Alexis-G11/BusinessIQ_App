/** Running low: what is out or nearly out, how much to buy (less what is already coming), and order it in one go. */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { CheckCircle2, Mail } from 'lucide-react-native';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { onDataChanged } from '@/lib/events';
import { qty, setOrderDraft, whenText, stockApi, type AlertSettings, type LowList } from '@/lib/stock';
import { BLUE, StockBadge, Tick } from '@/components/stock/StockUi';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export function RunningLow({ org, canOrder }: { org: string; canOrder: boolean }) {
  const router = useRouter();
  const [data, setData] = useState<LowList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [buy, setBuy] = useState<Record<string, string>>({});

  const load = useCallback(async (fresh = false) => {
    try { setData(await stockApi.low(org, fresh)); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load.'); }
  }, [org]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onDataChanged(() => { void load(true); }), [load]);
  useEffect(() => { const t = setInterval(() => { void load(true); }, 60000); return () => clearInterval(t); }, [load]);

  const items = data?.items ?? [];
  const needBuy = useMemo(() => items.filter((i) => i.buy > 0), [items]);
  const amount = (id: string, fallback: number) => {
    const v = parseInt((buy[id] ?? '').replace(/[^0-9]/g, ''), 10);
    return buy[id] === undefined ? fallback : (Number.isFinite(v) ? v : 0);
  };
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = needBuy.length > 0 && needBuy.every((i) => picked.has(i.product_id));

  const order = () => {
    const lines = items.filter((i) => picked.has(i.product_id))
      .map((i) => ({ product_id: i.product_id, quantity: amount(i.product_id, i.buy), supplier_id: i.supplier_id,
        product: { id: i.product_id, name: i.name, unit: i.unit, on_hand: i.stock, cost_cents: Math.round((i.cost_price ?? 0) * 100) } }))
      .filter((l) => l.quantity > 0);
    setOrderDraft(lines);
    router.push('/(app)/stock/order?from=low' as never);
  };

  return (
    <View style={{ gap: spacing.md }}>
      {error ? <Text style={styles.err}>{error}</Text> : null}
      {data && !items.length ? (
        <Card padding="lg" style={styles.allGood}>
          <CheckCircle2 size={28} color={colors.success} />
          <View style={{ flex: 1 }}>
            <Text style={styles.big}>Nothing is running low</Text>
            <Text style={styles.small}>When a product reaches its "Alert me at" number, it shows here.</Text>
          </View>
        </Card>
      ) : null}

      {data && items.length ? (
        <>
          <Text style={styles.summary}>
            {[data.out_count && `${data.out_count.toLocaleString()} out of stock`,
              data.low_count && `${data.low_count.toLocaleString()} running low`,
              data.soon_count && `${data.soon_count.toLocaleString()} will run out within a week`].filter(Boolean).join(' · ')}
          </Text>
          <Text style={styles.small}>"Buy about" is worked out from how fast each product sells. What is already on the way is taken off. Change any number.</Text>
          <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
            {canOrder && needBuy.length ? (
              <View style={[styles.row, styles.head]}>
                <Tick on={allOn} label="Select all" onPress={() => setPicked(allOn ? new Set() : new Set(needBuy.map((i) => i.product_id)))} />
                <Text style={styles.h}>{allOn ? 'All selected' : `Select all ${needBuy.length.toLocaleString()} to buy`}</Text>
              </View>
            ) : null}
            {items.map((i) => (
              <View key={i.product_id} style={styles.row}>
                {canOrder ? (i.buy > 0
                  ? <Tick on={picked.has(i.product_id)} label={`Choose ${i.name}`} onPress={() => toggle(i.product_id)} />
                  : <View style={{ width: 22 }} />) : null}
                <View style={{ flex: 1, gap: 4, minWidth: 150 }}>
                  <Pressable onPress={() => router.push(`/(app)/stock/item?id=${i.product_id}` as never)} accessibilityRole="link">
                    <Text style={styles.name}>{i.name}</Text>
                  </Pressable>
                  <View style={styles.meta}>
                    <StockBadge status={i.status} label={i.status === 'out' ? 'Out of stock' : i.status === 'soon'
                      ? `Runs out in ${Math.max(1, Math.round(i.days_of_cover ?? 1))} day${Math.round(i.days_of_cover ?? 1) === 1 ? '' : 's'}`
                      : 'Low stock'} />
                    <Text style={styles.small}>{`${qty(i.stock, i.unit)} left · alert at ${i.reorder_level.toLocaleString()}`}</Text>
                  </View>
                  {i.pending ? <Text style={[styles.small, { color: BLUE }]}>{`${qty(i.pending, i.unit)} on the way, arriving ${whenText(i.next_arrival!)}`}</Text> : null}
                  {i.supplier ? <Text style={styles.small}>{`Supplier: ${i.supplier}`}</Text> : null}
                </View>
                <View style={styles.buyBox}>
                  <Text style={styles.buyLabel}>Buy about</Text>
                  <TextInput
                    value={buy[i.product_id] ?? String(i.buy)}
                    onChangeText={(v) => { setBuy((b) => ({ ...b, [i.product_id]: v })); if (!picked.has(i.product_id) && canOrder) toggle(i.product_id); }}
                    keyboardType="number-pad" style={styles.buyInput} accessibilityLabel={`How many ${i.name} to buy`}
                  />
                </View>
              </View>
            ))}
          </Card>
          {canOrder ? (
            <View style={styles.bar}>
              <Button label={picked.size ? `Order ${picked.size.toLocaleString()} product${picked.size === 1 ? '' : 's'}` : 'Choose what to order'}
                disabled={!picked.size} onPress={order} size="lg" />
              {picked.size ? <Text style={styles.small}>Next you choose the supplier, the day it arrives and how you pay.</Text> : null}
            </View>
          ) : null}
        </>
      ) : null}

      <EmailAlerts org={org} />
    </View>
  );
}

function EmailAlerts({ org }: { org: string }) {
  const [s, setS] = useState<AlertSettings | null>(null);
  const [emails, setEmails] = useState('');
  const [phones, setPhones] = useState('');
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);

  const fill = (r: AlertSettings) => {
    setS(r);
    setEmails((r.emails.length ? r.emails : r.sends_to_emails).join(', '));
    setPhones((r.phones.length ? r.phones : r.sends_to_phones).join(', '));
  };
  useEffect(() => { stockApi.alertSettings(org).then(fill).catch(() => undefined); }, [org]);

  const split = (t: string, re: RegExp) => t.split(re).map((e) => e.trim()).filter(Boolean);
  const body = (over: Partial<{ email_enabled: boolean; sms_enabled: boolean }> = {}) => ({
    email_enabled: over.email_enabled ?? s!.email_enabled, sms_enabled: over.sms_enabled ?? s!.sms_enabled,
    emails: split(emails, /[,;\s]+/), phones: split(phones, /[,;]+/),
  });
  const save = async (over: Partial<{ email_enabled: boolean; sms_enabled: boolean }> = {}) => {
    setBusy('save'); setMsg(null);
    try { fill(await stockApi.saveAlertSettings(org, body(over))); setEditing(false); setMsg({ ok: true, text: 'Saved.' }); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' }); }
    finally { setBusy(null); }
  };
  const test = async () => {
    setBusy('test'); setMsg(null);
    try {
      if (editing) fill(await stockApi.saveAlertSettings(org, body()));
      const r = await stockApi.testEmail(org);
      const ways = [r.email === 'sent' ? 'an email' : null, r.sms === 'sent' ? 'a text message' : null].filter(Boolean).join(' and ');
      setMsg({ ok: true, text: `Sent ${ways || 'a test'}. Check your inbox (and spam) or phone in a minute.` });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not send.' }); }
    finally { setBusy(null); }
  };
  if (!s) return null;
  const to = [...(s.email_enabled ? s.sends_to_emails : []), ...(s.sms_enabled ? s.sends_to_phones : [])];
  return (
    <Card padding="lg" style={{ gap: spacing.sm }}>
      <View style={styles.emailHead}>
        <Mail size={20} color={colors.primary} />
        <Text style={[styles.big, { flex: 1 }]}>Alerts are automatic</Text>
      </View>
      <Text style={styles.small}>
        As soon as a product runs low, or a delivery is due or late, BusinessIQ tells you once by email and text message.
        You don't need to switch anything on.
      </Text>
      <Text style={styles.summary}>{to.length ? `Sent to: ${to.join(', ')}` : 'No email or phone yet. Add one below.'}</Text>
      {editing || !to.length ? (
        <>
          <Text style={styles.small}>Emails (up to 5, with commas between them)</Text>
          <TextInput value={emails} onChangeText={setEmails} placeholder="you@example.com" autoCapitalize="none" keyboardType="email-address"
            style={styles.emailInput} placeholderTextColor={colors.textSecondary} accessibilityLabel="Email addresses" />
          <Text style={styles.small}>Phone numbers for text messages (up to 3, with the country code)</Text>
          <TextInput value={phones} onChangeText={setPhones} placeholder="+250 788 123 456" keyboardType="phone-pad"
            style={styles.emailInput} placeholderTextColor={colors.textSecondary} accessibilityLabel="Phone numbers" />
        </>
      ) : null}
      <View style={styles.emailHead}>
        <Text style={[styles.small, { flex: 1 }]}>Email</Text>
        <Switch value={s.email_enabled} onValueChange={(v) => save({ email_enabled: v })} accessibilityLabel="Email alerts" />
        <Text style={[styles.small, { flex: 1, textAlign: 'right' }]}>Text message</Text>
        <Switch value={s.sms_enabled} onValueChange={(v) => save({ sms_enabled: v })} accessibilityLabel="Text message alerts" />
      </View>
      {!s.email_ready || !s.sms_ready ? (
        <Text style={[styles.small, { color: colors.warning }]}>
          {!s.email_ready && !s.sms_ready ? 'Sending emails and texts' : !s.email_ready ? 'Sending emails' : 'Sending text messages'} isn't set up
          for BusinessIQ yet. Your alerts start as soon as it is.
        </Text>
      ) : null}
      {s.recent.length ? (
        <View style={{ gap: 2 }}>
          <Text style={styles.small}>Last alerts sent</Text>
          {s.recent.slice(0, 4).map((r, i) => (
            <Text key={i} style={styles.small}>
              {`${r.what ?? ''}: ${r.kind === 'low' ? 'running low' : r.kind === 'due' ? 'delivery due' : 'delivery late'} · `}
              {[r.email === 'sent' ? 'email sent' : r.email === 'failed' ? 'email failed' : null,
                r.sms === 'sent' ? 'text sent' : r.sms === 'failed' ? 'text failed' : null].filter(Boolean).join(', ') || 'not sent'}
            </Text>
          ))}
        </View>
      ) : null}
      {msg ? <Text style={[styles.small, { color: msg.ok ? colors.success : colors.danger }]}>{msg.text}</Text> : null}
      <View style={styles.bar}>
        {editing || !to.length
          ? <Button label="Save" onPress={() => save()} loading={busy === 'save'} variant="outline" />
          : <Button label="Change who gets alerts" onPress={() => setEditing(true)} variant="outline" />}
        <Button label="Send a test now" onPress={test} loading={busy === 'test'} variant="ghost" disabled={(!s.email_ready && !s.sms_ready)} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  allGood: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.successBg },
  big: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  summary: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  err: { color: colors.danger, fontSize: fontSizes.sm },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border },
  head: { backgroundColor: colors.surfaceAlt, paddingVertical: 10 },
  h: { fontSize: 13, fontWeight: fontWeights.semibold, color: colors.textSecondary },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  buyBox: { alignItems: 'flex-end', gap: 3 },
  buyLabel: { fontSize: 12, color: colors.textSecondary },
  buyInput: { width: 92, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16, textAlign: 'right', color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
  bar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  emailHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  emailInput: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none' } as object,
});
