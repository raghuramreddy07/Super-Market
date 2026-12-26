import { prisma } from '../lib/prisma.js';
import { AUTH_COOKIE_NAME, verifyAuthToken } from '../lib/authToken.js';
import { forbidden, unauthorized } from '../lib/errors.js';

export async function requireAuth(req, res, next) {
  try {
    let token = req.cookies?.[AUTH_COOKIE_NAME];
    if (!token) {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.slice(7).trim();
      }
    }

    if (!token) {
      return next(unauthorized());
    }

    let payload;
    try {
      payload = verifyAuthToken(token);
    } catch {
      return next(unauthorized('Invalid or expired authentication token'));
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        fullName: true,
        email: true,
        role: true,
        isActive: true,
        inviteAcceptedAt: true,
        sessionVersion: true,
      },
    });

    if (!user || !user.isActive) {
      return next(unauthorized('Account is inactive or no longer exists'));
    }

    if ((payload.version ?? 0) !== user.sessionVersion) return next(unauthorized());
    delete user.sessionVersion;

    // A session issued before promotion must never gain manager privileges.
    if (user.role === "MANAGER" && (!user.inviteAcceptedAt || payload.accepted !== user.inviteAcceptedAt.getTime())) {
      return next(unauthorized("Sign in again to verify manager access"));
    }
    delete user.inviteAcceptedAt;
    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireRole(...allowedRoles) {
  return function roleGuard(req, res, next) {
    if (!req.user) {
      return next(unauthorized());
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(forbidden());
    }
    return next();
  };
}
