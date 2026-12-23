import { isSupabaseConfigured, supabase } from './supabase.js';
import { isUuid } from './profileApi.js';
import {
  canTransitionMatchStatus,
  generateClientRequestId,
  normalizeDbMatchStatus,
  toUiMatchStatus,
  validateMatchCreationPayload,
} from '../engine/matchLifecycle.js';

function requireSupabase() {
  if (!isSupabaseConfigured() || !supabase) {
    throw new Error('Supabase is not configured. Check EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY.');
  }
  return supabase;
}

const MATCH_SELECT = `
  id,
  created_by,
  scorer_ids,
  tournament_id,
  fixture_id,
  fixture_stage,
  fixture_round,
  fixture_match_number,
  fixture_group,
  team_a_id,
  team_b_id,
  format,
  match_type,
  overs_per_innings,
  venue,
  scheduled_at,
  date_label,
  time_label,
  toss_winner_team_id,
  toss_decision,
  first_innings_batting_team_id,
  first_innings_bowling_team_id,
  visibility,
  status,
  status_reason,
  winner_team_id,
  player_of_match_id,
  result_text,
  match_situation_text,
  score_a,
  overs_a,
  score_b,
  overs_b,
  live_state,
  overlay_token,
  client_request_id,
  last_scored_at,
  completed_at,
  abandoned_at,
  cancelled_at,
  created_at,
  updated_at,
  team_a:teams!matches_team_a_id_fkey (
    id,
    name,
    short_name,
    logo_url,
    location,
    owner_id,
    captain_id
  ),
  team_b:teams!matches_team_b_id_fkey (
    id,
    name,
    short_name,
    logo_url,
    location,
    owner_id,
    captain_id
  ),
  match_players (
    id,
    team_id,
    player_id,
    is_playing_xi,
    is_captain,
    is_wicketkeeper,
    batting_order,
    profile:profiles!match_players_player_id_fkey (
      id,
      player_uid,
      username,
      display_name,
      avatar_url,
      player_role,
      batting_style,
      bowling_style
    )
  ),
  innings (
    id,
    innings_number,
    is_super_over,
    super_over_number,
    batting_team_id,
    bowling_team_id,
    total_runs,
    total_wickets,
    legal_balls,
    target_runs,
    status,
    striker_id,
    non_striker_id,
    current_bowler_id,
    wicketkeeper_id
  )
`;

function mapTeamMini(teamRow, fallbackName = 'Team') {
  const name = teamRow?.name || fallbackName;
  const shortName = teamRow?.short_name || name.slice(0, 3).toUpperCase();
  return {
    id: teamRow?.id || null,
    name,
    shortName,
    location: teamRow?.location || 'Local Ground',
    ownerId: teamRow?.owner_id || null,
    captainId: teamRow?.captain_id || null,
    logo:
      teamRow?.logo_url ||
      `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=1e3a29&color=23c55e&bold=true`,
  };
}

function mapMatchPlayerRow(mp) {
  const p = mp?.profile || {};
  const displayName = p.display_name || p.username || 'Player';
  const battingStyle = p.batting_style || 'Right-Handed';
  const bowlingStyle = p.bowling_style || 'None';
  const styleLabel =
    bowlingStyle && bowlingStyle !== 'None' ? `${battingStyle} / ${bowlingStyle}` : battingStyle;

  return {
    id: mp.player_id,
    playerId: mp.player_id,
    userId: mp.player_id,
    teamId: mp.team_id,
    playerUid: p.player_uid || '',
    name: displayName,
    username: p.username || '',
    role: p.player_role || 'Player',
    style: styleLabel,
    battingStyle,
    bowlingStyle,
    isPlayingXI: Boolean(mp.is_playing_xi),
    isCaptain: Boolean(mp.is_captain),
    isWicketkeeper: Boolean(mp.is_wicketkeeper),
    battingOrder: mp.batting_order ?? null,
    avatar:
      p.avatar_url ||
      `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=1e3a29&color=23c55e`,
  };
}

export function mapMatchRowToAppMatch(row) {
  if (!row) return null;

  const teamAObj = mapTeamMini(row.team_a, 'Team A');
  const teamBObj = mapTeamMini(row.team_b, 'Team B');

  const allPlayers = Array.isArray(row.match_players) ? row.match_players.map(mapMatchPlayerRow) : [];
  const playingXI_A = allPlayers
    .filter((p) => p.teamId === row.team_a_id && p.isPlayingXI)
    .sort((a, b) => (a.battingOrder ?? 99) - (b.battingOrder ?? 99));
  const playingXI_B = allPlayers
    .filter((p) => p.teamId === row.team_b_id && p.isPlayingXI)
    .sort((a, b) => (a.battingOrder ?? 99) - (b.battingOrder ?? 99));

  const tossWinner =
    row.toss_winner_team_id === row.team_a_id
      ? teamAObj.name
      : row.toss_winner_team_id === row.team_b_id
      ? teamBObj.name
      : teamAObj.name;

  const firstInningsBattingTeam =
    row.first_innings_batting_team_id === row.team_b_id ? teamBObj.name : teamAObj.name;
  const firstInningsBowlingTeam =
    row.first_innings_bowling_team_id === row.team_a_id ? teamAObj.name : teamBObj.name;

  const winnerName =
    row.winner_team_id === row.team_a_id
      ? teamAObj.name
      : row.winner_team_id === row.team_b_id
      ? teamBObj.name
      : row.live_state?.winner || null;

  const inningsList = Array.isArray(row.innings)
    ? [...row.innings].sort((a, b) => a.innings_number - b.innings_number)
    : [];
  const firstInningsRow = inningsList.find((inn) => inn.innings_number === 1) || null;
  const findPlayerById = (pid) => allPlayers.find((p) => p.playerId === pid) || null;

  const strikerPlayer = firstInningsRow?.striker_id ? findPlayerById(firstInningsRow.striker_id) : null;
  const nonStrikerPlayer = firstInningsRow?.non_striker_id
    ? findPlayerById(firstInningsRow.non_striker_id)
    : null;
  const bowlerPlayer = firstInningsRow?.current_bowler_id
    ? findPlayerById(firstInningsRow.current_bowler_id)
    : null;
  const keeperPlayer = firstInningsRow?.wicketkeeper_id
    ? findPlayerById(firstInningsRow.wicketkeeper_id)
    : null;

  const dbStatus = normalizeDbMatchStatus(row.status);
  const uiStatus = toUiMatchStatus(dbStatus);
  const scorerIds = Array.isArray(row.scorer_ids) ? row.scorer_ids : [];
  const liveState =
    row.live_state && typeof row.live_state === 'object' && Object.keys(row.live_state).length > 0
      ? row.live_state
      : null;

  const scheduledDateStr =
    row.date_label ||
    (row.scheduled_at ? new Date(row.scheduled_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Today');
  const scheduledTimeStr =
    row.time_label ||
    (row.scheduled_at ? new Date(row.scheduled_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');

  return {
    id: row.id,
    matchId: row.id,
    createdBy: row.created_by,
    creatorId: row.created_by,
    ownerId: row.created_by,
    scorerId: row.created_by,
    scorers: scorerIds,
    tournamentId: row.tournament_id || null,
    fixtureId: row.fixture_id || null,
    teamA: teamAObj.name,
    teamB: teamBObj.name,
    teamAId: row.team_a_id,
    teamBId: row.team_b_id,
    teamAObj: { ...teamAObj, members: playingXI_A },
    teamBObj: { ...teamBObj, members: playingXI_B },
    matchDraft: {
      teamAId: row.team_a_id,
      teamBId: row.team_b_id,
      teamAPlayingXI: playingXI_A.map((p) => p.id),
      teamBPlayingXI: playingXI_B.map((p) => p.id),
    },
    format: row.format || 'T20',
    type: row.match_type || 'Friendly',
    venue: row.venue || 'Local Ground',
    date: scheduledDateStr,
    time: scheduledTimeStr,
    scheduledAt: row.scheduled_at || null,
    oversPerInnings: row.overs_per_innings || 20,
    tossWinner,
    tossWinnerTeamId: row.toss_winner_team_id || null,
    decision: row.toss_decision || 'bat',
    firstInningsBattingTeam,
    firstInningsBowlingTeam,
    firstInningsBattingTeamId: row.first_innings_batting_team_id || row.team_a_id,
    firstInningsBowlingTeamId: row.first_innings_bowling_team_id || row.team_b_id,
    playingXI_A,
    playingXI_B,
    firstInningsSetup:
      liveState?.firstInningsSetup ||
      (strikerPlayer || nonStrikerPlayer || bowlerPlayer
        ? {
            striker: strikerPlayer ? { ...strikerPlayer, runs: 0, balls: 0, fours: 0, sixes: 0 } : null,
            nonStriker: nonStrikerPlayer ? { ...nonStrikerPlayer, runs: 0, balls: 0, fours: 0, sixes: 0 } : null,
            bowler: bowlerPlayer
              ? { ...bowlerPlayer, overs: '0.0', maidens: 0, runsConceded: 0, wickets: 0 }
              : null,
            wicketkeeper: keeperPlayer || null,
          }
        : undefined),
    innings: inningsList,
    status: uiStatus,
    dbStatus,
    statusReason: row.status_reason || null,
    scoreA: row.score_a || '0/0',
    oversA: row.overs_a || '0.0 Ov',
    scoreB: row.score_b || '-/-',
    oversB: row.overs_b || 'Yet to bat',
    winner: winnerName,
    winnerId: row.winner_team_id || null,
    resultText: row.result_text || '',
    matchSituationText: row.match_situation_text || '',
    liveState,
    overlayToken: row.overlay_token || null,
    clientRequestId: row.client_request_id || null,
    isFreshMatch: dbStatus === 'live' && !liveState,
    lastScoredAt: row.last_scored_at ? new Date(row.last_scored_at).getTime() : null,
    completedAt: row.completed_at || null,
    abandonedAt: row.abandoned_at || null,
    cancelledAt: row.cancelled_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    source: 'supabase',
  };
}

/**
 * Fetch a single match with teams, match_players, and innings by match UUID.
 */
export async function fetchMatchById(matchId) {
  if (!isSupabaseConfigured() || !supabase || !isUuid(matchId)) return null;

  const { data, error } = await supabase
    .from('matches')
    .select(MATCH_SELECT)
    .eq('id', matchId)
    .maybeSingle();

  if (error) throw error;
  return data ? mapMatchRowToAppMatch(data) : null;
}

/**
 * Fetch all visible matches (newest first) with teams, players, and innings.
 */
export async function fetchMatchesFromDb({ limit = 100 } = {}) {
  if (!isSupabaseConfigured() || !supabase) return [];

  const { data, error } = await supabase
    .from('matches')
    .select(MATCH_SELECT)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data || []).map(mapMatchRowToAppMatch);
}

/**
 * Atomically create a match + its match_players (+ Innings 1 if live) in PostgreSQL
 * via `create_match_with_players` RPC. Prevents partial writes and duplicate creation.
 */
export async function createMatchInDb(matchInput) {
  const client = requireSupabase();
  const validation = validateMatchCreationPayload(matchInput, { requireUuidIds: true });
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const { normalized } = validation;
  const setup = matchInput.firstInningsSetup || {};

  const tossWinnerTeamId =
    matchInput.tossWinnerTeamId ||
    (matchInput.tossWinner === matchInput.teamB ? normalized.teamBId : normalized.teamAId);

  const firstInningsBattingTeamId =
    matchInput.firstInningsBattingTeamId ||
    (matchInput.firstInningsBattingTeam === matchInput.teamB ? normalized.teamBId : normalized.teamAId);

  const firstInningsBowlingTeamId =
    matchInput.firstInningsBowlingTeamId ||
    (firstInningsBattingTeamId === normalized.teamAId ? normalized.teamBId : normalized.teamAId);

  const playersPayload = [
    ...normalized.playingXI_A.map((p, idx) => ({
      teamId: normalized.teamAId,
      playerId: p.playerId || p.id,
      isPlayingXI: true,
      isCaptain: Boolean(p.isCaptain || p.id === matchInput.teamAObj?.captainId),
      isWicketkeeper: Boolean(
        setup.wicketkeeper && (setup.wicketkeeper.playerId || setup.wicketkeeper.id) === (p.playerId || p.id)
      ),
      battingOrder: idx + 1,
    })),
    ...normalized.playingXI_B.map((p, idx) => ({
      teamId: normalized.teamBId,
      playerId: p.playerId || p.id,
      isPlayingXI: true,
      isCaptain: Boolean(p.isCaptain || p.id === matchInput.teamBObj?.captainId),
      isWicketkeeper: Boolean(
        setup.wicketkeeper && (setup.wicketkeeper.playerId || setup.wicketkeeper.id) === (p.playerId || p.id)
      ),
      battingOrder: idx + 1,
    })),
  ];

  const scorerIds = (Array.isArray(matchInput.scorers) ? matchInput.scorers : [])
    .filter((id) => isUuid(id));

  const payload = {
    clientRequestId: normalized.clientRequestId || generateClientRequestId(),
    teamAId: normalized.teamAId,
    teamBId: normalized.teamBId,
    tournamentId: isUuid(matchInput.tournamentId) ? matchInput.tournamentId : null,
    fixtureId: matchInput.fixtureId || null,
    format: matchInput.format || 'T20',
    matchType: matchInput.type || 'Friendly',
    oversPerInnings: normalized.oversPerInnings,
    venue: normalized.venue,
    scheduledAt: matchInput.scheduledAt || new Date().toISOString(),
    dateLabel: matchInput.date || null,
    timeLabel: matchInput.time || null,
    tossWinnerTeamId: isUuid(tossWinnerTeamId) ? tossWinnerTeamId : null,
    tossDecision: String(matchInput.decision || 'bat').toLowerCase() === 'bowl' ? 'bowl' : 'bat',
    firstInningsBattingTeamId,
    firstInningsBowlingTeamId,
    visibility: matchInput.visibility || 'public',
    status: normalized.dbStatus,
    scorerIds,
    players: playersPayload,
    strikerId: setup.striker?.playerId || setup.striker?.id || null,
    nonStrikerId: setup.nonStriker?.playerId || setup.nonStriker?.id || null,
    bowlerId: setup.bowler?.playerId || setup.bowler?.id || null,
    wicketkeeperId: setup.wicketkeeper?.playerId || setup.wicketkeeper?.id || null,
    liveState: matchInput.liveState || (normalized.dbStatus === 'live' ? { firstInningsSetup: setup } : {}),
  };

  const { data: createdMatchId, error } = await client.rpc('create_match_with_players', {
    p_payload: payload,
  });

  if (error) {
    throw error;
  }

  const hydrated = await fetchMatchById(createdMatchId);
  if (!hydrated) {
    throw new Error('Match was saved, but its full record could not be reloaded. Please refresh Matches.');
  }
  return hydrated;
}

/**
 * Transition a match along its valid lifecycle via `transition_match_status` RPC.
 */
export async function transitionMatchLifecycleInDb(matchId, nextStatus, updates = {}) {
  const client = requireSupabase();
  if (!isUuid(matchId)) {
    throw new Error('A valid match ID is required to update match lifecycle.');
  }

  const nextDbStatus = normalizeDbMatchStatus(nextStatus);
  if (updates.currentStatus && !canTransitionMatchStatus(updates.currentStatus, nextDbStatus)) {
    throw new Error(
      `Cannot transition match from "${updates.currentStatus}" to "${toUiMatchStatus(nextDbStatus)}".`
    );
  }

  const rpcUpdates = {
    statusReason: updates.statusReason || null,
    resultText: updates.resultText || null,
    winnerTeamId: isUuid(updates.winnerTeamId) ? updates.winnerTeamId : null,
    scoreA: updates.scoreA || null,
    oversA: updates.oversA || null,
    scoreB: updates.scoreB || null,
    oversB: updates.oversB || null,
    liveState: updates.liveState !== undefined ? updates.liveState : undefined,
  };

  const { error } = await client.rpc('transition_match_status', {
    p_match_id: matchId,
    p_next_status: nextDbStatus,
    p_updates: rpcUpdates,
  });

  if (error) throw error;
  return fetchMatchById(matchId);
}

/**
 * Persist live scorecard / match state updates to `public.matches`.
 */
export async function updateMatchInDb(matchId, updatedFields = {}) {
  if (!isSupabaseConfigured() || !supabase || !isUuid(matchId)) return null;

  const patch = {};
  if (updatedFields.status !== undefined) {
    patch.status = normalizeDbMatchStatus(updatedFields.status);
  }
  if (updatedFields.scoreA !== undefined) patch.score_a = String(updatedFields.scoreA);
  if (updatedFields.oversA !== undefined) patch.overs_a = String(updatedFields.oversA);
  if (updatedFields.scoreB !== undefined) patch.score_b = String(updatedFields.scoreB);
  if (updatedFields.oversB !== undefined) patch.overs_b = String(updatedFields.oversB);
  if (updatedFields.resultText !== undefined) patch.result_text = updatedFields.resultText;
  if (updatedFields.matchSituationText !== undefined) {
    patch.match_situation_text = updatedFields.matchSituationText;
  }
  if (updatedFields.winnerId !== undefined && isUuid(updatedFields.winnerId)) {
    patch.winner_team_id = updatedFields.winnerId;
  }
  if (updatedFields.statusReason !== undefined) {
    patch.status_reason = updatedFields.statusReason;
  }
  if (updatedFields.liveState !== undefined) {
    patch.live_state = updatedFields.liveState || {};
    patch.last_scored_at = new Date().toISOString();
  }
  if (patch.status === 'completed' && !updatedFields.completedAt) {
    patch.completed_at = new Date().toISOString();
  }

  if (Object.keys(patch).length === 0) return null;

  const { error } = await supabase
    .from('matches')
    .update(patch)
    .eq('id', matchId);

  if (error) throw error;
  return true;
}

/**
 * Subscribe to real-time match table updates across devices via Supabase Realtime.
 */
export function subscribeToMatchesInDb(onChange) {
  if (!isSupabaseConfigured() || !supabase || typeof onChange !== 'function') {
    return () => {};
  }

  const channel = supabase
    .channel(`public:matches:${Date.now()}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'matches' },
      (payload) => {
        onChange(payload);
      }
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel).catch(() => {});
  };
}
