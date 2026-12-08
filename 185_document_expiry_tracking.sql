-- 185_document_expiry_tracking.sql
--
-- Certificates & Licenses expiry-reminder feature (Rahul, 2026-12-08):
-- letters/certificates (GST, factory license, fire NOC, ISO certs,
-- insurance, etc.) need to be entered once with an expiry date and a
-- "responsible person", and management should get reminded before they
-- lapse. Built on top of the existing generic `documents` table (file
-- storage/versioning/permissions/audit already work there) rather than a
-- new table - these columns are purely additive and optional; any
-- existing document with expiryDate left NULL is completely unaffected
-- and is never picked up by the new reminder cron
-- (document-expiry-reminder.service.ts).
--
-- All IF NOT EXISTS / idempotent, safe to run on every boot, matching this
-- project's established self-apply-on-boot migration pattern.

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "issueDate" TIMESTAMP(3);
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "expiryDate" TIMESTAMP(3);
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "issuingAuthority" TEXT;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "responsiblePersonId" TEXT;
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "reminderDaysBefore" INTEGER[] NOT NULL DEFAULT ARRAY[90, 60, 30, 7];
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "remindersSent" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "lastOverdueReminderAt" TIMESTAMP(3);

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'documents_responsiblePersonId_fkey'
  ) THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_responsiblePersonId_fkey"
      FOREIGN KEY ("responsiblePersonId") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "documents_companyId_expiryDate_idx" ON "documents"("companyId", "expiryDate");
