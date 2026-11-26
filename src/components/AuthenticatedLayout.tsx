import React from 'react';
import { useLocation, useOutlet } from 'react-router-dom';
import { AnimatePresence } from 'motion/react';
import { Header } from './Header';
import { Footer } from './Footer';
import { PageTransition } from './PageTransition';

/**
 * AuthenticatedLayout
 * Wraps protected application screens with the official OSL navigation header and footer.
 * Only rendered after the user is verified as an authenticated administrator.
 * Uses AnimatePresence + PageTransition keyed by pathname so outgoing routes exit smoothly
 * before incoming routes enter, without remounting Header, Footer, or context providers.
 */
export const AuthenticatedLayout: React.FC = () => {
  const location = useLocation();
  const currentOutlet = useOutlet();

  return (
    <div className="bg-[#101418] text-[#F4F5F0] min-h-screen flex flex-col font-sans selection:bg-[#C7F36B] selection:text-[#101418]">
      <Header />
      <AnimatePresence mode="wait" initial={false}>
        <PageTransition key={location.pathname} className="flex-1 flex flex-col">
          {currentOutlet}
        </PageTransition>
      </AnimatePresence>
      <Footer />
    </div>
  );
};
