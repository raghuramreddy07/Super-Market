BEGIN;

-- Update stock_adjustments_math_check to allow zero-delta DAMAGED adjustments
-- created from customer sales returns (matching adjustment_basis constraint).
ALTER TABLE "stock_adjustments" DROP CONSTRAINT IF EXISTS "stock_adjustments_math_check";
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_math_check" CHECK (
  "stock_before" >= 0
  AND "stock_after" >= 0
  AND "stock_after" = "stock_before" + "quantity_delta"
  AND (
    "quantity_delta" <> 0
    OR ("reason" = 'DAMAGED' AND "sales_return_id" IS NOT NULL AND "unit_cost" IS NULL)
  )
);

COMMIT;
