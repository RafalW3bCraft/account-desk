-- Explicitly requested, fictional tasks; no live provider data or credentials.
CREATE TABLE practice_tasks (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  expires INTEGER NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  PRIMARY KEY (owner, id)
);
CREATE INDEX practice_expiry ON practice_tasks(owner, expires);
