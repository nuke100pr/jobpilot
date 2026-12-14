-- JobPilot schema v1.
-- Every user-owned row carries user_id, and every query filters on it.

CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- fast ILIKE search on company/title

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text NOT NULL UNIQUE,
  name             text NOT NULL DEFAULT '',
  google_sub       text UNIQUE,
  is_admin         boolean NOT NULL DEFAULT false,
  daily_llm_quota  integer NOT NULL DEFAULT 200,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- Personal access tokens (for the MCP server, scripts). Only the hash is stored.
CREATE TABLE api_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        text NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  scopes      text[] NOT NULL,
  expires_at  timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_tokens_user ON api_tokens (user_id);

CREATE TABLE workspaces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         text NOT NULL CHECK (role IN ('owner', 'mentor', 'member')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);

CREATE TABLE profiles (
  user_id        uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  master_resume  jsonb,
  target_roles   text[] NOT NULL DEFAULT '{}',
  locations      text[] NOT NULL DEFAULT '{}',
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source       text NOT NULL,                 -- linkedin | greenhouse | lever | ... | web
  external_id  text,                          -- the site's own job id, when we can extract it
  fingerprint  text NOT NULL,                 -- hash(company, title, location) for unknown sites
  url          text NOT NULL,
  company      text NOT NULL,
  company_norm text NOT NULL,
  title        text NOT NULL,
  location     text,
  salary       text,
  skills       text[] NOT NULL DEFAULT '{}',
  jd_text      text NOT NULL DEFAULT '',
  summary      text NOT NULL DEFAULT '',
  parse_status text NOT NULL DEFAULT 'parsed' CHECK (parse_status IN ('pending', 'parsed', 'failed')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- One row per job per user: saving twice is an upsert, never a duplicate.
CREATE UNIQUE INDEX jobs_user_source_ext ON jobs (user_id, source, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX jobs_user_fingerprint ON jobs (user_id, fingerprint) WHERE external_id IS NULL;
CREATE INDEX jobs_user_company ON jobs (user_id, company_norm);

CREATE TABLE applications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id          uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'saved'
                  CHECK (status IN ('saved','applied','assessment','interview','offer','rejected','ghosted','withdrawn')),
  applied_at      timestamptz,
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  next_action     text,
  next_action_at  timestamptz,
  match_score     integer,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id)
);
-- The board: "my applications in status X, most recently changed first".
CREATE INDEX applications_user_status ON applications (user_id, status, status_changed_at DESC);
-- The reminder job: "everything due before now".
CREATE INDEX applications_next_action ON applications (next_action_at) WHERE next_action_at IS NOT NULL;

-- Timeline + audit trail. Every change, by any path, writes one row here.
CREATE TABLE events (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  type            text NOT NULL,       -- saved | status_changed | note | email | reminder_set | contact_added | resume_tailored | undo
  payload         jsonb NOT NULL DEFAULT '{}',
  source          text NOT NULL,       -- extension | user | chat | mcp | email | system | review
  confidence      real,
  undone_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_application ON events (application_id, created_at DESC);

-- Clues that link incoming emails to applications. Grows as emails get linked.
CREATE TABLE match_signals (
  id              bigserial PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  kind            text NOT NULL,
  value           text NOT NULL,
  source          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (application_id, kind, value)
);
-- One query finds every application sharing any clue with an email.
CREATE INDEX match_signals_lookup ON match_signals (user_id, kind, value);

CREATE TABLE emails (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gmail_id        text NOT NULL,
  thread_id       text NOT NULL,
  sender          text NOT NULL,
  subject         text NOT NULL DEFAULT '',
  snippet         text NOT NULL DEFAULT '',
  received_at     timestamptz NOT NULL,
  classification  text,
  extracted       jsonb,
  match_status    text NOT NULL DEFAULT 'pending'
                  CHECK (match_status IN ('pending','auto_linked','needs_review','linked','new_application','ignored')),
  match_candidates jsonb,                -- ranked candidates with scores + reasons, shown in the review UI
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, gmail_id)             -- processing the same email twice is a no-op
);
CREATE INDEX emails_user_received ON emails (user_id, received_at DESC);
CREATE INDEX emails_review ON emails (user_id, received_at DESC) WHERE match_status = 'needs_review';

-- An email can be about more than one application ("Both").
CREATE TABLE email_links (
  email_id        uuid NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  linked_by       text NOT NULL,          -- auto | user
  score           integer,
  PRIMARY KEY (email_id, application_id)
);
CREATE INDEX email_links_application ON email_links (application_id);

CREATE TABLE contacts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id  uuid REFERENCES applications(id) ON DELETE SET NULL,
  name            text NOT NULL,
  email           text,
  role            text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contacts_user ON contacts (user_id);

CREATE TABLE reminders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id  uuid REFERENCES applications(id) ON DELETE CASCADE,
  due_at          timestamptz NOT NULL,
  text            text NOT NULL,
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reminders_due ON reminders (due_at) WHERE sent_at IS NULL;

CREATE TABLE resume_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id  uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  resume          jsonb NOT NULL,
  match_score     integer NOT NULL,
  feedback        smallint,               -- -1 / 1 from the user
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX resume_versions_app ON resume_versions (application_id, created_at DESC);

CREATE TABLE agent_memory (
  id          bigserial PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id   text NOT NULL,
  role        text NOT NULL CHECK (role IN ('user','assistant','tool')),
  content     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_memory_thread ON agent_memory (user_id, thread_id, id DESC);

-- One row per model call: cost tracking and per-user daily quotas.
CREATE TABLE llm_calls (
  id          bigserial PRIMARY KEY,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  alias       text NOT NULL,
  provider    text NOT NULL,
  model       text NOT NULL,
  tokens_in   integer NOT NULL DEFAULT 0,
  tokens_out  integer NOT NULL DEFAULT 0,
  cost_usd    numeric(12, 6) NOT NULL DEFAULT 0,
  latency_ms  integer NOT NULL,
  ok          boolean NOT NULL,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX llm_calls_user_day ON llm_calls (user_id, created_at DESC);

-- Gmail and other connections. Tokens are encrypted by the API before storage.
CREATE TABLE oauth_connections (
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         text NOT NULL,
  encrypted_token  text NOT NULL,
  scopes           text[] NOT NULL DEFAULT '{}',
  sync_cursor      text,                 -- Gmail historyId
  last_synced_at   timestamptz,
  PRIMARY KEY (user_id, provider)
);

-- Telegram / Slack accounts linked to a user.
CREATE TABLE chat_links (
  provider     text NOT NULL,
  external_id  text NOT NULL,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, external_id)
);

CREATE INDEX jobs_search_trgm ON jobs USING gin ((company || ' ' || title) gin_trgm_ops);
