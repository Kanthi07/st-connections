import assert from 'node:assert';
import fs from 'node:fs';
import { buildTeamOverviewData } from '../src/services/teamStatsService.js';

const team = {
  id: 'team_alpha',
  name: 'Alpha Strikers',
  shortName: 'ALS',
  location: 'Hyderabad',
  captainId: 'u1',
  ownerId: 'u1',
  members: [
    { id: 'u1', playerId: 'u1', name: 'Charan', role: 'Captain', isCaptain: true, status: 'accepted' },
    { id: 'u2', playerId: 'u2', name: 'Arjun', role: 'Batsman', isCaptain: false, status: 'accepted' },
  ],
};

// Test 1: Empty state with 0 matches / tournaments
const empty = buildTeamOverviewData(team, [], []);
assert.strictEqual(empty.stats.played, 0);
assert.strictEqual(empty.stats.wins, 0);
assert.strictEqual(empty.stats.winPercentage, '0%');
assert.strictEqual(empty.pastMatches.length, 0);
assert.strictEqual(empty.upcomingMatches.length, 0);
assert.strictEqual(empty.tournaments.length, 0);

// Test 2: Completed + Live + Upcoming matches + Tournament participation + deduplication
const contextMatches = [
  {
    id: 'm1',
    teamA: 'Alpha Strikers',
    teamAId: 'team_alpha',
    teamB: 'Warriors XI',
    teamBId: 'team_w',
    scoreA: '175/4',
    oversA: '20.0',
    scoreB: '150/8',
    oversB: '20.0',
    status: 'Completed',
    winner: 'Alpha Strikers',
    winnerId: 'team_alpha',
    resultText: 'Alpha Strikers won by 25 runs',
    format: 'T20',
    ground: 'Main Oval',
    date: '2026-05-12',
    completedAt: '2026-05-12T15:00:00Z',
    tournamentId: 't1',
    tournamentName: 'City Cup',
  },
  {
    id: 'm2',
    teamA: 'Titans CC',
    teamAId: 'team_t',
    teamB: 'Alpha Strikers',
    teamBId: 'team_alpha',
    scoreA: '160/5',
    oversA: '20.0',
    scoreB: '142/9',
    oversB: '20.0',
    status: 'Completed',
    winner: 'Titans CC',
    resultText: 'Titans CC won by 18 runs',
    format: 'T20',
    ground: 'Gymkhana',
    date: '2026-05-10',
    completedAt: '2026-05-10T15:00:00Z',
  },
  {
    id: 'm3',
    teamA: 'Alpha Strikers',
    teamAId: 'team_alpha',
    teamB: 'Falcons CC',
    teamBId: 'team_f',
    scoreA: '64/1',
    oversA: '6.2',
    scoreB: '-/-',
    status: 'Live',
    format: 'T20',
    ground: 'Sunrise Ground',
    date: 'Today',
  },
];

const tournaments = [
  {
    id: 't1',
    name: 'City Cup',
    shortName: 'CC26',
    status: 'in_progress',
    city: 'Hyderabad',
    startDate: '2026-05-10',
    rules: { matchFormat: 'T20', oversPerInnings: 20, pointsWin: 2, pointsTie: 1, pointsNoResult: 1, pointsLoss: 0 },
    registration: {
      teams: [
        { teamId: 'team_alpha', teamName: 'Alpha Strikers', status: 'accepted', group: 'A' },
        { teamId: 'team_w', teamName: 'Warriors XI', status: 'accepted', group: 'A' },
      ],
    },
    fixtures: [
      {
        id: 'fix1',
        matchId: 'm1', // Should deduplicate with m1 in contextMatches!
        teamA: { id: 'team_alpha', name: 'Alpha Strikers' },
        teamB: { id: 'team_w', name: 'Warriors XI' },
        status: 'Completed',
        scoreA: '175/4',
        oversA: '20.0',
        scoreB: '150/8',
        oversB: '20.0',
        winnerId: 'team_alpha',
      },
      {
        id: 'fix2',
        teamA: { id: 'team_alpha', name: 'Alpha Strikers' },
        teamB: { id: 'team_f', name: 'Falcons CC' },
        status: 'Scheduled',
        date: '2026-05-20',
        time: '09:00 AM',
      },
    ],
  },
];

const full = buildTeamOverviewData(team, contextMatches, tournaments);
assert.strictEqual(full.stats.played, 2);
assert.strictEqual(full.stats.wins, 1);
assert.strictEqual(full.stats.losses, 1);
assert.strictEqual(full.stats.winPercentage, '50%');
assert.strictEqual(full.stats.highestScore, 175);
assert.strictEqual(full.stats.averageScore, '158.5');
assert.strictEqual(full.stats.recentForm.length, 2);
assert.strictEqual(full.pastMatches.length, 2);
assert.strictEqual(full.upcomingMatches.length, 2); // m3 (Live) + fix2 (Upcoming), m1 deduped!
assert.strictEqual(full.upcomingMatches[0].category, 'live');
assert.strictEqual(full.tournaments.length, 1);
assert.strictEqual(full.tournaments[0].group, 'A');
assert.ok(full.tournaments[0].standing);

// Check NativeWind compliance (0 StyleSheet.create in TeamDetailScreen.js)
const screenCode = fs.readFileSync('src/features/teams/TeamDetailScreen.js', 'utf8');
assert.strictEqual(screenCode.includes('StyleSheet.create'), false, 'TeamDetailScreen must use NativeWind only');

console.log('ALL TEAM DETAIL TESTS PASSED (7/7 assertions passed)!');
