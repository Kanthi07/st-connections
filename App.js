import './global.css';
import './src/shared/theme/iconSetup';
import React, { useEffect, useState } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import * as Linking from 'expo-linking';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from './src/shared/theme/ThemeContext';
import { MatchProvider } from './src/state/context/MatchContext'; // <-- 1. ADDED IMPORT

import AuthNavigator from './src/navigation/AuthNavigator';
import MainTabs from './src/navigation/MainTabs';
import EmailVerifiedScreen from './src/features/auth/EmailVerifiedScreen';

import MessagingModule from './src/features/postponed/MessagingModule';
import NotificationsScreen from './src/features/notifications/NotificationsScreen';
import LiveScoringScreen from './src/features/matches/LiveScoringScreen';
import TournamentWizardScreen from './src/features/tournaments/TournamentWizardScreen';
import TournamentDetailScreen from './src/features/tournaments/TournamentDetailScreen';
import MyTournamentsScreen from './src/features/tournaments/MyTournamentsScreen';
import MyTeamsScreen from './src/features/teams/MyTeamsScreen';
import TeamDetailScreen from './src/features/teams/TeamDetailScreen';

import { useAuthStore } from './src/state/stores/authStore';
import { isSupabaseConfigured, supabase } from './src/api/supabase';
import {
  completeOAuthFromUrl,
  hydrateSessionUser,
  isOAuthCallbackUrl,
  resumePendingGoogleSignIn,
  signOut as supabaseSignOut,
} from './src/api/authApi';

const Stack = createNativeStackNavigator();

function AppNavigator() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="MainTabs" component={MainTabs} />
      <Stack.Screen name="Messages" component={MessagingModule} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />
      <Stack.Screen name="LiveScoring" component={LiveScoringScreen} />
      <Stack.Screen
        name="TournamentWizard"
        component={TournamentWizardScreen}
        getId={({ params }) => params?.existingDraft?.id || params?.draft?.id || 'new_tournament'}
      />
      <Stack.Screen
        name="TournamentDetail"
        component={TournamentDetailScreen}
        getId={({ params }) => params?.tournamentId}
      />
      <Stack.Screen name="MyTournaments" component={MyTournamentsScreen} />
      <Stack.Screen name="MyTeams" component={MyTeamsScreen} />
      <Stack.Screen
        name="TeamDetail"
        component={TeamDetailScreen}
        getId={({ params }) => params?.teamId || params?.initialTeam?.id || 'team_detail'}
      />
    </Stack.Navigator>
  );
}

function isEmailVerificationRedirectUrl(url) {
  if (!url) return false;
  return (
    url.includes('email_verified=1') ||
    url.includes('type=signup') ||
    url.includes('type=email')
  );
}

function RootNavigator() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const login = useAuthStore((state) => state.login);
  const logout = useAuthStore((state) => state.logout);
  const [showEmailVerified, setShowEmailVerified] = useState(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return isEmailVerificationRedirectUrl(window.location.href);
    }
    return false;
  });

  useEffect(() => {
    if (!isSupabaseConfigured() || !supabase) return;
    let mounted = true;

    const syncUser = async (sessionUser = null) => {
      try {
        if (Platform.OS === 'web' && typeof window !== 'undefined' && isEmailVerificationRedirectUrl(window.location.href)) {
          if (mounted) setShowEmailVerified(true);
          return;
        }
        const appUser = await hydrateSessionUser(sessionUser);
        if (!mounted) return;
        if (appUser) {
          login(appUser.account, appUser.sportProfiles, appUser.activeSport || 'Cricket');
        } else if (!sessionUser) {
          // Clear stale local mock session once Supabase Auth is enabled with no active session
          logout();
        }
      } catch (err) {
        console.warn('[App] Failed to hydrate Supabase session:', err);
      }
    };

    const handleDeepLink = async (url) => {
      if (!url) return;
      if (isEmailVerificationRedirectUrl(url)) {
        if (mounted) setShowEmailVerified(true);
        return;
      }
      if (!isOAuthCallbackUrl(url)) return;
      console.log('[GoogleOAuth] App received deep link callback:', url.split('#')[0].split('?')[0]);
      try {
        const result = await completeOAuthFromUrl(url);
        if (mounted && result?.appUser) {
          login(result.appUser.account, result.appUser.sportProfiles, result.appUser.activeSport || 'Cricket');
        }
      } catch (err) {
        console.warn('[App] OAuth redirect error:', err);
        Alert.alert('Google Sign In Error', err?.message || 'Unable to complete Google sign-in.');
      }
    };

    syncUser();

    const syncUrl = typeof Linking.getLinkingURL === 'function' ? Linking.getLinkingURL() : null;
    if (syncUrl) handleDeepLink(syncUrl);
    Linking.getInitialURL().then(handleDeepLink).catch(() => {});
    const linkSub = Linking.addEventListener('url', ({ url }) => handleDeepLink(url));

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (!mounted || nextState !== 'active') return;
      const latestUrl = typeof Linking.getLinkingURL === 'function' ? Linking.getLinkingURL() : null;
      if (latestUrl && isOAuthCallbackUrl(latestUrl)) {
        handleDeepLink(latestUrl);
        return;
      }
      resumePendingGoogleSignIn()
        .then((res) => {
          if (mounted && res?.appUser) {
            login(res.appUser.account, res.appUser.sportProfiles, res.appUser.activeSport || 'Cricket');
          }
        })
        .catch(() => {});
    });

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      if (event === 'SIGNED_OUT') {
        logout();
      } else if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.user) {
        if (Platform.OS === 'web' && typeof window !== 'undefined' && isEmailVerificationRedirectUrl(window.location.href)) {
          setShowEmailVerified(true);
          return;
        }
        syncUser(session.user);
      }
    });

    return () => {
      mounted = false;
      linkSub.remove();
      appStateSub.remove();
      authListener?.subscription?.unsubscribe();
    };
  }, [login, logout]);

  const handleContinueFromVerified = async () => {
    try {
      if (isSupabaseConfigured()) {
        await supabaseSignOut();
      }
    } catch (e) {}
    logout();
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
    setShowEmailVerified(false);
  };

  if (showEmailVerified) {
    return <EmailVerifiedScreen onGoToSignIn={handleContinueFromVerified} />;
  }

  return isAuthenticated ? <AppNavigator /> : <AuthNavigator />;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <MatchProvider>
          <NavigationContainer>
            <RootNavigator />
          </NavigationContainer>
        </MatchProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}