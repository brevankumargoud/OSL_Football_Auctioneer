import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuction } from '../context/AuctionContext';
import { PlayerPool, PlayerRole } from '../types';

export const AuctionSetup: React.FC = () => {
  const { state, dispatch } = useAuction();
  const navigate = useNavigate();

  const [poolAPriceInput, setPoolAPriceInput] = useState(
    state.poolABasePrice.toLocaleString('en-IN')
  );
  const [poolBPriceInput, setPoolBPriceInput] = useState(
    state.poolBBasePrice.toLocaleString('en-IN')
  );
  const [playerFilter, setPlayerFilter] = useState<'All' | 'Pool A' | 'Pool B'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [showStartModal, setShowStartModal] = useState(false);
  const [showAddPlayerModal, setShowAddPlayerModal] = useState(false);

  // Close modals on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowStartModal(false);
        setShowAddPlayerModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // New player form state
  const [newPlayerName, setNewPlayerName] = useState('');
  const [newPlayerRole, setNewPlayerRole] = useState<PlayerRole>('Forward');
  const [newPlayerPool, setNewPlayerPool] = useState<PlayerPool>('Pool A');

  // Handle pool price update
  const handleUpdatePrice = (pool: 'Pool A' | 'Pool B', rawVal: string) => {
    const numeric = parseInt(rawVal.replace(/,/g, ''), 10);
    if (!isNaN(numeric) && numeric >= 0) {
      dispatch({
        type: 'UPDATE_POOL_PRICE',
        payload: { pool, price: numeric },
      });
    }
  };

  const handleAddPlayer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlayerName.trim()) return;

    const basePrice =
      newPlayerPool === 'Pool A' ? state.poolABasePrice : state.poolBBasePrice;

    dispatch({
      type: 'ADD_PLAYER',
      payload: {
        lotNumber: state.players.length + 1,
        name: newPlayerName.trim(),
        role: newPlayerRole,
        roleDetail: `${newPlayerRole} (${newPlayerRole.slice(0, 3).toUpperCase()})`,
        pool: newPlayerPool,
        basePrice,
        dept: 'Eng \'26',
      },
    });

    setNewPlayerName('');
    setShowAddPlayerModal(false);
  };

  const filteredPlayers = state.players.filter((p) => {
    const matchesFilter = playerFilter === 'All' || p.pool === playerFilter;
    const matchesQuery =
      searchQuery.trim() === '' ||
      p.name.toLowerCase().includes(searchQuery.toLowerCase().trim());
    return matchesFilter && matchesQuery;
  });

  const poolACount = state.players.filter((p) => p.pool === 'Pool A').length;
  const poolBCount = state.players.filter((p) => p.pool === 'Pool B').length;

  return (
    <main className="w-full pt-20 pb-16 flex-1 bg-[#101418] animate-page-fade">
      <div className="w-full max-w-7xl mx-auto px-4 md:px-6 flex flex-col gap-8">
        {/* TITLE SECTION */}
        <div className="border-b border-[#242B33] pb-5">
          <h1 className="font-display text-4xl md:text-5xl font-extrabold uppercase text-[#F4F5F0] tracking-tight">
            Auction Setup
          </h1>
          <p className="font-body text-[#8E98A5] text-base md:text-lg mt-1">
            Configure participating teams, player pools, and base prices before launching
            the auction.
          </p>
        </div>

        {/* SECTION A: FIVE-TEAM CONFIGURATION */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#C7F36B]"></span>
              <h2 className="font-display text-2xl font-bold uppercase tracking-tight text-[#F4F5F0]">
                Participating Teams
              </h2>
              <span className="font-mono text-xs text-[#8E98A5] bg-[#181E24] px-2 py-0.5 rounded border border-[#242B33]">
                5 Teams
              </span>
            </div>
            <span className="text-xs font-mono text-[#8E98A5]">
              All participating clubs start with an equal purse of ₹ 1,00,000
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3.5">
            {state.teams.map((team, idx) => {
              const roleAbbr =
                team.captainRole === 'Defender'
                  ? 'DEF'
                  : team.captainRole === 'Forward'
                  ? 'FWD'
                  : team.captainRole === 'Goalkeeper'
                  ? 'GK'
                  : 'MID';

              return (
                <div
                  key={team.id}
                  className="bg-[#242B33] border border-[#343D48] rounded-lg p-4 flex flex-col justify-between hover-card-elevate transition-all duration-150"
                >
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-mono text-xs font-semibold text-[#8E98A5]">
                        TEAM 0{idx + 1}
                      </span>
                      <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#101418] text-[#C7F36B] border border-[#343D48]">
                        {team.shortCode}
                      </span>
                    </div>
                    <h3 className="font-display text-xl font-bold uppercase text-[#F4F5F0] leading-tight">
                      {team.name}
                    </h3>
                    <div className="mt-2.5 flex items-center gap-1.5 bg-[#181E24] px-2 py-1.5 rounded border border-[#343D48]/70">
                      <span className="material-symbols-outlined text-[16px] text-[#C7F36B]">
                        verified_user
                      </span>
                      <div className="flex flex-col">
                        <span className="text-[11px] font-mono text-[#8E98A5] uppercase leading-none">
                          Captain
                        </span>
                        <span className="text-xs font-medium text-[#F4F5F0] leading-tight">
                          {team.captainName}{' '}
                          <span className="text-[#8E98A5] text-[11px]">
                            ({roleAbbr})
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 pt-3 border-t border-[#343D48]/70 flex items-center justify-between">
                    <span className="font-mono text-xs text-[#8E98A5]">PURSE</span>
                    <span className="font-mono text-sm font-bold text-[#C7F36B]">
                      ₹ {team.initialPurse.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* SECTION B: POOL & BASE PRICE CONFIGURATION */}
        <section className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#C7F36B]"></span>
              <h2 className="font-display text-2xl font-bold uppercase tracking-tight text-[#F4F5F0]">
                Pool &amp; Base Price Configuration
              </h2>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Pool A Card */}
            <div className="bg-[#242B33] border border-[#343D48] rounded-lg p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono text-xs font-bold text-[#C7F36B] bg-[#101418] px-2 py-0.5 rounded border border-[#343D48]">
                    ROUND 1 // TIER 1
                  </span>
                  <span className="font-mono text-xs text-[#8E98A5]">
                    {poolACount} Players Assigned
                  </span>
                </div>
                <h3 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mt-2">
                  Pool A
                </h3>
              </div>
              <div className="bg-[#181E24] p-3 rounded border border-[#343D48] flex items-center justify-between gap-4">
                <div>
                  <label
                    className="block font-mono text-[11px] text-[#8E98A5] uppercase"
                    htmlFor="pool-a-price"
                  >
                    Configurable Base Price
                  </label>
                  <span className="text-xs text-[#8E98A5]">Default starting auction bid</span>
                </div>
                <div className="flex items-center gap-1 bg-[#101418] px-3 py-1.5 rounded border border-[#343D48]">
                  <span className="font-mono font-bold text-[#C7F36B]">₹</span>
                  <input
                    className="w-24 bg-transparent font-mono text-base font-bold text-[#F4F5F0] focus:outline-none"
                    id="pool-a-price"
                    type="text"
                    value={poolAPriceInput}
                    onChange={(e) => {
                      setPoolAPriceInput(e.target.value);
                      handleUpdatePrice('Pool A', e.target.value);
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Pool B Card */}
            <div className="bg-[#242B33] border border-[#343D48] rounded-lg p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono text-xs font-bold text-[#F4F5F0] bg-[#101418] px-2 py-0.5 rounded border border-[#343D48]">
                    ROUND 2 // TIER 2
                  </span>
                  <span className="font-mono text-xs text-[#8E98A5]">
                    {poolBCount} Players Assigned
                  </span>
                </div>
                <h3 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mt-2">
                  Pool B
                </h3>
              </div>
              <div className="bg-[#181E24] p-3 rounded border border-[#343D48] flex items-center justify-between gap-4">
                <div>
                  <label
                    className="block font-mono text-[11px] text-[#8E98A5] uppercase"
                    htmlFor="pool-b-price"
                  >
                    Configurable Base Price
                  </label>
                  <span className="text-xs text-[#8E98A5]">Default starting auction bid</span>
                </div>
                <div className="flex items-center gap-1 bg-[#101418] px-3 py-1.5 rounded border border-[#343D48]">
                  <span className="font-mono font-bold text-[#C7F36B]">₹</span>
                  <input
                    className="w-24 bg-transparent font-mono text-base font-bold text-[#F4F5F0] focus:outline-none"
                    id="pool-b-price"
                    type="text"
                    value={poolBPriceInput}
                    onChange={(e) => {
                      setPoolBPriceInput(e.target.value);
                      handleUpdatePrice('Pool B', e.target.value);
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION: PLAYER RETENTION POLICY BANNER */}
        <section className="bg-[#242B33] border border-[#343D48] rounded-lg p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 bg-[#181E24]/60">
          <div className="flex items-start md:items-center gap-3">
            <div className="w-9 h-9 rounded bg-[#101418] border border-[#343D48] flex items-center justify-center text-[#C7F36B] shrink-0">
              <span className="material-symbols-outlined text-[20px]">shield_person</span>
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <span className="font-display text-lg font-bold uppercase text-[#F4F5F0]">
                  Player Retention Policy
                </span>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#101418] text-[#C7F36B] border border-[#343D48]">
                  Pending League Confirmation
                </span>
              </div>
              <p className="text-xs text-[#8E98A5] mt-0.5">
                If confirmed by league officials, retained players bypass auction pools and
                join squads directly with a 'RETAINED' status without affecting base price
                pools.
              </p>
            </div>
          </div>
          <div className="shrink-0 font-mono text-xs text-[#8E98A5] bg-[#101418] px-3 py-1.5 rounded border border-[#343D48] flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[16px] text-[#C7F36B]">info</span>
            <span>Roster status will update upon approval</span>
          </div>
        </section>

        {/* SECTION C: PLAYER ROSTER & POOL ASSIGNMENT */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#C7F36B]"></span>
              <h2 className="font-display text-2xl font-bold uppercase tracking-tight text-[#F4F5F0]">
                Player Roster &amp; Pool Assignment{' '}
                <span className="text-[#8E98A5] font-normal text-base normal-case tracking-normal block sm:inline">
                  · Official Roster: Pending Final Submission
                </span>
              </h2>
              <span className="font-mono text-xs text-[#8E98A5] bg-[#181E24] px-2 py-0.5 rounded border border-[#242B33]">
                {state.players.length} Indexed
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  alert('CSV Import feature will ingest player registration spreadsheets.')
                }
                className="px-3 py-1.5 rounded bg-[#242B33] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium flex items-center gap-1.5 border border-[#343D48] transition-colors"
              >
                <span className="material-symbols-outlined text-[18px]">upload_file</span>
                <span>Import CSV</span>
              </button>
              <button
                type="button"
                onClick={() => setShowAddPlayerModal(true)}
                className="px-3.5 py-1.5 rounded bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] text-sm font-bold flex items-center gap-1.5 transition-colors"
              >
                <span className="material-symbols-outlined text-[18px]">person_add</span>
                <span>Add Player</span>
              </button>
            </div>
          </div>

          <div className="bg-[#242B33] border border-[#343D48] rounded-lg overflow-hidden flex flex-col">
            {/* Search & Filter Bar */}
            <div className="p-3 bg-[#181E24] border-b border-[#343D48] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <span className="material-symbols-outlined absolute left-2.5 top-2 text-[#8E98A5] text-[18px]">
                  search
                </span>
                <input
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] placeholder-[#8E98A5] pl-8 pr-3 py-1.5 rounded border border-[#343D48] focus:border-[#C7F36B] focus:outline-none"
                  placeholder="Search player name..."
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <div className="flex items-center gap-1.5 text-xs font-mono">
                <span className="text-[#8E98A5] mr-1">FILTER:</span>
                <button
                  type="button"
                  onClick={() => setPlayerFilter('All')}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    playerFilter === 'All'
                      ? 'bg-[#C7F36B] text-[#132200] font-bold'
                      : 'bg-[#101418] text-[#8E98A5] hover:text-[#F4F5F0] border border-[#343D48]'
                  }`}
                >
                  All ({state.players.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPlayerFilter('Pool A')}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    playerFilter === 'Pool A'
                      ? 'bg-[#C7F36B] text-[#132200] font-bold'
                      : 'bg-[#101418] text-[#8E98A5] hover:text-[#F4F5F0] border border-[#343D48]'
                  }`}
                >
                  Pool A ({poolACount})
                </button>
                <button
                  type="button"
                  onClick={() => setPlayerFilter('Pool B')}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    playerFilter === 'Pool B'
                      ? 'bg-[#C7F36B] text-[#132200] font-bold'
                      : 'bg-[#101418] text-[#8E98A5] hover:text-[#F4F5F0] border border-[#343D48]'
                  }`}
                >
                  Pool B ({poolBCount})
                </button>
              </div>
            </div>

            {/* Clean Player Table with Bounded Scrolling */}
            <div className="overflow-x-auto overflow-y-auto max-h-[500px] custom-scrollbar">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#181E24] text-[#8E98A5] font-mono text-xs uppercase border-b border-[#343D48] sticky top-0 z-10">
                  <tr>
                    <th className="py-2.5 px-4 w-24">Lot #</th>
                    <th className="py-2.5 px-4 min-w-[220px]">Player Name</th>
                    <th className="py-2.5 px-4 w-36">Position / Role</th>
                    <th className="py-2.5 px-4 w-44">Assigned Pool</th>
                    <th className="py-2.5 px-4 w-32 text-right">Base Price</th>
                    <th className="py-2.5 px-4 w-24 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#343D48]/60 text-[#F4F5F0]">
                  {filteredPlayers.map((player) => (
                    <tr
                      key={player.id}
                      className="hover:bg-[#2E3742]/50 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-[#C7F36B]">
                        LOT-{String(player.lotNumber).padStart(3, '0')}
                      </td>
                      <td className="py-3 px-4 font-medium">{player.name}</td>
                      <td className="py-3 px-4 text-[#8E98A5]">
                        {player.roleDetail || player.role}
                      </td>
                      <td className="py-3 px-4">
                        <select
                          className={`bg-[#101418] font-mono text-xs font-semibold px-2 py-1 rounded border border-[#343D48] focus:outline-none ${
                            player.pool === 'Pool A'
                              ? 'text-[#C7F36B]'
                              : 'text-[#F4F5F0]'
                          }`}
                          value={player.pool}
                          onChange={(e) =>
                            dispatch({
                              type: 'UPDATE_PLAYER_POOL',
                              payload: {
                                playerId: player.id,
                                pool: e.target.value as PlayerPool,
                              },
                            })
                          }
                        >
                          <option value="Pool A">Pool A</option>
                          <option value="Pool B">Pool B</option>
                        </select>
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-right">
                        ₹ {player.basePrice.toLocaleString('en-IN')}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <div className="flex items-center justify-center gap-1.5 text-[#8E98A5]">
                          <button
                            type="button"
                            onClick={() =>
                              alert(`Edit settings for player ${player.name}`)
                            }
                            className="p-1 hover:text-[#C7F36B] transition-colors"
                            title="Edit"
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              edit
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({
                                type: 'REMOVE_PLAYER',
                                payload: player.id,
                              })
                            }
                            className="p-1 hover:text-red-400 transition-colors"
                            title="Remove"
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              delete
                            </span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Table Footer / Summary */}
            <div className="p-3 bg-[#181E24] border-t border-[#343D48] flex items-center justify-between text-xs font-mono text-[#8E98A5]">
              <span>
                Showing {filteredPlayers.length} of {state.players.length} registered
                athletes
              </span>
              <span>
                Pool A: {poolACount} • Pool B: {poolBCount}
              </span>
            </div>
          </div>
        </section>

        {/* SECTION D: READINESS CHECKLIST & START AUCTION */}
        <section className="bg-[#242B33] border border-[#343D48] rounded-lg p-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="flex flex-col gap-2.5">
              <h3 className="font-display text-2xl font-bold uppercase tracking-tight text-[#F4F5F0]">
                Readiness Checklist
              </h3>
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 text-sm">
                <div className="flex items-center gap-2 text-[#C7F36B]">
                  <span className="material-symbols-outlined text-[20px]">
                    check_circle
                  </span>
                  <span className="font-medium text-[#F4F5F0]">
                    5 Teams Configured{' '}
                    <span className="text-[#8E98A5] text-xs font-mono">
                      (₹1,00,000 purse set)
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[#C7F36B]">
                  <span className="material-symbols-outlined text-[20px]">
                    check_circle
                  </span>
                  <span className="font-medium text-[#F4F5F0]">
                    Pools &amp; Base Prices Configured
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[#C7F36B]">
                  <span className="material-symbols-outlined text-[20px]">
                    check_circle
                  </span>
                  <span className="font-medium text-[#F4F5F0]">
                    Player Roster Indexed &amp; Assigned
                  </span>
                </div>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setShowStartModal(true)}
                className="px-8 py-3.5 rounded bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] font-display text-xl font-bold uppercase tracking-tight shadow-[0_0_20px_rgba(199,243,107,0.3)] transition-all flex items-center justify-center gap-2"
              >
                <span className="material-symbols-outlined text-[22px]">play_circle</span>
                <span>Start Auction</span>
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* CONFIRMATION PROMPT MODAL */}
      {showStartModal && (
        <div
          className="fixed inset-0 z-50 bg-[#101418]/80 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
          onClick={() => setShowStartModal(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-[#242B33] border border-[#343D48] rounded-xl max-w-md w-full p-6 shadow-2xl relative animate-modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mb-2">
              Launch Live Auction?
            </h4>
            <p className="text-sm text-[#8E98A5] mb-5">
              All 5 teams, base prices (₹{state.poolABasePrice.toLocaleString('en-IN')} / ₹
              {state.poolBBasePrice.toLocaleString('en-IN')}), and {state.players.length}{' '}
              players are ready. Starting will lock setup and transition into the Live
              Auction Room.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowStartModal(false)}
                className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch({ type: 'START_AUCTION' });
                  setShowStartModal(false);
                  navigate('/live');
                }}
                className="px-5 py-2 rounded bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
              >
                Confirm &amp; Start
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADD PLAYER MODAL */}
      {showAddPlayerModal && (
        <div
          className="fixed inset-0 z-50 bg-[#101418]/80 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-backdrop"
          onClick={() => setShowAddPlayerModal(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-[#242B33] border border-[#343D48] rounded-xl max-w-md w-full p-6 shadow-2xl relative animate-modal-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mb-4">
              Add New Player
            </h4>
            <form onSubmit={handleAddPlayer} className="space-y-4">
              <div>
                <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1">
                  Player Name
                </label>
                <input
                  required
                  type="text"
                  value={newPlayerName}
                  onChange={(e) => setNewPlayerName(e.target.value)}
                  placeholder="e.g. S. Vinay Kumar"
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3 py-2 rounded border border-[#343D48] focus:border-[#C7F36B] focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1">
                    Position / Role
                  </label>
                  <select
                    value={newPlayerRole}
                    onChange={(e) => setNewPlayerRole(e.target.value as PlayerRole)}
                    className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3 py-2 rounded border border-[#343D48] focus:outline-none"
                  >
                    <option value="Forward">Forward</option>
                    <option value="Midfielder">Midfielder</option>
                    <option value="Defender">Defender</option>
                    <option value="Goalkeeper">Goalkeeper</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1">
                    Assigned Pool
                  </label>
                  <select
                    value={newPlayerPool}
                    onChange={(e) => setNewPlayerPool(e.target.value as PlayerPool)}
                    className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3 py-2 rounded border border-[#343D48] focus:outline-none"
                  >
                    <option value="Pool A">Pool A</option>
                    <option value="Pool B">Pool B</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddPlayerModal(false)}
                  className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
                >
                  Save Player
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
};
