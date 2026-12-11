export type SquadPoolType = 'Pool A' | 'Pool B';

export interface SquadCompositionConfig {
  minSquadSize: number;
  minPoolAPlayers: number | null;
  minPoolBPlayers: number;
}

export interface TeamSquadCounts {
  totalSquadSize: number;
  poolACount: number;
  poolBCount: number;
}

export interface BidEligibilityResult {
  isEligible: boolean;
  remainingAfterPurchase: number;
  projectedReservedPurse: number;
  projectedReserveQuantity: number;
  shortfall: number;
  reason: string | null;
}

export interface SquadCompositionValidationResult {
  valid: boolean;
  error: string | null;
}

/**
 * Validates squad composition rules:
 * - minSquadSize must be a positive integer (> 0)
 * - minPoolAPlayers must be null or a non-negative integer
 * - minPoolBPlayers must be a non-negative integer
 * - when minPoolAPlayers is provided, minPoolAPlayers + minPoolBPlayers <= minSquadSize
 */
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

/**
 * Calculates the required Pool B reserve quantity for a team's squad state.
 * Empty minPoolAPlayers disables the Pool A requirement completely.
 */
export function calculatePoolBReserveQuantity(
  config: SquadCompositionConfig,
  counts: TeamSquadCounts
): number {
  const rs = Math.max(0, config.minSquadSize - counts.totalSquadSize);
  const rb = Math.max(0, config.minPoolBPlayers - counts.poolBCount);

  if (config.minPoolAPlayers !== null) {
    const ra = Math.max(0, config.minPoolAPlayers - counts.poolACount);
    return Math.max(rb, rs - ra, 0);
  }

  return rb;
}

/**
 * Calculates the minimum purse amount a team must retain for remaining Pool B requirements.
 */
export function calculateReservedPurse(
  config: SquadCompositionConfig,
  counts: TeamSquadCounts,
  poolBBasePrice: number
): number {
  const qty = calculatePoolBReserveQuantity(config, counts);
  const safeBasePrice = Number.isFinite(poolBBasePrice) && poolBBasePrice > 0 ? poolBBasePrice : 0;
  return qty * safeBasePrice;
}

/**
 * Evaluates whether a team is financially eligible to place a proposed bid on a player
 * from the given pool, using projected squad counts after acquiring the player.
 */
export function evaluateBidEligibility(params: {
  remainingPurse: number;
  proposedBid: number;
  playerPool: SquadPoolType;
  config: SquadCompositionConfig;
  counts: TeamSquadCounts;
  poolBBasePrice: number;
}): BidEligibilityResult {
  const { remainingPurse, proposedBid, playerPool, config, counts, poolBBasePrice } = params;

  const projectedCounts: TeamSquadCounts = {
    totalSquadSize: counts.totalSquadSize + 1,
    poolACount: counts.poolACount + (playerPool === 'Pool A' ? 1 : 0),
    poolBCount: counts.poolBCount + (playerPool === 'Pool B' ? 1 : 0),
  };

  const projectedReserveQuantity = calculatePoolBReserveQuantity(config, projectedCounts);
  const projectedReservedPurse = calculateReservedPurse(config, projectedCounts, poolBBasePrice);
  const remainingAfterPurchase = remainingPurse - proposedBid;

  if (!Number.isFinite(proposedBid) || proposedBid <= 0) {
    return {
      isEligible: false,
      remainingAfterPurchase,
      projectedReservedPurse,
      projectedReserveQuantity,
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
      shortfall,
      reason: `Insufficient purse: ₹${remainingPurse.toLocaleString('en-IN')} available for ₹${proposedBid.toLocaleString('en-IN')} bid.`,
    };
  }

  if (remainingAfterPurchase < projectedReservedPurse) {
    const shortfall = projectedReservedPurse - remainingAfterPurchase;
    return {
      isEligible: false,
      remainingAfterPurchase,
      projectedReservedPurse,
      projectedReserveQuantity,
      shortfall,
      reason: `Purse protection: leaves ₹${remainingAfterPurchase.toLocaleString('en-IN')}, below required ₹${projectedReservedPurse.toLocaleString('en-IN')} reserve (${projectedReserveQuantity} Pool B).`,
    };
  }

  return {
    isEligible: true,
    remainingAfterPurchase,
    projectedReservedPurse,
    projectedReserveQuantity,
    shortfall: 0,
    reason: null,
  };
}

/**
 * Computes current squad counts for a team from session squad members.
 * Captains and retained players contribute to totalSquadSize only, never to poolACount or poolBCount.
 */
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
