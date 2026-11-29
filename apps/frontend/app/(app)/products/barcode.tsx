import React, { useState, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { useBusiness } from '@/context/BusinessContext';
import { productApi, productFromBackend } from '@/lib/api';
import { backendProductApi, createIdempotencyKey } from '@/lib/backend';
import { AddStockPanel } from '@/components/products/ScanHelpers';
import { useContacts } from '@/hooks/useBusinessData';
import type { Product } from '@/types';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { MoneyInput, parseAmount } from '@/components/ui/MoneyInput';
import { colors, spacing, fontSizes, fontWeights, radius } from '@/theme';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { ScanLine, Keyboard, Check, CameraOff } from 'lucide-react-native';

export default function BarcodeAddScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [permission, requestPermission] = useCameraPermissions();
  const [mode, setMode] = useState<'scan' | 'manual' | 'hid'>('scan');
  const [scanned, setScanned] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cameraRef = useRef<CameraView>(null);
  const idempotencyKey = useRef(createIdempotencyKey());

  const [form, setForm] = useState({
    name: '',
    sku: '',
    cost_price: '',
    selling_price: '',
    stock_quantity: '',
    reorder_threshold: '',
    unit: 'piece',
  });
  const decimals = currentBusiness?.currency_exponent ?? 2;
  const [existing, setExisting] = useState<Product | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { data: suppliers } = useContacts('supplier');

  // A barcode that's already a product means a delivery, not a new product.
  const checkExisting = async (code: string) => {
    if (!currentBusiness || !code.trim()) return false;
    try {
      const found = productFromBackend(await backendProductApi.lookup(currentBusiness.id, code.trim()), currentBusiness.id);
      setExisting(found);
      setDone(null);
      return true;
    } catch {
      setExisting(null);
      return false;
    }
  };
  const scanAgain = () => {
    setExisting(null);
    setBarcode('');
    setScanned(false);
    setError(null);
  };
  const currencyCode = (currentBusiness?.currency ?? '').toUpperCase();

  const update = (key: string, value: string) => {
    idempotencyKey.current = createIdempotencyKey();
    setForm((f) => ({ ...f, [key]: value }));
  };

  const handleBarCodeScanned = (data: { data: string }) => {
    setScanned(true);
    setBarcode(data.data);
    idempotencyKey.current = createIdempotencyKey();
    void checkExisting(data.data).then((found) => { if (!found) setMode('manual'); });
  };

  const handleHidScan = (value: string) => {
    const scannedValue = value.trim();
    if (!scannedValue) return;
    setBarcode(scannedValue);
    setScanned(true);
    idempotencyKey.current = createIdempotencyKey();
    void checkExisting(scannedValue).then((found) => { if (!found) setMode('manual'); });
  };

  const handleSave = async () => {
    if (!currentBusiness) return;
    if (!barcode.trim()) { setError('Barcode is required.'); return; }
    if (!form.name.trim()) { setError('Product name is required.'); return; }
    if (!form.selling_price || !(parseAmount(form.selling_price) > 0)) { setError('Selling price must be greater than 0.'); return; }

    setLoading(true);
    setError(null);

    try {
      await productApi.create(currentBusiness.id, {
        name: form.name.trim(),
        sku: form.sku.trim() || null,
        barcode: barcode.trim(),
        cost_price: parseAmount(form.cost_price || '0') || 0,
        selling_price: parseAmount(form.selling_price),
        stock_quantity: Number(form.stock_quantity) || 0,
        reorder_threshold: form.reorder_threshold === '' ? 5 : Number(form.reorder_threshold) || 0,
        unit: form.unit.trim() || 'piece',
      }, idempotencyKey.current, currentBusiness.currency_exponent);
      router.replace('/(app)/products');
    } catch (e) {
      setLoading(false);
      // Typed a barcode that already exists: offer to add stock instead.
      if (await checkExisting(barcode)) return;
      setError(e instanceof Error ? e.message : 'Failed to create product');
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>Add via Barcode</Text>
        <Text style={styles.pageSubtitle}>Scan a barcode or enter it manually</Text>
      </View>

      {error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      {done && !existing && (
        <View style={styles.doneBox}>
          <Check size={16} color={colors.success} />
          <Text style={styles.doneText}>{done}</Text>
        </View>
      )}

      {existing && currentBusiness ? (
        <AddStockPanel
          product={existing}
          business={currentBusiness}
          suppliers={suppliers.map((c) => ({ id: c.id, name: c.name }))}
          onDone={(msg) => { setDone(msg); scanAgain(); }}
          onCancel={scanAgain}
        />
      ) : (<>
      {/* Mode toggle */}
      <View style={styles.modeToggle}>
        <TouchableOpacity
          onPress={() => { setScanned(false); setMode('scan'); }}
          style={[styles.modeBtn, mode === 'scan' && styles.modeBtnActive]}
        >
          <ScanLine size={18} color={mode === 'scan' ? colors.textInverse : colors.textSecondary} />
          <Text style={[styles.modeLabel, mode === 'scan' && styles.modeLabelActive]}>Scan Camera</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setMode('manual')}
          style={[styles.modeBtn, mode === 'manual' && styles.modeBtnActive]}
        >
          <Keyboard size={18} color={mode === 'manual' ? colors.textInverse : colors.textSecondary} />
          <Text style={[styles.modeLabel, mode === 'manual' && styles.modeLabelActive]}>Enter Manually</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => { setScanned(false); setBarcode(''); setMode('hid'); }}
          style={[styles.modeBtn, mode === 'hid' && styles.modeBtnActive]}
          accessibilityRole="button"
          accessibilityLabel="Use USB or Bluetooth barcode scanner"
        >
          <Keyboard size={18} color={mode === 'hid' ? colors.textInverse : colors.textSecondary} />
          <Text style={[styles.modeLabel, mode === 'hid' && styles.modeLabelActive]}>USB / Bluetooth</Text>
        </TouchableOpacity>
      </View>

      {mode === 'hid' && <Card>
        <Text style={styles.sectionLabel}>Keyboard scanner</Text>
        <Text style={styles.webCameraText}>Connect a USB scanner or pair a Bluetooth scanner in your device settings. Keep this field focused and configure the scanner to send Enter after each barcode.</Text>
        <Input
          label="Scan barcode"
          value={barcode}
          onChangeText={(value) => setBarcode(value)}
          onSubmitEditing={handleHidScan}
          autoFocus
          returnKeyType="done"
          blurOnSubmit={false}
          placeholder="Scan here; Enter completes the scan"
        />
      </Card>}

      {/* Barcode field — always visible */}
      {mode === 'manual' && (
        <Card>
          <Input
            label="Barcode *"
            value={barcode}
            onChangeText={(value) => {
              idempotencyKey.current = createIdempotencyKey();
              setBarcode(value);
            }}
            placeholder="e.g. 8901234567890"
            hint="Letters, digits, and standard barcode characters are supported."
          />
        </Card>
      )}

      {/* Camera scanner */}
      {mode === 'scan' && Platform.OS === 'web' && (
        <Card style={styles.webCameraPlaceholder}>
          <CameraOff size={32} color={colors.textSecondary} />
          <Text style={styles.webCameraText}>Camera scanning is available on mobile devices.</Text>
          <Button label="Enter Barcode Manually" variant="outline" onPress={() => setMode('manual')} />
        </Card>
      )}

      {mode === 'scan' && Platform.OS !== 'web' && (
        <View style={styles.cameraWrap}>
          {!permission ? (
            <Text style={styles.muted}>Requesting camera permission...</Text>
          ) : !permission.granted ? (
            <View style={styles.permissionBox}>
              <Text style={styles.permissionText}>Camera access is needed to scan barcodes.</Text>
              <Button label="Grant Permission" onPress={requestPermission} />
            </View>
          ) : (
            <CameraView
              ref={cameraRef}
              style={styles.camera}
              facing="back"
              onBarcodeScanned={scanned ? undefined : handleBarCodeScanned}
            />
          )}
          {scanned && barcode && (
            <View style={styles.scannedBadge}>
              <Check size={16} color={colors.textInverse} />
              <Text style={styles.scannedText}>Scanned: {barcode}</Text>
            </View>
          )}
        </View>
      )}

      {/* Product details form — appears after scan or in manual mode */}
      {(barcode || mode === 'manual') && (
        <Card>
          <Text style={styles.sectionLabel}>Product Details</Text>
          <Input label="Product name *" value={form.name} onChangeText={(v) => update('name', v)} placeholder="e.g. Energy Drink" />
          <Input label="SKU" value={form.sku} onChangeText={(v) => update('sku', v)} placeholder="SKU-007" />
          <View style={styles.row}>
            <View style={styles.halfInput}>
              <MoneyInput label="Cost price" value={form.cost_price} onChangeText={(v) => update('cost_price', v)} decimals={decimals} currency={currencyCode} hint="What you pay your supplier" />
            </View>
            <View style={styles.halfInput}>
              <MoneyInput label="Selling price *" value={form.selling_price} onChangeText={(v) => update('selling_price', v)} decimals={decimals} currency={currencyCode} hint={`Customers pay this, in ${currencyCode}`} />
            </View>
          </View>
          <View style={styles.row}>
            <View style={styles.halfInput}>
              <Input label="Stock on hand" value={form.stock_quantity} onChangeText={(v) => update('stock_quantity', v.replace(/[^\d]/g, ''))} placeholder="0" keyboardType="number-pad" hint="How many you have right now" />
            </View>
            <View style={styles.halfInput}>
              <Input label="Low-stock alert at" value={form.reorder_threshold} onChangeText={(v) => update('reorder_threshold', v.replace(/[^\d]/g, ''))} placeholder="5" keyboardType="number-pad" hint="Warn me when stock falls to this" />
            </View>
          </View>
          <Input label="Unit" value={form.unit} onChangeText={(v) => update('unit', v)} placeholder="piece, kg, litre…" />
          <Text style={styles.stockHint}>Stock on hand is recorded in your books as opening stock at the cost price. Later deliveries go through Purchases.</Text>

          <View style={styles.buttonRow}>
            <Button label="Cancel" variant="outline" onPress={() => router.back()} />
            <Button label="Save Product" onPress={handleSave} loading={loading} style={{ flex: 1 }} />
          </View>
        </Card>
      )}
      </>)}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 720 } as any,
  header: { marginBottom: spacing.sm } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  pageSubtitle: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: 4 } as any,
  errorBox: { backgroundColor: colors.dangerBg, borderRadius: 8, padding: spacing.md } as any,
  errorText: { color: colors.danger, fontSize: fontSizes.sm } as any,

  modeToggle: { flexDirection: 'row', gap: spacing.sm } as any,
  modeBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm,
    paddingVertical: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border,
  } as any,
  modeBtnActive: { backgroundColor: colors.blue, borderColor: colors.blue } as any,
  modeLabel: { fontSize: fontSizes.sm, color: colors.textSecondary, fontWeight: fontWeights.medium } as any,
  modeLabelActive: { color: colors.textInverse, fontWeight: fontWeights.semibold } as any,

  webCameraPlaceholder: { alignItems: 'center', gap: spacing.md, padding: spacing.xxl } as any,
  webCameraText: { fontSize: fontSizes.sm, color: colors.textSecondary, textAlign: 'center' } as any,

  cameraWrap: { borderRadius: radius.lg, overflow: 'hidden', minHeight: 300 } as any,
  camera: { flex: 1, minHeight: 300 } as any,
  permissionBox: { padding: spacing.xl, alignItems: 'center', gap: spacing.md } as any,
  permissionText: { fontSize: fontSizes.sm, color: colors.textSecondary, textAlign: 'center' } as any,
  scannedBadge: {
    position: 'absolute', bottom: spacing.md, left: spacing.md,
    flexDirection: 'row', alignItems: 'center', gap: spacing.xs,
    backgroundColor: colors.success, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderRadius: radius.pill,
  } as any,
  scannedText: { color: colors.textInverse, fontSize: fontSizes.sm, fontWeight: fontWeights.semibold } as any,

  muted: { color: colors.textSecondary, fontSize: fontSizes.md, textAlign: 'center', padding: spacing.xl } as any,
  sectionLabel: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.textSecondary, marginBottom: spacing.md } as any,
  row: { flexDirection: 'row', gap: spacing.md } as any,
  halfInput: { flex: 1 } as any,
  buttonRow: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg } as any,
  stockHint: { fontSize: fontSizes.xs, color: colors.textSecondary, marginBottom: spacing.md } as any,
  doneBox: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center', backgroundColor: colors.successBg, padding: spacing.md, borderRadius: 8, marginBottom: spacing.md } as any,
  doneText: { flex: 1, fontSize: fontSizes.sm, color: colors.text } as any,
});
