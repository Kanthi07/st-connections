/**
 * Match Lifecycle State Machine & Validation Engine
 * Ensures strict match creation validation, lifecycle transition guards,
 * and idempotent request IDs before persisting to Supabase or local store.
 */

export const MATCH_DB_STATUSES = [
  'created',
  'scheduled',
  'live',
  'innings_break',
  'tied_super_over',
  'completed',
  'abandoned',
  'cancelled',
];

export const TERMINAL_MATCH_STATUSES = ['completed', 'abandoned', 'cancelled'];

const ALLOWED_TRANSITIONS = {
  created: ['created', 'scheduled', 'live', 'cancelled'],
  scheduled: ['scheduled', 'live', 'abandoned', 'cancelled'],
  live: ['live', 'innings_break', 'tied_super_over', 'completed', 'abandoned'],
  innings_break: ['innings_break', 'live', 'tied_super_over', 'completed', 'abandoned'],
  tied_super_over: ['tied_super_over', 'live', 'completed', 'abandoned'],
  completed: ['completed'],
  abandoned: ['abandoned'],
  cancelled: ['cancelled'],
};

const DB_TO_UI_STATUS = {
  created: 'Created',
  scheduled: 'Scheduled',
  live: 'Live',
  innings_break: 'Innings Break',
  tied_super_over: 'Match Tied - Super Over Required',
  completed: 'Completed',
  abandoned: 'Abandoned',
  cancelled: 'Cancelled',
};

const UI_TO_DB_STATUS = {
  created: 'created',
  draft: 'created',
  scheduled: 'scheduled',
  upcoming: 'scheduled',
  live: 'live',
  in_progress: 'live',
  ongoing: 'live',
  innings_break: 'innings_break',
  'innings break': 'innings_break',
  tied_super_over: 'tied_super_over',
  'match tied - super over required': 'tied_super_over',
  completed: 'completed',
  finished: 'completed',
  abandoned: 'abandoned',
  cancelled: 'cancelled',
  canceled: 'cancelled',
};

export function normalizeDbMatchStatus(status) {
  const key = String(status || 'scheduled').trim().toLowerCase();
  return UI_TO_DB_STATUS[key] || (MATCH_DB_STATUSES.includes(key) ? key : 'scheduled');
}

export function toUiMatchStatus(dbStatus) {
  const norm = normalizeDbMatchStatus(dbStatus);
  return DB_TO_UI_STATUS[norm] || 'Scheduled';
}

export function isTerminalMatchStatus(status) {
  return TERMINAL_MATCH_STATUSES.includes(normalizeDbMatchStatus(status));
}

export function isUpcomingMatchStatus(status) {
  const norm = normalizeDbMatchStatus(status);
  return norm === 'created' || norm === 'scheduled';
}

export function isLiveMatchStatus(status) {
  const norm = normalizeDbMatchStatus(status);
  return norm === 'live' || norm === 'innings_break' || norm === 'tied_super_over';
}

/**
 * Checks whether transitioning from `fromStatus` to `toStatus` is permitted
 * under the match lifecycle state machine.
 */
export function canTransitionMatchStatus(fromStatus, toStatus) {
  const fromNorm = normalizeDbMatchStatus(fromStatus);
  const toNorm = normalizeDbMatchStatus(toStatus);
  const allowed = ALLOWED_TRANSITIONS[fromNorm] || [];
  return allowed.includes(toNorm);
}

/**
 * Generates an RFC4122-like v4 client request UUID for idempotent match creation.
 */
export function generateClientRequestId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  const tpl = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
  return tpl.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Validates match creation input before sending to Supabase or saving locally.
 * Returns `{ valid: boolean, error?: string, normalized?: object }`.
 */
export function validateMatchCreationPayload(input = {}, { requireUuidIds = false } = {}) {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const isValidUuid = (val) => typeof val === 'string' && uuidRegex.test(val.trim());

  const createdBy = input.createdBy || input.creatorId || input.ownerId || null;
  if (!createdBy) {
    return { valid: false, error: 'You must be signed in to create a match.' };
  }
  if (requireUuidIds && !isValidUuid(createdBy)) {
    return { valid: false, error: 'Please sign in with your account to save matches to the cloud.' };
  }

  const teamAId = input.teamAId || input.teamAObj?.id || null;
  const teamBId = input.teamBId || input.teamBObj?.id || null;
  if (!teamAId || !teamBId) {
    return { valid: false, error: 'Both Team A and Team B must be selected.' };
  }
  if (String(teamAId) === String(teamBId)) {
    return { valid: false, error: 'Team A and Team B must be two different teams.' };
  }
  if (requireUuidIds && (!isValidUuid(teamAId) || !isValidUuid(teamBId))) {
    return { valid: false, error: 'Selected teams must be valid saved teams before creating a match.' };
  }

  const oversPerInnings = Number(input.oversPerInnings);
  if (!Number.isInteger(oversPerInnings) || oversPerInnings < 1 || oversPerInnings > 100) {
    return { valid: false, error: 'Overs per innings must be a whole number between 1 and 100.' };
  }

  const venue = String(input.venue || '').trim();
  if (!venue) {
    return { valid: false, error: 'Please specify a ground or venue for the match.' };
  }

  const dbStatus = normalizeDbMatchStatus(input.status || 'scheduled');
  if (!['created', 'scheduled', 'live'].includes(dbStatus)) {
    return {
      valid: false,
      error: 'A newly created match can only start as Created, Scheduled, or Live — never Completed, Abandoned, or Cancelled.',
    };
  }

  const playingXI_A = Array.isArray(input.playingXI_A) ? input.playingXI_A : [];
  const playingXI_B = Array.isArray(input.playingXI_B) ? input.playingXI_B : [];

  if (playingXI_A.length === 0 || playingXI_B.length === 0) {
    return { valid: false, error: 'Both teams must have selected Playing XI players.' };
  }

  if (dbStatus === 'live' && (playingXI_A.length !== 11 || playingXI_B.length !== 11)) {
    return {
      valid: false,
      error: `Starting a live match requires 11 players per team (currently ${playingXI_A.length} vs ${playingXI_B.length}).`,
    };
  }

  // Verify no duplicate or cross-team player assignments
  const seenPlayers = new Set();
  for (const p of [...playingXI_A, ...playingXI_B]) {
    const pId = p?.playerId || p?.id;
    if (!pId) {
      return { valid: false, error: 'Every selected player must have a valid player ID.' };
    }
    if (requireUuidIds && !isValidUuid(pId)) {
      return { valid: false, error: `Player "${p?.name || 'Unknown'}" does not have a valid cloud profile ID.` };
    }
    if (seenPlayers.has(String(pId))) {
      return {
        valid: false,
        error: `Player "${p?.name || pId}" cannot appear twice or play for both teams in the same match.`,
      };
    }
    seenPlayers.add(String(pId));
  }

  if (dbStatus === 'live') {
    const setup = input.firstInningsSetup || {};
    const strikerId = setup.striker?.playerId || setup.striker?.id;
    const nonStrikerId = setup.nonStriker?.playerId || setup.nonStriker?.id;
    const bowlerId = setup.bowler?.playerId || setup.bowler?.id;
    const keeperId = setup.wicketkeeper?.playerId || setup.wicketkeeper?.id;

    if (!strikerId || !nonStrikerId || !bowlerId || !keeperId) {
      return {
        valid: false,
        error: 'Striker, non-striker, opening bowler, and wicketkeeper must be selected before starting a live match.',
      };
    }
    if (String(strikerId) === String(nonStrikerId)) {
      return { valid: false, error: 'Striker and non-striker must be different players.' };
    }
  }

  return {
    valid: true,
    normalized: {
      createdBy,
      teamAId,
      teamBId,
      oversPerInnings,
      venue,
      dbStatus,
      playingXI_A,
      playingXI_B,
      clientRequestId: input.clientRequestId || generateClientRequestId(),
    },
  };
}
