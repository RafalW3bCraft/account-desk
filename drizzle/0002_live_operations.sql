CREATE TABLE operations (owner TEXT NOT NULL, client TEXT NOT NULL, operation TEXT NOT NULL, status TEXT NOT NULL, receipt TEXT, PRIMARY KEY(owner,client,operation));
