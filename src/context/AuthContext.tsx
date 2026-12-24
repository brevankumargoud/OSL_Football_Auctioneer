import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { AuthSession, AuthStatus, AuthUser, CaptainProfile, LoginResult } from '../types/auth';
import { supabase, authService, mapSupabaseSession } from '../lib/supabaseClient';
import { Session, AuthChangeEvent } from '@supabase/supabase-js';

interface AuthContextType {
  status: AuthStatus;
  user: AuthUser | null;
  session: AuthSession | null;
  isAdmin: boolean;
  isCaptain: boolean;
  captainProfile: CaptainProfile | null;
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
  const [captainProfile, setCaptainProfile] = useState<CaptainProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isConfigured = authService.isConfigured();
  const requestIdRef = useRef<number>(0);
  const roleCacheRef = useRef<{
    userId: string;
    isAdmin: boolean;
    captainProfile: CaptainProfile | null;
  } | null>(null);
  const inFlightVerificationRef = useRef<{
    userId: string;
    promise: Promise<{ isAdmin: boolean; captainProfile: CaptainProfile | null }>;
  } | null>(null);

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
          roleCacheRef.current = null;
          inFlightVerificationRef.current = null;
          setSession(null);
          setUser(null);
          setIsAdmin(false);
          setCaptainProfile(null);
          setError(null);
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

      // Only reuse cached POSITIVE authorization on TOKEN_REFRESHED for the same user.
      // Never cache or replay denials or transient verification errors across refreshes.
      if (
        event === 'TOKEN_REFRESHED' &&
        roleCacheRef.current &&
        roleCacheRef.current.userId === userId &&
        (roleCacheRef.current.isAdmin || roleCacheRef.current.captainProfile !== null)
      ) {
        const cached = roleCacheRef.current;
        if (currentReqId === requestIdRef.current) {
          setIsAdmin(cached.isAdmin);
          setCaptainProfile(cached.captainProfile);
          setError(null);
          setStatus(cached.isAdmin ? 'authenticated_admin' : 'authenticated_captain');
        }
        return true;
      }

      try {
        // Deduplicate concurrent startup verification calls for the same userId
        let verificationPromise: Promise<{ isAdmin: boolean; captainProfile: CaptainProfile | null }>;
        if (
          event !== 'USER_UPDATED' &&
          inFlightVerificationRef.current &&
          inFlightVerificationRef.current.userId === userId
        ) {
          verificationPromise = inFlightVerificationRef.current.promise;
        } else {
          verificationPromise = (async () => {
            const adminVerified = await authService.verifyAdminStatus(
              userId,
              supabaseSession.access_token
            );
            const capProfile = adminVerified
              ? null
              : await authService.verifyCaptainStatus(userId);
            return { isAdmin: adminVerified, captainProfile: capProfile };
          })();
          inFlightVerificationRef.current = { userId, promise: verificationPromise };
        }

        const { isAdmin: adminVerified, captainProfile: capProfile } = await verificationPromise;

        if (inFlightVerificationRef.current?.promise === verificationPromise) {
          inFlightVerificationRef.current = null;
        }

        if (currentReqId === requestIdRef.current) {
          if (adminVerified || capProfile) {
            roleCacheRef.current = {
              userId,
              isAdmin: adminVerified,
              captainProfile: capProfile,
            };
          } else {
            roleCacheRef.current = null;
          }
          setIsAdmin(adminVerified);
          setCaptainProfile(capProfile);
          setError(null);
          setStatus(
            adminVerified
              ? 'authenticated_admin'
              : capProfile
              ? 'authenticated_captain'
              : 'authenticated_non_admin'
          );
        }
        return adminVerified || Boolean(capProfile);
      } catch (err: any) {
        if (inFlightVerificationRef.current?.userId === userId) {
          inFlightVerificationRef.current = null;
        }
        if (currentReqId === requestIdRef.current) {
          // Transient RPC/network failure must NOT be cached as a denial
          roleCacheRef.current = null;
          setIsAdmin(false);
          setCaptainProfile(null);
          setStatus('error');
          setError(
            err?.message ||
              'Unable to verify administrator authorization due to a temporary server or network error.'
          );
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
        roleCacheRef.current = null;
        inFlightVerificationRef.current = null;
        setSession(null);
        setUser(null);
        setIsAdmin(false);
        setCaptainProfile(null);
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
      if (res.verificationError) {
        roleCacheRef.current = null;
        inFlightVerificationRef.current = null;
        setSession(res.session);
        setUser(res.session.user);
        setIsAdmin(false);
        setCaptainProfile(null);
        setError(res.verificationError);
        setStatus('error');
        return { success: false, error: res.verificationError };
      }

      if (res.isAdmin || res.captainProfile) {
        roleCacheRef.current = {
          userId: res.session.user.id,
          isAdmin: res.isAdmin,
          captainProfile: res.captainProfile,
        };
      } else {
        roleCacheRef.current = null;
      }
      setSession(res.session);
      setUser(res.session.user);
      setIsAdmin(res.isAdmin);
      setCaptainProfile(res.captainProfile);
      setStatus(
        res.isAdmin
          ? 'authenticated_admin'
          : res.captainProfile
          ? 'authenticated_captain'
          : 'authenticated_non_admin'
      );
      return {
        success: true,
        isAdmin: res.isAdmin,
        isCaptain: Boolean(res.captainProfile),
        captainProfile: res.captainProfile,
      };
    }

    setStatus('unauthenticated');
    return { success: false, error: 'Authentication returned an invalid response.' };
  };

  /**
   * Sign out and clear active session immediately across state and SDK
   */
  const signOut = async () => {
    ++requestIdRef.current;
    roleCacheRef.current = null;
    inFlightVerificationRef.current = null;

    // Invalidate state immediately to prevent protected content flashes
    setSession(null);
    setUser(null);
    setIsAdmin(false);
    setCaptainProfile(null);
    setError(null);
    setStatus('unauthenticated');

    await authService.signOut();
  };

  /**
   * Force re-verification of the authenticated session and role privileges
   */
  const refreshAuth = useCallback(async () => {
    const currentReqId = ++requestIdRef.current;
    setStatus('loading');
    setError(null);
    roleCacheRef.current = null;
    inFlightVerificationRef.current = null;

    try {
      const activeSession = await authService.getSession();
      if (currentReqId !== requestIdRef.current) return;

      if (!activeSession) {
        setSession(null);
        setUser(null);
        setIsAdmin(false);
        setCaptainProfile(null);
        setStatus('unauthenticated');
        return;
      }

      await applySession(activeSession, 'USER_UPDATED', currentReqId);
    } catch (err: any) {
      if (currentReqId === requestIdRef.current) {
        setIsAdmin(false);
        setCaptainProfile(null);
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
        isCaptain: Boolean(captainProfile) && !isAdmin,
        captainProfile,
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
