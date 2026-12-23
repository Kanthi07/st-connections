/**
 * Team Statistics, Matches & Tournament Participation Service
 * Computes genuine team performance metrics and aggregates past/upcoming matches
 * and tournament participation from MatchContext and tournamentService records.
 */

import { tournamentService } from './tournamentService.js';

function norm(val) {
  return String(val || '').trim().toLowerCase();
}

function parseRunsFromScore(scoreStr) {
  if (scoreStr === null || scoreStr === undefined) return null;
  if (typeof scoreStr === 'number') return Number.isFinite(scoreStr) ? scoreStr : null;
  const match = String(scoreStr).match(/^(\d+)/);
  return match ? parseInt(match[1], 10) : null;
}

function parseScoreObject(inningsObj, fallbackRuns = null, fallbackWickets = null, fallbackOvers = null) {
  if (inningsObj && (inningsObj.totalRuns !== undefined || inningsObj.runs !== undefined)) {
    const runs = inningsObj.totalRuns ?? inningsObj.runs ?? 0;
    const wkts = inningsObj.totalWickets ?? inningsObj.wickets ?? 0;
    const ov = inningsObj.oversDisplay || inningsObj.overs || fallbackOvers || '';
    return {
      score: `${runs}/${wkts}`,
      overs: ov ? `${ov}${String(ov).includes('Ov') ? '' : ' Ov'}` : '',
      runs,
    };
  }
  if (fallbackRuns !== null && fallbackRuns !== undefined) {
    return {
      score: `${fallbackRuns}/${fallbackWickets ?? 0}`,
      overs: fallbackOvers ? `${fallbackOvers}${String(fallbackOvers).includes('Ov') ? '' : ' Ov'}` : '',
      runs: Number(fallbackRuns) || 0,
    };
  }
  return { score: '-/-', overs: '', runs: null };
}

function isTeamSideMatch(team, candidateId, candidateName) {
  if (!team) return false;
  const targetId = team.id || team.teamId;
  if (targetId && candidateId && String(candidateId) === String(targetId)) {
    return true;
  }
  const targetName = norm(team.name);
  const candName = norm(candidateName);
  return Boolean(targetName && candName && targetName === candName);
}

function determineOutcome(team, match, side) {
  const status = norm(match.status);
  if (status !== 'completed') return null;

  const winnerName = norm(match.winner);
  const winnerId = match.winnerId ? String(match.winnerId) : null;
  const resultText = norm(match.resultText || match.result || match.statusText);
  const teamId = team.id || team.teamId;
  const teamName = norm(team.name);
  const oppName = norm(side === 'A' ? match.teamB : match.teamA);

  if (
    resultText.includes('tie') ||
    resultText.includes('draw') ||
    resultText.includes('no result') ||
    winnerName === 'tied' ||
    winnerName === 'draw'
  ) {
    return 'T';
  }

  if (winnerId && teamId && winnerId === String(teamId)) return 'W';
  if (winnerName && teamName && (winnerName === teamName || winnerName.includes(teamName))) return 'W';
  if (winnerName && oppName && (winnerName === oppName || winnerName.includes(oppName))) return 'L';

  if (match.scoreARuns !== null && match.scoreBRuns !== null) {
    const teamRuns = side === 'A' ? match.scoreARuns : match.scoreBRuns;
    const oppRuns = side === 'A' ? match.scoreBRuns : match.scoreARuns;
    if (teamRuns > oppRuns) return 'W';
    if (teamRuns < oppRuns) return 'L';
    return 'T';
  }

  return null;
}

function normalizeMatchForTeam(team, rawMatch, source = 'context') {
  if (!rawMatch) return null;

  const teamAName = rawMatch.teamA?.name || rawMatch.teamA || rawMatch.teamAObj?.name || 'Team A';
  const teamBName = rawMatch.teamB?.name || rawMatch.teamB || rawMatch.teamBObj?.name || 'Team B';
  const teamAId = rawMatch.teamAId || rawMatch.teamAObj?.id || rawMatch.teamA?.id || null;
  const teamBId = rawMatch.teamBId || rawMatch.teamBObj?.id || rawMatch.teamB?.id || null;

  const isA = isTeamSideMatch(team, teamAId, teamAName);
  const isB = !isA && isTeamSideMatch(team, teamBId, teamBName);
  if (!isA && !isB) return null;

  const side = isA ? 'A' : 'B';
  const opponentName = isA ? teamBName : teamAName;

  const parsedA = rawMatch.scoreA
    ? {
        score: rawMatch.scoreA,
        overs: rawMatch.oversA || '',
        runs: parseRunsFromScore(rawMatch.scoreA),
      }
    : parseScoreObject(rawMatch.innings1, rawMatch.firstInningsRuns, rawMatch.firstInningsWickets, rawMatch.oversA);

  const parsedB = rawMatch.scoreB
    ? {
        score: rawMatch.scoreB,
        overs: rawMatch.oversB || '',
        runs: parseRunsFromScore(rawMatch.scoreB),
      }
    : parseScoreObject(rawMatch.innings2, rawMatch.secondInningsRuns, rawMatch.secondInningsWickets, rawMatch.oversB);

  const rawStatus = norm(rawMatch.status);
  let category = 'upcoming';
  let displayStatus = 'Upcoming';
  if (rawStatus === 'completed' || rawStatus === 'finished') {
    category = 'completed';
    displayStatus = 'Completed';
  } else if (rawStatus === 'abandoned') {
    category = 'abandoned';
    displayStatus = 'Abandoned';
  } else if (rawStatus === 'cancelled' || rawStatus === 'canceled') {
    category = 'cancelled';
    displayStatus = 'Cancelled';
  } else if (
    rawStatus === 'live' ||
    rawStatus === 'in_progress' ||
    rawStatus === 'ongoing' ||
    rawStatus === 'innings break' ||
    rawStatus === 'innings_break' ||
    rawStatus.includes('super over')
  ) {
    category = 'live';
    displayStatus = 'Live';
  }

  const normalized = {
    id: rawMatch.id || rawMatch.matchId,
    matchId: rawMatch.matchId || rawMatch.id,
    source,
    category,
    status: displayStatus,
    teamA: teamAName,
    teamB: teamBName,
    teamAId,
    teamBId,
    side,
    opponentName,
    scoreA: parsedA.score,
    oversA: parsedA.overs,
    scoreARuns: parsedA.runs,
    scoreB: parsedB.score,
    oversB: parsedB.overs,
    scoreBRuns: parsedB.runs,
    format: rawMatch.format || rawMatch.matchFormat || 'T20',
    ground: rawMatch.ground || rawMatch.venue || 'Local Ground',
    date: rawMatch.date || rawMatch.scheduledDate || 'TBD',
    time: rawMatch.time || '',
    tournamentId: rawMatch.tournamentId || null,
    tournamentName: rawMatch.tournamentName || null,
    winner: rawMatch.winner || null,
    winnerId: rawMatch.winnerId || null,
    resultText: rawMatch.resultText || rawMatch.result || rawMatch.statusText || '',
    completedAt: rawMatch.completedAt || rawMatch.updatedAt || null,
    canOpenScoring: source === 'context' && Boolean(rawMatch.id),
  };

  normalized.outcome = determineOutcome(team, normalized, side);
  return normalized;
}

/**
 * Computes real statistics, match lists (past + upcoming/live), and tournament participation
 * for a given team.
 */
export function buildTeamOverviewData(team, contextMatches = [], allTournaments = []) {
  if (!team) {
    return {
      stats: {
        played: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        winPercentage: '0%',
        totalRuns: 0,
        highestScore: 0,
        averageScore: '0.0',
        recentForm: [],
      },
      pastMatches: [],
      upcomingMatches: [],
      tournaments: [],
    };
  }

  const seenIds = new Set();
  const teamMatches = [];

  // 1. Collect from MatchContext first (live, upcoming, completed)
  for (const m of contextMatches || []) {
    const normMatch = normalizeMatchForTeam(team, m, 'context');
    if (!normMatch || !normMatch.id) continue;
    if (seenIds.has(normMatch.id)) continue;
    seenIds.add(normMatch.id);
    teamMatches.push(normMatch);
  }

  // 2. Collect tournament fixtures + tournament participations
  const participations = [];

  for (const tourn of allTournaments || []) {
    if (!tourn || tourn.status === 'draft') continue;

    const regTeams = tourn.registration?.teams || [];
    const matchedReg = regTeams.find((rt) =>
      isTeamSideMatch(team, rt.teamId || rt.id, rt.teamName || rt.name)
    );

    const fixtures = tourn.fixtures || [];
    const teamFixtures = fixtures.filter(
      (f) =>
        isTeamSideMatch(team, f.teamA?.id, f.teamA?.name) ||
        isTeamSideMatch(team, f.teamB?.id, f.teamB?.name)
    );

    if (matchedReg || teamFixtures.length > 0) {
      let standingInfo = null;
      try {
        const standings = tournamentService.calculateStandings(tourn) || [];
        const idx = standings.findIndex((s) =>
          isTeamSideMatch(team, s.teamId, s.teamName)
        );
        if (idx >= 0) {
          standingInfo = {
            position: idx + 1,
            played: standings[idx].played ?? 0,
            won: standings[idx].won ?? 0,
            lost: standings[idx].lost ?? 0,
            points: standings[idx].points ?? 0,
            nrr: standings[idx].nrrDisplay || '0.000',
          };
        }
      } catch (e) {}

      participations.push({
        id: tourn.id,
        name: tourn.name,
        shortName: tourn.shortName || (tourn.name || 'TR').slice(0, 6).toUpperCase(),
        logo: tourn.logo || null,
        status: tourn.status || 'upcoming',
        city: tourn.city || '',
        venue: tourn.venue || '',
        format: tourn.rules?.matchFormat || 'T20',
        startDate: tourn.startDate || '',
        endDate: tourn.endDate || '',
        group: matchedReg?.group || null,
        registrationStatus: matchedReg?.status || 'accepted',
        standing: standingInfo,
        fixtureCount: teamFixtures.length,
      });
    }

    // Merge any tournament fixtures not already present in MatchContext
    for (const fix of teamFixtures) {
      if (fix.isBye) continue;
      const key = fix.matchId || fix.id;
      if (!key || seenIds.has(key)) continue;
      seenIds.add(key);

      const synthetic = normalizeMatchForTeam(
        team,
        {
          id: fix.matchId || fix.id,
          matchId: fix.matchId || null,
          teamA: fix.teamA,
          teamB: fix.teamB,
          teamAId: fix.teamA?.id,
          teamBId: fix.teamB?.id,
          scoreA: fix.scoreA || null,
          oversA: fix.oversA || '',
          scoreB: fix.scoreB || null,
          oversB: fix.oversB || '',
          status:
            fix.status === 'Completed'
              ? 'Completed'
              : fix.status === 'Live'
              ? 'Live'
              : 'Upcoming',
          format: tourn.rules?.matchFormat || 'T20',
          venue: fix.venue || tourn.venue || tourn.city || 'Tournament Ground',
          date: fix.date || tourn.startDate || 'TBD',
          time: fix.time || '',
          tournamentId: tourn.id,
          tournamentName: tourn.name,
          winner: fix.winnerName || fix.winner || null,
          winnerId: fix.winnerId || null,
          resultText: fix.resultText || fix.stageName || '',
        },
        fix.matchId ? 'tournament_linked' : 'tournament_fixture'
      );
      if (synthetic) teamMatches.push(synthetic);
    }
  }

  const upcomingMatches = [];
  const pastMatches = [];

  for (const m of teamMatches) {
    if (m.category === 'completed' || m.category === 'abandoned' || m.category === 'cancelled') {
      pastMatches.push(m);
    } else {
      upcomingMatches.push(m);
    }
  }

  // Sort Live ahead of Upcoming
  upcomingMatches.sort((a, b) => {
    if (a.category === 'live' && b.category !== 'live') return -1;
    if (a.category !== 'live' && b.category === 'live') return 1;
    return String(a.date || '').localeCompare(String(b.date || ''));
  });

  // Sort Past newest first when timestamps exist
  pastMatches.sort((a, b) => {
    const ta = a.completedAt ? new Date(a.completedAt).getTime() : 0;
    const tb = b.completedAt ? new Date(b.completedAt).getTime() : 0;
    return tb - ta;
  });

  // 3. Aggregate Team Statistics across completed matches
  let played = 0;
  let wins = 0;
  let losses = 0;
  let ties = 0;
  let totalRuns = 0;
  let runsCount = 0;
  let highestScore = 0;
  const recentForm = [];

  for (const m of pastMatches) {
    if (m.category !== 'completed') continue;
    played += 1;
    if (m.outcome === 'W') wins += 1;
    else if (m.outcome === 'L') losses += 1;
    else if (m.outcome === 'T') ties += 1;

    const myRuns = m.side === 'A' ? m.scoreARuns : m.scoreBRuns;
    if (typeof myRuns === 'number' && Number.isFinite(myRuns)) {
      totalRuns += myRuns;
      runsCount += 1;
      if (myRuns > highestScore) highestScore = myRuns;
    }

    if (recentForm.length < 5 && m.outcome) {
      recentForm.push({
        id: m.id,
        result: m.outcome,
        opponent: m.opponentName,
        runs: myRuns,
      });
    }
  }

  const winPercentage = played > 0 ? `${((wins / played) * 100).toFixed(0)}%` : '0%';
  const averageScore = runsCount > 0 ? (totalRuns / runsCount).toFixed(1) : '0.0';

  return {
    stats: {
      played,
      wins,
      losses,
      ties,
      winPercentage,
      totalRuns,
      highestScore,
      averageScore,
      recentForm,
    },
    pastMatches,
    upcomingMatches,
    tournaments: participations,
  };
}
