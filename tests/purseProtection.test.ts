import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSquadCompositionConfig,
  checkPoolAAllocationFeasibility,
  calculatePoolBReserveQuantity,
  calculateReserveBreakdown,
  calculateReservedPurse,
  evaluateBidEligibility,
  computeTeamSquadCounts,
} from '../src/utils/purseProtection.ts';
import {
  handleUpdateSquadComposition,
  handleUpdateSetupSquadComposition,
} from '../src/server/routes/sessionRoutes.ts';
import { handleUndoLastBid, handleRecordBid } from '../src/server/routes/lotRoutes.ts';

test('validateSquadCompositionConfig enforces all squad composition rules including exact Pool A', () => {
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 })
      .valid,
    true
  );
  assert.equal(
    validateSquadCompositionConfig({
      minSquadSize: 14,
      minPoolAPlayers: 4,
      minPoolBPlayers: 8,
      exactPoolAAllocation: true,
    }).valid,
    true
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: null, minPoolBPlayers: 4 })
      .valid,
    true
  );
  assert.equal(
    validateSquadCompositionConfig({
      minSquadSize: 10,
      minPoolAPlayers: null,
      minPoolBPlayers: 4,
      exactPoolAAllocation: true,
    }).valid,
    false
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 0, minPoolAPlayers: null, minPoolBPlayers: 0 })
      .valid,
    false
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: 6, minPoolBPlayers: 5 })
      .valid,
    false
  );
  assert.equal(
    validateSquadCompositionConfig({ minSquadSize: 10, minPoolAPlayers: 6, minPoolBPlayers: 4 })
      .valid,
    true
  );
});

test('Pool B reserve bug fix: 8 required at ₹500 reserves ₹4,000 (NOT ₹4,500)', () => {
  const config = { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8 };
  // Previously with T=1 (captain only), rs=13, ra=4 -> rs-ra=9 -> ₹4,500 bug!
  const captainOnly = computeTeamSquadCounts('t1', [
    { teamId: 't1', isCaptain: true, isRetained: false, pool: 'Pool A' as const },
  ]);
  assert.deepEqual(captainOnly, { totalSquadSize: 1, poolACount: 0, poolBCount: 0 });
  assert.equal(calculatePoolBReserveQuantity(config, captainOnly), 8);
  assert.equal(calculateReservedPurse(config, captainOnly, 500), 4000);

  // Progression: 0->4000, 1->3500, 2->3000, 7->500, 8->0, 9->0 (never negative)
  const expected: Array<[number, number]> = [
    [0, 4000],
    [1, 3500],
    [2, 3000],
    [7, 500],
    [8, 0],
    [9, 0],
  ];
  for (const [allocatedB, expectedReserve] of expected) {
    assert.equal(
      calculateReservedPurse(config, { totalSquadSize: 1 + allocatedB, poolACount: 0, poolBCount: allocatedB }, 500),
      expectedReserve
    );
  }
});

test('Combined Pool A + Pool B reserve examples match specification exactly', () => {
  const config = {
    minSquadSize: 14,
    minPoolAPlayers: 4,
    minPoolBPlayers: 8,
    exactPoolAAllocation: true,
  };

  // Example 5.2: A=0/4 @ ₹1,000, B=0/8 @ ₹500, active = Pool A => (3×1000) + (8×500) = ₹7,000
  const ex52 = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 1, poolACount: 0, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool A',
  });
  assert.equal(ex52.reservedPoolASlots, 3);
  assert.equal(ex52.reservedPoolBSlots, 8);
  assert.equal(ex52.poolAReserve, 3000);
  assert.equal(ex52.poolBReserve, 4000);
  assert.equal(ex52.totalReserve, 7000);

  // Example 5.3: A=0/4 @ ₹1,000, B=0/8 @ ₹500, active = Pool B => (4×1000) + (7×500) = ₹7,500
  const ex53 = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 1, poolACount: 0, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool B',
  });
  assert.equal(ex53.reservedPoolASlots, 4);
  assert.equal(ex53.reservedPoolBSlots, 7);
  assert.equal(ex53.poolAReserve, 4000);
  assert.equal(ex53.poolBReserve, 3500);
  assert.equal(ex53.totalReserve, 7500);

  // Example 5.4: A=2/4 @ ₹1,000, B=3/8 @ ₹500, active = Pool A => (1×1000) + (5×500) = ₹3,500
  const ex54 = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 6, poolACount: 2, poolBCount: 3 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool A',
  });
  assert.equal(ex54.reservedPoolASlots, 1);
  assert.equal(ex54.reservedPoolBSlots, 5);
  assert.equal(ex54.poolAReserve, 1000);
  assert.equal(ex54.poolBReserve, 2500);
  assert.equal(ex54.totalReserve, 3500);

  // No active lot: full outstanding reserve = (4×1000) + (8×500) = ₹8,000
  const noLot = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 1, poolACount: 0, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: null,
  });
  assert.equal(noLot.totalReserve, 8000);
});

test('Exact Pool A allocation progression & enforcement at 4/4', () => {
  const config = {
    minSquadSize: 14,
    minPoolAPlayers: 4,
    minPoolBPlayers: 8,
    exactPoolAAllocation: true,
  };

  // Progression while bidding on Pool A (base price ₹1,000)
  const expectedA: Array<[number, number]> = [
    [0, 3000],
    [1, 2000],
    [2, 1000],
    [3, 0],
  ];
  for (const [allocatedA, expectedPoolAReserve] of expectedA) {
    const b = calculateReserveBreakdown({
      config,
      counts: { totalSquadSize: 1 + allocatedA, poolACount: allocatedA, poolBCount: 0 },
      poolABasePrice: 1000,
      poolBBasePrice: 500,
      activeLotPool: 'Pool A',
    });
    assert.equal(b.poolAReserve, expectedPoolAReserve);
    assert.equal(b.poolAAllocationComplete, false);
  }

  // At 4/4 allocated Pool A, bidding on another Pool A player MUST be blocked
  const blocked = evaluateBidEligibility({
    remainingPurse: 50000,
    proposedBid: 1000,
    playerPool: 'Pool A',
    config,
    counts: { totalSquadSize: 5, poolACount: 4, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
  });
  assert.equal(blocked.isEligible, false);
  assert.equal(blocked.reason, 'Pool A allocation complete: 4/4 players.');

  // Bidding on Pool B at 4/4 Pool A is still permitted
  const poolBOk = evaluateBidEligibility({
    remainingPurse: 50000,
    proposedBid: 500,
    playerPool: 'Pool B',
    config,
    counts: { totalSquadSize: 5, poolACount: 4, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
  });
  assert.equal(poolBOk.isEligible, true);
  assert.equal(poolBOk.poolAReserve, 0);
  assert.equal(poolBOk.poolBReserve, 3500);
});

test('Bid affordability boundary check with combined reserve', () => {
  const config = {
    minSquadSize: 14,
    minPoolAPlayers: 4,
    minPoolBPlayers: 8,
    exactPoolAAllocation: true,
  };
  const counts = { totalSquadSize: 1, poolACount: 0, poolBCount: 0 };

  // Active Pool A: required reserve = 3×1000 + 8×500 = ₹7,000
  // With ₹10,000 purse, max valid bid = ₹3,000
  const ok = evaluateBidEligibility({
    remainingPurse: 10000,
    proposedBid: 3000,
    playerPool: 'Pool A',
    config,
    counts,
    poolABasePrice: 1000,
    poolBBasePrice: 500,
  });
  assert.equal(ok.isEligible, true);
  assert.equal(ok.projectedReservedPurse, 7000);

  const fail = evaluateBidEligibility({
    remainingPurse: 10000,
    proposedBid: 3500,
    playerPool: 'Pool A',
    config,
    counts,
    poolABasePrice: 1000,
    poolBBasePrice: 500,
  });
  assert.equal(fail.isEligible, false);
  assert.equal(fail.shortfall, 500);
  assert.ok(fail.reason?.includes('Pool A'));
  assert.ok(fail.reason?.includes('Pool B'));
});

test('checkPoolAAllocationFeasibility validates 20 Pool A / 5 teams = 4 and flags mismatch', () => {
  const ok = checkPoolAAllocationFeasibility({
    exactPoolAAllocation: true,
    requiredPoolAPerTeam: 4,
    teamCount: 5,
    totalPoolAPlayers: 20,
  });
  assert.equal(ok.feasible, true);
  assert.equal(ok.expectedTotal, 20);

  // Removing a team leaves 20 Pool A players across 4 teams -> infeasible
  const bad = checkPoolAAllocationFeasibility({
    exactPoolAAllocation: true,
    requiredPoolAPerTeam: 4,
    teamCount: 4,
    totalPoolAPlayers: 20,
  });
  assert.equal(bad.feasible, false);
  assert.equal(bad.expectedTotal, 16);
  assert.ok(bad.message?.includes('Infeasible'));
});

test('Captains and retained players do not count toward auctioned Pool A or Pool B slots', () => {
  const config = {
    minSquadSize: 14,
    minPoolAPlayers: 4,
    minPoolBPlayers: 8,
    exactPoolAAllocation: true,
  };
  const counts = computeTeamSquadCounts('t1', [
    { teamId: 't1', isCaptain: true, isRetained: false, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: true, pool: 'Pool A' as const },
    { teamId: 't1', isCaptain: false, isRetained: true, pool: 'Pool B' as const },
  ]);
  assert.deepEqual(counts, { totalSquadSize: 3, poolACount: 0, poolBCount: 0 });
  assert.equal(calculateReservedPurse(config, counts, 500), 4000);
});

test('Phase-aware reserve lifecycle: Pool A -> Pool A Unsold -> Pool B -> Pool B Unsold -> Concluded', () => {
  const config = {
    minSquadSize: 14,
    minPoolAPlayers: 4,
    minPoolBPlayers: 8,
    exactPoolAAllocation: true,
  };

  // Scenario A: pool_a, 0/4 A, 0/8 B, active Pool A => A=3000, B=4000, Total=7000
  const sA = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 1, poolACount: 0, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool A',
    sessionStage: 'pool_a',
  });
  assert.equal(sA.poolAReserve, 3000);
  assert.equal(sA.poolBReserve, 4000);
  assert.equal(sA.totalReserve, 7000);
  assert.equal(sA.poolAReserveReleased, false);

  // Exact max bid with ₹1,00,000 purse: ₹93,000 accepted, ₹93,001 rejected
  assert.equal(
    evaluateBidEligibility({
      remainingPurse: 100000,
      proposedBid: 93000,
      playerPool: 'Pool A',
      config,
      counts: { totalSquadSize: 1, poolACount: 0, poolBCount: 0 },
      poolABasePrice: 1000,
      poolBBasePrice: 500,
      sessionStage: 'pool_a',
    }).isEligible,
    true
  );
  assert.equal(
    evaluateBidEligibility({
      remainingPurse: 100000,
      proposedBid: 93001,
      playerPool: 'Pool A',
      config,
      counts: { totalSquadSize: 1, poolACount: 0, poolBCount: 0 },
      poolABasePrice: 1000,
      poolBBasePrice: 500,
      sessionStage: 'pool_a',
    }).isEligible,
    false
  );

  // Pool A Unsold round: Pool A reserve MUST remain active (NOT prematurely released)
  const sAUnsold = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 3, poolACount: 2, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool A',
    sessionStage: 'pool_a_unsold',
  });
  assert.equal(sAUnsold.poolAReserve, 1000);
  assert.equal(sAUnsold.poolBReserve, 4000);
  assert.equal(sAUnsold.totalReserve, 5000);
  assert.equal(sAUnsold.poolAReserveReleased, false);

  // Pool B active (after Pool A + unsold round complete): Pool A reserve RELEASED (₹0) even with only 2/4 Pool A
  const sB0 = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 3, poolACount: 2, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool B',
    sessionStage: 'pool_b',
  });
  assert.equal(sB0.poolAReserve, 0);
  assert.equal(sB0.poolAReserveReleased, true);
  assert.equal(sB0.poolBReserve, 3500);
  assert.equal(sB0.totalReserve, 3500);

  // Pool B with 2/8 allocated => (8-2-1)*500 = 2500
  const sB2 = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 5, poolACount: 2, poolBCount: 2 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool B',
    sessionStage: 'pool_b',
  });
  assert.equal(sB2.poolAReserve, 0);
  assert.equal(sB2.poolBReserve, 2500);

  // Pool B Unsold round with 7/8 allocated => (8-7-1)*500 = 0
  const sBUnsold7 = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 10, poolACount: 2, poolBCount: 7 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: 'Pool B',
    sessionStage: 'pool_b_unsold',
  });
  assert.equal(sBUnsold7.poolAReserve, 0);
  assert.equal(sBUnsold7.poolBReserve, 0);
  assert.equal(sBUnsold7.poolBReserveReleased, false);

  // Pool B Unsold round with 0/8 allocated and NO active lot => full 4000 stays locked
  const sBUnsoldNoLot = calculateReserveBreakdown({
    config,
    counts: { totalSquadSize: 3, poolACount: 2, poolBCount: 0 },
    poolABasePrice: 1000,
    poolBBasePrice: 500,
    activeLotPool: null,
    sessionStage: 'pool_b_unsold',
  });
  assert.equal(sBUnsoldNoLot.poolAReserve, 0);
  assert.equal(sBUnsoldNoLot.poolBReserve, 4000);

  // Concluded / unsold_final: BOTH reserves released to ₹0
  for (const doneStage of ['unsold_final', 'concluded'] as const) {
    const sDone = calculateReserveBreakdown({
      config,
      counts: { totalSquadSize: 3, poolACount: 2, poolBCount: 0 },
      poolABasePrice: 1000,
      poolBBasePrice: 500,
      activeLotPool: null,
      sessionStage: doneStage,
    });
    assert.equal(sDone.poolAReserve, 0);
    assert.equal(sDone.poolBReserve, 0);
    assert.equal(sDone.totalReserve, 0);
    assert.equal(sDone.poolAReserveReleased, true);
    assert.equal(sDone.poolBReserveReleased, true);
  }
});

test('API handlers enforce authentication before mutating state', async () => {
  const compRes = await handleUpdateSquadComposition(
    '00000000-0000-0000-0000-000000000001',
    { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8, exactPoolAAllocation: true },
    null
  );
  assert.equal(compRes.status, 401);

  const setupCompRes = await handleUpdateSetupSquadComposition(
    { minSquadSize: 14, minPoolAPlayers: 4, minPoolBPlayers: 8, exactPoolAAllocation: true },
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
