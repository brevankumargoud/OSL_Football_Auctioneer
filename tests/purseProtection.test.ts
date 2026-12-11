import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSquadCompositionConfig,
  calculatePoolBReserveQuantity,
  calculateReservedPurse,
  evaluateBidEligibility,
  computeTeamSquadCounts,
} from '../src/utils/purseProtection.ts';
import {
  handleUpdateSquadComposition,
  handleUpdateSetupSquadComposition,
} from '../src/server/routes/sessionRoutes.ts';
import { handleUndoLastBid, handleRecordBid } from '../src/server/routes/lotRoutes.ts';

test('validateSquadCompositionConfig enforces all squad composition rules', () => {
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 })
      .valid,
    true
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: null, minPoolBPlayers: 4 })
      .valid,
    true
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 1, minPoolAPlayers: null, minPoolBPlayers: 0 })
      .valid,
    true
  );

  // Invalid minSquadSize <= 0
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 0, minPoolAPlayers: null, minPoolBPlayers: 0 })
      .valid,
    false
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: -2, minPoolAPlayers: null, minPoolBPlayers: 0 })
      .valid,
    false
  );

  // Invalid negative Pool A or Pool B
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: -1, minPoolBPlayers: 2 })
      .valid,
    false
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: null, minPoolBPlayers: -1 })
      .valid,
    false
  );

  // Sum of Pool A + Pool B > minSquadSize
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: 6, minPoolBPlayers: 5 })
      .valid,
    false
  );
  // Boundary: sum == minSquadSize is valid
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: 6, minPoolBPlayers: 4 })
      .valid,
    true
  );
});

test('calculateReservedPurse matches prompt example (S=14, A=4, B=8, BP=500)', () => {
  const config = { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 };
  const squadPlayers = [
    { teamId: 't1', isCaptain: true, isRetained: false, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: true, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: false, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: false, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: false, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: false, pool: 'Pool A' as const },
    // Another team's players should be ignored
    { teamId: 't2', isCaptain: false, isRetained: false, pool: 'Pool B' as const },
  ];

  const counts = computeTeamSquadCounts('t1', squadPlayers);
  assert.deepEqual(counts, { totalSquadSize: 6, poolACount: 4, poolBCount: 0 });

  assert.equal(calculatePoolBReserveQuantity(config, counts), 8);
  assert.equal(calculateReservedPurse(config, counts, 500), 4000);
});

test('calculateReservedPurse disables Pool A requirement when minPoolAPlayers is null', () => {
  const config = { minSquadSize: 14, minPoolAPlayers: null, minPoolBPlayers: 3 };
  const counts = { totalSquadSize: 2, poolACount: 0, poolBCount: 0 };

  // With Pool A null, reserve quantity = RB = max(0, 3 - 0) = 3, NOT RS = 12
  assert.equal(calculatePoolBReserveQuantity(config, counts), 3);
  assert.equal(calculateReservedPurse(config, counts, 500), 1500);
});

test('calculateReservedPurse accounts for RS - RA when Pool A is configured', () => {
  const config = { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 4 };
  // Team has 1 captain + 3 Pool A + 0 Pool B -> T=4, PA=3, PB=0
  // RS = 10, RB = 4, RA = 1 -> max(4, 10 - 1, 0) = 9
  const counts = { totalSquadSize: 4, poolACount: 3, poolBCount: 0 };
  assert.equal(calculatePoolBReserveQuantity(config, counts), 9);
  assert.equal(calculateReservedPurse(config, counts, 500), 4500);
});

test('evaluateBidEligibility distinguishes Pool A vs Pool B projected squad counts', () => {
  const config = { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 };
  const counts = { totalSquadSize: 6, poolACount: 4, poolBCount: 0 };
  const poolBBasePrice = 500;

  // Team has 4,500 remaining purse (current reserve is 4,000).
  // Bidding 500 on a Pool A player: projected T=7, PA=5, PB=0 -> proj reserve = 4,000, remaining after = 4,000 -> ELIGIBLE
  const poolAOk = evaluateBidEligibility({
    remainingPurse: 4500,
    proposedBid: 500,
    playerPool: 'Pool A',
    config,
    counts,
    poolBBasePrice,
  });
  assert.equal(poolAOk.isEligible, true);
  assert.equal(poolAOk.projectedReservedPurse, 4000);

  // Bidding 1,000 on a Pool A player: remaining after = 3,500 < 4,000 -> INELIGIBLE
  const poolAFail = evaluateBidEligibility({
    remainingPurse: 4500,
    proposedBid: 1000,
    playerPool: 'Pool A',
    config,
    counts,
    poolBBasePrice,
  });
  assert.equal(poolAFail.isEligible, false);
  assert.equal(poolAFail.shortfall, 500);
  assert.ok(poolAFail.reason?.includes('Purse protection'));

  // Bidding 1,000 on a Pool B player: projected T=7, PA=4, PB=1 -> RB=7 -> proj reserve = 3,500, remaining after = 3,500 -> ELIGIBLE!
  const poolBOk = evaluateBidEligibility({
    remainingPurse: 4500,
    proposedBid: 1000,
    playerPool: 'Pool B',
    config,
    counts,
    poolBBasePrice,
  });
  assert.equal(poolBOk.isEligible, true);
  assert.equal(poolBOk.projectedReservedPurse, 3500);
});

test('purse protection with captain only (S=14, A=4, B=8, BP=500, Purse=100000)', () => {
  const config = { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 };
  // Team has only its captain: T=1, PA=0, PB=0
  const counts = computeTeamSquadCounts('t1', [
    { teamId: 't1', isCaptain: true, isRetained: false, pool: 'Pool A' as const },
  ]);
  assert.deepEqual(counts, { totalSquadSize: 1, poolACount: 0, poolBCount: 0 });

  // Bidding on Pool A: projected T=2, PA=1, PB=0 => RS=12, RA=3, RB=8 => reserveQty=max(8, 12-3)=9 => reserve=4,500
  const maxAllowedPoolABid = 100000 - 4500; // 95,500
  const okA = evaluateBidEligibility({
    remainingPurse: 100000,
    proposedBid: maxAllowedPoolABid,
    playerPool: 'Pool A',
    config,
    counts,
    poolBBasePrice: 500,
  });
  assert.equal(okA.isEligible, true);
  assert.equal(okA.projectedReservedPurse, 4500);

  // Excessive bid of 99,000 (like the reported bug) MUST be rejected!
  const excessiveBid = evaluateBidEligibility({
    remainingPurse: 100000,
    proposedBid: 99000,
    playerPool: 'Pool A',
    config,
    counts,
    poolBBasePrice: 500,
  });
  assert.equal(excessiveBid.isEligible, false);
  assert.equal(excessiveBid.projectedReservedPurse, 4500);
  assert.equal(excessiveBid.shortfall, 3500);

  // Bidding on Pool B: projected T=2, PA=0, PB=1 => RS=12, RA=4, RB=7 => reserveQty=max(7, 12-4)=8 => reserve=4,000
  const okB = evaluateBidEligibility({
    remainingPurse: 100000,
    proposedBid: 96000,
    playerPool: 'Pool B',
    config,
    counts,
    poolBBasePrice: 500,
  });
  assert.equal(okB.isEligible, true);
  assert.equal(okB.projectedReservedPurse, 4000);
});

test('purse protection with captain and retained players (retained does not count toward PA/PB)', () => {
  const config = { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 };
  const counts = computeTeamSquadCounts('t1', [
    { teamId: 't1', isCaptain: true, isRetained: false, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: true, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: true, pool: 'Pool B' as const },
  ]);
  // T=3, PA=0, PB=0
  assert.deepEqual(counts, { totalSquadSize: 3, poolACount: 0, poolBCount: 0 });
  // Current reserve: RS=11, RA=4, RB=8 => max(8, 11-4)=8 => 4,000
  assert.equal(calculateReservedPurse(config, counts, 500), 4000);
});

test('API handlers enforce authentication before mutating state', async () => {
  const compRes = await handleUpdateSquadComposition(
    '00000000-0000-0000-0000-000000000001',
    { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 },
    null
  );
  assert.equal(compRes.status, 401);

  const setupCompRes = await handleUpdateSetupSquadComposition(
    { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 },
    null
  );
  assert.equal(setupCompRes.status, 401);

  const undoRes = await handleUndoLastBid('00000000-0000-0000-0000-000000000001', null);
  assert.equal(undoRes.status, 401);

  const bidRes = await handleRecordBid(
    '00000000-0000-0000-0000-000000000001',
    { teamId: '00000000-0000-0000-0000-000000000002', amount: 1000 },
    null
  );
  assert.equal(bidRes.status, 401);
});
