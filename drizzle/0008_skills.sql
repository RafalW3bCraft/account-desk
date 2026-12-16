-- Owner-scoped skill installation state and reviewed personal templates.
-- Manifests are data only; no executable scripts or code are stored.
CREATE TABLE skills (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  publisher TEXT NOT NULL,
  version TEXT NOT NULL,
  description TEXT NOT NULL,
  permissions TEXT NOT NULL CHECK (json_valid(permissions)),
  tools TEXT NOT NULL CHECK (json_valid(tools)),
  destinations TEXT NOT NULL CHECK (json_valid(destinations)),
  examples TEXT NOT NULL CHECK (json_valid(examples)),
  builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);
CREATE INDEX skills_recent ON skills(owner, pinned DESC, updated DESC);
