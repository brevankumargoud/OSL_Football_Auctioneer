import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { AuthSession, AuthStatus, AuthUser, LoginResult } from '../types/auth';
import { supabase, authService, mapSupabaseSession } from '../lib/supabaseClient';
import { Session, AuthChangeEvent } from '@supabase/supabase-js';

interface AuthContextType {
  status: AuthStatus;
  user: AuthUser | null;
  session: AuthSession | null;
  isAdmin: boolean;
  isLoading: boolean;
  error: string | null;
  isConfigured: boolean;
  signIn: (email: string, password: string) => Promise<LoginResult>;
  signOut: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [session, setSession] = useState<AuthSession | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const isConfigured = authService.isConfigured();
  const requestIdRef = useRef<number>(0);
  const adminCacheRef = useRef<{ userId: string; isAdmin: boolean } | null>(null);

  /**
   * Core handler for applying a Supabase Session to React state.
   * Caches administrator verification by userId to avoid redundant RPC calls on silent token refreshes.
   */
  const applySession = useCallback(
    async (
      supabaseSession: Session | null,
      event?: AuthChangeEvent,
      reqId?: number
    ): Promise<boolean> => {
      const currentReqId = reqId ?? ++requestIdRef.current;

      if (!supabaseSession || !supabaseSession.user) {
        if (currentReqId === requestIdRef.current) {
          adminCacheRef.current = null;
          setSession(null);
          setUser(null);
          setIsAdmin(false);
          setStatus('unauthenticated');
        }
        return false;
      }

      const mapped = mapSupabaseSession(supabaseSession);
      const userId = supabaseSession.user.id;

      if (currentReqId === requestIdRef.current) {
        setSession(mapped);
        setUser(mapped.user);
      }

      // Check if we can reuse cached admin verification (e.g. on silent token refresh)
      if (
        event === 'TOKEN_REFRESHED' &&
        adminCacheRef.current &&
        adminCacheRef.current.userId === userId
      ) {
        const cachedAdmin = adminCacheRef.current.isAdmin;
        if (currentReqId === requestIdRef.current) {
          setIsAdmin(cachedAdmin);
          setStatus(cachedAdmin ? 'authenticated_admin' : 'authenticated_non_admin');
        }
        return cachedAdmin;
      }

      // If user is already cached and this is not a force refresh or user change
      if (adminCacheRef.current && adminCacheRef.current.userId === userId && event !== 'USER_UPDATED') {
        const cachedAdmin = adminCacheRef.current.isAdmin;
        if (currentReqId === requestIdRef.current) {
          setIsAdmin(cachedAdmin);
          setStatus(cachedAdmin ? 'authenticated_admin' : 'authenticated_non_admin');
        }
        return cachedAdmin;
      }

      // Authoritative database check via is_auction_admin() RPC or app_admin_users
      try {
        const adminVerified = await authService.verifyAdminStatus(
          userId,
          supabaseSession.access_token
        );

        if (currentReqId === requestIdRef.current) {
          adminCacheRef.current = { userId, isAdmin: adminVerified };
          setIsAdmin(adminVerified);
          setStatus(adminVerified ? 'authenticated_admin' : 'authenticated_non_admin');
        }
        return adminVerified;
      } catch (err: any) {
        if (currentReqId === requestIdRef.current) {
          setIsAdmin(false);
          setStatus('error');
          setError(err?.message || 'Failed to verify administrative authorization.');
        }
        return false;
      }
    },
    []
  );

  /**
   * Initializes Supabase session restoration and subscribes to auth state changes.
   */
  useEffect(() => {
    let isMounted = true;
    const reqId = ++requestIdRef.current;

    if (!isConfigured) {
      setStatus('unauthenticated');
      return;
    }

    // 1. Initial session restoration from official SDK (including legacy localStorage migration)
    authService
      .getSession()
      .then((initialSession) => {
        if (!isMounted || reqId !== requestIdRef.current) return;
        if (initialSession) {
          applySession(initialSession, 'INITIAL_SESSION' as AuthChangeEvent, reqId);
        } else {
          setStatus('unauthenticated');
        }
      })
      .catch((err) => {
        if (!isMounted || reqId !== requestIdRef.current) return;
        console.warn('Initial session restoration error:', err);
        setStatus('unauthenticated');
      });

    // 2. Subscribe to official Supabase SDK auth events
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, newSession) => {
      if (!isMounted) return;

      if (event === 'SIGNED_OUT') {
        adminCacheRef.current = null;
        setSession(null);
        setUser(null);
        setIsAdmin(false);
        setError(null);
        setStatus('unauthenticated');
        return;
      }

      await applySession(newSession, event);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [isConfigured, applySession]);

  /**
   * Sign in using the official Supabase SDK
   */
  const signIn = async (email: string, password: string): Promise<LoginResult> => {
    const currentReqId = ++requestIdRef.current;
    setStatus('loading');
    setError(null);

    const res = await authService.signInWithPassword(email, password);

    // If an abort or logout intervened, discard response
    if (currentReqId !== requestIdRef.current) {
      return { success: false, error: 'Sign in request superseded.' };
    }

    if (res.error) {
      setStatus('unauthenticated');
      setError(res.error);
      return { success: false, error: res.error };
    }

    if (res.session && res.rawSession) {
      adminCacheRef.current = { userId: res.session.user.id, isAdmin: res.isAdmin };
      setSession(res.session);
      setUser(res.session.user);
      setIsAdmin(res.isAdmin);
      setStatus(res.isAdmin ? 'authenticated_admin' : 'authenticated_non_admin');
      return { success: true, isAdmin: res.isAdmin };
    }

    setStatus('unauthenticated');
    return { success: false, error: 'Authentication returned an invalid response.' };
  };

  /**
   * Sign out and clear active session immediately across state and SDK
   */
  const signOut = async () => {
    ++requestIdRef.current;
    adminCacheRef.current = null;

    // Invalidate state immediately to prevent protected content flashes
    setSession(null);
    setUser(null);
    setIsAdmin(false);
    setError(null);
    setStatus('unauthenticated');

    await authService.signOut();
  };

  /**
   * Force re-verification of the authenticated session and administrative privileges
   */
  const refreshAuth = useCallback(async () => {
    const currentReqId = ++requestIdRef.current;
    setStatus('loading');
    setError(null);
    adminCacheRef.current = null;

    try {
      const activeSession = await authService.getSession();
      if (currentReqId !== requestIdRef.current) return;

      if (!activeSession) {
        setSession(null);
        setUser(null);
        setIsAdmin(false);
        setStatus('unauthenticated');
        return;
      }

      await applySession(activeSession, 'USER_UPDATED', currentReqId);
    } catch (err: any) {
      if (currentReqId === requestIdRef.current) {
        setIsAdmin(false);
        setStatus('error');
        setError(err?.message || 'Failed to refresh authentication session.');
      }
    }
  }, [applySession]);

  return (
    <AuthContext.Provider
      value={{
        status,
        user,
        session,
        isAdmin,
        isLoading: status === 'loading',
        error,
        isConfigured,
        signIn,
        signOut,
        refreshAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
