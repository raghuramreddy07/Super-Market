BEGIN;
ALTER TABLE products ALTER COLUMN cost_price TYPE decimal(22,12);
ALTER TABLE sale_items RENAME COLUMN unit_cost_snapshot TO unit_cost;
ALTER TABLE sale_items ALTER COLUMN unit_cost TYPE decimal(22,12);
ALTER TABLE sales ADD COLUMN checkout_id uuid, ADD COLUMN checkout_hash varchar(64);
CREATE UNIQUE INDEX sales_checkout_id_key ON sales(checkout_id);
ALTER TABLE stock_adjustments ADD COLUMN unit_cost decimal(12,2);
-- Older positive corrections have no known basis.
ALTER TABLE stock_adjustments ADD CONSTRAINT adjustment_basis CHECK (
  (quantity_delta < 0 AND unit_cost IS NULL) OR
  (quantity_delta > 0 AND reason = 'CORRECTION' AND unit_cost IS NOT NULL AND unit_cost >= 0)
) NOT VALID;

-- Replay stock events in order once, without changing historical item values.
DO $$
DECLARE
  p record;
  e record;
  balance numeric;
  avg_cost numeric(22,12);
  last_time timestamptz;
BEGIN
  FOR p IN SELECT id, current_stock FROM products WHERE current_stock > 0 LOOP
    balance := 0;
    avg_cost := 0;
    last_time := NULL;
    FOR e IN
      SELECT h.received_at AS at_time, i.quantity AS delta, i.unit_cost AS basis
      FROM purchase_items i JOIN purchases h ON h.id = i.purchase_id
      WHERE i.product_id = p.id AND h.status = 'RECEIVED'
      UNION ALL
      SELECT h.completed_at, -i.quantity, NULL FROM sale_items i JOIN sales h ON h.id = i.sale_id
      WHERE i.product_id = p.id
      UNION ALL
      SELECT h.voided_at, i.quantity, i.unit_cost FROM sale_items i JOIN sales h ON h.id = i.sale_id
      WHERE i.product_id = p.id AND h.status = 'VOIDED'
      UNION ALL
      SELECT created_at, quantity_delta, unit_cost FROM stock_adjustments WHERE product_id = p.id
      ORDER BY at_time
    LOOP
      IF e.at_time IS NULL OR e.at_time = last_time OR balance + e.delta < 0
          OR (e.delta > 0 AND e.basis IS NULL) THEN
        RAISE EXCEPTION 'Review ambiguous stock history or missing cost basis for %', p.id;
      END IF;
      IF e.delta > 0 THEN
        avg_cost := (balance * avg_cost + e.delta * e.basis) / (balance + e.delta);
      END IF;
      balance := balance + e.delta;
      last_time := e.at_time;
    END LOOP;
    IF balance <> p.current_stock THEN
      RAISE EXCEPTION 'Stock history does not reconcile for %', p.id;
    END IF;
    UPDATE products SET cost_price = avg_cost WHERE id = p.id;
  END LOOP;
END $$;
COMMIT;
