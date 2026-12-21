BEGIN;

-- CreateEnum
CREATE TYPE "return_condition" AS ENUM ('GOOD', 'DAMAGED');

-- CreateEnum
CREATE TYPE "notification_type" AS ENUM ('EXPIRY_ALERT');

-- AlterTable: purchases (explicit purchase_date separate from created_at)
ALTER TABLE "purchases" ADD COLUMN "purchase_date" DATE;

UPDATE "purchases"
SET "purchase_date" = COALESCE(
  ("received_at" AT TIME ZONE 'Asia/Kolkata')::date,
  ("created_at" AT TIME ZONE 'Asia/Kolkata')::date
)
WHERE "purchase_date" IS NULL;

ALTER TABLE "purchases" ALTER COLUMN "purchase_date" SET DEFAULT CURRENT_DATE;
ALTER TABLE "purchases" ALTER COLUMN "purchase_date" SET NOT NULL;

-- AlterTable: purchase_items (optional expiry_date + batch remaining_qty)
ALTER TABLE "purchase_items"
  ADD COLUMN "expiry_date" DATE,
  ADD COLUMN "remaining_qty" DECIMAL(12,3);

-- AlterTable: stock_adjustments (optional link to damaged sales_return)
ALTER TABLE "stock_adjustments" ADD COLUMN "sales_return_id" UUID;

-- CreateTable: sale_item_batch_allocations
CREATE TABLE "sale_item_batch_allocations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sale_item_id" UUID NOT NULL,
    "purchase_item_id" UUID NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_item_batch_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable: sales_returns
CREATE TABLE "sales_returns" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "return_number" VARCHAR(40) NOT NULL,
    "sale_id" UUID NOT NULL,
    "total_refund_amount" DECIMAL(12,2) NOT NULL,
    "return_date" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" VARCHAR(500),
    "refund_method" "payment_method" NOT NULL,
    "processed_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable: sales_return_items
CREATE TABLE "sales_return_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sales_return_id" UUID NOT NULL,
    "sale_item_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit_price" DECIMAL(12,2) NOT NULL,
    "refund_amount" DECIMAL(12,2) NOT NULL,
    "condition" "return_condition" NOT NULL,
    "reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_return_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable: supplier_payments
CREATE TABLE "supplier_payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "supplier_id" UUID NOT NULL,
    "purchase_id" UUID,
    "amount" DECIMAL(12,2) NOT NULL,
    "payment_date" DATE NOT NULL,
    "payment_method" "payment_method" NOT NULL,
    "reference_number" VARCHAR(100),
    "notes" VARCHAR(1000),
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable: notifications
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" "notification_type" NOT NULL DEFAULT 'EXPIRY_ALERT',
    "title" VARCHAR(180) NOT NULL,
    "message" TEXT NOT NULL,
    "purchase_item_id" UUID,
    "milestone_key" VARCHAR(64),
    "link_path" VARCHAR(255),
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ(6),
    "read_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable: job_executions
CREATE TABLE "job_executions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "job_name" VARCHAR(100) NOT NULL,
    "run_key" VARCHAR(64) NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),
    "items_checked" INTEGER NOT NULL DEFAULT 0,
    "alerts_created" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,

    CONSTRAINT "job_executions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sale_item_batch_allocations_sale_item_id_idx" ON "sale_item_batch_allocations"("sale_item_id");
CREATE INDEX "sale_item_batch_allocations_purchase_item_id_idx" ON "sale_item_batch_allocations"("purchase_item_id");
CREATE UNIQUE INDEX "sale_item_batch_allocations_sale_item_id_purchase_item_id_key" ON "sale_item_batch_allocations"("sale_item_id", "purchase_item_id");

CREATE UNIQUE INDEX "sales_returns_return_number_key" ON "sales_returns"("return_number");
CREATE INDEX "sales_returns_sale_id_idx" ON "sales_returns"("sale_id");
CREATE INDEX "sales_returns_return_date_idx" ON "sales_returns"("return_date");
CREATE INDEX "sales_returns_processed_by_id_idx" ON "sales_returns"("processed_by_id");

CREATE INDEX "sales_return_items_sales_return_id_idx" ON "sales_return_items"("sales_return_id");
CREATE INDEX "sales_return_items_sale_item_id_idx" ON "sales_return_items"("sale_item_id");
CREATE INDEX "sales_return_items_product_id_idx" ON "sales_return_items"("product_id");

CREATE INDEX "supplier_payments_supplier_id_idx" ON "supplier_payments"("supplier_id");
CREATE INDEX "supplier_payments_purchase_id_idx" ON "supplier_payments"("purchase_id");
CREATE INDEX "supplier_payments_payment_date_idx" ON "supplier_payments"("payment_date");
CREATE INDEX "supplier_payments_recorded_by_id_idx" ON "supplier_payments"("recorded_by_id");

CREATE INDEX "notifications_is_read_created_at_idx" ON "notifications"("is_read", "created_at");
CREATE INDEX "notifications_purchase_item_id_idx" ON "notifications"("purchase_item_id");
CREATE UNIQUE INDEX "notifications_purchase_item_id_milestone_key_key" ON "notifications"("purchase_item_id", "milestone_key");

CREATE INDEX "job_executions_job_name_started_at_idx" ON "job_executions"("job_name", "started_at");
CREATE UNIQUE INDEX "job_executions_job_name_run_key_key" ON "job_executions"("job_name", "run_key");

CREATE INDEX "purchases_purchase_date_idx" ON "purchases"("purchase_date");
CREATE INDEX "purchase_items_expiry_date_idx" ON "purchase_items"("expiry_date");
CREATE INDEX "purchase_items_product_id_expiry_date_idx" ON "purchase_items"("product_id", "expiry_date");
CREATE INDEX "stock_adjustments_sales_return_id_idx" ON "stock_adjustments"("sales_return_id");

-- AddForeignKey
ALTER TABLE "sale_item_batch_allocations" ADD CONSTRAINT "sale_item_batch_allocations_sale_item_id_fkey" FOREIGN KEY ("sale_item_id") REFERENCES "sale_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sale_item_batch_allocations" ADD CONSTRAINT "sale_item_batch_allocations_purchase_item_id_fkey" FOREIGN KEY ("purchase_item_id") REFERENCES "purchase_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_processed_by_id_fkey" FOREIGN KEY ("processed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sales_return_items" ADD CONSTRAINT "sales_return_items_sales_return_id_fkey" FOREIGN KEY ("sales_return_id") REFERENCES "sales_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sales_return_items" ADD CONSTRAINT "sales_return_items_sale_item_id_fkey" FOREIGN KEY ("sale_item_id") REFERENCES "sale_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_return_items" ADD CONSTRAINT "sales_return_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "notifications" ADD CONSTRAINT "notifications_purchase_item_id_fkey" FOREIGN KEY ("purchase_item_id") REFERENCES "purchase_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_read_by_id_fkey" FOREIGN KEY ("read_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_sales_return_id_fkey" FOREIGN KEY ("sales_return_id") REFERENCES "sales_returns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill remaining_qty for historical RECEIVED purchase_items using FIFO assumption:
-- current product stock is attributed to the most recently received batches first.
DO $$
DECLARE
  p record;
  pi record;
  to_assign numeric(12,3);
  assign_qty numeric(12,3);
BEGIN
  FOR p IN SELECT id, current_stock FROM products LOOP
    to_assign := p.current_stock;
    FOR pi IN
      SELECT i.id, i.quantity
      FROM purchase_items i
      JOIN purchases h ON h.id = i.purchase_id
      WHERE i.product_id = p.id AND h.status = 'RECEIVED'
      ORDER BY COALESCE(h.received_at, h.created_at) DESC, i.created_at DESC
    LOOP
      IF to_assign <= 0 THEN
        UPDATE purchase_items SET remaining_qty = 0 WHERE id = pi.id;
      ELSE
        assign_qty := LEAST(pi.quantity, to_assign);
        UPDATE purchase_items SET remaining_qty = assign_qty WHERE id = pi.id;
        to_assign := to_assign - assign_qty;
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- Check constraints for data integrity
ALTER TABLE "purchase_items"
  ADD CONSTRAINT "purchase_items_remaining_qty_check"
  CHECK ("remaining_qty" IS NULL OR ("remaining_qty" >= 0 AND "remaining_qty" <= "quantity"));

ALTER TABLE "sale_item_batch_allocations"
  ADD CONSTRAINT "sale_item_batch_allocations_quantity_check"
  CHECK ("quantity" > 0);

ALTER TABLE "sales_returns"
  ADD CONSTRAINT "sales_returns_total_refund_amount_check"
  CHECK ("total_refund_amount" >= 0);

ALTER TABLE "sales_return_items"
  ADD CONSTRAINT "sales_return_items_quantity_check"
  CHECK ("quantity" > 0);

ALTER TABLE "sales_return_items"
  ADD CONSTRAINT "sales_return_items_refund_amount_check"
  CHECK ("refund_amount" >= 0);

ALTER TABLE "supplier_payments"
  ADD CONSTRAINT "supplier_payments_amount_check"
  CHECK ("amount" > 0);

-- Allow zero-delta DAMAGED stock adjustment records linked to a customer sales_return
-- (stock was already deducted during the original sale and must not be restored or deducted twice).
ALTER TABLE "stock_adjustments" DROP CONSTRAINT IF EXISTS "adjustment_basis";
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "adjustment_basis" CHECK (
  ("quantity_delta" < 0 AND "unit_cost" IS NULL) OR
  ("quantity_delta" > 0 AND "reason" = 'CORRECTION' AND "unit_cost" IS NOT NULL AND "unit_cost" >= 0) OR
  ("quantity_delta" = 0 AND "reason" = 'DAMAGED' AND "sales_return_id" IS NOT NULL AND "unit_cost" IS NULL)
) NOT VALID;

COMMIT;
