-- Explicit, owner-scoped user memory. No prompts or provider responses are stored here.
CREATE TABLE memories (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 120),
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  expires INTEGER,
  PRIMARY KEY (owner, id)
);
CREATE INDEX memories_recent ON memories(owner, updated DESC);
CREATE INDEX memories_expiry ON memories(owner, expires) WHERE expires IS NOT NULL;
