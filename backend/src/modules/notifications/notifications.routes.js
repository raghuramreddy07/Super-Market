import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { uuidParamSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER));

const listQuerySchema = z.object({
  unreadOnly: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

router.get(
  '/unread-count',
  asyncHandler(async (_req, res) => {
    const unreadCount = await prisma.notification.count({ where: { isRead: false } });
    res.json({ unreadCount });
  })
);

router.get(
  '/',
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const { unreadOnly, limit } = req.validatedQuery;

    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: unreadOnly === 'true' ? { isRead: false } : undefined,
        include: {
          readBy: { select: { id: true, fullName: true } },
        },
        orderBy: [{ isRead: 'asc' }, { createdAt: 'desc' }],
        take: limit,
      }),
      prisma.notification.count({ where: { isRead: false } }),
    ]);

    res.json({ notifications, unreadCount });
  })
);

router.patch(
  '/:id/read',
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.notification.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Notification not found');

    const notification = existing.isRead
      ? existing
      : await prisma.notification.update({
          where: { id: req.params.id },
          data: {
            isRead: true,
            readAt: new Date(),
            readById: req.user.id,
          },
        });

    const unreadCount = await prisma.notification.count({ where: { isRead: false } });
    res.json({ notification, unreadCount });
  })
);

router.post(
  '/mark-all-read',
  asyncHandler(async (req, res) => {
    const updated = await prisma.notification.updateMany({
      where: { isRead: false },
      data: {
        isRead: true,
        readAt: new Date(),
        readById: req.user.id,
      },
    });

    res.json({ markedCount: updated.count, unreadCount: 0 });
  })
);

export const notificationsRouter = router;
