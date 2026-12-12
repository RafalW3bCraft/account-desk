CREATE INDEX IF NOT EXISTS live_recent ON live_receipts(owner,updated DESC);
