import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronRight, Lock, Package, Sparkles, Upload } from 'lucide-react-native';
import { Card } from '@/components/ui/Card';
import { useBusiness } from '@/context/BusinessContext';
import { usePlan } from '@/lib/plans';
import { colors, spacing, fontSizes, fontWeights, radius } from '@/theme';

/** The ways to add products. Kept to these on purpose, so nobody has to think about which to use. */
export default function AddProductChooserScreen() {
  const router = useRouter();
  const { currentBusiness } = useBusiness();
  const plan = usePlan(currentBusiness?.id);
  const aiAllowed = plan.has('ai_products');

  const options = [
    {
      id: 'one',
      title: 'Add one product',
      desc: 'Type the name, price and how many you have. Works with a barcode scanner too.',
      Icon: Package,
      route: '/(app)/products/new',
      locked: false,
    },
    {
      id: 'upload',
      title: 'Add a list of products',
      desc: 'Type your products here, one on each line, or upload a list from Excel, Word or PDF. You check it before anything is saved.',
      Icon: Upload,
      route: '/(app)/products/import',
      locked: false,
    },
    {
      id: 'ai',
      title: 'Tell the AI your products',
      desc: aiAllowed
        ? 'Just write or say what you have, like “100 bags of rice, bought at 20, sell at 27”. The AI makes the list for you.'
        : 'Write or say what you have and the AI makes the list. Part of Full Business.',
      Icon: Sparkles,
      route: aiAllowed ? '/(app)/products/ai' : '/(app)/billing',
      locked: !aiAllowed,
    },
  ];

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text style={styles.pageTitle}>Add products</Text>
        <Text style={styles.pageSubtitle}>Choose the easiest way for you.</Text>
      </View>

      {options.map(({ id, title, desc, Icon, route, locked }) => (
        <TouchableOpacity key={id} onPress={() => router.push(route as never)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={title}>
          <Card style={[styles.optionCard, locked && styles.locked]}>
            <View style={[styles.optionIconWrap, id === 'ai' && !locked && styles.aiIcon]}>
              <Icon size={28} color={id === 'ai' && !locked ? '#fff' : colors.primary} strokeWidth={2} />
            </View>
            <View style={styles.optionBody}>
              <View style={styles.titleRow}>
                <Text style={styles.optionTitle}>{title}</Text>
                {locked ? <View style={styles.planTag}><Lock size={11} color={colors.textSecondary} /><Text style={styles.planText}>Growth</Text></View> : null}
              </View>
              <Text style={styles.optionDesc}>{desc}</Text>
            </View>
            <ChevronRight size={22} color={colors.textSecondary} />
          </Card>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background } as any,
  content: { padding: spacing.xl, gap: spacing.lg, maxWidth: 680, width: '100%' } as any,
  header: { marginBottom: spacing.sm } as any,
  pageTitle: { fontSize: fontSizes.xxl, fontWeight: fontWeights.bold, color: colors.text } as any,
  pageSubtitle: { fontWeight: fontWeights.semibold, fontSize: fontSizes.md, color: colors.text, marginTop: 4 } as any,
  optionCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, padding: spacing.lg } as any,
  locked: { opacity: 0.75 } as any,
  optionIconWrap: { width: 60, height: 60, borderRadius: radius.lg, backgroundColor: colors.mint, alignItems: 'center', justifyContent: 'center' } as any,
  aiIcon: { backgroundColor: colors.primary } as any,
  optionBody: { flex: 1 } as any,
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' } as any,
  optionTitle: { fontSize: fontSizes.lg, fontWeight: fontWeights.semibold, color: colors.text } as any,
  planTag: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.surfaceAlt, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 } as any,
  planText: { fontSize: 11, fontWeight: fontWeights.semibold, color: colors.textSecondary } as any,
  optionDesc: { fontSize: fontSizes.sm, color: colors.textSecondary, marginTop: 4, lineHeight: 20 } as any,
});
