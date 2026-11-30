-- Owners can disable photos in bulk: a disabled photo stays in the library but is
-- never used in new ideas, storyboards or the library-minimum count until re-enabled.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT false;
