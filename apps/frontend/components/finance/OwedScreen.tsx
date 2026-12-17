/**
 * Receivables ("money customers still owe you") and Payables ("money you still owe suppliers"):
 * totals, what is due soon, aging, one line per customer/supplier, every invoice/bill, statements.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { FileSpreadsheet, MessageCircle, Printer, Search, X } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { useLayout } from '@/hooks/useLayout';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DateField, RangeBar } from '@/components/finance/RangeBar';
import { isoDay, makeRange, owedApi, STATUS_TONE, type OwedDoc, type OwedParty, type OwedRegister, type RangeKey, type Statement } from '@/lib/finance';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type Which = 'receivables' | 'payables';
const TEXT = {
  receivables: { title: 'Money owed to you', plain: 'Each credit sale on its own line: what was sold, paid so far, and still owed.', party: 'Customer', parties: 'By customer',
    docs: 'All invoices', period: 'Collected', pay: 'Record payment', empty: 'No customer owes you money.' },
  payables: { title: 'Money you owe', plain: 'Bills from suppliers not fully paid yet, and when each is due.', party: 'Supplier', parties: 'By supplier',
    docs: 'All bills', period: 'Paid to suppliers', pay: 'Pay', empty: 'You owe no supplier money.' },
};
const AGING_COLORS = ['#16A34A', '#EAB308', '#F97316', '#EF4444', '#991B1B'];

export function OwedScreen({ which, top }: { which: Which; top?: React.ReactNode }) {
  const router = useRouter();
  const t = TEXT[which];
  const { currentBusiness } = useBusiness();
  const { isPhone } = useLayout();
  const [rk, setRk] = useState<RangeKey>('last30');
  const [custom, setCustom] = useState({ from: isoDay(new Date(Date.now() - 29 * 86400000)), to: isoDay(new Date()) });
  const range = useMemo(() => makeRange(rk, custom), [rk, custom]);
  const [tab, setTab] = useState<'parties' | 'docs'>('parties');
  const [status, setStatus] = useState<'open' | 'overdue' | 'paid' | 'all'>('open');
  const [q, setQ] = useState('');
  const [data, setData] = useState<OwedRegister | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stmt, setStmt] = useState<OwedParty | null>(null);
  const org = currentBusiness?.id;
  const cur = (currentBusiness?.currency ?? '').toUpperCase();
  const exp = currentBusiness?.currency_exponent ?? 2;
  const money = (c: number) => formatCurrency(c / 100, cur, exp);

  const load = useCallback(async (fresh = false) => {
    if (!org) return;
    try {
      setData(await owedApi.register(org, which, { from: status === 'open' || status === 'overdue' ? undefined : range.from,
        to: status === 'open' || status === 'overdue' ? undefined : range.to, status, q: q.trim() || undefined }, fresh));
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load.'); }
  }, [org, which, range, status, q]);
  useEffect(() => { const h = setTimeout(() => { void load(); }, q ? 300 : 0); return () => clearTimeout(h); }, [load, q]);
  useEffect(() => onDataChanged(() => { void load(true); }), [load]);

  // The period only changes "collected/paid in the period"; get that figure for the chosen range.
  const [periodTotal, setPeriodTotal] = useState<number | null>(null);
  useEffect(() => {
    if (!org) return;
    owedApi.register(org, which, { from: range.from, to: range.to, status: 'paid' }).then((r) =>
      setPeriodTotal((which === 'receivables' ? r.summary.collected_cents : r.summary.paid_cents) ?? 0)).catch(() => setPeriodTotal(null));
  }, [org, which, range]);

  const s = data?.summary;
  const agingTotal = s ? s.aging.reduce((a, b) => a + b.amount_cents, 0) : 0;
  const remind = (p: OwedParty) => {
    const msg = `Hello ${p.name}, this is ${currentBusiness?.name}. A friendly reminder: you have ${money(p.owed_cents)} to pay`
      + (p.oldest_due ? ` (the oldest was due on ${new Date(`${p.oldest_due}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })})` : '') + '. Thank you.';
    const phone = (p.phone ?? '').replace(/[^0-9]/g, '');
    void Linking.openURL(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`);
  };
  const pay = (p: OwedParty) => router.push((which === 'receivables'
    ? `/(app)/payments/new?customer=${p.id}&owed=${p.owed_cents}` : `/(app)/payments/new?supplier=${p.id}&owed=${p.owed_cents}`) as never);
  const openDoc = (d: OwedDoc) => { if (d.kind === 'invoice') router.push(`/(app)/invoices/view?sale=${d.id}` as never); };

  return (
    <ScrollView style={styles.page} contentContainerStyle={[styles.content, isPhone && { padding: spacing.md }]}>
      {top}
      <View style={styles.titleRow}>
        <View style={{ flex: 1, minWidth: 220 }}>
          <Text style={[styles.title, top ? { fontSize: 19 } : null]}>{t.title}</Text>
          <Text style={styles.sub}>{t.plain}</Text>
        </View>
        <Button label="Excel" variant="outline" size="sm" leftIcon={<FileSpreadsheet size={15} color={colors.text} />}
          onPress={() => org && owedApi.excel(org, which).catch((e) => setError(e.message))} />
      </View>

      {s ? (
        <View style={styles.cards}>
          <Kpi label="Still owed" value={money(s.total_cents)} note={`${s.open_count} ${which === 'receivables' ? 'invoices' : 'bills'}`} />
          <Kpi label="Overdue" value={money(s.overdue_cents)} tone={s.overdue_cents ? 'bad' : undefined} note="Past the due date" />
          <Kpi label="Due within 7 days" value={money(s.due_7_cents)} note="Includes overdue" />
          <Kpi label="Due within 30 days" value={money(s.due_30_cents)} />
          <Kpi label={`${t.period} (${range.label.toLowerCase()})`} value={periodTotal === null ? '…' : money(periodTotal)} tone="good" />
        </View>
      ) : null}
      <RangeBar value={rk} onChange={setRk} custom={custom} onCustom={setCustom} />

      {s && agingTotal > 0 ? (
        <Card padding="md" style={{ gap: 8 }}>
          <Text style={styles.section}>How long it has been owed</Text>
          <View style={styles.agingBar}>
            {s.aging.map((a, i) => a.amount_cents ? <View key={a.key} style={{ flex: a.amount_cents, backgroundColor: AGING_COLORS[i] }} /> : null)}
          </View>
          <View style={styles.agingList}>
            {s.aging.map((a, i) => (
              <View key={a.key} style={styles.agingItem}>
                <View style={[styles.dot, { backgroundColor: AGING_COLORS[i] }]} />
                <Text style={styles.small}>{a.label}</Text>
                <Text style={styles.agingVal}>{money(a.amount_cents)}</Text>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      <View style={styles.tools}>
        <View style={styles.tabs}>
          {(['parties', 'docs'] as const).map((k) => (
            <Pressable key={k} onPress={() => setTab(k)} style={[styles.tab, tab === k && styles.tabOn]}>
              <Text style={[styles.tabText, tab === k && styles.tabTextOn]}>{k === 'parties' ? t.parties : t.docs}</Text>
            </Pressable>
          ))}
        </View>
        {tab === 'docs' ? (
          <View style={styles.tabs}>
            {(['open', 'overdue', 'paid', 'all'] as const).map((k) => (
              <Pressable key={k} onPress={() => setStatus(k)} style={[styles.tab, status === k && styles.tabOn]}>
                <Text style={[styles.tabText, status === k && styles.tabTextOn]}>{{ open: 'Still owed', overdue: 'Overdue', paid: 'Paid', all: 'All' }[k]}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View style={styles.search}>
          <Search size={16} color={colors.textSecondary} />
          <TextInput value={q} onChangeText={setQ} placeholder={`Find a ${t.party.toLowerCase()} or number`} placeholderTextColor={colors.textSecondary} style={styles.searchInput} />
        </View>
      </View>
      {error ? <Text style={styles.err}>{error}</Text> : null}

      {tab === 'parties' ? (
        <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
          {data && !data.parties.length ? <Text style={[styles.small, { padding: spacing.lg }]}>{t.empty}</Text> : null}
          {data?.parties.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase())).map((p) => (
            <View key={p.id ?? p.name} style={styles.partyRow}>
              <View style={{ flex: 1, minWidth: 170, gap: 2 }}>
                <Text style={styles.name}>{p.name}</Text>
                <Text style={styles.small}>
                  {`${p.count} ${which === 'receivables' ? 'invoice' : 'bill'}${p.count === 1 ? '' : 's'}`}
                  {p.oldest_due ? ` · oldest due ${new Date(`${p.oldest_due}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}
                  {p.phone ? ` · ${p.phone}` : ''}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end', minWidth: 130 }}>
                <Text style={styles.amount}>{money(p.owed_cents)}</Text>
                {p.overdue_cents ? <Text style={[styles.small, { color: '#B42318' }]}>{`${money(p.overdue_cents)} overdue`}</Text> : <Text style={styles.small}>Not overdue</Text>}
              </View>
              <View style={styles.actions}>
                <Button label={t.pay} size="sm" onPress={() => pay(p)} />
                <Button label="Statement" size="sm" variant="outline" onPress={() => setStmt(p)} />
                {which === 'receivables' && p.phone ? (
                  <Pressable onPress={() => remind(p)} style={styles.wa} accessibilityLabel={`Remind ${p.name} on WhatsApp`}>
                    <MessageCircle size={16} color="#128C7E" /><Text style={styles.waText}>Remind</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ))}
        </Card>
      ) : (
        <Card padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
          {!isPhone ? (
            <View style={[styles.docRow, styles.head]}>
              {['Number', t.party, 'Date', 'Due', 'Amount', 'Paid', 'Still owed', 'Status'].map((h, i) => (
                <Text key={h} style={[styles.h, i >= 4 && i <= 6 && styles.r, { flex: [1.1, 1.8, 1, 1, 1.1, 1.1, 1.1, 1][i] }]}>{h}</Text>
              ))}
            </View>
          ) : null}
          {data && !data.documents.length ? <Text style={[styles.small, { padding: spacing.lg }]}>Nothing here.</Text> : null}
          {data?.documents.slice(0, 300).map((d) => {
            const tone = STATUS_TONE[d.status];
            return (
              <Pressable key={`${d.kind}-${d.id}`} onPress={() => openDoc(d)} style={isPhone ? styles.docCard : styles.docRow}>
                {isPhone ? (
                  <>
                    <View style={styles.inline}><Text style={styles.name}>{d.party}</Text><Badge tone={tone} late={d.days_overdue} /></View>
                    <Text style={styles.small}>{`${d.number ?? ''} · ${d.date} · due ${d.due_date ?? '—'}`}</Text>
                    <Text style={styles.amount}>{`${money(d.balance_cents)} of ${money(d.amount_cents)}`}</Text>
                  </>
                ) : (
                  <>
                    <Text style={[styles.cell, { flex: 1.1 }]}>{d.number}</Text>
                    <Text style={[styles.cell, { flex: 1.8 }]} numberOfLines={1}>{d.party}{d.description ? <Text style={styles.small}>{` · ${d.description}`}</Text> : null}</Text>
                    <Text style={[styles.cell, { flex: 1 }]}>{d.date}</Text>
                    <Text style={[styles.cell, { flex: 1 }, d.days_overdue ? { color: '#B42318' } : null]}>{d.due_date}</Text>
                    <Text style={[styles.cell, styles.r, { flex: 1.1 }]}>{money(d.amount_cents)}</Text>
                    <Text style={[styles.cell, styles.r, { flex: 1.1 }]}>{money(d.paid_cents)}</Text>
                    <Text style={[styles.cell, styles.r, styles.strong, { flex: 1.1 }]}>{money(d.balance_cents)}</Text>
                    <View style={{ flex: 1, alignItems: 'flex-start' }}><Badge tone={tone} late={d.days_overdue} /></View>
                  </>
                )}
              </Pressable>
            );
          })}
          {data && data.total_documents > 300 ? <Text style={[styles.small, { padding: spacing.md }]}>{`Showing 300 of ${data.total_documents}. Use the search or the Excel file for the rest.`}</Text> : null}
        </Card>
      )}

      {stmt && org ? <StatementModal org={org} which={which} party={stmt} money={money} exp={exp} cur={cur}
        business={currentBusiness?.name ?? ''} onClose={() => setStmt(null)} /> : null}
    </ScrollView>
  );
}

function Badge({ tone, late }: { tone: { fg: string; bg: string; label: string }; late: number }) {
  return (
    <View style={[styles.badge, { backgroundColor: tone.bg }]}>
      <Text style={[styles.badgeText, { color: tone.fg }]}>{tone.label}{late ? ` · ${late}d` : ''}</Text>
    </View>
  );
}

function Kpi({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: 'bad' | 'good' }) {
  return (
    <Card padding="md" style={styles.kpi}>
      <Text style={styles.kpiLabel}>{label}</Text>
      <Text style={[styles.kpiValue, tone === 'bad' && { color: '#B42318' }, tone === 'good' && { color: colors.success }]}>{value}</Text>
      {note ? <Text style={styles.small}>{note}</Text> : null}
    </Card>
  );
}

export function StatementModal({ org, which, party, money, exp, cur, business, onClose }: {
  org: string; which: Which; party: OwedParty; money: (c: number) => string; exp: number; cur: string; business: string; onClose: () => void;
}) {
  const [from, setFrom] = useState(isoDay(new Date(Date.now() - 89 * 86400000)));
  const [to, setTo] = useState(isoDay(new Date()));
  const [st, setSt] = useState<Statement | null>(null);
  useEffect(() => { owedApi.statement(org, which, party.id, from, to).then(setSt).catch(() => setSt(null)); }, [org, which, party.id, from, to]);
  const amt = (v: number) => (v ? v.toLocaleString('en-US', { minimumFractionDigits: exp, maximumFractionDigits: exp }) : '');
  const print = () => {
    if (!st) return;
    const esc = (x: unknown) => String(x ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Statement · ${esc(st.party.name)}</title><style>
      @page{size:A4;margin:16mm} body{font-family:Arial,sans-serif;color:#101828;font-size:13px} h1{font-size:18px;margin:0}
      .g{color:#15803D;font-weight:700;font-size:16px} table{width:100%;border-collapse:collapse;margin-top:14px} th{text-align:left;font-size:11px;color:#667085;border-bottom:1px solid #D0D5DD;padding:6px}
      td{padding:6px;border-bottom:1px solid #EEF0F3} .r{text-align:right} .b td{font-weight:700;border-top:1px solid #101828}
      header{display:flex;justify-content:space-between;border-bottom:2px solid #15803D;padding-bottom:10px} thead{display:table-header-group}</style></head><body>
      <header><div><div class="g">${esc(business)}</div></div><div style="text-align:right"><h1>STATEMENT OF ACCOUNT</h1><div>${esc(st.party.name)}</div>
      <div>${esc(st.from)} to ${esc(st.to)} · ${esc(cur)}</div></div></header>
      <table><thead><tr><th>Date</th><th>Details</th><th class="r">${which === 'receivables' ? 'Invoiced' : 'Billed'}</th><th class="r">${which === 'receivables' ? 'Paid' : 'Paid / returned'}</th><th class="r">Balance</th></tr></thead><tbody>
      <tr><td>${esc(st.from)}</td><td>Balance brought forward</td><td></td><td></td><td class="r">${amt(st.opening) || '0'}</td></tr>
      ${st.lines.map((l) => `<tr><td>${esc(l.date)}</td><td>${esc(l.description || l.entry)}</td><td class="r">${amt(l.increase)}</td><td class="r">${amt(l.decrease)}</td><td class="r">${amt(l.balance)}</td></tr>`).join('')}
      <tr class="b"><td></td><td>${which === 'receivables' ? 'Amount due' : 'Amount we owe'}</td><td></td><td></td><td class="r">${amt(st.closing) || '0'}</td></tr></tbody></table>
      <p style="color:#667085;font-size:11px;margin-top:18px">Prepared with BusinessIQ from the recorded transactions.</p></body></html>`;
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(f);
    f.srcdoc = html;
    f.onload = () => { f.contentWindow?.focus(); f.contentWindow?.print(); setTimeout(() => f.remove(), 60000); };
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => undefined}>
          <View style={styles.inline}>
            <Text style={[styles.name, { flex: 1 }]}>{`Statement: ${party.name}`}</Text>
            <Pressable onPress={onClose} accessibilityLabel="Close"><X size={20} color={colors.text} /></Pressable>
          </View>
          <View style={styles.inline}>
            <DateField label="From" value={from} onChange={setFrom} /><Text style={styles.small}>to</Text><DateField label="To" value={to} onChange={setTo} />
            <Button label="Print or save as PDF" size="sm" variant="outline" onPress={print} leftIcon={<Printer size={14} color={colors.text} />} disabled={!st} />
          </View>
          <ScrollView style={{ maxHeight: 420 }}>
            {!st ? <Text style={styles.small}>Loading…</Text> : (
              <>
                <View style={styles.stRow}><Text style={[styles.cell, { flex: 1 }]}>Balance at the start</Text><Text style={styles.amount}>{money(st.opening * 100)}</Text></View>
                {st.lines.map((l, i) => (
                  <View key={i} style={styles.stRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.cell} numberOfLines={1}>{l.description || l.entry}</Text>
                      <Text style={styles.small}>{l.date}</Text>
                    </View>
                    <Text style={[styles.cell, styles.r, { width: 100 }]}>{l.increase ? `+${amt(l.increase)}` : ''}</Text>
                    <Text style={[styles.cell, styles.r, { width: 100, color: colors.success }]}>{l.decrease ? `−${amt(l.decrease)}` : ''}</Text>
                    <Text style={[styles.cell, styles.r, styles.strong, { width: 110 }]}>{amt(l.balance) || '0'}</Text>
                  </View>
                ))}
                <View style={[styles.stRow, { borderTopWidth: 2, borderColor: colors.text }]}>
                  <Text style={[styles.name, { flex: 1 }]}>{which === 'receivables' ? 'Still owes you' : 'You still owe'}</Text>
                  <Text style={styles.amount}>{money(st.closing * 100)}</Text>
                </View>
              </>
            )}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 1180, width: '100%', alignSelf: 'center', paddingBottom: 60 } as object,
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: spacing.md },
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text },
  sub: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text },
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  kpi: { flexGrow: 1, flexBasis: 170, gap: 2 },
  kpiLabel: { fontSize: 12.5, color: colors.textSecondary },
  kpiValue: { fontSize: 19, fontWeight: fontWeights.bold, color: colors.text },
  section: { fontSize: 14, fontWeight: fontWeights.semibold, color: colors.text },
  agingBar: { flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden', backgroundColor: colors.surfaceAlt },
  agingList: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  agingItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  agingVal: { fontSize: 13, fontWeight: fontWeights.semibold, color: colors.text },
  dot: { width: 10, height: 10, borderRadius: 5 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  tabs: { flexDirection: 'row', gap: 4, backgroundColor: colors.surfaceAlt, padding: 3, borderRadius: 10 },
  tab: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8 },
  tabOn: { backgroundColor: colors.surface },
  tabText: { fontSize: 13.5, color: colors.textSecondary, fontWeight: fontWeights.medium },
  tabTextOn: { color: colors.text, fontWeight: fontWeights.semibold },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 10, backgroundColor: colors.surface, flexGrow: 1, minWidth: 220 },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: colors.text, outlineStyle: 'none' } as object,
  err: { color: colors.danger, fontSize: fontSizes.sm },
  partyRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md, padding: spacing.md, paddingHorizontal: spacing.lg, borderBottomWidth: 1, borderColor: colors.border },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  amount: { fontSize: 15, fontWeight: fontWeights.bold, color: colors.text },
  small: { fontSize: 12.5, color: colors.textSecondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  wa: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: '#B7E4DA' },
  waText: { color: '#128C7E', fontSize: 13, fontWeight: fontWeights.semibold },
  docRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: spacing.lg, paddingVertical: 9, borderBottomWidth: 1, borderColor: colors.border },
  docCard: { padding: spacing.md, borderBottomWidth: 1, borderColor: colors.border, gap: 3 },
  head: { backgroundColor: colors.surfaceAlt },
  h: { fontSize: 12, color: colors.textSecondary, fontWeight: fontWeights.semibold },
  r: { textAlign: 'right' },
  cell: { fontSize: 13.5, color: colors.text },
  strong: { fontWeight: fontWeights.semibold },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: fontWeights.semibold },
  overlay: { flex: 1, backgroundColor: 'rgba(16,24,40,.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  sheet: { backgroundColor: colors.surface, borderRadius: 14, padding: spacing.lg, width: '100%', maxWidth: 680, gap: 10 },
  stRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7, borderBottomWidth: 1, borderColor: colors.border },
});
