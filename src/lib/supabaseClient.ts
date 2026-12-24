import { createClient, SupabaseClient, Session } from '@supabase/supabase-js';
import { AuthSession, CaptainProfile } from '../types/auth';

export const LEGACY_STORAGE_KEY = 'osl_auth_session';

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');

export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export const isSupabaseConfigured = (): boolean => {
  return (
    Boolean(SUPABASE_URL) &&
    Boolean(SUPABASE_ANON_KEY) &&
    !SUPABASE_URL.includes('your-project') &&
    !SUPABASE_ANON_KEY.includes('your-anon-key')
  );
};

/**
 * Singleton instance of the official Supabase Client configured for Vite SPA.
 * Handles automatic session persistence (in localStorage), silent token refreshes,
 * and standard auth event propagation.
 */
export const supabase: SupabaseClient = createClient(
  SUPABASE_URL || 'https://placeholder.supabase.co',
  SUPABASE_ANON_KEY || 'placeholder-anon-key',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: typeof window !== 'undefined' ? window.localStorage : undefined,
    },
  }
);

/**
 * Helper to map Supabase SDK Session to application's internal AuthSession format
 * for 100% backward compatibility across all existing UI screens.
 */
export function mapSupabaseSession(session: Session): AuthSession {
  return {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt: session.expires_at || Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: session.user.id,
      email: session.user.email || '',
      appMetadata: session.user.app_metadata,
      userMetadata: session.user.user_metadata,
      createdAt: session.user.created_at,
    },
  };
}

export const authService = {
  isConfigured: isSupabaseConfigured,

  /**
   * Safe migration helper for existing sessions stored under legacy key 'osl_auth_session'.
   * If a legacy token exists and SDK does not have an active session, restores it into SDK.
   */
  async migrateLegacySession(): Promise<Session | null> {
    if (typeof window === 'undefined') return null;

    try {
      const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!raw) return null;

      const legacy = JSON.parse(raw);
      if (legacy?.accessToken && legacy?.refreshToken) {
        // Check if token expiration allows restoration
        const isNotExpired = !legacy.expiresAt || Date.now() / 1000 < legacy.expiresAt - 30;
        if (isNotExpired) {
          const { data, error } = await supabase.auth.setSession({
            access_token: legacy.accessToken,
            refresh_token: legacy.refreshToken,
          });

          if (!error && data?.session) {
            // Migration completed: clean up legacy key
            localStorage.removeItem(LEGACY_STORAGE_KEY);
            return data.session;
          }
        }
      }
      // If expired or invalid, remove stale legacy key
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch (err) {
      console.warn('Legacy session migration encountered an error:', err);
    }
    return null;
  },

  /**
   * Retrieves active session from the official Supabase SDK, falling back to legacy migration if needed.
   */
  async getSession(): Promise<Session | null> {
    if (!isSupabaseConfigured()) {
      return null;
    }

    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (error) {
        console.warn('Supabase SDK getSession returned error:', error);
        return null;
      }

      if (session) {
        return session;
      }

      // If SDK has no session, check for legacy session migration
      return await this.migrateLegacySession();
    } catch (err) {
      console.warn('Unexpected error in getSession:', err);
      return null;
    }
  },

  /**
   * Legacy method for synchronous persisted session inspection (backward compatibility)
   */
  getPersistedSession(): AuthSession | null {
    if (typeof window === 'undefined') return null;

    try {
      // Check legacy key first
      const rawLegacy = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (rawLegacy) {
        const legacy = JSON.parse(rawLegacy) as AuthSession;
        if (legacy.expiresAt && Date.now() / 1000 > legacy.expiresAt - 30) {
          localStorage.removeItem(LEGACY_STORAGE_KEY);
          return null;
        }
        return legacy;
      }

      // Check standard Supabase storage items if any
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('sb-') && key.endsWith('-auth-token'))) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.access_token && parsed.user) {
              return mapSupabaseSession(parsed);
            }
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  },

  /**
   * Authoritative administrator privilege verification using Supabase SDK:
   * 1. RPC function is_auction_admin()
   * 2. Direct query on app_admin_users table (allowed by RLS for user_id = auth.uid())
   * 3. Server-controlled app_metadata.role
   */
  async verifyAdminStatus(userId: string, _accessToken?: string): Promise<boolean> {
    if (!isSupabaseConfigured()) return false;

    let rpcError: any = null;
    let tableError: any = null;

    try {
      // 1. Authoritative RPC check: executes is_auction_admin() in PostgreSQL
      const { data: rpcResult, error } = await supabase.rpc('is_auction_admin');
      rpcError = error;

      if (!rpcError && typeof rpcResult === 'boolean') {
        return rpcResult;
      }

      if (rpcError) {
        console.warn('[Auth] is_auction_admin RPC failed, falling back to app_admin_users:', rpcError.message || rpcError);
      }

      // 2. Fallback: Query app_admin_users registry directly
      const { data: adminRows, error: tblErr } = await supabase
        .from('app_admin_users')
        .select('role')
        .eq('user_id', userId)
        .in('role', ['auction_admin', 'super_admin'])
        .limit(1);
      tableError = tblErr;

      if (!tableError && Array.isArray(adminRows) && adminRows.length > 0) {
        return true;
      }

      if (tableError) {
        console.warn('[Auth] app_admin_users fallback query failed:', tableError.message || tableError);
      }

      // 3. Check server-controlled app_metadata (never editable by client)
      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (!userError && user?.app_metadata?.role && ['auction_admin', 'super_admin'].includes(user.app_metadata.role)) {
        return true;
      }

      // If both authoritative DB checks failed (transient RPC/network/token error),
      // do NOT collapse the failure into a definitive denial (`false`).
      if (rpcError && tableError) {
        throw new Error('Unable to verify administrator authorization due to a temporary server or network error.');
      }

      // If RPC failed and app_admin_users returned no rows cleanly, treat as definitive denial.
      if (!tableError) {
        return false;
      }

      throw new Error('Unable to verify administrator authorization due to a temporary server or network error.');
    } catch (err: any) {
      console.error('Failed to verify admin status against database:', err);
      throw err instanceof Error
        ? err
        : new Error('Unable to verify administrator authorization due to a temporary server or network error.');
    }
  },

  /**
   * Authoritative captain profile verification via get_my_captain_profile() RPC
   * (with RLS-protected app_captain_users fallback).
   */
  async verifyCaptainStatus(userId: string): Promise<CaptainProfile | null> {
    if (!isSupabaseConfigured()) return null;

    try {
      const { data: rpcResult, error: rpcError } = await supabase.rpc('get_my_captain_profile');
      if (!rpcError && rpcResult && rpcResult.is_captain === true && rpcResult.team_id) {
        return {
          userId: String(rpcResult.user_id || userId),
          teamId: String(rpcResult.team_id),
          teamName: String(rpcResult.team_name || ''),
          captainName: String(rpcResult.captain_name || ''),
          email: String(rpcResult.email || ''),
        };
      }

      const { data: capRows, error: tableError } = await supabase
        .from('app_captain_users')
        .select('user_id, team_id, email, captain_name, team:teams(name)')
        .eq('user_id', userId)
        .limit(1);

      if (!tableError && Array.isArray(capRows) && capRows.length > 0) {
        const row: any = capRows[0];
        return {
          userId: String(row.user_id),
          teamId: String(row.team_id),
          teamName: String(row.team?.name || ''),
          captainName: String(row.captain_name || ''),
          email: String(row.email || ''),
        };
      }

      return null;
    } catch (err) {
      console.error('Failed to verify captain status against database:', err);
      return null;
    }
  },

  /**
   * Sign in using the official Supabase SDK signInWithPassword method
   */
  async signInWithPassword(
    email: string,
    password: string
  ): Promise<{
    session: AuthSession | null;
    rawSession: Session | null;
    isAdmin: boolean;
    captainProfile: CaptainProfile | null;
    error: string | null;
    verificationError?: string | null;
  }> {
    if (!isSupabaseConfigured()) {
      return {
        session: null,
        rawSession: null,
        isAdmin: false,
        captainProfile: null,
        error:
          'Supabase credentials are not configured. Please define VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your environment (.env file).',
      };
    }

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });

      if (error) {
        return {
          session: null,
          rawSession: null,
          isAdmin: false,
          captainProfile: null,
          error: error.message || 'Authentication failed. Please verify your credentials.',
        };
      }

      if (!data.session || !data.user) {
        return {
          session: null,
          rawSession: null,
          isAdmin: false,
          captainProfile: null,
          error: 'Authentication did not return an active session.',
        };
      }

      const mappedSession = mapSupabaseSession(data.session);

      // Verify authoritative database administrator status first, then captain status
      let isAdmin = false;
      let captainProfile: CaptainProfile | null = null;
      try {
        isAdmin = await this.verifyAdminStatus(data.user.id);
        captainProfile = isAdmin ? null : await this.verifyCaptainStatus(data.user.id);
      } catch (verifyErr: any) {
        return {
          session: mappedSession,
          rawSession: data.session,
          isAdmin: false,
          captainProfile: null,
          error: null,
          verificationError:
            verifyErr?.message ||
            'Unable to verify account authorization due to a temporary server or network error.',
        };
      }

      return {
        session: mappedSession,
        rawSession: data.session,
        isAdmin,
        captainProfile,
        error: null,
        verificationError: null,
      };
    } catch (err: any) {
      return {
        session: null,
        rawSession: null,
        isAdmin: false,
        captainProfile: null,
        error:
          err.message ||
          'Network connection error. Unable to reach Supabase authentication server.',
      };
    }
  },

  /**
   * Terminate current authenticated session using the official Supabase SDK signOut method
   */
  async signOut(): Promise<{ error: string | null }> {
    if (typeof window !== 'undefined') {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    }

    if (!isSupabaseConfigured()) {
      return { error: null };
    }

    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        console.warn('Supabase SDK signOut error:', error);
        return { error: error.message };
      }
      return { error: null };
    } catch (err: any) {
      console.warn('Network error during Supabase logout:', err);
      return { error: err.message };
    }
  },
};
