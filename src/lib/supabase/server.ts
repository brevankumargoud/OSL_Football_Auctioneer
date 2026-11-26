import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';

const SUPABASE_URL = (
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  ''
).replace(/\/+$/, '');

const SUPABASE_ANON_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.PUBLISHABLE_KEY ||
  '';

/**
 * Creates a server-side Supabase client using App Router cookies.
 * Used inside React Server Components and Route Handlers.
 */
export function createClient() {
  const cookieStore = cookies();

  return createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      get(name: string) {
        return cookieStore.get(name)?.value;
      },
      set(name: string, value: string, options: CookieOptions) {
        try {
          cookieStore.set({ name, value, ...options });
        } catch {
          // The `set` method was called from a Server Component.
          // This can be ignored if you have middleware refreshing user sessions.
        }
      },
      remove(name: string, options: CookieOptions) {
        try {
          cookieStore.set({ name, value: '', ...options });
        } catch {
          // The `delete` method was called from a Server Component.
        }
      },
    },
  });
}

/**
 * Helper for Next.js Route Handlers to verify authentication and admin role.
 */
export async function verifyAdminRoute(_req?: NextRequest) {
  const supabase = createClient();

  // 1. Check authenticated user via Supabase Auth
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      authorized: false,
      user: null,
      supabase,
      errorResponse: NextResponse.json(
        { error: 'Unauthorized: Valid authentication session required.' },
        { status: 401 }
      ),
    };
  }

  // 2. Authoritative database administrator role verification
  const { data: isAdmin, error: rpcError } = await supabase.rpc('is_auction_admin');

  if (rpcError || !isAdmin) {
    // Fallback: check app_admin_users directly
    const { data: adminRows } = await supabase
      .from('app_admin_users')
      .select('role')
      .eq('user_id', user.id)
      .limit(1);

    const verified = Array.isArray(adminRows) && adminRows.length > 0;
    if (!verified) {
      return {
        authorized: false,
        user,
        supabase,
        errorResponse: NextResponse.json(
          { error: 'Forbidden: Administrator privileges required.' },
          { status: 403 }
        ),
      };
    }
  }

  return {
    authorized: true,
    user,
    supabase,
    errorResponse: null,
  };
}
