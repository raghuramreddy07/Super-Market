import { deductBatchForAdjustment } from '../../lib/batches.js';
import { incomingCost } from '../../lib/cost.js';
import { AdjustmentReason, UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { formatQty, fromScaledInt, toScaledInt } from '../../lib/decimal.js';
import { badRequest, conflict, forbidden } from '../../lib/errors.js';
import { lockProductsOrdered, validateProductQty } from '../../lib/inventory.js';
import { prisma } from '../../lib/prisma.js';
import { decimalSchema, uuidSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER, UserRole.STAFF));

const createAdjustmentSchema = z.object({
  productId: uuidSchema,
  purchaseItemId: uuidSchema.optional().nullable(),
  reason: z.nativeEnum(AdjustmentReason),
  unitCost: decimalSchema({ label: 'unitCost' }).optional(),
  quantityDelta: decimalSchema({ min: -1000000, allowZero: true, maxDecimals: 3, label: 'quantityDelta' }),
  notes: z.string().trim().min(3, 'Notes must explain the adjustment (at least 3 characters)').max(500),
});

const listQuerySchema = z.object({
  productId: uuidSchema.optional(),
  reason: z.nativeEnum(AdjustmentReason).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

const adjustmentInclude = {
  product: { select: { id: true, sku: true, name: true, unitOfMeasure: true } },
  salesReturn: { select: { id: true, returnNumber: true } },
  adjustedBy: { select: { id: true, fullName: true, role: true } },
};

function serializeAdjustment(adj) {
  return {
    id: adj.id,
    productId: adj.productId,
    product: adj.product,
    salesReturnId: adj.salesReturnId || null,
    salesReturn: adj.salesReturn || null,
    reason: adj.reason,
    quantityDelta: formatQty(adj.quantityDelta),
    stockBefore: formatQty(adj.stockBefore),
    stockAfter: formatQty(adj.stockAfter),
    notes: adj.notes,
    adjustedBy: adj.adjustedBy,
    createdAt: adj.createdAt,
  };
}

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { productId, reason, from, to } = req.validatedQuery;
    const where = {};
    if (productId) where.productId = productId;
    if (reason) where.reason = reason;
    if (from || to) {
      where.createdAt = {
        ...(from ? { gte: new Date(from) } : {}),
        ...(to ? { lte: new Date(to) } : {}),
      };
    }

    const adjustments = await prisma.stockAdjustment.findMany({
      where,
      include: adjustmentInclude,
      orderBy: { createdAt: 'desc' },
    });
    res.json({ adjustments: adjustments.map(serializeAdjustment) });
  })
);

router.post(
  '/',
  validate({ body: createAdjustmentSchema }),
  asyncHandler(async (req, res) => {
    if (
      req.body.reason === AdjustmentReason.CORRECTION &&
      req.user.role === UserRole.STAFF
    ) {
      throw forbidden('Only managers can record CORRECTION stock adjustments');
    }

    const adjustment = await prisma.$transaction(async (tx) => {
      const lockedProducts = await lockProductsOrdered(tx, [req.body.productId]);
      const product = lockedProducts.get(req.body.productId);

      const deltaScaled3 = validateProductQty(product, req.body.quantityDelta, { allowNegative: true });

      if (req.body.reason !== AdjustmentReason.CORRECTION && deltaScaled3 > 0n) {
        throw badRequest(`${req.body.reason} adjustments must use a negative quantityDelta`);
      }

      const unitCost = req.body.unitCost;
      if ((deltaScaled3 > 0n) !== (unitCost !== undefined)) {
        throw badRequest('Supply a unit cost only for positive corrections');
      }

      const stockBeforeScaled3 = toScaledInt(product.currentStock, 3);
      const stockAfterScaled3 = stockBeforeScaled3 + deltaScaled3;
      if (stockAfterScaled3 < 0n) {
        throw conflict(
          `Adjustment would cause negative stock for "${product.name}" (available: ${fromScaledInt(stockBeforeScaled3, 3)})`
        );
      }

      const stockBeforeStr = fromScaledInt(stockBeforeScaled3, 3);
      const stockAfterStr = fromScaledInt(stockAfterScaled3, 3);
      const deltaStr = fromScaledInt(deltaScaled3, 3);

      if (deltaScaled3 < 0n) {
        await deductBatchForAdjustment(tx, product.id, -deltaScaled3, req.body.purchaseItemId || null);
      } else if (req.body.purchaseItemId) {
        throw badRequest('purchaseItemId can only be specified for negative adjustments');
      }

      await tx.product.update({
        where: { id: product.id },
        data: {
          currentStock: stockAfterStr,
          ...(deltaScaled3 > 0n ? { costPrice: incomingCost(product, deltaStr, unitCost) } : {}),
          updatedById: req.user.id,
        },
      });

      return tx.stockAdjustment.create({
        data: {
          productId: product.id,
          reason: req.body.reason,
          quantityDelta: deltaStr,
          unitCost,
          stockBefore: stockBeforeStr,
          stockAfter: stockAfterStr,
          notes: req.body.notes,
          adjustedById: req.user.id,
        },
        include: adjustmentInclude,
      });
    });

    res.status(201).json({ adjustment: serializeAdjustment(adjustment) });
  })
);

export const stockAdjustmentsRouter = router;
