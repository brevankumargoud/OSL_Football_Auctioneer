import React, { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react';
import { sanitizeUserFacingError } from '../utils/errorMessages';

export type ToastType = 'error' | 'success' | 'warning';

export interface ToastItem {
  id: string;
  type: ToastType;
  message: string;
}

interface ToastContextType {
  toasts: ToastItem[];
  showToast: (message: string, type?: ToastType, durationMs?: number) => void;
  showError: (err: unknown, fallback?: string) => void;
  showSuccess: (message: string) => void;
  showWarning: (message: string) => void;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

const DEFAULT_DURATION_MS: Record<ToastType, number> = {
  error: 5500,
  warning: 4500,
  success: 3500,
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, type: ToastType = 'success', durationMs?: number) => {
      const trimmed = message.trim();
      if (!trimmed) return;

      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      setToasts((prev) => {
        // Avoid displaying identical duplicate toast simultaneously
        const existing = prev.find((t) => t.type === type && t.message === trimmed);
        if (existing) {
          return prev;
        }
        return [...prev.slice(-3), { id, type, message: trimmed }];
      });

      const timeout = durationMs ?? DEFAULT_DURATION_MS[type];
      if (timeout > 0) {
        const timer = setTimeout(() => {
          dismissToast(id);
        }, timeout);
        timersRef.current.set(id, timer);
      }
    },
    [dismissToast]
  );

  const showError = useCallback(
    (err: unknown, fallback = 'An unexpected error occurred. Please try again.') => {
      const msg = sanitizeUserFacingError(err, fallback);
      showToast(msg, 'error');
    },
    [showToast]
  );

  const showSuccess = useCallback(
    (message: string) => {
      showToast(message, 'success');
    },
    [showToast]
  );

  const showWarning = useCallback(
    (message: string) => {
      showToast(message, 'warning');
    },
    [showToast]
  );

  useEffect(() => {
    return () => {
      timersRef.current.forEach((timer) => clearTimeout(timer));
      timersRef.current.clear();
    };
  }, []);

  return (
    <ToastContext.Provider
      value={{ toasts, showToast, showError, showSuccess, showWarning, dismissToast }}
    >
      {children}

      {/* Viewport-pinned toast container (always visible regardless of scroll position) */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          aria-atomic="false"
          className="fixed top-20 right-4 sm:right-6 z-[100] flex flex-col gap-2.5 max-w-md w-[calc(100vw-2rem)] sm:w-auto pointer-events-none"
        >
          {toasts.map((toast) => {
            const styles =
              toast.type === 'error'
                ? 'bg-[#1D1417]/95 border-red-500/60 text-red-100 shadow-[0_8px_30px_rgba(239,68,68,0.22)]'
                : toast.type === 'warning'
                ? 'bg-[#211C13]/95 border-amber-accent/60 text-amber-100 shadow-[0_8px_30px_rgba(245,158,11,0.18)]'
                : 'bg-[#C7F36B] border-[#9ec947] text-[#101418] shadow-[0_8px_30px_rgba(199,243,107,0.28)]';

            const iconName =
              toast.type === 'error'
                ? 'error'
                : toast.type === 'warning'
                ? 'warning'
                : 'check_circle';

            const iconColor =
              toast.type === 'error'
                ? 'text-red-400'
                : toast.type === 'warning'
                ? 'text-amber-accent'
                : 'text-[#101418]';

            return (
              <div
                key={toast.id}
                role={toast.type === 'error' ? 'alert' : 'status'}
                className={`pointer-events-auto backdrop-blur-md border rounded-xl px-4 py-3 font-mono text-xs sm:text-sm font-semibold flex items-start justify-between gap-3 transition-all ${styles}`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className={`material-symbols-outlined text-lg shrink-0 mt-0.5 ${iconColor}`}>
                    {iconName}
                  </span>
                  <span className="leading-snug break-words">{toast.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="Dismiss notification"
                  className={`shrink-0 rounded p-0.5 transition-opacity hover:opacity-75 ${
                    toast.type === 'success' ? 'text-[#101418]' : 'text-current/80'
                  }`}
                >
                  <span className="material-symbols-outlined text-base">close</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </ToastContext.Provider>
  );
};

export const useToast = (): ToastContextType => {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return ctx;
};
