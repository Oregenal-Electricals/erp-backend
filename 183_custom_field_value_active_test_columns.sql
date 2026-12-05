-- 183_custom_field_value_active_test_columns.sql
--
-- 2026-12-05 security/data-integrity audit: every table in this schema is
-- supposed to carry the 7 standard governance columns (id, createdAt,
-- updatedAt, createdBy, updatedBy, isActive, isTestData) per the project's
-- own standing rules. custom_field_values was the only one of 224 models
-- missing isActive/isTestData - meaning a custom field value could never be
-- soft-deactivated, and records created during a test session were never
-- flagged/excludable as test data (see prisma.service.ts's
-- MODELS_WITH_TEST_DATA_FIELD set, which drives automatic test-data
-- tagging and relied on excluding this one model by name).
--
-- Defaults match every other table's convention: isActive true (existing
-- rows stay visible), isTestData false (existing rows are real data, never
-- retroactively marked as test data).

ALTER TABLE "custom_field_values"
  ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "isTestData" BOOLEAN NOT NULL DEFAULT false;
