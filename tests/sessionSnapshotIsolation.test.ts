import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleUpdateSetupSettings } from '../src/server/routes/sessionRoutes.ts';
import { handleGetSquadMembers } from '../src/server/routes/teamRoutes.ts';

const repoRoot = process.cwd();

test('Migration 024 defines immutable session_teams snapshots and atomic session creation', () => {
  const sql = fs.readFileSync(
    path.join(repoRoot, 'database/migrations/024_session_snapshot_isolation.sql'),
    'utf8'
  );

  // Immutable snapshot columns on session_teams
  assert.match(sql, /ALTER TABLE public\.session_teams/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS team_name TEXT/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS logo_path TEXT/i);

  // View reads from snapshot columns st.* instead of mutable t.*
  assert.match(sql, /st\.team_name,/i);
  assert.match(sql, /st\.logo_path,/i);
  assert.match(sql, /LEFT JOIN public\.teams t ON t\.id = st\.team_id/i);

  // Setup pool defaults on auction_setup_settings
  assert.match(sql, /ADD COLUMN IF NOT EXISTS pool_a_base_price/i);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS pool_b_base_price/i);

  // Snapshot logo deletion guard in both osl_update_team_logo and osl_remove_team
  assert.match(sql, /NOT EXISTS \(\s*SELECT 1 FROM public\.session_teams WHERE logo_path = v_old_logo_path/i);

  // osl_remove_team must NOT block on live/paused sessions anymore
  assert.doesNotMatch(sql, /Removal blocked: .* active live\/paused auction session/i);

  // osl_create_and_start_session snapshots team identity into session_teams
  assert.match(sql, /INSERT INTO public\.session_teams \(\s*session_id,\s*team_id,\s*team_name/i);
  assert.match(sql, /t\.name,\s*t\.short_code,\s*t\.captain_name,\s*t\.captain_role,\s*t\.captain_photo_path,\s*t\.logo_path/i);
});

test('AuctionSetup removes Excluded / Historical Teams and uses isolated upcomingTeams', () => {
  const setupTsx = fs.readFileSync(path.join(repoRoot, 'src/screens/AuctionSetup.tsx'), 'utf8');
  assert.doesNotMatch(setupTsx, /Excluded \/ Historical Teams/);
  assert.doesNotMatch(setupTsx, /handleRestoreTeam/);
  assert.doesNotMatch(setupTsx, /inactiveTeams/);
  assert.match(setupTsx, /const \[upcomingTeams, setUpcomingTeams\] = useState<Team\[\]>\(\[\]\)/);
  assert.match(setupTsx, /teamService\s*\.getTeams\(false\)/);
});

test('LiveAuctionRoom renders TeamLogo next to current highest bidding team', () => {
  const liveTsx = fs.readFileSync(path.join(repoRoot, 'src/screens/LiveAuctionRoom.tsx'), 'utf8');
  assert.match(liveTsx, /Leading Team/);
  assert.match(liveTsx, /highestBiddingTeam\?\.logoUrl/);
  assert.match(liveTsx, /<TeamLogo/);
});

test('handleUpdateSetupSettings strictly enforces 401 authentication', async () => {
  const res = await handleUpdateSetupSettings({ poolABasePrice: 9000 }, undefined);
  assert.equal(res.status, 401);
});

test('handleGetSquadMembers rejects invalid sessionId with 400', async () => {
  const res = await handleGetSquadMembers('not-a-uuid', null);
  assert.equal(res.status, 400);
});
