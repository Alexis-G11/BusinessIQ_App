import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, CalendarClock, Undo2, Download, FilePlus2, HandCoins, MessageCircle, Plus, Printer } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { documentsApi, type DocumentDetail } from '@/lib/backend';
import { documentHtml, documentText, money } from '@/lib/documentHtml';
import { onDataChanged } from '@/lib/events';
import { ReturnGoods } from '@/components/finance/ReturnGoods';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export default function DocumentScreen() {
  const router = useRouter();
  const { sale, payment, as, fresh } = useLocalSearchParams<{ sale?: string; payment?: string; as?: string; fresh?: string }>();
  const { currentBusiness } = useBusiness();
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editDue, setEditDue] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [returned, setReturned] = useState<string | null>(null);
  const [frameHeight, setFrameHeight] = useState(900);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  const load = useCallback(async () => {
    if (!currentBusiness) return;
    try {
      const d = payment
        ? await documentsApi.payment(currentBusiness.id, payment)
        : await documentsApi.sale(currentBusiness.id, sale!, (as as 'invoice' | 'receipt') || 'auto');
      setDoc(d);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open this document.');
    }
  }, [currentBusiness, sale, payment, as]);

  useEffect(() => { void load(); }, [load]);
  // A payment recorded anywhere updates an open invoice.
  useEffect(() => onDataChanged(() => { void load(); }), [load]);

  if (error && !doc) return <ErrorState message={error} onRetry={load} />;
  if (!doc || !currentBusiness) return <LoadingState message="Opening document..." />;

  const html = documentHtml(doc);
  const m = (c: number) => money(c, doc.currency, doc.currency_exponent);
  const isInvoice = doc.kind === 'invoice';
  const open = (r: DocumentDetail['related'][number]) => {
    if (r.payment_id) router.push(`/(app)/invoices/view?payment=${r.payment_id}` as never);
    else if (r.sale_id) router.push(`/(app)/invoices/view?sale=${r.sale_id}&as=${r.kind}` as never);
  };

  const print = () => {
    const w = frameRef.current?.contentWindow;
    if (w) { w.focus(); w.print(); }
  };
  const shareWhatsApp = () => {
    const phone = (doc.customer_phone ?? '').replace(/\D/g, '');
    void Linking.openURL(`https://wa.me/${phone}?text=${encodeURIComponent(documentText(doc))}`);
  };
  const issueInvoice = async () => {
    setBusy(true);
    try {
      const inv = await documentsApi.issueInvoice(currentBusiness.id, doc.sale_id!);
      router.replace(`/(app)/invoices/view?sale=${inv.sale_id}&as=invoice` as never);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not issue the invoice.');
    } finally {
      setBusy(false);
    }
  };
  const saveDue = async () => {
    if (!editDue) return;
    setBusy(true);
    try {
      setDoc(await documentsApi.setDueDate(currentBusiness.id, doc.sale_id!, editDue));
      setEditDue(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the due date.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.top}>
        <Pressable onPress={() => router.push('/(app)/invoices' as never)} style={styles.back} accessibilityRole="link">
          <ArrowLeft size={16} color={colors.textSecondary} />
          <Text style={styles.backText}>Invoices & receipts</Text>
        </Pressable>
        {fresh ? (
          <Button label="Record another sale" variant="outline" size="sm" onPress={() => router.replace('/(app)/sales/new' as never)} leftIcon={<Plus size={16} color={colors.text} />} />
        ) : null}
      </View>

      {fresh ? (
        <View style={styles.saved}>
          <Text style={styles.savedText}>
            {isInvoice
              ? `Sale saved. ${doc.customer?.name ?? 'The customer'} still owes ${m(doc.balance_cents)}, so this invoice was created.`
              : 'Sale saved and paid in full. Here is the receipt.'}
          </Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        {Platform.OS === 'web' ? (
          <>
            <Button label="Print" variant="outline" onPress={print} leftIcon={<Printer size={16} color={colors.text} />} />
            <Button label="Save as PDF" variant="outline" onPress={print} leftIcon={<Download size={16} color={colors.text} />} />
          </>
        ) : null}
        <Button label="Send on WhatsApp" variant="outline" onPress={shareWhatsApp} leftIcon={<MessageCircle size={16} color={colors.text} />} />
        {isInvoice && doc.balance_cents > 0 && doc.customer_id ? (
          <Button
            label={`Receive payment (${m(doc.balance_cents)} owed)`}
            onPress={() => router.push(`/(app)/payments/new?customer=${doc.customer_id}&sale=${doc.sale_id}&owed=${doc.balance_cents}` as never)}
            leftIcon={<HandCoins size={16} color="#fff" />}
          />
        ) : null}
        {isInvoice && doc.balance_cents > 0 ? (
          <Button label="Change due date" variant="outline" onPress={() => setEditDue(doc.due_date ?? '')} leftIcon={<CalendarClock size={16} color={colors.text} />} />
        ) : null}
        {doc.sale_id && !payment ? (
          <Button label="Goods returned" variant="outline" onPress={() => setReturning(true)} leftIcon={<Undo2 size={16} color={colors.text} />} />
        ) : null}
        {!isInvoice && doc.sale_id && !doc.related.some((r) => r.kind === 'invoice') ? (
          <Button label="Issue invoice too" variant="outline" loading={busy} onPress={issueInvoice} leftIcon={<FilePlus2 size={16} color={colors.text} />} />
        ) : null}
      </View>
      {returned ? <Text style={styles.hint}>{`Return ${returned} saved. Sales, cash and stock are updated.`}</Text> : null}
      {returning && doc.sale_id ? (
        <ReturnGoods org={currentBusiness.id} saleId={doc.sale_id} owed={doc.balance_cents} money={m}
          onClose={() => setReturning(false)} onDone={(ref) => { setReturning(false); setReturned(ref); void load(); }} />
      ) : null}
      {Platform.OS === 'web' ? <Text style={styles.hint}>To save a PDF, choose “Save as PDF” as the printer.</Text> : null}

      {editDue !== null ? (
        <Card padding="md">
          <Text style={styles.cardTitle}>New due date</Text>
          <View style={styles.dueRow}>
            <TextInput value={editDue} onChangeText={setEditDue} placeholder="YYYY-MM-DD" style={styles.dueInput} {...(Platform.OS === 'web' ? { type: 'date' } as object : {})} />
            <Button label="Save" size="sm" loading={busy} onPress={saveDue} />
            <Button label="Cancel" size="sm" variant="outline" onPress={() => setEditDue(null)} />
          </View>
        </Card>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {doc.related.length ? (
        <View style={styles.related}>
          <Text style={styles.relatedLabel}>{isInvoice ? 'Receipts for this invoice:' : 'Linked:'}</Text>
          {doc.related.map((r) => (
            <Pressable key={`${r.kind}-${r.number}`} onPress={() => open(r)} style={styles.chip} accessibilityRole="link">
              <Text style={styles.chipText}>{r.number}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={styles.sheet}>
        {Platform.OS === 'web'
          ? React.createElement('iframe', {
              ref: frameRef,
              srcDoc: html,
              title: doc.number,
              style: { width: '100%', height: frameHeight, border: 0, display: 'block', background: '#fff' },
              onLoad: () => {
                const d = frameRef.current?.contentDocument;
                if (d) setFrameHeight(Math.max(600, d.documentElement.scrollHeight + 8));
              },
            })
          : <Text style={styles.plain}>{documentText(doc)}</Text>}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, gap: spacing.md, maxWidth: 940, width: '100%', alignSelf: 'center' } as object,
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  backText: { color: colors.textSecondary, fontSize: fontSizes.sm, fontWeight: fontWeights.medium },
  saved: { backgroundColor: colors.mint, borderRadius: 8, padding: spacing.md },
  savedText: { color: colors.text, fontSize: fontSizes.sm, fontWeight: fontWeights.medium },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  hint: { fontSize: 12, color: colors.textSecondary, marginTop: -4 },
  cardTitle: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text, marginBottom: 8 },
  dueRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  dueInput: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: fontSizes.sm, color: colors.text, minWidth: 160, backgroundColor: colors.surface },
  error: { color: colors.danger, fontSize: fontSizes.sm },
  related: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  relatedLabel: { fontSize: 12, color: colors.textSecondary },
  chip: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  chipText: { fontSize: 12, color: colors.primary, fontWeight: fontWeights.semibold },
  sheet: { backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  plain: { padding: spacing.lg, fontSize: fontSizes.sm, color: colors.text, lineHeight: 21 },
});
