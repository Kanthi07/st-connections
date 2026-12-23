import React, { createContext, useState, useEffect, useContext, useCallback } from 'react';
import AsyncStorageRaw from '@react-native-async-storage/async-storage';
import { isSupabaseConfigured, supabase } from '../../api/supabase';
import { isUuid } from '../../api/profileApi';
import {
  createMatchInDb,
  fetchMatchesFromDb,
  subscribeToMatchesInDb,
  transitionMatchLifecycleInDb,
  updateMatchInDb,
} from '../../api/matchApi';
import {
  canTransitionMatchStatus,
  generateClientRequestId,
  normalizeDbMatchStatus,
  toUiMatchStatus,
  validateMatchCreationPayload,
} from '../../engine/matchLifecycle';

const AsyncStorage = AsyncStorageRaw?.default || AsyncStorageRaw;
const MATCHES_STORAGE_KEY = '@sports_app_matches_v2';

// 1. Create the Context
const MatchContext = createContext();

const MOCK_IDS = new Set(['match_c1', 'match_c2', 'match_c3', 'match_123']);

// In-memory Pub/Sub registry for real-time match event distribution
const matchSubscribers = new Map(); // matchId -> Set of callbacks

export const subscribeToMatch = (matchId, callback) => {
  if (!matchId || typeof callback !== 'function') return () => {};
  if (!matchSubscribers.has(matchId)) {
    matchSubscribers.set(matchId, new Set());
  }
  const set = matchSubscribers.get(matchId);
  set.add(callback);
  return () => {
    set.delete(callback);
    if (set.size === 0) {
      matchSubscribers.delete(matchId);
    }
  };
};

const notifyMatchSubscribers = (matchId, matchData) => {
  if (!matchId || !matchSubscribers.has(matchId)) return;
  const set = matchSubscribers.get(matchId);
  set.forEach((cb) => {
    try {
      cb(matchData);
    } catch (err) {
      console.warn('[MatchContext] Error in subscriber callback:', err);
    }
  });
};

function mergeMatchesList(remoteMatches = [], localMatches = []) {
  const byId = new Map();
  for (const m of remoteMatches) {
    if (m && m.id && !MOCK_IDS.has(m.id)) {
      byId.set(m.id, m);
    }
  }
  for (const m of localMatches) {
    if (!m || !m.id || MOCK_IDS.has(m.id)) continue;
    if (!byId.has(m.id)) {
      // Keep non-UUID local matches or offline-only items if not yet synced
      if (!isUuid(m.id)) {
        byId.set(m.id, m);
      }
    } else {
      // Preserve richer local liveState if local updatedAt is newer
      const remote = byId.get(m.id);
      const localTs = m.updatedAt ? new Date(m.updatedAt).getTime() : 0;
      const remoteTs = remote.updatedAt ? new Date(remote.updatedAt).getTime() : 0;
      if (localTs > remoteTs && m.liveState) {
        byId.set(m.id, { ...remote, ...m });
      }
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return tb - ta;
  });
}

// 2. Create the Provider Component
export const MatchProvider = ({ children }) => {
  const [matches, setMatches] = useState([]);
  const [activeMatch, setActiveMatch] = useState(null);
  const [isLoadingMatches, setIsLoadingMatches] = useState(false);

  const persistLocalMatches = useCallback(async (list) => {
    try {
      await AsyncStorage.setItem(MATCHES_STORAGE_KEY, JSON.stringify(list));
    } catch (e) {}
  }, []);

  const refreshMatches = useCallback(async () => {
    let localClean = [];
    try {
      const saved = await AsyncStorage.getItem(MATCHES_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          localClean = parsed.filter((m) => m && !MOCK_IDS.has(m.id));
        }
      }
    } catch (e) {}

    if (!isSupabaseConfigured() || !supabase) {
      setMatches(localClean);
      return localClean;
    }

    setIsLoadingMatches(true);
    try {
      const remoteMatches = await fetchMatchesFromDb();
      const merged = mergeMatchesList(remoteMatches, localClean);
      setMatches(merged);
      await persistLocalMatches(merged);
      return merged;
    } catch (err) {
      console.warn('[MatchContext] Failed to fetch matches from Supabase:', err?.message || err);
      if (localClean.length > 0) {
        setMatches(localClean);
      }
      return localClean;
    } finally {
      setIsLoadingMatches(false);
    }
  }, [persistLocalMatches]);

  // Initial load + Supabase Realtime subscription
  useEffect(() => {
    refreshMatches();

    if (!isSupabaseConfigured() || !supabase) return undefined;

    const unsubRealtime = subscribeToMatchesInDb(() => {
      refreshMatches();
    });

    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'SIGNED_OUT') {
        refreshMatches();
      }
    });

    return () => {
      unsubRealtime();
      authListener?.subscription?.unsubscribe();
    };
  }, [refreshMatches]);

  // Create and persist a brand new match (atomic Supabase RPC when configured with UUIDs)
  const addMatch = async (newMatchDetails) => {
    const createdBy =
      newMatchDetails?.createdBy || newMatchDetails?.creatorId || newMatchDetails?.ownerId || null;
    const teamAId = newMatchDetails?.teamAId || newMatchDetails?.teamAObj?.id || null;
    const teamBId = newMatchDetails?.teamBId || newMatchDetails?.teamBObj?.id || null;

    const shouldUseSupabase =
      isSupabaseConfigured() &&
      supabase &&
      isUuid(createdBy) &&
      isUuid(teamAId) &&
      isUuid(teamBId);

    if (shouldUseSupabase) {
      // Strictly throw on failure so UI never shows a false success screen
      const savedMatch = await createMatchInDb(newMatchDetails);
      setMatches((prev) => {
        const next = [savedMatch, ...prev.filter((m) => m && m.id !== savedMatch.id)];
        persistLocalMatches(next);
        return next;
      });
      setActiveMatch(savedMatch);
      notifyMatchSubscribers(savedMatch.id, savedMatch);
      return savedMatch;
    }

    // Local/test fallback path (still validates structure & lifecycle rules)
    const validation = validateMatchCreationPayload(newMatchDetails, { requireUuidIds: false });
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    const dbStatus = normalizeDbMatchStatus(newMatchDetails.status || 'scheduled');
    const matchWithId = {
      ...newMatchDetails,
      id: newMatchDetails.id || `match_${Date.now()}`,
      clientRequestId: newMatchDetails.clientRequestId || generateClientRequestId(),
      dbStatus,
      status: toUiMatchStatus(dbStatus),
      createdAt: newMatchDetails.createdAt || new Date().toISOString(),
    };

    let currentStored = [];
    try {
      const raw = await AsyncStorage.getItem(MATCHES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) currentStored = parsed;
      }
    } catch (e) {}

    const sourceList = currentStored.length > 0 ? currentStored : matches;
    const existsIndex = sourceList.findIndex(
      (m) =>
        m &&
        (m.id === matchWithId.id ||
          (matchWithId.clientRequestId && m.clientRequestId === matchWithId.clientRequestId))
    );
    let updated;
    if (existsIndex >= 0) {
      const existing = sourceList[existsIndex];
      updated = [...sourceList];
      updated[existsIndex] = { ...existing, ...matchWithId, id: existing.id };
    } else {
      updated = [matchWithId, ...sourceList];
    }

    await AsyncStorage.setItem(MATCHES_STORAGE_KEY, JSON.stringify(updated));
    const savedLocal = existsIndex >= 0 ? updated[existsIndex] : matchWithId;
    setMatches(updated);
    setActiveMatch(savedLocal);
    notifyMatchSubscribers(savedLocal.id, savedLocal);
    return savedLocal;
  };

  // Lifecycle transition helper (created -> scheduled -> live -> completed / abandoned / cancelled)
  const transitionMatchStatus = async (matchId, nextStatus, updates = {}) => {
    if (!matchId) throw new Error('Match ID is required.');
    const existing =
      matches.find((m) => m && m.id === matchId) ||
      (activeMatch && activeMatch.id === matchId ? activeMatch : null);

    const currentStatus = existing?.dbStatus || existing?.status || 'scheduled';
    const nextDbStatus = normalizeDbMatchStatus(nextStatus);
    if (!canTransitionMatchStatus(currentStatus, nextDbStatus)) {
      throw new Error(
        `Cannot move match from ${toUiMatchStatus(currentStatus)} to ${toUiMatchStatus(nextDbStatus)}.`
      );
    }

    if (isSupabaseConfigured() && supabase && isUuid(matchId)) {
      const updated = await transitionMatchLifecycleInDb(matchId, nextDbStatus, {
        ...updates,
        currentStatus,
      });
      if (updated) {
        setMatches((prev) => {
          const next = [updated, ...prev.filter((m) => m && m.id !== updated.id)];
          persistLocalMatches(next);
          return next;
        });
        setActiveMatch((prev) => (prev && prev.id === matchId ? updated : prev));
        notifyMatchSubscribers(matchId, updated);
        return updated;
      }
    }

    return updateMatch(matchId, {
      ...updates,
      dbStatus: nextDbStatus,
      status: toUiMatchStatus(nextDbStatus),
      ...(nextDbStatus === 'completed' ? { completedAt: new Date().toISOString() } : {}),
      ...(nextDbStatus === 'abandoned' ? { abandonedAt: new Date().toISOString() } : {}),
      ...(nextDbStatus === 'cancelled' ? { cancelledAt: new Date().toISOString() } : {}),
    });
  };

  // Update an existing match (live scores, scorecard, completion) and persist to storage + Supabase
  const updateMatch = async (matchId, updatedFields) => {
    if (!matchId) return null;
    try {
      let updatedMatchObj = null;
      let newMatchesList = [];

      let currentStored = [];
      try {
        const raw = await AsyncStorage.getItem(MATCHES_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) currentStored = parsed;
        }
      } catch (e) {}

      const listToUpdate = currentStored.length > 0 ? currentStored : matches;
      const existsIndex = listToUpdate.findIndex((m) => m && m.id === matchId);

      const base =
        existsIndex >= 0
          ? listToUpdate[existsIndex]
          : activeMatch && activeMatch.id === matchId
          ? activeMatch
          : { id: matchId };

      const nextFields = { ...updatedFields };
      if (nextFields.status) {
        nextFields.dbStatus = normalizeDbMatchStatus(nextFields.status);
      }

      updatedMatchObj = {
        ...base,
        ...nextFields,
        updatedAt: Date.now(),
      };

      if (existsIndex >= 0) {
        newMatchesList = [...listToUpdate];
        newMatchesList[existsIndex] = updatedMatchObj;
      } else {
        newMatchesList = [updatedMatchObj, ...listToUpdate];
      }

      await AsyncStorage.setItem(MATCHES_STORAGE_KEY, JSON.stringify(newMatchesList));
      setMatches(newMatchesList);
      setActiveMatch((prev) => (prev && prev.id === matchId ? updatedMatchObj : prev));
      notifyMatchSubscribers(matchId, updatedMatchObj);

      // Sync to Supabase if this is a persisted cloud match
      if (isSupabaseConfigured() && supabase && isUuid(matchId)) {
        let resolvedWinnerId = nextFields.winnerId || null;
        if (!resolvedWinnerId && nextFields.winner && base) {
          const w = String(nextFields.winner).trim().toLowerCase();
          if (base.teamA && String(base.teamA).trim().toLowerCase() === w && isUuid(base.teamAId)) {
            resolvedWinnerId = base.teamAId;
          } else if (
            base.teamB &&
            String(base.teamB).trim().toLowerCase() === w &&
            isUuid(base.teamBId)
          ) {
            resolvedWinnerId = base.teamBId;
          }
        }
        updateMatchInDb(matchId, {
          ...nextFields,
          ...(resolvedWinnerId ? { winnerId: resolvedWinnerId } : {}),
        }).catch((err) =>
          console.warn('[MatchContext] Supabase sync warning in updateMatch:', err?.message || err)
        );
      }

      // Sync completed tournament match back to tournament fixtures/standings
      if (updatedMatchObj && updatedMatchObj.tournamentId && updatedMatchObj.fixtureId) {
        try {
          const { tournamentService } = require('../../services/tournamentService');
          tournamentService
            .syncMatchResultToFixture(
              updatedMatchObj.tournamentId,
              updatedMatchObj.fixtureId,
              updatedMatchObj
            )
            .catch((err) =>
              console.warn('[MatchContext] Error syncing tournament match result:', err)
            );
        } catch (syncErr) {
          console.warn('[MatchContext] Could not sync match result with tournamentService:', syncErr);
        }
      }

      return updatedMatchObj;
    } catch (err) {
      console.error('[MatchContext] Failed to persist match update:', err);
      throw err;
    }
  };

  // Refresh single match from storage / Supabase
  const refreshMatchFromStorage = async (matchId) => {
    if (!matchId) return null;
    try {
      const saved = await AsyncStorage.getItem(MATCHES_STORAGE_KEY);
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) return null;
      const found = parsed.find((m) => m && m.id === matchId);
      if (found) {
        setMatches((prev) => {
          const idx = prev.findIndex((m) => m && m.id === matchId);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = { ...next[idx], ...found };
            return next;
          }
          return [found, ...prev];
        });
        setActiveMatch((prev) => (prev && prev.id === matchId ? { ...prev, ...found } : prev));
      }
      return found || null;
    } catch (err) {
      console.warn('[MatchContext] Error refreshing match from storage:', err);
      return null;
    }
  };

  const getMatch = (matchId) => {
    if (!matchId) return null;
    const found = matches.find((m) => m && m.id === matchId);
    if (found) return found;
    if (activeMatch && activeMatch.id === matchId) return activeMatch;
    return null;
  };

  const clearMatches = async () => {
    setMatches([]);
    setActiveMatch(null);
    await AsyncStorage.removeItem(MATCHES_STORAGE_KEY);
  };

  return (
    <MatchContext.Provider
      value={{
        matches,
        activeMatch,
        isLoadingMatches,
        setActiveMatch,
        refreshMatches,
        addMatch,
        createMatch: addMatch,
        updateMatch,
        transitionMatchStatus,
        refreshMatchFromStorage,
        getMatch,
        subscribeToMatch,
        clearMatches,
      }}
    >
      {children}
    </MatchContext.Provider>
  );
};

export const useMatches = () => useContext(MatchContext);
