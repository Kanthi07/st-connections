import { AppState, Platform } from 'react-native';
import AsyncStorageRaw from '@react-native-async-storage/async-storage';
import Constants, { ExecutionEnvironment } from 'expo-constants';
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
 * Resolves the exact OAuth/auth callback URL for the active runtime.
 * Inside Expo Go, custom app.json schemes (e.g. sportsapp://) are not registered by the host app,
 * so we must prefer the active exp:// / exps:// Expo Go URI when running inside Expo Go.
 */
export function getOAuthRedirectUrl(path = 'auth/callback', queryParams = undefined) {
  const cleanPath = String(path || '').replace(/^\/+/, '');
  const defaultUrl = Linking.createURL(cleanPath, queryParams ? { queryParams } : undefined);

  if (Platform.OS === 'web') {
    return defaultUrl;
  }

  const isExpoGo =
    Constants.appOwnership === 'expo' ||
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
    Boolean(Constants.expoGoConfig);

  let resolvedUrl = defaultUrl;

  if (isExpoGo && !/^exps?:\/\//i.test(defaultUrl)) {
    const linkingUri = typeof Constants.linkingUri === 'string' ? Constants.linkingUri.trim() : '';
    const hostUri =
      Constants.expoConfig?.hostUri ||
      Constants.expoGoConfig?.debuggerHost ||
      '';

    if (/^exps?:\/\//i.test(linkingUri)) {
      const cleanBase = linkingUri
        .split('?')[0]
        .split('#')[0]
        .replace(/\/--\/?$/, '')
        .replace(/\/+$/, '');
      resolvedUrl = `${cleanBase}/--/${cleanPath}`;
    } else if (hostUri) {
      const cleanHost = String(hostUri)
        .replace(/^[a-zA-Z+.-]+:\/\//, '')
        .replace(/\/+$/, '');
      resolvedUrl = `exp://${cleanHost}/--/${cleanPath}`;
    }

    if (queryParams && Object.keys(queryParams).length > 0) {
      const qs = Object.entries(queryParams)
        .filter(([, v]) => v != null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&');
      if (qs) resolvedUrl += `?${qs}`;
    }
  }

  console.log('[GoogleOAuth] redirect env:', {
    appOwnership: Constants.appOwnership ?? null,
    executionEnvironment: Constants.executionEnvironment ?? null,
    linkingUri: Constants.linkingUri ?? null,
    hostUri: Constants.expoConfig?.hostUri ?? null,
    defaultUrl,
    resolvedUrl,
  });

  return resolvedUrl;
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(String(value).replace(/\+/g, ' '));
  } catch (e) {
    return String(value);
  }
}

export function parseOAuthUrlParams(url) {
  const result = {};
  if (!url || typeof url !== 'string') return result;

  const [basePart, hashPart] = url.split('#');
  const queryPart = basePart.includes('?') ? basePart.slice(basePart.indexOf('?') + 1) : '';
  const merged = [queryPart, hashPart].filter(Boolean).join('&');
  if (!merged) return result;

  for (const pair of merged.split('&')) {
    if (!pair) continue;
    const eqIndex = pair.indexOf('=');
    if (eqIndex === -1) {
      const key = safeDecodeURIComponent(pair);
      if (key && result[key] === undefined) result[key] = '';
    } else {
      const key = safeDecodeURIComponent(pair.slice(0, eqIndex));
      const val = safeDecodeURIComponent(pair.slice(eqIndex + 1));
      if (key && result[key] === undefined) result[key] = val;
    }
  }
  return result;
}

/**
 * Extracts `access_token` & `refresh_token` (or PKCE `code`) from an OAuth redirect URL
 * and establishes a Supabase session.
 */
export async function createSessionFromRedirectUrl(url) {
  const client = requireSupabase();
  if (!url) return null;

  const params = parseOAuthUrlParams(url);

  const errorDesc = params.error_description || params.error;
  if (errorDesc) {
    throw new Error(errorDesc);
  }

  const code = params.code;
  if (code) {
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (error) throw error;
    return data.session;
  }

  const access_token = params.access_token;
  const refresh_token = params.refresh_token;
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
    const baseUsername =
      (user.user_metadata?.username || fallbackName)
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '') || 'player';
    const fallbackUsername = `${baseUsername.slice(0, 18)}_${user.id.slice(0, 6)}`;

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
      : getOAuthRedirectUrl('auth/callback', { email_verified: '1' });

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
 * Pass `{ forceRestart: true }` to skip pending-state resume check and open Google account picker again.
 */
export async function signInWithGoogle({ forceRestart = false } = {}) {
  const client = requireSupabase();

  if (!forceRestart) {
    const resumedBeforeOpen = await resumePendingGoogleSignIn();
    if (resumedBeforeOpen?.appUser) {
      console.log('[GoogleOAuth] Resumed existing session/callback.');
      return resumedBeforeOpen;
    }
  } else {
    await clearPendingGoogleOAuth();
  }

  if (Platform.OS === 'web') {
    const { data, error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        queryParams: forceRestart ? { prompt: 'select_account' } : undefined,
      },
    });
    if (error) throw error;
    return { pendingRedirect: true, url: data?.url || null };
  }

  const redirectTo = getOAuthRedirectUrl('auth/callback');
  console.log('[GoogleOAuth] Starting OAuth with redirectTo:', redirectTo);
  await markPendingGoogleOAuth(redirectTo);

  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      skipBrowserRedirect: true,
      queryParams: forceRestart ? { prompt: 'select_account' } : undefined,
    },
  });

  if (error) throw error;
  if (!data?.url) throw new Error('Unable to start Google sign-in.');

  let capturedCallbackUrl = null;
  let settleOuter = null;
  const externalReturnPromise = new Promise((resolve) => {
    settleOuter = resolve;
  });

  const linkSub = Linking.addEventListener('url', ({ url }) => {
    if (isOAuthCallbackUrl(url)) {
      console.log('[GoogleOAuth] Captured deep link URL during browser session.');
      lastPendingCallbackUrl = url;
      capturedCallbackUrl = url;
      settleOuter?.({ type: 'success', url });
    }
  });

  let sawBackground = false;
  let fallbackTimer = null;
  const appStateSub = AppState.addEventListener('change', (nextState) => {
    if (nextState === 'background' || nextState === 'inactive') {
      sawBackground = true;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      return;
    }
    if (nextState === 'active' && sawBackground) {
      if (fallbackTimer) clearTimeout(fallbackTimer);
      fallbackTimer = setTimeout(() => {
        settleOuter?.({ type: 'dismiss', timedOutAfterReturn: true });
      }, 1500);
    }
  });

  let result = null;
  try {
    const authSessionPromise = WebBrowser.openAuthSessionAsync(data.url, redirectTo).catch(async (err) => {
      const msg = String(err?.message || err || '');
      if (/already open|invalid state/i.test(msg)) {
        console.warn('[GoogleOAuth] WebBrowser locked, falling back to Linking.openURL:', msg);
        await Linking.openURL(data.url);
        return await externalReturnPromise;
      }
      throw err;
    });
    result = await Promise.race([authSessionPromise, externalReturnPromise]);
  } finally {
    linkSub.remove();
    appStateSub.remove();
    if (fallbackTimer) clearTimeout(fallbackTimer);
  }

  console.log('[GoogleOAuth] WebBrowser result:', result?.type, 'hasUrl:', Boolean(result?.url));

  const callbackUrl = result?.type === 'success' && result?.url
    ? result.url
    : capturedCallbackUrl;

  if (callbackUrl) {
    const completed = await completeOAuthFromUrl(callbackUrl);
    if (completed?.appUser) return completed;
  }

  // Android Chrome Custom Tabs can fire AppState 'active' a moment before Linking delivers the URL.
  await new Promise((resolve) => setTimeout(resolve, 450));
  const resumedAfterReturn = await resumePendingGoogleSignIn();
  if (resumedAfterReturn?.appUser) {
    return resumedAfterReturn;
  }

  return {
    cancelled: true,
    pendingResume: true,
    redirectTo,
    resultType: result?.type || 'unknown',
  };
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
      : getOAuthRedirectUrl('auth/reset');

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
