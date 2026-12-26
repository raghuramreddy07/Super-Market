import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export const AUTH_COOKIE_NAME = 'supermarket_token';
export const OAUTH_TX_COOKIE_NAME = 'supermarket_oauth_tx';

export function signAuthToken(user) {
  return jwt.sign({ sub: user.id, version: user.sessionVersion ?? 0, accepted: user.inviteAcceptedAt?.getTime() }, env.JWT_SECRET, { expiresIn: '12h' });
}

export function verifyAuthToken(token) {
  return jwt.verify(token, env.JWT_SECRET);
}

export function getAuthCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    maxAge: 12 * 60 * 60 * 1000,
    path: '/',
  };
}

export function signOAuthTxToken(payload) {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '10m' });
}

export function verifyOAuthTxToken(token) {
  return jwt.verify(token, env.JWT_SECRET);
}

export function getOAuthTxCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    maxAge: 10 * 60 * 1000,
    path: '/api/auth',
  };
}
