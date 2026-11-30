-- Mock media mode is gone: only real video providers may be in the registry.
-- Pins on a removed model cascade away; fallbacks pointing at one are cleared.
DELETE FROM model_registry WHERE provider = 'mock';
ALTER TABLE model_registry DROP CONSTRAINT IF EXISTS model_registry_provider_check;
ALTER TABLE model_registry ADD CONSTRAINT model_registry_provider_check CHECK (provider IN ('higgsfield', 'pika'));
