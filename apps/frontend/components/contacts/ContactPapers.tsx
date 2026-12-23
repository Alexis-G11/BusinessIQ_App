/**
 * Every receipt and invoice for one customer or supplier, in one place.
 * - Customers: every receipt and invoice BusinessIQ made for their sales and payments (tap to open, print or send).
 * - Both: papers the owner keeps here, such as the invoice a supplier handed over, as a photo or PDF.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { FileText, Image as ImageIcon, Trash2, Upload } from 'lucide-react-native';
import { backendRequest } from '@/lib/backend';
import { contactFilesApi, isoDay, type ContactFile, type ContactKind } from '@/lib/finance';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { colors, fontWeights, spacing } from '@/theme';

interface DocRow {
  kind: 'invoice' | 'receipt'; number: string; sale_id: string | null; payment_id: string | null; date: string;
  items: string; total_cents: number; balance_cents: number; status: 'paid' | 'partial' | 'unpaid' | 'overdue';
}
const STATUS: Record<DocRow['status'], { label: string; color: string }> = {
  paid: { label: 'Paid', color: '#067647' }, partial: { label: 'Part paid', color: '#B54708' },
  unpaid: { label: 'Not paid', color: '#B54708' }, overdue: { label: 'Overdue', color: '#B42318' },
};
const size = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function ContactPapers({ org, kind, id, name, money }: { org: string; kind: ContactKind; id: string; name: string; money: (c: number) => string }) {
  const router = useRouter();
  const customer = kind === 'customer';
  const [docs, setDocs] = useState<DocRow[] | null>(null);
  const [docTotal, setDocTotal] = useState(0);
  const [files, setFiles] = useState<ContactFile[] | null>(null);
  const [find, setFind] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sure, setSure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [f, d] = await Promise.all([
        contactFilesApi.list(org, kind, id),
        customer ? backendRequest<{ rows: DocRow[]; total: number }>(`/documents?customer_id=${id}&limit=200`, { organizationId: org, fresh: true })
          : Promise.resolve(null),
      ]);
      setFiles(f.files);
      if (d) { setDocs(d.rows); setDocTotal(d.total); }
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not load the papers.' }); }
  }, [org, kind, id, customer]);
  useEffect(() => { void load(); }, [load]);

  const pick = () => {
    if (Platform.OS !== 'web') return;
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*,application/pdf'; input.multiple = true;
    input.onchange = async () => {
      const chosen = Array.from(input.files ?? []);
      if (!chosen.length) return;
      setBusy(true); setMsg(null);
      let ok = 0; const failed: string[] = [];
      for (const f of chosen) {
        try { await contactFilesApi.upload(org, kind, id, f, f.name, title.trim() || undefined, isoDay(new Date())); ok++; }
        catch (e) { failed.push(`${f.name}: ${e instanceof Error ? e.message : 'could not be saved'}`); }
      }
      setBusy(false); setTitle('');
      setMsg(failed.length ? { ok: false, text: `${ok ? `${ok} saved. ` : ''}${failed.join(' ')}` }
        : { ok: true, text: ok === 1 ? 'Saved. You will always find it here.' : `${ok} files saved. You will always find them here.` });
      void load();
    };
    input.click();
  };
  const open = async (f: ContactFile) => {
    try { await contactFilesApi.open(org, kind, f.id); } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not open it.' }); }
  };
  const remove = async (f: ContactFile) => {
    try { await contactFilesApi.remove(org, kind, f.id); setSure(null); void load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not delete it.' }); }
  };
  const openDoc = (d: DocRow) => router.push((d.payment_id ? `/(app)/invoices/view?payment=${d.payment_id}`
    : `/(app)/invoices/view?sale=${d.sale_id}&as=${d.kind}`) as never);

  const q = find.trim().toLowerCase();
  const shownDocs = (docs ?? []).filter((d) => !q || `${d.number} ${d.items} ${d.date}`.toLowerCase().includes(q));
  const shownFiles = (files ?? []).filter((f) => !q || `${f.title ?? ''} ${f.filename} ${f.doc_date ?? ''}`.toLowerCase().includes(q));
  const count = (docs ? docTotal : 0) + (files?.length ?? 0);

  return (
    <Card padding="lg" style={{ gap: spacing.md }}>
      <View style={{ gap: 2 }}>
        <Text style={styles.h}>{`Receipts and invoices${count ? ` (${count.toLocaleString()})` : ''}`}</Text>
        <Text style={styles.lead}>
          {customer ? `Every receipt and invoice for ${name}, kept for good. Tap one to open, print or send it.`
            : `Keep every receipt and invoice ${name} gives you. Take a photo or choose the PDF, and find it here any time.`}
        </Text>
      </View>
      {count > 6 ? (
        <TextInput value={find} onChangeText={setFind} placeholder="Find by number, product or date" placeholderTextColor={colors.textSecondary}
          style={styles.input} accessibilityLabel="Find a receipt or invoice" />
      ) : null}

      {customer ? (
        <View style={{ gap: 0 }}>
          <Text style={styles.sub}>Made by BusinessIQ</Text>
          {docs === null ? <Text style={styles.small}>Loading…</Text> : null}
          {docs && !docs.length ? <Text style={styles.small}>No receipts or invoices yet. They appear here by themselves after each sale to {name}.</Text> : null}
          {shownDocs.map((d) => (
            <Pressable key={`${d.kind}-${d.number}`} onPress={() => openDoc(d)} style={styles.row} accessibilityRole="button">
              <FileText size={18} color={colors.textSecondary} />
              <View style={{ flex: 1, minWidth: 160 }}>
                <Text style={styles.name}>{`${d.kind === 'invoice' ? 'Invoice' : 'Receipt'} ${d.number}`}</Text>
                <Text style={styles.small} numberOfLines={1}>{`${d.date} · ${d.items}`}</Text>
              </View>
              <Text style={[styles.small, { color: STATUS[d.status].color, fontWeight: fontWeights.semibold }]}>{STATUS[d.status].label}</Text>
              <Text style={styles.amount}>{money(d.total_cents)}</Text>
            </Pressable>
          ))}
          {docs && docTotal > docs.length ? <Text style={styles.small}>{`Showing the latest ${docs.length}. Older ones are in Sales, Invoices & receipts.`}</Text> : null}
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <Text style={styles.sub}>{customer ? 'Papers you saved' : 'Saved receipts and invoices'}</Text>
        <View style={styles.addRow}>
          <TextInput value={title} onChangeText={setTitle} placeholder={customer ? 'What is it? For example: signed order' : 'What is it? For example: invoice 4471, chairs'}
            placeholderTextColor={colors.textSecondary} style={[styles.input, { flex: 1, minWidth: 200 }]} accessibilityLabel="What is this paper" />
          <Button label={busy ? 'Saving…' : 'Add a photo or PDF'} loading={busy} onPress={pick} leftIcon={<Upload size={15} color="#fff" />} />
        </View>
        {msg ? <Text style={[styles.small, { color: msg.ok ? colors.primary : colors.danger }]}>{msg.text}</Text> : null}
        {files && !files.length ? <Text style={styles.small}>Nothing saved yet. Photos (JPG, PNG) and PDFs up to 5 MB.</Text> : null}
        {shownFiles.map((f) => (
          <View key={f.id} style={styles.row}>
            {f.content_type.startsWith('image/') ? <ImageIcon size={18} color={colors.textSecondary} /> : <FileText size={18} color={colors.textSecondary} />}
            <Pressable onPress={() => { void open(f); }} style={{ flex: 1, minWidth: 160 }} accessibilityRole="button">
              <Text style={styles.name} numberOfLines={1}>{f.title || f.filename}</Text>
              <Text style={styles.small} numberOfLines={1}>{`${f.doc_date ?? f.created_at.slice(0, 10)} · ${f.title ? `${f.filename} · ` : ''}${size(f.size)}`}</Text>
            </Pressable>
            {sure === f.id ? (
              <>
                <Button label="Yes, delete" size="sm" variant="danger" onPress={() => { void remove(f); }} />
                <Button label="Keep" size="sm" variant="ghost" onPress={() => setSure(null)} />
              </>
            ) : (
              <>
                <Button label="Open" size="sm" variant="outline" onPress={() => { void open(f); }} />
                <Pressable onPress={() => setSure(f.id)} accessibilityLabel={`Delete ${f.title || f.filename}`} style={{ padding: 6 }}>
                  <Trash2 size={16} color={colors.textSecondary} />
                </Pressable>
              </>
            )}
          </View>
        ))}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  h: { fontSize: 17, fontWeight: fontWeights.bold, color: colors.text },
  lead: { fontSize: 14, fontWeight: fontWeights.semibold, color: colors.text },
  sub: { fontSize: 13, fontWeight: fontWeights.semibold, color: colors.textSecondary, marginTop: 4, marginBottom: 2 },
  small: { fontSize: 12.5, color: colors.textSecondary },
  name: { fontSize: 14.5, fontWeight: fontWeights.semibold, color: colors.text },
  amount: { fontSize: 14, fontWeight: fontWeights.semibold, color: colors.text, minWidth: 96, textAlign: 'right' },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderColor: colors.border },
  addRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: colors.text, backgroundColor: colors.surface },
});
