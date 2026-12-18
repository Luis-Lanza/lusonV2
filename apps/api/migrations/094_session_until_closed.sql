-- Sessions stay connected until closed: no inactivity or absolute time ceiling.
ALTER TABLE auth_sessions DROP COLUMN absolute_deadline, DROP COLUMN idle_deadline;
ALTER TABLE auth_sessions ADD CHECK (last_seen_at >= created_at);
