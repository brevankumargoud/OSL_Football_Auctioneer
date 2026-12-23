import React, { useState, useEffect } from 'react';
import { useAuction } from '../context/AuctionContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Player, PlayerRole } from '../types';
import { normalizePosition, getPositionBadgeClass } from '../utils/positionUtils';
import { uploadPlayerPhoto, deletePlayerPhoto } from '../lib/storageService';
import { Modal } from '../components/Modal';
import { PlayerPhotoField } from '../components/PlayerPhotoField';
import { PlayerDossierModal } from '../components/PlayerDossierModal';
import { TeamLogo } from '../components/TeamLogo';
import { getResponsiveTeamGridClass } from '../utils/teamCardLayout';

const CaptainAvatar: React.FC<{
  photoUrl?: string;
  name: string;
  sizeClass?: string;
}> = ({ photoUrl, name, sizeClass = 'w-9 h-9' }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [photoUrl]);

  const initials = name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt={name}
        onError={() => setFailed(true)}
        className={`${sizeClass} rounded-full object-cover object-top border border-accent-lime/50 bg-background shrink-0`}
      />
    );
  }

  return (
    <div
      className={`${sizeClass} rounded-full bg-background border border-accent-lime/40 flex items-center justify-center font-headline text-xs font-bold text-accent-lime shrink-0`}
    >
      {initials}
    </div>
  );
};

export const TeamsSquads: React.FC = () => {
  const { isAdmin, isCaptain, captainProfile } = useAuth();
  const { showSuccess, showError } = useToast();
  const {
    state,
    allSquadMembersForTeam,
    isLoading,
    error,
    refreshData,
    activeSession,
    addRetainedPlayer,
    removeRetainedPlayer,
  } = useAuction();
  const [selectedTeamId, setSelectedTeamId] = useState<string>('');
  const [inspectedPlayer, setInspectedPlayer] = useState<Player | null>(null);
  const [removingRetained, setRemovingRetained] = useState<Player | null>(null);
  const [isRemovingRetained, setIsRemovingRetained] = useState<boolean>(false);

  // Retained player modal state (admin-only)
  const [showRetainedModal, setShowRetainedModal] = useState<boolean>(false);
  const [retainedName, setRetainedName] = useState<string>('');
  const [retainedRole, setRetainedRole] = useState<PlayerRole>('Forward');
  const [retainedPhotoFile, setRetainedPhotoFile] = useState<File | null>(null);
  const [retainedPhotoPreview, setRetainedPhotoPreview] = useState<string | null>(null);
  const [isSavingRetained, setIsSavingRetained] = useState<boolean>(false);
  const [retainedError, setRetainedError] = useState<string | null>(null);

  const handleOpenRetainedModal = () => {
    setRetainedName('');
    setRetainedRole('Forward');
    setRetainedPhotoFile(null);
    setRetainedPhotoPreview(null);
    setRetainedError(null);
    setShowRetainedModal(true);
  };

  const handleSaveRetainedPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeam || !retainedName.trim()) return;

    setIsSavingRetained(true);
    setRetainedError(null);
    let uploadedPath: string | null = null;
    const generatedId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : undefined;

    try {
      if (retainedPhotoFile) {
        const targetUuid =
          generatedId ||
          '00000000-0000-4000-8000-' +
            Date.now().toString(16).padStart(12, '0').slice(-12);
        uploadedPath = await uploadPlayerPhoto(targetUuid, retainedPhotoFile);
      }

      await addRetainedPlayer(selectedTeam.id, {
        name: retainedName.trim(),
        role: retainedRole,
        photoPath: uploadedPath,
        playerId: generatedId || null,
      });

      setShowRetainedModal(false);
      showSuccess(`Retained player "${retainedName.trim()}" added to ${selectedTeam.name}!`);
    } catch (err: any) {
      if (uploadedPath) {
        await deletePlayerPhoto(uploadedPath);
      }
      setRetainedError(err.message || 'Failed to add retained player.');
    } finally {
      setIsSavingRetained(false);
    }
  };

  const handleConfirmRemoveRetained = async () => {
    if (!selectedTeam || !removingRetained || isRemovingRetained) return;
    setIsRemovingRetained(true);
    setRetainedError(null);
    try {
      await removeRetainedPlayer(selectedTeam.id, removingRetained.id);
      showSuccess(`Removed "${removingRetained.name}" from ${selectedTeam.name}.`);
      setRemovingRetained(null);
    } catch (err: any) {
      showError(err, 'Failed to remove retained player.');
      setRemovingRetained(null);
    } finally {
      setIsRemovingRetained(false);
    }
  };

  // Automatically select the captain's team (for captains) or first team once teams load
  useEffect(() => {
    if (state.teams.length > 0) {
      if (!selectedTeamId || !state.teams.some((t) => t.id === selectedTeamId)) {
        const preferredTeam =
          isCaptain && captainProfile?.teamId
            ? state.teams.find((t) => t.id === captainProfile.teamId)
            : null;
        setSelectedTeamId(preferredTeam?.id || state.teams[0].id);
      }
    }
  }, [state.teams, selectedTeamId, isCaptain, captainProfile?.teamId]);

  const selectedTeam =
    state.teams.find((t) => t.id === selectedTeamId) || state.teams[0];
  const squadMembers = selectedTeam
    ? allSquadMembersForTeam(selectedTeam.id)
    : [];

  // Close dossier on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectedPlayer(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 1. Loading State
  if (isLoading && state.teams.length === 0) {
    return (
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            Connecting to Supabase PostgreSQL &amp; retrieving authoritative franchise rosters...
          </p>
        </div>
        <div className="bg-card-slate rounded-xl border border-border-slate p-12 text-center flex flex-col items-center justify-center space-y-4 shadow-xl">
          <div className="w-12 h-12 border-4 border-accent-lime/30 border-t-accent-lime rounded-full animate-spin"></div>
          <div className="font-mono text-sm text-text-warm uppercase tracking-wider">
            Loading team purse balances &amp; squad rosters from Supabase...
          </div>
        </div>
      </main>
    );
  }

  // 2. Error State
  if (error && state.teams.length === 0) {
    return (
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            Database Connection Error
          </p>
        </div>
        <div className="bg-red-500/10 border-2 border-red-500/40 rounded-xl p-8 text-center flex flex-col items-center justify-center space-y-4 shadow-xl">
          <span className="material-symbols-outlined text-4xl text-red-400">error</span>
          <h2 className="font-headline text-2xl font-bold text-red-400 uppercase tracking-tight">
            Failed to load database records
          </h2>
          <p className="font-mono text-sm text-text-muted max-w-xl">
            {error}
          </p>
          <button
            type="button"
            onClick={() => refreshData()}
            className="mt-2 px-6 py-2.5 rounded-lg bg-surface-dark border border-red-500/50 hover:border-red-400 font-mono text-xs uppercase font-bold text-red-300 hover:text-white transition-colors"
          >
            Retry Database Connection
          </button>
        </div>
      </main>
    );
  }

  // 3. Empty State (no teams found in active session)
  if (!selectedTeam) {
    return (
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            No active franchise rosters found
          </p>
        </div>
        <div className="bg-card-slate rounded-xl border border-border-slate p-12 text-center flex flex-col items-center justify-center space-y-4 shadow-xl">
          <span className="material-symbols-outlined text-4xl text-text-muted">sports_soccer</span>
          <h2 className="font-headline text-2xl font-bold text-text-warm uppercase tracking-tight">
            No Teams Found
          </h2>
          <p className="font-mono text-sm text-text-muted max-w-md">
            No participating teams were found in the current auction session ({activeSession?.season_label || 'Draft'}).
          </p>
          <button
            type="button"
            onClick={() => refreshData()}
            className="mt-2 px-6 py-2.5 rounded-lg bg-surface-dark border border-border-slate hover:border-accent-lime font-mono text-xs uppercase font-bold text-text-warm hover:text-accent-lime transition-colors"
          >
            Refresh Data
          </button>
        </div>
      </main>
    );
  }


  return (
    <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-20 pb-12 space-y-8">
      {/* 2. TITLE & CONCISE OVERVIEW */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border-slate/40 pb-4">
        <div className="space-y-1">
          <h1 className="font-headline text-4xl sm:text-5xl font-bold uppercase tracking-tight text-text-warm">
            Teams &amp; Squads
          </h1>
          <p className="text-text-muted text-base">
            Authoritative database rosters &amp; franchise purse balances. Click any player row to inspect their profile and recorded bid ledger.
          </p>
        </div>
        {activeSession && (
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-card-slate border border-border-slate self-start sm:self-auto font-mono text-xs text-text-muted shrink-0 shadow-sm">
            <span className="w-2 h-2 rounded-full bg-accent-lime animate-pulse"></span>
            <span className="text-text-warm font-bold uppercase tracking-wider">{activeSession.title || activeSession.season_label}</span>
            <span className="text-accent-lime uppercase font-semibold">[{activeSession.status}]</span>
          </div>
        )}
      </div>

      {/* 3. PARTICIPATING TEAMS OVERVIEW / SELECTOR */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <span className="font-headline text-sm font-bold uppercase tracking-wider text-text-muted">
            Participating Teams ({state.teams.length})
          </span>
          <span className="font-mono text-xs text-text-muted">Click team to inspect roster</span>
        </div>
        <div className={`grid ${getResponsiveTeamGridClass(state.teams.length)} gap-3`}>
          {state.teams.map((team) => {
            const isSelected = team.id === selectedTeamId;
            return (
              <button
                key={team.id}
                type="button"
                onClick={() => setSelectedTeamId(team.id)}
                className={`team-card text-left p-3 rounded-lg bg-card-slate transition-all duration-150 shadow-md relative hover-card-elevate flex flex-col ${
                  isSelected
                    ? 'border-2 border-accent-lime shadow-[0_0_14px_rgba(199,243,107,0.15)]'
                    : 'border border-border-slate hover:border-text-muted/80'
                }`}
              >
                <div className="relative w-full flex justify-center mb-2.5">
                  <TeamLogo
                    logoUrl={team.logoUrl}
                    teamName={team.name}
                    shortCode={team.shortCode}
                    sizeClass="w-20 h-20 sm:w-24 sm:h-24"
                    roundedClass="rounded-full"
                    paddingClass="p-0"
                    imageFit="cover"
                    textClass="text-2xl"
                    className="border-border-slate/90 bg-[#10151c] shadow-inner"
                  />
                  {isSelected && (
                    <span
                      title="Selected team"
                      className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-accent-lime animate-pulse ring-2 ring-card-slate"
                    ></span>
                  )}
                </div>
                <div className="mb-2.5 min-w-0">
                  <h3
                    title={team.name}
                    className="font-headline text-lg font-bold uppercase tracking-tight text-text-warm truncate"
                  >
                    {team.name}
                  </h3>
                  <div className="font-mono text-[11px] text-text-muted flex items-center gap-1.5 mt-0.5">
                    <CaptainAvatar
                      photoUrl={team.captainPhotoUrl}
                      name={team.captainName}
                      sizeClass="w-5 h-5"
                    />
                    <span className="truncate">Capt: {team.captainName}</span>
                  </div>
                </div>
                <div className="space-y-1.5 font-mono text-xs">
                  <div className="flex justify-between text-text-muted">
                    <span>Start Purse</span>
                    <span className="text-text-warm">
                      ₹{team.initialPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between text-text-muted">
                    <span>Auction Spent</span>
                    <span className="text-text-warm">
                      ₹{team.spentPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-border-slate/60 pt-1">
                    <span className="text-text-muted">Remaining</span>
                    <span
                      className={`font-bold ${
                        isSelected ? 'text-accent-lime' : 'text-text-warm'
                      }`}
                    >
                      ₹{team.remainingPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex justify-between text-text-muted pt-0.5">
                    <span>Squad Count</span>
                    <span className="text-text-warm font-semibold">
                      {team.squadCount}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. DETAILED SQUAD ROSTER (for selected team) */}
      <section className="bg-card-slate rounded-lg border border-border-slate overflow-hidden shadow-lg">
        {/* Squad Header Banner */}
        <div className="p-5 sm:p-6 border-b border-border-slate flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-4 sm:gap-5 min-w-0">
            <TeamLogo
              logoUrl={selectedTeam.logoUrl}
              teamName={selectedTeam.name}
              shortCode={selectedTeam.shortCode}
              sizeClass="w-24 h-24 sm:w-28 sm:h-28"
              roundedClass="rounded-full"
              paddingClass="p-0"
              imageFit="cover"
              textClass="text-3xl"
              className="border-accent-lime/50 bg-[#10151c] shadow-lg"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-headline text-2xl sm:text-3xl font-bold uppercase tracking-tight text-text-warm">
                  {selectedTeam.name}
                </h2>
                <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-accent-lime text-background uppercase shrink-0">
                  Active Selection
                </span>
              </div>
              <p className="text-text-muted text-sm mt-0.5">
                Captain: <span className="text-text-warm font-medium">{selectedTeam.captainName}</span> • Click any player row to view profile card &amp; bid log
              </p>
            </div>
          </div>

          {/* Selected Team Metrics + Add Retained Player Button on Right */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 font-mono text-sm shrink-0">
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap lg:flex-nowrap sm:items-center gap-2.5">
              <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50 whitespace-nowrap">
                <span className="text-text-muted text-[11px] block">START PURSE</span>
                <span className="font-bold text-text-warm text-sm sm:text-base">
                  ₹{selectedTeam.initialPurse.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50 whitespace-nowrap">
                <span className="text-text-muted text-[11px] block">TOTAL SPENT</span>
                <span className="font-bold text-text-warm text-sm sm:text-base">
                  ₹{selectedTeam.spentPurse.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50 whitespace-nowrap">
                <span className="text-text-muted text-[11px] block">REMAINING PURSE</span>
                <span className="font-bold text-accent-lime text-sm sm:text-base">
                  ₹{selectedTeam.remainingPurse.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="bg-background/60 px-3 py-2 rounded border border-border-slate/50 whitespace-nowrap">
                <span className="text-text-muted text-[11px] block">SQUAD SIZE</span>
                <span className="font-bold text-text-warm text-sm sm:text-base">
                  {squadMembers.length} Players
                </span>
              </div>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={handleOpenRetainedModal}
                className="px-4 py-2.5 rounded-lg bg-accent-lime hover:bg-lime-dim text-background font-headline text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 shadow transition-colors shrink-0 whitespace-nowrap sm:self-stretch"
              >
                <span className="material-symbols-outlined text-[18px]">person_add</span>
                <span>Add Retained Player</span>
              </button>
            )}
          </div>
        </div>

        {/* Clean, Compact Acquired Players Table (Clickable Rows - Simplified without Inspect column) */}
        <div className="w-full overflow-x-auto custom-scrollbar">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#1C2229] border-b border-border-slate font-headline text-xs text-text-muted tracking-wider uppercase">
                <th className="py-3 px-5">Player Name</th>
                <th className="py-3 px-5">Role / Position</th>
                <th className="py-3 px-5">Pool</th>
                <th className="py-3 px-5 text-right">Final Sale Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-slate/50 text-sm">
              {squadMembers.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center font-mono text-xs text-text-muted">
                    No players currently assigned to this franchise squad in the active tournament session.
                  </td>
                </tr>
              ) : (
                squadMembers.map((member: Player) => {
                const initials = member.name
                  .split(' ')
                  .map((n) => n[0])
                  .join('')
                  .slice(0, 2)
                  .toUpperCase();

                return (
                  <tr
                    key={member.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`Inspect ${member.name}`}
                    onClick={() => setInspectedPlayer(member)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setInspectedPlayer(member);
                      }
                    }}
                    className={`cursor-pointer transition-all duration-150 group hover:bg-[#202730] focus:outline-none focus:bg-[#202730] ${
                      member.isCaptain ? 'bg-accent-lime/5' : ''
                    }`}
                  >
                    <td className="py-3 sm:py-3.5 px-5">
                      <div className="flex items-center gap-3.5">
                        {/* Enlarged Player Photo for Team Roster Inspection */}
                        {member.photoUrl ? (
                          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl bg-background overflow-hidden shrink-0 border-2 border-border-slate group-hover:border-accent-lime transition-all shadow-md">
                            <img
                              alt={member.name}
                              className="w-full h-full object-cover object-top"
                              src={member.photoUrl}
                            />
                          </div>
                        ) : (
                          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl bg-background border-2 border-accent-lime/40 overflow-hidden shrink-0 flex items-center justify-center font-headline font-bold text-accent-lime text-base sm:text-lg group-hover:border-accent-lime transition-colors shadow-md">
                            {initials}
                          </div>
                        )}
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-text-warm block group-hover:text-accent-lime transition-colors text-sm sm:text-base">
                              {member.name}
                            </span>
                            {member.isCaptain && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-accent-lime text-background uppercase tracking-wider">
                                CAPTAIN
                              </span>
                            )}
                            {member.isRetained && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-blue-500/10 text-blue-400 border border-blue-500/20 uppercase tracking-wider">
                                RETAINED
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-xs text-text-subtle">
                            {member.dept || 'Core Franchise'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-5">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded text-xs font-mono font-medium ${getPositionBadgeClass(
                          member.role
                        )}`}
                      >
                        {normalizePosition(member.role)}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 font-mono text-xs text-text-muted">
                      {member.isCaptain
                        ? 'Core Franchise'
                        : member.isRetained
                        ? 'Retention Slot'
                        : member.pool}
                    </td>
                    <td className="py-3.5 px-5 text-right font-mono">
                      {member.isCaptain ? (
                        <span className="inline-block px-2 py-0.5 rounded text-xs font-semibold bg-card-slate-light text-text-muted border border-border-slate">
                          — (Team Captain)
                        </span>
                      ) : member.isRetained ? (
                        <div className="inline-flex items-center justify-end gap-2">
                          <span className="inline-block px-2 py-0.5 rounded text-xs font-semibold bg-card-slate-light text-text-muted border border-border-slate">
                            RETAINED (₹0)
                          </span>
                          {isAdmin && (
                            <button
                              type="button"
                              title={`Remove retained player ${member.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setRemovingRetained(member);
                              }}
                              className="p-1 rounded bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-400 transition-colors"
                            >
                              <span className="material-symbols-outlined text-[16px]">delete</span>
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="font-semibold text-text-warm group-hover:text-accent-lime transition-colors">
                          ₹{member.soldPrice?.toLocaleString('en-IN') || '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              }))}
            </tbody>
          </table>
        </div>

        {/* Total Squad Spending Summary */}
        <div className="p-4 sm:p-5 bg-[#1C2229] border-t border-border-slate flex flex-col sm:flex-row items-center justify-between gap-3 text-sm">
          <div className="flex items-center gap-2 text-text-muted text-xs font-mono">
            <span className="material-symbols-outlined text-accent-lime text-base">touch_app</span>
            <span>CLICK ANY ROW TO INSPECT PLAYER PROFILE &amp; RECORDED BID HISTORY</span>
          </div>
          <div className="flex items-center gap-4 font-mono">
            <span className="text-text-muted text-xs uppercase">Total Auction Spent:</span>
            <span className="text-lg font-bold text-accent-lime">
              ₹{selectedTeam.spentPurse.toLocaleString('en-IN')}
            </span>
          </div>
        </div>
      </section>

      {/* PLAYER CARD & BID HISTORY DOSSIER MODAL */}
      <PlayerDossierModal
        player={
          inspectedPlayer
            ? {
                id: inspectedPlayer.id,
                lotNumber: inspectedPlayer.lotNumber,
                name: inspectedPlayer.name,
                role: inspectedPlayer.role,
                pool: inspectedPlayer.pool,
                photoUrl: inspectedPlayer.photoUrl,
                basePrice: inspectedPlayer.basePrice,
                soldPrice: inspectedPlayer.soldPrice,
                winningTeam: inspectedPlayer.winningTeam,
                isCaptain: inspectedPlayer.isCaptain,
                isRetained: inspectedPlayer.isRetained,
                bidHistory: inspectedPlayer.bidHistory,
              }
            : null
        }
        fallbackTeamName={selectedTeam.name}
        onClose={() => setInspectedPlayer(null)}
      />

      {/* CONFIRM REMOVE RETAINED PLAYER MODAL */}
      <Modal
        isOpen={Boolean(removingRetained)}
        onClose={() => setRemovingRetained(null)}
        maxWidthClass="max-w-md"
        ariaLabel="Remove Retained Player"
        disableClose={isRemovingRetained}
      >
        {removingRetained && (
          <div className="p-6">
            <h4 className="font-headline text-2xl font-bold uppercase text-red-300 mb-2">
              Remove Retained Player?
            </h4>
            <p className="text-sm text-text-muted mb-5 leading-relaxed">
              Are you sure you want to remove{' '}
              <strong className="text-text-warm">{removingRetained.name}</strong> from{' '}
              <strong className="text-accent-lime">{selectedTeam.name}</strong> for this session? Historical audit and ledger records will remain preserved.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isRemovingRetained}
                onClick={() => setRemovingRetained(null)}
                className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRemovingRetained}
                onClick={handleConfirmRemoveRetained}
                className="px-5 py-2 rounded bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
              >
                {isRemovingRetained ? 'Removing...' : 'Remove Retained'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* ADD RETAINED PLAYER MODAL (3 fields: Name, Position/Role, Player Photo) */}
      <Modal
        isOpen={showRetainedModal}
        onClose={() => setShowRetainedModal(false)}
        maxWidthClass="max-w-md"
        ariaLabel="Add Retained Player"
        disableClose={isSavingRetained}
      >
        <div className="p-6 overflow-y-auto custom-scrollbar">
          <div className="flex items-center justify-between pb-3 border-b border-border-slate mb-4">
            <div>
              <h4 className="font-headline text-2xl font-bold uppercase text-text-warm">
                Add Retained Player
              </h4>
              <p className="font-mono text-xs text-accent-lime mt-0.5">
                {selectedTeam?.name} • Direct Retention (₹0 Purse)
              </p>
            </div>
          </div>

          {retainedError && (
            <div className="mb-4 bg-red-500/10 border border-red-500/40 rounded-lg p-3 text-red-300 text-xs font-mono flex items-center gap-2">
              <span className="material-symbols-outlined text-sm text-red-400">error</span>
              <span>{retainedError}</span>
            </div>
          )}

          <form onSubmit={handleSaveRetainedPlayer} className="space-y-4">
            <div>
              <label className="block text-xs font-mono uppercase text-text-muted mb-1">
                Player Name
              </label>
              <input
                required
                type="text"
                value={retainedName}
                onChange={(e) => setRetainedName(e.target.value)}
                placeholder="e.g. K. Arvind"
                className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3 py-2 rounded border border-[#343D48] focus:border-[#C7F36B] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-mono uppercase text-text-muted mb-1">
                Position / Role
              </label>
              <select
                value={retainedRole}
                onChange={(e) => setRetainedRole(e.target.value as PlayerRole)}
                className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3 py-2 rounded border border-[#343D48] focus:outline-none"
              >
                <option value="Forward">Forward</option>
                <option value="Midfielder">Midfielder</option>
                <option value="Defender">Defender</option>
                <option value="Goalkeeper">Goalkeeper</option>
              </select>
            </div>

            <PlayerPhotoField
              previewUrl={retainedPhotoPreview}
              onSelectFile={(file, preview) => {
                setRetainedPhotoFile(file);
                setRetainedPhotoPreview(preview);
              }}
              disabled={isSavingRetained}
            />

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={isSavingRetained}
                onClick={() => setShowRetainedModal(false)}
                className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingRetained}
                className="px-5 py-2 rounded bg-[#C7F36B] hover:bg-[#b8e75b] disabled:opacity-50 text-[#132200] text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
              >
                {isSavingRetained ? 'Saving...' : 'Save Retained Player'}
              </button>
            </div>
          </form>
        </div>
      </Modal>
    </main>
  );
};
