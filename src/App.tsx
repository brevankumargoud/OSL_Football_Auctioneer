import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuctionProvider } from './context/AuctionContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthenticatedLayout } from './components/AuthenticatedLayout';
import { CaptainLayout } from './components/CaptainLayout';
import { ScrollToTop } from './components/ScrollToTop';
import { AuctionDashboard } from './screens/AuctionDashboard';
import { LiveAuctionRoom } from './screens/LiveAuctionRoom';
import { TeamsSquads } from './screens/TeamsSquads';
import { AuctionHistoryUnsold } from './screens/AuctionHistoryUnsold';
import { AuctionSetup } from './screens/AuctionSetup';
import { LoginPage } from './screens/LoginPage';

const RoleAwareTeamsLayout: React.FC = () => {
  const { isCaptain, isAdmin } = useAuth();
  if (isCaptain && !isAdmin) {
    return <CaptainLayout />;
  }
  return <AuthenticatedLayout />;
};

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <ToastProvider>
        <AuctionProvider>
          <Router>
            <ScrollToTop />
            <Routes>
              {/* The ONLY Public Route: Standalone login without application shell */}
              <Route path="/login" element={<LoginPage />} />

              {/* Administrator-only Routes */}
              <Route
                element={
                  <ProtectedRoute allowedRoles={['admin']}>
                    <AuthenticatedLayout />
                  </ProtectedRoute>
                }
              >
                <Route path="/" element={<AuctionDashboard />} />
                <Route path="/live" element={<LiveAuctionRoom />} />
                <Route path="/history" element={<AuctionHistoryUnsold />} />
                <Route path="/setup" element={<AuctionSetup />} />
              </Route>

              {/* Teams & Squads Route: Accessible to both Admins (full shell) and Captains (isolated CaptainLayout) */}
              <Route
                element={
                  <ProtectedRoute allowedRoles={['admin', 'captain']}>
                    <RoleAwareTeamsLayout />
                  </ProtectedRoute>
                }
              >
                <Route path="/teams" element={<TeamsSquads />} />
              </Route>

              {/* Fallback (admins -> /, captains -> /teams via ProtectedRoute, unauthenticated -> /login) */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Router>
        </AuctionProvider>
      </ToastProvider>
    </AuthProvider>
  );
};

export default App;
