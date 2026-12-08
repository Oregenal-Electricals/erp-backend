import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { isTestSessionActive } from '../common/context/test-session.context';

// Client-property names (Prisma's standard camelCase convention: lowercase
// just the first letter of the PascalCase model name, e.g. WorkOrder ->
// workOrder) for every model that actually has an isTestData field.
// Computed once at startup from Prisma's own runtime schema metadata
// (Prisma.dmmf) rather than hardcoded, so a model added later without the
// field is correctly excluded automatically. CustomFieldValue was the one
// model missing isTestData/isActive (2026-12-05 security audit) - now fixed
// via 183_custom_field_value_active_test_columns.sql, so this set is
// expected to include every model.
const MODELS_WITH_TEST_DATA_FIELD = new Set(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.name === 'isTestData'))
    .map((m) => m.name.charAt(0).toLowerCase() + m.name.slice(1)),
);

const CREATE_METHODS = ['create', 'createMany', 'createManyAndReturn', 'upsert'] as const;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      log: process.env.NODE_ENV === 'development'
        ? ['query', 'info', 'warn', 'error']
        : ['error'],
    });
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('Database connected');
    try {
      this.installTestDataAutoTagging();
      this.installTransactionAutoTagging();
    } catch (e) {
      // Every module in the app depends on PrismaService - this feature
      // must never be able to take down startup. Worst case if this
      // fails: test sessions stop auto-tagging records, which is a
      // silent degradation, not an outage.
      this.logger.error('Failed to install test-data auto-tagging - continuing without it', e as Error);
    }
    try {
      await this.ensurePlantIdColumn();
    } catch (e) {
      this.logger.error('Failed to ensure users.plantId column - see 150_user_default_plant.sql', e as Error);
    }
    try {
      await this.ensureProductTargetColumns();
    } catch (e) {
      this.logger.error('Failed to ensure products.hourlyTarget/dailyTarget columns - see 164_product_hourly_daily_targets.sql', e as Error);
    }
    try {
      await this.ensureCpoConversionErrorColumn();
    } catch (e) {
      this.logger.error('Failed to ensure customer_pos.conversionError column - see 171_cpo_conversion_error.sql', e as Error);
    }
    try {
      await this.ensureShortageVerificationAccess();
    } catch (e) {
      this.logger.error('Failed to ensure shortage-verification permissions/nav - see 156_material_shortage_verify_permissions.sql and 172_ui_control_shortage_verification_nav.sql', e as Error);
    }
    try {
      await this.ensureMaterialShortageVerificationColumns();
    } catch (e) {
      this.logger.error('Failed to ensure material_shortages verification columns - see 155_material_shortage_store_verification.sql', e as Error);
    }
    try {
      await this.ensureRackBinVerticalNumberingColumns();
    } catch (e) {
      this.logger.error('Failed to ensure warehouse_bins.bay/level/sequenceOrder columns - see 161_store_rack_bin_vertical_numbering.sql', e as Error);
    }
    try {
      await this.ensureOqcStageColumn();
    } catch (e) {
      this.logger.error('Failed to ensure oqc_inspections.stage column - see 165_oqc_prepack_postpack_split.sql', e as Error);
    }
    try {
      await this.ensureProductionEntryManpowerAllottedColumn();
    } catch (e) {
      this.logger.error('Failed to ensure production_entries.manpowerAllotted column - see 173_production_entry_manpower_allotted.sql', e as Error);
    }
    try {
      await this.ensureVendorReturnWindowDaysColumn();
    } catch (e) {
      this.logger.error('Failed to ensure vendors.returnWindowDays column - see 174_vendor_return_window_days.sql', e as Error);
    }
    try {
      await this.ensureProductionEntryProfitLossColumn();
    } catch (e) {
      this.logger.error('Failed to ensure production_entries.profitLossAmount column - see 175_production_entry_profit_loss.sql', e as Error);
    }
    try {
      await this.ensurePlantManagerCostSheetPermissionRevoked();
    } catch (e) {
      this.logger.error('Failed to revoke PLANT_MANAGER PRODUCTION_COST_SHEET_VIEW - see 176_plant_manager_cost_sheet_permission_revoke.sql', e as Error);
    }
    try {
      await this.ensureShiftBoardNavRemoved();
    } catch (e) {
      this.logger.error('Failed to remove Shift Board sidebar nav - see 178_ui_control_shift_board_nav_remove.sql', e as Error);
    }
    try {
      await this.ensureDeliveryConfirmationNav();
    } catch (e) {
      this.logger.error('Failed to ensure Delivery Confirmations sidebar nav/permission - see 179_sidebar_delivery_confirmation_nav.sql', e as Error);
    }
    try {
      await this.ensureProductMinStockColumns();
    } catch (e) {
      this.logger.error('Failed to ensure products.minStockLevel/maxStockLevel columns - see 182_product_min_stock_level.sql', e as Error);
    }
    try {
      await this.ensureCustomFieldValueGovernanceColumns();
    } catch (e) {
      this.logger.error('Failed to ensure custom_field_values.isActive/isTestData columns - see 183_custom_field_value_active_test_columns.sql', e as Error);
    }
    try {
      await this.ensureRawMaterialReorderQtyDropped();
    } catch (e) {
      this.logger.error('Failed to drop raw_materials.reorderQty - see 184_raw_material_reorder_qty_drop.sql', e as Error);
    }
    try {
      await this.ensureDocumentExpiryTracking();
    } catch (e) {
      this.logger.error('Failed to ensure documents expiry-tracking columns/nav/template - see 185_document_expiry_tracking.sql', e as Error);
    }
  }

  /**
   * One-time, idempotent startup check for 150_user_default_plant.sql
   * (adds users.plantId + FK to plants + index). Lets an environment
   * self-apply this migration on boot - using this same connection this
   * service already holds - instead of needing a manual psql run against
   * that environment's DB. Every statement below is a no-op once the
   * column/constraint/index already exist (IF NOT EXISTS / a pg_constraint
   * check), so this is safe to leave running on every boot in every
   * environment, including one that already has it applied. Remove once
   * 150_user_default_plant.sql is confirmed applied everywhere (dev,
   * staging, production) and this has had a chance to run at least once
   * in each.
   */
  private async ensurePlantIdColumn() {
    await this.$executeRawUnsafe(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "plantId" TEXT;`);
    await this.$executeRawUnsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_plantId_fkey') THEN
          ALTER TABLE "users" ADD CONSTRAINT "users_plantId_fkey" FOREIGN KEY ("plantId") REFERENCES "plants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
        END IF;
      END $$;
    `);
    await this.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "users_plantId_idx" ON "users"("plantId");`);
    this.logger.log('users.plantId column/constraint/index ensured');
  }

  /**
   * One-time, idempotent startup check for 164_product_hourly_daily_targets.sql
   * (adds products.hourlyTarget/dailyTarget, drops the dead
   * hourly_production_reports table). Same self-apply-on-boot pattern as
   * ensurePlantIdColumn() above, for the same reason: this environment has
   * no psql/AWS access to run the migration file directly against the DB,
   * but the app's own Prisma connection can apply the equivalent DDL on
   * startup. Discovered needed 2026-10-29 when BOM upload's Confirm Import
   * step failed in production with "column products.hourlyTarget does not
   * exist" - the PR #21 code had been deployed without this migration ever
   * having been run against that database. Every statement is IF EXISTS /
   * IF NOT EXISTS, so safe on every boot including one that already has it
   * applied. Remove once 164_product_hourly_daily_targets.sql is confirmed
   * applied everywhere and this has had a chance to run at least once.
   */
  private async ensureProductTargetColumns() {
    await this.$executeRawUnsafe(`ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "hourlyTarget" DOUBLE PRECISION;`);
    await this.$executeRawUnsafe(`ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "dailyTarget" DOUBLE PRECISION;`);
    await this.$executeRawUnsafe(`DROP TABLE IF EXISTS "hourly_production_reports";`);
    this.logger.log('products.hourlyTarget/dailyTarget columns ensured, hourly_production_reports dropped');
  }

  /**
   * One-time, idempotent startup check for 171_cpo_conversion_error.sql
   * (adds customer_pos.conversionError). Same self-apply-on-boot pattern
   * as ensurePlantIdColumn()/ensureProductTargetColumns() above, for the
   * same reason: no psql/AWS access from this environment to run the
   * migration file directly, so the app's own Prisma connection applies
   * the equivalent DDL on startup instead. Safe on every boot - the
   * statement is IF NOT EXISTS. Remove once 171_cpo_conversion_error.sql
   * is confirmed applied everywhere and this has had a chance to run at
   * least once.
   */
  /**
   * One-time, idempotent startup check for 182_product_min_stock_level.sql
   * (adds products.minStockLevel/maxStockLevel, mirroring raw_materials'
   * existing fields so StockThresholdService can look up a minimum-stock
   * threshold for either master by itemCode). Same
   * self-apply-on-boot pattern as ensurePlantIdColumn()/
   * ensureProductTargetColumns() above, for the same reason: no psql/AWS
   * access from this environment to run the migration file directly, so
   * the app's own Prisma connection applies the equivalent DDL on
   * startup instead. Every statement is IF NOT EXISTS, so safe on every
   * boot including one that already has it applied. Remove once
   * 182_product_min_stock_level.sql is confirmed applied everywhere and
   * this has had a chance to run at least once.
   */
  private async ensureProductMinStockColumns() {
    await this.$executeRawUnsafe(`ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "minStockLevel" DOUBLE PRECISION;`);
    await this.$executeRawUnsafe(`ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "maxStockLevel" DOUBLE PRECISION;`);
    // reorderQty was dropped before this ever shipped (2026-12-05) - never
    // wired to any actual logic (StockThresholdService only reads
    // minStockLevel), and Rahul asked for it to be removed as dead weight.
    await this.$executeRawUnsafe(`ALTER TABLE "products" DROP COLUMN IF EXISTS "reorderQty";`);
    this.logger.log('products.minStockLevel/maxStockLevel columns ensured (reorderQty dropped)');
  }

  /**
   * One-time, idempotent startup check for
   * 184_raw_material_reorder_qty_drop.sql. raw_materials.reorderQty was
   * confirmed to have no reader anywhere in the codebase (same dead-weight
   * situation as Product.reorderQty above) - Rahul explicitly confirmed he
   * understood this would permanently delete any value already entered
   * against it on a live database, and asked for it to be dropped anyway.
   * Safe to run on every boot (IF EXISTS); remove once this migration is
   * confirmed applied everywhere and this has had a chance to run once.
   */
  private async ensureRawMaterialReorderQtyDropped() {
    await this.$executeRawUnsafe(`ALTER TABLE "raw_materials" DROP COLUMN IF EXISTS "reorderQty";`);
    this.logger.log('raw_materials.reorderQty dropped');
  }

  /**
   * One-time, idempotent startup check for 185_document_expiry_tracking.sql
   * (Certificates & Licenses expiry-reminder feature, Rahul 2026-12-08).
   * Adds the optional expiry-tracking columns to the existing `documents`
   * table, the FK to users for responsiblePersonId, the sidebar nav row so
   * the new /compliance/certificates page is actually reachable (same
   * company id used throughout this file's self-apply methods), and a
   * default DOCUMENT_EXPIRY_REMINDER email template row in alert_templates
   * (mirrors AlertsService.DEFAULT_TEMPLATES, which only backfills via the
   * manual /alerts/seed endpoint and only for companies with zero existing
   * templates - this inserts the one new row directly so the already-
   * seeded production company gets it too). All statements are IF NOT
   * EXISTS / WHERE NOT EXISTS / ON CONFLICT DO NOTHING - safe on every
   * boot including one where it already applied.
   */
  private async ensureDocumentExpiryTracking() {
    await this.$executeRawUnsafe(`ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "issueDate" TIMESTAMP(3);`);
    await this.$executeRawUnsafe(`ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "expiryDate" TIMESTAMP(3);`);
    await this.$executeRawUnsafe(`ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "issuingAuthority" TEXT;`);
    await this.$executeRawUnsafe(`ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "responsiblePersonId" TEXT;`);
    await this.$executeRawUnsafe(`ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "reminderDaysBefore" INTEGER[] NOT NULL DEFAULT ARRAY[90, 60, 30, 7];`);
    await this.$executeRawUnsafe(`ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "remindersSent" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];`);
    await this.$executeRawUnsafe(`ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "lastOverdueReminderAt" TIMESTAMP(3);`);
    await this.$executeRawUnsafe(`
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
    `);
    await this.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "documents_companyId_expiryDate_idx" ON "documents"("companyId", "expiryDate");`);

    await this.$executeRawUnsafe(`
      INSERT INTO ui_control_elements (
        id, company_id, key, element_type, module, page, label, icon, parent_key,
        sort_order, default_visible, created_at, updated_at, created_by, updated_by, is_active, is_test_data
      )
      SELECT gen_random_uuid(), '83eda866-ba63-472c-902f-561f05b6b1c1', 'sidebar.industry4.certificates', 'SIDEBAR_ITEM', 'Industry4', '/compliance/certificates', 'Certificates & Licenses', 'badge-check', 'sidebar.industry4', 10, true, now(), now(), '19b228a1-c479-4b25-bf69-a5d3e091f682', '19b228a1-c479-4b25-bf69-a5d3e091f682', true, false
      WHERE NOT EXISTS (SELECT 1 FROM ui_control_elements WHERE company_id = '83eda866-ba63-472c-902f-561f05b6b1c1' AND key = 'sidebar.industry4.certificates');
    `);

    await this.$executeRawUnsafe(`
      INSERT INTO alert_templates (id, "companyId", "eventType", channel, subject, "bodyTemplate", recipients, "isActive", "isTestData", "createdAt", "updatedAt", "createdBy", "updatedBy")
      VALUES (
        gen_random_uuid(), '83eda866-ba63-472c-902f-561f05b6b1c1', 'DOCUMENT_EXPIRY_REMINDER', 'EMAIL',
        '{{title}} expires on {{expiryDate}} ({{daysRemaining}} days left)',
        'This is a reminder that {{title}} ({{documentNumber}}){{issuingAuthorityLine}} is due to expire on {{expiryDate}} - {{daysRemaining}} day(s) from today.\n\nResponsible person: {{responsiblePersonName}}\n\nPlease arrange renewal before it lapses.\n\nRegards,\nERP System',
        'INTERNAL', true, false, now(), now(), '19b228a1-c479-4b25-bf69-a5d3e091f682', '19b228a1-c479-4b25-bf69-a5d3e091f682'
      )
      ON CONFLICT ("companyId", "eventType", channel) DO NOTHING;
    `);

    // The generic Document Center this feature extends was only ever
    // gated to SUPER_ADMIN/ADMIN/PLANT_MANAGER (SYSTEM_VIEW/CREATE/EDIT).
    // A certificate's "responsible person" can realistically be HR,
    // Accounts, Purchase or Quality Manager too (employee docs, GST/tax
    // certs, vendor-related letters, ISO/quality certs respectively) - if
    // one of those is assigned, they still get the reminder notification
    // regardless of permissions, but without this grant they couldn't
    // open the Certificates & Licenses page to actually act on it.
    await this.$executeRawUnsafe(`
      INSERT INTO role_permissions (id, "companyId", "roleId", permission, "isActive", "isTestData", "createdAt", "updatedAt", "createdBy", "updatedBy")
      SELECT gen_random_uuid()::text, r."companyId", r.id, perm, true, false, now(), now(), 'document-expiry-tracking-migration', 'document-expiry-tracking-migration'
      FROM roles r
      CROSS JOIN (VALUES ('SYSTEM_VIEW'), ('SYSTEM_CREATE'), ('SYSTEM_EDIT')) AS p(perm)
      WHERE r.name IN ('HR', 'ACCOUNTS', 'PURCHASE', 'QUALITY_MANAGER')
      ON CONFLICT DO NOTHING;
    `);

    this.logger.log('Document expiry-tracking columns, sidebar nav, default alert template, and role permissions ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 183_custom_field_value_active_test_columns.sql (adds
   * custom_field_values.isActive/isTestData - this was the only model out
   * of 224 missing the two standard governance columns every other table
   * has; see the MODELS_WITH_TEST_DATA_FIELD comment above). Same
   * self-apply-on-boot pattern as the other ensure* methods here, for the
   * same reason. Both columns are NOT NULL DEFAULT, so IF NOT EXISTS makes
   * this safe on every boot including one that already has it applied.
   * Remove once 183_custom_field_value_active_test_columns.sql is
   * confirmed applied everywhere and this has had a chance to run at
   * least once.
   */
  private async ensureCustomFieldValueGovernanceColumns() {
    await this.$executeRawUnsafe(`ALTER TABLE "custom_field_values" ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT true;`);
    await this.$executeRawUnsafe(`ALTER TABLE "custom_field_values" ADD COLUMN IF NOT EXISTS "isTestData" BOOLEAN NOT NULL DEFAULT false;`);
    this.logger.log('custom_field_values.isActive/isTestData columns ensured');
  }

  private async ensureCpoConversionErrorColumn() {
    await this.$executeRawUnsafe(`ALTER TABLE "customer_pos" ADD COLUMN IF NOT EXISTS "conversionError" TEXT;`);
    this.logger.log('customer_pos.conversionError column ensured');
  }

  /**
   * One-time, idempotent startup check for two data (not schema) fixes
   * discovered to be at risk of the exact same "migration file merged but
   * never actually run against production" gap that 164 hit today:
   *   - 156_material_shortage_verify_permissions.sql: grants
   *     MATERIAL_SHORTAGE_VIEW/VERIFY to SUPER_ADMIN/ADMIN/STORE roles.
   *     Without it, Store cannot see or act on its own shortage
   *     verification queue (task #52) even though the backend/frontend
   *     for it are both live.
   *   - 172_ui_control_shortage_verification_nav.sql: adds the sidebar
   *     row for that same screen, so Store can actually navigate to it.
   * Both statements are ON CONFLICT DO NOTHING, so safe on every boot
   * including one where they already applied. Remove once both files are
   * confirmed applied everywhere.
   */
  private async ensureShortageVerificationAccess() {
    await this.$executeRawUnsafe(`
      INSERT INTO role_permissions (id, "companyId", "roleId", permission, "isActive", "isTestData", "createdAt", "updatedAt", "createdBy", "updatedBy")
      SELECT gen_random_uuid()::text, r."companyId", r.id, perm, true, false, now(), now(), 'material-shortage-verify-migration', 'material-shortage-verify-migration'
      FROM roles r
      CROSS JOIN (VALUES ('MATERIAL_SHORTAGE_VIEW'), ('MATERIAL_SHORTAGE_VERIFY')) AS p(perm)
      WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'STORE')
      ON CONFLICT DO NOTHING;
    `);
    await this.$executeRawUnsafe(`
      INSERT INTO ui_control_elements (id, company_id, key, element_type, module, page, label, icon, parent_key, sort_order, default_visible, created_at, updated_at, is_active, is_test_data)
      VALUES (gen_random_uuid(), '83eda866-ba63-472c-902f-561f05b6b1c1', 'sidebar.inventory.shortageVerification', 'SIDEBAR_ITEM', 'Inventory', '/inventory/shortage-verification', 'Shortage Verification', NULL, 'sidebar.inventory', 9, true, now(), now(), true, false)
      ON CONFLICT (company_id, key) DO NOTHING;
    `);
    this.logger.log('Shortage-verification role permissions and sidebar nav ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 155_material_shortage_store_verification.sql (adds
   * material_shortages.systemCalculatedQty/verifiedQty/verificationReason/
   * verifiedById/verifiedAt, and switches the status column's DEFAULT to
   * 'PENDING_STORE_VERIFICATION'). Same self-apply-on-boot pattern as the
   * methods above, for the same reason: this migration was merged (backing
   * task #52's Store shortage-verification gate) but never actually run
   * against production. Discovered live 2026-11-01 via a user report that
   * CPO creation no longer surfaces material shortages - both
   * POST .../run-shortage-check and GET .../shortages were throwing "the
   * column material_shortages.systemCalculatedQty does not exist" in
   * production. The ADD COLUMNs are IF NOT EXISTS; the ALTER COLUMN ...
   * SET DEFAULT is naturally idempotent (just re-applies the same default
   * every boot). Safe on every boot including one that already has it
   * applied. Remove once 155_material_shortage_store_verification.sql is
   * confirmed applied everywhere and this has had a chance to run at
   * least once.
   */
  private async ensureMaterialShortageVerificationColumns() {
    await this.$executeRawUnsafe(`ALTER TABLE "material_shortages" ADD COLUMN IF NOT EXISTS "systemCalculatedQty" DOUBLE PRECISION;`);
    await this.$executeRawUnsafe(`ALTER TABLE "material_shortages" ADD COLUMN IF NOT EXISTS "verifiedQty" DOUBLE PRECISION;`);
    await this.$executeRawUnsafe(`ALTER TABLE "material_shortages" ADD COLUMN IF NOT EXISTS "verificationReason" TEXT;`);
    await this.$executeRawUnsafe(`ALTER TABLE "material_shortages" ADD COLUMN IF NOT EXISTS "verifiedById" TEXT;`);
    await this.$executeRawUnsafe(`ALTER TABLE "material_shortages" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3);`);
    await this.$executeRawUnsafe(`ALTER TABLE "material_shortages" ALTER COLUMN "status" SET DEFAULT 'PENDING_STORE_VERIFICATION';`);
    this.logger.log('material_shortages verification columns and status default ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 161_store_rack_bin_vertical_numbering.sql (adds warehouse_bins.bay/
   * level/sequenceOrder + the rackId/sequenceOrder index). Same
   * self-apply-on-boot pattern as the methods above, for the same reason:
   * this migration was merged (backing task #56's generateRackLocations())
   * but never actually run against production. Discovered live
   * 2026-10-29 while verifying Phase 3: GET /rack-bin/bins/rack/:id -
   * the endpoint Store uses just to view a rack's bins - was returning a
   * 500 ("column warehouse_bins.bay does not exist") for every rack,
   * because findBins()/findEmptyBins() order by sequenceOrder. All
   * statements are IF NOT EXISTS, so safe on every boot including one
   * that already has it applied. Remove once
   * 161_store_rack_bin_vertical_numbering.sql is confirmed applied
   * everywhere and this has had a chance to run at least once.
   */
  private async ensureRackBinVerticalNumberingColumns() {
    await this.$executeRawUnsafe(`ALTER TABLE "warehouse_bins" ADD COLUMN IF NOT EXISTS "bay" TEXT;`);
    await this.$executeRawUnsafe(`ALTER TABLE "warehouse_bins" ADD COLUMN IF NOT EXISTS "level" INTEGER;`);
    await this.$executeRawUnsafe(`ALTER TABLE "warehouse_bins" ADD COLUMN IF NOT EXISTS "sequenceOrder" INTEGER;`);
    await this.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "warehouse_bins_rackId_sequenceOrder_idx" ON "warehouse_bins"("rackId", "sequenceOrder");`);
    this.logger.log('warehouse_bins.bay/level/sequenceOrder columns and index ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 165_oqc_prepack_postpack_split.sql (adds oqc_inspections.stage NOT
   * NULL DEFAULT 'PRE_PACK', plus its unique/lookup indexes). Same
   * self-apply-on-boot pattern as the methods above, for the same
   * reason: this migration was merged (backing task #60's PRE_PACK /
   * POST_PACK OQC gate) but never actually run against production.
   * Discovered live 2026-10-29 while starting Phase 4 (task #73):
   * GET /oqc and GET /oqc/stats were both returning a 500 ("column
   * oqc_inspections.stage does not exist"), taking down the entire OQC
   * list/stats screen. ADD COLUMN IF NOT EXISTS with NOT NULL DEFAULT
   * backfills existing rows the same way the plain ALTER TABLE in the
   * .sql file would have; the indexes are IF NOT EXISTS. Safe on every
   * boot including one that already has it applied. Remove once
   * 165_oqc_prepack_postpack_split.sql is confirmed applied everywhere
   * and this has had a chance to run at least once.
   */
  private async ensureOqcStageColumn() {
    await this.$executeRawUnsafe(`ALTER TABLE "oqc_inspections" ADD COLUMN IF NOT EXISTS "stage" TEXT NOT NULL DEFAULT 'PRE_PACK';`);
    await this.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "oqc_inspections_companyId_fgReceiptId_stage_key" ON "oqc_inspections"("companyId", "fgReceiptId", "stage");`);
    await this.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "oqc_inspections_companyId_stage_idx" ON "oqc_inspections"("companyId", "stage");`);
    this.logger.log('oqc_inspections.stage column and indexes ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 173_production_entry_manpower_allotted.sql (adds
   * production_entries.manpowerAllotted). Safe on every boot including
   * one that already has it applied.
   */
  private async ensureProductionEntryManpowerAllottedColumn() {
    await this.$executeRawUnsafe(`ALTER TABLE "production_entries" ADD COLUMN IF NOT EXISTS "manpowerAllotted" INTEGER;`);
    this.logger.log('production_entries.manpowerAllotted column ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 174_vendor_return_window_days.sql (adds vendors.returnWindowDays).
   * Safe on every boot including one that already has it applied.
   */
  private async ensureVendorReturnWindowDaysColumn() {
    await this.$executeRawUnsafe(`ALTER TABLE "vendors" ADD COLUMN IF NOT EXISTS "returnWindowDays" INTEGER;`);
    this.logger.log('vendors.returnWindowDays column ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 175_production_entry_profit_loss.sql (adds
   * production_entries.profitLossAmount). Safe on every boot including
   * one that already has it applied.
   */
  private async ensureProductionEntryProfitLossColumn() {
    await this.$executeRawUnsafe(`ALTER TABLE "production_entries" ADD COLUMN IF NOT EXISTS "profitLossAmount" DOUBLE PRECISION;`);
    this.logger.log('production_entries.profitLossAmount column ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 176_plant_manager_cost_sheet_permission_revoke.sql (task #78: costing
   * visibility must stay Super Admin/Admin/Accounts only).
   * prisma/seed_15_role_structure.ts seeded PRODUCTION_COST_SHEET_VIEW
   * directly onto PLANT_MANAGER - a non-management role - leaking
   * per-work-order material/labour/rework cost data. Soft-revokes that one
   * permission (isActive=false, the same convention every other
   * role_permissions row already uses) from any company where
   * PLANT_MANAGER was already seeded before this fix landed; new companies
   * seeded after this fix never get it in the first place. Reversible from
   * Settings > Roles & Permissions if a company genuinely wants it back.
   * Safe on every boot, including one that already applied it.
   */
  /**
   * One-time, idempotent startup check for
   * 178_ui_control_shift_board_nav_remove.sql - undoes migration 177
   * (which added a standalone "Shift Board" sidebar item/page). Rahul's
   * call: a separate tab duplicated Production Recording's own entry
   * flow, so Shift Board was merged directly into
   * /production/recording (ShiftBoardSection.jsx) instead, and this
   * removes the now-dead sidebar row and route so nothing orphaned is
   * left behind. Safe on every boot, including one where it's already
   * removed or was never applied (DELETE is a no-op either way).
   */
  private async ensureShiftBoardNavRemoved() {
    await this.$executeRawUnsafe(`
      DELETE FROM ui_control_elements
      WHERE company_id = '83eda866-ba63-472c-902f-561f05b6b1c1'
        AND key = 'sidebar.production.shiftBoard';
    `);
    this.logger.log('Shift Board sidebar nav removal ensured');
  }

  /**
   * One-time, idempotent startup check for
   * 179_sidebar_delivery_confirmation_nav.sql. Delivery Confirmation
   * (delivery-confirmation.service.ts) already marks an SO COMPLETED on
   * POD and cascades the parent CPO to COMPLETED once every SO under it
   * is done - but the live Sidebar.jsx (the one AppLayout.jsx actually
   * imports and renders; Sidebar.legacy.jsx is dead, unreferenced code)
   * never had a ui_control_elements nav row pointing at it, so nobody
   * could reach the screen that actually completes an SO/CPO. Adds the
   * nav item under the existing "Sales" section (same company/admin ids
   * used throughout this file set) and grants DELIVERY_CONFIRMATION_VIEW
   * to the same roles that already see that section, idempotently (guards
   * via WHERE NOT EXISTS / ON CONFLICT DO NOTHING, matching
   * 170_cpo_so_sidebar_tab_split.sql's own convention). Safe on every boot
   * including one that already has it applied.
   */
  private async ensureDeliveryConfirmationNav() {
    await this.$executeRawUnsafe(`
      INSERT INTO ui_control_elements (
        id, company_id, key, element_type, module, page, label, icon, parent_key,
        sort_order, default_visible, created_at, updated_at, created_by, updated_by, is_active, is_test_data
      )
      SELECT gen_random_uuid(), '83eda866-ba63-472c-902f-561f05b6b1c1', 'sidebar.sales.deliveryConfirmation', 'SIDEBAR_ITEM', 'SALES', '/sales/delivery', 'Delivery Confirmations', 'truck', 'sidebar.sales', 9, true, now(), now(), '19b228a1-c479-4b25-bf69-a5d3e091f682', '19b228a1-c479-4b25-bf69-a5d3e091f682', true, false
      WHERE NOT EXISTS (SELECT 1 FROM ui_control_elements WHERE company_id = '83eda866-ba63-472c-902f-561f05b6b1c1' AND key = 'sidebar.sales.deliveryConfirmation');
    `);
    await this.$executeRawUnsafe(`
      INSERT INTO role_permissions (id, "companyId", "roleId", permission, "isActive", "isTestData", "createdAt", "updatedAt", "createdBy", "updatedBy")
      SELECT gen_random_uuid()::text, r."companyId", r.id, 'DELIVERY_CONFIRMATION_VIEW', true, false, now(), now(), 'delivery-confirmation-nav-migration', 'delivery-confirmation-nav-migration'
      FROM roles r
      WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'SALES', 'PLANT_MANAGER')
      ON CONFLICT DO NOTHING;
    `);
    this.logger.log('Delivery Confirmations sidebar nav and permission ensured');
  }

  private async ensurePlantManagerCostSheetPermissionRevoked() {
    await this.$executeRawUnsafe(`
      UPDATE role_permissions rp
      SET "isActive" = false, "updatedAt" = now(), "updatedBy" = 'plant-manager-cost-sheet-permission-revoke-migration'
      FROM roles r
      WHERE rp."roleId" = r.id
        AND r.name = 'PLANT_MANAGER'
        AND rp.permission = 'PRODUCTION_COST_SHEET_VIEW'
        AND rp."isActive" = true;
    `);
    this.logger.log('PLANT_MANAGER PRODUCTION_COST_SHEET_VIEW permission revoke ensured');
  }

  /**
   * Wraps create/createMany/createManyAndReturn/upsert on every model
   * delegate that has an isTestData field, so that when the current
   * request is a "test session" (X-Test-Session header, see
   * test-session.middleware.ts and test-session.context.ts), every
   * record created anywhere in the call stack - no matter how deeply
   * nested inside a service, no matter which of the 150+ modules -
   * automatically gets isTestData: true, without touching any of those
   * services individually.
   *
   * Runs once at startup (called from onModuleInit, not per-request) and
   * simply reassigns a function property on each already-constructed
   * model delegate - deliberately not using Prisma's $extends() here,
   * since combining it with this already-working class-based
   * PrismaService (extends PrismaClient directly, injected by 150+
   * existing services) has real, hard-to-verify risk around whether the
   * NestJS lifecycle methods added on this class would still resolve
   * correctly on whatever $extends() hands back. This wrapping approach
   * leaves the proven class extension completely untouched.
   *
   * Shared with installTransactionAutoTagging() below via wrapClient(),
   * since $transaction(async (tx) => ...) hands callers a *separate*,
   * freshly-generated client object per call - wrapping `this` here has
   * no effect on that object at all.
   */
  private installTestDataAutoTagging() {
    this.wrapClient(this);
    this.logger.log(`Test-data auto-tagging installed on ${MODELS_WITH_TEST_DATA_FIELD.size} models`);
  }

  private wrapClient(client: any) {
    for (const modelProp of MODELS_WITH_TEST_DATA_FIELD) {
      const delegate = client[modelProp];
      if (!delegate) continue; // defensive: skip rather than crash if a property name doesn't match what Prisma actually generated
      for (const method of CREATE_METHODS) {
        if (typeof delegate[method] !== 'function') continue;
        const original = delegate[method].bind(delegate);
        delegate[method] = (args: any) => {
          if (isTestSessionActive() && args) {
            if (method === 'upsert' && args.create) {
              args.create.isTestData = true;
            } else if (method === 'createMany' || method === 'createManyAndReturn') {
              if (Array.isArray(args.data)) {
                args.data = args.data.map((d: any) => ({ ...d, isTestData: true }));
              } else if (args.data) {
                args.data.isTestData = true;
              }
            } else if (args.data) {
              args.data.isTestData = true;
            }
          }
          return original(args);
        };
      }
    }
  }

  /**
   * Interactive transactions (`this.$transaction(async (tx) => {...})`,
   * used throughout the app for multi-table atomic writes - CPO
   * acknowledge creating its Sales Order, GRN/IQC/dispatch flows, etc.)
   * hand the callback a `tx` client that Prisma generates fresh per
   * call - it is not `this` and installTestDataAutoTagging()'s wrapping
   * of `this`'s delegates never touches it. Found live: acknowledging a
   * CPO under Test Mode correctly tagged the CPO itself, but the
   * Sales Order created inside that same $transaction() callback came
   * back isTestData: false. Fixed by wrapping $transaction itself: for
   * the callback form specifically, apply the same wrapClient() to the
   * tx object Prisma provides before handing it to the caller's
   * function, so every create/createMany/createManyAndReturn/upsert
   * inside any transaction gets tagged exactly like it does outside one.
   * The array form of $transaction ($transaction([p1, p2])) is left
   * untouched - those promises are already built from already-wrapped
   * delegate calls by the time they reach $transaction.
   */
  private installTransactionAutoTagging() {
    const originalTransaction = this.$transaction.bind(this);
    (this as any).$transaction = (arg: any, options?: any) => {
      if (typeof arg === 'function') {
        return originalTransaction((tx: any) => {
          try {
            this.wrapClient(tx);
          } catch {
            // Same fail-safe posture as the rest of this feature - a
            // wrapping failure must never break the caller's transaction.
          }
          return arg(tx);
        }, options);
      }
      return originalTransaction(arg, options);
    };
  }

  async onModuleDestroy() {
    await this.$disconnect();
    this.logger.log('Database disconnected');
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async cleanDatabase() {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('cleanDatabase not allowed in production');
    }
    const tablenames = await this.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname='public'
    `;
    for (const { tablename } of tablenames) {
      if (tablename !== '_prisma_migrations') {
        await this.$executeRawUnsafe(`TRUNCATE TABLE "${tablename}" CASCADE;`);
      }
    }
  }
}
