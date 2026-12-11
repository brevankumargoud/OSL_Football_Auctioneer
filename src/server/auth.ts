import { serverSupabase, getAuthenticatedServerSupabase } from './db.ts';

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

/**
 * Extracts and independently verifies the Supabase access token from incoming HTTP headers.
 */
export async function verifyUserAuth(
  authHeader?: string | null
): Promise<AuthVerificationResult> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      authenticated: false,
      user: null,
      error: 'Missing or malformed Authorization header. Expected Bearer token format.',
    };
  }

  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return {
      authenticated: false,
      user: null,
      error: 'Empty authentication token provided.',
    };
  }

  try {
    // 1. Authoritative token verification against Supabase Auth service
    const {
      data: { user },
      error: userErr,
    } = await serverSupabase.auth.getUser(token);

    if (userErr || !user) {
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
    if (!isAdmin && user.app_metadata?.role && ['auction_admin', 'super_admin'].includes(user.app_metadata.role)) {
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

    return {
      authenticated: true,
      user: {
        id: user.id,
        email: user.email,
        role: isAdmin ? (user.app_metadata?.role || 'auction_admin') : isCaptain ? 'captain' : user.app_metadata?.role,
        isAdmin,
        isCaptain,
        captainTeamId,
      },
    };
  } catch (err: any) {
    console.error('[ServerAuth] Unexpected error during token verification:', err);
    return {
      authenticated: false,
      user: null,
      error: err.message || 'Authentication verification error.',
    };
  }
}
