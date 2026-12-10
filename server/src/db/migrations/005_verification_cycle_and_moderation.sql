-- =====================================================================
-- CivicFix — Multi-cycle verification, AI fallback flag & email opt-in
-- =====================================================================

-- Track verification cycles so citizens can vote again if an issue is
-- reopened (STILL_EXISTS) and later marked fixed a second time.
ALTER TABLE issue_nodes ADD COLUMN IF NOT EXISTS verification_cycle integer NOT NULL DEFAULT 1;
ALTER TABLE issue_nodes ADD COLUMN IF NOT EXISTS ai_unverified boolean NOT NULL DEFAULT false;

ALTER TABLE issue_reports ADD COLUMN IF NOT EXISTS verification_cycle integer NOT NULL DEFAULT 1;

-- Replace the single per-(user, node, action_type) constraint with:
--  1. Strict one-time constraint for INITIAL_REPORT and FLAG_SPAM.
--  2. Per-cycle constraint for CONFIRM_FIXED and STILL_EXISTS.
ALTER TABLE issue_reports DROP CONSTRAINT IF EXISTS unique_user_action_per_node;

CREATE UNIQUE INDEX IF NOT EXISTS unique_noncycle_user_action_per_node
  ON issue_reports (user_id, issue_node_id, action_type)
  WHERE action_type IN ('INITIAL_REPORT', 'FLAG_SPAM');

CREATE UNIQUE INDEX IF NOT EXISTS unique_cycle_user_action_per_node
  ON issue_reports (user_id, issue_node_id, action_type, verification_cycle)
  WHERE action_type IN ('CONFIRM_FIXED', 'STILL_EXISTS');

CREATE INDEX IF NOT EXISTS idx_issue_reports_cycle
  ON issue_reports (issue_node_id, action_type, verification_cycle);

-- Allow users to opt out of region-wide broadcast emails while still
-- receiving transactional OTPs and in-app notifications.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_notifications boolean NOT NULL DEFAULT true;
