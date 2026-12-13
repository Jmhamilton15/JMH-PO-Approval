-- Run after `prisma db push`. Sequences for document numbers, and a guard that makes the audit
-- trail append-only at the database level (no UPDATE, DELETE or TRUNCATE, even from the app).
CREATE SEQUENCE IF NOT EXISTS req_seq;
CREATE SEQUENCE IF NOT EXISTS po_seq;

CREATE OR REPLACE FUNCTION audit_event_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditEvent is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_event_no_update ON "AuditEvent";
CREATE TRIGGER audit_event_no_update BEFORE UPDATE OR DELETE ON "AuditEvent"
  FOR EACH ROW EXECUTE FUNCTION audit_event_immutable();

DROP TRIGGER IF EXISTS audit_event_no_truncate ON "AuditEvent";
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON "AuditEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_event_immutable();

-- Attachments are evidence: no edits or deletes once stored.
CREATE OR REPLACE FUNCTION attachment_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Attachments cannot be changed or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS attachment_no_update ON "Attachment";
CREATE TRIGGER attachment_no_update BEFORE UPDATE OR DELETE ON "Attachment"
  FOR EACH ROW EXECUTE FUNCTION attachment_immutable();

-- 2026-12 demo backfill: requesters in the demo data get the Site member role so they can see
-- their site's POs. Only touches the three demo people, and only once.
INSERT INTO "RoleAssignment" ("id", "userId", "role", "siteId", "bu")
SELECT gen_random_uuid()::text, u."id", 'SITE_MEMBER', s."id", NULL
FROM (VALUES ('pat.morgan@example.com', '3100'), ('blake.turner@example.com', '3100'), ('riley.chen@example.com', '9100')) AS d(email, code)
JOIN "User" u ON u."email" = d.email
JOIN "Site" s ON s."code" = d.code
WHERE NOT EXISTS (SELECT 1 FROM "RoleAssignment" r WHERE r."userId" = u."id" AND r."role" = 'SITE_MEMBER');
