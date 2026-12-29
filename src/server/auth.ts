import { createHash } from 'node:crypto';
import { anonServerSupabase, getAuthenticatedServerSupabase } from './db.ts';
import { recordAuthTiming } from './timing.ts';

export interface AuthenticatedUser {
  id: string;
  email?: string;
  role?: string;
  isAdmin: boolean;
  isCaptain: boolean;
  captainTeamId?: string | null;
}

export interface AuthVerificationResult {
  authenticated: boolean;
  user: AuthenticatedUser | null;
  error?: string;
}

const AUTH_CACHE_TTL_MS = 20_000; // 20 seconds max TTL (PG RPCs remain authoritative)
const AUTH_CACHE_MAX_ENTRIES = 256;

interface CachedAuthEntry {
  result: AuthVerificationResult;
  expiresAt: number;
}

const authVerificationCache = new Map<string, CachedAuthEntry>();

function hashAuthToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Safely reads JWT `exp` claim (without trusting it for auth) strictly to cap cache TTL
 * so cached entries never outlive the token's declared expiration time.
 */
function getJwtExpMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson);
    if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearAuthVerificationCache(): void {
  authVerificationCache.clear();
}

export function computeAuthCacheExpiry(
  nowMs: number,
  tokenExpMs: number | null,
  ttlMs: number = AUTH_CACHE_TTL_MS
): number | null {
  const ttlCap = nowMs + ttlMs;
  if (tokenExpMs !== null) {
    if (tokenExpMs <= nowMs) return null;
    return Math.min(ttlCap, tokenExpMs);
  }
  return ttlCap;
}

function pruneAuthCache(now: number): void {
  if (authVerificationCache.size < AUTH_CACHE_MAX_ENTRIES) return;
  for (const [k, v] of authVerificationCache) {
    if (v.expiresAt <= now) {
      authVerificationCache.delete(k);
    }
  }
  if (authVerificationCache.size >= AUTH_CACHE_MAX_ENTRIES) {
    const oldest = authVerificationCache.keys().next().value;
    if (oldest) authVerificationCache.delete(oldest);
  }
}

/**
 * Extracts and verifies the Supabase access token from incoming HTTP headers.
 * Uses a short-TTL (20s, capped by JWT exp) in-memory cache keyed by SHA-256(token)
 * to eliminate redundant remote auth round-trips during rapid live bidding.
 * All state-changing PostgreSQL RPCs still independently execute is_auction_admin().
 */
export async function verifyUserAuth(
  authHeader?: string | null
): Promise<AuthVerificationResult> {
  const t0 = performance.now();

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    recordAuthTiming(performance.now() - t0, false);
    return {
      authenticated: false,
      user: null,
      error: 'Missing or malformed Authorization header. Expected Bearer token format.',
    };
  }

  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    recordAuthTiming(performance.now() - t0, false);
    return {
      authenticated: false,
      user: null,
      error: 'Empty authentication token provided.',
    };
  }

  const now = Date.now();
  const cacheKey = hashAuthToken(token);
  const cached = authVerificationCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    recordAuthTiming(performance.now() - t0, true);
    return cached.result;
  }

  try {
    // 1. Authoritative token verification against Supabase Auth service
    const {
      data: { user },
      error: userErr,
    } = await anonServerSupabase.auth.getUser(token);

    if (userErr || !user) {
      recordAuthTiming(performance.now() - t0, false);
      return {
        authenticated: false,
        user: null,
        error: userErr?.message || 'Invalid or expired session token.',
      };
    }

    // 2. Verify administrator privileges in PostgreSQL
    const client = getAuthenticatedServerSupabase(token);
    let isAdmin = false;

    // A. Check dedicated stored procedure is_auction_admin()
    const { data: rpcResult, error: rpcError } = await client.rpc('is_auction_admin');
    if (!rpcError && typeof rpcResult === 'boolean') {
      isAdmin = rpcResult;
    } else {
      // B. Fallback: check app_admin_users registry table
      const { data: adminRows, error: tableErr } = await client
        .from('app_admin_users')
        .select('role')
        .eq('user_id', user.id)
        .in('role', ['auction_admin', 'super_admin'])
        .limit(1);

      if (!tableErr && Array.isArray(adminRows) && adminRows.length > 0) {
        isAdmin = true;
      }
    }

    // C. Server-controlled app_metadata fallback
    if (
      !isAdmin &&
      user.app_metadata?.role &&
      ['auction_admin', 'super_admin'].includes(user.app_metadata.role)
    ) {
      isAdmin = true;
    }

    // 3. If not an administrator, verify whether the user is a registered team captain
    let isCaptain = false;
    let captainTeamId: string | null = null;
    if (!isAdmin) {
      const { data: capProfile, error: capErr } = await client.rpc('get_my_captain_profile');
      if (!capErr && capProfile && capProfile.is_captain === true && capProfile.team_id) {
        isCaptain = true;
        captainTeamId = String(capProfile.team_id);
      } else {
        const { data: capRows, error: capTableErr } = await client
          .from('app_captain_users')
          .select('team_id')
          .eq('user_id', user.id)
          .limit(1);

        if (!capTableErr && Array.isArray(capRows) && capRows.length > 0) {
          isCaptain = true;
          captainTeamId = String(capRows[0].team_id);
        }
      }
    }

    const result: AuthVerificationResult = {
      authenticated: true,
      user: {
        id: user.id,
        email: user.email,
        role: isAdmin
          ? user.app_metadata?.role || 'auction_admin'
          : isCaptain
          ? 'captain'
          : user.app_metadata?.role,
        isAdmin,
        isCaptain,
        captainTeamId,
      },
    };

    const expiresAt = computeAuthCacheExpiry(now, getJwtExpMs(token));
    if (expiresAt !== null) {
      pruneAuthCache(now);
      authVerificationCache.set(cacheKey, { result, expiresAt });
    }

    recordAuthTiming(performance.now() - t0, false);
    return result;
  } catch (err: any) {
    recordAuthTiming(performance.now() - t0, false);
    console.error('[ServerAuth] Unexpected error during token verification:', err);
    return {
      authenticated: false,
      user: null,
      error: err.message || 'Authentication verification error.',
    };
  }
}
