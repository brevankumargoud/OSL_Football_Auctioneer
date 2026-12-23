import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';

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

const AUTH_CLIENT_TTL_MS = 30_000;
const AUTH_CLIENT_MAX_ENTRIES = 128;

interface CachedAuthClient {
  client: SupabaseClient;
  expiresAt: number;
}

const authClientCache = new Map<string, CachedAuthClient>();

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function pruneAuthClientCache(now: number) {
  if (authClientCache.size < AUTH_CLIENT_MAX_ENTRIES) return;
  for (const [key, entry] of authClientCache) {
    if (entry.expiresAt <= now) {
      authClientCache.delete(key);
    }
  }
  if (authClientCache.size >= AUTH_CLIENT_MAX_ENTRIES) {
    const oldestKey = authClientCache.keys().next().value;
    if (oldestKey) authClientCache.delete(oldestKey);
  }
}

/**
 * Returns a short-TTL cached Supabase client scoped to the caller's exact JWT hash,
 * avoiding repeated createClient() overhead across rapid live auction actions.
 * Token isolation is strict: clients are keyed by SHA-256(token), never by userId.
 */
export function getAuthenticatedServerSupabase(userAccessToken?: string): SupabaseClient {
  if (!userAccessToken) {
    return getServerSupabase();
  }

  const now = Date.now();
  const key = hashToken(userAccessToken);
  const existing = authClientCache.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.client;
  }

  pruneAuthClientCache(now);
  const { url, anonKey } = getRequiredEnvConfig();
  const client = createClient(url, anonKey, {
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

  authClientCache.set(key, {
    client,
    expiresAt: now + AUTH_CLIENT_TTL_MS,
  });

  return client;
}

export function clearAuthenticatedClientCache(): void {
  authClientCache.clear();
}
