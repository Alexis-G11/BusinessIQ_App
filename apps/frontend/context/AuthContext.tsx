import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { authApi, profileApi, type AuthSession } from '@/lib/api';
import type { OnboardPayload } from '@/lib/backend';
import type { Profile } from '@/types';

/**
 * Where a signed-in person must go next. Every screen that finishes an auth step
 * (sign-in, Google callback, 2FA, onboarding, phone) routes with nextRoute().
 */
export type AuthStep = 'signed_out' | 'mfa' | 'onboarding' | 'verify_phone' | 'ready';

interface AuthState {
  session: AuthSession | null;
  profile: Profile | null;
  loading: boolean;
  step: AuthStep;
  mfaEnabled: boolean;
  phoneNumber: string | null;
  authError: string | null;
}

interface AuthContextValue extends AuthState {
  /** Kept for existing screens. */
  phoneVerificationRequired: boolean;
  signIn: (email: string, password: string) => Promise<AuthStep>;
  signInWithGoogle: () => Promise<void>;
  sendMagicLink: (email: string) => Promise<void>;
  signUp: (email: string, password: string, fullName: string, phone: string) => Promise<void>;
  resendConfirmation: (email: string) => Promise<void>;
  completeMfa: (code: string) => Promise<AuthStep>;
  completeOnboarding: (payload: OnboardPayload) => Promise<AuthStep>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<AuthStep>;
  updateProfile: (updates: Partial<Pick<Profile, 'full_name' | 'phone' | 'phone_verified'>>) => Promise<void>;
}

export function nextRoute(step: AuthStep): '/sign-in' | '/mfa' | '/complete-profile' | '/verify-phone' | '/(app)' {
  switch (step) {
    case 'signed_out': return '/sign-in';
    case 'mfa': return '/mfa';
    case 'onboarding': return '/complete-profile';
    case 'verify_phone': return '/verify-phone';
    default: return '/(app)';
  }
}

const SIGNED_OUT: AuthState = {
  session: null,
  profile: null,
  loading: false,
  step: 'signed_out',
  mfaEnabled: false,
  phoneNumber: null,
  authError: null,
};

const AuthContext = createContext<AuthContextValue | null>(null);

async function resolveAccount(session: AuthSession): Promise<Omit<AuthState, 'session' | 'loading' | 'authError'>> {
  // A second factor comes before anything else: the API refuses password-only
  // sessions once an authenticator app is enrolled.
  const aal = await authApi.assuranceLevel();
  if (aal.next === 'aal2' && aal.current !== 'aal2') {
    return { profile: null, step: 'mfa', mfaEnabled: true, phoneNumber: null };
  }
  const setup = await authApi.completeAccountSetup();
  if (setup.needs_onboarding) {
    return { profile: null, step: 'onboarding', mfaEnabled: false, phoneNumber: null };
  }
  const profile = await profileApi.get(session.user.id);
  return {
    profile,
    step: setup.phone_verification_required ? 'verify_phone' : 'ready',
    mfaEnabled: setup.mfa_enabled,
    phoneNumber: setup.phone_number,
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({ ...SIGNED_OUT, loading: true });

  const applySession = useCallback(async (
    session: AuthSession | null,
    isActive: () => boolean = () => true,
  ): Promise<AuthStep> => {
    if (!session?.user) {
      if (isActive()) setState(SIGNED_OUT);
      return 'signed_out';
    }
    try {
      const account = await resolveAccount(session);
      if (isActive()) setState({ session, ...account, loading: false, authError: null });
      return account.step;
    } catch (error) {
      // The login belongs to an account that no longer exists: sign out cleanly.
      if ((error as { status?: number }).status === 401) {
        await authApi.signOut().catch(() => undefined);
        if (isActive()) setState({ ...SIGNED_OUT, authError: error instanceof Error ? error.message : 'Please sign in again.' });
        return 'signed_out';
      }
      if (isActive()) {
        setState({
          ...SIGNED_OUT,
          session,
          step: 'ready',
          authError: error instanceof Error ? error.message : 'Could not load your account.',
        });
      }
      throw error;
    }
  }, []);

  useEffect(() => {
    let active = true;
    authApi.getSession()
      .then((session) => applySession(session, () => active))
      .catch(() => undefined);

    const sub = authApi.onAuthStateChange((session) => {
      void applySession(session, () => active).catch(() => undefined);
    });
    return () => {
      active = false;
      sub.unsubscribe();
    };
  }, [applySession]);

  const refreshProfile = useCallback(async () => {
    const session = await authApi.getSession();
    return applySession(session);
  }, [applySession]);

  const signIn = useCallback(async (email: string, password: string) => {
    const session = await authApi.signIn(email, password);
    return applySession(session);
  }, [applySession]);

  const signInWithGoogle = useCallback(async () => {
    await authApi.signInWithGoogle();
    const session = await authApi.getSession();
    if (session) await applySession(session);
  }, [applySession]);

  const sendMagicLink = useCallback((email: string) => authApi.sendMagicLink(email), []);

  const signUp = useCallback(async (email: string, password: string, fullName: string, phone: string) => {
    await authApi.signUp(email, password, fullName, phone);
  }, []);

  const resendConfirmation = useCallback(async (email: string) => {
    await authApi.resendConfirmation(email);
  }, []);

  const completeMfa = useCallback(async (code: string) => {
    const factors = await authApi.listTotpFactors();
    const factor = factors.find((f) => f.status === 'verified');
    if (!factor) throw new Error('No authenticator app is set up for this account.');
    await authApi.verifyTotp(factor.id, code);
    return refreshProfile();
  }, [refreshProfile]);

  const completeOnboarding = useCallback(async (payload: OnboardPayload) => {
    await authApi.onboard(payload);
    return refreshProfile();
  }, [refreshProfile]);

  const signOut = useCallback(async () => {
    await authApi.signOut();
    setState(SIGNED_OUT);
  }, []);

  const updateProfile = useCallback(async (updates: Partial<Pick<Profile, 'full_name' | 'phone' | 'phone_verified'>>) => {
    if (!state.session?.user) throw new Error('Not authenticated');
    await profileApi.update(state.session.user.id, updates);
    await refreshProfile();
  }, [state.session?.user, refreshProfile]);

  return (
    <AuthContext.Provider
      value={{
        ...state,
        phoneVerificationRequired: state.step === 'verify_phone',
        signIn,
        signInWithGoogle,
        sendMagicLink,
        signUp,
        resendConfirmation,
        completeMfa,
        completeOnboarding,
        signOut,
        refreshProfile,
        updateProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
