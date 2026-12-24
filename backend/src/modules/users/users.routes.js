import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { uuidParamSchema } from '../../lib/schemas.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

const router = Router();
router.use(requireAuth, requireRole(UserRole.MANAGER));

const userSelect = {
  id: true,
  fullName: true,
  email: true,
  role: true,
  oauthProvider: true,
  invitedBy: { select: { id: true, fullName: true } },
  invitedAt: true,
  inviteExpiresAt: true,
  inviteAcceptedAt: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
};

function computeInviteStatus(user) {
  if (!user.isActive) return 'DEACTIVATED';
  if (user.inviteAcceptedAt) return 'ACTIVE';
  if (user.inviteExpiresAt && new Date(user.inviteExpiresAt) <= new Date()) return 'EXPIRED';
  return 'PENDING';
}

function serializeUser(user) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    oauthProvider: user.oauthProvider,
    invitedBy: user.invitedBy,
    invitedAt: user.invitedAt,
    inviteExpiresAt: user.inviteExpiresAt,
    inviteAcceptedAt: user.inviteAcceptedAt,
    inviteStatus: computeInviteStatus(user),
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

const inviteUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(255),
    role: z.nativeEnum(UserRole).default(UserRole.STAFF),
  })
  .strict();

const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
  })
  .strict();

const statusSchema = z.object({
  isActive: z.boolean(),
});

// Serialize access changes so two managers cannot remove each other concurrently.
async function changeAccess(actorId, targetId, data) {
  if (actorId === targetId) throw badRequest('You cannot change your own role or status');
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`;
    const actor = await tx.user.findUnique({ where: { id: actorId } });
    if (!actor?.isActive || actor.role !== UserRole.MANAGER) throw forbidden();
    const target = await tx.user.findUnique({ where: { id: targetId } });
    if (!target) throw notFound('User not found');
    if (data.role === UserRole.MANAGER && target.role !== UserRole.MANAGER) {
      const now = new Date();
      data = {
        role: UserRole.MANAGER, invitedById: actorId, invitedAt: now, inviteAcceptedAt: null,
        inviteExpiresAt: new Date(now.getTime() + env.INVITE_TTL_HOURS * 3600000),
      };
    }
    return tx.user.update({ where: { id: targetId }, data, select: userSelect });
  });
}

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const users = await prisma.user.findMany({
      select: userSelect,
      orderBy: [{ isActive: 'desc' }, { role: 'asc' }, { fullName: 'asc' }],
    });
    res.json({ users: users.map(serializeUser) });
  })
);

router.post(
  '/',
  validate({ body: inviteUserSchema }),
  asyncHandler(async (req, res) => {
    const email = req.body.email.toLowerCase();
    const existing = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) {
      throw conflict('A user with this email already exists');
    }

    const now = new Date();
    const inviteExpiresAt = new Date(now.getTime() + env.INVITE_TTL_HOURS * 60 * 60 * 1000);

    const user = await prisma.user.create({
      data: {
        fullName: req.body.fullName,
        email,
        role: req.body.role,
        invitedById: req.user.id,
        invitedAt: now,
        inviteExpiresAt,
        isActive: true,
      },
      select: userSelect,
    });
    res.status(201).json({ user: serializeUser(user) });
  })
);

router.patch(
  '/:id',
  validate({ params: uuidParamSchema, body: updateUserSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('User not found');

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { fullName: req.body.fullName },
      select: userSelect,
    });
    res.json({ user: serializeUser(user) });
  })
);

router.post(
  '/:id/renew-invite',
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('User not found');
    if (!existing.isActive) {
      throw conflict('Cannot renew invitation for a deactivated user');
    }
    if (existing.inviteAcceptedAt) {
      throw conflict('User has already accepted their invitation');
    }

    const now = new Date();
    const inviteExpiresAt = new Date(now.getTime() + env.INVITE_TTL_HOURS * 60 * 60 * 1000);

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: {
        invitedById: req.user.id,
        invitedAt: now,
        inviteExpiresAt,
      },
      select: userSelect,
    });

    res.json({ user: serializeUser(user) });
  })
);

for (const [field, schema] of [
  ['status', statusSchema.strict()],
  ['role', z.object({ role: z.nativeEnum(UserRole) }).strict()],
]) {
  router.patch(
    `/:id/${field}`,
    validate({ params: uuidParamSchema, body: schema }),
    asyncHandler(async (req, res) => {
      const user = await changeAccess(req.user.id, req.params.id, req.body);
      res.json({ user: serializeUser(user) });
    })
  );
}

export const usersRouter = router;
