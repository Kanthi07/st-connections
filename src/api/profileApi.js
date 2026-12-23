import { isSupabaseConfigured, supabase } from './supabase.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

/**
 * Maps a `public.profiles` database row (+ optional auth user) into the app's
 * Zustand `{ account, sportProfiles, activeSport }` shape.
 */
export function mapProfileRowToAppUser(row, authUser = null) {
  if (!row) return null;

  const displayName = row.display_name || row.username || 'Player';
  const avatar =
    row.avatar_url ||
    `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=1e3a29&color=23c55e`;

  const account = {
    id: row.id,
    playerUid: row.player_uid,
    name: displayName,
    username: row.username,
    email: authUser?.email || '',
    location: row.location || '',
    avatar,
    followers: 0,
    following: 0,
    posts: 0,
  };

  const cricketProfile = {
    id: `prof_${row.id}`,
    sport: 'Cricket',
    role: row.player_role || 'All-Rounder',
    battingStyle: row.batting_style || 'Right-Handed',
    bowlingStyle: row.bowling_style || 'None',
    experience: row.experience || 'Club',
    primaryTeam: '',
    teams: [],
    interests: Array.isArray(row.interests) ? row.interests : [],
  };

  return {
    id: row.id,
    playerUid: row.player_uid,
    account,
    sportProfiles: [cricketProfile],
    activeSport: 'Cricket',
  };
}

/**
 * Fetch a player profile by auth/profile UUID.
 */
export async function getProfileById(userId) {
  if (!isSupabaseConfigured() || !supabase || !isUuid(userId)) return null;

  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  if (error) throw error;
  return data ? mapProfileRowToAppUser(data) : null;
}

async function searchProfileByIdentifierRpc(identifier) {
  if (!isSupabaseConfigured() || !supabase || !identifier) return { handled: false, user: null };
  const { data, error } = await supabase.rpc('search_player_by_identifier', {
    p_identifier: String(identifier).trim(),
  });
  if (error) {
    // Allow fallback when 004_team_invite_join.sql hasn't been applied yet
    if (error.code === 'PGRST202' || error.code === '42883' || /does not exist/i.test(error.message || '')) {
      return { handled: false, user: null };
    }
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return { handled: true, user: row ? mapProfileRowToAppUser(row) : null };
}

/**
 * Search for a player by their public SP-XXXX-XXXX Player UID.
 */
export async function getProfileByPlayerUid(playerUid) {
  if (!isSupabaseConfigured() || !supabase || !playerUid) return null;
  const cleanUid = String(playerUid).trim().toUpperCase().replace(/\s+/g, '');

  const rpcRes = await searchProfileByIdentifierRpc(cleanUid);
  if (rpcRes.handled) return rpcRes.user;

  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('player_uid', cleanUid)
    .maybeSingle();

  if (error) throw error;
  return data ? mapProfileRowToAppUser(data) : null;
}

/**
 * Search for a player by username (case-insensitive).
 */
export async function getProfileByUsername(username) {
  if (!isSupabaseConfigured() || !supabase || !username) return null;
  const cleanUsername = String(username).trim().toLowerCase().replace(/^@/, '');

  const rpcRes = await searchProfileByIdentifierRpc(`@${cleanUsername}`);
  if (rpcRes.handled) return rpcRes.user;

  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('username', cleanUsername)
    .maybeSingle();

  if (error) throw error;
  return data ? mapProfileRowToAppUser(data) : null;
}

/**
 * List registered player profiles from Supabase (used for player directory/search).
 */
export async function listProfiles(limit = 50) {
  if (!isSupabaseConfigured() || !supabase) return [];

  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data || []).map((row) => mapProfileRowToAppUser(row));
}

/**
 * Create or update the authenticated user's `public.profiles` row.
 */
export async function upsertProfile(userId, fields = {}, authUser = null) {
  if (!isSupabaseConfigured() || !supabase) {
    throw new Error('Supabase is not configured yet.');
  }
  if (!isUuid(userId)) {
    throw new Error('A valid authenticated user ID is required to update profile.');
  }

  const payload = { id: userId };

  if (fields.username !== undefined) {
    payload.username = String(fields.username).trim().toLowerCase().replace(/^@/, '');
  }
  if (fields.displayName !== undefined || fields.name !== undefined) {
    payload.display_name = (fields.displayName || fields.name || 'Player').trim();
  }
  if (fields.avatarUrl !== undefined || fields.avatar !== undefined) {
    payload.avatar_url = fields.avatarUrl || fields.avatar || null;
  }
  if (fields.location !== undefined) {
    payload.location = fields.location ? String(fields.location).trim() : null;
  }
  if (fields.playerRole !== undefined || fields.role !== undefined) {
    const rawRole = fields.playerRole || fields.role;
    payload.player_role = rawRole === 'Batter' ? 'Batsman' : rawRole;
  }
  if (fields.battingStyle !== undefined) {
    payload.batting_style = fields.battingStyle;
  }
  if (fields.bowlingStyle !== undefined) {
    payload.bowling_style = fields.bowlingStyle;
  }
  if (fields.experience !== undefined) {
    payload.experience = fields.experience;
  }
  if (fields.interests !== undefined) {
    payload.interests = Array.isArray(fields.interests) ? fields.interests : [];
  }

  const { data, error } = await supabase
    .from('profiles')
    .upsert(payload, { onConflict: 'id' })
    .select('*')
    .single();

  if (error) throw error;
  return mapProfileRowToAppUser(data, authUser);
}
