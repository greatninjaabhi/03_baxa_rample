-- "Create & post automatically" (Create page): the owner acknowledged the heads-up and asked
-- Rample to draft, render and post this one manual video without stopping for approval.
-- Off by default, so every existing project keeps the manual path unchanged.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS autopilot BOOLEAN NOT NULL DEFAULT false;
