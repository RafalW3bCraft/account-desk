-- Explicitly saved references, not messages, document text, credentials, or prompts.
CREATE TABLE followup_checkpoints (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  thread_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  gmail_account TEXT NOT NULL,
  drive_account TEXT NOT NULL,
  zone TEXT NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY(owner,id)
);
CREATE INDEX followup_recent ON followup_checkpoints(owner,expires DESC);
ALTER TABLE live_receipts ADD COLUMN followup_id TEXT;
CREATE INDEX live_receipt_followup ON live_receipts(owner,followup_id,kind,state) WHERE followup_id IS NOT NULL;
