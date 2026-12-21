import { Prisma } from '@prisma/client';
import { fromScaledInt, toScaledInt } from './decimal.js';
import { badRequest, conflict } from './errors.js';

/**
 * Allocate outgoing sold stock across RECEIVED purchase_items using FEFO
 * (First-Expired, First-Out): earliest expiry_date first, then null expiry_date
 * ordered by receipt timestamp.
 *
 * Rows are locked FOR UPDATE inside the caller's transaction so concurrent sales
 * cannot double-allocate the same batch.
 *
 * If historical/unbatched stock exists (e.g. positive CORRECTION adjustments),
 * unallocated remainder is tolerated because Product.currentStock is the
 * authoritative total stock.
 */
export async function allocateStockFefo(tx, productId, qtyScaled3) {
  let remainingToAllocate = qtyScaled3;
  const allocations = [];

  const batches = await tx.$queryRaw(
    Prisma.sql`
      SELECT
        pi.id::text AS id,
        pi.remaining_qty::text AS "remainingQty"
      FROM purchase_items pi
      JOIN purchases p ON p.id = pi.purchase_id
      WHERE pi.product_id = ${productId}::uuid
        AND p.status = 'RECEIVED'
        AND pi.remaining_qty IS NOT NULL
        AND pi.remaining_qty > 0
      ORDER BY
        pi.expiry_date ASC NULLS LAST,
        COALESCE(p.received_at, p.created_at) ASC,
        pi.created_at ASC
      FOR UPDATE OF pi
    `
  );

  for (const batch of batches) {
    if (remainingToAllocate <= 0n) break;
    const batchAvail = toScaledInt(batch.remainingQty, 3);
    if (batchAvail <= 0n) continue;

    const take = batchAvail < remainingToAllocate ? batchAvail : remainingToAllocate;
    const newRemaining = batchAvail - take;

    await tx.purchaseItem.update({
      where: { id: batch.id },
      data: { remainingQty: fromScaledInt(newRemaining, 3) },
    });

    allocations.push({
      purchaseItemId: batch.id,
      quantity: fromScaledInt(take, 3),
    });

    remainingToAllocate -= take;
  }

  return allocations;
}

/**
 * Restore batch remaining_qty when a sale is voided (full restoration) or
 * when a good-condition customer return is processed (partial or full).
 *
 * Restores longest-expiry batches first during partial returns and caps every
 * batch at its original purchased quantity so 0 <= remainingQty <= quantity always holds.
 */
export async function restoreAllocationsForSaleItem(tx, saleItemId, qtyScaled3 = null) {
  const allocations = await tx.$queryRaw(
    Prisma.sql`
      SELECT
        a.id::text AS id,
        a.purchase_item_id::text AS "purchaseItemId",
        a.quantity::text AS "allocatedQty",
        pi.quantity::text AS "purchasedQty",
        pi.remaining_qty::text AS "remainingQty",
        pi.expiry_date AS "expiryDate"
      FROM sale_item_batch_allocations a
      JOIN purchase_items pi ON pi.id = a.purchase_item_id
      WHERE a.sale_item_id = ${saleItemId}::uuid
      ORDER BY
        pi.expiry_date DESC NULLS FIRST,
        a.created_at DESC
      FOR UPDATE OF pi
    `
  );

  let remainingToRestore = qtyScaled3;
  const restored = [];

  for (const alloc of allocations) {
    if (remainingToRestore !== null && remainingToRestore <= 0n) break;

    const allocated = toScaledInt(alloc.allocatedQty, 3);
    const purchased = toScaledInt(alloc.purchasedQty, 3);
    const currentRemaining = alloc.remainingQty === null ? 0n : toScaledInt(alloc.remainingQty, 3);
    const headroom = purchased - currentRemaining;
    if (headroom <= 0n) continue;

    let add = allocated < headroom ? allocated : headroom;
    if (remainingToRestore !== null && add > remainingToRestore) {
      add = remainingToRestore;
    }
    if (add <= 0n) continue;

    await tx.purchaseItem.update({
      where: { id: alloc.purchaseItemId },
      data: { remainingQty: fromScaledInt(currentRemaining + add, 3) },
    });

    restored.push({ purchaseItemId: alloc.purchaseItemId, quantity: fromScaledInt(add, 3) });
    if (remainingToRestore !== null) {
      remainingToRestore -= add;
    }
  }

  return restored;
}

/**
 * Deduct stock from a specific received purchase_item batch (if provided) or
 * automatically in FEFO order during negative stock adjustments.
 */
export async function deductBatchForAdjustment(tx, productId, qtyScaled3, purchaseItemId = null) {
  if (purchaseItemId) {
    const [batch] = await tx.$queryRaw(
      Prisma.sql`
        SELECT
          pi.id::text AS id,
          pi.product_id::text AS "productId",
          p.status::text AS "purchaseStatus",
          pi.remaining_qty::text AS "remainingQty"
        FROM purchase_items pi
        JOIN purchases p ON p.id = pi.purchase_id
        WHERE pi.id = ${purchaseItemId}::uuid
        FOR UPDATE OF pi
      `
    );

    if (!batch) {
      throw badRequest('Selected purchase batch not found');
    }
    if (batch.productId !== productId) {
      throw badRequest('Selected purchase batch does not belong to this product');
    }
    if (batch.purchaseStatus !== 'RECEIVED') {
      throw badRequest('Cannot deduct stock from a purchase that has not been received');
    }

    const avail = batch.remainingQty === null ? 0n : toScaledInt(batch.remainingQty, 3);
    if (avail < qtyScaled3) {
      throw conflict(
        `Adjustment exceeds remaining quantity in selected batch (available: ${fromScaledInt(avail, 3)})`
      );
    }

    await tx.purchaseItem.update({
      where: { id: batch.id },
      data: { remainingQty: fromScaledInt(avail - qtyScaled3, 3) },
    });
    return [{ purchaseItemId: batch.id, quantity: fromScaledInt(qtyScaled3, 3) }];
  }

  return allocateStockFefo(tx, productId, qtyScaled3);
}
