CREATE TABLE IF NOT EXISTS sp_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sp_users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT COLLATE NOCASE UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  roles TEXT NOT NULL CHECK (json_valid(roles)),
  active INTEGER NOT NULL DEFAULT TRUE,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sp_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  csrf TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY(user_id) REFERENCES sp_users(id)
);

CREATE TABLE IF NOT EXISTS sp_customers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  industry TEXT NOT NULL,
  contact TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(owner_id) REFERENCES sp_users(id)
);

CREATE TABLE IF NOT EXISTS sp_products (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT COLLATE NOCASE UNIQUE NOT NULL,
  name TEXT NOT NULL,
  cas TEXT NOT NULL,
  description TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS sp_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT COLLATE NOCASE UNIQUE NOT NULL,
  title TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  scene TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  edition INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  body TEXT NOT NULL CHECK (json_valid(body)),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(customer_id) REFERENCES sp_customers(id),
  FOREIGN KEY(owner_id) REFERENCES sp_users(id)
);

CREATE TABLE IF NOT EXISTS sp_proposal_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  actor_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(proposal_id,edition,revision)
);

CREATE TABLE IF NOT EXISTS sp_approval_requests (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  snapshot_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS sp_approval_requests_proposal_id ON sp_approval_requests(proposal_id);

CREATE TABLE IF NOT EXISTS sp_approval_steps (
  id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL,
  role TEXT NOT NULL,
  assignee_id TEXT NOT NULL,
  status TEXT NOT NULL,
  comment TEXT,
  decided_at TEXT,
  UNIQUE(request_id,role),
  FOREIGN KEY(request_id) REFERENCES sp_approval_requests(id)
);

CREATE TABLE IF NOT EXISTS sp_exports (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  format TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sp_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  proposal_id TEXT,
  action TEXT NOT NULL,
  details TEXT NOT NULL CHECK (json_valid(details)),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sp_documents (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  proposal_id TEXT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(proposal_id) REFERENCES sp_proposals(id),
  FOREIGN KEY(created_by) REFERENCES sp_users(id)
);
CREATE INDEX IF NOT EXISTS sp_documents_proposal_id ON sp_documents(proposal_id);

CREATE TABLE IF NOT EXISTS sp_document_versions (
  id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  storage_provider TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  text_content TEXT NOT NULL,
  parse_notes TEXT NOT NULL CHECK (json_valid(parse_notes)),
  pdf_pages TEXT CHECK (json_valid(pdf_pages)),
  status TEXT NOT NULL DEFAULT 'draft',
  allow_model INTEGER NOT NULL DEFAULT FALSE,
  expires_on TEXT NULL,
  created_by TEXT NOT NULL,
  reviewed_by TEXT NULL,
  review_note TEXT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at TEXT NULL,
  UNIQUE(document_id,version),
  FOREIGN KEY(document_id) REFERENCES sp_documents(id)
);
CREATE INDEX IF NOT EXISTS sp_document_versions_status ON sp_document_versions(status);

CREATE TABLE IF NOT EXISTS sp_review_assignments (
  owner_id TEXT PRIMARY KEY NOT NULL,
  chemist_id TEXT NOT NULL,
  compliance_id TEXT NOT NULL,
  leader_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY(owner_id) REFERENCES sp_users(id)
);

CREATE TABLE IF NOT EXISTS sp_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  input_snapshot TEXT NOT NULL CHECK (json_valid(input_snapshot)),
  status TEXT NOT NULL DEFAULT 'queued',
  result_json TEXT NULL CHECK (result_json IS NULL OR json_valid(result_json)),
  usage_json TEXT NULL CHECK (usage_json IS NULL OR json_valid(usage_json)),
  error_message TEXT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT FALSE,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT NULL,
  finished_at TEXT NULL,
  applied_at TEXT NULL,
  UNIQUE(proposal_id,request_key),
  FOREIGN KEY(proposal_id) REFERENCES sp_proposals(id)
);
CREATE INDEX IF NOT EXISTS sp_jobs_status_created_at ON sp_jobs(status,created_at);

CREATE TABLE IF NOT EXISTS sp_job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(job_id) REFERENCES sp_jobs(id)
);
CREATE INDEX IF NOT EXISTS sp_job_events_job_id_id ON sp_job_events(job_id,id);

CREATE TABLE IF NOT EXISTS sp_product_specs (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  parameters TEXT NOT NULL CHECK (json_valid(parameters)),
  status TEXT NOT NULL DEFAULT 'draft',
  created_by TEXT NOT NULL,
  reviewed_by TEXT NULL,
  review_note TEXT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at TEXT NULL,
  UNIQUE(product_id,version),
  FOREIGN KEY(product_id) REFERENCES sp_products(id)
);

CREATE TABLE IF NOT EXISTS sp_artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL,
  format TEXT NOT NULL,
  renderer_version TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  storage_provider TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(request_id,format),
  FOREIGN KEY(request_id) REFERENCES sp_approval_requests(id)
);

CREATE TABLE IF NOT EXISTS sp_templates (
  id TEXT PRIMARY KEY NOT NULL,
  family_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  industry TEXT NOT NULL,
  definition TEXT NOT NULL CHECK (json_valid(definition)),
  active INTEGER NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sp_risks (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  title TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  blocking INTEGER NOT NULL,
  evidence TEXT NULL CHECK (evidence IS NULL OR json_valid(evidence)),
  status TEXT NOT NULL DEFAULT 'open',
  note TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS sp_risks_proposal_id ON sp_risks(proposal_id);

CREATE TABLE IF NOT EXISTS sp_requirement_batches (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  candidates TEXT NOT NULL CHECK (json_valid(candidates)),
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  applied_at TEXT NULL
);
CREATE INDEX IF NOT EXISTS sp_requirement_batches_proposal_id ON sp_requirement_batches(proposal_id);

CREATE TABLE IF NOT EXISTS sp_pcba_profiles (
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  profile TEXT NOT NULL CHECK (json_valid(profile)),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(proposal_id,edition),
  FOREIGN KEY(proposal_id) REFERENCES sp_proposals(id)
);

CREATE TABLE IF NOT EXISTS sp_pcba_profile_versions (
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  profile TEXT NOT NULL CHECK (json_valid(profile)),
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  proposal_revision INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(proposal_id,edition,revision),
  UNIQUE(proposal_id,edition,request_id),
  FOREIGN KEY(proposal_id) REFERENCES sp_proposals(id)
);

CREATE TABLE IF NOT EXISTS sp_workspace_runs (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  input_snapshot TEXT NOT NULL CHECK (json_valid(input_snapshot)),
  status TEXT NOT NULL DEFAULT 'queued',
  result_json TEXT NULL CHECK (result_json IS NULL OR json_valid(result_json)),
  usage_json TEXT NULL CHECK (usage_json IS NULL OR json_valid(usage_json)),
  error_message TEXT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT FALSE,
  lease_owner TEXT NULL,
  lease_until TEXT NULL,
  model_requests INTEGER NOT NULL DEFAULT 0,
  apply_hash TEXT NULL,
  applied_revision INTEGER NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT NULL,
  finished_at TEXT NULL,
  applied_at TEXT NULL,
  UNIQUE(proposal_id,request_key),
  FOREIGN KEY(proposal_id) REFERENCES sp_proposals(id)
);
CREATE INDEX IF NOT EXISTS sp_workspace_runs_status_lease_until ON sp_workspace_runs(status,lease_until);

CREATE TABLE IF NOT EXISTS sp_workspace_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(run_id) REFERENCES sp_workspace_runs(id)
);
CREATE INDEX IF NOT EXISTS sp_workspace_events_run_id_id ON sp_workspace_events(run_id,id);

CREATE TABLE IF NOT EXISTS sp_project_controls (
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  finance_id TEXT NULL,
  quality_id TEXT NULL,
  legal_id TEXT NULL,
  PRIMARY KEY(proposal_id,edition),
  FOREIGN KEY(proposal_id) REFERENCES sp_proposals(id)
);

CREATE TABLE IF NOT EXISTS sp_project_records (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  kind TEXT NOT NULL,
  revision INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  dependencies TEXT NOT NULL CHECK (json_valid(dependencies)),
  status TEXT NOT NULL DEFAULT 'candidate',
  created_by TEXT NOT NULL,
  confirmed_by TEXT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(proposal_id) REFERENCES sp_proposals(id)
);
CREATE INDEX IF NOT EXISTS sp_project_records_proposal_id_edition ON sp_project_records(proposal_id,edition);

CREATE TABLE IF NOT EXISTS sp_project_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  actor_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(record_id,revision),
  FOREIGN KEY(record_id) REFERENCES sp_project_records(id)
);

CREATE TABLE IF NOT EXISTS sp_project_receipts (
  proposal_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK (json_valid(result)),
  PRIMARY KEY(proposal_id,request_id)
);

CREATE TABLE IF NOT EXISTS sp_project_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id TEXT NOT NULL,
  edition INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  resolved INTEGER NOT NULL DEFAULT FALSE,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS sp_project_events_proposal_id_edition ON sp_project_events(proposal_id,edition);

CREATE TABLE IF NOT EXISTS sp_workspace_auto_policies (
  proposal_id TEXT NOT NULL REFERENCES sp_proposals(id),
  edition INTEGER NOT NULL,
  id TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  kinds TEXT NOT NULL CHECK (json_valid(kinds)),
  source_ids TEXT NOT NULL CHECK (json_valid(source_ids)),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  request_limit INTEGER NOT NULL CHECK (request_limit BETWEEN 0 AND 100),
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests BETWEEN 0 AND request_limit),
  after_event_id INTEGER NOT NULL,
  PRIMARY KEY (proposal_id, edition)
);

CREATE TABLE IF NOT EXISTS sp_workspace_auto_attempts (
  event_id INTEGER PRIMARY KEY REFERENCES sp_project_events(id),
  proposal_id TEXT NOT NULL REFERENCES sp_proposals(id),
  edition INTEGER NOT NULL,
  trigger_key TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  run_id TEXT UNIQUE REFERENCES sp_workspace_runs(id),
  skipped_reason TEXT,
  UNIQUE (proposal_id, edition, trigger_key),
  CHECK ((run_id IS NULL) != (skipped_reason IS NULL))
);

CREATE TABLE IF NOT EXISTS sp_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  proposal_id TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  channel TEXT NOT NULL,
  delivered_at TEXT NOT NULL,
  artifact_hash TEXT NOT NULL,
  note TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(proposal_id,request_id),
  FOREIGN KEY(approval_id) REFERENCES sp_approval_requests(id)
);
