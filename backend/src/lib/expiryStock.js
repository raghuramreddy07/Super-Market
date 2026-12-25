import { env } from '../config/env.js';
import { formatDateOnly, todayDateString } from './date.js';

// Caller holds the product lock and has read the batch inside the same transaction.
// A restoration is a new movement against an already written-off batch.
export async function expireBatch(tx, item, restoration = null) {
  const qty = item.remainingQty;
  const date = formatDateOnly(item.expiryDate);
  const reference = item.purchase.purchaseNumber;
  await tx.purchaseItem.update({ where: { id: item.id }, data: { remainingQty: 0 } });
  const product = await tx.product.update({
    where: { id: item.productId, currentStock: { gte: qty } },
    data: { currentStock: { decrement: qty } },
  });
  const adjustment = await tx.stockAdjustment.create({
    data: {
      productId: product.id,
      reason: 'EXPIRED',
      quantityDelta: qty.negated(),
      stockBefore: product.currentStock.plus(qty),
      stockAfter: product.currentStock,
      notes: `${restoration ? 'Restored after expiry' : 'Automatic expiry'}: ${reference}, expired ${date}, batch ${item.id}`,
      ...(restoration || { expiredBatchId: item.id }),
    },
  });
  await tx.notification.create({
    data: {
      title: `Expired: ${product.name}`.slice(0, 180),
      message: `Removed ${qty} ${product.unitOfMeasure} from purchase ${reference} (expired ${date}).`,
      purchaseItemId: item.id,
      milestoneKey: restoration ? `RESTORED:${adjustment.id}` : `WRITTEN_OFF:${date}`,
      linkPath: `/expiry?highlight=${item.id}`,
    },
  });
  return product.currentStock.toString();
}

export async function removeRestoredExpiredStock(tx, restored, actor) {
  if (!restored.length) return;
  const batches = await tx.purchaseItem.findMany({
    where: {
      id: { in: restored.map((row) => row.purchaseItemId) },
      // A fully sold batch may have had no stock during the midnight check.
      OR: [
        { expiryAdjustment: { isNot: null } },
        { expiryDate: { lt: new Date(todayDateString(new Date(), env.EXPIRY_TIMEZONE)) } },
      ],
      remainingQty: { gt: 0 },
    },
    include: { expiryAdjustment: { select: { id: true } }, purchase: { select: { purchaseNumber: true } } },
  });
  let stockAfter;
  for (const batch of batches) {
    stockAfter = await expireBatch(tx, batch, batch.expiryAdjustment ? actor : null);
  }
  return stockAfter;
}
