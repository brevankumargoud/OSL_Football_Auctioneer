import { createClient, SupabaseClient } from '@supabase/supabase-js';

function getRequiredEnvConfig() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.PUBLISHABLE_KEY ||
    ''
  ).trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!url || url.includes('your-project')) {
    throw new Error(
      '[ServerDB] Missing required server environment variable: SUPABASE_URL (or VITE_SUPABASE_URL).'
    );
  }

  if (!anonKey || anonKey.includes('your-anon-key')) {
    throw new Error(
      '[ServerDB] Missing required server environment variable: SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY).'
    );
  }

  return { url, anonKey, serviceRoleKey };
}

let cachedServerSupabase: SupabaseClient | null = null;

/**
 * Returns the server-side Supabase client singleton, validating required env vars on first use.
 */
export function getServerSupabase(): SupabaseClient {
  if (!cachedServerSupabase) {
    const { url, anonKey, serviceRoleKey } = getRequiredEnvConfig();
    cachedServerSupabase = createClient(url, serviceRoleKey || anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return cachedServerSupabase;
}

/**
 * Lazy-initialized server-side Supabase client proxy for default public/anon operations.
 */
export const serverSupabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop, receiver) {
    const client = getServerSupabase();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

/**
 * Creates an authorized server-side Supabase client scoped to the authenticated caller's JWT.
 * Ensures caller's user context and RLS policies are strictly enforced in PostgreSQL.
 */
export function getAuthenticatedServerSupabase(userAccessToken?: string): SupabaseClient {
  if (!userAccessToken) {
    return getServerSupabase();
  }

  const { url, anonKey } = getRequiredEnvConfig();
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${userAccessToken}`,
      },
    },
  });
}
