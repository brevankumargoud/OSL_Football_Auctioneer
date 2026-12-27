import React, { useState, useEffect } from 'react';
import { BidHistoryEntry, PlayerRole } from '../types';
import { Modal } from './Modal';
import { normalizePosition } from '../utils/positionUtils';

export interface DossierPlayerData {
  id: string;
  lotNumber: number;
  name: string;
  role: PlayerRole | string;
  pool: string;
  photoUrl?: string;
  basePrice: number;
  soldPrice?: number;
  winningTeam?: string;
  outcome?: 'sold' | 'unsold';
  isCaptain?: boolean;
  isRetained?: boolean;
  bidHistory?: BidHistoryEntry[];
}

interface PlayerDossierModalProps {
  player: DossierPlayerData | null;
  fallbackTeamName?: string;
  onClose: () => void;
}

export const PlayerDossierModal: React.FC<PlayerDossierModalProps> = ({
  player,
  fallbackTeamName,
  onClose,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [player?.id, player?.photoUrl]);

  const isUnsold = player?.outcome === 'unsold';
  const normRole = player ? normalizePosition(player.role) : 'Midfielder';

  return (
    <Modal
      isOpen={Boolean(player)}
      onClose={onClose}
      maxWidthClass="max-w-3xl"
      ariaLabel="Player Dossier"
    >
      {player && (
        <>
          {/* Modal Header */}
          <div className="flex-shrink-0 flex items-center justify-between px-5 py-3 border-b border-border-slate bg-surface-card">
            <div className="flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full animate-pulse ${
                  isUnsold ? 'bg-amber-accent' : 'bg-accent-lime'
                }`}
              ></span>
              <span className="font-mono text-xs uppercase font-bold text-text-muted tracking-widest">
                PLAYER DOSSIER &amp; AUCTION RECORD
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg bg-surface-dark border border-border-slate flex items-center justify-center text-text-muted hover:text-white hover:border-accent-lime transition-colors"
              aria-label="Close Dossier"
            >
              <span className="material-symbols-outlined text-lg">close</span>
            </button>
          </div>

          {/* Scrollable Body (single unified scrollbar for player details + bid history) */}
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 sm:p-5 space-y-5">
            <div className="bg-surface-dark border border-border-slate rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row items-center sm:items-stretch gap-5 relative overflow-hidden">
              <div className="w-55 h-60 sm:w-60 sm:h-68 rounded-xl bg-surface-card border-2 border-border-slate overflow-hidden shrink-0 shadow-xl relative flex items-center justify-center">
                {player.photoUrl && !imgFailed ? (
                  <img
                    alt={player.name}
                    className="w-full h-full object-cover object-top"
                    src={player.photoUrl}
                    onError={() => setImgFailed(true)}
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center bg-surface-card font-headline text-3xl sm:text-4xl font-bold text-accent-lime">
                    <span className="material-symbols-outlined text-4xl opacity-30 mb-0.5">
                      person
                    </span>
                    <span>
                      {player.name
                        .split(' ')
                        .map((n) => n[0])
                        .join('')
                        .slice(0, 2)
                        .toUpperCase()}
                    </span>
                  </div>
                )}

                {player.isCaptain ? (
                  <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-accent-lime text-background uppercase tracking-wider shadow">
                    CAPTAIN
                  </span>
                ) : player.isRetained ? (
                  <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-500/20 text-blue-400 border border-blue-500/30 uppercase tracking-wider shadow">
                    RETAINED
                  </span>
                ) : (
                  <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-surface-dark/90 border border-border-slate text-accent-lime uppercase tracking-wider shadow">
                    LOT #{player.lotNumber}
                  </span>
                )}
              </div>

              <div className="flex-1 min-w-0 flex flex-col justify-center text-center sm:text-left">
                <div className="flex items-center justify-center sm:justify-start gap-2 flex-wrap">
                  <span className="font-mono text-xs uppercase tracking-wider text-accent-lime font-bold">
                    {player.isCaptain
                      ? 'Franchise Captain'
                      : player.isRetained
                      ? 'Retained Player (Direct Assignment)'
                      : `Auctioned Player • ${player.pool}`}
                  </span>
                  {isUnsold && (
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-accent/15 text-amber-accent border border-amber-accent/30 uppercase">
                      UNSOLD
                    </span>
                  )}
                </div>

                <h2 className="font-headline text-2xl sm:text-3xl font-extrabold uppercase text-text-warm tracking-tight mt-0.5 truncate">
                  {player.name}
                </h2>

                <div className="mt-2 flex flex-wrap gap-2 items-center justify-center sm:justify-start font-mono text-xs">
                  <span className="bg-surface-card px-2.5 py-1 rounded border border-border-slate text-text-warm">
                    Position: <strong className="text-accent-lime">{normRole}</strong>
                  </span>
                  {!isUnsold && (
                    <span className="bg-surface-card px-2.5 py-1 rounded border border-border-slate text-text-warm">
                      Team:{' '}
                      <strong className="text-accent-lime">
                        {player.winningTeam || fallbackTeamName || '—'}
                      </strong>
                    </span>
                  )}
                </div>

                {!player.isCaptain && !player.isRetained ? (
                  <div className="mt-2.5 pt-2.5 border-t border-border-slate/60 flex flex-wrap items-center justify-center sm:justify-start gap-5 font-mono text-xs">
                    <div>
                      <span className="text-text-muted block text-[10px]">BASE PRICE</span>
                      <span className="font-bold text-text-warm text-sm">
                        ₹{player.basePrice.toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-[10px]">
                        {isUnsold ? 'STATUS' : 'FINAL SELLING PRICE'}
                      </span>
                      <span
                        className={`font-bold text-base ${
                          isUnsold ? 'text-amber-accent' : 'text-accent-lime'
                        }`}
                      >
                        {isUnsold
                          ? 'UNSOLD'
                          : `₹${(player.soldPrice ?? 0).toLocaleString('en-IN')}`}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2.5 pt-2.5 border-t border-border-slate/60">
                    <p className="text-xs font-mono text-text-muted">
                      {player.isCaptain
                        ? 'Team captain — never entered the auction pool. Cost: ₹0 against team purse.'
                        : 'Retained squad member — direct retention before pool launch. Cost: ₹0 against team purse.'}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {!player.isCaptain && !player.isRetained && (
              <div className="flex flex-col">
                <div className="flex items-center justify-between pb-2">
                  <h3 className="font-headline text-lg font-bold uppercase tracking-wider text-text-warm flex items-center gap-2">
                    <span className="material-symbols-outlined text-accent-lime text-lg">
                      history
                    </span>
                    Chronological Bid History
                  </h3>
                  <span className="font-mono text-xs text-text-muted">
                    {player.bidHistory?.length || 0} Recorded Bids
                  </span>
                </div>

                <div className="bg-surface-dark border border-border-slate rounded-lg overflow-hidden">
                  {player.bidHistory && player.bidHistory.length > 0 ? (
                    <table className="w-full text-left border-collapse text-sm">
                      <thead className="bg-[#1C2229] border-b border-border-slate">
                        <tr className="font-headline text-xs text-text-muted uppercase tracking-wider">
                          <th className="py-2 px-4 w-14">#</th>
                          <th className="py-2 px-4">Bidding Team</th>
                          <th className="py-2 px-4">Time</th>
                          <th className="py-2 px-4 text-right">Bid Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-slate/40 font-mono text-xs">
                        {player.bidHistory.map((bid, idx) => {
                          const isFinal =
                            !isUnsold && idx === player.bidHistory!.length - 1;
                          return (
                            <tr
                              key={bid.id}
                              className={`transition-colors ${
                                isFinal ? 'bg-accent-lime/10 font-bold' : 'hover:bg-card-slate/50'
                              }`}
                            >
                              <td className="py-2 px-4 text-text-muted">#{idx + 1}</td>
                              <td className="py-2 px-4 text-text-warm font-sans font-semibold">
                                {bid.teamName}
                                {isFinal && (
                                  <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-mono bg-accent-lime text-background uppercase">
                                    Winning Bid
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-4 text-text-muted">{bid.timestamp}</td>
                              <td
                                className={`py-2 px-4 text-right font-bold ${
                                  isFinal ? 'text-accent-lime text-sm' : 'text-text-warm'
                                }`}
                              >
                                ₹{bid.bidAmount.toLocaleString('en-IN')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <div className="p-4 text-center font-mono text-xs text-text-muted">
                      {isUnsold
                        ? `No bids were placed on this lot (Base price: ₹${player.basePrice.toLocaleString(
                            'en-IN'
                          )}).`
                        : `Opening lot concluded at base price (₹${player.basePrice.toLocaleString(
                            'en-IN'
                          )}).`}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex-shrink-0 flex items-center justify-end px-5 py-3 border-t border-border-slate bg-surface-card">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-lg bg-surface-dark border border-border-slate font-mono text-xs uppercase font-bold text-text-warm hover:border-accent-lime hover:text-accent-lime transition-colors"
            >
              Close Dossier
            </button>
          </div>
        </>
      )}
    </Modal>
  );
};
