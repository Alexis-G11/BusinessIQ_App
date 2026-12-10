/**
 * Finding a product at the till without scrolling: best sellers and recently sold first, browse by category,
 * search word by word (spelling mistakes forgiven), scan with the camera, and Enter adds the top result.
 * Each product shows its size, code and category, so similar products can't be confused.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Camera, Search, X } from 'lucide-react-native';
import { backendRequest } from '@/lib/backend';
import { CameraScanner } from '@/components/stock/BuyMore';
import { colors, fontWeights, spacing } from '@/theme';

export interface PosProduct {
  id: string; name: string; sku: string | null; barcode: string | null; unit: string | null; category: string | null;
  selling_price_cents: number; price_currency: string | null; stock_quantity: number; sold_30?: number | null;
}
type View_ = 'top' | 'recent' | 'category';

export function PosPicker({ org, price, onPick, onBarcode }: {
  org: string; price: (p: PosProduct) => string; onPick: (p: PosProduct) => void; onBarcode: (code: string) => void;
}) {
  const [q, setQ] = useState('');
  const [view, setView] = useState<View_>('top');
  const [cats, setCats] = useState<{ id: string; name: string; count: number }[]>([]);
  const [cat, setCat] = useState<{ id: string; name: string } | null>(null);
  const [items, setItems] = useState<PosProduct[] | null>(null);
  const [close, setClose] = useState(false);
  const [scan, setScan] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const input = useRef<TextInput>(null);

  useEffect(() => { backendRequest<{ items: typeof cats }>('/pos/categories', { organizationId: org }).then((r) => setCats(r.items)).catch(() => undefined); }, [org]);
  useEffect(() => {
    let alive = true;
    const s = q.trim();
    const path = s ? `/pos/products?q=${encodeURIComponent(s)}&limit=40${cat ? `&category_id=${cat.id}` : ''}`
      : view === 'category' && cat ? `/pos/products?category_id=${cat.id}&limit=200`
        : `/pos/products?mode=${view === 'recent' ? 'recent' : 'top'}&limit=24`;
    const h = setTimeout(() => {
      backendRequest<{ items: PosProduct[]; close?: boolean }>(path, { organizationId: org, fresh: true })
        .then((r) => { if (alive) { setItems(r.items); setClose(!!r.close); } }).catch(() => undefined);
    }, s ? 200 : 0);
    return () => { alive = false; clearTimeout(h); };
  }, [org, q, view, cat]);

  const pick = (p: PosProduct) => {
    onPick(p);
    setFlash(`${p.name} added`);
    setTimeout(() => setFlash(null), 1200);
  };
  const submit = () => {
    const s = q.trim();
    if (!s) return;
    // A long number is a barcode from a scanner; otherwise Enter adds the first product shown.
    if (/^\d{6,}$/.test(s)) onBarcode(s);
    else if (items?.length) pick(items[0]);
    setQ('');
    input.current?.focus();
  };

  const searching = q.trim().length > 0;
  return (
    <View style={{ gap: spacing.sm }}>
      <View style={styles.searchRow}>
        <View style={styles.search}>
          <Search size={18} color={colors.textSecondary} />
          <TextInput ref={input} value={q} onChangeText={setQ} onSubmitEditing={submit} blurOnSubmit={false} returnKeyType="done"
            placeholder="Type a name, size or code (Enter adds it)" placeholderTextColor={colors.textSecondary}
            style={styles.input} autoFocus accessibilityLabel="Find a product or scan a barcode" />
          {q ? <Pressable onPress={() => setQ('')} accessibilityLabel="Clear"><X size={16} color={colors.textSecondary} /></Pressable> : null}
        </View>
        {Platform.OS === 'web' ? (
          <Pressable onPress={() => setScan((v) => !v)} style={[styles.scanBtn, scan && styles.scanOn]} accessibilityLabel="Scan a barcode with the camera">
            <Camera size={20} color={scan ? '#fff' : colors.text} />
            <Text style={[styles.scanText, scan && { color: '#fff' }]}>Scan</Text>
          </Pressable>
        ) : null}
      </View>
      {scan ? <CameraScanner onCode={(c) => { setScan(false); onBarcode(c); }} /> : null}

      {!searching ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          <Chip label="Best sellers" on={view === 'top'} onPress={() => { setView('top'); setCat(null); }} />
          <Chip label="Sold recently" on={view === 'recent'} onPress={() => { setView('recent'); setCat(null); }} />
          {cats.map((c) => (
            <Chip key={c.id} label={`${c.name} (${c.count})`} on={cat?.id === c.id}
              onPress={() => { setView('category'); setCat({ id: c.id, name: c.name }); }} />
          ))}
        </ScrollView>
      ) : cat ? (
        <Pressable onPress={() => setCat(null)}><Text style={styles.small}>{`Searching in ${cat.name} only · tap to search everything`}</Text></Pressable>
      ) : null}

      {flash ? <Text style={styles.flash}>{flash}</Text> : null}
      {close && items?.length ? <Text style={styles.small}>No exact match. Did you mean one of these?</Text> : null}
      {items && !items.length ? (
        <Text style={styles.small}>
          {searching ? 'No product found. Check the spelling, try fewer words, or scan the barcode.'
            : view === 'category' ? 'No products in this category.' : 'Nothing sold in the last 30 days yet. Search above or pick a category.'}
        </Text>
      ) : null}
      <View style={styles.grid}>
        {(items ?? []).map((p) => {
          const out = p.stock_quantity <= 0;
          return (
            <Pressable key={p.id} onPress={() => pick(p)} style={({ pressed }) => [styles.tile, pressed && { backgroundColor: '#EAF7EF' }]}
              accessibilityRole="button" accessibilityLabel={`Add ${p.name}`}>
              <Text style={styles.name} numberOfLines={2}>{p.name}</Text>
              <Text style={styles.detail} numberOfLines={1}>
                {[p.category, p.sku ? `Code ${p.sku}` : null, p.barcode ? `…${p.barcode.slice(-4)}` : null].filter(Boolean).join(' · ')}
              </Text>
              <View style={styles.tileFoot}>
                <Text style={styles.price}>{price(p)}</Text>
                <Text style={[styles.stock, out && { color: '#B42318' }]}>{out ? 'Out of stock' : `${p.stock_quantity.toLocaleString()} ${p.unit ?? ''}`.trim()}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, on && styles.chipOn]}>
      <Text style={[styles.chipText, on && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row', gap: spacing.sm },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.surface, borderWidth: 2, borderColor: colors.primary, borderRadius: 12, paddingHorizontal: 12, minHeight: 52 },
  input: { flex: 1, fontSize: 16, color: colors.text, outlineStyle: 'none' } as object,
  scanBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  scanOn: { backgroundColor: colors.text, borderColor: colors.text },
  scanText: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  chips: { flexDirection: 'row', gap: 6, paddingBottom: 2 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.text, borderColor: colors.text },
  chipText: { fontSize: 14, color: colors.text },
  small: { fontSize: 13, color: colors.textSecondary },
  flash: { fontSize: 13.5, color: colors.success, fontWeight: fontWeights.semibold },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tile: { flexGrow: 1, flexBasis: 200, maxWidth: 320, minHeight: 96, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, gap: 4, justifyContent: 'space-between' },
  name: { fontSize: 15, fontWeight: fontWeights.semibold, color: colors.text },
  detail: { fontSize: 12, color: colors.textSecondary },
  tileFoot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 },
  price: { fontSize: 15.5, fontWeight: fontWeights.bold, color: colors.primary },
  stock: { fontSize: 12, color: colors.textSecondary },
});
