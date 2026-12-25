import { env } from '../../config/env.js';
import { PurchaseStatus, UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { runExpiryCheck } from '../../jobs/expiryJob.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { formatDateOnly, todayDateString } from '../../lib/date.js';
import { formatQty, toScaledInt } from '../../lib/decimal.js';
import { notFound } from '../../lib/errors.js';
import { computeExpiryInfo, EXPIRY_STATUS } from '../../lib/expiry.js';
import { prisma } from '../../lib/prisma.js';
import { uuidSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER, UserRole.STAFF));

const listQuerySchema = z.object({
  status: z.enum(['SAFE', 'EXPIRING_SOON', 'URGENT', 'EXPIRES_TODAY', 'EXPIRED']).optional(),
  q: z.string().trim().optional(),
  includeExhausted: z.enum(['true', 'false']).optional(),
});

const itemParamSchema = z.object({
  purchaseItemId: uuidSchema,
});

function serializeExpiryItem(item, todayStr) {
  const info = computeExpiryInfo(item.expiryDate, todayStr);
  const remainingStr = item.remainingQty !== null && item.remainingQty !== undefined ? formatQty(item.remainingQty) : '0.000';
  return {
    purchaseItemId: item.id,
    productId: item.product.id,
    productName: item.product.name,
    sku: item.product.sku,
    unitOfMeasure: item.product.unitOfMeasure,
    purchaseId: item.purchase.id,
    purchaseNumber: item.purchase.purchaseNumber,
    supplierId: item.purchase.supplier.id,
    supplierName: item.purchase.supplier.name,
    purchaseDate: formatDateOnly(item.purchase.purchaseDate),
    receivedAt: item.purchase.receivedAt,
    expiryDate: info.expiryDate,
    purchasedQty: formatQty(item.quantity),
    remainingQty: remainingStr,
    daysRemaining: info.daysRemaining,
    status: info.status,
    statusLabel: info.statusLabel,
  };
}

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { status, q, includeExhausted } = req.validatedQuery;
    const todayStr = todayDateString(new Date(), env.EXPIRY_TIMEZONE);

    const where = {
      expiryDate: { not: null },
      purchase: { status: PurchaseStatus.RECEIVED },
    };

    if (includeExhausted !== 'true') {
      where.remainingQty = { gt: 0 };
    }

    if (q) {
      where.OR = [
        { product: { name: { contains: q, mode: 'insensitive' } } },
        { product: { sku: { contains: q, mode: 'insensitive' } } },
        { purchase: { purchaseNumber: { contains: q, mode: 'insensitive' } } },
        { purchase: { supplier: { name: { contains: q, mode: 'insensitive' } } } },
      ];
    }

    const rows = await prisma.purchaseItem.findMany({
      where,
      include: {
        product: { select: { id: true, name: true, sku: true, unitOfMeasure: true } },
        purchase: {
          select: {
            id: true,
            purchaseNumber: true,
            purchaseDate: true,
            receivedAt: true,
            supplier: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ expiryDate: 'asc' }, { createdAt: 'asc' }],
    });

    const allSerialized = rows.map((row) => serializeExpiryItem(row, todayStr));

    const summary = {
      totalTracked: 0,
      safe: 0,
      expiringSoon: 0,
      urgent: 0,
      expiresToday: 0,
      expired: 0,
    };

    for (const item of allSerialized) {
      // Only count active remaining batches in summary counts unless explicitly exhausted view
      if (includeExhausted !== 'true' && toScaledInt(item.remainingQty, 3) <= 0n) continue;
      summary.totalTracked += 1;
      if (item.status === EXPIRY_STATUS.SAFE) summary.safe += 1;
      else if (item.status === EXPIRY_STATUS.EXPIRING_SOON) summary.expiringSoon += 1;
      else if (item.status === EXPIRY_STATUS.URGENT) summary.urgent += 1;
      else if (item.status === EXPIRY_STATUS.EXPIRES_TODAY) summary.expiresToday += 1;
      else if (item.status === EXPIRY_STATUS.EXPIRED) summary.expired += 1;
    }

    const items = status ? allSerialized.filter((i) => i.status === status) : allSerialized;

    res.json({
      referenceDate: todayStr,
      summary,
      items,
    });
  })
);

router.get(
  '/:purchaseItemId',
  validate({ params: itemParamSchema }),
  asyncHandler(async (req, res) => {
    const row = await prisma.purchaseItem.findUnique({
      where: { id: req.params.purchaseItemId },
      include: {
        product: { select: { id: true, name: true, sku: true, unitOfMeasure: true } },
        purchase: {
          select: {
            id: true,
            purchaseNumber: true,
            purchaseDate: true,
            receivedAt: true,
            status: true,
            supplier: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!row || !row.expiryDate || row.purchase.status !== PurchaseStatus.RECEIVED) {
      throw notFound('Expiry batch record not found');
    }

    res.json({ item: serializeExpiryItem(row, todayDateString(new Date(), env.EXPIRY_TIMEZONE)) });
  })
);

router.post(
  '/check',
  requireRole(UserRole.MANAGER),
  asyncHandler(async (_req, res) => {
    const result = await runExpiryCheck({ force: true, reason: 'manual' });
    res.json({ result });
  })
);

export const expiryRouter = router;
