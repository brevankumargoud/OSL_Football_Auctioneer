import React, { useState } from 'react';
import { Modal } from './Modal';
import { useAuction } from '../context/AuctionContext';

interface ResetAuctionDataModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (deletedPhotoCount: number) => void;
  onError?: (message: string) => void;
}

export const ResetAuctionDataModal: React.FC<ResetAuctionDataModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  onError,
}) => {
  const { resetEntireAuctionData } = useAuction();
  const [confirmText, setConfirmText] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleClose = () => {
    if (isResetting) return;
    setConfirmText('');
    setErrorMsg(null);
    onClose();
  };

  const handleConfirm = async () => {
    if (isResetting || confirmText.trim() !== 'RESET OSL') return;
    setIsResetting(true);
    setErrorMsg(null);
    try {
      const res = await resetEntireAuctionData();
      setConfirmText('');
      onClose();
      onSuccess?.(res.deletedPhotoCount);
    } catch (err: any) {
      const msg = err.message || 'Failed to complete auction data reset.';
      setErrorMsg(msg);
      onError?.(msg);
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      maxWidthClass="max-w-lg"
      ariaLabel="Reset Entire Auction Data"
      disableClose={isResetting}
    >
      <div className="p-6">
        <div className="flex items-center gap-2.5 mb-3">
          <span className="material-symbols-outlined text-3xl text-red-400">gpp_maybe</span>
          <h4 className="font-display text-2xl font-bold uppercase text-red-300">
            Reset Entire Auction Data?
          </h4>
        </div>
        <p className="text-sm text-[#8E98A5] mb-4 leading-relaxed">
          This is an irreversible <strong className="text-white">complete data wipe</strong> intended for starting from a clean auction day. It permanently deletes:
        </p>
        <div className="bg-[#181E24] border border-red-500/30 rounded-lg p-3.5 mb-4 text-xs font-mono text-red-200/90 space-y-1">
          <div>• All teams, captains, and captain assignments (reset to Team 1–5 defaults)</div>
          <div>• All staged players, session players, and retained players</div>
          <div>• All auction sessions, lots, bids, squad rosters, purse ledgers, and audit logs</div>
          <div>• All uploaded player photographs in Supabase Storage</div>
        </div>
        <div className="bg-[#181E24] border border-[#343D48] rounded-lg p-3 mb-4 text-xs font-mono text-[#8E98A5]">
          <span className="text-[#C7F36B] font-bold">PRESERVED:</span> Administrator accounts (`app_admin_users`), login credentials, database schema, functions, RLS policies, and Storage bucket configuration.
        </div>

        {errorMsg && (
          <div className="mb-4 px-3 py-2.5 rounded-lg bg-red-500/15 border border-red-500/40 text-red-300 font-mono text-xs">
            {errorMsg}
          </div>
        )}

        <div className="mb-5">
          <label
            htmlFor="confirm-full-reset-input"
            className="block font-mono text-xs uppercase text-[#8E98A5] mb-1.5"
          >
            Type <span className="text-red-300 font-bold">RESET OSL</span> to confirm:
          </label>
          <input
            id="confirm-full-reset-input"
            type="text"
            autoComplete="off"
            disabled={isResetting}
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder="RESET OSL"
            className="w-full bg-[#101418] text-sm font-mono font-bold text-[#F4F5F0] placeholder-[#525D6A] px-3 py-2 rounded-lg border border-[#343D48] focus:border-red-400 focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={isResetting}
            onClick={handleClose}
            className="px-4 py-2 rounded bg-[#181E24] hover:bg-[#2E3742] text-[#F4F5F0] text-sm font-medium border border-[#343D48] transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isResetting || confirmText.trim() !== 'RESET OSL'}
            onClick={handleConfirm}
            className="px-5 py-2 rounded bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-bold uppercase tracking-wide transition-all duration-150 active:scale-95 shadow-md flex items-center gap-2"
          >
            {isResetting && (
              <span className="material-symbols-outlined text-base animate-spin">progress_activity</span>
            )}
            <span>{isResetting ? 'Wiping Data...' : 'Confirm Complete Reset'}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
};
