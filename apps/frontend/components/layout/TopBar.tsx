import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Modal, ScrollView, Pressable, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { useBusiness } from '@/context/BusinessContext';
import { colors, spacing, fontSizes, fontWeights, radius } from '@/theme';
import { formatCurrency } from '@/lib/format';
import { getPublicConfig } from '@/lib/backend';
import { onDataChanged } from '@/lib/events';
import { stockApi, type StockNotification } from '@/lib/stock';
import { ChevronDown, Plus, Bell, HelpCircle, Menu, Building2, Check, LogOut, User } from 'lucide-react-native';

interface TopBarProps {
  onMobileMenu: () => void;
}

export function TopBar({ onMobileMenu }: TopBarProps) {
  const router = useRouter();
  const { profile, signOut } = useAuth();
  const { businesses, currentBusiness, switchBusiness, createBusiness } = useBusiness();
  const [bizPickerOpen, setBizPickerOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [billingEnabled, setBillingEnabled] = useState(false);
  const { width } = useWindowDimensions();
  const wide = width >= 960;
  const narrow = width < 640;
  const [bellOpen, setBellOpen] = useState(false);
  const [notes, setNotes] = useState<{ count: number; items: StockNotification[] }>({ count: 0, items: [] });
  const alertCount = notes.count;

  // The bell: goods due or late today, and what is out or running low. Live with every change.
  useEffect(() => {
    if (!currentBusiness) return;
    const id = currentBusiness.id;
    let alive = true;
    const load = () => stockApi.notifications(id, true).then((n) => { if (alive) setNotes(n); }).catch(() => undefined);
    void load();
    const off = onDataChanged(() => { void load(); });
    const t = setInterval(load, 60000);
    return () => { alive = false; off(); clearInterval(t); };
  }, [currentBusiness]);

  const openNote = (n: StockNotification) => {
    setBellOpen(false);
    if (n.kind === 'due_today' || n.kind === 'overdue') router.navigate(`/(app)/stock?tab=buy&item=${n.item_id}` as never);
    else router.navigate('/(app)/stock?tab=low' as never);
  };

  useEffect(() => {
    getPublicConfig().then((c) => setBillingEnabled(c.billing_enabled)).catch(() => undefined);
  }, []);

  useEffect(() => {
    const intervalId = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(intervalId);
  }, []);

  const trialDaysLeft = currentBusiness?.trial_ends_at
    ? Math.max(0, Math.ceil((new Date(currentBusiness.trial_ends_at).getTime() - now) / 86400000))
    : null;

  return (
    <View style={styles.container}>
      <View style={styles.leftSection}>
        {!wide && (
          <TouchableOpacity onPress={onMobileMenu} style={styles.mobileMenuBtn} accessibilityRole="button" accessibilityLabel="Open menu">
            <Menu size={22} color={colors.text} />
          </TouchableOpacity>
        )}

        {/* Business Selector */}
        <TouchableOpacity
          onPress={() => setBizPickerOpen(true)}
          style={styles.businessSelector}
        >
          <Building2 size={18} color={colors.blue} />
          <Text style={styles.businessName} numberOfLines={1}>
            {currentBusiness?.name ?? 'Select Business'}
          </Text>
          <ChevronDown size={16} color={colors.textSecondary} />
        </TouchableOpacity>

        {narrow ? null : !billingEnabled ? (
          <View style={styles.trialBadge}>
            <Text style={styles.trialText}>Free early access</Text>
          </View>
        ) : trialDaysLeft !== null && trialDaysLeft > 0 && currentBusiness?.subscription_status === 'trialing' ? (
          <View style={styles.trialBadge}>
            <Text style={styles.trialText}>{trialDaysLeft}d trial left</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.rightSection}>
        {!narrow && (
          <TouchableOpacity style={styles.iconBtn} onPress={() => router.push('/(app)/help')} accessibilityRole="button" accessibilityLabel="Help">
            <HelpCircle size={20} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.iconBtn}
          onPress={() => setBellOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={alertCount ? `${alertCount} stock alerts` : 'Stock alerts'}
        >
          <Bell size={20} color={alertCount ? colors.text : colors.textSecondary} />
          {alertCount > 0 && (
            <View style={styles.alertBadge}>
              <Text style={styles.alertBadgeText}>{alertCount > 99 ? '99+' : alertCount}</Text>
            </View>
          )}
        </TouchableOpacity>

        {/* User Menu */}
        <TouchableOpacity
          onPress={() => setUserMenuOpen(!userMenuOpen)}
          style={styles.userBtn}
        >
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {(profile?.full_name ?? profile?.email ?? 'U').charAt(0).toUpperCase()}
            </Text>
          </View>
        </TouchableOpacity>
      </View>

      {/* Business Picker Modal */}
      <Modal visible={bizPickerOpen} transparent animationType="fade" onRequestClose={() => setBizPickerOpen(false)}>
        <Pressable style={styles.modalOverlay} onPress={() => setBizPickerOpen(false)}>
          <View style={styles.bizPickerMenu}>
            <View style={styles.bizPickerHeader}>
              <Text style={styles.bizPickerTitle}>Your Businesses</Text>
            </View>
            <ScrollView style={styles.bizList}>
              {businesses.map((biz) => (
                <TouchableOpacity
                  key={biz.id}
                  onPress={() => {
                    switchBusiness(biz.id);
                    setBizPickerOpen(false);
                  }}
                  style={[styles.bizItem, biz.id === currentBusiness?.id && styles.bizItemActive]}
                >
                  <Building2 size={18} color={colors.text} />
                  <View style={styles.bizItemInfo}>
                    <Text style={styles.bizItemName}>{biz.name}</Text>
                    <Text style={styles.bizItemMeta}>{biz.currency} · {biz.subscription_plan ?? biz.subscription_status}</Text>
                  </View>
                  {biz.id === currentBusiness?.id && <Check size={18} color={colors.blue} />}
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity
              onPress={() => {
                setBizPickerOpen(false);
                router.push('/(app)/onboarding');
              }}
              style={styles.addBizBtn}
            >
              <Plus size={18} color={colors.blue} />
              <Text style={styles.addBizText}>Add another business</Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Modal>

      {/* Notifications */}
      {bellOpen && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setBellOpen(false)}>
          <Pressable style={styles.modalOverlay} onPress={() => setBellOpen(false)}>
            <View style={[styles.userMenu, styles.bellMenu]}>
              <View style={styles.userMenuHeader}>
                <Text style={styles.userMenuName}>Stock alerts</Text>
              </View>
              {!notes.items.length ? (
                <Text style={styles.bellEmpty}>Nothing needs you right now.</Text>
              ) : notes.items.map((n, i) => (
                <TouchableOpacity key={`${n.kind}-${n.item_id ?? i}`} onPress={() => openNote(n)} style={styles.bellItem}>
                  <View style={[styles.bellDot, { backgroundColor: n.kind === 'due_today' ? '#F97316' : n.kind === 'low' ? '#EAB308' : '#DC2626' }]} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.bellTitle}>{n.title}</Text>
                    <Text style={styles.userMenuEmail}>{n.detail}</Text>
                  </View>
                </TouchableOpacity>
              ))}
              <TouchableOpacity onPress={() => { setBellOpen(false); router.navigate('/(app)/stock' as never); }} style={styles.userMenuItem}>
                <Text style={[styles.userMenuItemText, { color: colors.primary }]}>Open Stock</Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Modal>
      )}

      {/* User Menu Dropdown */}
      {userMenuOpen && (
        <Modal visible transparent animationType="fade" onRequestClose={() => setUserMenuOpen(false)}>
          <Pressable style={styles.modalOverlay} onPress={() => setUserMenuOpen(false)}>
            <View style={styles.userMenu}>
              <View style={styles.userMenuHeader}>
                <Text style={styles.userMenuName}>{profile?.full_name ?? 'User'}</Text>
                <Text style={styles.userMenuEmail} numberOfLines={1}>{profile?.email}</Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  setUserMenuOpen(false);
                  router.push('/(app)/settings');
                }}
                style={styles.userMenuItem}
              >
                <User size={18} color={colors.text} />
                <Text style={styles.userMenuItemText}>Settings</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={async () => {
                  setUserMenuOpen(false);
                  await signOut();
                  router.replace('/sign-in');
                }}
                style={[styles.userMenuItem, styles.userMenuDanger]}
              >
                <LogOut size={18} color={colors.danger} />
                <Text style={styles.userMenuDangerText}>Sign out</Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Modal>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  alertBadge: { position: 'absolute', top: 2, right: 0, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, borderWidth: 2, borderColor: colors.surface } as any,
  bellMenu: { width: 340, maxWidth: '92%', right: 60 } as any,
  bellEmpty: { padding: spacing.lg, color: colors.textSecondary, fontSize: fontSizes.sm } as any,
  bellItem: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingHorizontal: spacing.lg, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border } as any,
  bellDot: { width: 9, height: 9, borderRadius: 5, marginTop: 6 } as any,
  bellTitle: { fontSize: fontSizes.sm, fontWeight: fontWeights.semibold, color: colors.text } as any,
  alertBadgeText: { color: colors.textInverse, fontSize: 10, fontWeight: fontWeights.bold } as any,
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 64,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  } as any,
  leftSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    flex: 1,
  } as any,
  rightSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  } as any,
  mobileMenuBtn: {
    padding: spacing.xs,
  } as any,
  businessSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.surfaceAlt,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    maxWidth: 280,
    flexShrink: 1,
    minWidth: 0,
  } as any,
  businessName: {
    fontSize: fontSizes.md,
    fontWeight: fontWeights.semibold,
    color: colors.text,
    flexShrink: 1,
  } as any,
  trialBadge: {
    backgroundColor: colors.warningBg,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  } as any,
  trialText: {
    fontSize: fontSizes.xs,
    fontWeight: fontWeights.semibold,
    color: colors.warning,
  } as any,
  iconBtn: {
    padding: spacing.sm,
    borderRadius: 8,
  } as any,
  userBtn: {
    padding: spacing.xs,
  } as any,
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.navy,
    alignItems: 'center',
    justifyContent: 'center',
  } as any,
  avatarText: {
    color: colors.textInverse,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes.md,
  } as any,
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.3)',
    alignItems: 'flex-start',
    justifyContent: 'flex-start',
    paddingTop: 64,
    paddingHorizontal: spacing.lg,
  } as any,
  bizPickerMenu: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    width: 360,
    maxWidth: '90%',
    shadowColor: colors.navy,
    shadowOpacity: 0.15,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  } as any,
  bizPickerHeader: {
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  } as any,
  bizPickerTitle: {
    fontSize: fontSizes.md,
    fontWeight: fontWeights.semibold,
    color: colors.text,
  } as any,
  bizList: {
    maxHeight: 320,
  } as any,
  bizItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    gap: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  } as any,
  bizItemActive: {
    backgroundColor: colors.mint,
  } as any,
  bizItemInfo: {
    flex: 1,
  } as any,
  bizItemName: {
    fontSize: fontSizes.md,
    fontWeight: fontWeights.semibold,
    color: colors.text,
  } as any,
  bizItemMeta: {
    fontSize: fontSizes.xs,
    color: colors.textSecondary,
    marginTop: 2,
  } as any,
  addBizBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.lg,
  } as any,
  addBizText: {
    fontSize: fontSizes.md,
    fontWeight: fontWeights.semibold,
    color: colors.blue,
  } as any,
  userMenu: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    width: 260,
    maxWidth: '90%',
    marginLeft: 'auto',
    marginRight: spacing.xl,
    shadowColor: colors.navy,
    shadowOpacity: 0.15,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  } as any,
  userMenuHeader: {
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  } as any,
  userMenuName: {
    fontSize: fontSizes.md,
    fontWeight: fontWeights.semibold,
    color: colors.text,
  } as any,
  userMenuEmail: {
    fontSize: fontSizes.sm,
    color: colors.textSecondary,
    marginTop: 2,
  } as any,
  userMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
  } as any,
  userMenuItemText: {
    fontSize: fontSizes.md,
    color: colors.text,
  } as any,
  userMenuDanger: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
  } as any,
  userMenuDangerText: {
    fontSize: fontSizes.md,
    color: colors.danger,
  } as any,
});
