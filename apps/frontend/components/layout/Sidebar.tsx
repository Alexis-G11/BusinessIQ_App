import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { useGlobalSearchParams, useRouter, usePathname } from 'expo-router';
import { Logo } from '@/components/brand/Logo';
import { navSections as baseSections } from '@/lib/navigation';
import { backendFeedbackApi, whatsappLive } from '@/lib/backend';
import { featureForPath, usePlan } from '@/lib/plans';
import { useBusiness } from '@/context/BusinessContext';
import { colors, spacing, fontSizes, fontWeights } from '@/theme';
import * as LucideIcons from 'lucide-react-native';

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
}

// Whether the signed-in person is the BusinessIQ owner (PLATFORM_ADMIN_EMAILS); asked once.
let ownerCheck: Promise<boolean> | null = null;
function isPlatformOwner(): Promise<boolean> {
  ownerCheck ??= backendFeedbackApi.status().then((s) => s.is_platform_admin).catch(() => {
    ownerCheck = null;
    return false;
  });
  return ownerCheck;
}

const OWNER_SECTION = {
  label: 'Owner',
  items: [
    { label: 'Pilot monitor', href: '/(app)/admin-monitor', icon: 'Radar' },
    { label: 'Customer feedback', href: '/(app)/admin-feedback', icon: 'MessageSquareText' },
  ],
};

export function Sidebar({ collapsed, onToggle, onNavigate }: SidebarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useGlobalSearchParams<{ tab?: string }>();
  const [owner, setOwner] = useState(false);
  const { currentBusiness } = useBusiness();
  const plan = usePlan(currentBusiness?.id);
  const [waOn, setWaOn] = useState(true);
  useEffect(() => {
    if (!currentBusiness) return;
    let alive = true;
    void whatsappLive(currentBusiness.id).then((v) => { if (alive) setWaOn(v); });
    return () => { alive = false; };
  }, [currentBusiness]);
  useEffect(() => {
    let alive = true;
    void isPlatformOwner().then((v) => { if (alive) setOwner(v); });
    return () => { alive = false; };
  }, []);
  const navSections = useMemo(() => (owner ? [...baseSections, OWNER_SECTION] : baseSections), [owner]);

  const renderIcon = (iconName: string, size: number, color: string) => {
    const Icon = (LucideIcons as any)[iconName];
    if (!Icon) return null;
    return <Icon size={size} color={color} strokeWidth={2} />;
  };

  // Pages that sit under one menu item through tabs at the top of the page.
  const ALSO: Record<string, string[]> = { '/sales': ['/invoices'], '/customers': ['/suppliers', '/contact'] };
  const matches = (href: string) => {
    const [raw, query] = href.split('?');
    const path = raw.replace('/(app)', '') || '/';
    const under = (p: string) => pathname === p || pathname.startsWith(p + '/');
    if (path === '/') return pathname === '/';
    if (!under(path) && !(ALSO[path] ?? []).some(under)) return false;
    if (path === '/stock' && query) {
      // "Stock alerts" is the Running low tab; "Inventory" is every other stock tab.
      const tab = search.tab || 'low';
      return query === 'tab=low' ? tab === 'low' : tab !== 'low';
    }
    return true;
  };
  const isActive = (href: string) => {
    if (!matches(href)) return false;
    const length = href.split('?')[0].length;
    return !navSections.some((section) => section.items.some((item) => item.href.split('?')[0].length > length && matches(item.href)));
  };

  return (
    <View style={[styles.container, collapsed && styles.collapsed]}>
      <View style={styles.header}>
        {!collapsed && (
          <View style={styles.brandRow}>
            <Logo size={36} />
            <Text style={styles.brandName}>BusinessIQ</Text>
          </View>
        )}
        {collapsed && (
          <Logo size={36} />
        )}
        <TouchableOpacity onPress={onToggle} style={styles.toggleBtn}>
          {renderIcon(collapsed ? 'ChevronRight' : 'ChevronLeft', 18, colors.textSecondary)}
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.nav} contentContainerStyle={styles.navContent}>
        {navSections.map((section) => (
          <View key={section.label} style={styles.section}>
            {!collapsed && <Text style={styles.sectionLabel}>{section.label}</Text>}
            {section.items.map((item) => {
              const active = isActive(item.href);
              return (
                <TouchableOpacity
                  key={item.href}
                  onPress={() => { router.push(item.href as any); onNavigate?.(); }}
                  style={[styles.navItem, active && styles.navItemActive]}
                  activeOpacity={0.7}
                >
                  <View style={styles.navIconWrap}>
                    {renderIcon(item.icon, 20, active ? colors.blue : colors.textSecondary)}
                  </View>
                  {!collapsed && <Text style={[styles.navLabel, active && styles.navLabelActive, { flex: 1 }]}>{item.label}</Text>}
                  {!collapsed && item.href.endsWith('/whatsapp') && !waOn && (
                    <View style={styles.soon}><Text style={styles.soonText}>Soon</Text></View>
                  )}
                  {!collapsed && !plan.has(featureForPath(item.href)) && renderIcon('Lock', 14, colors.textSecondary)}
                </TouchableOpacity>
              );
            })}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  soon: { backgroundColor: colors.warningBg, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  soonText: { fontSize: 10, fontWeight: fontWeights.semibold, color: colors.warning },
  container: {
    width: 256,
    backgroundColor: colors.surface,
    borderRightWidth: 1,
    borderRightColor: colors.border,
    height: '100%',
    flexDirection: 'column',
  } as any,
  collapsed: {
    width: 72,
  } as any,
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  } as any,
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  } as any,
  logo: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: colors.navy,
    alignItems: 'center',
    justifyContent: 'center',
  } as any,
  logoText: {
    color: colors.textInverse,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes.sm,
  } as any,
  brandName: {
    fontSize: fontSizes.lg,
    fontWeight: fontWeights.bold,
    color: colors.text,
    marginLeft: spacing.sm,
  } as any,
  toggleBtn: {
    padding: spacing.xs,
    borderRadius: 6,
  } as any,
  nav: {
    flex: 1,
  } as any,
  navContent: {
    paddingVertical: spacing.sm,
  } as any,
  section: {
    marginBottom: spacing.md,
  } as any,
  sectionLabel: {
    fontSize: 11,
    fontWeight: fontWeights.semibold,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  } as any,
  navItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    marginHorizontal: spacing.sm,
    borderRadius: 8,
    gap: 12,
  } as any,
  navItemActive: {
    backgroundColor: colors.mint,
  } as any,
  navIconWrap: {
    width: 24,
    alignItems: 'center',
  } as any,
  navLabel: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.medium,
    color: colors.text,
  } as any,
  navLabelActive: {
    color: colors.blue,
    fontWeight: fontWeights.semibold,
  } as any,
});
