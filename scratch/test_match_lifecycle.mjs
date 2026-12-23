import assert from 'node:assert';
import fs from 'node:fs';
import {
  canTransitionMatchStatus,
  generateClientRequestId,
  isLiveMatchStatus,
  isTerminalMatchStatus,
  isUpcomingMatchStatus,
  normalizeDbMatchStatus,
  toUiMatchStatus,
  validateMatchCreationPayload,
} from '../src/engine/matchLifecycle.js';

function makeSquad(prefix, startIdx = 1) {
  return Array.from({ length: 11 }, (_, i) => ({
    id: `${prefix}_${i + startIdx}`,
    playerId: `${prefix}_${i + startIdx}`,
    name: `Player ${prefix} ${i + startIdx}`,
    role: 'All-Rounder',
  }));
}

function makeUuidSquad(seedHex) {
  return Array.from({ length: 11 }, (_, i) => {
    const suffix = String(i + 1).padStart(12, '0');
    const id = `${seedHex}-0000-4000-8000-${suffix}`;
    return { id, playerId: id, name: `Player ${seedHex}-${i + 1}`, role: 'All-Rounder' };
  });
}

// 1. Unique clientRequestId generation
const id1 = generateClientRequestId();
const id2 = generateClientRequestId();
assert.notStrictEqual(id1, id2);
assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

// 2. Authentication & validation checks
const noAuth = validateMatchCreationPayload({ teamAId: 'a', teamBId: 'b' });
assert.strictEqual(noAuth.valid, false);
assert.match(noAuth.error, /signed in/i);

const sameTeams = validateMatchCreationPayload({
  createdBy: 'u1',
  teamAId: 't1',
  teamBId: 't1',
  oversPerInnings: 20,
  venue: 'Ground',
  playingXI_A: makeSquad('a'),
  playingXI_B: makeSquad('b'),
});
assert.strictEqual(sameTeams.valid, false);
assert.match(sameTeams.error, /different teams/i);

const badOvers = validateMatchCreationPayload({
  createdBy: 'u1',
  teamAId: 't1',
  teamBId: 't2',
  oversPerInnings: 0,
  venue: 'Ground',
  playingXI_A: makeSquad('a'),
  playingXI_B: makeSquad('b'),
});
assert.strictEqual(badOvers.valid, false);

// 3. Reject completing/cancelling directly at creation time
const createAsCompleted = validateMatchCreationPayload({
  createdBy: 'u1',
  teamAId: 't1',
  teamBId: 't2',
  oversPerInnings: 20,
  venue: 'Ground',
  status: 'Completed',
  playingXI_A: makeSquad('a'),
  playingXI_B: makeSquad('b'),
});
assert.strictEqual(createAsCompleted.valid, false);
assert.match(createAsCompleted.error, /Created, Scheduled, or Live/i);

// 4. Reject duplicate / cross-team players
const xiA = makeSquad('a');
const xiB = makeSquad('b');
xiB[0] = xiA[0]; // Same player in both teams!
const overlap = validateMatchCreationPayload({
  createdBy: 'u1',
  teamAId: 't1',
  teamBId: 't2',
  oversPerInnings: 20,
  venue: 'Ground',
  status: 'scheduled',
  playingXI_A: xiA,
  playingXI_B: xiB,
});
assert.strictEqual(overlap.valid, false);
assert.match(overlap.error, /cannot appear twice/i);

// 5. Require 11 players + opening players for 'live' match
const incompleteLive = validateMatchCreationPayload({
  createdBy: 'u1',
  teamAId: 't1',
  teamBId: 't2',
  oversPerInnings: 20,
  venue: 'Ground',
  status: 'live',
  playingXI_A: makeSquad('a').slice(0, 10),
  playingXI_B: makeSquad('b'),
});
assert.strictEqual(incompleteLive.valid, false);

const duplicateBatters = validateMatchCreationPayload({
  createdBy: 'u1',
  teamAId: 't1',
  teamBId: 't2',
  oversPerInnings: 20,
  venue: 'Ground',
  status: 'live',
  playingXI_A: makeSquad('a'),
  playingXI_B: makeSquad('b'),
  firstInningsSetup: {
    striker: { id: 'a_1' },
    nonStriker: { id: 'a_1' },
    bowler: { id: 'b_1' },
    wicketkeeper: { id: 'b_2' },
  },
});
assert.strictEqual(duplicateBatters.valid, false);
assert.match(duplicateBatters.error, /different players/i);

// 6. Strict UUID validation for Supabase path
const validCloud = validateMatchCreationPayload(
  {
    createdBy: '11111111-1111-4111-8111-111111111111',
    teamAId: '22222222-2222-4222-8222-222222222222',
    teamBId: '33333333-3333-4333-8333-333333333333',
    oversPerInnings: 20,
    venue: 'Rajiv Cricket Ground',
    status: 'scheduled',
    playingXI_A: makeUuidSquad('aaaaaaaa'),
    playingXI_B: makeUuidSquad('bbbbbbbb'),
  },
  { requireUuidIds: true }
);
assert.strictEqual(validCloud.valid, true);
assert.strictEqual(validCloud.normalized.dbStatus, 'scheduled');

// 7. Match Lifecycle Transitions
assert.strictEqual(canTransitionMatchStatus('created', 'scheduled'), true);
assert.strictEqual(canTransitionMatchStatus('created', 'live'), true);
assert.strictEqual(canTransitionMatchStatus('created', 'cancelled'), true);
assert.strictEqual(canTransitionMatchStatus('created', 'completed'), false);
assert.strictEqual(canTransitionMatchStatus('scheduled', 'live'), true);
assert.strictEqual(canTransitionMatchStatus('scheduled', 'cancelled'), true);
assert.strictEqual(canTransitionMatchStatus('scheduled', 'abandoned'), true);
assert.strictEqual(canTransitionMatchStatus('live', 'completed'), true);
assert.strictEqual(canTransitionMatchStatus('live', 'abandoned'), true);
assert.strictEqual(canTransitionMatchStatus('completed', 'live'), false);
assert.strictEqual(canTransitionMatchStatus('cancelled', 'scheduled'), false);
assert.strictEqual(isTerminalMatchStatus('completed'), true);
assert.strictEqual(isTerminalMatchStatus('abandoned'), true);
assert.strictEqual(isTerminalMatchStatus('cancelled'), true);
assert.strictEqual(isUpcomingMatchStatus('Created'), true);
assert.strictEqual(isUpcomingMatchStatus('Scheduled'), true);
assert.strictEqual(isLiveMatchStatus('Live'), true);
assert.strictEqual(toUiMatchStatus(normalizeDbMatchStatus('Cancelled')), 'Cancelled');

// 8. Static verification of SQL migration 003
const sql = fs.readFileSync('supabase/migrations/003_match_lifecycle_and_atomic_create.sql', 'utf8');
assert.ok(sql.includes('create_match_with_players'), 'RPC create_match_with_players missing');
assert.ok(sql.includes('transition_match_status'), 'RPC transition_match_status missing');
assert.ok(sql.includes('idx_matches_created_by_client_request'), 'Idempotency unique index missing');
assert.ok(sql.includes("'cancelled'"), 'cancelled status missing in SQL');
assert.ok(sql.includes("'created'"), 'created status missing in SQL');
assert.ok(sql.includes('enforce_match_lifecycle_transition'), 'Lifecycle trigger missing');

console.log('ALL MATCH LIFECYCLE & ATOMIC VALIDATION TESTS PASSED (10/10 groups)!');
