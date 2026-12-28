-- Human decisions. Kept apart from the pipeline's database so that rebuilding
-- forecasts can never erase an approval. Portable between SQLite and Postgres.
-- Each visitor works in their own workspace, so public demo users cannot
-- overwrite one another.

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  settings TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS draft_orders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'approved', 'rejected')),
  source TEXT NOT NULL CHECK (source IN ('recommendations', 'assistant')),
  order_date TEXT NOT NULL,
  expected_date TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS draft_order_items (
  draft_order_id TEXT NOT NULL REFERENCES draft_orders(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  recommended_quantity INTEGER NOT NULL,
  unit_price DOUBLE PRECISION NOT NULL,
  rationale TEXT NOT NULL,
  PRIMARY KEY (draft_order_id, sku)
);

CREATE TABLE IF NOT EXISTS recommendation_decisions (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  business_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('approved', 'rejected', 'draft_created')),
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  recommended_quantity INTEGER NOT NULL,
  order_date TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  draft_order_id TEXT REFERENCES draft_orders(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, sku)
);

CREATE TABLE IF NOT EXISTS approval_history (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('recommendation', 'purchase_order')),
  subject_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_checkpoints (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  parent_id TEXT,
  type TEXT NOT NULL,
  checkpoint TEXT NOT NULL,
  metadata TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE TABLE IF NOT EXISTS agent_writes (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  channel TEXT NOT NULL,
  type TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);

CREATE INDEX IF NOT EXISTS ix_draft_orders_workspace ON draft_orders (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS ix_approval_history_workspace ON approval_history (workspace_id, created_at);
