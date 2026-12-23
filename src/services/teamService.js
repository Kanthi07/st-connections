/**
 * Team Service
 * Service layer for team operations, squad management, invitations, and match drafts.
 * Backed by Supabase (`src/api/teamApi.js`) when configured, with a clean empty
 * in-memory store fallback (seedable in unit tests via `resetStore`).
 */

import { playerService } from './playerService.js';
import { isSupabaseConfigured } from '../api/supabase.js';
import { isUuid } from '../api/profileApi.js';
import {
  addMemberToTeamInDb,
  createTeamInDb,
  createTeamInviteInDb,
  fetchMyTeams,
  fetchPendingTeamInvites,
  fetchTeamById,
  fetchTeams,
  joinTeamWithInviteInDb,
  listTeamInvitesInDb,
  normalizeTeamInviteError,
  previewTeamInviteInDb,
  removeMemberFromTeamInDb,
  respondToTeamInviteInDb,
  revokeAllTeamInvitesInDb,
  revokeTeamInviteInDb,
  searchTeamsInDb,
} from '../api/teamApi.js';

let teamsStore = [];
let currentMatchDraft = null;

export const teamService = {
  /**
   * Get all teams.
   */
  async getTeams() {
    if (isSupabaseConfigured()) {
      return fetchTeams();
    }
    return JSON.parse(JSON.stringify(teamsStore));
  },

  /**
   * Get teams owned, captained, or joined by the current user.
   */
  async getMyTeams() {
    const currentUser = await playerService.getCurrentUser();
    if (!currentUser) return [];

    const creatorId = currentUser.playerId || currentUser.id;
    if (isSupabaseConfigured() && isUuid(creatorId)) {
      return fetchMyTeams(creatorId);
    }

    const myTeams = teamsStore.filter((t) => {
      if (t.ownerId === creatorId || t.captainId === creatorId) return true;
      return (t.members || []).some(
        (m) =>
          (m.playerId === creatorId ||
            m.id === creatorId ||
            (m.playerUid && m.playerUid === currentUser.playerUid)) &&
          m.status === 'accepted'
      );
    });
    return JSON.parse(JSON.stringify(myTeams));
  },

  /**
   * Search teams by name or short code.
   */
  async searchTeams(query) {
    if (isSupabaseConfigured()) {
      return searchTeamsInDb(query);
    }

    if (!query || !query.trim()) {
      return JSON.parse(JSON.stringify(teamsStore));
    }
    const clean = query.trim().toLowerCase();
    const filtered = teamsStore.filter(
      (t) =>
        t.name.toLowerCase().includes(clean) ||
        (t.shortName && t.shortName.toLowerCase().includes(clean))
    );
    return JSON.parse(JSON.stringify(filtered));
  },

  /**
   * Get a single team by ID.
   */
  async getTeam(teamId) {
    if (!teamId) return null;
    if (isSupabaseConfigured() && isUuid(teamId)) {
      return fetchTeamById(teamId);
    }
    const team = teamsStore.find((t) => t.id === teamId || t.teamId === teamId);
    return team ? JSON.parse(JSON.stringify(team)) : null;
  },

  /**
   * Get all members of a team (accepted + pending).
   */
  async getTeamMembers(teamId) {
    const team = await this.getTeam(teamId);
    return team ? JSON.parse(JSON.stringify(team.members || [])) : [];
  },

  /**
   * Get accepted squad members only (for match readiness & Playing XI).
   */
  async getAcceptedSquad(teamId) {
    const members = await this.getTeamMembers(teamId);
    return members.filter((m) => m.status === 'accepted');
  },

  /**
   * Create a new team. Creator automatically becomes Owner, Captain, and accepted member #1.
   */
  async createTeam(
    { name, shortName, location, logo, description, sport = 'Cricket', teamType = 'Club' },
    customCreator = null
  ) {
    const currentUser = customCreator || (await playerService.getCurrentUser());
    if (!currentUser) {
      throw new Error('You must be signed in to create a team.');
    }
    const creatorId = currentUser.playerId || currentUser.id;

    if (isSupabaseConfigured()) {
      return createTeamInDb(
        { name, shortName, location, logo, description },
        creatorId
      );
    }

    const newTeamId = `team-${Date.now()}`;
    const cleanName = (name || '').trim();
    const cleanShort = (shortName || cleanName.slice(0, 3)).trim().toUpperCase();
    const cleanLocation = (location || 'Local Ground').trim();

    const captainMember = {
      id: creatorId,
      playerId: creatorId,
      userId: creatorId,
      playerUid: currentUser.playerUid,
      name: currentUser.name || currentUser.fullName,
      username: (currentUser.username || '').replace(/^@/, ''),
      role: currentUser.role || 'Captain / All-Rounder',
      style: currentUser.style || 'RHB / RAM',
      isCaptain: true,
      status: 'accepted',
      avatar: currentUser.avatar || null,
    };

    const newTeam = {
      id: newTeamId,
      teamId: newTeamId,
      name: cleanName,
      shortName: cleanShort,
      location: cleanLocation,
      sport: sport || 'Cricket',
      teamType: teamType || 'Club',
      ownerId: creatorId,
      captainId: creatorId,
      logo:
        logo ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(
          cleanName
        )}&background=1e3a29&color=23c55e&bold=true`,
      members: [captainMember],
    };

    teamsStore.unshift(newTeam);
    return JSON.parse(JSON.stringify(newTeam));
  },

  /**
   * Add (or invite with `{ status: 'pending' }`) a player to a team's squad.
   * Returns { success: boolean, team?: object, member?: object, error?: string }
   */
  async addPlayerToTeam(teamId, playerOrId, options = {}) {
    let playerObj = null;
    if (typeof playerOrId === 'string') {
      playerObj = await playerService.getPlayerById(playerOrId);
    } else {
      playerObj = playerOrId;
    }

    if (!playerObj) {
      return { success: false, error: 'Player not found' };
    }

    const playerId = playerObj.playerId || playerObj.id;
    const status = options.status || 'accepted';

    if (isSupabaseConfigured() && isUuid(teamId)) {
      try {
        const currentUser = await playerService.getCurrentUser();
        const invitedBy = options.invitedBy || currentUser?.id || null;
        const updatedTeam = await addMemberToTeamInDb(teamId, playerId, {
          invitedBy,
          role: playerObj.role || 'Player',
          status,
        });
        const member = (updatedTeam?.members || []).find((m) => m.playerId === playerId) || null;
        return { success: true, team: updatedTeam, member };
      } catch (err) {
        return { success: false, error: err?.message || 'Failed to add player.' };
      }
    }

    const team = teamsStore.find((t) => t.id === teamId || t.teamId === teamId);
    if (!team) {
      return { success: false, error: 'Team not found' };
    }

    const playerUid = playerObj.playerUid;
    const alreadyExists = (team.members || []).some(
      (m) =>
        m.playerId === playerId ||
        m.id === playerId ||
        (playerUid && m.playerUid && m.playerUid.toUpperCase() === playerUid.toUpperCase())
    );

    if (alreadyExists || team.captainId === playerId || team.ownerId === playerId) {
      return { success: false, error: 'Player is already in this team.' };
    }

    const newMember = {
      id: playerId,
      playerId: playerId,
      userId: playerId,
      playerUid: playerUid || `SP-${Date.now().toString(36).toUpperCase()}`,
      name: playerObj.name,
      username: (playerObj.username || '').replace(/^@/, ''),
      role: playerObj.role || 'Squad Member',
      style: playerObj.style || 'Cricket Player',
      isCaptain: playerId === team.captainId,
      status,
      avatar: playerObj.avatar || null,
    };

    team.members = [...(team.members || []), newMember];

    return {
      success: true,
      team: JSON.parse(JSON.stringify(team)),
      member: newMember,
    };
  },

  /**
   * Send a pending team invitation to a player.
   */
  async invitePlayerToTeam(teamId, playerOrId, invitedBy = null) {
    return this.addPlayerToTeam(teamId, playerOrId, { invitedBy, status: 'pending' });
  },

  /**
   * Respond to a pending team invitation ('accepted' or 'rejected').
   */
  async respondToInvite(teamId, playerId, status) {
    if (isSupabaseConfigured() && isUuid(teamId) && isUuid(playerId)) {
      try {
        const updatedTeam = await respondToTeamInviteInDb(teamId, playerId, status);
        return { success: true, team: updatedTeam };
      } catch (err) {
        return { success: false, error: err?.message || 'Unable to respond to invitation.' };
      }
    }

    const team = teamsStore.find((t) => t.id === teamId || t.teamId === teamId);
    if (!team) return { success: false, error: 'Team not found' };

    if (status === 'rejected') {
      team.members = (team.members || []).filter((m) => m.playerId !== playerId && m.id !== playerId);
    } else {
      team.members = (team.members || []).map((m) =>
        m.playerId === playerId || m.id === playerId ? { ...m, status: 'accepted' } : m
      );
    }
    return { success: true, team: JSON.parse(JSON.stringify(team)) };
  },

  /**
   * Fetch pending team invitations for a player.
   */
  async getPendingInvites(playerId) {
    if (isSupabaseConfigured() && isUuid(playerId)) {
      return fetchPendingTeamInvites(playerId);
    }
    return [];
  },

  /**
   * Remove a squad member from a team (Captain / Owner cannot be removed).
   */
  async removePlayerFromTeam(teamId, playerId) {
    if (isSupabaseConfigured() && isUuid(teamId)) {
      try {
        const team = await fetchTeamById(teamId);
        if (!team) return { success: false, error: 'Team not found' };
        if (playerId === team.captainId || playerId === team.ownerId) {
          return { success: false, error: 'Cannot remove the Team Captain / Owner.' };
        }
        const updatedTeam = await removeMemberFromTeamInDb(teamId, playerId);
        return { success: true, team: updatedTeam };
      } catch (err) {
        return { success: false, error: err?.message || 'Failed to remove player.' };
      }
    }

    const team = teamsStore.find((t) => t.id === teamId || t.teamId === teamId);
    if (!team) {
      return { success: false, error: 'Team not found' };
    }

    if (playerId === team.captainId || playerId === team.ownerId) {
      return { success: false, error: 'Cannot remove the Team Captain / Owner.' };
    }

    team.members = (team.members || []).filter(
      (m) => m.playerId !== playerId && m.id !== playerId
    );

    return {
      success: true,
      team: JSON.parse(JSON.stringify(team)),
    };
  },

  /**
   * Generate a backend-issued Team QR / Link / Short Code invite (captain/owner only).
   * Never creates codes on the client.
   */
  async createTeamInvite(teamId, options = {}) {
    if (!isSupabaseConfigured()) {
      return {
        success: false,
        error: 'Supabase must be configured to generate secure team invites.',
      };
    }
    try {
      const invite = await createTeamInviteInDb(teamId, options);
      return { success: true, invite };
    } catch (err) {
      return { success: false, error: normalizeTeamInviteError(err) };
    }
  },

  /**
   * List non-secret invite history/status for a team (captain/owner only).
   */
  async listTeamInvites(teamId) {
    if (!isSupabaseConfigured() || !isUuid(teamId)) return [];
    try {
      return await listTeamInvitesInDb(teamId);
    } catch (err) {
      console.warn('Error loading team invites:', err?.message || err);
      return [];
    }
  },

  /**
   * Revoke a single active team invite immediately.
   */
  async revokeTeamInvite(inviteId) {
    if (!isSupabaseConfigured()) {
      return { success: false, error: 'Supabase is not configured.' };
    }
    try {
      await revokeTeamInviteInDb(inviteId);
      return { success: true };
    } catch (err) {
      return { success: false, error: normalizeTeamInviteError(err) };
    }
  },

  /**
   * Revoke all active invites for a team.
   */
  async revokeAllTeamInvites(teamId) {
    if (!isSupabaseConfigured()) {
      return { success: false, error: 'Supabase is not configured.' };
    }
    try {
      const result = await revokeAllTeamInvitesInDb(teamId);
      return { success: true, revokedCount: result?.revokedCount ?? 0 };
    } catch (err) {
      return { success: false, error: normalizeTeamInviteError(err) };
    }
  },

  /**
   * Preview a team before confirming join via code/link.
   */
  async previewTeamInvite(rawInput) {
    if (!isSupabaseConfigured()) {
      return { success: false, error: 'Supabase is not configured.' };
    }
    try {
      const preview = await previewTeamInviteInDb(rawInput);
      return { success: true, preview };
    } catch (err) {
      return { success: false, error: normalizeTeamInviteError(err) };
    }
  },

  /**
   * Atomically join a team using a validated invite code or URL.
   */
  async joinTeamWithInvite(rawInput, expectedTeamId = null) {
    if (!isSupabaseConfigured()) {
      return { success: false, error: 'Supabase is not configured.' };
    }
    try {
      const result = await joinTeamWithInviteInDb(rawInput, expectedTeamId);
      return { success: true, result };
    } catch (err) {
      return { success: false, error: normalizeTeamInviteError(err) };
    }
  },

  /**
   * Save Match Draft State (kept separate from permanent team squad).
   */
  async createMatchDraft(draft) {
    currentMatchDraft = {
      teamAId: draft.teamAId,
      teamBId: draft.teamBId,
      teamAPlayingXI: [...(draft.teamAPlayingXI || [])],
      teamBPlayingXI: [...(draft.teamBPlayingXI || [])],
      updatedAt: new Date().toISOString(),
    };
    return { ...currentMatchDraft };
  },

  /**
   * Get current match draft.
   */
  async getMatchDraft() {
    return currentMatchDraft ? { ...currentMatchDraft } : null;
  },

  /**
   * Reset local teams store (optionally seeding teams in unit tests).
   */
  resetStore(seedTeams = []) {
    teamsStore = Array.isArray(seedTeams) ? JSON.parse(JSON.stringify(seedTeams)) : [];
    currentMatchDraft = null;
  },
};

export default teamService;
