import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuction } from '../context/AuctionContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Player, PlayerPool, PlayerRole, Team } from '../types';
import { teamService } from '../lib/teamService';
import {
  uploadPlayerPhoto,
  deletePlayerPhoto,
  validatePlayerPhotoFile,
} from '../lib/storageService';
import { Modal } from '../components/Modal';
import { PlayerPhotoField } from '../components/PlayerPhotoField';
import { TeamLogo } from '../components/TeamLogo';
import { sanitizeUserFacingError } from '../utils/errorMessages';
import {
  validateSquadCompositionConfig,
  checkPoolAAllocationFeasibility,
} from '../utils/purseProtection';
import { getResponsiveTeamGridClass } from '../utils/teamCardLayout';
import type { DbTeam } from '../types/database';
import { resolvePlayerPhotoUrl } from '../lib/storageService';

function deriveTeamShortCode(teamName: string, fallback: string): string {
  const cleaned = teamName.trim();
  if (!cleaned || /^team\s*\d+$/i.test(cleaned)) {
    return fallback;
  }
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words
      .map((w) => w.replace(/[^a-zA-Z0-9]/g, '')[0] || '')
      .join('')
      .slice(0, 4)
      .toUpperCase() || fallback;
  }
  return words[0].replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || fallback;
}

export const AuctionSetup: React.FC = () => {
  const {
    state,
    activeSession,
    stagingPlayers,
    retainedPlayers,
    poolConfigs,
    setupInitialPurse,
    squadComposition,
    setupSquadComposition,
    createPlayer,
    updatePlayer,
    deletePlayer,
    updatePoolConfigurations,
    updateSquadComposition,
    createAndStartNewSession,
    emergencyRemoveStagedPlayers,
    updateSessionInitialPurse,
    refreshData,
  } = useAuction();
  const { isAdmin, session } = useAuth();
  const { showSuccess, showError } = useToast();
  const navigate = useNavigate();

  const [poolAPriceInput, setPoolAPriceInput] = useState(
    state.poolABasePrice.toLocaleString('en-IN')
  );
  const [poolBPriceInput, setPoolBPriceInput] = useState(
    state.poolBBasePrice.toLocaleString('en-IN')
  );
  const [isSavingPools, setIsSavingPools] = useState(false);
  const [isStartingSession, setIsStartingSession] = useState(false);
  const [isSavingPlayer, setIsSavingPlayer] = useState(false);
  const [showEmergencyResetModal, setShowEmergencyResetModal] = useState(false);
  const [isEmergencyResetting, setIsEmergencyResetting] = useState(false);
  const [sessionTitleInput, setSessionTitleInput] = useState(
    activeSession?.status === 'draft' && activeSession?.title
      ? activeSession.title
      : ''
  );
  const [deletingPlayer, setDeletingPlayer] = useState<Player | null>(null);
  const [isDeletingPlayer, setIsDeletingPlayer] = useState(false);
  const setSetupError = (msg: string | null) => {
    if (msg) showError(msg);
  };
  const [playerFilter, setPlayerFilter] = useState<'All' | 'Pool A' | 'Pool B'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [showStartModal, setShowStartModal] = useState(false);
  const [showAddPlayerModal, setShowAddPlayerModal] = useState(false);
  const [editingPlayer, setEditingPlayer] = useState<Player | null>(null);
  const [editPlayerName, setEditPlayerName] = useState('');
  const [editPlayerRole, setEditPlayerRole] = useState<PlayerRole>('Forward');
  const [editPlayerPool, setEditPlayerPool] = useState<PlayerPool>('Pool A');
  const [editPlayerPhotoFile, setEditPlayerPhotoFile] = useState<File | null>(null);
  const [editPlayerPhotoPreview, setEditPlayerPhotoPreview] = useState<string | null>(null);
  const [playerModalError, setPlayerModalError] = useState<string | null>(null);

  // Team editing modal state
  const [editingTeam, setEditingTeam] = useState<Team | null>(null);
  const [editTeamName, setEditTeamName] = useState('');
  const [editCaptainName, setEditCaptainName] = useState('');
  const [editCaptainRole, setEditCaptainRole] = useState<PlayerRole>('Forward');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingTeam, setIsSavingTeam] = useState(false);

  // Add team & dynamic team management state
  const [showAddTeamModal, setShowAddTeamModal] = useState(false);
  const [newTeamName, setNewTeamName] = useState('');
  const [newTeamShortCode, setNewTeamShortCode] = useState('');
  const [newTeamCaptainName, setNewTeamCaptainName] = useState('');
  const [newTeamCaptainRole, setNewTeamCaptainRole] = useState<PlayerRole>('Forward');
  const [newTeamLogoFile, setNewTeamLogoFile] = useState<File | null>(null);
  const [newTeamLogoPreview, setNewTeamLogoPreview] = useState<string | null>(null);
  const [addTeamError, setAddTeamError] = useState<string | null>(null);
  const [isCreatingTeam, setIsCreatingTeam] = useState(false);
  const [uploadingLogoTeamId, setUploadingLogoTeamId] = useState<string | null>(null);
  const [removingTeam, setRemovingTeam] = useState<Team | null>(null);
  const [isRemovingTeam, setIsRemovingTeam] = useState(false);
  const [inactiveTeams, setInactiveTeams] = useState<DbTeam[]>([]);
  const [restoringTeamId, setRestoringTeamId] = useState<string | null>(null);

  const loadInactiveTeams = () => {
    if (!isAdmin) return;
    teamService
      .getTeams(true)
      .then((all) => {
        setInactiveTeams(all.filter((t) => t.is_active === false));
      })
      .catch(() => {
        // Non-blocking if migration 019 has not been applied yet
      });
  };

  useEffect(() => {
    loadInactiveTeams();
  }, [isAdmin, state.teams.length]);

  // Captain photograph upload & login provisioning state
  const [uploadingCaptainTeamId, setUploadingCaptainTeamId] = useState<string | null>(null);
  const [provisioningTeam, setProvisioningTeam] = useState<Team | null>(null);
  const [captainEmailInput, setCaptainEmailInput] = useState('');
  const [captainPasswordInput, setCaptainPasswordInput] = useState('');
  const [isProvisioningCaptain, setIsProvisioningCaptain] = useState(false);
  const [captainProvisionError, setCaptainProvisionError] = useState<string | null>(null);
  const [captainAccounts, setCaptainAccounts] = useState<
    Record<string, { provisioned: boolean; email: string | null }>
  >({});

  useEffect(() => {
    if (!isAdmin) return;
    teamService
      .getAdminCaptains()
      .then((res) => {
        const map: Record<string, { provisioned: boolean; email: string | null }> = {};
        for (const c of res.captains || []) {
          map[c.teamId] = { provisioned: c.provisioned, email: c.email };
        }
        setCaptainAccounts(map);
      })
      .catch(() => {
        // Non-blocking if migration 018 has not been applied yet
      });
  }, [isAdmin]);

  const handleCaptainPhotoUpload = async (team: Team, file: File) => {
    const validationErr = validatePlayerPhotoFile(file);
    if (validationErr) {
      showError(validationErr);
      return;
    }
    setUploadingCaptainTeamId(team.id);
    try {
      await teamService.uploadCaptainPhoto(team.id, file);
      await refreshData();
      showSuccess(`Captain photograph updated for ${team.captainName} (${team.name})!`);
    } catch (err: any) {
      showError(err, 'Failed to upload captain photograph.');
    } finally {
      setUploadingCaptainTeamId(null);
    }
  };

  const handleTeamLogoUpload = async (team: Team, file: File) => {
    const validationErr = validatePlayerPhotoFile(file);
    if (validationErr) {
      showError(validationErr);
      return;
    }
    setUploadingLogoTeamId(team.id);
    try {
      await teamService.uploadTeamLogo(team.id, file);
      await refreshData();
      showSuccess(`Team logo updated for ${team.name}!`);
    } catch (err: any) {
      showError(err, 'Failed to upload team logo.');
    } finally {
      setUploadingLogoTeamId(null);
    }
  };

  const handleTeamLogoRemove = async (team: Team) => {
    setUploadingLogoTeamId(team.id);
    try {
      await teamService.removeTeamLogo(team.id);
      await refreshData();
      showSuccess(`Team logo removed for ${team.name}. Showing team initials fallback.`);
    } catch (err: any) {
      showError(err, 'Failed to remove team logo.');
    } finally {
      setUploadingLogoTeamId(null);
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newTeamName.trim();
    const trimmedCaptain = newTeamCaptainName.trim();
    if (!trimmedName || !trimmedCaptain) {
      setAddTeamError('Team name and captain name are required.');
      return;
    }
    setIsCreatingTeam(true);
    setAddTeamError(null);
    try {
      const res = await teamService.createTeam({
        name: trimmedName,
        shortCode: newTeamShortCode.trim() || undefined,
        captainName: trimmedCaptain,
        captainRole: newTeamCaptainRole,
        accessToken: session?.accessToken,
      });
      if (!res.success || !res.team) {
        setAddTeamError(res.error || 'Failed to add team.');
        return;
      }

      const createdTeamId = res.team.team_id || res.team.id;
      if (newTeamLogoFile && createdTeamId) {
        await teamService.uploadTeamLogo(createdTeamId, newTeamLogoFile);
      }

      setShowAddTeamModal(false);
      setNewTeamName('');
      setNewTeamShortCode('');
      setNewTeamCaptainName('');
      setNewTeamCaptainRole('Forward');
      setNewTeamLogoFile(null);
      setNewTeamLogoPreview(null);
      await refreshData();
      loadInactiveTeams();
      showSuccess(`Team "${trimmedName}" added to participating teams!`);
    } catch (err: any) {
      setAddTeamError(err.message || 'Failed to add team.');
    } finally {
      setIsCreatingTeam(false);
    }
  };

  const handleConfirmRemoveTeam = async () => {
    if (!removingTeam || isRemovingTeam) return;
    setIsRemovingTeam(true);
    try {
      const res = await teamService.removeTeam(removingTeam.id, activeSession?.id || null);
      if (!res.success) {
        showError(res.error || 'Failed to remove team.');
        setRemovingTeam(null);
        return;
      }
      const action = res.result?.action;
      await refreshData();
      loadInactiveTeams();
      showSuccess(
        action === 'deactivated'
          ? `"${removingTeam.name}" excluded from upcoming sessions. Historical records preserved.`
          : `"${removingTeam.name}" removed.`
      );
      setRemovingTeam(null);
    } catch (err: any) {
      showError(err, 'Failed to remove team.');
      setRemovingTeam(null);
    } finally {
      setIsRemovingTeam(false);
    }
  };

  const handleRestoreTeam = async (team: DbTeam) => {
    setRestoringTeamId(team.id);
    try {
      const res = await teamService.restoreTeam(team.id, activeSession?.id || null);
      if (!res.success) {
        showError(res.error || 'Failed to restore team.');
        return;
      }
      await refreshData();
      loadInactiveTeams();
      showSuccess(`"${team.name}" restored to participating teams.`);
    } catch (err: any) {
      showError(err, 'Failed to restore team.');
    } finally {
      setRestoringTeamId(null);
    }
  };

  const handleOpenProvisionModal = (team: Team) => {
    const existing = captainAccounts[team.id];
    setProvisioningTeam(team);
    setCaptainEmailInput(existing?.email || '');
    setCaptainPasswordInput('');
    setCaptainProvisionError(null);
  };

  const handleSaveCaptainAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!provisioningTeam) return;
    setCaptainProvisionError(null);
    setIsProvisioningCaptain(true);
    try {
      const saved = await teamService.provisionCaptain({
        teamId: provisioningTeam.id,
        email: captainEmailInput.trim(),
        password: captainPasswordInput,
      });
      setCaptainAccounts((prev) => ({
        ...prev,
        [provisioningTeam.id]: { provisioned: true, email: saved.email },
      }));
      setProvisioningTeam(null);
      setCaptainPasswordInput('');
      showSuccess(`Captain login saved for ${saved.captainName} (${saved.teamName}).`);
    } catch (err: any) {
      setCaptainProvisionError(err.message || 'Failed to save captain login.');
    } finally {
      setIsProvisioningCaptain(false);
    }
  };

  // Global Initial Purse Per Team state (always editable; applies to next session without affecting live auction)
  const [globalPurseInput, setGlobalPurseInput] = useState(
    setupInitialPurse.toLocaleString('en-IN')
  );
  const [isSavingGlobalPurse, setIsSavingGlobalPurse] = useState(false);

  const displayedSquadComposition =
    activeSession && activeSession.status !== 'completed'
      ? squadComposition
      : setupSquadComposition;

  // Squad Composition & Purse Protection state (persisted per active session and/or setup defaults)
  const [minSquadSizeInput, setMinSquadSizeInput] = useState(
    String(displayedSquadComposition.minSquadSize)
  );
  const [minPoolAInput, setMinPoolAInput] = useState(
    displayedSquadComposition.minPoolAPlayers === null
      ? ''
      : String(displayedSquadComposition.minPoolAPlayers)
  );
  const [minPoolBInput, setMinPoolBInput] = useState(
    String(displayedSquadComposition.minPoolBPlayers)
  );
  const [exactPoolAInput, setExactPoolAInput] = useState<boolean>(
    Boolean(displayedSquadComposition.exactPoolAAllocation)
  );
  const [isSavingComposition, setIsSavingComposition] = useState(false);

  const showToast = (msg: string) => {
    showSuccess(msg);
  };

  // Sync pool price, global purse, and squad composition inputs when DB values hydrate
  useEffect(() => {
    setPoolAPriceInput(state.poolABasePrice.toLocaleString('en-IN'));
    setPoolBPriceInput(state.poolBBasePrice.toLocaleString('en-IN'));
  }, [state.poolABasePrice, state.poolBBasePrice]);

  useEffect(() => {
    setGlobalPurseInput(setupInitialPurse.toLocaleString('en-IN'));
  }, [setupInitialPurse]);

  useEffect(() => {
    setMinSquadSizeInput(String(displayedSquadComposition.minSquadSize));
    setMinPoolAInput(
      displayedSquadComposition.minPoolAPlayers === null
        ? ''
        : String(displayedSquadComposition.minPoolAPlayers)
    );
    setMinPoolBInput(String(displayedSquadComposition.minPoolBPlayers));
    setExactPoolAInput(Boolean(displayedSquadComposition.exactPoolAAllocation));
  }, [
    displayedSquadComposition.minSquadSize,
    displayedSquadComposition.minPoolAPlayers,
    displayedSquadComposition.minPoolBPlayers,
    displayedSquadComposition.exactPoolAAllocation,
  ]);

  const handleSaveSquadComposition = async () => {
    const trimmedSquad = minSquadSizeInput.trim();
    const trimmedPoolA = minPoolAInput.trim();
    const trimmedPoolB = minPoolBInput.trim();

    if (!/^\d+$/.test(trimmedSquad)) {
      setSetupError('Minimum Squad Size must be a positive whole number.');
      return;
    }
    if (trimmedPoolA !== '' && !/^\d+$/.test(trimmedPoolA)) {
      setSetupError('Minimum Players from Pool A must be a non-negative whole number or left empty.');
      return;
    }
    if (!/^\d+$/.test(trimmedPoolB)) {
      setSetupError('Minimum Players from Pool B must be a non-negative whole number.');
      return;
    }

    const parsedConfig = {
      minSquadSize: Number(trimmedSquad),
      minPoolAPlayers: trimmedPoolA === '' ? null : Number(trimmedPoolA),
      minPoolBPlayers: Number(trimmedPoolB),
      exactPoolAAllocation: trimmedPoolA === '' ? false : exactPoolAInput,
    };

    const validation = validateSquadCompositionConfig(parsedConfig);
    if (!validation.valid) {
      setSetupError(validation.error || 'Invalid squad composition configuration.');
      return;
    }

    setIsSavingComposition(true);
    setSetupError(null);
    try {
      await updateSquadComposition(parsedConfig);
      showToast('Squad Composition & Purse Protection settings saved to session!');
    } catch (err: any) {
      setSetupError(
        sanitizeUserFacingError(err, 'Failed to save squad composition configuration.')
      );
    } finally {
      setIsSavingComposition(false);
    }
  };

  const handleSaveGlobalPurse = async () => {
    const numeric = Number(globalPurseInput.replace(/,/g, '').trim());
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setSetupError('Initial Purse Per Team must be a valid positive amount.');
      return;
    }
    setIsSavingGlobalPurse(true);
    setSetupError(null);
    try {
      await updateSessionInitialPurse(numeric);
      showToast(
        `Initial Purse Per Team saved as ₹${numeric.toLocaleString('en-IN')} for the next auction session!`
      );
    } catch (err: any) {
      setSetupError(err.message || 'Failed to update Initial Purse Per Team.');
    } finally {
      setIsSavingGlobalPurse(false);
    }
  };

  // Handle open edit team modal
  const handleOpenEditModal = (team: Team) => {
    setEditingTeam(team);
    setEditTeamName(team.name);
    setEditCaptainName(team.captainName);
    setEditCaptainRole(team.captainRole);
    setEditError(null);
  };

  // Handle save team modifications
  const handleSaveTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTeam) return;

    if (!isAdmin) {
      setEditError('Administrator authorization required. Non-admin users cannot edit team information.');
      return;
    }

    const trimmedName = editTeamName.trim();
    const trimmedCaptain = editCaptainName.trim();

    if (!trimmedName) {
      setEditError('Team name cannot be empty.');
      return;
    }

    if (!trimmedCaptain) {
      setEditError('Captain name cannot be empty.');
      return;
    }

    // Check duplicate team name (case-insensitive, ignoring surrounding whitespace, excluding current team)
    const isDuplicate = state.teams.some(
      (t) =>
        t.id !== editingTeam.id &&
        t.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );

    if (isDuplicate) {
      setEditError(`A team named "${trimmedName}" already exists. Please enter a unique franchise name.`);
      return;
    }

    const dupCaptainTeam = state.teams.find(
      (t) =>
        t.id !== editingTeam.id &&
        t.captainName.trim().toLowerCase() === trimmedCaptain.toLowerCase()
    );
    if (dupCaptainTeam) {
      setEditError(
        `Captain "${trimmedCaptain}" is already leading ${dupCaptainTeam.name}. Please enter a unique captain name.`
      );
      return;
    }

    const dupStagedPlayer = stagingPlayers.find(
      (p) => p.name.trim().toLowerCase() === trimmedCaptain.toLowerCase()
    );
    if (dupStagedPlayer) {
      setEditError(
        `"${trimmedCaptain}" is already listed in the staged player roster. Please remove the staged player first or enter a unique captain name.`
      );
      return;
    }

    setIsSavingTeam(true);
    setEditError(null);

    try {
      const res = await teamService.updateTeamInDatabase({
        teamId: editingTeam.id,
        name: trimmedName,
        captainName: trimmedCaptain,
        captainRole: editCaptainRole,
        accessToken: session?.accessToken,
      });

      if (!res.success) {
        setEditError(res.error || 'Failed to update team details.');
        return;
      }

      await refreshData();
      showToast(`Team "${trimmedName}" updated successfully!`);
      setEditingTeam(null);
    } catch (err: any) {
      setEditError(err.message || 'Failed to update team details.');
    } finally {
      setIsSavingTeam(false);
    }
  };

  // New player form state
  const [newPlayerName, setNewPlayerName] = useState('');
  const [newPlayerRole, setNewPlayerRole] = useState<PlayerRole>('Forward');
  const [newPlayerPool, setNewPlayerPool] = useState<PlayerPool>('Pool A');
  const [newPlayerPhotoFile, setNewPlayerPhotoFile] = useState<File | null>(null);
  const [newPlayerPhotoPreview, setNewPlayerPhotoPreview] = useState<string | null>(null);

  // Persist pool base prices to PostgreSQL
  const handleSavePoolPrices = async () => {
    const priceA = parseInt(poolAPriceInput.replace(/,/g, ''), 10);
    const priceB = parseInt(poolBPriceInput.replace(/,/g, ''), 10);
    if (isNaN(priceA) || priceA < 0 || isNaN(priceB) || priceB < 0) {
      setSetupError('Please enter valid non-negative numbers for Pool A and Pool B base prices.');
      return;
    }

    setIsSavingPools(true);
    setSetupError(null);
    try {
      const cfgA = poolConfigs.find((c) => c.pool_name === 'Pool A');
      const cfgB = poolConfigs.find((c) => c.pool_name === 'Pool B');
      const cfgUnsold = poolConfigs.find((c) => c.pool_name === 'Unsold Final');

      await updatePoolConfigurations([
        {
          poolName: 'Pool A',
          basePrice: priceA,
          minBidIncrement: cfgA ? Number(cfgA.min_bid_increment) : 500,
        },
        {
          poolName: 'Pool B',
          basePrice: priceB,
          minBidIncrement: cfgB ? Number(cfgB.min_bid_increment) : 500,
        },
        {
          poolName: 'Unsold Final',
          basePrice: cfgUnsold ? Number(cfgUnsold.base_price) : priceB,
          minBidIncrement: cfgUnsold ? Number(cfgUnsold.min_bid_increment) : 500,
        },
      ]);
      showToast('Pool base prices saved to database!');
    } catch (err: any) {
      setSetupError(err.message || 'Failed to save pool configurations.');
    } finally {
      setIsSavingPools(false);
    }
  };

  const findDuplicatePlayerPrompt = (
    candidateName: string,
    excludeStagingId?: string
  ): string | null => {
    const trimmed = candidateName.trim();
    const normalized = trimmed.toLowerCase();

    const dupStaged = stagingPlayers.find(
      (p) => p.id !== excludeStagingId && p.name.trim().toLowerCase() === normalized
    );
    if (dupStaged) {
      return `Duplicate name: "${trimmed}" already exists in the staged player list. Please enter a unique name.`;
    }

    const dupCaptainTeam = state.teams.find(
      (t) => t.captainName.trim().toLowerCase() === normalized
    );
    if (dupCaptainTeam) {
      return `Duplicate name: "${trimmed}" is already assigned as Captain of ${dupCaptainTeam.name}. Please enter a unique name.`;
    }

    const dupRetained = retainedPlayers.find(
      (p) => p.name.trim().toLowerCase() === normalized
    );
    if (dupRetained) {
      return `Duplicate name: "${trimmed}" is already registered as a Retained Player. Please enter a unique name.`;
    }

    return null;
  };

  const handleAddPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newPlayerName.trim();
    if (!trimmedName) return;

    const dupMsg = findDuplicatePlayerPrompt(trimmedName);
    if (dupMsg) {
      setPlayerModalError(dupMsg);
      return;
    }

    setIsSavingPlayer(true);
    setPlayerModalError(null);
    let createdPlayerId: string | null = null;
    let uploadedPath: string | null = null;

    try {
      const created = await createPlayer({
        name: trimmedName,
        role: newPlayerRole,
        roleDetail: `${newPlayerRole} (${newPlayerRole.slice(0, 3).toUpperCase()})`,
        pool: newPlayerPool,
      });

      createdPlayerId = created?.id || null;

      if (newPlayerPhotoFile && createdPlayerId) {
        uploadedPath = await uploadPlayerPhoto(createdPlayerId, newPlayerPhotoFile);
        await updatePlayer(createdPlayerId, { photoPath: uploadedPath });
      }

      setNewPlayerName('');
      setNewPlayerPhotoFile(null);
      setNewPlayerPhotoPreview(null);
      setShowAddPlayerModal(false);
      showToast('Player registered in database!');
    } catch (err: any) {
      // Roll back partial state so no orphaned Storage object or half-created player remains
      if (uploadedPath) {
        await deletePlayerPhoto(uploadedPath);
      }
      if (createdPlayerId) {
        await deletePlayer(createdPlayerId).catch(() => {});
      }
      setPlayerModalError(sanitizeUserFacingError(err, 'Failed to add player. Please try again.'));
    } finally {
      setIsSavingPlayer(false);
    }
  };

  const handleOpenEditPlayer = (player: Player) => {
    setEditingPlayer(player);
    setEditPlayerName(player.name);
    setEditPlayerRole(player.role);
    setEditPlayerPool(player.pool);
    setEditPlayerPhotoFile(null);
    setEditPlayerPhotoPreview(player.photoUrl || null);
    setPlayerModalError(null);
  };

  const handleSaveEditPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlayer || !editPlayerName.trim()) return;

    const dupMsg = findDuplicatePlayerPrompt(editPlayerName.trim(), editingPlayer.id);
    if (dupMsg) {
      setPlayerModalError(dupMsg);
      return;
    }

    setIsSavingPlayer(true);
    setPlayerModalError(null);
    const oldPhotoPath = editingPlayer.photoPath || null;
    let newPhotoPath: string | null = null;

    try {
      const updatePayload: Partial<{
        name: string;
        role: PlayerRole;
        pool: PlayerPool;
        roleDetail: string;
        photoUrl: string | null;
        photoPath: string | null;
      }> = {
        name: editPlayerName.trim(),
        role: editPlayerRole,
        roleDetail: `${editPlayerRole} (${editPlayerRole.slice(0, 3).toUpperCase()})`,
        pool: editPlayerPool,
      };

      if (editPlayerPhotoFile) {
        // Upload new image first, update DB reference, then delete old object
        newPhotoPath = await uploadPlayerPhoto(editingPlayer.id, editPlayerPhotoFile);
        updatePayload.photoPath = newPhotoPath;
        updatePayload.photoUrl = null;
      } else if (editPlayerPhotoPreview === null && (oldPhotoPath || editingPlayer.photoUrl)) {
        // Explicit removal
        updatePayload.photoPath = null;
        updatePayload.photoUrl = null;
      }

      await updatePlayer(editingPlayer.id, updatePayload);

      // Delete old Storage object ONLY after DB update succeeds
      if (oldPhotoPath && (newPhotoPath || editPlayerPhotoPreview === null)) {
        await deletePlayerPhoto(oldPhotoPath);
      }

      setEditingPlayer(null);
      setEditPlayerPhotoFile(null);
      setEditPlayerPhotoPreview(null);
      showToast(`Player "${editPlayerName.trim()}" updated!`);
    } catch (err: any) {
      // Clean up newly uploaded file if DB update failed
      if (newPhotoPath) {
        await deletePlayerPhoto(newPhotoPath);
      }
      setPlayerModalError(sanitizeUserFacingError(err, 'Failed to update player. Please try again.'));
    } finally {
      setIsSavingPlayer(false);
    }
  };

  const handlePoolChange = async (playerId: string, pool: PlayerPool) => {
    setSetupError(null);
    try {
      await updatePlayer(playerId, { pool });
      showToast(`Player moved to ${pool}.`);
    } catch (err: any) {
      setSetupError(sanitizeUserFacingError(err, 'Failed to update player pool.'));
    }
  };

  const handleConfirmDeletePlayer = async () => {
    if (!deletingPlayer || isDeletingPlayer) return;
    setIsDeletingPlayer(true);
    setSetupError(null);
    try {
      await deletePlayer(deletingPlayer.id);
      showToast(`Removed "${deletingPlayer.name}" from catalog.`);
      setDeletingPlayer(null);
    } catch (err: any) {
      setSetupError(err.message || 'Failed to remove player.');
      setDeletingPlayer(null);
    } finally {
      setIsDeletingPlayer(false);
    }
  };

  const handleStartAuction = async () => {
    if (isStartingSession) return;
    setIsStartingSession(true);
    setSetupError(null);
    try {
      await createAndStartNewSession({
        title: sessionTitleInput.trim() || undefined,
      });
      setShowStartModal(false);
      navigate('/live');
    } catch (err: any) {
      setSetupError(sanitizeUserFacingError(err, 'Failed to start new auction session.'));
      setShowStartModal(false);
    } finally {
      setIsStartingSession(false);
    }
  };

  const handleConfirmEmergencyReset = async () => {
    if (isEmergencyResetting) return;
    setIsEmergencyResetting(true);
    setSetupError(null);
    try {
      const res = await emergencyRemoveStagedPlayers();
      setShowEmergencyResetModal(false);
      showToast(
        `Emergency reset complete: ${res.deletedCount} staged player(s) removed; ${res.preservedProtectedCount} protected player(s) preserved.`
      );
    } catch (err: any) {
      setSetupError(err.message || 'Failed to remove staged players.');
      setShowEmergencyResetModal(false);
    } finally {
      setIsEmergencyResetting(false);
    }
  };

  const auctionablePlayers = stagingPlayers;

  const filteredPlayers = auctionablePlayers.filter((p) => {
    const matchesFilter = playerFilter === 'All' || p.pool === playerFilter;
    const matchesQuery =
      searchQuery.trim() === '' ||
      p.name.toLowerCase().includes(searchQuery.toLowerCase().trim());
    return matchesFilter && matchesQuery;
  });

  const poolACount = auctionablePlayers.filter((p) => p.pool === 'Pool A').length;
  const poolBCount = auctionablePlayers.filter((p) => p.pool === 'Pool B').length;

  return (
    <main className="w-full pt-20 pb-16 flex-1 bg-[#101418]">
      <div className="w-full max-w-7xl mx-auto px-4 md:px-6 flex flex-col gap-8">

        {/* TITLE SECTION + TOP-RIGHT AUCTION CONTROL PANEL */}
        <div className="border-b border-[#242B33] pb-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-4xl md:text-5xl font-extrabold uppercase text-[#F4F5F0] tracking-tight">
              Auction Setup
            </h1>
            <p className="font-body text-[#8E98A5] text-base md:text-lg mt-1">
              Configure participating teams, player pools, and base prices before launching
              the auction.
            </p>
          </div>

          {/* Compact Top-Right Control Panel: Session Name + Start Auction */}
          <div className="bg-[#181E24] border border-[#343D48] rounded-xl p-3 sm:p-3.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0 shadow-lg">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="auction-session-name"
                className="font-mono text-[10px] uppercase tracking-wider text-[#8E98A5] font-semibold"
              >
                Auction Session Name
              </label>
              <input
                id="auction-session-name"
                type="text"
                disabled={isStartingSession}
                value={sessionTitleInput}
                onChange={(e) => setSessionTitleInput(e.target.value)}
                placeholder="e.g. OSL Season 2026"
                className="w-52 sm:w-56 bg-[#101418] px-3 py-1.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] font-mono text-sm font-bold text-[#F4F5F0] placeholder-[#525D6A] focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="hidden sm:block w-px h-10 bg-[#343D48]" />

            <button
              type="button"
              onClick={() => setShowStartModal(true)}
              className="px-6 py-2.5 rounded-lg bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] font-display text-lg font-bold uppercase tracking-tight shadow-[0_0_18px_rgba(199,243,107,0.25)] transition-all flex items-center justify-center gap-2 shrink-0"
            >
              <span className="material-symbols-outlined text-[20px]">play_circle</span>
              <span>Start Auction</span>
            </button>
          </div>
        </div>

        {/* SECTION A: DYNAMIC TEAM CONFIGURATION */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="w-2.5 h-2.5 rounded-full bg-[#C7F36B]"></span>
              <h2 className="font-display text-2xl font-bold uppercase tracking-tight text-[#F4F5F0]">
                Participating Teams
              </h2>
              <span className="font-mono text-xs text-[#8E98A5] bg-[#181E24] px-2 py-0.5 rounded border border-[#242B33]">
                {state.teams.length} {state.teams.length === 1 ? 'Team' : 'Teams'}
              </span>
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-xs font-mono text-[#8E98A5]">
                Setup target: ₹ {setupInitialPurse.toLocaleString('en-IN')} per club
              </span>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setNewTeamName('');
                    setNewTeamShortCode('');
                    setNewTeamCaptainName('');
                    setNewTeamCaptainRole('Forward');
                    setNewTeamLogoFile(null);
                    setNewTeamLogoPreview(null);
                    setAddTeamError(null);
                    setShowAddTeamModal(true);
                  }}
                  className="px-3.5 py-1.5 rounded bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] text-xs font-mono font-bold uppercase flex items-center gap-1.5 transition-colors"
                >
                  <span className="material-symbols-outlined text-[16px]">add_circle</span>
                  <span>Add Team</span>
                </button>
              )}
            </div>
          </div>

          <div className={`grid ${getResponsiveTeamGridClass(state.teams.length)} gap-3.5`}>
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
                        TEAM {String(idx + 1).padStart(2, '0')}
                      </span>
                      <div className="flex items-center gap-1">
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#101418] text-[#C7F36B] border border-[#343D48]">
                          {deriveTeamShortCode(team.name, team.shortCode)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleOpenEditModal(team)}
                          className="p-1 rounded bg-[#101418] hover:bg-[#1E252D] hover:border-[#C7F36B]/60 border border-[#343D48] text-[#8E98A5] hover:text-[#C7F36B] transition-colors"
                          title={`Edit ${team.name} details`}
                          aria-label={`Edit ${team.name} details`}
                        >
                          <span className="material-symbols-outlined text-[15px]">edit</span>
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => setRemovingTeam(team)}
                            className="p-1 rounded bg-[#101418] hover:bg-red-500/15 hover:border-red-500/50 border border-[#343D48] text-[#8E98A5] hover:text-red-400 transition-colors"
                            title={`Remove ${team.name}`}
                            aria-label={`Remove ${team.name}`}
                          >
                            <span className="material-symbols-outlined text-[15px]">delete</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Dedicated Team Logo & Identity */}
                    <div className="flex items-center gap-3 mb-2">
                      <TeamLogo
                        logoUrl={team.logoUrl}
                        teamName={team.name}
                        shortCode={team.shortCode}
                        sizeClass="w-12 h-12"
                        textClass="text-xs"
                      />
                      <h3 className="font-display text-lg font-bold uppercase text-[#F4F5F0] leading-tight line-clamp-2">
                        {team.name}
                      </h3>
                    </div>

                    {/* Team Logo Upload / Replace / Remove Controls */}
                    {isAdmin && (
                      <div className="mb-2.5 flex items-center gap-1.5">
                        <label
                          className={`flex-1 px-2 py-1 rounded bg-[#101418] hover:bg-[#1E252D] border border-[#343D48] hover:border-[#C7F36B]/60 text-[10px] font-mono font-bold text-[#F4F5F0] hover:text-[#C7F36B] transition-colors flex items-center justify-center gap-1 cursor-pointer ${
                            uploadingLogoTeamId === team.id ? 'opacity-50 pointer-events-none' : ''
                          }`}
                        >
                          <span className="material-symbols-outlined text-[13px]">shield</span>
                          <span>
                            {uploadingLogoTeamId === team.id
                              ? 'Saving...'
                              : team.logoUrl
                              ? 'Replace Logo'
                              : 'Upload Logo'}
                          </span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleTeamLogoUpload(team, file);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {team.logoUrl && (
                          <button
                            type="button"
                            disabled={uploadingLogoTeamId === team.id}
                            onClick={() => handleTeamLogoRemove(team)}
                            title={`Remove logo for ${team.name}`}
                            className="px-2 py-1 rounded bg-[#101418] hover:bg-red-500/15 border border-[#343D48] hover:border-red-500/50 text-[10px] font-mono font-bold text-[#8E98A5] hover:text-red-400 transition-colors disabled:opacity-50"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    )}

                    <div className="mt-2 flex items-center gap-2.5 bg-[#181E24] px-2.5 py-2 rounded border border-[#343D48]/70">
                      {team.captainPhotoUrl ? (
                        <img
                          src={team.captainPhotoUrl}
                          alt={team.captainName}
                          className="w-9 h-9 rounded-full object-cover object-top border border-[#C7F36B]/50 shrink-0"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-[#101418] border border-[#343D48] flex items-center justify-center font-display text-xs font-bold text-[#C7F36B] shrink-0">
                          {team.captainName.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div className="flex flex-col min-w-0">
                        <span className="text-[11px] font-mono text-[#8E98A5] uppercase leading-none">
                          Captain
                        </span>
                        <span className="text-xs font-medium text-[#F4F5F0] leading-tight truncate">
                          {team.captainName}{' '}
                          <span className="text-[#8E98A5] text-[11px]">
                            ({roleAbbr})
                          </span>
                        </span>
                      </div>
                    </div>
                    <div className="mt-2 flex items-center gap-1.5">
                      <label
                        className={`flex-1 px-2 py-1 rounded bg-[#101418] hover:bg-[#1E252D] border border-[#343D48] hover:border-[#C7F36B]/60 text-[11px] font-mono font-bold text-[#F4F5F0] hover:text-[#C7F36B] transition-colors flex items-center justify-center gap-1 cursor-pointer ${
                          uploadingCaptainTeamId === team.id ? 'opacity-50 pointer-events-none' : ''
                        }`}
                      >
                        <span className="material-symbols-outlined text-[14px]">photo_camera</span>
                        <span>
                          {uploadingCaptainTeamId === team.id
                            ? 'Uploading...'
                            : team.captainPhotoUrl
                            ? 'Replace Photo'
                            : 'Captain Photo'}
                        </span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleCaptainPhotoUpload(team, file);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => handleOpenProvisionModal(team)}
                        className="px-2 py-1 rounded bg-[#101418] hover:bg-[#1E252D] border border-[#343D48] hover:border-[#C7F36B]/60 text-[11px] font-mono font-bold text-[#8E98A5] hover:text-[#C7F36B] transition-colors flex items-center gap-1"
                        title={
                          captainAccounts[team.id]?.provisioned
                            ? `Captain login active (${captainAccounts[team.id]?.email})`
                            : 'Configure captain login credentials'
                        }
                      >
                        <span className="material-symbols-outlined text-[14px]">
                          {captainAccounts[team.id]?.provisioned ? 'key' : 'person_add'}
                        </span>
                        <span>{captainAccounts[team.id]?.provisioned ? 'Account' : 'Login'}</span>
                      </button>
                    </div>
                  </div>
                  <div>
                    <div className="mt-3 pt-3 border-t border-[#343D48]/70 flex items-center justify-between">
                      <span className="font-mono text-xs text-[#8E98A5]">NEXT SESSION PURSE</span>
                      <span className="font-mono text-sm font-bold text-[#C7F36B]">
                        ₹ {setupInitialPurse.toLocaleString('en-IN')}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {inactiveTeams.length > 0 && isAdmin && (
            <div className="bg-[#181E24] border border-[#343D48] rounded-lg p-4 mt-1">
              <div className="flex items-center justify-between mb-2.5">
                <span className="font-mono text-xs uppercase font-bold text-[#8E98A5]">
                  Excluded / Historical Teams ({inactiveTeams.length})
                </span>
                <span className="font-mono text-[11px] text-[#8E98A5]">
                  Preserved for past session records; excluded from future auctions
                </span>
              </div>
              <div className="flex flex-wrap gap-2.5">
                {inactiveTeams.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center gap-2.5 bg-[#101418] border border-[#343D48] rounded-lg px-3 py-2"
                  >
                    <TeamLogo
                      logoUrl={resolvePlayerPhotoUrl(t.logo_path, null)}
                      teamName={t.name}
                      shortCode={t.short_code}
                      sizeClass="w-8 h-8"
                      textClass="text-[10px]"
                    />
                    <div className="leading-tight">
                      <div className="font-display text-sm font-bold uppercase text-[#F4F5F0]">
                        {t.name}
                      </div>
                      <div className="font-mono text-[10px] text-[#8E98A5]">
                        Capt: {t.captain_name}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={restoringTeamId === t.id}
                      onClick={() => handleRestoreTeam(t)}
                      className="ml-1 px-2.5 py-1 rounded bg-[#242B33] hover:bg-[#2E3742] border border-[#343D48] hover:border-[#C7F36B]/60 text-[10px] font-mono font-bold uppercase text-[#C7F36B] transition-colors disabled:opacity-50"
                    >
                      {restoringTeamId === t.id ? '...' : 'Restore'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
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
            <button
              type="button"
              disabled={isSavingPools}
              onClick={handleSavePoolPrices}
              className="px-4 py-1.5 rounded bg-[#C7F36B] hover:bg-[#b8e75b] disabled:opacity-50 text-[#132200] text-xs font-mono font-bold uppercase flex items-center gap-1.5 transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">save</span>
              <span>{isSavingPools ? 'Saving...' : 'Save Pool Prices'}</span>
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Global Initial Purse Per Team Card */}
            <div className="bg-[#242B33] border border-[#343D48] rounded-lg p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono text-xs font-bold text-[#C7F36B] bg-[#101418] px-2 py-0.5 rounded border border-[#343D48]">
                    GLOBAL // ALL TEAMS
                  </span>
                  <span className="font-mono text-xs text-[#8E98A5]">Applies on Start</span>
                </div>
                <h3 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mt-2">
                  Initial Purse
                </h3>
              </div>
              <div className="bg-[#181E24] p-3 rounded border border-[#343D48] flex items-center justify-between gap-2">
                <div>
                  <label
                    className="block font-mono text-[11px] text-[#8E98A5] uppercase"
                    htmlFor="global-initial-purse"
                  >
                    Purse Per Team
                  </label>
                  <span className="text-xs text-[#8E98A5]">Uniform franchise budget</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="flex items-center gap-1 bg-[#101418] px-2.5 py-1.5 rounded border border-[#343D48] focus-within:border-[#C7F36B]">
                    <span className="font-mono font-bold text-[#C7F36B]">₹</span>
                    <input
                      className="w-24 bg-transparent font-mono text-base font-bold text-[#F4F5F0] focus:outline-none disabled:opacity-60"
                      id="global-initial-purse"
                      type="text"
                      disabled={isSavingGlobalPurse}
                      value={globalPurseInput}
                      onChange={(e) => setGlobalPurseInput(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isSavingGlobalPurse}
                    onClick={handleSaveGlobalPurse}
                    className="px-2.5 py-1.5 rounded bg-[#242B33] hover:bg-[#2E3742] border border-[#343D48] hover:border-[#C7F36B]/60 text-xs font-mono font-bold uppercase text-[#F4F5F0] hover:text-[#C7F36B] transition-colors disabled:opacity-40"
                  >
                    {isSavingGlobalPurse ? '...' : 'Save'}
                  </button>
                </div>
              </div>
            </div>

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
                    onChange={(e) => setPoolAPriceInput(e.target.value)}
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
                    onChange={(e) => setPoolBPriceInput(e.target.value)}
                  />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION B2: SQUAD COMPOSITION & PURSE PROTECTION */}
        <section className="flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#C7F36B]"></span>
              <h2 className="font-display text-2xl font-bold uppercase tracking-tight text-[#F4F5F0]">
                Squad Composition &amp; Purse Protection
              </h2>
              <span className="font-mono text-xs text-[#8E98A5] bg-[#181E24] px-2 py-0.5 rounded border border-[#242B33]">
                {activeSession && activeSession.status !== 'completed'
                  ? 'Active Session & Next Start'
                  : 'Next Auction Setup'}
              </span>
            </div>
            <button
              type="button"
              disabled={isSavingComposition}
              onClick={handleSaveSquadComposition}
              className="px-4 py-1.5 rounded bg-[#C7F36B] hover:bg-[#b8e75b] disabled:opacity-50 text-[#132200] text-xs font-mono font-bold uppercase flex items-center gap-1.5 transition-colors self-start sm:self-auto"
            >
              <span className="material-symbols-outlined text-[16px]">shield</span>
              <span>{isSavingComposition ? 'Saving...' : 'Save Squad Rules'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Minimum Squad Size */}
            <div className="bg-[#242B33] border border-[#343D48] rounded-lg p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono text-xs font-bold text-[#C7F36B] bg-[#101418] px-2 py-0.5 rounded border border-[#343D48]">
                    REQUIRED // &gt; 0
                  </span>
                  <span className="font-mono text-xs text-[#8E98A5]">Total Roster</span>
                </div>
                <h3 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mt-2">
                  Minimum Squad Size
                </h3>
                <p className="text-xs font-mono text-[#8E98A5] mt-1">
                  Includes captain, retained players, and auction-purchased players.
                </p>
              </div>
              <div className="bg-[#181E24] p-3 rounded border border-[#343D48] flex items-center justify-between gap-4">
                <label
                  className="font-mono text-[11px] text-[#8E98A5] uppercase"
                  htmlFor="min-squad-size"
                >
                  Players Per Team
                </label>
                <input
                  id="min-squad-size"
                  type="number"
                  min={1}
                  step={1}
                  disabled={isSavingComposition}
                  value={minSquadSizeInput}
                  onChange={(e) => setMinSquadSizeInput(e.target.value)}
                  className="w-24 bg-[#101418] px-3 py-1.5 rounded border border-[#343D48] focus:border-[#C7F36B] font-mono text-base font-bold text-[#F4F5F0] text-right focus:outline-none disabled:opacity-60"
                />
              </div>
            </div>

            {/* Minimum Players from Pool A (Optional) */}
            <div className="bg-[#242B33] border border-[#343D48] rounded-lg p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono text-xs font-bold text-[#F4F5F0] bg-[#101418] px-2 py-0.5 rounded border border-[#343D48]">
                    OPTIONAL // NULLABLE
                  </span>
                  <span className="font-mono text-xs text-[#8E98A5]">
                    {minPoolAInput.trim() === '' ? 'Disabled' : 'Active'}
                  </span>
                </div>
                <h3 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mt-2">
                  Minimum Players from Pool A
                </h3>
                <p className="text-xs font-mono text-[#8E98A5] mt-1">
                  Leave empty to disable Pool A minimum requirement completely.
                </p>
              </div>
              <div className="bg-[#181E24] p-3 rounded border border-[#343D48] flex items-center justify-between gap-4">
                <label
                  className="font-mono text-[11px] text-[#8E98A5] uppercase"
                  htmlFor="min-pool-a-players"
                >
                  {exactPoolAInput ? 'Exact Pool A' : 'Pool A Minimum'}
                </label>
                <input
                  id="min-pool-a-players"
                  type="number"
                  min={0}
                  step={1}
                  placeholder="Optional"
                  disabled={isSavingComposition}
                  value={minPoolAInput}
                  onChange={(e) => setMinPoolAInput(e.target.value)}
                  className="w-24 bg-[#101418] px-3 py-1.5 rounded border border-[#343D48] focus:border-[#C7F36B] font-mono text-base font-bold text-[#F4F5F0] placeholder-[#525D6A] text-right focus:outline-none disabled:opacity-60"
                />
              </div>
              <label className="flex items-center gap-2 text-[11px] font-mono text-[#F4F5F0] cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={isSavingComposition || minPoolAInput.trim() === ''}
                  checked={exactPoolAInput && minPoolAInput.trim() !== ''}
                  onChange={(e) => setExactPoolAInput(e.target.checked)}
                  className="accent-[#C7F36B] w-3.5 h-3.5"
                />
                <span>Enforce exact Pool A allocation (cap per team)</span>
              </label>
              {(() => {
                const parsedA = minPoolAInput.trim() === '' ? null : Number(minPoolAInput.trim());
                const feas = checkPoolAAllocationFeasibility({
                  exactPoolAAllocation: exactPoolAInput && parsedA !== null,
                  requiredPoolAPerTeam: parsedA !== null && Number.isInteger(parsedA) ? parsedA : null,
                  teamCount: state.teams.length,
                  totalPoolAPlayers: poolACount,
                });
                if (feas.feasible || !feas.message) return null;
                return (
                  <p className="text-[11px] font-mono text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded px-2.5 py-1.5 leading-snug">
                    {feas.message}
                  </p>
                );
              })()}
            </div>

            {/* Minimum Players from Pool B */}
            <div className="bg-[#242B33] border border-[#343D48] rounded-lg p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono text-xs font-bold text-[#C7F36B] bg-[#101418] px-2 py-0.5 rounded border border-[#343D48]">
                    REQUIRED // &gt;= 0
                  </span>
                  <span className="font-mono text-xs text-[#8E98A5]">Purse Reserve</span>
                </div>
                <h3 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mt-2">
                  Minimum Players from Pool B
                </h3>
                <p className="text-xs font-mono text-[#8E98A5] mt-1">
                  Minimum Pool B auction acquisitions protected at Pool B base price.
                </p>
              </div>
              <div className="bg-[#181E24] p-3 rounded border border-[#343D48] flex items-center justify-between gap-4">
                <label
                  className="font-mono text-[11px] text-[#8E98A5] uppercase"
                  htmlFor="min-pool-b-players"
                >
                  Pool B Minimum
                </label>
                <input
                  id="min-pool-b-players"
                  type="number"
                  min={0}
                  step={1}
                  disabled={isSavingComposition}
                  value={minPoolBInput}
                  onChange={(e) => setMinPoolBInput(e.target.value)}
                  className="w-24 bg-[#101418] px-3 py-1.5 rounded border border-[#343D48] focus:border-[#C7F36B] font-mono text-base font-bold text-[#F4F5F0] text-right focus:outline-none disabled:opacity-60"
                />
              </div>
            </div>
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
                {auctionablePlayers.length} Indexed
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowEmergencyResetModal(true)}
                className="px-3 py-1.5 rounded bg-red-500/10 hover:bg-red-500/20 border border-red-500/40 text-red-300 text-xs font-mono font-bold uppercase flex items-center gap-1.5 transition-colors"
              >
                <span className="material-symbols-outlined text-[16px]">delete_sweep</span>
                <span>Emergency Reset: Remove All Staged Players</span>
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
                  All ({auctionablePlayers.length})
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
                            handlePoolChange(player.id, e.target.value as PlayerPool)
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
                            onClick={() => handleOpenEditPlayer(player)}
                            className="p-1 hover:text-[#C7F36B] transition-colors"
                            title="Edit Player"
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              edit
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(player.hasProtectedHistory)}
                            onClick={() => setDeletingPlayer(player)}
                            className="p-1 hover:text-red-400 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                            title={
                              player.hasProtectedHistory
                                ? 'Protected: player has auction/squad history'
                                : 'Remove Player'
                            }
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
                Showing {filteredPlayers.length} of {auctionablePlayers.length} registered
                players
              </span>
              <span>
                Pool A: {poolACount} • Pool B: {poolBCount}
              </span>
            </div>
          </div>
        </section>

        {/* SECTION D: READINESS CHECKLIST */}
        <section className="bg-[#242B33] border border-[#343D48] rounded-xl p-6">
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
                  {state.teams.length} {state.teams.length === 1 ? 'Team' : 'Teams'} Configured{' '}
                  <span className="text-[#8E98A5] text-xs font-mono">
                    (₹{setupInitialPurse.toLocaleString('en-IN')} purse configured)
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
        </section>
      </div>

      {/* CONFIRMATION PROMPT MODAL */}
      <Modal
        isOpen={showStartModal}
        onClose={() => setShowStartModal(false)}
        maxWidthClass="max-w-md"
        ariaLabel="Start New Auction Session"
        disableClose={isStartingSession}
      >
        <div className="p-6">
          <h4 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mb-2">
            Start New Auction Session?
          </h4>
          <p className="text-sm text-[#8E98A5] mb-5 leading-relaxed">
            Are you sure you want to start a new auction session with the current setup? This will terminate the previous active auction session, if one exists, and initialize a new session.
          </p>
          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={isStartingSession}
              onClick={() => setShowStartModal(false)}
              className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isStartingSession}
              onClick={handleStartAuction}
              className="px-5 py-2 rounded bg-[#C7F36B] hover:bg-[#b8e75b] disabled:opacity-50 text-[#132200] text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
            >
              {isStartingSession ? 'Starting...' : 'Start New Auction'}
            </button>
          </div>
        </div>
      </Modal>

      {/* CONFIRM DELETE INDIVIDUAL PLAYER MODAL */}
      <Modal
        isOpen={Boolean(deletingPlayer)}
        onClose={() => setDeletingPlayer(null)}
        maxWidthClass="max-w-md"
        ariaLabel="Confirm Delete Player"
        disableClose={isDeletingPlayer}
      >
        {deletingPlayer && (
          <div className="p-6">
            <h4 className="font-display text-2xl font-bold uppercase text-red-300 mb-2">
              Delete Staged Player?
            </h4>
            <p className="text-sm text-[#8E98A5] mb-5 leading-relaxed">
              Are you sure you want to permanently remove{' '}
              <strong className="text-[#F4F5F0]">{deletingPlayer.name}</strong> ({deletingPlayer.role} • {deletingPlayer.pool}) from the staged roster?
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isDeletingPlayer}
                onClick={() => setDeletingPlayer(null)}
                className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingPlayer}
                onClick={handleConfirmDeletePlayer}
                className="px-5 py-2 rounded bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
              >
                {isDeletingPlayer ? 'Deleting...' : 'Delete Player'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* EMERGENCY RESET MODAL */}
      <Modal
        isOpen={showEmergencyResetModal}
        onClose={() => setShowEmergencyResetModal(false)}
        maxWidthClass="max-w-md"
        ariaLabel="Emergency Reset Staged Players"
        disableClose={isEmergencyResetting}
      >
        <div className="p-6">
          <div className="flex items-center gap-2.5 mb-3">
            <span className="material-symbols-outlined text-2xl text-red-400">warning</span>
            <h4 className="font-display text-2xl font-bold uppercase text-red-300">
              Emergency Reset: Remove Staged Players?
            </h4>
          </div>
          <p className="text-sm text-[#8E98A5] mb-4 leading-relaxed">
            This will permanently delete all eligible unauctioned staged players so you can re-enter the auction pool from scratch.
          </p>
          <div className="bg-[#181E24] border border-[#343D48] rounded-lg p-3 mb-5 text-xs font-mono text-[#8E98A5] space-y-1">
            <div className="text-[#C7F36B] font-bold">PROTECTED &amp; PRESERVED:</div>
            <div>• All team captains</div>
            <div>• All retained players</div>
            <div>• All players with sold/unsold lot or squad history</div>
          </div>
          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={isEmergencyResetting}
              onClick={() => setShowEmergencyResetModal(false)}
              className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isEmergencyResetting}
              onClick={handleConfirmEmergencyReset}
              className="px-5 py-2 rounded bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
            >
              {isEmergencyResetting ? 'Removing...' : 'Confirm Remove All Staged'}
            </button>
          </div>
        </div>
      </Modal>

      {/* ADD PLAYER MODAL */}
      <Modal
        isOpen={showAddPlayerModal}
        onClose={() => {
          setShowAddPlayerModal(false);
          setPlayerModalError(null);
        }}
        maxWidthClass="max-w-md"
        ariaLabel="Add New Player"
        disableClose={isSavingPlayer}
      >
        <div className="p-6 overflow-y-auto custom-scrollbar">
          <h4 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mb-4">
            Add New Player
          </h4>
          {playerModalError && (
            <div className="mb-4 bg-red-500/10 border border-red-500/40 rounded-lg p-3 text-red-300 text-xs font-mono flex items-center gap-2">
              <span className="material-symbols-outlined text-sm text-red-400">error</span>
              <span>{playerModalError}</span>
            </div>
          )}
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
            <PlayerPhotoField
              previewUrl={newPlayerPhotoPreview}
              onSelectFile={(file, preview) => {
                setNewPlayerPhotoFile(file);
                setNewPlayerPhotoPreview(preview);
              }}
              disabled={isSavingPlayer}
            />
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={isSavingPlayer}
                onClick={() => setShowAddPlayerModal(false)}
                className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingPlayer}
                className="px-5 py-2 rounded bg-[#C7F36B] hover:bg-[#b8e75b] disabled:opacity-50 text-[#132200] text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
              >
                {isSavingPlayer ? 'Saving...' : 'Save Player'}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* EDIT PLAYER MODAL (Unified 4-field layout matching Add New Player) */}
      <Modal
        isOpen={Boolean(editingPlayer)}
        onClose={() => {
          setEditingPlayer(null);
          setPlayerModalError(null);
        }}
        maxWidthClass="max-w-md"
        ariaLabel="Edit Player"
        disableClose={isSavingPlayer}
      >
        {editingPlayer && (
          <div className="p-6 overflow-y-auto custom-scrollbar">
            <h4 className="font-display text-2xl font-bold uppercase text-[#F4F5F0] mb-4">
              Edit Player
            </h4>
            {playerModalError && (
              <div className="mb-4 bg-red-500/10 border border-red-500/40 rounded-lg p-3 text-red-300 text-xs font-mono flex items-center gap-2">
                <span className="material-symbols-outlined text-sm text-red-400">error</span>
                <span>{playerModalError}</span>
              </div>
            )}
            <form onSubmit={handleSaveEditPlayer} className="space-y-4">
              <div>
                <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1">
                  Player Name
                </label>
                <input
                  required
                  type="text"
                  value={editPlayerName}
                  onChange={(e) => setEditPlayerName(e.target.value)}
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3 py-2 rounded border border-[#343D48] focus:border-[#C7F36B] focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1">
                    Position / Role
                  </label>
                  <select
                    value={editPlayerRole}
                    onChange={(e) => setEditPlayerRole(e.target.value as PlayerRole)}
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
                    value={editPlayerPool}
                    onChange={(e) => setEditPlayerPool(e.target.value as PlayerPool)}
                    className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3 py-2 rounded border border-[#343D48] focus:outline-none"
                  >
                    <option value="Pool A">Pool A</option>
                    <option value="Pool B">Pool B</option>
                  </select>
                </div>
              </div>
              <PlayerPhotoField
                previewUrl={editPlayerPhotoPreview}
                onSelectFile={(file, preview) => {
                  setEditPlayerPhotoFile(file);
                  setEditPlayerPhotoPreview(preview);
                }}
                disabled={isSavingPlayer}
              />
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={isSavingPlayer}
                  onClick={() => setEditingPlayer(null)}
                  className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingPlayer}
                  className="px-5 py-2 rounded bg-[#C7F36B] hover:bg-[#b8e75b] disabled:opacity-50 text-[#132200] text-sm font-bold transition-all duration-150 active:scale-95 shadow-md"
                >
                  {isSavingPlayer ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        )}
      </Modal>

      {/* EDIT TEAM MODAL */}
      <Modal
        isOpen={Boolean(editingTeam)}
        onClose={() => setEditingTeam(null)}
        maxWidthClass="max-w-lg"
        ariaLabel="Edit Team Details"
        disableClose={isSavingTeam}
      >
        {editingTeam && (
          <div className="p-6 overflow-y-auto custom-scrollbar">
            <div className="flex items-center justify-between pb-3 border-b border-[#343D48] mb-4">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[#C7F36B]">edit_note</span>
                <h4 className="font-display text-2xl font-bold uppercase text-[#F4F5F0]">
                  Edit Team Details
                </h4>
              </div>
              <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#101418] text-[#C7F36B] border border-[#343D48]">
                {deriveTeamShortCode(editTeamName || editingTeam.name, editingTeam.shortCode)}
              </span>
            </div>

            {editError && (
              <div className="mb-4 bg-red-500/10 border border-red-500/40 rounded-lg p-3 text-red-300 text-xs font-mono flex items-center gap-2">
                <span className="material-symbols-outlined text-sm text-red-400">error</span>
                <span>{editError}</span>
              </div>
            )}

            <form onSubmit={handleSaveTeam} className="space-y-4">
              <div>
                <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                  Team Name <span className="text-[#C7F36B]">*</span>
                </label>
                <input
                  required
                  type="text"
                  value={editTeamName}
                  onChange={(e) => {
                    setEditTeamName(e.target.value);
                    if (editError) setEditError(null);
                  }}
                  placeholder="e.g. Ongole Guardians"
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none font-medium"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                    Captain Name <span className="text-[#C7F36B]">*</span>
                  </label>
                  <input
                    required
                    type="text"
                    value={editCaptainName}
                    onChange={(e) => {
                      setEditCaptainName(e.target.value);
                      if (editError) setEditError(null);
                    }}
                    placeholder="e.g. Akhil"
                    className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none font-medium"
                  />
                </div>

                <div>
                  <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                    Captain Position <span className="text-[#C7F36B]">*</span>
                  </label>
                  <select
                    value={editCaptainRole}
                    onChange={(e) => setEditCaptainRole(e.target.value as PlayerRole)}
                    className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none font-medium cursor-pointer"
                  >
                    <option value="Forward">Forward</option>
                    <option value="Midfielder">Midfielder</option>
                    <option value="Defender">Defender</option>
                    <option value="Goalkeeper">Goalkeeper</option>
                  </select>
                </div>
              </div>

              {/* Read-Only Global Starting Purse Display */}
              <div className="bg-[#181E24] p-3 rounded-lg border border-[#343D48] flex items-center justify-between">
                <div>
                  <span className="font-mono text-xs text-[#8E98A5] block">STARTING PURSE (GLOBAL)</span>
                  <span className="text-[11px] font-mono text-[#8E98A5]/80">Configured uniformly in Auction Setup</span>
                </div>
                <span className="font-mono text-sm font-bold text-[#C7F36B]">
                  ₹ {editingTeam.initialPurse.toLocaleString('en-IN')}
                </span>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#343D48]">
                <button
                  type="button"
                  disabled={isSavingTeam}
                  onClick={() => setEditingTeam(null)}
                  className="px-4 py-2 rounded-lg bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingTeam}
                  className="px-5 py-2 rounded-lg bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] text-sm font-bold transition-all duration-150 active:scale-95 shadow-md flex items-center gap-2 disabled:opacity-50"
                >
                  {isSavingTeam ? (
                    <>
                      <span className="material-symbols-outlined text-base animate-spin">progress_activity</span>
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <span className="material-symbols-outlined text-base">save</span>
                      <span>Save Changes</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        )}
      </Modal>

      {/* ADD TEAM MODAL */}
      <Modal
        isOpen={showAddTeamModal}
        onClose={() => !isCreatingTeam && setShowAddTeamModal(false)}
        maxWidthClass="max-w-lg"
        ariaLabel="Add New Team"
        disableClose={isCreatingTeam}
      >
        <div className="p-6 overflow-y-auto custom-scrollbar">
          <div className="flex items-center justify-between pb-3 border-b border-[#343D48] mb-4">
            <h4 className="font-display text-2xl font-bold uppercase text-[#F4F5F0]">
              Add Participating Team
            </h4>
          </div>
          {addTeamError && (
            <div className="mb-4 bg-red-500/10 border border-red-500/40 rounded-lg p-3 text-red-300 text-xs font-mono flex items-center gap-2">
              <span className="material-symbols-outlined text-sm text-red-400">error</span>
              <span>{addTeamError}</span>
            </div>
          )}
          <form onSubmit={handleCreateTeam} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                  Team Name <span className="text-[#C7F36B]">*</span>
                </label>
                <input
                  required
                  type="text"
                  value={newTeamName}
                  onChange={(e) => setNewTeamName(e.target.value)}
                  placeholder="e.g. Ongole Strikers"
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                  Short Code
                </label>
                <input
                  type="text"
                  maxLength={6}
                  value={newTeamShortCode}
                  onChange={(e) => setNewTeamShortCode(e.target.value.toUpperCase())}
                  placeholder="OSL"
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none font-mono uppercase"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                  Captain Name <span className="text-[#C7F36B]">*</span>
                </label>
                <input
                  required
                  type="text"
                  value={newTeamCaptainName}
                  onChange={(e) => setNewTeamCaptainName(e.target.value)}
                  placeholder="e.g. R. Kiran"
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                  Captain Position <span className="text-[#C7F36B]">*</span>
                </label>
                <select
                  value={newTeamCaptainRole}
                  onChange={(e) => setNewTeamCaptainRole(e.target.value as PlayerRole)}
                  className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none"
                >
                  <option value="Forward">Forward</option>
                  <option value="Midfielder">Midfielder</option>
                  <option value="Defender">Defender</option>
                  <option value="Goalkeeper">Goalkeeper</option>
                </select>
              </div>
            </div>
            <PlayerPhotoField
              label="Team Logo (Optional, JPEG/PNG/WebP)"
              variant="logo"
              previewUrl={newTeamLogoPreview}
              onSelectFile={(file, preview) => {
                setNewTeamLogoFile(file);
                setNewTeamLogoPreview(preview);
              }}
              disabled={isCreatingTeam}
            />
            <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#343D48]">
              <button
                type="button"
                disabled={isCreatingTeam}
                onClick={() => setShowAddTeamModal(false)}
                className="px-4 py-2 rounded-lg bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isCreatingTeam}
                className="px-5 py-2 rounded-lg bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] text-sm font-bold disabled:opacity-50"
              >
                {isCreatingTeam ? 'Adding...' : 'Add Team'}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* CONFIRM REMOVE TEAM MODAL */}
      <Modal
        isOpen={Boolean(removingTeam)}
        onClose={() => !isRemovingTeam && setRemovingTeam(null)}
        maxWidthClass="max-w-md"
        ariaLabel="Remove Participating Team"
        disableClose={isRemovingTeam}
      >
        {removingTeam && (
          <div className="p-6">
            <h4 className="font-display text-2xl font-bold uppercase text-red-300 mb-2">
              Remove {removingTeam.name}?
            </h4>
            <p className="text-sm text-[#8E98A5] mb-5 leading-relaxed">
              This will remove <strong className="text-[#F4F5F0]">{removingTeam.name}</strong> from upcoming auction participation. If the team has historical auction bids, squads, or accounts, its records will be safely preserved and excluded from future sessions. Removal is blocked if the team is currently in an active live/paused auction.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isRemovingTeam}
                onClick={() => setRemovingTeam(null)}
                className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRemovingTeam}
                onClick={handleConfirmRemoveTeam}
                className="px-5 py-2 rounded bg-red-600 hover:bg-red-500 text-white text-sm font-bold disabled:opacity-50"
              >
                {isRemovingTeam ? 'Removing...' : 'Confirm Remove'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* CAPTAIN ACCOUNT PROVISIONING MODAL */}
      <Modal
        isOpen={Boolean(provisioningTeam)}
        onClose={() => !isProvisioningCaptain && setProvisioningTeam(null)}
        ariaLabel="Captain Portal Account"
        maxWidthClass="max-w-md"
        disableClose={isProvisioningCaptain}
      >
        {provisioningTeam && (
          <form onSubmit={handleSaveCaptainAccount} className="p-5 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#343D48]">
              <div>
                <h3 className="font-display text-xl font-bold uppercase text-[#F4F5F0]">
                  Captain Portal Account
                </h3>
                <p className="font-mono text-xs text-[#C7F36B] mt-0.5">
                  {provisioningTeam.name} • {provisioningTeam.captainName}
                </p>
              </div>
              <button
                type="button"
                disabled={isProvisioningCaptain}
                onClick={() => setProvisioningTeam(null)}
                className="text-[#8E98A5] hover:text-white disabled:opacity-50"
                aria-label="Close modal"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>
            {captainProvisionError && (
              <div className="bg-red-500/15 border border-red-500/40 text-red-300 px-3 py-2.5 rounded-lg font-mono text-xs">
                {captainProvisionError}
              </div>
            )}
            <p className="font-mono text-xs text-[#8E98A5] leading-relaxed">
              Assign a dedicated login account for <strong className="text-[#F4F5F0]">{provisioningTeam.captainName}</strong>.
              Captains are permanently bound to <strong className="text-[#C7F36B]">{provisioningTeam.name}</strong> with strict read-only access to the Teams &amp; Squads portal.
            </p>
            <div>
              <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                Captain Email <span className="text-[#C7F36B]">*</span>
              </label>
              <input
                type="email"
                required
                value={captainEmailInput}
                onChange={(e) => setCaptainEmailInput(e.target.value)}
                placeholder="captain@osl.local"
                className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1 font-semibold">
                {captainAccounts[provisioningTeam.id]?.provisioned
                  ? 'New Password (min 8 chars)'
                  : 'Initial Password (min 8 chars)'}{' '}
                <span className="text-[#C7F36B]">*</span>
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={captainPasswordInput}
                onChange={(e) => setCaptainPasswordInput(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full bg-[#101418] text-sm text-[#F4F5F0] px-3.5 py-2.5 rounded-lg border border-[#343D48] focus:border-[#C7F36B] focus:outline-none font-mono"
              />
            </div>
            <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#343D48]">
              <button
                type="button"
                disabled={isProvisioningCaptain}
                onClick={() => setProvisioningTeam(null)}
                className="px-4 py-2 rounded-lg bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isProvisioningCaptain}
                className="px-5 py-2 rounded-lg bg-[#C7F36B] hover:bg-[#b8e75b] text-[#132200] text-sm font-bold transition-colors flex items-center gap-2 disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-base">verified_user</span>
                <span>{isProvisioningCaptain ? 'Saving...' : 'Save Captain Login'}</span>
              </button>
            </div>
          </form>
        )}
      </Modal>
    </main>
  );
};
