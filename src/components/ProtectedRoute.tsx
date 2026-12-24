import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import type { AuthRole } from '../types/auth';

interface ProtectedRouteProps {
  children: React.ReactElement;
  requireAdmin?: boolean;
  allowedRoles?: AuthRole[];
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  requireAdmin = true,
  allowedRoles,
}) => {
  const { status, user, isAdmin, isCaptain, error, signOut, refreshAuth } = useAuth();
  const location = useLocation();
  const permittedRoles: AuthRole[] = allowedRoles ?? (requireAdmin ? ['admin'] : ['admin', 'captain']);

  // Neutral loading state during initialization, token refresh, or auth verification
  if (status === 'loading') {
    return (
      <div className="min-h-screen bg-[#101418] text-[#F4F5F0] flex flex-col items-center justify-center p-6 text-center select-none">
        <div className="relative mb-6">
          <div className="relative w-16 h-16 rounded-full shadow-[0_0_30px_rgba(199,243,107,0.2)] overflow-hidden">
            <img
              src="/fc-rgukt-ongole-logo.png"
              alt="Football Club RGUKT Ongole Logo"
              className="w-full h-full rounded-full object-cover"
            />
          </div>
        </div>
        <div className="flex flex-col items-center gap-1.5">
          <span className="font-headline text-xl tracking-widest text-primary font-bold">
            OSL Auctioneer
          </span>
          <span className="font-mono text-xs text-on-surface-muted uppercase tracking-wider">
            Verifying Account Authorization...
          </span>
        </div>
      </div>
    );
  }

  // Unauthenticated user -> redirect immediately to login, preserving intended destination
  if (status === 'unauthenticated' || !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  // Authenticated captain attempting to access an admin-only route -> redirect to /teams
  if (status === 'authenticated_captain' && isCaptain) {
    if (!permittedRoles.includes('captain')) {
      return <Navigate to="/teams" replace />;
    }
    return children;
  }

  // Authenticated administrator -> allow if admin role is permitted
  if (status === 'authenticated_admin' && isAdmin && permittedRoles.includes('admin')) {
    return children;
  }

  // Transient verification error (network / RPC failure) -> recoverable retry screen, NOT denial
  if (status === 'error') {
    return (
      <div className="min-h-screen bg-[#101418] text-[#F4F5F0] flex flex-col items-center justify-center px-4 py-12">
        <div className="bg-surface-card border border-amber-accent/40 rounded-2xl p-8 max-w-xl w-full shadow-2xl text-center flex flex-col items-center">
          <div className="w-16 h-16 rounded-2xl bg-amber-accent/10 border border-amber-accent/30 flex items-center justify-center text-amber-accent mb-6">
            <span className="material-symbols-outlined text-3xl">cloud_off</span>
          </div>

          <span className="font-headline text-xs uppercase tracking-widest text-amber-accent font-bold px-3 py-1 bg-amber-accent/10 border border-amber-accent/20 rounded-full mb-3">
            Verification Error
          </span>

          <h1 className="font-headline text-3xl font-bold uppercase tracking-wider text-primary mb-2">
            Unable to Verify Authorization
          </h1>

          <p className="font-sans text-sm text-on-surface-muted mb-6 leading-relaxed">
            {error || 'A temporary server or network error prevented verifying your administrator privileges. Your account access has not been revoked.'}
          </p>

          <div className="flex flex-wrap justify-center gap-4">
            <button
              onClick={() => refreshAuth()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] font-headline text-sm uppercase tracking-wider font-bold transition-all"
            >
              <span className="material-symbols-outlined text-base">refresh</span>
              Retry Verification
            </button>
            <button
              onClick={() => signOut()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-surface-dark hover:bg-surface-card-hover border border-surface-border text-primary font-headline text-sm uppercase tracking-wider font-bold transition-all"
            >
              <span className="material-symbols-outlined text-base text-on-surface-muted">logout</span>
              Sign Out & Switch Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Authenticated user lacking required role privileges
  if (!isAdmin || status === 'authenticated_non_admin') {
    return (
      <div className="min-h-screen bg-[#101418] text-[#F4F5F0] flex flex-col items-center justify-center px-4 py-12">
        <div className="bg-surface-card border border-red-500/40 rounded-2xl p-8 max-w-xl w-full shadow-2xl text-center flex flex-col items-center">
          <div className="w-16 h-16 rounded-2xl bg-red-500/10 border border-red-500/30 flex items-center justify-center text-red-400 mb-6">
            <span className="material-symbols-outlined text-3xl">gpp_bad</span>
          </div>

          <span className="font-headline text-xs uppercase tracking-widest text-red-400 font-bold px-3 py-1 bg-red-500/10 border border-red-500/20 rounded-full mb-3">
            Privilege Required
          </span>

          <h1 className="font-headline text-3xl font-bold uppercase tracking-wider text-primary mb-2">
            Administrator Access Denied
          </h1>

          <p className="font-sans text-sm text-on-surface-muted mb-6 leading-relaxed">
            Your Supabase identity (<span className="text-white font-mono">{user.email}</span>) was verified, but does not possess active auction administrator privileges recorded in the <span className="font-mono text-white text-xs bg-surface-dark px-1.5 py-0.5 rounded border border-surface-border">app_admin_users</span> registry.
          </p>

          <div className="w-full bg-surface-dark border border-surface-border rounded-lg p-4 mb-6 text-left">
            <div className="font-mono text-xs text-amber-accent font-semibold mb-1 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-sm">info</span>
              HOW TO ELEVATE THIS ACCOUNT:
            </div>
            <p className="font-mono text-xs text-on-surface-muted leading-relaxed">
              Execute this command in your Supabase SQL Editor:
            </p>
            <pre className="font-mono text-xs text-accent bg-black/60 p-3 rounded mt-2 overflow-x-auto border border-surface-border/50">
              {`INSERT INTO public.app_admin_users (user_id, email, role)\nVALUES ('${user.id}', '${user.email}', 'auction_admin')\nON CONFLICT (user_id) DO NOTHING;`}
            </pre>
          </div>

          <div className="flex gap-4">
            <button
              onClick={() => signOut()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-surface-dark hover:bg-surface-card-hover border border-surface-border text-primary font-headline text-sm uppercase tracking-wider font-bold transition-all"
            >
              <span className="material-symbols-outlined text-base text-on-surface-muted">logout</span>
              Sign Out & Switch Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Authenticated administrator -> render protected layout/screen
  return children;
};
