import { passwordRouter } from './password.routes.js';
import { emailOtp } from '../../lib/emailOtp.js';
import { z } from 'zod';
import { Prisma, UserRole } from '@prisma/client';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { env, isGoogleOAuthConfigured } from '../../config/env.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import {
  AUTH_COOKIE_NAME,
  OAUTH_TX_COOKIE_NAME,
  getAuthCookieOptions,
  getOAuthTxCookieOptions,
  signAuthToken,
  signOAuthTxToken,
  verifyOAuthTxToken,
} from '../../lib/authToken.js';
import { AppError } from '../../lib/errors.js';
import {
  buildGoogleAuthUrl,
  createPkceChallenge,
  exchangeAndVerifyGoogleCode,
} from '../../lib/googleOAuth.js';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../../middleware/auth.js';

function redirectWithAuthError(res, code) {
  const url = new URL('/login', env.FRONTEND_URL);
  url.searchParams.set('authError', code);
  return res.redirect(url.toString());
}

const emailInput = z.object({ email: z.string().trim().email().max(255).toLowerCase() }).strict();
const verifyInput = emailInput.extend({ token: z.string().regex(/^\d{6,10}$/) });
const googleStart = emailInput.extend({
  intent: z.enum(['signin', 'signup']),
}).strict();

const sessionFields = { sessionVersion: true, inviteAcceptedAt: true, id: true, fullName: true, email: true, role: true, isActive: true };

async function authenticateIdentity(identity, { email: expectedEmail } = {}, retry = true) {
  const { provider, subject, email, emailVerified, name } = identity;
  if (!emailVerified) {
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Google account email is not verified');
  }

  const normalizedEmail = email.trim().toLowerCase();

  if (expectedEmail && normalizedEmail !== expectedEmail) {
    throw new AppError(403, 'EMAIL_MISMATCH', 'Choose the Google account matching your email.');
  }

  return prisma.$transaction(async (tx) => {
    const [user] = await tx.$queryRaw(
      Prisma.sql`
        SELECT
          id::text AS id,
          full_name AS "fullName",
          email,
          role::text AS role,
          oauth_provider AS "oauthProvider",
          oauth_subject AS "oauthSubject",
          invite_expires_at AS "inviteExpiresAt",
          invite_accepted_at AS "inviteAcceptedAt",
          is_active AS "isActive"
        FROM users
        WHERE LOWER(email) = ${normalizedEmail}
        FOR UPDATE
      `
    );

    const now = new Date();
    if (!user) {
      return tx.user.create({
        data: {
          fullName: (name?.trim() || normalizedEmail.split('@')[0]).slice(0, 120),
          email: normalizedEmail,
          role: UserRole.STAFF,
          oauthProvider: provider,
          oauthSubject: subject,
          inviteAcceptedAt: now,
          lastLoginAt: now,
        },
        select: sessionFields,
      });
    }

    if (!user.isActive) {
      throw new AppError(403, 'ACCOUNT_INACTIVE', 'Your account has been deactivated.');
    }

    if (!user.inviteAcceptedAt && user.role === UserRole.MANAGER) {
      if (!user.inviteExpiresAt || user.inviteExpiresAt <= now) {
        throw new AppError(403, 'INVITE_EXPIRED', 'Ask a manager to renew your manager invitation.');
      }
    }

    if (provider && user.oauthSubject &&
        (user.oauthProvider !== provider || user.oauthSubject !== subject)) {
      throw new AppError(
        403,
        'OAUTH_SUBJECT_MISMATCH',
        'This email is already bound to a different Google account.'
      );
    }

    return tx.user.update({
      where: { id: user.id },
      data: {
        lastLoginAt: now,
        ...(!user.inviteAcceptedAt && { inviteAcceptedAt: now }),
        ...(provider && { oauthProvider: provider, oauthSubject: subject }),
      },
      select: sessionFields,
    });
  }).catch((err) => {
    // A simultaneous registration may have claimed the email. Recheck the binding once.
    if (retry && err.code === 'P2002') return authenticateIdentity(identity, { email: expectedEmail }, false);
    throw err;
  });
}

export function createAuthRouter({ oauthVerifier = exchangeAndVerifyGoogleCode } = {}) {
  const router = Router();

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: env.NODE_ENV === 'test' ? 1000 : 40,
    standardHeaders: true,
    legacyHeaders: false,
  });

  router.use(passwordRouter(authLimiter, sessionFields));

  function startGoogle(res, { intent, email }) {
    const { codeVerifier, codeChallenge, state, nonce } = createPkceChallenge();
    const url = buildGoogleAuthUrl({ state, nonce, codeChallenge, email });
    const token = signOAuthTxToken({ state, nonce, codeVerifier, intent, email });
    res.cookie(OAUTH_TX_COOKIE_NAME, token, getOAuthTxCookieOptions());
    return url;
  }

  router.post('/email', authLimiter, asyncHandler(async (req, res) => {
    const input = emailInput.safeParse(req.body);
    if (!input.success) throw new AppError(400, 'INVALID_LOGIN', 'Enter a valid email address.');
    await emailOtp(input.data.email);
    res.json({ ok: true });
  }));

  router.post('/email/verify', authLimiter, asyncHandler(async (req, res) => {
    const input = verifyInput.safeParse(req.body);
    if (!input.success) throw new AppError(400, 'INVALID_LOGIN', 'Check your email and code.');
    const user = await authenticateIdentity(await emailOtp(input.data.email, input.data.token));
    res.cookie(AUTH_COOKIE_NAME, signAuthToken(user), getAuthCookieOptions());
    res.json({ ok: true });
  }));

  router.get('/google', authLimiter, (_req, res) => {
    if (!isGoogleOAuthConfigured()) return redirectWithAuthError(res, 'OAUTH_NOT_CONFIGURED');
    return res.redirect(startGoogle(res, { intent: 'signin' }));
  });

  router.post('/google', authLimiter, (req, res) => {
    const input = googleStart.safeParse(req.body);
    if (!input.success) throw new AppError(400, 'INVALID_LOGIN', 'Enter a valid Google email address.');
    res.set('Cache-Control', 'no-store');
    return res.json({ url: startGoogle(res, input.data) });
  });

  router.get(
    '/google/callback',
    authLimiter,
    asyncHandler(async (req, res) => {
      const txCookie = req.cookies?.[OAUTH_TX_COOKIE_NAME];
      res.clearCookie(OAUTH_TX_COOKIE_NAME, { path: '/api/auth' });

      if (req.query.error) {
        return redirectWithAuthError(res, 'OAUTH_CANCELLED');
      }

      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';

      if (!txCookie || !code || !state) {
        return redirectWithAuthError(res, 'OAUTH_INVALID_STATE');
      }

      let txPayload;
      try {
        txPayload = verifyOAuthTxToken(txCookie);
      } catch {
        return redirectWithAuthError(res, 'OAUTH_INVALID_STATE');
      }

      if (txPayload.state !== state) {
        return redirectWithAuthError(res, 'OAUTH_INVALID_STATE');
      }

      try {
        const identity = await oauthVerifier({
          code,
          codeVerifier: txPayload.codeVerifier,
          expectedNonce: txPayload.nonce,
        });

        const user = await authenticateIdentity(identity, txPayload);
        const token = signAuthToken(user);
        res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());

        return res.redirect(env.FRONTEND_URL);
      } catch (err) {
        const codeName = err instanceof AppError ? err.code : 'OAUTH_FAILED';
        return redirectWithAuthError(res, codeName);
      }
    })
  );

  router.post('/logout', (req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json({
        user: req.user,
        config: {
          currencyCode: env.CURRENCY_CODE,
          currencySymbol: env.CURRENCY_SYMBOL,
          googleOAuthConfigured: isGoogleOAuthConfigured(),
        },
      });
    })
  );

  router.get('/status', (_req, res) => {
    res.json({
      googleOAuthConfigured: isGoogleOAuthConfigured(),
    });
  });

  return router;
}
