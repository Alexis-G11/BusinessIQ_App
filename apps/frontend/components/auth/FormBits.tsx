import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { passwordChecks } from '@/lib/locales';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

export function PasswordChecklist({ password }: { password: string }) {
  if (!password) return null;
  return (
    <View style={styles.checklist}>
      {passwordChecks(password).map((c) => (
        <View key={c.label} style={styles.checkRow}>
          <View style={[styles.checkIcon, c.ok && styles.checkIconOk]}>
            {c.ok ? <Check size={11} color={colors.textInverse} strokeWidth={3} /> : null}
          </View>
          <Text style={[styles.checkText, c.ok && { color: colors.primaryDark }]}>{c.label}</Text>
        </View>
      ))}
    </View>
  );
}

export function Checkbox({ checked, onToggle, children }: { checked: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <TouchableOpacity
      style={styles.termsRow}
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <View style={[styles.box, checked && styles.boxChecked]}>
        {checked ? <Check size={13} color={colors.textInverse} strokeWidth={3} /> : null}
      </View>
      <Text style={styles.termsText}>{children}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  checklist: { marginTop: -spacing.sm, marginBottom: spacing.lg, gap: 6 } as any,
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm } as any,
  checkIcon: { width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: colors.borderDark, alignItems: 'center', justifyContent: 'center' } as any,
  checkIconOk: { backgroundColor: colors.primary, borderColor: colors.primary } as any,
  checkText: { fontSize: fontSizes.xs, color: colors.textSecondary } as any,
  termsRow: { flexDirection: 'row', alignItems: 'flex-start', marginVertical: spacing.md, gap: spacing.sm } as any,
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 2, borderColor: colors.borderDark, marginTop: 1, alignItems: 'center', justifyContent: 'center' } as any,
  boxChecked: { backgroundColor: colors.primary, borderColor: colors.primary } as any,
  termsText: { flex: 1, fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: 20 } as any,
});
