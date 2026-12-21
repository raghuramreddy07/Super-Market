import { PaymentMethod, Prisma, PurchaseStatus, UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { formatDateOnly, parseDateOnly, todayDateString } from '../../lib/date.js';
import { formatMoney, fromScaledInt, toScaledInt } from '../../lib/decimal.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { computePurchasePaymentSummary, PAYMENT_STATUS } from '../../lib/payments.js';
import { prisma } from '../../lib/prisma.js';
import { dateOnlySchema, decimalSchema, optionalString, uuidSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER));

const outstandingQuerySchema = z.object({
  status: z.enum(['UNPAID', 'PARTIALLY_PAID', 'FULLY_PAID']).optional(),
  supplierId: uuidSchema.optional(),
  q: z.string().trim().optional(),
  includeCancelled: z.enum(['true', 'false']).optional(),
});

const purchaseIdParamSchema = z.object({
  purchaseId: uuidSchema,
});

const createPaymentSchema = z.object({
  purchaseId: uuidSchema,
  amount: decimalSchema({ min: 0, allowZero: false, maxDecimals: 2, label: 'amount' }),
  paymentDate: dateOnlySchema('paymentDate').optional(),
  paymentMethod: z.nativeEnum(PaymentMethod),
  referenceNumber: optionalString(100),
  notes: optionalString(1000),
});

function serializePayment(payment) {
  return {
    id: payment.id,
    supplierId: payment.supplierId,
    purchaseId: payment.purchaseId,
    amount: formatMoney(payment.amount),
    paymentDate: formatDateOnly(payment.paymentDate),
    paymentMethod: payment.paymentMethod,
    referenceNumber: payment.referenceNumber,
    notes: payment.notes,
    recordedBy: payment.recordedBy || null,
    createdAt: payment.createdAt,
  };
}

function serializePurchaseWithPayments(purchase) {
  const summary = computePurchasePaymentSummary(purchase.totalAmount, purchase.payments);
  return {
    id: purchase.id,
    purchaseNumber: purchase.purchaseNumber,
    supplierId: purchase.supplierId,
    supplier: purchase.supplier,
    purchaseDate: formatDateOnly(purchase.purchaseDate),
    status: purchase.status,
    totalAmount: summary.totalAmount,
    paidAmount: summary.paidAmount,
    balanceAmount: summary.balanceAmount,
    paymentStatus: summary.paymentStatus,
    paymentStatusLabel: summary.paymentStatusLabel,
    paymentCount: summary.paymentCount,
    createdAt: purchase.createdAt,
    receivedAt: purchase.receivedAt,
    payments: purchase.payments.map(serializePayment),
    _cents: {
      totalCents: summary.totalCents,
      paidCents: summary.paidCents,
      balanceCents: summary.balanceCents,
    },
  };
}

router.get(
  '/outstanding',
  validate({ query: outstandingQuerySchema }),
  asyncHandler(async (req, res) => {
    const { status, supplierId, q, includeCancelled } = req.validatedQuery;

    const where = {};
    if (includeCancelled !== 'true') {
      where.status = { not: PurchaseStatus.CANCELLED };
    }
    if (supplierId) {
      where.supplierId = supplierId;
    }
    if (q) {
      where.OR = [
        { purchaseNumber: { contains: q, mode: 'insensitive' } },
        { supplier: { name: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const rows = await prisma.purchase.findMany({
      where,
      include: {
        supplier: { select: { id: true, name: true, phone: true } },
        payments: {
          include: {
            recordedBy: { select: { id: true, fullName: true } },
          },
          orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        },
      },
      orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
    });

    const enriched = rows.map(serializePurchaseWithPayments);

    let totalPurchaseCents = 0n;
    let totalPaidCents = 0n;
    let totalOutstandingCents = 0n;
    let pendingPurchaseOrdersCount = 0;

    for (const p of enriched) {
      if (p.status === PurchaseStatus.CANCELLED) continue;
      totalPurchaseCents += p._cents.totalCents;
      totalPaidCents += p._cents.paidCents;
      if (p._cents.balanceCents > 0n) {
        totalOutstandingCents += p._cents.balanceCents;
        pendingPurchaseOrdersCount += 1;
      }
    }

    const filtered = (status ? enriched.filter((p) => p.paymentStatus === status) : enriched).map(
      ({ _cents, ...rest }) => rest
    );

    res.json({
      summary: {
        totalPurchaseAmount: fromScaledInt(totalPurchaseCents, 2),
        totalPaidAmount: fromScaledInt(totalPaidCents, 2),
        totalOutstandingAmount: fromScaledInt(totalOutstandingCents, 2),
        pendingPurchaseOrdersCount,
      },
      purchases: filtered,
    });
  })
);

router.get(
  '/purchase/:purchaseId',
  validate({ params: purchaseIdParamSchema }),
  asyncHandler(async (req, res) => {
    const purchase = await prisma.purchase.findUnique({
      where: { id: req.params.purchaseId },
      include: {
        supplier: { select: { id: true, name: true, phone: true } },
        payments: {
          include: {
            recordedBy: { select: { id: true, fullName: true } },
          },
          orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        },
      },
    });

    if (!purchase) throw notFound('Purchase order not found');

    const { _cents, ...rest } = serializePurchaseWithPayments(purchase);
    res.json({ purchase: rest });
  })
);

router.post(
  '/',
  validate({ body: createPaymentSchema }),
  asyncHandler(async (req, res) => {
    const result = await prisma.$transaction(async (tx) => {
      // Lock the purchase row to serialize concurrent payments and prevent overpayment.
      const [locked] = await tx.$queryRaw(
        Prisma.sql`
          SELECT
            id::text AS id,
            supplier_id::text AS "supplierId",
            purchase_number AS "purchaseNumber",
            status::text AS status,
            total_amount::text AS "totalAmount"
          FROM purchases
          WHERE id = ${req.body.purchaseId}::uuid
          FOR UPDATE
        `
      );

      if (!locked) throw notFound('Purchase order not found');
      if (locked.status === PurchaseStatus.CANCELLED) {
        throw conflict('Cannot record payment for a cancelled purchase order');
      }

      const amountCents = toScaledInt(req.body.amount, 2);
      if (amountCents <= 0n) {
        throw badRequest('Payment amount must be greater than zero');
      }

      const existingPayments = await tx.supplierPayment.findMany({
        where: { purchaseId: locked.id },
        select: { amount: true },
      });
      const current = computePurchasePaymentSummary(locked.totalAmount, existingPayments);

      if (current.balanceCents <= 0n) {
        throw conflict(`Purchase ${locked.purchaseNumber} is already fully paid`);
      }

      if (amountCents > current.balanceCents) {
        throw conflict(
          `Payment amount (${fromScaledInt(amountCents, 2)}) exceeds remaining balance (${current.balanceAmount})`
        );
      }

      const paymentDate = req.body.paymentDate
        ? parseDateOnly(req.body.paymentDate, 'paymentDate')
        : parseDateOnly(todayDateString(), 'paymentDate');

      const payment = await tx.supplierPayment.create({
        data: {
          supplierId: locked.supplierId,
          purchaseId: locked.id,
          amount: fromScaledInt(amountCents, 2),
          paymentDate,
          paymentMethod: req.body.paymentMethod,
          referenceNumber: req.body.referenceNumber ?? null,
          notes: req.body.notes ?? null,
          recordedById: req.user.id,
        },
        include: {
          recordedBy: { select: { id: true, fullName: true } },
        },
      });

      const refreshedPurchase = await tx.purchase.findUnique({
        where: { id: locked.id },
        include: {
          supplier: { select: { id: true, name: true, phone: true } },
          payments: {
            include: { recordedBy: { select: { id: true, fullName: true } } },
            orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
          },
        },
      });

      const { _cents, ...serializedPurchase } = serializePurchaseWithPayments(refreshedPurchase);

      return {
        payment: serializePayment(payment),
        purchase: serializedPurchase,
      };
    });

    res.status(201).json(result);
  })
);

export const supplierPaymentsRouter = router;
export { PAYMENT_STATUS };
