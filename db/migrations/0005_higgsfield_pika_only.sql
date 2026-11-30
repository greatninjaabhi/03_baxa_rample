-- Only Higgsfield and Pika models may be used. Removes the Gemini API entry
-- (Gemini Omni) in case migration 0004 ran, and restricts providers again.
DELETE FROM model_registry WHERE provider NOT IN ('higgsfield', 'pika', 'mock');
ALTER TABLE model_registry DROP CONSTRAINT IF EXISTS model_registry_provider_check;
ALTER TABLE model_registry ADD CONSTRAINT model_registry_provider_check CHECK (provider IN ('higgsfield', 'pika', 'mock'));
UPDATE registry_meta SET global_version = global_version + 1 WHERE id = 1;
