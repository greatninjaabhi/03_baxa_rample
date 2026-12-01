-- The database's own once-a-minute scheduler (Supabase pg_cron + pg_net, see
-- db/supabase/scheduler.sql) calls /api/cron/kick with this token, so the
-- pipeline keeps moving without GitHub Actions. Only the app's database role
-- can read it (RLS on, no policies).
CREATE TABLE IF NOT EXISTS scheduler_token (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  token TEXT NOT NULL DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO scheduler_token (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE scheduler_token ENABLE ROW LEVEL SECURITY;
