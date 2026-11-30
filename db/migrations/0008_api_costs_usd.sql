-- Costs are tracked in US dollars. A model's cost_per_second is Higgsfield's
-- published API price per second of output (higgsfield.ai/higgsfield-api,
-- November 2026), so render_jobs.estimated_credits and credits_used are USD.
UPDATE model_registry SET cost_per_second = 0.1257 WHERE model_id = 'kling-4-0';
UPDATE model_registry SET cost_per_second = 0.1177 WHERE model_id = 'seedance-2-5';
UPDATE model_registry SET cost_per_second = 0.051 WHERE model_id = 'wan-3-0-prime';
UPDATE registry_meta SET global_version = global_version + 1 WHERE id = 1;

-- Claude API calls, priced from token usage. project_id is set for calls made
-- for a project; usage_group ties concept generation to the concepts it made.
CREATE TABLE api_usage (
  id TEXT PRIMARY KEY,
  business_id TEXT REFERENCES business_profiles(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  usage_group TEXT,
  service TEXT NOT NULL,
  model TEXT NOT NULL,
  purpose TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX api_usage_project ON api_usage (project_id);
CREATE INDEX api_usage_group ON api_usage (usage_group);

ALTER TABLE concepts ADD COLUMN usage_group TEXT;
