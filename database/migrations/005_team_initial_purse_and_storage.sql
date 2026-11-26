-- ============================================================================
-- OSL AUCTION ENGINE // Database Migration 005
-- File: database/migrations/005_team_initial_purse_and_storage.sql
-- Description:
--   1. Adds `photo_path TEXT` column to `public.players`.
--   2. Creates admin-only Storage RLS policies for the `player-photos` bucket.
-- ============================================================================

SET search_path = public, auth, pg_temp;

-- ----------------------------------------------------------------------------
-- 1. Add `photo_path` column to `public.players`
-- ----------------------------------------------------------------------------
ALTER TABLE public.players
ADD COLUMN IF NOT EXISTS photo_path TEXT;

-- ----------------------------------------------------------------------------
-- 2. Storage RLS Policies for existing `player-photos` bucket
--    (Bucket is already manually provisioned as Public, 5 MB, jpeg/png/webp)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Public read player photos" ON storage.objects;

DROP POLICY IF EXISTS "Admin upload player photos" ON storage.objects;
CREATE POLICY "Admin upload player photos"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'player-photos' AND public.is_auction_admin());

DROP POLICY IF EXISTS "Admin update player photos" ON storage.objects;
CREATE POLICY "Admin update player photos"
ON storage.objects FOR UPDATE
TO authenticated
USING (bucket_id = 'player-photos' AND public.is_auction_admin())
WITH CHECK (bucket_id = 'player-photos' AND public.is_auction_admin());

DROP POLICY IF EXISTS "Admin delete player photos" ON storage.objects;
CREATE POLICY "Admin delete player photos"
ON storage.objects FOR DELETE
TO authenticated
USING (bucket_id = 'player-photos' AND public.is_auction_admin());
