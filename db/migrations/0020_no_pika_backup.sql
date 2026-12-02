-- Each Higgsfield model (Kling 4.0, Seedance 2.5, Wan 3.0 Prime) now runs only on
-- Higgsfield. Pika is used for Gemini Omni alone, so the Pika backups added in 0017
-- are removed. When Higgsfield is out of credits, a scene falls back to a model on a
-- provider that still has credits (Gemini Omni) instead.
UPDATE model_registry SET request_config = request_config - 'backup' WHERE request_config ? 'backup';
