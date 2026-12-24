-- TrustFarm Next Phase: multi-tenant platform schema, backfill and RLS.
-- Additive and safe to run against the legacy 8-table schema. Existing rows are preserved.
-- The legacy base tables are also created here (IF NOT EXISTS) so a completely empty
-- database can be provisioned by migrations alone without relying on db/init.sql.

CREATE TABLE IF NOT EXISTS farms (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  location TEXT,
  crop TEXT
);

CREATE TABLE IF NOT EXISTS zones (
  id SERIAL PRIMARY KEY,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('farmer','officer','admin')),
  farm_id INT REFERENCES farms(id)
);

CREATE TABLE IF NOT EXISTS readings (
  id BIGSERIAL PRIMARY KEY,
  zone_id INT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL,
  soil1 REAL, soil2 REAL, temp REAL, hum REAL, rain REAL, flow REAL,
  batt_v REAL, batt_soc REAL, gen_w REAL, load_w REAL
);
CREATE INDEX IF NOT EXISTS idx_readings_zone_ts ON readings (zone_id, ts DESC);

CREATE TABLE IF NOT EXISTS trust_results (
  id BIGSERIAL PRIMARY KEY,
  zone_id INT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  level TEXT NOT NULL CHECK (level IN ('Green','Amber','Red')),
  score REAL NOT NULL,
  flags JSONB NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_trust_zone_ts ON trust_results (zone_id, ts DESC);

CREATE TABLE IF NOT EXISTS recommendations (
  id BIGSERIAL PRIMARY KEY,
  zone_id INT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  need TEXT,
  forecast_soil REAL,
  irrigate BOOLEAN NOT NULL DEFAULT FALSE,
  advice TEXT NOT NULL,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_rec_zone_ts ON recommendations (zone_id, ts DESC);

CREATE TABLE IF NOT EXISTS energy_records (
  id BIGSERIAL PRIMARY KEY,
  zone_id INT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  gen_w REAL, load_w REAL, batt_soc REAL,
  mode TEXT NOT NULL,
  irrigation_ok BOOLEAN NOT NULL,
  message TEXT
);
CREATE INDEX IF NOT EXISTS idx_energy_zone_ts ON energy_records (zone_id, ts DESC);

CREATE TABLE IF NOT EXISTS alerts (
  id BIGSERIAL PRIMARY KEY,
  zone_id INT REFERENCES zones(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  acknowledged BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS organizations (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('platform','customer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('onboarding','active','suspended','closing','closed')),
  timezone TEXT NOT NULL DEFAULT 'Asia/Colombo',
  country TEXT,
  assistant_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

INSERT INTO organizations (name, slug, type, status, timezone, country)
VALUES ('TrustFarm Platform', 'platform', 'platform', 'active', 'Asia/Colombo', 'LK')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO organizations (name, slug, type, status, timezone, country)
VALUES ('Demo Farm Cooperative', 'demo-farm', 'customer', 'active', 'Asia/Colombo', 'LK')
ON CONFLICT (slug) DO NOTHING;

-- Users: global identity + compatibility legacy role/farm_id columns.
ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'en';
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_recovery_hashes JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_logins INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE users ALTER COLUMN farm_id DROP NOT NULL;
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'farmer';

CREATE TABLE IF NOT EXISTS memberships (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN (
    'platform_owner','platform_admin','support_agent','technician',
    'owner','admin','farm_manager','field_employee','viewer','guest_consultant'
  )),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','suspended','revoked')),
  invited_by BIGINT REFERENCES users(id),
  joined_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT UNIQUE NOT NULL,
  device_label TEXT,
  ip_hash TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  mfa_level TEXT NOT NULL DEFAULT 'password',
  org_id INT REFERENCES organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS farms (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  location TEXT,
  crop TEXT
);
ALTER TABLE farms ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id);
ALTER TABLE farms ADD COLUMN IF NOT EXISTS district TEXT;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
ALTER TABLE farms ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Colombo';
ALTER TABLE farms ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE farms ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE farms ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE farms SET org_id = (SELECT id FROM organizations WHERE slug = 'demo-farm') WHERE org_id IS NULL;
ALTER TABLE farms ALTER COLUMN org_id SET NOT NULL;

CREATE TABLE IF NOT EXISTS farm_assignments (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id BIGINT NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  role_override TEXT,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (membership_id, farm_id)
);

CREATE TABLE IF NOT EXISTS service_grants (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  farm_id INT REFERENCES farms(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'read' CHECK (scope IN ('read','write','support','work_order')),
  reason TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at TIMESTAMPTZ NOT NULL,
  approved_by BIGINT REFERENCES users(id),
  created_by BIGINT REFERENCES users(id),
  work_order_id BIGINT,
  revoked_at TIMESTAMPTZ,
  revoked_by BIGINT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invitations (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  farm_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS farm_ownership_history (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id),
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  from_org_id INT REFERENCES organizations(id),
  to_org_id INT NOT NULL REFERENCES organizations(id),
  effective_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  recorded_by BIGINT REFERENCES users(id),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS zones (
  id SERIAL PRIMARY KEY,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  name TEXT NOT NULL
);
ALTER TABLE zones ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id);
ALTER TABLE zones ADD COLUMN IF NOT EXISTS area_ha DOUBLE PRECISION;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS soil_type TEXT;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE zones ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE zones z SET org_id = f.org_id FROM farms f WHERE z.farm_id = f.id AND z.org_id IS NULL;
ALTER TABLE zones ALTER COLUMN org_id SET NOT NULL;

CREATE TABLE IF NOT EXISTS crop_cycles (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  zone_id INT REFERENCES zones(id) ON DELETE SET NULL,
  crop_name TEXT NOT NULL,
  variety TEXT,
  planting_date DATE,
  expected_harvest DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('planned','active','harvested','abandoned')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS zone_profiles (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  zone_id INT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
  crop_cycle_id BIGINT REFERENCES crop_cycles(id) ON DELETE SET NULL,
  soil_thresholds JSONB NOT NULL DEFAULT '{"high_below":25,"medium_below":35,"wilting":20}'::jsonb,
  irrigation_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  sensor_calibration JSONB NOT NULL DEFAULT '{}'::jsonb,
  model_profile TEXT NOT NULL DEFAULT 'default-v1',
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tasks (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  zone_id INT REFERENCES zones(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  assignee_membership_id BIGINT REFERENCES memberships(id) ON DELETE SET NULL,
  created_by BIGINT REFERENCES users(id),
  due_at TIMESTAMPTZ,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','cancelled')),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS task_updates (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_user_id BIGINT REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS work_orders (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('install','repair','replace','inspect')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','scheduled','in_progress','completed','cancelled')),
  assignee_user_id BIGINT REFERENCES users(id),
  scheduled_for TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  notes TEXT,
  checklist JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS equipment_items (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT REFERENCES farms(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  serial TEXT,
  quantity INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'available',
  purchase_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS devices (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id),
  serial_uid TEXT UNIQUE NOT NULL,
  model TEXT NOT NULL DEFAULT 'esp32-trustfarm',
  hardware_revision TEXT,
  firmware_version TEXT,
  status TEXT NOT NULL DEFAULT 'inventory' CHECK (status IN (
    'inventory','provisioning','commissioning','active','offline','faulty','retired','stolen'
  )),
  blocklisted_at TIMESTAMPTZ,
  blocklist_reason TEXT,
  last_seen_at TIMESTAMPTZ,
  warranty_start DATE,
  warranty_end DATE,
  calibration JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS device_credentials (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id),
  device_id BIGINT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  credential_type TEXT NOT NULL DEFAULT 'password' CHECK (credential_type IN ('password','certificate')),
  secret_hash TEXT,
  fingerprint TEXT,
  mqtt_client_id TEXT UNIQUE NOT NULL,
  mqtt_username TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  rotated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS provisioning_tokens (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  device_id BIGINT REFERENCES devices(id) ON DELETE SET NULL,
  farm_id INT REFERENCES farms(id) ON DELETE CASCADE,
  zone_id INT REFERENCES zones(id) ON DELETE CASCADE,
  work_order_id BIGINT REFERENCES work_orders(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  claimed_by BIGINT REFERENCES users(id),
  attempts INT NOT NULL DEFAULT 0,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS device_assignments (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  device_id BIGINT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  zone_id INT NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
  installed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ,
  installed_by BIGINT REFERENCES users(id),
  removed_by BIGINT REFERENCES users(id),
  reason TEXT
);

-- Legacy bridge device per existing zone so old telemetry keeps a real device identity.
INSERT INTO devices (org_id, serial_uid, model, firmware_version, status, created_at)
SELECT z.org_id, 'legacy-zone-' || z.id, 'legacy-bridge', 'legacy', 'active', now()
FROM zones z
WHERE NOT EXISTS (SELECT 1 FROM devices d WHERE d.serial_uid = 'legacy-zone-' || z.id);

INSERT INTO device_assignments (org_id, device_id, zone_id, installed_at, reason)
SELECT d.org_id, d.id, z.id, now(), 'legacy migration bridge'
FROM zones z
JOIN devices d ON d.serial_uid = 'legacy-zone-' || z.id
WHERE NOT EXISTS (
  SELECT 1 FROM device_assignments da WHERE da.device_id = d.id AND da.zone_id = z.id AND da.removed_at IS NULL
);

INSERT INTO device_credentials (org_id, device_id, mqtt_client_id, mqtt_username, status, secret_hash)
SELECT d.org_id, d.id, 'legacy-zone-' || da.zone_id, 'legacy:' || d.serial_uid, 'active', NULL
FROM devices d
JOIN device_assignments da ON da.device_id = d.id AND da.removed_at IS NULL
WHERE d.model = 'legacy-bridge'
  AND NOT EXISTS (SELECT 1 FROM device_credentials c WHERE c.device_id = d.id AND c.status = 'active');

-- Telemetry tables: preserve legacy columns, add tenancy/device/trust metadata.
ALTER TABLE readings ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id);
ALTER TABLE readings ADD COLUMN IF NOT EXISTS device_id BIGINT REFERENCES devices(id);
ALTER TABLE readings ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ;
ALTER TABLE readings ADD COLUMN IF NOT EXISTS sequence BIGINT;
ALTER TABLE readings ADD COLUMN IF NOT EXISTS schema_version INT NOT NULL DEFAULT 1;
ALTER TABLE readings ADD COLUMN IF NOT EXISTS raw JSONB;
ALTER TABLE readings ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
ALTER TABLE readings ADD COLUMN IF NOT EXISTS device_ts TIMESTAMPTZ;
UPDATE readings r SET org_id = z.org_id FROM zones z WHERE r.zone_id = z.id AND r.org_id IS NULL;
UPDATE readings r SET device_id = d.id FROM zones z JOIN devices d ON d.serial_uid = 'legacy-zone-' || z.id
  WHERE r.zone_id = z.id AND r.device_id IS NULL;
UPDATE readings SET received_at = ts WHERE received_at IS NULL;
ALTER TABLE readings ALTER COLUMN org_id SET NOT NULL;
ALTER TABLE readings ALTER COLUMN received_at SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_readings_dedupe_key ON readings (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_readings_org_zone_ts ON readings (org_id, zone_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_readings_device_ts ON readings (device_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_readings_received ON readings (received_at DESC);

ALTER TABLE trust_results ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id);
ALTER TABLE trust_results ADD COLUMN IF NOT EXISTS device_id BIGINT REFERENCES devices(id);
ALTER TABLE trust_results ADD COLUMN IF NOT EXISTS reading_id BIGINT REFERENCES readings(id);
ALTER TABLE trust_results ADD COLUMN IF NOT EXISTS engine_version TEXT NOT NULL DEFAULT 'trust-v1';
ALTER TABLE trust_results ADD COLUMN IF NOT EXISTS model_version TEXT;
ALTER TABLE trust_results ADD COLUMN IF NOT EXISTS threshold_profile_version INT;
UPDATE trust_results t SET org_id = z.org_id FROM zones z WHERE t.zone_id = z.id AND t.org_id IS NULL;
UPDATE trust_results t SET device_id = d.id
  FROM zones z JOIN devices d ON d.serial_uid = 'legacy-zone-' || z.id
  WHERE t.zone_id = z.id AND t.device_id IS NULL;
ALTER TABLE trust_results ALTER COLUMN org_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_trust_org_zone_ts ON trust_results (org_id, zone_id, ts DESC);

ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id);
ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS device_id BIGINT REFERENCES devices(id);
ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS reading_id BIGINT REFERENCES readings(id);
ALTER TABLE recommendations ADD COLUMN IF NOT EXISTS model_version TEXT;
UPDATE recommendations r SET org_id = z.org_id FROM zones z WHERE r.zone_id = z.id AND r.org_id IS NULL;
UPDATE recommendations r SET device_id = rr.device_id
  FROM zones z JOIN LATERAL (
    SELECT rr.device_id FROM readings rr WHERE rr.zone_id = z.id ORDER BY rr.ts DESC, rr.id DESC LIMIT 1
  ) rr ON TRUE
  WHERE r.zone_id = z.id AND r.device_id IS NULL;
ALTER TABLE recommendations ALTER COLUMN org_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rec_org_zone_ts ON recommendations (org_id, zone_id, ts DESC);

ALTER TABLE energy_records ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id);
UPDATE energy_records e SET org_id = z.org_id FROM zones z WHERE e.zone_id = z.id AND e.org_id IS NULL;
ALTER TABLE energy_records ALTER COLUMN org_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_energy_org_zone_ts ON energy_records (org_id, zone_id, ts DESC);

ALTER TABLE alerts ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id);
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS device_id BIGINT REFERENCES devices(id);
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS code TEXT NOT NULL DEFAULT 'ALERT';
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open';
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS acknowledged_by BIGINT REFERENCES users(id);
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS resolved_by BIGINT REFERENCES users(id);
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS assigned_to BIGINT REFERENCES users(id);
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
UPDATE alerts a SET org_id = z.org_id FROM zones z WHERE a.zone_id = z.id AND a.org_id IS NULL;
UPDATE alerts a SET device_id = d.id FROM zones z JOIN devices d ON d.serial_uid = 'legacy-zone-' || z.id
  WHERE a.zone_id = z.id AND a.device_id IS NULL;
UPDATE alerts SET status = 'acknowledged' WHERE acknowledged IS TRUE AND status = 'open';
UPDATE alerts SET last_seen_at = ts WHERE last_seen_at IS NULL;
ALTER TABLE alerts ALTER COLUMN org_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_alerts_org_status_ts ON alerts (org_id, status, ts DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts (org_id, dedupe_key, status);

CREATE TABLE IF NOT EXISTS telemetry_dead_letters (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id),
  device_uid TEXT,
  topic TEXT,
  payload JSONB,
  error TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  replayed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS conversations (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT REFERENCES farms(id) ON DELETE SET NULL,
  type TEXT NOT NULL DEFAULT 'farm' CHECK (type IN ('direct','group','farm','support')),
  name TEXT,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS conversation_participants (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at TIMESTAMPTZ,
  last_read_at TIMESTAMPTZ,
  UNIQUE (conversation_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_user_id BIGINT REFERENCES users(id),
  body TEXT NOT NULL,
  reply_to_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages (conversation_id, created_at);

CREATE TABLE IF NOT EXISTS attachments (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  uploader_id BIGINT REFERENCES users(id),
  storage_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  checksum TEXT,
  scan_status TEXT NOT NULL DEFAULT 'pending',
  message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  task_update_id BIGINT REFERENCES task_updates(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  resource_type TEXT,
  resource_id TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, read_at, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_preferences (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alert_severity_min TEXT NOT NULL DEFAULT 'warning',
  quiet_hours JSONB NOT NULL DEFAULT '{}'::jsonb,
  email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS assistant_threads (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Farm Assistant conversation',
  scope JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS assistant_messages (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  thread_id BIGINT NOT NULL REFERENCES assistant_threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content TEXT NOT NULL,
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  tokens_in INT NOT NULL DEFAULT 0,
  tokens_out INT NOT NULL DEFAULT 0,
  feedback TEXT,
  feedback_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS assistant_usage (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  period DATE NOT NULL,
  requests INT NOT NULL DEFAULT 0,
  tokens_in BIGINT NOT NULL DEFAULT 0,
  tokens_out BIGINT NOT NULL DEFAULT 0,
  estimated_cost_cents DOUBLE PRECISION NOT NULL DEFAULT 0,
  limit_state TEXT NOT NULL DEFAULT 'ok',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id, period)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_code TEXT NOT NULL DEFAULT 'pilot',
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','active','past_due','suspended','cancelled')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at TIMESTAMPTZ,
  payment_status TEXT NOT NULL DEFAULT 'not_invoiced',
  entitlements JSONB NOT NULL DEFAULT '{"max_farms":5,"max_zones":20,"max_members":25,"max_devices":50,"assistant_enabled":false}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by BIGINT REFERENCES users(id),
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  priority TEXT NOT NULL DEFAULT 'P3' CHECK (priority IN ('P1','P2','P3','P4')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting_customer','resolved','closed')),
  assigned_to BIGINT REFERENCES users(id),
  first_response_due_at TIMESTAMPTZ,
  resolution_due_at TIMESTAMPTZ,
  first_responded_at TIMESTAMPTZ,
  breached_at TIMESTAMPTZ,
  pause_reason TEXT,
  complaint_flag BOOLEAN NOT NULL DEFAULT FALSE,
  complaint_outcome TEXT,
  root_cause_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS export_jobs (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  requested_by BIGINT REFERENCES users(id),
  scope JSONB NOT NULL DEFAULT '{}'::jsonb,
  format TEXT NOT NULL DEFAULT 'csv',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','failed','expired')),
  object_key TEXT,
  content TEXT,
  checksum TEXT,
  row_count INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS weather_snapshots (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT REFERENCES farms(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS outbox_events (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id) ON DELETE SET NULL,
  -- Actor IDs are immutable audit references, deliberately not a cascading FK.
  actor_user_id BIGINT,
  actor_type TEXT NOT NULL DEFAULT 'user',
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  ip_hash TEXT,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_org_created ON audit_logs (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS device_events (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id) ON DELETE CASCADE,
  device_id BIGINT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_device_events_device_time ON device_events (device_id, received_at DESC);

CREATE TABLE IF NOT EXISTS harvest_records (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  zone_id INT REFERENCES zones(id) ON DELETE SET NULL,
  crop_cycle_id BIGINT REFERENCES crop_cycles(id) ON DELETE SET NULL,
  crop_name TEXT NOT NULL,
  quantity_kg DOUBLE PRECISION NOT NULL,
  grade TEXT,
  harvested_at DATE NOT NULL DEFAULT CURRENT_DATE,
  notes TEXT,
  recorded_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS resource_logs (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  farm_id INT NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
  zone_id INT REFERENCES zones(id) ON DELETE SET NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('water','fertilizer','pesticide','fuel','labour','other')),
  quantity DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL,
  product_name TEXT,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT,
  recorded_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  notification_id BIGINT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  id BIGSERIAL PRIMARY KEY,
  org_id INT REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT,
  endpoint TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INT,
  response_body JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id, endpoint, idem_key)
);

-- Seed memberships for existing legacy users (deliberate mapping, no automatic privilege inflation).
INSERT INTO memberships (org_id, user_id, role, status, joined_at)
SELECT o.id, u.id, 'platform_owner', 'active', now()
FROM users u CROSS JOIN organizations o
WHERE u.role = 'admin' AND o.slug = 'platform'
  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.id AND m.user_id = u.id);

INSERT INTO memberships (org_id, user_id, role, status, joined_at)
SELECT f.org_id, u.id,
       CASE WHEN u.role = 'officer' THEN 'farm_manager' ELSE 'field_employee' END,
       'active', now()
FROM users u JOIN farms f ON f.id = u.farm_id
WHERE u.role IN ('farmer','officer') AND f.org_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = f.org_id AND m.user_id = u.id);

INSERT INTO farm_assignments (org_id, membership_id, farm_id, starts_at)
SELECT m.org_id, m.id, u.farm_id, now()
FROM users u JOIN memberships m ON m.user_id = u.id
WHERE u.farm_id IS NOT NULL AND u.role IN ('farmer','officer')
  AND NOT EXISTS (
    SELECT 1 FROM farm_assignments fa WHERE fa.membership_id = m.id AND fa.farm_id = u.farm_id
  );

-- Default zone profiles for existing zones.
INSERT INTO zone_profiles (org_id, zone_id, soil_thresholds, irrigation_rules, model_profile, version)
SELECT z.org_id, z.id,
       '{"high_below":25,"medium_below":35,"wilting":20}'::jsonb,
       '{"advisory_only":true}'::jsonb,
       'default-v1', 1
FROM zones z
WHERE NOT EXISTS (SELECT 1 FROM zone_profiles zp WHERE zp.zone_id = z.id);

INSERT INTO subscriptions (org_id, plan_code, status, entitlements)
SELECT o.id, 'pilot', 'trial',
       '{"max_farms":5,"max_zones":20,"max_members":25,"max_devices":50,"assistant_enabled":false}'::jsonb
FROM organizations o
WHERE o.slug = 'demo-farm'
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.org_id = o.id);

-- Row Level Security helpers and policies.
CREATE OR REPLACE FUNCTION tf_is_platform() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.is_platform', true), 'off') = 'on'
$$;

CREATE OR REPLACE FUNCTION tf_current_org() RETURNS INT
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_org_id', true), '')::INT
$$;

CREATE OR REPLACE FUNCTION tf_current_user() RETURNS INT
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_user_id', true), '')::INT
$$;

CREATE OR REPLACE FUNCTION tf_tenant_match(p_org INT) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT tf_is_platform() OR (p_org IS NOT NULL AND p_org = tf_current_org())
$$;

CREATE OR REPLACE FUNCTION prevent_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_append_only ON audit_logs;
CREATE TRIGGER trg_audit_append_only BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION prevent_audit_mutation();

DO $$
DECLARE
  t TEXT;
  tenant_tables TEXT[] := ARRAY[
    'farms','zones','crop_cycles','zone_profiles','tasks','task_updates','work_orders',
    'equipment_items','device_assignments','readings','trust_results','recommendations',
    'energy_records','alerts','conversations','conversation_participants','messages',
    'attachments','notifications','notification_preferences','assistant_threads',
    'assistant_messages','assistant_usage','subscriptions','support_tickets','export_jobs',
    'weather_snapshots','farm_ownership_history','devices','provisioning_tokens',
    'device_events','harvest_records','resource_logs','notification_deliveries'
  ];
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tf_is_platform() OR org_id = tf_current_org()) WITH CHECK (tf_is_platform() OR org_id = tf_current_org())',
      t
    );
  END LOOP;

  -- Device credentials follow the device's tenant (or platform inventory when org_id is null).
  FOREACH t IN ARRAY ARRAY['device_credentials','invitations','farm_assignments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tf_is_platform() OR org_id = tf_current_org()) WITH CHECK (tf_is_platform() OR org_id = tf_current_org())',
      t
    );
  END LOOP;
END $$;

-- idempotency_keys are tenant-scoped when org-scoped, and user-scoped otherwise.
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON idempotency_keys;
CREATE POLICY tenant_isolation ON idempotency_keys
  USING (tf_is_platform() OR org_id = tf_current_org() OR (org_id IS NULL AND user_id = tf_current_user()))
  WITH CHECK (tf_is_platform() OR org_id = tf_current_org() OR (org_id IS NULL AND user_id = tf_current_user()));

-- service_grants: visible to platform and the granted customer org (or the grantee themselves).
ALTER TABLE service_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_grants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON service_grants;
CREATE POLICY tenant_isolation ON service_grants
  USING (tf_is_platform() OR org_id = tf_current_org() OR user_id = tf_current_user())
  WITH CHECK (tf_is_platform() OR org_id = tf_current_org());

-- memberships: users may read their own memberships; writes only in active org or platform.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON memberships;
DROP POLICY IF EXISTS memberships_select ON memberships;
DROP POLICY IF EXISTS memberships_insert ON memberships;
DROP POLICY IF EXISTS memberships_update ON memberships;
DROP POLICY IF EXISTS memberships_delete ON memberships;
CREATE POLICY memberships_select ON memberships FOR SELECT
  USING (tf_is_platform() OR org_id = tf_current_org() OR user_id = tf_current_user());
CREATE POLICY memberships_insert ON memberships FOR INSERT
  WITH CHECK (tf_is_platform() OR org_id = tf_current_org());
CREATE POLICY memberships_update ON memberships FOR UPDATE
  USING (tf_is_platform() OR org_id = tf_current_org())
  WITH CHECK (tf_is_platform() OR org_id = tf_current_org());
CREATE POLICY memberships_delete ON memberships FOR DELETE
  USING (tf_is_platform() OR org_id = tf_current_org());

-- organizations: platform, active org, or orgs the user belongs to.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON organizations;
CREATE POLICY tenant_isolation ON organizations
  USING (
    tf_is_platform() OR id = tf_current_org()
    OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = organizations.id AND m.user_id = tf_current_user())
  )
  WITH CHECK (tf_is_platform() OR id = tf_current_org());

-- audit_logs: append-only, scoped reads, null-org security events insertable from unauthenticated paths.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_select ON audit_logs;
DROP POLICY IF EXISTS audit_insert ON audit_logs;
CREATE POLICY audit_select ON audit_logs FOR SELECT
  USING (tf_is_platform() OR org_id = tf_current_org());
CREATE POLICY audit_insert ON audit_logs FOR INSERT
  WITH CHECK (tf_is_platform() OR org_id IS NULL OR org_id = tf_current_org());

-- outbox_events: tenant events or platform events.
ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON outbox_events;
CREATE POLICY tenant_isolation ON outbox_events
  USING (tf_is_platform() OR org_id = tf_current_org())
  WITH CHECK (tf_is_platform() OR org_id = tf_current_org() OR org_id IS NULL);

-- dead letters: unknown-device entries may be tenant-less; only platform/owning org can read.
ALTER TABLE telemetry_dead_letters ENABLE ROW LEVEL SECURITY;
ALTER TABLE telemetry_dead_letters FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dead_letter_select ON telemetry_dead_letters;
DROP POLICY IF EXISTS dead_letter_insert ON telemetry_dead_letters;
CREATE POLICY dead_letter_select ON telemetry_dead_letters FOR SELECT
  USING (tf_is_platform() OR org_id = tf_current_org());
CREATE POLICY dead_letter_insert ON telemetry_dead_letters FOR INSERT
  WITH CHECK (tf_is_platform() OR org_id IS NULL OR org_id = tf_current_org());

-- Runtime app role: least privilege, no BYPASSRLS, DML only, append-only audit.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tf_app') THEN
    CREATE ROLE tf_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE tf_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO tf_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tf_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tf_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM tf_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON schema_migrations FROM tf_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tf_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO tf_app;
