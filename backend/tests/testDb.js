import { UserRole } from '@prisma/client';
import { signAuthToken } from '../src/lib/authToken.js';
import { prisma } from '../src/lib/prisma.js';

export async function resetTestDatabase() {
  if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL) {
    throw new Error('Set NODE_ENV=test and DATABASE_URL to the dedicated TEST_DATABASE_URL');
  }
  const [db] = await prisma.$queryRaw`SELECT current_database() AS name`;
  if (!db.name.endsWith('_test')) throw new Error('Refusing to truncate a non-test database');
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      forecast_runs,
      notifications,
      job_executions,
      sale_item_batch_allocations,
      sales_return_items,
      sales_returns,
      supplier_payments,
      sale_items,
      sales,
      purchase_items,
      purchases,
      stock_adjustments,
      products,
      categories,
      suppliers,
      customers,
      users
    RESTART IDENTITY CASCADE
  `);
}

export async function createTestUser({
  fullName = 'Store Manager',
  email = 'manager@test.local',
  role = UserRole.MANAGER,
  isActive = true,
  oauthProvider = 'google',
  oauthSubject = `sub-${email}`,
  inviteAcceptedAt = new Date(),
  inviteExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  invitedById = null,
} = {}) {
  return prisma.user.create({
    data: {
      fullName,
      email: email.toLowerCase(),
      role,
      isActive,
      oauthProvider,
      oauthSubject,
      invitedById,
      invitedAt: new Date(),
      inviteExpiresAt,
      inviteAcceptedAt,
    },
  });
}

export function authHeaderFor(user) {
  return `Bearer ${signAuthToken(user)}`;
}
