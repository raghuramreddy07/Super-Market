import { costCents } from '../../lib/cost.js';
import { SaleStatus, PurchaseStatus, UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { formatQty, fromScaledInt, multiplyQtyByMoney, toScaledInt } from '../../lib/decimal.js';
import { prisma } from '../../lib/prisma.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER, UserRole.STAFF));

const dateRangeSchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

router.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const products = await prisma.product.findMany({
      where: { isActive: true },
      include: { category: { select: { name: true } } },
      orderBy: { currentStock: 'asc' },
    });

    const lowStockProducts = products
      .filter((p) => toScaledInt(p.currentStock.toString(), 3) <= toScaledInt(p.reorderLevel.toString(), 3))
      .map((p) => ({
        id: p.id,
        sku: p.sku,
        name: p.name,
        categoryName: p.category.name,
        unitOfMeasure: p.unitOfMeasure,
        currentStock: formatQty(p.currentStock),
        reorderLevel: formatQty(p.reorderLevel),
      }));

    const pendingDraftPurchasesCount = await prisma.purchase.count({
      where: { status: PurchaseStatus.DRAFT },
    });

    const payload = {
      activeProductsCount: products.length,
      lowStockCount: lowStockProducts.length,
      lowStockProducts,
      pendingDraftPurchasesCount,
    };

    if (req.user.role === UserRole.MANAGER) {
      let costValuationScaled2 = 0n;
      let retailValuationScaled2 = 0n;
      for (const p of products) {
        const stockScaled3 = toScaledInt(p.currentStock.toString(), 3);
        costValuationScaled2 += costCents(p.currentStock, p.costPrice);
        retailValuationScaled2 += multiplyQtyByMoney(stockScaled3, toScaledInt(p.sellingPrice.toString(), 2));
      }

      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);

      const todaySales = await prisma.sale.findMany({
        where: {
          status: SaleStatus.COMPLETED,
          completedAt: { gte: startOfDay },
        },
        select: { totalAmount: true },
      });

      let todayRevenueScaled2 = 0n;
      for (const s of todaySales) {
        todayRevenueScaled2 += toScaledInt(s.totalAmount.toString(), 2);
      }

      payload.costValuation = fromScaledInt(costValuationScaled2, 2);
      payload.retailValuation = fromScaledInt(retailValuationScaled2, 2);
      payload.todaySalesCount = todaySales.length;
      payload.todayRevenue = fromScaledInt(todayRevenueScaled2, 2);
    }

    res.json(payload);
  })
);

router.get(
  '/sales-summary',
  requireRole(UserRole.MANAGER),
  validate({ query: dateRangeSchema }),
  asyncHandler(async (req, res) => {
    const { from, to } = req.validatedQuery;
    const completedAtFilter =
      from || to
        ? {
            ...(from ? { gte: new Date(from) } : {}),
            ...(to ? { lte: new Date(to) } : {}),
          }
        : undefined;

    const sales = await prisma.sale.findMany({
      where: completedAtFilter ? { completedAt: completedAtFilter } : undefined,
      include: {
        items: {
          include: {
            product: { select: { id: true, sku: true, name: true } },
          },
        },
      },
    });

    let completedCount = 0;
    let voidedCount = 0;
    let grossRevenueScaled2 = 0n;
    let totalTaxScaled2 = 0n;
    let totalDiscountScaled2 = 0n;
    let estimatedCostScaled2 = 0n;
    const byPaymentMethod = {};
    const productStats = new Map();

    for (const sale of sales) {
      if (sale.status === SaleStatus.VOIDED) {
        voidedCount += 1;
        continue;
      }

      completedCount += 1;
      const totalScaled2 = toScaledInt(sale.totalAmount.toString(), 2);
      grossRevenueScaled2 += totalScaled2;
      totalTaxScaled2 += toScaledInt(sale.taxAmount.toString(), 2);
      totalDiscountScaled2 += toScaledInt(sale.discountAmount.toString(), 2);

      if (!byPaymentMethod[sale.paymentMethod]) {
        byPaymentMethod[sale.paymentMethod] = { count: 0, totalScaled2: 0n };
      }
      byPaymentMethod[sale.paymentMethod].count += 1;
      byPaymentMethod[sale.paymentMethod].totalScaled2 += totalScaled2;

      for (const item of sale.items) {
        const qtyScaled3 = toScaledInt(item.quantity.toString(), 3);
        const lineCostScaled2 = costCents(item.quantity, item.unitCostSnapshot);
        estimatedCostScaled2 += lineCostScaled2;

        const existing = productStats.get(item.productId) || {
          productId: item.productId,
          sku: item.product.sku,
          name: item.product.name,
          quantityScaled3: 0n,
          revenueScaled2: 0n,
        };
        existing.quantityScaled3 += qtyScaled3;
        existing.revenueScaled2 += toScaledInt(item.lineTotal.toString(), 2);
        productStats.set(item.productId, existing);
      }
    }

    const topProducts = [...productStats.values()]
      .sort((a, b) => (a.revenueScaled2 < b.revenueScaled2 ? 1 : -1))
      .slice(0, 10)
      .map((p) => ({
        productId: p.productId,
        sku: p.sku,
        name: p.name,
        quantitySold: fromScaledInt(p.quantityScaled3, 3),
        revenue: fromScaledInt(p.revenueScaled2, 2),
      }));

    const paymentBreakdown = Object.entries(byPaymentMethod).map(([method, data]) => ({
      paymentMethod: method,
      count: data.count,
      total: fromScaledInt(data.totalScaled2, 2),
    }));

    const grossProfitScaled2 = grossRevenueScaled2 - totalTaxScaled2 - estimatedCostScaled2;

    res.json({
      completedCount,
      voidedCount,
      grossRevenue: fromScaledInt(grossRevenueScaled2, 2),
      totalTax: fromScaledInt(totalTaxScaled2, 2),
      totalDiscount: fromScaledInt(totalDiscountScaled2, 2),
      estimatedCost: fromScaledInt(estimatedCostScaled2, 2),
      estimatedGrossProfit: fromScaledInt(grossProfitScaled2, 2),
      paymentBreakdown,
      topProducts,
    });
  })
);

router.get(
  '/adjustments-summary',
  validate({ query: dateRangeSchema }),
  asyncHandler(async (req, res) => {
    const { from, to } = req.validatedQuery;
    const createdAtFilter =
      from || to
        ? {
            ...(from ? { gte: new Date(from) } : {}),
            ...(to ? { lte: new Date(to) } : {}),
          }
        : undefined;

    const adjustments = await prisma.stockAdjustment.findMany({
      where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
      select: { reason: true, quantityDelta: true },
    });

    const summaryMap = new Map();
    for (const adj of adjustments) {
      const entry = summaryMap.get(adj.reason) || { count: 0, netDeltaScaled3: 0n };
      entry.count += 1;
      entry.netDeltaScaled3 += toScaledInt(adj.quantityDelta.toString(), 3);
      summaryMap.set(adj.reason, entry);
    }

    res.json({
      byReason: [...summaryMap.entries()].map(([reason, data]) => ({
        reason,
        count: data.count,
        netQuantityDelta: fromScaledInt(data.netDeltaScaled3, 3),
      })),
    });
  })
);

export const reportsRouter = router;
