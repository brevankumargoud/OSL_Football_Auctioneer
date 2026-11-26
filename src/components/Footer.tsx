import React from 'react';

export const Footer: React.FC = () => {
  return (
    <footer className="w-full bg-surface-subtle border-t border-surface-border py-4 mt-auto">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-on-surface-muted font-mono text-xs">
        <div>ONGOLE SOCCER LEAGUE • OFFICIAL AUCTION CONSOLE</div>
        <div className="text-on-surface-muted/80">Built by Revan Kumar</div>
      </div>
    </footer>
  );
};
