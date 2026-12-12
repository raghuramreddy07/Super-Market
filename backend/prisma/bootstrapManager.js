import 'dotenv/config';
import { PrismaClient, UserRole } from '@prisma/client';
import { z } from 'zod';

const prisma = new PrismaClient();

const inputSchema = z.object({
  email: z.string().trim().email('Provide a valid Google email via BOOTSTRAP_MANAGER_EMAIL or CLI arg'),
  fullName: z.string().trim().min(2).max(120),
});

async function main() {
  const renew = process.argv[2] === '--renew';
  const rawEmail = renew ? process.argv[3] : process.argv[2] || process.env.BOOTSTRAP_MANAGER_EMAIL || '';
  const rawName = (!renew && process.argv[3]) || process.env.BOOTSTRAP_MANAGER_NAME || 'Store Manager';

  const parsed = inputSchema.safeParse({ email: rawEmail, fullName: rawName });
  if (!parsed.success) {
    console.error('Usage: npm run bootstrap:manager -- <manager-google-email> [full-name]');
    console.error(parsed.error.flatten().fieldErrors);
    process.exit(1);
  }

  const email = parsed.data.email.toLowerCase();
  const ttlHours = z.coerce.number().int().positive().parse(process.env.INVITE_TTL_HOURS || 168);

  const manager = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`;
    const existingUsersCount = await tx.user.count();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);
    if (renew) {
      const pending = existingUsersCount === 1 && await tx.user.findFirst({
        where: {
          email, role: UserRole.MANAGER, isActive: true, invitedById: null,
          inviteAcceptedAt: null, oauthSubject: null, oauthProvider: null,
          inviteExpiresAt: { lte: now },
        },
      });
      if (!pending) throw new Error('Only the sole expired, unclaimed first manager can be renewed');
      return tx.user.update({
        where: { id: pending.id },
        data: { invitedAt: now, inviteExpiresAt: expiresAt },
      });
    }
    if (existingUsersCount > 0) {
      throw new Error(
        'Cannot bootstrap first manager: users table already has registered accounts. An existing manager must invite additional staff.'
      );
    }

    return tx.user.create({
      data: {
        fullName: parsed.data.fullName,
        email,
        role: UserRole.MANAGER,
        isActive: true,
        invitedAt: now,
        inviteExpiresAt: expiresAt,
      },
    });
  });

  console.log(`First MANAGER registered: ${manager.fullName} <${manager.email}>`);
  console.log(`Invitation valid until: ${manager.inviteExpiresAt?.toISOString()}`);
  console.log('This person must now sign in with Google using that exact verified email.');
}

main()
  .catch((err) => {
    console.error('Bootstrap failed:', err.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
