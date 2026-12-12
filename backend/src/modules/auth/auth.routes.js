import { Prisma } from '@prisma/client';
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

export async function authenticateGoogleIdentity({ provider, subject, email, emailVerified }) {
  if (!emailVerified) {
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Google account email is not verified');
  }

  const normalizedEmail = email.trim().toLowerCase();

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

    if (!user) {
      throw new AppError(
        403,
        'INVITE_NOT_FOUND',
        'No staff or manager account exists for this Google email. Ask a manager to invite you.'
      );
    }

    if (!user.isActive) {
      throw new AppError(403, 'ACCOUNT_INACTIVE', 'Your account has been deactivated.');
    }

    const now = new Date();

    if (!user.inviteAcceptedAt) {
      if (user.inviteExpiresAt && new Date(user.inviteExpiresAt) <= now) {
        throw new AppError(
          403,
          'INVITE_EXPIRED',
          'Your staff invitation has expired. Ask a manager to renew it.'
        );
      }

      return tx.user.update({
        where: { id: user.id },
        data: {
          oauthProvider: provider,
          oauthSubject: subject,
          inviteAcceptedAt: now,
          lastLoginAt: now,
        },
        select: { id: true, fullName: true, email: true, role: true, isActive: true },
      });
    }

    if (user.oauthProvider !== provider || user.oauthSubject !== subject) {
      throw new AppError(
        403,
        'OAUTH_SUBJECT_MISMATCH',
        'This email is already bound to a different Google account.'
      );
    }

    return tx.user.update({
      where: { id: user.id },
      data: { lastLoginAt: now },
      select: { id: true, fullName: true, email: true, role: true, isActive: true },
    });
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

  router.get('/google', authLimiter, (req, res, next) => {
    try {
      const { codeVerifier, codeChallenge, state, nonce } = createPkceChallenge();
      const authUrl = buildGoogleAuthUrl({ state, nonce, codeChallenge });
      const txToken = signOAuthTxToken({ state, nonce, codeVerifier });

      res.cookie(OAUTH_TX_COOKIE_NAME, txToken, getOAuthTxCookieOptions());
      return res.redirect(authUrl);
    } catch (err) {
      if (err instanceof AppError && err.code === 'OAUTH_NOT_CONFIGURED') {
        return redirectWithAuthError(res, err.code);
      }
      return next(err);
    }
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

        const user = await authenticateGoogleIdentity(identity);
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
