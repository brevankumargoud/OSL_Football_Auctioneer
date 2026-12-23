import React, { useRef, useState } from 'react';
import { validatePlayerPhotoFile } from '../lib/storageService';

interface PlayerPhotoFieldProps {
  previewUrl: string | null;
  onSelectFile: (file: File | null, localPreviewUrl: string | null) => void;
  disabled?: boolean;
  label?: string;
  variant?: 'player' | 'logo';
}

export const PlayerPhotoField: React.FC<PlayerPhotoFieldProps> = ({
  previewUrl,
  onSelectFile,
  disabled = false,
  label = 'Player Photo',
  variant = 'player',
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const err = validatePlayerPhotoFile(file);
    if (err) {
      setPhotoError(err);
      e.target.value = '';
      return;
    }

    setPhotoError(null);
    const objectUrl = URL.createObjectURL(file);
    onSelectFile(file, objectUrl);
  };

  const handleRemove = () => {
    setPhotoError(null);
    if (inputRef.current) {
      inputRef.current.value = '';
    }
    onSelectFile(null, null);
  };

  return (
    <div>
      <label className="block text-xs font-mono uppercase text-[#8E98A5] mb-1.5">
        {label}
      </label>

      <div className="bg-[#101418] border border-[#343D48] rounded-lg p-3 flex items-center gap-4">
        {/* Preview Thumbnail */}
        <div className="w-16 h-16 rounded-lg bg-[#181E24] border border-[#343D48] overflow-hidden shrink-0 flex items-center justify-center">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt={variant === 'logo' ? 'Team logo preview' : 'Player preview'}
              className={
                variant === 'logo'
                  ? 'w-full h-full object-contain p-1'
                  : 'w-full h-full object-cover object-top'
              }
            />
          ) : (
            <span className="material-symbols-outlined text-2xl text-[#8E98A5]/50">
              {variant === 'logo' ? 'shield' : 'person'}
            </span>
          )}
        </div>

        {/* Actions */}
        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleFileChange}
              disabled={disabled}
              className="hidden"
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => inputRef.current?.click()}
              className="px-3 py-1.5 rounded bg-[#181E24] hover:bg-[#242B33] border border-[#343D48] hover:border-[#C7F36B]/60 text-xs font-mono font-semibold text-[#F4F5F0] flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[15px] text-[#C7F36B]">
                {previewUrl ? 'sync' : 'upload'}
              </span>
              <span>
                {previewUrl
                  ? variant === 'logo'
                    ? 'Replace Logo'
                    : 'Replace Photo'
                  : variant === 'logo'
                  ? 'Upload Logo'
                  : 'Upload Photo'}
              </span>
            </button>

            {previewUrl && (
              <button
                type="button"
                disabled={disabled}
                onClick={handleRemove}
                className="px-2.5 py-1.5 rounded bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-xs font-mono font-semibold text-red-300 flex items-center gap-1 transition-colors disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[15px]">delete</span>
                <span>Remove</span>
              </button>
            )}
          </div>
          <span className="text-[11px] font-mono text-[#8E98A5]">
            JPEG, PNG, or WebP • Max 5 MB
          </span>
        </div>
      </div>

      {photoError && (
        <p className="mt-1.5 text-xs font-mono text-red-400 flex items-center gap-1">
          <span className="material-symbols-outlined text-sm">error</span>
          <span>{photoError}</span>
        </p>
      )}
    </div>
  );
};
