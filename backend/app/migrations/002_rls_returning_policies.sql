-- Allow ORM INSERT ... RETURNING for tenant-less security/dead-letter events without
-- exposing those rows to authenticated tenant contexts. Tenant contexts still only see
-- their own organisation; platform context sees everything.

DROP POLICY IF EXISTS audit_select ON audit_logs;
CREATE POLICY audit_select ON audit_logs FOR SELECT
  USING (
    tf_is_platform()
    OR org_id = tf_current_org()
    OR (org_id IS NULL AND tf_current_org() IS NULL)
  );

DROP POLICY IF EXISTS dead_letter_select ON telemetry_dead_letters;
CREATE POLICY dead_letter_select ON telemetry_dead_letters FOR SELECT
  USING (
    tf_is_platform()
    OR org_id = tf_current_org()
    OR (org_id IS NULL AND tf_current_org() IS NULL)
  );

DROP POLICY IF EXISTS tenant_isolation ON outbox_events;
CREATE POLICY tenant_isolation ON outbox_events
  USING (
    tf_is_platform()
    OR org_id = tf_current_org()
    OR (org_id IS NULL AND tf_current_org() IS NULL)
  )
  WITH CHECK (tf_is_platform() OR org_id = tf_current_org() OR org_id IS NULL);
