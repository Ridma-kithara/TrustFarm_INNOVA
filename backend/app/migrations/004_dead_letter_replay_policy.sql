-- Controlled dead-letter replay updates the replayed_at marker. Only platform context may
-- update dead-letter rows; tenants may never mutate or replay them.
DROP POLICY IF EXISTS dead_letter_update ON telemetry_dead_letters;
CREATE POLICY dead_letter_update ON telemetry_dead_letters FOR UPDATE
  USING (tf_is_platform())
  WITH CHECK (tf_is_platform());
