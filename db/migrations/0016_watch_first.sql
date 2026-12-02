-- "Let me watch it first" on the Make a video page: Rample plans and makes the video
-- without stopping (like "Post it for me"), then waits for the owner to post it.
-- true keeps every existing autopilot project's behaviour (it posts by itself).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS autopilot_post BOOLEAN NOT NULL DEFAULT true;
