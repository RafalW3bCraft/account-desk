-- Connection metadata (no credentials), bounded audit trail and owner-scoped MCP servers.
CREATE TABLE IF NOT EXISTS connector_meta (
  owner TEXT NOT NULL,
  provider TEXT NOT NULL,
  account TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('connected','disconnected','expired','error')),
  scopes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(scopes)),
  updated INTEGER NOT NULL,
  PRIMARY KEY (owner, provider, account)
);
CREATE TABLE IF NOT EXISTS audit_events (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  action TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('success','failure','denied','held')),
  detail TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS audit_recent ON audit_events(owner, created DESC);
CREATE TABLE IF NOT EXISTS mcp_servers (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  url TEXT NOT NULL,
  tools TEXT NOT NULL CHECK (json_valid(tools)),
  protocol TEXT NOT NULL CHECK (protocol IN ('legacy','2026-07-28')),
  requires_token INTEGER NOT NULL DEFAULT 0 CHECK (requires_token IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  revision TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);
