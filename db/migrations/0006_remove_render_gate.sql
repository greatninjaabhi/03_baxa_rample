-- Removes the database spend gate: render jobs no longer require an approved
-- storyboard version or a valid policy approval. Spend is still recorded in
-- budget_ledger, but no budget or credit cap is enforced anywhere.
DROP TRIGGER IF EXISTS render_jobs_gate ON render_jobs;
DROP FUNCTION IF EXISTS enforce_render_gate();
