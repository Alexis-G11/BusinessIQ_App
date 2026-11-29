import { createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  throw new Error('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY before starting the app.');
}

const isWeb = Platform.OS === 'web';

/**
 * Email links must not sign anyone in.
 *
 * When someone clicks "Confirm email" or a password-reset link, Supabase has
 * already done its job (confirmed the address / checked the reset request) and
 * redirects here with a session in the URL. We remove that session from the
 * address BEFORE the Supabase client can read it, then send the person to:
 *   - confirmation → the sign-in page ("Email confirmed, sign in"),
 *   - reset        → the "Enter your recovery code" page.
 * Sign-in links the person asked for ("Email me a sign-in link") and Google
 * sign-in still sign in as expected.
 */
function interceptEmailLink(): void {
  if (!isWeb || typeof window === 'undefined') return;
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const type = hash.get('type');
  if (!hash.get('access_token') || !type) return;
  if (type !== 'signup' && type !== 'email' && type !== 'recovery' && type !== 'email_change') return;

  let email = '';
  try {
    const payload = JSON.parse(atob((hash.get('access_token') ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    email = typeof payload.email === 'string' ? payload.email : '';
  } catch { /* the address is only used to pre-fill the form */ }

  // Wipe the tokens from the address bar and history straight away.
  window.history.replaceState(null, '', window.location.pathname);
  const query = new URLSearchParams(email ? { email } : {});
  if (type === 'recovery') {
    query.set('step', 'code');
    window.location.replace(`/forgot-password?${query.toString()}`);
  } else {
    query.set('notice', type === 'email_change' ? 'email-changed' : 'confirmed');
    window.location.replace(`/sign-in?${query.toString()}`);
  }
}
interceptEmailLink();

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: isWeb,
    autoRefreshToken: isWeb,
    detectSessionInUrl: isWeb,
  },
});
