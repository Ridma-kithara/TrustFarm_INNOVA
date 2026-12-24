-- Preserve the organisation selected at login across refresh-token rotation.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS org_id INT REFERENCES organizations(id) ON DELETE SET NULL;
