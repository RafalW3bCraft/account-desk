-- Opt-in saved conversations. Temporary chats are held in the browser only and never stored here.
CREATE TABLE IF NOT EXISTS conversations (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  message_count INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS conversations_recent ON conversations(owner, updated DESC);
CREATE TABLE IF NOT EXISTS conversation_messages (
  owner TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 12000),
  created INTEGER NOT NULL,
  PRIMARY KEY (owner, conversation_id, position)
);
