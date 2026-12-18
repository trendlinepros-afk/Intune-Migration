-- Intune Migration Platform - initial schema

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  global_role   TEXT NOT NULL DEFAULT 'none',          -- none | global_admin | global_tech | global_readonly
  disabled      BOOLEAN NOT NULL DEFAULT FALSE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  ip          TEXT
);

CREATE TABLE tenants (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                TEXT NOT NULL,
  notes               TEXT NOT NULL DEFAULT '',
  enrollment_token    TEXT NOT NULL UNIQUE,
  branding_name       TEXT NOT NULL DEFAULT '',
  branding_color      TEXT NOT NULL DEFAULT '#2563eb',
  branding_logo       TEXT,                                -- data URL
  support_text        TEXT NOT NULL DEFAULT '',
  entra_tenant_id     TEXT NOT NULL DEFAULT '',
  graph_client_id     TEXT NOT NULL DEFAULT '',
  graph_client_secret TEXT NOT NULL DEFAULT '',            -- AES-GCM encrypted
  entra_synced_at     TIMESTAMPTZ,
  archived            BOOLEAN NOT NULL DEFAULT FALSE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tenant_access (
  user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role      TEXT NOT NULL,                                   -- admin | tech | readonly
  PRIMARY KEY (user_id, tenant_id)
);

CREATE TABLE entra_users (
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  object_id     TEXT NOT NULL,
  upn           TEXT NOT NULL,
  display_name  TEXT NOT NULL DEFAULT '',
  mail          TEXT NOT NULL DEFAULT '',
  given_name    TEXT NOT NULL DEFAULT '',
  surname       TEXT NOT NULL DEFAULT '',
  sam_name      TEXT NOT NULL DEFAULT '',
  enabled       BOOLEAN NOT NULL DEFAULT TRUE,
  source        TEXT NOT NULL DEFAULT 'graph',              -- graph | manual
  PRIMARY KEY (tenant_id, object_id)
);

CREATE TABLE profiles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  archived    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE profile_versions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id    UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  version       INT NOT NULL,
  config        JSONB NOT NULL,
  notes         TEXT NOT NULL DEFAULT '',
  ppkg_name     TEXT,
  ppkg_sha256   TEXT,
  ppkg_size     INT,
  ppkg_data     BYTEA,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (profile_id, version)
);

CREATE TABLE devices (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  machine_guid       TEXT NOT NULL,
  hostname           TEXT NOT NULL,
  serial             TEXT NOT NULL DEFAULT '',
  manufacturer       TEXT NOT NULL DEFAULT '',
  model              TEXT NOT NULL DEFAULT '',
  os_name            TEXT NOT NULL DEFAULT '',
  os_build           TEXT NOT NULL DEFAULT '',
  join_type          TEXT NOT NULL DEFAULT 'unknown',     -- workgroup | domain | entra | hybrid | unknown
  domain_name        TEXT NOT NULL DEFAULT '',
  agent_version      TEXT NOT NULL DEFAULT '',
  agent_key_hash     TEXT NOT NULL,
  profile_version_id UUID REFERENCES profile_versions(id) ON DELETE SET NULL,
  state              TEXT NOT NULL DEFAULT 'registered',
  -- registered | ready | not_ready | queued | migrating | awaiting_logon | completed | failed | rolled_back | uninstalling | uninstalled
  state_detail       TEXT NOT NULL DEFAULT '',
  readiness          JSONB,
  readiness_at       TIMESTAMPTZ,
  inventory          JSONB,
  last_seen_at       TIMESTAMPTZ,
  last_ip            TEXT,
  recovery_admin_user TEXT,
  recovery_admin_secret TEXT,                               -- AES-GCM encrypted
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  uninstalled_at     TIMESTAMPTZ,
  UNIQUE (tenant_id, machine_guid)
);
CREATE INDEX devices_tenant_idx ON devices(tenant_id);

CREATE TABLE user_mappings (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id        UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  source_sid       TEXT NOT NULL,
  source_username  TEXT NOT NULL,
  source_path      TEXT NOT NULL DEFAULT '',
  target_upn       TEXT NOT NULL DEFAULT '',
  target_object_id TEXT NOT NULL DEFAULT '',
  target_sid       TEXT NOT NULL DEFAULT '',
  match_method     TEXT NOT NULL DEFAULT 'none',          -- none | auto | manual | csv
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (device_id, source_sid)
);

CREATE TABLE migrations (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id          UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  profile_version_id UUID REFERENCES profile_versions(id) ON DELETE SET NULL,
  status             TEXT NOT NULL DEFAULT 'queued',      -- queued | running | awaiting_logon | succeeded | failed | rolled_back | cancelled
  current_step       TEXT NOT NULL DEFAULT '',
  mappings           JSONB NOT NULL DEFAULT '[]',
  summary            JSONB,
  error              TEXT,
  started_by         UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at         TIMESTAMPTZ,
  finished_at        TIMESTAMPTZ
);
CREATE INDEX migrations_device_idx ON migrations(device_id);

CREATE TABLE migration_steps (
  migration_id UUID NOT NULL REFERENCES migrations(id) ON DELETE CASCADE,
  key          TEXT NOT NULL,
  name         TEXT NOT NULL,
  ord          INT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',           -- pending | running | succeeded | warning | failed | skipped
  message      TEXT NOT NULL DEFAULT '',
  details      JSONB,
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ,
  PRIMARY KEY (migration_id, key)
);

CREATE TABLE device_logs (
  id           BIGSERIAL PRIMARY KEY,
  device_id    UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  migration_id UUID REFERENCES migrations(id) ON DELETE SET NULL,
  ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  level        TEXT NOT NULL DEFAULT 'info',
  message      TEXT NOT NULL
);
CREATE INDEX device_logs_device_idx ON device_logs(device_id, id DESC);

CREATE TABLE commands (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id    UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  type         TEXT NOT NULL,                            -- readiness_check | start_migration | rollback | cancel | uninstall
  payload      JSONB NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'pending',          -- pending | delivered | completed | failed | cancelled
  result       JSONB,
  created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
CREATE INDEX commands_device_idx ON commands(device_id, status);

CREATE TABLE agent_releases (
  version     TEXT PRIMARY KEY,
  sha256      TEXT NOT NULL,
  size        INT NOT NULL,
  data        BYTEA NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  is_current  BOOLEAN NOT NULL DEFAULT FALSE,
  source      TEXT NOT NULL DEFAULT 'upload',            -- bundled | upload
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id         BIGSERIAL PRIMARY KEY,
  ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  username   TEXT NOT NULL DEFAULT '',
  tenant_id  UUID REFERENCES tenants(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  details    JSONB
);
CREATE INDEX audit_ts_idx ON audit_log(ts DESC);
