-- 182_product_min_stock_level.sql
--
-- Finished Goods (products table) had no minimum-stock / reorder fields
-- at all - only the raw_materials table did (minStockLevel/maxStockLevel/
-- reorderQty). That meant:
--   1) Inventory Dashboard's "Low Stock" alert and the Stock Report's
--      lowStockItems count were both hardcoded to a flat
--      "availableQty <= 10" check, ignoring whatever per-item threshold
--      a user actually configured - a 2-unit item and a 10,000-unit item
--      were judged identically.
--   2) The Stock Balance list's own isLowStock flag (stock-ledger.service.
--      ts getBalanceList) already did this correctly for raw materials
--      (joining raw_materials.minStockLevel by itemCode) but had no
--      equivalent lookup for finished goods, so a Product could never be
--      flagged low-stock no matter what.
--   3) The Stock Report Excel export's "Reorder Level" column was
--      hardcoded to 0 for every row.
--
-- This adds the same three fields to products, named identically to
-- raw_materials, so the new StockThresholdService (src/common/services/
-- stock-threshold.service.ts) can look either table up by itemCode with
-- one shared method instead of two separate, inconsistent code paths.
-- Nullable throughout: a product with no threshold configured must never
-- be silently treated as "alert at 0" - see StockThresholdService.

ALTER TABLE "products"
  ADD COLUMN "minStockLevel" DOUBLE PRECISION,
  ADD COLUMN "maxStockLevel" DOUBLE PRECISION,
  ADD COLUMN "reorderQty" DOUBLE PRECISION;
