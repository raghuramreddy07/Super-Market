ALTER TABLE "stock_adjustments"
  ADD COLUMN "expired_batch_id" UUID REFERENCES "purchase_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ALTER COLUMN "adjusted_by_id" DROP NOT NULL,
  ADD CONSTRAINT "automatic_expiry_check" CHECK (
    ("expired_batch_id" IS NULL AND "adjusted_by_id" IS NOT NULL) OR
    ("expired_batch_id" IS NOT NULL AND "reason" = 'EXPIRED' AND "quantity_delta" < 0 AND "adjusted_by_id" IS NULL)
  );

CREATE UNIQUE INDEX "stock_adjustments_expired_batch_id_key" ON "stock_adjustments"("expired_batch_id");
