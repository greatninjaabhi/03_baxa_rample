-- Rample.ai video marketing pipeline: initial schema (PRD v3, Section 11).
-- Works on Supabase Postgres and on embedded PGlite.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE business_profiles (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  business_type TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT '',
  extra_facts TEXT NOT NULL DEFAULT '',
  services JSONB NOT NULL DEFAULT '[]',
  brand_colors JSONB NOT NULL DEFAULT '[]',
  logo_path TEXT,
  tone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  booking_link TEXT NOT NULL DEFAULT '',
  automatic_mode_setting TEXT NOT NULL DEFAULT 'off'
    CHECK (automatic_mode_setting IN ('off', 'review_first', 'auto_post')),
  monthly_credit_budget NUMERIC NOT NULL DEFAULT 0 CHECK (monthly_credit_budget >= 0),
  weekly_video_cap INTEGER NOT NULL DEFAULT 1 CHECK (weekly_video_cap BETWEEN 1 AND 3),
  paused BOOLEAN NOT NULL DEFAULT false,
  autonomy_earned BOOLEAN NOT NULL DEFAULT false,
  autopost_revoked BOOLEAN NOT NULL DEFAULT false,
  auto_consent_setting TEXT,
  auto_consent_at TIMESTAMPTZ,
  settings_version INTEGER NOT NULL DEFAULT 1,
  next_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Active promotions (the profile's active_promotions field, one row each).
CREATE TABLE promotions (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  offer_text TEXT NOT NULL,
  price TEXT NOT NULL DEFAULT '',
  valid_days JSONB NOT NULL DEFAULT '[]',
  start_date DATE NOT NULL,
  end_date DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  original_path TEXT NOT NULL,
  crop_path TEXT NOT NULL,
  thumb_path TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  orientation TEXT NOT NULL CHECK (orientation IN ('portrait', 'landscape', 'square')),
  area TEXT,
  angle TEXT,
  subject TEXT NOT NULL DEFAULT '',
  people_visible BOOLEAN NOT NULL DEFAULT false,
  faces_visible BOOLEAN NOT NULL DEFAULT false,
  customer_face BOOLEAN NOT NULL DEFAULT false,
  text_visible BOOLEAN NOT NULL DEFAULT false,
  quality_issues JSONB NOT NULL DEFAULT '[]',
  animation_suitability TEXT NOT NULL DEFAULT 'medium'
    CHECK (animation_suitability IN ('high', 'medium', 'low', 'unsuitable')),
  motion_tags JSONB NOT NULL DEFAULT '[]',
  low_res BOOLEAN NOT NULL DEFAULT false,
  bad_orientation BOOLEAN NOT NULL DEFAULT false,
  rights_confirmed BOOLEAN NOT NULL,
  consent BOOLEAN NOT NULL DEFAULT false,
  tag_status TEXT NOT NULL DEFAULT 'pending' CHECK (tag_status IN ('pending', 'tagged', 'failed')),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Owners must confirm they have the right to use every photo.
  CONSTRAINT assets_rights_confirmed CHECK (rights_confirmed)
);

CREATE TABLE model_registry (
  model_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('higgsfield', 'pika', 'mock')),
  display_name TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('usable', 'usable_with_caveats', 'not_usable')),
  status_reason TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT true,
  pros TEXT NOT NULL DEFAULT '',
  cons TEXT NOT NULL DEFAULT '',
  best_for JSONB NOT NULL DEFAULT '[]',
  avoid_for JSONB NOT NULL DEFAULT '[]',
  observations JSONB NOT NULL DEFAULT '[]',
  test_scores JSONB NOT NULL DEFAULT '[]',
  start_image_support BOOLEAN NOT NULL,
  min_duration NUMERIC NOT NULL,
  max_duration NUMERIC NOT NULL,
  allowed_durations JSONB NOT NULL DEFAULT '[]',
  aspect_ratios JSONB NOT NULL DEFAULT '["9:16"]',
  resolution TEXT NOT NULL DEFAULT '720p',
  quality_tier INTEGER NOT NULL DEFAULT 2,
  cost_per_second NUMERIC NOT NULL,
  latency_s INTEGER NOT NULL DEFAULT 120,
  prompt_guidelines TEXT NOT NULL DEFAULT '',
  request_config JSONB NOT NULL DEFAULT '{}',
  evidence_links JSONB NOT NULL DEFAULT '[]',
  evaluated_on DATE,
  evaluator TEXT,
  registry_version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE registry_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  global_version INTEGER NOT NULL DEFAULT 1,
  reevaluation_window_days INTEGER NOT NULL DEFAULT 60,
  autopost_global_enabled BOOLEAN NOT NULL DEFAULT true
);
INSERT INTO registry_meta (id) VALUES (1);

CREATE TABLE model_pins (
  shot_type TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES model_registry(model_id) ON DELETE CASCADE,
  fallback_model_id TEXT REFERENCES model_registry(model_id) ON DELETE SET NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  scheduled_for TIMESTAMPTZ NOT NULL,
  setting TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('pending', 'running', 'done')),
  eligibility JSONB NOT NULL DEFAULT '{}',
  outcome TEXT CHECK (outcome IN ('skipped', 'held', 'posted', 'rejected', 'expired', 'awaiting_approval', 'in_review')),
  skip_reason TEXT,
  project_id TEXT,
  credits_spent NUMERIC NOT NULL DEFAULT 0,
  is_redo BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE policy_approvals (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
  setting TEXT NOT NULL CHECK (setting IN ('review_first', 'auto_post')),
  budget_remaining NUMERIC NOT NULL,
  settings_version INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_until TIMESTAMPTZ NOT NULL,
  invalidated_at TIMESTAMPTZ
);

CREATE TABLE steers (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  linked_promotion_ids JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
-- One active steer per business.
CREATE UNIQUE INDEX steers_one_active ON steers (business_id) WHERE status = 'active';

CREATE TABLE concepts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  batch_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('auto', 'suggest')),
  steer_id TEXT REFERENCES steers(id) ON DELETE SET NULL,
  concept_type TEXT NOT NULL,
  goal TEXT NOT NULL,
  hook_idea TEXT NOT NULL,
  rationale TEXT NOT NULL,
  facts_used JSONB NOT NULL DEFAULT '[]',
  suggested_asset_ids JSONB NOT NULL DEFAULT '[]',
  platform TEXT NOT NULL,
  target_length_s NUMERIC NOT NULL,
  tone TEXT NOT NULL DEFAULT '',
  external_signals JSONB NOT NULL DEFAULT '[]',
  picked BOOLEAN NOT NULL DEFAULT false,
  project_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  original_prompt TEXT NOT NULL DEFAULT '',
  improved_brief JSONB,
  brief_warnings JSONB NOT NULL DEFAULT '[]',
  clarifying_question TEXT,
  clarifying_answer TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('manual', 'suggested', 'auto')),
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  concept_id TEXT REFERENCES concepts(id) ON DELETE SET NULL,
  current_version INTEGER NOT NULL DEFAULT 0,
  lock_until TIMESTAMPTZ,
  first_prompt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'brief'
    CHECK (status IN ('brief', 'storyboard', 'rendering', 'assembling', 'needs_review', 'complete', 'failed', 'deleted')),
  failure_reason TEXT,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE storyboard_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  parent_version INTEGER,
  source TEXT NOT NULL CHECK (source IN ('generated', 'chat', 'inline', 'sent_back')),
  change_note TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'draft'
    CHECK (state IN ('draft', 'revised', 'approved', 'rendering', 'in_review', 'complete', 'failed')),
  approval_type TEXT CHECK (approval_type IN ('person', 'policy')),
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  policy_approval_id TEXT REFERENCES policy_approvals(id),
  music_mood TEXT NOT NULL DEFAULT '',
  rationale TEXT NOT NULL DEFAULT '',
  runtime_s NUMERIC NOT NULL DEFAULT 0,
  estimated_credits NUMERIC NOT NULL DEFAULT 0,
  validation_warnings JSONB NOT NULL DEFAULT '[]',
  registry_version INTEGER,
  caption TEXT NOT NULL DEFAULT '',
  hashtags JSONB NOT NULL DEFAULT '[]',
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, version),
  CHECK (approval_type IS NULL OR (approved_at IS NOT NULL)),
  CHECK (approval_type IS DISTINCT FROM 'person' OR approved_by IS NOT NULL),
  CHECK (approval_type IS DISTINCT FROM 'policy' OR policy_approval_id IS NOT NULL)
);

CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  storyboard_version_id TEXT NOT NULL REFERENCES storyboard_versions(id) ON DELETE CASCADE,
  scene_order INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('hook', 'showcase', 'proof', 'cta')),
  duration_s NUMERIC NOT NULL CHECK (duration_s >= 1 AND duration_s <= 8),
  background_asset_id TEXT NOT NULL REFERENCES assets(id),
  treatment TEXT NOT NULL CHECK (treatment IN ('animate', 'still_motion', 'end_card')),
  still_motion_effect TEXT,
  shot_type TEXT NOT NULL,
  motion_prompt TEXT NOT NULL DEFAULT '',
  model_prompt TEXT,
  subject_description TEXT,
  model_id TEXT,
  fallback_model_ids JSONB NOT NULL DEFAULT '[]',
  render_key TEXT,
  route_flag TEXT,
  render_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (render_status IN ('pending', 'not_needed', 'queued', 'rendering', 'done', 'failed', 'needs_review')),
  clip_path TEXT,
  reused_from_scene_id TEXT,
  voiceover TEXT NOT NULL DEFAULT '',
  voiceover_path TEXT,
  on_screen_text TEXT NOT NULL DEFAULT '' CHECK (char_length(on_screen_text) <= 90),
  est_credits NUMERIC NOT NULL DEFAULT 0,
  UNIQUE (storyboard_version_id, scene_order)
);

CREATE TABLE router_decisions (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  storyboard_version_id TEXT NOT NULL REFERENCES storyboard_versions(id) ON DELETE CASCADE,
  model_id TEXT,
  reason TEXT NOT NULL,
  fallback JSONB NOT NULL DEFAULT '[]',
  confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  registry_version INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('claude', 'pin', 'reused', 'ops', 'rules')),
  flagged BOOLEAN NOT NULL DEFAULT false,
  flag_reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  grade TEXT CHECK (grade IN ('agree', 'disagree')),
  graded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE render_jobs (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  storyboard_version_id TEXT NOT NULL REFERENCES storyboard_versions(id) ON DELETE CASCADE,
  initiated_by TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_request_id TEXT,
  model_id TEXT NOT NULL,
  input JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'submitted', 'succeeded', 'failed', 'cancelled', 'blocked')),
  output_url TEXT,
  estimated_credits NUMERIC NOT NULL DEFAULT 0,
  credits_used NUMERIC NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL UNIQUE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  error TEXT,
  failure_kind TEXT CHECK (failure_kind IN ('provider', 'timeout', 'gate', 'budget', 'cancelled')),
  submitted_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE final_videos (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  storyboard_version_id TEXT NOT NULL REFERENCES storyboard_versions(id) ON DELETE CASCADE,
  file_path TEXT,
  poster_path TEXT,
  duration_s NUMERIC,
  planned_duration_s NUMERIC NOT NULL,
  assembly_id TEXT,
  assembly_attempt INTEGER NOT NULL DEFAULT 1,
  assembly_cost NUMERIC NOT NULL DEFAULT 0,
  assembly_status TEXT NOT NULL DEFAULT 'pending' CHECK (assembly_status IN ('pending', 'running', 'done', 'failed')),
  technical_check_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (technical_check_status IN ('pending', 'passed', 'failed', 'person_approved', 'person_rejected')),
  technical_check_detail JSONB NOT NULL DEFAULT '{}',
  caption TEXT NOT NULL DEFAULT '',
  hashtags JSONB NOT NULL DEFAULT '[]',
  export_count INTEGER NOT NULL DEFAULT 0,
  review_status TEXT NOT NULL DEFAULT 'none'
    CHECK (review_status IN ('none', 'pending', 'approved', 'sent_back', 'rejected')),
  publish_state TEXT NOT NULL DEFAULT 'not_posted'
    CHECK (publish_state IN ('not_posted', 'awaiting_approval', 'approved', 'rejected', 'expired', 'posted')),
  held_reason TEXT,
  expires_at TIMESTAMPTZ,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE human_reviews (
  id TEXT PRIMARY KEY,
  final_video_id TEXT NOT NULL REFERENCES final_videos(id) ON DELETE CASCADE,
  reviewer TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'sent_back', 'rejected')),
  notes TEXT NOT NULL DEFAULT '',
  scene_id TEXT,
  model_sent_back_to TEXT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE video_feedback (
  id TEXT PRIMARY KEY,
  final_video_id TEXT NOT NULL REFERENCES final_videos(id) ON DELETE CASCADE,
  thumb TEXT NOT NULL CHECK (thumb IN ('up', 'down')),
  reason TEXT,
  stars INTEGER CHECK (stars BETWEEN 1 AND 5),
  redo_requested BOOLEAN NOT NULL DEFAULT false,
  rated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A thumbs down requires a reason.
  CONSTRAINT feedback_reason_on_down CHECK (thumb = 'up' OR (reason IS NOT NULL AND char_length(btrim(reason)) > 0))
);

CREATE TABLE budget_ledger (
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  credits_used NUMERIC NOT NULL DEFAULT 0,
  credits_remaining NUMERIC NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, month)
);

CREATE TABLE check_results (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  final_video_id TEXT,
  check_name TEXT NOT NULL,
  passed BOOLEAN NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (run_id IS NOT NULL OR final_video_id IS NOT NULL)
);

CREATE TABLE social_connections (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('instagram', 'tiktok')),
  external_account_id TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL DEFAULT '',
  encrypted_token TEXT NOT NULL,
  scopes JSONB NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reconnect', 'disconnected')),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX social_one_live_per_platform ON social_connections (business_id, platform) WHERE status <> 'disconnected';

CREATE TABLE publish_jobs (
  id TEXT PRIMARY KEY,
  final_video_id TEXT NOT NULL REFERENCES final_videos(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES social_connections(id),
  caption TEXT NOT NULL,
  hashtags JSONB NOT NULL DEFAULT '[]',
  is_ai_generated BOOLEAN NOT NULL DEFAULT true CHECK (is_ai_generated),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'publishing', 'published', 'failed', 'held')),
  idempotency_key TEXT NOT NULL UNIQUE,
  container_id TEXT,
  container_created_at TIMESTAMPTZ,
  public_link_token TEXT,
  platform_post_id TEXT,
  permalink TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  error TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public_links (
  token TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business_profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  link TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX render_jobs_status ON render_jobs (status);
CREATE INDEX final_videos_project ON final_videos (project_id);
CREATE INDEX projects_business ON projects (business_id);
CREATE INDEX assets_business ON assets (business_id);

-- Consent is enforced in the database: no scene may use a photo showing a
-- customer's face unless that photo's consent flag is set.
CREATE FUNCTION enforce_scene_consent() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM assets a
    WHERE a.id = NEW.background_asset_id AND a.customer_face AND NOT a.consent
  ) THEN
    RAISE EXCEPTION 'consent_required: asset % shows a customer face without consent', NEW.background_asset_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER scenes_consent BEFORE INSERT OR UPDATE OF background_asset_id ON scenes
  FOR EACH ROW EXECUTE FUNCTION enforce_scene_consent();

-- Spend gate enforced in the database: a render job can only exist for a
-- storyboard version that carries an approval, and manual or suggested
-- projects only accept a person's approval (a policy approval never counts).
CREATE FUNCTION enforce_render_gate() RETURNS trigger AS $$
DECLARE
  v RECORD;
  p RECORD;
BEGIN
  SELECT * INTO v FROM storyboard_versions WHERE id = NEW.storyboard_version_id;
  SELECT * INTO p FROM projects WHERE id = NEW.project_id;
  IF v.approval_type IS NULL OR v.approved_at IS NULL THEN
    RAISE EXCEPTION 'render_gate: version % is not approved', NEW.storyboard_version_id;
  END IF;
  IF p.origin IN ('manual', 'suggested') AND v.approval_type <> 'person' THEN
    RAISE EXCEPTION 'render_gate: manual projects need a person''s approval';
  END IF;
  IF v.approval_type = 'policy' AND NOT EXISTS (
    SELECT 1 FROM policy_approvals pa
    WHERE pa.id = v.policy_approval_id AND pa.business_id = p.business_id
      AND pa.invalidated_at IS NULL AND pa.valid_until > now()
  ) THEN
    RAISE EXCEPTION 'render_gate: policy approval is missing or no longer valid';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER render_jobs_gate BEFORE INSERT ON render_jobs
  FOR EACH ROW EXECUTE FUNCTION enforce_render_gate();
