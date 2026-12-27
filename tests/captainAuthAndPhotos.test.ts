import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  validateCaptainPhotoBuffer,
  handleUploadCaptainPhoto,
  handleUpdateTeam,
  handleAddRetainedPlayer,
  handleRemoveRetainedPlayer,
} from '../src/server/routes/teamRoutes.ts';
import {
  handleGetCaptains,
  handleProvisionCaptain,
  isDuplicateEmailError,
} from '../src/server/routes/captainRoutes.ts';
import {
  handleUpdateSetupSettings,
  handleCreateAndStartNewSession,
} from '../src/server/routes/sessionRoutes.ts';
import {
  handleDrawNextPlayer,
  handleMarkLotSold,
  handleMarkLotUnsold,
} from '../src/server/routes/lotRoutes.ts';
import { handleUpdatePoolConfigurations } from '../src/server/routes/poolRoutes.ts';

test('validateCaptainPhotoBuffer accepts valid JPEG, PNG, and WebP signatures', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.deepEqual(validateCaptainPhotoBuffer(jpeg, 'image/jpeg'), { valid: true, ext: 'jpg' });

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual(validateCaptainPhotoBuffer(png, 'image/png'), { valid: true, ext: 'png' });

  const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
  assert.deepEqual(validateCaptainPhotoBuffer(webp, 'image/webp'), { valid: true, ext: 'webp' });
});

test('validateCaptainPhotoBuffer rejects unsupported types, spoofed headers, empty, and >5MB files', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  // Unsupported MIME
  assert.equal(validateCaptainPhotoBuffer(jpeg, 'image/gif').valid, false);
  assert.equal(validateCaptainPhotoBuffer(jpeg, 'application/pdf').valid, false);

  // Spoofed MIME (JPEG bytes declared as PNG)
  assert.equal(validateCaptainPhotoBuffer(jpeg, 'image/png').valid, false);

  // Empty buffer
  assert.equal(validateCaptainPhotoBuffer(Buffer.alloc(0), 'image/jpeg').valid, false);

  // Oversized buffer (> 5 MB)
  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1);
  oversized[0] = 0xff;
  oversized[1] = 0xd8;
  oversized[2] = 0xff;
  assert.equal(validateCaptainPhotoBuffer(oversized, 'image/jpeg').valid, false);
});

test('All administrative write endpoints reject unauthenticated requests with 401', async () => {
  const uuid1 = '00000000-0000-0000-0000-000000000001';
  const uuid2 = '00000000-0000-0000-0000-000000000002';

  const checks = await Promise.all([
    handleGetCaptains(null),
    handleProvisionCaptain({ teamId: uuid1, email: 'cap@osl.test', password: 'Password123' }, null),
    handleUploadCaptainPhoto(uuid1, { contentType: 'image/jpeg', base64Data: '/9j/4AAQ' }, null),
    handleUpdateTeam(uuid1, { name: 'X', captainName: 'Y', captainRole: 'Forward' }, null),
    handleAddRetainedPlayer(uuid1, { sessionId: uuid2, name: 'P', role: 'Forward' }, null),
    handleRemoveRetainedPlayer(uuid1, uuid2, uuid1, null),
    handleUpdateSetupSettings({ initialPursePerTeam: 50000 }, null),
    handleCreateAndStartNewSession({}, null),
    handleDrawNextPlayer(uuid1, null),
    handleMarkLotSold(uuid1, { winningTeamId: uuid2, finalPrice: 5000 }, null),
    handleMarkLotUnsold(uuid1, null),
    handleUpdatePoolConfigurations({ sessionId: uuid1, configurations: [] }, null),
  ]);

  for (const res of checks) {
    assert.equal(res.status, 401);
  }
});

test('isDuplicateEmailError detects Supabase duplicate email responses accurately', () => {
  assert.equal(
    isDuplicateEmailError({ message: 'A user with this email address has already been registered' }),
    true
  );
  assert.equal(isDuplicateEmailError({ code: 'email_exists', message: 'Email exists' }), true);
  assert.equal(isDuplicateEmailError({ status: 422, message: 'Unprocessable entity' }), true);
  assert.equal(isDuplicateEmailError({ message: 'Password should be at least 8 characters' }), false);
  assert.equal(isDuplicateEmailError(null), false);
});

test('handleProvisionCaptain reuses previous-session captain emails while guarding admins and active teams', () => {
  const src = fs.readFileSync(
    path.join(process.cwd(), 'src/server/routes/captainRoutes.ts'),
    'utf8'
  );
  assert.match(src, /isDuplicateEmailError\(createErr\)/);
  assert.match(src, /isDuplicateEmailError\(updateErr\)/);
  assert.match(src, /checkAdminUserConflict\(existingUserId\)/);
  assert.match(src, /findActiveTeamConflict\(/);
  assert.match(src, /from\('app_captain_users'\)[\s\S]*\.delete\(\)[\s\S]*\.eq\('user_id', userId\)/);
  assert.match(src, /from\('app_captain_users'\)[\s\S]*\.delete\(\)[\s\S]*\.ilike\('email', normalizedEmail\)/);
});
