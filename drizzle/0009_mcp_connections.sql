-- A per-owner enablement revision, not credentials or arbitrary destination URLs.
CREATE TABLE mcp_connection_state (
  owner TEXT NOT NULL,
  server_id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  revision TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY(owner, server_id)
);
