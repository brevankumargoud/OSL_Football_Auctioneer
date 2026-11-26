import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuctionProvider } from './context/AuctionContext';
import { AuthProvider } from './context/AuthContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthenticatedLayout } from './components/AuthenticatedLayout';
import { ScrollToTop } from './components/ScrollToTop';
import { AuctionDashboard } from './screens/AuctionDashboard';
import { LiveAuctionRoom } from './screens/LiveAuctionRoom';
import { TeamsSquads } from './screens/TeamsSquads';
import { AuctionHistoryUnsold } from './screens/AuctionHistoryUnsold';
import { AuctionSetup } from './screens/AuctionSetup';
import { LoginPage } from './screens/LoginPage';

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <AuctionProvider>
        <Router>
          <ScrollToTop />
          <Routes>
            {/* The ONLY Public Route: Standalone login without application shell */}
            <Route path="/login" element={<LoginPage />} />

            {/* All Protected Routes: Guarded by Administrator check and wrapped in AuthenticatedLayout */}
            <Route
              element={
                <ProtectedRoute requireAdmin={true}>
                  <AuthenticatedLayout />
                </ProtectedRoute>
              }
            >
              <Route path="/" element={<AuctionDashboard />} />
              <Route path="/live" element={<LiveAuctionRoom />} />
              <Route path="/teams" element={<TeamsSquads />} />
              <Route path="/history" element={<AuctionHistoryUnsold />} />
              <Route path="/setup" element={<AuctionSetup />} />
            </Route>

            {/* Fallback to root (which routes to /login when unauthenticated) */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Router>
      </AuctionProvider>
    </AuthProvider>
  );
};

export default App;
