import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';

function getSupabaseUrl(): string {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .trim()
    .replace(/\/+$/, '');

  if (!url || url.includes('your-project')) {
    throw new Error(
      '[ServerDB] Missing required server environment variable: SUPABASE_URL (or VITE_SUPABASE_URL).'
    );
  }

  return url;
}

function getAnonEnvConfig() {
  const url = getSupabaseUrl();
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.PUBLISHABLE_KEY ||
    ''
  ).trim();

  if (!anonKey || anonKey.includes('your-anon-key')) {
    throw new Error(
      '[ServerDB] Missing required server environment variable: SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY).'
    );
  }

  return { url, anonKey };
}

function getServiceRoleEnvConfig() {
  const url = getSupabaseUrl();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!serviceRoleKey || serviceRoleKey.includes('your-server-only-service-role-key')) {
    throw new Error(
      '[ServerDB] Missing required server environment variable: SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  return { url, serviceRoleKey };
}

export function isServiceRoleConfigured(): boolean {
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return Boolean(
    serviceRoleKey && !serviceRoleKey.includes('your-server-only-service-role-key')
  );
}

let cachedAnonSupabase: SupabaseClient | null = null;
let cachedServiceRoleSupabase: SupabaseClient | null = null;

/**
 * Returns the anonymous server-side Supabase client singleton for unauthenticated/public reads
 * and JWT validation. Strictly enforces PostgreSQL RLS and NEVER uses SUPABASE_SERVICE_ROLE_KEY.
 */
export function getAnonServerSupabase(): SupabaseClient {
  if (!cachedAnonSupabase) {
    const { url, anonKey } = getAnonEnvConfig();
    cachedAnonSupabase = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return cachedAnonSupabase;
}

/**
 * Returns the privileged server-side Supabase client singleton initialized strictly with
 * SUPABASE_SERVICE_ROLE_KEY. Reserve exclusively for operations that require bypassing RLS
 * (e.g., Auth Admin API, restricted auth registry checks, and orphaned Storage cleanup).
 */
export function getServiceRoleSupabase(): SupabaseClient {
  if (!cachedServiceRoleSupabase) {
    const { url, serviceRoleKey } = getServiceRoleEnvConfig();
    cachedServiceRoleSupabase = createClient(url, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return cachedServiceRoleSupabase;
}

/**
 * Lazy-initialized anonymous server-side Supabase client proxy for public/RLS-enforced operations.
 */
export const anonServerSupabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop, receiver) {
    const client = getAnonServerSupabase();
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
 * Falls back strictly to the anonymous client when no token is provided.
 */
export function getAuthenticatedServerSupabase(userAccessToken?: string): SupabaseClient {
  if (!userAccessToken) {
    return getAnonServerSupabase();
  }

  const now = Date.now();
  const key = hashToken(userAccessToken);
  const existing = authClientCache.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.client;
  }

  pruneAuthClientCache(now);
  const { url, anonKey } = getAnonEnvConfig();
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

export function resetServerSupabaseClients(): void {
  cachedAnonSupabase = null;
  cachedServiceRoleSupabase = null;
  authClientCache.clear();
}
