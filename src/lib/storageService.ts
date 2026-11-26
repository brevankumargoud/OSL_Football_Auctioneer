import { supabase, isSupabaseConfigured } from './supabaseClient';
import { sanitizeUserFacingError } from '../utils/errorMessages';

export const PLAYER_PHOTO_BUCKET = 'player-photos';
export const MAX_PLAYER_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_PLAYER_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function validatePlayerPhotoFile(file: File): string | null {
  if (!ALLOWED_PLAYER_PHOTO_TYPES.includes(file.type)) {
    return 'Unsupported image format. Please select a JPEG, PNG, or WebP image.';
  }
  if (file.size > MAX_PLAYER_PHOTO_BYTES) {
    return 'Image file size exceeds the 5 MB limit.';
  }
  return null;
}

/**
 * Resolves a displayable public URL from Supabase Storage `photo_path` via `getPublicUrl()`,
 * falling back to legacy `photo_url` if `photo_path` is absent.
 */
export function resolvePlayerPhotoUrl(
  photoPath?: string | null,
  photoUrl?: string | null
): string {
  if (photoPath && isSupabaseConfigured()) {
    const { data } = supabase.storage.from(PLAYER_PHOTO_BUCKET).getPublicUrl(photoPath);
    if (data?.publicUrl) {
      return data.publicUrl;
    }
  }
  return photoUrl || '';
}

/**
 * Uploads a player photograph to `player-photos` under `players/<playerId>/<unique>.<ext>`
 * and returns the Storage object path (not the full URL).
 */
export async function uploadPlayerPhoto(playerId: string, file: File): Promise<string> {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase is not configured. Cannot upload player photograph.');
  }

  const validationError = validatePlayerPhotoFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const ext = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const objectPath = `players/${playerId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from(PLAYER_PHOTO_BUCKET)
    .upload(objectPath, file, {
      cacheControl: '3600',
      upsert: false,
      contentType: file.type,
    });

  if (uploadError) {
    throw new Error(
      sanitizeUserFacingError(
        uploadError.message,
        'Failed to upload player photograph. Verify administrator permissions and image format.'
      )
    );
  }

  return objectPath;
}

/**
 * Safely deletes a Storage object from `player-photos` by its `photo_path`.
 */
export async function deletePlayerPhoto(photoPath?: string | null): Promise<void> {
  if (!photoPath || !isSupabaseConfigured()) return;

  const { error } = await supabase.storage.from(PLAYER_PHOTO_BUCKET).remove([photoPath]);
  if (error) {
    console.warn('[StorageService] Failed to remove old player photo:', error.message);
  }
}
