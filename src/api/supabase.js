import AsyncStorageRaw from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

const AsyncStorage = AsyncStorageRaw?.default || AsyncStorageRaw;
const isReactNative =
  typeof navigator !== 'undefined' && navigator.product === 'ReactNative';
const isWebBrowser = !isReactNative && typeof window !== 'undefined';

const supabaseUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL || '').trim();
const supabaseKey = (
  process.env.EXPO_PUBLIC_SUPABASE_KEY ||
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
  ''
).trim();

/**
 * Returns true when both Supabase URL and public key are configured via EXPO_PUBLIC_* env vars.
 */
export function isSupabaseConfigured() {
  return Boolean(
    supabaseUrl &&
    supabaseKey &&
    !supabaseUrl.includes('your-project') &&
    !supabaseKey.includes('your_key')
  );
}

const storageAdapter =
  !isReactNative && typeof window === 'undefined'
    ? undefined
    : AsyncStorage;

/**
 * Shared Supabase client for Expo (iOS, Android, Web).
 * Null when .env.local has not been configured yet so local prototype mode still works.
 */
export const supabase = isSupabaseConfigured()
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        storage: storageAdapter,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: isWebBrowser,
      },
    })
  : null;
