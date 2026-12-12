import { optionalCustomerPhone } from '../../lib/phone.js';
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
router.use(requireAuth);

const listQuerySchema = z.object({
  q: z.string().trim().optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
});

const createCustomerSchema = z.object({
  fullName: z.string().trim().min(1).max(150),
  phone: optionalCustomerPhone,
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
});

const updateCustomerSchema = createCustomerSchema.partial();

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
        { fullName: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
      ];
    }

    const customers = await prisma.customer.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { fullName: 'asc' }],
    });
    res.json({ customers });
  })
);

router.post(
  '/',
  requireRole(UserRole.MANAGER, UserRole.STAFF),
  validate({ body: createCustomerSchema }),
  asyncHandler(async (req, res) => {
    const customer = await prisma.customer.create({ data: req.body });
    res.status(201).json({ customer });
  })
);

router.patch(
  '/:id',
  requireRole(UserRole.MANAGER, UserRole.STAFF),
  validate({ params: uuidParamSchema, body: updateCustomerSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.customer.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Customer not found');

    const customer = await prisma.customer.update({
      where: { id: req.params.id },
      data: req.body,
    });
    res.json({ customer });
  })
);

router.patch(
  '/:id/status',
  requireRole(UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: statusSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.customer.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Customer not found');

    const customer = await prisma.customer.update({
      where: { id: req.params.id },
      data: { isActive: req.body.isActive },
    });
    res.json({ customer });
  })
);

export const customersRouter = router;
