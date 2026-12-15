import { Platform } from 'react-native';
import AsyncStorageRaw from '@react-native-async-storage/async-storage';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { isSupabaseConfigured, supabase } from './supabase';
import { getProfileById, mapProfileRowToAppUser, upsertProfile } from './profileApi';

WebBrowser.maybeCompleteAuthSession();

const AsyncStorage = AsyncStorageRaw?.default || AsyncStorageRaw;
const PENDING_GOOGLE_OAUTH_KEY = '@sports_app_pending_google_oauth';
const PENDING_OAUTH_TTL_MS = 15 * 60 * 1000;

let lastPendingCallbackUrl = null;
const inFlightOAuthByUrl = new Map();
let inFlightResumePromise = null;

function requireSupabase() {
  if (!isSupabaseConfigured() || !supabase) {
    throw new Error('Supabase is not configured. Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY to .env.local.');
  }
  return supabase;
}

/**
 * Extracts `access_token` & `refresh_token` (or PKCE `code`) from an OAuth redirect URL
 * and establishes a Supabase session.
 */
export async function createSessionFromRedirectUrl(url) {
  const client = requireSupabase();
  if (!url) return null;

  const [basePart, hashPart] = url.split('#');
  const queryPart = basePart.includes('?') ? basePart.split('?')[1] : '';
  const merged = [queryPart, hashPart].filter(Boolean).join('&');
  const params = new URLSearchParams(merged);

  const errorDesc = params.get('error_description') || params.get('error');
  if (errorDesc) {
    throw new Error(decodeURIComponent(errorDesc));
  }

  const code = params.get('code');
  if (code) {
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (error) throw error;
    return data.session;
  }

  const access_token = params.get('access_token');
  const refresh_token = params.get('refresh_token');
  if (!access_token || !refresh_token) return null;

  const { data, error } = await client.auth.setSession({ access_token, refresh_token });
  if (error) throw error;
  return data.session;
}

/**
 * Loads the current Supabase session's auth user and mapped `public.profiles` record.
 */
export async function hydrateSessionUser(sessionUser = null) {
  if (!isSupabaseConfigured() || !supabase) return null;

  let user = sessionUser;
  if (!user) {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    user = data?.session?.user || null;
  }
  if (!user) return null;

  let mapped = await getProfileById(user.id);
  if (!mapped) {
    const fallbackName =
      user.user_metadata?.full_name ||
      user.user_metadata?.name ||
      (user.email ? user.email.split('@')[0] : 'Player');
    const fallbackUsername =
      (user.user_metadata?.username || fallbackName)
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '') || `player_${user.id.slice(0, 6)}`;

    mapped = await upsertProfile(
      user.id,
      {
        username: fallbackUsername,
        displayName: fallbackName,
        avatarUrl: user.user_metadata?.avatar_url || user.user_metadata?.picture || null,
      },
      user
    );
  } else {
    mapped.account.email = user.email || mapped.account.email || '';
  }

  return mapped;
}

/**
 * Sign up with Email + Password and persist cricket profile fields.
 */
export async function signUpWithEmail({
  email,
  password,
  fullName,
  username,
  cricketProfile = {},
}) {
  const client = requireSupabase();
  const cleanEmail = String(email).trim().toLowerCase();
  const cleanName = String(fullName || 'Player').trim();
  const cleanUsername = String(username || cleanEmail.split('@')[0])
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/[^a-z0-9_]/g, '');

  const rawRole = cricketProfile.role === 'Batter' ? 'Batsman' : (cricketProfile.role || 'All-Rounder');
  const emailRedirectTo =
    Platform.OS === 'web' && typeof window !== 'undefined'
      ? `${window.location.origin}/?email_verified=1`
      : Linking.createURL('auth/callback', { queryParams: { email_verified: '1' } });

  const { data, error } = await client.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      emailRedirectTo,
      data: {
        full_name: cleanName,
        username: cleanUsername,
        location: cricketProfile.location || null,
        player_role: rawRole,
        batting_style: cricketProfile.battingStyle || 'Right-Handed',
        bowling_style: cricketProfile.bowlingStyle || 'None',
        experience: cricketProfile.experience || 'Club',
        interests: Array.isArray(cricketProfile.interests) ? cricketProfile.interests : [],
      },
    },
  });

  if (error) throw error;

  const user = data?.user;
  const session = data?.session;

  // If email confirmation is OFF (recommended for MVP dev), session is immediately active
  // and we can update public.profiles with the user's cricket details right away.
  if (session && user) {
    const mapped = await upsertProfile(
      user.id,
      {
        username: cleanUsername,
        displayName: cleanName,
        location: cricketProfile.location,
        playerRole: cricketProfile.role,
        battingStyle: cricketProfile.battingStyle,
        bowlingStyle: cricketProfile.bowlingStyle,
        experience: cricketProfile.experience,
        interests: cricketProfile.interests,
      },
      user
    );
    return { session, user, appUser: mapped, needsEmailConfirmation: false };
  }

  return {
    session: null,
    user,
    appUser: mapProfileRowToAppUser(
      {
        id: user?.id,
        username: cleanUsername,
        display_name: cleanName,
        location: cricketProfile.location,
        player_role: cricketProfile.role === 'Batter' ? 'Batsman' : cricketProfile.role,
        batting_style: cricketProfile.battingStyle,
        bowling_style: cricketProfile.bowlingStyle,
        experience: cricketProfile.experience,
        interests: cricketProfile.interests,
      },
      user
    ),
    needsEmailConfirmation: true,
  };
}

/**
 * Sign in with Email OR Username + Password and return mapped user + cricket profile.
 */
export async function signInWithEmail(identifier, password) {
  const client = requireSupabase();
  const cleanInput = String(identifier || '').trim();
  let loginEmail = cleanInput.toLowerCase();

  if (!loginEmail.includes('@')) {
    const { data: resolvedEmail, error: rpcError } = await client.rpc('resolve_login_email', {
      p_identifier: cleanInput,
    });
    if (rpcError) throw rpcError;
    if (!resolvedEmail) {
      throw new Error('No account found with that username.');
    }
    loginEmail = String(resolvedEmail).trim().toLowerCase();
  }

  const { data, error } = await client.auth.signInWithPassword({
    email: loginEmail,
    password,
  });

  if (error) throw error;

  const appUser = await hydrateSessionUser(data.user);
  return { session: data.session, user: data.user, appUser };
}

export function isOAuthCallbackUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (url.includes('email_verified=1') || url.includes('type=signup') || url.includes('type=email')) {
    return false;
  }
  return (
    url.includes('auth/callback') ||
    url.includes('access_token=') ||
    url.includes('refresh_token=') ||
    /[?&#](code|error)=/.test(url)
  );
}

export async function markPendingGoogleOAuth(redirectTo = null) {
  try {
    await AsyncStorage?.setItem?.(
      PENDING_GOOGLE_OAUTH_KEY,
      JSON.stringify({ startedAt: Date.now(), redirectTo })
    );
  } catch (e) {}
}

export async function clearPendingGoogleOAuth() {
  lastPendingCallbackUrl = null;
  try {
    await AsyncStorage?.removeItem?.(PENDING_GOOGLE_OAUTH_KEY);
  } catch (e) {}
}

export async function hasPendingGoogleOAuth() {
  if (lastPendingCallbackUrl) return true;
  try {
    const raw = await AsyncStorage?.getItem?.(PENDING_GOOGLE_OAUTH_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed?.startedAt || Date.now() - parsed.startedAt > PENDING_OAUTH_TTL_MS) {
      await AsyncStorage?.removeItem?.(PENDING_GOOGLE_OAUTH_KEY);
      return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

export async function completeOAuthFromUrl(url) {
  if (!url) return null;
  if (isOAuthCallbackUrl(url)) {
    lastPendingCallbackUrl = url;
  }

  if (inFlightOAuthByUrl.has(url)) {
    return inFlightOAuthByUrl.get(url);
  }

  const task = (async () => {
    try {
      const session = await createSessionFromRedirectUrl(url);
      if (!session?.user) {
        if (lastPendingCallbackUrl === url) lastPendingCallbackUrl = null;
        return null;
      }
      const appUser = await hydrateSessionUser(session.user);
      await clearPendingGoogleOAuth();
      return { session, user: session.user, appUser };
    } catch (err) {
      if (lastPendingCallbackUrl === url) lastPendingCallbackUrl = null;
      throw err;
    } finally {
      inFlightOAuthByUrl.delete(url);
    }
  })();

  inFlightOAuthByUrl.set(url, task);
  return task;
}

/**
 * Checks whether a Google OAuth session or redirect URL is already available
 * (e.g. after returning from the external browser) and completes login cleanly.
 */
export async function resumePendingGoogleSignIn() {
  if (!isSupabaseConfigured() || !supabase) return null;
  if (inFlightResumePromise) return inFlightResumePromise;

  inFlightResumePromise = (async () => {
    try {
      const { data, error } = await supabase.auth.getSession();
      if (!error && data?.session?.user) {
        const appUser = await hydrateSessionUser(data.session.user);
        await clearPendingGoogleOAuth();
        return {
          session: data.session,
          user: data.session.user,
          appUser,
          resumed: true,
        };
      }

      const candidates = [
        lastPendingCallbackUrl,
        typeof Linking.getLinkingURL === 'function' ? Linking.getLinkingURL() : null,
        await Linking.getInitialURL().catch(() => null),
      ].filter(Boolean);

      for (const candidateUrl of candidates) {
        if (isOAuthCallbackUrl(candidateUrl)) {
          const completed = await completeOAuthFromUrl(candidateUrl);
          if (completed?.appUser) {
            return { ...completed, resumed: true };
          }
        }
      }

      return null;
    } finally {
      inFlightResumePromise = null;
    }
  })();

  return inFlightResumePromise;
}

/**
 * Launch Google OAuth flow via Supabase + system browser, or resume if already redirected back.
 */
export async function signInWithGoogle() {
  const client = requireSupabase();

  const resumedBeforeOpen = await resumePendingGoogleSignIn();
  if (resumedBeforeOpen?.appUser) {
    return resumedBeforeOpen;
  }

  if (Platform.OS === 'web') {
    const { data, error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
      },
    });
    if (error) throw error;
    return { pendingRedirect: true, url: data?.url || null };
  }

  const redirectTo = Linking.createURL('auth/callback');
  await markPendingGoogleOAuth(redirectTo);

  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      skipBrowserRedirect: true,
    },
  });

  if (error) throw error;
  if (!data?.url) throw new Error('Unable to start Google sign-in.');

  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type === 'success' && result.url) {
    const completed = await completeOAuthFromUrl(result.url);
    if (completed) return completed;
  }

  // Android Chrome Custom Tabs can fire AppState 'active' a moment before Linking delivers the URL.
  await new Promise((resolve) => setTimeout(resolve, 350));
  const resumedAfterReturn = await resumePendingGoogleSignIn();
  if (resumedAfterReturn?.appUser) {
    return resumedAfterReturn;
  }

  return { cancelled: true, pendingResume: true };
}

/**
 * Trigger Supabase password reset email.
 */
export async function sendPasswordResetEmail(email) {
  const client = requireSupabase();
  const cleanEmail = String(email).trim().toLowerCase();

  const redirectTo =
    Platform.OS === 'web' && typeof window !== 'undefined'
      ? window.location.origin
      : Linking.createURL('auth/reset');

  const { error } = await client.auth.resetPasswordForEmail(cleanEmail, { redirectTo });
  if (error) throw error;
  return true;
}

/**
 * Sign out of Supabase Auth.
 */
export async function signOut() {
  await clearPendingGoogleOAuth();
  if (!isSupabaseConfigured() || !supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}
