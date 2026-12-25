-- 007: Malware-scan/quarantine metadata, push device registry & delivery state,
-- notification preferences categories/timezone and call signalling extensions.
-- Additive and idempotent; RLS + FORCE RLS for all new tenant tables.

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'info';

ALTER TABLE attachments ADD COLUMN IF NOT EXISTS scan_engine TEXT;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS scan_detail TEXT;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS scanned_at TIMESTAMPTZ;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS quarantined_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_attachments_scan_status ON attachments (org_id, scan_status);

ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS categories JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'UTC';

CREATE TABLE IF NOT EXISTS push_devices (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('web','android','ios')),
  token TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  p256dh TEXT,
  auth_secret TEXT,
  device_name TEXT,
  user_agent TEXT,
  locale TEXT,
  timezone TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  failure_count INT NOT NULL DEFAULT 0,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_success_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_push_devices_active_token
  ON push_devices (org_id, platform, token_hash) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_push_devices_user
  ON push_devices (org_id, user_id, revoked_at, platform);

ALTER TABLE notification_deliveries ADD COLUMN IF NOT EXISTS device_id BIGINT REFERENCES push_devices(id) ON DELETE SET NULL;
ALTER TABLE notification_deliveries ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE notification_deliveries ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
ALTER TABLE notification_deliveries ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
ALTER TABLE notification_deliveries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_deliveries_target
  ON notification_deliveries (notification_id, device_id, channel) WHERE device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_due
  ON notification_deliveries (status, next_attempt_at, id) WHERE device_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS upload_quarantine (
  id BIGSERIAL PRIMARY KEY,
  org_id INT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  uploader_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  conversation_id BIGINT,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  checksum TEXT,
  storage_key TEXT NOT NULL,
  signature TEXT,
  engine TEXT NOT NULL DEFAULT 'clamav',
  status TEXT NOT NULL DEFAULT 'quarantined',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_upload_quarantine_org_created ON upload_quarantine (org_id, created_at DESC);

DO $$
DECLARE
  t TEXT;
  tenant_tables TEXT[] := ARRAY['push_devices','upload_quarantine'];
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tf_is_platform() OR org_id = tf_current_org()) WITH CHECK (tf_is_platform() OR org_id = tf_current_org())',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO tf_app', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON push_devices, upload_quarantine TO tf_app;
GRANT USAGE, SELECT ON SEQUENCE push_devices_id_seq, upload_quarantine_id_seq TO tf_app;
GRANT SELECT, INSERT, UPDATE ON notification_deliveries TO tf_app;
GRANT USAGE, SELECT ON SEQUENCE notification_deliveries_id_seq TO tf_app;
