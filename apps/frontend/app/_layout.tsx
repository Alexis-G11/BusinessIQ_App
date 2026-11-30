import { useEffect } from 'react';
import { SplashScreen, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFrameworkReady } from '@/hooks/useFrameworkReady';
import { AuthProvider } from '@/context/AuthContext';
import { BusinessProvider } from '@/context/BusinessContext';
import { useFonts } from 'expo-font';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from '@expo-google-fonts/inter';
import { ActivityIndicator, View } from 'react-native';
import { colors } from '@/theme';
import { applyMobileWebFixes } from '@/lib/mobileWeb';
import { reportProblem, startMonitor } from '@/lib/monitor';
import { Text, TouchableOpacity } from 'react-native';

SplashScreen.preventAutoHideAsync();
applyMobileWebFixes();
startMonitor();

export default function RootLayout() {
  useFrameworkReady();

  const [fontsLoaded, fontError] = useFonts({
    'Inter-Regular': Inter_400Regular,
    'Inter-Medium': Inter_500Medium,
    'Inter-SemiBold': Inter_600SemiBold,
    'Inter-Bold': Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
        <ActivityIndicator size="large" color={colors.blue} />
      </View>
    );
  }

  return (
    <AuthProvider>
      <BusinessProvider>
        <>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="(app)" options={{ headerShown: false }} />
            <Stack.Screen name="auth/callback" options={{ headerShown: false }} />
            <Stack.Screen name="verify-phone" options={{ headerShown: false }} />
            <Stack.Screen name="+not-found" />
          </Stack>
          <StatusBar style="auto" />
        </>
      </BusinessProvider>
    </AuthProvider>
  );
}


/** Shown instead of a screen that crashed; the crash is reported to the BusinessIQ owner. */
export function ErrorBoundary({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  useEffect(() => {
    reportProblem(`screen crash: ${error?.name || 'Error'}`, String(error?.message ?? error));
  }, [error]);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: colors.background }}>
      <Text style={{ fontSize: 20, fontWeight: '600', color: colors.text, marginBottom: 8, textAlign: 'center' }}>
        This page stopped working
      </Text>
      <Text style={{ fontSize: 15, color: colors.textSecondary, marginBottom: 20, textAlign: 'center', maxWidth: 420 }}>
        The problem has been reported. Your saved records are safe. Try again, or go back to the dashboard.
      </Text>
      <TouchableOpacity onPress={() => void retry()} accessibilityRole="button"
        style={{ backgroundColor: colors.primary, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 8 }}>
        <Text style={{ color: '#fff', fontWeight: '600', fontSize: 15 }}>Try again</Text>
      </TouchableOpacity>
    </View>
  );
}
