import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { conflict, notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { optionalString, uuidParamSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth);

const listQuerySchema = z.object({
  includeInactive: z.enum(['true', 'false']).optional(),
});

const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: optionalString(500),
});

const updateCategorySchema = createCategorySchema.partial();

const statusSchema = z.object({
  isActive: z.boolean(),
});

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const includeInactive = req.validatedQuery.includeInactive === 'true';
    const categories = await prisma.category.findMany({
      where: includeInactive ? undefined : { isActive: true },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    res.json({ categories });
  })
);

router.post(
  '/',
  requireRole(UserRole.MANAGER, UserRole.STAFF),
  validate({ body: createCategorySchema }),
  asyncHandler(async (req, res) => {
    const duplicate = await prisma.category.findFirst({
      where: { name: { equals: req.body.name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (duplicate) throw conflict('A category with this name already exists');

    const category = await prisma.category.create({
      data: {
        name: req.body.name,
        description: req.body.description,
      },
    });
    res.status(201).json({ category });
  })
);

router.patch(
  '/:id',
  requireRole(UserRole.MANAGER, UserRole.STAFF),
  validate({ params: uuidParamSchema, body: updateCategorySchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.category.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Category not found');

    if (req.body.name) {
      const duplicate = await prisma.category.findFirst({
        where: {
          name: { equals: req.body.name, mode: 'insensitive' },
          id: { not: req.params.id },
        },
        select: { id: true },
      });
      if (duplicate) throw conflict('A category with this name already exists');
    }

    const category = await prisma.category.update({
      where: { id: req.params.id },
      data: req.body,
    });
    res.json({ category });
  })
);

router.patch(
  '/:id/status',
  requireRole(UserRole.MANAGER),
  validate({ params: uuidParamSchema, body: statusSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.category.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Category not found');

    const category = await prisma.category.update({
      where: { id: req.params.id },
      data: { isActive: req.body.isActive },
    });
    res.json({ category });
  })
);

export const categoriesRouter = router;
