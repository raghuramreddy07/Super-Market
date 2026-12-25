import { removeRestoredExpiredStock } from '../../lib/expiryStock.js';
import {
  AdjustmentReason,
  PaymentMethod,
  Prisma,
  ReturnCondition,
  SaleStatus,
  UserRole,
} from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { restoreAllocationsForSaleItem } from '../../lib/batches.js';
import { incomingCost } from '../../lib/cost.js';
import { formatMoney, formatQty, fromScaledInt, multiplyQtyByMoney, toScaledInt } from '../../lib/decimal.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { generateDocumentNumber, lockProductsOrdered, validateProductQty } from '../../lib/inventory.js';
import { prisma } from '../../lib/prisma.js';
import { decimalSchema, optionalString, uuidParamSchema, uuidSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER, UserRole.STAFF));

const returnItemInputSchema = z.object({
  saleItemId: uuidSchema,
  quantity: decimalSchema({ min: 0, allowZero: false, maxDecimals: 3, label: 'quantity' }),
  condition: z.nativeEnum(ReturnCondition),
  reason: optionalString(500),
});

const createReturnSchema = z.object({
  saleId: uuidSchema,
  refundMethod: z.nativeEnum(PaymentMethod),
  reason: optionalString(500),
  items: z.array(returnItemInputSchema).min(1, 'Select at least one item to return'),
});

const listQuerySchema = z.object({
  saleId: uuidSchema.optional(),
  q: z.string().trim().optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
});

const salesReturnInclude = {
  sale: {
    select: {
      id: true,
      saleNumber: true,
      completedAt: true,
      customer: { select: { id: true, fullName: true, phone: true } },
    },
  },
  processedBy: { select: { id: true, fullName: true, role: true } },
  items: {
    include: {
      product: { select: { id: true, sku: true, name: true, unitOfMeasure: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
  stockAdjustments: {
    select: { id: true, reason: true, quantityDelta: true, notes: true, createdAt: true },
  },
};

function serializeReturn(ret) {
  return {
    id: ret.id,
    returnNumber: ret.returnNumber,
    saleId: ret.saleId,
    sale: ret.sale,
    totalRefundAmount: formatMoney(ret.totalRefundAmount),
    returnDate: ret.returnDate,
    reason: ret.reason,
    refundMethod: ret.refundMethod,
    processedBy: ret.processedBy,
    createdAt: ret.createdAt,
    items: ret.items.map((item) => ({
      id: item.id,
      saleItemId: item.saleItemId,
      productId: item.productId,
      product: item.product,
      quantity: formatQty(item.quantity),
      unitPrice: formatMoney(item.unitPrice),
      refundAmount: formatMoney(item.refundAmount),
      condition: item.condition,
      reason: item.reason,
    })),
    stockAdjustments: (ret.stockAdjustments || []).map((adj) => ({
      id: adj.id,
      reason: adj.reason,
      quantityDelta: formatQty(adj.quantityDelta),
      notes: adj.notes,
      createdAt: adj.createdAt,
    })),
  };
}

/**
 * Compute refund in exact cents using the original transaction's selling price.
 * When a line had no line-level discount, refund = round(qty * originalUnitPrice).
 * When a line had a line-level discount, refund is prorated from original lineTotal
 * so customers are never refunded more than they actually paid for the line.
 */
function calculateItemRefundCents(saleItem, returnQtyScaled3) {
  const originalDiscountScaled2 = toScaledInt(saleItem.discountAmount.toString(), 2);
  if (originalDiscountScaled2 === 0n) {
    const unitPriceScaled2 = toScaledInt(saleItem.unitPrice.toString(), 2);
    return multiplyQtyByMoney(returnQtyScaled3, unitPriceScaled2);
  }
  const lineTotalScaled2 = toScaledInt(saleItem.lineTotal.toString(), 2);
  const originalQtyScaled3 = toScaledInt(saleItem.quantity.toString(), 3);
  const numerator = lineTotalScaled2 * returnQtyScaled3;
  // Half-up rounding
  return (numerator + originalQtyScaled3 / 2n) / originalQtyScaled3;
}

function serializeBillForReturn(sale) {
  const returnedByItem = new Map();
  for (const ret of sale.returns) {
    for (const ri of ret.items) {
      const prev = returnedByItem.get(ri.saleItemId) || 0n;
      returnedByItem.set(ri.saleItemId, prev + toScaledInt(ri.quantity.toString(), 3));
    }
  }

  return {
    id: sale.id,
    saleNumber: sale.saleNumber,
    status: sale.status,
    paymentMethod: sale.paymentMethod,
    subtotalAmount: formatMoney(sale.subtotalAmount),
    taxAmount: formatMoney(sale.taxAmount),
    discountAmount: formatMoney(sale.discountAmount),
    totalAmount: formatMoney(sale.totalAmount),
    completedAt: sale.completedAt,
    customer: sale.customer,
    cashier: sale.cashier,
    items: sale.items.map((item) => {
      const origScaled3 = toScaledInt(item.quantity.toString(), 3);
      const retScaled3 = returnedByItem.get(item.id) || 0n;
      const returnableScaled3 = origScaled3 - retScaled3;
      return {
        id: item.id,
        productId: item.productId,
        product: item.product,
        originalQty: formatQty(item.quantity),
        returnedQty: fromScaledInt(retScaled3, 3),
        returnableQty: fromScaledInt(returnableScaled3 < 0n ? 0n : returnableScaled3, 3),
        unitPrice: formatMoney(item.unitPrice),
        discountAmount: formatMoney(item.discountAmount),
        lineTotal: formatMoney(item.lineTotal),
      };
    }),
    previousReturns: sale.returns.map((ret) => ({
      id: ret.id,
      returnNumber: ret.returnNumber,
      returnDate: ret.returnDate,
      refundMethod: ret.refundMethod,
      totalRefundAmount: formatMoney(ret.totalRefundAmount),
      reason: ret.reason,
      processedBy: ret.processedBy,
      items: ret.items.map((ri) => ({
        id: ri.id,
        saleItemId: ri.saleItemId,
        productName: ri.product.name,
        quantity: formatQty(ri.quantity),
        condition: ri.condition,
        refundAmount: formatMoney(ri.refundAmount),
        reason: ri.reason,
      })),
    })),
  };
}

router.get(
  '/lookup/:saleNumber',
  asyncHandler(async (req, res) => {
    const billNumber = String(req.params.saleNumber ?? '').trim();
    if (!billNumber) throw badRequest('Bill number is required');

    const sale = await prisma.sale.findFirst({
      where: { saleNumber: { equals: billNumber, mode: 'insensitive' } },
      include: {
        customer: { select: { id: true, fullName: true, phone: true } },
        cashier: { select: { id: true, fullName: true, role: true } },
        items: {
          include: {
            product: {
              select: { id: true, sku: true, name: true, unitOfMeasure: true, allowFractionalQty: true },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
        returns: {
          include: {
            processedBy: { select: { id: true, fullName: true } },
            items: {
              include: {
                product: { select: { id: true, name: true } },
              },
              orderBy: { createdAt: 'asc' },
            },
          },
          orderBy: { returnDate: 'desc' },
        },
      },
    });

    if (!sale) {
      throw notFound(`No sale found with bill number "${billNumber}"`);
    }

    res.json({ sale: serializeBillForReturn(sale) });
  })
);

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { saleId, q, from, to } = req.validatedQuery;
    const where = {};
    if (saleId) where.saleId = saleId;
    if (q) {
      where.OR = [
        { returnNumber: { contains: q, mode: 'insensitive' } },
        { sale: { saleNumber: { contains: q, mode: 'insensitive' } } },
        { sale: { customer: { fullName: { contains: q, mode: 'insensitive' } } } },
      ];
    }
    if (from || to) {
      where.returnDate = {
        ...(from ? { gte: new Date(from) } : {}),
        ...(to ? { lte: new Date(to) } : {}),
      };
    }

    const returns = await prisma.salesReturn.findMany({
      where,
      include: salesReturnInclude,
      orderBy: { returnDate: 'desc' },
    });

    res.json({ returns: returns.map(serializeReturn) });
  })
);

router.get(
  '/:id',
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const ret = await prisma.salesReturn.findUnique({
      where: { id: req.params.id },
      include: salesReturnInclude,
    });
    if (!ret) throw notFound('Sales return not found');
    res.json({ salesReturn: serializeReturn(ret) });
  })
);

router.post(
  '/',
  validate({ body: createReturnSchema }),
  asyncHandler(async (req, res) => {
    const created = await prisma.$transaction(async (tx) => {
      // Lock the sale row first to serialize concurrent returns against the same bill.
      const [lockedSale] = await tx.$queryRaw(
        Prisma.sql`SELECT id::text, status::text, sale_number AS "saleNumber" FROM sales WHERE id = ${req.body.saleId}::uuid FOR UPDATE`
      );
      if (!lockedSale) throw notFound('Original sale not found');
      if (lockedSale.status !== SaleStatus.COMPLETED) {
        throw conflict(`Cannot process returns for a ${lockedSale.status} sale`);
      }

      const saleItems = await tx.saleItem.findMany({
        where: { saleId: req.body.saleId },
      });
      const saleItemMap = new Map(saleItems.map((si) => [si.id, si]));

      // Existing returned quantities across previous return transactions.
      const previousReturnItems = await tx.salesReturnItem.findMany({
        where: { salesReturn: { saleId: req.body.saleId } },
        select: { saleItemId: true, quantity: true },
      });
      const alreadyReturnedMap = new Map();
      for (const prev of previousReturnItems) {
        const curr = alreadyReturnedMap.get(prev.saleItemId) || 0n;
        alreadyReturnedMap.set(prev.saleItemId, curr + toScaledInt(prev.quantity.toString(), 3));
      }

      const productIds = [];
      for (const inputItem of req.body.items) {
        const saleItem = saleItemMap.get(inputItem.saleItemId);
        if (!saleItem) {
          throw badRequest(`Sale item ${inputItem.saleItemId} does not belong to bill ${lockedSale.saleNumber}`);
        }
        productIds.push(saleItem.productId);
      }

      // Lock products in deterministic sorted UUID order to prevent deadlocks.
      const lockedProducts = await lockProductsOrdered(tx, productIds);

      // Aggregate requested quantity per saleItemId so split GOOD/DAMAGED lines on the same item are validated together.
      const requestedTotalsBySaleItem = new Map();
      const preparedItems = [];
      let totalRefundCents = 0n;

      for (const inputItem of req.body.items) {
        const saleItem = saleItemMap.get(inputItem.saleItemId);
        const product = lockedProducts.get(saleItem.productId);
        const qtyScaled3 = validateProductQty(product, inputItem.quantity);

        const prevRequested = requestedTotalsBySaleItem.get(saleItem.id) || 0n;
        const newTotalRequested = prevRequested + qtyScaled3;
        requestedTotalsBySaleItem.set(saleItem.id, newTotalRequested);

        const originalQtyScaled3 = toScaledInt(saleItem.quantity.toString(), 3);
        const alreadyReturnedScaled3 = alreadyReturnedMap.get(saleItem.id) || 0n;
        const returnableScaled3 = originalQtyScaled3 - alreadyReturnedScaled3;

        if (newTotalRequested > returnableScaled3) {
          throw conflict(
            `Cannot return ${fromScaledInt(newTotalRequested, 3)} of "${product.name}". Only ${fromScaledInt(
              returnableScaled3 < 0n ? 0n : returnableScaled3,
              3
            )} remaining returnable (purchased: ${fromScaledInt(originalQtyScaled3, 3)}, already returned: ${fromScaledInt(
              alreadyReturnedScaled3,
              3
            )}).`
          );
        }

        const refundCents = calculateItemRefundCents(saleItem, qtyScaled3);
        totalRefundCents += refundCents;

        preparedItems.push({
          saleItem,
          product,
          qtyScaled3,
          quantity: fromScaledInt(qtyScaled3, 3),
          unitPrice: formatMoney(saleItem.unitPrice),
          refundAmount: fromScaledInt(refundCents, 2),
          condition: inputItem.condition,
          reason: inputItem.reason ?? null,
        });
      }

      const salesReturn = await tx.salesReturn.create({
        data: {
          returnNumber: generateDocumentNumber('SR'),
          saleId: req.body.saleId,
          totalRefundAmount: fromScaledInt(totalRefundCents, 2),
          refundMethod: req.body.refundMethod,
          reason: req.body.reason ?? null,
          processedById: req.user.id,
          items: {
            create: preparedItems.map((p) => ({
              saleItemId: p.saleItem.id,
              productId: p.product.id,
              quantity: p.quantity,
              unitPrice: p.unitPrice,
              refundAmount: p.refundAmount,
              condition: p.condition,
              reason: p.reason,
            })),
          },
        },
      });

      // Maintain live stock tracking for products touched by multiple lines in the same return.
      const liveProductState = new Map(
        [...lockedProducts.entries()].map(([id, row]) => [id, { ...row }])
      );

      for (const item of preparedItems) {
        const prod = liveProductState.get(item.product.id);
        const stockBeforeScaled3 = toScaledInt(prod.currentStock, 3);

        if (item.condition === ReturnCondition.GOOD) {
          // Good-condition return: restore stock, WAC, and original batch remaining quantities.
          const newStockStr = fromScaledInt(stockBeforeScaled3 + item.qtyScaled3, 3);
          const newCost = incomingCost(prod, item.quantity, item.saleItem.unitCostSnapshot);

          await tx.product.update({
            where: { id: prod.id },
            data: {
              currentStock: newStockStr,
              costPrice: newCost,
              updatedById: req.user.id,
            },
          });

          prod.currentStock = newStockStr;
          prod.costPrice = newCost;

          const restored = await restoreAllocationsForSaleItem(tx, item.saleItem.id, item.qtyScaled3);
          prod.currentStock = (await removeRestoredExpiredStock(tx, restored, {
            adjustedById: req.user.id,
            salesReturnId: salesReturn.id,
          })) ?? newStockStr;
        } else {
          // Damaged return: stock was already deducted during the original sale.
          // Do NOT increase currentStock or deduct a second time; log a DAMAGED StockAdjustment referencing the return.
          const currentStockStr = fromScaledInt(stockBeforeScaled3, 3);
          const detail = item.reason ? `: ${item.reason}` : '';
          await tx.stockAdjustment.create({
            data: {
              productId: prod.id,
              salesReturnId: salesReturn.id,
              reason: AdjustmentReason.DAMAGED,
              quantityDelta: '0.000',
              unitCost: null,
              stockBefore: currentStockStr,
              stockAfter: currentStockStr,
              notes: `Damaged return of ${item.quantity} unit(s) from bill ${lockedSale.saleNumber} (${salesReturn.returnNumber})${detail}`.slice(
                0,
                500
              ),
              adjustedById: req.user.id,
            },
          });
        }
      }

      return tx.salesReturn.findUnique({
        where: { id: salesReturn.id },
        include: salesReturnInclude,
      });
    });

    res.status(201).json({ salesReturn: serializeReturn(created) });
  })
);

export const salesReturnsRouter = router;
