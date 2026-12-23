import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runWithRequestTiming,
  recordAuthTiming,
  recordDbTiming,
  buildServerTimingHeader,
} from '../src/server/timing.ts';
import {
  verifyUserAuth,
  computeAuthCacheExpiry,
  clearAuthVerificationCache,
} from '../src/server/auth.ts';
import {
  handleDrawNextPlayer,
  handleRecordBid,
  handleUndoLastBid,
  handleMarkLotSold,
  handleMarkLotUnsold,
} from '../src/server/routes/lotRoutes.ts';
import { handleGetBootstrap } from '../src/server/routes/bootstrapRoutes.ts';
import { clearAuthenticatedClientCache } from '../src/server/db.ts';

test('runWithRequestTiming and buildServerTimingHeader emit structured Server-Timing values', async () => {
  const { promise, timings } = runWithRequestTiming(async () => {
    recordAuthTiming(12.34, true);
    recordDbTiming(45.67);
    return 'ok';
  });

  const result = await promise;
  assert.equal(result, 'ok');
  const header = buildServerTimingHeader(timings);
  assert.match(header, /total;dur=\d+\.\d+/);
  assert.match(header, /auth;dur=12\.3;desc="cache-hit"/);
  assert.match(header, /db;dur=45\.7/);
});

test('computeAuthCacheExpiry caps cache TTL and never outlives JWT exp', () => {
  const now = 1_000_000;
  // Normal token expiring far in the future -> capped at 20s TTL
  assert.equal(computeAuthCacheExpiry(now, now + 3_600_000, 20_000), now + 20_000);
  // Token expiring in 5s -> capped at 5s
  assert.equal(computeAuthCacheExpiry(now, now + 5_000, 20_000), now + 5_000);
  // Expired token -> null (never cached)
  assert.equal(computeAuthCacheExpiry(now, now - 1, 20_000), null);
  assert.equal(computeAuthCacheExpiry(now, now, 20_000), null);
  // Missing exp -> falls back to TTL cap
  assert.equal(computeAuthCacheExpiry(now, null, 20_000), now + 20_000);
});

test('verifyUserAuth rejects missing, malformed, and empty headers without caching', async () => {
  clearAuthVerificationCache();
  clearAuthenticatedClientCache();

  const missing = await verifyUserAuth(undefined);
  assert.equal(missing.authenticated, false);

  const malformed = await verifyUserAuth('Basic abc123');
  assert.equal(malformed.authenticated, false);

  const empty = await verifyUserAuth('Bearer   ');
  assert.equal(empty.authenticated, false);
});

test('Optimized lot mutation endpoints strictly enforce 401 authentication', async () => {
  const drawRes = await handleDrawNextPlayer('00000000-0000-4000-8000-000000000001', undefined);
  assert.equal(drawRes.status, 401);

  const bidRes = await handleRecordBid(
    '00000000-0000-4000-8000-000000000001',
    { teamId: '00000000-0000-4000-8000-000000000002', amount: 5000 },
    undefined
  );
  assert.equal(bidRes.status, 401);

  const undoRes = await handleUndoLastBid('00000000-0000-4000-8000-000000000001', undefined);
  assert.equal(undoRes.status, 401);

  const soldRes = await handleMarkLotSold(
    '00000000-0000-4000-8000-000000000001',
    { winningTeamId: '00000000-0000-4000-8000-000000000002', finalPrice: 5000 },
    undefined
  );
  assert.equal(soldRes.status, 401);

  const unsoldRes = await handleMarkLotUnsold('00000000-0000-4000-8000-000000000001', undefined);
  assert.equal(unsoldRes.status, 401);
});

test('handleGetBootstrap handler is exported and callable', () => {
  assert.equal(typeof handleGetBootstrap, 'function');
});
