-- Supabase exposes every table in the public schema through its Data API
-- (the anon and authenticated keys). Rample never uses that API: the server
-- connects directly as the table owner, which bypasses row-level security.
-- Enabling RLS with no policies therefore closes the Data API to every table
-- without changing what the app can do. Runs on PGlite too (no-op there).
DO $$
DECLARE
  t RECORD;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END;
$$;
