import React, { useState } from 'react';
import { Pressable, Text, View, StyleSheet, useWindowDimensions } from 'react-native';
import { Stack, usePathname, useRouter, useSegments } from 'expo-router';
import { nextRoute, useAuth } from '@/context/AuthContext';
import { useBusiness } from '@/context/BusinessContext';
import { Sidebar } from '@/components/layout/Sidebar';
import { TopBar } from '@/components/layout/TopBar';
import { LoadingState } from '@/components/ui/States';
import { UpgradeGate } from '@/components/billing/UpgradeGate';
import { featureForPath, usePlan } from '@/lib/plans';
import { colors, fontSizes, fontWeights } from '@/theme';

export default function AppLayout() {
  const { session, loading: authLoading, authError, step } = useAuth();
  const { businesses, currentBusiness, loading: bizLoading } = useBusiness();
  const router = useRouter();
  const pathname = usePathname();
  const plan = usePlan(currentBusiness?.id);
  const lockedFeature = (() => { const f = featureForPath(pathname); return f && !plan.has(f) ? f : null; })();
  const segments = useSegments();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const { width } = useWindowDimensions();
  const wide = width >= 960; // permanent sidebar only on large screens
  if (authLoading) return <LoadingState message="Loading BusinessIQ..." />;
  if (!session) {
    setTimeout(() => router.replace('/sign-in'), 0);
    return <LoadingState message="Redirecting..." />;
  }
  if (step !== 'ready') {
    setTimeout(() => router.replace(nextRoute(step)), 0);
    return <LoadingState message="Finishing sign-in..." />;
  }
  if (authError) {
    return <LoadingState message={`Could not load your account: ${authError}`} />;
  }
  if (!bizLoading && businesses.length === 0) {
    const currentPath = '/' + segments.join('/');
    if (!currentPath.includes('onboarding')) {
      setTimeout(() => router.replace('/(app)/onboarding'), 0);
      return <LoadingState message="Setting up your workspace..." />;
    }
  }

  // First business: a focused, full-screen setup without the app's menus.
  if (!bizLoading && businesses.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        <Stack screenOptions={{ headerShown: false }} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Permanent sidebar on wide screens */}
      {wide && (
        <View style={styles.sidebarContainer}>
          <Sidebar collapsed={sidebarCollapsed} onToggle={() => setSidebarCollapsed(!sidebarCollapsed)} />
        </View>
      )}

      {/* Mobile sidebar overlay */}
      {!wide && mobileSidebarOpen && (
        <View style={styles.mobileSidebarOverlay}>
          <View style={styles.sidebarContainer}>
            <Sidebar collapsed={false} onToggle={() => setMobileSidebarOpen(false)} onNavigate={() => setMobileSidebarOpen(false)} />
          </View>
          <View style={styles.mobileSidebarBg} onTouchEnd={() => setMobileSidebarOpen(false)} {...({ onClick: () => setMobileSidebarOpen(false) } as object)} />
        </View>
      )}

      <View style={styles.mainArea}>
        <TopBar onMobileMenu={() => setMobileSidebarOpen(!mobileSidebarOpen)} />
        <DeletionBanner />
        <View style={styles.contentArea}>
          <Stack screenOptions={{ headerShown: false }} />
          {lockedFeature && currentBusiness && plan.status?.effective_plan && (
            <View style={StyleSheet.absoluteFill}>
              <UpgradeGate feature={lockedFeature} businessId={currentBusiness.id} currentPlan={plan.status.effective_plan} />
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

/** While a business is waiting to be deleted, say so on every screen. */
function DeletionBanner() {
  const { currentBusiness } = useBusiness();
  const router = useRouter();
  const when = currentBusiness?.deletion_scheduled_for;
  if (!when) return null;
  const date = new Date(when.endsWith('Z') ? when : `${when}Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  return (
    <View style={styles.banner} accessibilityRole="alert">
      <Text style={styles.bannerText}>{currentBusiness!.name} will be deleted on {date}.</Text>
      <Pressable onPress={() => router.push('/(app)/settings/data' as never)} accessibilityRole="link" hitSlop={8}>
        <Text style={styles.bannerLink}>Keep it</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.dangerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  } as any,
  bannerText: { color: colors.danger, fontSize: fontSizes.sm, fontWeight: fontWeights.medium },
  bannerLink: { color: colors.danger, fontSize: fontSizes.sm, fontWeight: fontWeights.bold, textDecorationLine: 'underline' },
  container: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: colors.background,
  } as any,
  sidebarContainer: {
    height: '100%',
  } as any,
  mainArea: {
    flex: 1,
    flexDirection: 'column',
  } as any,
  contentArea: {
    flex: 1,
  } as any,
  mobileSidebarOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 100,
    flexDirection: 'row',
  } as any,
  mobileSidebarBg: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
  } as any,
});
