-- Up Migration
-- True while the owner has the one push of a state that they must end (event
-- triggers spec 5.11). A state that ends sets it back, so the next one pushes.
ALTER TABLE runner_github
  ADD COLUMN pushed boolean NOT NULL DEFAULT false;
ALTER TABLE runner_github_repositories
  ADD COLUMN pushed boolean NOT NULL DEFAULT false;

-- Down Migration
ALTER TABLE runner_github_repositories DROP COLUMN pushed;
ALTER TABLE runner_github DROP COLUMN pushed;
