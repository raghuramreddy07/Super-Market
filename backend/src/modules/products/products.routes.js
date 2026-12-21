import crypto from 'node:crypto';
import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { formatMoney, formatQty, hasFractionalPart, toScaledInt } from '../../lib/decimal.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { decimalSchema, optionalString, uuidParamSchema, uuidSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth);

function serializeProduct(product, role) {
  const base = {
    id: product.id,
    categoryId: product.categoryId,
    category: product.category ? { id: product.category.id, name: product.category.name } : undefined,
    sku: product.sku,
    barcode: product.barcode,
    name: product.name,
    description: product.description,
    unitOfMeasure: product.unitOfMeasure,
    allowFractionalQty: product.allowFractionalQty,
    sellingPrice: formatMoney(product.sellingPrice),
    currentStock: formatQty(product.currentStock),
    reorderLevel: formatQty(product.reorderLevel),
    isActive: product.isActive,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };

  if (role === UserRole.MANAGER) {
    base.costPrice = product.costPrice.toFixed(2);
  }
  return base;
}

function generateSku() {
  return `SKU-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

const listProductsQuerySchema = z.object({
  q: z.string().trim().optional(),
  categoryId: uuidSchema.optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
  lowStock: z.enum(['true', 'false']).optional(),
});

const createProductSchema = z.object({
  categoryId: uuidSchema,
  sku: z.string().trim().min(1).max(64).optional(),
  barcode: optionalString(64),
  name: z.string().trim().min(1).max(200),
  description: optionalString(1000),
  unitOfMeasure: z.string().trim().min(1).max(20).default('unit'),
  allowFractionalQty: z.boolean().default(false),
  costPrice: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'costPrice' }).default('0.00'),
  sellingPrice: decimalSchema({ min: 0, allowZero: true, maxDecimals: 2, label: 'sellingPrice' }),
  reorderLevel: decimalSchema({ min: 0, allowZero: true, maxDecimals: 3, label: 'reorderLevel' }).default('0.000'),
});

const updateProductSchema = createProductSchema.omit({ costPrice: true }).partial();

const statusSchema = z.object({
  isActive: z.boolean(),
});

function validateReorderFraction(allowFractionalQty, reorderLevelStr) {
  if (!allowFractionalQty && reorderLevelStr !== undefined) {
    const scaled = toScaledInt(reorderLevelStr, 3);
    if (hasFractionalPart(scaled)) {
      throw badRequest('reorderLevel cannot have fractional decimals when allowFractionalQty is false');
    }
  }
}

router.get(
  '/',
  validate({ query: listProductsQuerySchema }),
  asyncHandler(async (req, res) => {
    const { q, categoryId, includeInactive, lowStock } = req.validatedQuery;

    const where = {};
    if (includeInactive !== 'true') where.isActive = true;
    if (categoryId) where.categoryId = categoryId;
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { sku: { contains: q, mode: 'insensitive' } },
        { barcode: { contains: q, mode: 'insensitive' } },
      ];
    }

    const rows = await prisma.product.findMany({
      where,
      include: { category: { select: { id: true, name: true } } },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });

    const filtered =
      lowStock === 'true'
        ? rows.filter((p) => Number(p.currentStock) <= Number(p.reorderLevel))
        : rows;

    res.json({
      products: filtered.map((p) => serializeProduct(p, req.user.role)),
    });
  })
);

router.get(
  '/barcode/:barcode',
  asyncHandler(async (req, res) => {
    const code = String(req.params.barcode ?? '').trim();
    if (!code) {
      throw badRequest('Barcode cannot be empty');
    }
    const product = await prisma.product.findUnique({
      where: { barcode: code },
      include: { category: { select: { id: true, name: true } } },
    });
    if (!product) {
      throw notFound(`No product found for barcode "${code}"`);
    }
    res.json({ product: serializeProduct(product, req.user.role) });
  })
);

router.get(
  '/:id',
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findUnique({
      where: { id: req.params.id },
      include: { category: { select: { id: true, name: true } } },
    });
    if (!product) throw notFound('Product not found');
    res.json({ product: serializeProduct(product, req.user.role) });
  })
);

router.post(
  '/',
  requireRole(UserRole.MANAGER, UserRole.STAFF),
  validate({ body: createProductSchema }),
  asyncHandler(async (req, res) => {
    const category = await prisma.category.findUnique({ where: { id: req.body.categoryId } });
    if (!category || !category.isActive) {
      throw badRequest('Selected category does not exist or is inactive');
    }

    validateReorderFraction(req.body.allowFractionalQty, req.body.reorderLevel);

    if (req.body.barcode) {
      const dup = await prisma.product.findUnique({
        where: { barcode: req.body.barcode },
        select: { id: true, name: true },
      });
      if (dup) {
        throw conflict(`Barcode "${req.body.barcode}" is already assigned to "${dup.name}"`);
      }
    }

    const product = await prisma.product.create({
      data: {
        categoryId: req.body.categoryId,
        sku: req.body.sku || generateSku(),
        barcode: req.body.barcode,
        name: req.body.name,
        description: req.body.description,
        unitOfMeasure: req.body.unitOfMeasure,
        allowFractionalQty: req.body.allowFractionalQty,
        costPrice: req.body.costPrice,
        sellingPrice: req.body.sellingPrice,
        reorderLevel: req.body.reorderLevel,
        createdById: req.user.id,
        updatedById: req.user.id,
      },
      include: { category: { select: { id: true, name: true } } },
    });

    res.status(201).json({ product: serializeProduct(product, req.user.role) });
  })
);

router.patch(
  '/:id',
  requireRole(UserRole.MANAGER, UserRole.STAFF),
  validate({ params: uuidParamSchema, body: updateProductSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.product.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Product not found');

    if (req.body.categoryId) {
      const category = await prisma.category.findUnique({ where: { id: req.body.categoryId } });
      if (!category || !category.isActive) {
        throw badRequest('Selected category does not exist or is inactive');
      }
    }

    const allowFrac = req.body.allowFractionalQty ?? existing.allowFractionalQty;
    validateReorderFraction(allowFrac, req.body.reorderLevel);

    if (req.body.barcode && req.body.barcode !== existing.barcode) {
      const dup = await prisma.product.findUnique({
        where: { barcode: req.body.barcode },
        select: { id: true, name: true },
      });
      if (dup) {
        throw conflict(`Barcode "${req.body.barcode}" is already assigned to "${dup.name}"`);
      }
    }

    const product = await prisma.product.update({
      where: { id: req.params.id },
      data: {
        ...req.body,
        updatedById: req.user.id,
      },
      include: { category: { select: { id: true, name: true } } },
    });

    res.json({ product: serializeProduct(product, req.user.role) });
  })
);

router.patch(
  '/:id/status',
  requireRole(UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: statusSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.product.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Product not found');

    const product = await prisma.product.update({
      where: { id: req.params.id },
      data: {
        isActive: req.body.isActive,
        updatedById: req.user.id,
      },
      include: { category: { select: { id: true, name: true } } },
    });

    res.json({ product: serializeProduct(product, req.user.role) });
  })
);

export const productsRouter = router;
