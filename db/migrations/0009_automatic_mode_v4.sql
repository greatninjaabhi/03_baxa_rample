-- PRD v4 (Rample Video Studio): every schema change for milestones M1 to M6.
-- Runs on Supabase Postgres and on embedded PGlite. There is no 0004 file.

-- ------------------------------------------------------------------ automation_runs (AM4-3)
ALTER TABLE automation_runs DROP CONSTRAINT IF EXISTS automation_runs_status_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_status_check
  CHECK (status IN ('pending', 'scheduled', 'running', 'retrying', 'awaiting_plan', 'done'));
ALTER TABLE automation_runs DROP CONSTRAINT IF EXISTS automation_runs_outcome_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_outcome_check
  CHECK (outcome IN ('skipped', 'held', 'posted', 'rejected', 'expired', 'awaiting_approval', 'in_review', 'cancelled', 'error'));
ALTER TABLE automation_runs ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE automation_runs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE automation_runs ADD COLUMN retry_reason TEXT;
ALTER TABLE automation_runs ADD COLUMN skip_code TEXT;
-- The posting slot this run was started for (AM4-7); NULL means "post when ready".
ALTER TABLE automation_runs ADD COLUMN target_post_at TIMESTAMPTZ;
ALTER TABLE automation_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'schedule';
CREATE INDEX automation_runs_status_updated ON automation_runs (status, updated_at);

-- ------------------------------------------------------------------ business_profiles
ALTER TABLE business_profiles ADD COLUMN timezone TEXT NOT NULL DEFAULT 'America/Chicago';
-- [] means "the defaults for the weekly cap" (AM4-7).
ALTER TABLE business_profiles ADD COLUMN post_slots JSONB NOT NULL DEFAULT '[]';
ALTER TABLE business_profiles ADD COLUMN plan_approval_required BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE business_profiles ADD COLUMN notify_prefs JSONB NOT NULL DEFAULT '{"approvals": true, "problems": true, "posted": true}';
-- Required for email; the account email (test@rample.ai) is never used as a default (AM4-10).
ALTER TABLE business_profiles ADD COLUMN notify_email TEXT NOT NULL DEFAULT '';
ALTER TABLE business_profiles ADD COLUMN hours TEXT NOT NULL DEFAULT '';
-- text_mode defaults to details_only for every business, new and existing (AM4-11).
ALTER TABLE business_profiles ADD COLUMN caption_style JSONB NOT NULL DEFAULT '{"text_mode": "details_only"}';
ALTER TABLE business_profiles ADD COLUMN caption_prefs JSONB NOT NULL DEFAULT '{}';
ALTER TABLE business_profiles ADD COLUMN voice JSONB NOT NULL DEFAULT '{}';
ALTER TABLE business_profiles ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE business_profiles ADD COLUMN cta_text TEXT NOT NULL DEFAULT '';
-- Retry ladder state for the next scheduled run (AM4-3).
ALTER TABLE business_profiles ADD COLUMN retry_kind TEXT;
ALTER TABLE business_profiles ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
-- Q9: the visual QA gate also runs on Manual Mode videos, as a warning only.
ALTER TABLE business_profiles ADD COLUMN qa_manual BOOLEAN NOT NULL DEFAULT true;

-- ------------------------------------------------------------------ policy_approvals (AM4-2, Q3)
-- settings_version was recorded and never compared; explicit invalidation replaces it.
ALTER TABLE policy_approvals DROP COLUMN IF EXISTS settings_version;
ALTER TABLE policy_approvals ADD COLUMN invalidated_reason TEXT;

-- ------------------------------------------------------------------ render_jobs (AM4-8)
ALTER TABLE render_jobs DROP CONSTRAINT IF EXISTS render_jobs_failure_kind_check;
ALTER TABLE render_jobs ADD CONSTRAINT render_jobs_failure_kind_check
  CHECK (failure_kind IN ('provider', 'timeout', 'gate', 'budget', 'cancelled', 'qa_failed'));

-- ------------------------------------------------------------------ projects: the QA job step
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_status_check;
ALTER TABLE projects ADD CONSTRAINT projects_status_check
  CHECK (status IN ('brief', 'storyboard', 'rendering', 'qa', 'assembling', 'needs_review', 'complete', 'failed', 'deleted'));
-- Calendar items and timing that explain why an idea was chosen (AM4-14, AM4-17).
ALTER TABLE projects ADD COLUMN idea_context JSONB NOT NULL DEFAULT '{}';

-- ------------------------------------------------------------------ scenes (AM4-11, AM4-13)
ALTER TABLE scenes ADD COLUMN detail_kind TEXT NOT NULL DEFAULT 'none'
  CHECK (detail_kind IN ('offer', 'address', 'hours', 'cta', 'none'));
-- The verified source text drawn in details_only mode (never the model's wording).
ALTER TABLE scenes ADD COLUMN detail_text TEXT;
ALTER TABLE scenes ADD COLUMN voiceover_hash TEXT;
ALTER TABLE scenes ADD COLUMN voiceover_ms INTEGER;
ALTER TABLE scenes ADD COLUMN voiceover_words JSONB;
ALTER TABLE scenes ADD COLUMN voice_status TEXT CHECK (voice_status IN ('ok', 'none', 'builtin', 'failed'));
ALTER TABLE scenes ADD COLUMN voice_error TEXT;

-- ------------------------------------------------------------------ final_videos (AM4-1, AM4-6, AM4-8, AM4-11)
ALTER TABLE final_videos DROP CONSTRAINT IF EXISTS final_videos_publish_state_check;
ALTER TABLE final_videos ADD CONSTRAINT final_videos_publish_state_check
  CHECK (publish_state IN ('not_posted', 'awaiting_approval', 'approved', 'rejected', 'expired', 'posted', 'held'));
ALTER TABLE final_videos ADD COLUMN voice_status TEXT CHECK (voice_status IN ('ok', 'none', 'builtin', 'failed'));
ALTER TABLE final_videos ADD COLUMN voice_detail TEXT;
ALTER TABLE final_videos ADD COLUMN voice_confirmed_by TEXT;
ALTER TABLE final_videos ADD COLUMN text_mode_used TEXT;
ALTER TABLE final_videos ADD COLUMN caption_style_used JSONB;
ALTER TABLE final_videos ADD COLUMN qa_verdict TEXT CHECK (qa_verdict IN ('pass', 'borderline', 'fail', 'error', 'skipped'));
ALTER TABLE final_videos ADD COLUMN qa_detail TEXT;
ALTER TABLE final_videos ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE final_videos ADD COLUMN reminder_sent_at TIMESTAMPTZ;

-- The visual check result for the clips of a version (QA runs before assembly).
ALTER TABLE storyboard_versions ADD COLUMN qa_verdict TEXT CHECK (qa_verdict IN ('pass', 'borderline', 'fail', 'error', 'skipped'));
ALTER TABLE storyboard_versions ADD COLUMN qa_detail TEXT;

-- ------------------------------------------------------------------ api_usage (AM4-13)
ALTER TABLE api_usage ADD COLUMN characters INTEGER NOT NULL DEFAULT 0;

-- ------------------------------------------------------------------ concepts (AM4-15 to AM4-17)
ALTER TABLE concepts ADD COLUMN candidate_group TEXT;
ALTER TABLE concepts ADD COLUMN score NUMERIC;
ALTER TABLE concepts ADD COLUMN score_breakdown JSONB NOT NULL DEFAULT '{}';
ALTER TABLE concepts ADD COLUMN selected BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE concepts ADD COLUMN shown BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE concepts ADD COLUMN calendar_ref TEXT;
-- Rows from v3 were all either picked runs or shown suggestions.
UPDATE concepts SET selected = true WHERE source = 'auto';
UPDATE concepts SET shown = true WHERE source = 'suggest';
CREATE INDEX concepts_candidate_group ON concepts (candidate_group);

-- ------------------------------------------------------------------ owner calendar (AM4-15)
CREATE TABLE calendar_items (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('event', 'holiday', 'closure', 'note')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  repeat_yearly BOOLEAN NOT NULL DEFAULT false,
  use_in_videos BOOLEAN NOT NULL DEFAULT true,
  lead_days INTEGER NOT NULL DEFAULT 7 CHECK (lead_days BETWEEN 0 AND 60),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX calendar_items_business ON calendar_items (business_id);

CREATE TABLE calendar_mutes (
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  builtin_id TEXT NOT NULL,
  muted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, builtin_id)
);

-- ------------------------------------------------------------------ visual QA (AM4-8)
CREATE TABLE visual_checks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  storyboard_version_id TEXT NOT NULL REFERENCES storyboard_versions(id) ON DELETE CASCADE,
  final_video_id TEXT REFERENCES final_videos(id) ON DELETE SET NULL,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  render_job_id TEXT,
  model_id TEXT,
  shot_type TEXT,
  fidelity INTEGER CHECK (fidelity BETWEEN 1 AND 5),
  issues JSONB NOT NULL DEFAULT '[]',
  verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'borderline', 'fail')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX visual_checks_model ON visual_checks (model_id, shot_type);

-- ------------------------------------------------------------------ email delivery (AM4-10)
ALTER TABLE notifications ADD COLUMN email_state TEXT NOT NULL DEFAULT 'pending'
  CHECK (email_state IN ('pending', 'sent', 'skipped', 'failed'));
-- Notifications from v3 are not emailed after the upgrade.
UPDATE notifications SET email_state = 'skipped';
CREATE TABLE notification_deliveries (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('email')),
  recipient TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  attempt INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notification_deliveries_notification ON notification_deliveries (notification_id);

-- ------------------------------------------------------------------ insights (Later, AM4-20)
CREATE TABLE post_insights (
  final_video_id TEXT PRIMARY KEY REFERENCES final_videos(id) ON DELETE CASCADE,
  metrics JSONB NOT NULL DEFAULT '{}',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
