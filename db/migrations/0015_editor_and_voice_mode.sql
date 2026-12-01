-- Advanced editor and continuous voiceover.
-- Versions made in the advanced editor after a video was rendered (they never auto-post).
ALTER TABLE storyboard_versions DROP CONSTRAINT IF EXISTS storyboard_versions_source_check;
ALTER TABLE storyboard_versions ADD CONSTRAINT storyboard_versions_source_check
  CHECK (source IN ('generated', 'chat', 'inline', 'sent_back', 'editor'));

-- Voiceover mode per video: one continuous voiceover across the whole video, or a line per scene.
-- NULL follows the business default (business_profiles.voice ->> 'mode', continuous when unset).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS voice_mode TEXT CHECK (voice_mode IN ('continuous', 'per_scene'));
ALTER TABLE final_videos ADD COLUMN IF NOT EXISTS voice_mode_used TEXT;

-- Cache of whole-video voiceovers (the per-scene cache lives on scenes).
CREATE TABLE IF NOT EXISTS video_voiceovers (
  hash TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  ms INT NOT NULL,
  words JSONB,
  provider TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE video_voiceovers ENABLE ROW LEVEL SECURITY;

-- The text style chosen for this video (restyle or advanced editor); NULL follows the business style.
-- Kept on the project so it carries over to versions made in the advanced editor.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS text_style JSONB;
-- "Ask Rample" in the advanced editor: the planned change waiting for the owner's OK.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS pending_edit JSONB;
