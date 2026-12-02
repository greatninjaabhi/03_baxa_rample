-- Music: business defaults (also used by automatic videos), a per-video choice,
-- and tracks the owner uploads or an AI composes. Rample's starter library and
-- licensed tracks (MUSIC_TRACKS) are files and settings, not rows.

ALTER TABLE business_profiles ADD COLUMN IF NOT EXISTS music_settings JSONB NOT NULL DEFAULT '{}';
-- NULL: follow the business settings.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS music JSONB;
-- What a final video actually used (track, mood, mix).
ALTER TABLE final_videos ADD COLUMN IF NOT EXISTS music_used JSONB;

CREATE TABLE IF NOT EXISTS music_tracks (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  -- Set for a track composed for one video.
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('upload', 'generated')),
  title TEXT NOT NULL,
  mood TEXT,
  storage_path TEXT,
  duration_s NUMERIC,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'generating', 'failed')),
  provider_request_id TEXT,
  prompt TEXT,
  error TEXT,
  cost_usd NUMERIC NOT NULL DEFAULT 0,
  -- A composed track that replaces this video's music as soon as it is ready.
  apply_on_ready BOOLEAN NOT NULL DEFAULT false,
  rights_confirmed BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS music_tracks_business ON music_tracks (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS music_tracks_generating ON music_tracks (status) WHERE status = 'generating';
CREATE INDEX IF NOT EXISTS music_tracks_project ON music_tracks (project_id);
ALTER TABLE music_tracks ENABLE ROW LEVEL SECURITY;
