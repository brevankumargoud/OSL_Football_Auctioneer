import { AuthSession, AuthUser } from '../types/auth';

const STORAGE_KEY = 'osl_auth_session';

export const SUPABASE_URL = (
  import.meta.env.VITE_SUPABASE_URL ||
  import.meta.env.SUPABASE_URL ||
  ''
).replace(/\/+$/, '');

export const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.PUBLISHABLE_KEY ||
  '';

export const isSupabaseConfigured = (): boolean => {
  return (
    Boolean(SUPABASE_URL) &&
    Boolean(SUPABASE_ANON_KEY) &&
    !SUPABASE_URL.includes('your-project') &&
    !SUPABASE_ANON_KEY.includes('your-anon-key')
  );
};

export const authService = {
  isConfigured: isSupabaseConfigured,

  getPersistedSession(): AuthSession | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw) as AuthSession;
      // Check token expiration (allow 30s buffer)
      if (session.expiresAt && Date.now() / 1000 > session.expiresAt - 30) {
        localStorage.removeItem(STORAGE_KEY);
        return null;
      }
      return session;
    } catch {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
  },

  setPersistedSession(session: AuthSession | null): void {
    try {
      if (session) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Fallback if localStorage quota or disabled
    }
  },

  /**
   * Verify whether the authenticated user possesses administrator privileges
   * in the database via the authoritative is_auction_admin() RPC function or app_admin_users table.
   */
  async verifyAdminStatus(userId: string, accessToken: string): Promise<boolean> {
    if (!isSupabaseConfigured()) return false;

    try {
      // Call authoritative RPC is_auction_admin()
      const rpcResponse = await fetch(`${SUPABASE_URL}/rest/v1/rpc/is_auction_admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({}),
      });

      if (rpcResponse.ok) {
        const result = await rpcResponse.json();
        if (typeof result === 'boolean') {
          return result;
        }
      }

      // Fallback: Query app_admin_users directly (allowed by RLS: user_id = auth.uid())
      const tableResponse = await fetch(
        `${SUPABASE_URL}/rest/v1/app_admin_users?user_id=eq.${encodeURIComponent(
          userId
        )}&select=role`,
        {
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );

      if (tableResponse.ok) {
        const rows = await tableResponse.json();
        return Array.isArray(rows) && rows.length > 0;
      }

      return false;
    } catch (err) {
      console.error('Failed to verify admin status against database:', err);
      return false;
    }
  },

  /**
   * Sign in using Supabase Auth (GoTrue REST API)
   */
  async signInWithPassword(
    email: string,
    password: string
  ): Promise<{
    session: AuthSession | null;
    isAdmin: boolean;
    error: string | null;
  }> {
    if (!isSupabaseConfigured()) {
      return {
        session: null,
        isAdmin: false,
        error:
          'Supabase credentials are not configured. Please define VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your environment (.env file).',
      };
    }

    try {
      const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        const message =
          data.error_description ||
          data.msg ||
          data.message ||
          (response.status === 400
            ? 'Invalid email or password.'
            : 'Authentication failed. Please verify your credentials.');
        return { session: null, isAdmin: false, error: message };
      }

      const authUser: AuthUser = {
        id: data.user.id,
        email: data.user.email,
        appMetadata: data.user.app_metadata,
        userMetadata: data.user.user_metadata,
        createdAt: data.user.created_at,
      };

      const session: AuthSession = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
        user: authUser,
      };

      // Server-side database verification of admin privileges
      const isAdmin = await this.verifyAdminStatus(authUser.id, session.accessToken);

      this.setPersistedSession(session);

      return { session, isAdmin, error: null };
    } catch (err: any) {
      return {
        session: null,
        isAdmin: false,
        error:
          err.message ||
          'Network connection error. Unable to reach Supabase authentication server.',
      };
    }
  },

  /**
   * Terminate current authenticated session
   */
  async signOut(accessToken?: string): Promise<void> {
    if (isSupabaseConfigured() && accessToken) {
      try {
        await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
          method: 'POST',
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${accessToken}`,
          },
        });
      } catch (err) {
        console.warn('Network error during Supabase logout:', err);
      }
    }
    this.setPersistedSession(null);
  },
};
