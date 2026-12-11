import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export const LoginPage: React.FC = () => {
  const { status, user, isAdmin, isCaptain, isConfigured, signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  // Redirect destination for administrators: original protected route or default to /live
  const from = (location.state as any)?.from?.pathname;
  const adminTargetDestination = from && from !== '/login' ? from : '/live';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);

  // If already authenticated, route immediately based on role
  useEffect(() => {
    if (status === 'authenticated_admin' && user && isAdmin) {
      navigate(adminTargetDestination, { replace: true });
    } else if (status === 'authenticated_captain' && user && isCaptain) {
      navigate('/teams', { replace: true });
    }
  }, [status, user, isAdmin, isCaptain, navigate, adminTargetDestination]);

  const validateForm = (): boolean => {
    const errors: { email?: string; password?: string } = {};

    if (!email.trim()) {
      errors.email = 'Account email is required.';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      errors.email = 'Please provide a valid email address.';
    }

    if (!password) {
      errors.password = 'Password is required.';
    } else if (password.length < 6) {
      errors.password = 'Password must be at least 6 characters.';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!validateForm()) {
      return;
    }

    setIsSubmitting(true);
    const result = await signIn(email, password);
    setIsSubmitting(false);

    if (!result.success) {
      setErrorMessage(result.error || 'Invalid credentials. Please try again.');
      return;
    }

    if (result.isAdmin) {
      navigate(adminTargetDestination, { replace: true });
    } else if (result.isCaptain) {
      navigate('/teams', { replace: true });
    } else {
      setErrorMessage(
        'Identity authenticated, but this account is not authorized as an administrator or team captain.'
      );
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#101418] text-[#F4F5F0] flex flex-col lg:flex-row font-sans selection:bg-[#C7F36B] selection:text-[#101418] overflow-x-hidden lg:h-screen lg:overflow-hidden">
      {/* =========================================================================
          LEFT PANEL: Branded Promotional & Tactical Visual (58% width on desktop)
          ========================================================================= */}
      <section
        aria-label="OSL Overview"
        className="relative lg:w-[58%] w-full bg-[#0D1115] flex flex-col justify-between p-6 sm:p-10 lg:p-14 overflow-hidden border-b lg:border-b-0 lg:border-r border-surface-border/60"
      >
        {/* Background Atmosphere: High-quality football stadium visual with graceful SVG pitch fallback */}
        <div className="absolute inset-0 z-0">
          {/* External football stadium photo */}
          <img
            src="https://images.unsplash.com/photo-1508098682722-e99c43a406b2?auto=format&fit=crop&w=1600&q=80"
            alt="Football Stadium Floodlights"
            className={`w-full h-full object-cover object-center transition-opacity duration-700 ${
              imgLoaded ? 'opacity-35 scale-105' : 'opacity-0'
            }`}
            onLoad={() => setImgLoaded(true)}
            onError={() => setImgLoaded(false)}
          />

          {/* Tactical Pitch Illustration Fallback (visible whether image loads or not) */}
          <div className="absolute inset-0 bg-gradient-to-br from-[#10161C] via-[#0E1318] to-[#121A16] opacity-90" />

          {/* Tactical Field Markings (SVG overlay) */}
          <svg
            className="absolute inset-0 w-full h-full opacity-20 pointer-events-none"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 800 600"
            preserveAspectRatio="none"
          >
            {/* Field boundary */}
            <rect x="40" y="40" width="720" height="520" fill="none" stroke="#C7F36B" strokeWidth="2" strokeDasharray="6 6" />
            {/* Center line */}
            <line x1="400" y1="40" x2="400" y2="560" stroke="#C7F36B" strokeWidth="2" />
            {/* Center circle */}
            <circle cx="400" cy="300" r="80" fill="none" stroke="#C7F36B" strokeWidth="2" />
            <circle cx="400" cy="300" r="3" fill="#C7F36B" />
            {/* Penalty boxes */}
            <rect x="40" y="160" width="120" height="280" fill="none" stroke="#C7F36B" strokeWidth="1.5" />
            <rect x="640" y="160" width="120" height="280" fill="none" stroke="#C7F36B" strokeWidth="1.5" />
            {/* Goal boxes */}
            <rect x="40" y="220" width="40" height="160" fill="none" stroke="#C7F36B" strokeWidth="1" />
            <rect x="720" y="220" width="40" height="160" fill="none" stroke="#C7F36B" strokeWidth="1" />
            {/* Corner arcs */}
            <path d="M 40 60 A 20 20 0 0 0 60 40" fill="none" stroke="#C7F36B" strokeWidth="1.5" />
            <path d="M 760 60 A 20 20 0 0 1 740 40" fill="none" stroke="#C7F36B" strokeWidth="1.5" />
            <path d="M 40 540 A 20 20 0 0 1 60 560" fill="none" stroke="#C7F36B" strokeWidth="1.5" />
            <path d="M 760 540 A 20 20 0 0 0 740 560" fill="none" stroke="#C7F36B" strokeWidth="1.5" />
          </svg>

          {/* Vignette Gradients */}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0D1115] via-transparent to-[#0D1115]/80" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0D1115]/90 via-transparent to-[#0D1115]" />
          <div className="absolute top-1/3 left-1/4 w-96 h-96 bg-[#C7F36B]/10 rounded-full blur-[120px] pointer-events-none" />
        </div>

        {/* Top Branding Section */}
        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-accent flex items-center justify-center text-[#101418] shadow-[0_0_16px_rgba(199,243,107,0.4)]">
              <span className="material-symbols-outlined text-2xl font-black">sports_soccer</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-headline text-xl sm:text-2xl font-extrabold uppercase tracking-wider text-primary">
                  OSL AUCTION ENGINE
                </span>
                <span className="hidden sm:inline-block font-mono text-[10px] uppercase tracking-widest text-[#101418] bg-accent font-bold px-2 py-0.5 rounded">
                  OFFICIAL
                </span>
              </div>
              <p className="font-mono text-xs text-on-surface-muted uppercase tracking-widest">
                ONGOLE SOCCER LEAGUE // COMMAND CONSOLE
              </p>
            </div>
          </div>

          <div className="hidden sm:flex items-center gap-2 px-3 py-1 rounded-full bg-surface-card/60 border border-surface-border text-on-surface-muted font-mono text-xs">
            <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
            <span>2025-26 SEASON</span>
          </div>
        </div>

        {/* Center Hero Messaging */}
        <div className="relative z-10 my-8 lg:my-auto max-w-2xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-accent/10 border border-accent/30 text-accent font-mono text-xs font-semibold mb-4">
            <span className="material-symbols-outlined text-sm">military_tech</span>
            <span>RESTRICTED AUCTIONEER &amp; SUPERVISOR CONSOLE</span>
          </div>

          <h1 className="font-headline text-4xl sm:text-6xl lg:text-7xl font-black uppercase tracking-tight text-primary leading-[0.95] mb-5">
            THE GAME.<br />
            THE STRATEGY.<br />
            <span className="text-accent drop-shadow-[0_0_20px_rgba(199,243,107,0.3)]">
              THE AUCTION.
            </span>
          </h1>

          <p className="font-sans text-base sm:text-lg text-on-surface-muted max-w-xl leading-relaxed mb-8">
            The authoritative digital war room for the Ongole Soccer League.
            Conduct live player draws, manage bids, enforce purse caps, and finalize squads in real time.
          </p>

          {/* 3 OSL Feature Highlight Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            <div className="bg-surface-card/75 backdrop-blur-md border border-surface-border/80 rounded-xl p-3.5 hover:border-accent/40 transition-colors">
              <div className="flex items-center gap-2 text-accent font-headline font-bold text-sm uppercase tracking-wider mb-1">
                <span className="material-symbols-outlined text-base">account_balance_wallet</span>
                <span>Purse Discipline</span>
              </div>
              <p className="font-sans text-xs text-on-surface-muted leading-snug">
                Strict ₹1,00,000 budget cap per franchise with atomic balance validation.
              </p>
            </div>

            <div className="bg-surface-card/75 backdrop-blur-md border border-surface-border/80 rounded-xl p-3.5 hover:border-accent/40 transition-colors">
              <div className="flex items-center gap-2 text-accent font-headline font-bold text-sm uppercase tracking-wider mb-1">
                <span className="material-symbols-outlined text-base">gavel</span>
                <span>Live Bidding</span>
              </div>
              <p className="font-sans text-xs text-on-surface-muted leading-snug">
                Sequenced auction lots across Pool A, Pool B, and FIFO Unsold clearance.
              </p>
            </div>

            <div className="bg-surface-card/75 backdrop-blur-md border border-surface-border/80 rounded-xl p-3.5 hover:border-accent/40 transition-colors">
              <div className="flex items-center gap-2 text-accent font-headline font-bold text-sm uppercase tracking-wider mb-1">
                <span className="material-symbols-outlined text-base">shield</span>
                <span>Squad Integrity</span>
              </div>
              <p className="font-sans text-xs text-on-surface-muted leading-snug">
                Atomic squad assignment and immutable PostgreSQL audit trail.
              </p>
            </div>
          </div>
        </div>

        {/* Bottom Status / Tournament Meta */}
        <div className="relative z-10 pt-4 border-t border-surface-border/40 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs font-mono text-on-surface-muted">
          <div>5 CONFIRMED FRANCHISES • POSTGRESQL TRANSACTION ENGINE</div>
          <div className="text-accent/90">SECURED PLATFORM // SESSION #1</div>
        </div>
      </section>

      {/* =========================================================================
          RIGHT PANEL: Dedicated Login Interface (42% width on desktop)
          ========================================================================= */}
      <section
        aria-label="Administrator Sign In"
        className="relative lg:w-[42%] w-full bg-[#12161B] flex flex-col justify-center px-6 sm:px-12 lg:px-16 py-10 sm:py-14"
      >
        <div className="w-full max-w-md mx-auto">
          {/* Header */}
          <div className="mb-8">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-surface-card border border-surface-border font-mono text-[11px] text-accent font-semibold uppercase tracking-wider mb-3">
              <span className="material-symbols-outlined text-sm">lock</span>
              <span>ADMINISTRATOR GATEWAY</span>
            </div>

            <h2 className="font-headline text-3xl sm:text-4xl font-extrabold uppercase tracking-tight text-primary">
              Welcome Back, Auctioneer
            </h2>
            <p className="font-sans text-sm text-on-surface-muted mt-1.5">
              Sign in with your verified credentials to access the OSL command console.
            </p>
          </div>

          {/* Missing Supabase Configuration Notice */}
          {!isConfigured && (
            <div
              role="alert"
              className="mb-6 bg-amber-500/10 border border-amber-500/40 rounded-xl p-4 text-left"
            >
              <div className="flex items-start gap-3">
                <span className="material-symbols-outlined text-amber-accent shrink-0 mt-0.5">cloud_off</span>
                <div className="flex-1">
                  <h3 className="font-headline text-sm font-bold uppercase tracking-wider text-amber-accent">
                    Supabase Configuration Notice
                  </h3>
                  <p className="font-sans text-xs text-on-surface-muted mt-1 leading-relaxed">
                    Authentication keys are not configured in your environment. Define <code className="text-white">VITE_SUPABASE_URL</code> and <code className="text-white">VITE_SUPABASE_ANON_KEY</code> in <span className="text-accent">.env</span>.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Form-level Error Message */}
          {errorMessage && (
            <div
              role="alert"
              className="mb-6 bg-red-500/10 border border-red-500/40 rounded-xl p-4 flex items-start gap-3 text-red-300 text-xs font-sans leading-relaxed shadow-lg"
            >
              <span className="material-symbols-outlined text-red-400 text-lg shrink-0 mt-0.5">error</span>
              <div className="flex-1">
                <span className="font-headline uppercase tracking-wider font-bold text-red-400 block mb-0.5">
                  Authentication Failed
                </span>
                {errorMessage}
              </div>
            </div>
          )}

          {/* Login Form */}
          <form onSubmit={handleSubmit} className="space-y-5" noValidate>
            {/* Email Field */}
            <div>
              <label
                htmlFor="admin-email"
                className="block font-headline text-xs uppercase tracking-wider text-on-surface font-bold mb-2"
              >
                Administrator Email <span className="text-accent">*</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-on-surface-muted">
                  <span className="material-symbols-outlined text-lg">mail</span>
                </div>
                <input
                  id="admin-email"
                  type="email"
                  autoComplete="email"
                  autoFocus
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) {
                      setFieldErrors((prev) => ({ ...prev, email: undefined }));
                    }
                  }}
                  placeholder="admin@ongolesoccer.com"
                  className={`w-full bg-[#0E1216] border ${
                    fieldErrors.email
                      ? 'border-red-500/70 focus:border-red-500'
                      : 'border-surface-border focus:border-accent'
                  } rounded-lg pl-10 pr-3.5 py-3 font-sans text-sm text-primary placeholder:text-on-surface-muted/40 focus:outline-none focus:ring-1 focus:ring-accent transition-all`}
                  disabled={isSubmitting}
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? 'email-error' : undefined}
                />
              </div>
              {fieldErrors.email && (
                <p id="email-error" className="font-sans text-xs text-red-400 mt-1.5 flex items-center gap-1">
                  <span>•</span> {fieldErrors.email}
                </p>
              )}
            </div>

            {/* Password Field with Show/Hide Toggle */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label
                  htmlFor="admin-password"
                  className="block font-headline text-xs uppercase tracking-wider text-on-surface font-bold"
                >
                  Password <span className="text-accent">*</span>
                </label>
              </div>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-on-surface-muted">
                  <span className="material-symbols-outlined text-lg">lock</span>
                </div>
                <input
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (fieldErrors.password) {
                      setFieldErrors((prev) => ({ ...prev, password: undefined }));
                    }
                  }}
                  placeholder="••••••••••••"
                  className={`w-full bg-[#0E1216] border ${
                    fieldErrors.password
                      ? 'border-red-500/70 focus:border-red-500'
                      : 'border-surface-border focus:border-accent'
                  } rounded-lg pl-10 pr-10 py-3 font-sans text-sm text-primary placeholder:text-on-surface-muted/40 focus:outline-none focus:ring-1 focus:ring-accent transition-all`}
                  disabled={isSubmitting}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={fieldErrors.password ? 'password-error' : undefined}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-on-surface-muted hover:text-primary transition-colors focus:outline-none"
                  tabIndex={0}
                >
                  <span className="material-symbols-outlined text-lg">
                    {showPassword ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
              {fieldErrors.password && (
                <p id="password-error" className="font-sans text-xs text-red-400 mt-1.5 flex items-center gap-1">
                  <span>•</span> {fieldErrors.password}
                </p>
              )}
            </div>

            {/* Primary Sign In Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full mt-2 py-3.5 px-5 rounded-lg bg-accent text-[#101418] hover:bg-accent-hover font-headline font-extrabold text-base uppercase tracking-wider transition-all duration-150 flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(199,243,107,0.3)] hover:shadow-[0_0_26px_rgba(199,243,107,0.45)] disabled:opacity-50 disabled:cursor-not-allowed group"
            >
              {isSubmitting ? (
                <>
                  <span className="material-symbols-outlined text-xl animate-spin">progress_activity</span>
                  <span>Verifying Pitch Credentials...</span>
                </>
              ) : (
                <>
                  <span>Sign In To Auction Console</span>
                  <span className="material-symbols-outlined text-xl group-hover:translate-x-1 transition-transform">
                    arrow_forward
                  </span>
                </>
              )}
            </button>
          </form>

          {/* Security & Access Notice */}
          <div className="mt-8 pt-6 border-t border-surface-border/60">
            <div className="flex items-center gap-3 text-on-surface-muted font-mono text-[11px] leading-relaxed">
              <span className="material-symbols-outlined text-accent text-base shrink-0">verified_user</span>
              <span>
                Administrative accounts are internally provisioned and protected by PostgreSQL Row Level Security.
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
