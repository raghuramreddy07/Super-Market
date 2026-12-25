import { removeRestoredExpiredStock } from '../../lib/expiryStock.js';
import { createHash } from 'node:crypto';
import { allocateStockFefo, restoreAllocationsForSaleItem } from '../../lib/batches.js';
import { costCents, incomingCost } from '../../lib/cost.js';
import { customerPhone } from '../../lib/phone.js';
import { PaymentMethod, Prisma, SaleStatus, UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { formatMoney, formatQty, fromScaledInt, multiplyQtyByMoney, toScaledInt } from '../../lib/decimal.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { generateDocumentNumber, lockProductsOrdered, validateProductQty } from '../../lib/inventory.js';
import { prisma } from '../../lib/prisma.js';
import { decimalSchema, optionalString, uuidParamSchema, uuidSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER, UserRole.STAFF));

const saleItemInputSchema = z.object({
  productId: uuidSchema,
  quantity: decimalSchema({ min: 0, allowZero: false, maxDecimals: 3, label: 'quantity' }),
  discountAmount: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'discountAmount' }).default('0.00'),
});

const createSaleSchema = z.object({
  checkoutId: uuidSchema,
  customerName: z.string().trim().min(1).max(150),
  customerPhone,
  paymentMethod: z.nativeEnum(PaymentMethod),
  taxAmount: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'taxAmount' }).default('0.00'),
  discountAmount: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'discountAmount' }).default('0.00'),
  notes: optionalString(1000),
  items: z.array(saleItemInputSchema).min(1, 'Sale must include at least one item'),
});

const voidSaleSchema = z.object({
  reason: z.string().trim().min(3, 'Void reason must be at least 3 characters').max(500),
});

const listQuerySchema = z.object({
  status: z.nativeEnum(SaleStatus).optional(),
  customerId: uuidSchema.optional(),
  cashierId: uuidSchema.optional(),
  q: z.string().trim().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

const saleInclude = {
  customer: { select: { id: true, fullName: true, phone: true } },
  cashier: { select: { id: true, fullName: true, role: true } },
  voidedBy: { select: { id: true, fullName: true, role: true } },
  _count: { select: { returns: true } },
  items: {
    include: {
      product: { select: { id: true, sku: true, name: true, unitOfMeasure: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
};

function serializeSale(sale, role) {
  return {
    id: sale.id,
    saleNumber: sale.saleNumber,
    customerId: sale.customerId,
    customer: sale.customer,
    status: sale.status,
    hasReturns: Boolean(sale._count?.returns > 0),
    paymentMethod: sale.paymentMethod,
    subtotalAmount: formatMoney(sale.subtotalAmount),
    taxAmount: formatMoney(sale.taxAmount),
    discountAmount: formatMoney(sale.discountAmount),
    totalAmount: formatMoney(sale.totalAmount),
    notes: sale.notes,
    cashier: sale.cashier,
    completedAt: sale.completedAt,
    voidedBy: sale.voidedBy,
    voidedAt: sale.voidedAt,
    voidReason: sale.voidReason,
    createdAt: sale.createdAt,
    items: sale.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      product: item.product,
      quantity: formatQty(item.quantity),
      unitPrice: formatMoney(item.unitPrice),
      ...(role === UserRole.MANAGER
        ? { unitCostSnapshot: item.unitCostSnapshot.toFixed(2),
            unitCost: item.unitCostSnapshot.toFixed(12),
            costOfGoodsSold: fromScaledInt(costCents(item.quantity, item.unitCostSnapshot), 2) }
        : {}),
      discountAmount: formatMoney(item.discountAmount),
      lineTotal: formatMoney(item.lineTotal),
    })),
  };
}

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { status, customerId, cashierId, q, from, to } = req.validatedQuery;
    const where = {};
    if (status) where.status = status;
    if (customerId) where.customerId = customerId;
    if (cashierId) where.cashierId = cashierId;
    if (q) {
      where.OR = [
        { saleNumber: { contains: q, mode: 'insensitive' } },
        { customer: { fullName: { contains: q, mode: 'insensitive' } } },
      ];
    }
    if (from || to) {
      where.completedAt = {
        ...(from ? { gte: new Date(from) } : {}),
        ...(to ? { lte: new Date(to) } : {}),
      };
    }

    const sales = await prisma.sale.findMany({
      where,
      include: saleInclude,
      orderBy: { createdAt: 'desc' },
    });
    res.json({ sales: sales.map((s) => serializeSale(s, req.user.role)) });
  })
);

router.get(
  '/:id',
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const sale = await prisma.sale.findUnique({
      where: { id: req.params.id },
      include: saleInclude,
    });
    if (!sale) throw notFound('Sale not found');
    res.json({ sale: serializeSale(sale, req.user.role) });
  })
);

router.post(
  '/',
  validate({ body: createSaleSchema }),
  asyncHandler(async (req, res) => {
    const headerDiscountScaled2 = toScaledInt(req.body.discountAmount, 2);
    const hasLineDiscount = req.body.items.some((i) => toScaledInt(i.discountAmount, 2) > 0n);

    if (req.user.role === UserRole.STAFF && (headerDiscountScaled2 > 0n || hasLineDiscount)) {
      throw forbidden('Only managers can apply sale discounts');
    }

    const seen = new Set();
    for (const item of req.body.items) {
      if (seen.has(item.productId)) {
        throw badRequest('Duplicate product in sale items; combine quantities onto one line');
      }
      seen.add(item.productId);
    }

    const sale = await prisma.$transaction(async (tx) => {
      const { checkoutId } = req.body;
      const checkoutHash = createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
      // Serialize retries before touching customers or inventory.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${checkoutId}::text, 0))`;
      const prior = await tx.sale.findUnique({ where: { checkoutId }, include: saleInclude });
      if (prior) {
        if (prior.cashierId !== req.user.id || prior.checkoutHash !== checkoutHash ||
            prior.status !== SaleStatus.COMPLETED) {
          throw conflict('Checkout ID already used for a different or voided sale');
        }
        return prior;
      }
      const { customerName, customerPhone: phone } = req.body;
      // A concurrent insert waits on the unique index. The next statement
      // sees the winning row under PostgreSQL READ COMMITTED.
      await tx.customer.createMany({
        data: [{ fullName: customerName, phone }],
        skipDuplicates: true,
      });
      const [customer] = await tx.$queryRaw`
        SELECT id, is_active FROM customers WHERE phone = ${phone} FOR SHARE
      `;
      if (!customer?.is_active) {
        throw badRequest('Customer unavailable or inactive. Check the number or reactivate the customer.');
      }

      const lockedProducts = await lockProductsOrdered(
        tx,
        req.body.items.map((i) => i.productId)
      );

      const insufficient = [];
      const preparedItems = [];
      const stockUpdates = [];
      let subtotalScaled2 = 0n;

      for (const item of req.body.items) {
        const product = lockedProducts.get(item.productId);
        if (!product.isActive) {
          throw badRequest(`Product "${product.name}" is inactive and cannot be sold`);
        }

        const qtyScaled3 = validateProductQty(product, item.quantity);
        const currentStockScaled3 = toScaledInt(product.currentStock, 3);

        if (currentStockScaled3 < qtyScaled3) {
          insufficient.push({
            productId: product.id,
            name: product.name,
            available: fromScaledInt(currentStockScaled3, 3),
            requested: fromScaledInt(qtyScaled3, 3),
          });
          continue;
        }

        const unitPriceScaled2 = toScaledInt(product.sellingPrice, 2);
        const grossLineScaled2 = multiplyQtyByMoney(qtyScaled3, unitPriceScaled2);
        const lineDiscountScaled2 = toScaledInt(item.discountAmount, 2);
        const lineTotalScaled2 = grossLineScaled2 - lineDiscountScaled2;

        if (lineTotalScaled2 < 0n) {
          throw badRequest(`Line discount exceeds line subtotal for "${product.name}"`);
        }

        subtotalScaled2 += lineTotalScaled2;
        preparedItems.push({
          productId: product.id,
          quantity: fromScaledInt(qtyScaled3, 3),
          unitPrice: fromScaledInt(unitPriceScaled2, 2),
          unitCostSnapshot: product.costPrice,
          discountAmount: fromScaledInt(lineDiscountScaled2, 2),
          lineTotal: fromScaledInt(lineTotalScaled2, 2),
        });

        stockUpdates.push({
          productId: product.id,
          newStock: fromScaledInt(currentStockScaled3 - qtyScaled3, 3),
        });
      }

      if (insufficient.length > 0) {
        throw conflict('Insufficient stock for one or more items', { insufficient });
      }

      const taxScaled2 = toScaledInt(req.body.taxAmount, 2);
      const totalScaled2 = subtotalScaled2 + taxScaled2 - headerDiscountScaled2;
      if (totalScaled2 < 0n) {
        throw badRequest('Sale discount cannot exceed subtotal + tax');
      }

      for (const upd of stockUpdates) {
        await tx.product.update({
          where: { id: upd.productId },
          data: {
            currentStock: upd.newStock,
            updatedById: req.user.id,
          },
        });
      }

      const createdSale = await tx.sale.create({
        data: {
          checkoutId,
          checkoutHash,
          saleNumber: generateDocumentNumber('SL'),
          customerId: customer.id,
          status: SaleStatus.COMPLETED,
          paymentMethod: req.body.paymentMethod,
          subtotalAmount: fromScaledInt(subtotalScaled2, 2),
          taxAmount: fromScaledInt(taxScaled2, 2),
          discountAmount: fromScaledInt(headerDiscountScaled2, 2),
          totalAmount: fromScaledInt(totalScaled2, 2),
          notes: req.body.notes ?? null,
          cashierId: req.user.id,
          completedAt: new Date(),
          items: { create: preparedItems },
        },
        include: saleInclude,
      });

      // Allocate sold quantities from received purchase batches in FEFO order.
      for (const createdItem of createdSale.items) {
        const qtyScaled3 = toScaledInt(createdItem.quantity.toString(), 3);
        const allocations = await allocateStockFefo(tx, createdItem.productId, qtyScaled3);
        if (allocations.length > 0) {
          await tx.saleItemBatchAllocation.createMany({
            data: allocations.map((alloc) => ({
              saleItemId: createdItem.id,
              purchaseItemId: alloc.purchaseItemId,
              quantity: alloc.quantity,
            })),
          });
        }
      }

      return createdSale;
    }, { timeout: 15_000 }); // Include time waiting for inventory locks and FEFO writes.

    res.status(201).json({ sale: serializeSale(sale, req.user.role) });
  })
);

router.post(
  '/:id/void',
  requireRole(UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: voidSaleSchema }),
  asyncHandler(async (req, res) => {
    const sale = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw(
        Prisma.sql`SELECT id::text, status::text FROM sales WHERE id = ${req.params.id}::uuid FOR UPDATE`
      );
      if (!locked) throw notFound('Sale not found');
      if (locked.status !== SaleStatus.COMPLETED) {
        throw conflict(`Only COMPLETED sales can be voided (current status: ${locked.status})`);
      }

      const existingReturnsCount = await tx.salesReturn.count({
        where: { saleId: req.params.id },
      });
      if (existingReturnsCount > 0) {
        throw conflict('Cannot void a sale that already has recorded returns');
      }

      const items = await tx.saleItem.findMany({
        where: { saleId: req.params.id },
      });

      const lockedProducts = await lockProductsOrdered(
        tx,
        items.map((i) => i.productId)
      );

      for (const item of items) {
        const product = lockedProducts.get(item.productId);
        const currentStockScaled3 = toScaledInt(product.currentStock, 3);
        const restoredQtyScaled3 = toScaledInt(item.quantity.toString(), 3);
        const restored = await restoreAllocationsForSaleItem(tx, item.id, null);
        await tx.product.update({
          where: { id: item.productId },
          data: {
            costPrice: incomingCost(product, item.quantity, item.unitCostSnapshot),
            currentStock: fromScaledInt(currentStockScaled3 + restoredQtyScaled3, 3),
            updatedById: req.user.id,
          },
        });
        await removeRestoredExpiredStock(tx, restored, { adjustedById: req.user.id });
      }

      return tx.sale.update({
        where: { id: req.params.id },
        data: {
          status: SaleStatus.VOIDED,
          voidedById: req.user.id,
          voidedAt: new Date(),
          voidReason: req.body.reason,
        },
        include: saleInclude,
      });
    });

    res.json({ sale: serializeSale(sale, req.user.role) });
  })
);

export const salesRouter = router;
