-- Supabase advisor fixes: pin the consent trigger's search_path (security lint
-- 0011), and index the foreign keys the job runner and pages look up often.
ALTER FUNCTION enforce_scene_consent() SET search_path = public, pg_temp;

CREATE INDEX IF NOT EXISTS automation_runs_business ON automation_runs (business_id, created_at);
CREATE INDEX IF NOT EXISTS concepts_business ON concepts (business_id, created_at);
CREATE INDEX IF NOT EXISTS concepts_run ON concepts (run_id);
CREATE INDEX IF NOT EXISTS notifications_business ON notifications (business_id, created_at);
CREATE INDEX IF NOT EXISTS notifications_email_pending ON notifications (email_state) WHERE email_state = 'pending';
CREATE INDEX IF NOT EXISTS promotions_business ON promotions (business_id);
CREATE INDEX IF NOT EXISTS policy_approvals_run ON policy_approvals (run_id);
CREATE INDEX IF NOT EXISTS projects_run ON projects (run_id);
CREATE INDEX IF NOT EXISTS projects_concept ON projects (concept_id);
CREATE INDEX IF NOT EXISTS publish_jobs_final_video ON publish_jobs (final_video_id);
CREATE INDEX IF NOT EXISTS render_jobs_scene ON render_jobs (scene_id);
CREATE INDEX IF NOT EXISTS render_jobs_project ON render_jobs (project_id);
CREATE INDEX IF NOT EXISTS render_jobs_version ON render_jobs (storyboard_version_id);
CREATE INDEX IF NOT EXISTS router_decisions_version ON router_decisions (storyboard_version_id);
CREATE INDEX IF NOT EXISTS router_decisions_scene ON router_decisions (scene_id);
CREATE INDEX IF NOT EXISTS scenes_asset ON scenes (background_asset_id);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS final_videos_version ON final_videos (storyboard_version_id);
CREATE INDEX IF NOT EXISTS video_feedback_final_video ON video_feedback (final_video_id);
CREATE INDEX IF NOT EXISTS visual_checks_project ON visual_checks (project_id);
CREATE INDEX IF NOT EXISTS visual_checks_version ON visual_checks (storyboard_version_id);
CREATE INDEX IF NOT EXISTS api_usage_business ON api_usage (business_id);
