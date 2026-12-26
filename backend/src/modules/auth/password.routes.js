import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { AUTH_COOKIE_NAME, getAuthCookieOptions, signAuthToken } from '../../lib/authToken.js';
import { emailOtp } from '../../lib/emailOtp.js';
import { badRequest, conflict, unauthorized } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

const email = z.string().trim().email('Enter a valid email address.').max(255).toLowerCase();
const token = z.string().regex(/^\d{6,10}$/, 'Enter the code from your email.');
const password = z.string().min(15, 'Use at least 15 characters.')
  .refine(value => !bcrypt.truncates(value), 'Password exceeds the 72-byte limit.')
  .refine(value => value.trim().length >= 15 && new Set(value).size >= 5,
    'Choose a longer, less repetitive passphrase.');
const registration = z.object({
  username: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/,
    'Use 3–32 letters, numbers, dots, hyphens or underscores. Start with a letter or number.').toLowerCase(),
  email, password, token: token.optional(),
}).strict();
const reset = z.object({ email, password, token }).strict();
const login = z.object({
  identifier: z.string().trim().min(1).max(255).toLowerCase(),
  password: z.string().min(1).max(72),
}).strict();

function parse(schema, body) {
  const input = schema.safeParse(body);
  if (!input.success) throw badRequest(input.error.issues[0].message);
  return input.data;
}

// Use exact equality even for addresses containing SQL pattern characters.
async function byEmail(address) {
  const [match] = await prisma.$queryRaw`SELECT id FROM users WHERE lower(email) = ${address}`;
  return match ? { id: match.id } : { id: { in: [] } };
}
const cost = 12;
const dummyHash = bcrypt.hash('unavailable-account', cost);

export function passwordRouter(limiter, sessionFields) {
  const router = Router();
  function startSession(res, user) {
    res.cookie(AUTH_COOKIE_NAME, signAuthToken(user), getAuthCookieOptions());
    res.json({ ok: true });
  }

  router.post('/register', limiter, asyncHandler(async (req, res) => {
    const { username, email, password, token } = parse(registration, req.body);
    const existing = await prisma.user.findFirst({
      where: { OR: [{ username }, await byEmail(email)] }, select: { username: true },
    });
    if (existing) throw conflict(existing.username === username
      ? 'That username is taken.' : 'That email is already registered. Sign in or reset your password.');
    if (!token) {
      await emailOtp(email);
      return res.status(202).json({ verificationRequired: true });
    }
    // Verify ownership before storing credentials on an email that may later use Google.
    await emailOtp(email, token);
    const now = new Date();
    const user = await prisma.user.create({
      data: { username, email, fullName: username, role: 'STAFF', passwordHash: await bcrypt.hash(password, cost),
        inviteAcceptedAt: now, lastLoginAt: now },
      select: sessionFields,
    });
    startSession(res, user);
  }));

  router.post('/login', limiter, asyncHandler(async (req, res) => {
    const { identifier, password } = parse(login, req.body);
    const user = await prisma.user.findFirst({
      where: identifier.includes('@') ? await byEmail(identifier) : { username: identifier },
      select: { ...sessionFields, passwordHash: true },
    });
    const matches = await bcrypt.compare(password, user?.passwordHash ?? await dummyHash);
    if (!matches || bcrypt.truncates(password) || !user?.passwordHash || !user.isActive || !user.inviteAcceptedAt) {
      throw unauthorized('Incorrect username, email or password.');
    }
    // Sign the version and invitation snapshot that was actually checked.
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    startSession(res, user);
  }));

  // /email issues a short-lived Supabase OTP. Verification consumes it once.
  router.post('/reset-password', limiter, asyncHandler(async (req, res) => {
    const { email, token, password } = parse(reset, req.body);
    await emailOtp(email, token);
    const result = await prisma.user.updateMany({
      where: { ...await byEmail(email), isActive: true, inviteAcceptedAt: { not: null } },
      data: { passwordHash: await bcrypt.hash(password, cost), sessionVersion: { increment: 1 } },
    });
    if (!result.count) throw badRequest('No active account. Accept any pending invitation with Google or an email code first.');
    res.json({ ok: true });
  }));
  return router;
}
