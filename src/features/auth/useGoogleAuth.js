import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { useAuthStore } from '../../state/stores/authStore';
import { isSupabaseConfigured } from '../../api/supabase';
import { hasPendingGoogleOAuth, resumePendingGoogleSignIn, signInWithGoogle } from '../../api/authApi';

function buildIncompleteOAuthMessage(redirectTo, resultType) {
  const isLanIp = /^exp:\/\/\d+\.\d+\.\d+\.\d+/i.test(redirectTo || '');
  const baseLine = `No sign-in session or callback URL returned from Google (${resultType || 'cancelled'}).`;
  const uriLine = redirectTo ? `\n\nRedirect URL sent:\n${redirectTo}` : '';
  const lanHint = isLanIp
    ? '\n\nNote: Supabase often rejects raw LAN IP exp:// URLs. Run "npx expo start --tunnel -c" and whitelist "exp://*.exp.direct/**" (or whitelist the exact URL above) in Supabase Redirect URLs.'
    : '\n\nCheck that this exact URL pattern is allowed in Supabase Redirect URLs and your Gmail is listed as a Google OAuth Test User.';
  return `${baseLine}${uriLine}${lanHint}`;
}

/**
 * Shared Google OAuth hook for Login and Sign Up screens with automatic foreground resume.
 */
export function useGoogleAuth() {
  const login = useAuthStore((state) => state.login);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isGooglePendingResume, setIsGooglePendingResume] = useState(false);

  const syncPendingAndResume = useCallback(async () => {
    try {
      const pending = await hasPendingGoogleOAuth();
      setIsGooglePendingResume(Boolean(pending));
      const res = await resumePendingGoogleSignIn();
      if (res?.appUser) {
        setIsGooglePendingResume(false);
        login(res.appUser.account, res.appUser.sportProfiles, res.appUser.activeSport || 'Cricket');
      }
    } catch (err) {
      // Errors on explicit tap are surfaced in triggerGoogleAuth
    }
  }, [login]);

  useEffect(() => {
    syncPendingAndResume();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        syncPendingAndResume();
      }
    });
    return () => sub.remove();
  }, [syncPendingAndResume]);

  const triggerGoogleAuth = useCallback(async (forceRestart = false) => {
    if (!isSupabaseConfigured()) {
      Alert.alert(
        'Supabase Not Configured',
        'Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY to .env.local to enable Google Login.'
      );
      return;
    }

    const wasPending = isGooglePendingResume;
    setIsGoogleLoading(true);
    try {
      const result = await signInWithGoogle({ forceRestart });
      if (result?.appUser) {
        setIsGooglePendingResume(false);
        login(result.appUser.account, result.appUser.sportProfiles, result.appUser.activeSport || 'Cricket');
        return;
      }

      if (result?.pendingResume) {
        setIsGooglePendingResume(true);
        if (wasPending && !forceRestart) {
          Alert.alert(
            'Google Sign-In Not Completed',
            buildIncompleteOAuthMessage(result.redirectTo, result.resultType),
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Open Google Again',
                onPress: () => triggerGoogleAuth(true),
              },
            ]
          );
        }
      }
    } catch (err) {
      console.error('Google sign in error:', err);
      Alert.alert('Google Sign In Error', err?.message || 'Unable to sign in with Google.');
    } finally {
      setIsGoogleLoading(false);
    }
  }, [isGooglePendingResume, login]);

  return {
    isGoogleLoading,
    isGooglePendingResume,
    handleGoogleAuth: () => triggerGoogleAuth(false),
    restartGoogleAuth: () => triggerGoogleAuth(true),
  };
}
