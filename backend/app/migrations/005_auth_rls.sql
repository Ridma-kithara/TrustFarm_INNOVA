-- Enable tenant-aware Row Level Security on identity/session tables.
-- Identity rows are visible only to the owner, to members of the active
-- organisation, or to platform context performing a controlled lookup
-- (login bootstrap, invitation/reset token resolution, refresh rotation).
-- schema_migrations is infrastructure metadata and is readable only in
-- platform context; the owner/migration role is not forced under RLS so
-- migrations remain runnable by the owner connection.

ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS schema_migrations_read ON schema_migrations;
CREATE POLICY schema_migrations_read ON schema_migrations FOR SELECT
  USING (tf_is_platform());

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_select ON users;
DROP POLICY IF EXISTS users_insert ON users;
DROP POLICY IF EXISTS users_update ON users;
DROP POLICY IF EXISTS users_delete ON users;
CREATE POLICY users_select ON users FOR SELECT
  USING (
    tf_is_platform()
    OR id = tf_current_user()
    OR EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.user_id = users.id AND m.org_id = tf_current_org()
    )
  );
CREATE POLICY users_insert ON users FOR INSERT
  WITH CHECK (tf_is_platform());
CREATE POLICY users_update ON users FOR UPDATE
  USING (
    tf_is_platform()
    OR id = tf_current_user()
    OR EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.user_id = users.id AND m.org_id = tf_current_org()
    )
  )
  WITH CHECK (
    tf_is_platform()
    OR id = tf_current_user()
    OR EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.user_id = users.id AND m.org_id = tf_current_org()
    )
  );
CREATE POLICY users_delete ON users FOR DELETE
  USING (tf_is_platform());

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sessions_select ON sessions;
DROP POLICY IF EXISTS sessions_insert ON sessions;
DROP POLICY IF EXISTS sessions_update ON sessions;
DROP POLICY IF EXISTS sessions_delete ON sessions;
CREATE POLICY sessions_select ON sessions FOR SELECT
  USING (tf_is_platform() OR user_id = tf_current_user());
CREATE POLICY sessions_insert ON sessions FOR INSERT
  WITH CHECK (tf_is_platform() OR user_id = tf_current_user());
CREATE POLICY sessions_update ON sessions FOR UPDATE
  USING (tf_is_platform() OR user_id = tf_current_user())
  WITH CHECK (tf_is_platform() OR user_id = tf_current_user());
CREATE POLICY sessions_delete ON sessions FOR DELETE
  USING (tf_is_platform() OR user_id = tf_current_user());

ALTER TABLE password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_reset_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS password_reset_tokens_select ON password_reset_tokens;
DROP POLICY IF EXISTS password_reset_tokens_insert ON password_reset_tokens;
DROP POLICY IF EXISTS password_reset_tokens_update ON password_reset_tokens;
DROP POLICY IF EXISTS password_reset_tokens_delete ON password_reset_tokens;
CREATE POLICY password_reset_tokens_select ON password_reset_tokens FOR SELECT
  USING (tf_is_platform() OR user_id = tf_current_user());
CREATE POLICY password_reset_tokens_insert ON password_reset_tokens FOR INSERT
  WITH CHECK (tf_is_platform() OR user_id = tf_current_user());
CREATE POLICY password_reset_tokens_update ON password_reset_tokens FOR UPDATE
  USING (tf_is_platform() OR user_id = tf_current_user())
  WITH CHECK (tf_is_platform() OR user_id = tf_current_user());
CREATE POLICY password_reset_tokens_delete ON password_reset_tokens FOR DELETE
  USING (tf_is_platform() OR user_id = tf_current_user());

-- Prevent replay of a successfully used TOTP step at login.
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_last_used_step BIGINT;
