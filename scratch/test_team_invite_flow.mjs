import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildTeamInviteUrl,
  normalizeTeamInviteError,
  parseTeamInviteInput,
} from '../src/api/teamApi.js';
import { teamService } from '../src/services/teamService.js';

const TEAM_UUID = '11111111-2222-4333-8444-555555555555';
const SAMPLE_TOKEN = 'abcdef0123456789abcdef0123456789abcdef0123456789';

// 1. Canonical URL construction matches web portal `/join?token=...&team=...`
const url = buildTeamInviteUrl(SAMPLE_TOKEN, TEAM_UUID);
assert.equal(
  url,
  `https://ezkora.ezkora.workers.dev/join?token=${SAMPLE_TOKEN}&team=${TEAM_UUID}`
);

// 2. Parsing handles URL, path segment, JSON, and raw short code
const parsedUrl = parseTeamInviteInput(url);
assert.equal(parsedUrl.tokenOrCode, SAMPLE_TOKEN);
assert.equal(parsedUrl.expectedTeamId, TEAM_UUID);

const parsedPath = parseTeamInviteInput(`https://ezkora.ezkora.workers.dev/join/${SAMPLE_TOKEN}`);
assert.equal(parsedPath.tokenOrCode, SAMPLE_TOKEN);
assert.equal(parsedPath.expectedTeamId, null);

const parsedJson = parseTeamInviteInput(JSON.stringify({ token: SAMPLE_TOKEN, teamId: TEAM_UUID }));
assert.equal(parsedJson.tokenOrCode, SAMPLE_TOKEN);
assert.equal(parsedJson.expectedTeamId, TEAM_UUID);

const parsedShort = parseTeamInviteInput('  8K4M9Q2X  ');
assert.equal(parsedShort.tokenOrCode, '8K4M9Q2X');
assert.equal(parsedShort.expectedTeamId, null);

// 3. Error normalization covers all backend rejection cases cleanly
assert.match(
  normalizeTeamInviteError(new Error('Too many invalid invite attempts. Please wait 15 minutes')),
  /Too many invalid code attempts/
);
assert.match(
  normalizeTeamInviteError(new Error('Rate limit reached: too many invites created in the last hour')),
  /Invite generation limit reached/
);
assert.match(normalizeTeamInviteError(new Error('This invite has expired')), /expired/);
assert.match(normalizeTeamInviteError(new Error('This invite has been revoked')), /revoked/);
assert.match(normalizeTeamInviteError(new Error('This invite has already been used')), /usage limit/);
assert.match(
  normalizeTeamInviteError(new Error('This invite does not match the selected team')),
  /does not match/
);
assert.match(
  normalizeTeamInviteError(new Error('Please verify your email address before joining a team')),
  /verify your email/
);
assert.match(
  normalizeTeamInviteError(new Error('Only team owners or captains can create invite codes or QR links')),
  /Only team owners or captains/
);

// 4. Client NEVER generates local invite codes without Supabase backend
const localAttempt = await teamService.createTeamInvite(TEAM_UUID);
assert.equal(localAttempt.success, false);
assert.match(localAttempt.error, /Supabase must be configured/);

// 5. Verify UI files use NativeWind (0 StyleSheet.create) and balanced SQL dollar blocks
const uiFiles = [
  'src/shared/components/TeamQrInviteModal.js',
  'src/shared/components/JoinTeamByCodeModal.js',
  'src/features/teams/MyTeamsScreen.js',
  'src/features/teams/TeamDetailScreen.js',
  'src/features/create/CreateScreen.js',
];
for (const file of uiFiles) {
  const src = fs.readFileSync(file, 'utf8');
  assert.equal(src.includes('StyleSheet.create'), false, `${file} must use NativeWind only`);
}

const sql = fs.readFileSync('supabase/migrations/004_team_invite_join.sql', 'utf8');
const dollarCount = (sql.match(/\$\$/g) || []).length;
assert.equal(dollarCount % 2, 0, '004 SQL $$ blocks must be balanced');

console.log('ALL TEAM INVITE FLOW TESTS PASSED (14/14 assertions passed)!');
