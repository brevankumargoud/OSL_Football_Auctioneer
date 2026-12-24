import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createTeamSchema, handleCreateTeam } from '../src/server/routes/teamRoutes.ts';
import { sanitizeUserFacingError } from '../src/utils/errorMessages.ts';

const repoRoot = process.cwd();
const migration026Path = path.join(
  repoRoot,
  'database/migrations/026_fix_team_creation_and_session_scoped_uniqueness.sql'
);

// ============================================================================
// Bug 1 Tests: Validation, Optional Logo, and session_teams Snapshot Fix
// ============================================================================

test('Bug 1: createTeamSchema accepts valid team payload with all required fields', () => {
  const result = createTeamSchema.safeParse({
    name: 'Amaravati Emirates',
    shortCode: 'AE',
    captainName: 'Shannu',
    captainRole: 'Forward',
    logoPath: 'teams/ae-logo.png',
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.name, 'Amaravati Emirates');
    assert.equal(result.data.shortCode, 'AE');
    assert.equal(result.data.captainName, 'Shannu');
    assert.equal(result.data.captainRole, 'Forward');
    assert.equal(result.data.logoPath, 'teams/ae-logo.png');
  }
});

test('Bug 1: createTeamSchema accepts valid team creation without logoPath', () => {
  const result = createTeamSchema.safeParse({
    name: 'Amaravati Emirates',
    shortCode: 'AE',
    captainName: 'Shannu',
    captainRole: 'Forward',
  });
  assert.equal(result.success, true);
});

test('Bug 1: createTeamSchema accepts valid team creation with logoPath: null', () => {
  const result = createTeamSchema.safeParse({
    name: 'Amaravati Emirates',
    shortCode: 'AE',
    captainName: 'Shannu',
    captainRole: 'Forward',
    logoPath: null,
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.logoPath, null);
  }
});

test('Bug 1: createTeamSchema rejects missing or empty team name', () => {
  const missing = createTeamSchema.safeParse({
    shortCode: 'AE',
    captainName: 'Shannu',
    captainRole: 'Forward',
    logoPath: null,
  });
  assert.equal(missing.success, false);
  assert.match(missing.error.issues[0].message, /team name/i);

  const empty = createTeamSchema.safeParse({
    name: '   ',
    captainName: 'Shannu',
    captainRole: 'Forward',
  });
  assert.equal(empty.success, false);
  assert.match(empty.error.issues[0].message, /team name/i);
});

test('Bug 1: createTeamSchema rejects missing or empty captain name', () => {
  const missing = createTeamSchema.safeParse({
    name: 'Amaravati Emirates',
    captainRole: 'Forward',
  });
  assert.equal(missing.success, false);
  assert.match(missing.error.issues[0].message, /captain name/i);

  const empty = createTeamSchema.safeParse({
    name: 'Amaravati Emirates',
    captainName: '  ',
    captainRole: 'Forward',
  });
  assert.equal(empty.success, false);
  assert.match(empty.error.issues[0].message, /captain name/i);
});

test('Bug 1: createTeamSchema rejects missing or invalid captain role', () => {
  const missing = createTeamSchema.safeParse({
    name: 'Amaravati Emirates',
    captainName: 'Shannu',
  });
  assert.equal(missing.success, false);
  assert.match(missing.error.issues[0].message, /captain role/i);

  const invalid = createTeamSchema.safeParse({
    name: 'Amaravati Emirates',
    captainName: 'Shannu',
    captainRole: 'Coach',
  });
  assert.equal(invalid.success, false);
  assert.match(invalid.error.issues[0].message, /captain role/i);
});

test('Bug 1: handleCreateTeam rejects unauthenticated invalid payload with 401 before mutation', async () => {
  const res = await handleCreateTeam({ name: '', captainName: '' }, null);
  assert.equal(res.status, 401);
});

test('Bug 1: Migration 026 populates all NOT NULL session_teams snapshot columns in osl_create_team and osl_restore_team', () => {
  const sql = fs.readFileSync(migration026Path, 'utf8');

  const insertMatches = sql.match(
    /INSERT INTO public\.session_teams \(\s*session_id,\s*team_id,\s*team_name,\s*short_code,\s*captain_name,\s*captain_role,\s*captain_photo_path,\s*logo_path\s*\)/gi
  );
  assert.ok(
    insertMatches && insertMatches.length === 2,
    'Expected both osl_create_team and osl_restore_team to insert full session_teams snapshot columns'
  );
});

test('Bug 1: sanitizeUserFacingError distinguishes session_teams schema mismatch from missing user field', () => {
  const snapshotErr = sanitizeUserFacingError(
    'null value in column "team_name" of relation "session_teams" violates not-null constraint'
  );
  assert.match(snapshotErr, /out of sync with the database/i);
  assert.doesNotMatch(snapshotErr, /A required field is missing/i);

  const genericNullErr = sanitizeUserFacingError(
    'null value in column "name" of relation "teams" violates not-null constraint'
  );
  assert.match(genericNullErr, /A required field is missing/i);
});

// ============================================================================
// Bug 2 Tests: Session-Scoped Duplicate Detection & Active Team Constraints
// ============================================================================

test('Bug 2: Migration 026 replaces global team unique constraints with active/session-scoped indexes', () => {
  const sql = fs.readFileSync(migration026Path, 'utf8');

  // Drops global constraints that blocked historical name/shortCode reuse
  assert.match(sql, /DROP CONSTRAINT IF EXISTS uq_teams_name/i);
  assert.match(sql, /DROP CONSTRAINT IF EXISTS uq_teams_short_code/i);

  // Active-scoped partial unique indexes on public.teams
  assert.match(
    sql,
    /CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_active_name_ci[\s\S]*?WHERE is_active = true/i
  );
  assert.match(
    sql,
    /CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_active_short_code_ci[\s\S]*?WHERE is_active = true/i
  );

  // Per-session unique index on public.session_teams
  assert.match(
    sql,
    /CREATE UNIQUE INDEX IF NOT EXISTS uq_session_teams_session_name_ci\s+ON public\.session_teams \(session_id, lower\(trim\(both ' ' from team_name\)\)\)/i
  );
});

test('Bug 2: osl_create_team, osl_update_team, and osl_restore_team scope duplicate checks to is_active = true', () => {
  const sql = fs.readFileSync(migration026Path, 'utf8');

  // Extract function bodies to verify each individually
  const createStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.osl_create_team');
  const updateStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.osl_update_team');
  const restoreStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.osl_restore_team');

  assert.ok(createStart !== -1 && updateStart !== -1 && restoreStart !== -1);

  const createBody = sql.slice(createStart, updateStart);
  const updateBody = sql.slice(updateStart, restoreStart);
  const restoreBody = sql.slice(restoreStart);

  // osl_create_team: team name check & short_code loop both check is_active = true
  assert.match(
    createBody,
    /FROM public\.teams\s+WHERE is_active = true\s+AND lower\(trim\(both ' ' from name\)\) = lower\(v_trimmed_name\)/i
  );
  assert.match(
    createBody,
    /FROM public\.teams\s+WHERE is_active = true\s+AND upper\(trim\(both ' ' from short_code\)\) = v_short_code/i
  );
  // osl_create_team also checks draft/setup session_teams for duplicates in the current session
  assert.match(
    createBody,
    /FROM public\.session_teams st\s+JOIN public\.auction_sessions s ON s\.id = st\.session_id\s+WHERE s\.status IN \('draft', 'setup'\)/i
  );

  // osl_update_team: team name check scoped to is_active = true
  assert.match(
    updateBody,
    /FROM public\.teams\s+WHERE id <> p_team_id\s+AND is_active = true\s+AND lower\(trim\(both ' ' from name\)\) = lower\(v_trimmed_name\)/i
  );
  // osl_update_team syncs draft/setup snapshots without mutating active/historical sessions
  assert.match(
    updateBody,
    /UPDATE public\.session_teams st[\s\S]*?s\.status IN \('draft', 'setup'\)/i
  );

  // osl_restore_team: guards against restoring a team whose name collides with an active team
  assert.match(
    restoreBody,
    /FROM public\.teams\s+WHERE id <> p_team_id\s+AND is_active = true\s+AND lower\(trim\(both ' ' from name\)\) = lower\(trim\(both ' ' from v_team\.name\)\)/i
  );
});

test('Bug 2: Behavioral simulation of session-scoped duplicate team-name rules', () => {
  type TeamRecord = { id: string; name: string; isActive: boolean };
  type SessionTeamRecord = { sessionId: string; teamId: string; teamName: string };

  const teams: TeamRecord[] = [
    { id: 't-prev', name: 'Amaravati Emirates', isActive: false }, // historical / deleted from setup
    { id: 't-curr', name: 'Ongole Strikers', isActive: true },
  ];
  const sessionTeams: SessionTeamRecord[] = [
    { sessionId: 's-prev', teamId: 't-prev', teamName: 'Amaravati Emirates' },
    { sessionId: 's-indep', teamId: 't-indep', teamName: 'Vizag Titans' },
    { sessionId: 's-curr', teamId: 't-curr', teamName: 'Ongole Strikers' },
  ];

  const canCreateTeam = (name: string, currentSessionId: string): boolean => {
    const normalized = name.trim().toLowerCase();
    const dupActive = teams.some(
      (t) => t.isActive && t.name.trim().toLowerCase() === normalized
    );
    const dupInSession = sessionTeams.some(
      (st) => st.sessionId === currentSessionId && st.teamName.trim().toLowerCase() === normalized
    );
    return !dupActive && !dupInSession;
  };

  // 1. Same team name already exists in the current session -> Reject
  assert.equal(canCreateTeam('Ongole Strikers', 's-curr'), false);
  assert.equal(canCreateTeam('  ongole strikers  ', 's-curr'), false);

  // 2. Same team name exists only in a previous session (deleted/deactivated) -> Allow
  assert.equal(canCreateTeam('Amaravati Emirates', 's-curr'), true);

  // 3. Same team name exists in another independent session -> Allow
  assert.equal(canCreateTeam('Vizag Titans', 's-curr'), true);

  // 4. Add "Amaravati Emirates" to current session, then adding twice -> Reject
  teams.push({ id: 't-new', name: 'Amaravati Emirates', isActive: true });
  sessionTeams.push({ sessionId: 's-curr', teamId: 't-new', teamName: 'Amaravati Emirates' });
  assert.equal(canCreateTeam('Amaravati Emirates', 's-curr'), false);
  // Existing team in current session remains protected
  assert.equal(canCreateTeam('Ongole Strikers', 's-curr'), false);
});

test('Bug 2: AuctionSetup checks duplicate team names against active upcomingTeams only', () => {
  const setupTsx = fs.readFileSync(path.join(repoRoot, 'src/screens/AuctionSetup.tsx'), 'utf8');
  assert.match(setupTsx, /const isDuplicateTeam = upcomingTeams\.some\(/);
  assert.match(setupTsx, /already exists in the current auction setup/);
});

test('Bug 2: sanitizeUserFacingError handles active/session-scoped team uniqueness indexes', () => {
  assert.match(
    sanitizeUserFacingError('duplicate key value violates unique constraint "uq_teams_active_name_ci"'),
    /current session/i
  );
  assert.match(
    sanitizeUserFacingError('duplicate key value violates unique constraint "uq_teams_active_short_code_ci"'),
    /short code/i
  );
  assert.match(
    sanitizeUserFacingError('duplicate key value violates unique constraint "uq_session_teams_session_name_ci"'),
    /current session/i
  );
});
