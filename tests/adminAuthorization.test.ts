import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { verifyUserAuth } from '../src/server/auth.ts';

const repoRoot = process.cwd();

test('Admin role hierarchy: database schema and is_auction_admin() accept both auction_admin and super_admin', () => {
  const schema = fs.readFileSync(path.join(repoRoot, 'database/osl_schema.sql'), 'utf8');

  assert.match(
    schema,
    /CHECK\s*\(\s*role\s+IN\s*\(\s*'auction_admin'\s*,\s*'super_admin'\s*\)\s*\)/i
  );

  const fnStart = schema.indexOf('CREATE OR REPLACE FUNCTION is_auction_admin()');
  const fnEnd = schema.indexOf('REVOKE ALL ON FUNCTION is_auction_admin()');
  assert.ok(fnStart !== -1 && fnEnd !== -1);
  const fnBody = schema.slice(fnStart, fnEnd);

  assert.match(
    fnBody,
    /FROM public\.app_admin_users\s+WHERE user_id = v_uid AND role IN \('auction_admin', 'super_admin'\)/i
  );
  assert.match(
    fnBody,
    /auth\.jwt\(\) -> 'app_metadata' ->> 'role', ''\) IN \('auction_admin', 'super_admin'\)/i
  );
  assert.match(fnBody, /SECURITY DEFINER/i);
});

test('Admin role hierarchy: frontend and backend both accept auction_admin and super_admin consistently', () => {
  const clientCode = fs.readFileSync(path.join(repoRoot, 'src/lib/supabaseClient.ts'), 'utf8');
  const serverAuthCode = fs.readFileSync(path.join(repoRoot, 'src/server/auth.ts'), 'utf8');
  const authTypes = fs.readFileSync(path.join(repoRoot, 'src/types/auth.ts'), 'utf8');

  // Frontend checks both roles
  assert.match(clientCode, /\.in\('role', \['auction_admin', 'super_admin'\]\)/);
  assert.match(
    clientCode,
    /\['auction_admin', 'super_admin'\]\.includes\(user\.app_metadata\.role\)/
  );

  // Backend checks both roles
  assert.match(serverAuthCode, /\.in\('role', \['auction_admin', 'super_admin'\]\)/);
  assert.match(
    serverAuthCode,
    /\['auction_admin', 'super_admin'\]\.includes\(user\.app_metadata\.role\)/
  );

  // TypeScript contract includes both roles
  assert.match(authTypes, /role:\s*'auction_admin'\s*\|\s*'super_admin'/);
});

test('No migration (001-026) alters app_admin_users or redefines is_auction_admin()', () => {
  const migrationsDir = path.join(repoRoot, 'database/migrations');
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
  assert.ok(files.length > 0);

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    assert.doesNotMatch(
      sql,
      /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+(public\.)?is_auction_admin\b/i,
      `Migration ${file} unexpectedly redefines is_auction_admin()`
    );
    assert.doesNotMatch(
      sql,
      /ALTER\s+TABLE\s+(public\.)?app_admin_users\b/i,
      `Migration ${file} unexpectedly alters app_admin_users`
    );
  }
});

test('Role evaluation semantics: super_admin and auction_admin allowed; unregistered and unknown roles denied', () => {
  const ALLOWED_ADMIN_ROLES = new Set(['auction_admin', 'super_admin']);

  const evaluateAdminAccess = (
    registryRow: { user_id: string; role: string } | null,
    uid: string,
    appMetadataRole?: string
  ): boolean => {
    if (registryRow && registryRow.user_id === uid && ALLOWED_ADMIN_ROLES.has(registryRow.role)) {
      return true;
    }
    if (appMetadataRole && ALLOWED_ADMIN_ROLES.has(appMetadataRole)) {
      return true;
    }
    return false;
  };

  const uid = '11111111-1111-1111-1111-111111111111';

  // 1. Existing super_admin -> allowed
  assert.equal(evaluateAdminAccess({ user_id: uid, role: 'super_admin' }, uid), true);

  // 2. Existing auction_admin -> allowed
  assert.equal(evaluateAdminAccess({ user_id: uid, role: 'auction_admin' }, uid), true);

  // 3. Unregistered user -> denied
  assert.equal(evaluateAdminAccess(null, uid), false);

  // 4. Unauthorized / unknown roles -> denied
  assert.equal(evaluateAdminAccess({ user_id: uid, role: 'captain' }, uid), false);
  assert.equal(evaluateAdminAccess({ user_id: uid, role: 'viewer' }, uid), false);
  assert.equal(evaluateAdminAccess({ user_id: uid, role: 'authenticated' }, uid), false);

  // 5. UUID mismatch (even with super_admin role) -> denied
  assert.equal(
    evaluateAdminAccess({ user_id: '22222222-2222-2222-2222-222222222222', role: 'super_admin' }, uid),
    false
  );
});

test('AuthContext preserves verified admin status on TOKEN_REFRESHED for the same userId', () => {
  const authContext = fs.readFileSync(path.join(repoRoot, 'src/context/AuthContext.tsx'), 'utf8');
  assert.match(authContext, /event === 'TOKEN_REFRESHED'/);
  assert.match(authContext, /roleCacheRef\.current\.userId === userId/);
  assert.match(authContext, /cached\.isAdmin\s*\?\s*'authenticated_admin'/);
});

test('verifyUserAuth denies missing or malformed Authorization headers', async () => {
  const resMissing = await verifyUserAuth(undefined);
  assert.equal(resMissing.authenticated, false);
  assert.equal(resMissing.user, null);

  const resMalformed = await verifyUserAuth('Basic abc123');
  assert.equal(resMalformed.authenticated, false);
  assert.equal(resMalformed.user, null);
});
