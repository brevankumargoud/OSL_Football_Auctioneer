import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuctionProvider } from './context/AuctionContext';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import { AuctionDashboard } from './screens/AuctionDashboard';
import { LiveAuctionRoom } from './screens/LiveAuctionRoom';
import { TeamsSquads } from './screens/TeamsSquads';
import { AuctionHistoryUnsold } from './screens/AuctionHistoryUnsold';
import { AuctionSetup } from './screens/AuctionSetup';

export const App: React.FC = () => {
  return (
    <AuctionProvider>
      <Router>
        <div className="bg-[#101418] text-[#F4F5F0] min-h-screen flex flex-col font-sans selection:bg-[#C7F36B] selection:text-[#101418]">
          <Header />
          <div className="flex-1 flex flex-col">
            <Routes>
              <Route path="/" element={<AuctionDashboard />} />
              <Route path="/live" element={<LiveAuctionRoom />} />
              <Route path="/teams" element={<TeamsSquads />} />
              <Route path="/history" element={<AuctionHistoryUnsold />} />
              <Route path="/setup" element={<AuctionSetup />} />
              {/* Fallback to dashboard */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
          <Footer />
        </div>
      </Router>
    </AuctionProvider>
  );
};

export default App;
