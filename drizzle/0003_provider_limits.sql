-- One fixed-window counter per authenticated owner, shared across clients.
CREATE TABLE IF NOT EXISTS provider_limits (
  owner TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  calls INTEGER NOT NULL CHECK (calls > 0)
);
