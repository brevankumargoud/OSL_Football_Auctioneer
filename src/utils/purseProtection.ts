export type SquadPoolType = 'Pool A' | 'Pool B';
export type ReserveAuctionStage =
  | 'pool_a'
  | 'pool_a_unsold'
  | 'pool_b'
  | 'pool_b_unsold'
  | 'unsold_final'
  | 'concluded';

export interface SquadCompositionConfig {
  minSquadSize: number;
  minPoolAPlayers: number | null;
  minPoolBPlayers: number;
  /** When true, teams must acquire at most (and exactly) `minPoolAPlayers` auctioned Pool A players. */
  exactPoolAAllocation?: boolean;
}

export interface TeamSquadCounts {
  totalSquadSize: number;
  poolACount: number;
  poolBCount: number;
}

export interface ReserveBreakdown {
  remainingPoolASlots: number;
  remainingPoolBSlots: number;
  reservedPoolASlots: number;
  reservedPoolBSlots: number;
  poolAReserve: number;
  poolBReserve: number;
  totalReserve: number;
  poolAReserveReleased: boolean;
  poolBReserveReleased: boolean;
  poolAAllocationComplete: boolean;
}

export interface BidEligibilityResult {
  isEligible: boolean;
  remainingAfterPurchase: number;
  projectedReservedPurse: number;
  projectedReserveQuantity: number;
  poolAReserve: number;
  poolBReserve: number;
  shortfall: number;
  reason: string | null;
}

export interface SquadCompositionValidationResult {
  valid: boolean;
  error: string | null;
}

export function validateSquadCompositionConfig(
  config: SquadCompositionConfig
): SquadCompositionValidationResult {
  if (!Number.isInteger(config.minSquadSize) || config.minSquadSize <= 0) {
    return {
      valid: false,
      error: 'Minimum Squad Size must be a positive integer greater than zero.',
    };
  }

  if (
    config.minPoolAPlayers !== null &&
    (!Number.isInteger(config.minPoolAPlayers) || config.minPoolAPlayers < 0)
  ) {
    return {
      valid: false,
      error: 'Minimum Players from Pool A must be a non-negative integer or left empty.',
    };
  }

  if (!Number.isInteger(config.minPoolBPlayers) || config.minPoolBPlayers < 0) {
    return {
      valid: false,
      error: 'Minimum Players from Pool B must be a non-negative integer.',
    };
  }

  if (config.exactPoolAAllocation && config.minPoolAPlayers === null) {
    return {
      valid: false,
      error: 'Exact Pool A Allocation requires a configured Pool A player count.',
    };
  }

  if (
    config.minPoolAPlayers !== null &&
    config.minPoolAPlayers + config.minPoolBPlayers > config.minSquadSize
  ) {
    return {
      valid: false,
      error: `Sum of Pool A minimum (${config.minPoolAPlayers}) and Pool B minimum (${config.minPoolBPlayers}) cannot exceed Minimum Squad Size (${config.minSquadSize}).`,
    };
  }

  return { valid: true, error: null };
}

export function checkPoolAAllocationFeasibility(params: {
  exactPoolAAllocation?: boolean;
  requiredPoolAPerTeam: number | null;
  teamCount: number;
  totalPoolAPlayers: number;
}): { feasible: boolean; expectedTotal: number; message: string | null } {
  const { exactPoolAAllocation, requiredPoolAPerTeam, teamCount, totalPoolAPlayers } = params;
  if (!exactPoolAAllocation || requiredPoolAPerTeam === null) {
    return { feasible: true, expectedTotal: 0, message: null };
  }
  if (teamCount <= 0) {
    return {
      feasible: false,
      expectedTotal: 0,
      message: 'Add participating teams to verify Pool A exact allocation feasibility.',
    };
  }
  const expectedTotal = teamCount * requiredPoolAPerTeam;
  if (totalPoolAPlayers !== expectedTotal) {
    return {
      feasible: false,
      expectedTotal,
      message: `Infeasible exact Pool A allocation: ${teamCount} teams × ${requiredPoolAPerTeam} per team requires ${expectedTotal} Pool A players, but ${totalPoolAPlayers} are available.`,
    };
  }
  return { feasible: true, expectedTotal, message: null };
}

export function calculatePoolBReserveQuantity(
  config: SquadCompositionConfig,
  counts: TeamSquadCounts
): number {
  return Math.max(0, config.minPoolBPlayers - counts.poolBCount);
}

/**
 * Single authoritative phase-aware combined Pool A + Pool B reserve calculation.
 *
 * Lifecycle:
 * - `pool_a` / `pool_a_unsold`: Pool A & Pool B reserves are BOTH active.
 *   Only when `activeLotPool === 'Pool A'` is 1 slot excluded from Pool A.
 * - `pool_b` / `pool_b_unsold`: Pool A auction (+ unsold round) is officially
 *   complete, so Pool A reserve is RELEASED (₹0). Pool B reserve stays active
 *   and excludes 1 slot only when `activeLotPool === 'Pool B'`.
 * - `unsold_final` / `concluded`: Both pool auctions are complete -> both ₹0.
 */
export function calculateReserveBreakdown(params: {
  config: SquadCompositionConfig;
  counts: TeamSquadCounts;
  poolABasePrice?: number;
  poolBBasePrice?: number;
  activeLotPool?: SquadPoolType | null;
  sessionStage?: ReserveAuctionStage | null;
}): ReserveBreakdown {
  const {
    config,
    counts,
    poolABasePrice = 0,
    poolBBasePrice = 0,
    activeLotPool = null,
    sessionStage = null,
  } = params;

  const remainingPoolASlots =
    config.minPoolAPlayers !== null
      ? Math.max(0, config.minPoolAPlayers - counts.poolACount)
      : 0;
  const remainingPoolBSlots = Math.max(0, config.minPoolBPlayers - counts.poolBCount);

  let reservedPoolASlots = 0;
  let reservedPoolBSlots = 0;
  let poolAReserveReleased = false;
  let poolBReserveReleased = false;

  if (sessionStage === 'unsold_final' || sessionStage === 'concluded') {
    reservedPoolASlots = 0;
    reservedPoolBSlots = 0;
    poolAReserveReleased = true;
    poolBReserveReleased = true;
  } else if (sessionStage === 'pool_b' || sessionStage === 'pool_b_unsold') {
    // Pool A & its unsold round are complete -> release Pool A reserve completely
    reservedPoolASlots = 0;
    poolAReserveReleased = true;
    reservedPoolBSlots =
      activeLotPool === 'Pool B' ? Math.max(0, remainingPoolBSlots - 1) : remainingPoolBSlots;
  } else {
    // `pool_a`, `pool_a_unsold`, or unspecified (legacy callers)
    reservedPoolASlots =
      activeLotPool === 'Pool A' ? Math.max(0, remainingPoolASlots - 1) : remainingPoolASlots;
    reservedPoolBSlots =
      activeLotPool === 'Pool B' ? Math.max(0, remainingPoolBSlots - 1) : remainingPoolBSlots;
  }

  const safePoolABase = Number.isFinite(poolABasePrice) && poolABasePrice > 0 ? poolABasePrice : 0;
  const safePoolBBase = Number.isFinite(poolBBasePrice) && poolBBasePrice > 0 ? poolBBasePrice : 0;

  const poolAReserve = reservedPoolASlots * safePoolABase;
  const poolBReserve = reservedPoolBSlots * safePoolBBase;
  const totalReserve = poolAReserve + poolBReserve;

  const poolAAllocationComplete = Boolean(
    config.exactPoolAAllocation &&
      config.minPoolAPlayers !== null &&
      counts.poolACount >= config.minPoolAPlayers
  );

  return {
    remainingPoolASlots,
    remainingPoolBSlots,
    reservedPoolASlots,
    reservedPoolBSlots,
    poolAReserve,
    poolBReserve,
    totalReserve,
    poolAReserveReleased,
    poolBReserveReleased,
    poolAAllocationComplete,
  };
}

export function calculateReservedPurse(
  config: SquadCompositionConfig,
  counts: TeamSquadCounts,
  poolBBasePrice: number,
  poolABasePrice: number = 0,
  activeLotPool: SquadPoolType | null = null,
  sessionStage: ReserveAuctionStage | null = null
): number {
  return calculateReserveBreakdown({
    config,
    counts,
    poolABasePrice,
    poolBBasePrice,
    activeLotPool,
    sessionStage,
  }).totalReserve;
}

export function evaluateBidEligibility(params: {
  remainingPurse: number;
  proposedBid: number;
  playerPool: SquadPoolType;
  config: SquadCompositionConfig;
  counts: TeamSquadCounts;
  poolBBasePrice: number;
  poolABasePrice?: number;
  sessionStage?: ReserveAuctionStage | null;
}): BidEligibilityResult {
  const {
    remainingPurse,
    proposedBid,
    playerPool,
    config,
    counts,
    poolBBasePrice,
    poolABasePrice = 0,
    sessionStage = null,
  } = params;

  const breakdown = calculateReserveBreakdown({
    config,
    counts,
    poolABasePrice,
    poolBBasePrice,
    activeLotPool: playerPool,
    sessionStage,
  });

  const projectedReserveQuantity = breakdown.reservedPoolASlots + breakdown.reservedPoolBSlots;
  const projectedReservedPurse = breakdown.totalReserve;
  const remainingAfterPurchase = remainingPurse - proposedBid;

  if (playerPool === 'Pool A' && breakdown.poolAAllocationComplete && config.minPoolAPlayers !== null) {
    return {
      isEligible: false,
      remainingAfterPurchase,
      projectedReservedPurse,
      projectedReserveQuantity,
      poolAReserve: breakdown.poolAReserve,
      poolBReserve: breakdown.poolBReserve,
      shortfall: 0,
      reason: `Pool A allocation complete: ${counts.poolACount}/${config.minPoolAPlayers} players.`,
    };
  }

  if (!Number.isFinite(proposedBid) || proposedBid <= 0) {
    return {
      isEligible: false,
      remainingAfterPurchase,
      projectedReservedPurse,
      projectedReserveQuantity,
      poolAReserve: breakdown.poolAReserve,
      poolBReserve: breakdown.poolBReserve,
      shortfall: 0,
      reason: 'Proposed bid must be a positive amount.',
    };
  }

  if (remainingPurse < proposedBid) {
    const shortfall = proposedBid - remainingPurse;
    return {
      isEligible: false,
      remainingAfterPurchase,
      projectedReservedPurse,
      projectedReserveQuantity,
      poolAReserve: breakdown.poolAReserve,
      poolBReserve: breakdown.poolBReserve,
      shortfall,
      reason: `Insufficient purse: ₹${remainingPurse.toLocaleString('en-IN')} available for ₹${proposedBid.toLocaleString('en-IN')} bid.`,
    };
  }

  if (remainingAfterPurchase < projectedReservedPurse) {
    const shortfall = projectedReservedPurse - remainingAfterPurchase;
    const parts: string[] = [];
    if (breakdown.poolAReserve > 0) {
      parts.push(`Pool A ₹${breakdown.poolAReserve.toLocaleString('en-IN')}`);
    }
    if (breakdown.poolBReserve > 0) {
      parts.push(`Pool B ₹${breakdown.poolBReserve.toLocaleString('en-IN')}`);
    }
    const detail = parts.length > 0 ? ` (${parts.join(' + ')})` : '';
    return {
      isEligible: false,
      remainingAfterPurchase,
      projectedReservedPurse,
      projectedReserveQuantity,
      poolAReserve: breakdown.poolAReserve,
      poolBReserve: breakdown.poolBReserve,
      shortfall,
      reason: `Purse protection: leaves ₹${remainingAfterPurchase.toLocaleString('en-IN')}, below required ₹${projectedReservedPurse.toLocaleString('en-IN')} reserve${detail}.`,
    };
  }

  return {
    isEligible: true,
    remainingAfterPurchase,
    projectedReservedPurse,
    projectedReserveQuantity,
    poolAReserve: breakdown.poolAReserve,
    poolBReserve: breakdown.poolBReserve,
    shortfall: 0,
    reason: null,
  };
}

export function computeTeamSquadCounts(
  teamId: string,
  squadPlayers: Array<{
    teamId?: string;
    isCaptain?: boolean;
    isRetained?: boolean;
    pool: SquadPoolType;
  }>
): TeamSquadCounts {
  let totalSquadSize = 0;
  let poolACount = 0;
  let poolBCount = 0;

  for (const player of squadPlayers) {
    if (player.teamId !== teamId) continue;
    totalSquadSize += 1;
    if (!player.isCaptain && !player.isRetained) {
      if (player.pool === 'Pool A') {
        poolACount += 1;
      } else if (player.pool === 'Pool B') {
        poolBCount += 1;
      }
    }
  }

  return { totalSquadSize, poolACount, poolBCount };
}
