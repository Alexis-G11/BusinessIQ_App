import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { SearchPicker, type PickerItem } from '@/components/ui/SearchPicker';
import { COUNTRIES, type Country, guessCountry } from '@/lib/countries';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

const ITEMS: PickerItem[] = COUNTRIES.map((c) => ({ key: c.code, label: c.name, detail: c.dial, leading: c.flag }));

/** Split "+250788123456" into its country and national number (longest calling code wins). */
function split(value: string): { country?: Country; national: string } {
  const digits = value.replace(/[^\d+]/g, '');
  if (!digits.startsWith('+')) return { national: digits };
  const match = [...COUNTRIES]
    .sort((a, b) => b.dial.length - a.dial.length)
    .find((c) => digits.startsWith(c.dial));
  return match ? { country: match, national: digits.slice(match.dial.length) } : { national: digits.slice(1) };
}

/**
 * Phone number with a searchable country-code dropdown covering every country.
 * Emits the full international number, e.g. "+447700900123".
 */
export function PhoneInput({
  label = 'Mobile number',
  value,
  onChange,
  hint,
  defaultCountry,
}: {
  label?: string;
  value: string;
  onChange: (international: string) => void;
  hint?: string;
  defaultCountry?: string;
}) {
  const initial = useMemo(() => split(value), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [country, setCountry] = useState<Country | undefined>(
    initial.country ?? COUNTRIES.find((c) => c.code === defaultCountry) ?? guessCountry(),
  );
  const [national, setNational] = useState(initial.national);

  const emit = (c: Country | undefined, n: string) => {
    const clean = n.replace(/[^\d]/g, '').replace(/^0+/, ''); // drop the local trunk "0"
    onChange(c && clean ? `${c.dial}${clean}` : clean ? `+${clean}` : '');
  };

  return (
    <View style={styles.group}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        <View style={styles.code}>
          <SearchPicker
            compact
            value={country?.code ?? null}
            items={ITEMS}
            placeholder="Code"
            label="Country code"
            searchPlaceholder="Search country or code"
            renderValue={(item) => `${item.leading ?? ''} ${item.detail ?? ''}`}
            onChange={(code) => {
              const next = COUNTRIES.find((c) => c.code === code);
              setCountry(next);
              emit(next, national);
            }}
          />
        </View>
        <TextInput
          style={styles.input}
          value={national}
          onChangeText={(text) => {
            const pasted = split(text);
            if (text.trim().startsWith('+') && pasted.country) {
              setCountry(pasted.country);
              setNational(pasted.national);
              emit(pasted.country, pasted.national);
              return;
            }
            setNational(text);
            emit(country, text);
          }}
          placeholder="Phone number"
          placeholderTextColor={colors.textSecondary}
          keyboardType="phone-pad"
          autoComplete="tel"
          accessibilityLabel={`${label} without country code`}
        />
      </View>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { marginBottom: spacing.lg } as any,
  label: { fontSize: fontSizes.sm, fontWeight: fontWeights.medium, color: colors.text, marginBottom: spacing.sm } as any,
  row: { flexDirection: 'row', gap: spacing.sm } as any,
  code: { width: 118 } as any,
  input: {
    flex: 1, minWidth: 0, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: spacing.md,
    minHeight: 48, fontSize: fontSizes.md, color: colors.text, backgroundColor: colors.surface, outlineStyle: 'none',
    fontVariant: ['tabular-nums'],
  } as any,
  hint: { fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: 6 } as any,
});
