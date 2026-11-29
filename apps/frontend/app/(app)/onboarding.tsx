import React, { useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import Svg, { Rect } from 'react-native-svg';
import { useBusiness } from '@/context/BusinessContext';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PhoneInput } from '@/components/ui/PhoneInput';
import { SearchPicker, type PickerItem } from '@/components/ui/SearchPicker';
import { COUNTRIES, deviceTimezone, findCountry, guessCountry } from '@/lib/countries';
import { CURRENCIES, findCurrency } from '@/lib/currencies';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const INDUSTRIES = [
  'Retail', 'Wholesale', 'Food & Beverage', 'Restaurant', 'Manufacturing', 'Services',
  'Health & Beauty', 'Pharmacy', 'Construction', 'Agriculture', 'Transport', 'Technology', 'Other',
];
const SIZES = [
  { key: 'micro', label: 'Just me or up to 9 people' },
  { key: 'small', label: '10–49 people' },
  { key: 'medium', label: '50 or more' },
] as const;

const COUNTRY_ITEMS: PickerItem[] = COUNTRIES.map((c) => ({ key: c.code, label: c.name, leading: c.flag }));
const CURRENCY_ITEMS: PickerItem[] = CURRENCIES.map((c) => ({
  key: c.code,
  label: c.name,
  detail: c.code,
}));

function timezoneItems(): PickerItem[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch { /* older engines */ }
  if (!zones.length) zones = Array.from(new Set(['UTC', ...COUNTRIES.map((c) => c.timezone)])).sort();
  return zones.map((z) => ({ key: z, label: z.replace(/_/g, ' ') }));
}

/**
 * First screen after sign-in for someone without a business (and the "Add a
 * business" screen later). Country picks sensible defaults; currency and
 * timezone can be changed before creating. Currency is permanent afterwards.
 */
export default function BusinessSetupScreen() {
  const router = useRouter();
  const { createBusiness, businesses } = useBusiness();
  const { profile } = useAuth();
  const firstBusiness = businesses.length === 0;
  const guessed = useMemo(() => guessCountry(), []);
  const timezones = useMemo(timezoneItems, []);

  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '',
    legal_name: '',
    industry: '',
    business_size: '' as '' | 'micro' | 'small' | 'medium',
    country: guessed?.code ?? '',
    currency: guessed?.currency ?? '',
    timezone: deviceTimezone(),
    phone: '',
    email: '',
    address: '',
    tax_id: '',
  });
  const update = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  const currency = findCurrency(form.currency);

  const next = () => {
    setError(null);
    if (step === 0 && form.name.trim().length < 2) return setError('Enter your business name.');
    if (step === 1) {
      if (!form.country) return setError('Choose the country where the business operates.');
      if (!form.currency) return setError('Choose the currency you keep your books in.');
      if (!form.timezone) return setError('Choose your timezone.');
    }
    setStep((s) => s + 1);
  };

  const handleCreate = async () => {
    setLoading(true);
    setError(null);
    try {
      await createBusiness({
        name: form.name.trim(),
        legal_name: form.legal_name.trim() || null,
        industry: form.industry || null,
        business_size: form.business_size || null,
        business_type: 'sole_proprietor',
        country: form.country,
        currency: form.currency,
        timezone: form.timezone,
        phone: form.phone || null,
        email: form.email.trim() || null,
        address: form.address.trim() || null,
        tax_id: form.tax_id.trim() || null,
      });
      router.replace('/(app)');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the business. Try again.');
    } finally {
      setLoading(false);
    }
  };

  const firstName = profile?.full_name?.split(' ')[0];

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.wrap}>
          <View style={styles.brandMark}>
            <Svg width={20} height={20} viewBox="0 0 18 18">
              <Rect x={1} y={10} width={4} height={7} rx={1} fill={colors.textInverse} />
              <Rect x={7} y={6} width={4} height={11} rx={1} fill={colors.textInverse} />
              <Rect x={13} y={1} width={4} height={16} rx={1} fill={colors.live} />
            </Svg>
          </View>
          <Text style={styles.title}>
            {firstBusiness ? `Welcome${firstName ? `, ${firstName}` : ''}. Let’s set up your business.` : 'Add another business'}
          </Text>
          <Text style={styles.subtitle}>
            {['About the business', 'Currency and location', 'Contact details (optional)'][step]} · step {step + 1} of 3
          </Text>
          <View style={styles.progress}>
            {[0, 1, 2].map((i) => <View key={i} style={[styles.progressBar, i <= step && styles.progressBarOn]} />)}
          </View>

          {error && <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View>}

          {step === 0 && (
            <View>
              <Input label="Business name" value={form.name} onChangeText={(v) => update('name', v)} placeholder="The name customers know you by" autoCapitalize="words" />
              <Input label="Registered name (optional)" value={form.legal_name} onChangeText={(v) => update('legal_name', v)} placeholder="If different, as on your registration documents" autoCapitalize="words" />
              <Text style={styles.label}>What does the business do?</Text>
              <View style={styles.chips}>
                {INDUSTRIES.map((ind) => (
                  <Chip key={ind} label={ind} selected={form.industry === ind} onPress={() => update('industry', form.industry === ind ? '' : ind)} />
                ))}
              </View>
              <Text style={styles.label}>How many people work there?</Text>
              <View style={styles.chips}>
                {SIZES.map((s) => (
                  <Chip key={s.key} label={s.label} selected={form.business_size === s.key} onPress={() => update('business_size', form.business_size === s.key ? '' : s.key)} />
                ))}
              </View>
              <Button label="Continue" onPress={next} fullWidth size="lg" />
            </View>
          )}

          {step === 1 && (
            <View>
              <SearchPicker
                label="Country"
                value={form.country || null}
                items={COUNTRY_ITEMS}
                placeholder="Choose a country"
                searchPlaceholder="Search countries"
                onChange={(code) => {
                  const c = findCountry(code);
                  setForm((f) => ({
                    ...f,
                    country: code,
                    currency: c && findCurrency(c.currency) ? c.currency : f.currency,
                    timezone: c?.timezone ?? f.timezone,
                  }));
                }}
              />
              <SearchPicker
                label="Currency for your books"
                value={form.currency || null}
                items={CURRENCY_ITEMS}
                placeholder="Choose a currency"
                searchPlaceholder="Search currencies, e.g. USD or euro"
                renderValue={(item) => `${item.detail} · ${item.label}`}
                onChange={(code) => update('currency', code)}
                hint={currency
                  ? `Prices and reports will be in ${currency.code}${currency.decimals === 0 ? ', in whole numbers (this currency has no cents)' : ', with 2 decimal places'}. This can’t be changed later.`
                  : 'All prices, sales and reports will use this currency. It can’t be changed later.'}
              />
              <SearchPicker
                label="Timezone"
                value={form.timezone || null}
                items={timezones}
                placeholder="Choose a timezone"
                searchPlaceholder="Search, e.g. London or Lagos"
                onChange={(tz) => update('timezone', tz)}
                hint="Decides which day each sale belongs to in your reports."
              />
              <View style={styles.row}>
                <Button label="Back" variant="outline" size="lg" onPress={() => { setError(null); setStep(0); }} />
                <Button label="Continue" size="lg" onPress={next} style={{ flex: 1 }} />
              </View>
            </View>
          )}

          {step === 2 && (
            <View>
              <PhoneInput label="Business phone" value={form.phone} onChange={(v) => update('phone', v)} defaultCountry={form.country} />
              <Input label="Business email" value={form.email} onChangeText={(v) => update('email', v)} placeholder="Shown on receipts and invoices" keyboardType="email-address" />
              <Input label="Address" value={form.address} onChangeText={(v) => update('address', v)} placeholder="Street, city" />
              <Input label="Tax ID" value={form.tax_id} onChangeText={(v) => update('tax_id', v)} placeholder="Your tax or VAT number" />
              <View style={styles.row}>
                <Button label="Back" variant="outline" size="lg" onPress={() => { setError(null); setStep(1); }} />
                <Button label="Create business" size="lg" loading={loading} onPress={handleCreate} style={{ flex: 1 }} />
              </View>
              <Text style={styles.note}>You can fill these in later under Settings → Business profile.</Text>
            </View>
          )}

          {!firstBusiness && (
            <TouchableOpacity style={styles.cancel} onPress={() => router.back()} accessibilityRole="button">
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.chip, selected && styles.chipSelected]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text style={[styles.chipLabel, selected && styles.chipLabelSelected]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background } as any,
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl } as any,
  wrap: { width: '100%', maxWidth: 520, backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: spacing.xxl } as any,
  brandMark: { width: 40, height: 40, borderRadius: 10, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.lg } as any,
  title: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text, letterSpacing: -0.6, lineHeight: 34 } as any,
  subtitle: { fontSize: fontSizes.md, color: colors.textSecondary, marginTop: spacing.xs } as any,
  progress: { flexDirection: 'row', gap: 6, marginTop: spacing.lg, marginBottom: spacing.xl } as any,
  progressBar: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.surfaceAlt } as any,
  progressBarOn: { backgroundColor: colors.primary } as any,
  errorBox: { backgroundColor: colors.dangerBg, borderRadius: 8, padding: spacing.md, marginBottom: spacing.md } as any,
  errorText: { color: colors.danger, fontSize: fontSizes.sm } as any,
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.medium, color: colors.text, marginBottom: spacing.sm } as any,
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg } as any,
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface } as any,
  chipSelected: { backgroundColor: colors.ink, borderColor: colors.ink } as any,
  chipLabel: { fontSize: fontSizes.sm, color: colors.text } as any,
  chipLabelSelected: { color: colors.textInverse, fontWeight: fontWeights.semibold } as any,
  row: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm } as any,
  note: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: spacing.md, textAlign: 'center' } as any,
  cancel: { alignSelf: 'center', marginTop: spacing.lg, padding: spacing.xs } as any,
  cancelText: { color: colors.textSecondary, fontSize: fontSizes.sm, textDecorationLine: 'underline' } as any,
});
