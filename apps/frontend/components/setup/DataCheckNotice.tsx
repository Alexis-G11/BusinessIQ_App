import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AlertCircle, ChevronRight } from 'lucide-react-native';
import { useBusiness } from '@/context/BusinessContext';
import { backendAnalyticsApi, type DataCheck } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import { colors, fontSizes, fontWeights, spacing } from '@/theme';

/** A one-line dashboard notice when the shop's records have something to fix. */
export function DataCheckNotice() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const [check, setCheck] = useState<DataCheck | null>(null);

  useEffect(() => {
    if (!currentBusiness) return;
    let alive = true;
    const load = () => backendAnalyticsApi.dataCheck(currentBusiness.id).then((c) => { if (alive) setCheck(c); }).catch(() => undefined);
    load();
    const off = onDataChanged(load);
    return () => { alive = false; off(); };
  }, [currentBusiness?.id]);

  if (!check || check.to_fix === 0) return null;
  const first = check.checks.find((c) => c.status === 'fix');
  return (
    <TouchableOpacity style={styles.box} onPress={() => router.push('/(app)/setup-guide' as any)} accessibilityRole="button">
      <AlertCircle size={20} color={colors.danger} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.title}>
          {check.to_fix === 1 ? '1 thing in your records to fix' : `${check.to_fix} things in your records to fix`}
        </Text>
        {first ? <Text style={styles.detail} numberOfLines={2}>{first.title}. Your numbers are only as right as your records.</Text> : null}
      </View>
      <ChevronRight size={20} color={colors.textSecondary} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md,
    backgroundColor: colors.dangerBg, borderRadius: 12, borderWidth: 1, borderColor: colors.border,
  },
  title: { fontSize: fontSizes.md, fontWeight: fontWeights.semibold, color: colors.text },
  detail: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: 2 },
});
