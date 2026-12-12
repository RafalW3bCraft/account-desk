CREATE TABLE desks (owner TEXT NOT NULL, client TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, PRIMARY KEY (owner, client));
