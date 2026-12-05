-- 184_raw_material_reorder_qty_drop.sql
--
-- raw_materials.reorderQty was checked and confirmed (2026-12-05, same
-- session as 182_product_min_stock_level.sql) to have NO reader anywhere
-- in the codebase - no alert, no reorder-suggestion logic, nothing. It
-- was only ever a form field on the Raw Materials master that got saved
-- and never read back by any service. This mirrors exactly what was
-- found and removed for Product.reorderQty before it ever shipped (see
-- 182_product_min_stock_level.sql's updated comment) - except this
-- column is old and may already hold real, user-entered values on a
-- live database.
--
-- Rahul was explicitly told that dropping this column would permanently
-- delete any value already entered against it, and asked for it to be
-- dropped anyway. This statement is NOT reversible - if that turns out
-- to be wrong, the data cannot be recovered from this migration.

ALTER TABLE "raw_materials" DROP COLUMN IF EXISTS "reorderQty";
