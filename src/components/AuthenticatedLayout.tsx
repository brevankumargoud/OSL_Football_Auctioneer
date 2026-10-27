import React from 'react';
import { Outlet } from 'react-router-dom';
import { Header } from './Header';
import { Footer } from './Footer';

/**
 * AuthenticatedLayout
 * Wraps protected application screens with the official OSL navigation header and footer.
 * Only rendered after the user is verified as an authenticated administrator.
 */
export const AuthenticatedLayout: React.FC = () => {
  return (
    <div className="bg-[#101418] text-[#F4F5F0] min-h-screen flex flex-col font-sans selection:bg-[#C7F36B] selection:text-[#101418]">
      <Header />
      <div className="flex-1 flex flex-col">
        <Outlet />
      </div>
      <Footer />
    </div>
  );
};
