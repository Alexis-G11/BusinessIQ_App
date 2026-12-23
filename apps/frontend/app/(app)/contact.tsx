/**
 * A customer's or supplier's profile: contact details, what is owed, every sale or purchase on its own line
 * (so a payment always goes to the right one), every receipt and invoice (made here or uploaded), payments made,
 * a printable statement and a WhatsApp reminder.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, FileText, FolderOpen, Mail, MessageCircle, Phone } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { backendRequest } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { StatementModal } from '@/components/finance/OwedScreen';
import { CONTACT_STATUS, type ContactRow } from '@/components/contacts/ContactList';
import { ContactPapers } from '@/components/contacts/ContactPapers';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';
import { itemsText } from '@/lib/saleText';

interface Doc { id: string; reference: string | null; date: string; total: number; paid: number; owed: number; due: string | null; status: string; what?: string }
interface Pay { id: string; method: string; amount_cents: number; payment_date: string }

export default function ContactScreen() {
  const { kind, id } = useLocalSearchParams<{ kind?: string; id?: string }>();
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const customer = kind !== 'supplier';
  const [person, setPerson] = useState<{ name: string; phone: string | null; email: string | null; address?: string | null } | null>(null);
  const [bal, setBal] = useState<ContactRow | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [pays, setPays] = useState<Pay[]>([]);
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [statement, setStatement] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<ScrollView>(null);
  const [papersY, setPapersY] = useState(0);
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);
  const base = customer ? 'customers' : 'suppliers';

  const load = useCallback(async () => {
    if (!org || !id) return;
    const o = { organizationId: org, fresh: true };
    try {
      const p = await backendRequest<{ name: string; phone: string | null; email: string | null; address?: string | null }>(`/${base}/${id}`, o);
      setPerson(p);
      const b = await backendRequest<{ items: ContactRow[] }>(`/${base}/balances?q=${encodeURIComponent(p.name)}`, o);
      setBal(b.items.find((x) => x.id === id) ?? null);
      if (customer) {
        const s = await backendRequest<{ id: string; reference: string | null; sale_date: string; total_cents: number; amount_paid_cents: number;
          balance_cents: number; status: string; items?: { name: string; quantity: number }[] }[]>(`/sales?customer_id=${id}&limit=200`, o);
        setDocs(s.map((x) => ({ id: x.id, reference: x.reference, date: x.sale_date, total: x.total_cents, paid: x.amount_paid_cents,
          owed: x.status === 'completed' ? x.balance_cents : 0, due: null, status: x.status, what: itemsText(x.items, 4) })));
      } else {
        const s = await backendRequest<{ id: string; reference: string; purchase_date: string; total_cents: number; amount_paid_cents: number;
          balance_cents: number; status: string; due_date?: string | null }[]>(`/purchases?supplier_id=${id}&limit=200`, o);
        setDocs(s.map((x) => ({ id: x.id, reference: x.reference, date: x.purchase_date, total: x.total_cents, paid: x.amount_paid_cents,
          owed: x.status === 'received' ? x.balance_cents : 0, due: x.due_date ?? null, status: x.status })));
      }
      setPays(await backendRequest<Pay[]>(`/payments?${customer ? 'customer_id' : 'supplier_id'}=${id}&limit=100`, o));
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load this contact.'); }
  }, [org, id, base, customer]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onDataChanged(() => { void load(); }), [load]);

  const remind = () => {
    if (!person || !bal) return;
    const msg = `Hello ${person.name}, this is ${currentBusiness?.name}. A friendly reminder: you have ${money(bal.owed_cents)} to pay. Thank you.`;
    void Linking.openURL(`https://wa.me/${(person.phone ?? '').replace(/[^0-9]/g, '')}?text=${encodeURIComponent(msg)}`);
  };
  const pay = (d?: Doc) => router.push((customer
    ? `/(app)/payments/new?customer=${id}${d ? `&sale=${d.id}&owed=${d.owed}` : ''}`
    : `/(app)/payments/new?supplier=${id}&owed=${d ? d.owed : bal?.owed_cents ?? 0}`) as never);
  const openDoc = (d: Doc) => { if (customer) router.push(`/(app)/sales/${d.id}` as never); };
  const shown = onlyOpen ? docs.filter((d) => d.owed > 0) : docs;
  const st = bal ? CONTACT_STATUS[bal.status] : null;

  return (
    <ScrollView ref={scroller} style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      <Pressable onPress={() => router.push(`/(app)/${base}` as never)} style={styles.back}>
        <ArrowLeft size={16} color={colors.textSecondary} /><Text style={styles.small}>{customer ? 'All customers' : 'All suppliers'}</Text>
      </Pressable>
      {error ? <Text style={{ color: colors.danger }}>{error}</Text> : null}
      {person ? (
        <Card padding="lg" style={{ gap: 10 }}>
          <View style={styles.inline}>
            <Text style={[styles.title, { flex: 1 }]}>{person.name}</Text>
            {st ? <View style={[styles.badge, { backgroundColor: st.bg }]}><Text style={[styles.badgeText, { color: st.fg }]}>{st.label}</Text></View> : null}
          </View>
          <View style={styles.inline}>
            {person.phone ? <View style={styles.inline}><Phone size={14} color={colors.textSecondary} /><Text style={styles.cell}>{person.phone}</Text></View> : null}
            {person.email ? <View style={styles.inline}><Mail size={14} color={colors.textSecondary} /><Text style={styles.cell}>{person.email}</Text></View> : null}
            {person.address ? <Text style={styles.small}>{person.address}</Text> : null}
          </View>
          <View style={styles.facts}>
            <Fact label={customer ? 'Owes you' : 'You owe'} value={money(bal?.owed_cents ?? 0)} />
            <Fact label="Overdue" value={money(bal?.overdue_cents ?? 0)} bad={(bal?.overdue_cents ?? 0) > 0} />
            <Fact label={customer ? 'Unpaid sales' : 'Unpaid bills'} value={String(bal?.open_count ?? 0)} />
            <Fact label={customer ? 'Last sale' : 'Last purchase'} value={bal?.last_date ?? '—'} />
          </View>
          <View style={styles.inline}>
            {(bal?.owed_cents ?? 0) > 0 ? <Button label={customer ? 'Record a payment' : 'Pay'} onPress={() => pay()} /> : null}
            <Button label="Statement" variant="outline" onPress={() => setStatement(true)} leftIcon={<FileText size={15} color={colors.text} />} />
            <Button label="Receipts & invoices" variant="outline" onPress={() => scroller.current?.scrollTo({ y: Math.max(0, papersY - 12), animated: true })}
              leftIcon={<FolderOpen size={15} color={colors.text} />} />
            {customer && person.phone && (bal?.owed_cents ?? 0) > 0
              ? <Button label="Send a reminder" variant="outline" onPress={remind} leftIcon={<MessageCircle size={15} color={colors.text} />} /> : null}
          </View>
        </Card>
      ) : null}

      <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
        <View style={[styles.row, { backgroundColor: colors.surfaceAlt }]}>
          <Text style={[styles.h, { flex: 1 }]}>{customer ? 'Sales to this customer' : 'Purchases from this supplier'}</Text>
          {[[true, 'Not fully paid'], [false, 'All']].map(([v, l]) => (
            <Pressable key={String(v)} onPress={() => setOnlyOpen(v as boolean)} style={[styles.chip, onlyOpen === v && styles.chipOn]}>
              <Text style={[styles.chipText, onlyOpen === v && { color: '#fff' }]}>{l as string}</Text>
            </Pressable>
          ))}
        </View>
        {!shown.length ? <Text style={[styles.small, { padding: spacing.lg }]}>{onlyOpen ? 'Nothing is owed.' : 'Nothing recorded yet.'}</Text> : null}
        {shown.map((d) => (
          <View key={d.id} style={styles.row}>
            <Pressable onPress={() => openDoc(d)} style={{ flex: 1, minWidth: 150 }}>
              <Text style={styles.name}>{d.what || d.reference || 'Sale'}</Text>
              {d.what ? <Text style={styles.small}>{d.reference}</Text> : null}
              <Text style={styles.small}>{d.date}{d.due ? ` · due ${d.due}` : ''}{d.status !== 'completed' && d.status !== 'received' ? ` · ${d.status}` : ''}</Text>
            </Pressable>
            <View style={styles.num}><Text style={styles.small}>Amount</Text><Text style={styles.cell}>{money(d.total)}</Text></View>
            <View style={styles.num}><Text style={styles.small}>Paid</Text><Text style={styles.cell}>{money(d.paid)}</Text></View>
            <View style={styles.num}><Text style={styles.small}>Still owed</Text>
              <Text style={[styles.cell, { fontWeight: fontWeights.bold }, d.owed > 0 && { color: '#B42318' }]}>{money(d.owed)}</Text></View>
            {d.owed > 0 ? <Button label={customer ? 'Record payment' : 'Pay'} size="sm" variant="outline" onPress={() => pay(d)} /> : <View style={{ width: 120 }} />}
          </View>
        ))}
      </Card>

      {org && id && person ? (
        <View onLayout={(e) => setPapersY(e.nativeEvent.layout.y)}>
          <ContactPapers org={org} kind={customer ? 'customer' : 'supplier'} id={id} name={person.name} money={money} />
        </View>
      ) : null}

      <Card padding="lg" style={{ gap: 4 }}>
        <Text style={styles.h}>Payments</Text>
        {!pays.length ? <Text style={styles.small}>No payments yet.</Text> : null}
        {pays.map((p) => (
          <View key={p.id} style={[styles.inline, { paddingVertical: 6, borderBottomWidth: 1, borderColor: colors.border }]}>
            <Text style={[styles.cell, { flex: 1 }]}>{p.payment_date} · {p.method.replace('_', ' ')}</Text>
            <Text style={[styles.cell, { fontWeight: fontWeights.semibold }]}>{money(p.amount_cents)}</Text>
          </View>
        ))}
      </Card>

      {statement && org && person && id ? (
        <StatementModal org={org} which={customer ? 'receivables' : 'payables'} money={money} exp={exp} cur={cur}
          business={currentBusiness?.name ?? ''} onClose={() => setStatement(false)}
          party={{ id, name: person.name, phone: person.phone, owed_cents: bal?.owed_cents ?? 0, overdue_cents: bal?.overdue_cents ?? 0,
            count: bal?.open_count ?? 0, oldest_due: null }} />
      ) : null}
    </ScrollView>
  );
}

function Fact({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.small}>{label}</Text>
      <Text style={[styles.factValue, bad && { color: '#B42318' }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1000, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  back: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  h: { fontSize: 16, fontWeight: fontWeights.semibold, color: colors.text },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  small: { fontSize: 12.5, color: colors.textSecondary },
  cell: { fontSize: 14, color: colors.text },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 12.5, fontWeight: fontWeights.semibold },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 1, backgroundColor: colors.border, borderRadius: 10, overflow: 'hidden' },
  fact: { flexGrow: 1, flexBasis: 140, backgroundColor: colors.surfaceAlt, padding: 10, gap: 2 },
  factValue: { fontSize: 16, fontWeight: fontWeights.bold, color: colors.text },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md, paddingVertical: 10, paddingHorizontal: spacing.lg, borderBottomWidth: 1, borderColor: colors.border },
  num: { width: 110, alignItems: 'flex-end' },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.text, borderColor: colors.text },
  chipText: { fontSize: 13, color: colors.text },
});
