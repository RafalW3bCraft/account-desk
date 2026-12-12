CREATE TABLE IF NOT EXISTS live_receipts (
  owner TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  kind TEXT NOT NULL,
  nonce TEXT NOT NULL,
  updated INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('review','dispatching','uncertain','confirmed','verified')),
  receipt TEXT,
  PRIMARY KEY(owner, fingerprint)
);
