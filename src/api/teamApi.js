import { isSupabaseConfigured, supabase } from './supabase.js';
import { isUuid } from './profileApi.js';

function requireSupabase() {
  if (!isSupabaseConfigured() || !supabase) {
    throw new Error('Supabase is not configured. Check EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY.');
  }
  return supabase;
}

const TEAM_SELECT = `
  id,
  name,
  short_name,
  description,
  logo_url,
  location,
  owner_id,
  captain_id,
  invite_code,
  created_at,
  updated_at,
  team_members (
    id,
    team_id,
    player_id,
    role,
    is_captain,
    status,
    invited_by,
    joined_at,
    created_at,
    profile:profiles!team_members_player_id_fkey (
      id,
      player_uid,
      username,
      display_name,
      avatar_url,
      player_role,
      batting_style,
      bowling_style
    )
  )
`;

function mapMemberRow(m) {
  const profile = m?.profile || {};
  const displayName = profile.display_name || profile.username || 'Player';
  const battingStyle = profile.batting_style || 'Right-Handed';
  const bowlingStyle = profile.bowling_style || 'None';
  const styleLabel =
    bowlingStyle && bowlingStyle !== 'None'
      ? `${battingStyle} / ${bowlingStyle}`
      : battingStyle;

  return {
    id: m.player_id,
    memberRowId: m.id,
    playerId: m.player_id,
    userId: m.player_id,
    playerUid: profile.player_uid || '',
    name: displayName,
    username: profile.username || '',
    role: m.role || profile.player_role || 'Player',
    style: styleLabel,
    battingStyle,
    bowlingStyle,
    isCaptain: Boolean(m.is_captain),
    status: m.status || 'accepted',
    invitedBy: m.invited_by || null,
    avatar:
      profile.avatar_url ||
      `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=1e3a29&color=23c55e`,
    joinedAt: m.joined_at || m.created_at,
  };
}

export function mapTeamRowToAppTeam(row) {
  if (!row) return null;
  const members = Array.isArray(row.team_members) ? row.team_members.map(mapMemberRow) : [];
  const shortName = row.short_name || (row.name || 'TM').slice(0, 3).toUpperCase();

  return {
    id: row.id,
    teamId: row.id,
    name: row.name,
    shortName,
    description: row.description || '',
    location: row.location || 'Local Ground',
    sport: 'Cricket',
    teamType: 'Club',
    ownerId: row.owner_id,
    captainId: row.captain_id,
    inviteCode: row.invite_code || '',
    logo:
      row.logo_url ||
      `https://ui-avatars.com/api/?name=${encodeURIComponent(row.name || shortName)}&background=1e3a29&color=23c55e&bold=true`,
    members,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Fetch all teams with joined squad members & player profiles.
 */
export async function fetchTeams() {
  if (!isSupabaseConfigured() || !supabase) return [];

  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_SELECT)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data || []).map(mapTeamRowToAppTeam);
}

/**
 * Fetch teams owned, captained, or joined (accepted) by a user.
 */
export async function fetchMyTeams(userId) {
  if (!isSupabaseConfigured() || !supabase || !isUuid(userId)) return [];

  const allTeams = await fetchTeams();
  return allTeams.filter(
    (t) =>
      t.ownerId === userId ||
      t.captainId === userId ||
      (t.members || []).some((m) => m.playerId === userId && m.status === 'accepted')
  );
}

/**
 * Search teams by name or short code.
 */
export async function searchTeamsInDb(query) {
  if (!isSupabaseConfigured() || !supabase) return [];
  const clean = String(query || '').trim();
  if (!clean) return fetchTeams();

  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_SELECT)
    .or(`name.ilike.%${clean}%,short_name.ilike.%${clean}%`)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data || []).map(mapTeamRowToAppTeam);
}

/**
 * Fetch a single team with members by team UUID.
 */
export async function fetchTeamById(teamId) {
  if (!isSupabaseConfigured() || !supabase || !isUuid(teamId)) return null;

  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_SELECT)
    .eq('id', teamId)
    .maybeSingle();

  if (error) throw error;
  return data ? mapTeamRowToAppTeam(data) : null;
}

/**
 * Create a new team in Supabase and automatically add the creator as Owner, Captain,
 * and accepted initial squad member.
 */
export async function createTeamInDb(
  { name, shortName, location, logo, description },
  creatorId
) {
  const client = requireSupabase();
  if (!isUuid(creatorId)) {
    throw new Error('You must be signed in with a real account to create a team.');
  }

  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Team name is required.');
  }
  const cleanShort = String(shortName || cleanName.slice(0, 3)).trim().toUpperCase();
  const cleanLocation = String(location || 'Local Ground').trim();
  const logoUrl =
    logo ||
    `https://ui-avatars.com/api/?name=${encodeURIComponent(cleanName)}&background=1e3a29&color=23c55e&bold=true`;

  const { data: teamRow, error: teamError } = await client
    .from('teams')
    .insert({
      name: cleanName,
      short_name: cleanShort,
      description: description || null,
      logo_url: logoUrl,
      location: cleanLocation,
      owner_id: creatorId,
      captain_id: creatorId,
    })
    .select('id')
    .single();

  if (teamError) throw teamError;

  const { error: memberError } = await client.from('team_members').insert({
    team_id: teamRow.id,
    player_id: creatorId,
    role: 'Captain',
    is_captain: true,
    status: 'accepted',
    invited_by: creatorId,
    joined_at: new Date().toISOString(),
  });

  if (memberError) {
    // Clean up orphaned team row if captain member insert fails
    await client.from('teams').delete().eq('id', teamRow.id);
    throw memberError;
  }

  return fetchTeamById(teamRow.id);
}

/**
 * Add or invite a player to a team in `public.team_members`.
 */
export async function addMemberToTeamInDb(
  teamId,
  playerId,
  { invitedBy = null, role = 'Player', status = 'accepted' } = {}
) {
  const client = requireSupabase();
  if (!isUuid(teamId) || !isUuid(playerId)) {
    throw new Error('Valid team ID and player ID are required.');
  }

  const { data: existing, error: lookupError } = await client
    .from('team_members')
    .select('id, status')
    .eq('team_id', teamId)
    .eq('player_id', playerId)
    .maybeSingle();

  if (lookupError) throw lookupError;

  if (existing) {
    if (existing.status === 'rejected') {
      const { error: reInviteError } = await client
        .from('team_members')
        .update({
          status,
          invited_by: invitedBy,
          joined_at: status === 'accepted' ? new Date().toISOString() : null,
        })
        .eq('id', existing.id);
      if (reInviteError) throw reInviteError;
      return fetchTeamById(teamId);
    }
    throw new Error('Player is already in this team.');
  }

  const { error: insertError } = await client.from('team_members').insert({
    team_id: teamId,
    player_id: playerId,
    role: role || 'Player',
    is_captain: false,
    status,
    invited_by: invitedBy,
    joined_at: status === 'accepted' ? new Date().toISOString() : null,
  });

  if (insertError) throw insertError;
  return fetchTeamById(teamId);
}

/**
 * Accept or reject a pending team invitation.
 */
export async function respondToTeamInviteInDb(teamId, playerId, status) {
  const client = requireSupabase();
  if (!['accepted', 'rejected'].includes(status)) {
    throw new Error('Invalid invite response status.');
  }

  const { error } = await client
    .from('team_members')
    .update({
      status,
      joined_at: status === 'accepted' ? new Date().toISOString() : null,
    })
    .eq('team_id', teamId)
    .eq('player_id', playerId);

  if (error) throw error;
  return fetchTeamById(teamId);
}

/**
 * Fetch pending team invitations for a player.
 */
export async function fetchPendingTeamInvites(playerId) {
  if (!isSupabaseConfigured() || !supabase || !isUuid(playerId)) return [];

  const { data, error } = await supabase
    .from('team_members')
    .select(`
      id,
      team_id,
      role,
      status,
      invited_by,
      created_at,
      team:teams!team_members_team_id_fkey (
        id,
        name,
        short_name,
        logo_url,
        location,
        captain_id
      ),
      inviter:profiles!team_members_invited_by_fkey (
        id,
        display_name,
        username,
        avatar_url
      )
    `)
    .eq('player_id', playerId)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data || []).map((row) => {
    const teamName = row.team?.name || 'Team';
    const inviterName =
      row.inviter?.display_name ||
      (row.inviter?.username ? `@${row.inviter.username}` : 'Team Captain');
    return {
      id: row.id,
      teamId: row.team_id,
      teamName,
      teamShortName: row.team?.short_name || '',
      teamLogo:
        row.team?.logo_url ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(teamName)}&background=1e3a29&color=23c55e&bold=true`,
      teamLocation: row.team?.location || 'Local Ground',
      role: row.role || 'Player',
      status: row.status,
      invitedById: row.invited_by || null,
      invitedByName: inviterName,
      createdAt: row.created_at,
    };
  });
}

/**
 * Remove a squad member from a team (owner/captain check enforced by both client & RLS).
 */
export async function removeMemberFromTeamInDb(teamId, playerId) {
  const client = requireSupabase();
  const { error } = await client
    .from('team_members')
    .delete()
    .eq('team_id', teamId)
    .eq('player_id', playerId);

  if (error) throw error;
  return fetchTeamById(teamId);
}
