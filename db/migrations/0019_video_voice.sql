-- One video's voice and mood (voice_id, style, speed). NULL follows the business voice.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS voice JSONB;
-- The voice a final video was read with, for the editor and the audit trail.
ALTER TABLE final_videos ADD COLUMN IF NOT EXISTS voice_used JSONB;
