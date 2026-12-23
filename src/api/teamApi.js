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

// ============================================================================
// SECURE TEAM INVITE CODES / QR LINKS (004_team_invite_join.sql)
// ============================================================================

export const WEB_PORTAL_BASE_URL = (
  process.env.EXPO_PUBLIC_WEB_PORTAL_URL || 'https://ezkora.ezkora.workers.dev'
)
  .trim()
  .replace(/\/+$/, '');

/**
 * Build the canonical website join URL encoded inside Team QRs & Share Links.
 */
export function buildTeamInviteUrl(token, teamId) {
  if (!token) return '';
  const queryParts = [`token=${encodeURIComponent(String(token).trim())}`];
  if (teamId && isUuid(teamId)) {
    queryParts.push(`team=${encodeURIComponent(String(teamId).trim())}`);
  }
  return `${WEB_PORTAL_BASE_URL}/join?${queryParts.join('&')}`;
}

/**
 * Parse a raw 8-char invite code, pasted join URL, or JSON payload.
 */
export function parseTeamInviteInput(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) {
    return { tokenOrCode: '', expectedTeamId: null };
  }

  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw);
      const tokenOrCode = String(
        parsed.token || parsed.shortCode || parsed.code || parsed.invite || ''
      ).trim();
      const teamCandidate = parsed.teamId || parsed.team || null;
      const expectedTeamId = teamCandidate && isUuid(String(teamCandidate)) ? String(teamCandidate) : null;
      if (tokenOrCode) {
        return { tokenOrCode, expectedTeamId };
      }
    } catch {
      // Fall through to URL/raw parsing
    }
  }

  if (/^https?:\/\//i.test(raw) || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || raw.startsWith('/join')) {
    try {
      const url = raw.startsWith('/') ? new URL(raw, WEB_PORTAL_BASE_URL) : new URL(raw);
      const params = url.searchParams;
      const tokenParam =
        params.get('token') ||
        params.get('t') ||
        params.get('code') ||
        params.get('c') ||
        params.get('invite');
      const teamParam = params.get('team') || params.get('teamId');
      const expectedTeamId = teamParam && isUuid(teamParam.trim()) ? teamParam.trim() : null;

      if (tokenParam && tokenParam.trim()) {
        return { tokenOrCode: tokenParam.trim(), expectedTeamId };
      }

      const parts = url.pathname.split('/').filter(Boolean);
      const joinIdx = parts.findIndex((p) => p.toLowerCase() === 'join');
      if (joinIdx !== -1 && parts[joinIdx + 1]) {
        return { tokenOrCode: decodeURIComponent(parts[joinIdx + 1]).trim(), expectedTeamId };
      }
    } catch {
      // Fall through to raw code
    }
  }

  return { tokenOrCode: raw, expectedTeamId: null };
}

/**
 * Normalize backend Postgres/Supabase RPC invite errors into user-friendly copy.
 */
export function normalizeTeamInviteError(err) {
  const msg = String(err?.message || err || 'Unable to process team invite.');
  const lower = msg.toLowerCase();

  if (lower.includes('too many invalid invite attempts') || lower.includes('wait 15 minutes')) {
    return 'Too many invalid code attempts. Please wait 15 minutes and try again.';
  }
  if (lower.includes('rate limit reached') || lower.includes('too many invites created')) {
    return 'Invite generation limit reached for now. Please wait before creating another invite.';
  }
  if (lower.includes('active invite limit reached')) {
    return msg;
  }
  if (lower.includes('expired')) {
    return 'This invite has expired. Ask the team captain for a fresh QR code or link.';
  }
  if (lower.includes('revoked')) {
    return 'This invite was revoked by the team captain and is no longer valid.';
  }
  if (lower.includes('already been used') || lower.includes('maximum number of uses')) {
    return 'This invite has already reached its usage limit. Request a new one from the captain.';
  }
  if (lower.includes('does not belong to the requested team') || lower.includes('does not match the selected team')) {
    return 'This invite code does not match the expected team.';
  }
  if (lower.includes('verify your email')) {
    return 'Please verify your email address before creating or joining via team invites.';
  }
  if (lower.includes('only team owners or captains')) {
    return 'Only team owners or captains can create or revoke team invites.';
  }
  if (lower.includes('invalid team invite')) {
    return 'Invalid team invite code or link. Double-check and try again.';
  }
  if (lower.includes('network') || lower.includes('failed to fetch')) {
    return 'Network error while reaching the server. Check your connection and retry.';
  }
  return msg;
}

/**
 * Ask the Supabase backend to generate a cryptographically random invite (never generated on client).
 */
export async function createTeamInviteInDb(
  teamId,
  {
    inviteType = 'qr',
    maxUses = 15,
    expiresInHours = 24,
    intendedRole = 'Player',
    includeShortCode = true,
  } = {}
) {
  const client = requireSupabase();
  if (!isUuid(teamId)) {
    throw new Error('A valid team UUID is required to generate an invite.');
  }

  const { data, error } = await client.rpc('create_team_invite', {
    p_team_id: teamId,
    p_invite_type: inviteType,
    p_max_uses: maxUses,
    p_expires_in_hours: expiresInHours,
    p_intended_role: intendedRole,
    p_include_short_code: includeShortCode,
  });

  if (error) {
    throw new Error(normalizeTeamInviteError(error));
  }

  const token = data?.token || '';
  const resolvedTeamId = data?.teamId || teamId;
  return {
    inviteId: data?.inviteId || null,
    teamId: resolvedTeamId,
    token,
    shortCode: data?.shortCode || '',
    inviteUrl: buildTeamInviteUrl(token, resolvedTeamId),
    inviteType: data?.inviteType || inviteType,
    intendedRole: data?.intendedRole || intendedRole,
    maxUses: data?.maxUses ?? maxUses,
    expiresAt: data?.expiresAt || null,
  };
}

/**
 * List safe non-secret invite metadata for a team (manager-only enforced by RLS/RPC).
 */
export async function listTeamInvitesInDb(teamId) {
  const client = requireSupabase();
  if (!isUuid(teamId)) return [];

  const { data, error } = await client.rpc('list_team_invites', {
    p_team_id: teamId,
  });

  if (error) {
    throw new Error(normalizeTeamInviteError(error));
  }

  return (Array.isArray(data) ? data : []).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    inviteType: row.invite_type,
    intendedRole: row.intended_role,
    maxUses: row.max_uses,
    useCount: row.use_count,
    status: row.status,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  }));
}

/**
 * Revoke a single invite immediately.
 */
export async function revokeTeamInviteInDb(inviteId) {
  const client = requireSupabase();
  if (!isUuid(inviteId)) {
    throw new Error('Valid invite ID is required.');
  }

  const { data, error } = await client.rpc('revoke_team_invite', {
    p_invite_id: inviteId,
  });
  if (error) {
    throw new Error(normalizeTeamInviteError(error));
  }
  return data;
}

/**
 * Revoke all currently active invites for a team.
 */
export async function revokeAllTeamInvitesInDb(teamId) {
  const client = requireSupabase();
  if (!isUuid(teamId)) {
    throw new Error('Valid team ID is required.');
  }

  const { data, error } = await client.rpc('revoke_all_team_invites', {
    p_team_id: teamId,
  });
  if (error) {
    throw new Error(normalizeTeamInviteError(error));
  }
  return data;
}

/**
 * Validate a team invite code or link and fetch team preview metadata before joining.
 */
export async function previewTeamInviteInDb(rawInput) {
  const client = requireSupabase();
  const { tokenOrCode, expectedTeamId } = parseTeamInviteInput(rawInput);
  if (!tokenOrCode) {
    throw new Error('Please enter a valid invite code or link.');
  }

  const { data, error } = await client.rpc('get_team_invite_preview', {
    p_token_or_code: tokenOrCode,
    p_expected_team_id: expectedTeamId,
  });

  if (error) {
    throw new Error(normalizeTeamInviteError(error));
  }

  return {
    ...(data || {}),
    tokenOrCode,
    expectedTeamId,
  };
}

/**
 * Atomically join a team using a validated invite code or token.
 */
export async function joinTeamWithInviteInDb(rawInput, explicitTeamId = null) {
  const client = requireSupabase();
  const { tokenOrCode, expectedTeamId } = parseTeamInviteInput(rawInput);
  if (!tokenOrCode) {
    throw new Error('Please enter a valid invite code or link.');
  }

  const resolvedExpectedTeamId =
    explicitTeamId && isUuid(explicitTeamId) ? explicitTeamId : expectedTeamId;

  const { data, error } = await client.rpc('join_team_with_invite', {
    p_token_or_code: tokenOrCode,
    p_expected_team_id: resolvedExpectedTeamId,
  });

  if (error) {
    throw new Error(normalizeTeamInviteError(error));
  }

  return data;
}
