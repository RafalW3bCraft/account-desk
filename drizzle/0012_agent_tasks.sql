-- Bounded, owner-scoped agent tasks with explicit steps, evidence and artifacts.
CREATE TABLE IF NOT EXISTS agent_tasks (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  goal TEXT NOT NULL CHECK (length(goal) BETWEEN 1 AND 3000),
  intent TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned','running','waiting_input','waiting_approval','completed','cancelled','blocked','failed')),
  plan TEXT NOT NULL CHECK (json_valid(plan)),
  state TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(state)),
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS agent_tasks_recent ON agent_tasks(owner, updated DESC);
CREATE TABLE IF NOT EXISTS agent_steps (
  owner TEXT NOT NULL,
  task_id TEXT NOT NULL,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  tool TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','running','completed','failed','blocked','cancelled','waiting_approval')),
  depends_on TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(depends_on)),
  input TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(input)),
  output TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(output)),
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  started INTEGER,
  finished INTEGER,
  PRIMARY KEY (owner, task_id, id)
);
CREATE INDEX IF NOT EXISTS agent_steps_order ON agent_steps(owner, task_id, position);
CREATE TABLE IF NOT EXISTS agent_evidence (
  owner TEXT NOT NULL,
  task_id TEXT NOT NULL,
  id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  account TEXT,
  title TEXT,
  url TEXT,
  revision TEXT,
  excerpt TEXT,
  retrieved INTEGER NOT NULL,
  PRIMARY KEY (owner, task_id, id)
);
CREATE TABLE IF NOT EXISTS agent_artifacts (
  owner TEXT NOT NULL,
  task_id TEXT NOT NULL,
  id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL CHECK (length(content) <= 12000),
  created INTEGER NOT NULL,
  PRIMARY KEY (owner, task_id, id)
);
