-- SyncSpace Supabase Schema, Quota Constraints, RLS Policies & Cleanup
-- Run this script in your Supabase project's SQL Editor.

-- 1. Create rooms table with length & quota constraints
CREATE TABLE IF NOT EXISTS public.rooms (
  id text PRIMARY KEY,
  content text DEFAULT '',
  expires_at timestamp with time zone,
  CONSTRAINT rooms_id_format CHECK (id ~ '^[A-Za-z0-9_-]{3,32}$'),
  CONSTRAINT rooms_content_max_len CHECK (content IS NULL OR char_length(content) <= 1100000)
);

-- Enable Realtime on rooms table (safe to run if not already added)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'rooms'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rooms;
  END IF;
END $$;

-- 2. Enable Row Level Security (RLS) on rooms
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow reading active rooms" ON public.rooms;
CREATE POLICY "Allow reading active rooms"
ON public.rooms FOR SELECT
TO public
USING (expires_at IS NULL OR expires_at > now());

DROP POLICY IF EXISTS "Allow creating rooms within limits" ON public.rooms;
CREATE POLICY "Allow creating rooms within limits"
ON public.rooms FOR INSERT
TO public
WITH CHECK (
  id ~ '^[A-Za-z0-9_-]{3,32}$'
  AND (content IS NULL OR char_length(content) <= 1100000)
);

DROP POLICY IF EXISTS "Allow updating active rooms within limits" ON public.rooms;
CREATE POLICY "Allow updating active rooms within limits"
ON public.rooms FOR UPDATE
TO public
USING (expires_at IS NULL OR expires_at > now())
WITH CHECK (content IS NULL OR char_length(content) <= 1100000);

-- 3. Configure room-files storage bucket with server-side 5MB file size limit
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('room-files', 'room-files', true, 5242880)
ON CONFLICT (id) DO UPDATE
SET public = true,
    file_size_limit = 5242880;

DROP POLICY IF EXISTS "Allow public uploads" ON storage.objects;
CREATE POLICY "Allow public uploads"
ON storage.objects FOR INSERT
TO public
WITH CHECK (bucket_id = 'room-files');

DROP POLICY IF EXISTS "Allow public downloads" ON storage.objects;
CREATE POLICY "Allow public downloads"
ON storage.objects FOR SELECT
TO public
USING (bucket_id = 'room-files');

-- 4. Optional: Scheduled cleanup of expired rooms (requires pg_cron extension enabled)
-- Enable pg_cron in Supabase Dashboard -> Database -> Extensions, then run:
--
-- SELECT cron.schedule(
--   'purge-expired-syncspace-rooms',
--   '0 * * * *',
--   $$ DELETE FROM public.rooms WHERE expires_at IS NOT NULL AND expires_at < now(); $$
-- );
--
-- Note: To also purge orphaned files in the 'room-files' bucket, schedule a
-- Supabase Edge Function using the Storage Admin API (storage.from('room-files').remove(...)).
