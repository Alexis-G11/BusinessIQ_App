/**
 * Buy more: what has been ordered and is on the way ("Pending"), and checking it in when it arrives.
 * One tap (✓) for an item, "Part arrived" or "New date" when needed, "Receive all" for a whole order,
 * "Select all" then untick what is missing for big deliveries, and a scan mode for boxes.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Camera, Check, ChevronDown, ChevronUp, Plus, ScanLine, Search, X } from 'lucide-react-native';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { useContacts } from '@/hooks/useBusinessData';
import { onDataChanged } from '@/lib/events';
import { formatCurrency } from '@/lib/format';
import { addDays, friendlyDate, qty, stockApi, type PendingItem, type PendingList } from '@/lib/stock';
import { ArrivalBadge, BLUE, BLUE_BG, Pill, Tick } from '@/components/stock/StockUi';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

type When = 'all' | 'today' | 'overdue' | 'upcoming';
const PAGE = 200;
const DATE_CHOICES: [string, number][] = [['Tomorrow', 1], ['In 2 days', 2], ['In 3 days', 3], ['In a week', 7], ['In 2 weeks', 14]];
const PAY: Record<string, string> = { cash: 'Pay cash on arrival', mobile_money: 'Pay by mobile money on arrival', bank: 'Pay by bank on arrival', card: 'Pay by card on arrival' };

export function BuyMore({ org, currency, exponent, initialWhen, highlight }: {
  org: string; currency: string; exponent: number; initialWhen?: When; highlight?: string;
}) {
  const router = useRouter();
  const { data: contacts } = useContacts('supplier');
  const [when, setWhen] = useState<When>(initialWhen ?? 'all');
  const [supplier, setSupplier] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState<PendingList | null>(null);
  const [items, setItems] = useState<PendingItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<{ id: string; mode: 'part' | 'date' | 'more' } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [scan, setScan] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async (fresh = false) => {
    const n = ++seq.current;
    try {
      const res = await stockApi.pending(org, { when, supplier_id: supplier || undefined, q: q.trim() || undefined, limit: PAGE }, fresh);
      if (n !== seq.current) return;
      setData(res); setItems(res.items); setError(null);
      setSel((s) => { const ids = new Set(res.item_ids); return new Set([...s].filter((x) => ids.has(x))); });
    } catch (e) {
      if (n === seq.current) setError(e instanceof Error ? e.message : 'Could not load.');
    }
  }, [org, when, supplier, q]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => onDataChanged(() => { void load(true); }), [load]);
  useEffect(() => { const t = setInterval(() => { void load(true); }, 60000); return () => clearInterval(t); }, [load]);

  const more = async () => {
    const res = await stockApi.pending(org, { when, supplier_id: supplier || undefined, q: q.trim() || undefined, limit: PAGE, offset: items.length });
    setItems((x) => [...x, ...res.items]);
  };

  const money = (c: number) => formatCurrency(c / 100, currency.toUpperCase(), exponent);
  const byOrder = useMemo(() => {
    const m = new Map<string, PendingItem[]>();
    for (const it of items) { const l = m.get(it.order_id) ?? []; l.push(it); m.set(it.order_id, l); }
    return m;
  }, [items]);

  const say = (ok: boolean, text: string) => { setToast({ ok, text }); setTimeout(() => setToast(null), 6000); };

  const receive = async (lines: { item_id: string; quantity?: number }[], label: string) => {
    setBusy(label); setOpen(null);
    try {
      const r = await stockApi.receive(org, lines);
      setSel((s) => { const n = new Set(s); lines.forEach((l) => n.delete(l.item_id)); return n; });
      if (r.problems.length) say(false, r.problems[0]);
      else say(true, lines.length === 1 ? 'Checked in. It is now in your stock.' : `${lines.length.toLocaleString()} items checked in. They are now in your stock.`);
      await load(true);
    } catch (e) { say(false, e instanceof Error ? e.message : 'Could not check in.'); }
    finally { setBusy(null); }
  };
  const change = async (ids: string[], c: { new_date?: string; cancel?: boolean }) => {
    setBusy('change'); setOpen(null);
    try {
      await stockApi.change(org, ids, c);
      setSel(new Set());
      say(true, c.cancel ? 'Removed from what you are waiting for.' : `New date saved: ${friendlyDate(c.new_date!)}.`);
      await load(true);
    } catch (e) { say(false, e instanceof Error ? e.message : 'Could not save.'); }
    finally { setBusy(null); }
  };
  const receiveOrder = async (orderId: string) => {
    setBusy(`order:${orderId}`);
    try {
      const all = await stockApi.pending(org, { order_id: orderId, limit: 1 }, true);
      await receive(all.item_ids.map((id) => ({ item_id: id })), `order:${orderId}`);
    } catch (e) { say(false, e instanceof Error ? e.message : 'Could not check in.'); setBusy(null); }
  };

  const c = data?.counts;
  const total = data?.total ?? 0;
  const allSelected = total > 0 && sel.size === total;
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const supplierOptions = [{ key: '', label: 'All suppliers' }, ...(contacts ?? []).map((s) => ({ key: s.id, label: s.name }))];

  return (
    <View style={{ gap: spacing.md }}>
      <View style={styles.topRow}>
        <Button label="New order" leftIcon={<Plus size={17} color="#fff" />} onPress={() => router.push('/(app)/stock/order' as never)} />
        <Button label={scan ? 'Close scanning' : 'Scan boxes as they arrive'} variant="outline"
          leftIcon={<ScanLine size={17} color={colors.text} />} onPress={() => setScan((v) => !v)} />
        <Pressable onPress={() => router.push('/(app)/purchases' as never)} accessibilityRole="link">
          <Text style={styles.link}>Past deliveries</Text>
        </Pressable>
      </View>

      {scan ? <ScanPanel org={org} onDone={(lines) => receive(lines, 'scan')} busy={busy === 'scan'} /> : null}

      <View style={styles.pills}>
        <Pill label={`All waiting${c ? ` (${c.pending.toLocaleString()})` : ''}`} active={when === 'all'} onPress={() => setWhen('all')} />
        <Pill label={`Due today${c ? ` (${c.due_today.toLocaleString()})` : ''}`} active={when === 'today'} onPress={() => setWhen('today')} tone="orange" />
        <Pill label={`Late${c ? ` (${c.overdue.toLocaleString()})` : ''}`} active={when === 'overdue'} onPress={() => setWhen('overdue')} tone="red" />
        <Pill label="Coming later" active={when === 'upcoming'} onPress={() => setWhen('upcoming')} />
      </View>
      <View style={styles.filters}>
        <View style={[styles.search, { flex: 1 }]}>
          <Search size={17} color={colors.textSecondary} />
          <TextInput value={q} onChangeText={setQ} placeholder="Find: product, barcode or order number" placeholderTextColor={colors.textSecondary}
            style={styles.searchInput} accessibilityLabel="Find pending goods" />
        </View>
        {supplierOptions.length > 1 ? <FilterSelect label="Supplier" value={supplier} options={supplierOptions} onChange={setSupplier} /> : null}
      </View>

      {toast ? <View style={[styles.toast, !toast.ok && styles.toastBad]}><Text style={[styles.toastText, !toast.ok && { color: colors.danger }]}>{toast.text}</Text></View> : null}
      {error ? <Text style={styles.err}>{error}</Text> : null}

      {data && !total ? (
        <Card padding="lg">
          <Text style={styles.big}>{when === 'all' && !q && !supplier ? 'Nothing is on the way' : 'Nothing here'}</Text>
          <Text style={styles.small}>When you order from a supplier, the goods wait here as "Pending" until they arrive. Then one tap puts them in your stock.</Text>
        </Card>
      ) : null}

      {total > 1 ? (
        <View style={styles.selectRow}>
          <Tick on={allSelected} label="Select all" onPress={() => setSel(allSelected ? new Set() : new Set(data!.item_ids))} />
          <Text style={styles.selectText}>{allSelected ? `All ${total.toLocaleString()} selected. Untick what did not come.` : `Select all ${total.toLocaleString()}${when !== 'all' || q || supplier ? ' shown' : ''}`}</Text>
        </View>
      ) : null}

      {data?.orders.map((o) => {
        const list = byOrder.get(o.id) ?? [];
        if (!list.length) return null;
        return (
          <Card key={o.id} padding="xs" style={{ padding: 0, overflow: 'hidden' }}>
            <View style={styles.orderHead}>
              <View style={{ flex: 1, gap: 3, minWidth: 180 }}>
                <View style={styles.inline}>
                  <Text style={styles.orderTitle}>{o.supplier_name ?? 'No supplier'}</Text>
                  <ArrivalBadge status={o.status} />
                </View>
                <Text style={styles.small}>
                  {`${o.reference} · ${o.items.toLocaleString()} item${o.items === 1 ? '' : 's'} · ${money(o.value_cents)} · `}
                  {o.pay_method ? PAY[o.pay_method] : 'On credit'}
                </Text>
              </View>
              <Button label={o.items > 1 ? `Receive all (${o.items.toLocaleString()})` : 'Receive'} size="sm"
                loading={busy === `order:${o.id}`} onPress={() => receiveOrder(o.id)}
                leftIcon={<Check size={15} color="#fff" />} />
            </View>
            {list.map((it) => (
              <View key={it.id} style={[styles.item, it.id === highlight && styles.highlight]}>
                <View style={styles.itemRow}>
                  <Tick on={sel.has(it.id)} label={`Select ${it.name}`} onPress={() => toggle(it.id)} />
                  <View style={{ flex: 1, gap: 3, minWidth: 140 }}>
                    <Text style={styles.name}>{it.name}</Text>
                    <View style={styles.inline}>
                      <Text style={[styles.qty, { color: BLUE }]}>{qty(it.pending, it.unit)}</Text>
                      {it.part_arrived ? <Text style={styles.small}>{`(${it.received.toLocaleString()} of ${it.ordered.toLocaleString()} came)`}</Text> : null}
                      <Text style={styles.small}>{friendlyDate(it.expected_date)}</Text>
                      {it.status !== 'pending' ? <ArrivalBadge status={it.status} /> : null}
                    </View>
                  </View>
                  <Pressable onPress={() => setOpen(open?.id === it.id ? null : { id: it.id, mode: 'more' })} hitSlop={6}
                    style={styles.moreBtn} accessibilityRole="button" accessibilityLabel={`More for ${it.name}`}>
                    <Text style={styles.moreText}>More</Text>
                    {open?.id === it.id ? <ChevronUp size={14} color={colors.textSecondary} /> : <ChevronDown size={14} color={colors.textSecondary} />}
                  </Pressable>
                  <Pressable onPress={() => receive([{ item_id: it.id }], it.id)} disabled={!!busy}
                    style={({ pressed }) => [styles.check, pressed && { opacity: 0.7 }]} accessibilityRole="button"
                    accessibilityLabel={`${it.name} arrived`}>
                    <Check size={22} color="#fff" strokeWidth={3} />
                  </Pressable>
                </View>
                {open?.id === it.id ? (
                  <ItemMore item={it} mode={open.mode} setMode={(m) => setOpen({ id: it.id, mode: m })}
                    onPart={(n) => receive([{ item_id: it.id, quantity: n }], it.id)}
                    onDate={(d) => change([it.id], { new_date: d })} onCancel={() => change([it.id], { cancel: true })} />
                ) : null}
              </View>
            ))}
          </Card>
        );
      })}
      {data && items.length < total ? <Button label={`Show more (${(total - items.length).toLocaleString()} left)`} variant="outline" onPress={more} /> : null}

      {sel.size ? (
        <SelectionBar count={sel.size} left={total - sel.size} busy={busy}
          onReceive={() => receive([...sel].map((id) => ({ item_id: id })), 'bulk')}
          onDate={(d) => change([...sel], { new_date: d })} onClear={() => setSel(new Set())} />
      ) : null}
    </View>
  );
}

function ItemMore({ item, mode, setMode, onPart, onDate, onCancel }: {
  item: PendingItem; mode: 'part' | 'date' | 'more'; setMode: (m: 'part' | 'date' | 'more') => void;
  onPart: (n: number) => void; onDate: (d: string) => void; onCancel: () => void;
}) {
  const [n, setN] = useState('');
  const [sure, setSure] = useState(false);
  const v = parseInt(n.replace(/[^0-9]/g, ''), 10);
  if (mode === 'part') {
    return (
      <View style={styles.more}>
        <Text style={styles.moreLabel}>{`How many came? (${qty(item.pending, item.unit)} expected)`}</Text>
        <View style={styles.inline}>
          <TextInput value={n} onChangeText={setN} keyboardType="number-pad" autoFocus style={styles.smallInput} accessibilityLabel="How many came" />
          <Button label="Save" size="sm" disabled={!(v > 0 && v <= item.pending)} onPress={() => onPart(v)} />
          <Button label="Back" size="sm" variant="ghost" onPress={() => setMode('more')} />
        </View>
        {v > item.pending ? <Text style={[styles.small, { color: colors.danger }]}>That is more than is still on the way.</Text> : null}
        <Text style={styles.small}>The rest stays as Pending.</Text>
      </View>
    );
  }
  if (mode === 'date') {
    return (
      <View style={styles.more}>
        <Text style={styles.moreLabel}>When will it come now?</Text>
        <View style={styles.inline}>
          {DATE_CHOICES.map(([label, d]) => <Pill key={label} label={label} active={false} onPress={() => onDate(addDays(d))} />)}
        </View>
        <Button label="Back" size="sm" variant="ghost" onPress={() => setMode('more')} />
      </View>
    );
  }
  return (
    <View style={[styles.more, styles.inline]}>
      <Button label="Part arrived" size="sm" variant="outline" onPress={() => setMode('part')} />
      <Button label="New date" size="sm" variant="outline" onPress={() => setMode('date')} />
      <Button label={sure ? 'Tap again: it won\'t come' : 'It won\'t come'} size="sm" variant="ghost"
        onPress={() => { if (sure) onCancel(); else setSure(true); }} />
    </View>
  );
}

function SelectionBar({ count, left, busy, onReceive, onDate, onClear }: {
  count: number; left: number; busy: string | null; onReceive: () => void; onDate: (d: string) => void; onClear: () => void;
}) {
  const [dates, setDates] = useState(false);
  return (
    <View style={styles.selBar}>
      <View style={styles.inline}>
        <Text style={styles.selCount}>{`${count.toLocaleString()} selected`}</Text>
        {left > 0 ? <Text style={styles.small}>{`${left.toLocaleString()} not selected stay Pending`}</Text> : null}
      </View>
      <View style={styles.inline}>
        <Button label={`Receive ${count.toLocaleString()}`} onPress={onReceive} loading={busy === 'bulk'} leftIcon={<Check size={16} color="#fff" />} />
        <Button label="New date" variant="outline" onPress={() => setDates((v) => !v)} />
        <Pressable onPress={onClear} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear selection" style={styles.clear}>
          <X size={18} color={colors.textSecondary} />
        </Pressable>
      </View>
      {dates ? (
        <View style={styles.inline}>
          {DATE_CHOICES.map(([label, d]) => <Pill key={label} label={label} active={false} onPress={() => { setDates(false); onDate(addDays(d)); }} />)}
        </View>
      ) : null}
    </View>
  );
}

type Scanned = { item: PendingItem; count: number };

/** Scan each box as it comes in. A USB or Bluetooth scanner types into the box; on Android Chrome the camera works too. */
function ScanPanel({ org, onDone, busy }: { org: string; onDone: (lines: { item_id: string; quantity: number }[]) => void; busy: boolean }) {
  const [code, setCode] = useState('');
  const [perBox, setPerBox] = useState('1');
  const [got, setGot] = useState<Record<string, Scanned>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const input = useRef<TextInput>(null);
  const box = Math.max(1, parseInt(perBox.replace(/[^0-9]/g, ''), 10) || 1);
  const canCamera = Platform.OS === 'web' && typeof window !== 'undefined' && 'BarcodeDetector' in window;

  const add = useCallback(async (raw: string) => {
    const c = raw.trim();
    if (!c) return;
    setCode('');
    try {
      const res = await stockApi.pending(org, { q: c, limit: 5 }, true);
      const hit = res.items.find((i) => i.barcode === c || i.sku === c) ?? (res.items.length === 1 ? res.items[0] : undefined);
      if (!hit) { setMsg(`Nothing on the way matches "${c}".`); return; }
      setGot((g) => {
        const cur = g[hit.id]?.count ?? 0;
        const next = Math.min(hit.pending, cur + box);
        setMsg(next === cur ? `${hit.name}: all ${qty(hit.pending, hit.unit)} already scanned.` : `${hit.name}: ${next.toLocaleString()} of ${qty(hit.pending, hit.unit)}`);
        return { ...g, [hit.id]: { item: hit, count: next } };
      });
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not look that up.'); }
    finally { setTimeout(() => input.current?.focus(), 50); }
  }, [org, box]);

  const list = Object.values(got);
  return (
    <Card padding="lg" style={{ gap: spacing.sm, borderWidth: 2, borderColor: BLUE_BG }}>
      <Text style={styles.big}>Scan boxes as they arrive</Text>
      <Text style={styles.small}>Scan each box, or type its barcode and press Enter. Nothing is saved until you tap "Check in what I scanned".</Text>
      <View style={styles.inline}>
        <TextInput ref={input} value={code} onChangeText={setCode} onSubmitEditing={() => add(code)} autoFocus blurOnSubmit={false}
          placeholder="Scan or type a barcode" placeholderTextColor={colors.textSecondary}
          style={[styles.smallInput, { flex: 1, minWidth: 200 }]} accessibilityLabel="Barcode" />
        <Text style={styles.small}>Each box has</Text>
        <TextInput value={perBox} onChangeText={setPerBox} keyboardType="number-pad" style={[styles.smallInput, { width: 70 }]} accessibilityLabel="Items per box" />
        {canCamera ? <Button label={camera ? 'Stop camera' : 'Use camera'} size="sm" variant="outline" leftIcon={<Camera size={15} color={colors.text} />} onPress={() => setCamera((v) => !v)} /> : null}
      </View>
      {camera ? <CameraScanner onCode={add} /> : null}
      {msg ? <Text style={[styles.small, { color: colors.text }]}>{msg}</Text> : null}
      {list.map(({ item, count }) => (
        <View key={item.id} style={styles.scanLine}>
          <Text style={[styles.name, { flex: 1 }]}>{item.name}</Text>
          <Text style={styles.qty}>{`${count.toLocaleString()} of ${qty(item.pending, item.unit)}`}</Text>
          <Pressable onPress={() => setGot((g) => { const n = { ...g }; delete n[item.id]; return n; })} hitSlop={8} accessibilityLabel={`Remove ${item.name}`}>
            <X size={16} color={colors.textSecondary} />
          </Pressable>
        </View>
      ))}
      {list.length ? (
        <Button label={`Check in what I scanned (${list.length.toLocaleString()})`} loading={busy}
          onPress={() => { onDone(list.map((s) => ({ item_id: s.item.id, quantity: s.count }))); setGot({}); setMsg(null); }} />
      ) : null}
    </Card>
  );
}

export function CameraScanner({ onCode }: { onCode: (c: string) => void }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    let last = '';
    let lastAt = 0;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const v = ref.current!;
        v.srcObject = stream;
        await v.play();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const detector = new (window as any).BarcodeDetector();
        const tick = async () => {
          if (stop) return;
          try {
            const found = await detector.detect(v);
            const c = found[0]?.rawValue as string | undefined;
            if (c && (c !== last || Date.now() - lastAt > 1500)) { last = c; lastAt = Date.now(); onCode(c); }
          } catch { /* keep trying */ }
          setTimeout(tick, 250);
        };
        void tick();
      } catch {
        setErr('The camera could not start. Allow camera access, or use a scanner.');
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [onCode]);
  if (err) return <Text style={[styles.small, { color: colors.danger }]}>{err}</Text>;
  return React.createElement('video', { ref, muted: true, playsInline: true, style: { width: '100%', maxWidth: 420, borderRadius: 10, background: '#000' } });
}

const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  link: { color: colors.primary, fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, textDecorationLine: 'underline', paddingHorizontal: 6 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, backgroundColor: colors.surface, minWidth: 240 },
  searchInput: { flex: 1, paddingVertical: 11, fontSize: 15, color: colors.text, outlineStyle: 'none' } as object,
  toast: { backgroundColor: colors.successBg, borderRadius: 10, padding: spacing.md },
  toastBad: { backgroundColor: colors.dangerBg },
  toastText: { color: colors.success, fontSize: fontSizes.md, fontWeight: fontWeights.semibold },
  err: { color: colors.danger, fontSize: fontSizes.sm },
  big: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text },
  small: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  selectRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 },
  selectText: { fontSize: 14, color: colors.text, fontWeight: fontWeights.medium },
  orderHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md, padding: spacing.md, paddingHorizontal: spacing.lg, backgroundColor: colors.surfaceAlt, borderBottomWidth: 1, borderColor: colors.border },
  orderTitle: { fontSize: 16, fontWeight: fontWeights.bold, color: colors.text },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  item: { borderBottomWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.lg, paddingVertical: 10 },
  highlight: { backgroundColor: '#FFF8E6' },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  qty: { fontSize: 14.5, fontWeight: fontWeights.semibold, color: colors.text },
  moreBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 6, paddingVertical: 8 },
  moreText: { fontSize: 13, color: colors.textSecondary },
  check: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' },
  more: { paddingTop: 10, paddingLeft: 34, gap: 8 },
  moreLabel: { fontSize: 14, color: colors.text, fontWeight: fontWeights.medium },
  smallInput: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15, color: colors.text, backgroundColor: colors.surface, minWidth: 90, outlineStyle: 'none' } as object,
  selBar: { gap: 8, padding: spacing.md, borderRadius: 12, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderDark, ...(Platform.OS === 'web' ? { position: 'sticky', bottom: 10, boxShadow: '0 6px 24px rgba(16,24,40,.12)' } : {}) } as object,
  selCount: { fontSize: 16, fontWeight: fontWeights.bold, color: colors.text },
  clear: { padding: 8 },
  scanLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 6, borderBottomWidth: 1, borderColor: colors.border },
});
