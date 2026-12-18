/**
 * Player Service
 * Service layer abstraction for player lookup and current authenticated player identity.
 * Uses Supabase `public.profiles` when configured, with an empty in-memory fallback
 * (optionally seedable in unit tests via `setLocalPlayers`).
 */

import { useAuthStore } from '../state/stores/authStore.js';
import { isSupabaseConfigured } from '../api/supabase.js';
import {
  getProfileById,
  getProfileByPlayerUid,
  getProfileByUsername,
  isUuid,
  listProfiles,
} from '../api/profileApi.js';

let activeUserOverride = null;
let localPlayers = [];

function formatPlayerRecord(user) {
  if (!user) return null;

  // Support both mapped Supabase appUser `{ id, playerUid, account, sportProfiles }`
  // and flat player objects `{ id, playerId, playerUid, name, username, role, style }`.
  const account = user.account || user;
  const profiles = Array.isArray(user.sportProfiles) ? user.sportProfiles : [];
  const cricketProfile = profiles.find((p) => p.sport === 'Cricket') || profiles[0] || {};

  const pId = account.playerId || account.id || user.id;
  const rawUsername = (account.username || user.username || 'player').replace(/^@/, '');
  const battingStyle = cricketProfile.battingStyle || user.battingStyle || 'Right-Handed';
  const bowlingStyle = cricketProfile.bowlingStyle || user.bowlingStyle || 'None';
  const styleLabel =
    user.style ||
    cricketProfile.style ||
    (bowlingStyle && bowlingStyle !== 'None' ? `${battingStyle} / ${bowlingStyle}` : battingStyle);

  return {
    id: pId,
    playerId: pId,
    userId: pId,
    playerUid: user.playerUid || account.playerUid || '',
    name: account.name || account.fullName || user.name || 'Cricket Player',
    username: `@${rawUsername}`,
    role: cricketProfile.role || user.role || 'All-Rounder',
    style: styleLabel,
    battingStyle,
    bowlingStyle,
    avatar: account.avatar || user.avatar || null,
  };
}

export const playerService = {
  /**
   * Set or override current user (used during unit tests).
   */
  setCurrentUser(user) {
    if (!user) {
      activeUserOverride = null;
      return;
    }
    activeUserOverride = formatPlayerRecord(user);
  },

  /**
   * Seed local players in unit tests when Supabase is not active.
   */
  setLocalPlayers(players = []) {
    localPlayers = Array.isArray(players) ? players.map(formatPlayerRecord).filter(Boolean) : [];
  },

  /**
   * Reset overrides back to clean state.
   */
  resetCurrentUser() {
    activeUserOverride = null;
    localPlayers = [];
  },

  /**
   * Get current authenticated user from override or Zustand `useAuthStore`.
   * Returns null if nobody is signed in.
   */
  async getCurrentUser() {
    if (activeUserOverride) {
      return { ...activeUserOverride };
    }

    try {
      if (typeof useAuthStore?.getState === 'function') {
        const authState = useAuthStore.getState();
        const authAccount = authState?.accountData;
        if (authAccount && (authAccount.id || authAccount.playerId)) {
          return formatPlayerRecord({
            id: authAccount.playerId || authAccount.id,
            playerUid: authAccount.playerUid,
            account: authAccount,
            sportProfiles: authState.sportProfiles || [],
          });
        }
      }
    } catch {
      // Ignore store read error
    }

    return null;
  },

  /**
   * Get registered players from Supabase `public.profiles`.
   */
  async getPlayers(limit = 50) {
    if (isSupabaseConfigured()) {
      const profiles = await listProfiles(limit);
      return profiles.map(formatPlayerRecord).filter(Boolean);
    }
    return [...localPlayers];
  },

  /**
   * Get player by internal ID (UUID in Supabase or local test ID).
   */
  async getPlayerById(playerId) {
    if (!playerId) return null;

    if (
      activeUserOverride &&
      (activeUserOverride.playerId === playerId || activeUserOverride.id === playerId)
    ) {
      return { ...activeUserOverride };
    }

    if (isSupabaseConfigured() && isUuid(playerId)) {
      const profile = await getProfileById(playerId);
      return profile ? formatPlayerRecord(profile) : null;
    }

    const found = localPlayers.find((p) => p.playerId === playerId || p.id === playerId);
    return found ? { ...found } : null;
  },

  /**
   * Search player by public Player UID (e.g. "SP-7K4M-92QX") or @username.
   */
  async searchPlayersByUid(identifier) {
    if (!identifier || typeof identifier !== 'string') return null;

    const clean = identifier.trim();
    if (!clean) return null;

    if (isSupabaseConfigured()) {
      const looksLikeUid = /^SP-/i.test(clean);
      const profile = looksLikeUid
        ? (await getProfileByPlayerUid(clean)) || (await getProfileByUsername(clean))
        : (await getProfileByUsername(clean)) || (await getProfileByPlayerUid(clean));
      return profile ? formatPlayerRecord(profile) : null;
    }

    const cleanUpper = clean.toUpperCase();
    const cleanUsername = clean.toLowerCase().replace(/^@/, '');

    let found = localPlayers.find(
      (p) =>
        (p.playerUid && p.playerUid.toUpperCase() === cleanUpper) ||
        (p.username && p.username.toLowerCase().replace(/^@/, '') === cleanUsername)
    );

    if (
      !found &&
      activeUserOverride &&
      ((activeUserOverride.playerUid &&
        activeUserOverride.playerUid.toUpperCase() === cleanUpper) ||
        (activeUserOverride.username &&
          activeUserOverride.username.toLowerCase().replace(/^@/, '') === cleanUsername))
    ) {
      found = activeUserOverride;
    }

    return found ? { ...found } : null;
  },
};

export default playerService;
