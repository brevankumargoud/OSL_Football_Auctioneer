import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { AuthSession, AuthStatus, AuthUser, LoginResult } from '../types/auth';
import { authService } from '../lib/supabaseClient';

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

  const refreshAuth = useCallback(async () => {
    const currentRequestId = ++requestIdRef.current;
    setStatus('loading');
    setError(null);

    const persisted = authService.getPersistedSession();
    if (!persisted || !persisted.user) {
      if (currentRequestId === requestIdRef.current) {
        setSession(null);
        setUser(null);
        setIsAdmin(false);
        setStatus('unauthenticated');
      }
      return;
    }

    // Set immediate session for identity
    setSession(persisted);
    setUser(persisted.user);

    try {
      // Authoritative database check via is_auction_admin() RPC or app_admin_users
      const adminVerified = await authService.verifyAdminStatus(
        persisted.user.id,
        persisted.accessToken
      );

      // Verify no subsequent request superseded this check
      if (currentRequestId === requestIdRef.current) {
        if (adminVerified) {
          setIsAdmin(true);
          setStatus('authenticated_admin');
        } else {
          setIsAdmin(false);
          setStatus('authenticated_non_admin');
        }
      }
    } catch (err: any) {
      if (currentRequestId === requestIdRef.current) {
        setIsAdmin(false);
        setStatus('error');
        setError(err?.message || 'Failed to verify administrative authorization.');
      }
    }
  }, []);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  const signIn = async (email: string, password: string): Promise<LoginResult> => {
    const currentRequestId = ++requestIdRef.current;
    setStatus('loading');
    setError(null);

    const res = await authService.signInWithPassword(email, password);

    // If an abort or logout intervened, ignore response
    if (currentRequestId !== requestIdRef.current) {
      return { success: false, error: 'Sign in request superseded.' };
    }

    if (res.error) {
      setStatus('unauthenticated');
      setError(res.error);
      return { success: false, error: res.error };
    }

    if (res.session) {
      setSession(res.session);
      setUser(res.session.user);
      setIsAdmin(res.isAdmin);
      setStatus(res.isAdmin ? 'authenticated_admin' : 'authenticated_non_admin');
      return { success: true, isAdmin: res.isAdmin };
    }

    setStatus('unauthenticated');
    return { success: false, error: 'Authentication returned an invalid response.' };
  };

  const signOut = async () => {
    // Invalidate immediately to prevent content flashes or race conditions
    ++requestIdRef.current;
    const token = session?.accessToken;

    setSession(null);
    setUser(null);
    setIsAdmin(false);
    setError(null);
    setStatus('unauthenticated');

    await authService.signOut(token);
  };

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
