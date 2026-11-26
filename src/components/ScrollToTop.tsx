import { useEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/**
 * Centralized scroll restoration for React Router.
 * Resets window scroll to top on PUSH/REPLACE navigations (navbar links, buttons, redirects)
 * while allowing browser back/forward (POP) to preserve native history scroll behavior.
 */
export function ScrollToTop() {
  const { pathname, search } = useLocation();
  const navigationType = useNavigationType();

  useEffect(() => {
    if (navigationType !== 'POP') {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [pathname, search, navigationType]);

  return null;
}
