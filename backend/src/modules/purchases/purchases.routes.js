import { incomingCost } from '../../lib/cost.js';
import { formatDateOnly, parseDateOnly, todayDateString } from '../../lib/date.js';
import { computePurchasePaymentSummary } from '../../lib/payments.js';
import { Prisma, PurchaseStatus, UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { formatMoney, formatQty, fromScaledInt, multiplyQtyByMoney, toScaledInt } from '../../lib/decimal.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { generateDocumentNumber, lockProductsOrdered, validateProductQty } from '../../lib/inventory.js';
import { prisma } from '../../lib/prisma.js';
import { decimalSchema, optionalDateOnlySchema, optionalString, uuidParamSchema, uuidSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER, UserRole.STAFF));

const purchaseItemInputSchema = z.object({
  productId: uuidSchema,
  quantity: decimalSchema({ min: 0, allowZero: false, maxDecimals: 3, label: 'quantity' }),
  unitCost: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'unitCost' }),
  expiryDate: optionalDateOnlySchema('expiryDate'),
});

const createPurchaseSchema = z.object({
  supplierId: uuidSchema,
  purchaseDate: optionalDateOnlySchema('purchaseDate'),
  taxAmount: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'taxAmount' }).default('0.00'),
  discountAmount: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'discountAmount' }).default('0.00'),
  notes: optionalString(1000),
  items: z.array(purchaseItemInputSchema).min(1, 'Purchase must include at least one item'),
});

const updatePurchaseSchema = z.object({
  supplierId: uuidSchema.optional(),
  purchaseDate: optionalDateOnlySchema('purchaseDate'),
  taxAmount: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'taxAmount' }).optional(),
  discountAmount: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'discountAmount' }).optional(),
  notes: optionalString(1000),
  items: z.array(purchaseItemInputSchema).min(1).optional(),
});

const listQuerySchema = z.object({
  status: z.nativeEnum(PurchaseStatus).optional(),
  supplierId: uuidSchema.optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
});

const purchaseInclude = {
  supplier: { select: { id: true, name: true } },
  createdBy: { select: { id: true, fullName: true, role: true } },
  receivedBy: { select: { id: true, fullName: true, role: true } },
  cancelledBy: { select: { id: true, fullName: true, role: true } },
  payments: { select: { amount: true } },
  items: {
    include: {
      product: { select: { id: true, sku: true, name: true, unitOfMeasure: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
};

function serializePurchase(purchase, role) {
  const base = {
    id: purchase.id,
    purchaseNumber: purchase.purchaseNumber,
    supplierId: purchase.supplierId,
    supplier: purchase.supplier,
    purchaseDate: formatDateOnly(purchase.purchaseDate),
    status: purchase.status,
    subtotalAmount: formatMoney(purchase.subtotalAmount),
    taxAmount: formatMoney(purchase.taxAmount),
    discountAmount: formatMoney(purchase.discountAmount),
    totalAmount: formatMoney(purchase.totalAmount),
    notes: purchase.notes,
    createdBy: purchase.createdBy,
    receivedBy: purchase.receivedBy,
    receivedAt: purchase.receivedAt,
    cancelledBy: purchase.cancelledBy,
    cancelledAt: purchase.cancelledAt,
    createdAt: purchase.createdAt,
    updatedAt: purchase.updatedAt,
    items: purchase.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      product: item.product,
      quantity: formatQty(item.quantity),
      remainingQty: item.remainingQty !== null && item.remainingQty !== undefined ? formatQty(item.remainingQty) : null,
      unitCost: formatMoney(item.unitCost),
      lineTotal: formatMoney(item.lineTotal),
      expiryDate: formatDateOnly(item.expiryDate),
    })),
  };

  if (role === UserRole.MANAGER && Array.isArray(purchase.payments)) {
    const paySummary = computePurchasePaymentSummary(purchase.totalAmount, purchase.payments);
    base.paidAmount = paySummary.paidAmount;
    base.balanceAmount = paySummary.balanceAmount;
    base.paymentStatus = paySummary.paymentStatus;
    base.paymentStatusLabel = paySummary.paymentStatusLabel;
    base.paymentCount = paySummary.paymentCount;
  }

  return base;
}

async function preparePurchaseItems(tx, itemsInput) {
  const seen = new Set();
  for (const item of itemsInput) {
    if (seen.has(item.productId)) {
      throw badRequest('Duplicate product in purchase items; combine quantities onto one line');
    }
    seen.add(item.productId);
  }

  const products = await tx.product.findMany({
    where: { id: { in: itemsInput.map((i) => i.productId) } },
    select: { id: true, name: true, isActive: true, allowFractionalQty: true },
  });
  const productMap = new Map(products.map((p) => [p.id, p]));

  let subtotalScaled2 = 0n;
  const preparedItems = itemsInput.map((item) => {
    const product = productMap.get(item.productId);
    if (!product) throw badRequest(`Product not found: ${item.productId}`);
    if (!product.isActive) throw badRequest(`Product "${product.name}" is inactive`);

    const qtyScaled3 = validateProductQty(product, item.quantity);
    const unitCostScaled2 = toScaledInt(item.unitCost, 2);
    const lineTotalScaled2 = multiplyQtyByMoney(qtyScaled3, unitCostScaled2);
    subtotalScaled2 += lineTotalScaled2;

    return {
      productId: item.productId,
      quantity: fromScaledInt(qtyScaled3, 3),
      unitCost: fromScaledInt(unitCostScaled2, 2),
      lineTotal: fromScaledInt(lineTotalScaled2, 2),
      expiryDate: item.expiryDate ? parseDateOnly(item.expiryDate, 'expiryDate') : null,
    };
  });

  return { preparedItems, subtotalScaled2 };
}

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { status, supplierId, from, to } = req.validatedQuery;
    const where = {};
    if (status) where.status = status;
    if (supplierId) where.supplierId = supplierId;
    if (from || to) {
      where.purchaseDate = {
        ...(from ? { gte: parseDateOnly(from.slice(0, 10), 'from') } : {}),
        ...(to ? { lte: parseDateOnly(to.slice(0, 10), 'to') } : {}),
      };
    }

    const purchases = await prisma.purchase.findMany({
      where,
      include: purchaseInclude,
      orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
    });
    res.json({ purchases: purchases.map((p) => serializePurchase(p, req.user.role)) });
  })
);

router.get(
  '/:id',
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const purchase = await prisma.purchase.findUnique({
      where: { id: req.params.id },
      include: purchaseInclude,
    });
    if (!purchase) throw notFound('Purchase not found');
    res.json({ purchase: serializePurchase(purchase, req.user.role) });
  })
);

router.post(
  '/',
  validate({ body: createPurchaseSchema }),
  asyncHandler(async (req, res) => {
    const purchase = await prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findUnique({ where: { id: req.body.supplierId } });
      if (!supplier || !supplier.isActive) {
        throw badRequest('Supplier does not exist or is inactive');
      }

      const { preparedItems, subtotalScaled2 } = await preparePurchaseItems(tx, req.body.items);
      const taxScaled2 = toScaledInt(req.body.taxAmount, 2);
      const discountScaled2 = toScaledInt(req.body.discountAmount, 2);
      const totalScaled2 = subtotalScaled2 + taxScaled2 - discountScaled2;
      if (totalScaled2 < 0n) {
        throw badRequest('Discount cannot exceed subtotal + tax');
      }

      const purchaseDate = req.body.purchaseDate
        ? parseDateOnly(req.body.purchaseDate, 'purchaseDate')
        : parseDateOnly(todayDateString(), 'purchaseDate');

      return tx.purchase.create({
        data: {
          purchaseNumber: generateDocumentNumber('PO'),
          supplierId: req.body.supplierId,
          purchaseDate,
          status: PurchaseStatus.DRAFT,
          subtotalAmount: fromScaledInt(subtotalScaled2, 2),
          taxAmount: fromScaledInt(taxScaled2, 2),
          discountAmount: fromScaledInt(discountScaled2, 2),
          totalAmount: fromScaledInt(totalScaled2, 2),
          notes: req.body.notes ?? null,
          createdById: req.user.id,
          items: { create: preparedItems },
        },
        include: purchaseInclude,
      });
    });

    res.status(201).json({ purchase: serializePurchase(purchase, req.user.role) });
  })
);

router.patch(
  '/:id',
  validate({ params: uuidParamSchema, body: updatePurchaseSchema }),
  asyncHandler(async (req, res) => {
    const purchase = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw(
        Prisma.sql`SELECT id::text, status::text FROM purchases WHERE id = ${req.params.id}::uuid FOR UPDATE`
      );
      if (!locked) throw notFound('Purchase not found');
      if (locked.status !== PurchaseStatus.DRAFT) {
        throw conflict(`Only DRAFT purchases can be edited (current status: ${locked.status})`);
      }

      const existing = await tx.purchase.findUnique({
        where: { id: req.params.id },
        include: { items: true },
      });

      if (req.body.supplierId) {
        const supplier = await tx.supplier.findUnique({ where: { id: req.body.supplierId } });
        if (!supplier || !supplier.isActive) {
          throw badRequest('Supplier does not exist or is inactive');
        }
      }

      let subtotalScaled2 = toScaledInt(existing.subtotalAmount.toString(), 2);
      let itemsWrite = undefined;
      if (req.body.items) {
        const prepared = await preparePurchaseItems(tx, req.body.items);
        subtotalScaled2 = prepared.subtotalScaled2;
        itemsWrite = {
          deleteMany: {},
          create: prepared.preparedItems,
        };
      }

      const taxScaled2 = toScaledInt(req.body.taxAmount ?? existing.taxAmount.toString(), 2);
      const discountScaled2 = toScaledInt(req.body.discountAmount ?? existing.discountAmount.toString(), 2);
      const totalScaled2 = subtotalScaled2 + taxScaled2 - discountScaled2;
      if (totalScaled2 < 0n) {
        throw badRequest('Discount cannot exceed subtotal + tax');
      }

      return tx.purchase.update({
        where: { id: req.params.id },
        data: {
          ...(req.body.supplierId ? { supplierId: req.body.supplierId } : {}),
          ...(req.body.purchaseDate ? { purchaseDate: parseDateOnly(req.body.purchaseDate, 'purchaseDate') } : {}),
          ...(req.body.notes !== undefined ? { notes: req.body.notes } : {}),
          subtotalAmount: fromScaledInt(subtotalScaled2, 2),
          taxAmount: fromScaledInt(taxScaled2, 2),
          discountAmount: fromScaledInt(discountScaled2, 2),
          totalAmount: fromScaledInt(totalScaled2, 2),
          ...(itemsWrite ? { items: itemsWrite } : {}),
        },
        include: purchaseInclude,
      });
    });

    res.json({ purchase: serializePurchase(purchase, req.user.role) });
  })
);

router.post(
  '/:id/receive',
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const purchase = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw(
        Prisma.sql`SELECT id::text, status::text FROM purchases WHERE id = ${req.params.id}::uuid FOR UPDATE`
      );
      if (!locked) throw notFound('Purchase not found');
      if (locked.status !== PurchaseStatus.DRAFT) {
        throw conflict(`Purchase cannot be received because status is ${locked.status}`);
      }

      const items = await tx.purchaseItem.findMany({
        where: { purchaseId: req.params.id },
      });
      if (items.length === 0) {
        throw badRequest('Cannot receive a purchase with no items');
      }

      const lockedProducts = await lockProductsOrdered(
        tx,
        items.map((i) => i.productId)
      );

      for (const item of items) {
        const product = lockedProducts.get(item.productId);
        const currentStockScaled3 = toScaledInt(product.currentStock, 3);
        const addedQtyScaled3 = toScaledInt(item.quantity.toString(), 3);
        const newStock = fromScaledInt(currentStockScaled3 + addedQtyScaled3, 3);

        await tx.product.update({
          where: { id: item.productId },
          data: {
            currentStock: newStock,
            costPrice: incomingCost(product, item.quantity, item.unitCost),
            updatedById: req.user.id,
          },
        });

        await tx.purchaseItem.update({
          where: { id: item.id },
          data: {
            remainingQty: item.quantity,
          },
        });
      }

      return tx.purchase.update({
        where: { id: req.params.id },
        data: {
          status: PurchaseStatus.RECEIVED,
          receivedById: req.user.id,
          receivedAt: new Date(),
        },
        include: purchaseInclude,
      });
    });

    res.json({ purchase: serializePurchase(purchase, req.user.role) });
  })
);

router.post(
  '/:id/cancel',
  requireRole(UserRole.MANAGER),
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const purchase = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw(
        Prisma.sql`SELECT id::text, status::text FROM purchases WHERE id = ${req.params.id}::uuid FOR UPDATE`
      );
      if (!locked) throw notFound('Purchase not found');
      if (locked.status !== PurchaseStatus.DRAFT) {
        throw conflict(`Only DRAFT purchases can be cancelled (current status: ${locked.status})`);
      }

      return tx.purchase.update({
        where: { id: req.params.id },
        data: {
          status: PurchaseStatus.CANCELLED,
          cancelledById: req.user.id,
          cancelledAt: new Date(),
        },
        include: purchaseInclude,
      });
    });

    res.json({ purchase: serializePurchase(purchase, req.user.role) });
  })
);

export const purchasesRouter = router;
