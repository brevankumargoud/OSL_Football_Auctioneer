import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTeamCardLayout,
  getResponsiveTeamGridClass,
} from '../src/utils/teamCardLayout.ts';
import {
  validateTeamLogoBuffer,
  handleCreateTeam,
  handleRemoveTeam,
  handleRestoreTeam,
  handleUploadTeamLogo,
  handleRemoveTeamLogo,
} from '../src/server/routes/teamRoutes.ts';

test('getTeamCardLayout produces exact arrangements for 3, 4, 5, 6, and other counts', () => {
  const makeTeams = (n: number) => Array.from({ length: n }, (_, i) => `Team ${i + 1}`);

  // 3 teams: 2 + 1 centered (columnsPerRow = 2)
  const l3 = getTeamCardLayout(makeTeams(3));
  assert.equal(l3.columnsPerRow, 2);
  assert.deepEqual(
    l3.rows.map((r) => r.items),
    [
      ['Team 1', 'Team 2'],
      ['Team 3'],
    ]
  );

  // 4 teams: 2 + 2 aligned (columnsPerRow = 2)
  const l4 = getTeamCardLayout(makeTeams(4));
  assert.equal(l4.columnsPerRow, 2);
  assert.deepEqual(
    l4.rows.map((r) => r.items),
    [
      ['Team 1', 'Team 2'],
      ['Team 3', 'Team 4'],
    ]
  );

  // 5 teams: 3 + 2 staggered centered (columnsPerRow = 3)
  const l5 = getTeamCardLayout(makeTeams(5));
  assert.equal(l5.columnsPerRow, 3);
  assert.deepEqual(
    l5.rows.map((r) => r.items),
    [
      ['Team 1', 'Team 2', 'Team 3'],
      ['Team 4', 'Team 5'],
    ]
  );

  // 6 teams: 3 + 3 aligned (columnsPerRow = 3)
  const l6 = getTeamCardLayout(makeTeams(6));
  assert.equal(l6.columnsPerRow, 3);
  assert.deepEqual(
    l6.rows.map((r) => r.items),
    [
      ['Team 1', 'Team 2', 'Team 3'],
      ['Team 4', 'Team 5', 'Team 6'],
    ]
  );

  // 7 teams: 3 + 3 + 1 balanced
  const l7 = getTeamCardLayout(makeTeams(7));
  assert.equal(l7.columnsPerRow, 3);
  assert.deepEqual(
    l7.rows.map((r) => r.items.length),
    [3, 3, 1]
  );

  // 0 teams: empty rows
  const l0 = getTeamCardLayout([]);
  assert.deepEqual(l0.rows, []);
});

test('getResponsiveTeamGridClass adapts dynamically to team count', () => {
  assert.match(getResponsiveTeamGridClass(2), /grid-cols-2/);
  assert.match(getResponsiveTeamGridClass(3), /lg:grid-cols-3/);
  assert.match(getResponsiveTeamGridClass(4), /lg:grid-cols-4/);
  assert.match(getResponsiveTeamGridClass(6), /lg:grid-cols-3/);
  assert.match(getResponsiveTeamGridClass(5), /xl:grid-cols-5/);
});

test('validateTeamLogoBuffer accepts valid JPEG, PNG, and WebP logos and rejects invalid inputs', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.deepEqual(validateTeamLogoBuffer(jpeg, 'image/jpeg'), { valid: true, ext: 'jpg' });

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.deepEqual(validateTeamLogoBuffer(png, 'image/png'), { valid: true, ext: 'png' });

  const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1');
  assert.deepEqual(validateTeamLogoBuffer(webp, 'image/webp'), { valid: true, ext: 'webp' });

  assert.equal(validateTeamLogoBuffer(jpeg, 'image/svg+xml').valid, false);
  assert.equal(validateTeamLogoBuffer(jpeg, 'image/png').valid, false);
  assert.equal(validateTeamLogoBuffer(Buffer.alloc(0), 'image/png').valid, false);

  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1);
  oversized[0] = 0x89;
  oversized[1] = 0x50;
  oversized[2] = 0x4e;
  oversized[3] = 0x47;
  assert.equal(validateTeamLogoBuffer(oversized, 'image/png').valid, false);
});

test('Dynamic team & logo mutation endpoints reject unauthenticated requests with 401', async () => {
  const uuid1 = '00000000-0000-0000-0000-000000000001';
  const uuid2 = '00000000-0000-0000-0000-000000000002';

  const checks = await Promise.all([
    handleCreateTeam(
      { name: 'Ongole Strikers', captainName: 'R. Kiran', captainRole: 'Forward' },
      null
    ),
    handleRemoveTeam(uuid1, uuid2, null),
    handleRestoreTeam(uuid1, uuid2, null),
    handleUploadTeamLogo(uuid1, { contentType: 'image/png', base64Data: 'iVBORw0KGgo=' }, null),
    handleRemoveTeamLogo(uuid1, null),
  ]);

  for (const res of checks) {
    assert.equal(res.status, 401);
  }
});
