import { supplierPhone } from '../../lib/phone.js';
import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { optionalString, uuidParamSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER, UserRole.STAFF));

const listQuerySchema = z.object({
  q: z.string().trim().optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
});

const createSupplierSchema = z.object({
  name: z.string().trim().min(1).max(150),
  phone: supplierPhone,
  email: z
    .string()
    .trim()
    .email()
    .max(255)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v === '' ? null : v ?? null)),
  address: optionalString(500),
  taxId: optionalString(64),
});

const updateSupplierSchema = createSupplierSchema.partial();

const statusSchema = z.object({
  isActive: z.boolean(),
});

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { q, includeInactive } = req.validatedQuery;
    const where = {};
    if (includeInactive !== 'true') where.isActive = true;
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
      ];
    }

    const suppliers = await prisma.supplier.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    res.json({ suppliers });
  })
);

router.post(
  '/',
  validate({ body: createSupplierSchema }),
  asyncHandler(async (req, res) => {
    const supplier = await prisma.supplier.create({ data: req.body });
    res.status(201).json({ supplier });
  })
);

router.patch(
  '/:id',
  validate({ params: uuidParamSchema, body: updateSupplierSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.supplier.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Supplier not found');

    const supplier = await prisma.supplier.update({
      where: { id: req.params.id },
      data: req.body,
    });
    res.json({ supplier });
  })
);

router.patch(
  '/:id/status',
  requireRole(UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: statusSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.supplier.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Supplier not found');

    const supplier = await prisma.supplier.update({
      where: { id: req.params.id },
      data: { isActive: req.body.isActive },
    });
    res.json({ supplier });
  })
);

export const suppliersRouter = router;
