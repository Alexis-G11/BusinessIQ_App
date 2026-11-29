import React, { useState } from 'react';
import { View, StyleSheet, useWindowDimensions } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { nextRoute, useAuth } from '@/context/AuthContext';
import { useBusiness } from '@/context/BusinessContext';
import { Sidebar } from '@/components/layout/Sidebar';
import { TopBar } from '@/components/layout/TopBar';
import { LoadingState } from '@/components/ui/States';
import { colors } from '@/theme';

export default function AppLayout() {
  const { session, loading: authLoading, authError, step } = useAuth();
  const { businesses, loading: bizLoading } = useBusiness();
  const router = useRouter();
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
        <View style={styles.contentArea}>
          <Stack screenOptions={{ headerShown: false }} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
